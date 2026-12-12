import {
  DELEGATION_STATUS_LABELS,
  type delegateToolInputSchema,
  type followUpDelegationToolInputSchema,
  type DelegationBatchRecord,
  type DelegationTaskRecord,
  type WorkbenchDelegationGuardrails,
} from '../../../../protocol/contracts/bot-delegation.js'
import { isReviewBotProfile } from '../../../../protocol/contracts/bot-profiles.js'
import { WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { getDefaultAgentRuntimeRegistry, normalizeActiveAgentHost } from '../../../agent-runtime/index.js'
import { getRoot } from '../../../spec-governance/index.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import {
  detectDelegationCycle,
  isDelegationFollowUpAllowed,
  isDelegationNonTerminal,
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
  asArr,
  asObj,
  buildDelegatedTaskPrompt,
  formatReceiptForCaller,
  type DelegationCallerContext,
  type DelegationLedger,
  type DelegationSharedState,
} from './delegation-types.js'

export class DelegationDispatcher {
  constructor(
    private readonly state: DelegationSharedState,
    private readonly ledger: DelegationLedger,
    private readonly executor: DelegationExecutor,
  ) {}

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
    if (folderScope.mode === 'blocked') {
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
    options: { isFollowUp: boolean },
  ): {
    callerProfile: string
    targetBot: ModelRow
    targetOptions: ReturnType<typeof parseBotAssistantOptions>
    guardrails: WorkbenchDelegationGuardrails
  } {
    if (this.state.ports?.isStalled()) {
      throw new WorkbenchError('SERVICE_STALLED', '工作台处于服务停滞态，禁止发起新委派或续轮。', 503)
    }
    if (this.state.ports?.isConversationInvalidated(caller.conversationId)) {
      throw new WorkbenchError('FORBIDDEN', '当前会话已触发敏感失效，禁止发起委派。', 403)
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
    const nextDepth = options.isFollowUp ? caller.hopDepth + 1 : caller.hopDepth + 1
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
    const siblingTasks = this.ledger.allTasks().filter(t => t.parentJobId === caller.jobId)
    const concurrentCount = siblingTasks.filter(t => isDelegationNonTerminal(t.status)).length
    const cumulativeCount = siblingTasks.length
    if (concurrentCount >= guardrails.maxConcurrentFanOut) {
      throw new WorkbenchError(
        'CONFLICT',
        `本轮并发在途子任务已达上限（${concurrentCount}/${guardrails.maxConcurrentFanOut}），请等待已有子任务收敛后再派发。`,
        409,
        { reason: 'DELEGATION_FANOUT_LIMIT_EXCEEDED' },
      )
    }
    if (cumulativeCount >= guardrails.maxCumulativeFanOut) {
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
    const callerProfile = typeof asObj(callerBot?.settings).profile === 'string'
      ? String(asObj(callerBot?.settings).profile)
      : 'custom'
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
    if (host && getDefaultAgentRuntimeRegistry().get(host)?.ordinaryOnly) {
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

    return { callerProfile, targetBot, targetOptions, guardrails }
  }

  async delegateFromTool(
    caller: DelegationCallerContext,
    input: ReturnType<typeof delegateToolInputSchema.parse>,
    signal?: AbortSignal,
  ): Promise<string> {
    // Idempotency within the same parent job (FR-02.1 / AC-02)
    if (input.requestId) {
      const existing = this.ledger.allTasks().find(
        t => t.parentJobId === caller.jobId && t.idempotencyKey === input.requestId,
      )
      if (existing) {
        if (input.executionMode === 'sync_wait' && !isDelegationTerminal(existing.status)) {
          const settled = await this.executor.waitForTaskTerminal(existing.id, existing.timeoutSec * 1000, signal)
          return formatReceiptForCaller(settled)
        }
        return JSON.stringify({
          idempotentReplay: true,
          delegationId: existing.id,
          traceId: existing.traceId,
          batchId: existing.batchId,
          status: existing.status,
          statusLabel: DELEGATION_STATUS_LABELS[existing.status],
        }, null, 2)
      }
    }

    const scanText = `${input.title}\n${input.taskBrief}\n${input.expectedOutputHint ?? ''}`
    const { callerProfile, targetBot, targetOptions, guardrails } = this.assertCanDispatch(
      caller,
      input.targetAssistantId,
      scanText,
      { isFollowUp: false },
    )
    const targetSettings = asObj(targetBot.settings)
    const targetName = String(targetSettings.name ?? input.targetAssistantId)
    const targetProfile = typeof targetSettings.profile === 'string' ? targetSettings.profile : 'custom'

    // FR-13: Review bots NEVER bypass readOnly via outbound writable delegation.
    if (isReviewBotProfile(callerProfile) && input.permissionCap && input.permissionCap !== 'readOnly') {
      throw new WorkbenchError(
        'FORBIDDEN',
        '代码审查助手（Review）禁止借出站跨 Bot 委派触发源码修改，出站委派仅限只读查证。',
        403,
        { reason: 'REVIEW_OUTBOUND_WRITE_FORBIDDEN' },
      )
    }

    const resolvedProject = this.resolveTargetProject(caller, targetOptions, input.projectTarget)
    // FR-13 / FR-15: Any delegation TO or FROM a review bot is runtime-capped to readOnly.
    const effectivePermission = isReviewBotProfile(targetProfile) || isReviewBotProfile(callerProfile)
      ? 'readOnly'
      : resolveDelegationPermission(targetOptions.permission, input.permissionCap)
    const needsWriteLock = Boolean(resolvedProject.projectId && effectivePermission !== 'readOnly')

    // Anti-deadlock check (FR-03.2 / AC-04): sync_wait writable child on same project already locked by caller
    if (
      input.executionMode === 'sync_wait'
      && needsWriteLock
      && caller.holdsProjectWriteLock
      && caller.holdsProjectWriteLock === resolvedProject.projectId
    ) {
      throw new WorkbenchError(
        'CONFLICT',
        `当前轮次已持有工程「${resolvedProject.projectName ?? resolvedProject.projectId}」写锁，禁止同步（sync_wait）派发同工程可写子委派以防死锁；请改用只读权限或使用 async_notify 异步释放写锁后接力。`,
        409,
        { reason: 'DELEGATION_WRITE_LOCK_DEADLOCK_RISK' },
      )
    }

    const parentRemainingMs = caller.parentDeadlineMs !== null ? caller.parentDeadlineMs - Date.now() : null
    const timeoutSec = resolveDelegationTimeoutSec({
      requestedSec: input.timeoutSec,
      defaultSec: guardrails.defaultTimeoutSec,
      parentRemainingMs,
    })

    const now = new Date().toISOString()
    const deadlineMs = Date.now() + timeoutSec * 1000
    const delegationId = newId()
    const isolatedConv = freshAssistantConversation(targetBot, targetOptions)
    const isolatedConvId = String(isolatedConv.id)
    isolatedConv.title = `[委派] ${input.title}`.slice(0, 256)
    isolatedConv.permission = effectivePermission
    isolatedConv.delegationIsolated = true
    isolatedConv.delegationId = delegationId
    isolatedConv.delegationOrigin = {
      traceId: caller.traceId,
      parentConversationId: caller.conversationId,
      rootConversationId: caller.rootConversationId,
      rootConversationTitle: caller.rootConversationTitle,
      callerAssistantId: caller.assistantId,
      callerAssistantName: caller.assistantName,
      hopDepth: caller.hopDepth + 1,
    }
    if (resolvedProject.projectId) {
      isolatedConv.checkout = await this.state.admin.checkout(resolvedProject.projectId)
    } else {
      isolatedConv.checkout = null
    }

    this.state.directoryRepo.save(BOT_CONVERSATION_KIND, isolatedConvId, isolatedConv)

    // Attach to or create async batch for this parent job
    let batchId: string | null = null
    if (input.executionMode === 'async_notify') {
      const existingBatch = input.joinPolicy === 'all'
        ? this.ledger.allBatches().find(
            b => b.parentJobId === caller.jobId && b.joinPolicy === 'all' && b.wakeStatus === 'waiting',
          )
        : null
      if (existingBatch) {
        existingBatch.delegationIds.push(delegationId)
        existingBatch.updatedAt = now
        this.ledger.saveBatch(existingBatch)
        batchId = existingBatch.id
      } else {
        const newBatch: DelegationBatchRecord = {
          id: newId(),
          traceId: caller.traceId,
          parentConversationId: caller.conversationId,
          parentJobId: caller.jobId,
          parentDelegationId: caller.parentDelegationId,
          wakeTargetAssistantId: caller.assistantId,
          parentChannelId: caller.channelId,
          joinPolicy: input.joinPolicy,
          delegationIds: [delegationId],
          wokenDelegationIds: [],
          wakeStatus: 'waiting',
          wakeCancelReason: null,
          createdAt: now,
          updatedAt: now,
        }
        this.ledger.saveBatch(newBatch)
        batchId = newBatch.id
      }
    }

    const ancestorAssistantIds = caller.ancestorAssistantIds.includes(caller.assistantId)
      ? [...caller.ancestorAssistantIds]
      : [...caller.ancestorAssistantIds, caller.assistantId]

    const task: DelegationTaskRecord = {
      id: delegationId,
      traceId: caller.traceId,
      batchId,
      idempotencyKey: input.requestId ?? null,
      rootConversationId: caller.rootConversationId,
      rootConversationTitle: caller.rootConversationTitle,
      rootJobId: caller.rootJobId,
      parentConversationId: caller.conversationId,
      parentJobId: caller.jobId,
      parentDelegationId: caller.parentDelegationId,
      parentChannelId: caller.channelId,
      hopDepth: caller.hopDepth + 1,
      ancestorAssistantIds,
      callerAssistantId: caller.assistantId,
      callerAssistantNameSnapshot: caller.assistantName,
      calleeAssistantId: input.targetAssistantId,
      calleeAssistantNameSnapshot: targetName,
      calleeConversationId: isolatedConvId,
      targetProjectId: resolvedProject.projectId,
      targetProjectName: resolvedProject.projectName,
      effectivePermission,
      executionMode: input.executionMode,
      joinPolicy: input.joinPolicy,
      title: input.title,
      taskBrief: input.taskBrief,
      expectedOutputHint: input.expectedOutputHint ?? null,
      timeoutSec,
      deadlineAt: new Date(deadlineMs).toISOString(),
      status: 'queued',
      attemptCount: 1,
      queuedReason: needsWriteLock ? '等待工程写锁就绪' : null,
      waitingReason: null,
      waitingType: null,
      failureCode: null,
      failureDetail: null,
      resultSummary: null,
      structuredResult: null,
      fullReplyTruncated: false,
      fullReplyLength: 0,
      changeFilePaths: [],
      evidenceRef: null,
      lastCalleeJobId: null,
      protectiveWriteLockHeld: false,
      sourceTombstone: null,
      createdAt: now,
      startedAt: null,
      endedAt: null,
      updatedAt: now,
      durationMs: null,
      attempts: [{
        attempt: 1,
        kind: 'initial',
        prompt: input.taskBrief,
        jobId: null,
        status: 'queued',
        startedAt: now,
        endedAt: null,
        durationMs: null,
        summary: null,
        failureCode: null,
        failureDetail: null,
      }],
      timeline: [{ at: now, status: 'queued', reason: needsWriteLock ? 'project_write_lock' : 'accepted', attempt: 1 }],
    }
    this.ledger.saveTask(task)

    const composedPrompt = buildDelegatedTaskPrompt(task, 'initial', input.taskBrief, guardrails.maxDepth)
    void this.executor.scheduleExecution(task.id, resolvedProject.projectRootPath, composedPrompt, deadlineMs)

    if (input.executionMode === 'sync_wait') {
      const settled = await this.executor.waitForTaskTerminal(task.id, timeoutSec * 1000, signal)
      return formatReceiptForCaller(settled)
    }

    return JSON.stringify({
      accepted: true,
      delegationId: task.id,
      traceId: task.traceId,
      batchId: task.batchId,
      targetAssistant: targetName,
      targetProject: resolvedProject.projectName,
      effectivePermission,
      executionMode: input.executionMode,
      joinPolicy: input.joinPolicy,
      timeoutSec,
      status: task.status,
      note: '异步委派已受理；你现在可以继续派发其他并行子任务或直接收束本轮回复，批次收敛后工作台将自动唤醒本助手汇总。',
    }, null, 2)
  }

  async followUpFromTool(
    caller: DelegationCallerContext,
    input: ReturnType<typeof followUpDelegationToolInputSchema.parse>,
    signal?: AbortSignal,
  ): Promise<string> {
    const task = this.ledger.requireTask(input.delegationId)
    // Strictly scoped to original caller in original parent conversation (FR-02.3 / AC-02)
    if (task.callerAssistantId !== caller.assistantId || task.parentConversationId !== caller.conversationId) {
      throw new WorkbenchError('FORBIDDEN', '仅允许原发起助手在原父会话内对该委派任务发起续轮追问。', 403, {
        reason: 'DELEGATION_FOLLOWUP_FORBIDDEN',
      })
    }
    if (!isDelegationFollowUpAllowed(task.status)) {
      throw new WorkbenchError(
        'CONFLICT',
        `委派任务当前处于「${DELEGATION_STATUS_LABELS[task.status]}」，不可并发或对未证实状态发起续轮追问。`,
        409,
        { reason: 'DELEGATION_FOLLOWUP_CONFLICT' },
      )
    }
    if (!task.calleeConversationId || !this.state.directoryRepo.find(BOT_CONVERSATION_KIND, task.calleeConversationId)) {
      throw new WorkbenchError('CONFLICT', '原隔离委派会话不存在，请发起新委派。', 409)
    }
    if (this.state.ports?.isConversationInvalidated(task.calleeConversationId)) {
      throw new WorkbenchError('FORBIDDEN', '原隔离委派会话已触发敏感失效，禁止续轮，请发起新委派。', 403)
    }

    const { callerProfile, targetBot, guardrails } = this.assertCanDispatch(
      caller,
      task.calleeAssistantId,
      input.prompt,
      { isFollowUp: true },
    )
    const targetProfile = typeof asObj(targetBot.settings).profile === 'string'
      ? String(asObj(targetBot.settings).profile)
      : 'custom'
    if (isReviewBotProfile(callerProfile) || isReviewBotProfile(targetProfile)) {
      if (task.effectivePermission !== 'readOnly') {
        task.effectivePermission = 'readOnly'
      }
      const existingCalleeConv = this.state.directoryRepo.find(BOT_CONVERSATION_KIND, task.calleeConversationId)
      if (existingCalleeConv && existingCalleeConv.permission !== 'readOnly') {
        this.state.directoryRepo.save(BOT_CONVERSATION_KIND, task.calleeConversationId, {
          ...existingCalleeConv,
          permission: 'readOnly',
          updatedAt: new Date().toISOString(),
        })
      }
    }

    const needsWriteLock = Boolean(task.targetProjectId && task.effectivePermission !== 'readOnly')
    if (
      input.executionMode === 'sync_wait'
      && needsWriteLock
      && caller.holdsProjectWriteLock
      && caller.holdsProjectWriteLock === task.targetProjectId
    ) {
      throw new WorkbenchError(
        'CONFLICT',
        '当前轮次已持有同一工程写锁，禁止同步续轮可写委派以防死锁；请改用 async_notify。',
        409,
        { reason: 'DELEGATION_WRITE_LOCK_DEADLOCK_RISK' },
      )
    }

    const parentRemainingMs = caller.parentDeadlineMs !== null ? caller.parentDeadlineMs - Date.now() : null
    const timeoutSec = resolveDelegationTimeoutSec({
      requestedSec: input.timeoutSec,
      defaultSec: guardrails.defaultTimeoutSec,
      parentRemainingMs,
    })

    const now = new Date().toISOString()
    const deadlineMs = Date.now() + timeoutSec * 1000
    let batchId: string | null = null
    if (input.executionMode === 'async_notify') {
      const batch: DelegationBatchRecord = {
        id: newId(),
        traceId: task.traceId,
        parentConversationId: caller.conversationId,
        parentJobId: caller.jobId,
        parentDelegationId: caller.parentDelegationId,
        wakeTargetAssistantId: caller.assistantId,
        parentChannelId: caller.channelId,
        joinPolicy: input.joinPolicy,
        delegationIds: [task.id],
        wokenDelegationIds: [],
        wakeStatus: 'waiting',
        wakeCancelReason: null,
        createdAt: now,
        updatedAt: now,
      }
      this.ledger.saveBatch(batch)
      batchId = batch.id
    }

    task.parentJobId = caller.jobId
    task.batchId = batchId
    task.executionMode = input.executionMode
    task.joinPolicy = input.joinPolicy
    task.timeoutSec = timeoutSec
    task.deadlineAt = new Date(deadlineMs).toISOString()
    task.attemptCount += 1
    task.failureCode = null
    task.failureDetail = null
    task.waitingReason = null
    task.waitingType = null
    task.queuedReason = needsWriteLock ? '等待工程写锁就绪' : null
    task.endedAt = null
    task.attempts.push({
      attempt: task.attemptCount,
      kind: 'follow_up',
      prompt: input.prompt,
      jobId: null,
      status: 'queued',
      startedAt: now,
      endedAt: null,
      durationMs: null,
      summary: null,
      failureCode: null,
      failureDetail: null,
    })
    this.executor.transitionTask(task, 'queued', 'follow_up')

    let projectRootPath: string | null = null
    if (task.targetProjectId) {
      const proj = this.state.store.find('projects', task.targetProjectId)
      if (!proj || proj.active !== true || !this.state.workbench.projectDirectoryStatus(task.targetProjectId).available) {
        throw new WorkbenchError('CONFLICT', '原委派绑定工程当前不可用。', 409)
      }
      projectRootPath = getRoot(proj)
    }

    const composedPrompt = buildDelegatedTaskPrompt(task, 'follow_up', input.prompt, guardrails.maxDepth)
    void this.executor.scheduleExecution(task.id, projectRootPath, composedPrompt, deadlineMs)

    if (input.executionMode === 'sync_wait') {
      const settled = await this.executor.waitForTaskTerminal(task.id, timeoutSec * 1000, signal)
      return formatReceiptForCaller(settled)
    }

    return JSON.stringify({
      accepted: true,
      followUp: true,
      delegationId: task.id,
      attempt: task.attemptCount,
      batchId: task.batchId,
      status: task.status,
    }, null, 2)
  }
}
