import { newId, type CommittedMutation, type ModelRow, type WorkbenchStore } from '../../store.js'
import type { DomainEventBus, DomainEventEnvelope, DomainEventKind } from '../runtime/event-bus.js'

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
  if (mutation.kind === 'job' || mutation.kind === 'jobEvent' || mutation.kind === 'jobRequest') {
    return { kind: 'job', detail: { aggregateId: id, jobId: id } }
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
    return { kind: 'delivery', detail: { aggregateId: id, deliveryId: id } }
  }
  if (
    mutation.kind === 'botDeliveryMandate' ||
    mutation.kind === 'botDeliveryMandateReceipt' ||
    mutation.kind === 'botDeliveryCycle' ||
    mutation.kind === 'botCoordinatorMandate' ||
    mutation.kind === 'botL1Draft'
  ) {
    return { kind: 'mandate', detail: { aggregateId: id, mandateId: id } }
  }
  if (
    mutation.kind === 'unifiedQueueItem' ||
    mutation.kind === 'unifiedQueueMeta' ||
    mutation.kind === 'unifiedQueueRequest' ||
    mutation.kind === 'agentQueue'
  ) {
    return { kind: 'queue', detail: { aggregateId: id } }
  }
  if (
    mutation.kind === 'mrTriageBinding' ||
    mutation.kind === 'mrTriageDraft' ||
    mutation.kind === 'mrTriageItem'
  ) {
    return { kind: 'triage', detail: { aggregateId: id } }
  }
  if (mutation.kind === 'uiPreference') {
    return { kind: 'preference', detail: { aggregateId: id } }
  }
  if (mutation.kind === 'spec' || mutation.kind === 'specFileEdit' || mutation.kind === 'stageRecord') {
    return { kind: 'directory', detail: { aggregateId: id, specId: id } }
  }
  if (mutation.kind === 'project') {
    return { kind: 'directory', detail: { aggregateId: id, projectId: id } }
  }
  if (mutation.kind === 'botConversation' || mutation.kind === 'botConversationSession' || mutation.kind === 'botQueuedNote') {
    return { kind: 'directory', detail: { aggregateId: id, conversationId: id } }
  }
  if (mutation.kind === 'botSetupGuide' || mutation.kind === 'botSetupProposal' || mutation.kind === 'botSetupReceipt') {
    return { kind: 'directory', detail: { aggregateId: id, setupId: id } }
  }
  return { kind: 'directory', detail: { aggregateId: id } }
}

/**
 * UnitOfWork wrapping WorkbenchStore SQLite transactions (FR-03 / AC-03):
 * - Automatically converts committed SQLite mutations into precise topic events carrying aggregateId
 * - Guarantees zero events are emitted when a transaction rolls back
 * - Publishes explicitly staged strongly-typed `DomainEventEnvelope`s only after SQLite COMMIT succeeds
 */
export class UnitOfWork {
  private readonly detachStoreHook: () => void

  constructor(
    private readonly store: WorkbenchStore,
    private readonly bus: DomainEventBus,
  ) {
    this.detachStoreHook = this.store.onPostCommit(({ mutations, stagedEvents, revision }) => {
      const seen = new Set<string>()
      for (const m of mutations) {
        const mapped = mapMutationToRealtime(m)
        const dedupeKey = `${mapped.kind}:${mapped.detail.aggregateId}`
        if (seen.has(dedupeKey)) continue
        seen.add(dedupeKey)
        this.bus.emit(mapped.kind, mapped.detail)
      }
      if (stagedEvents.length > 0) {
        const finalized: DomainEventEnvelope[] = stagedEvents.map(ev => ({
          ...ev,
          revision,
        }))
        try {
          this.bus.publishDomainEvents(finalized)
          this.store.markOutboxDispatched(finalized.map(ev => ev.eventId))
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          for (const ev of finalized) {
            try { this.store.markOutboxError(ev.eventId, msg) } catch { /* best-effort diagnostic */ }
          }
        }
      }
    })
  }

  run<T extends ModelRow>(
    work: (tx: TransactionScope) => { changed: boolean, result: T },
    options?: { idempotency?: { id: string, fingerprint: string }, expectedRevision?: number },
  ): T {
    const scope: TransactionScope = {
      store: this.store,
      emit: (input) => {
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
      },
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
        if (!ev.aggregateId || !ev.aggregateId.trim()) {
          throw new Error(`Staged DomainEvent "${ev.type}" requires a non-empty aggregateId.`)
        }
        this.store.stageDomainEvent({
          eventId: newId(),
          type: ev.type,
          occurredAt: new Date().toISOString(),
          revision: this.store.revision(),
          aggregateId: ev.aggregateId,
          ...(ev.projectId ? { projectId: ev.projectId } : {}),
          payload: ev.payload,
        })
      }
      this.store.commitEffectsInTx(effects)
      return { changed: true, result: { ok: true } }
    })
  }

  publishNow<TType extends string, TPayload>(input: StagedDomainEventInput<TType, TPayload>): void {
    this.bus.publishDomainEvent({
      eventId: newId(),
      type: input.type,
      occurredAt: new Date().toISOString(),
      revision: this.store.revision(),
      aggregateId: input.aggregateId,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      payload: input.payload,
    })
  }

  /**
   * Replays committed-but-undispatched `domain_event_outbox` records on startup (Schema v5).
   * Strictly preserves crash-pause invariants: read-only subscribers settle projections without re-dispatching writes.
   */
  replayPendingOutbox(limit = 200): { replayed: number, failed: number } {
    const pending = this.store.listPendingOutboxEvents(limit)
    let replayed = 0
    let failed = 0
    for (const ev of pending) {
      try {
        this.bus.publishDomainEvent(ev)
        this.store.markOutboxDispatched([ev.eventId])
        replayed += 1
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        try { this.store.markOutboxError(ev.eventId, msg) } catch { /* best-effort diagnostic */ }
        failed += 1
      }
    }
    if (replayed > 0) {
      try { this.store.pruneDispatchedOutbox(2000) } catch { /* best-effort retention */ }
    }
    return { replayed, failed }
  }

  close(): void {
    this.detachStoreHook()
  }
}
