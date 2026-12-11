import {
  DELEGATION_SUMMARY_MAX_CHARS,
  type DelegationStatus,
  type DelegationTaskRecord,
} from '../../../../protocol/contracts/bot-delegation.js'
import { publicJobReply } from '../../../../kernel/storage/local-activities.js'
import { WorkbenchError } from '../../../../protocol.js'
import { newId } from '../../../../store.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import {
  assertDelegationTransition,
  isDelegationNonTerminal,
  isDelegationTerminal,
} from '../../domain/delegation-state-machine.js'
import {
  BOT_CONVERSATION_KIND,
  CANCEL_CLOSURE_GRACE_MS,
  WRITE_LOCK_RETRY_MS,
  tryExtractStructuredJson,
  type ActiveWriteClaim,
  type DelegationExecutorCallbacks,
  type DelegationLedger,
  type DelegationSharedState,
} from './delegation-types.js'

export class DelegationExecutor {
  private callbacks: DelegationExecutorCallbacks | null = null
  private readonly pumpingProjects = new Set<string>()

  constructor(
    private readonly state: DelegationSharedState,
    private readonly ledger: DelegationLedger,
  ) {
    if (this.state.ports && !this.state.lockPumpTimer) {
      this.state.lockPumpTimer = setInterval(() => {
        if (!this.state.closed) void this.pumpWriteWaiters()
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
        this.releaseWriteClaim(task.id)
        task.protectiveWriteLockHeld = false
      } else {
        task.protectiveWriteLockHeld = this.state.activeWriteClaims.has(task.id)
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
      const onTask = (t: DelegationTaskRecord) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(t)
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
        settled = true
        cleanup()
        void this.handleTaskTimeout(delegationId).then(() => {
          const latest = this.ledger.getTask(delegationId)
          if (latest) resolve(latest)
          else reject(new WorkbenchError('TIMEOUT', '子任务等待超时。', 504))
        })
      }, Math.max(1000, timeoutMs + 500))
      signal?.addEventListener('abort', onAbort, { once: true })
      list.push(onTask)
      this.state.syncWaiters.set(delegationId, list)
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
      const queue = this.state.writeWaiters.get(projectId) ?? []
      queue.push({ delegationId, projectId, projectRootPath, title, resolve, reject })
      this.state.writeWaiters.set(projectId, queue)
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
    if (!this.state.ports) return
    for (const [projectId, queue] of [...this.state.writeWaiters.entries()]) {
      if (this.pumpingProjects.has(projectId)) continue
      if (queue.length === 0) {
        this.state.writeWaiters.delete(projectId)
        continue
      }
      const head = queue[0]!
      const task = this.ledger.getTask(head.delegationId)
      if (!task || task.status !== 'queued') {
        queue.shift()
        if (queue.length === 0) this.state.writeWaiters.delete(projectId)
        continue
      }
      this.pumpingProjects.add(projectId)
      let releasedStaleClaim = false
      try {
        const claim = await this.state.ports.acquireProjectWriteLock(head.projectRootPath, head.title)
        const currentQueue = this.state.writeWaiters.get(projectId)
        const stillHead = currentQueue?.[0] === head
        const liveTask = this.ledger.getTask(head.delegationId)
        if (!stillHead || this.state.closed || !liveTask || liveTask.status !== 'queued') {
          if (stillHead && currentQueue) {
            currentQueue.shift()
            if (currentQueue.length === 0) this.state.writeWaiters.delete(projectId)
          }
          try { claim.release() } catch {}
          releasedStaleClaim = true
          continue
        }
        currentQueue.shift()
        if (currentQueue.length === 0) this.state.writeWaiters.delete(projectId)
        const activeClaim: ActiveWriteClaim = { projectId, release: claim.release }
        this.state.activeWriteClaims.set(head.delegationId, activeClaim)
        head.resolve(activeClaim)
      } catch {
        // Still locked by another writer — stay in FIFO queue and retry on next release/tick.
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
  ): Promise<void> {
    this.armTaskTimer(delegationId, deadlineMs)
    const task = this.ledger.getTask(delegationId)
    if (!task || !this.state.ports || !task.calleeConversationId) return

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
      } catch {
        // Canceled or timed out while queued — already transitioned.
        return
      }
    }

    const fresh = this.ledger.getTask(delegationId)
    if (!fresh || fresh.status !== 'queued' || !fresh.calleeConversationId) {
      this.releaseWriteClaim(delegationId)
      return
    }

    const now = new Date().toISOString()
    fresh.queuedReason = null
    if (!fresh.startedAt) fresh.startedAt = now
    const curAttempt = fresh.attempts.at(-1)
    if (curAttempt) {
      curAttempt.status = 'running'
      curAttempt.startedAt = now
    }
    this.transitionTask(fresh, 'running', heldProjectId ? 'write_lock_acquired' : 'started')

    try {
      const conv = this.state.directoryRepo.find(BOT_CONVERSATION_KIND, fresh.calleeConversationId)
      if (!conv) throw new WorkbenchError('NOT_FOUND', '隔离委派会话已丢失。', 404)
      const version = typeof conv.version === 'number' ? conv.version : 0
      const reqId = `dlg_${fresh.id.slice(0, 14)}_a${fresh.attemptCount}_${newId().slice(0, 8)}`
      const job = await this.state.ports.startRound(
        fresh.calleeConversationId,
        {
          requestId: reqId,
          prompt: composedPrompt,
          assistantId: fresh.calleeAssistantId,
          version,
          draftVersion: 0,
          grantId: null,
        },
        {
          delegation: {
            delegationId: fresh.id,
            traceId: fresh.traceId,
            rootConversationId: fresh.rootConversationId,
            rootConversationTitle: fresh.rootConversationTitle,
            rootJobId: fresh.rootJobId,
            hopDepth: fresh.hopDepth,
            ancestorAssistantIds: [...fresh.ancestorAssistantIds, fresh.calleeAssistantId],
            deadlineMs,
            effectivePermission: fresh.effectivePermission,
            holdsProjectWriteLock: heldProjectId,
          },
        },
      )
      const live = this.ledger.getTask(delegationId)
      if (live) {
        live.lastCalleeJobId = String(job.id)
        const att = live.attempts.at(-1)
        if (att) att.jobId = String(job.id)
        this.ledger.saveTask(live)
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const live = this.ledger.getTask(delegationId)
      if (live && isDelegationNonTerminal(live.status)) {
        live.failureCode = error instanceof WorkbenchError ? error.code : 'dispatch_failed'
        live.failureDetail = msg
        const att = live.attempts.at(-1)
        if (att) {
          att.status = 'failed'
          att.endedAt = new Date().toISOString()
          att.failureCode = live.failureCode
          att.failureDetail = msg
        }
        this.transitionTask(live, 'failed', msg)
        await this.callbacks?.evaluateBatchConvergence(live)
      } else {
        this.releaseWriteClaim(delegationId)
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Runtime Round Callbacks (from BotRoundsService)
  // ---------------------------------------------------------------------------

  onChildRoundWaitingInput(
    delegationId: string,
    waitType: 'writeApproval' | 'guiForeground' | 'guiUpload' | 'guiHandoff' | 'question' | 'structuredInput',
    waitingReason: string,
  ): void {
    const task = this.ledger.getTask(delegationId)
    if (!task || task.status !== 'running') return
    task.waitingType = waitType
    task.waitingReason = waitingReason
    this.transitionTask(task, 'waiting_human', waitingReason)
  }

  onChildRoundInputResolved(delegationId: string): void {
    const task = this.ledger.getTask(delegationId)
    if (!task || task.status !== 'waiting_human') return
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
    // 1. If this round itself was a delegation child task
    if (params.delegationId) {
      await this.handleChildRoundSettled(params.delegationId, params)
    }

    // 2. Drain any queued async wakeup waiting for this conversation to become idle
    void this.callbacks?.drainQueuedWakeup(params.conversationId)
  }

  private async handleChildRoundSettled(
    delegationId: string,
    params: { jobId: string; status: string; errorText?: string | null; changedFiles?: string[] },
  ): Promise<void> {
    const task = this.ledger.getTask(delegationId)
    if (!task || isDelegationTerminal(task.status)) return

    // Nested async closure (FR-04.2 / AC-07): if this delegation spawned non-terminal children,
    // transition to `waiting_children` and release its project write lock instead of completing early!
    const hasActiveNestedChildren = this.ledger.allTasks().some(
      child => child.parentDelegationId === delegationId && isDelegationNonTerminal(child.status),
    )
    if (hasActiveNestedChildren && (params.status === 'completed' || params.status === 'succeeded')) {
      this.releaseWriteClaim(delegationId)
      task.waitingReason = '等待下属子委派任务收敛后汇总'
      this.transitionTask(task, 'waiting_children', 'waiting_nested_children')
      return
    }

    const now = new Date().toISOString()
    const attempt = task.attempts.at(-1)

    if (task.status === 'canceling') {
      if (attempt) {
        attempt.status = 'canceled'
        attempt.endedAt = now
      }
      this.transitionTask(task, 'canceled', 'process_closed')
      await this.callbacks?.evaluateBatchConvergence(task)
      return
    }

    if (params.status === 'completed' || params.status === 'succeeded') {
      let fullReply = ''
      try {
        const res = await publicJobReply(this.state.store, params.jobId, AbortSignal.timeout(5000))
        fullReply = (res.text || '').trim()
      } catch {
        fullReply = ''
      }

      // Full-output secret scan (FR-06 Fail-Closed / AC-10): scans ENTIRE reply, not just summary!
      const secretScan = fullReply ? scanStructuredSecrets('delegation-output', fullReply) : { clean: true, findings: [] }
      if (!secretScan.clean) {
        const firstRule = secretScan.findings[0]?.rule ?? 'secret_pattern'
        task.resultSummary = null
        task.structuredResult = null
        task.fullReplyLength = 0
        task.fullReplyTruncated = false
        task.failureCode = 'secret_detected'
        task.failureDetail = `子任务输出命中疑似真实凭据/密钥（${firstRule}），已阻断并丢弃含密文正文，严禁跨 Bot 透传。`
        if (attempt) {
          attempt.status = 'failed'
          attempt.endedAt = now
          attempt.failureCode = task.failureCode
          attempt.failureDetail = task.failureDetail
        }
        this.transitionTask(task, 'failed', 'secret_detected')
        await this.callbacks?.evaluateBatchConvergence(task)
        return
      }

      const truncated = fullReply.length > DELEGATION_SUMMARY_MAX_CHARS
      const summary = truncated ? fullReply.slice(0, DELEGATION_SUMMARY_MAX_CHARS) : fullReply
      const structured = fullReply ? tryExtractStructuredJson(fullReply) : null
      task.resultSummary = summary || '（子任务已完成，无正文输出）'
      task.structuredResult = structured
      task.fullReplyLength = fullReply.length
      task.fullReplyTruncated = truncated
      task.changeFilePaths = [...new Set([...(task.changeFilePaths ?? []), ...(params.changedFiles ?? [])])].slice(0, 100)
      task.evidenceRef = params.jobId
      task.waitingReason = null
      task.waitingType = null
      if (attempt) {
        attempt.status = 'completed'
        attempt.endedAt = now
        attempt.summary = task.resultSummary.slice(0, 600)
        attempt.durationMs = attempt.startedAt ? Math.max(0, Date.parse(now) - Date.parse(attempt.startedAt)) : null
      }
      this.transitionTask(task, 'completed', 'round_completed')
      await this.callbacks?.evaluateBatchConvergence(task)
      return
    }

    if (params.status === 'canceled' || params.status === 'stopped') {
      if (attempt) {
        attempt.status = 'canceled'
        attempt.endedAt = now
      }
      this.transitionTask(task, 'canceled', params.errorText || 'canceled')
      await this.callbacks?.evaluateBatchConvergence(task)
      return
    }

    // Failed round
    task.failureCode = 'round_failed'
    task.failureDetail = params.errorText || '子任务执行失败。'
    task.waitingReason = null
    task.waitingType = null
    if (attempt) {
      attempt.status = 'failed'
      attempt.endedAt = now
      attempt.failureCode = task.failureCode
      attempt.failureDetail = task.failureDetail
    }
    this.transitionTask(task, 'failed', task.failureDetail)
    await this.callbacks?.evaluateBatchConvergence(task)
  }

  // ---------------------------------------------------------------------------
  // Timeout & Process Exit Closure Helpers
  // ---------------------------------------------------------------------------

  async handleTaskTimeout(delegationId: string): Promise<void> {
    const task = this.ledger.getTask(delegationId)
    if (!task || !isDelegationNonTerminal(task.status)) return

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

    // Cascade cancel any nested non-terminal children first
    const nestedChildren = this.ledger.allTasks().filter(
      c => c.parentDelegationId === delegationId && isDelegationNonTerminal(c.status),
    )
    for (const child of nestedChildren) {
      void this.callbacks?.cancel(child.id, '父级委派任务超时级联中止', { userInitiated: false })
    }

    if (task.lastCalleeJobId && this.state.ports?.isJobActive(task.lastCalleeJobId)) {
      try {
        this.state.ports.cancelJob(task.lastCalleeJobId)
      } catch {}
      // Wait briefly for process closure; if still active -> unverifiable (FR-06/FR-07.3)
      const closed = await this.waitForJobInactive(task.lastCalleeJobId, CANCEL_CLOSURE_GRACE_MS)
      const latest = this.ledger.getTask(delegationId)
      if (!latest || isDelegationTerminal(latest.status)) return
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
    if (!latest || isDelegationTerminal(latest.status)) return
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
