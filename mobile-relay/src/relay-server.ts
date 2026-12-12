import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { timingSafeEqual } from 'node:crypto'
import { WebSocketServer, type WebSocket } from 'ws'
import type { RelayWireFrame } from '@yss/mobile-e2ee'

export interface YssRelayOptions {
  readonly host?: string
  readonly port?: number
  /** Optional shared relay access token (protects self-hosted relay from public abuse without seeing E2EE plaintext). */
  readonly relayToken?: string
  readonly maxPayloadBytes?: number
  readonly maxFramesPerSecond?: number
  readonly heartbeatMs?: number
}

interface HostEntry {
  readonly hostId: string
  readonly ws: WebSocket
  lastSeenAt: string
}

interface MobileEntry {
  readonly hostId: string
  readonly deviceId: string
  readonly ws: WebSocket
}

const ALLOWED_OUTER_TYPES = new Set([
  'host_register',
  'mobile_bind',
  'pair_exchange',
  'pair_ack',
  'hello',
  'hello_ack',
  'hello_confirm',
  'handshake_ready',
  'handshake_error',
  'revoked',
  'cipher',
  'ping',
  'pong',
])

const OPAQUE_ID_RE = /^[A-Za-z0-9_.:-]{4,128}$/

function sameToken(expected: string | undefined, actual: string | undefined): boolean {
  if (!expected) return true
  if (!actual) return false
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(actual, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

function sendJson(ws: WebSocket, frame: RelayWireFrame): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(frame))
  }
}

/**
 * Self-hosted zero-knowledge E2EE blind-forwarding relay (MOB-01).
 *
 * Security invariants:
 * - Holds ZERO host or mobile private keys.
 * - Never parses or inspects inner business payloads (only forwards opaque `cipher` / `pair_exchange` / handshake envelopes).
 * - Enforces frame type whitelist, max payload cap, and per-socket rate limiting.
 */
export async function startYssRelayServer(options: YssRelayOptions = {}) {
  const bindHost = options.host ?? '127.0.0.1'
  const bindPort = options.port ?? 8787
  const maxPayloadBytes = options.maxPayloadBytes ?? 2 * 1024 * 1024 // 2 MiB (covers checkpoint PNG + diffs)
  const maxFramesPerSecond = options.maxFramesPerSecond ?? 120
  const heartbeatMs = options.heartbeatMs ?? 25_000

  const hosts = new Map<string, HostEntry>()
  const hostLastSeen = new Map<string, string>()
  // hostId -> deviceId -> active mobile sockets
  const mobilesByHost = new Map<string, Map<string, Set<MobileEntry>>>()

  const server: HttpServer = createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(
        JSON.stringify({
          ok: true,
          zeroKnowledge: true,
          onlineHosts: hosts.size,
          time: new Date().toISOString(),
        }),
      )
      return
    }
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'not_found' }))
  })

  const wss = new WebSocketServer({ noServer: true, maxPayload: maxPayloadBytes })

  const addMobile = (entry: MobileEntry) => {
    let byDev = mobilesByHost.get(entry.hostId)
    if (!byDev) {
      byDev = new Map()
      mobilesByHost.set(entry.hostId, byDev)
    }
    let set = byDev.get(entry.deviceId)
    if (!set) {
      set = new Set()
      byDev.set(entry.deviceId, set)
    }
    set.add(entry)
  }

  const removeMobile = (entry: MobileEntry) => {
    const byDev = mobilesByHost.get(entry.hostId)
    const set = byDev?.get(entry.deviceId)
    set?.delete(entry)
    if (set && set.size === 0) byDev?.delete(entry.deviceId)
    if (byDev && byDev.size === 0) mobilesByHost.delete(entry.hostId)
  }

  const notifyMobilesHostStatus = (hostId: string, online: boolean) => {
    const byDev = mobilesByHost.get(hostId)
    if (!byDev) return
    const frame: RelayWireFrame = {
      type: 'host_status',
      hostId,
      online,
      lastSeenAt: hostLastSeen.get(hostId) ?? null,
    }
    for (const set of byDev.values()) {
      for (const entry of set) {
        sendJson(entry.ws, frame)
      }
    }
  }

  const forwardToMobiles = (hostId: string, deviceId: string, raw: string, closeAfter = false) => {
    const set = mobilesByHost.get(hostId)?.get(deviceId)
    if (!set) return
    for (const entry of set) {
      if (entry.ws.readyState === entry.ws.OPEN) {
        entry.ws.send(raw)
        if (closeAfter) {
          setTimeout(() => {
            if (entry.ws.readyState === entry.ws.OPEN) {
              entry.ws.close(4003, 'revoked')
            }
          }, 50)
        }
      }
    }
  }

  const attachRateLimitedSocket = (ws: WebSocket, role: 'host' | 'mobile', queryToken: string | undefined) => {
    let hostEntry: HostEntry | null = null
    let mobileEntry: MobileEntry | null = null
    let windowStart = Date.now()
    let windowCount = 0

    ws.on('message', (data) => {
      const now = Date.now()
      if (now - windowStart >= 1000) {
        windowStart = now
        windowCount = 0
      }
      windowCount += 1
      if (windowCount > maxFramesPerSecond) {
        ws.close(1008, 'rate_limited')
        return
      }

      const raw = typeof data === 'string' ? data : data.toString('utf8')
      let frame: Record<string, unknown>
      try {
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          ws.close(1008, 'invalid_frame')
          return
        }
        frame = parsed as Record<string, unknown>
      } catch {
        ws.close(1008, 'invalid_json')
        return
      }

      const type = typeof frame.type === 'string' ? frame.type : ''
      if (!ALLOWED_OUTER_TYPES.has(type)) {
        ws.close(1008, 'unsupported_frame_type')
        return
      }
      if (type === 'ping') {
        sendJson(ws, { type: 'pong', ts: typeof frame.ts === 'number' ? frame.ts : now })
        if (hostEntry) {
          hostEntry.lastSeenAt = new Date().toISOString()
          hostLastSeen.set(hostEntry.hostId, hostEntry.lastSeenAt)
        }
        return
      }
      if (type === 'pong') {
        if (hostEntry) {
          hostEntry.lastSeenAt = new Date().toISOString()
          hostLastSeen.set(hostEntry.hostId, hostEntry.lastSeenAt)
        }
        return
      }

      if (role === 'host') {
        if (type === 'host_register') {
          const hostId = typeof frame.hostId === 'string' ? frame.hostId.trim() : ''
          const token = typeof frame.relayToken === 'string' ? frame.relayToken : queryToken
          if (!OPAQUE_ID_RE.test(hostId) || !sameToken(options.relayToken, token)) {
            ws.close(1008, 'unauthorized_host')
            return
          }
          const prev = hosts.get(hostId)
          if (prev && prev.ws !== ws) {
            prev.ws.close(1000, 'superseded')
          }
          const seenAt = new Date().toISOString()
          hostEntry = { hostId, ws, lastSeenAt: seenAt }
          hosts.set(hostId, hostEntry)
          hostLastSeen.set(hostId, seenAt)
          sendJson(ws, { type: 'host_registered', hostId, serverTime: seenAt })
          notifyMobilesHostStatus(hostId, true)
          return
        }
        if (!hostEntry) {
          ws.close(1008, 'host_not_registered')
          return
        }
        const targetHostId = typeof frame.hostId === 'string' ? frame.hostId : ''
        const targetDeviceId = typeof frame.deviceId === 'string' ? frame.deviceId : ''
        if (targetHostId !== hostEntry.hostId || !OPAQUE_ID_RE.test(targetDeviceId)) {
          return
        }
        hostEntry.lastSeenAt = new Date().toISOString()
        hostLastSeen.set(hostEntry.hostId, hostEntry.lastSeenAt)
        forwardToMobiles(hostEntry.hostId, targetDeviceId, raw, type === 'revoked')
        return
      }

      // Mobile role
      if (type === 'mobile_bind') {
        const hostId = typeof frame.hostId === 'string' ? frame.hostId.trim() : ''
        const deviceId = typeof frame.deviceId === 'string' ? frame.deviceId.trim() : ''
        const token = typeof frame.relayToken === 'string' ? frame.relayToken : queryToken
        if (!OPAQUE_ID_RE.test(hostId) || !OPAQUE_ID_RE.test(deviceId) || !sameToken(options.relayToken, token)) {
          ws.close(1008, 'unauthorized_mobile')
          return
        }
        if (mobileEntry) removeMobile(mobileEntry)
        mobileEntry = { hostId, deviceId, ws }
        addMobile(mobileEntry)
        const online = hosts.has(hostId)
        sendJson(ws, {
          type: 'host_status',
          hostId,
          online,
          lastSeenAt: hostLastSeen.get(hostId) ?? null,
        })
        return
      }

      if (!mobileEntry) {
        ws.close(1008, 'mobile_not_bound')
        return
      }
      const frameHostId = typeof frame.hostId === 'string' ? frame.hostId : ''
      const frameDeviceId = typeof frame.deviceId === 'string' ? frame.deviceId : ''
      if (frameHostId !== mobileEntry.hostId || frameDeviceId !== mobileEntry.deviceId) {
        ws.close(1008, 'routing_mismatch')
        return
      }
      const targetHost = hosts.get(mobileEntry.hostId)
      if (!targetHost || targetHost.ws.readyState !== targetHost.ws.OPEN) {
        sendJson(ws, {
          type: 'host_status',
          hostId: mobileEntry.hostId,
          online: false,
          lastSeenAt: hostLastSeen.get(mobileEntry.hostId) ?? null,
        })
        return
      }
      targetHost.ws.send(raw)
    })

    ws.once('close', () => {
      if (hostEntry && hosts.get(hostEntry.hostId)?.ws === ws) {
        hosts.delete(hostEntry.hostId)
        notifyMobilesHostStatus(hostEntry.hostId, false)
      }
      if (mobileEntry) {
        removeMobile(mobileEntry)
      }
    })
  }

  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy())
    const parsedUrl = new URL(request.url ?? '/', 'http://relay.local')
    const pathname = parsedUrl.pathname
    const queryToken = parsedUrl.searchParams.get('token') ?? undefined
    const roleParam = parsedUrl.searchParams.get('role')
    const role: 'host' | 'mobile' | null =
      pathname === '/relay/host' || (pathname === '/relay' && roleParam === 'host')
        ? 'host'
        : pathname === '/relay/mobile' || (pathname === '/relay' && roleParam === 'mobile')
          ? 'mobile'
          : null

    if (!role) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      return
    }
    if (options.relayToken && queryToken && !sameToken(options.relayToken, queryToken)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      attachRateLimitedSocket(ws, role, queryToken)
    })
  })

  const pingInterval = setInterval(() => {
    const ts = Date.now()
    for (const host of hosts.values()) {
      sendJson(host.ws, { type: 'ping', ts })
    }
  }, heartbeatMs)
  pingInterval.unref()

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(bindPort, bindHost, () => {
      server.off('error', reject)
      resolve()
    })
  })

  const addr = server.address() as AddressInfo
  const origin = `http://${addr.address === '::' ? '127.0.0.1' : addr.address}:${addr.port}`
  const wsBase = `ws://${addr.address === '::' ? '127.0.0.1' : addr.address}:${addr.port}`

  return {
    port: addr.port,
    origin,
    hostWsUrl: `${wsBase}/relay/host`,
    mobileWsUrl: `${wsBase}/relay/mobile`,
    stats: () => ({
      onlineHosts: hosts.size,
      hostIds: [...hosts.keys()],
    }),
    close: async () => {
      clearInterval(pingInterval)
      for (const h of hosts.values()) h.ws.terminate()
      hosts.clear()
      for (const byDev of mobilesByHost.values()) {
        for (const set of byDev.values()) {
          for (const m of set) m.ws.terminate()
        }
      }
      mobilesByHost.clear()
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
