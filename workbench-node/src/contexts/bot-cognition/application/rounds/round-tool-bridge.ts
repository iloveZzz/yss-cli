import { parseSkillApplication, skillAnswerSchema } from '../../../../protocol/bot-skill-interaction.js'
import { currentSkillDraft, resolveSkillTarget } from './apply-skill-draft.js'
import { retainPatch } from './write-preview.js'
import {
  getDefaultAgentRuntimeRegistry,
  startEditServer,
  type DshFileWriteEvent,
  type EditServerHandle,
} from '../../../agent-runtime/index.js'
import type { GuiRoundBroker } from '../../../execution-sandbox/index.js'
import { encodeDshRecord, recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { readJob } from '../../../../kernel/storage/local-activities.js'
import { WorkbenchError } from '../../../../protocol.js'
import { limitBotPermission } from '../../../../protocol/contracts/bot-access.js'
import { maxPermissionForBotProfile } from '../../../../protocol/contracts/bot-profiles.js'
import { newId, type ModelRow } from '../../../../store.js'
import {
  computeBotFolderScope,
  parseBotAssistantOptions,
} from '../admin/local-bots-admin.js'
import type { ContextUsageSnapshot } from '../bot-context-sync.js'
import { createScopedReadOnlyTools } from '../bot-readonly-tools.js'
import { wantsPlainTextOnly, wantsNoCanvas } from '../../domain/canvas-snapshots.js'
import { asArray, asObject, decodePreview } from '../local-bot-prompt.js'
import { matterTools, prepareMatterPrompt } from '../matters/matter-tools.js'
import { createWordDocumentBridge } from './round-gui-word-bridge.js'
import { createReadOnlyOcrTools } from '../../../capability-tools/index.js'
import {
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  BOT_OPTIONS_KIND,
  openCodeReadOnlyRequest,
  type ExecuteRoundParams,
  type RoundRuntimeContext,
} from './round-types.js'

export interface RoundToolBridgeState {
  editServer: EditServerHandle
  prompt: string
  verifyRecipient?: () => void
  wasQuestionDisconnected: () => boolean
  releaseApprovalClaim: () => void
}

// Match instructions at clause boundaries, not domain labels such as “年龄字段只读”.
function restrictsRoundWrite(value: string) {
  return /(?:^|[，。；,;\n])\s*(?:请|本轮|这次|先)*(?:(?:仅|只)(?:做)?预览|留在话题预览|先别(?:改|写)|不要(?:修改|写入)|禁止(?:修改|写入)|不写入|不落盘|(?:只读|停止|取消)(?:执行|操作|写入|本轮|任务)?(?:$|[，。；,;！!\s]))/u.test(value)
}

export async function startRoundEditServer(input: {
  ctx: RoundRuntimeContext
  params: ExecuteRoundParams
  privateCwd: string
  readSkillsInTurn: Set<string>
  guiBroker?: GuiRoundBroker
  getContextWatermark: () => ContextUsageSnapshot | null
}): Promise<RoundToolBridgeState> {
  const { ctx, params, privateCwd, readSkillsInTurn, guiBroker, getContextWatermark } = input
  const { jobId, convId, assistantId, controller, diffs, waiters } = params

  let clarificationNeeded = params.historyGap === true
  let needsFreshApproval = false
  const applying = parseSkillApplication(params.rawPrompt)
  let previewOnly = /(?:仅起草规格与验收预览|留在话题预览|不写入项目|只做预览|不要写入)/u.test(params.rawPrompt)
  previewOnly ||= restrictsRoundWrite(params.rawPrompt)
  const pendingInteractions = new Set<string>()
  const checkInteractionWrite = () => {
    if (pendingInteractions.size) throw new WorkbenchError('CONFLICT', '请等待当前交互答复后再写入工程。', 409)
    if (previewOnly) throw new WorkbenchError('FORBIDDEN', '本轮仅预览或未确认继续，本次写入已阻止。请勿换路径或使用后台任务重试。', 403)
  }
  let editServer: EditServerHandle | undefined
  let questionDisconnected = false
  let writeApproval: Promise<void> | undefined
  let approvalClaim: { release: () => void } | undefined

  const adapter = getDefaultAgentRuntimeRegistry().get(params.host)
  const verifyScope = async (writing: boolean) => {
    const checkout = params.checkoutSnapshot
    if (!checkout || typeof checkout.projectId !== 'string' || controller.signal.aborted || ctx.isClosing()) {
      throw new WorkbenchError('CANCELED', '本轮写入已失效。', 409)
    }
    const current = await ctx.admin.checkout(checkout.projectId)
    if (params.delegation?.treeRoot) {
      const service = ctx.getDelegation()
      if (!service) throw new WorkbenchError('CANCELED', '委派服务已停止。', 409)
      service.trees.assertRunning(params.delegation.delegationId, params.delegation.treeRoot, params.delegation.attempt, current)
    }
    adapter?.validateTarget?.(ctx.store.directory, params.model)
    const { assistant, channel, conversation, memberIds } = verifyRecipient()
    const options = parseBotAssistantOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, assistantId))
    const scope = computeBotFolderScope(options, current.projectId, current.path)
    const mainId = asObject(conversation?.checkout).projectId
    const effectiveId = params.channelTarget && mainId === params.channelTarget.main
      ? params.channelTarget.explicit ?? ctx.matters?.projectFor(assistantId, params.channelTarget.main, convId) : mainId
    const ceiling = params.host === 'opencode'
      ? limitBotPermission(options.permission, maxPermissionForBotProfile(String(asObject(assistant?.settings).profile)))
      : options.permission
    if (
      !assistant || !conversation || conversation.archived === true ||
      (params.channelId && (!channel || !Array.isArray(memberIds) || !memberIds.includes(assistantId))) ||
      (params.delegation?.treeRoot ? current.managedIdentity !== checkout.managedIdentity : current.identity !== checkout.identity) || effectiveId !== current.projectId || (params.channelTarget && mainId !== params.channelTarget.main) ||
      (writing && limitBotPermission(conversation.permission, ceiling) !== params.accessMode) || scope.reason ||
      scope.mode !== params.folderScope?.mode ||
      JSON.stringify(Object.keys(scope.directories).sort()) !== JSON.stringify(Object.keys(params.folderScope.directories).sort()) ||
      ctx.contextSync?.isConversationInvalidated(convId)
    ) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '检出、权限或目录范围已变化，本轮文件访问已失效。', 409)
    }
    if (controller.signal.aborted || ctx.isClosing()) {
      throw new WorkbenchError('CANCELED', '本轮写入已失效。', 409)
    }
  }
  function verifyRecipient() {
    const catalog = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
    const assistant = asArray(catalog?.assistants).find(bot => bot.id === assistantId && bot.archived !== true)
    const channel = asArray(catalog?.channels).find(row => row.id === params.channelId && row.archived !== true)
    const memberIds = asObject(channel?.settings).memberIds
    const conversation = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
    const runtime = asObject((!params.channelId && conversation?.runtime) || asObject(assistant?.settings).runtime)
    if (adapter?.ordinaryOnly && (runtime.host !== params.host ||
        asObject(runtime.model).provider !== params.model?.provider || asObject(runtime.model).id !== params.model?.id ||
        (runtime.thinkingLevel ?? null) !== params.thinkingLevel)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '本轮接手助手的模型已变化，请重新核对。', 409)
    }
    if (params.host === 'opencode' && (!assistant || !conversation || conversation.archived === true ||
        (params.channelId && (!channel || !Array.isArray(memberIds) || !memberIds.includes(assistantId))) ||
        ctx.contextSync?.isConversationInvalidated(convId) || controller.signal.aborted || ctx.isClosing())) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '会话或接手成员已失效，请重新核对。', 409)
    }
    return { assistant, channel, memberIds, conversation }
  }

  const verifyWriteScope = async (path?: string) => {
    const checkGuidance = () => {
      const guidance = ctx.activeJobs?.get(jobId)?.openCodeGuidance
      if (guidance && [...guidance.values()].some(item => item.status !== 'consumed')) {
        throw new WorkbenchError('CONFLICT', '轮中引导尚未处理。请先核对最新指令，再决定是否修改文件。', 409)
      }
      checkInteractionWrite()
      if (params.host === 'opencode' && ctx.activeJobs?.get(jobId)?.openCodeReadOnly) {
        throw new WorkbenchError('FORBIDDEN', '当前仅允许预览和只读分析。', 403)
      }
    }
    checkGuidance()
    if (params.unknownReceipt || clarificationNeeded) throw new WorkbenchError('CONFLICT', '历史依据或写入回执尚待核对，未允许写入。', 409)
    await verifyScope(true)
    checkGuidance()
    const checkout = params.checkoutSnapshot
    if (params.matterId && (!checkout || !ctx.matters?.canWrite(params.matterId, assistantId,
      String(checkout.projectId), String(checkout.identity), path))) {
      throw new WorkbenchError('FORBIDDEN', '该文件不在事项当前的工程、检出和路径授权内，请先申请并确认增量范围。', 403)
    }
  }

  const requestWriteApproval = async (target: { path: string; action: 'write' | 'edit'; preview?: () => string | undefined }, signal: AbortSignal) => {
    await verifyWriteScope(target.path)
    signal.throwIfAborted()
    const checkout = params.checkoutSnapshot!
    const scope = params.folderScope!
    const requestId = newId()
    const patch = target.preview?.()
    if (applying && !patch) throw new WorkbenchError('CONFLICT', '差异过大或内容不可读，未写入。请拆分材料后重新核对。', 409)
    const releasePreview = retainPatch(jobId, requestId, patch)
    const approval = {
      id: requestId,
      assistantId,
      project: checkout.name,
      branch: checkout.branch,
      head: checkout.head,
      checkoutPath: params.delegation?.treeRoot ?? checkout.path,
      path: target.path,
      action: target.action,
      ...(applying ? { skillRevision: currentSkillDraft(ctx, params, applying).version } : {}),
      directories: scope.mode === 'selected' ? Object.keys(scope.directories) : ['.'],
    }
    const record = (status: string, message?: string) => {
      const row = readJob(ctx.store, jobId, true)
      const now = new Date().toISOString()
      ctx.store.commitEffects({
        records: [{
          kind: 'job',
          id: jobId,
          payload: encodeDshRecord('job', {
            ...row,
            ...(status === 'pending' ? { status: 'waitingInput' } : {}),
            updatedAt: now,
            bot: {
              ...asObject(row.bot),
              ...(status === 'approved' ? { edit: true } : {}),
              writeApproval: {
                ...(status === 'pending' ? {} : asObject(asObject(row.bot).writeApproval)),
                ...approval,
                status,
                ...(message ? { message } : {}),
              },
            },
          }),
        }],
        events: [{
          jobId,
          kind: status === 'pending' ? 'inputRequested' : 'botWriteApproval',
          createdAt: now,
          payload: status === 'pending'
            ? { requestId, request: { protocolMethod: 'bot/requestWrite', params: approval } }
            : { requestId, status, message },
        }],
      })
      if (status === 'pending' && params.matterId) ctx.matters?.service.updateRound(params.matterId, jobId, { status: 'waiting' })
      if (status === 'pending' && params.delegation?.delegationId) {
        ctx.getDelegation()?.onChildRoundWaitingInput(
          params.delegation.delegationId,
          'writeApproval',
          `等待确认写入文件：${target.path}`, jobId,
        )
      }
      ctx.onChanged?.()
    }
    try {
      const answer = await new Promise<unknown>((resolve, reject) => {
        const cleanup = () => {
          controller.signal.removeEventListener('abort', abort)
          signal.removeEventListener('abort', disconnect)
          waiters.delete(requestId)
        }
        const abort = () => {
          cleanup()
          reject(new WorkbenchError('CANCELED', '写入确认已取消。', 409))
        }
        const disconnect = () => {
          questionDisconnected = true
          controller.abort()
        }
        waiters.set(requestId, {
          resolve: value => { cleanup(); resolve(value) },
          reject: cause => { cleanup(); reject(cause) },
        })
        controller.signal.addEventListener('abort', abort, { once: true })
        signal.addEventListener('abort', disconnect, { once: true })
        try { record('pending') } catch (cause) { cleanup(); reject(cause) }
      })
      if (answer !== 'allow') {
        record('denied')
        throw new WorkbenchError('FORBIDDEN', '用户选择继续只读。', 403)
      }
      await verifyWriteScope(target.path)
      if (!params.delegation?.holdsProjectWriteLock && !approvalClaim && !params.writeClaim) {
        if (!ctx.projectWriteClaimAcquirer) throw new WorkbenchError('NOT_READY', '工程写入占用服务不可用。', 503)
        approvalClaim = await ctx.projectWriteClaimAcquirer(String(checkout.path), 'Bot · 本轮写入')
      }
      await verifyWriteScope(target.path)
      signal.throwIfAborted()
      record('approved')
    } catch (cause) {
      if (asObject(asObject(readJob(ctx.store, jobId, true).bot).writeApproval).status !== 'denied') {
        approvalClaim?.release()
        approvalClaim = undefined
        record('invalidated', cause instanceof Error ? cause.message : '写入确认已失效。')
      }
      throw cause
    } finally {
      releasePreview()
    }
  }

  const ensureWriteApproval = async (target: { path: string; action: 'write' | 'edit'; preview?: () => string | undefined }, signal: AbortSignal) => {
    writeApproval ??= requestWriteApproval(target, signal)
    await writeApproval
  }

  const hasCheckout = Boolean(params.checkoutRoot && params.checkoutSnapshot)
  const projectId = String(params.checkoutSnapshot?.projectId ?? '')
  const allowedDirs = params.folderScope?.mode === 'selected' ? Object.keys(params.folderScope.directories) : []
  const scopeBlocked = params.folderScope?.mode === 'blocked'

  const scopedReadOnlyTools = !params.channelMaterials && !params.matterExpert && ctx.botSearch
    ? createScopedReadOnlyTools({
        sessionKey: `${convId}:${jobId}`,
        restrictHistoryToConversation: adapter?.conversationHistoryOnly,
        workbench: ctx.workbench,
        specGovernance: ctx.specGovernance,
        store: ctx.store,
        searchService: ctx.botSearch,
        desktopSearch: params.allowDesktopMemory,
        askMemoryCondition: async (input,signal) => {
          const answer=await askQuestion(input,signal)
          const job=ctx.jobLedger.findJob(jobId)
          if (!job || terminalJobStatus(String(recordedJob(job).status)) || signal.aborted ||
              controller.signal.aborted || ctx.isClosing() || ctx.contextSync?.isConversationInvalidated(convId)) return ''
          return answer
        },
        originalPrompt: params.rawPrompt,
        conversationId: convId, assistantId, matterId: params.matterId, ignoredMemoryIds: params.ignoredMemoryIds,
        scope: params.isChannel && params.channelId
          ? { kind: 'channel', channelId: params.channelId, projectId: params.boundProjectId }
          : { kind: 'solo', assistantId, projectId: params.boundProjectId },
        folderScope: params.folderScope,
        enabledSkills: params.enabledSkills,
        readBundleSkill: ctx.bundleProfiles
          ? (profile, skill, reference) => ctx.bundleProfiles!.readBundleSkill(profile, skill, reference)
          : undefined,
        onMemoryRead: (type, item) => {
          // Track dynamically retrieved items even when prompt assembly skipped them.
          // Session comparisons use the same content-free digest as usedBaseline.
          const seen = type === 'project_fact' ? params.seenProjectFacts : params.seenMemories
          const index = seen.findIndex(old => old.id === item.id)
          if (index < 0) seen.push(item)
          else seen[index] = item
        },
        onSkillRead: (skillId) => {
          readSkillsInTurn.add(skillId)
          ctx.contextSync?.recordSkillRead(convId, skillId)
        },
        onTrace: (evt) => {
          ctx.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'botReadOnlyToolCall',
                payload: evt as unknown as ModelRow,
                createdAt: new Date().toISOString(),
              },
            ],
          })
          ctx.onChanged?.()
        },
      })
    : null

  const askQuestion = async (
    { prompt, reason, options }: { prompt: string, reason: string, options: string[] },
    questionSignal: AbortSignal,
  ) => {
    if (controller.signal.aborted || ctx.isClosing() || questionSignal.aborted) {
      throw new WorkbenchError('CANCELED', '本轮已停止。', 409)
    }
    const latestRow = ctx.jobLedger.findJob(jobId)
    if (!latestRow) {
      throw new WorkbenchError('NOT_FOUND', '任务记录不存在。', 404)
    }
    const current = recordedJob(latestRow)
    if (terminalJobStatus(String(current.status ?? ''))) {
      throw new WorkbenchError('CONFLICT', '当前任务已结束。', 409)
    }
    const requestId = newId()
    const answer = await new Promise<unknown>((resolveWait, rejectWait) => {
      const cleanup = () => {
        controller.signal.removeEventListener('abort', onAbort)
        questionSignal.removeEventListener('abort', onDisconnect)
        waiters.delete(requestId)
      }
      const onAbort = () => {
        cleanup()
        rejectWait(new WorkbenchError('CANCELED', '本轮已被取消。', 409))
      }
      const onDisconnect = () => {
        if (controller.signal.aborted) return
        questionDisconnected = true
        editServer?.disarm()
        controller.abort()
      }

      const askAt = new Date().toISOString()
      const waitingJob: ModelRow = { ...current, status: 'waitingInput', updatedAt: askAt }
      ctx.store.commitEffects({
        records: [{ kind: 'job', id: jobId, payload: encodeDshRecord('job', waitingJob) }],
        events: [
          {
            jobId,
            kind: 'inputRequested',
            payload: {
              requestId,
              request: {
                protocolMethod: 'bot/askQuestion',
                params: {
                  reason,
                  questions: [
                    {
                      question: prompt,
                      options: options.map(label => ({ label })),
                    },
                  ],
                },
              },
            },
            createdAt: askAt,
          },
        ],
      })
      if (params.matterId) ctx.matters?.service.updateRound(params.matterId, jobId, { status: 'waiting' })
      waiters.set(requestId, {
        resolve: (val) => {
          cleanup()
          resolveWait(val)
        },
        reject: (err) => {
          cleanup()
          rejectWait(err)
        },
      })
      controller.signal.addEventListener('abort', onAbort, { once: true })
      questionSignal.addEventListener('abort', onDisconnect, { once: true })
      ctx.onChanged?.()
    })
    if (params.host === 'opencode' && typeof answer === 'string' && openCodeReadOnlyRequest(answer)) previewOnly = true
    return typeof answer === 'string' ? answer : JSON.stringify(answer ?? '')
  }

  const emitHomeEvent = (kind: string, payload: ModelRow) => {
    ctx.store.commitEffects({ events: [{ jobId, kind, payload, createdAt: new Date().toISOString() }] })
    ctx.onChanged?.()
  }

  if (params.matterId) params.onMatterWrite = path => {
    ctx.matters!.service.updateRound(params.matterId!, jobId, { status: 'running', changedFiles: [path] })
  }
  const recordRead = (evt: { path: string, digest: string, bytes: number }) => {
    if (!hasCheckout) return
    ctx.store.commitEffects({
      events: [{ jobId, kind: 'agentFileRead', payload: { projectId, ...evt }, createdAt: new Date().toISOString() }],
    })
    ctx.onChanged?.()
  }
  const wordTools = createWordDocumentBridge({
    recordRead,
    params,
    privateCwd,
    hasCheckout,
    allowedDirs,
    scopeBlocked,
    guiBroker,
    ensureWriteApproval,
    verifyWriteScope,
  })

  const delegation = ctx.getDelegation()
  const caller = {
    home: !!params.home,
    matterId: params.matterId, receivingSummary: params.receivingSummary || params.matterManualSummary,
    conversationId: convId,
    jobId,
    assistantId,
    assistantName: params.assistantName ?? assistantId,
    projectId: params.boundProjectId,
    channelId: params.channelId,
    rootConversationId: params.delegation?.rootConversationId ?? convId,
    rootConversationTitle: params.delegation?.rootConversationTitle ?? params.convTitle,
    rootJobId: params.delegation?.rootJobId ?? jobId,
    traceId: params.delegation?.traceId ?? newId(),
    parentDelegationId: params.delegation?.delegationId ?? null,
    hopDepth: params.delegation?.hopDepth ?? 0,
    ancestorAssistantIds: params.delegation?.ancestorAssistantIds ?? [assistantId],
    parentDeadlineMs: params.delegation?.deadlineMs ?? null,
    get holdsProjectWriteLock() { return params.writeClaim || approvalClaim
      ? params.boundProjectId
      : (params.delegation?.holdsProjectWriteLock ?? null) },
  }
  const base = !adapter?.ordinaryOnly && delegation && !params.fromQueuedNote && !params.fromExternalRequest && !params.matterExpert
    ? delegation.createToolBridge(caller) : undefined
  const delegationTools = adapter?.ordinaryOnly ? undefined : matterTools(ctx, params, base)
  const prompt = await prepareMatterPrompt(ctx, params, caller)

  const assistantOptions = parseBotAssistantOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, assistantId))
  const delegateSkillEntries = Object.entries(assistantOptions.skills)
    .filter(([id, choice]) =>
      choice.name === 'open-code-review-delegate'
      || id === 'open-code-review-delegate'
      || id.endsWith('/open-code-review-delegate'))
  const allowDelegateTools = !params.matterId && !(delegateSkillEntries.length > 0 && delegateSkillEntries.every(([, c]) => c.enabled === false))

  const ocrTools = !adapter?.ordinaryOnly && hasCheckout && params.checkoutRoot && !scopeBlocked
    ? createReadOnlyOcrTools({
        repoRoot: params.checkoutRoot,
        hasScopeRestriction: allowedDirs.length > 0,
        allowDelegateTools,
        allowedPath: (relPath) => {
          if (scopeBlocked) return false
          if (!allowedDirs.length) return true
          return allowedDirs.some(dir => relPath === dir || relPath.startsWith(`${dir}/`))
        },
      })
    : undefined

  editServer = await startEditServer({
    root: params.checkoutRoot ?? privateCwd,
    skipUnchangedWrites: !!applying || params.host === 'opencode',
    textToolErrorCodes: params.host === 'opencode',
    allowFileTools: hasCheckout && !params.home,
    verifyToolAccess: params.matterId ? async () => {
      if (controller.signal.aborted || ctx.isClosing() || ctx.contextSync?.isConversationInvalidated(convId)) {
        throw new WorkbenchError('CANCELED', '事项本轮已失效。', 409)
      }
      ctx.matters!.assertAccess(params.matterId!, assistantId, params.boundProjectId, !!params.matterExpert, params.delegation?.matterInvitationId)
      if (hasCheckout && !scopeBlocked) await verifyScope(false)
    } : params.delegation?.treeRoot ? async () => verifyScope(false) : adapter?.ordinaryOnly ? async () => {
      if (controller.signal.aborted || ctx.contextSync?.isConversationInvalidated(convId)) throw new WorkbenchError('CANCELED', '本轮已失效。', 409)
      if (hasCheckout && !scopeBlocked) await verifyScope(false)
      else adapter.validateTarget?.(ctx.store.directory, params.model)
    } : hasCheckout && !scopeBlocked ? async name => {
      if (name === 'read' || name === 'list_files') await verifyScope(false)
    } : undefined,
    getContextWatermark,
    onContextExcerpt: payload => {
      ctx.store.commitEffects({ events: [{ jobId, kind: 'botContextExcerpt', payload, createdAt: new Date().toISOString() }] })
    },
    ...(!params.channelMaterials && !params.matterExpert && (params.host !== 'opencode' || (hasCheckout && !scopeBlocked)) ? wordTools : {}),
    ...(ocrTools ? { ocrTools } : {}),
    ...(delegationTools ? { delegationTools } : {}),
    ...(guiBroker
      ? {
          cuaTools: {
            definitions: guiBroker.toolDefinitions,
            invoke: async (name, args, _signal, toolCallId) => {
              const res = await guiBroker.invokeTool(name, args, toolCallId)
              return {
                content: res.content,
                isError: res.isError,
                errorCode: res.errorCode,
              }
            },
          },
        }
      : {}),
    ...(params.home && ctx.home
      ? {
          onHomeWorkspace: ctx.home.round({
            ...params.home,
            assistantId,
            sandboxMode: params.sandboxMode,
            ask: askQuestion,
            claim: ctx.projectWriteClaimAcquirer,
            signal: controller.signal,
            emit: emitHomeEvent,
          }),
        }
      : {}),
    readOnly: params.accessMode === 'readOnly',
    ...(params.accessMode !== 'readOnly'
      ? {
          beforeWrite: async (target, signal) => {
            if (params.unknownReceipt)
              throw new WorkbenchError('CONFLICT', '历史写入结果尚未核实，先回查原请求，禁止重放写入。', 409)
            if (clarificationNeeded) {
              if (params.delegation) throw new WorkbenchError('CONFLICT', '历史依据有缺口，请返回原话题补充。', 409)
              const answer = await askQuestion({
                prompt: '历史记录有未完整带入的材料。本次需要保留哪些条件，哪些工作应排除？',
                reason: '执行前补齐依据。此答复不授权写入，助手需根据答复重新核对目标。', options: [],
              }, signal)
              if (answer.trim()) {
                clarificationNeeded = false
                // Clarifying a history gap does not change OpenCode's existing directory grant.
                needsFreshApproval = params.host !== 'opencode' || params.accessMode !== 'fullAccess'
                if (/只读|不要(?:改|写)|先别(?:改|写)|禁止(?:改|写)|停止|取消/.test(answer)) previewOnly = true
              }
              throw new WorkbenchError('CONFLICT', '尚未执行。请先核对此答复并调整方案：' + answer, 409)
            }
            if (params.matterId) await verifyWriteScope(target.path)
            checkInteractionWrite()
            if (applying) {
              const destination = resolveSkillTarget(ctx, params, applying)
              if (target.preview?.() !== '内容未改变' || (!destination.found && target.path === destination.sourcePath)) {
                await requestWriteApproval(target, signal)
              }
              currentSkillDraft(ctx, params, applying)
              resolveSkillTarget(ctx, params, applying)
            } else if (needsFreshApproval || params.accessMode === 'requestEdit') {
              await ensureWriteApproval(target, signal)
            }
            signal.throwIfAborted()
            await verifyWriteScope(target.path)
            if (params.matterId) ctx.matters!.service.updateRound(params.matterId, jobId, { status: 'running', pendingPath: target.path })
          },
        }
      : {}),
    // FR-08.2 / CM-Q10: Regular solo/channel chats NEVER write CONTEXT.md or docs/project-facts.md directly.
    allowRepoFactWrite: () => false,
    allowedPath: (relPath) => {
      if (scopeBlocked) return false
      if (!allowedDirs.length) return true
      return allowedDirs.some(dir => relPath === dir || relPath.startsWith(`${dir}/`))
    },
    ...(scopedReadOnlyTools
      ? {
          // An isolated member run is not a solo chat. Matter history is supplied through the scoped report tool.
          onSearchMemoryAndHistory: params.matterId ? undefined : scopedReadOnlyTools.onSearchMemoryAndHistory,
          onReadProjectWiki: scopedReadOnlyTools.onReadProjectWiki,
          onReadSkill: scopedReadOnlyTools.onReadSkill,
        }
      : {}),
    onFileRead: recordRead,
    onFileWritten: (evt: DshFileWriteEvent) => {
      if (!hasCheckout) return
      // Persist first; EditServer catches synchronous/rejected errors and atomically rolls back workspace.
      ctx.store.commitEffects({
        events: [
          {
            jobId,
            kind: 'agentFileWritten',
            payload: {
              projectId,
              path: evt.path,
              beforeDigest: evt.beforeDigest,
              afterDigest: evt.afterDigest,
              bytesWritten: evt.bytesWritten,
              mode: evt.mode,
            },
            createdAt: new Date().toISOString(),
          },
        ],
      })
      ctx.onChanged?.()
      params.onMatterWrite?.(evt.path)
      const prev = diffs.get(evt.path)
      const afterDec = decodePreview(evt.afterBytes)
      if (!prev) {
        const beforeDec = decodePreview(evt.beforeBytes)
        diffs.set(evt.path, {
          path: evt.path,
          before: beforeDec.text,
          beforeDigest: evt.beforeDigest,
          beforeTruncated: beforeDec.truncated,
          after: afterDec.text,
          afterDigest: evt.afterDigest,
          afterTruncated: afterDec.truncated,
        })
      } else {
        prev.after = afterDec.text
        prev.afterDigest = evt.afterDigest
        prev.afterTruncated = afterDec.truncated
      }
    },
    onFileWriteFailed: (evt) => {
      if (evt.uncertain) {
        (params.uncertainWrites ??= new Set()).add(evt.path)
        params.unknownReceipt = true
      }
      if (!hasCheckout) return
      if (params.matterId) ctx.matters!.service.updateRound(params.matterId, jobId, { status: 'running', failedPath: evt.path })
      ctx.store.commitEffects({
        events: [
          {
            jobId,
            kind: 'agentFileWriteFailed',
            payload: { projectId, path: evt.path, reason: evt.reason },
            createdAt: new Date().toISOString(),
          },
        ],
      })
      ctx.onChanged?.()
    },
    onUpdatePlan: (steps) => {
      ctx.store.commitEffects({
        events: [{ jobId, kind: 'piPlan', payload: { steps }, createdAt: new Date().toISOString() }],
      })
      ctx.onChanged?.()
    },
    onAskQuestion: params.delegation ? undefined : askQuestion,
    onAskStructuredInput: !params.delegation && ctx.structuredInputs
      ? async (req, questionSignal) => {
          if (controller.signal.aborted || ctx.isClosing() || questionSignal.aborted) {
            throw new WorkbenchError('CANCELED', '本轮已停止。', 409)
          }
          const latestRow = ctx.jobLedger.findJob(jobId)
          if (!latestRow) throw new WorkbenchError('NOT_FOUND', '任务记录不存在。', 404)
          const current = recordedJob(latestRow)
          if (terminalJobStatus(String(current.status ?? ''))) {
            throw new WorkbenchError('CONFLICT', '当前任务已结束。', 409)
          }
          const mergedCtrl = new AbortController()
          const onAbort = () => mergedCtrl.abort()
          const onDisconnect = () => {
            if (controller.signal.aborted) return
            questionDisconnected = true
            editServer?.disarm()
            controller.abort()
            mergedCtrl.abort()
          }
          controller.signal.addEventListener('abort', onAbort, { once: true })
          questionSignal.addEventListener('abort', onDisconnect, { once: true })
          try {
            if (req.interaction?.prototypeHtml && wantsNoCanvas(params.rawPrompt)) {
              throw new WorkbenchError('CONFLICT', '用户已要求不展示画布，请改用文字说明。', 409)
            }
            if (req.interaction && params.matterExpert) {
              throw new WorkbenchError('CONFLICT', '请将需要决定的取舍交给事项主持合并提问。', 409)
            }
            const { wireText, card: accepted } = await ctx.structuredInputs!.createAndWait(
              {
                jobId,
                conversationId: convId,
                sessionKind: 'conversation',
                isChannel: params.isChannel,
                isEditRound: params.accessMode !== 'readOnly',
                request: req,
                matterId: params.matterId,
                textOnly: wantsPlainTextOnly(params.rawPrompt) || /不要卡片|不用卡片/.test(params.rawPrompt),
                canAnswer: () => {
                  if (params.matterId) {
                    ctx.matters!.assertAccess(params.matterId, assistantId, params.boundProjectId, !!params.matterExpert, params.delegation?.matterInvitationId)
                  }
                  const latest = ctx.jobLedger.findJob(jobId)
                  const conversation = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
                  const catalog = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
                  const assistant = asArray(catalog?.assistants).find(a => a.id === assistantId && !a.archived)
                  const channel = asArray(catalog?.channels).find(c => c.id === params.channelId && !c.archived)
                  const members = asObject(channel?.settings).memberIds
                  return !!latest && !terminalJobStatus(String(recordedJob(latest).status)) && !!conversation &&
                    !conversation.archived && !!assistant && !ctx.contextSync?.isConversationInvalidated(convId) &&
                    (!params.channelId || (Array.isArray(members) && members.includes(assistantId))) &&
                    !mergedCtrl.signal.aborted && !ctx.isClosing()
                },
              },
              mergedCtrl.signal,
              (card) => {
                if (req.interaction) pendingInteractions.add(card.id)
                const askAt = new Date().toISOString()
                const waitingJob: ModelRow = { ...current, status: 'waitingInput', updatedAt: askAt }
                ctx.store.commitEffects({
                  records: [{ kind: 'job', id: jobId, payload: encodeDshRecord('job', waitingJob) }],
                  events: [
                    {
                      jobId,
                      kind: 'inputRequested',
                      payload: {
                        requestId: card.id,
                        structuredCardId: card.id,
                        structuredCardType: card.cardType,
                        request: {
                          protocolMethod: 'bot/askStructuredInput',
                          params: {
                            cardType: card.cardType,
                            reason: card.reason,
                            questions: [{ question: card.title, options: card.options.map(o => ({ label: o.label })) }],
                          },
                        },
                      },
                      createdAt: askAt,
                    },
                  ],
                })
                if (params.matterId) ctx.matters?.service.updateRound(params.matterId, jobId, { status: 'waiting' })
                ctx.onChanged?.()
              },
            )
            if (req.interaction) {
              // A clarification can resume an existing grant, never create one or undo a restriction.
              const answer = skillAnswerSchema.safeParse(accepted.lockedPayload).data
              if (req.interaction.purpose !== 'clarify' || accepted.status !== 'answered' ||
                  !answer || answer.cardId !== accepted.id || answer.next ||
                  !['selection', 'text', 'recommendation'].includes(answer.source) ||
                  Object.values(answer.answers).some(restrictsRoundWrite)) {
                previewOnly = true
              }
              pendingInteractions.delete(accepted.id)
            }
            const afterRow = ctx.jobLedger.findJob(jobId)
            if (afterRow) {
              const after = recordedJob(afterRow)
              if (!terminalJobStatus(String(after.status ?? ''))) {
                const resumedAt = new Date().toISOString()
                ctx.store.commitEffects({
                  records: [{ kind: 'job', id: jobId, payload: encodeDshRecord('job', { ...after, status: 'running', updatedAt: resumedAt }) }],
                  events: [{ jobId, kind: 'inputResolved', payload: { structured: true, requestId: accepted.id }, createdAt: resumedAt }],
                })
                if (params.matterId) ctx.matters?.service.updateRound(params.matterId, jobId, { status: 'running' })
                ctx.onChanged?.()
              }
            }
            return wireText
          } finally {
            controller.signal.removeEventListener('abort', onAbort)
            questionSignal.removeEventListener('abort', onDisconnect)
          }
        }
      : undefined,
    onInspectBotSetup: !params.channelMaterials && adapter?.setupProbePolicy !== 'unsupported' && !params.matterId && ctx.conversationalSetup
      ? async (setupInput) => {
          try {
            const res = await ctx.conversationalSetup!.inspectBotSetup(setupInput)
            return { text: JSON.stringify(res, null, 2) }
          } catch (e) {
            return { text: e instanceof Error ? e.message : String(e), isError: true }
          }
        }
      : undefined,
    onProposeBotSetup: !params.channelMaterials && adapter?.setupProbePolicy !== 'unsupported' && !params.matterId && ctx.conversationalSetup
      ? async (args) => {
          try {
            const proposal = await ctx.conversationalSetup!.createProposal({
              conversationId: convId,
              jobId,
              sessionKind: 'conversation',
              rawInput: args,
              shapingOnlyAssistantId: params.isFirstRunShaping ? assistantId : null,
            })
            return {
              text: JSON.stringify({
                ok: true,
                proposalId: proposal.id,
                status: proposal.status,
                summary: proposal.summary,
                operationsCount: proposal.operations.length,
                requiresRiskAck: proposal.requiresRiskAck,
                riskWarnings: proposal.riskWarnings,
                advisoryNotes: proposal.advisoryNotes,
                inFlightNotice: proposal.inFlightNotice,
                note: '配置提案卡已生成并呈现给用户，未确认前不会落盘。',
              }, null, 2),
            }
          } catch (e) {
            return { text: e instanceof Error ? e.message : String(e), isError: true }
          }
        }
      : undefined,
  })

  editServer.browserUnavailable = params.guiPolicy?.browserUnavailable
  return {
    editServer, prompt,
    verifyRecipient: params.host === 'opencode' ? verifyRecipient : undefined,
    wasQuestionDisconnected: () => questionDisconnected,
    releaseApprovalClaim: () => {
      approvalClaim?.release()
      approvalClaim = undefined
    },
  }
}
