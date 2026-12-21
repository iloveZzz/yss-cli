import { scanManagedContent } from '../../../../kernel/security/sanitize.js'
import { fileOutcome, targetPaths, requestsFileChange, offeredTargets } from '../../../../protocol/contracts/bot-turn-outcome.js'
import { capturePlaybook } from './playbook.js'
import { observationSummary } from './playbook-turn.js'
import { permittedFile } from './operation-intent.js'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { getDefaultAgentRuntimeRegistry } from '../../../agent-runtime/index.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import type { GuiRoundBroker } from '../../../execution-sandbox/index.js'
import { encodeDshRecord, recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { readJob } from '../../../../kernel/storage/local-activities.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import { BotCanvasSnapshotRepository } from '../../infrastructure/canvas-snapshot-repository.js'
import { proposeMemoryCandidate } from '../admin/local-bots-admin.js'
import { asArray, asObject, inputSchema } from '../local-bot-prompt.js'
import {
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  BOT_EVIDENCE_KIND,
  BOT_FIRST_RUN_SHAPING_KIND,
  type ExecuteRoundParams,
  type RoundRuntimeContext,
} from './round-types.js'
import { readFullRoundAgentText, readLatestAgentText } from './turn-context-assembler.js'

/** Full concurrency lock check across all running/waiting/pending/queued Bot rounds (FR-06.2). */
export function hasAnyInFlightBotActivity(ctx: RoundRuntimeContext): { busy: boolean, reason?: string } {
  if (ctx.pendingAccepts.size > 0) {
    return { busy: true, reason: '存在受理核对中的 Bot 任务请求，请稍后再清理。' }
  }
  if (ctx.activeJobs.size > 0) {
    return { busy: true, reason: '存在正在运行的 Bot 对话轮次，请待结束后再清理。' }
  }
  if (ctx.chatMedia && ctx.chatMedia.activeUploadCount > 0) {
    return { busy: true, reason: '存在正在上传的对话图片，请待上传完成后再清理。' }
  }
  const jobs = ctx.jobLedger.listJobs()
  for (const row of jobs) {
    const rec = recordedJob(row)
    if (rec.kind !== 'botRound') continue
    const st = String(rec.status ?? '')
    if (!terminalJobStatus(st)) {
      return { busy: true, reason: `存在未结束的 Bot 轮次（状态：${st}），请待结束后再清理。` }
    }
  }
  return { busy: false }
}

/** FR-04.2: Compute explicit first-run shaping state for an assistant's solo chats (`eligible` | `shaping` | `completed`). */
export function getFirstRunShapingState(
  ctx: RoundRuntimeContext,
  assistantId: string,
): 'eligible' | 'shaping' | 'completed' {
  const stored = ctx.directoryRepo.find(BOT_FIRST_RUN_SHAPING_KIND, assistantId)
  if (stored?.state === 'completed') return 'completed'
  const catalogRaw = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
  const assistant = asArray(catalogRaw?.assistants).find(a => String(a.id) === assistantId)
  if (!assistant) return 'completed'
  const instruction = String(asObject(assistant.settings).instruction ?? '').trim()
  if (instruction.length > 0) return 'completed'
  if (stored?.state === 'shaping') return 'shaping'
  // Check if assistant already has any completed solo chat round
  const soloConvIds = new Set(
    ctx.directoryRepo.list(BOT_CONVERSATION_KIND)
      .filter(c => String(c.ownerId) === assistantId)
      .map(c => String(c.id)),
  )
  for (const row of ctx.jobLedger.listJobs()) {
    const rec = recordedJob(row)
    if (rec.kind !== 'botRound') continue
    const bot = asObject(rec.bot)
    if (bot.delivery || typeof bot.conversationId !== 'string') continue
    if (soloConvIds.has(bot.conversationId) && rec.status === 'completed') return 'completed'
  }
  return 'eligible'
}

/** FR-03.3 / FR-06.1: True if assistant has ANY non-terminal in-flight round across solo chats, channels, delegations, or engineering deliveries/Mandates. */
export function hasAssistantInFlight(ctx: RoundRuntimeContext, assistantId: string): boolean {
  if (ctx.getDelegation()?.hasBlockingForAssistant(assistantId)) return true
  for (const [, convId] of ctx.pendingAccepts) {
    const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
    if (conv && (String(conv.ownerId) === assistantId || String(asObject(conv.draft).assistantId ?? '') === assistantId)) {
      return true
    }
  }
  for (const run of ctx.activeJobs.values()) {
    const jobRow = ctx.jobLedger.findJob(run.jobId)
    if (jobRow && String(asObject(recordedJob(jobRow).bot).assistantId ?? '') === assistantId) return true
  }
  for (const row of ctx.jobLedger.listJobs()) {
    const rec = recordedJob(row)
    if (terminalJobStatus(String(rec.status ?? ''))) continue
    const bot = asObject(rec.bot)
    if (String(bot.assistantId ?? '') === assistantId) return true
    // Also check delivery/mandate rounds referencing this assistant
    if (bot.delivery && String(asObject(bot.delivery).assistantId ?? '') === assistantId) return true
  }
  return false
}

/** FR-02.3 / FR-03.2: True whenever conversation has an active, pending-accept, waiting-input, or handoff-drafting round. */
export function isConversationBusy(ctx: RoundRuntimeContext, conversationId: string): boolean {
  if (ctx.handoff?.isDraftingForConversation(conversationId)) return true
  for (const cid of ctx.pendingAccepts.values()) {
    if (cid === conversationId) return true
  }
  for (const run of ctx.activeJobs.values()) {
    if (run.conversationId === conversationId) return true
  }
  for (const row of ctx.jobLedger.listJobsByConversationId(conversationId)) {
    const rec = recordedJob(row)
    if (rec.kind !== 'botRound') continue
    const bot = asObject(rec.bot)
    if (bot.delivery || bot.conversationId !== conversationId) continue
    if (!terminalJobStatus(String(rec.status ?? ''))) return true
  }
  return false
}

/** FR-03.3 / FR-06.1: True ONLY if this channel's own conversations have a non-terminal in-flight round. */
export function hasChannelInFlight(ctx: RoundRuntimeContext, channelId: string): boolean {
  const channelConvIds = new Set(
    ctx.directoryRepo.list(BOT_CONVERSATION_KIND)
      .filter(c => String(c.ownerId) === channelId)
      .map(c => String(c.id)),
  )
  for (const cid of channelConvIds) {
    if (isConversationBusy(ctx, cid)) return true
  }
  return false
}

/** Recover only recorded outcomes. An ACP acknowledgement alone is not a model receipt. */
function recoverGuidance(ctx: RoundRuntimeContext, jobId: string) {
  const items = new Map<string, ModelRow>()
  let cursor = 0
  for (;;) {
    const page = ctx.store.jobEvents(jobId, cursor)
    for (const event of page.items) {
      const p = asObject(event.payload)
      if (typeof p.steerId !== 'string') continue
      if (event.kind === 'botSteerSubmitted' && p.host === 'opencode') {
        items.set(p.steerId, { steerId: p.steerId, requestId: p.requestId, text: p.text, status: 'unknown' })
      } else if (event.kind === 'botSteerDegradedToQueue' || event.kind === 'botSteerRejected') {
        items.delete(p.steerId)
      } else if (event.kind === 'botSteerStatus') {
        const item = items.get(p.steerId)
        if (item && item.requestId === p.requestId) item.status = p.status
      }
    }
    if (!page.hasMore || !page.items.length) break
    cursor = page.nextAfter
  }
  return [...items.values()].map(({ text, ...item }) => item.status === 'unused' ? { ...item, text } : item)
}

/** Reconcile stale running normal Bot rounds after process restart and clear leftover temp CWDs. */
export function startupReconcileRounds(ctx: RoundRuntimeContext): void {
  const now = new Date().toISOString()
  for (const row of ctx.jobLedger.listJobs()) {
    const rec = recordedJob(row)
    if (rec.kind !== 'botRound') continue
    const bot = asObject(rec.bot)
    if (bot.delivery) continue
    const progress = asObject(bot.browserProgress)
    const interrupted = asArray(progress.items).some(item => item.status === 'running')
    if (interrupted) {
      const items = asArray(progress.items).map(item => item.status === 'running'
        ? { ...item, status: 'pending', reason: '工作台重启，补验中断' } : item)
      bot.browserProgress = { ...progress, state: 'released', items }
      ctx.store.commitEffects({ records: [{ kind: 'job', id: String(rec.id), payload: encodeDshRecord('job', rec) }] })
    }
    if (terminalJobStatus(String(rec.status ?? ''))) continue
    const jobId = String(rec.id)
    ctx.structuredInputs?.expireForJob(jobId, 'service_cold_restart')
    const approval = asObject(bot.writeApproval)
    const pendingApproval = approval.status === 'pending' || approval.status === 'checking'
    const guidance = asObject(bot.runtime).host === 'opencode' ? recoverGuidance(ctx, jobId) : []
    const nextJob: ModelRow = {
      ...rec,
      ...(guidance.length ? { result: { ...asObject(rec.result), guidance } } : {}),
      ...(pendingApproval
        ? { bot: { ...bot, writeApproval: { ...approval, status: 'invalidated', message: '工作台已重启，原写入请求失效。' } } }
        : {}),
      status: 'interrupted',
      updatedAt: now,
      error: { code: 'INTERRUPTED', message: '工作台重启，本轮执行已中断。' },
    }
    const hasEvidence = ctx.directoryRepo.has(BOT_EVIDENCE_KIND, jobId)
    ctx.store.commitEffects({
      records: [
        { kind: 'job', id: jobId, payload: encodeDshRecord('job', nextJob) },
        ...(!hasEvidence
          ? [{ kind: BOT_EVIDENCE_KIND, id: jobId, payload: { id: jobId, captured: false, files: [] } }]
          : []),
      ],
      events: [
        {
          jobId,
          kind: 'finished',
          payload: { status: 'interrupted', error: { code: 'INTERRUPTED' } },
          createdAt: now,
        },
      ],
    })
    const convId = typeof bot.conversationId === 'string' ? bot.conversationId : ''
    if (convId) {
      const partialReply = readFullRoundAgentText(ctx.store, jobId)
      if (partialReply) {
        new BotCanvasSnapshotRepository(ctx.store).recordRoundCanvases({
          conversationId: convId,
          roundId: jobId,
          roundIndex: typeof bot.roundIndex === 'number' ? bot.roundIndex : 0,
          rawPrompt: String(bot.prompt ?? ''),
          replyText: partialReply,
          assistantId: String(bot.assistantId ?? ''),
          assistantName: String(bot.assistantName ?? '助手'),
          createdAt: now,
        })
      }
    }
  }
  const tmpCwdRoot = join(ctx.store.directory, 'tmp', 'bot-cwd')
  if (existsSync(tmpCwdRoot)) {
    rmSync(tmpCwdRoot, { recursive: true, force: true })
  }
  const tmpTitleRoot = join(ctx.store.directory, 'tmp', 'bot-auto-title')
  if (existsSync(tmpTitleRoot)) {
    rmSync(tmpTitleRoot, { recursive: true, force: true })
  }
}

/** Abort active Bot rounds and wait briefly for temp workspaces and edit servers to close cleanly. */
export async function closeRounds(ctx: RoundRuntimeContext): Promise<void> {
  ctx.setClosing(true)
  ctx.autoTitle.close()
  const runs = [...ctx.activeJobs.values()]
  for (const run of runs) {
    for (const [, waiter] of run.waiters) {
      waiter.reject(new WorkbenchError('CANCELED', '工作台正在关闭。', 409))
    }
    run.waiters.clear()
    run.controller.abort()
  }
  await ctx.home?.close()
  if (runs.length) {
    await Promise.race([
      Promise.allSettled(runs.map(r => r.promise)),
      new Promise<void>(resolve => setTimeout(resolve, 2500)),
    ])
  }
}

/** FR-04.2: Converge first-run shaping state (completed on success/explicit stop/output/manual instruction; eligible only on clean failure with zero output and empty instruction). */
export function convergeFirstRunShaping(
  ctx: RoundRuntimeContext,
  assistantId: string,
  jobId: string,
  finalStatus: string,
): void {
  const catRaw = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
  const curBot = asArray(catRaw?.assistants).find(a => String(a.id) === assistantId)
  const curInstruction = String(asObject(curBot?.settings).instruction ?? '').trim()
  const producedOutput = readLatestAgentText(ctx.store, jobId).trim().length > 0
  const shouldComplete = finalStatus === 'completed' || finalStatus === 'canceled' || producedOutput || curInstruction.length > 0
  ctx.directoryRepo.save(BOT_FIRST_RUN_SHAPING_KIND, assistantId, {
    state: shouldComplete ? 'completed' : 'eligible',
    reason: shouldComplete ? finalStatus : 'transient_failure_no_output',
    updatedAt: new Date().toISOString(),
  })
}

export function finalizeRound(
  ctx: RoundRuntimeContext,
  input: {
    params: ExecuteRoundParams
    finalStatus: string
    finalError: { code: string, message: string } | null
    resultPayload: ModelRow | null
    guiBroker?: GuiRoundBroker
  },
): void {
  const { params, finalStatus, finalError, guiBroker } = input
  const { jobId, convId, assistantId, nextRoundCount, diffs } = params

  if (ctx.isClosing()) {
    ctx.activeJobs.delete(jobId)
    if (params.isFirstRunShaping) {
      convergeFirstRunShaping(ctx, assistantId, jobId, finalStatus)
    }
    return
  }

  let resultPayload = input.resultPayload
  const endAt = new Date().toISOString()
  const files = [...diffs.values()].map(diff => ({
    path: diff.path,
    ...(diff.mixed ? { mixed: true } : {}),
    ...(diff.restored ? { restored: true } : {}),
    ...(diff.hidden ? { hidden: true } : {}),
    ...(diff.binary ? { binary: true } : {}),
    ...(diff.later ? { later: true } : {}),
    before: diff.before,
    after: diff.after,
    beforeDigest: diff.beforeDigest,
    afterDigest: diff.afterDigest,
    truncated: diff.beforeTruncated || diff.afterTruncated,
  }))
  const guiEvidenceIndex = guiBroker && ctx.guiControl
    ? ctx.guiControl.mediaStore.listEvidenceItems(jobId)
    : []
  const unresolved = new Set(params.uncertainWrites)
  for (const file of files) if (file.mixed) unresolved.add(file.path)
  const capturedEvidence: ModelRow = {
    ...ctx.directoryRepo.find(BOT_EVIDENCE_KIND,jobId),
    id: jobId,
    captured: !unresolved.size,
    ...(!unresolved.size ? capturePlaybook(ctx, params) : {}),
    changeCount: unresolved.size ? null : files.filter(f => f.beforeDigest !== f.afterDigest).length,
    ...(unresolved.size ? { uncertainPaths: [...unresolved] } : {}),
    files,
    ...(guiEvidenceIndex.length > 0 ? { guiEvidence: guiEvidenceIndex } : {}),
  }

  if (params.playbookAutomatic && resultPayload) resultPayload.observationSummary = unresolved.size
    ? '写入结果尚未核实，未采信本轮结果' : observationSummary(params)

  const memoryCandidate =
    !params.isChannel && !params.delegation && !params.receivingSummary && !params.matterId && finalStatus === 'completed' &&
    !ctx.contextSync?.isConversationInvalidated(convId)
      ? proposeMemoryCandidate(ctx.store, assistantId, convId, jobId, params.rawPrompt, ctx.memoryFacts, ctx.directoryRepo, params.boundProjectId)
      : false
  if (resultPayload) {
    resultPayload = { ...resultPayload, memoryCandidate }
  } else if (memoryCandidate) {
    resultPayload = { memoryCandidate }
  }

  const drainedSteers = getDefaultAgentRuntimeRegistry()
    .drainUnconsumedSteers(params.host, jobId)
    .map((s) => ({
      ...s,
      conversationId: convId,
      jobId,
    }))
  const hasUnconsumedSteers = drainedSteers.length > 0
  const active = ctx.activeJobs.get(jobId)
  const guidance = [...active?.openCodeGuidance ?? []].map(([steerId, guide]) => ({
    steerId, requestId: guide.requestId, status: guide.status,
    ...(guide.status === 'unused' ? { text: guide.text } : {}),
  }))
  const steerUnconfirmed = Boolean(active?.pendingSteerRequestId) || guidance.some(item => item.status === 'unknown')
  if (guidance.length) resultPayload = { ...resultPayload, guidance }

  const finalReplyText = readLatestAgentText(ctx.store, jobId)
  const fullRoundReplyText = readFullRoundAgentText(ctx.store, jobId)
  const latestRow = ctx.jobLedger.findJob(jobId)
  if (latestRow) {
    const latest = recordedJob(latestRow)
    const latestBot = asObject(latest.bot)
    const limits = active?.restrictions ?? []
    const limited = limits.some(rule => rule.readOnly)
    const noPush = limits.some(rule => rule.noPush)
    const noCommit = limits.some(rule => rule.noCommit)
    const restricted = limits.some(rule => rule.denied.length || rule.only || rule.commitFiles.length)
    const priorFacts = asObject(latestBot.operations).facts
    const effective = params.operations && (limited || noCommit || noPush || restricted) ? {
      ...asObject(latestBot.operations),
      readOnly: limited || params.accessMode === 'readOnly',
      commit: !limited && !noCommit && asObject(latestBot.operations).commit === true,
      push: !limited && !noPush && params.operations.push,
      noCommit: noCommit || params.operations.noCommit,
      facts: Array.isArray(priorFacts) ? priorFacts.filter(path =>
        typeof path === 'string' && limits.every(rule => permittedFile(rule, path))) : [],
    } : null
    const prompt = String(latestBot.prompt ?? '')
    const activity = ctx.store.fileActivityEvents(jobId)
    const failurePaths = activity.filter(e => e.kind === 'agentFileWriteFailed')
      .map(e => e.payload.receiptPath ?? e.payload.path).map(path => typeof path === 'string' ? path : undefined)
    const wantsFiles = requestsFileChange(prompt) || asObject(latestBot.turnPolicy).action === 'edit'
    const targets = wantsFiles ? targetPaths(prompt) : []
    // An offered draft can be selected for preparation, never for automatic execution.
    if (!targets.length && !files.length) targets.push(...offeredTargets(prompt, finalReplyText))
    const compared = [...params.comparedFiles ?? []].filter(([path]) => !diffs.has(path))
      .map(([path, digest]) => ({ path, beforeDigest: digest, afterDigest: digest }))
    // Home receipts qualify paths with a member and checkout identity. Only an event
    // in the bound checkout can settle a plain target from the original request.
    const homeTargets = new Set<string>()
    if (params.home && params.checkoutRoot && params.boundProjectId) {
      for (const { kind, payload } of activity) {
        if (payload.projectId !== params.boundProjectId || payload.checkout !== params.checkoutRoot ||
            typeof payload.receiptPath !== 'string' || typeof payload.path !== 'string') continue
        if (kind === 'agentFileWriteFailed' || (kind === 'agentFileWritten' && diffs.has(payload.receiptPath)))
          homeTargets.add(payload.path)
      }
    }
    const outcome = fileOutcome([...files, ...compared], failurePaths, [...unresolved],
      targets.filter(path => !homeTargets.has(path)))
    const settledJob: ModelRow = {
      ...latest,
      bot: {
        ...latestBot,
        fileOutcome: outcome,
        ...(effective ? { operations: effective } : {}),
        ...(limited ? { accessMode: 'readOnly' } : {}),
        ...(limited || effective ? {
          accessReason: limited ? '轮中指令已收紧为只读，原写入记录保留' :
            noCommit ? '本轮禁止提交' : noPush ? '本轮禁止推送' : '本轮已限制文件范围',
        } : {}),
      },
      status: finalStatus,
      updatedAt: endAt,
      // GAP-08: Persist reply excerpt on settled job for fast FTS5 full-text search.
      replyExcerpt: finalReplyText.slice(0, 4000),
      result: resultPayload,
      error: finalError,
    }
    ctx.store.commitEffects({
      records: [
        { kind: 'job', id: jobId, payload: encodeDshRecord('job', settledJob) },
        { kind: BOT_EVIDENCE_KIND, id: jobId, payload: capturedEvidence },
      ],
      events: [
        {
          jobId,
          kind: 'finished',
          payload: {
            status: finalStatus,
            ...(finalError ? { error: finalError } : {}),
            ...(hasUnconsumedSteers ? { unconsumedSteers: drainedSteers } : {}),
          },
          createdAt: endAt,
        },
      ],
    })
    if (finalStatus === 'completed' && params.boundProjectId && !ctx.contextSync?.isConversationInvalidated(convId))
      void ctx.botSearch?.completeMemoryAnswer(convId+':'+jobId,finalReplyText,params.boundProjectId,
        params.isChannel ? undefined : assistantId)
    if (hasUnconsumedSteers) {
      ctx.onUnconsumedSteers?.(drainedSteers)
    }
    if (fullRoundReplyText && !params.receiptTransfer) {
      new BotCanvasSnapshotRepository(ctx.store).recordRoundCanvases({
        conversationId: convId,
        roundId: jobId,
        roundIndex: nextRoundCount,
        rawPrompt: params.rawPrompt,
        replyText: fullRoundReplyText,
        assistantId,
        assistantName: String(latestBot.assistantName ?? '助手'),
        createdAt: endAt,
      })
    }
  }

  // FR-05.1: Deterministic zero-LLM episodic work log write (Fail-Closed secret scan inside service).
  if (!params.matterId) ctx.episodicLog?.record({
    scopeKind: params.isChannel ? 'channel' : 'solo',
    assistantId,
    channelId: params.channelId,
    conversationId: convId,
    projectId: params.boundProjectId,
    roundId: jobId,
    title: params.convTitle || params.rawPrompt.slice(0, 60),
    summary: finalStatus === 'completed'
      ? (finalReplyText || params.rawPrompt).slice(0, 240)
      : '',
    filesChangedCount: files.length,
    outcome: (finalStatus === 'completed' || finalStatus === 'canceled' || finalStatus === 'interrupted')
      ? finalStatus
      : 'failed',
  })
  // FR-03.2: Mark any active handoffReady draft for this conversation as regular stale (`handoffStaleRegular`).
  ctx.handoff?.onConversationRoundAdded(convId)

  ctx.activeJobs.delete(jobId)
  if (params.isFirstRunShaping) {
    convergeFirstRunShaping(ctx, assistantId, jobId, finalStatus)
  }
  // Only an explicitly sent, pinned channel supplement can start a single follow-up.
  if (!params.delegation && ctx.queuedNotes) {
    const pendingBrowser = !!guiBroker?.browserProgress?.items.some(item => item.status !== 'passed')
    const settled = ctx.queuedNotes.onConversationRoundFinished(convId, { jobId,
      succeeded: finalStatus === 'completed' && !hasUnconsumedSteers && !steerUnconfirmed && !unresolved.size,
      isHeartbeatRound: false,
      channelAssistantId: params.isChannel ? assistantId : undefined,
      prohibitAutoContinue: params.fromQueuedNote || params.receivingSummary || pendingBrowser,
      reason: steerUnconfirmed ? '轮中指令送达待核对，已暂停自动接续。'
        : hasUnconsumedSteers ? 'unconsumed_steer_paused_auto_continue' : finalStatus,
    })
    if (settled.action === 'auto_continue' && settled.combinedPrompt) {
      const liveConv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
      const note = settled.notes[0]!
      if (liveConv && liveConv.archived !== true && !ctx.contextSync?.isConversationInvalidated(convId) &&
          (!note.taskAccess || note.taskAccess.conversationId === convId &&
            (asObject(liveConv.checkout).projectId ?? null) === note.projectId && params.projectAccess)) {
        const liveDraft = asObject(liveConv.draft)
        const requestId = `qsend_${note.id}`
        void ctx.startRound(
          convId,
          {
            requestId,
            prompt: settled.combinedPrompt,
            expectedRuntime: asObject(latestRow && recordedJob(latestRow).bot).requestedRuntime,
            assistantId,
            version: Number(liveConv.version ?? 0),
            draftVersion: Number(liveDraft.version ?? 0),
            grantId: null,
          },
          { fromQueuedNote: true, taskAccess: note.taskAccess, workspaceAccess: params.projectAccess, queuedDeliveryTag: note.channelDeliveryTag },
        ).catch((err) => {
          if (ctx.store.jobByRequest(requestId)) return
          const msg = err instanceof Error ? err.message : String(err)
          ctx.queuedNotes?.revertConsumedToRetained(settled.notes.map(n => n.id), `自动接续未能启动：${msg}`)
        })
      } else {
        ctx.queuedNotes.revertConsumedToRetained(settled.notes.map(n => n.id), '原会话或工程访问已变更，已保留未消费条目。')
      }
    }
  }
  const delegation = ctx.getDelegation()
  if (delegation) {
    void delegation.onRoundSettled({
      conversationId: convId,
      jobId,
      status: finalStatus,
      delegationId: params.delegation?.delegationId ?? null,
      errorText: finalError?.message ?? null,
      changedFiles: files.map(f => f.path),
    })
  }
  ctx.onChanged?.()
}

/** Cancel an active job (`POST /api/jobs/:id/cancel`). */
export function cancelRoundJob(ctx: RoundRuntimeContext, jobId: string): ModelRow {
  const id = opaqueId.parse(jobId)
  const job = readJob(ctx.store, id, true)
  if (terminalJobStatus(String(job.status ?? ''))) {
    return job
  }
  const active = ctx.activeJobs.get(id)
  if (active) {
    const now = new Date().toISOString()
    const nextJob: ModelRow = { ...job, status: 'stopping', updatedAt: now }
    ctx.store.commitEffects({
      records: [{ kind: 'job', id, payload: encodeDshRecord('job', nextJob) }],
    })
    for (const [, waiter] of active.waiters) {
      waiter.reject(new WorkbenchError('CANCELED', '本轮已被取消。', 409))
    }
    active.waiters.clear()
    ctx.structuredInputs?.expireForJob(id, 'stopped_by_user')
    active.controller.abort()
    ctx.onChanged?.()
    return nextJob
  }
  const deliveryCanceled = ctx.onCancelDelivery?.(id)
  if (deliveryCanceled) {
    ctx.onChanged?.()
    return deliveryCanceled
  }
  return job
}

/** Submit an answer for a waiting question input (`POST /api/jobs/:id/input`). */
export function answerRoundInput(
  ctx: RoundRuntimeContext,
  jobId: string,
  body: unknown,
  homeOwner = false,
  canApproveGui = homeOwner,
  actorLabel = homeOwner ? '桌面端' : '本机浏览器',
  recheckMobile?: () => void,
): ModelRow {
  const id = opaqueId.parse(jobId)
  const parsed = inputSchema.parse(body)
  const job = readJob(ctx.store, id, true)
  const bot = asObject(job.bot)
  if (bot.homeWorkspace === true && !homeOwner) {
    throw new WorkbenchError('FORBIDDEN', 'Home 会话的答复请从本机工作台办理。', 403)
  }
  const approval = asObject(bot.writeApproval)
  const isWriteApproval = approval.id === parsed.requestId
  if (isWriteApproval && approval.scoped && (!canApproveGui || recheckMobile)) {
    throw new WorkbenchError('FORBIDDEN','请在桌面或本机浏览器原话题核对并确认。',403)
  }
  if (isWriteApproval && parsed.value === 'allow' && typeof bot.matterId === 'string') {
    const item = ctx.matters?.service.require(bot.matterId)
    const round = item?.rounds.find(r => r.jobId === jobId)
    if (!round || item?.writeHolds?.some(h => h.role === 'all' || h.actors.includes(round.assistantId))) {
      throw new WorkbenchError('CONFLICT', '当前事项已停写或轮次已变化，原审批不能放行。', 409)
    }
  }
  const guiApproval = asObject(bot.guiApproval)
  const isGuiApproval = guiApproval.id === parsed.requestId
  if (isGuiApproval && !canApproveGui) {
    throw new WorkbenchError(
      'FORBIDDEN',
      '桌面与浏览器控制单次审批或人工浏览器接管仅允许本机桌面（owner）或本机浏览器（local）操作，DSH 入口不可代办。',
      403,
    )
  }
  if (isGuiApproval && guiApproval.status !== 'pending') {
    const settledMatch =
      guiApproval.answer === parsed.value ||
      (guiApproval.status === 'approved' && parsed.value === 'allow') ||
      (guiApproval.status === 'denied' && parsed.value === 'deny')
    if (settledMatch) return job
    const resolvedBy = typeof guiApproval.resolvedBy === 'string' && guiApproval.resolvedBy ? guiApproval.resolvedBy : '桌面端'
    const resolvedAnswer = String(guiApproval.answer ?? (guiApproval.status === 'approved' ? 'allow' : 'deny'))
    const attemptedLabel = parsed.value === 'deny' ? '拒绝' : '批准'
    const resolvedLabel = resolvedAnswer === 'allow' ? '批准' : '拒绝'
    throw new WorkbenchError(
      'CONFLICT',
      `你的${attemptedLabel}未生效：该桌面控制审批已由${resolvedBy}先行${resolvedLabel}，请核对当前执行进展。`,
      409,
      { oppositeDecision: 'true', resolvedBy, resolvedAnswer, attemptedAnswer: String(parsed.value) },
    )
  }
  if (isGuiApproval && parsed.value !== 'allow' && parsed.value !== 'deny') {
    throw new WorkbenchError('INVALID_INPUT', '请选择继续/批准或放弃/拒绝。')
  }
  if (isWriteApproval && approval.answer != null) {
    if (approval.answer === parsed.value) return job
    const resolvedBy = typeof approval.resolvedBy === 'string' && approval.resolvedBy ? approval.resolvedBy : '桌面端'
    const resolvedAnswer = String(approval.answer)
    const attemptedLabel = parsed.value === 'deny' ? '拒绝' : '批准'
    const resolvedLabel = resolvedAnswer === 'allow' ? '批准' : '拒绝'
    throw new WorkbenchError(
      'CONFLICT',
      `你的${attemptedLabel}未生效：该写入审批已由${resolvedBy}先行${resolvedLabel}，请核对当前执行进展。`,
      409,
      { oppositeDecision: 'true', resolvedBy, resolvedAnswer, attemptedAnswer: String(parsed.value) },
    )
  }
  if (isWriteApproval && parsed.value !== 'allow' && parsed.value !== 'deny') {
    throw new WorkbenchError('INVALID_INPUT', '请选择允许本轮写入或继续只读。')
  }
  if (terminalJobStatus(String(job.status ?? ''))) {
    throw new WorkbenchError('CONFLICT', '当前任务已结束。', 409)
  }
  const active = ctx.activeJobs.get(id)
  const waiter = active?.waiters.get(parsed.requestId)
  if (!active || !waiter) {
    throw new WorkbenchError('NOT_FOUND', '没有等待答复的请求。', 404)
  }
  const convSession = ctx.contextSync?.getSession(active.conversationId)
  if (convSession?.invalidatedNeedsFresh || convSession?.waitingRoundInvalidated) {
    throw new WorkbenchError('CONFLICT', '原会话已因敏感撤回或配置变更失效，不可继续作答，请新建干净会话。', 409)
  }
  const now = new Date().toISOString()
  const nextJob: ModelRow = {
    ...job,
    status: active.waiters.size > 1 ? 'waitingInput' : 'running',
    updatedAt: now,
    ...(isWriteApproval ? { bot: { ...bot, writeApproval: { ...approval, status: 'checking', answer: parsed.value, resolvedBy: actorLabel, resolvedAt: now } } } : {}),
    ...(isGuiApproval
      ? {
          bot: {
            ...bot,
            guiApproval: {
              ...guiApproval,
              status: 'checking',
              answer: parsed.value,
              resolvedBy: actorLabel,
              resolvedAt: now,
              recheckNotice: undefined,
              recheckNoticeRedacted: undefined,
            },
          },
        }
      : {}),
  }
  const answerText = typeof parsed.value === 'string' ? parsed.value : JSON.stringify(parsed.value ?? null)
  ctx.store.commitEffects({
    records: [{ kind: 'job', id, payload: encodeDshRecord('job', nextJob) }],
    events: [
      { jobId: id, kind: 'inputResolved', payload: { requestId: parsed.requestId, value: parsed.value }, createdAt: now },
      ...(isWriteApproval || isGuiApproval ? [] : [{ jobId: id, kind: 'botQuestionResult', payload: { requestId: parsed.requestId, answer: answerText, resolvedBy:actorLabel }, createdAt: now }]),
    ],
  })
  // Only the in-process waiter receives this callback. Never serialize a reusable approval.
  waiter.resolve(isGuiApproval && parsed.value === 'allow' && recheckMobile ? recheckMobile : parsed.value)
  if (nextJob.status === 'running') {
    const delegationObj = asObject(bot.delegation)
    if (typeof delegationObj.delegationId === 'string') {
      ctx.getDelegation()?.onChildRoundInputResolved(delegationObj.delegationId, id)
    }
  }
  ctx.onChanged?.()
  return nextJob
}

/** Build workspace read/write/failure/delivery evidence for a Bot round (`GET /api/bots/:id/rounds/:job/evidence`). */
export function buildRoundEvidence(
  ctx: RoundRuntimeContext,
  conversationId: string,
  jobId: string,
): ModelRow {
  const convId = opaqueId.parse(conversationId)
  const id = opaqueId.parse(jobId)
  const job = readJob(ctx.store, id, true)
  const bot = asObject(job.bot)
  if ((job.kind !== 'botRound' && job.kind !== 'bot') || bot.conversationId !== convId) {
    throw new WorkbenchError('NOT_FOUND', '该执行记录不属于当前 Bot 会话。', 404)
  }

  const events = ctx.store.fileActivityEvents(id)
  const reads: string[] = []
  const writes: string[] = []
  const writeFailures: Array<{ path?: string, reason: string }> = []
  const readSet = new Set<string>()
  const writeSet = new Set<string>()
  const receipts = new Map<string, ModelRow[]>()
  const unresolved = new Set<string>()
  const savedUnknown = asObject(bot.fileOutcome).uncertain
  if (Array.isArray(savedUnknown)) for (const path of savedUnknown) {
    if (typeof path === 'string') unresolved.add(path)
  }

  for (const evt of events) {
    const p = typeof evt.payload.receiptPath === 'string' ? { ...evt.payload, path: evt.payload.receiptPath } : evt.payload
    if (evt.kind === 'agentFileRead' && typeof p.path === 'string' && !readSet.has(p.path)) {
      readSet.add(p.path)
      reads.push(p.path)
    } else if (evt.kind === 'agentFileWritten' && typeof p.path === 'string') {
      const chain = receipts.get(p.path) ?? []
      chain.push(p)
      receipts.set(p.path, chain)
      if (writeSet.has(p.path)) continue
      writeSet.add(p.path)
      writes.push(p.path)
    } else if (evt.kind === 'agentFileWriteFailed') {
      if (p.uncertain && typeof p.path === 'string') unresolved.add(p.path)
      writeFailures.push({
        ...(typeof p.path === 'string' ? { path: p.path } : {}),
        reason: typeof p.reason === 'string' ? p.reason : '写入未成功。',
      })
    }
  }

  const stored = ctx.directoryRepo.find(BOT_EVIDENCE_KIND, id)
  const activeRun = ctx.activeJobs.get(id)
  if (Array.isArray(stored?.uncertainPaths)) for (const path of stored.uncertainPaths) {
    if (typeof path === 'string') unresolved.add(path)
  }
  const rawFiles: ModelRow[] = activeRun?.diffs.size && !stored?.captured
      ? [...activeRun.diffs.values()].map(d => ({
          path: d.path, mixed: d.mixed, restored: d.restored, binary: d.binary, hidden: d.hidden, later: d.later,
          before: d.before,
          after: d.after,
          beforeDigest: d.beforeDigest,
          afterDigest: d.afterDigest,
          truncated: d.beforeTruncated || d.afterTruncated,
        }))
      : [...asArray(stored?.files)]

  // A durable receipt may outlive its text snapshots. Require explicit endpoints,
  // including an explicit null for creation or deletion, before counting that file.
  const capturedPaths = new Set(rawFiles.map(f => f.path))
  for (const [path, chain] of receipts) {
    if (capturedPaths.has(path)) continue
    const beforeDigest = chain[0]?.beforeDigest
    const afterDigest = chain.at(-1)?.afterDigest
    if ([beforeDigest, afterDigest].every(d => d === null || (typeof d === 'string' && /^[a-f0-9]{64}$/.test(d))) &&
        (beforeDigest || afterDigest)) rawFiles.push({ path, beforeDigest, afterDigest })
  }

  function visibleText(value: unknown) {
    if (typeof value !== 'string') return null
    return scanManagedContent('bot-evidence', value).clean ? value : '内容包含敏感信息，已隐藏。'
  }
  const files = rawFiles.map(file => {
    const path = String(file.path ?? '')
    const chain = receipts.get(path) ?? []
    const first = chain[0]
    const last = chain.at(-1)
    const mixed = !!file.mixed || chain.some((event, i) => i > 0 &&
      (event.beforeDigest === undefined || event.beforeDigest !== chain[i - 1].afterDigest)) ||
      (first?.beforeDigest !== undefined && first.beforeDigest !== file.beforeDigest) ||
      (last?.afterDigest !== undefined && last.afterDigest !== file.afterDigest)
    const deletion = last?.afterDigest === null && file.afterDigest === null && !!file.beforeDigest
    if (mixed) unresolved.add(path)
    const confirmed = !unresolved.has(path) && writeSet.has(path)
    const changeKind = deletion ? 'deleted' : first?.beforeDigest === null ? 'added' : 'modified'
    const pair = deletion ? last?.pair : first?.pair
    const restored = !mixed && !!file.beforeDigest && file.beforeDigest === file.afterDigest &&
      chain.some(event => event.afterDigest && event.afterDigest !== file.afterDigest)
    return {
      path, changeKind, restored, ...(typeof pair === 'string' && pair ? { pair } : {}), mixed,
      before: file.hidden || !confirmed ? null : visibleText(file.before),
      after: file.hidden || !confirmed ? null : visibleText(file.after),
      beforeDigest: typeof file.beforeDigest === 'string' ? file.beforeDigest : null,
      afterDigest: typeof file.afterDigest === 'string' ? file.afterDigest : null,
      confirmed,
      truncated: file.truncated === true,
    }
  })

  const uncertainPaths = [...unresolved]
  const complete = asObject(bot.runtime).host !== 'opencode' ||
    (stored?.changeCount === files.filter(f => f.beforeDigest !== f.afterDigest).length && writes.length === files.length && files.every(file => file.confirmed && file.afterDigest))
  const captured = stored?.captured === true && !uncertainPaths.length && complete
  const changeCount = captured ? files.filter(file => !file.afterDigest || file.beforeDigest !== file.afterDigest).length : null
  const expectedDelivery = Array.isArray(bot.expectedDelivery)
    ? bot.expectedDelivery.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
    : []

  const report: ModelRow = {
    captured,
    changeCount,
    ...(uncertainPaths.length ? { uncertainPaths } : {}),
    reads,
    writes,
    writeFailures,
    files,
  }
  if (captured || job.status === 'interrupted') report.observations = asArray(stored?.observations)
    .map(({scenario,steps,actual,environment,kind,outcome,limits,version,head,clauses}) =>
      ({scenario,steps,actual,environment,kind,outcome,limits,version,head,clauses}))
  if (expectedDelivery.length > 0) {
    report.delivery = expectedDelivery.map(label => ({
      label,
      state: 'unverified',
      detail: '当前对话轮次未自动校验预期交付物。',
    }))
  }
  return report
}
