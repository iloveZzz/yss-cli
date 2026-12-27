import { once } from 'node:events'
import type { IncomingMessage, Server as HttpServer } from 'node:http'
import type { Duplex } from 'node:stream'
import type { Express, Response } from 'express'
import { WebSocketServer, type WebSocket } from 'ws'
import { terminalJobStatus } from '../../kernel/storage/history.js'
import { jobCursor } from '../../kernel/storage/local-activities.js'
import { opaqueId, WorkbenchError } from '../../protocol.js'
import {
  parseRealtimeTopic,
  wsTopicCommandSchema,
  type ParsedRealtimeTopic,
} from '../../protocol/realtime.js'
import type { DomainEvent } from '../../runtime/event-bus.js'
import type { ServerContext, SessionView } from '../http/context.js'

export interface RealtimeHubOptions {
  readonly maxChangesStreams?: number
  readonly maxJobStreams?: number
  readonly maxSockets?: number
  readonly maxTopicsPerSocket?: number
  readonly maxGlobalTopics?: number
  readonly wsHighWaterBytes?: number
  readonly httpDrainTimeoutMs?: number
  /** Short coalescing window (50-100ms) for `/api/changes` and WS state-revision updates (FR-08). */
  readonly coalesceWindowMs?: number
}

const DEFAULT_MAX_CHANGES_STREAMS = 32
const DEFAULT_MAX_JOB_STREAMS = 64
const DEFAULT_MAX_SOCKETS = 32
const DEFAULT_MAX_TOPICS_PER_SOCKET = 32
const DEFAULT_MAX_GLOBAL_TOPICS = 512
const DEFAULT_WS_HIGH_WATER_BYTES = 64 * 1024
const DEFAULT_HTTP_DRAIN_TIMEOUT_MS = 1_500
const DEFAULT_COALESCE_WINDOW_MS = 60

/**
 * Dual-track realtime push hub (`realtime-topics-v1` & `realtime-topics-v2`, FR-08):
 * - Preserves `/api/changes`, `/api/changes/ws` (raw token first-frame auth), and `/api/jobs/:id/events`.
 * - Adds 50-100ms coalescing to `/api/changes` and state-revision WS topics to fold burst writes.
 * - Supports all 9 explicit WS topics with strict 4-tier per-topic authorization and zero path leakage.
 * - Enforces per-connection high-water backpressure across both WebSocket and HTTP streams.
 */
export class RealtimeHub {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 4096 })
  private readonly changeStreams = new Set<Response>()
  private readonly jobStreams = new Set<Response>()
  private readonly sockets = new Set<WebSocket>()
  private readonly maxChangesStreams: number
  private readonly maxJobStreams: number
  private readonly maxSockets: number
  private readonly maxTopicsPerSocket: number
  private readonly maxGlobalTopics: number
  private readonly wsHighWaterBytes: number
  private readonly httpDrainTimeoutMs: number
  private readonly coalesceWindowMs: number
  private totalTopicSubscriptions = 0

  constructor(private readonly ctx: ServerContext, options: RealtimeHubOptions = {}) {
    this.maxChangesStreams = options.maxChangesStreams ?? DEFAULT_MAX_CHANGES_STREAMS
    this.maxJobStreams = options.maxJobStreams ?? DEFAULT_MAX_JOB_STREAMS
    this.maxSockets = options.maxSockets ?? DEFAULT_MAX_SOCKETS
    this.maxTopicsPerSocket = options.maxTopicsPerSocket ?? DEFAULT_MAX_TOPICS_PER_SOCKET
    this.maxGlobalTopics = options.maxGlobalTopics ?? DEFAULT_MAX_GLOBAL_TOPICS
    this.wsHighWaterBytes = options.wsHighWaterBytes ?? DEFAULT_WS_HIGH_WATER_BYTES
    this.httpDrainTimeoutMs = options.httpDrainTimeoutMs ?? DEFAULT_HTTP_DRAIN_TIMEOUT_MS
    this.coalesceWindowMs = Math.max(0, options.coalesceWindowMs ?? DEFAULT_COALESCE_WINDOW_MS)
  }

  mountHttpRoutes(app: Express): void {
    app.get('/api/jobs/:id/events', (request, response, next) => {
      if (this.jobStreams.size >= this.maxJobStreams) {
        throw new WorkbenchError('UNAVAILABLE', '工作台任务订阅已满，请稍后重试。', 503)
      }
      const id = opaqueId.parse(request.params.id)
      this.ctx.jobLedger.readJob(id, true)
      const { after = 0 } = jobCursor.parse(request.query)
      const cancel = new AbortController()
      this.jobStreams.add(response)
      const endStream = () => {
        this.jobStreams.delete(response)
        cancel.abort()
      }
      response.once('close', endStream)
      response.type('application/x-ndjson')
      response.flushHeaders()
      void (async () => {
        let cursor = after
        try {
          while (!cancel.signal.aborted && !this.ctx.isClosing() && this.ctx.activeStream(request.get('authorization'), true)) {
            const page = this.ctx.jobLedger.jobEvents(id, cursor)
            for (const event of page.items) {
              const ok = await this.writeHttpChunk(response, JSON.stringify(event) + '\n', cancel.signal)
              if (!ok) {
                response.destroy()
                return
              }
            }
            cursor = page.nextAfter
            if (page.hasMore) continue
            const current = this.ctx.jobLedger.readJob(id, true)
            if (terminalJobStatus(String(current.status ?? ''))) break
            await this.waitForJobWakeup(id, cancel.signal)
          }
          if (!cancel.signal.aborted && !response.writableEnded) response.end()
        } finally {
          this.jobStreams.delete(response)
        }
      })().catch((cause) => {
        this.jobStreams.delete(response)
        if (!cancel.signal.aborted) next(cause)
      })
    })

    app.get('/api/changes', (request, response) => {
      if (this.changeStreams.size >= this.maxChangesStreams) {
        throw new WorkbenchError('UNAVAILABLE', '工作台订阅已满，请稍后重试。', 503)
      }
      response.type('application/x-ndjson')
      this.changeStreams.add(response)
      let coalesceTimer: NodeJS.Timeout | null = null
      const verify = () => {
        const valid = this.ctx.activeStream(request.get('authorization'))
        if (!valid) response.end()
        return valid
      }
      const writeNow = () => {
        if (response.writableEnded || response.destroyed) return
        // The coalescing timer runs outside Express's error boundary.
        try {
          if (!verify()) return
          if (!response.write(JSON.stringify(this.ctx.sourceState(request.get('authorization'))) + '\n')) {
            response.destroy()
          }
        } catch {
          if (!response.headersSent) return response.status(503).end()
          response.destroy()
        }
      }
      const scheduleWrite = () => {
        if (this.coalesceWindowMs <= 0) {
          writeNow()
          return
        }
        if (coalesceTimer) return
        coalesceTimer = setTimeout(() => {
          coalesceTimer = null
          writeNow()
        }, this.coalesceWindowMs)
        coalesceTimer.unref()
      }
      const offChange = this.ctx.bus.onAny(() => scheduleWrite())
      const offVerify = this.ctx.bus.onVerify(() => { verify() })
      response.once('close', () => {
        if (coalesceTimer) {
          clearTimeout(coalesceTimer)
          coalesceTimer = null
        }
        offChange()
        offVerify()
        this.changeStreams.delete(response)
      })
      writeNow()
    })
  }

  attachUpgrade(server: HttpServer): void {
    server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      socket.on('error', () => socket.destroy())
      const session = this.ctx.getSession()
      if (
        !session ||
        this.ctx.isClosing() ||
        request.url !== '/api/changes/ws' ||
        request.headers.host !== new URL(session.origin).host ||
        request.headers.origin !== session.origin ||
        this.sockets.size >= this.maxSockets
      ) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        return
      }
      this.wss.handleUpgrade(request, socket, head, (ws) => {
        this.handleSocket(ws)
      })
    })
  }

  close(): void {
    for (const response of this.changeStreams) response.end()
    for (const response of this.jobStreams) response.end()
    this.changeStreams.clear()
    this.jobStreams.clear()
    for (const socket of this.sockets) socket.terminate()
    this.sockets.clear()
    this.totalTopicSubscriptions = 0
    this.wss.close()
  }

  private async writeHttpChunk(response: Response, payload: string, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || response.writableEnded || response.destroyed) return false
    if (response.write(payload)) return true
    const drainTimeout = AbortSignal.timeout(this.httpDrainTimeoutMs)
    const combined = AbortSignal.any([signal, drainTimeout])
    try {
      await once(response, 'drain', { signal: combined })
      return !signal.aborted && !response.writableEnded && !response.destroyed
    } catch {
      return false
    }
  }

  private waitForJobWakeup(jobId: string, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolveWait) => {
      const done = () => {
        offJob()
        offVerify()
        signal.removeEventListener('abort', done)
        resolveWait()
      }
      const offJob = this.ctx.bus.onJob(jobId, done)
      const offVerify = this.ctx.bus.onVerify(done)
      signal.addEventListener('abort', done, { once: true })
    })
  }

  private authorizeTopic(
    parsed: ParsedRealtimeTopic,
    currentView: SessionView,
  ): { ok: true } | { ok: false, code: string, message: string } {
    if (currentView.kind === 'dsh' && currentView.readOnly) {
      if (parsed.kind === 'directory') return { ok: true }
      if (parsed.kind === 'spec') {
        if (!currentView.specId || currentView.specId === parsed.specId) return { ok: true }
        return { ok: false, code: 'FORBIDDEN', message: '该只读 DSH 会话无权订阅白名单之外的 Spec 主题。' }
      }
      if (parsed.kind === 'project') {
        if (!currentView.specId) return { ok: true }
        try {
          const spec = this.ctx.workbench.spec(currentView.specId)
          if (String(spec.projectId) === parsed.projectId) return { ok: true }
        } catch {
          // Whitelisted spec missing -> deny
        }
        return { ok: false, code: 'FORBIDDEN', message: '该只读 DSH 会话无权订阅非关联工程主题。' }
      }
      return { ok: false, code: 'FORBIDDEN', message: '这个 DSH 候选会话仅供查阅，无权订阅该主题。' }
    }
    if (parsed.kind === 'job') {
      try {
        const job = this.ctx.jobLedger.readJob(parsed.jobId, true)
        this.ctx.delivery.checkJobVisibility(job)
        return { ok: true }
      } catch (cause) {
        const message = cause instanceof WorkbenchError ? cause.message : '无法订阅该作业主题。'
        const code = cause instanceof WorkbenchError ? cause.code : 'FORBIDDEN'
        return { ok: false, code, message }
      }
    }
    return { ok: true }
  }

  private matchesTopicEvent(parsed: ParsedRealtimeTopic, event: DomainEvent): boolean {
    switch (parsed.kind) {
      case 'directory':
        return event.kind === 'directory' || event.kind === 'preference'
      case 'queue':
        return event.kind === 'queue'
      case 'delivery':
        return (
          (event.kind === 'delivery' || event.kind === 'mandate' || event.kind === 'triage') &&
          (!event.deliveryId || event.deliveryId === parsed.deliveryId)
        )
      case 'spec':
        return (
          event.specId === parsed.specId ||
          event.aggregateId === parsed.specId ||
          (event.kind === 'directory' && event.aggregateId === 'projection')
        )
      case 'project':
        return (
          event.projectId === parsed.projectId ||
          event.aggregateId === parsed.projectId ||
          (event.kind === 'directory' && event.aggregateId === 'projection')
        )
      case 'bots:overview':
        return (
          (event.kind === 'job' && event.recordKind !== 'jobEvent') ||
          event.kind === 'delivery' ||
          event.kind === 'mandate' ||
          event.kind === 'queue' ||
          event.kind === 'triage' ||
          event.kind === 'directory'
        )
      case 'bots:setup':
        return (
          event.kind === 'directory' &&
          (Boolean(event.setupId) || event.aggregateId === 'main' || event.aggregateId === 'projection')
        )
      case 'team':
        return (
          event.kind === 'triage' ||
          event.kind === 'delivery' ||
          (event.kind === 'directory' && (Boolean(event.specId) || event.aggregateId === 'projection'))
        )
      default:
        return false
    }
  }

  private handleSocket(ws: WebSocket): void {
    this.sockets.add(ws)
    const authTimer = setTimeout(() => ws.close(1008, 'Authentication required'), 3000)
    const topicDisposers = new Map<string, () => void>()
    let offAnyChange: (() => void) | undefined
    let offVerify: (() => void) | undefined
    let authenticated = false
    let credential = ''
    let view: SessionView | undefined

    const cleanupTopics = () => {
      for (const dispose of topicDisposers.values()) {
        dispose()
        this.totalTopicSubscriptions = Math.max(0, this.totalTopicSubscriptions - 1)
      }
      topicDisposers.clear()
    }

    const sendSafe = (payload: unknown): boolean => {
      if (ws.readyState !== ws.OPEN) return false
      if (ws.bufferedAmount > this.wsHighWaterBytes) {
        ws.close(1008, 'Subscriber lag')
        return false
      }
      ws.send(JSON.stringify(payload))
      if (ws.bufferedAmount > this.wsHighWaterBytes) {
        ws.close(1008, 'Subscriber lag')
        return false
      }
      return true
    }

    ws.on('error', () => ws.terminate())
    ws.once('close', () => {
      clearTimeout(authTimer)
      this.sockets.delete(ws)
      offAnyChange?.()
      offVerify?.()
      cleanupTopics()
    })

    const subscribeTopic = (rawTopic: string, after?: number) => {
      if (!view) return
      const parsed = parseRealtimeTopic(rawTopic)
      if (!parsed) {
        sendSafe({ type: 'error', topic: rawTopic, code: 'INVALID_INPUT', message: '不支持的实时主题格式。' })
        return
      }
      const auth = this.authorizeTopic(parsed, view)
      if (!auth.ok) {
        sendSafe({ type: 'error', topic: rawTopic, code: auth.code, message: auth.message })
        return
      }
      if (topicDisposers.has(rawTopic)) {
        topicDisposers.get(rawTopic)?.()
        topicDisposers.delete(rawTopic)
        this.totalTopicSubscriptions = Math.max(0, this.totalTopicSubscriptions - 1)
      }
      if (topicDisposers.size >= this.maxTopicsPerSocket || this.totalTopicSubscriptions >= this.maxGlobalTopics) {
        sendSafe({ type: 'error', topic: rawTopic, code: 'UNAVAILABLE', message: '实时主题订阅数量已达上限。' })
        return
      }

      if (parsed.kind === 'job') {
        let cursor = after ?? 0
        const flushJob = () => {
          if (!this.ctx.activeStream(credential)) {
            ws.close(1008, 'Invalid session')
            return
          }
          let hasMore = true
          while (hasMore) {
            const page = this.ctx.jobLedger.jobEvents(parsed.jobId, cursor)
            for (const event of page.items) {
              if (!sendSafe({ type: 'event', topic: rawTopic, event })) return
            }
            cursor = page.nextAfter
            hasMore = page.hasMore
          }
        }
        const dispose = this.ctx.bus.onJob(parsed.jobId, flushJob)
        topicDisposers.set(rawTopic, dispose)
        this.totalTopicSubscriptions += 1
        sendSafe({ type: 'subscribed', topic: rawTopic, mode: 'event-log' })
        flushJob()
        return
      }

      // State-revision notification topics (v1 + v2): folded via coalescing window, zero sensitive path leakage.
      let coalesceTimer: NodeJS.Timeout | null = null
      let lastAggregateId: string | undefined
      const flushUpdate = () => {
        coalesceTimer = null
        if (!this.ctx.activeStream(credential)) {
          ws.close(1008, 'Invalid session')
          return
        }
        const safeAggregateId =
          parsed.kind === 'spec' ? parsed.specId
            : parsed.kind === 'project' ? parsed.projectId
              : parsed.kind === 'delivery' ? parsed.deliveryId
                : lastAggregateId
        const isDshReadOnly = view?.kind === 'dsh' && view.readOnly
        sendSafe({
          type: 'update',
          topic: rawTopic,
          revision: this.ctx.jobLedger.revision(),
          sequence: this.ctx.bus.sequence,
          ...(safeAggregateId ? { aggregateId: safeAggregateId } : {}),
          ...(!isDshReadOnly ? { runtimeHealth: this.ctx.health.snapshot() } : {}),
        })
        lastAggregateId = undefined
      }
      const scheduleUpdate = (event: DomainEvent) => {
        if (!this.matchesTopicEvent(parsed, event)) return
        if (event.aggregateId) lastAggregateId = event.aggregateId
        if (this.coalesceWindowMs <= 0) {
          flushUpdate()
          return
        }
        if (coalesceTimer) return
        coalesceTimer = setTimeout(flushUpdate, this.coalesceWindowMs)
        coalesceTimer.unref()
      }

      const offBus = parsed.kind === 'delivery'
        ? this.ctx.bus.onDelivery(parsed.deliveryId, scheduleUpdate)
        : this.ctx.bus.onAny(scheduleUpdate)

      const dispose = () => {
        if (coalesceTimer) {
          clearTimeout(coalesceTimer)
          coalesceTimer = null
        }
        offBus()
      }

      topicDisposers.set(rawTopic, dispose)
      this.totalTopicSubscriptions += 1
      sendSafe({
        type: 'resync',
        topic: rawTopic,
        mode: 'state-revision',
        revision: this.ctx.jobLedger.revision(),
        sequence: this.ctx.bus.sequence,
      })
    }

    ws.on('message', (frame, binary) => {
      if (binary) {
        ws.close(1008, 'Binary frames unsupported')
        return
      }
      const text = frame.toString('utf8')
      if (!authenticated) {
        clearTimeout(authTimer)
        credential = `Bearer ${text}`
        const active = this.ctx.activeStream(credential, false)
        const resolved = active ? this.ctx.sessionView(credential) : undefined
        if (!active || !resolved) {
          ws.close(1008, 'Invalid session')
          return
        }
        authenticated = true
        view = resolved
        const check = () => {
          const valid = this.ctx.activeStream(credential, false)
          if (!valid) {
            cleanupTopics()
            ws.close(1008, 'Invalid session')
          }
          return valid
        }
        const pushLegacy = () => {
          if (ws.readyState !== ws.OPEN) return
          try {
            if (!check() || topicDisposers.size > 0) return
            sendSafe(this.ctx.sourceState(credential))
          } catch {
            // A failed projection must not bring down every desktop session.
            ws.close(1011, 'Workbench state unavailable')
          }
        }
        offAnyChange = this.ctx.bus.onAny(pushLegacy)
        offVerify = this.ctx.bus.onVerify(() => { check() })
        pushLegacy()
        return
      }

      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(text)
      } catch {
        sendSafe({ type: 'error', code: 'INVALID_INPUT', message: '实时订阅消息必须是有效的 JSON。' })
        return
      }
      const command = wsTopicCommandSchema.safeParse(parsedJson)
      if (!command.success) {
        sendSafe({ type: 'error', code: 'INVALID_INPUT', message: '不支持的实时订阅指令。' })
        return
      }
      if (command.data.op === 'subscribe') {
        subscribeTopic(command.data.topic, command.data.after)
      } else {
        const existing = topicDisposers.get(command.data.topic)
        if (existing) {
          existing()
          topicDisposers.delete(command.data.topic)
          this.totalTopicSubscriptions = Math.max(0, this.totalTopicSubscriptions - 1)
        }
        sendSafe({ type: 'unsubscribed', topic: command.data.topic })
      }
    })
  }
}
