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
import { parseMobileEndpoint } from './protocol.js'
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
  readonly relayGrant?: string
  readonly relayUnavailable?: string
  readonly highPrivilege: boolean
  readonly canDeliver: boolean
  readonly hostMode: 'desktop' | 'daemon'
}

export interface TunnelClientCallbacks {
  readonly onStateChange?: (
    state: MobileHostConnectionState,
    detail?: {
      readonly route?: MobileRouteMode | null
      readonly reason?: string
      readonly expectedFingerprint?: string
      readonly actualFingerprint?: string
      readonly stoppedInFlightRounds?: boolean
    },
  ) => void
  readonly onChangesEvent?: (state: Record<string, unknown>) => void
  readonly onJobEvent?: (
    jobId: string,
    event: { seq: number; kind: string; payload: Record<string, unknown>; createdAt: string },
  ) => void
  readonly onJobEnd?: (
    jobId: string,
    status: string,
    unconsumedSteers?: ReadonlyArray<{
      steerId: string
      requestId: string
      deviceId: string
      text: string
      createdAt: string
    }>,
  ) => void
  readonly onHostNotice?: (notice: Extract<TunnelInnerMessage, { kind: 'host_notice' }>['notice']) => void
}

export function relayCloseMessage(reason: unknown): string | undefined {
  switch (reason) {
    case 'monthly_quota': return '公共中继本月流量已用完，请使用私网或自定义中继。'
    case 'rate_limited': return '尝试过于频繁，请稍后再试。'
    case 'relay_busy':
    case 'host_capacity': return '公共中继已满，请稍后重试或改用私网。'
    case 'device_capacity': return '主机设备连接已满，请检查工作台的设备列表。'
  }
}

export class RelayUnavailableError extends Error {}

const WS_OPEN = 1

function defaultWebSocketFactory(url: string): MinimalWebSocket {
  const Ctor = (globalThis as unknown as { WebSocket?: new (u: string) => MinimalWebSocket }).WebSocket
  if (!Ctor) {
    throw new Error('当前环境缺少全局 WebSocket 实现，请通过 webSocketFactory 注入。')
  }
  return new Ctor(url)
}

export class PairingRejectedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PairingRejectedError'
  }
}

function checkExpiry(qr: PairingQrPayload) {
  const expiry = Date.parse(qr.expiresAt)
  if (!Number.isFinite(expiry) || expiry <= Date.now()) {
    throw new PairingRejectedError('配对码已过期或失效，请在目标主机本机重新生成。')
  }
}

/** Build a candidate only. Persist it AFTER an authenticated self/status from this exact device. */
export async function repairHostProfile(profile: PairedHostProfile, qr: PairingQrPayload): Promise<PairedHostProfile> {
  checkExpiry(qr)
  if (qr.hostId !== profile.hostId || qr.repairDeviceId !== profile.deviceId || qr.deviceId !== profile.deviceId) {
    throw new PairingRejectedError('修复码不属于原主机的这台设备，请在原工作台重新生成。')
  }
  await assertHostFingerprintMatch(profile.hostFingerprint, qr.hostPubKey)
  await assertHostFingerprintMatch(qr.hostFingerprint, qr.hostPubKey)
  if (profile.hostPubKey !== qr.hostPubKey)
    throw new HostFingerprintMismatchError(profile.hostFingerprint, qr.hostFingerprint)
  return {
    ...profile,
    relayToken: undefined,
    relayGrant: qr.relayGrant,
    relayUrl: qr.relayUrl,
    directUrl: qr.directUrl,
    relayUnavailable: qr.relayUnavailable,
  }
}

interface PairingInput {
  readonly qr: PairingQrPayload
  readonly deviceName: string
  readonly devicePlatform: 'ios' | 'android' | 'web'
  readonly deviceKeyPair?: X25519IdentityKeyPair
  /** Deprecated. The desktop alone holds the relay's shared secret. */
  readonly relayToken?: string
  readonly pushToken?: string
  readonly pushChannel?: 'apns' | 'fcm' | 'none'
  readonly timeoutMs?: number
  readonly webSocketFactory?: WebSocketFactory
  readonly beforeExchange?: (profile: PairedHostProfile) => Promise<void>
}

function endpoint(url: string, hostId: string, deviceId: string) {
  const u = parseMobileEndpoint(url)
  u.searchParams.set('role', 'mobile')
  u.searchParams.set('hostId', hostId)
  u.searchParams.set('deviceId', deviceId)
  return u.toString()
}

function bind(profile: PairedHostProfile, mode: MobileRouteMode, sessionId: string): RelayWireFrame {
  return {
    type: 'mobile_bind',
    hostId: profile.hostId,
    deviceId: profile.deviceId,
    sessionId,
    ...(mode === 'relay' && profile.relayGrant ? { relayGrant: profile.relayGrant } : {}),
  }
}

export async function executeE2eePairing(input: PairingInput): Promise<{
  readonly profile: PairedHostProfile
  readonly response: PairingSealedResponse
  readonly route: MobileRouteMode
}> {
  const { qr } = input
  if (qr.repairDeviceId) throw new PairingRejectedError('修复码只能更新原设备，不能用于登记。')
  await assertHostFingerprintMatch(qr.hostFingerprint, qr.hostPubKey)
  checkExpiry(qr)
  const keys = input.deviceKeyPair ?? (await generateX25519KeyPair())
  const deviceId = qr.deviceId || randomHex(16)
  const requestId = randomHex(16)
  const challenge = randomHex(24)
  const profile: PairedHostProfile = {
    hostId: qr.hostId,
    hostAlias: qr.hostAlias,
    hostPubKey: qr.hostPubKey,
    hostFingerprint: qr.hostFingerprint,
    shortFingerprint: qr.shortFingerprint,
    deviceId,
    devicePubKey: keys.publicKeyRawB64Url,
    devicePrivKey: keys.privateKeyPkcs8B64Url,
    relayUrl: qr.relayUrl,
    directUrl: qr.directUrl,
    relayGrant: qr.relayGrant,
    relayUnavailable: qr.relayUnavailable,
    highPrivilege: false,
    canDeliver: false,
    hostMode: 'desktop',
  }
  const request: PairingSealedRequest = {
    code: qr.code,
    deviceId,
    deviceName: input.deviceName.trim() || 'YSS 移动设备',
    devicePlatform: input.devicePlatform,
    devicePubKey: profile.devicePubKey,
    deviceFingerprint: keys.fingerprint,
    pushToken: input.pushToken,
    pushChannel: input.pushChannel,
    challenge,
  }
  const box = await sealToPublicKey(qr.hostPubKey, request, `pair-req|${qr.hostId}|${requestId}`)
  const factory = input.webSocketFactory ?? defaultWebSocketFactory
  const routes: MobileRouteMode[] = []
  if (qr.directUrl) routes.push('direct')
  if (qr.relayUrl) routes.push('relay')
  let failure = new Error('没有可用的主机地址。')
  // Probe the pinned host without sending the one-use code. After send, never redeem on another route.
  for (const route of routes) {
    const probe = randomHex(24)
    const proofBox = qr.deviceId
      ? await sealToPublicKey(qr.hostPubKey, { probe }, `pair-probe|${qr.hostId}|${requestId}`)
      : null
    let sent = false
    let staged = false
    try {
      const ws = factory(endpoint((route === 'direct' ? qr.directUrl : qr.relayUrl)!, qr.hostId, deviceId))
      const ack = await new Promise<Extract<RelayWireFrame, { type: 'pair_ack' }>>((resolve, reject) => {
        let done = false
        let sending = false
        let saving = false
        let closedDuringSave = false
        const timeout = input.timeoutMs ?? 8000
        let timer = setTimeout(
          () => fail(new Error('未能核对主机身份。')),
          routes.length > 1 && route === 'direct' ? Math.min(timeout, 1800) : timeout,
        )
        function close() {
          done = true
          clearTimeout(timer)
          try {
            ws.close()
          } catch {
            /* already closed */
          }
        }
        function fail(err: Error) {
          if (done) return
          if (saving) {
            closedDuringSave = true
            return
          }
          close()
          reject(err)
        }
        async function exchange() {
          if (done || sending) return
          sending = true
          clearTimeout(timer)
          checkExpiry(qr)
          staged = true
          // Let storage finish before the caller removes its staged identity. No
          // registration was sent if this socket closed during the write.
          saving = true
          try {
            await input.beforeExchange?.(profile)
          } finally {
            saving = false
          }
          if (closedDuringSave || ws.readyState !== WS_OPEN) {
            throw new PairingRejectedError('保存期间连接中断，配对尚未提交。请核对网络后重试。')
          }
          checkExpiry(qr)
          sent = true
          timer = setTimeout(() => fail(new Error('登记结果待核实，请查询原设备。')), timeout)
          ws.send(JSON.stringify({ type: 'pair_exchange', hostId: qr.hostId, deviceId, requestId, box }))
        }
        ws.addEventListener('close', (ev) => {
          const message = route === 'relay' && relayCloseMessage(ev.reason)
          fail(message ? new RelayUnavailableError(message) : new Error('配对通道已断开。'))
        })
        ws.addEventListener('error', () => fail(new Error('配对路径不可达。')))
        ws.addEventListener('open', () => {
          if (done) return
          try {
            ws.send(JSON.stringify(bind(profile, route, requestId)))
            if (proofBox)
              ws.send(JSON.stringify({ type: 'pair_probe', hostId: qr.hostId, deviceId, requestId, box: proofBox }))
          } catch {
            fail(new Error('无法验证配对通道。'))
          }
        })
        ws.addEventListener('message', (ev) => {
          if (done) return
          let frame
          try {
            frame = JSON.parse(String(ev.data))
          } catch {
            return
          }
          if (frame?.hostId !== qr.hostId) return
          if (frame.type === 'host_status' && !frame.online) return fail(new Error('主机离线。'))
          if (
            (!proofBox && frame.type === 'host_status' && frame.online) ||
            (proofBox && frame.type === 'pair_probed' && frame.requestId === requestId && frame.probe === probe)
          ) {
            void exchange().catch(fail)
          } else if (sent && frame.type === 'pair_ack' && frame.requestId === requestId && frame.deviceId === deviceId) {
            close()
            resolve(frame)
          }
        })
      })
      if (!ack.box) throw new Error('未获可验证的登记结果，请核对原设备。')
      const response = await openSealedBox<PairingSealedResponse>(
        profile.devicePrivKey,
        profile.devicePubKey,
        ack.box,
        `pair-ack|${qr.hostId}|${requestId}`,
      )
      if (qr.deviceId && response.challenge !== challenge) throw new Error('原登记回执无法确认。')
      if (!response.ok) throw new PairingRejectedError(response.errorMessage || '原主机已拒绝配对。')
      await assertHostFingerprintMatch(qr.hostFingerprint, response.hostPubKey)
      if (response.hostId !== qr.hostId || response.deviceId !== deviceId || response.hostPubKey !== qr.hostPubKey)
        throw new Error('登记回执目标不符。')
      return {
        profile: { ...profile, hostAlias: response.hostAlias, hostMode: response.hostMode, canDeliver: response.canDeliver },
        response,
        route,
      }
    } catch (err) {
      if (sent || staged || err instanceof PairingRejectedError || err instanceof HostFingerprintMismatchError) throw err
      failure = err instanceof Error ? err : new Error('配对失败。')
    }
  }
  throw failure
}

class VerifiedRevocation extends Error {}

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

  updateProfile(next: PairedHostProfile): void {
    if (
      next.hostId !== this.profile.hostId ||
      next.deviceId !== this.profile.deviceId ||
      next.devicePubKey !== this.profile.devicePubKey ||
      next.hostPubKey !== this.profile.hostPubKey ||
      next.hostFingerprint !== this.profile.hostFingerprint ||
      next.devicePrivKey !== this.profile.devicePrivKey
    ) {
      throw new Error('禁止跨设备或主机替换身份。')
    }
    this.profile = { ...next, relayToken: undefined }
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

  private generation = 0
  private connecting?: Promise<void>
  private cancelProbe?: () => void
  private failures = 0

  private stopAttempts(): void {
    this.generation++
    this.connecting = undefined
    this.cancelProbe?.()
    this.cancelProbe = undefined
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }

  private blocked(): boolean {
    return this.state === 'host_revoked' || this.state === 'fingerprint_mismatch'
  }

  setClientOffline(offline: boolean): void {
    if (this.blocked()) return
    if (offline) {
      this.stopAttempts()
      this.teardownSocket()
      this.transition('client_offline', { route: null, reason: '当前手机无网络连接' })
    } else if (this.state === 'client_offline' && !this.closedByUser) {
      void this.connect()
    }
  }

  private retryLater() {
    if (this.closedByUser || this.reconnectTimer || this.blocked() || this.state === 'client_offline') return
    const delay = Math.min(30000, 1000 * 2 ** Math.min(5, this.failures++))
    this.reconnectTimer = setTimeout(
      () => {
        this.reconnectTimer = null
        void this.connect()
      },
      delay + Math.random() * delay * 0.2,
    )
  }

  connect(preferredRoute?: MobileRouteMode): Promise<void> {
    if (this.blocked()) return Promise.resolve()
    if (this.connecting) return this.connecting
    this.closedByUser = false
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    const generation = ++this.generation
    const attempt = Promise.resolve()
      .then(() => this.tryRoutes(preferredRoute, generation))
      .finally(() => {
        if (this.connecting === attempt) this.connecting = undefined
      })
    this.connecting = attempt
    return attempt
  }

  private async tryRoutes(preferred: MobileRouteMode | undefined, generation: number) {
    if (this.generation !== generation) return
    const order: MobileRouteMode[] = preferred === 'relay' ? ['relay', 'direct'] : ['direct', 'relay']
    const routes = order.filter((mode) => (mode === 'relay' ? this.profile.relayUrl : this.profile.directUrl))
    if (!routes.length) {
      this.transition('host_offline', { route: null, reason: '主机未配置直连或中继地址。' })
      return
    }
    let failure = '目标主机暂不可达，正在自动重试。'
    if (!this.ws) this.transition('connecting', { route: null })
    for (const mode of routes) {
      if (generation !== this.generation) return
      try {
        const url = mode === 'relay' ? this.profile.relayUrl : this.profile.directUrl
        if (!url) continue
        await this.connectRoute(mode, url, generation, routes.length > 1 && mode === 'direct' ? 2200 : 6500)
        return
      } catch (err) {
        if (generation !== this.generation) return
        if (err instanceof RelayUnavailableError) {
          failure = err.message
        } else if (err instanceof Error && (err.name === 'SecurityError' || err.message === 'ROUTE_DENIED')) {
          failure = '连接被安全策略或接入规则拒绝，请在工作台核对授权和网络设置。'
        } else if (err instanceof Error && err.message === 'TLS_FAILED') {
          failure = '安全连接失败，请核对中继证书和地址。'
        }
        if (err instanceof HostFingerprintMismatchError) {
          this.disconnect()
          this.transition('fingerprint_mismatch', {
            route: null,
            reason: err.message,
            expectedFingerprint: err.expectedFingerprint,
            actualFingerprint: err.actualFingerprint,
          })
          return
        }
        if (err instanceof VerifiedRevocation) {
          this.disconnect()
          this.transition('host_revoked', { route: null, reason: '原主机已确认撤销此设备。' })
          return
        }
      }
    }
    if (generation !== this.generation) return
    if (this.ws && this.state === 'online') {
      try {
        const result = await this.request({ method: 'GET', path: '/api/mobile/self/status', timeoutMs: 2500 })
        if (result.status === 200) return
      } catch {
        /* old channel is no longer healthy */
      }
      if (generation !== this.generation) return
    }
    this.teardownSocket()
    this.transition('host_offline', { route: null, reason: failure })
    this.retryLater()
  }

  disconnect(): void {
    this.closedByUser = true
    this.stopAttempts()
    this.teardownSocket()
    if (!this.blocked()) this.state = 'host_offline'
  }

  async request<T = unknown>(input: {
    readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
    readonly path: string
    readonly body?: unknown
    readonly repairCode?: string
    readonly verifyLevel?: MobileVerifyLevel
    readonly verifyAttestationId?: string
    readonly verifyMethod?: 'biometric_l2_window' | 'biometric_l3_single' | 'none'
    readonly requestId?: string
    readonly timeoutMs?: number
    readonly priority?: 'background'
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
      ...(input.repairCode && input.method === 'GET' && input.path === '/api/mobile/self/status'
        ? { repairCode: input.repairCode } : {}),
      ...(input.verifyLevel ? { verifyLevel: input.verifyLevel } : {}),
      ...(input.verifyAttestationId ? { verifyAttestationId: input.verifyAttestationId } : {}),
      ...(input.verifyMethod ? { verifyMethod: input.verifyMethod } : {}),
      ...(input.requestId ? { requestId: input.requestId } : {}),
    }
    const ws = this.ws
    const cipher = this.cipher
    // Defer only before assigning a sequence. Interactive RPCs can enter the
    // cipher queue first, without reordering ciphertext already in flight.
    if (input.priority === 'background') {
      await new Promise(resolve=>setTimeout(resolve, 8))
      if(ws!==this.ws || cipher!==this.cipher) throw Error('TUNNEL_DISCONNECTED')
    }
    const envelope = await cipher.encrypt(msg)
    if (ws !== this.ws || cipher !== this.cipher || ws.readyState !== WS_OPEN) throw new Error('TUNNEL_DISCONNECTED')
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
      try {
        ws.send(JSON.stringify(envelope))
      } catch (err) {
        clearTimeout(timer)
        this.pendingRpcs.delete(id)
        reject(err)
      }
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
    const ws = this.ws
    const env = await this.cipher.encrypt(msg)
    if (ws === this.ws && ws.readyState === WS_OPEN) ws.send(JSON.stringify(env))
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

  private async connectRoute(mode: MobileRouteMode, baseUrl: string, generation: number, timeoutMs: number): Promise<void> {
    const profile = this.profile
    const { hostId, deviceId } = profile
    const sessionId = randomHex(16)
    const eph = await generateX25519KeyPair()
    if (this.generation !== generation) throw new Error('CANCELLED')
    const clientNonce = bytesToBase64Url(randomBytes(24))
    const probeId = randomHex(12)
    await new Promise<void>((resolve, reject) => {
      const ws = this.wsFactory(endpoint(baseUrl, hostId, deviceId))
      let cipher: E2eeSessionCipher | undefined
      let verifying = false
      let settled = false
      let inbound = Promise.resolve()
      const timer = setTimeout(() => fail(new Error('连接或主机自查超时。')), timeoutMs)
      const cancel = () => fail(new Error('CANCELLED'))
      this.cancelProbe = cancel
      const clear = () => {
        settled = true
        clearTimeout(timer)
        if (this.cancelProbe === cancel) this.cancelProbe = undefined
      }
      const fail = (err: Error) => {
        if (!settled) {
          clear()
          try {
            ws.close()
          } catch {
            /* already closed */
          }
          reject(err)
        } else if (this.ws === ws) {
          this.teardownSocket()
          if (!this.closedByUser && !this.blocked() && this.state !== 'client_offline') {
            this.transition('reconnecting', { route: null, reason: err instanceof RelayUnavailableError ? err.message : '主机连接已中断，正在恢复。' })
            this.retryLater()
          }
        }
      }
      const current = () => (settled ? this.ws === ws : generation === this.generation)
      const send = (frame: unknown) => {
        if (!current() || ws.readyState !== WS_OPEN) throw new Error('CANCELLED')
        ws.send(JSON.stringify(frame))
      }
      ws.addEventListener('error', () => fail(new Error('路径不可达。')))
      ws.addEventListener('close', (ev) => {
        const reason = mode === 'relay' && relayCloseMessage(ev.reason)
        fail(reason ? new RelayUnavailableError(reason)
          : new Error(ev.code === 1008 ? 'ROUTE_DENIED' : ev.code === 1015 ? 'TLS_FAILED' : '连接关闭。'))
      })
      ws.addEventListener('open', () => {
        try {
          send(bind(profile, mode, sessionId))
          send({
            type: 'hello',
            hostId,
            deviceId,
            sessionId,
            devicePubKey: profile.devicePubKey,
            ephemeralPubKey: eph.publicKeyRawB64Url,
            nonce: clientNonce,
          })
        } catch {
          fail(new Error('握手失败。'))
        }
      })
      // The relay can fan out stale packets. Only decrypt our own session, in wire order.
      ws.addEventListener('message', (ev) => {
        inbound = inbound
          .then(async () => {
            if (!current()) return
            const frame = JSON.parse(String(ev.data)) as RelayWireFrame
            if (!('hostId' in frame) || frame.hostId !== hostId) return
            if (frame.type === 'host_status' && !frame.online) throw new Error('HOST_OFFLINE')
            // An unauthenticated outer notice is never evidence to delete local credentials.
            if (frame.type === 'revoked') throw new Error('需向原主机核对授权。')
            if (!('sessionId' in frame) || frame.sessionId !== sessionId || frame.deviceId !== deviceId) return
            if (frame.type === 'handshake_error') throw new Error('主机握手失败。')
            if (!settled && frame.type === 'hello_ack' && !cipher) {
              await assertHostFingerprintMatch(profile.hostFingerprint, frame.hostPubKey)
              if (profile.hostPubKey !== frame.hostPubKey)
                throw new HostFingerprintMismatchError(profile.hostFingerprint, '主机公钥不符')
              cipher = await E2eeSessionCipher.create({
                role: 'mobile',
                hostId,
                deviceId,
                sessionId,
                localStaticPrivateKeyPkcs8B64Url: profile.devicePrivKey,
                remoteStaticPublicKeyRawB64Url: frame.hostPubKey,
                localEphemeralPrivateKeyPkcs8B64Url: eph.privateKeyPkcs8B64Url,
                remoteEphemeralPublicKeyRawB64Url: frame.ephemeralPubKey,
                hostPublicKeyRawB64Url: frame.hostPubKey,
                devicePublicKeyRawB64Url: profile.devicePubKey,
                clientEphemeralPublicKeyRawB64Url: eph.publicKeyRawB64Url,
                hostEphemeralPublicKeyRawB64Url: frame.ephemeralPubKey,
                clientNonceB64Url: clientNonce,
                hostNonceB64Url: frame.nonce,
              })
              if (!(await cipher.verifyHandshakeProof(frame.revoked ? 'host-revoked' : 'host-ack', frame.proof))) {
                throw new HostFingerprintMismatchError(profile.hostFingerprint, '主机未能证明身份')
              }
              if (frame.revoked) throw new VerifiedRevocation()
              send({
                type: 'hello_confirm',
                hostId,
                deviceId,
                sessionId,
                proof: await cipher.computeHandshakeProof('mobile-confirm'),
              })
              return
            }
            if (!cipher) return
            if (frame.type === 'handshake_ready' && !settled && !verifying) {
              verifying = true
              send(await cipher.encrypt({ kind: 'rpc_req', id: probeId, method: 'GET', path: '/api/mobile/self/status' }))
              return
            }
            if (frame.type !== 'cipher') return
            const inner = await cipher.decrypt<TunnelInnerMessage>(frame)
            if (!current()) return
            if (settled) {
              this.handleInnerMessage(inner)
              return
            }
            if (inner.kind === 'host_notice' && inner.notice.type === 'device_revoked') throw new VerifiedRevocation()
            if (!verifying || inner.kind !== 'rpc_res' || inner.id !== probeId) return
            const status = inner.body as {
              hostId?: string
              hostAlias?: string
              hostMode?: string
              canDeliver?: boolean
              device?: { deviceId?: string; highPrivilege?: boolean }
            }
            if (inner.status !== 200 || status?.hostId !== hostId || status?.device?.deviceId !== deviceId)
              throw new Error('主机未确认本设备。')
            // Commit the new route only after an authenticated self-read.
            clear()
            this.teardownSocket()
            this.ws = ws
            this.cipher = cipher
            this.activeRoute = mode
            this.failures = 0
            if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
            this.reconnectTimer = null
            this.profile = {
              ...this.profile,
              hostAlias: status.hostAlias || profile.hostAlias,
              highPrivilege: status.device.highPrivilege === true,
              canDeliver: status.canDeliver === true,
              hostMode: status.hostMode === 'daemon' ? 'daemon' : 'desktop',
            }
            resolve()
            this.transition('online', { route: mode })
            if (this.subscribedChanges) await this.sendEncrypted({ kind: 'sub_changes' })
            for (const [jobId, after] of this.jobCursors) await this.sendEncrypted({ kind: 'sub_job', jobId, after })
          })
          .catch((err) => fail(err instanceof Error ? err : new Error('无效握手响应。')))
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
          this.disconnect()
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
