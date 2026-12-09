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

export interface DomainEvent {
  readonly kind: DomainEventKind
  readonly sequence: number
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
  readonly message: string
  readonly timestamp: string
}

export type DomainEventHandler<TPayload = unknown> = (
  envelope: DomainEventEnvelope<string, TPayload>,
) => void | Promise<void>

/**
 * Topic-aware in-process domain event bus supporting both:
 * 1) Precise RealtimeHub invalidation topics (`job`, `delivery`, `mandate`, `queue`, `triage`, `directory`, `preference`, `health`)
 * 2) Strongly-typed cross-context `DomainEventEnvelope` pub/sub with per-subscriber error isolation (FR-03 / AC-03).
 */
export class DomainEventBus {
  private readonly emitter = new EventEmitter().setMaxListeners(0)
  private readonly domainSubscribers = new Map<string, Set<DomainEventHandler>>()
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
  ): () => void {
    let set = this.domainSubscribers.get(type)
    if (!set) {
      set = new Set()
      this.domainSubscribers.set(type, set)
    }
    const wrapped = handler as DomainEventHandler
    set.add(wrapped)
    return () => {
      set?.delete(wrapped)
      if (set && set.size === 0) this.domainSubscribers.delete(type)
    }
  }

  publishDomainEvent<TPayload = unknown>(envelope: DomainEventEnvelope<string, TPayload>): void {
    if (!envelope.aggregateId || !envelope.aggregateId.trim()) {
      throw new Error(`DomainEvent "${envelope.type}" must carry a non-empty aggregateId.`)
    }
    const handlers = this.domainSubscribers.get(envelope.type)
    if (!handlers || handlers.size === 0) return
    for (const handler of [...handlers]) {
      try {
        const res = handler(envelope)
        if (res && typeof (res as Promise<void>).catch === 'function') {
          void (res as Promise<void>).catch((err) => this.recordSubscriberError(envelope, err))
        }
      } catch (err) {
        this.recordSubscriberError(envelope, err)
      }
    }
  }

  publishDomainEvents(envelopes: readonly DomainEventEnvelope[]): void {
    for (const envelope of envelopes) {
      this.publishDomainEvent(envelope)
    }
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

  private recordSubscriberError(envelope: DomainEventEnvelope, err: unknown): void {
    const diag: DomainEventErrorDiagnostic = {
      level: 'error',
      event: 'domain_event_subscriber_failed',
      eventType: envelope.type,
      eventId: envelope.eventId,
      aggregateId: envelope.aggregateId,
      message: err instanceof Error ? err.message : String(err),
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
