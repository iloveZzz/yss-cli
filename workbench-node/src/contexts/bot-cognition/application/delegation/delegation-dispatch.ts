import { assertAgentHost, captureAgentPolicy } from '../../../agent-runtime/index.js'
import { BoardRuns } from './board-runs.js'
import { conversationPermission } from '../../../../protocol/contracts/bot-access.js'
import {
  DELEGATION_STATUS_LABELS,
  delegateToolInputSchema,
  type followUpDelegationToolInputSchema,
  type DelegationBatchRecord,
  type DelegationTaskRecord,
  type WorkbenchDelegationGuardrails,
} from '../../../../protocol/contracts/bot-delegation.js'
import { currentAccess, savedAccess } from '../task-access.js'
import { terminalJobStatus } from '../../../../kernel/storage/history.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { getDefaultAgentRuntimeRegistry, normalizeActiveAgentHost } from '../../../agent-runtime/index.js'
import { getRoot } from '../../../spec-governance/index.js'
import { probeGitBaseline } from '../../../execution-sandbox/index.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import {
  detectDelegationCycle,
  isDelegationFollowUpAllowed,
  isDelegationNonTerminal,
  isDelegationRetryable,
  isDelegationTerminal,
  resolveDelegationPermission,
  resolveDelegationTimeoutSec,
} from '../../domain/delegation-state-machine.js'
import {
  computeBotFolderScope,
  freshAssistantConversation,
  parseBotAssistantOptions,
} from '../admin/local-bots-admin.js'
import type { DelegationExecutor } from './delegation-executor.js'
import {
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  BOT_OPTIONS_KIND,
  BOT_DELEGATION_BATCH_KIND,
  BOT_DELEGATION_TASK_KIND,
  atAttempt,
  asArr,
  asObj,
  buildDelegatedTaskPrompt,
  formatReceiptForCaller,
  type DelegationCallerContext,
  type DelegationLedger,
  type DelegationSharedState,
} from './delegation-types.js'

type Initial = ReturnType<typeof delegateToolInputSchema.parse>
type FollowUp = ReturnType<typeof followUpDelegationToolInputSchema.parse>
type Request = {
  caller: DelegationCallerContext
  input: Initial | FollowUp
  kind: 'initial' | 'follow_up' | 'retry'
  automatic?: boolean
  retryBatchId?: string
}
type Prepared = Request & {
  projectId: string | null
  checkout: Awaited<ReturnType<DelegationSharedState['admin']['checkout']>> | null
  sameRepository?: boolean
  previousAttempt?: number
  replay?: DelegationTaskRecord
}
type Acceptance = {
  task: DelegationTaskRecord
  start?: { prompt: string; projectRootPath: string | null; batch?: DelegationBatchRecord }
}

export class DelegationDispatcher {
  readonly boardRuns: BoardRuns
  constructor(
    private readonly state: DelegationSharedState,
    private readonly ledger: DelegationLedger,
    private readonly executor: DelegationExecutor,
  ) { this.boardRuns = new BoardRuns(state, ledger, executor.trees) }

  private resolveTargetProject(
    caller: DelegationCallerContext,
    targetOptions: ReturnType<typeof parseBotAssistantOptions>,
    explicitTarget?: string,
  ): { projectId: string | null; projectName: string | null; projectRootPath: string | null } {
    const clean = explicitTarget?.trim()
    if (clean === 'no_project') {
      return { projectId: null, projectName: null, projectRootPath: null }
    }
    const activeProjects = this.state.workbench.catalog().projects.filter(p => p.active === true)

    let chosenId: string | null = null
    if (clean) {
      const exact = activeProjects.find(p => String(p.id) === clean)
      if (exact) {
        chosenId = String(exact.id)
      } else {
        const byName = activeProjects.filter(p => String(p.name) === clean)
        if (byName.length === 1) chosenId = String(byName[0]!.id)
        else if (byName.length > 1) {
          throw new WorkbenchError('CONFLICT', `工程名称「${clean}」不唯一，请改传明确工程 ID。`, 409)
        } else {
          throw new WorkbenchError('NOT_FOUND', `显式指定的目标工程「${clean}」不存在或已停用。`, 404)
        }
      }
    } else if (targetOptions.projectBinding.enabled && targetOptions.projectBinding.projectId) {
      chosenId = targetOptions.projectBinding.projectId
    } else if (caller.projectId) {
      chosenId = caller.projectId
    }

    if (!chosenId) {
      return { projectId: null, projectName: null, projectRootPath: null }
    }

    const project = this.state.store.find('projects', chosenId)
    if (!project || project.active !== true) {
      throw new WorkbenchError('CONFLICT', `目标工程 ${chosenId} 不存在或已归档，拒绝派发。`, 409)
    }
    if (!this.state.workbench.projectDirectoryStatus(chosenId).available) {
      throw new WorkbenchError('CONFLICT', `目标工程 ${String(project.name ?? chosenId)} 本地目录不可用，拒绝派发。`, 409)
    }
    const rootPath = getRoot(project)
    const folderScope = computeBotFolderScope(targetOptions, chosenId, rootPath)
    if (folderScope.mode === 'blocked' || folderScope.reason) {
      throw new WorkbenchError(
        'FORBIDDEN',
        `目标助手对工程「${String(project.name ?? chosenId)}」的目录范围为禁止访问（${folderScope.reason ?? 'FR-22'}），拒绝派发。`,
        403,
        { reason: 'DELEGATION_PROJECT_FORBIDDEN' },
      )
    }
    return {
      projectId: chosenId,
      projectName: String(project.name ?? chosenId),
      projectRootPath: rootPath,
    }
  }

  private assertCanDispatch(
    caller: DelegationCallerContext,
    targetAssistantId: string,
    inputTextForSecretScan: string,
    phase: Request['kind'] | 'start',
  ): {
    targetBot: ModelRow
    targetOptions: ReturnType<typeof parseBotAssistantOptions>
    guardrails: WorkbenchDelegationGuardrails
  } {
    if (this.state.closed || !this.state.ports) throw new WorkbenchError('UNAVAILABLE', '委派执行服务不可用。', 503)
    if (this.state.ports.isStalled()) {
      throw new WorkbenchError('SERVICE_STALLED', '工作台处于服务停滞态，禁止发起新委派或续轮。', 503)
    }
    if (this.state.ports?.isConversationInvalidated(caller.conversationId)) {
      throw new WorkbenchError('FORBIDDEN', '当前会话已触发敏感失效，禁止发起委派。', 403)
    }
    const parentConversation = this.state.directoryRepo.find(BOT_CONVERSATION_KIND, caller.conversationId)
    if (!parentConversation || parentConversation.archived || this.state.ports.isConversationInvalidated(caller.rootConversationId)) {
      throw new WorkbenchError('CONFLICT', '来源会话已归档、删除或失效。', 409)
    }
    if (caller.parentDelegationId) {
      const parent = this.ledger.requireTask(caller.parentDelegationId)
      if (parent.matterInvitationId) {
        throw new WorkbenchError('FORBIDDEN', '受邀专家在原邀请任务内不能转派。', 403)
      }
      if (parent.calleeConversationId !== caller.conversationId || parent.calleeAssistantId !== caller.assistantId
          || (parent.matterId ?? null) !== (caller.matterId ?? null) || parent.status === 'canceling'
          || (isDelegationTerminal(parent.status)
            && !(parent.status === 'interrupted' && parent.summaryBatchId && (phase === 'retry' || phase === 'start')))) {
        throw new WorkbenchError('CONFLICT', '原上级委派已结束或与当前会话、成员或事项不符。', 409)
      }
    }
    if (phase === 'initial' || phase === 'follow_up') {
      const job = this.state.jobLedger.findJob(caller.jobId)
      if (job && (terminalJobStatus(String(job.status)) || job.status === 'stopping')) {
        throw new WorkbenchError('CONFLICT', '父轮次已经结束派发。', 409)
      }
    }
    const policy = this.ledger.matterPolicy(caller.matterId) ?? (caller.channelId ? this.state.ports.matter : undefined)
    if (caller.channelId && !caller.matterId) this.ledger.channelMember(caller, targetAssistantId)
    if (policy && ((phase !== 'start' && !policy.canDelegate(caller)) || !policy.canTarget(caller, targetAssistantId))) {
      throw new WorkbenchError('FORBIDDEN', '成员没有调用权限，或目标不在当前范围内。', 403)
    }
    const callerOpts = parseBotAssistantOptions(this.state.directoryRepo.find(BOT_OPTIONS_KIND, caller.assistantId))
    if (!callerOpts.delegation.canDelegate) {
      throw new WorkbenchError('FORBIDDEN', '当前助手已关闭「允许主动委派」开关，无法发起跨 Bot 委派。', 403, {
        reason: 'DELEGATION_CALLER_DISABLED',
      })
    }

    // Input secret scan (FR-06 Fail-Closed: zero task/session created)
    const secretScan = scanStructuredSecrets('delegation-input', inputTextForSecretScan)
    if (!secretScan.clean) {
      const firstRule = secretScan.findings[0]?.rule ?? 'secret_pattern'
      throw new WorkbenchError(
        'FORBIDDEN',
        `委派输入内容检测到疑似真实凭据/密钥（${firstRule}），已阻断跨 Bot 派发。`,
        403,
        { reason: 'DELEGATION_INPUT_SECRET_BLOCKED', rule: firstRule },
      )
    }

    const guardrails = this.ledger.getGuardrails()
    const nextDepth = caller.hopDepth + 1
    if (nextDepth > guardrails.maxDepth) {
      throw new WorkbenchError(
        'CONFLICT',
        `委派调用深度（${nextDepth}）超过工作台最大深度上限（${guardrails.maxDepth}），已拒绝派发。`,
        409,
        { reason: 'DELEGATION_MAX_DEPTH_EXCEEDED' },
      )
    }

    const cycle = detectDelegationCycle(caller.ancestorAssistantIds, caller.assistantId, targetAssistantId)
    if (cycle) {
      throw new WorkbenchError(
        'CONFLICT',
        `检测到跨 Bot 循环委派（${cycle.join(' -> ')}），已拒绝派发。`,
        409,
        { reason: 'DELEGATION_CYCLE_DETECTED' },
      )
    }

    // Fan-out limits per parent job (FR-06)
    const tasks = phase === 'start' ? [] : this.ledger.allTasks()
    const concurrentCount = tasks.filter(t => t.parentJobId === caller.jobId && isDelegationNonTerminal(t.status)).length
    const cumulativeCount = tasks.reduce((count, t) =>
      count + t.attempts.filter(a => (a.parentJobId ?? t.parentJobId) === caller.jobId && a.kind !== 'retry').length, 0)
    if (phase !== 'start' && concurrentCount >= guardrails.maxConcurrentFanOut) {
      throw new WorkbenchError(
        'CONFLICT',
        `本轮并发在途子任务已达上限（${concurrentCount}/${guardrails.maxConcurrentFanOut}），请等待已有子任务收敛后再派发。`,
        409,
        { reason: 'DELEGATION_FANOUT_LIMIT_EXCEEDED' },
      )
    }
    if (phase !== 'start' && phase !== 'retry' && cumulativeCount >= guardrails.maxCumulativeFanOut) {
      throw new WorkbenchError(
        'CONFLICT',
        `本轮累计发起子任务已达上限（${cumulativeCount}/${guardrails.maxCumulativeFanOut}），已拒绝继续派发。`,
        409,
        { reason: 'DELEGATION_FANOUT_LIMIT_EXCEEDED' },
      )
    }

    if (callerOpts.delegation.allowedTargetMode === 'selected' && !callerOpts.delegation.allowedTargetIds.includes(targetAssistantId)) {
      throw new WorkbenchError(
        'FORBIDDEN',
        `目标助手 ${targetAssistantId} 不在当前助手允许委派的白名单中。`,
        403,
        { reason: 'DELEGATION_TARGET_NOT_WHITELISTED' },
      )
    }

    const catalog = this.state.directoryRepo.find(BOT_CATALOG_KIND, 'main')
    const callerBot = asArr(catalog?.assistants).find(a => String(a.id) === caller.assistantId)
    if (!callerBot || callerBot.archived === true) {
      throw new WorkbenchError('CONFLICT', '原发起人已归档或不存在，无法继续派发。', 409)
    }
    if (caller.channelId) {
      const channel = asArr(catalog?.channels).find(c => c.id === caller.channelId && c.archived !== true)
      const members = asObj(channel?.settings).memberIds
      if (!Array.isArray(members) || !members.includes(caller.assistantId)) {
        throw new WorkbenchError('FORBIDDEN', '原发起人已不属于来源频道。', 403)
      }
    }
    const callerRuntime = asObj(asObj(callerBot.settings).runtime)
    const callerHost = normalizeActiveAgentHost(callerRuntime.host)
    if (!callerHost || (caller.matterId || caller.channelId ? !getDefaultAgentRuntimeRegistry().get(callerHost)?.channelCollaboration?.delegate
        : getDefaultAgentRuntimeRegistry().get(callerHost)?.ordinaryOnly)
        || (getDefaultAgentRuntimeRegistry().requiresExplicitModel(callerHost)
          && !(asObj(callerRuntime.model).id && asObj(callerRuntime.model).provider))) {
      throw new WorkbenchError('FORBIDDEN', '原发起人当前宿主不支持跨 Bot 委派。', 403)
    }
    const targetBot = asArr(catalog?.assistants).find(a => String(a.id) === targetAssistantId)
    if (!targetBot || targetBot.archived === true) {
      throw new WorkbenchError('CONFLICT', `目标助手 ${targetAssistantId} 不存在或已归档，无法委派。`, 409, {
        reason: 'DELEGATION_TARGET_UNAVAILABLE',
      })
    }
    const targetOptions = parseBotAssistantOptions(this.state.directoryRepo.find(BOT_OPTIONS_KIND, targetAssistantId))
    if (!targetOptions.delegation.allowBeingDelegated) {
      throw new WorkbenchError('FORBIDDEN', `目标助手「${String(asObj(targetBot.settings).name ?? targetAssistantId)}」已关闭允许被委派开关。`, 403, {
        reason: 'DELEGATION_TARGET_DISABLED',
      })
    }

    const runtime = asObj(asObj(targetBot.settings).runtime)
    const host = normalizeActiveAgentHost(runtime.host)
    assertAgentHost(host, savedAccess(asObj(this.state.jobLedger.findJob(caller.jobId)?.bot).taskAccess))
    if (host && (caller.matterId || caller.channelId ? !getDefaultAgentRuntimeRegistry().get(host)?.channelCollaboration?.receiveDelegation
        : getDefaultAgentRuntimeRegistry().get(host)?.ordinaryOnly)) {
      throw new WorkbenchError('FORBIDDEN', '目标助手的运行宿主仅支持普通会话，不能跨 Bot 委派。', 403)
    }
    if (!host) {
      throw new WorkbenchError('NOT_READY', '目标助手未配置受支持的运行宿主。', 503)
    }
    const model = runtime.model && typeof runtime.model === 'object' && !Array.isArray(runtime.model)
      ? (runtime.model as { provider?: unknown; id?: unknown })
      : null
    const hasModel = Boolean(model && typeof model.provider === 'string' && model.provider && typeof model.id === 'string' && model.id)
    if (getDefaultAgentRuntimeRegistry().requiresExplicitModel(host) && !hasModel) {
      throw new WorkbenchError('CONFLICT', `目标助手「${String(asObj(targetBot.settings).name ?? targetAssistantId)}」尚未显式选择模型，无法执行委派。`, 409)
    }

    return { targetBot, targetOptions, guardrails }
  }

  private replay({ caller, input, kind }: Request): DelegationTaskRecord | undefined {
    if (!input.requestId) return
    for (const task of this.ledger.allTasks()) {
      if (task.parentConversationId !== caller.conversationId || task.callerAssistantId !== caller.assistantId) continue
      const prior = task.attempts.find(a => (a.parentJobId ?? task.parentJobId) === caller.jobId
        && (a.requestId ?? (a.kind === 'initial' ? task.idempotencyKey : null)) === input.requestId)
      if (!prior) continue
      const samePayload = prior.requestDigest
        ? prior.requestDigest === sha256(JSON.stringify(input))
        : 'targetAssistantId' in input && task.calleeAssistantId === input.targetAssistantId
          && task.title === input.title && task.taskBrief === input.taskBrief
          && task.expectedOutputHint === (input.expectedOutputHint ?? null)
          && (!input.projectTarget || (input.projectTarget === 'no_project' ? !task.targetProjectId : input.projectTarget === task.targetProjectId))
      if (prior.kind !== kind || !samePayload || (task.matterId ?? null) !== (caller.matterId ?? null)) {
        throw new WorkbenchError('CONFLICT', '该请求标识已用于不同的委派内容、工程或接收者，请核对原请求。', 409, {
          reason: 'DELEGATION_REQUEST_CONFLICT',
        })
      }
      return atAttempt(task, prior.attempt)
    }
  }

  private check(request: Request) {
    const { caller, input, kind } = request
    const previous = 'delegationId' in input ? this.ledger.requireTask(input.delegationId) : undefined
    if (previous) {
      if (previous.callerAssistantId !== caller.assistantId || previous.parentConversationId !== caller.conversationId
          || (previous.matterId ?? null) !== (caller.matterId ?? null)
          || previous.parentDelegationId !== caller.parentDelegationId) {
        throw new WorkbenchError('FORBIDDEN', '仅原发起助手在原事项和原会话中可继续这项委派。', 403, {
          reason: 'DELEGATION_FOLLOWUP_FORBIDDEN',
        })
      }
      if (!(kind === 'retry' ? (isDelegationRetryable(previous.status) || this.ledger.matterPolicy(previous.matterId)?.canRetryReturned?.(previous) === true) : isDelegationFollowUpAllowed(previous.status))) {
        throw new WorkbenchError('CONFLICT', `当前状态「${DELEGATION_STATUS_LABELS[previous.status]}」不支持续问或重试。`, 409, {
          reason: 'DELEGATION_FOLLOWUP_CONFLICT',
        })
      }
      if (previous.summaryBatchId) {
        throw new WorkbenchError('CONFLICT', '已有下属结果待汇总，请只恢复汇总，不能重跑原任务。', 409)
      }
      if (kind === 'retry' && previous.parentDelegationId && previous.batchId) {
        const parent = this.ledger.requireTask(previous.parentDelegationId)
        const source = this.ledger.getBatch(previous.batchId)
        if (!source || source.parentDelegationId !== parent.id || (source.parentAttempt ?? 1) !== parent.attemptCount) {
          throw new WorkbenchError('CONFLICT', '原上级的委派尝试已变化，不能将旧下属结果交给新尝试。', 409)
        }
      }
      if (previous.calleeConversationId && this.state.ports?.isConversationInvalidated(previous.calleeConversationId)) {
        throw new WorkbenchError('FORBIDDEN', '原隔离会话已经失效，禁止续问或重试。', 403)
      }
    }
    const targetId = 'targetAssistantId' in input ? input.targetAssistantId : previous!.calleeAssistantId
    const scanText = 'taskBrief' in input ? [input.title, input.taskBrief, input.expectedOutputHint].join('\n') : input.prompt
    const options = this.assertCanDispatch(caller, targetId, scanText, kind)
    if (caller.channelId && caller.parentDelegationId && !caller.matterId &&
        (kind !== 'initial' || input.executionMode !== 'sync_wait' || !('targetAssistantId' in input) ||
         (input.permissionCap && input.permissionCap !== 'readOnly') || input.relayFrom || input.linkedFrom ||
         input.dependsOn?.length || input.requiredChecks?.length || input.requiredVerifierIds?.length))
      throw new WorkbenchError('FORBIDDEN', '频道成员仅可同步转交只读问题，不得转交写入、工作树或异步续办。', 403)
    const explicit = 'projectTarget' in input ? input.projectTarget : previous ? previous.targetProjectId ?? 'no_project' : undefined
    const target = caller.matterId ? this.ledger.matterPolicy(caller.matterId)?.targetProject?.(caller.matterId, targetId, explicit) : undefined
    const member = caller.channelId && !caller.matterId ? this.ledger.channelMember(caller, targetId) : undefined
    const project = this.resolveTargetProject(caller, options.targetOptions, member ? member.projectId ?? 'no_project' : target ?? explicit)
    if (member && explicit && explicit !== (member.projectId ?? 'no_project') && explicit !== member.projectName)
      throw new WorkbenchError('FORBIDDEN', '频道调用仅可使用成员负责的工程。', 403)
    return { ...options, previous, project }
  }

  private async prepare(request: Request): Promise<Prepared> {
    const replay = this.replay(request)
    if (replay) return { ...request, replay, projectId: replay.targetProjectId, checkout: null }
    const { project, previous } = this.check(request)
    if (request.caller.matterId) {
      const target = 'targetAssistantId' in request.input ? request.input.targetAssistantId : previous!.calleeAssistantId
      await this.ledger.matterPolicy(request.caller.matterId)?.preflight?.(request.caller.matterId, target)
    }
    const checkout = project.projectId ? await this.state.admin.checkout(project.projectId) : null
    const held = request.caller.holdsProjectWriteLock
    let sameRepository = !!held && held === project.projectId
    if (checkout && held && !sameRepository && request.input.executionMode === 'sync_wait') {
      try {
        const owner = await this.state.admin.checkout(held)
        const [a,b] = await Promise.all([probeGitBaseline(owner.path),probeGitBaseline(checkout.path)])
        const x = a.baseline.commonDirIdentity, y = b.baseline.commonDirIdentity
        sameRepository = x.volume === y.volume && x.index === y.index
      } catch { sameRepository = true }
    }
    return { ...request, projectId: project.projectId, checkout, sameRepository, previousAttempt: previous?.attemptCount }
  }

  private batchFor(request: Prepared, task: DelegationTaskRecord, now: string): DelegationBatchRecord | undefined {
    if (task.executionMode === 'sync_wait') return
    const { caller, kind, retryBatchId } = request
    const parentAttempt = caller.parentDelegationId ? this.ledger.requireTask(caller.parentDelegationId).attemptCount : undefined
    const sameRecipient = (batch: DelegationBatchRecord) => batch.parentJobId === caller.jobId
      && batch.parentConversationId === caller.conversationId && batch.parentDelegationId === caller.parentDelegationId
      && batch.wakeTargetAssistantId === caller.assistantId && (kind !== 'retry' || batch.traceId === task.traceId)
      && (batch.matterId ?? null) === (task.matterId ?? null) && batch.parentAttempt === parentAttempt
    const existing = retryBatchId ? this.ledger.getBatch(retryBatchId)
      : kind !== 'retry' && task.joinPolicy === 'all'
        ? this.ledger.allBatches().find(b => sameRecipient(b) && b.joinPolicy === 'all'
          && !b.dispatchClosedAt && b.wakeStatus === 'waiting')
        : null
    if (existing && (!sameRecipient(existing) || existing.dispatchClosedAt || existing.wakeStatus !== 'waiting')) {
      throw new WorkbenchError('CONFLICT', '不能合并到其他事项、发起人、调用链或已结束派发的批次。', 409)
    }
    const batch: DelegationBatchRecord = existing ?? {
      id: retryBatchId ?? newId(), traceId: task.traceId, matterId: task.matterId, parentAttempt,
      audienceRevision: task.audienceRevision, recipientDigest: task.callerDigest,
      originalRecipientId: caller.assistantId, roleRevision: task.roleRevision,
      recipientIdentityDigest: task.callerIdentityDigest, materialScopeDigest: task.callerScopeDigest,
      parentConversationId: caller.conversationId, parentJobId: caller.jobId,
      parentDelegationId: caller.parentDelegationId, wakeTargetAssistantId: caller.assistantId,
      parentChannelId: caller.channelId, joinPolicy: task.joinPolicy,
      delegationIds: [], wokenDelegationIds: [], wakeStatus: 'waiting', wakeCancelReason: null,
      dispatchClosedAt: kind === 'retry' && !retryBatchId ? now : null,
      createdAt: now, updatedAt: now,
    }
    if (!batch.delegationIds.includes(task.id)) batch.delegationIds.push(task.id)
    batch.memberAttempts = { ...batch.memberAttempts, [task.id]: task.attemptCount }
    batch.updatedAt = now
    return batch
  }

  private acceptInTx(prepared: Prepared): Acceptance {
    const { caller, input, kind, checkout } = prepared
    const replay = this.replay(prepared)
    if (replay) return { task: replay }
    if (prepared.replay) throw new WorkbenchError('CONCURRENT_CHANGE', '原委派记录已变化，请重新核对。', 409)
    const { targetBot, targetOptions, previous, project, guardrails } = this.check(prepared)
    if (prepared.previousAttempt !== previous?.attemptCount || prepared.projectId !== project.projectId
        || (checkout && (checkout.projectId !== project.projectId || checkout.path !== project.projectRootPath))) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '委派任务或目标工程在准备期间已变化，请重新核对。', 409)
    }
    const isolated = previous?.calleeConversationId
      ? this.state.directoryRepo.find(BOT_CONVERSATION_KIND, previous.calleeConversationId) : null
    if (!isolated && kind === 'follow_up') throw new WorkbenchError('CONFLICT', '原委派隔离会话不存在，无法续问。', 409)
    if (isolated && (isolated.archived || isolated.ownerId !== targetBot.id || isolated.delegationId !== previous?.id)) {
      throw new WorkbenchError('CONFLICT', '原委派隔离会话已失效或归属变化。', 409)
    }
    const now = new Date().toISOString()
    const target = asObj(targetBot.settings)
    const explicitCap = 'permissionCap' in input ? input.permissionCap : previous?.permissionCap
    const parent = asObj(this.state.jobLedger.findJob(caller.jobId)?.bot)
    const originAccess = savedAccess(parent.taskAccess)
    const priorAccess = savedAccess(isolated?.sourceAccess)
    const inherited = (kind === 'retry' ? priorAccess : undefined) ?? originAccess
    const sourceAccess = inherited && { ...inherited, ...captureAgentPolicy(priorAccess, originAccess) }
    assertAgentHost(asObj(target.runtime).host, sourceAccess)
    const origin = sourceAccess ? resolveDelegationPermission(currentAccess(this.state.directoryRepo, sourceAccess),
      conversationPermission(parent.accessMode, 'readOnly')) : 'readOnly'
    const permission = !checkout
      ? 'readOnly' : resolveDelegationPermission(origin, previous && (!previous.matterId || kind === 'retry')
        ? previous.effectivePermission : explicitCap)
    const timeoutSec = resolveDelegationTimeoutSec({
      requestedSec: input.timeoutSec,
      defaultSec: guardrails.defaultTimeoutSec,
      parentRemainingMs: caller.parentDeadlineMs === null ? null : caller.parentDeadlineMs - Date.now(),
    })
    const conv = isolated ?? freshAssistantConversation(targetBot, targetOptions)
    const attempts = previous?.attempts.slice() ?? []
    if (previous) {
      const last = attempts.at(-1)!
      attempts[attempts.length - 1] = {
        ...last, parentJobId: previous.parentJobId, batchId: previous.batchId, evidenceRef: previous.evidenceRef,
        effectivePermission: previous.effectivePermission, executionMode: previous.executionMode, joinPolicy: previous.joinPolicy,
        timeoutSec: previous.timeoutSec, calleeAssistantNameSnapshot: previous.calleeAssistantNameSnapshot,
        targetProjectName: previous.targetProjectName,
        summary: previous.resultSummary, fullReplyTruncated: previous.fullReplyTruncated, fullReplyLength: previous.fullReplyLength,
        structuredResult: previous.structuredResult, changeFilePaths: previous.changeFilePaths,
      }
    }
    const attempt = (previous?.attemptCount ?? 0) + 1
    const brief = 'taskBrief' in input ? input.taskBrief : input.prompt
    const task: DelegationTaskRecord = {
      id: previous?.id ?? newId(), matterId: caller.matterId ?? null, traceId: previous?.traceId ?? caller.traceId,
      matterInvitationId: previous?.matterInvitationId,
      callerDigest: previous?.callerDigest, recipientDigest: previous?.recipientDigest,
      batchId: null, idempotencyKey: previous ? previous.idempotencyKey : input.requestId ?? null,
      rootConversationId: caller.rootConversationId, rootConversationTitle: caller.rootConversationTitle, rootJobId: caller.rootJobId,
      parentConversationId: caller.conversationId, parentJobId: caller.jobId, parentDelegationId: caller.parentDelegationId,
      parentChannelId: caller.channelId, hopDepth: caller.hopDepth + 1,
      ancestorAssistantIds: [...new Set([...caller.ancestorAssistantIds, caller.assistantId])],
      callerAssistantId: caller.assistantId, callerAssistantNameSnapshot: caller.assistantName,
      calleeAssistantId: String(targetBot.id), calleeAssistantNameSnapshot: String(target.name ?? targetBot.id),
      calleeConversationId: String(conv.id), targetProjectId: project.projectId, targetProjectName: project.projectName,
      permissionCap: explicitCap, effectivePermission: permission, executionMode: input.executionMode, joinPolicy: input.joinPolicy,
      title: 'title' in input ? input.title : previous!.title, taskBrief: previous?.taskBrief ?? brief,
      expectedOutputHint: 'expectedOutputHint' in input ? input.expectedOutputHint ?? null : previous?.expectedOutputHint ?? null,
      timeoutSec, deadlineAt: new Date(Date.now() + timeoutSec * 1000).toISOString(), status: 'queued', attemptCount: attempt,
      queuedReason: null, waitingReason: null, waitingType: null, failureCode: null, failureDetail: null,
      resultSummary: null, structuredResult: null, fullReplyTruncated: false, fullReplyLength: 0, changeFilePaths: [],
      evidenceRef: null, lastCalleeJobId: null, protectiveWriteLockHeld: false, sourceTombstone: null,
      createdAt: previous?.createdAt ?? now, startedAt: null, endedAt: null, updatedAt: now, durationMs: null,
      attempts: [...attempts, {
        attempt, kind, prompt: brief, jobId: null, status: 'queued', startedAt: now, endedAt: null,
        durationMs: null, summary: null, failureCode: null, failureDetail: null, parentJobId: caller.jobId,
        requestId: input.requestId ?? null, requestDigest: sha256(JSON.stringify(input)),
        managedIdentity: checkout?.managedIdentity, inputVersion: checkout?.head ?? null, checkoutIdentity: checkout?.identity ?? null,
      }],
      timeline: [...(previous?.timeline ?? []).slice(-63), { at: now, status: 'queued', reason: kind, attempt }],
    }
    const current = task.attempts.at(-1)!
    // A staged file outside the delegated scope does not change the approved checkout.
    // Keep the grant's identity only while the original repository, branch and HEAD match.
    const oldAttempt=previous?.attempts.at(-1)
    if (task.matterId && previous?.worktreeId && oldAttempt?.managedIdentity &&
        oldAttempt.managedIdentity===checkout?.managedIdentity && oldAttempt.checkoutIdentity &&
        this.state.ports?.canWriteMatter?.(task.matterId,task.calleeAssistantId,checkout.projectId,oldAttempt.checkoutIdentity))
      current.checkoutIdentity=oldAttempt.checkoutIdentity
    const policy = this.ledger.matterPolicy(task.matterId)?.authorize(task, 'dispatch')
    if (policy?.pauseReason) throw new WorkbenchError('MATTER_PAUSED', policy.pauseReason, 409)
    if ((previous && previous.matterInvitationId !== policy?.matterInvitationId)
        || (policy?.approvedBrief !== undefined) !== Boolean(policy?.matterInvitationId)) {
      throw new WorkbenchError('FORBIDDEN', '原邀请或频道成员身份已改变，请按当前身份发起新委派。', 403)
    }
    task.matterInvitationId = policy?.matterInvitationId
    const member = this.ledger.verifyChannelTask(task)
    task.effectivePermission = resolveDelegationPermission(permission, member?.permission ?? policy?.permission)
    if (member?.sandboxRequired || member && targetOptions.defaultSandbox) conv.sandboxMode = 'required'
    if (policy?.approvedBrief !== undefined) {
      if (!policy.approvedBrief.trim() || !scanStructuredSecrets('expert-brief', policy.approvedBrief).clean) {
        throw new WorkbenchError('FORBIDDEN', '获准专家简报为空或包含敏感凭据，未投递。', 403)
      }
      task.title = '受邀专家核对'
      task.taskBrief = current.prompt = policy.approvedBrief
      task.expectedOutputHint = null
    }
    const writable = task.effectivePermission !== 'readOnly'
    const pinned = asObj(isolated?.checkout)
    const initial = 'targetAssistantId' in input ? input : undefined
    if (initial?.relayFrom && (!checkout || caller.home))
      throw new WorkbenchError('FORBIDDEN','引用成果必须明确受管工程及当前权限。',403)
    if (previous?.worktreeResult === 'reclaimed') throw new WorkbenchError('CONFLICT', '工作树已回收，请通过 linkedFrom 新开关联委派。', 409)
    task.homeDelegation = previous?.homeDelegation ?? !!caller.home
    if (previous?.worktreeId || initial?.relayFrom || (writable && checkout && !task.homeDelegation)) {
      if (writable) task.worktreeKey = checkout?.repositoryKey
      task.worktreeResult = previous?.worktreeResult
      task.worktreeNote = previous?.worktreeNote
      if (writable) this.executor.trees.assertIndependent(task)
      if (initial?.needsLocalChanges) throw new WorkbenchError('CONFLICT', '依赖未提交内容，请等待包含所需修改的可用提交。', 409)
      const related = (id: string, linked = false) => {
        const source = this.ledger.requireTask(id)
        if (!source.worktreeId || source.rootConversationId !== caller.rootConversationId ||
            source.callerAssistantId !== caller.assistantId || source.parentConversationId !== caller.conversationId ||
            source.targetProjectId !== task.targetProjectId || source.matterId !== task.matterId ||
            (source.worktreeResult === 'reclaimed') !== linked || source.sourceTombstone)
          throw new WorkbenchError('FORBIDDEN', '仅可引用同一来源、同一工程且状态匹配的成果。', 403)
        return source
      }
      const relay = initial?.relayFrom ? related(initial.relayFrom) : undefined
      if (relay && (!isDelegationFollowUpAllowed(relay.status) || initial?.linkedFrom))
        throw new WorkbenchError('CONFLICT', '接力前须等原写入者退出并核实原成果。', 409)
      const prior = previous ?? relay
      if (prior?.worktreeId) {
        const record = this.state.directoryRepo.find('botDelegationWorktree',prior.worktreeId)
        if (!writable && record && typeof record.version === 'number') {
          if (prior.worktreeReviewVersion!==undefined && prior.worktreeReviewVersion!==record.version)
            throw new WorkbenchError('CONFLICT','只读核对版本已变化，请重新指定。',409)
          if (typeof record.revision!=='string' || record.unconfirmed)
            throw new WorkbenchError('CONFLICT','缺少已核对的有效版本，不能只读接力。',409)
          task.worktreeReviewRevision=record.revision
          task.worktreeReviewVersion = record.version
          task.worktreeNote = '只读核对候选 v' + record.version
        }
        if (record?.removed || record?.pending || record?.review || (!writable && !record) ||
            (record && record.taskId !== prior.id && prior.worktreeReviewVersion === undefined) ||
            (writable && prior.worktreeReviewVersion !== undefined && (!previous || record?.taskId!==previous.id)))
          throw new WorkbenchError('CONFLICT','原成果已交接、回收或待核对，请从当前负责人处继续。',409)
      }
      task.worktreeId = prior?.worktreeId ?? task.id
      task.linkedFrom = initial?.linkedFrom ? related(initial.linkedFrom,true).id : previous?.linkedFrom
      task.worktreeDependencies = [...new Set([...(prior?.worktreeDependencies ?? []), ...(initial?.dependsOn ?? []).map(id => related(id).worktreeId!)])]
      task.worktreeChecks = [...new Set([...(prior?.worktreeChecks ?? []), ...(initial?.requiredChecks ?? []), ...[...initial?.requiredVerifierIds ?? [], ...policy?.requiredVerifierIds ?? []].map(id=>'verifier:'+id)])]
      const registered=this.state.ports?.verifiers?.listMatterVerifiers(task.targetProjectId!,!!task.matterId).items ?? []
      task.worktreeChecks=task.worktreeChecks.map(label=>{
        const matches=registered.filter(v=>v.id===label || v.name===label)
        return matches.length===1 ? 'verifier:'+matches[0].id : label
      })
      task.dependencyVersions = this.executor.trees.pinDependencies(task,prior?.dependencyVersions)
      if (task.worktreeDependencies.includes(task.worktreeId) || this.ledger.allTasks().some(other =>
        other.id !== task.id && other.worktreeId === task.worktreeId &&
        (writable || other.effectivePermission !== 'readOnly') && (isDelegationNonTerminal(other.status) || other.status === 'unverifiable')))
        throw new WorkbenchError('CONFLICT', '原成果仍在使用或存在循环依赖，请先核对。', 409)
    }
    if (isolated && checkout && (pinned.projectId !== project.projectId || pinned.path !== checkout.path
        || pinned.branch !== checkout.branch || (writable && pinned.identity && (task.worktreeId && pinned.managedIdentity ? pinned.managedIdentity !== checkout.managedIdentity : pinned.identity !== checkout.identity)))) {
      throw new WorkbenchError('CONFLICT', '原委派工程检出已变化，请重新核对后发起新委派。', 409)
    }
    if (writable && input.executionMode === 'sync_wait' && (prepared.sameRepository || caller.holdsProjectWriteLock === project.projectId)) {
      throw new WorkbenchError('CONFLICT', '当前轮次持有同一工程写锁，请改用只读或异步委派。', 409, {
        reason: 'DELEGATION_WRITE_LOCK_DEADLOCK_RISK',
      })
    }
    this.boardRuns.accept(task, !!prepared.automatic)
    if (writable) task.queuedReason = task.worktreeId ? '等待隔离工作树名额' : '等待工程写锁就绪'
    const prompt = buildDelegatedTaskPrompt(task, kind, current.prompt, guardrails.maxDepth)
    const batch = this.batchFor(prepared, task, now)
    task.batchId = current.batchId = batch?.id ?? null
    const repo = this.state.directoryRepo
    repo.collection(BOT_CONVERSATION_KIND).writeInTx(String(conv.id), {
      ...conv, sourceAccess, permission: task.effectivePermission,
      checkout: task.worktreeId && checkout && current.checkoutIdentity ? {...checkout,identity:current.checkoutIdentity} : checkout,
      title: `[委派] ${task.title}`.slice(0, 256), delegationIsolated: true, delegationId: task.id,
      delegationOrigin: conv.delegationOrigin ?? {
        traceId: task.traceId, parentConversationId: caller.conversationId, rootConversationId: caller.rootConversationId,
        rootConversationTitle: caller.rootConversationTitle, callerAssistantId: caller.assistantId,
        callerAssistantName: caller.assistantName, hopDepth: caller.hopDepth + 1,
      },
    })
    if (batch) repo.collection(BOT_DELEGATION_BATCH_KIND).writeInTx(batch.id, batch as unknown as ModelRow)
    repo.collection(BOT_DELEGATION_TASK_KIND).writeInTx(task.id, task as unknown as ModelRow)
    return { task, start: { prompt, projectRootPath: project.projectRootPath, batch } }
  }
  private async accept(requests: Request[], signal?: AbortSignal): Promise<Acceptance[]> {
    // Git inspection can yield. Repeat all mutable eligibility, identity and fan-out checks
    // under one SQLite write transaction before publishing any part of the selection.
    const prepared = await Promise.all(requests.map(request => this.prepare(request)))
    signal?.throwIfAborted()
    const { accepted } = this.state.store.mutateExtension(() => {
      const accepted = prepared.map(item => this.acceptInTx(item))
      return { changed: accepted.some(item => !!item.start), result: { accepted } }
    })
    const batches = new Map<string, DelegationBatchRecord>()
    for (const { task, start } of accepted) {
      if (!start) continue
      this.ledger.notifyTask(task)
      if (start.batch) batches.set(start.batch.id, start.batch)
    }
    for (const batch of batches.values()) this.ledger.notifyBatch(batch)
    for (const { task, start } of accepted) {
      if (start) void this.executor.scheduleExecution(task.id, start.projectRootPath, start.prompt, Date.parse(task.deadlineAt))
    }
    return accepted
  }

  async delegateSelected(caller: DelegationCallerContext, inputs: readonly unknown[], signal?: AbortSignal): Promise<DelegationTaskRecord[]> {
    const selected = new Map<string, Initial>()
    for (const raw of inputs) {
      const input = delegateToolInputSchema.parse(raw)
      if (input.executionMode !== 'async_notify' || input.joinPolicy !== 'all') {
        throw new WorkbenchError('INVALID_INPUT', '多选分工须在同一父轮异步派发并统一汇总。', 400)
      }
      if (!selected.has(input.targetAssistantId)) selected.set(input.targetAssistantId, input)
    }
    const accepted = await this.accept([...selected.values()].map(input => ({ caller, input, kind: 'initial' })), signal)
    return accepted.map(a => a.task)
  }

  private async fromTool(request: Request, signal?: AbortSignal): Promise<string> {
    const [{ task, start }] = await this.accept([request], signal)
    if (request.input.executionMode === 'sync_wait') {
      let result = isDelegationTerminal(task.status) ? task
        : await this.executor.waitForTaskTerminal(task.id, Date.parse(task.deadlineAt) - Date.now(), signal)
      if (result.boardRun && start) {
        result = await this.boardRuns.run(result, async (prior, prompt, requestId) => {
          const [{task: next}] = await this.accept([{
            caller: request.caller, kind: 'follow_up', automatic: true,
            input: { delegationId: prior.id, requestId, prompt, executionMode: 'sync_wait', joinPolicy: 'all' },
          }], signal)
          return this.executor.waitForTaskTerminal(next.id, Date.parse(next.deadlineAt) - Date.now(), signal)
        }, signal)
      }
      this.ledger.verifyChannelTask(result)
      this.ledger.matterPolicy(result.matterId)?.authorize(result, 'read')
      return formatReceiptForCaller(result)
    }
    return JSON.stringify({
      accepted: true, idempotentReplay: !start, followUp: request.kind === 'follow_up',
      delegationId: task.id, traceId: task.traceId, attempt: task.attemptCount, batchId: task.batchId,
      targetAssistant: task.calleeAssistantNameSnapshot, targetProject: task.targetProjectName,
      effectivePermission: task.effectivePermission, executionMode: task.executionMode, joinPolicy: task.joinPolicy,
      timeoutSec: task.timeoutSec, status: task.status, statusLabel: DELEGATION_STATUS_LABELS[task.status],
      note: '委派已受理。完成本轮分工后请收束本轮，等待工作台按原发起人和批次交回结果。',
    }, null, 2)
  }

  delegateFromTool(caller: DelegationCallerContext, input: Initial, signal?: AbortSignal): Promise<string> {
    return this.fromTool({ caller, input, kind: 'initial' }, signal)
  }

  followUpFromTool(caller: DelegationCallerContext, input: FollowUp, signal?: AbortSignal): Promise<string> {
    return this.fromTool({ caller, input, kind: 'follow_up' }, signal)
  }

  private originalCaller(task: DelegationTaskRecord): DelegationCallerContext {
    const parent = task.parentDelegationId ? this.ledger.requireTask(task.parentDelegationId) : null
    return {
      matterId: task.matterId, conversationId: task.parentConversationId, jobId: task.parentJobId,
      assistantId: task.callerAssistantId, assistantName: task.callerAssistantNameSnapshot,
      projectId: task.targetProjectId, channelId: task.parentChannelId,
      rootConversationId: task.rootConversationId, rootConversationTitle: task.rootConversationTitle,
      rootJobId: task.rootJobId, traceId: task.traceId, parentDelegationId: task.parentDelegationId,
      hopDepth: task.hopDepth - 1, ancestorAssistantIds: task.ancestorAssistantIds,
      parentDeadlineMs: parent ? Date.parse(parent.deadlineAt) : null, holdsProjectWriteLock: null,
    }
  }

  async retry(id: string, retryBatchId?: string): Promise<DelegationTaskRecord> {
    const task = this.ledger.requireTask(id)
    const [accepted] = await this.accept([{
      caller: this.originalCaller(task), kind: 'retry', retryBatchId,
      input: {
        delegationId: id, executionMode: 'async_notify', joinPolicy: task.joinPolicy,
        prompt: task.attempts.at(-1)?.prompt || task.taskBrief,
        timeoutSec: Math.max(60, task.timeoutSec),
      },
    }])
    return accepted.task
  }

  assertStart(task: DelegationTaskRecord): void {
    if (task.worktreeId && task.effectivePermission !== 'readOnly') this.executor.trees.assertIndependent(task)
    const caller = this.originalCaller(task)
    const last = task.attempts.at(-1)!
    const manualSummary = task.summaryBatchId ? this.ledger.getBatch(task.summaryBatchId)?.manualSummary : false
    const grant = this.ledger.matterPolicy(task.matterId)?.authorize(task, 'start', manualSummary)
    if (grant?.pauseReason) throw new WorkbenchError('MATTER_PAUSED', grant.pauseReason, 409)
    const { targetOptions } = this.assertCanDispatch(
      caller, task.calleeAssistantId, last.prompt, 'start',
    )
    const conv = task.calleeConversationId && this.state.directoryRepo.find(BOT_CONVERSATION_KIND, task.calleeConversationId)
    if (!conv || conv.archived || conv.delegationId !== task.id || conv.ownerId !== task.calleeAssistantId
        || this.state.ports?.isConversationInvalidated(task.calleeConversationId!)) {
      throw new WorkbenchError('FORBIDDEN', '隔离会话已失效，无法启动委派。', 403)
    }
    const project = this.resolveTargetProject(caller, targetOptions, task.targetProjectId ?? 'no_project')
    const pinned = asObj(conv.checkout)
    this.ledger.verifyChannelTask(task)
    if ((pinned.projectId ?? null) !== project.projectId || (pinned.path ?? null) !== project.projectRootPath
        || grant?.matterInvitationId !== task.matterInvitationId
        || (grant?.approvedBrief !== undefined) !== Boolean(task.matterInvitationId)
        || grant?.permission && resolveDelegationPermission(grant.permission, task.effectivePermission) !== task.effectivePermission
        || conv.permission !== task.effectivePermission || (grant?.approvedBrief !== undefined && grant.approvedBrief !== last.prompt)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '任务授权、简报或目标检出已变化，请核对后再继续。', 409)
    }
  }
}
