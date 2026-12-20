import {
  DELEGATION_SUMMARY_MAX_CHARS,
  type DelegationStatus,
  type DelegationBatchRecord,
  type DelegationTaskRecord,
} from '../../../../protocol/contracts/bot-delegation.js'
import { publicJobReply } from '../../../../kernel/storage/local-activities.js'
import { WorkbenchError } from '../../../../protocol.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import {
  assertDelegationTransition,
  isDelegationNonTerminal,
  isDelegationTerminal,
} from '../../domain/delegation-state-machine.js'
import {
  BOT_CONVERSATION_KIND, asObj,
  CANCEL_CLOSURE_GRACE_MS,
  WRITE_LOCK_RETRY_MS,
  tryExtractStructuredJson,
  type ActiveWriteClaim,
  type DelegationExecutorCallbacks,
  type DelegationLedger,
  type DelegationSharedState,
} from './delegation-types.js'

import { DelegationWorktrees } from './delegation-worktrees.js'

export class DelegationExecutor {
  readonly trees: DelegationWorktrees
  private callbacks: DelegationExecutorCallbacks | null = null
  private readonly pumpingProjects = new Set<string>()

  constructor(
    private readonly state: DelegationSharedState,
    private readonly ledger: DelegationLedger,
  ) {
    this.trees = new DelegationWorktrees(state,ledger)
    if (this.state.ports && !this.state.lockPumpTimer) {
      this.state.lockPumpTimer = setInterval(() => {
        if (this.state.closed) return
        void this.pumpWriteWaiters()
        // A competing submission can be rejected without producing a settlement event.
        for (const id of [...this.state.pendingWakeupsByConv.keys()]) {
          if (!this.state.ports?.isStalled()) void this.callbacks?.drainQueuedWakeup(id)
        }
      }, WRITE_LOCK_RETRY_MS)
      this.state.lockPumpTimer.unref()
    }
  }

  bindCallbacks(callbacks: DelegationExecutorCallbacks): void {
    this.callbacks = callbacks
  }

  close(): void {
    this.state.closed = true
    if (this.state.lockPumpTimer) {
      clearInterval(this.state.lockPumpTimer)
      this.state.lockPumpTimer = null
    }
    for (const timer of this.state.taskTimers.values()) clearTimeout(timer)
    this.state.taskTimers.clear()
    for (const waiters of this.state.syncWaiters.values()) {
      for (const settle of waiters) settle(null)
    }
    this.state.syncWaiters.clear()
    this.state.pendingWakeupsByConv.clear()
    for (const waiters of this.state.writeWaiters.values()) {
      for (const w of waiters) w.reject(new WorkbenchError('UNAVAILABLE', '工作台服务正在关闭。', 503))
    }
    this.state.writeWaiters.clear()
    for (const claim of this.state.activeWriteClaims.values()) {
      try { claim.release() } catch {}
    }
    this.state.activeWriteClaims.clear()
  }

  // ---------------------------------------------------------------------------
  // State Transitions & Sync Waiters
  // ---------------------------------------------------------------------------

  transitionTask(
    task: DelegationTaskRecord,
    nextStatus: DelegationStatus,
    reason?: string | null,
  ): DelegationTaskRecord {
    assertDelegationTransition(task.status, nextStatus)
    const now = new Date().toISOString()
    task.status = nextStatus
    task.updatedAt = now
    task.timeline.push({
      at: now,
      status: nextStatus,
      ...(reason ? { reason } : {}),
      attempt: task.attemptCount,
    })
    if (task.timeline.length > 64) {
      task.timeline = task.timeline.slice(-64)
    }
    if (isDelegationTerminal(nextStatus)) {
      task.endedAt = now
      if (task.startedAt) {
        const elapsed = Date.parse(now) - Date.parse(task.startedAt)
        task.durationMs = Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : 0
      }
      this.clearTaskTimer(task.id)
      // Keep protective write lock when unverifiable (FR-07.3); release for all other terminal states.
      if (nextStatus !== 'unverifiable') {
        if (task.worktreeId && this.state.activeWriteClaims.has(task.id)) this.trees.seal(task)
        this.releaseWriteClaim(task.id)
        task.protectiveWriteLockHeld = false
      } else {
        task.protectiveWriteLockHeld = this.state.activeWriteClaims.has(task.id)
          || (reason === 'restart_during_cancel' && !!task.targetProjectId && task.effectivePermission !== 'readOnly')
      }
    }
    const attempt = task.attempts.at(-1)
    if (attempt) {
      attempt.status = nextStatus
      if (isDelegationTerminal(nextStatus)) {
        task.startRequestId = null
        task.paused = false
        task.waitingReason = task.queuedReason = task.waitingType = null
        attempt.endedAt = task.endedAt
        attempt.durationMs = task.durationMs
        attempt.summary = task.resultSummary
        attempt.structuredResult = task.structuredResult
        attempt.evidenceRef = task.evidenceRef
        attempt.changeFilePaths = task.changeFilePaths
        attempt.fullReplyLength = task.fullReplyLength
        attempt.fullReplyTruncated = task.fullReplyTruncated
        attempt.failureCode = task.failureCode
        attempt.failureDetail = task.failureDetail
      }
    }
    this.ledger.saveTask(task)
    if (isDelegationTerminal(nextStatus)) {
      this.notifySyncWaiters(task)
    }
    return task
  }

  notifySyncWaiters(task: DelegationTaskRecord): void {
    const waiters = this.state.syncWaiters.get(task.id)
    if (!waiters?.length) return
    this.state.syncWaiters.delete(task.id)
    for (const resolve of waiters) {
      try { resolve(task) } catch {}
    }
  }

  waitForTaskTerminal(
    delegationId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<DelegationTaskRecord> {
    const current = this.ledger.getTask(delegationId)
    if (current && isDelegationTerminal(current.status)) {
      return Promise.resolve(current)
    }
    return new Promise((resolve, reject) => {
      const list = this.state.syncWaiters.get(delegationId) ?? []
      let settled = false
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        const cur = this.state.syncWaiters.get(delegationId)
        if (cur) {
          const filtered = cur.filter(fn => fn !== onTask)
          if (filtered.length > 0) this.state.syncWaiters.set(delegationId, filtered)
          else this.state.syncWaiters.delete(delegationId)
        }
      }
      const onTask = (t: DelegationTaskRecord | null) => {
        if (settled) return
        settled = true
        cleanup()
        if (t) resolve(t)
        else reject(new WorkbenchError('UNAVAILABLE', '工作台已关闭，请重启后核对原委派。', 503))
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        void this.callbacks?.cancel(delegationId, '父轮次已中止', { userInitiated: true })
        reject(new WorkbenchError('CANCELED', '同步等待已随父轮次中止。', 499))
      }
      const timer = setTimeout(() => {
        if (settled) return
        // A process may still be closing at the deadline. Resolve from its authoritative
        // terminal transition, never report a transient "canceling" row as a final result.
        void this.handleTaskTimeout(delegationId).catch(error => {
          settled = true
          cleanup()
          reject(error)
        })
      }, Math.max(1000, timeoutMs + 500))
      signal?.addEventListener('abort', onAbort, { once: true })
      list.push(onTask)
      this.state.syncWaiters.set(delegationId, list)
      if (signal?.aborted) onAbort()
    })
  }

  // ---------------------------------------------------------------------------
  // FIFO Project Write-Lock Queue + Execution Runner
  // ---------------------------------------------------------------------------

  private enqueueWriteLock(
    delegationId: string,
    projectId: string,
    projectRootPath: string,
    title: string,
  ): Promise<ActiveWriteClaim> {
    return new Promise((resolve, reject) => {
      const key = this.ledger.requireTask(delegationId).worktreeKey ?? projectId
      const queue = this.state.writeWaiters.get(key) ?? []
      queue.push({ delegationId, projectId, projectRootPath, title, resolve, reject })
      this.state.writeWaiters.set(key, queue)
      void this.pumpWriteWaiters()
    })
  }

  removeWriteWaiter(delegationId: string): void {
    for (const [projectId, queue] of this.state.writeWaiters.entries()) {
      const idx = queue.findIndex(w => w.delegationId === delegationId)
      if (idx >= 0) {
        const [removed] = queue.splice(idx, 1)
        removed?.reject(new WorkbenchError('CANCELED', '委派任务已取消排队。', 499))
        if (queue.length === 0) this.state.writeWaiters.delete(projectId)
      }
    }
  }

  async pumpWriteWaiters(): Promise<void> {
    if (!this.state.ports || this.state.closed) return
    for (const [projectId, queue] of [...this.state.writeWaiters.entries()]) {
      if (this.pumpingProjects.has(projectId)) continue
      if (this.ledger.allTasks().some(t => !t.worktreeId && t.status === 'unverifiable' && t.protectiveWriteLockHeld && t.targetProjectId === queue[0]?.projectId)) continue
      if (queue.length === 0) {
        this.state.writeWaiters.delete(projectId)
        continue
      }
      const head = queue[0]!
      const task = this.ledger.getTask(head.delegationId)
      if (!task || task.status !== 'queued' || task.paused) {
        head.reject(new WorkbenchError('CANCELED', '委派排队已取消。', 499))
        queue.shift()
        if (queue.length === 0) this.state.writeWaiters.delete(projectId)
        continue
      }
      this.pumpingProjects.add(projectId)
      let releasedStaleClaim = false
      try {
        const claim = task.worktreeId
          ? await this.state.ports.acquireTree!(head.projectRootPath,task.worktreeId,head.title)
          : await this.state.ports.acquireProjectWriteLock(head.projectRootPath, head.title)
        const currentQueue = this.state.writeWaiters.get(projectId)
        const stillHead = currentQueue?.[0] === head
        const liveTask = this.ledger.getTask(head.delegationId)
        if (!stillHead || this.state.closed || !liveTask || liveTask.status !== 'queued' || liveTask.paused) {
          if (stillHead && currentQueue) {
            head.reject(new WorkbenchError('CANCELED', '排队请求已失效。', 409))
            currentQueue.shift()
            if (currentQueue.length === 0) this.state.writeWaiters.delete(projectId)
          }
          try { claim.release() } catch {}
          releasedStaleClaim = true
          continue
        }
        currentQueue.shift()
        if (currentQueue.length === 0) this.state.writeWaiters.delete(projectId)
        if (task.worktreeId) {
          liveTask.worktreeKey = claim.canonicalKey
          liveTask.queuedReason = '正在准备隔离工作树'
          try { this.ledger.saveTask(liveTask) } catch (error) {
            claim.release()
            head.reject(error as Error)
            continue
          }
        }
        const activeClaim: ActiveWriteClaim = { projectId:head.projectId, release: claim.release }
        this.state.activeWriteClaims.set(head.delegationId, activeClaim)
        head.resolve(activeClaim)
      } catch (error) {
        if (queue[0] !== head) continue
        if (error instanceof WorkbenchError && error.code === 'LOCKED') {
          const pending = this.ledger.getTask(task.id)
          if (pending?.status === 'queued' && pending.queuedReason !== error.message) {
            pending.queuedReason = error.message
            this.ledger.saveTask(pending)
          }
        } else {
          queue.shift()
          head.reject(error as Error)
        }
      } finally {
        this.pumpingProjects.delete(projectId)
        if (releasedStaleClaim && !this.state.closed && (this.state.writeWaiters.get(projectId)?.length ?? 0) > 0) {
          void this.pumpWriteWaiters()
        }
      }
    }
  }

  releaseWriteClaim(delegationId: string): void {
    const claim = this.state.activeWriteClaims.get(delegationId)
    if (!claim) return
    this.state.activeWriteClaims.delete(delegationId)
    try { claim.release() } catch {}
    void this.pumpWriteWaiters()
  }

  restoreDeadline(task: DelegationTaskRecord): void {
    this.armTaskTimer(task.id, Date.parse(task.deadlineAt))
  }

  private armTaskTimer(delegationId: string, deadlineMs: number): void {
    this.clearTaskTimer(delegationId)
    const remaining = Math.max(1000, deadlineMs - Date.now())
    const timer = setTimeout(() => {
      void this.handleTaskTimeout(delegationId)
    }, remaining)
    timer.unref()
    this.state.taskTimers.set(delegationId, timer)
  }

  clearTaskTimer(delegationId: string): void {
    const existing = this.state.taskTimers.get(delegationId)
    if (existing) {
      clearTimeout(existing)
      this.state.taskTimers.delete(delegationId)
    }
  }

  async scheduleExecution(
    delegationId: string,
    projectRootPath: string | null,
    composedPrompt: string,
    deadlineMs: number,
    summary?: DelegationBatchRecord,
  ): Promise<void> {
    const task = this.ledger.getTask(delegationId)
    if (this.state.closed || !task || !this.state.ports || !task.calleeConversationId || task.status !== 'queued' || task.startRequestId) return
    this.armTaskTimer(delegationId, deadlineMs)

    const needsWriteLock = Boolean(task.targetProjectId && projectRootPath && task.effectivePermission !== 'readOnly')
    let heldProjectId: string | null = null
    if (needsWriteLock && task.targetProjectId && projectRootPath) {
      try {
        await this.enqueueWriteLock(
          delegationId,
          task.targetProjectId,
          projectRootPath,
          `跨 Bot 委派写入：${task.calleeAssistantNameSnapshot}（${task.title}）`,
        )
        heldProjectId = task.targetProjectId
      } catch (error) {
        const pending = this.ledger.getTask(task.id)
        if (!this.state.closed && pending?.status === 'queued' && pending.attemptCount === task.attemptCount &&
            !(error instanceof WorkbenchError && error.code === 'CANCELED')) {
          pending.failureDetail = error instanceof WorkbenchError ? error.message : '工作树占用核对失败。'
          this.transitionTask(pending,'failed',pending.failureDetail)
          await this.callbacks?.evaluateBatchConvergence(pending)
        }
        return
      }
    }

    const fresh = this.ledger.getTask(delegationId)
    if (!fresh || fresh.status !== 'queued' || fresh.attemptCount !== task.attemptCount || !fresh.calleeConversationId || this.state.closed) {
      this.releaseWriteClaim(delegationId)
      return
    }

    if (deadlineMs <= Date.now()) return this.handleTaskTimeout(delegationId)
    const reqId = summary?.deliveryRequestId ?? `dlg_${fresh.id}_a${fresh.attemptCount}`
    try {
      this.callbacks?.assertStart(fresh)
      if (summary) this.callbacks?.assertSummaryMayStart(summary.id, summary.manualSummary)
      const conv = this.state.directoryRepo.find(BOT_CONVERSATION_KIND, fresh.calleeConversationId)
      if (!conv) throw new WorkbenchError('NOT_FOUND', '隔离委派会话已丢失。', 404)
      if (fresh.effectivePermission !== 'readOnly' && !fresh.homeDelegation && !fresh.worktreeId)
        throw new WorkbenchError('CONFLICT','缺少受管工作树，禁止回退到原工程。',409)
      if (fresh.worktreeId && (!projectRootPath || !fresh.targetProjectId ||
          (fresh.effectivePermission !== 'readOnly' && !heldProjectId))) {
        throw new WorkbenchError('CONFLICT','工作树绑定或写保护已丢失，禁止在原检出执行。',409)
      }
      const treeRoot = fresh.worktreeId && projectRootPath ? await this.trees.prepare(fresh, projectRootPath) : undefined
      const liveBeforeStart = this.ledger.requireTask(fresh.id)
      if (this.state.closed || liveBeforeStart.status !== 'queued' || liveBeforeStart.attemptCount !== fresh.attemptCount) return
      if (Date.now() >= deadlineMs) return this.handleTaskTimeout(delegationId)
      if (liveBeforeStart.paused) { this.releaseWriteClaim(delegationId); return }
      this.callbacks?.assertStart(liveBeforeStart)
      fresh.startRequestId = reqId
      fresh.queuedReason = '正在核对本轮受理结果'
      fresh.paused = false
      this.ledger.saveTask(fresh)
      const job = await this.state.ports.startRound(
        fresh.calleeConversationId,
        {
          requestId: reqId, prompt: composedPrompt, assistantId: fresh.calleeAssistantId,
          version: typeof conv.version === 'number' ? conv.version : 0, draftVersion: 0, grantId: null,
        },
        {
          matterId: fresh.matterId,
          delegation: {
            sourceChannel: fresh.parentChannelId ?? undefined,
            delegationId: fresh.id, homeDelegation:fresh.homeDelegation, treeRoot, attempt: fresh.attemptCount, traceId: fresh.traceId,
            matterInvitationId: fresh.matterInvitationId,
            rootConversationId: fresh.rootConversationId, rootConversationTitle: fresh.rootConversationTitle,
            rootJobId: fresh.rootJobId, hopDepth: fresh.hopDepth,
            ancestorAssistantIds: [...fresh.ancestorAssistantIds, fresh.calleeAssistantId],
            deadlineMs, effectivePermission: fresh.effectivePermission, holdsProjectWriteLock: heldProjectId,
          },
          ...(summary ? { delegationWakeup: {
            batchId: summary.id, manualSummary: summary.manualSummary, summaryLabel: '接收并处理下属回执',
          } } : {}),
        },
      )
      this.recordStart(delegationId, reqId, String(job.id))
    } catch (error) {
      if (this.state.closed) return
      const accepted = this.state.store.jobByRequest(reqId)
      if (accepted) {
        this.recordStart(delegationId, reqId, String(accepted.id))
        return
      }
      const live = this.ledger.getTask(delegationId)
      if (!live || live.attemptCount !== task.attemptCount || live.status !== 'queued' || this.state.closed) return
      this.releaseWriteClaim(delegationId)
      live.startRequestId = null
      const detail = error instanceof Error ? error.message : String(error)
      const msg = scanStructuredSecrets('delegation-error', detail).clean ? detail : '启动失败，错误信息含敏感凭据，已隐藏。'
      if (summary) {
        live.queuedReason = null
        live.waitingReason = msg
        this.transitionTask(live, 'waiting_children', 'summary_not_accepted')
        this.callbacks?.onSummaryFailed(summary.id, error)
      } else if (error instanceof WorkbenchError && (error.code === 'MATTER_PAUSED' || error.context?.reason === 'MATTER_PAUSED')) {
        live.queuedReason = msg
        live.paused = true
        this.ledger.saveTask(live)
      } else {
        live.failureCode = error instanceof WorkbenchError ? error.code : 'dispatch_failed'
        live.failureDetail = msg
        this.transitionTask(live, 'failed', msg)
        await this.callbacks?.evaluateBatchConvergence(live)
      }
    }
  }

  /** The job row is authoritative even if the runtime settles before startRound's Promise resumes. */
  recordStart(delegationId: string, requestId: string, jobId: string): void {
    if (this.state.closed) return
    const task = this.ledger.getTask(delegationId)
    if (!task || task.lastCalleeJobId === jobId) return
    if (task.startRequestId !== requestId || task.status !== 'queued') {
      if (this.state.ports?.isJobActive(jobId)) this.state.ports.cancelJob(jobId)
      return
    }
    task.queuedReason = null
    task.startRequestId = null
    task.lastCalleeJobId = jobId
    if (task.worktreeId && task.effectivePermission !== 'readOnly') this.trees.started(task)
    task.startedAt ??= new Date().toISOString()
    const attempt = task.attempts.at(-1)!
    attempt.jobId = jobId
    attempt.startedAt = task.startedAt
    this.transitionTask(task, 'running', 'round_accepted')
    if (task.summaryBatchId) this.callbacks?.onSummaryAccepted(task.summaryBatchId, jobId)
  }

  reconcilePendingStart(task: DelegationTaskRecord): DelegationTaskRecord {
    if (!task.startRequestId) return task
    const job = this.state.store.jobByRequest(task.startRequestId)
    if (!job) return task
    this.recordStart(task.id, task.startRequestId, String(job.id))
    return this.ledger.requireTask(task.id)
  }

  // ---------------------------------------------------------------------------
  // Runtime Round Callbacks (from BotRoundsService)
  // ---------------------------------------------------------------------------

  onChildRoundWaitingInput(
    delegationId: string,
    waitType: 'writeApproval' | 'guiForeground' | 'guiUpload' | 'guiHandoff' | 'question' | 'structuredInput',
    waitingReason: string,
    jobId?: string,
  ): void {
    const stored = this.ledger.getTask(delegationId)
    const task = stored && this.reconcilePendingStart(stored)
    if (!task || task.status !== 'running' || (jobId && jobId !== task.lastCalleeJobId)) return
    task.waitingType = waitType
    task.waitingReason = waitingReason
    this.transitionTask(task, 'waiting_human', waitingReason)
  }

  onChildRoundInputResolved(delegationId: string, jobId?: string): void {
    const task = this.ledger.getTask(delegationId)
    if (!task || task.status !== 'waiting_human' || (jobId && jobId !== task.lastCalleeJobId)) return
    task.waitingType = null
    task.waitingReason = null
    this.transitionTask(task, 'running', 'human_decision_submitted')
  }

  async onRoundSettled(params: {
    conversationId: string
    jobId: string
    status: string
    delegationId?: string | null
    errorText?: string | null
    changedFiles?: string[]
  }): Promise<void> {
    if (this.state.closed) return
    if (params.delegationId) {
      const stored = this.ledger.getTask(params.delegationId)
      if (!stored || stored.calleeConversationId !== params.conversationId) return
      const current = this.reconcilePendingStart(stored)
      if (current.lastCalleeJobId !== params.jobId || isDelegationTerminal(current.status)) {
        // A late stop confirmation can still carry evidence of a completed write. It
        // belongs solely to the matching attempt and must not reopen a receipt.
        const attempt = current.attempts.find(a => a.jobId === params.jobId)
        if (attempt && params.changedFiles?.length) {
          const paths = [...new Set([...(attempt.changeFilePaths ?? []), ...params.changedFiles])].slice(0, 100)
          if (paths.length > (attempt.changeFilePaths?.length ?? 0)) {
            attempt.changeFilePaths = paths
            if (current.attemptCount === attempt.attempt) current.changeFilePaths = paths
            this.ledger.saveTask(current)
          }
        }
        return
      }
      if (asObj(this.state.jobLedger.findJob(params.jobId)?.error).code === 'native_exit_unverified') {
        current.failureCode = 'process_exit_unverified'
        current.failureDetail = '原生子代理退出状态待核对。请先确认执行已停止。'
        this.transitionTask(current, 'unverifiable', 'native_exit_unverified')
        return
      }
    }
    // Seal dispatch first, but defer delivery until a nested caller has surrendered its
    // write claim and entered waiting_children. This ordering is independent of who finished first.
    await this.callbacks?.onRoundClosing(params.conversationId, params.jobId, params.status)
    if (params.delegationId) await this.handleChildRoundSettled(params.delegationId, params)
    await this.callbacks?.onRoundClosed(params.conversationId, params.jobId)
    await this.callbacks?.drainQueuedWakeup(params.conversationId)
  }

  private async handleChildRoundSettled(
    delegationId: string,
    params: { jobId: string; status: string; errorText?: string | null; changedFiles?: string[] },
  ): Promise<void> {
    let task = this.ledger.getTask(delegationId)
    if (!task || task.lastCalleeJobId !== params.jobId || isDelegationTerminal(task.status)
        || task.status === 'waiting_children') return
    const succeeded = params.status === 'completed' || params.status === 'succeeded'
    task.changeFilePaths = [...new Set([...task.changeFilePaths, ...(params.changedFiles ?? [])])].slice(0, 100)
    const summary = task.summaryBatchId ? this.ledger.getBatch(task.summaryBatchId) : null
    const incompleteSummary = summary?.acceptedJobId === params.jobId && summary.wakeStatus === 'interrupted'
    if ((succeeded || incompleteSummary) && task.status !== 'canceling') {
      const pending = this.ledger.allBatches().find(batch =>
        batch.parentDelegationId === delegationId && (batch.parentAttempt ?? 1) === task!.attemptCount
        && batch.wakeStatus !== 'aborted' && batch.receiptStatus !== 'processed')
      if (pending) {
        if (task.worktreeId) {
          this.trees.seal(task)
          delete task.worktreeKey
        }
        this.releaseWriteClaim(delegationId)
        task.summaryBatchId = pending.id
        task.waitingReason = '等待本次分工的下属回执全部处理后汇总'
        task.waitingType = null
        this.transitionTask(task, 'waiting_children', 'waiting_nested_receipts')
        return
      }
      let fullReply = ''
      let unavailable = false
      try {
        const reply = await publicJobReply(this.state.store, params.jobId, AbortSignal.timeout(5000))
        fullReply = reply.text.trim()
        unavailable = reply.truncated
      } catch {
        unavailable = true
      }
      // Event paging can yield to a timeout, cancel, new attempt or a duplicate callback.
      const latest = this.ledger.getTask(delegationId)
      if (this.state.closed || !latest || latest.lastCalleeJobId !== params.jobId
          || isDelegationTerminal(latest.status) || latest.attemptCount !== task.attemptCount) return
      latest.changeFilePaths = task.changeFilePaths
      task = latest
      if (task.status !== 'canceling') {
        task.summaryBatchId = null
        const scan = scanStructuredSecrets('delegation-output', fullReply)
        if (!scan.clean || unavailable) {
          task.failureCode = !scan.clean ? 'secret_detected' : 'reply_unavailable'
          task.failureDetail = !scan.clean
            ? '返回正文命中敏感凭据，已阻断该次结果。'
            : '未能完整读取本次回报，无法核对内容与安全性，请查看原执行记录。'
          this.transitionTask(task, 'failed', task.failureCode)
        } else {
          task.resultSummary = fullReply.slice(0, DELEGATION_SUMMARY_MAX_CHARS) || '（子任务已完成，无正文输出）'
          task.structuredResult = tryExtractStructuredJson(fullReply)
          task.fullReplyLength = fullReply.length
          task.fullReplyTruncated = fullReply.length > DELEGATION_SUMMARY_MAX_CHARS
          task.evidenceRef = params.jobId
          this.transitionTask(task, 'completed', 'round_completed')
        }
        await this.callbacks?.evaluateBatchConvergence(task)
        return
      }
    }

    if (task.status !== 'canceling') {
      this.callbacks?.abortChildBatches(task, '原发起轮次未完成，停止下属任务及待交回的汇总。')
      this.cancelChildren(task.id, '父级委派未完成，级联中止')
    }
    if (task.status === 'canceling' || ['canceled', 'cancelled', 'stopped'].includes(params.status)) {
      this.transitionTask(task, task.failureCode === 'timeout' ? 'timed_out' : 'canceled', 'process_closed')
    } else {
      task.failureCode = 'round_failed'
      const detail = params.errorText || '子任务执行失败。'
      task.failureDetail = scanStructuredSecrets('delegation-error', detail).clean ? detail : '错误信息含敏感凭据，已隐藏。'
      this.transitionTask(task, params.status === 'interrupted' ? 'interrupted' : 'failed', task.failureDetail)
    }
    await this.callbacks?.evaluateBatchConvergence(task)
  }

  // ---------------------------------------------------------------------------
  // Timeout & Process Exit Closure Helpers
  // ---------------------------------------------------------------------------

  private cancelChildren(delegationId: string, reason: string): void {
    for (const child of this.ledger.allTasks()) {
      if (child.parentDelegationId === delegationId && isDelegationNonTerminal(child.status)) {
        void this.callbacks?.cancel(child.id, reason, { userInitiated: false })
      }
    }
  }

  async handleTaskTimeout(delegationId: string): Promise<void> {
    const stored = this.ledger.getTask(delegationId)
    if (!stored || !isDelegationNonTerminal(stored.status) || this.state.closed) return
    const task = this.reconcilePendingStart(stored)
    if (task.status === 'canceling') return
    this.callbacks?.abortChildBatches(task, '原发起人任务超时，停止下属回执汇总。')
    this.cancelChildren(delegationId, '父级委派任务超时级联中止')
    if (task.status === 'queued') {
      this.removeWriteWaiter(delegationId)
      task.queuedReason = null
      task.failureCode = 'timeout'
      task.failureDetail = `排队等待超时（超过 ${task.timeoutSec} 秒总预算）。`
      const att = task.attempts.at(-1)
      if (att) {
        att.status = 'timed_out'
        att.endedAt = new Date().toISOString()
        att.failureCode = 'timeout'
        att.failureDetail = task.failureDetail
      }
      this.transitionTask(task, 'timed_out', 'queue_timeout')
      await this.callbacks?.evaluateBatchConvergence(task)
      return
    }

    task.failureCode = 'timeout'
    task.failureDetail = '子任务执行超过时限，已请求中止。'
    this.transitionTask(task, 'canceling', 'timeout_stop_requested')
    if (task.lastCalleeJobId && this.state.ports?.isJobActive(task.lastCalleeJobId)) {
      try {
        this.state.ports.cancelJob(task.lastCalleeJobId)
      } catch {}
      // Wait briefly for process closure; if still active -> unverifiable (FR-06/FR-07.3)
      const closed = await this.waitForJobInactive(task.lastCalleeJobId, CANCEL_CLOSURE_GRACE_MS)
      const latest = this.ledger.getTask(delegationId)
      if (!latest || isDelegationTerminal(latest.status) || latest.attemptCount !== task.attemptCount) return
      if (!closed) {
        latest.failureCode = 'process_exit_unverified'
        latest.failureDetail = `任务超时（${latest.timeoutSec} 秒）后无法证实底层进程已退出，已冻结保护性写锁，需本机人工核查并核销。`
        latest.waitingReason = null
        latest.waitingType = null
        this.transitionTask(latest, 'unverifiable', 'timeout_exit_unverified')
        await this.callbacks?.evaluateBatchConvergence(latest)
        return
      }
    }

    const latest = this.ledger.getTask(delegationId)
    if (!latest || isDelegationTerminal(latest.status) || latest.attemptCount !== task.attemptCount) return
    const prevWaiting = latest.waitingReason
    latest.waitingReason = null
    latest.waitingType = null
    latest.failureCode = 'timeout'
    latest.failureDetail = prevWaiting
      ? `等待人工确认超时（超过 ${latest.timeoutSec} 秒总预算；原等待：${prevWaiting}），已失效审批卡且未执行写入。`
      : `子任务执行超过 ${latest.timeoutSec} 秒超时上限，已安全中止（绝不自动重试）。`
    const att = latest.attempts.at(-1)
    if (att) {
      att.status = 'timed_out'
      att.endedAt = new Date().toISOString()
      att.failureCode = 'timeout'
      att.failureDetail = latest.failureDetail
    }
    this.transitionTask(latest, 'timed_out', 'deadline_exceeded')
    await this.callbacks?.evaluateBatchConvergence(latest)
  }

  waitForJobInactive(jobId: string, maxWaitMs: number): Promise<boolean> {
    if (!this.state.ports?.isJobActive(jobId)) return Promise.resolve(true)
    return new Promise((resolve) => {
      const deadline = Date.now() + maxWaitMs
      const check = () => {
        if (!this.state.ports?.isJobActive(jobId)) {
          resolve(true)
          return
        }
        if (Date.now() >= deadline) {
          resolve(false)
          return
        }
        setTimeout(check, 200)
      }
      setTimeout(check, 150)
    })
  }
}
