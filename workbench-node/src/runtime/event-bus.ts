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
  readonly jobId?: string
  readonly deliveryId?: string
  readonly mandateId?: string
}

/**
 * Topic-aware in-process domain event bus replacing the untyped global `changes` EventEmitter.
 * Isolates unrelated writes (such as UI preference updates) from waking job event streams,
 * while retaining a unified sequence counter for legacy `/api/changes` consumers.
 */
export class DomainEventBus {
  private readonly emitter = new EventEmitter().setMaxListeners(0)
  private seq = 0

  get sequence(): number {
    return this.seq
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
  }
}
