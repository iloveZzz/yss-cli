import {
  DELEGATION_STATUS_LABELS,
  type DelegationTaskRecord,
} from '../../../../protocol/contracts/bot-delegation.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { getRoot } from '../../../spec-governance/index.js'
import {
  isDelegationBlockingLifecycle,
  isDelegationNonTerminal,
  isDelegationTerminal,
} from '../../domain/delegation-state-machine.js'
import type { DelegationDispatcher } from './delegation-dispatch.js'
import { DelegationReceipts } from './delegation-receipts.js'
import type { DelegationExecutor } from './delegation-executor.js'
import {
  BOT_CONVERSATION_KIND,
  BOT_DELEGATION_BATCH_KIND,
  BOT_DELEGATION_TASK_KIND,
  CANCEL_CLOSURE_GRACE_MS,
  buildDelegatedTaskPrompt,
  type DelegationLedger,
  type DelegationSharedState,
} from './delegation-types.js'

export class DelegationBatchService {
  readonly receipts: DelegationReceipts

  constructor(
    private readonly state: DelegationSharedState,
    private readonly ledger: DelegationLedger,
    private readonly executor: DelegationExecutor,
    private readonly dispatcher: DelegationDispatcher,
  ) {
    this.receipts = new DelegationReceipts(state, ledger, executor)
  }

  // ---------------------------------------------------------------------------
  // Startup Cold-Restart Reconciliation (FR-07.5 / AC-12)
  // ---------------------------------------------------------------------------

  startupReconcile(): void {
    // The persisted ledger, not a process-local count, remains authoritative across
    // repeated restarts. An unconfirmed process exit still requires local reconciliation.
    this.state.pendingWakeupsByConv.clear()
    const pending = this.ledger.allBatches().filter(b => b.wakeStatus !== 'aborted' && b.receiptStatus !== 'processed')
    for (const task of this.ledger.allTasks()) {
      if (task.worktreeId && task.effectivePermission!=='readOnly' && task.worktreeKey && (task.status === 'unverifiable' ||
          (isDelegationNonTerminal(task.status) && (task.status !== 'queued' || task.startRequestId)))) {
        const restored = this.state.ports?.restoreTree?.(task.worktreeKey, task.worktreeId, '委派进程待核对')
        if (restored && !this.state.activeWriteClaims.has(task.id))
          this.state.activeWriteClaims.set(task.id,{projectId:task.targetProjectId!,release:restored.release})
        else restored?.release()
        if (task.status !== 'unverifiable') {
          task.failureCode = 'process_exit_unverified'
          task.failureDetail = '受管委派重启后待核对原进程，名额和保护保留。'
          this.executor.transitionTask(task,'unverifiable','restart_during_cancel')
        }
        continue
      }
      if (!isDelegationNonTerminal(task.status)) continue
      if (task.status === 'canceling') {
        task.failureCode = 'process_exit_unverified'
        task.failureDetail = '工作台中止期间重启，原进程退出待核对。'
        this.executor.transitionTask(task, 'unverifiable', 'restart_during_cancel')
        continue
      }
      task.summaryBatchId ??= pending.find(b =>
        b.parentDelegationId === task.id && (b.parentAttempt ?? 1) === task.attemptCount)?.id
      task.failureCode = 'service_restarted'
      task.failureDetail = task.summaryBatchId ? '下属结果待核对，只恢复未完成的汇总。' : '工作台已重启，委派已中断，不会自动重跑。'
      this.executor.transitionTask(task, 'interrupted', 'service_restarted')
    }
    for (const batch of pending) {
      try {
        this.receipts.reconcile(batch, true)
      } catch (error) {
        batch.receiptStatus = 'unknown'
        batch.wakeStatus = 'interrupted'
        batch.wakeCancelReason = error instanceof Error ? error.message : '无法核对原接收轮次。'
        this.ledger.saveBatch(batch)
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

    this.state.pendingWakeupsByConv.delete(conversationId)

    if (cleanupDelegations && !tasks.some(t => t.worktreeId)) {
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
      if ((batch.parentConversationId === conversationId || this.receipts.members(batch).some(t => t.rootConversationId === conversationId || t.calleeConversationId === conversationId))
          && batch.wakeStatus !== 'aborted' && batch.receiptStatus !== 'processed') {
        batch.receiptStatus = batch.wakeStatus = 'aborted'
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
      if ((batch.parentConversationId === conversationId || this.receipts.members(batch).some(t => t.rootConversationId === conversationId || t.calleeConversationId === conversationId))
          && batch.wakeStatus !== 'aborted' && batch.receiptStatus !== 'processed') {
        batch.receiptStatus = batch.wakeStatus = 'aborted'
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

  abortChildBatches(task: DelegationTaskRecord, reason: string): void {
    for (const batch of this.ledger.allBatches()) {
      if (batch.parentDelegationId === task.id && (batch.parentAttempt ?? 1) === task.attemptCount
          && batch.wakeStatus !== 'aborted' && batch.receiptStatus !== 'processed') {
        this.receipts.abort(batch, reason)
      }
    }
    task.summaryBatchId = null
  }

  async cancel(
    delegationId: string,
    reason = '操作者手动中止',
    options?: { userInitiated?: boolean },
  ): Promise<DelegationTaskRecord> {
    const task = this.executor.reconcilePendingStart(this.ledger.requireTask(delegationId))
    if (isDelegationTerminal(task.status)) return task
    this.abortChildBatches(task, reason)
    const descendants = this.ledger.allTasks().filter(
      c => c.parentDelegationId === task.id && isDelegationNonTerminal(c.status),
    )
    const cancelDescendants = () => Promise.all(descendants.map(c =>
      this.cancel(c.id, `父级委派中止级联（${reason}）`, options)))

    if (task.status === 'queued') {
      this.executor.removeWriteWaiter(task.id)
      task.queuedReason = null
      task.failureCode = 'canceled'
      task.failureDetail = reason
      this.executor.transitionTask(task, 'canceled', reason)
      await cancelDescendants()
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

    const stoppingChildren = cancelDescendants()

    if (task.lastCalleeJobId && this.state.ports?.isJobActive(task.lastCalleeJobId)) {
      try {
        this.state.ports.cancelJob(task.lastCalleeJobId)
      } catch {}
      const closed = await this.executor.waitForJobInactive(task.lastCalleeJobId, CANCEL_CLOSURE_GRACE_MS)
      await stoppingChildren
      const live = this.ledger.getTask(delegationId)
      if (!live || isDelegationTerminal(live.status) || live.attemptCount !== task.attemptCount) return live ?? task
      if (!closed) {
        live.failureCode = 'process_exit_unverified'
        live.failureDetail = '中止后无法证实底层进程已退出，已冻结保护性写锁，需本机人工核查并核销。'
        this.executor.transitionTask(live, 'unverifiable', 'cancel_exit_unverified')
        await this.evaluateBatchConvergence(live)
        return live
      }
    } else await stoppingChildren

    const live = this.ledger.getTask(delegationId)
    if (live && live.status === 'canceling' && live.attemptCount === task.attemptCount) {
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
      if ((batch.parentConversationId === cid || this.receipts.members(batch).some(t => t.rootConversationId === cid))
          && batch.wakeStatus !== 'aborted' && batch.receiptStatus !== 'processed') {
        batch.receiptStatus = batch.wakeStatus = 'aborted'
        batch.wakeCancelReason = reason
        batch.updatedAt = now
        this.ledger.saveBatch(batch)
      }
    }
    this.state.pendingWakeupsByConv.delete(cid)

    const active = this.ledger.allTasks().filter(
      t => (t.parentConversationId === cid || t.rootConversationId === cid) && isDelegationNonTerminal(t.status),
    )
    await Promise.all(active.filter(t => !active.some(p => p.id === t.parentDelegationId))
      .map(t => this.cancel(t.id, reason, { userInitiated: true })))
    return { canceledIds: active.map(t => t.id) }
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
    if (task.lastCalleeJobId && this.state.ports?.isJobActive(task.lastCalleeJobId)) {
      throw new WorkbenchError('CONFLICT', '检测到原轮次仍在运行，不能核销或释放保护性写锁。', 409)
    }
    task.failureDetail = '本机操作者已人工核实底层进程退出并完成核销，已释放保护性写锁。'
    this.executor.transitionTask(task, 'canceled', 'manual_unverifiable_reconciled')
    void this.executor.pumpWriteWaiters()
    return task
  }

  async evaluateBatchConvergence(task: DelegationTaskRecord, _options?: { fromUserCancel?: boolean }): Promise<void> {
    if (task.batchId) await this.receipts.evaluate(task.batchId)
  }

  async cancelMatter(matterId: string): Promise<void> {
    if (!matterId) throw new WorkbenchError('INVALID_INPUT', '请指定待停止的事项。', 400)
    const reason = '用户终止当前事项'
    for (const batch of this.ledger.allBatches()) {
      if (batch.matterId === matterId && batch.receiptStatus !== 'processed' && batch.wakeStatus !== 'aborted') {
        this.receipts.abort(batch, reason)
        if (batch.acceptedJobId && this.state.ports?.isJobActive(batch.acceptedJobId)) {
          this.state.ports.cancelJob(batch.acceptedJobId)
        }
      }
    }
    const active = this.ledger.allTasks().filter(t => t.matterId === matterId && isDelegationNonTerminal(t.status))
    await Promise.all(active.filter(t => !active.some(p => p.id === t.parentDelegationId))
      .map(t => this.cancel(t.id, reason, { userInitiated: true })))
  }

  async resumeMatter(matterId: string): Promise<void> {
    if (!matterId) throw new WorkbenchError('INVALID_INPUT', '请指定待恢复的事项。', 400)
    if (this.state.ports?.isStalled()) throw new WorkbenchError('SERVICE_STALLED', '服务停滞，暂不可恢复。', 503)
    for (const task of this.ledger.allTasks()) {
      if (task.matterId !== matterId || task.status !== 'queued' || !task.paused || task.summaryBatchId) continue
      this.dispatcher.assertStart(task)
      const attempt = task.attempts.at(-1)!
      const prompt = buildDelegatedTaskPrompt(task, attempt.kind, attempt.prompt, this.ledger.getGuardrails().maxDepth)
      const project = task.targetProjectId ? this.state.store.find('projects', task.targetProjectId) : null
      task.paused = false
      task.queuedReason = task.effectivePermission === 'readOnly' ? null : '等待工程写锁就绪'
      this.ledger.saveTask(task)
      void this.executor.scheduleExecution(task.id, project ? getRoot(project) : null, prompt, Date.parse(task.deadlineAt))
    }
    for (const item of this.ledger.allBatches()) {
      const batch = this.ledger.getBatch(item.id)
      if (!batch || batch.matterId !== matterId || batch.wakeStatus !== 'wakeup_queued' || !batch.paused || batch.recipientBlocked || batch.transfer) continue
      batch.paused = false
      batch.wakeCancelReason = null
      this.ledger.saveBatch(batch)
      await this.receipts.deliver(batch.id)
    }
  }

  async retry(id: string, sharedRetryBatchId?: string): Promise<DelegationTaskRecord> {
    const previous = this.ledger.requireTask(id)
    const task = await this.dispatcher.retry(id, sharedRetryBatchId)
    if (task.parentDelegationId && task.batchId) this.receipts.resumeParent(task.parentDelegationId, task.batchId)
    if (!sharedRetryBatchId && task.batchId && previous.batchId) {
      this.transferInterruptedMembers(previous.batchId, task.batchId)
    }
    return task
  }

  private transferInterruptedMembers(originalId: string, retryId: string): void {
    const previous = this.ledger.getBatch(originalId)
    const next = this.ledger.getBatch(retryId)
    if (!previous || !next || previous.wakeStatus !== 'interrupted' || previous.acceptedJobId) return
    for (const member of this.receipts.members(previous)) {
      if (next.delegationIds.includes(member.id) || member.status === 'interrupted') continue
      if (member.parentJobId !== next.parentJobId || member.parentConversationId !== next.parentConversationId
          || member.callerAssistantId !== next.wakeTargetAssistantId || member.traceId !== next.traceId
          || member.parentDelegationId !== next.parentDelegationId || member.matterId !== next.matterId) continue
      next.delegationIds.push(member.id)
      next.memberAttempts = { ...next.memberAttempts, [member.id]: member.attemptCount }
    }
    this.ledger.saveBatch(next)
    previous.forwardedToBatchId = next.id
    this.receipts.abort(previous, '中断分工已重试，未处理结果转入原发起人的重试批次。')
  }

  async retryAllInterruptedForConversation(conversationId: string) {
    const cid = opaqueId.parse(conversationId)
    const candidates = this.ledger.allTasks().filter(t =>
      (t.rootConversationId === cid || t.parentConversationId === cid) && t.status === 'interrupted')
    const groups = new Map<string, DelegationTaskRecord[]>()
    for (const task of candidates) {
      const key = JSON.stringify([task.matterId, task.parentConversationId, task.parentJobId, task.parentDelegationId,
        task.traceId, task.batchId ?? task.id, task.callerAssistantId, task.parentChannelId])
      const group = groups.get(key) ?? []
      group.push(task)
      groups.set(key, group)
    }
    const retriedIds: string[] = []
    const skipped: Array<{ id: string; reason: string }> = []
    for (const group of groups.values()) {
      const batchId = newId()
      for (const task of group) {
        try {
          await this.retry(task.id, batchId)
          retriedIds.push(task.id)
        } catch (error) {
          skipped.push({ id: task.id, reason: error instanceof Error ? error.message : String(error) })
        }
      }
      const previousId = group[0]!.batchId
      if (previousId) this.transferInterruptedMembers(previousId, batchId)
      const batch = this.ledger.getBatch(batchId)
      if (!batch) continue
      batch.dispatchClosedAt = new Date().toISOString()
      this.ledger.saveBatch(batch)
      await this.receipts.evaluate(batchId)
    }
    return { retriedIds, skipped }
  }
}
