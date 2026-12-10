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
      const seen = new Set<string>()
      for (const m of mutations) {
        const mapped = mapMutationToRealtime(m)
        const dedupeKey = `${mapped.kind}:${mapped.detail.recordKind}:${mapped.detail.aggregateId}`
        if (seen.has(dedupeKey)) continue
        seen.add(dedupeKey)
        this.bus.emit(mapped.kind, mapped.detail)
      }
      if (stagedEvents.length > 0) {
        for (const rawEv of stagedEvents) {
          const ev: DomainEventEnvelope = { ...rawEv, revision }
          this.dispatchLiveEnvelope(ev)
        }
      }
    })
  }

  private dispatchLiveEnvelope(ev: DomainEventEnvelope): void {
    const result = this.bus.publishDomainEvent(ev, 'live')
    if (!result.hasAsync) {
      if (result.syncErrors.length === 0) {
        try { this.store.markOutboxDispatched([ev.eventId]) } catch { /* store may be closing */ }
      } else {
        const msg = result.syncErrors.map(e => e.message).join('; ')
        try { this.store.markOutboxError(ev.eventId, msg) } catch { /* best-effort diagnostic */ }
      }
      return
    }
    const settle = result.pendingAsync.then((asyncErrors) => {
      const allErrors = [...result.syncErrors, ...asyncErrors]
      if (allErrors.length === 0) {
        try { this.store.markOutboxDispatched([ev.eventId]) } catch { /* store may be closing */ }
      } else {
        const msg = allErrors.map(e => e.message).join('; ')
        try { this.store.markOutboxError(ev.eventId, msg) } catch { /* best-effort diagnostic */ }
      }
    }).finally(() => {
      this.inFlightAsyncSettlements.delete(settle)
    })
    this.inFlightAsyncSettlements.add(settle)
  }

  /** Wait for any async live outbox settlements (useful in deterministic verification and graceful shutdown). */
  async drainPendingSettlements(): Promise<void> {
    if (this.inFlightAsyncSettlements.size === 0) return
    await Promise.allSettled([...this.inFlightAsyncSettlements])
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
    return this.store.mutateExtension(() => work(scope))
  }

  commitEffects(
    effects: Parameters<WorkbenchStore['commitEffects']>[0],
    events: readonly StagedDomainEventInput[] = [],
  ): void {
    this.store.mutateExtension(() => {
      for (const ev of events) {
        this.stageInTx(ev)
      }
      this.store.commitEffectsInTx(effects)
      return { changed: true, result: { ok: true } }
    })
  }

  /**
   * Replays committed-but-undispatched `domain_event_outbox` records on startup in strict `'replay'` mode.
   * Preserves crash-pause invariants: only read-only/idempotent replay handlers execute; no new writes/dispatches start.
   */
  async replayPendingOutbox(limit = 200): Promise<{ replayed: number, failed: number }> {
    const pending = this.store.listPendingOutboxEvents(limit)
    let replayed = 0
    let failed = 0
    for (const ev of pending) {
      const result = this.bus.publishDomainEvent(ev, 'replay')
      const asyncErrors = result.hasAsync ? await result.pendingAsync : []
      const allErrors = [...result.syncErrors, ...asyncErrors]
      if (allErrors.length === 0) {
        this.store.markOutboxDispatched([ev.eventId])
        replayed += 1
      } else {
        failed += 1
        const msg = allErrors.map(e => e.message).join('; ')
        try { this.store.markOutboxError(ev.eventId, msg) } catch { /* best-effort */ }
      }
    }
    try { this.store.pruneDispatchedOutbox(2000) } catch { /* best-effort */ }
    return { replayed, failed }
  }

  close(): void {
    this.detachStoreHook()
  }
}
