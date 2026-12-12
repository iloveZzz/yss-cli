import { randomBytes } from 'node:crypto'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket, WebSocketServer } from 'ws'
import { terminalJobStatus } from '../../kernel/storage/history.js'
import type { StoredMobileHostConfig } from '../../kernel/storage/mobile-device-repository.js'
import {
  generateMobileX25519KeyPair,
  HostE2eeSessionCipher,
  mobileBytesToB64Url,
  mobileRandomBytes,
  type EncryptedEnvelope,
  type SealedBoxPayload,
  type TunnelInnerMessage,
} from '../../protocol/mobile-e2ee.js'
import type { ServerContext } from '../http/context.js'
import type { MobilePushDispatcher } from './mobile-push-dispatcher.js'

interface PeerSession {
  readonly deviceId: string
  readonly sessionId: string
  readonly tunnelToken: string
  readonly sendRaw: (frame: Record<string, unknown>) => void
  readonly closePeer?: () => void
  cipher: HostE2eeSessionCipher
  ready: boolean
  offChanges?: () => void
  readonly jobCancels: Map<string, AbortController>
}

/**
 * Dual-mode E2EE host bridge (`MOB-01` / `FR-01` / `FR-04` / `AC-01` / `AC-16`):
 * - Outbound self-hosted zero-knowledge E2EE Relay client (keeps `workbench-node` strictly on `127.0.0.1`).
 * - Optional LAN/Tailscale direct E2EE-only WebSocket listener (accepts ONLY E2EE frames, never raw HTTP).
 * - Internal loopback RPC dispatch through Express `apiAuthGateMiddleware` + `mobileActionPolicyMiddleware`.
 * - Single-connection multiplexed `changes` + cursor-resumed `job_events` streaming.
 */
export class MobileTunnelBridge {
  private relayWs: WebSocket | null = null
  private relayReconnectTimer: NodeJS.Timeout | null = null
  private directServer: HttpServer | null = null
  private directWss: WebSocketServer | null = null
  private currentConfig: StoredMobileHostConfig | null = null
  private closed = false
  // key = `${deviceId}:${sessionId}`
  private readonly peers = new Map<string, PeerSession>()
  private readonly pendingHandshakes = new Map<string, PeerSession>()
  private offBusJobEvent?: () => void
  private readonly observedJobPushState = new Map<string, string>()

  constructor(
    private readonly ctx: ServerContext,
    private readonly pushDispatcher: MobilePushDispatcher,
  ) {}

  async start(): Promise<void> {
    this.closed = false
    const cfg = await this.ctx.mobileControl.ensureHostConfig()
    this.currentConfig = cfg

    this.ctx.mobileControl.setEventHooks({
      onConfigChanged: async (next) => {
        this.currentConfig = next
        await this.reconfigure(next)
      },
      onDeviceGrantChanged: (deviceId, highPrivilege) => {
        void this.broadcastNoticeToDevice(deviceId, {
          type: 'l3_grant_changed',
          highPrivilege,
          at: new Date().toISOString(),
        })
      },
      onDeviceRevoked: (deviceId, opts) => {
        this.kickDevice(deviceId, opts.reason, opts.stopInFlightRounds)
      },
      onUnconsumedSteerQueued: (deviceId, receipt) => {
        void this.broadcastNoticeToDevice(deviceId, {
          type: 'unconsumed_steer',
          conversationId: receipt.conversationId,
          jobId: receipt.jobId,
          items: [{ steerId: receipt.steerId, text: receipt.text, createdAt: receipt.createdAt }],
        })
      },
    })

    // Watch domain bus for push-worthy transitions (waitingInput / suspended / finished / interrupted)
    this.offBusJobEvent = this.ctx.bus.onAny((evt) => {
      if (evt.kind === 'job' && evt.jobId) {
        void this.inspectJobForPush(evt.jobId)
      } else if (evt.kind === 'mandate' && evt.aggregateId) {
        void this.inspectMandateForPush(evt.aggregateId)
      }
    })

    await this.reconfigure(cfg)
  }

  async close(): Promise<void> {
    this.closed = true
    this.offBusJobEvent?.()
    if (this.relayReconnectTimer) {
      clearTimeout(this.relayReconnectTimer)
      this.relayReconnectTimer = null
    }
    for (const key of [...this.peers.keys()]) this.disposePeer(key)
    for (const key of [...this.pendingHandshakes.keys()]) {
      const p = this.pendingHandshakes.get(key)
      if (p) this.ctx.mobileControl.releaseTunnelToken(p.tunnelToken)
      this.pendingHandshakes.delete(key)
    }
    this.stopRelaySocket()
    await this.stopDirectServer()
  }

  async notifyHumanHandoffMask(conversationId: string, jobId: string, reason: string): Promise<void> {
    for (const peer of this.peers.values()) {
      if (!peer.ready) continue
      const env = await peer.cipher.encrypt({
        kind: 'host_notice',
        notice: { type: 'human_handoff_mask', conversationId, jobId, reason },
      })
      peer.sendRaw(env as unknown as Record<string, unknown>)
    }
  }

  private async reconfigure(cfg: StoredMobileHostConfig): Promise<void> {
    if (this.closed) return
    this.stopRelaySocket()
    if (cfg.relayUrl) {
      this.connectRelay(cfg)
    } else {
      this.ctx.mobileControl.setRuntimeBridgeState({ relayConnected: false })
    }
    await this.stopDirectServer()
    if (cfg.directListenEnabled) {
      await this.startDirectServer(cfg)
    } else {
      this.ctx.mobileControl.setRuntimeBridgeState({ directListeningUrl: null })
    }
  }

  private stopRelaySocket(): void {
    if (this.relayReconnectTimer) {
      clearTimeout(this.relayReconnectTimer)
      this.relayReconnectTimer = null
    }
    const ws = this.relayWs
    this.relayWs = null
    if (ws) {
      try {
        ws.close()
      } catch {
        // ignore
      }
    }
  }

  private connectRelay(cfg: StoredMobileHostConfig): void {
    if (this.closed || !cfg.relayUrl) return
    let url = cfg.relayUrl.trim()
    if (!/\/relay(\/host)?(\?|$)/i.test(url)) {
      url = url.replace(/\/+$/, '') + '/relay/host'
    } else {
      url = url.replace(/\/relay\/mobile(\?|$)/i, '/relay/host$1')
    }
    try {
      const parsed = new URL(url)
      if (cfg.relayToken && !parsed.searchParams.has('token')) {
        parsed.searchParams.set('token', cfg.relayToken)
      }
      url = parsed.toString()
    } catch {
      return
    }

    const ws = new WebSocket(url, { maxPayload: 2 * 1024 * 1024 })
    this.relayWs = ws

    ws.on('open', () => {
      if (this.relayWs !== ws) return
      ws.send(
        JSON.stringify({
          type: 'host_register',
          hostId: cfg.hostId,
          ...(cfg.relayToken ? { relayToken: cfg.relayToken } : {}),
        }),
      )
    })

    ws.on('message', (raw) => {
      if (this.relayWs !== ws) return
      void this.handleIncomingWireFrame(String(raw), (frame) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame))
      })
    })

    const scheduleReconnect = () => {
      if (this.relayWs === ws) {
        this.relayWs = null
        this.ctx.mobileControl.setRuntimeBridgeState({ relayConnected: false })
      }
      if (!this.closed && this.currentConfig?.relayUrl) {
        this.relayReconnectTimer = setTimeout(() => {
          if (this.currentConfig?.relayUrl) this.connectRelay(this.currentConfig)
        }, 3000)
        this.relayReconnectTimer.unref()
      }
    }

    ws.on('close', scheduleReconnect)
    ws.on('error', () => {
      // close follows error
    })
  }

  private async startDirectServer(cfg: StoredMobileHostConfig): Promise<void> {
    const server = createServer((_req, res) => {
      res.writeHead(426, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'E2EE WebSocket Upgrade Required' }))
    })
    const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 })
    server.on('upgrade', (req, socket, head) => {
      socket.on('error', () => socket.destroy())
      wss.handleUpgrade(req, socket, head, (ws) => {
        const directKeys = new Set<string>()
        ws.on('message', (raw) => {
          void this.handleIncomingWireFrame(
            String(raw),
            (frame) => {
              if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame))
            },
            () => {
              if (ws.readyState === ws.OPEN) ws.close(4003, 'revoked')
            },
            (key) => directKeys.add(key),
          )
        })
        ws.once('close', () => {
          for (const key of directKeys) this.disposePeer(key)
        })
      })
    })
    const bindHost = cfg.directBindHost?.trim() || '127.0.0.1'
    const bindPort = cfg.directPort ?? 0
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(bindPort, bindHost, () => {
        server.off('error', reject)
        resolve()
      })
    })
    const addr = server.address() as AddressInfo
    this.directServer = server
    this.directWss = wss
    this.ctx.mobileControl.setRuntimeBridgeState({
      directListeningUrl: `ws://${addr.address === '::' ? '127.0.0.1' : addr.address}:${addr.port}/direct`,
    })
  }

  private async stopDirectServer(): Promise<void> {
    const wss = this.directWss
    const srv = this.directServer
    this.directWss = null
    this.directServer = null
    if (wss) await new Promise<void>((resolve) => wss.close(() => resolve()))
    if (srv) await new Promise<void>((resolve) => srv.close(() => resolve()))
  }

  private async handleIncomingWireFrame(
    rawText: string,
    sendRaw: (frame: Record<string, unknown>) => void,
    closePeer?: () => void,
    onPeerCreated?: (key: string) => void,
  ): Promise<void> {
    let frame: Record<string, unknown>
    try {
      const parsed = JSON.parse(rawText)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      frame = parsed as Record<string, unknown>
    } catch {
      return
    }
    const type = String(frame.type ?? '')
    const cfg = await this.ctx.mobileControl.ensureHostConfig()

    if (type === 'host_registered') {
      this.ctx.mobileControl.setRuntimeBridgeState({ relayConnected: true })
      return
    }
    if (type === 'ping') {
      sendRaw({ type: 'pong', ts: typeof frame.ts === 'number' ? frame.ts : Date.now() })
      return
    }
    if (type === 'mobile_bind') {
      // Direct mode ack (relay handles mobile_bind itself)
      sendRaw({ type: 'host_status', hostId: cfg.hostId, online: true, lastSeenAt: new Date().toISOString() })
      return
    }

    if (type === 'pair_exchange') {
      const hostId = String(frame.hostId ?? '')
      const deviceId = String(frame.deviceId ?? '')
      const requestId = String(frame.requestId ?? '')
      const box = frame.box as SealedBoxPayload | undefined
      if (hostId !== cfg.hostId || !requestId || !box) return
      const res = await this.ctx.mobileControl.redeemSealedPairingRequest(requestId, box)
      if (res.ok) {
        sendRaw({ type: 'pair_ack', hostId: cfg.hostId, deviceId, requestId, box: res.box })
      } else {
        sendRaw({
          type: 'pair_ack',
          hostId: cfg.hostId,
          deviceId,
          requestId,
          errorCode: res.errorCode,
          errorMessage: res.errorMessage,
        })
      }
      return
    }

    if (type === 'hello') {
      const hostId = String(frame.hostId ?? '')
      const deviceId = String(frame.deviceId ?? '')
      const sessionId = String(frame.sessionId ?? '')
      const devicePubKey = String(frame.devicePubKey ?? '')
      const clientEphPubKey = String(frame.ephemeralPubKey ?? '')
      const clientNonce = String(frame.nonce ?? '')
      if (hostId !== cfg.hostId || !deviceId || !sessionId || !clientEphPubKey || !clientNonce) return

      const device = this.ctx.mobileControl.findDevice(deviceId)
      if (!device) {
        sendRaw({ type: 'handshake_error', hostId, deviceId, sessionId, code: 'UNKNOWN_DEVICE', message: '未找到该移动设备的配对记录，请重新配对。' })
        return
      }
      if (device.status !== 'active') {
        sendRaw({ type: 'revoked', hostId, deviceId, reason: device.revokeReason || '该设备已被主机端吊销。', stoppedInFlightRounds: false })
        return
      }
      if (device.devicePubKey !== devicePubKey) {
        sendRaw({ type: 'handshake_error', hostId, deviceId, sessionId, code: 'HANDSHAKE_FAILED', message: '设备身份公钥不匹配。' })
        return
      }

      const hostEph = await generateMobileX25519KeyPair()
      const hostNonce = mobileBytesToB64Url(mobileRandomBytes(24))
      const cipher = await HostE2eeSessionCipher.createHost({
        hostId,
        deviceId,
        sessionId,
        hostStaticPrivKey: cfg.hostPrivKey,
        hostStaticPubKey: cfg.hostPubKey,
        deviceStaticPubKey: device.devicePubKey,
        hostEphPrivKey: hostEph.privateKeyPkcs8B64Url,
        hostEphPubKey: hostEph.publicKeyRawB64Url,
        clientEphPubKey,
        clientNonce,
        hostNonce,
      })
      const proof = await cipher.computeProof('host-ack')
      const key = `${deviceId}:${sessionId}`
      const tunnelToken = this.ctx.mobileControl.issueTunnelToken(deviceId)
      const peer: PeerSession = {
        deviceId,
        sessionId,
        tunnelToken,
        sendRaw,
        closePeer,
        cipher,
        ready: false,
        jobCancels: new Map(),
      }
      this.pendingHandshakes.set(key, peer)
      onPeerCreated?.(key)
      sendRaw({
        type: 'hello_ack',
        hostId,
        deviceId,
        sessionId,
        hostPubKey: cfg.hostPubKey,
        ephemeralPubKey: hostEph.publicKeyRawB64Url,
        nonce: hostNonce,
        proof,
      })
      return
    }

    if (type === 'hello_confirm') {
      const hostId = String(frame.hostId ?? '')
      const deviceId = String(frame.deviceId ?? '')
      const sessionId = String(frame.sessionId ?? '')
      const proof = String(frame.proof ?? '')
      const key = `${deviceId}:${sessionId}`
      const peer = this.pendingHandshakes.get(key)
      if (!peer) return
      this.pendingHandshakes.delete(key)

      const valid = await peer.cipher.verifyProof('mobile-confirm', proof)
      const device = this.ctx.mobileControl.findDevice(deviceId)
      if (!valid || !device || device.status !== 'active') {
        this.ctx.mobileControl.releaseTunnelToken(peer.tunnelToken)
        sendRaw({ type: 'handshake_error', hostId, deviceId, sessionId, code: 'HANDSHAKE_FAILED', message: '移动端握手证明校验失败或设备已吊销。' })
        return
      }
      peer.ready = true
      this.peers.set(key, peer)
      this.ctx.mobileControl.touchDeviceActivity(deviceId)
      sendRaw({
        type: 'handshake_ready',
        hostId,
        deviceId,
        sessionId,
        highPrivilege: device.highPrivilege === true,
        hostAlias: cfg.hostAlias,
        canDeliver: this.ctx.capabilities.canDeliver(),
        hostMode: this.ctx.mobileControl.getHostMode(),
      })

      // Flush any offline queued unconsumed steer receipts strictly for this originating deviceId!
      const pendingSteers = this.ctx.mobileControl.listUnconsumedSteerReceipts(deviceId)
      if (pendingSteers.length > 0) {
        const byJob = new Map<string, typeof pendingSteers>()
        for (const item of pendingSteers) {
          const list = byJob.get(item.jobId) ?? []
          list.push(item)
          byJob.set(item.jobId, list)
        }
        for (const [jobId, list] of byJob) {
          const env = await peer.cipher.encrypt({
            kind: 'host_notice',
            notice: {
              type: 'unconsumed_steer',
              conversationId: list[0]!.conversationId,
              jobId,
              items: list.map((s) => ({ steerId: s.steerId, text: s.text, createdAt: s.createdAt })),
            },
          })
          peer.sendRaw(env as unknown as Record<string, unknown>)
        }
      }
      return
    }

    if (type === 'cipher') {
      const deviceId = String(frame.deviceId ?? '')
      const sessionId = String(frame.sessionId ?? '')
      const key = `${deviceId}:${sessionId}`
      const peer = this.peers.get(key)
      if (!peer || !peer.ready) return
      let inner: TunnelInnerMessage
      try {
        inner = await peer.cipher.decrypt(frame as unknown as EncryptedEnvelope)
      } catch {
        this.disposePeer(key)
        return
      }
      await this.handleTunnelMessage(peer, inner)
    }
  }

  private async handleTunnelMessage(peer: PeerSession, msg: TunnelInnerMessage): Promise<void> {
    if (msg.kind === 'ping') {
      const env = await peer.cipher.encrypt({ kind: 'pong', ts: msg.ts })
      peer.sendRaw(env as unknown as Record<string, unknown>)
      return
    }
    if (msg.kind === 'rpc_req') {
      await this.dispatchLoopbackRpc(peer, msg)
      return
    }
    if (msg.kind === 'sub_changes') {
      if (peer.offChanges) return
      let timer: NodeJS.Timeout | null = null
      const pushState = async () => {
        if (!peer.ready) return
        const env = await peer.cipher.encrypt({
          kind: 'changes_event',
          state: this.ctx.sourceState() as unknown as Record<string, unknown>,
        })
        peer.sendRaw(env as unknown as Record<string, unknown>)
      }
      peer.offChanges = this.ctx.bus.onAny(() => {
        if (timer) return
        timer = setTimeout(() => {
          timer = null
          void pushState()
        }, 70)
        timer.unref()
      })
      await pushState()
      return
    }
    if (msg.kind === 'unsub_changes') {
      peer.offChanges?.()
      peer.offChanges = undefined
      return
    }
    if (msg.kind === 'sub_job') {
      this.startJobEventStream(peer, msg.jobId, msg.after)
      return
    }
    if (msg.kind === 'unsub_job') {
      peer.jobCancels.get(msg.jobId)?.abort()
      peer.jobCancels.delete(msg.jobId)
    }
  }

  private async dispatchLoopbackRpc(
    peer: PeerSession,
    req: Extract<TunnelInnerMessage, { kind: 'rpc_req' }>,
  ): Promise<void> {
    const session = this.ctx.getSession()
    if (!session) {
      const env = await peer.cipher.encrypt({
        kind: 'rpc_res',
        id: req.id,
        status: 503,
        body: { code: 'UNAVAILABLE', message: '工作台服务正在准备或退出。' },
      })
      peer.sendRaw(env as unknown as Record<string, unknown>)
      return
    }
    const cleanPath = req.path.startsWith('/api/') ? req.path : `/api/${req.path.replace(/^\/+/, '')}`
    const targetUrl = `${session.origin}${cleanPath}`
    const headers: Record<string, string> = {
      Authorization: `Bearer ${peer.tunnelToken}`,
      Origin: session.origin,
      'x-yss-mobile-device-id': peer.deviceId,
      ...(req.verifyLevel ? { 'x-yss-mobile-verify-level': req.verifyLevel } : {}),
      ...(req.verifyMethod ? { 'x-yss-mobile-verify-method': req.verifyMethod } : {}),
      ...(req.verifyAttestationId ? { 'x-yss-mobile-verify-attestation': req.verifyAttestationId } : {}),
      ...(req.requestId ? { 'x-yss-mobile-request-id': req.requestId } : {}),
    }
    const init: RequestInit = { method: req.method, headers, signal: AbortSignal.timeout(20_000) }
    if (req.method !== 'GET' && req.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(req.body)
    }
    try {
      const res = await fetch(targetUrl, init)
      const contentType = res.headers.get('content-type') ?? 'application/json'
      let rpcRes: Extract<TunnelInnerMessage, { kind: 'rpc_res' }>
      if (contentType.startsWith('image/') || contentType.includes('octet-stream')) {
        const buf = Buffer.from(await res.arrayBuffer())
        rpcRes = { kind: 'rpc_res', id: req.id, status: res.status, bodyBase64: buf.toString('base64'), contentType }
      } else {
        const text = await res.text()
        let parsed: unknown = text
        try {
          parsed = text ? JSON.parse(text) : null
        } catch {
          // keep text
        }
        rpcRes = { kind: 'rpc_res', id: req.id, status: res.status, body: parsed, contentType }
      }
      const env = await peer.cipher.encrypt(rpcRes)
      peer.sendRaw(env as unknown as Record<string, unknown>)
    } catch (err) {
      const env = await peer.cipher.encrypt({
        kind: 'rpc_res',
        id: req.id,
        status: 502,
        body: { code: 'IO', message: err instanceof Error ? err.message : String(err) },
      })
      peer.sendRaw(env as unknown as Record<string, unknown>)
    }
  }

  private startJobEventStream(peer: PeerSession, jobId: string, initialAfter: number): void {
    peer.jobCancels.get(jobId)?.abort()
    const cancel = new AbortController()
    peer.jobCancels.set(jobId, cancel)

    void (async () => {
      let cursor = Math.max(0, initialAfter)
      while (!cancel.signal.aborted && peer.ready && !this.closed) {
        let page: ReturnType<ServerContext['jobLedger']['jobEvents']>
        try {
          page = this.ctx.jobLedger.jobEvents(jobId, cursor)
        } catch {
          break
        }
        for (const ev of page.items) {
          if (cancel.signal.aborted || !peer.ready) return
          const env = await peer.cipher.encrypt({
            kind: 'job_event',
            jobId,
            event: {
              seq: ev.id,
              kind: String(ev.kind ?? ''),
              payload: (ev.payload && typeof ev.payload === 'object' ? ev.payload : {}) as Record<string, unknown>,
              createdAt: String(ev.createdAt ?? ''),
            },
          })
          peer.sendRaw(env as unknown as Record<string, unknown>)
        }
        cursor = page.nextAfter
        if (page.hasMore) continue

        let current: Record<string, unknown>
        try {
          current = this.ctx.jobLedger.readJob(jobId, true)
        } catch {
          break
        }
        const st = String(current.status ?? '')
        if (terminalJobStatus(st)) {
          const allUnconsumed = this.ctx.mobileControl
            .listUnconsumedSteerReceipts(peer.deviceId)
            .filter((s) => s.jobId === jobId)
          const env = await peer.cipher.encrypt({
            kind: 'job_end',
            jobId,
            status: st,
            ...(allUnconsumed.length > 0 ? { unconsumedSteers: allUnconsumed } : {}),
          })
          peer.sendRaw(env as unknown as Record<string, unknown>)
          break
        }

        await new Promise<void>((resolve) => {
          const done = () => {
            off()
            cancel.signal.removeEventListener('abort', done)
            resolve()
          }
          const off = this.ctx.bus.onJob(jobId, done)
          cancel.signal.addEventListener('abort', done, { once: true })
        })
      }
      peer.jobCancels.delete(jobId)
    })().catch(() => {
      peer.jobCancels.delete(jobId)
    })
  }

  private async broadcastNoticeToDevice(
    deviceId: string,
    notice: Extract<TunnelInnerMessage, { kind: 'host_notice' }>['notice'],
  ): Promise<void> {
    for (const peer of this.peers.values()) {
      if (peer.deviceId !== deviceId || !peer.ready) continue
      try {
        const env = await peer.cipher.encrypt({ kind: 'host_notice', notice })
        peer.sendRaw(env as unknown as Record<string, unknown>)
      } catch {
        // ignore disconnected peer
      }
    }
  }

  private kickDevice(deviceId: string, reason: string, stopInFlightRounds: boolean): void {
    const hostId = this.currentConfig?.hostId ?? ''
    if (stopInFlightRounds) {
      const inFlight = this.ctx.mobileControl.getDeviceInFlightJobs(deviceId)
      for (const jobId of inFlight) {
        try {
          this.ctx.botRounds.cancelJob(jobId)
        } catch {
          // best effort
        }
      }
    }
    for (const [key, peer] of [...this.peers.entries()]) {
      if (peer.deviceId !== deviceId) continue
      try {
        peer.sendRaw({ type: 'revoked', hostId, deviceId, reason, stoppedInFlightRounds: stopInFlightRounds })
      } catch {
        // ignore
      }
      this.disposePeer(key)
    }
    for (const [key, peer] of [...this.pendingHandshakes.entries()]) {
      if (peer.deviceId !== deviceId) continue
      this.ctx.mobileControl.releaseTunnelToken(peer.tunnelToken)
      this.pendingHandshakes.delete(key)
    }
  }

  private disposePeer(key: string): void {
    const peer = this.peers.get(key)
    if (!peer) return
    peer.ready = false
    peer.offChanges?.()
    for (const ctrl of peer.jobCancels.values()) ctrl.abort()
    peer.jobCancels.clear()
    this.ctx.mobileControl.releaseTunnelToken(peer.tunnelToken)
    this.peers.delete(key)
    peer.closePeer?.()
  }

  private async inspectJobForPush(jobId: string): Promise<void> {
    let job: Record<string, unknown>
    try {
      job = this.ctx.jobLedger.readJob(jobId, true)
    } catch {
      return
    }
    const st = String(job.status ?? '')
    const prev = this.observedJobPushState.get(jobId)
    if (prev === st) return
    this.observedJobPushState.set(jobId, st)

    if (terminalJobStatus(st)) {
      this.ctx.mobileControl.untrackInFlightJob(jobId)
    }

    const bot = job.bot && typeof job.bot === 'object' ? (job.bot as Record<string, unknown>) : {}
    const conversationId = typeof bot.conversationId === 'string' ? bot.conversationId : undefined

    // If entering human_handoff, immediately broadcast mask event to all connected mobile viewers (FR-07.2 / E-11)
    if (st === 'waitingInput') {
      const gui = bot.guiApproval && typeof bot.guiApproval === 'object' ? (bot.guiApproval as Record<string, unknown>) : null
      if (gui && (gui.kind === 'human_handoff' || gui.kind === 'browser_handoff' || gui.handoff === true) && conversationId) {
        void this.notifyHumanHandoffMask(conversationId, jobId, '桌面正在人工敏感操作中，画面已自动隐藏')
      }
    }

    const category =
      st === 'waitingInput'
        ? 'waitingInput'
        : st === 'completed'
          ? 'finished'
          : st === 'interrupted' || st === 'failed'
            ? 'interrupted'
            : null
    if (!category) return
    const pendingCount = this.ctx.allPendingJobs().total
    await this.pushDispatcher.dispatchEvent({ category, pendingCount, conversationId, jobId }).catch(() => {})
  }

  private async inspectMandateForPush(mandateId: string): Promise<void> {
    try {
      const m = this.ctx.mandates.getMandate(mandateId) as Record<string, unknown>
      if (m.status !== 'suspended') return
      const key = `mandate:${mandateId}:${String(m.updatedAt ?? '')}`
      if (this.observedJobPushState.get(key)) return
      this.observedJobPushState.set(key, 'suspended')
      const pendingCount = this.ctx.allPendingJobs().total
      await this.pushDispatcher.dispatchEvent({ category: 'suspended', pendingCount }).catch(() => {})
    } catch {
      // ignore
    }
  }
}

export function createHostNonceHex(): string {
  return randomBytes(16).toString('hex')
}
