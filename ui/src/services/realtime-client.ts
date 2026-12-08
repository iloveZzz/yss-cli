import {
  isV2RealtimeTopic,
  parseRealtimeTopic,
  REALTIME_CAPABILITY_V2,
  type RealtimeServerFrame,
} from '@yss/protocol/realtime'

export interface RealtimeTopicEvent {
  readonly topic: string
  readonly type: 'resync' | 'update' | 'event' | 'error'
  readonly revision?: number
  readonly sequence?: number
  readonly aggregateId?: string
  readonly code?: string
  readonly message?: string
  readonly event?: unknown
  readonly runtimeHealth?: unknown
}

export type RealtimeTopicListener = (event: RealtimeTopicEvent) => void

export interface QueryInvalidator {
  invalidateQueries(filter: { key: readonly unknown[] }): unknown
}

export interface WebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: string, listener: (event: unknown) => void): void
  removeEventListener?(type: string, listener: (event: unknown) => void): void
}

export interface RealtimeClientDeps {
  readonly getToken: () => string
  readonly getWsUrl: () => string
  readonly fetchCapabilities: () => Promise<readonly string[]>
  readonly createSocket?: (url: string) => WebSocketLike
  readonly fallbackPollChanges?: (onSignal: (revision: number) => void, signal: AbortSignal) => void
  readonly reconnectBaseDelayMs?: number
}

const WS_OPEN = 1

export function queryKeysForRealtimeTopic(topic: string): ReadonlyArray<readonly unknown[]> {
  const parsed = parseRealtimeTopic(topic)
  if (!parsed) return []
  switch (parsed.kind) {
    case 'directory':
      return [['workbench', 'catalog'], ['projects'], ['specs']]
    case 'queue':
      return [['queue'], ['jobs']]
    case 'delivery':
      return [['delivery', parsed.deliveryId], ['delivery', parsed.deliveryId, 'mandates']]
    case 'job':
      return [['job', parsed.jobId], ['jobs']]
    case 'spec':
      return [
        ['spec', parsed.specId],
        ['spec', parsed.specId, 'progress-pilot'],
        ['spec', parsed.specId, 'team'],
      ]
    case 'project':
      return [['project', parsed.projectId], ['external-links', parsed.projectId]]
    case 'bots:overview':
      return [['bots', 'overview'], ['bots', 'catalog']]
    case 'bots:setup':
      return [['bots', 'setup']]
    case 'team':
      return [['team'], ['specs']]
  }
}

export interface RealtimeTopicClient {
  readonly mode: () => 'pending' | 'v2' | 'v1-fallback'
  readonly activeTopics: () => readonly string[]
  readonly sentSubscriptions: () => readonly string[]
  setQueryCache(cache: QueryInvalidator | null): void
  connect(): Promise<void>
  subscribe(topic: string, listener: RealtimeTopicListener): () => void
  close(): void
}

/**
 * Global singleton WebSocket topic client (`WS /api/changes/ws`, FR-08 / AC-08):
 * - First frame sends raw session token string (never `Bearer ` prefix).
 * - Negotiates `realtime-topics-v2` via `/api/node-session` capabilities.
 * - Gracefully degrades on `realtime-topics-v1` legacy servers: never sends `v2` topics
 *   (avoiding `INVALID_INPUT` rejection), driving v2 listeners via `directory` / `/api/changes`.
 * - Drives `@pinia/colada` `invalidateQueries` on `update` & `resync` without touching Pinia Draft Store.
 */
export function createRealtimeTopicClient(deps: RealtimeClientDeps): RealtimeTopicClient {
  const listeners = new Map<string, Set<RealtimeTopicListener>>()
  const subscribedOnWire = new Set<string>()
  const sentHistory: string[] = []
  let queryCache: QueryInvalidator | null = null
  let socket: WebSocketLike | null = null
  let authenticated = false
  let negotiatedMode: 'pending' | 'v2' | 'v1-fallback' = 'pending'
  let connecting: Promise<void> | null = null
  let closed = false
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempt = 0
  let fallbackAbort: AbortController | null = null

  const invalidateTopic = (topic: string) => {
    if (!queryCache) return
    for (const key of queryKeysForRealtimeTopic(topic)) {
      try {
        queryCache.invalidateQueries({ key })
      } catch {
        // Ignore cache invalidation errors during teardown
      }
    }
  }

  const dispatchToTopic = (topic: string, event: RealtimeTopicEvent) => {
    if (event.type === 'update' || event.type === 'resync') {
      invalidateTopic(topic)
    }
    const set = listeners.get(topic)
    if (!set) return
    for (const fn of [...set]) {
      try {
        fn(event)
      } catch {
        // Isolate individual listener errors
      }
    }
  }

  const dispatchV2FallbackWakeup = (revision?: number, sequence?: number) => {
    for (const topic of listeners.keys()) {
      if (!isV2RealtimeTopic(topic)) continue
      dispatchToTopic(topic, {
        topic,
        type: 'update',
        revision,
        sequence,
      })
    }
  }

  const shouldSendTopicOnWire = (topic: string): boolean => {
    if (!parseRealtimeTopic(topic)) return false
    if (isV2RealtimeTopic(topic) && negotiatedMode !== 'v2') return false
    return true
  }

  const sendSubscribe = (topic: string) => {
    if (!socket || socket.readyState !== WS_OPEN || !authenticated) return
    if (!shouldSendTopicOnWire(topic)) return
    if (subscribedOnWire.has(topic)) return
    subscribedOnWire.add(topic)
    sentHistory.push(topic)
    socket.send(JSON.stringify({ op: 'subscribe', topic }))
  }

  const sendUnsubscribe = (topic: string) => {
    if (!subscribedOnWire.has(topic)) return
    subscribedOnWire.delete(topic)
    if (!socket || socket.readyState !== WS_OPEN || !authenticated) return
    socket.send(JSON.stringify({ op: 'unsubscribe', topic }))
  }

  const syncWireSubscriptions = () => {
    if (!socket || socket.readyState !== WS_OPEN || !authenticated) return
    // Always ensure `directory` is subscribed in v1-fallback mode if any v2 topic is active
    const hasV2Active = [...listeners.keys()].some(isV2RealtimeTopic)
    if (negotiatedMode === 'v1-fallback' && hasV2Active && !subscribedOnWire.has('directory')) {
      sendSubscribe('directory')
    }
    for (const topic of listeners.keys()) {
      sendSubscribe(topic)
    }
  }

  const startV1ChangesFallbackIfNeeded = () => {
    if (negotiatedMode !== 'v1-fallback' || !deps.fallbackPollChanges || fallbackAbort) return
    fallbackAbort = new AbortController()
    deps.fallbackPollChanges((revision) => {
      dispatchV2FallbackWakeup(revision)
    }, fallbackAbort.signal)
  }

  const stopV1ChangesFallback = () => {
    if (fallbackAbort) {
      fallbackAbort.abort()
      fallbackAbort = null
    }
  }

  const scheduleReconnect = () => {
    if (closed || reconnectTimer || listeners.size === 0) return
    const base = deps.reconnectBaseDelayMs ?? 1200
    const delay = Math.min(15_000, base * Math.pow(1.6, Math.min(reconnectAttempt, 6)))
    reconnectAttempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (!closed && listeners.size > 0) {
        void connect()
      }
    }, delay)
  }

  const openSocket = () => {
    if (closed) return
    const token = deps.getToken()
    if (!token) return
    const factory = deps.createSocket ?? ((url: string) => new WebSocket(url) as unknown as WebSocketLike)
    const ws = factory(deps.getWsUrl())
    socket = ws
    authenticated = false
    subscribedOnWire.clear()

    ws.addEventListener('open', () => {
      if (socket !== ws || closed) return
      reconnectAttempt = 0
      // Raw token string first frame (NO `Bearer ` prefix per hub.ts:371)
      ws.send(token)
      authenticated = true
      syncWireSubscriptions()
    })

    ws.addEventListener('message', (rawEv: unknown) => {
      if (socket !== ws || closed) return
      const data = typeof rawEv === 'object' && rawEv !== null && 'data' in rawEv
        ? String((rawEv as { data: unknown }).data)
        : String(rawEv)
      let frame: RealtimeServerFrame | Record<string, unknown>
      try {
        frame = JSON.parse(data) as RealtimeServerFrame | Record<string, unknown>
      } catch {
        return
      }
      if (!frame || typeof frame !== 'object' || !('type' in frame)) {
        // Legacy `/api/changes/ws` sourceState frame on initial connect
        const rev = typeof (frame as Record<string, unknown>)?.revision === 'number'
          ? (frame as Record<string, unknown>).revision as number
          : undefined
        if (negotiatedMode === 'v1-fallback') {
          dispatchV2FallbackWakeup(rev)
        }
        return
      }
      const typed = frame as RealtimeServerFrame
      if (typed.type === 'resync') {
        dispatchToTopic(typed.topic, {
          topic: typed.topic,
          type: 'resync',
          revision: typed.revision,
          sequence: typed.sequence,
        })
        if (negotiatedMode === 'v1-fallback' && typed.topic === 'directory') {
          dispatchV2FallbackWakeup(typed.revision, typed.sequence)
        }
      } else if (typed.type === 'update') {
        dispatchToTopic(typed.topic, {
          topic: typed.topic,
          type: 'update',
          revision: typed.revision,
          sequence: typed.sequence,
          aggregateId: typed.aggregateId,
          runtimeHealth: typed.runtimeHealth,
        })
        if (negotiatedMode === 'v1-fallback' && typed.topic === 'directory') {
          dispatchV2FallbackWakeup(typed.revision, typed.sequence)
        }
      } else if (typed.type === 'event') {
        dispatchToTopic(typed.topic, {
          topic: typed.topic,
          type: 'event',
          event: typed.event,
        })
      } else if (typed.type === 'error' && typed.topic) {
        subscribedOnWire.delete(typed.topic)
        dispatchToTopic(typed.topic, {
          topic: typed.topic,
          type: 'error',
          code: typed.code,
          message: typed.message,
        })
      }
    })

    ws.addEventListener('close', () => {
      if (socket !== ws) return
      socket = null
      authenticated = false
      subscribedOnWire.clear()
      scheduleReconnect()
    })

    ws.addEventListener('error', () => {
      // Close event handles cleanup & reconnect
    })
  }

  const connect = async (): Promise<void> => {
    if (closed) return
    if (socket && socket.readyState === WS_OPEN) {
      syncWireSubscriptions()
      return
    }
    if (connecting) return connecting
    connecting = (async () => {
      try {
        if (!deps.getToken()) return
        if (negotiatedMode === 'pending') {
          const caps = await deps.fetchCapabilities().catch(() => [] as string[])
          negotiatedMode = caps.includes(REALTIME_CAPABILITY_V2) ? 'v2' : 'v1-fallback'
        }
        startV1ChangesFallbackIfNeeded()
        openSocket()
      } finally {
        connecting = null
      }
    })()
    return connecting
  }

  const subscribe = (topic: string, listener: RealtimeTopicListener): (() => void) => {
    let set = listeners.get(topic)
    if (!set) {
      set = new Set()
      listeners.set(topic, set)
    }
    set.add(listener)

    if (!closed) {
      if (socket && socket.readyState === WS_OPEN && authenticated) {
        syncWireSubscriptions()
      } else {
        void connect()
      }
    }

    return () => {
      const current = listeners.get(topic)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) {
        listeners.delete(topic)
        if (topic !== 'directory' || negotiatedMode === 'v2' || ![...listeners.keys()].some(isV2RealtimeTopic)) {
          sendUnsubscribe(topic)
        }
      }
    }
  }

  const close = () => {
    closed = true
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    stopV1ChangesFallback()
    listeners.clear()
    subscribedOnWire.clear()
    if (socket) {
      try {
        socket.close(1000, 'Client closed')
      } catch {
        // Ignore
      }
      socket = null
    }
    authenticated = false
  }

  return {
    mode: () => negotiatedMode,
    activeTopics: () => [...listeners.keys()],
    sentSubscriptions: () => [...sentHistory],
    setQueryCache(cache) {
      queryCache = cache
    },
    connect,
    subscribe,
    close,
  }
}

let singletonClient: RealtimeTopicClient | null = null

export function getRealtimeClient(): RealtimeTopicClient {
  if (!singletonClient) {
    singletonClient = createRealtimeTopicClient({
      getToken: () => {
        try {
          return sessionStorage.getItem('workbench.token') ?? sessionStorage.getItem('workbench.dsh-view') ?? ''
        } catch {
          return ''
        }
      },
      getWsUrl: () => {
        const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
        return `${protocol}//${location.host}/api/changes/ws`
      },
      fetchCapabilities: async () => {
        const token = sessionStorage.getItem('workbench.token') ?? sessionStorage.getItem('workbench.dsh-view') ?? ''
        if (!token) return []
        const res = await fetch('/api/node-session', {
          headers: { Authorization: `Bearer ${token}` },
          credentials: 'same-origin',
        })
        if (!res.ok) return []
        const json = await res.json() as { capabilities?: unknown }
        return Array.isArray(json.capabilities)
          ? json.capabilities.filter((c): c is string => typeof c === 'string')
          : []
      },
      fallbackPollChanges: (onSignal, signal) => {
        let lastRevision: number | undefined
        let delay = 500
        const streamLoop = async () => {
          while (!signal.aborted) {
            const token = sessionStorage.getItem('workbench.token') ?? sessionStorage.getItem('workbench.dsh-view') ?? ''
            if (!token) break
            try {
              const res = await fetch('/api/changes', {
                headers: { Authorization: `Bearer ${token}` },
                credentials: 'same-origin',
                signal,
              })
              if (!res.ok || !res.body) throw new Error(`changes ${res.status}`)
              delay = 500
              const reader = res.body.getReader()
              const decoder = new TextDecoder()
              let pending = ''
              while (!signal.aborted) {
                const { done, value } = await reader.read()
                if (done) break
                pending += decoder.decode(value, { stream: true })
                const lines = pending.split('\n')
                pending = lines.pop() ?? ''
                for (const line of lines) {
                  const trimmed = line.trim()
                  if (!trimmed) continue
                  try {
                    const state = JSON.parse(trimmed) as { revision?: unknown }
                    const rev = typeof state.revision === 'number' ? state.revision : undefined
                    if (rev !== undefined && rev !== lastRevision) {
                      const shouldNotify = lastRevision !== undefined
                      lastRevision = rev
                      if (shouldNotify) onSignal(rev)
                    }
                  } catch {
                    // Ignore malformed NDJSON chunk
                  }
                }
              }
            } catch {
              if (signal.aborted) return
            }
            if (!signal.aborted) {
              await new Promise<void>((resolve) => {
                const t = setTimeout(resolve, delay)
                signal.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
              })
              delay = Math.min(delay * 2, 5000)
            }
          }
        }
        void streamLoop()
      },
    })
  }
  return singletonClient
}
