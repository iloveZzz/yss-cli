import { WorkbenchError } from '../../protocol.js'
import { newId, type CommittedMutation, type ModelRow, type WorkbenchStore } from '../../store.js'
import type { DomainEventBus, DomainEventEnvelope, DomainEventKind } from '../../runtime/event-bus.js'

export interface StagedDomainEventInput<TType extends string = string, TPayload = unknown> {
  readonly type: TType
  readonly aggregateId: string
  readonly projectId?: string
  readonly payload: TPayload
}

export interface TransactionScope {
  readonly store: WorkbenchStore
  emit<TType extends string, TPayload>(event: StagedDomainEventInput<TType, TPayload>): void
}

function mapMutationToRealtime(mutation: CommittedMutation): {
  kind: DomainEventKind
  detail: {
    recordKind: string
    aggregateId: string
    jobId?: string
    deliveryId?: string
    mandateId?: string
    specId?: string
    projectId?: string
    conversationId?: string
    setupId?: string
  }
} {
  const id = mutation.id || 'global'
  const recordKind = mutation.kind
  if (mutation.kind === 'job' || mutation.kind === 'jobEvent' || mutation.kind === 'jobRequest') {
    return { kind: 'job', detail: { recordKind, aggregateId: id, jobId: id } }
  }
  if (
    mutation.kind === 'botDelivery' ||
    mutation.kind === 'botDeliveryCandidate' ||
    mutation.kind === 'botDeliveryFrozen' ||
    mutation.kind === 'botDeliverySession' ||
    mutation.kind === 'botDeliveryAcceptanceRequest' ||
    mutation.kind === 'botDeliveryEvidenceBasis' ||
    mutation.kind === 'deliveryRequest'
  ) {
    return { kind: 'delivery', detail: { recordKind, aggregateId: id, deliveryId: id } }
  }
  if (
    mutation.kind === 'botDeliveryMandate' ||
    mutation.kind === 'botDeliveryMandateReceipt' ||
    mutation.kind === 'botDeliveryCycle' ||
    mutation.kind === 'botCoordinatorMandate' ||
    mutation.kind === 'botL1Draft'
  ) {
    return { kind: 'mandate', detail: { recordKind, aggregateId: id, mandateId: id } }
  }
  if (
    mutation.kind === 'unifiedQueueItem' ||
    mutation.kind === 'unifiedQueueMeta' ||
    mutation.kind === 'unifiedQueueRequest' ||
    mutation.kind === 'agentQueue'
  ) {
    return { kind: 'queue', detail: { recordKind, aggregateId: id } }
  }
  if (
    mutation.kind === 'mrTriageBinding' ||
    mutation.kind === 'mrTriageDraft' ||
    mutation.kind === 'mrTriageItem'
  ) {
    return { kind: 'triage', detail: { recordKind, aggregateId: id } }
  }
  if (mutation.kind === 'botAvatarSeen') {
    return { kind: 'directory', detail: { recordKind, aggregateId: 'avatar-activity' } }
  }
  if (mutation.kind === 'uiPreference') {
    return { kind: 'preference', detail: { recordKind, aggregateId: id } }
  }
  if (mutation.kind === 'spec' || mutation.kind === 'specFileEdit' || mutation.kind === 'stageRecord') {
    return { kind: 'directory', detail: { recordKind, aggregateId: id, specId: id } }
  }
  if (mutation.kind === 'project') {
    return { kind: 'directory', detail: { recordKind, aggregateId: id, projectId: id } }
  }
  if (mutation.kind === 'botConversation' || mutation.kind === 'botConversationSession' || mutation.kind === 'botQueuedNote') {
    return { kind: 'directory', detail: { recordKind, aggregateId: id, conversationId: id } }
  }
  if (mutation.kind === 'botSetupGuide' || mutation.kind === 'botSetupProposal' || mutation.kind === 'botSetupReceipt') {
    return { kind: 'directory', detail: { recordKind, aggregateId: id, setupId: id } }
  }
  return { kind: 'directory', detail: { recordKind, aggregateId: id } }
}

/**
 * Transactional Outbox UnitOfWork wrapping WorkbenchStore SQLite transactions (FR-03 / AC-03):
 * - Automatically converts committed SQLite mutations into precise topic events carrying `recordKind` & `aggregateId`
 * - Guarantees zero outbox rows and zero events are emitted when a transaction rolls back
 * - Persists staged strongly-typed `DomainEventEnvelope`s atomically in `domain_event_outbox` and marks
 *   `dispatched_at` ONLY when both sync and async subscribers succeed (otherwise records `dispatch_error`)
 * - Replays pending outbox records strictly in `'replay'` mode to preserve crash-pause invariants
 */
export class UnitOfWork {
  private readonly detachStoreHook: () => void
  private readonly inFlightAsyncSettlements = new Set<Promise<void>>()

  constructor(
    private readonly store: WorkbenchStore,
    private readonly bus: DomainEventBus,
  ) {
    this.detachStoreHook = this.store.onPostCommit(({ mutations, stagedEvents, revision }) => {
      // Register the whole batch before callbacks can commit another event for the same aggregate.
      const start: DomainEventEnvelope[][] = []
      for (const raw of stagedEvents) {
        const ev = { ...raw, revision }
        const queue = this.live.get(ev.aggregateId)
        if (queue) queue.push(ev)
        else {
          const batch = [ev]
          this.live.set(ev.aggregateId, batch)
          start.push(batch)
        }
      }
      const seen = new Set<string>()
      for (const m of mutations) {
        // Personal marks, locators and subscriptions must not trigger a shared change feed.
        if (m.kind === 'mobilePrivate') continue
        const mapped = mapMutationToRealtime(m)
        const dedupeKey = `${mapped.kind}:${mapped.detail.recordKind}:${mapped.detail.aggregateId}`
        if (seen.has(dedupeKey)) continue
        seen.add(dedupeKey)
        try { this.bus.emit(mapped.kind, mapped.detail) } catch (error) { console.error('工作台刷新通知失败', error) }
      }
      for (const queue of start) {
        const settlement = this.dispatchLive(queue).catch(error => {
          console.error('事件回执保存失败', error)
        }).finally(() => this.inFlightAsyncSettlements.delete(settlement))
        this.inFlightAsyncSettlements.add(settlement)
      }
    })
  }

  private readonly live = new Map<string, DomainEventEnvelope[]>()
  private recovery?: Promise<{ replayed: number, failed: number }>

  private dispatch(ev: DomainEventEnvelope, mode: 'live' | 'replay', prior = ''): boolean | Promise<boolean> {
    const required = new Set<string>()
    const done = new Set<string>()
    const skipped = new Set<string>()
    try {
      const data = JSON.parse(prior)
      if (Array.isArray(data.required)) for (const id of data.required) required.add(id)
      if (Array.isArray(data.done)) for (const id of data.done) done.add(id)
      if (Array.isArray(data.skipped)) for (const id of data.skipped) skipped.add(id)
    } catch { /* legacy plain-text errors have no completion evidence */ }
    const persist = (error = '部分处理已完成，等待确认') =>
      this.store.markOutboxError(ev.eventId, JSON.stringify({ required: [...required], done: [...done], skipped: [...skipped], error: error.slice(0, 1000) }))
    const result = this.bus.publishDomainEvent(ev, mode, { required, done, skipped, persist })
    const finish = (asyncErrors: readonly Error[]) => {
      const errors = [...result.syncErrors, ...asyncErrors]
      if (errors.length) persist(errors.map(e => e.message).join('；'))
      else this.store.markOutboxDispatched([ev.eventId], skipped.size
        ? JSON.stringify({ skipped: [...skipped], reason: '仅限在线执行，重启后跳过' }) : null)
      return !errors.length
    }
    return result.hasAsync ? result.pendingAsync.then(finish) : finish([])
  }

  private async dispatchLive(queue: DomainEventEnvelope[]) {
    const key = queue[0].aggregateId
    try {
      // Replay only owns rows through its initial watermark. Keep later arrivals in live mode.
      if (this.recovery && this.store.firstPendingEvent(key) !== queue[0].eventId)
        await this.recovery
      for (const ev of queue) {
        if (this.store.firstPendingEvent(key) !== ev.eventId) {
          this.store.markOutboxError(ev.eventId, '前序事件待核对')
          continue
        }
        const result = this.dispatch(ev, 'live')
        if (typeof result !== 'boolean') await result
      }
    } finally {
      this.live.delete(key)
    }
  }

  /** Wait for any async live outbox settlements (useful in deterministic verification and graceful shutdown). */
  async drainPendingSettlements(): Promise<void> {
    while (this.inFlightAsyncSettlements.size) await Promise.allSettled([...this.inFlightAsyncSettlements])
  }

  /** Stage a domain event inside an already-open SQLite transaction. */
  stageInTx<TType extends string, TPayload>(input: StagedDomainEventInput<TType, TPayload>): void {
    if (!input.aggregateId || !input.aggregateId.trim()) {
      throw new Error(`Staged DomainEvent "${input.type}" requires a non-empty aggregateId.`)
    }
    this.store.stageDomainEvent({
      eventId: newId(),
      type: input.type,
      occurredAt: new Date().toISOString(),
      revision: this.store.revision(),
      aggregateId: input.aggregateId,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      payload: input.payload,
    })
  }

  run<T extends ModelRow>(
    work: (tx: TransactionScope) => { changed: boolean, result: T },
    options?: { idempotency?: { id: string, fingerprint: string }, expectedRevision?: number },
  ): T {
    const scope: TransactionScope = {
      store: this.store,
      emit: (input) => { this.stageInTx(input) },
    }
    if (options?.idempotency) {
      return this.store.mutate(
        options.idempotency.id,
        options.idempotency.fingerprint,
        options.expectedRevision,
        () => work(scope),
      ) as T
    }
    return this.store.mutateExtension(() => {
      if (options?.expectedRevision !== undefined && this.store.revision() !== options.expectedRevision)
        throw new WorkbenchError('CONCURRENT_CHANGE', '工作台资料已改变，请核对当前版本后重试。', 409)
      return work(scope)
    })
  }

  applyInTx(effects: Parameters<WorkbenchStore['commitEffects']>[0], events: readonly StagedDomainEventInput[]) {
    for (const event of events) this.stageInTx(event)
    this.store.commitEffectsInTx(effects)
  }

  commitEffects(
    effects: Parameters<WorkbenchStore['commitEffects']>[0],
    events: readonly StagedDomainEventInput[] = [],
  ): void {
    this.store.mutateExtension(() => {
      this.applyInTx(effects, events)
      return { changed: true, result: { ok: true } }
    })
  }

  /**
   * Replays committed-but-undispatched `domain_event_outbox` records on startup in strict `'replay'` mode.
   * Preserves crash-pause invariants: only read-only/idempotent replay handlers execute; no new writes/dispatches start.
   */
  async replayPendingOutbox(limit = 200): Promise<{ replayed: number, failed: number }> {
    return this.recovery ??= this.replay(Math.max(1, Math.trunc(limit) || 200)).finally(() => { this.recovery = undefined })
  }

  private async replay(limit: number) {
    const through = this.store.outboxWatermark()
    // Later live queues may themselves wait for this recovery. Only join the initial snapshot.
    await Promise.allSettled([...this.inFlightAsyncSettlements])
    let replayed = 0, failed = 0, cursor = 0
    const blocked = new Set<string>()
    while (cursor < through) {
      const page = this.store.listPendingOutboxEvents(limit, cursor, through)
      if (!page.length) break
      for (const { seq, error, ...ev } of page) {
        cursor = seq
        if (ev.payload === undefined || !ev.aggregateId.trim() || !ev.type.trim()) {
          this.store.markOutboxError(ev.eventId, '事件内容或归属无法解析，保留原记录待核对')
          failed++
          blocked.add(ev.aggregateId)
          continue
        }
        if (blocked.has(ev.aggregateId)) {
          if (!error) this.store.markOutboxError(ev.eventId, '前序事件待核对')
          failed++
          continue
        }
        if (await this.dispatch(ev, 'replay', error)) replayed++
        else { failed++; blocked.add(ev.aggregateId) }
      }
    }
    try { this.store.pruneDispatchedOutbox(2000) } catch { /* best-effort */ }
    return { replayed, failed }
  }

  close(): void {
    this.detachStoreHook()
  }
}
