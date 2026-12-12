import {
  assertHostFingerprintMatch,
  bytesToBase64Url,
  E2eeSessionCipher,
  generateX25519KeyPair,
  HostFingerprintMismatchError,
  openSealedBox,
  randomBytes,
  randomHex,
  sealToPublicKey,
  type X25519IdentityKeyPair,
} from './crypto.js'
import type {
  MobileHostConnectionState,
  MobileRouteMode,
  MobileVerifyLevel,
  PairingQrPayload,
  PairingSealedRequest,
  PairingSealedResponse,
  RelayWireFrame,
  TunnelInnerMessage,
} from './protocol.js'

export interface MinimalWebSocket {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (ev: any) => void): void
  removeEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (ev: any) => void): void
}

export type WebSocketFactory = (url: string) => MinimalWebSocket

export interface PairedHostProfile {
  readonly hostId: string
  readonly hostAlias: string
  readonly hostPubKey: string
  readonly hostFingerprint: string
  readonly shortFingerprint: string
  readonly deviceId: string
  readonly devicePubKey: string
  readonly devicePrivKey: string
  readonly relayUrl?: string
  readonly directUrl?: string
  readonly relayToken?: string
  readonly highPrivilege: boolean
  readonly canDeliver: boolean
  readonly hostMode: 'desktop' | 'daemon'
}

export interface TunnelClientCallbacks {
  readonly onStateChange?: (state: MobileHostConnectionState, detail?: {
    readonly route?: MobileRouteMode | null
    readonly reason?: string
    readonly expectedFingerprint?: string
    readonly actualFingerprint?: string
    readonly stoppedInFlightRounds?: boolean
  }) => void
  readonly onChangesEvent?: (state: Record<string, unknown>) => void
  readonly onJobEvent?: (jobId: string, event: { seq: number; kind: string; payload: Record<string, unknown>; createdAt: string }) => void
  readonly onJobEnd?: (jobId: string, status: string, unconsumedSteers?: ReadonlyArray<{ steerId: string; requestId: string; deviceId: string; text: string; createdAt: string }>) => void
  readonly onHostNotice?: (notice: Extract<TunnelInnerMessage, { kind: 'host_notice' }>['notice']) => void
}

const WS_OPEN = 1

function defaultWebSocketFactory(url: string): MinimalWebSocket {
  const Ctor = (globalThis as unknown as { WebSocket?: new (u: string) => MinimalWebSocket }).WebSocket
  if (!Ctor) {
    throw new Error('当前环境缺少全局 WebSocket 实现，请通过 webSocketFactory 注入。')
  }
  return new Ctor(url)
}

function appendQuery(baseUrl: string, params: Record<string, string | undefined>): string {
  const u = new URL(baseUrl)
  for (const [k, v] of Object.entries(params)) {
    if (v) u.searchParams.set(k, v)
  }
  return u.toString()
}

/**
 * Executes an E2EE pairing exchange over either `directUrl` (tried first) or `relayUrl`.
 * Even the 120s one-time code and device metadata are sealed to the host's pinned X25519 public key.
 */
export async function executeE2eePairing(input: {
  readonly qr: PairingQrPayload
  readonly deviceName: string
  readonly devicePlatform: 'ios' | 'android' | 'web'
  readonly deviceKeyPair?: X25519IdentityKeyPair
  readonly relayToken?: string
  readonly pushToken?: string
  readonly pushChannel?: 'apns' | 'fcm' | 'none'
  readonly timeoutMs?: number
  readonly webSocketFactory?: WebSocketFactory
}): Promise<{ readonly profile: PairedHostProfile; readonly response: PairingSealedResponse }> {
  // Verify the QR's own hostPubKey matches its declared fingerprint before trusting it.
  await assertHostFingerprintMatch(input.qr.hostFingerprint, input.qr.hostPubKey)
  if (Date.parse(input.qr.expiresAt) <= Date.now()) {
    throw new Error('配对码已过期或失效，请在目标主机本机重新生成。')
  }
  const keyPair = input.deviceKeyPair ?? (await generateX25519KeyPair())
  const deviceId = randomHex(16)
  const requestId = randomHex(16)
  const sealedReq: PairingSealedRequest = {
    code: input.qr.code,
    deviceId,
    deviceName: input.deviceName.trim() || 'YSS 移动设备',
    devicePlatform: input.devicePlatform,
    devicePubKey: keyPair.publicKeyRawB64Url,
    deviceFingerprint: keyPair.fingerprint,
    ...(input.pushToken ? { pushToken: input.pushToken } : {}),
    ...(input.pushChannel ? { pushChannel: input.pushChannel } : {}),
  }
  const box = await sealToPublicKey(input.qr.hostPubKey, sealedReq, `pair-req|${input.qr.hostId}|${requestId}`)
  const wsFactory = input.webSocketFactory ?? defaultWebSocketFactory
  const candidates: Array<{ mode: MobileRouteMode; url: string }> = []
  if (input.qr.directUrl) candidates.push({ mode: 'direct', url: input.qr.directUrl })
  if (input.qr.relayUrl) candidates.push({ mode: 'relay', url: input.qr.relayUrl })
  const timeoutMs = input.timeoutMs ?? 8000

  let lastErr: Error | null = null
  for (const candidate of candidates) {
    try {
      const ack = await new Promise<Extract<RelayWireFrame, { type: 'pair_ack' }>>((resolve, reject) => {
        const targetUrl = appendQuery(candidate.url, {
          role: 'mobile',
          hostId: input.qr.hostId,
          deviceId,
          ...(input.relayToken ? { token: input.relayToken } : {}),
        })
        const ws = wsFactory(targetUrl)
        const timer = setTimeout(() => {
          ws.close()
          reject(new Error(`配对握手超时（${candidate.mode}）。`))
        }, timeoutMs)

        const cleanup = () => clearTimeout(timer)
        ws.addEventListener('error', () => {
          cleanup()
          reject(new Error(`无法连接配对路由（${candidate.mode}）。`))
        })
        ws.addEventListener('close', () => {
          cleanup()
          reject(new Error(`配对通道意外断开（${candidate.mode}）。`))
        })
        ws.addEventListener('open', () => {
          ws.send(
            JSON.stringify({
              type: 'mobile_bind',
              hostId: input.qr.hostId,
              deviceId,
              sessionId: requestId,
              ...(input.relayToken ? { relayToken: input.relayToken } : {}),
            } satisfies RelayWireFrame),
          )
          ws.send(
            JSON.stringify({
              type: 'pair_exchange',
              hostId: input.qr.hostId,
              deviceId,
              requestId,
              box,
            } satisfies RelayWireFrame),
          )
        })
        ws.addEventListener('message', (ev) => {
          try {
            const raw = typeof ev.data === 'string' ? ev.data : String(ev.data)
            const frame = JSON.parse(raw) as RelayWireFrame
            if (frame.type === 'pair_ack' && frame.requestId === requestId) {
              cleanup()
              ws.close(1000, 'paired')
              resolve(frame)
            } else if (frame.type === 'handshake_error') {
              cleanup()
              ws.close()
              reject(new Error(frame.message))
            }
          } catch {
            // ignore non-matching frame
          }
        })
      })

      if (!ack.box) {
        throw new Error(ack.errorMessage || '配对失败，请重试。')
      }
      const decrypted = await openSealedBox<PairingSealedResponse>(
        keyPair.privateKeyPkcs8B64Url,
        keyPair.publicKeyRawB64Url,
        ack.box,
        `pair-ack|${input.qr.hostId}|${requestId}`,
      )
      if (!decrypted.ok) {
        throw new Error(decrypted.errorMessage || '主机拒绝了本次配对请求。')
      }
      await assertHostFingerprintMatch(input.qr.hostFingerprint, decrypted.hostPubKey)
      return {
        response: decrypted,
        profile: {
          hostId: decrypted.hostId,
          hostAlias: decrypted.hostAlias,
          hostPubKey: decrypted.hostPubKey,
          hostFingerprint: decrypted.hostFingerprint,
          shortFingerprint: decrypted.shortFingerprint,
          deviceId: decrypted.deviceId,
          devicePubKey: keyPair.publicKeyRawB64Url,
          devicePrivKey: keyPair.privateKeyPkcs8B64Url,
          ...(input.qr.relayUrl ? { relayUrl: input.qr.relayUrl } : {}),
          ...(input.qr.directUrl ? { directUrl: input.qr.directUrl } : {}),
          ...(input.relayToken ? { relayToken: input.relayToken } : {}),
          highPrivilege: decrypted.highPrivilege,
          canDeliver: decrypted.canDeliver,
          hostMode: decrypted.hostMode,
        },
      }
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err))
      if (
        lastErr instanceof HostFingerprintMismatchError ||
        lastErr.message.includes('过期') ||
        lastErr.message.includes('满额') ||
        lastErr.message.includes('5 台') ||
        lastErr.message.includes('无效')
      ) {
        throw lastErr
      }
    }
  }
  throw lastErr ?? new Error('无法通过直连或自托管中继连接到目标主机。')
}

interface PendingRpc {
  resolve: (res: Extract<TunnelInnerMessage, { kind: 'rpc_res' }>) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * Dual-mode E2EE host tunnel client (direct-first, automatic fallback to self-hosted relay,
 * Fail-Closed host fingerprint pinning, lossless job-event cursor resume).
 */
export class MobileHostTunnelClient {
  private state: MobileHostConnectionState = 'host_offline'
  private activeRoute: MobileRouteMode | null = null
  private ws: MinimalWebSocket | null = null
  private cipher: E2eeSessionCipher | null = null
  private sessionId = ''
  private closedByUser = false
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private readonly pendingRpcs = new Map<string, PendingRpc>()
  private readonly jobCursors = new Map<string, number>()
  private subscribedChanges = false
  private readonly wsFactory: WebSocketFactory

  constructor(
    private profile: PairedHostProfile,
    private readonly callbacks: TunnelClientCallbacks = {},
    options: { readonly webSocketFactory?: WebSocketFactory } = {},
  ) {
    this.wsFactory = options.webSocketFactory ?? defaultWebSocketFactory
  }

  getState(): MobileHostConnectionState {
    return this.state
  }

  getActiveRoute(): MobileRouteMode | null {
    return this.activeRoute
  }

  getProfile(): PairedHostProfile {
    return this.profile
  }

  setClientOffline(offline: boolean): void {
    if (offline) {
      this.teardownSocket()
      this.transition('client_offline', { route: null, reason: '当前手机无网络连接' })
    } else if (this.state === 'client_offline' && !this.closedByUser) {
      void this.connect()
    }
  }

  async connect(preferredRoute?: MobileRouteMode): Promise<void> {
    this.closedByUser = false
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    const routes: Array<{ mode: MobileRouteMode; url: string }> = []
    if (preferredRoute === 'relay') {
      if (this.profile.relayUrl) routes.push({ mode: 'relay', url: this.profile.relayUrl })
      if (this.profile.directUrl) routes.push({ mode: 'direct', url: this.profile.directUrl })
    } else {
      if (this.profile.directUrl) routes.push({ mode: 'direct', url: this.profile.directUrl })
      if (this.profile.relayUrl) routes.push({ mode: 'relay', url: this.profile.relayUrl })
    }
    if (routes.length === 0) {
      this.transition('host_offline', { route: null, reason: '主机未配置直连或中继地址。' })
      return
    }
    this.transition(this.state === 'online' ? 'reconnecting' : 'connecting', { route: null })

    for (const candidate of routes) {
      try {
        await this.connectRoute(candidate.mode, candidate.url)
        return
      } catch (err) {
        if (err instanceof HostFingerprintMismatchError) {
          this.closedByUser = true
          this.transition('fingerprint_mismatch', {
            route: null,
            reason: err.message,
            expectedFingerprint: err.expectedFingerprint,
            actualFingerprint: err.actualFingerprint,
          })
          return
        }
        const msg = err instanceof Error ? err.message : String(err)
        if (msg.includes('REVOKED')) {
          this.closedByUser = true
          this.transition('host_revoked', { route: null, reason: msg })
          return
        }
      }
    }
    this.transition('host_offline', { route: null, reason: '目标主机当前离线或不可达。' })
  }

  disconnect(): void {
    this.closedByUser = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.teardownSocket()
  }

  async request<T = unknown>(input: {
    readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
    readonly path: string
    readonly body?: unknown
    readonly verifyLevel?: MobileVerifyLevel
    readonly verifyAttestationId?: string
    readonly verifyMethod?: 'biometric_l2_window' | 'biometric_l3_single' | 'none'
    readonly requestId?: string
    readonly timeoutMs?: number
  }): Promise<{ readonly status: number; readonly body: T; readonly bodyBase64?: string; readonly contentType?: string }> {
    if (this.state !== 'online' || !this.cipher || !this.ws || this.ws.readyState !== WS_OPEN) {
      throw new Error(
        this.state === 'client_offline'
          ? '当前手机无网络连接。'
          : this.state === 'host_revoked'
            ? '当前设备已被目标主机吊销。'
            : this.state === 'fingerprint_mismatch'
              ? '目标主机公钥指纹异常，连接已阻断。'
              : '目标主机当前离线或正在重连。',
      )
    }
    const id = randomHex(12)
    const msg: TunnelInnerMessage = {
      kind: 'rpc_req',
      id,
      method: input.method,
      path: input.path,
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(input.verifyLevel ? { verifyLevel: input.verifyLevel } : {}),
      ...(input.verifyAttestationId ? { verifyAttestationId: input.verifyAttestationId } : {}),
      ...(input.verifyMethod ? { verifyMethod: input.verifyMethod } : {}),
      ...(input.requestId ? { requestId: input.requestId } : {}),
    }
    const envelope = await this.cipher.encrypt(msg)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(id)
        reject(new Error('REQUEST_TIMEOUT'))
      }, input.timeoutMs ?? 15000)
      this.pendingRpcs.set(id, {
        resolve: (res) => {
          resolve({
            status: res.status,
            body: res.body as T,
            ...(res.bodyBase64 ? { bodyBase64: res.bodyBase64 } : {}),
            ...(res.contentType ? { contentType: res.contentType } : {}),
          })
        },
        reject,
        timer,
      })
      this.ws!.send(JSON.stringify(envelope))
    })
  }

  async subscribeChanges(): Promise<void> {
    this.subscribedChanges = true
    if (this.state === 'online') {
      await this.sendEncrypted({ kind: 'sub_changes' })
    }
  }

  async subscribeJob(jobId: string, after?: number): Promise<void> {
    const cursor = after ?? this.jobCursors.get(jobId) ?? 0
    this.jobCursors.set(jobId, cursor)
    if (this.state === 'online') {
      await this.sendEncrypted({ kind: 'sub_job', jobId, after: cursor })
    }
  }

  async unsubscribeJob(jobId: string): Promise<void> {
    this.jobCursors.delete(jobId)
    if (this.state === 'online') {
      await this.sendEncrypted({ kind: 'unsub_job', jobId })
    }
  }

  private async sendEncrypted(msg: TunnelInnerMessage): Promise<void> {
    if (!this.cipher || !this.ws || this.ws.readyState !== WS_OPEN) return
    const env = await this.cipher.encrypt(msg)
    this.ws.send(JSON.stringify(env))
  }

  private transition(
    next: MobileHostConnectionState,
    detail?: Parameters<NonNullable<TunnelClientCallbacks['onStateChange']>>[1],
  ): void {
    this.state = next
    this.callbacks.onStateChange?.(next, detail)
  }

  private teardownSocket(): void {
    const old = this.ws
    this.ws = null
    this.cipher = null
    this.activeRoute = null
    if (old) {
      try {
        old.close()
      } catch {
        // ignore
      }
    }
    for (const [id, pending] of this.pendingRpcs) {
      clearTimeout(pending.timer)
      pending.reject(new Error('TUNNEL_DISCONNECTED'))
      this.pendingRpcs.delete(id)
    }
  }

  private async connectRoute(mode: MobileRouteMode, baseUrl: string): Promise<void> {
    this.teardownSocket()
    const sessionId = randomHex(16)
    const eph = await generateX25519KeyPair()
    const clientNonce = bytesToBase64Url(randomBytes(24))
    const targetUrl = appendQuery(baseUrl, {
      role: 'mobile',
      hostId: this.profile.hostId,
      deviceId: this.profile.deviceId,
      ...(this.profile.relayToken ? { token: this.profile.relayToken } : {}),
    })

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const ws = this.wsFactory(targetUrl)
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          ws.close()
          reject(new Error(`连接超时（${mode}）`))
        }
      }, 6000)

      const failOnce = (err: Error) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          try {
            ws.close()
          } catch {
            // ignore
          }
          reject(err)
        }
      }

      let pendingCipher: E2eeSessionCipher | null = null

      ws.addEventListener('error', () => failOnce(new Error(`路由不可达（${mode}）`)))
      ws.addEventListener('close', () => {
        if (!settled) {
          failOnce(new Error(`连接关闭（${mode}）`))
          return
        }
        if (this.ws === ws) {
          this.teardownSocket()
          if (!this.closedByUser && this.state !== 'client_offline' && this.state !== 'host_revoked' && this.state !== 'fingerprint_mismatch') {
            this.transition('reconnecting', { route: null, reason: '连接中断，正在自动切换路由重连…' })
            this.reconnectTimer = setTimeout(() => {
              void this.connect()
            }, 1500)
          }
        }
      })

      ws.addEventListener('open', () => {
        ws.send(
          JSON.stringify({
            type: 'mobile_bind',
            hostId: this.profile.hostId,
            deviceId: this.profile.deviceId,
            sessionId,
            ...(this.profile.relayToken ? { relayToken: this.profile.relayToken } : {}),
          } satisfies RelayWireFrame),
        )
        ws.send(
          JSON.stringify({
            type: 'hello',
            hostId: this.profile.hostId,
            deviceId: this.profile.deviceId,
            sessionId,
            devicePubKey: this.profile.devicePubKey,
            ephemeralPubKey: eph.publicKeyRawB64Url,
            nonce: clientNonce,
          } satisfies RelayWireFrame),
        )
      })

      ws.addEventListener('message', (ev) => {
        void (async () => {
          const raw = typeof ev.data === 'string' ? ev.data : String(ev.data)
          const frame = JSON.parse(raw) as RelayWireFrame

          if (frame.type === 'host_status' && !frame.online) {
            if (!settled) failOnce(new Error('HOST_OFFLINE'))
            else {
              this.teardownSocket()
              this.transition('host_offline', { route: null, reason: '目标主机已离线。' })
            }
            return
          }

          if (frame.type === 'revoked') {
            this.closedByUser = true
            this.teardownSocket()
            this.transition('host_revoked', {
              route: null,
              reason: frame.reason,
              stoppedInFlightRounds: frame.stoppedInFlightRounds,
            })
            if (!settled) failOnce(new Error(`REVOKED: ${frame.reason}`))
            return
          }

          if (frame.type === 'handshake_error') {
            failOnce(new Error(`${frame.code}: ${frame.message}`))
            return
          }

          if (frame.type === 'hello_ack' && frame.sessionId === sessionId) {
            // Fail-Closed host public key fingerprint check BEFORE deriving session keys!
            await assertHostFingerprintMatch(this.profile.hostFingerprint, frame.hostPubKey)
            pendingCipher = await E2eeSessionCipher.create({
              role: 'mobile',
              hostId: this.profile.hostId,
              deviceId: this.profile.deviceId,
              sessionId,
              localStaticPrivateKeyPkcs8B64Url: this.profile.devicePrivKey,
              remoteStaticPublicKeyRawB64Url: frame.hostPubKey,
              localEphemeralPrivateKeyPkcs8B64Url: eph.privateKeyPkcs8B64Url,
              remoteEphemeralPublicKeyRawB64Url: frame.ephemeralPubKey,
              hostPublicKeyRawB64Url: frame.hostPubKey,
              devicePublicKeyRawB64Url: this.profile.devicePubKey,
              clientEphemeralPublicKeyRawB64Url: eph.publicKeyRawB64Url,
              hostEphemeralPublicKeyRawB64Url: frame.ephemeralPubKey,
              clientNonceB64Url: clientNonce,
              hostNonceB64Url: frame.nonce,
            })
            const ok = await pendingCipher.verifyHandshakeProof('host-ack', frame.proof)
            if (!ok) {
              throw new Error('主机端到端握手身份证明校验失败。')
            }
            const confirmProof = await pendingCipher.computeHandshakeProof('mobile-confirm')
            ws.send(
              JSON.stringify({
                type: 'hello_confirm',
                hostId: this.profile.hostId,
                deviceId: this.profile.deviceId,
                sessionId,
                proof: confirmProof,
              } satisfies RelayWireFrame),
            )
            return
          }

          if (frame.type === 'handshake_ready' && frame.sessionId === sessionId && pendingCipher) {
            settled = true
            clearTimeout(timer)
            this.ws = ws
            this.cipher = pendingCipher
            this.sessionId = sessionId
            this.activeRoute = mode
            this.profile = {
              ...this.profile,
              hostAlias: frame.hostAlias,
              highPrivilege: frame.highPrivilege,
              canDeliver: frame.canDeliver,
              hostMode: frame.hostMode,
            }
            this.transition('online', { route: mode })
            // Seamlessly resume subscriptions with saved cursors
            if (this.subscribedChanges) {
              await this.sendEncrypted({ kind: 'sub_changes' })
            }
            for (const [jobId, after] of this.jobCursors) {
              await this.sendEncrypted({ kind: 'sub_job', jobId, after })
            }
            resolve()
            return
          }

          if (frame.type === 'cipher' && this.cipher) {
            const inner = await this.cipher.decrypt<TunnelInnerMessage>(frame)
            this.handleInnerMessage(inner)
          }
        })().catch((err) => {
          failOnce(err instanceof Error ? err : new Error(String(err)))
        })
      })
    })
  }

  private handleInnerMessage(msg: TunnelInnerMessage): void {
    switch (msg.kind) {
      case 'rpc_res': {
        const pending = this.pendingRpcs.get(msg.id)
        if (pending) {
          clearTimeout(pending.timer)
          this.pendingRpcs.delete(msg.id)
          pending.resolve(msg)
        }
        break
      }
      case 'changes_event':
        this.callbacks.onChangesEvent?.(msg.state)
        break
      case 'job_event': {
        const prev = this.jobCursors.get(msg.jobId) ?? 0
        if (msg.event.seq > prev) {
          this.jobCursors.set(msg.jobId, msg.event.seq)
          this.callbacks.onJobEvent?.(msg.jobId, msg.event)
        }
        break
      }
      case 'job_end':
        this.jobCursors.delete(msg.jobId)
        this.callbacks.onJobEnd?.(msg.jobId, msg.status, msg.unconsumedSteers)
        break
      case 'host_notice':
        if (msg.notice.type === 'l3_grant_changed') {
          this.profile = { ...this.profile, highPrivilege: msg.notice.highPrivilege }
        } else if (msg.notice.type === 'device_revoked') {
          this.closedByUser = true
          this.teardownSocket()
          this.transition('host_revoked', {
            route: null,
            reason: msg.notice.reason,
            stoppedInFlightRounds: msg.notice.stoppedInFlightRounds,
          })
        }
        this.callbacks.onHostNotice?.(msg.notice)
        break
      case 'ping':
        void this.sendEncrypted({ kind: 'pong', ts: msg.ts })
        break
      default:
        break
    }
  }
}
