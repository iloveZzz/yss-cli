import { join } from 'node:path'
import { encodeDshRecord, recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { readJob } from '../../../../kernel/storage/local-activities.js'
import { opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import { conversationGuiControlConfigSchema, type BrowserProgress, type PendingVerification } from '../../../../protocol/contracts/gui-control.js'
import { newId, type ModelRow } from '../../../../store.js'
import { deriveDefaultConversationGuiControlConfig, observedTarget, verificationFileDigest, resolveEffectiveGuiControlPolicy,
  type GuiRoundBroker } from '../../../execution-sandbox/index.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import { computeBotFolderScope, parseBotAssistantOptions } from '../admin/local-bots-admin.js'
import type { ScopeAccess } from '../related-folders.js'
import { isConversationBusy } from './round-job-coordinator.js'
import { BOT_CATALOG_KIND, BOT_CONVERSATION_KIND, BOT_OPTIONS_KIND, BOT_EVIDENCE_KIND, type RoundRuntimeContext } from './round-types.js'

// A retry belongs to the original checkout. A matching folder name alone is insufficient.
export function matchesPreviewCheckout(original: ModelRow, current: ModelRow) {
  return !!original.projectId && !!original.path && !!original.repositoryKey &&
    ['projectId', 'path', 'repositoryKey', 'branch'].every(key => original[key] === current[key]) &&
    (!original.worktreeKey || original.worktreeKey === current.worktreeKey)
}

function record(job: ModelRow) {
  return { kind: 'job', id: String(job.id), payload: encodeDshRecord('job', job) }
}

function updateSource(ctx: RoundRuntimeContext, item: PendingVerification, updatedAt: string) {
  const source = readJob(ctx.store, item.sourceRoundId)
  const bot = asObject(source.bot)
  const progress = bot.browserProgress as BrowserProgress
  const items = progress.items.map(row => row.id === item.id ? item : row)
  return record({ ...source, updatedAt, bot: { ...bot, browserProgress: { ...progress, items } } })
}

// This is a deterministic observation job. It has no prompt runner, editor, shell or general tool dispatcher.
export async function startBrowserVerification(ctx: RoundRuntimeContext, conversation: string, sourceId: string,
  verificationId: string, requestId: string, access: ScopeAccess) {
  const id = opaqueId.parse(conversation)
  const original = readJob(ctx.store, sourceId)
  const bot = asObject(original.bot)
  const assistantId = String(bot.assistantId)
  if (original.kind !== 'botRound' || bot.conversationId !== id || bot.matterId || bot.delegation || bot.delivery ||
      !terminalJobStatus(String(original.status)) || original.status === 'canceled')
    throw new WorkbenchError('CONFLICT', '仅可补验原会话已结束的个人任务。', 409)
  const checkout = asObject(bot.checkout)
  const projectId = String(checkout.projectId ?? '')
  if (!projectId || !ctx.guiControl) throw new WorkbenchError('NOT_READY', '未找到有效工程或浏览器。', 409)
  const gui = ctx.guiControl
  await access(projectId, 'read')
  return ctx.admin.runWithConversationLock(id, assistantId, async () => {
    const live = () => {
      const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, id)
      const catalog = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
      if (ctx.isClosing() || ctx.isStalled?.() || !conv || conv.archived || conv.delegationIsolated || conv.ownerId !== assistantId ||
          !asArray(catalog?.assistants).some(a => a.id === assistantId && !a.archived) ||
          ctx.contextSync?.isConversationInvalidated(id) || !matchesPreviewCheckout(checkout, asObject(conv.checkout)))
        throw new WorkbenchError('FORBIDDEN', '原会话、助手或工程已变化，无法补验。', 403)
      return conv
    }
    const conv = live()
    const previous = ctx.store.jobByRequest(requestId)
    if (previous) {
      const existing = recordedJob(previous)
      const meta = asObject(existing.bot)
      if (meta.conversationId === id && meta.verificationSource === sourceId && meta.verificationId === verificationId) return existing
      throw new WorkbenchError('CONFLICT', '请求标识已用于其他任务。', 409)
    }
    const progress = asObject(readJob(ctx.store, sourceId).bot).browserProgress as BrowserProgress | undefined
    const saved = progress?.items.find(i => i.id === verificationId && i.sourceRoundId === sourceId)
    if (!saved || saved.kind === 'manual') throw new WorkbenchError('CONFLICT', '该页面需要人工核对。', 409)
    if (saved.verificationRoundId && (saved.status === 'passed' || saved.status === 'running')) {
      const prior = readJob(ctx.store, saved.verificationRoundId)
      if (saved.status === 'passed' || !terminalJobStatus(String(prior.status))) return prior
    }
    if (saved.status === 'stale' || saved.status === 'passed' || isConversationBusy(ctx, id) || ctx.handoff?.isDraftingForConversation(id))
      throw new WorkbenchError('CONFLICT', '请核对目标版本或等待当前会话完成。', 409)
    if (saved.specId) {
      const spec = ctx.workbench.spec(saved.specId)
      if (spec.projectId !== projectId || !spec.active)
        throw new WorkbenchError('CONCURRENT_CHANGE', '规格已归档或不再属于原项目。', 409)
    }
    const options = () => parseBotAssistantOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, assistantId))
    const opts = options()
    const scopeKey = JSON.stringify([conv.guiControl, opts.guiControl, opts.folders[projectId]])
    const current = await ctx.admin.checkout(projectId)
    if (!matchesPreviewCheckout(checkout, current)) throw new WorkbenchError('CONCURRENT_CHANGE', '检出或分支已变化。', 409)
    const folder = computeBotFolderScope(opts, projectId, current.path)
    const config = conversationGuiControlConfigSchema.safeParse(conv.guiControl)
    const effective = resolveEffectiveGuiControlPolicy({
      assistantConfig: opts.guiControl, conversationConfig: config.success ? config.data : deriveDefaultConversationGuiControlConfig(opts.guiControl),
      hasBoundValidProject: true, modelSupportsVision: false, forceG0: false,
    })
    if (folder.reason || folder.mode === 'blocked' || !effective.ok || effective.policy.level !== 'G2' ||
        effective.policy.browserProfileMode === 'attach_chrome' || effective.policy.recordVideo || effective.policy.allowedNativeApps.length ||
        (saved.kind === 'prototype' && !effective.policy.allowProjectPrototypePreview) ||
        (saved.kind === 'website' && bot.browserPolicyDigest !== sha256(JSON.stringify([conv.guiControl, opts.guiControl]))))
      throw new WorkbenchError('FORBIDDEN', '当前目录、网站或浏览器配置不允许补验原目标。', 403)
    if (saved.kind === 'website' && effective.policy.browserProfileMode === 'isolated_named' &&
        gui.namedProfileInUse(assistantId, projectId, effective.policy.browserProfileName))
      throw new WorkbenchError('CONFLICT', '浏览器仍在使用中，原任务已保留。请稍后补验。', 409)
    const roots = folder.mode === 'selected' ? Object.keys(folder.directories).map(dir => join(current.path, dir)) : [current.path]
    const file = join(current.path, saved.target)
    const matches = () => saved.kind === 'prototype' ? verificationFileDigest(roots, file) === saved.targetDigest
      : saved.targetDigest === sha256(saved.target)
    if (!matches()) {
      ctx.store.commitEffects({ records: [updateSource(ctx, { ...saved, status: 'stale', reason: '目标已变化' }, new Date().toISOString())] })
      ctx.onChanged?.()
      throw new WorkbenchError('CONCURRENT_CHANGE', '目标已变化，请按当前版本重新核对。', 409)
    }
    const jobId = newId()
    const controller = new AbortController()
    const valid = () => {
      try {
        const fresh = options()
        return !controller.signal.aborted && JSON.stringify([live().guiControl, fresh.guiControl, fresh.folders[projectId]]) === scopeKey
      } catch { return false }
    }
    await access(projectId, 'read')
    if (!valid()) throw new WorkbenchError('FORBIDDEN', '原授权已失效。', 403)
    const now = new Date().toISOString()
    const item: PendingVerification = { ...saved, verificationRoundId: jobId, status: 'running', reason: '正在补充验证' }
    const prompt = '补充验证原轮页面' + (item.expectedText ? '及指定文案' : '')
    const job: ModelRow = {
      id: jobId, requestId, projectId, kind: 'botRound', title: '补充验证', status: 'running', createdAt: now, updatedAt: now,
      roots: [current.path], agentHost: original.agentHost, error: null,
      bot: { conversationId: id, assistantId, assistantName: bot.assistantName, assistantProfile: bot.assistantProfile,
        runtime: bot.runtime, checkout: current, draftVersion: -1, edit: false, grantId: null, accessMode: 'readOnly',
        verificationSource: sourceId, verificationId, prompt },
    }
    ctx.store.commitEffects({ records: [record(job), updateSource(ctx, item, now)], events: [
      { jobId, kind: 'run', payload: { prompt }, createdAt: now },
      { jobId, kind: 'userMessage', payload: { text: prompt }, createdAt: now },
    ] })
    const execute = async () => {
      const observationId = newId()
      let broker: GuiRoundBroker | undefined
      let outcome: PendingVerification['status'] = 'failed'
      let reason = '未取得目标页面的有效证据。'
      try {
        broker = await gui.createRoundBroker({
          jobId, conversationId: id, assistantId, assistantName: String(bot.assistantName), scopeId: projectId,
          verificationOnly: true, checkoutRoot: current.path, effectiveWorkspaceRoots: roots, hasBoundValidProject: true,
          policy: effective.policy, isWorkspaceStillValid: valid,
          reverifyBeforeExecute: () => valid() ? { ok: true } : { ok: false, reason: '授权已失效' },
          requestApproval: async () => ({ decision: 'denied' }), onFatalHostDisconnect: () => controller.abort(),
        })
        await access(projectId, 'read')
        if (!valid() || !matches()) throw new Error('stale')
        const prepared = await broker.invokeTool('cua_browser_prepare',
          item.kind === 'prototype' ? { prototype_file: file } : { url: item.target })
        if (!prepared.ok) {
          reason = prepared.errorCode === 'GUI_LEASE_CONFLICT' ? '浏览器仍在使用中。' : '浏览器暂不可用。'
        } else {
          const url = String(prepared.structured?.previewUrl ?? item.target)
          await access(projectId, 'read')
          const view = await broker.invokeTool('cua_get_browser_state', { include_raw_json: true }, observationId)
          if (observedTarget(view, url, item.expectedText)) {
            outcome = 'passed'
            reason = item.expectedText ? '目标页面及指定文案已核验。' : '目标页面已加载并取得可读内容。'
          }
        }
      } catch { reason = '补验中断，请核对权限与目标。' }
      finally { await broker?.cleanup().catch(() => { outcome = 'failed'; reason = '浏览器回收异常，请核对。' }) }
      const guiEvidence = gui.mediaStore.listEvidenceItems(jobId)
      const evidence = guiEvidence.filter(e => e.jobId === jobId && e.toolCallId === observationId &&
        e.toolName === 'cua_get_browser_state' && e.outcome === 'confirmed').map(e => e.id)
      if (!matches()) { outcome = 'stale'; reason = '目标已变化，原验证已过期。' }
      if (!valid() || (outcome === 'passed' && !evidence.length)) { outcome = 'failed'; reason = '授权失效或验证证据不完整。' }
      const end = new Date().toISOString()
      const status = controller.signal.aborted ? 'canceled' : outcome === 'passed' ? 'completed' : 'failed'
      const result = { ...item, status: outcome, evidence, reason }
      const error = status === 'completed' ? null : { code: 'VERIFICATION_INCOMPLETE', message: reason }
      ctx.store.commitEffects({ records: [
        record({ ...job, status, error, replyExcerpt: reason, updatedAt: end, result: { verification: result } }),
        updateSource(ctx, result, end),
        { kind: BOT_EVIDENCE_KIND, id: jobId, payload: { id: jobId, captured: true, files: [], changeCount: 0, guiEvidence } },
      ], events: [
        { jobId, kind: 'item/completed', createdAt: end, payload: { item: { id: newId(), type: 'agentMessage', text: reason } } },
        { jobId, kind: 'finished', createdAt: end, payload: { status, error } },
      ] })
    }
    const promise = execute().catch(() => {
      if (ctx.isClosing()) return
      const end = new Date().toISOString()
      const reason = '验证结果未完整保存，请核对后重试。'
      ctx.store.commitEffects({ records: [
        record({ ...job, status: 'failed', updatedAt: end, error: { code: 'VERIFICATION_INCOMPLETE', message: reason } }),
        updateSource(ctx, { ...item, status: 'failed', reason }, end),
      ], events: [{ jobId, kind: 'finished', createdAt: end, payload: { status: 'failed' } }] })
    }).finally(() => { ctx.activeJobs.delete(jobId); ctx.onChanged?.() })
    // Shutdown also waits for this promise. A closed store is reconciled at next startup.
    void promise.catch(() => undefined)
    ctx.activeJobs.set(jobId, { jobId, conversationId: id, assistantId, controller, promise, waiters: new Map(), diffs: new Map() })
    ctx.onChanged?.()
    return job
  })
}
