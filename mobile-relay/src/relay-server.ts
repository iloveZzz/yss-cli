import { createServer, type IncomingMessage } from 'node:http'
import { isIP, type AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { createHmac } from 'node:crypto'
import { WebSocketServer, type WebSocket } from 'ws'
import { challengeHost, PublicLedger, RequestLimits, sameToken, validId } from './public-policy.js'
import { RelayFlow, refuse } from './relay-flow.js'
import { PairRendezvous } from './pair-rendezvous.js'

export interface YssRelayOptions {
  readonly host?: string
  readonly port?: number
  /** Shared-secret registration applies only to the self-hosted relay. */
  readonly relayToken?: string
  readonly maxPayloadBytes?: number
  readonly maxFramesPerSecond?: number
  readonly heartbeatMs?: number
  readonly publicMode?: boolean
  readonly databasePath?: string
  /** Enable only behind an exclusive proxy that replaces X-Real-IP. */
  readonly trustProxy?: boolean
  readonly monthlyQuotaBytes?: number
}

interface HostEntry {
  readonly hostId: string
  readonly ws: WebSocket
  lastSeenAt: string
  readonly grantKey?: string
  readonly devices: Map<string, Map<string, WebSocket>>
}

type Role = 'host' | 'mobile' | 'pair'
type Frame = Record<string, unknown>
const TO_HOST = new Set(['hello', 'hello_confirm', 'pair_exchange', 'pair_probe', 'cipher'])
const TO_PHONE = new Set([
  'hello_ack',
  'handshake_ready',
  'handshake_error',
  'pair_ack',
  'pair_probed',
  'cipher',
  'revoked',
])
const PAIR_CONTROL = new Set(['pair_code_create', 'pair_code_frame', 'pair_code_closed', 'pair_code_cancel'])

function sourceIp(req: IncomingMessage, trustProxy?: boolean) {
  const address = trustProxy ? req.headers['x-real-ip'] : req.socket.remoteAddress
  if (typeof address !== 'string' || !isIP(address)) return
  if (isIP(address) === 4) return address
  if (address.includes('%')) return
  return new URL('http://[' + address + ']/').hostname
}

function session(frame: Frame) {
  // A superfluous second identifier must not change how the recipient routes the frame.
  if (String(frame.type).startsWith('pair_')) return frame.sessionId === undefined ? frame.requestId : null
  return frame.requestId === undefined ? frame.sessionId : null
}

/** Blind relay. Public enrollment and private shared-secret registration are disjoint. */
export async function startYssRelayServer(options: YssRelayOptions = {}) {
  const bindHost = options.host ?? '127.0.0.1'
  const bindPort = options.port ?? 8787
  const maxPayloadBytes = options.maxPayloadBytes ?? 2 * 1024 ** 2
  if (!Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes <= 0) throw new Error('invalid_payload_limit')
  const maxFramesPerSecond = options.maxFramesPerSecond ?? 120
  const heartbeatMs = options.heartbeatMs ?? 25_000
  if (options.publicMode && options.relayToken) throw new Error('conflicting_relay_modes')
  const ledger = options.publicMode
    ? await PublicLedger.open(options.databasePath ?? '/data/relay.sqlite', options.monthlyQuotaBytes)
    : undefined
  const hosts = new Map<string, HostEntry>()
  const limits = new RequestLimits()
  const live = new Set<WebSocket>()
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: ledger ? Math.min(maxPayloadBytes, 2 * 1024 ** 2) : maxPayloadBytes,
    autoPong: !ledger,
    maxFragments: 2048,
    maxBufferedChunks: 16384,
  })
  let failed = false
  function failStorage() {
    if (failed) return
    failed = true
    flow?.close()
    console.error('relay_storage_unavailable')
    for (const ws of wss.clients) refuse(ws, 'relay_busy')
  }
  const flow = ledger ? new RelayFlow(ledger, failStorage) : undefined
  const pairs = flow ? new PairRendezvous(flow, limits) : undefined
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/healthz') {
      let usage
      try {
        usage = ledger?.stats()
      } catch {
        failStorage()
      }
      res.writeHead(failed ? 503 : 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(
        JSON.stringify({
          ok: !failed,
          zeroKnowledge: true,
          onlineHosts: hosts.size,
          time: new Date().toISOString(),
          usage,
        }),
      )
      return
    }
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'not_found' }))
  })
  if (ledger) server.maxConnections = 640

  function send(host: HostEntry, ws: WebSocket, raw: string, sent?: () => void) {
    if (ws.readyState !== ws.OPEN) return
    if (flow) return flow.send(host.hostId, ws, raw, sent)
    ws.send(raw)
    sent?.()
  }

  function disconnectHost(host: HostEntry) {
    if (hosts.get(host.hostId) !== host) return
    hosts.delete(host.hostId)
    pairs?.drop(host.ws)
    for (const sessions of host.devices.values()) {
      for (const ws of sessions.values()) {
        if (ws.readyState !== ws.OPEN) continue
        if (!flow)
          ws.send(
            JSON.stringify({ type: 'host_status', hostId: host.hostId, online: false, lastSeenAt: host.lastSeenAt }),
          )
        ws.close(1001, 'host_offline')
      }
    }
    host.devices.clear()
  }

  function attach(ws: WebSocket, role: Role, ip: string, queryToken?: string) {
    let host: HostEntry | undefined
    let bound: { host: HostEntry; deviceId: string; sessionId: string } | undefined
    let challenge: ReturnType<typeof challengeHost>
    let lookupSent = false
    let windowStart = Date.now()
    let count = 0
    live.add(ws)
    ws.on('error', () => ws.terminate())
    ws.on('pong', () => {
      live.add(ws)
      if (host) host.lastSeenAt = new Date().toISOString()
    })
    if (ledger) {
      let lastPing = 0
      ws.on('ping', (data) => {
        const now = Date.now()
        if (now - lastPing < 1000) return refuse(ws, 'rate_limited')
        lastPing = now
        if (ws.readyState === ws.OPEN) ws.pong(data)
      })
    }
    const timeout = setTimeout(() => refuse(ws, 'handshake_timeout'), 10000).unref()

    function register(frame: Frame) {
      let hostId: string
      let grantKey: string | undefined
      if (ledger) {
        if (frame.type === 'host_enroll' && !challenge) {
          challenge = challengeHost(frame)
          if (!challenge) return refuse(ws, 'unauthorized_host')
          ws.send(JSON.stringify(challenge.challenge))
          return
        }
        const pending = challenge
        challenge = undefined
        if (
          frame.type !== 'host_proof' ||
          !pending ||
          frame.hostId !== pending.hostId ||
          !sameToken(pending.proof, frame.proof)
        )
          return refuse(ws, 'unauthorized_host')
        hostId = pending.hostId
        grantKey = pending.grantKey
        if (!hosts.has(hostId) && hosts.size >= 50) return refuse(ws, 'host_capacity')
        try {
          const match = ledger.bind(
            hostId,
            pending.fingerprint,
            () => limits.allow('enroll:' + ip, 60) && limits.allow('enroll', 120),
          )
          if (match === null) return refuse(ws, 'rate_limited')
          if (!match) return refuse(ws, 'host_identity_conflict')
        } catch {
          return failStorage()
        }
      } else {
        const token = typeof frame.relayToken === 'string' ? frame.relayToken : queryToken
        if (
          frame.type !== 'host_register' ||
          !validId(frame.hostId) ||
          (options.relayToken && !sameToken(options.relayToken, token))
        )
          return refuse(ws, 'unauthorized_host')
        hostId = frame.hostId
        if (typeof frame.grantKey === 'string' && /^[\w-]{43}$/.test(frame.grantKey)) grantKey = frame.grantKey
      }
      const previous = hosts.get(hostId)
      if (previous) {
        disconnectHost(previous)
        previous.ws.close(1000, 'superseded')
      }
      clearTimeout(timeout)
      const serverTime = new Date().toISOString()
      host = { hostId, ws, grantKey, lastSeenAt: serverTime, devices: new Map() }
      hosts.set(hostId, host)
      ws.send(
        JSON.stringify({
          type: 'host_registered',
          hostId,
          serverTime,
          deviceGrants: Boolean(grantKey),
          ...(ledger ? { deviceCodes: true } : {}),
        }),
      )
    }

    function bind(frame: Frame) {
      const { hostId, deviceId, sessionId, relayGrant } = frame
      if (
        frame.type !== 'mobile_bind' ||
        !validId(hostId) ||
        !validId(deviceId) ||
        !validId(sessionId) ||
        (ledger && sessionId.includes(':'))
      )
        return refuse(ws, 'invalid_binding')
      const owner = hosts.get(hostId)
      if (!owner || owner.ws.readyState !== owner.ws.OPEN) {
        ws.send(JSON.stringify({ type: 'host_status', hostId, online: false, lastSeenAt: null }))
        ws.close(1001, 'host_offline')
        return
      }
      const allowed = owner.grantKey
        ? sameToken(
            createHmac('sha256', owner.grantKey)
              .update(JSON.stringify([hostId, deviceId]))
              .digest('base64url'),
            relayGrant,
          )
        : !ledger && !options.relayToken
      const sessions = owner.devices.get(deviceId) ?? new Map<string, WebSocket>()
      if (!allowed || sessions.has(sessionId)) return refuse(ws, 'unauthorized_mobile')
      if (ledger && ((!sessions.size && owner.devices.size >= 5) || sessions.size >= 4))
        return refuse(ws, 'device_capacity')
      clearTimeout(timeout)
      bound = { host: owner, deviceId, sessionId }
      sessions.set(sessionId, ws)
      owner.devices.set(deviceId, sessions)
      ws.send(JSON.stringify({ type: 'host_status', hostId, online: true, lastSeenAt: owner.lastSeenAt }))
    }

    function route(frame: Frame, raw: string) {
      const { type, hostId, deviceId } = frame
      if (typeof type !== 'string') return refuse(ws, 'invalid_frame')
      if (role === 'pair' && pairs) {
        if (lookupSent) return pairs.phoneFrame(ws, frame)
        clearTimeout(timeout)
        lookupSent = true
        return pairs.lookup(ws, ip, frame)
      }
      if (type === 'ping' || type === 'pong') {
        if (type === 'ping') {
          const pong = JSON.stringify({ type: 'pong', ts: typeof frame.ts === 'number' ? frame.ts : Date.now() })
          const owner = host ?? bound?.host
          if (owner) send(owner, ws, pong)
          else if (!ledger) ws.send(pong)
        }
        if (host) host.lastSeenAt = new Date().toISOString()
        return
      }
      if (role === 'host') {
        if (!host) return register(frame)
        if (hosts.get(host.hostId) !== host) return refuse(ws, 'host_not_registered')
        host.lastSeenAt = new Date().toISOString()
        if (pairs && PAIR_CONTROL.has(type)) return pairs.hostFrame(host, frame)
        if (
          !TO_PHONE.has(type) ||
          hostId !== host.hostId ||
          !validId(deviceId) ||
          (type === 'cipher' && frame.dir !== 'h2c')
        )
          return refuse(ws, 'routing_mismatch')
        const sessions = host.devices.get(deviceId)
        if (!sessions) return
        if (type === 'revoked') {
          for (const phone of sessions.values()) send(host, phone, raw, () => phone.close(4003, 'revoked'))
          return
        }
        const id = session(frame)
        if (!validId(id)) return refuse(ws, 'session_mismatch')
        const phone = sessions.get(id)
        if (phone) send(host, phone, raw)
        return
      }
      if (!bound) return bind(frame)
      if (
        !TO_HOST.has(type) ||
        hostId !== bound.host.hostId ||
        deviceId !== bound.deviceId ||
        (type === 'cipher' && frame.dir !== 'c2h')
      )
        return refuse(ws, 'routing_mismatch')
      if (session(frame) !== bound.sessionId) return refuse(ws, 'session_mismatch')
      if (hosts.get(hostId) !== bound.host || bound.host.ws.readyState !== bound.host.ws.OPEN)
        return ws.close(1001, 'host_offline')
      send(bound.host, bound.host.ws, raw)
    }

    ws.on('message', (data, binary) => {
      if (ws.readyState !== ws.OPEN) return
      const now = Date.now()
      if (now - windowStart >= 1000) {
        windowStart = now
        count = 0
      }
      if (++count > maxFramesPerSecond) return refuse(ws, 'rate_limited')
      if (ledger) {
        if (binary || (!host && !bound && Buffer.byteLength(data as Buffer) > 32768)) return refuse(ws, 'invalid_frame')
        try {
          if (!ledger.remaining()) return refuse(ws, 'monthly_quota')
        } catch {
          return failStorage()
        }
      }
      try {
        const raw = data.toString()
        const frame = JSON.parse(raw)
        if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return refuse(ws, 'invalid_frame')
        if (pairs && PAIR_CONTROL.has(frame.type) && raw.length > 32768) return refuse(ws, 'invalid_frame')
        route(frame, raw)
      } catch {
        refuse(ws, 'invalid_json')
      }
    })
    ws.once('close', () => {
      clearTimeout(timeout)
      live.delete(ws)
      pairs?.drop(ws)
      if (host) disconnectHost(host)
      if (bound) {
        const { host: owner, deviceId, sessionId } = bound
        const sessions = owner.devices.get(deviceId)
        if (sessions?.get(sessionId) !== ws) return
        sessions.delete(sessionId)
        if (!sessions.size) owner.devices.delete(deviceId)
        send(owner, owner.ws, JSON.stringify({ type: 'mobile_unbound', hostId: owner.hostId, deviceId, sessionId }))
      }
    })
  }

  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy())
    const reject = (reason: string) => socket.end('HTTP/1.1 ' + reason + '\r\nConnection: close\r\n\r\n')
    let url: URL
    try {
      url = new URL(request.url ?? '/', 'http://relay.local')
    } catch {
      return reject('400 Bad Request')
    }
    const legacy = !ledger && url.pathname === '/relay' ? url.searchParams.get('role') : null
    const role =
      url.pathname === '/relay/host' || legacy === 'host'
        ? 'host'
        : url.pathname === '/relay/mobile' || legacy === 'mobile'
          ? 'mobile'
          : ledger && url.pathname === '/relay/pair'
            ? 'pair'
            : null
    if (!role) return reject('404 Not Found')
    const queryToken = url.searchParams.get('token') ?? undefined
    if (
      (ledger && queryToken !== undefined) ||
      (options.relayToken && queryToken && !sameToken(options.relayToken, queryToken))
    )
      return reject('403 Forbidden')
    const ip = sourceIp(request, options.trustProxy)
    if (!ip) return reject('403 Forbidden')
    if (ledger && (failed || wss.clients.size >= 600)) return reject('503 Service Unavailable')
    if (ledger && !limits.allow('socket:' + ip, 300)) return reject('429 Too Many Requests')
    wss.handleUpgrade(request, socket, head, (ws) => attach(ws, role, ip, queryToken))
  })

  const pingInterval = setInterval(() => {
    const ts = Date.now()
    limits.sweep(ts)
    for (const ws of wss.clients) {
      if (ws.readyState !== ws.OPEN || !live.delete(ws)) ws.terminate()
      else ws.ping()
    }
    if (!ledger) for (const host of hosts.values()) send(host, host.ws, JSON.stringify({ type: 'ping', ts }))
  }, heartbeatMs).unref()

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(bindPort, bindHost, () => {
      server.off('error', reject)
      resolve()
    })
  }).catch((error) => {
    clearInterval(pingInterval)
    ledger?.close()
    throw error
  })

  const addr = server.address() as AddressInfo
  const origin = `http://${addr.address === '::' ? '127.0.0.1' : addr.address}:${addr.port}`
  const wsBase = `ws://${addr.address === '::' ? '127.0.0.1' : addr.address}:${addr.port}`
  return {
    port: addr.port,
    origin,
    hostWsUrl: `${wsBase}/relay/host`,
    mobileWsUrl: `${wsBase}/relay/mobile`,
    pairWsUrl: ledger ? `${wsBase}/relay/pair` : undefined,
    stats: () => ({ onlineHosts: hosts.size, hostIds: [...hosts.keys()] }),
    close: async () => {
      clearInterval(pingInterval)
      flow?.close()
      pairs?.close()
      for (const ws of wss.clients) ws.terminate()
      hosts.clear()
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      await new Promise<void>((resolve) => server.close(() => resolve()))
      ledger?.close()
    },
  }
}
