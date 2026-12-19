import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { EditServerOptions } from '../../../agent-runtime/index.js'
import {
  inspectWordDocument,
  sanitizeWordOutputName,
  renderWordDocument,
  writeWordDocument,
} from '../../../capability-tools/index.js'
import {
  isPathInsideSensitiveHomeDir,
  type GuiApprovalDecision,
  type GuiApprovalRequestPayload,
  type GuiHandoffWaitHandle,
  type GuiRoundBroker,
} from '../../../execution-sandbox/index.js'
import { encodeDshRecord } from '../../../../kernel/storage/history.js'
import { readJob } from '../../../../kernel/storage/local-activities.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { matchesPreviewCheckout } from './browser-verification.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import {
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  type ExecuteRoundParams,
  type RoundRuntimeContext,
} from './round-types.js'

export async function createRoundGuiBroker(
  ctx: RoundRuntimeContext,
  params: ExecuteRoundParams,
): Promise<GuiRoundBroker | undefined> {
  if (!params.guiPolicy || params.guiPolicy.level === 'G0' || !ctx.guiControl) {
    return undefined
  }

  const { jobId, convId, assistantId, controller, waiters } = params
  const effectiveWorkspaceRoots: string[] = []
  if (params.checkoutRoot && params.folderScope?.mode !== 'blocked') {
    if (params.folderScope?.mode === 'selected') {
      for (const dir of Object.keys(params.folderScope.directories)) {
        effectiveWorkspaceRoots.push(join(params.checkoutRoot, dir))
      }
    } else {
      effectiveWorkspaceRoots.push(params.checkoutRoot)
    }
  }
  if (!params.home?.fileOnly && params.home?.maps?.length) {
    for (const map of params.home.maps) {
      for (const member of map.members) {
        if (member.reason || member.extra) continue
        for (const choice of member.choices) {
          if (
            !choice.denied && choice.active === true &&
            choice.disposition !== 'archived' &&
            choice.disposition !== 'excluded' &&
            choice.root &&
            existsSync(choice.root)
          ) {
            if (choice.allowedDirectories) {
              effectiveWorkspaceRoots.push(...choice.allowedDirectories.map(dir => join(choice.root, dir)))
            } else effectiveWorkspaceRoots.push(choice.root)
          }
        }
      }
    }
  }

  const collecting = params.matterIntent === 'collectEvidence' || (params.delegation && params.matterId &&
    ctx.matters?.service.require(params.matterId).plan?.steps.some(s => s.assistantId === assistantId && s.independent))
  const requestGuiApproval = async (req: GuiApprovalRequestPayload): Promise<GuiApprovalDecision> => {
    if (collecting) return { decision: 'denied', reason: '自动核验仅使用已有授权，超出部分按未测记录。' }
    if (controller.signal.aborted || ctx.isClosing()) {
      return { decision: 'invalidated', reason: '轮次已停止或服务正在退出。' }
    }
    const requestId = newId()
    const now = new Date().toISOString()
    const approvalRecord = {
      id: requestId,
      kind: req.kind,
      toolName: req.toolName,
      reason: req.reason,
      summary: req.summary,
      assistantId,
      assistantName: req.assistantName ?? params.assistantName,
      targetAppName: req.targetAppName,
      targetAppId: req.targetAppId,
      targetWindowTitle: req.targetWindowTitle,
      targetWindowId: req.targetWindowId,
      actionDigest: req.actionDigest,
      targetUrl: req.targetUrl,
      files: req.files,
      status: 'pending',
    }
    const row = readJob(ctx.store, jobId, true)
    ctx.store.commitEffects({
      records: [
        {
          kind: 'job',
          id: jobId,
          payload: encodeDshRecord('job', {
            ...row,
            status: 'waitingInput',
            updatedAt: now,
            bot: { ...asObject(row.bot), guiApproval: approvalRecord },
          }),
        },
      ],
      events: [
        {
          jobId,
          kind: 'inputRequested',
          createdAt: now,
          payload: {
            requestId,
            request: { protocolMethod: 'bot/requestGuiApproval', params: approvalRecord },
          },
        },
        {
          jobId,
          kind: 'botGuiApproval',
          createdAt: now,
          payload: {
            requestId,
            kind: req.kind,
            status: 'waiting',
            title: req.kind === 'cross_boundary_upload' ? '等待确认跨边界文件上传' : '等待单次切前台审批',
            detail: req.summary,
          },
        },
      ],
    })
    if (params.matterId) ctx.matters?.service.updateRound(params.matterId, jobId, { status: 'waiting' })
    if (params.delegation?.delegationId) {
      ctx.getDelegation()?.onChildRoundWaitingInput(
        params.delegation.delegationId,
        req.kind === 'cross_boundary_upload' ? 'guiUpload' : 'guiForeground',
        req.summary || (req.kind === 'cross_boundary_upload' ? '等待确认跨边界文件上传' : '等待单次切前台审批'), jobId,
      )
    }
    ctx.onChanged?.()

    try {
      const answer = await new Promise<unknown>((resolveWait, rejectWait) => {
        const cleanupWait = () => {
          controller.signal.removeEventListener('abort', onAbort)
          waiters.delete(requestId)
        }
        const onAbort = () => {
          cleanupWait()
          rejectWait(new WorkbenchError('CANCELED', '审批等待已取消。', 409))
        }
        waiters.set(requestId, {
          resolve: val => { cleanupWait(); resolveWait(val) },
          reject: err => { cleanupWait(); rejectWait(err) },
        })
        controller.signal.addEventListener('abort', onAbort, { once: true })
      })
      const settle = (status: 'approved' | 'denied' | 'invalidated', detail: string) => {
        const settledNow = new Date().toISOString()
        const curRow = readJob(ctx.store, jobId, true)
        const bot = asObject(curRow.bot)
        const latest = asObject(bot.guiApproval)
        if (latest.id !== requestId) return
        ctx.store.commitEffects({
          records: [{
            kind: 'job', id: jobId,
            payload: encodeDshRecord('job', {
              ...curRow, updatedAt: settledNow,
              bot: { ...bot, guiApproval: { ...latest, status, message: detail } },
            }),
          }],
          events: [{
            jobId, kind: 'botGuiApproval', createdAt: settledNow,
            payload: {
              requestId, kind: req.kind, status,
              title: req.kind === 'cross_boundary_upload' ? '等待确认跨边界文件上传' : '等待单次切前台审批',
              detail,
            },
          }],
        })
        ctx.onChanged?.()
      }
      if (typeof answer === 'function' && req.kind === 'single_foreground') {
        return {
          decision: 'approved',
          mobile: {
            recheck: () => answer(),
            settle: (ok, detail) => settle(ok ? 'approved' : 'invalidated', detail),
          },
        }
      }
      const approved = answer === 'allow'
      settle(approved ? 'approved' : 'denied',
        approved ? '已批准单次执行' : req.kind === 'cross_boundary_upload' ? '已拒绝上传' : '已拒绝（保持后台）')
      return approved
        ? { decision: 'approved' }
        : { decision: 'denied', reason: req.kind === 'cross_boundary_upload' ? '已拒绝上传' : '已拒绝（保持后台）' }
    } catch {
      return { decision: 'invalidated', reason: '轮次已停止、断开或服务退出，原审批已失效。' }
    }
  }

  const beginHandoffWait = (
    req: GuiApprovalRequestPayload,
    timeoutMs: number,
  ): GuiHandoffWaitHandle => {
    if (collecting) throw new WorkbenchError('FORBIDDEN', '自动核验不能等待人工接管，请记录未测范围。', 403)
    const requestId = newId()
    const createdAt = new Date().toISOString()
    let currentRecord: ModelRow = {
      id: requestId,
      kind: req.kind,
      toolName: req.toolName,
      reason: req.reason,
      summary: req.summary,
      assistantId,
      assistantName: req.assistantName ?? params.assistantName,
      targetUrl: req.targetUrl,
      handoffCategory: req.handoffCategory,
      browserMode: req.browserMode,
      profileName: req.profileName,
      persistenceLabel: req.persistenceLabel,
      sanitizedUrl: req.sanitizedUrl,
      userActionHint: req.userActionHint,
      thumbnailMediaFile: req.thumbnailMediaFile,
      expiresAt: req.expiresAt,
      recordingSealedNote: req.recordingSealedNote,
      executionCarrier: req.executionCarrier,
      triggerSource: req.triggerSource,
      status: 'pending',
    }
    const deadlineMs = Date.now() + Math.max(1000, timeoutMs)

    const writeState = (
      jobStatus: 'waitingInput' | 'running',
      record: ModelRow,
      events: Array<{ jobId: string; kind: string; createdAt: string; payload: ModelRow }>,
    ) => {
      const now = new Date().toISOString()
      const row = readJob(ctx.store, jobId, true)
      ctx.store.commitEffects({
        records: [
          {
            kind: 'job',
            id: jobId,
            payload: encodeDshRecord('job', {
              ...row,
              status: jobStatus,
              updatedAt: now,
              bot: { ...asObject(row.bot), guiApproval: record },
            }),
          },
        ],
        events,
      })
      if (params.matterId) ctx.matters?.service.updateRound(params.matterId, jobId, { status: jobStatus === 'running' ? 'running' : 'waiting' })
      ctx.onChanged?.()
    }

    writeState('waitingInput', currentRecord, [
      {
        jobId,
        kind: 'inputRequested',
        createdAt,
        payload: {
          requestId,
          request: { protocolMethod: 'bot/requestGuiApproval', params: currentRecord },
        },
      },
      {
        jobId,
        kind: 'botGuiApproval',
        createdAt,
        payload: {
          requestId,
          kind: req.kind,
          status: 'waiting',
          title: '人工浏览器接管 · 登录/认证',
          detail: [
            req.persistenceLabel,
            req.sanitizedUrl ? `触发前页面：${req.sanitizedUrl}` : '',
            req.recordingSealedNote,
          ].filter(Boolean).join('；') || req.summary,
        },
      },
    ])

    if (params.delegation?.delegationId) {
      ctx.getDelegation()?.onChildRoundWaitingInput(
        params.delegation.delegationId,
        'guiHandoff',
        req.summary || '等待本机工作台人工完成浏览器登录接管', jobId,
      )
    }

    const waitForAnswer = (): Promise<GuiApprovalDecision> => {
      if (controller.signal.aborted || ctx.isClosing()) {
        return Promise.resolve({ decision: 'invalidated', reason: '轮次已停止或服务正在退出。' })
      }
      const remainingMs = deadlineMs - Date.now()
      if (remainingMs <= 0) {
        return Promise.resolve({ decision: 'timed_out', reason: '人工浏览器接管等待超时。' })
      }
      return new Promise<GuiApprovalDecision>((resolveDecision) => {
        let settled = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const cleanup = () => {
          if (timer) clearTimeout(timer)
          controller.signal.removeEventListener('abort', onAbort)
          waiters.delete(requestId)
        }
        const finish = (dec: GuiApprovalDecision) => {
          if (settled) return
          settled = true
          cleanup()
          resolveDecision(dec)
        }
        const onAbort = () => finish({ decision: 'invalidated', reason: '轮次已停止、断开或服务退出，原接管等待已失效。' })
        timer = setTimeout(() => finish({ decision: 'timed_out', reason: '人工浏览器接管等待超时。' }), remainingMs)
        timer.unref?.()
        waiters.set(requestId, {
          resolve: (val) => {
            if (val === 'allow') finish({ decision: 'approved' })
            else finish({ decision: 'denied', reason: '已放弃接管（转替代方案）' })
          },
          reject: () => finish({ decision: 'invalidated', reason: '接管等待已取消或失效。' }),
        })
        controller.signal.addEventListener('abort', onAbort, { once: true })
      })
    }

    const reopenPending = (notice: string, noticeRedacted: string) => {
      const reopenedNow = new Date().toISOString()
      currentRecord = {
        ...currentRecord,
        status: 'pending',
        answer: undefined,
        recheckNotice: notice,
        recheckNoticeRedacted: noticeRedacted,
      }
      // Emit botGuiApproval event so NDJSON realtime hub immediately pushes updated state to all clients (FE P0-2)!
      writeState('waitingInput', currentRecord, [
        {
          jobId,
          kind: 'botGuiApproval',
          createdAt: reopenedNow,
          payload: {
            requestId,
            kind: req.kind,
            status: 'waiting',
            title: '人工浏览器接管 · 登录/认证',
            detail: noticeRedacted,
          },
        },
      ])
      if (params.delegation?.delegationId) {
        ctx.getDelegation()?.onChildRoundWaitingInput(
          params.delegation.delegationId,
          'guiHandoff',
          noticeRedacted, jobId,
        )
      }
    }

    const settleFinal = (
      status: 'approved' | 'denied' | 'invalidated' | 'timed_out',
      detail: string,
      recordingNote?: string,
    ) => {
      const settledNow = new Date().toISOString()
      const finalAnswer = status === 'approved' ? 'allow' : status === 'denied' ? 'deny' : undefined
      currentRecord = {
        ...currentRecord,
        status,
        ...(finalAnswer !== undefined ? { answer: finalAnswer } : {}),
        message: detail,
        recheckNotice: undefined,
        recheckNoticeRedacted: undefined,
        ...(recordingNote ? { recordingSealedNote: recordingNote } : {}),
      }
      const curRow = readJob(ctx.store, jobId, true)
      const nextJobStatus = curRow.status === 'waitingInput' ? 'running' : String(curRow.status ?? 'running')
      ctx.store.commitEffects({
        records: [
          {
            kind: 'job',
            id: jobId,
            payload: encodeDshRecord('job', {
              ...curRow,
              status: nextJobStatus,
              updatedAt: settledNow,
              bot: { ...asObject(curRow.bot), guiApproval: currentRecord },
            }),
          },
        ],
        events: [
          {
            jobId,
            kind: 'botGuiApproval',
            createdAt: settledNow,
            payload: {
              requestId,
              kind: req.kind,
              status,
              title: '人工浏览器接管 · 登录/认证',
              detail,
            },
          },
        ],
      })
      if (params.matterId) ctx.matters?.service.updateRound(params.matterId, jobId, { status: 'running' })
      if (params.delegation?.delegationId) {
        ctx.getDelegation()?.onChildRoundInputResolved(params.delegation.delegationId, jobId)
      }
      ctx.onChanged?.()
    }

    return { requestId, waitForAnswer, reopenPending, settleFinal }
  }

  const originalConv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
  const guiInputs = (conv: ModelRow | null | undefined) => {
    const opts = ctx.directoryRepo.find('botAssistantOptions', assistantId)
    const parent = params.delegation && params.matterId ? ctx.directoryRepo.find(BOT_CONVERSATION_KIND,params.delegation.rootConversationId) : conv
    const channel = (params.channelId || params.matterId) && asArray(ctx.directoryRepo.find(BOT_CATALOG_KIND,'main')?.channels).find(c=>c.id===parent?.ownerId && !c.archived)
    const settings = asObject(channel && channel.settings)
    return JSON.stringify([parent?.archived, parent?.guiControl, settings.memberIds, settings.unassignedMemberIds, asObject(settings.memberProjects)[assistantId],
      asObject(settings.memberPrototypeProjects)[assistantId], conv?.ownerId, conv?.guiControl, asObject(conv?.checkout).identity, opts?.guiControl, asObject(opts?.folders)[params.boundProjectId ?? '']])
  }
  const initialGui = guiInputs(originalConv)
  return ctx.guiControl.createRoundBroker({
    jobId,
    conversationId: convId,
    conversationTitle: params.convTitle,
    channelId: params.channelId ?? undefined,
    assistantId,
    assistantName: params.assistantName,
    checkoutRoot: params.checkoutRoot ?? undefined,
    scopeId: params.boundProjectId ?? 'solo',
    policy: params.guiPolicy,
    checkRetryAccess: async () => {
      if (!params.boundProjectId) return
      await params.projectAccess?.(params.boundProjectId, 'read')
      const current = await ctx.admin.checkout(params.boundProjectId)
      if (!params.checkoutSnapshot || !matchesPreviewCheckout(params.checkoutSnapshot, current))
        throw new WorkbenchError('CONCURRENT_CHANGE', '原工程或分支已变化。', 409)
    },
    hasBoundValidProject: Boolean(params.hasValidCheckout),
    effectiveWorkspaceRoots,
    isWorkspaceStillValid: () => {
      if (controller.signal.aborted || ctx.isClosing()) return false
      if (ctx.contextSync?.isConversationInvalidated(convId)) return false
      const liveConv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
      if (!liveConv || liveConv.archived === true || guiInputs(liveConv) !== initialGui) return false
      return true
    },
    reverifyBeforeExecute: () => {
      if (controller.signal.aborted || ctx.isClosing()) {
        return { ok: false, reason: '轮次已停止或工作台服务正在退出。' }
      }
      if (ctx.contextSync?.isConversationInvalidated(convId)) {
        return { ok: false, reason: '原会话已触发 Category B 敏感撤回失效。' }
      }
      if (params.matterId) {
        try {
          ctx.matters!.assertAccess(params.matterId, assistantId, params.boundProjectId, false)
        } catch {
          return { ok: false, reason: '事项状态、成员或工程访问权限已变化。' }
        }
      }
      const catalogLive = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
      const botLive = asArray(catalogLive?.assistants).find(a => a.id === assistantId && a.archived !== true)
      const convLive = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
      if (!botLive || !convLive || convLive.archived === true || guiInputs(convLive) !== initialGui) {
        return { ok: false, reason: '助手或会话已归档或不存在。' }
      }
      if (params.channelId) {
        const chLive = asArray(catalogLive?.channels).find(c => c.id === params.channelId && c.archived !== true)
        const members = asObject(chLive?.settings).memberIds
        if (!chLive || !Array.isArray(members) || !members.includes(assistantId)) {
          return { ok: false, reason: '频道已归档或助手已移出频道成员。' }
        }
      }
      return { ok: true }
    },
    requestApproval: requestGuiApproval,
    beginHandoffWait,
    onFatalHostDisconnect: (reason) => {
      if (!controller.signal.aborted) {
        controller.abort(new Error(reason))
      }
    },
    traceHooks: {
      onBrowserProgress: progress => {
        const latest = readJob(ctx.store, jobId, true)
        const bot = asObject(latest.bot)
        for (const item of progress.items) {
          if (typeof bot.scopeVersion === 'string') item.scopeVersion = bot.scopeVersion
          const specId = asObject(bot.specChange).specId
          if (typeof specId === 'string') item.specId = specId
        }
        const now = new Date().toISOString()
        ctx.store.commitEffects({
          records: [{ kind: 'job', id: jobId, payload: encodeDshRecord('job', {
            ...latest, updatedAt: now, bot: { ...bot, browserProgress: progress },
          }) }],
          events: [{ jobId, kind: 'botBrowserAvailability', createdAt: now,
            payload: { state: progress.state, pending: progress.items.filter(i => i.status === 'pending').length } }],
        })
        ctx.onChanged?.()
      },
      onPolicyDenied: (ev) => {
        const now = new Date().toISOString()
        ctx.store.commitEffects({
          events: [
            {
              jobId,
              kind: 'botGuiPolicyDenied',
              payload: ev,
              createdAt: now,
            },
          ],
        })
        ctx.onChanged?.()
      },
      onEvidence: (item) => {
        ctx.store.commitEffects({
          events: [
            {
              jobId,
              kind: 'botGuiEvidence',
              payload: item as unknown as ModelRow,
              createdAt: item.createdAt,
            },
          ],
        })
        ctx.onChanged?.()
      },
      onRuntimePermissionLost: (ev) => {
        const now = new Date().toISOString()
        const curRow = readJob(ctx.store, jobId, true)
        const curBot = asObject(curRow.bot)
        ctx.store.commitEffects({
          records: [
            {
              kind: 'job',
              id: jobId,
              payload: encodeDshRecord('job', {
                ...curRow,
                updatedAt: now,
                bot: {
                  ...curBot,
                  guiRuntimePermissionLost: {
                    toolName: ev.toolName,
                    reason: ev.reason,
                    activeMode: ev.activeMode,
                    detectedAt: now,
                  },
                },
              }),
            },
          ],
          events: [
            {
              jobId,
              kind: 'botGuiRuntimePermissionLost',
              payload: ev as unknown as ModelRow,
              createdAt: now,
            },
          ],
        })
        ctx.onChanged?.()
      },
    },
  })
}

export function createWordDocumentBridge(input: {
  controlledWorkspace: boolean
  recordRead: (evt: { path: string, digest: string, bytes: number }) => void
  params: ExecuteRoundParams
  privateCwd: string
  hasCheckout: boolean
  allowedDirs: string[]
  scopeBlocked: boolean
  guiBroker?: GuiRoundBroker
  ensureWriteApproval: (target: { path: string; action: 'write' | 'edit' }, signal: AbortSignal) => Promise<void>
  verifyWriteScope: (path?: string) => Promise<void>
}): Pick<EditServerOptions, 'onReadWordDocument' | 'onWriteWordDocument' | 'workspaceWordOnly'> {
  const { params, privateCwd, hasCheckout, allowedDirs, scopeBlocked, guiBroker, ensureWriteApproval, verifyWriteScope } = input
  if (params.host === 'opencode' && (!hasCheckout || scopeBlocked)) return {}
  const wordStagingDir = guiBroker?.stagingDir ?? join(privateCwd, 'word-staging')
  const wordStagedFiles = new Set<string>()
  const { controlledWorkspace } = input
  const onRead = (path?: string) => {
    if (!controlledWorkspace || !path || !params.checkoutRoot) return
    const rel = relative(params.checkoutRoot, resolve(params.checkoutRoot, path)).split(sep).join('/')
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return
    return (buf: Buffer) => input.recordRead({ path: rel, digest: sha256(buf), bytes: buf.length })
  }

  const realOrResolve = (p: string): string => {
    const abs = resolve(p)
    try {
      if (existsSync(abs)) return realpathSync(abs)
    } catch {
      // fallback to lexical resolve
    }
    return abs
  }
  const isInsideDir = (targetPath: string, dirPath: string): boolean => {
    const normTarget = realOrResolve(targetPath)
    const normDir = realOrResolve(dirPath)
    return normTarget === normDir || normTarget.startsWith(`${normDir}${sep}`)
  }
  const wordWorkspaceRoots = hasCheckout && params.checkoutRoot && !scopeBlocked
    ? (allowedDirs.length > 0
        ? allowedDirs.map(dir => resolve(params.checkoutRoot!, dir))
        : [resolve(params.checkoutRoot)])
    : []

  const resolveSafeWordReadPath = (
    rawPath: string,
  ): { ok: true; resolvedPath: string } | { ok: false; reason: string } => {
    const trimmed = String(rawPath ?? '').trim()
    if (!trimmed) return { ok: false, reason: 'Word 文档路径不能为空。' }
    const candidatePath = isAbsolute(trimmed)
      ? trimmed
      : params.checkoutRoot && hasCheckout
        ? resolve(params.checkoutRoot, trimmed)
        : resolve(wordStagingDir, trimmed)
    if (!existsSync(candidatePath)) {
      return { ok: false, reason: `Word 文件不存在：${trimmed}` }
    }
    const lst = lstatSync(candidatePath)
    if (lst.isSymbolicLink() || !lst.isFile()) {
      return { ok: false, reason: `禁止读取符号链接或非常规文件：${basename(candidatePath)}` }
    }
    const real = realOrResolve(candidatePath)
    if (isPathInsideSensitiveHomeDir(real, homedir())) {
      return { ok: false, reason: `禁止读取宿主机敏感目录下的文件：${basename(real)}` }
    }
    const inDownloads = Boolean(guiBroker && isInsideDir(real, guiBroker.downloadsDir))
    const inStaging = wordStagedFiles.has(real) && isInsideDir(real, wordStagingDir)
    const inWorkspace = wordWorkspaceRoots.some(root => isInsideDir(real, root))
    if (!inDownloads && !inStaging && !inWorkspace) {
      return {
        ok: false,
        reason: `仅允许读取有效工作区、本轮下载目录或本轮暂存目录内的 Word 文档，已拒绝越界路径：${basename(real)}`,
      }
    }
    return { ok: true, resolvedPath: real }
  }

  return {
    workspaceWordOnly: params.host === 'opencode',
    onReadWordDocument: async (docInput) => {
      const safe = resolveSafeWordReadPath(docInput.path)
      if (!safe.ok) return { text: safe.reason, isError: true, errorCode: 'unsafe_path' }
      try {
        const inspected = inspectWordDocument(safe.resolvedPath, {
          onRead: onRead(docInput.path),
          maxChars: docInput.maxChars,
          includeHeadersFooters: docInput.includeHeadersFooters,
          includeComments: docInput.includeComments,
        })
        return { text: inspected.summaryText }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return { text: `读取 Word 文档失败：${msg}`, isError: true, errorCode: 'word_read_failed' }
      }
    },
    onWriteWordDocument: params.host === 'opencode' && params.accessMode === 'readOnly' ? undefined : async (docInput, signal) => {
      let resolvedTemplatePath: string | undefined
      if (docInput.templatePath) {
        const safeTpl = resolveSafeWordReadPath(docInput.templatePath)
        if (!safeTpl.ok) return { text: safeTpl.reason, isError: true, errorCode: 'unsafe_path' }
        resolvedTemplatePath = safeTpl.resolvedPath
      }
      let replacements: Record<string, string> | undefined
      if (docInput.replacementsJson) {
        try {
          const parsed = JSON.parse(docInput.replacementsJson)
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { text: 'replacements_json 必须是 JSON 对象（键值对字符串映射）。', isError: true, errorCode: 'invalid_input' }
          }
          replacements = {}
          for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            if (k.length > 0) replacements[k] = String(v ?? '')
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          return { text: `replacements_json 不是合法 JSON：${msg}`, isError: true, errorCode: 'invalid_input' }
        }
      }

      const targetMode: 'staging' | 'workspace' =
        docInput.outputTarget ?? (hasCheckout && params.accessMode !== 'readOnly' && !guiBroker ? 'workspace' : 'staging')

      if (params.host === 'opencode' && targetMode !== 'workspace') {
        return { text: '本轮仅可写入已授权的工程文件。', isError: true, errorCode: 'unsafe_path' }
      }
      if (targetMode === 'workspace') {
        if (!hasCheckout || !params.checkoutRoot || scopeBlocked) {
          return { text: '当前会话未绑定有效工程工作区，无法写入工作区；请改用 output_target: "staging" 写入本轮暂存目录。', isError: true, errorCode: 'no_checkout' }
        }
        if (params.accessMode === 'readOnly') {
          return { text: '当前会话处于只读权限，禁止向工程工作区写入 Word 文档；若仅用于浏览器上传测试，请使用 output_target: "staging"。', isError: true, errorCode: 'read_only' }
        }
        const rawRel = docInput.outputPath.replace(/\\/g, '/').replace(/^\/+/, '').trim()
        const normalizedRel = rawRel.toLowerCase().endsWith('.docx') ? rawRel : `${rawRel}.docx`
        if (!normalizedRel || normalizedRel.includes('..') || normalizedRel.startsWith('.git/') || normalizedRel === '.git') {
          return { text: `工作区输出路径不安全：${docInput.outputPath}`, isError: true, errorCode: 'unsafe_path' }
        }
        if (allowedDirs.length > 0 && !allowedDirs.some(dir => normalizedRel === dir || normalizedRel.startsWith(`${dir}/`))) {
          return { text: `输出路径不在本轮允许写入的目录范围内：${normalizedRel}`, isError: true, errorCode: 'unsafe_path' }
        }
        const absOut = resolve(params.checkoutRoot, normalizedRel)
        const relCheck = relative(resolve(params.checkoutRoot), absOut)
        if (relCheck.startsWith('..') || isAbsolute(relCheck)) {
          return { text: `输出路径越界工作区：${docInput.outputPath}`, isError: true, errorCode: 'unsafe_path' }
        }
        if (existsSync(absOut) && lstatSync(absOut).isSymbolicLink()) {
          return { text: `禁止覆盖符号链接目标：${normalizedRel}`, isError: true, errorCode: 'unsafe_path' }
        }
        const request = {
          outputPath: absOut,
          templatePath: resolvedTemplatePath,
          replacements,
          contentMarkdown: docInput.contentMarkdown,
          appendMarkdown: docInput.appendMarkdown,
          title: docInput.title,
        }
        if (controlledWorkspace) {
          try {
            const result = renderWordDocument(request, onRead(docInput.templatePath))
            return {
              text: `已写入工作区 Word 文档：${normalizedRel}（${result.bytes} bytes，占位符替换 ${result.replacedCount} 处，新增 ${result.appendedParagraphs} 段 / ${result.appendedTables} 表）。`,
              workspaceWrite: { path: normalizedRel, bytes: result.data },
            }
          } catch {
            return { text: '生成 Word 文档失败，请核对模板和正文。', isError: true, errorCode: 'word_write_failed' }
          }
        }
        if (params.matterId) await verifyWriteScope(normalizedRel)
        if (params.accessMode === 'requestEdit') {
          const effSignal = signal ?? params.controller.signal
          await ensureWriteApproval({ path: normalizedRel, action: 'write' }, effSignal)
          effSignal.throwIfAborted()
        }
        await verifyWriteScope(normalizedRel)
        try {
          const result = writeWordDocument(request)
          if (params.matterId) params.onMatterWrite?.(normalizedRel)
          return {
            text: `已写入工作区 Word 文档：${normalizedRel}（${result.bytes} bytes，占位符替换 ${result.replacedCount} 处，新增 ${result.appendedParagraphs} 段 / ${result.appendedTables} 表）。`,
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          return { text: `生成 Word 文档失败：${msg}`, isError: true, errorCode: 'word_write_failed' }
        }
      }

      // Staging output: isolated temporary directory, auto-cleaned on round exit, zero git pollution
      const safeFileName = sanitizeWordOutputName(docInput.outputPath)
      const stagedOut = join(wordStagingDir, safeFileName)
      try {
        const result = writeWordDocument({
          outputPath: stagedOut,
          templatePath: resolvedTemplatePath,
          replacements,
          contentMarkdown: docInput.contentMarkdown,
          appendMarkdown: docInput.appendMarkdown,
          title: docInput.title,
        })
        const realOut = realOrResolve(result.outputPath)
        wordStagedFiles.add(realOut)
        guiBroker?.registerStagedFile(realOut)
        const lines = [
          `已生成本轮受控暂存 Word 文档（docx，${result.bytes} bytes，占位符替换 ${result.replacedCount} 处，新增 ${result.appendedParagraphs} 段 / ${result.appendedTables} 表）。`,
          `文件路径：${realOut}`,
          guiBroker
            ? `下一步可直接调用 cua_browser_set_input_files({ ref: "<file-input-ref>", files: [${JSON.stringify(realOut)}] }) 执行上传（轮次结束后暂存文件自动清理，不污染工程工作区）。`
            : '该文件位于本轮隔离暂存目录，轮次结束后自动清理；如需保存到工程目录，请指定 output_target: "workspace" 与相对路径。',
        ]
        return { text: lines.join('\n') }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return { text: `生成 Word 文档失败：${msg}`, isError: true, errorCode: 'word_write_failed' }
      }
    },
  }
}
