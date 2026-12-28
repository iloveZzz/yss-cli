import { contextBridge, type BridgeInput } from './task-context/bridge.js'
import { channelHome } from './channel-home.js'
import type { ChannelFileHooks } from './channel-home-file.js'
import { playbookBridge, playbookGoal, playbookInstructions } from './playbook.js'
import { channelSearch } from './channel-memory.js'
import { verifyDirectAssignment } from './round-request.js'
import { memberUnassigned } from '../../domain/channel-member-skills.js'
import { parseSkillApplication, skillAnswerSchema } from '../../../../protocol/bot-skill-interaction.js'
import { currentSkillDraft, resolveSkillTarget } from './apply-skill-draft.js'
import { roundApproval } from './round-approval.js'
import { createManagedSubagents, getDefaultAgentRuntimeRegistry, startEditServer, type DshFileWriteEvent, type EditServerHandle } from '../../../agent-runtime/index.js'
import type { GuiRoundBroker } from '../../../execution-sandbox/index.js'
import { encodeDshRecord, recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { WorkbenchError } from '../../../../protocol.js'
import { limitBotPermission } from '../../../../protocol/contracts/bot-access.js'
import { currentAccess, writableAccess } from '../task-access.js'
import { newId, type ModelRow } from '../../../../store.js'
import { computeBotFolderScope, parseBotAssistantOptions } from '../admin/local-bots-admin.js'
import type { ContextUsageSnapshot } from '../bot-context-sync.js'
import { checkWrittenFiles, receiptGuard, recordDiff } from './write-receipts.js'
import { sameCheckout, writeEvidence } from './topic-evidence.js'
import { roundGit } from './round-git.js'
import { REPO_FACT_FILES } from '../bot-repo-facts.js'
import { isRepoFactFile } from '../../../../kernel/paths.js'
import { isolatedCandidateIntent } from '../../../../protocol/contracts/bot-professional-routing.js'
import { boardImplementationPath, operationIntent, permittedFile } from './operation-intent.js'
import { roundRetrieval } from './round-retrieval.js'
import { wantsPlainTextOnly, wantsNoCanvas } from '../../domain/canvas-snapshots.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import { createWordDocumentBridge } from './round-gui-word-bridge.js'
import { createReadOnlyOcrTools } from '../../../capability-tools/index.js'
import { BOT_CATALOG_KIND, BOT_CONVERSATION_KIND, BOT_OPTIONS_KIND, type ExecuteRoundParams, type RoundRuntimeContext } from './round-types.js'

export interface RoundToolBridgeState {
  verifyRecovery: () => Promise<void>
  subagents?: ReturnType<typeof createManagedSubagents>
  nextModelRequest?: () => void
  editServer: EditServerHandle
  prompt: string
  verifyRecipient?: () => void
  checkDelivery?: () => Promise<void>
  wasQuestionDisconnected: () => boolean
  releaseApprovalClaim: () => void
  checkWrites: () => ReturnType<typeof checkWrittenFiles>
}

export async function startRoundEditServer(input: BridgeInput): Promise<RoundToolBridgeState> {
  const { ctx, params, privateCwd, readSkillsInTurn, guiBroker, getContextWatermark } = input
  if (params.matterId || params.receiptTransfer || params.automatedMatter) throw new WorkbenchError('CONFLICT', '历史事项仅支持回看。', 409)
  const { jobId, convId, assistantId, controller, diffs, waiters } = params
  const applying = parseSkillApplication(params.rawPrompt)
  const temporary = params.contextMode === 'temporary'
  const goal = temporary || applying || params.channelCall || params.isChannel ? undefined : playbookGoal(params)
  params.playbookAutomatic = !!goal
  const nonInteractive = !!params.boardProjects || !!goal || params.channelCall === 'summary'
  const receipts = receiptGuard(params)
  let needsFreshApproval = false
  const intent = params.rawPrompt
  const isolated = params.delegation?.sourceChannel && params.delegation.treeRoot && params.checkoutRoot === params.delegation.treeRoot
  const instruction = (isolated ? isolatedCandidateIntent(intent) : undefined) ?? params.channelTarget?.intent ?? operationIntent(intent)
  // A channel speaker retains file access to their own assigned checkout.
  // Keep operations (Git and single-chat checkout refresh) exclusive to ordinary conversations.
  const fileIntent = params.operations ?? (params.channelTarget?.assigned && (!params.channelCall || params.channelCall === 'coordinator') ? params.channelTarget.intent : undefined)
  const fullFileAccess = !!fileIntent && params.accessMode === 'fullAccess'
  let clarificationNeeded = params.historyGap === true && !fileIntent
  let previewOnly = instruction.readOnly
  const restrictions = () => ctx.activeJobs.get(jobId)?.restrictions ?? []
  const allowedWrite = (path: string, otherMember = false) =>
    (otherMember || !params.secondaryOnly && (!product || product.canWrite(path))) &&
    (!params.boardProjects || boardImplementationPath(path)) && (!fileIntent || permittedFile(fileIntent,path)) &&
    (!(isolated || params.approvedSpec) || permittedFile(instruction, path)) &&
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
  const liveAccess = () => limitBotPermission(currentAccess(ctx.directoryRepo, params.taskAccess), params.accessMode)
  const writable = () => writableAccess(liveAccess())
  const verifyScope = async (writing: boolean) => {
    if (writing && params.playbookProofOnly) throw new WorkbenchError('FORBIDDEN', '补测轮只读。', 403)
    const checkout = params.checkoutSnapshot
    if (!checkout || typeof checkout.projectId !== 'string' || controller.signal.aborted || ctx.isClosing()) {
      throw new WorkbenchError('CANCELED', '本轮工程访问已失效。', 409)
    }
    if (params.channelTarget) await params.projectAccess?.(checkout.projectId, writing ? 'write' : 'read')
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
    verifyDirectAssignment(ctx, params, writing)
    if (writing) writable()
    const refreshable = params.operations && sameCheckout(checkout,current) && sameCheckout(asObject(conversation?.checkout),current)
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
  function verifyRecipient() {
    params.verifyChannelDelivery?.()
    if (params.delegation?.sourceChannel && !ctx.getDelegation()?.verifyChannelTask(params.delegation.delegationId))
      throw new WorkbenchError('FORBIDDEN', '频道调用已失效。', 403)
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
    return { assistant, channel, memberIds, conversation }
  }

  const homeFiles: ChannelFileHooks = {
    emit: (kind, payload) => emitHomeEvent(kind, payload),
    checkWrite: (key, digest, root, path) => {
      if (!allowedWrite(path, !!params.isChannel && root !== params.checkoutRoot) || gitTools?.writingBlocked ||
          ((params.operations?.only || params.channelTarget?.intent.only) && root !== params.checkoutRoot) ||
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
  }
  const product = await channelHome(ctx, params, verifyRecipient, applying ? undefined : homeFiles)
  const verifyWriteScope = async (path?: string, committing = false, pushing = false) => {
    const checkGuidance = () => {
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
    if (params.channelCall === 'coordinator' && writable() === 'fullAccess') await approvals.claimProject()
    await verifyScope(true)
    await product?.verifyWrite(path)
    await ctx.getDelegation()?.boardRuns.assertWrite(jobId, params.delegation?.delegationId, !!isolated, path)
    writable()
    checkGuidance()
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
    if (kind === 'botContextExcerpt') input.task?.excerpt(payload)
    if (kind === 'agentFileRead' && typeof payload.receiptPath === 'string')
      receipts.read(payload.receiptPath, String(payload.digest))
    if (kind === 'agentFileWriteFailed' && payload.uncertain) {
      (params.uncertainWrites ??= new Set()).add(String(payload.receiptPath))
      params.unknownReceipt = true
    }
    ctx.store.commitEffects({
      ...(write ? { records: writeEvidence(ctx, params, write, payload.projectId, payload.checkout, String(payload.receiptPath)) } : {}),
      events: [{ jobId, kind, payload, createdAt: new Date().toISOString() }],
    })
    ctx.onChanged?.()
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
    ensureWriteApproval, writable,
    verifyWriteScope,
  })
  const delegation = ctx.getDelegation()
  const caller = {
    home: !!params.home,
    receivingSummary: params.receivingSummary,
    conversationId: convId,
    jobId,
    assistantId,
    assistantName: params.assistantName ?? assistantId,
    projectId: params.boundProjectId,
    channelId: params.delegation?.sourceChannel ?? params.channelId,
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
  const memberRelay = params.channelCall === 'member' && !!params.delegation?.sourceChannel &&
    params.delegation.effectivePermission === 'readOnly' && !params.delegation.treeRoot && !params.delegation.matterInvitationId
  const canDispatch = params.channelCall ? (params.channelCall !== 'member' || memberRelay) && !!adapter?.channelCollaboration?.delegate
    : !params.isChannel && !adapter?.ordinaryOnly
  const originalTools = !temporary && !params.limitToPreview && canDispatch && delegation && (!params.fromQueuedNote || params.accessMode !== 'readOnly') && !params.fromExternalRequest
    ? delegation.createToolBridge(caller) ?? undefined : undefined
  const delegationTools = goal
    ? playbookBridge(ctx, params, originalTools, goal, () => verifyScope(false)) : originalTools
  const boundChoices = params.home?.maps.flatMap(map => map.members.flatMap(member =>
    member.choices.filter(c => c.projectId === projectId && c.root === params.checkoutRoot)
      .map(choice => ({ choice, readOnly: member.readOnly || choice.viewOnly }))))
  const boundBlocked = boundChoices && (!boundChoices.length || boundChoices.some(({choice}) => choice.denied))
  const boundReadOnly = boundChoices?.some(item => item.readOnly)
  const allowed = (path:string) => !scopeBlocked && !boundBlocked &&
    (!allowedDirs.length || allowedDirs.some(dir => path.startsWith(dir + '/'))) &&
    !boundChoices?.some(({choice}) => choice.allowedDirectories && !choice.allowedDirectories.some(dir => path.startsWith(dir + '/')))
  // Both repository documents follow the same workspace access and content checks.
  const allowFact = (path: string) => !!fileIntent &&
    !boundReadOnly && allowed(path) && allowedWrite(path) && params.accessMode !== 'readOnly' && !gitTools?.writingBlocked
  const gitTools = !boundBlocked && !params.automatedMatter && !scopeBlocked && !applying ? roundGit(ctx,params,{
    allowed, liveAccess, readOnly: !!boundReadOnly, hasClaim: () => !!(params.writeClaim || approvals.claim),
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
  let prompt = params.channelMaterials
    ? params.prompt + '\n本轮仅限所提供的材料，不能访问工程或其他会话。'
    : params.prompt
  if (product?.tools) prompt += '\n本轮通过 ' + adapter?.resolveToolName('channel_home') +
    ' 跨仓查阅 ' + product.names + '。每次用 project 指定完整工程标识，可直接 list、search 或 read，无需切换目录。不得用 ../ 跨仓。' +
    (product.canEdit ? '本轮已授权跨仓编辑。' + (params.secondaryOnly ? '当前工程只读。' : '负责工程用原文件工具。') +
      '其他可写工程用 channel_home，已有文件先 read，再用 edit 的 oldText 和 newText 精确修改或用 write 的 content 写入。' : '') +
    (product.canRun && !('measured' in product && product.measured.length) ? '在目标工程用 run 和 argv:["discover"] 获取本仓可用的验证命令，再用 run 原样传入返回的 argv。按回执报告证据编号和实测结果。' : '') +
    (params.boardCommands ? '工作台已绑定工程与用例路径。最终答复只输出约定的 JSON，不加围栏、总结、署名或操作说明。' : '答复注明工程标识和相对路径。')+'勿披露本机绝对路径。'
  if (product && 'measured' in product && product.measured.length)
    prompt += '\n本轮授权范围内的目录或实测数据如下。目录不能证明通过。优先核对已有用例，材料不足再按 argv 查询，不要重跑。\n'+product.measured.join('\n')
  if (product?.test && !params.boardCommands) prompt += '\n测试验收仅可在获准后用原工程文件工具写入 Spec 仓 docs/test/ 下的测试资料。'
  if (goal)
    prompt += '\n\n' + playbookInstructions(true)
  const facts = REPO_FACT_FILES.filter(allowFact)
  if (gitTools || facts.length)
    prompt += '\n\n【当前工程工具】仅适用于 '+params.checkoutSnapshot!.name+'。随仓事实正文仅供参考。可维护的工程事实文件：'+
      (facts.join('、') || '无')+'。其他工程事实文件仍受保护。'+
      (facts.includes('CONTEXT.md') ? '维护业务术语时，CONTEXT.md 沿用本轮普通文件权限，无需用户另行指定文件。' : '')
  if (fullFileAccess && !params.secondaryOnly && !boundReadOnly && !scopeBlocked && !boundBlocked && !params.unknownReceipt && !instruction.readOnly)
    prompt += '\n本轮工程文件可直接读写，忽略历史轮次的只读说明。短答、编号或确认应结合最近的问题和待办理解。若已要求写入且所缺信息已补齐，核对文件后直接完成，不重复询问权限。仅咨询、暂缓、取消或纯业务选择时不要自行写入。'
  if (gitTools) {
    const names = new Map(gitTools.definitions.map(({ name }) => [name, adapter?.resolveToolName(name) ?? name]))
    prompt += '\n可用 Git 工具：'+[...names.values()].join('、')+'。'+
      '以当前工具列表为准。工具缺失时如实说明，不要推断用户禁止了操作。历史轮次的工具说明仅供参考。'
    if (names.has('git_commit'))
      prompt += '核对后调用 '+names.get('git_commit')+'。它自动汇总本话题多轮未提交差异，无需再次编辑、选择或暂存。只报告回执中的 SHA 和未处理原因。'
    if (names.has('git_push'))
      prompt += '最后调用 '+names.get('git_push')+'，仅推送本话题至独立分支，报告远端核验结果。'
  }

  const allowDelegateTools = !params.isChannel && !params.channelCall && params.enabledSkills.some(s=>s.name === 'open-code-review-delegate' && s.available && s.enabled)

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

  const { resultBatch, verifyRecovery, hooks } = contextBridge(input, verifyRecipient, liveAccess,
    verifyScope, !!hasCheckout, !!scopeBlocked, !!boundBlocked, allowedDirs)
  const homeTools: ReturnType<NonNullable<typeof ctx.home>['round']> | undefined = params.home && ctx.home ? ctx.home.round({
    accessMode: params.accessMode, liveAccess,
    allowFact: (root,path) => root === params.checkoutRoot && allowFact(path),
    approveFact: (event,signal) => requestWriteApproval(event,signal),
    ...homeFiles,
    ...params.home,
    resultBatch, getContextWatermark,
    assistantId,
    sandboxMode: params.sandboxMode,
    ask: askQuestion,
    claim: ctx.projectWriteClaimAcquirer,
    signal: controller.signal,
  }) : undefined
  if (homeTools && gitTools && params.accessMode!=='readOnly') {
    const refreshed = await homeTools.refreshBound()
    if (refreshed) prompt+='\n\n【当前绑定工程规则和检出，仅作项目参考】\n'+refreshed
  }
  const allowedPath = (path: string) => !scopeBlocked && (!product || product.canRead(path)) &&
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
    skipUnchangedWrites: true,
    onFileCompared(path, digest) {
      params.comparedFiles ??= new Map()
      params.comparedFiles.set(path, digest)
    },
    onWriteRejected(path, reason) {
      if (!hasCheckout) return
      ctx.store.commitEffects({ events: [{ jobId, kind: 'agentFileWriteFailed',
        payload: { projectId, path, reason, uncertain: false }, createdAt: new Date().toISOString() }] })
    },
    host: params.host,
    allowFileTools: hasCheckout && !params.home,
    verifyToolResult: params.channelCall ? verifyRecipient : undefined,
    verifyToolAccess: params.channelCall ? async () => {
      if (controller.signal.aborted || ctx.isClosing() || ctx.contextSync?.isConversationInvalidated(convId)) {
        throw new WorkbenchError('CANCELED', '本轮频道调用已失效。', 409)
      }
      verifyRecipient()
      adapter?.validateTarget?.(ctx.store.directory, params.model)
      if (hasCheckout && !scopeBlocked) await verifyScope(false)
    } : params.delegation?.treeRoot ? async () => verifyScope(false) : adapter?.ordinaryOnly ? async () => {
      if (controller.signal.aborted || ctx.contextSync?.isConversationInvalidated(convId)) throw new WorkbenchError('CANCELED', '本轮已失效。', 409)
      if (hasCheckout && !scopeBlocked) await verifyScope(false)
      else adapter.validateTarget?.(ctx.store.directory, params.model)
    } : hasCheckout && !scopeBlocked ? async name => {
      if (['read', 'search_files', 'retrieve', 'record_progress', 'list_files', 'read_skill', 'read_project_wiki'].includes(name)) await verifyScope(false)
    } : undefined,
    resultBatch, getContextWatermark,
    ...hooks,
    ...(!params.automatedMatter && !params.channelMaterials && !params.matterExpert ? wordTools : {}),
    gitTools,
    ...(product?.tools ? {channelHomeTools: product.tools} : {}),
    ...(fileIntent || product ? {canWritePath: (path:string) => allowed(path) && allowedWrite(path) && !gitTools?.writingBlocked} : {}),
    ...(ocrTools ? { ocrTools } : {}),
    ...(delegationTools ? { delegationTools } : {}),
    ...(guiBroker && !params.automatedMatter
      ? {
          cuaTools: {
            definitions: guiBroker.toolDefinitions,
            invoke: async (name, args, _signal, toolCallId) => {
              if ((name === 'cua_browser_prepare' || name === 'cua_browser_run_steps') && hasCheckout && !scopeBlocked) {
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
                needsFreshApproval = true
                restrict(answer)
              }
              throw new WorkbenchError('CONFLICT', '尚未执行。请先核对此答复并调整方案：' + answer, 409)
            }
            checkInteractionWrite()
            const mode = writable()
            if (applying) {
              const destination = resolveSkillTarget(ctx, params, applying)
              if (target.preview?.() !== '内容未改变' || (!destination.found && target.path === destination.sourcePath)) {
                await requestWriteApproval(target, signal)
              }
              currentSkillDraft(ctx, params, applying)
              resolveSkillTarget(ctx, params, applying)
            } else if (!params.automatedMatter && (needsFreshApproval || mode === 'requestEdit')) {
              const newSpec = params.approvedSpec && !params.delegation && target.currentDigest === null &&
                /^docs\/spec\/(?:[^./][^/]*\/)*[^./][^/]*\.md$/.test(target.path)
              const candidate = isolated && params.delegation && ctx.getDelegation()?.verifyChannelTask(params.delegation.delegationId)?.approvedCandidate
              await ensureWriteApproval(target, signal, params.accessMode === 'requestEdit' && !needsFreshApproval && !!(newSpec || candidate))
            }
            signal.throwIfAborted()
            await verifyWriteScope(target.path)
            if (!applying && !needsFreshApproval && mode === 'fullAccess' && writable() === 'requestEdit') {
              await ensureWriteApproval(target, signal)
              await verifyWriteScope(target.path)
            }
          },
        }
      : {}),
    allowRepoFactWrite: allowFact,
    allowedPath,
    ...(scopedReadOnlyTools && !params.automatedMatter
      ? {
          // Isolated calls never search the recipient's private or channel history.
          onSearchMemoryAndHistory: temporary || params.ignoredMemoryIds?.length || params.channelCall === 'member' || params.channelCall === 'summary' ? undefined : params.professional ? channelSearch(ctx,params,()=>verifyScope(false)) : scopedReadOnlyTools.onSearchMemoryAndHistory,
          onReadProjectWiki: scopedReadOnlyTools.onReadProjectWiki,
          onReadSkill: scopedReadOnlyTools.onReadSkill,
        }
      : {}),
    onFileRead: recordRead,
    onFileWritten: (evt: DshFileWriteEvent) => {
      params.comparedFiles?.delete(evt.path)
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
                  params.verifyChannelDelivery?.()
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
    onInspectBotSetup: !temporary && !params.channelCall && !params.professional && !params.channelMaterials && !adapter?.setupToolsGuideOnly && adapter?.setupProbePolicy !== 'unsupported' && !params.matterId && ctx.conversationalSetup
      ? async (setupInput) => {
          try {
            const res = await ctx.conversationalSetup!.inspectBotSetup(setupInput, {}, params.channelId ? { channelId: params.channelId, conversationId: params.convId } : undefined)
            return { text: JSON.stringify(res, null, 2) }
          } catch (e) {
            return { text: e instanceof Error ? e.message : String(e), isError: true }
          }
        }
      : undefined,
    onProposeBotSetup: !temporary && !params.channelCall && !params.professional && !params.channelMaterials && !adapter?.setupToolsGuideOnly && adapter?.setupProbePolicy !== 'unsupported' && !params.matterId && ctx.conversationalSetup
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
    verifyRecovery,
    nextModelRequest: resultBatch.nextRequest,
    checkWrites: () => checkWrittenFiles(params, () => verifyScope(false)),
    checkDelivery: product?.checkDelivery,
    verifyRecipient: params.channelCall || product?.tools ? verifyRecipient : undefined,
    wasQuestionDisconnected: () => questionDisconnected,
    releaseApprovalClaim: () => {
      approvals.release()
    },
  }
}
