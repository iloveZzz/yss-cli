import {
  DELEGATION_STATUS_LABELS,
  type DelegationBatchRecord,
  type DelegationTaskRecord,
} from '../../../../protocol/contracts/bot-delegation.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { getRoot } from '../../../spec-governance/index.js'
import {
  isDelegationBlockingLifecycle,
  isDelegationNonTerminal,
  isDelegationRetryable,
  isDelegationTerminal,
} from '../../domain/delegation-state-machine.js'
import {
  freshAssistantConversation,
  parseBotAssistantOptions,
} from '../admin/local-bots-admin.js'
import type { DelegationExecutor } from './delegation-executor.js'
import {
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  BOT_DELEGATION_BATCH_KIND,
  BOT_DELEGATION_TASK_KIND,
  BOT_OPTIONS_KIND,
  CANCEL_CLOSURE_GRACE_MS,
  asArr,
  asObj,
  buildDelegatedTaskPrompt,
  buildWakeupPrompt,
  type DelegationLedger,
  type DelegationSharedState,
} from './delegation-types.js'

export class DelegationBatchService {
  constructor(
    private readonly state: DelegationSharedState,
    private readonly ledger: DelegationLedger,
    private readonly executor: DelegationExecutor,
  ) {}

  // ---------------------------------------------------------------------------
  // Startup Cold-Restart Reconciliation (FR-07.5 / AC-12)
  // ---------------------------------------------------------------------------

  startupReconcile(): void {
    const now = new Date().toISOString()
    const affectedByConv = new Map<string, { interruptedCount: number; completedCount: number; traceIds: Set<string> }>()

    for (const task of this.ledger.allTasks()) {
      if (isDelegationNonTerminal(task.status) || task.status === 'unverifiable') {
        task.status = 'interrupted'
        task.failureCode = 'service_restarted'
        task.failureDetail = '工作台服务曾重启，未完成的委派子任务已安全中断（绝不静默重跑）。'
        task.queuedReason = null
        task.waitingReason = null
        task.waitingType = null
        task.protectiveWriteLockHeld = false
        task.endedAt = now
        task.updatedAt = now
        task.timeline.push({
          at: now,
          status: 'interrupted',
          reason: 'service_restarted',
          attempt: task.attemptCount,
        })
        const lastAttempt = task.attempts.at(-1)
        if (lastAttempt && !isDelegationTerminal(lastAttempt.status)) {
          lastAttempt.status = 'interrupted'
          lastAttempt.endedAt = now
          lastAttempt.failureCode = 'service_restarted'
          lastAttempt.failureDetail = task.failureDetail
        }
        this.state.directoryRepo.save(BOT_DELEGATION_TASK_KIND, task.id, task as unknown as ModelRow)

        const entry = affectedByConv.get(task.rootConversationId) ?? {
          interruptedCount: 0,
          completedCount: 0,
          traceIds: new Set<string>(),
        }
        entry.interruptedCount += 1
        entry.traceIds.add(task.traceId)
        affectedByConv.set(task.rootConversationId, entry)
      }
    }

    // Count sibling completed tasks for the interrupted traces so the notice shows X interrupted / Y completed
    for (const [convId, entry] of affectedByConv.entries()) {
      let completedCount = 0
      for (const task of this.ledger.allTasks()) {
        if (task.rootConversationId === convId && entry.traceIds.has(task.traceId) && task.status === 'completed') {
          completedCount += 1
        }
      }
      entry.completedCount = completedCount
      const conv = this.state.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
      if (conv && conv.archived !== true) {
        this.state.restartInterruptNotices.set(convId, {
          interruptedCount: entry.interruptedCount,
          completedCount: entry.completedCount,
          traceIds: [...entry.traceIds],
          at: now,
        })
      }
    }

    for (const batch of this.ledger.allBatches()) {
      if (batch.wakeStatus === 'waiting' || batch.wakeStatus === 'wakeup_queued') {
        batch.wakeStatus = 'interrupted'
        batch.wakeCancelReason = 'service_restarted'
        batch.updatedAt = now
        this.state.directoryRepo.save(BOT_DELEGATION_BATCH_KIND, batch.id, batch as unknown as ModelRow)
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Lifecycle Guards & Deletion Hooks (FR-08.2, FR-08.3, FR-06 Category B)
  // ---------------------------------------------------------------------------

  hasBlockingForAssistant(assistantId: string): boolean {
    return this.ledger.allTasks().some(
      t => (t.callerAssistantId === assistantId || t.calleeAssistantId === assistantId) && isDelegationBlockingLifecycle(t.status),
    )
  }

  hasBlockingForConversation(conversationId: string): boolean {
    return this.ledger.allTasks().some(
      t =>
        (t.rootConversationId === conversationId
          || t.parentConversationId === conversationId
          || t.calleeConversationId === conversationId)
        && isDelegationBlockingLifecycle(t.status),
    )
  }

  countTreeForConversation(conversationId: string): number {
    return this.ledger.allTasks().filter(t => t.rootConversationId === conversationId).length
  }

  onParentConversationDeleted(conversationId: string, cleanupDelegations: boolean): void {
    const now = new Date().toISOString()
    const tasks = this.ledger.allTasks().filter(
      t => t.rootConversationId === conversationId || t.parentConversationId === conversationId,
    )
    if (tasks.length === 0) return

    this.state.restartInterruptNotices.delete(conversationId)
    this.state.pendingWakeupsByConv.delete(conversationId)

    if (cleanupDelegations) {
      const traceIds = new Set(tasks.map(t => t.traceId))
      const allTreeTasks = this.ledger.allTasks().filter(t => traceIds.has(t.traceId) || t.rootConversationId === conversationId)
      const records: Array<{ kind: string; id: string; payload: ModelRow | null }> = []
      for (const task of allTreeTasks) {
        records.push({ kind: BOT_DELEGATION_TASK_KIND, id: task.id, payload: null })
        if (task.calleeConversationId) {
          records.push({ kind: BOT_CONVERSATION_KIND, id: task.calleeConversationId, payload: null })
          records.push({ kind: 'botConversationSession', id: task.calleeConversationId, payload: null })
        }
      }
      for (const batch of this.ledger.allBatches()) {
        if (traceIds.has(batch.traceId) || batch.parentConversationId === conversationId) {
          records.push({ kind: BOT_DELEGATION_BATCH_KIND, id: batch.id, payload: null })
        }
      }
      this.state.store.commitEffects({ records })
      this.state.ports?.onChanged?.()
      return
    }

    // Default: preserve entire delegation ledger & degrade source reference to safe tombstone (FR-08.2)
    for (const task of tasks) {
      const tombstone = {
        conversationId,
        title: task.rootConversationTitle || '已删除会话',
        deletedAt: now,
      }
      task.sourceTombstone = tombstone
      task.updatedAt = now
      this.ledger.saveTask(task)
    }
    for (const batch of this.ledger.allBatches()) {
      if (batch.parentConversationId === conversationId && (batch.wakeStatus === 'waiting' || batch.wakeStatus === 'wakeup_queued')) {
        batch.wakeStatus = 'aborted'
        batch.wakeCancelReason = 'source_conversation_deleted'
        batch.updatedAt = now
        this.ledger.saveBatch(batch)
      }
    }
  }

  onCategoryBInvalidated(conversationId: string, reason: string): void {
    const affected = this.ledger.allTasks().filter(
      t =>
        (t.parentConversationId === conversationId
          || t.rootConversationId === conversationId
          || t.calleeConversationId === conversationId)
        && isDelegationNonTerminal(t.status),
    )
    for (const batch of this.ledger.allBatches()) {
      if (batch.parentConversationId === conversationId && (batch.wakeStatus === 'waiting' || batch.wakeStatus === 'wakeup_queued')) {
        batch.wakeStatus = 'aborted'
        batch.wakeCancelReason = `category_b_invalidated:${reason}`
        batch.updatedAt = new Date().toISOString()
        this.ledger.saveBatch(batch)
      }
    }
    this.state.pendingWakeupsByConv.delete(conversationId)
    for (const task of affected) {
      void this.cancel(task.id, `触发敏感失效联锁（${reason}）`, { userInitiated: true })
    }
  }

  // ---------------------------------------------------------------------------
  // Cancellation, Unverifiable Reconciliation & Manual Retry (FR-07)
  // ---------------------------------------------------------------------------

  async cancel(
    delegationId: string,
    reason = '操作者手动中止',
    options?: { userInitiated?: boolean },
  ): Promise<DelegationTaskRecord> {
    const task = this.ledger.requireTask(delegationId)
    if (isDelegationTerminal(task.status)) return task

    if (task.status === 'queued') {
      this.executor.removeWriteWaiter(task.id)
      task.queuedReason = null
      task.failureCode = 'canceled'
      task.failureDetail = reason
      const att = task.attempts.at(-1)
      if (att) {
        att.status = 'canceled'
        att.endedAt = new Date().toISOString()
      }
      this.executor.transitionTask(task, 'canceled', reason)
      await this.evaluateBatchConvergence(task, { fromUserCancel: options?.userInitiated })
      return this.ledger.requireTask(delegationId)
    }

    if (task.status !== 'canceling') {
      task.failureCode = 'canceled'
      task.failureDetail = reason
      task.waitingReason = null
      task.waitingType = null
      this.executor.transitionTask(task, 'canceling', reason)
    }

    // Recursively cascade cancel all descendant delegations
    const children = this.ledger.allTasks().filter(
      c => c.parentDelegationId === task.id && isDelegationNonTerminal(c.status),
    )
    await Promise.all(children.map(c => this.cancel(c.id, `父级委派中止级联（${reason}）`, options).catch(() => {})))

    if (task.lastCalleeJobId && this.state.ports?.isJobActive(task.lastCalleeJobId)) {
      try {
        this.state.ports.cancelJob(task.lastCalleeJobId)
      } catch {}
      const closed = await this.executor.waitForJobInactive(task.lastCalleeJobId, CANCEL_CLOSURE_GRACE_MS)
      const live = this.ledger.getTask(delegationId)
      if (!live || isDelegationTerminal(live.status)) return live ?? task
      if (!closed) {
        live.failureCode = 'process_exit_unverified'
        live.failureDetail = '中止后无法证实底层进程已退出，已冻结保护性写锁，需本机人工核查并核销。'
        this.executor.transitionTask(live, 'unverifiable', 'cancel_exit_unverified')
        await this.evaluateBatchConvergence(live)
        return live
      }
    }

    const live = this.ledger.getTask(delegationId)
    if (live && live.status === 'canceling') {
      const att = live.attempts.at(-1)
      if (att) {
        att.status = 'canceled'
        att.endedAt = new Date().toISOString()
      }
      this.executor.transitionTask(live, 'canceled', reason)
      await this.evaluateBatchConvergence(live, { fromUserCancel: options?.userInitiated })
      return live
    }
    return live ?? task
  }

  /** Cancel all in-flight delegations rooted at or parented by `conversationId`; sets wait gates `aborted` (zero false wakeup!). */
  async cancelAllForConversation(conversationId: string, reason = '操作者一键全部中止'): Promise<{ canceledIds: string[] }> {
    const cid = opaqueId.parse(conversationId)
    const now = new Date().toISOString()
    // Mark waiting batches aborted FIRST so canceling members never triggers a spurious wakeup (FR-04.3 / AC-11)
    for (const batch of this.ledger.allBatches()) {
      if (batch.parentConversationId === cid && (batch.wakeStatus === 'waiting' || batch.wakeStatus === 'wakeup_queued')) {
        batch.wakeStatus = 'aborted'
        batch.wakeCancelReason = reason
        batch.updatedAt = now
        this.ledger.saveBatch(batch)
      }
    }
    this.state.pendingWakeupsByConv.delete(cid)

    const active = this.ledger.allTasks().filter(
      t => (t.parentConversationId === cid || t.rootConversationId === cid) && isDelegationNonTerminal(t.status),
    )
    const canceledIds: string[] = []
    for (const t of active) {
      await this.cancel(t.id, reason, { userInitiated: true })
      canceledIds.push(t.id)
    }
    return { canceledIds }
  }

  /** Local owner/local manual reconciliation of `unverifiable` -> `canceled` & release protective write lock (FR-07.3). */
  reconcileUnverifiable(delegationId: string): DelegationTaskRecord {
    if (this.state.ports?.isStalled()) {
      throw new WorkbenchError('SERVICE_STALLED', '服务处于停滞态，暂不可核销状态未证实任务。', 503)
    }
    const task = this.ledger.requireTask(delegationId)
    if (task.status !== 'unverifiable') {
      throw new WorkbenchError('CONFLICT', `仅「状态未证实」任务需要人工核销（当前：${DELEGATION_STATUS_LABELS[task.status]}）。`, 409)
    }
    task.failureDetail = '本机操作者已人工核实底层进程退出并完成核销，已释放保护性写锁。'
    this.executor.transitionTask(task, 'canceled', 'manual_unverifiable_reconciled')
    return task
  }

  /** Explicit manual retry for retryable terminal tasks (FR-07.4 / AC-12, AC-13). */
  async retry(delegationId: string, sharedRetryBatchId?: string): Promise<DelegationTaskRecord> {
    if (this.state.ports?.isStalled()) {
      throw new WorkbenchError('SERVICE_STALLED', '服务处于停滞态，禁止发起重试。', 503)
    }
    const task = this.ledger.requireTask(delegationId)
    if (!isDelegationRetryable(task.status)) {
      throw new WorkbenchError(
        'CONFLICT',
        `当前状态「${DELEGATION_STATUS_LABELS[task.status]}」不支持直接重试。`,
        409,
      )
    }
    const catalog = this.state.directoryRepo.find(BOT_CATALOG_KIND, 'main')
    const targetBot = asArr(catalog?.assistants).find(a => String(a.id) === task.calleeAssistantId)
    if (!targetBot || targetBot.archived === true) {
      throw new WorkbenchError('CONFLICT', `目标助手「${task.calleeAssistantNameSnapshot}」已归档或已删除，无法重试。`, 409, {
        reason: 'DELEGATION_TARGET_ARCHIVED',
      })
    }
    const parentConv = this.state.directoryRepo.find(BOT_CONVERSATION_KIND, task.parentConversationId)
    if (!parentConv || parentConv.archived === true || this.state.ports?.isConversationInvalidated(task.parentConversationId)) {
      throw new WorkbenchError('CONFLICT', '来源主会话已归档、删除或失效，无法重试。', 409)
    }

    const targetOptions = parseBotAssistantOptions(this.state.directoryRepo.find(BOT_OPTIONS_KIND, task.calleeAssistantId))
    if (!targetOptions.delegation.allowBeingDelegated) {
      throw new WorkbenchError('FORBIDDEN', `目标助手「${task.calleeAssistantNameSnapshot}」已关闭允许被委派开关，无法重试。`, 403)
    }

    let projectRootPath: string | null = null
    if (task.targetProjectId) {
      const proj = this.state.store.find('projects', task.targetProjectId)
      if (!proj || proj.active !== true || !this.state.workbench.projectDirectoryStatus(task.targetProjectId).available) {
        throw new WorkbenchError('CONFLICT', '目标绑定工程当前不可用，无法重试。', 409)
      }
      projectRootPath = getRoot(proj)
    }

    // Ensure isolated conversation exists (re-create if missing)
    if (!task.calleeConversationId || !this.state.directoryRepo.find(BOT_CONVERSATION_KIND, task.calleeConversationId)) {
      const isolatedConv = freshAssistantConversation(targetBot, targetOptions)
      isolatedConv.title = `[委派] ${task.title}`.slice(0, 256)
      isolatedConv.permission = task.effectivePermission
      isolatedConv.delegationIsolated = true
      isolatedConv.delegationId = task.id
      if (task.targetProjectId) {
        isolatedConv.checkout = await this.state.admin.checkout(task.targetProjectId)
      }
      this.state.directoryRepo.save(BOT_CONVERSATION_KIND, String(isolatedConv.id), isolatedConv)
      task.calleeConversationId = String(isolatedConv.id)
    }

    const now = new Date().toISOString()
    const deadlineMs = Date.now() + task.timeoutSec * 1000
    const batchId = sharedRetryBatchId ?? newId()
    if (!sharedRetryBatchId) {
      const retryBatch: DelegationBatchRecord = {
        id: batchId,
        traceId: task.traceId,
        parentConversationId: task.parentConversationId,
        parentJobId: task.parentJobId,
        parentDelegationId: task.parentDelegationId,
        wakeTargetAssistantId: task.callerAssistantId,
        parentChannelId: task.parentChannelId,
        joinPolicy: 'all',
        delegationIds: [task.id],
        wokenDelegationIds: [],
        wakeStatus: 'waiting',
        wakeCancelReason: null,
        createdAt: now,
        updatedAt: now,
      }
      this.ledger.saveBatch(retryBatch)
    }

    const lastPrompt = task.attempts.at(-1)?.prompt || task.taskBrief
    const needsWriteLock = Boolean(task.targetProjectId && task.effectivePermission !== 'readOnly')
    task.batchId = batchId
    task.executionMode = 'async_notify'
    task.attemptCount += 1
    task.deadlineAt = new Date(deadlineMs).toISOString()
    task.failureCode = null
    task.failureDetail = null
    task.waitingReason = null
    task.waitingType = null
    task.queuedReason = needsWriteLock ? '等待工程写锁就绪' : null
    task.endedAt = null
    task.attempts.push({
      attempt: task.attemptCount,
      kind: 'retry',
      prompt: lastPrompt,
      jobId: null,
      status: 'queued',
      startedAt: now,
      endedAt: null,
      durationMs: null,
      summary: null,
      failureCode: null,
      failureDetail: null,
    })
    this.executor.transitionTask(task, 'queued', 'manual_retry')

    const composedPrompt = buildDelegatedTaskPrompt(task, 'retry', lastPrompt, this.ledger.getGuardrails().maxDepth)
    void this.executor.scheduleExecution(task.id, projectRootPath, composedPrompt, deadlineMs)
    return task
  }

  async retryAllInterruptedForConversation(conversationId: string): Promise<{ retriedIds: string[]; skipped: Array<{ id: string; reason: string }> }> {
    const cid = opaqueId.parse(conversationId)
    const candidates = this.ledger.allTasks().filter(
      t => (t.rootConversationId === cid || t.parentConversationId === cid) && t.status === 'interrupted',
    )
    if (candidates.length === 0) {
      this.state.restartInterruptNotices.delete(cid)
      return { retriedIds: [], skipped: [] }
    }
    const now = new Date().toISOString()
    const first = candidates[0]!
    const batchId = newId()
    const batch: DelegationBatchRecord = {
      id: batchId,
      traceId: first.traceId,
      parentConversationId: first.parentConversationId,
      parentJobId: first.parentJobId,
      parentDelegationId: first.parentDelegationId,
      wakeTargetAssistantId: first.callerAssistantId,
      parentChannelId: first.parentChannelId,
      joinPolicy: 'all',
      delegationIds: [],
      wokenDelegationIds: [],
      wakeStatus: 'waiting',
      wakeCancelReason: null,
      createdAt: now,
      updatedAt: now,
    }
    const retriedIds: string[] = []
    const skipped: Array<{ id: string; reason: string }> = []
    for (const c of candidates) {
      try {
        batch.delegationIds.push(c.id)
        this.ledger.saveBatch(batch)
        await this.retry(c.id, batchId)
        retriedIds.push(c.id)
      } catch (error) {
        batch.delegationIds = batch.delegationIds.filter(id => id !== c.id)
        this.ledger.saveBatch(batch)
        skipped.push({ id: c.id, reason: error instanceof Error ? error.message : String(error) })
      }
    }
    if (retriedIds.length === 0) {
      batch.wakeStatus = 'aborted'
      batch.wakeCancelReason = 'no_retryable_tasks'
      this.ledger.saveBatch(batch)
    } else {
      this.state.restartInterruptNotices.delete(cid)
    }
    return { retriedIds, skipped }
  }

  // ---------------------------------------------------------------------------
  // Event-Driven Batch Convergence & Wakeup (FR-04.2, FR-04.3)
  // ---------------------------------------------------------------------------

  async evaluateBatchConvergence(
    settledTask: DelegationTaskRecord,
    options?: { fromUserCancel?: boolean },
  ): Promise<void> {
    if (!settledTask.batchId) return
    const batch = this.ledger.getBatch(settledTask.batchId)
    if (!batch) return
    if (batch.wakeStatus === 'woken' || batch.wakeStatus === 'aborted' || batch.wakeStatus === 'interrupted') {
      return
    }

    const members = batch.delegationIds
      .map(id => this.ledger.getTask(id))
      .filter((t): t is DelegationTaskRecord => t !== null)
    if (members.length === 0) return

    const allTerminal = members.every(m => isDelegationTerminal(m.status))
    const allCanceled = allTerminal && members.every(m => m.status === 'canceled')

    // Zero spurious wakeup when every member was canceled / user aborted (FR-04.3 / AC-11)
    if (allCanceled || (options?.fromUserCancel && batch.joinPolicy === 'each' && settledTask.status === 'canceled')) {
      if (allCanceled) {
        batch.wakeStatus = 'aborted'
        batch.wakeCancelReason = 'all_members_canceled'
        batch.updatedAt = new Date().toISOString()
        this.ledger.saveBatch(batch)
      }
      return
    }

    if (batch.joinPolicy === 'each') {
      if (batch.wokenDelegationIds.includes(settledTask.id)) return
      if (settledTask.status === 'canceled' && options?.fromUserCancel) return
      batch.wokenDelegationIds.push(settledTask.id)
      batch.wakeStatus = allTerminal ? 'wakeup_queued' : 'waiting'
      batch.updatedAt = new Date().toISOString()
      this.ledger.saveBatch(batch)
      await this.triggerOrQueueWakeup(batch, [settledTask])
      return
    }

    // Default `join = all`
    if (!allTerminal) return
    batch.wakeStatus = 'wakeup_queued'
    batch.wokenDelegationIds = [...batch.delegationIds]
    batch.updatedAt = new Date().toISOString()
    this.ledger.saveBatch(batch)
    await this.triggerOrQueueWakeup(batch, members)
  }

  private async triggerOrQueueWakeup(batch: DelegationBatchRecord, settledMembers: DelegationTaskRecord[]): Promise<void> {
    if (!this.state.ports) return
    if (this.state.ports.isStalled()) {
      batch.wakeStatus = 'aborted'
      batch.wakeCancelReason = 'service_stalled'
      batch.updatedAt = new Date().toISOString()
      this.ledger.saveBatch(batch)
      return
    }

    const parentConv = this.state.directoryRepo.find(BOT_CONVERSATION_KIND, batch.parentConversationId)
    if (!parentConv || parentConv.archived === true || this.state.ports.isConversationInvalidated(batch.parentConversationId)) {
      batch.wakeStatus = 'aborted'
      batch.wakeCancelReason = 'parent_conversation_unavailable'
      batch.updatedAt = new Date().toISOString()
      this.ledger.saveBatch(batch)
      return
    }

    // Verify target wakeup assistant still valid (especially channel member removal / archive per FR-04.3)
    const catalog = this.state.directoryRepo.find(BOT_CATALOG_KIND, 'main')
    const wakeBot = asArr(catalog?.assistants).find(a => String(a.id) === batch.wakeTargetAssistantId)
    if (!wakeBot || wakeBot.archived === true) {
      batch.wakeStatus = 'aborted'
      batch.wakeCancelReason = 'wake_assistant_archived'
      batch.updatedAt = new Date().toISOString()
      this.ledger.saveBatch(batch)
      return
    }
    if (batch.parentChannelId) {
      const channel = asArr(catalog?.channels).find(c => String(c.id) === batch.parentChannelId && c.archived !== true)
      const memberIds = Array.isArray(asObj(channel?.settings).memberIds)
        ? (asObj(channel?.settings).memberIds as unknown[]).map(String)
        : []
      if (!channel || !memberIds.includes(batch.wakeTargetAssistantId)) {
        batch.wakeStatus = 'aborted'
        batch.wakeCancelReason = 'wake_assistant_removed_from_channel'
        batch.updatedAt = new Date().toISOString()
        this.ledger.saveBatch(batch)
        return
      }
    }

    // If parent conversation is currently running a user turn, queue wakeup without interrupting (FR-04.3 / AC-05)
    if (this.state.ports.isConversationBusy(batch.parentConversationId)) {
      const queue = this.state.pendingWakeupsByConv.get(batch.parentConversationId) ?? []
      if (!queue.includes(batch.id)) {
        queue.push(batch.id)
        this.state.pendingWakeupsByConv.set(batch.parentConversationId, queue)
      }
      return
    }

    // If the parent itself is a `waiting_children` delegation task, resume it via its own schedule path
    if (batch.parentDelegationId) {
      const parentTask = this.ledger.getTask(batch.parentDelegationId)
      if (parentTask && parentTask.status === 'waiting_children') {
        const prompt = buildWakeupPrompt(settledMembers)
        let projectRootPath: string | null = null
        if (parentTask.targetProjectId) {
          const proj = this.state.store.find('projects', parentTask.targetProjectId)
          if (proj && proj.active === true) projectRootPath = getRoot(proj)
        }
        parentTask.waitingReason = null
        this.executor.transitionTask(parentTask, 'queued', 'children_converged_wakeup')
        batch.wakeStatus = 'woken'
        batch.updatedAt = new Date().toISOString()
        this.ledger.saveBatch(batch)
        const deadlineMs = Date.parse(parentTask.deadlineAt) || Date.now() + parentTask.timeoutSec * 1000
        void this.executor.scheduleExecution(parentTask.id, projectRootPath, prompt, deadlineMs)
        return
      }
    }

    // Normal main conversation wakeup
    const prompt = buildWakeupPrompt(settledMembers)
    const version = typeof parentConv.version === 'number' ? parentConv.version : 0
    const reqId = `dlg_wake_${batch.id.slice(0, 14)}_${newId().slice(0, 8)}`
    try {
      await this.state.ports.startRound(
        batch.parentConversationId,
        {
          requestId: reqId,
          prompt,
          assistantId: batch.wakeTargetAssistantId,
          version,
          draftVersion: 0,
          grantId: null,
        },
        {
          delegationWakeup: {
            batchId: batch.id,
            summaryLabel: `委派结果自动汇总（${settledMembers.length} 项）`,
          },
        },
      )
      batch.wakeStatus = batch.joinPolicy === 'each'
        && batch.delegationIds.some(id => !batch.wokenDelegationIds.includes(id))
        ? 'waiting'
        : 'woken'
      batch.updatedAt = new Date().toISOString()
      this.ledger.saveBatch(batch)
    } catch (error) {
      // If raced with a new user turn, re-queue
      if (error instanceof WorkbenchError && error.context?.reason === 'conversationBusy') {
        const queue = this.state.pendingWakeupsByConv.get(batch.parentConversationId) ?? []
        if (!queue.includes(batch.id)) {
          queue.push(batch.id)
          this.state.pendingWakeupsByConv.set(batch.parentConversationId, queue)
        }
      }
    }
  }

  async drainQueuedWakeup(conversationId: string): Promise<void> {
    const queue = this.state.pendingWakeupsByConv.get(conversationId)
    if (!queue || queue.length === 0) return
    const batchId = queue.shift()
    if (queue.length === 0) this.state.pendingWakeupsByConv.delete(conversationId)
    if (!batchId) return
    const batch = this.ledger.getBatch(batchId)
    if (!batch || batch.wakeStatus === 'woken' || batch.wakeStatus === 'aborted' || batch.wakeStatus === 'interrupted') {
      return
    }
    const members = batch.delegationIds
      .map(id => this.ledger.getTask(id))
      .filter((t): t is DelegationTaskRecord => t !== null && isDelegationTerminal(t.status))
    if (members.length > 0) {
      await this.triggerOrQueueWakeup(batch, members)
    }
  }
}
