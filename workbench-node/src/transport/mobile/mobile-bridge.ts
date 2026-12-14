import { MobileDirectListener } from './mobile-direct-listener.js'
import { MobileRelay } from './mobile-relay.js'
import { openMobileSealedBox } from '../../protocol/mobile-e2ee.js'
import { MobilePushObserver } from './mobile-push-observer.js'
import { randomBytes } from 'node:crypto'
import { WebSocket } from 'ws'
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
  private readonly relay: MobileRelay
  private readonly direct = new MobileDirectListener({
    publish: (directListeningUrl, directError) =>
      this.ctx.mobileControl.setRuntimeBridgeState({ directListeningUrl, directError }),
    rememberPort: (cfg, port) => this.ctx.mobileControl.rememberPort(cfg, port),
    accept: (ws) => this.acceptDirect(ws),
  })
  private currentConfig: StoredMobileHostConfig | null = null
  private closed = false
  // key = `${deviceId}:${sessionId}`
  private readonly peers = new Map<string, PeerSession>()
  private readonly pendingHandshakes = new Map<string, PeerSession>()
  private offBusJobEvent?: () => void

  constructor(
    private readonly ctx: ServerContext,
    private readonly pushDispatcher: MobilePushDispatcher,
  ) {
    this.relay = new MobileRelay(ctx.mobileControl, {
      reset: () => this.clearRelayPeers(),
      unbound: (key) => {
        if (this.relayPeers.delete(key)) this.disposePeer(key)
      },
      message: (raw, send, current) => {
        void this.handleIncomingWireFrame(
          raw, send, undefined,
          (key) => this.relayPeers.add(key),
          (key) => current() && this.relayPeers.has(key),
        ).catch(() => { /* malformed frame */ })
      },
    })
  }

  async start(): Promise<void> {
    this.closed = false
    const cfg = await this.ctx.mobileControl.ensureHostConfig()
    this.ctx.mobileControl.setEventHooks({
      onConfigChanged: async (next, retryDirect) => {
        await this.reconfigure(next, retryDirect)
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

    this.offBusJobEvent = new MobilePushObserver(
      this.ctx,
      this.pushDispatcher,
      this.notifyHumanHandoffMask.bind(this),
    ).subscribe()

    await this.reconfigure(cfg)
  }

  async close(): Promise<void> {
    this.closed = true
    this.offBusJobEvent?.()
    for (const key of [...this.peers.keys(), ...this.pendingHandshakes.keys()]) this.disposePeer(key)
    this.relay.stop()
    await this.direct.close()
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

  private async reconfigure(cfg: StoredMobileHostConfig, retryDirect = false): Promise<void> {
    if (this.closed) return
    const old = this.currentConfig
    this.currentConfig = cfg
    if (!old || old.relayUrl !== cfg.relayUrl || old.relayToken !== cfg.relayToken || old.relayMode !== cfg.relayMode) {
      this.relay.stop()
      this.relay.connect(cfg)
    }
    if (
      old &&
      (!cfg.directListenEnabled || !retryDirect || this.direct.listening) &&
      (['directListenEnabled', 'directBindHost', 'directPort', 'privateNetworkId'] as const).every((k) => cfg[k] === old[k])
    )
      return
    await this.direct.close()
    if (cfg.directListenEnabled && !this.closed) await this.direct.listen(cfg)
  }

  private readonly relayPeers = new Set<string>()
  private clearRelayPeers() {
    for (const key of this.relayPeers) this.disposePeer(key)
    this.relayPeers.clear()
  }

  private acceptDirect(ws: WebSocket): void {
    const directKeys = new Set<string>()
    const direct = (frame: Record<string, unknown>) => {
      if (ws.readyState !== ws.OPEN) return false
      ws.send(JSON.stringify(frame))
      return true
    }
    ws.on('message', (raw) => {
      void this.handleIncomingWireFrame(
        String(raw),
        direct,
        () => {
          if (ws.readyState === ws.OPEN) ws.close(4003, 'revoked')
        },
        (key) => directKeys.add(key),
        (key) => ws.readyState === ws.OPEN && directKeys.has(key),
        direct,
      ).catch(() => ws.terminate())
    })
    ws.once('close', () => {
      this.ctx.mobileControl.pairing.disconnect(direct)
      for (const key of directKeys) this.disposePeer(key)
    })
  }

  private async handleIncomingWireFrame(
    rawText: string,
    sendRaw: (frame: Record<string, unknown>) => void,
    closePeer?: () => void,
    onPeerCreated?: (key: string) => void,
    ownsPeer?: (key: string) => boolean,
    direct?: (frame: Record<string, unknown>) => boolean,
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
    if (type.startsWith('pair_code_')) {
      if (direct && rawText.length < 65536) this.ctx.mobileControl.pairing.receive(direct, frame)
      return
    }
    const cfg = await this.ctx.mobileControl.ensureHostConfig()

    if (type === 'pair_probe' && frame.hostId === cfg.hostId && typeof frame.requestId === 'string') {
      const { probe } = await openMobileSealedBox<{ probe: string }>(
        cfg.hostPrivKey,
        cfg.hostPubKey,
        frame.box as SealedBoxPayload,
        `pair-probe|${cfg.hostId}|${frame.requestId}`,
      )
      if (typeof probe === 'string' && /^[a-f0-9]{48}$/.test(probe)) {
        sendRaw({ type: 'pair_probed', hostId: cfg.hostId, deviceId: frame.deviceId, requestId: frame.requestId, probe })
      }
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
          box: res.box,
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
        sendRaw({
          type: 'handshake_error',
          hostId,
          deviceId,
          sessionId,
          code: 'UNKNOWN_DEVICE',
          message: '未找到该移动设备的配对记录，请重新配对。',
        })
        return
      }
      if (device.devicePubKey !== devicePubKey) {
        sendRaw({
          type: 'handshake_error',
          hostId,
          deviceId,
          sessionId,
          code: 'HANDSHAKE_FAILED',
          message: '设备身份公钥不匹配。',
        })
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
      if (this.ctx.mobileControl.findDevice(deviceId)?.status !== 'active') {
        sendRaw({
          type: 'hello_ack',
          hostId,
          deviceId,
          sessionId,
          revoked: true,
          hostPubKey: cfg.hostPubKey,
          ephemeralPubKey: hostEph.publicKeyRawB64Url,
          nonce: hostNonce,
          proof: await cipher.computeProof('host-revoked'),
        })
        return
      }
      const proof = await cipher.computeProof('host-ack')
      const key = `${deviceId}:${sessionId}`
      if (this.closed || this.peers.has(key) || this.pendingHandshakes.has(key)) return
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
      setTimeout(() => {
        if (this.pendingHandshakes.get(key) === peer) this.disposePeer(key)
      }, 15000).unref()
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
      if (!peer || !ownsPeer?.(key)) return

      const valid = await peer.cipher.verifyProof('mobile-confirm', proof)
      const device = this.ctx.mobileControl.findDevice(deviceId)
      if (this.pendingHandshakes.get(key) !== peer) return
      this.pendingHandshakes.delete(key)
      if (!valid || !device || device.status !== 'active' || !ownsPeer?.(key)) {
        this.ctx.mobileControl.releaseTunnelToken(peer.tunnelToken)
        sendRaw({
          type: 'handshake_error',
          hostId,
          deviceId,
          sessionId,
          code: 'HANDSHAKE_FAILED',
          message: '移动端握手证明校验失败或设备已吊销。',
        })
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
      if (!peer || !peer.ready || !ownsPeer?.(key)) return
      let inner: TunnelInnerMessage
      try {
        inner = await peer.cipher.decrypt(frame as unknown as EncryptedEnvelope)
      } catch {
        this.disposePeer(key)
        return
      }
      if (peer.ready && this.peers.get(key) === peer) await this.handleTunnelMessage(peer, inner)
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

  private async dispatchLoopbackRpc(peer: PeerSession, req: Extract<TunnelInnerMessage, { kind: 'rpc_req' }>): Promise<void> {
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
      ...(cleanPath === '/api/mobile/self/status' && req.method === 'GET' && req.repairCode
        ? { 'x-yss-repair-code': req.repairCode } : {}),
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
    try {
      const job = this.ctx.jobLedger.readJob(jobId, true)
      const convId = String((job.bot as Record<string, unknown> | undefined)?.conversationId ?? '')
      if (!convId || this.ctx.bots.conversation(convId).conversation.delegationIsolated) return
    } catch {
      return
    }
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
          if (!['item/agentMessage/delta', 'inputRequested', 'botWriteApproval', 'botGuiApproval'].includes(String(ev.kind)))
            continue
          const delta = (ev.payload as Record<string, unknown> | null)?.delta
          const env = await peer.cipher.encrypt({
            kind: 'job_event',
            jobId,
            event: {
              seq: ev.id,
              kind: String(ev.kind ?? ''),
              payload: ev.kind === 'item/agentMessage/delta' && typeof delta === 'string' ? { delta } : {},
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
      peer.ready = false
      void peer.cipher
        .encrypt({ kind: 'host_notice', notice: { type: 'device_revoked', reason, stoppedInFlightRounds: stopInFlightRounds } })
        .then((env) => peer.sendRaw(env as unknown as Record<string, unknown>))
        .catch(() => {
          /* reconnect verifies a signed revocation */
        })
        .finally(() => this.disposePeer(key))
    }
    for (const [key, peer] of [...this.pendingHandshakes.entries()]) {
      if (peer.deviceId !== deviceId) continue
      this.ctx.mobileControl.releaseTunnelToken(peer.tunnelToken)
      this.pendingHandshakes.delete(key)
    }
  }

  private disposePeer(key: string): void {
    this.relayPeers.delete(key)
    const peer = this.peers.get(key) ?? this.pendingHandshakes.get(key)
    this.pendingHandshakes.delete(key)
    if (!peer) return
    peer.ready = false
    peer.offChanges?.()
    for (const ctrl of peer.jobCancels.values()) ctrl.abort()
    peer.jobCancels.clear()
    this.ctx.mobileControl.releaseTunnelToken(peer.tunnelToken)
    this.peers.delete(key)
    peer.closePeer?.()
  }
}

export function createHostNonceHex(): string {
  return randomBytes(16).toString('hex')
}
