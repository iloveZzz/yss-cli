import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'

export type DomainEventKind =
  | 'directory'
  | 'job'
  | 'queue'
  | 'delivery'
  | 'mandate'
  | 'triage'
  | 'preference'
  | 'health'

export type DomainEventDeliveryMode = 'live' | 'replay'

export interface DomainEvent {
  readonly kind: DomainEventKind
  readonly sequence: number
  readonly recordKind?: string
  readonly aggregateId?: string
  readonly jobId?: string
  readonly deliveryId?: string
  readonly mandateId?: string
  readonly specId?: string
  readonly projectId?: string
  readonly conversationId?: string
  readonly setupId?: string
}

export interface DomainEventEnvelope<TType extends string = string, TPayload = unknown> {
  readonly eventId: string
  readonly type: TType
  readonly occurredAt: string
  readonly revision: number
  readonly aggregateId: string
  readonly projectId?: string
  readonly payload: TPayload
}

export interface DomainEventErrorDiagnostic {
  readonly level: 'error'
  readonly event: 'domain_event_subscriber_failed'
  readonly eventType: string
  readonly eventId: string
  readonly aggregateId: string
  readonly deliveryMode: DomainEventDeliveryMode
  readonly message: string
  readonly timestamp: string
}

export type DomainEventHandler<TPayload = unknown> = (
  envelope: DomainEventEnvelope<string, TPayload>,
  context: { readonly deliveryMode: DomainEventDeliveryMode },
) => void | Promise<void>

export interface DomainEventSubscriptionOptions<TPayload = unknown> {
  readonly subscriberId?: string
  /**
   * Whether this subscriber participates in `replayPendingOutbox()` on startup.
   * Defaults to true ONLY when the handler is safe/idempotent under crash-pause invariants;
   * set `allowReplay: false` or supply a dedicated read-only `replayHandler` if live mode dispatches writes.
   */
  readonly allowReplay?: boolean
  readonly replayHandler?: DomainEventHandler<TPayload>
}

export interface DomainEventDispatchResult {
  readonly ok: boolean
  readonly syncErrors: readonly Error[]
  readonly hasAsync: boolean
  readonly pendingAsync: Promise<readonly Error[]>
}

interface RegisteredDomainSubscriber {
  readonly id: string
  readonly handler: DomainEventHandler
  readonly allowReplay: boolean
  readonly replayHandler?: DomainEventHandler
}

/**
 * Topic-aware in-process domain event bus supporting:
 * 1) Precise RealtimeHub invalidation topics carrying `recordKind` & aggregate IDs
 * 2) Strongly-typed cross-context `DomainEventEnvelope` pub/sub with `live` / `replay` delivery modes
 *    and explicit sync + async error reporting for UnitOfWork outbox settlement (FR-03 / AC-03).
 */
export class DomainEventBus {
  private readonly emitter = new EventEmitter().setMaxListeners(0)
  private readonly domainSubscribers = new Map<string, Set<RegisteredDomainSubscriber>>()
  private readonly errorDiagnostics: DomainEventErrorDiagnostic[] = []
  private readonly onError?: (diag: DomainEventErrorDiagnostic) => void
  private seq = 0

  constructor(options?: { onSubscriberError?: (diag: DomainEventErrorDiagnostic) => void }) {
    this.onError = options?.onSubscriberError
  }

  get sequence(): number {
    return this.seq
  }

  recentSubscriberErrors(): readonly DomainEventErrorDiagnostic[] {
    return this.errorDiagnostics
  }

  emit(kind: DomainEventKind, detail?: Omit<DomainEvent, 'kind' | 'sequence'>): DomainEvent {
    this.seq += 1
    const event: DomainEvent = { kind, sequence: this.seq, ...detail }
    this.emitter.emit('any', event)
    this.emitter.emit(`kind:${kind}`, event)
    if (kind === 'job' && detail?.jobId) {
      this.emitter.emit(`job:${detail.jobId}`, event)
    }
    if (detail?.deliveryId) {
      this.emitter.emit(`delivery:${detail.deliveryId}`, event)
    }
    return event
  }

  subscribeDomainEvent<TPayload = unknown>(
    type: string,
    handler: DomainEventHandler<TPayload>,
    options: DomainEventSubscriptionOptions<TPayload> = {},
  ): () => void {
    let set = this.domainSubscribers.get(type)
    if (!set) {
      set = new Set()
      this.domainSubscribers.set(type, set)
    }
    const id = options.subscriberId ?? createHash('sha256').update(handler.toString()).digest('hex')
    if ([...set].some(s => s.id === id)) throw new Error('同一事件的处理方需要不同的 subscriberId')
    const entry: RegisteredDomainSubscriber = {
      id,
      handler: handler as DomainEventHandler,
      allowReplay: options.allowReplay ?? true,
      replayHandler: options.replayHandler as DomainEventHandler | undefined,
    }
    set.add(entry)
    return () => {
      set?.delete(entry)
      if (set && set.size === 0) this.domainSubscribers.delete(type)
    }
  }

  publishDomainEvent<TPayload = unknown>(
    envelope: DomainEventEnvelope<string, TPayload>,
    deliveryMode: DomainEventDeliveryMode = 'live',
    progress?: { required: Set<string>, done: Set<string>, skipped: Set<string>, persist: () => void },
  ): DomainEventDispatchResult {
    if (!envelope.aggregateId || !envelope.aggregateId.trim()) {
      throw new Error(`DomainEvent "${envelope.type}" must carry a non-empty aggregateId.`)
    }
    const handlers = this.domainSubscribers.get(envelope.type)
    if (!handlers || handlers.size === 0) {
      return { ok: false, syncErrors: [new Error('未登记可核实的事件处理方')], hasAsync: false, pendingAsync: Promise.resolve([]) }
    }
    const syncErrors: Error[] = []
    const asyncTasks: Array<Promise<Error | null>> = []

    const subscribers = [...handlers]
    if (progress) {
      for (const entry of subscribers) progress.required.add(entry.id)
      for (const id of progress.required) {
        if (!progress.done.has(id) && !progress.skipped.has(id) && !subscribers.some(s => s.id === id))
          syncErrors.push(new Error(`原事件处理方 ${id} 未登记，保留待核对`))
      }
    }
    for (const entry of subscribers) {
      if (progress?.done.has(entry.id) || progress?.skipped.has(entry.id)) continue
      const fn = deliveryMode === 'replay'
        ? (entry.replayHandler ?? (entry.allowReplay ? entry.handler : null))
        : entry.handler
      const acknowledge = () => {
        if (!progress) return
        const completed = fn ? progress.done : progress.skipped
        completed.add(entry.id)
        progress.persist()
      }
      try {
        if (!fn) { acknowledge(); continue }
        const res = fn(envelope, { deliveryMode })
        if (res && typeof (res as Promise<void>).then === 'function') {
          asyncTasks.push(
            (res as Promise<void>)
              .then(() => { acknowledge(); return null })
              .catch((err) => {
                const normalized = err instanceof Error ? err : new Error(String(err))
                this.recordSubscriberError(envelope, deliveryMode, normalized)
                return normalized
              }),
          )
        } else acknowledge()
      } catch (err) {
        const normalized = err instanceof Error ? err : new Error(String(err))
        syncErrors.push(normalized)
        this.recordSubscriberError(envelope, deliveryMode, normalized)
      }
    }

    const hasAsync = asyncTasks.length > 0
    const pendingAsync = hasAsync
      ? Promise.all(asyncTasks).then(list => list.filter((e): e is Error => e !== null))
      : Promise.resolve([] as readonly Error[])

    return {
      ok: syncErrors.length === 0,
      syncErrors,
      hasAsync,
      pendingAsync,
    }
  }

  publishDomainEvents(
    envelopes: readonly DomainEventEnvelope[],
    deliveryMode: DomainEventDeliveryMode = 'live',
  ): DomainEventDispatchResult[] {
    return envelopes.map(envelope => this.publishDomainEvent(envelope, deliveryMode))
  }

  emitVerify(): void {
    this.emitter.emit('verify')
  }

  onAny(listener: (event: DomainEvent) => void): () => void {
    this.emitter.on('any', listener)
    return () => { this.emitter.off('any', listener) }
  }

  onKind(kind: DomainEventKind, listener: (event: DomainEvent) => void): () => void {
    const channel = `kind:${kind}`
    this.emitter.on(channel, listener)
    return () => { this.emitter.off(channel, listener) }
  }

  onJob(jobId: string, listener: (event: DomainEvent) => void): () => void {
    const specific = `job:${jobId}`
    const wildcard = (event: DomainEvent) => {
      if (!event.jobId || event.jobId === jobId) listener(event)
    }
    this.emitter.on(specific, listener)
    this.emitter.on('kind:job', wildcard)
    return () => {
      this.emitter.off(specific, listener)
      this.emitter.off('kind:job', wildcard)
    }
  }

  onDelivery(deliveryId: string, listener: (event: DomainEvent) => void): () => void {
    const specific = `delivery:${deliveryId}`
    const wildcard = (event: DomainEvent) => {
      if (!event.deliveryId || event.deliveryId === deliveryId) listener(event)
    }
    this.emitter.on(specific, listener)
    this.emitter.on('kind:delivery', wildcard)
    this.emitter.on('kind:mandate', wildcard)
    this.emitter.on('kind:triage', wildcard)
    return () => {
      this.emitter.off(specific, listener)
      this.emitter.off('kind:delivery', wildcard)
      this.emitter.off('kind:mandate', wildcard)
      this.emitter.off('kind:triage', wildcard)
    }
  }

  onVerify(listener: () => void): () => void {
    this.emitter.on('verify', listener)
    return () => { this.emitter.off('verify', listener) }
  }

  removeAllListeners(): void {
    this.emitter.removeAllListeners()
    this.domainSubscribers.clear()
  }

  private recordSubscriberError(
    envelope: DomainEventEnvelope,
    deliveryMode: DomainEventDeliveryMode,
    err: Error,
  ): void {
    const diag: DomainEventErrorDiagnostic = {
      level: 'error',
      event: 'domain_event_subscriber_failed',
      eventType: envelope.type,
      eventId: envelope.eventId,
      aggregateId: envelope.aggregateId,
      deliveryMode,
      message: err.message,
      timestamp: new Date().toISOString(),
    }
    this.errorDiagnostics.push(diag)
    if (this.errorDiagnostics.length > 100) this.errorDiagnostics.shift()
    if (this.onError) {
      this.onError(diag)
    } else {
      console.error(JSON.stringify(diag))
    }
  }
}
