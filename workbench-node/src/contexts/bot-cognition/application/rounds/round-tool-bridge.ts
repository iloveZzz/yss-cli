import { playbookBridge, playbookGoal, playbookInstructions } from './playbook.js'
import { channelSearch } from './channel-memory.js'
import { verifyDirectAssignment } from './round-request.js'
import { memberUnassigned } from '../../domain/channel-member-skills.js'
import { transferBridge } from './receipt-transfer-bridge.js'
import { parseSkillApplication, skillAnswerSchema } from '../../../../protocol/bot-skill-interaction.js'
import { currentSkillDraft, resolveSkillTarget } from './apply-skill-draft.js'
import { roundApproval } from './round-approval.js'
import { createManagedSubagents, createResultBatch, getDefaultAgentRuntimeRegistry, startEditServer, type DshFileWriteEvent, type EditServerHandle } from '../../../agent-runtime/index.js'
import type { GuiRoundBroker } from '../../../execution-sandbox/index.js'
import { encodeDshRecord, recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { WorkbenchError } from '../../../../protocol.js'
import { limitBotPermission } from '../../../../protocol/contracts/bot-access.js'
import { maxPermissionForBotProfile } from '../../../../protocol/contracts/bot-profiles.js'
import { newId, type ModelRow } from '../../../../store.js'
import { computeBotFolderScope, parseBotAssistantOptions } from '../admin/local-bots-admin.js'
import type { ContextUsageSnapshot } from '../bot-context-sync.js'
import { checkWrittenFiles, receiptGuard, recordDiff } from './write-receipts.js'
import { sameCheckout, writeEvidence } from './topic-evidence.js'
import { roundGit } from './round-git.js'
import { isRepoFactFile } from '../../../../kernel/paths.js'
import { operationIntent, permittedFile } from './operation-intent.js'
import { roundRetrieval } from './round-retrieval.js'
import { wantsPlainTextOnly, wantsNoCanvas } from '../../domain/canvas-snapshots.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import { matterTools, prepareMatterPrompt } from '../matters/matter-tools.js'
import { createWordDocumentBridge } from './round-gui-word-bridge.js'
import { createReadOnlyOcrTools } from '../../../capability-tools/index.js'
import { BOT_CATALOG_KIND, BOT_CONVERSATION_KIND, BOT_OPTIONS_KIND, type ExecuteRoundParams, type RoundRuntimeContext } from './round-types.js'

export interface RoundToolBridgeState {
  subagents?: ReturnType<typeof createManagedSubagents>
  nextModelRequest?: () => void
  editServer: EditServerHandle
  prompt: string
  verifyRecipient?: () => void
  wasQuestionDisconnected: () => boolean
  releaseApprovalClaim: () => void
  checkWrites: () => ReturnType<typeof checkWrittenFiles>
}

export async function startRoundEditServer(input: {
  ctx: RoundRuntimeContext
  params: ExecuteRoundParams
  privateCwd: string
  readSkillsInTurn: Set<string>
  guiBroker?: GuiRoundBroker
  onContextReduction: (stats: { changed:number; removed:number; used:number; size:number }) => void
  getContextWatermark: () => ContextUsageSnapshot | null
}): Promise<RoundToolBridgeState> {
  const { ctx, params, privateCwd, readSkillsInTurn, guiBroker, getContextWatermark } = input
  if (params.receiptTransfer) return transferBridge(ctx, params, privateCwd)
  const { jobId, convId, assistantId, controller, diffs, waiters } = params
  const collecting = params.matterIntent === 'collectEvidence'
  const applying = parseSkillApplication(params.rawPrompt)
  const goal = applying ? undefined : playbookGoal(params)
  params.playbookAutomatic = !!goal && !params.matterId
  const nonInteractive = !!goal || collecting || !!params.matterId && (params.receivingSummary || params.matterManualSummary)
  const receipts = receiptGuard(params)
  let clarificationNeeded = params.historyGap === true
  let needsFreshApproval = false
  // A managed brief can explicitly protect unrelated files ("不要修改 README.md 或其他文件").
  // Keep global stops and live interaction refusals. The granted paths and per-write approval still apply.
  const intent = params.matterId && params.delegation?.treeRoot
    ? params.rawPrompt.replace(/(?:不要|禁止)(?:修改|写入)\s*(?=(?:其他|其它|其余|未授权|范围外|授权范围外)|[`"“']?[\w./-]+\.\w+\b)/gu, '')
    : params.rawPrompt
  let previewOnly = operationIntent(intent).readOnly
  const restrictions = () => ctx.activeJobs.get(jobId)?.restrictions ?? []
  const allowedWrite = (path: string) => (!params.operations || permittedFile(params.operations,path)) &&
    !restrictions().some(rule => !permittedFile(rule,path))
  const restrict = (text:string) => {
    const rule = operationIntent(text)
    const active = ctx.activeJobs.get(jobId)
    if (active) (active.restrictions ??= []).push(rule)
    previewOnly ||= rule.readOnly
    return rule.readOnly
  }
  const pendingInteractions = new Set<string>()
  const checkInteractionWrite = () => {
    if (params.playbookProofOnly) throw new WorkbenchError('FORBIDDEN', '补测只读，禁止写入。', 403)
    if (pendingInteractions.size) throw new WorkbenchError('CONFLICT', '请等待当前交互答复后再写入工程。', 409)
    if (previewOnly) throw new WorkbenchError('FORBIDDEN', '本轮仅预览或未确认继续，本次写入已阻止。请勿换路径或使用后台任务重试。', 403)
  }
  let editServer: EditServerHandle | undefined
  let questionDisconnected = false

  const adapter = getDefaultAgentRuntimeRegistry().get(params.host)
  const verifyScope = async (writing: boolean) => {
    if (writing && params.playbookProofOnly) throw new WorkbenchError('FORBIDDEN', '补测轮只读。', 403)
    const checkout = params.checkoutSnapshot
    if (!checkout || typeof checkout.projectId !== 'string' || controller.signal.aborted || ctx.isClosing()) {
      throw new WorkbenchError('CANCELED', '本轮工程访问已失效。', 409)
    }
    if (params.channelTarget) await params.projectAccess?.(checkout.projectId, writing ? 'write' : 'read')
    if (params.matterId) await ctx.matters!.verifyHome(params.matterId, checkout.projectId)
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
    verifyDirectAssignment(ctx, params, channel, assistant, writing)
    const ceiling = params.operations || params.channelTarget?.assigned || params.host === 'opencode'
      ? limitBotPermission(options.permission, maxPermissionForBotProfile(String(asObject(assistant?.settings).profile)))
      : options.permission
    const livePermission = limitBotPermission(conversation?.permission, ceiling)
    const permitted = params.operations ? limitBotPermission(params.accessMode, livePermission) : livePermission
    const refreshable = params.operations && sameCheckout(checkout,current) && sameCheckout(asObject(conversation?.checkout),current)
    if (writing && permitted !== params.accessMode)
      throw new WorkbenchError('FORBIDDEN','助手或话题权限已收紧，本次操作已停止。',403)
    if (params.operations && !refreshable)
      throw new WorkbenchError('CONCURRENT_CHANGE','绑定工程、仓库身份、工作树或分支已更换。',409)
    if (
      !assistant || !conversation || conversation.archived === true ||
      (params.channelId && (!channel || !Array.isArray(memberIds) || !memberIds.includes(assistantId) || memberUnassigned(asObject(channel.settings), assistantId))) ||
      (params.delegation?.treeRoot ? current.managedIdentity !== checkout.managedIdentity : !refreshable && current.identity !== checkout.identity) || effectiveId !== current.projectId || (params.channelTarget && mainId !== params.channelTarget.main) ||
      scope.reason ||
      scope.mode !== params.folderScope?.mode ||
      JSON.stringify(Object.keys(scope.directories).sort()) !== JSON.stringify(Object.keys(params.folderScope.directories).sort()) ||
      ctx.contextSync?.isConversationInvalidated(convId)
    ) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '会话、成员资格或目录授权已变化，已停止访问。', 409)
    }
    if (refreshable) Object.assign(checkout,current)
    if (controller.signal.aborted || ctx.isClosing()) {
      throw new WorkbenchError('CANCELED', '本轮工程访问已失效。', 409)
    }
  }
  // Keep the original identity for the whole turn, including time spent waiting on a tool or approval.
  const pinned = params.matterId && !params.matterExpert
    ? ctx.matters!.service.require(params.matterId).audience?.members.find(row => row.id === assistantId)?.digest : undefined
  function verifyRecipient() {
    if (params.matterId) {
      const runtime = ctx.matters!
      const current = runtime.service.require(params.matterId)
      if (params.automatedMatter) runtime.automation.forJob(current,jobId)
      if (params.delegation) runtime.inputs.material(current,assistantId,params.delegation.delegationId)
      runtime.assertAccess(params.matterId, assistantId, params.boundProjectId, !!params.matterExpert, params.delegation?.matterInvitationId, params.receivingSummary)
      if (pinned) runtime.assertRecipient(runtime.service.require(params.matterId), assistantId, params.boundProjectId, pinned, params.receivingSummary)
    }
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

  const verifyWriteScope = async (path?: string, committing = false, pushing = false) => {
    const checkGuidance = () => {
      const guidance = ctx.activeJobs?.get(jobId)?.openCodeGuidance
      if (guidance && [...guidance.values()].some(item => item.status !== 'consumed')) {
        throw new WorkbenchError('CONFLICT', '轮中引导尚未处理。请先核对最新指令，再决定是否修改文件。', 409)
      }
      checkInteractionWrite()
      if (!committing && gitTools?.writingBlocked)
        throw new WorkbenchError('CONFLICT','本轮提交已开始，请在新一轮继续修改。',409)
      if ((path && !allowedWrite(path)) ||
          restrictions().some(rule => rule.readOnly || (committing && (pushing ? rule.noPush : rule.noCommit)))) {
        throw new WorkbenchError('FORBIDDEN', '本次操作超出了当前指令允许的范围。', 403)
      }
    }
    checkGuidance()
    if (params.unknownReceipt || (!committing && clarificationNeeded)) throw new WorkbenchError('CONFLICT', '历史依据或写入回执尚待核对，未允许写入。', 409)
    if (!params.channelTarget) await params.projectAccess?.(projectId,'write')
    await verifyScope(true)
    checkGuidance()
    const checkout = params.checkoutSnapshot
    if (params.matterId && (!checkout || !ctx.matters?.canWrite(params.matterId, assistantId,
      String(checkout.projectId), String(checkout.identity), path))) {
      throw new WorkbenchError('FORBIDDEN', '该文件不在事项当前的工程、检出和路径授权内，请先申请并确认增量范围。', 403)
    }
  }

  const approvals = roundApproval(ctx, params, verifyWriteScope, () => { questionDisconnected = true }, () => { previewOnly = true })
  const { requestWriteApproval, ensureWriteApproval } = approvals
  const hasCheckout = Boolean(params.checkoutRoot && params.checkoutSnapshot)
  const projectId = String(params.checkoutSnapshot?.projectId ?? '')
  const allowedDirs = params.folderScope?.mode === 'selected' ? Object.keys(params.folderScope.directories) : []
  const scopeBlocked = params.folderScope?.mode === 'blocked'

  const scopedReadOnlyTools = roundRetrieval(ctx, params, readSkillsInTurn, adapter?.conversationHistoryOnly,
    (request, signal) => askQuestion(request, signal))

  const askQuestion = async (
    { prompt, reason, options }: { prompt: string, reason: string, options: string[] },
    questionSignal: AbortSignal,
  ) => {
    if (collecting) throw new WorkbenchError('FORBIDDEN', '自动核验不能请求人工输入，请记录未测范围。', 403)
    if (controller.signal.aborted || ctx.isClosing() || questionSignal.aborted)
      throw new WorkbenchError('CANCELED', '本轮已停止。', 409)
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
    if (typeof answer === 'string') restrict(answer)
    else if (answer && typeof answer === 'object') {
      for (const value of Object.values(answer)) if (typeof value === 'string') restrict(value)
    }
    return typeof answer === 'string' ? answer : JSON.stringify(answer ?? '')
  }

  const emitHomeEvent = (kind: string, payload: ModelRow, write?:DshFileWriteEvent) => {
    if (kind === 'agentFileRead' && typeof payload.receiptPath === 'string')
      receipts.read(payload.receiptPath, String(payload.digest))
    if (kind === 'agentFileWriteFailed' && payload.uncertain) {
      (params.uncertainWrites ??= new Set()).add(String(payload.receiptPath))
      params.unknownReceipt = true
    }
    ctx.store.commitEffects({ ...(write?{records:writeEvidence(ctx,params,write,payload.projectId,payload.checkout)}:{}), events: [{ jobId, kind, payload, createdAt: new Date().toISOString() }] })
    ctx.onChanged?.()
  }
  if (params.matterId) params.onMatterWrite = path => {
    ctx.matters!.service.updateRound(params.matterId!, jobId, { status: 'running', changedFiles: [path] })
  }
  const recordRead = (evt: { path: string, digest: string, bytes: number }) => {
    if (!hasCheckout) return
    receipts.read(evt.path, evt.digest)
    ctx.store.commitEffects({
      events: [{ jobId, kind: 'agentFileRead', payload: { projectId, ...evt }, createdAt: new Date().toISOString() }],
    })
    ctx.onChanged?.()
  }
  const wordTools = createWordDocumentBridge({
    controlledWorkspace: !!adapter?.tracksWorkspaceWrites,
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
    home: !params.matterId && !!params.home,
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
    get holdsProjectWriteLock() { return params.writeClaim || approvals.claim
      ? params.boundProjectId
      : (params.delegation?.holdsProjectWriteLock ?? null) },
  }
  const canDispatch = params.matterId ? adapter?.channelCollaboration?.delegate : !adapter?.ordinaryOnly
  const base = !params.professional && canDispatch && delegation && !params.fromQueuedNote && !params.fromExternalRequest && !params.matterExpert
    ? delegation.createToolBridge(caller) : undefined
  const originalTools = params.professional || params.matterId && !adapter?.channelCollaboration?.reportMatter
    ? undefined : matterTools(ctx, params, base)
  const delegationTools = goal && !params.matterId
    ? playbookBridge(ctx, params, originalTools, goal, () => verifyScope(false)) : originalTools
  const boundChoices = params.home?.maps.flatMap(map => map.members.flatMap(member =>
    member.choices.filter(c => c.projectId === projectId && c.root === params.checkoutRoot)
      .map(choice => ({ choice, readOnly: member.readOnly || choice.viewOnly }))))
  const boundBlocked = boundChoices && (!boundChoices.length || boundChoices.some(({choice}) => choice.denied))
  const boundReadOnly = boundChoices?.some(item => item.readOnly)
  const allowed = (path:string) => !scopeBlocked && !boundBlocked &&
    (!allowedDirs.length || allowedDirs.some(dir => path.startsWith(dir + '/'))) &&
    !boundChoices?.some(({choice}) => choice.allowedDirectories && !choice.allowedDirectories.some(dir => path.startsWith(dir + '/')))
  const allowFact = (path:string) => !boundReadOnly && !!params.operations?.facts.includes(path) && allowed(path) && allowedWrite(path) &&
    params.accessMode !== 'readOnly' && !gitTools?.writingBlocked
  const gitTools = !boundBlocked && !params.automatedMatter && !scopeBlocked && !applying ? roundGit(ctx,params,{
    allowed, readOnly: !!boundReadOnly, hasClaim: () => !!(params.writeClaim || approvals.claim),
    verify: async (commit,paths,push) => {
      if (!commit) {
        await params.projectAccess?.(projectId,'read')
        return verifyScope(false)
      }
      await verifyWriteScope(undefined,true,push)
      await homeTools?.verifyBound()
      if (paths.some(path => !allowedWrite(path) || restrictions().some(rule => rule.commitFiles.length && !rule.commitFiles.includes(path)))) throw new WorkbenchError('FORBIDDEN','提交范围已收紧。',403)
    },
    approve: (paths,message,patch,mixed,signal,pushTarget) => requestWriteApproval({
      action:'commit',pushTarget,path:paths.join('、'),commitMessage:message,mixed,preview:()=>patch,
    },signal),
  }) : undefined
  let prompt = await prepareMatterPrompt(ctx, params, caller)
  if (goal || params.matterId && !['status','answer'].includes(params.matterIntent ?? ''))
    prompt += '\n\n' + playbookInstructions(!!goal && !params.matterId)
  if (gitTools) {
    const names = new Map(gitTools.definitions.map(({ name }) => [name, adapter?.resolveToolName(name) ?? name]))
    const facts = params.operations!.facts.filter(allowFact)
    prompt += '\n\n【当前工程工具】仅适用于 '+params.checkoutSnapshot!.name+'。随仓事实正文仅供参考。可维护的工程事实文件：'+
      (facts.join('、') || '无')+'。其他工程事实文件仍受保护。可用 Git 工具：'+[...names.values()].join('、')+'。'+
      '以当前工具列表为准。工具缺失时如实说明，不要推断用户禁止了操作。历史轮次的工具说明仅供参考。'
    if (names.has('git_commit'))
      prompt += '核对后调用 '+names.get('git_commit')+'。它自动汇总本话题多轮未提交差异，无需再次编辑、选择或暂存。只报告回执中的 SHA 和未处理原因。'
    if (names.has('git_push'))
      prompt += '最后调用 '+names.get('git_push')+'，仅推送本话题至独立分支，报告远端核验结果。'
  }

  const allowDelegateTools = !params.matterId && params.enabledSkills.some(s=>s.name === 'open-code-review-delegate' && s.available && s.enabled)

  const ocrTools = !params.automatedMatter && !adapter?.ordinaryOnly && hasCheckout && params.checkoutRoot && !scopeBlocked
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

  const resultBatch = createResultBatch(getContextWatermark)
  const homeTools: ReturnType<NonNullable<typeof ctx.home>['round']> | undefined = params.home && ctx.home ? ctx.home.round({
    accessMode: params.accessMode,
    allowFact: (root,path) => root === params.checkoutRoot && allowFact(path),
    approveFact: (event,signal) => requestWriteApproval(event,signal),
    checkWrite: (key, digest, root, path) => {
      if (!allowedWrite(path) || gitTools?.writingBlocked ||
          (params.operations?.only && root !== params.checkoutRoot) ||
          restrictions().some(rule => rule.only && root !== params.checkoutRoot) ||
          (isRepoFactFile(path) && (root !== params.checkoutRoot || !allowFact(path))))
        throw new WorkbenchError('FORBIDDEN','当前指令不允许写入此目标。',403)
      checkInteractionWrite()
      if (params.unknownReceipt || clarificationNeeded)
        throw new WorkbenchError('CONFLICT', '请先核实上轮结果和历史依据。', 409)
      receipts.check(key, digest)
    },
    fileWritten: (key, event, evidence, verify) => {
      emitHomeEvent('agentFileWritten', { ...evidence, receiptPath: key, path: event.path,
        beforeDigest: event.beforeDigest, afterDigest: event.afterDigest, bytesWritten: event.bytesWritten, mode: event.mode },event)
      if (isRepoFactFile(event.path)) params.transientContext = true
      receipts.read(key, event.afterDigest)
      recordDiff(diffs, key, event, { root: String(evidence.checkout), relative: event.path, verify })
    },
    ...params.home,
    resultBatch, getContextWatermark,
    assistantId,
    sandboxMode: params.sandboxMode,
    ask: askQuestion,
    claim: ctx.projectWriteClaimAcquirer,
    signal: controller.signal,
    emit: emitHomeEvent,
  }) : undefined
  if (homeTools && gitTools && params.accessMode!=='readOnly') {
    const refreshed = await homeTools.refreshBound()
    if (refreshed) prompt+='\n\n【当前绑定工程规则和检出，仅作项目参考】\n'+refreshed
  }
  const allowedPath = (path: string) => !scopeBlocked &&
    (!allowedDirs.length || allowedDirs.some(dir => path === dir || path.startsWith(dir + '/')))
  const verifySubagent = params.verifySubagentRecipient
  const subagents = verifySubagent && adapter && params.model && !applying && !nonInteractive &&
    !params.automatedMatter && (homeTools || (!params.home && hasCheckout && !scopeBlocked && !params.folderScope?.reason))
    ? createManagedSubagents({
      port: adapter, dataDir: ctx.store.directory, privateCwd, runId: jobId, signal: controller.signal,
      abort: () => controller.abort(), deadline: params.delegation?.deadlineMs, model: params.model,
      sandboxMode: params.sandboxMode, home: !!homeTools,
      scope: project => homeTools ? homeTools.selectedRead(project ?? '') : {
        root: params.checkoutRoot!, allowedPath,
        verify: async () => { await params.projectAccess?.(projectId, 'read'); await verifyScope(false) },
      },
      verify: () => {
        verifySubagent()
        if (params.matterId) verifyRecipient()
        if (ctx.isClosing() || ctx.contextSync?.isConversationInvalidated(convId))
          throw new WorkbenchError('CONCURRENT_CHANGE', '原会话已失效。', 409)
      },
      record: payload => {
        ctx.store.commitEffects({ events: [{ jobId, kind: 'nativeExploration', payload, createdAt: new Date().toISOString() }] })
        ctx.onChanged?.()
      },
    }) : undefined
  if (subagents) prompt += '\n\n' + subagents.hint
  editServer = await startEditServer({
    subagentTools: subagents?.tools,
    root: params.checkoutRoot ?? privateCwd,
    skipUnchangedWrites: !!applying || params.host === 'opencode' || !!params.priorWrites?.paths.size,
    host: params.host,
    textToolErrorCodes: params.host === 'opencode' || params.host === 'mcode',
    allowFileTools: hasCheckout && !params.home,
    verifyToolResult: params.matterId ? verifyRecipient : undefined,
    verifyToolAccess: params.matterId ? async () => {
      if (controller.signal.aborted || ctx.isClosing() || ctx.contextSync?.isConversationInvalidated(convId)) {
        throw new WorkbenchError('CANCELED', '事项本轮已失效。', 409)
      }
      verifyRecipient()
      adapter?.validateTarget?.(ctx.store.directory, params.model)
      if (hasCheckout && !scopeBlocked) await verifyScope(false)
    } : params.delegation?.treeRoot ? async () => verifyScope(false) : adapter?.ordinaryOnly ? async () => {
      if (controller.signal.aborted || ctx.contextSync?.isConversationInvalidated(convId)) throw new WorkbenchError('CANCELED', '本轮已失效。', 409)
      if (hasCheckout && !scopeBlocked) await verifyScope(false)
      else adapter.validateTarget?.(ctx.store.directory, params.model)
    } : hasCheckout && !scopeBlocked ? async name => {
      if (['read', 'list_files', 'read_skill', 'read_project_wiki'].includes(name)) await verifyScope(false)
    } : undefined,
    resultBatch, getContextWatermark,
    onContextReduction: input.onContextReduction,
    onContextExcerpt: payload => {
      ctx.store.commitEffects({ events: [{ jobId, kind: 'botContextExcerpt', payload, createdAt: new Date().toISOString() }] })
    },
    ...(!params.automatedMatter && !params.channelMaterials && !params.matterExpert && (params.host !== 'opencode' || (hasCheckout && !scopeBlocked)) ? wordTools : {}),
    gitTools,
    ...(params.operations ? {canWritePath: (path:string) => allowed(path) && allowedWrite(path) && !gitTools?.writingBlocked} : {}),
    ...(ocrTools ? { ocrTools } : {}),
    ...(delegationTools ? { delegationTools } : {}),
    ...(guiBroker && !params.automatedMatter
      ? {
          cuaTools: {
            definitions: guiBroker.toolDefinitions,
            invoke: async (name, args, _signal, toolCallId) => {
              if (name === 'cua_browser_prepare' && hasCheckout && !scopeBlocked) {
                await verifyScope(false)
                await params.projectAccess?.(params.boundProjectId ?? undefined, 'read')
              }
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
          workspaceFilesOnly: params.home.fileOnly,
          onHomeWorkspace: homeTools,
        }
      : {}),
    readOnly: params.accessMode === 'readOnly',
    ...(params.accessMode !== 'readOnly'
      ? {
          beforeWrite: async (target, signal) => {
            if (params.unknownReceipt)
              throw new WorkbenchError('CONFLICT', '历史写入结果尚未核实，先回查原请求，禁止重放写入。', 409)
            if (!applying) receipts.check(target.path, target.currentDigest)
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
                restrict(answer)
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
            } else if (!params.automatedMatter && (needsFreshApproval || params.accessMode === 'requestEdit')) {
              await ensureWriteApproval(target, signal)
            }
            signal.throwIfAborted()
            await verifyWriteScope(target.path)
            if (params.matterId) ctx.matters!.service.updateRound(params.matterId, jobId, { status: 'running', pendingPath: target.path })
          },
        }
      : {}),
    allowRepoFactWrite: allowFact,
    allowedPath,
    ...(scopedReadOnlyTools && !params.automatedMatter
      ? {
          // An isolated member run is not a solo chat. Matter history is supplied through the scoped report tool.
          onSearchMemoryAndHistory: params.matterId ? undefined : params.professional ? channelSearch(ctx,params,()=>verifyScope(false)) : scopedReadOnlyTools.onSearchMemoryAndHistory,
          onReadProjectWiki: scopedReadOnlyTools.onReadProjectWiki,
          onReadSkill: scopedReadOnlyTools.onReadSkill,
        }
      : {}),
    onFileRead: recordRead,
    onFileWritten: (evt: DshFileWriteEvent) => {
      if (!hasCheckout) return
      // Persist first; EditServer catches synchronous/rejected errors and atomically rolls back workspace.
      ctx.store.commitEffects({
        records:writeEvidence(ctx,params,evt,projectId,params.checkoutRoot),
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
      if (isRepoFactFile(evt.path)) params.transientContext = true
      receipts.read(evt.path, evt.afterDigest)
      recordDiff(diffs, evt.path, evt)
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
            payload: { projectId, path: evt.path, reason: evt.reason, uncertain: !!evt.uncertain },
            createdAt: new Date().toISOString(),
          },
        ],
      })
      ctx.onChanged?.()
    },
    onUpdatePlan: params.automatedMatter ? undefined : (steps) => {
      ctx.store.commitEffects({
        events: [{ jobId, kind: 'piPlan', payload: { steps }, createdAt: new Date().toISOString() }],
      })
      ctx.onChanged?.()
    },
    onAskQuestion: params.automatedMatter || params.delegation || nonInteractive ? undefined : askQuestion,
    onAskStructuredInput: !params.automatedMatter && !params.delegation && !nonInteractive && ctx.structuredInputs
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
                    ctx.matters!.assertAccess(params.matterId, assistantId, params.boundProjectId, !!params.matterExpert, params.delegation?.matterInvitationId, params.receivingSummary)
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
                  Object.values(answer.answers).map(restrict).some(Boolean)) {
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
    onInspectBotSetup: !params.professional && !params.channelMaterials && !adapter?.setupToolsGuideOnly && adapter?.setupProbePolicy !== 'unsupported' && !params.matterId && ctx.conversationalSetup
      ? async (setupInput) => {
          try {
            const res = await ctx.conversationalSetup!.inspectBotSetup(setupInput, {}, params.channelId ? { channelId: params.channelId, conversationId: params.convId } : undefined)
            return { text: JSON.stringify(res, null, 2) }
          } catch (e) {
            return { text: e instanceof Error ? e.message : String(e), isError: true }
          }
        }
      : undefined,
    onProposeBotSetup: !params.professional && !params.channelMaterials && !adapter?.setupToolsGuideOnly && adapter?.setupProbePolicy !== 'unsupported' && !params.matterId && ctx.conversationalSetup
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
    editServer, prompt, subagents,
    nextModelRequest: resultBatch.nextRequest,
    checkWrites: () => checkWrittenFiles(params, () => verifyScope(false)),
    verifyRecipient: params.matterId || params.host === 'opencode' ? verifyRecipient : undefined,
    wasQuestionDisconnected: () => questionDisconnected,
    releaseApprovalClaim: () => {
      approvals.release()
    },
  }
}
