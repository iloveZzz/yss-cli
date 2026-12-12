import { hostname } from 'node:os'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { WorkbenchError } from '../../protocol.js'
import {
  computeX25519Fingerprint,
  encodeMobilePairingUri,
  generateMobileX25519KeyPair,
  openMobileSealedBox,
  sealMobileBox,
  type PairingQrPayload,
  type PairingSealedRequest,
  type PairingSealedResponse,
  type PushEventCategory,
  type SealedBoxPayload,
} from '../../protocol/mobile-e2ee.js'
import type { MobileHostConfigPatch } from '../../protocol/contracts/mobile.js'
import type { CapabilityPolicy } from '../../runtime/capability-policy.js'
import {
  MobileDeviceRepository,
  type StoredMobileAuditEvent,
  type StoredMobileHostConfig,
  type StoredPairedMobileDevice,
  type StoredPushBridgeConfig,
  type StoredUnconsumedSteerReceipt,
} from '../storage/mobile-device-repository.js'

export const MAX_PAIRED_MOBILE_DEVICES = 5
export const DEFAULT_PAIRING_TTL_SECONDS = 120

export interface ActivePairingChallenge {
  readonly code: string
  readonly createdAt: string
  readonly expiresAt: string
  readonly expiresAtMs: number
  used: boolean
}

export interface MobileControlEvents {
  onConfigChanged?: (config: StoredMobileHostConfig) => Promise<void> | void
  onDeviceGrantChanged?: (deviceId: string, highPrivilege: boolean) => void
  onDeviceRevoked?: (deviceId: string, options: { stopInFlightRounds: boolean; reason: string }) => void
  onUnconsumedSteerQueued?: (deviceId: string, receipt: StoredUnconsumedSteerReceipt) => void
}

export interface MobileSessionPrincipal {
  readonly deviceId: string
  readonly deviceName: string
  readonly highPrivilege: boolean
}

function defaultPushCategories(): Record<PushEventCategory, boolean> {
  return {
    waitingInput: true,
    suspended: true,
    finished: true,
    interrupted: true,
  }
}

function defaultPushBridge(): StoredPushBridgeConfig {
  return {
    enabledCategories: defaultPushCategories(),
  }
}

function sameSecretStr(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

/**
 * Authoritative host-side mobile control plane (`FR-01` / `FR-02` / `FR-05` / `MOB-05a` / `MOB-11` / `MOB-16`).
 */
export class MobileControlService {
  private activeChallenge: ActivePairingChallenge | null = null
  private initPromise: Promise<StoredMobileHostConfig> | null = null
  private readonly tunnelTokens = new Map<string, { token: string; deviceId: string }>()
  private readonly consumedL3Attestations = new Map<string, number>()
  private readonly deviceInFlightJobs = new Map<string, Set<string>>()
  private readonly listeners: MobileControlEvents = {}
  private relayConnected = false
  private directListeningUrl: string | null = null
  private hostMode: 'desktop' | 'daemon' = 'desktop'

  constructor(
    private readonly repo: MobileDeviceRepository,
    private readonly capabilities: CapabilityPolicy,
  ) {}

  setHostMode(mode: 'desktop' | 'daemon'): void {
    this.hostMode = mode
  }

  getHostMode(): 'desktop' | 'daemon' {
    return this.hostMode
  }

  setRuntimeBridgeState(state: { relayConnected?: boolean; directListeningUrl?: string | null }): void {
    if (state.relayConnected !== undefined) this.relayConnected = state.relayConnected
    if (state.directListeningUrl !== undefined) this.directListeningUrl = state.directListeningUrl
  }

  setEventHooks(hooks: MobileControlEvents): void {
    Object.assign(this.listeners, hooks)
  }

  async ensureHostConfig(): Promise<StoredMobileHostConfig> {
    const existing = this.repo.findHostConfig()
    if (existing) return existing
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const kp = await generateMobileX25519KeyPair()
        const hostId = `host_${randomBytes(12).toString('hex')}`
        const alias = (hostname() || 'YSS 主机').replace(/\.local$/i, '').slice(0, 60)
        const cfg: StoredMobileHostConfig = {
          id: 'main',
          hostId,
          hostAlias: alias,
          hostPubKey: kp.publicKeyRawB64Url,
          hostPrivKey: kp.privateKeyPkcs8B64Url,
          hostFingerprint: kp.fingerprint,
          shortFingerprint: kp.shortFingerprint,
          relayUrl: process.env.YSS_MOBILE_RELAY_URL?.trim() || '',
          relayToken: process.env.YSS_MOBILE_RELAY_TOKEN?.trim() || '',
          directUrl: '',
          directListenEnabled: false,
          directBindHost: '127.0.0.1',
          directPort: 0,
          pushBridge: defaultPushBridge(),
          updatedAt: new Date().toISOString(),
        }
        this.repo.saveHostConfig(cfg)
        return cfg
      })().finally(() => {
        this.initPromise = null
      })
    }
    return this.initPromise
  }

  async updateHostConfig(patch: MobileHostConfigPatch): Promise<StoredMobileHostConfig> {
    const cur = await this.ensureHostConfig()
    const nextPush: StoredPushBridgeConfig = patch.pushBridge
      ? {
          ...cur.pushBridge,
          ...(patch.pushBridge.apnsGatewayUrl !== undefined ? { apnsGatewayUrl: patch.pushBridge.apnsGatewayUrl } : {}),
          ...(patch.pushBridge.apnsGatewayToken !== undefined ? { apnsGatewayToken: patch.pushBridge.apnsGatewayToken } : {}),
          ...(patch.pushBridge.fcmGatewayUrl !== undefined ? { fcmGatewayUrl: patch.pushBridge.fcmGatewayUrl } : {}),
          ...(patch.pushBridge.fcmGatewayToken !== undefined ? { fcmGatewayToken: patch.pushBridge.fcmGatewayToken } : {}),
          ...(patch.pushBridge.wecomWebhookUrl !== undefined ? { wecomWebhookUrl: patch.pushBridge.wecomWebhookUrl } : {}),
          ...(patch.pushBridge.feishuWebhookUrl !== undefined ? { feishuWebhookUrl: patch.pushBridge.feishuWebhookUrl } : {}),
          enabledCategories: {
            ...cur.pushBridge.enabledCategories,
            ...(patch.pushBridge.enabledCategories ?? {}),
          },
        }
      : cur.pushBridge
    const next: StoredMobileHostConfig = {
      ...cur,
      ...(patch.hostAlias !== undefined ? { hostAlias: patch.hostAlias } : {}),
      ...(patch.relayUrl !== undefined ? { relayUrl: patch.relayUrl } : {}),
      ...(patch.relayToken !== undefined ? { relayToken: patch.relayToken } : {}),
      ...(patch.directUrl !== undefined ? { directUrl: patch.directUrl } : {}),
      ...(patch.directListenEnabled !== undefined ? { directListenEnabled: patch.directListenEnabled } : {}),
      ...(patch.directBindHost !== undefined ? { directBindHost: patch.directBindHost } : {}),
      ...(patch.directPort !== undefined ? { directPort: patch.directPort } : {}),
      pushBridge: nextPush,
      updatedAt: new Date().toISOString(),
    }
    this.repo.saveHostConfig(next)
    await this.listeners.onConfigChanged?.(next)
    return next
  }

  listActiveDevices(): StoredPairedMobileDevice[] {
    return this.repo.listDevices().filter((d) => d.status === 'active')
  }

  listAllDevices(): StoredPairedMobileDevice[] {
    return this.repo.listDevices()
  }

  findDevice(deviceId: string): StoredPairedMobileDevice | null {
    return this.repo.findDevice(deviceId)
  }

  async getAdminStatus() {
    const cfg = await this.ensureHostConfig()
    const devices = this.repo.listDevices()
    const activeDevices = devices.filter((d) => d.status === 'active')
    const now = Date.now()
    const activeCode =
      this.activeChallenge && !this.activeChallenge.used && this.activeChallenge.expiresAtMs > now
        ? {
            expiresAt: this.activeChallenge.expiresAt,
            remainingSeconds: Math.max(0, Math.ceil((this.activeChallenge.expiresAtMs - now) / 1000)),
          }
        : null
    return {
      hostId: cfg.hostId,
      hostAlias: cfg.hostAlias,
      hostPubKey: cfg.hostPubKey,
      hostFingerprint: cfg.hostFingerprint,
      shortFingerprint: cfg.shortFingerprint,
      hostMode: this.hostMode,
      platform: this.capabilities.platform,
      arch: this.capabilities.arch,
      canDeliver: this.capabilities.canDeliver(),
      relayUrl: cfg.relayUrl,
      relayConnected: this.relayConnected,
      hasRelayToken: Boolean(cfg.relayToken),
      directUrl: cfg.directUrl || this.directListeningUrl || '',
      directListenEnabled: cfg.directListenEnabled,
      directBindHost: cfg.directBindHost,
      directPort: cfg.directPort,
      directListeningUrl: this.directListeningUrl,
      pushBridge: {
        hasApnsGateway: Boolean(cfg.pushBridge.apnsGatewayUrl),
        apnsGatewayUrl: cfg.pushBridge.apnsGatewayUrl ?? '',
        hasFcmGateway: Boolean(cfg.pushBridge.fcmGatewayUrl),
        fcmGatewayUrl: cfg.pushBridge.fcmGatewayUrl ?? '',
        wecomWebhookUrl: cfg.pushBridge.wecomWebhookUrl ?? '',
        feishuWebhookUrl: cfg.pushBridge.feishuWebhookUrl ?? '',
        enabledCategories: cfg.pushBridge.enabledCategories,
      },
      activeDeviceCount: activeDevices.length,
      maxDevices: MAX_PAIRED_MOBILE_DEVICES,
      activePairingCode: activeCode,
      devices: devices.map((d) => ({
        deviceId: d.deviceId,
        deviceName: d.deviceName,
        devicePlatform: d.devicePlatform,
        deviceFingerprint: d.deviceFingerprint,
        highPrivilege: d.highPrivilege,
        status: d.status,
        pairedAt: d.pairedAt,
        lastActiveAt: d.lastActiveAt,
        revokedAt: d.revokedAt ?? null,
        revokeReason: d.revokeReason ?? null,
        pushChannel: d.pushChannel,
        hasPushToken: Boolean(d.pushToken),
        inFlightJobIds: [...(this.deviceInFlightJobs.get(d.deviceId) ?? [])],
      })),
    }
  }

  /**
   * FR-02.1 / E-01 / E-02: Generates a 120-second single-use pairing code and immediately invalidates
   * any previous unused pairing code. Hard-rejects when host already has 5 active paired devices.
   */
  async generatePairingCode(ttlSeconds = DEFAULT_PAIRING_TTL_SECONDS) {
    const cfg = await this.ensureHostConfig()
    const active = this.listActiveDevices()
    if (active.length >= MAX_PAIRED_MOBILE_DEVICES) {
      throw new WorkbenchError(
        'CONFLICT',
        `本主机已达移动设备配对上限（${MAX_PAIRED_MOBILE_DEVICES}/${MAX_PAIRED_MOBILE_DEVICES} 台），请先吊销闲置设备后再生成新配对码。`,
        409,
        { code: 'DEVICE_LIMIT_REACHED', activeCount: String(active.length), maxDevices: String(MAX_PAIRED_MOBILE_DEVICES) },
      )
    }
    const clampedTtl = Math.max(30, Math.min(DEFAULT_PAIRING_TTL_SECONDS, Math.floor(ttlSeconds)))
    // Immediately invalidate any previous unused code (FR-02.1)
    if (this.activeChallenge) {
      this.activeChallenge.used = true
    }
    const code = randomBytes(16).toString('base64url')
    const nowMs = Date.now()
    const expiresAtMs = nowMs + clampedTtl * 1000
    const createdAt = new Date(nowMs).toISOString()
    const expiresAt = new Date(expiresAtMs).toISOString()
    this.activeChallenge = { code, createdAt, expiresAt, expiresAtMs, used: false }

    const effectiveDirectUrl = cfg.directUrl || this.directListeningUrl || undefined
    const effectiveRelayMobileUrl = cfg.relayUrl
      ? cfg.relayUrl.replace(/\/relay\/host(\?.*)?$/i, '/relay/mobile$1')
      : undefined
    const qrPayload: PairingQrPayload = {
      v: 1,
      hostId: cfg.hostId,
      hostAlias: cfg.hostAlias,
      hostPubKey: cfg.hostPubKey,
      hostFingerprint: cfg.hostFingerprint,
      shortFingerprint: cfg.shortFingerprint,
      code,
      expiresAt,
      ...(effectiveRelayMobileUrl ? { relayUrl: effectiveRelayMobileUrl } : {}),
      ...(effectiveDirectUrl ? { directUrl: effectiveDirectUrl } : {}),
      platform: this.capabilities.platform,
      arch: this.capabilities.arch,
      canDeliver: this.capabilities.canDeliver(),
    }
    const pairingUri = encodeMobilePairingUri(qrPayload)
    this.recordAudit({
      deviceId: 'local_admin',
      deviceName: '本机高权管理面',
      level: 'ADMIN',
      action: 'generate_pairing_code',
      path: '/api/mobile/admin/pairing-code',
      verifyMethod: 'owner',
      outcome: 'allowed',
      detail: `ttl=${clampedTtl}s`,
    })
    return {
      code,
      createdAt,
      expiresAt,
      ttlSeconds: clampedTtl,
      pairingUri,
      qrPayload,
      activeDeviceCount: active.length,
      maxDevices: MAX_PAIRED_MOBILE_DEVICES,
    }
  }

  /**
   * Decrypts a sealed pairing request, atomically validates the 120s single-use code & 5-device cap
   * (`E-01` / `E-02`), saves the paired device with `highPrivilege: false`, and seals the ack to `devicePubKey`.
   */
  async redeemSealedPairingRequest(
    requestId: string,
    box: SealedBoxPayload,
  ): Promise<{ readonly ok: true; readonly box: SealedBoxPayload; readonly deviceId: string } | { readonly ok: false; readonly errorCode: string; readonly errorMessage: string }> {
    const cfg = await this.ensureHostConfig()
    let req: PairingSealedRequest
    try {
      req = await openMobileSealedBox<PairingSealedRequest>(
        cfg.hostPrivKey,
        cfg.hostPubKey,
        box,
        `pair-req|${cfg.hostId}|${requestId}`,
      )
    } catch {
      return { ok: false, errorCode: 'DECRYPT_FAILED', errorMessage: '配对信封解密失败，请确认扫码目标主机正确。' }
    }

    // Validate device public key fingerprint before committing
    let computedFp: { fingerprint: string; shortFingerprint: string }
    try {
      computedFp = await computeX25519Fingerprint(req.devicePubKey)
    } catch {
      return { ok: false, errorCode: 'INVALID_KEY', errorMessage: '移动设备公钥格式无效。' }
    }

    // Atomic synchronous check-and-consume (no await inside this critical section -> race-safe for E-01!)
    const challenge = this.activeChallenge
    const nowMs = Date.now()
    if (!challenge || challenge.used || challenge.expiresAtMs <= nowMs || !sameSecretStr(challenge.code, req.code)) {
      return {
        ok: false,
        errorCode: 'PAIRING_CODE_INVALID',
        errorMessage: '配对码已过期或失效，请在目标主机本机重新生成。',
      }
    }
    const activeCount = this.listActiveDevices().length
    if (activeCount >= MAX_PAIRED_MOBILE_DEVICES) {
      challenge.used = true
      return {
        ok: false,
        errorCode: 'DEVICE_LIMIT_REACHED',
        errorMessage: `目标主机已满额（${MAX_PAIRED_MOBILE_DEVICES} 台设备），请在目标主机本机吊销闲置设备后重试。`,
      }
    }

    challenge.used = true
    const nowIso = new Date(nowMs).toISOString()
    const deviceId = /^[A-Za-z0-9_.:-]{8,64}$/.test(req.deviceId) ? req.deviceId : `mob_${randomBytes(12).toString('hex')}`
    const record: StoredPairedMobileDevice = {
      deviceId,
      deviceName: String(req.deviceName || 'YSS 移动设备').trim().slice(0, 60),
      devicePlatform: req.devicePlatform === 'ios' || req.devicePlatform === 'android' ? req.devicePlatform : 'web',
      devicePubKey: req.devicePubKey,
      deviceFingerprint: computedFp.fingerprint,
      highPrivilege: false, // MOB-05a: ALWAYS defaults to false!
      status: 'active',
      pairedAt: nowIso,
      lastActiveAt: nowIso,
      revokedAt: null,
      revokeReason: null,
      pushToken: typeof req.pushToken === 'string' ? req.pushToken.slice(0, 512) : '',
      pushChannel: req.pushChannel === 'apns' || req.pushChannel === 'fcm' ? req.pushChannel : 'none',
      pushCategories: defaultPushCategories(),
      fullAccessVerifiedSessions: [],
    }
    this.repo.saveDevice(record)
    this.recordAudit({
      deviceId: record.deviceId,
      deviceName: record.deviceName,
      level: 'ADMIN',
      action: 'device_paired',
      path: 'e2ee://pair_exchange',
      verifyMethod: 'qr_120s_single_use',
      outcome: 'allowed',
      detail: `platform=${record.devicePlatform},highPrivilege=false`,
    })

    const responsePayload: PairingSealedResponse = {
      ok: true,
      hostId: cfg.hostId,
      hostAlias: cfg.hostAlias,
      hostPubKey: cfg.hostPubKey,
      hostFingerprint: cfg.hostFingerprint,
      shortFingerprint: cfg.shortFingerprint,
      deviceId: record.deviceId,
      highPrivilege: false,
      canDeliver: this.capabilities.canDeliver(),
      platform: this.capabilities.platform,
      arch: this.capabilities.arch,
      hostMode: this.hostMode,
    }
    const ackBox = await sealMobileBox(req.devicePubKey, responsePayload, `pair-ack|${cfg.hostId}|${requestId}`)
    return { ok: true, box: ackBox, deviceId: record.deviceId }
  }

  /** FR-02.2 / MOB-05a: Toggle L3 high-privilege grant for a single paired device. */
  setDeviceHighPrivilege(deviceId: string, highPrivilege: boolean): StoredPairedMobileDevice {
    const dev = this.repo.findDevice(deviceId)
    if (!dev) throw new WorkbenchError('NOT_FOUND', '未找到对应的已配对移动设备。', 404)
    if (dev.status !== 'active') throw new WorkbenchError('CONFLICT', '该设备已被吊销，无法调整高权授信。', 409)
    const next: StoredPairedMobileDevice = {
      ...dev,
      highPrivilege,
      // When revoking L3, immediately clear cached fullAccess session verifications!
      fullAccessVerifiedSessions: highPrivilege ? dev.fullAccessVerifiedSessions : [],
    }
    this.repo.saveDevice(next)
    this.recordAudit({
      deviceId: dev.deviceId,
      deviceName: dev.deviceName,
      level: 'ADMIN',
      action: highPrivilege ? 'grant_l3' : 'revoke_l3',
      path: `/api/mobile/admin/devices/${deviceId}/grant`,
      verifyMethod: 'owner',
      outcome: 'allowed',
    })
    this.listeners.onDeviceGrantChanged?.(deviceId, highPrivilege)
    return next
  }

  /**
   * FR-02.3 / MOB-11: Immediately revokes a paired device on THIS host (`hostId`-isolated),
   * clears its push token, invalidates its tunnel token, and optionally stops its in-flight rounds.
   */
  revokeDevice(
    deviceId: string,
    options: { stopInFlightRounds?: boolean; reason?: string } = {},
  ): { device: StoredPairedMobileDevice; stoppedInFlightRounds: boolean; inFlightJobIds: string[] } {
    const dev = this.repo.findDevice(deviceId)
    if (!dev) throw new WorkbenchError('NOT_FOUND', '未找到对应的已配对移动设备。', 404)
    const stopInFlightRounds = options.stopInFlightRounds === true
    const reason = options.reason?.trim() || '本机管理员已吊销此设备的远程连接权限'
    const nowIso = new Date().toISOString()
    const next: StoredPairedMobileDevice = {
      ...dev,
      highPrivilege: false,
      status: 'revoked',
      revokedAt: nowIso,
      revokeReason: reason,
      pushToken: '', // FR-02.3: immediately purge push token!
      pushChannel: 'none',
      fullAccessVerifiedSessions: [],
    }
    this.repo.saveDevice(next)
    this.repo.deleteDeviceDraftSlot(deviceId)
    this.invalidateTunnelTokensForDevice(deviceId)
    const inFlightJobIds = [...(this.deviceInFlightJobs.get(deviceId) ?? [])]
    this.recordAudit({
      deviceId: dev.deviceId,
      deviceName: dev.deviceName,
      level: 'ADMIN',
      action: 'device_revoked',
      path: `/api/mobile/admin/devices/${deviceId}/revoke`,
      verifyMethod: 'owner',
      outcome: 'allowed',
      detail: `stopInFlight=${stopInFlightRounds}`,
    })
    this.listeners.onDeviceRevoked?.(deviceId, { stopInFlightRounds, reason })
    return { device: next, stoppedInFlightRounds: stopInFlightRounds, inFlightJobIds }
  }

  /** FR-02.4: Voluntary unpair initiated by the mobile device itself (frees the 5-device quota immediately). */
  voluntaryUnpair(deviceId: string): { ok: true; deviceId: string } {
    const dev = this.repo.findDevice(deviceId)
    if (!dev) return { ok: true, deviceId }
    this.repo.deleteDevice(deviceId)
    this.repo.deleteDeviceDraftSlot(deviceId)
    this.recordAudit({
      deviceId: dev.deviceId,
      deviceName: dev.deviceName,
      level: 'L0',
      action: 'voluntary_unpair',
      path: '/api/mobile/self/unpair',
      verifyMethod: 'mobile_tunnel',
      outcome: 'allowed',
    })
    // Allow the 200 OK unpair receipt to flush back through the E2EE tunnel before tearing down the socket.
    const t = setTimeout(() => {
      this.invalidateTunnelTokensForDevice(deviceId)
      this.listeners.onDeviceRevoked?.(deviceId, { stopInFlightRounds: false, reason: '移动端主动解绑主机' })
    }, 120)
    t.unref()
    return { ok: true, deviceId }
  }

  /** Registers or updates push token & notification category preferences for a paired device. */
  updateDevicePushRegistration(
    deviceId: string,
    input: { pushToken: string; pushChannel: 'apns' | 'fcm' | 'none'; categories?: Partial<Record<PushEventCategory, boolean>> },
  ): StoredPairedMobileDevice {
    const dev = this.repo.findDevice(deviceId)
    if (!dev || dev.status !== 'active') {
      throw new WorkbenchError('SESSION_EXPIRED', '设备未配对或已被吊销。', 401)
    }
    const next: StoredPairedMobileDevice = {
      ...dev,
      pushToken: input.pushChannel === 'none' ? '' : input.pushToken,
      pushChannel: input.pushChannel,
      pushCategories: {
        ...dev.pushCategories,
        ...(input.categories ?? {}),
      },
      lastActiveAt: new Date().toISOString(),
    }
    this.repo.saveDevice(next)
    return next
  }

  /** Issues an ephemeral in-memory Bearer token bound to an active E2EE tunnel for internal loopback RPC dispatch. */
  issueTunnelToken(deviceId: string): string {
    const token = `mobile.${randomBytes(24).toString('hex')}`
    this.tunnelTokens.set(token, { token, deviceId })
    return token
  }

  releaseTunnelToken(token: string): void {
    this.tunnelTokens.delete(token)
  }

  private invalidateTunnelTokensForDevice(deviceId: string): void {
    for (const [token, entry] of this.tunnelTokens) {
      if (entry.deviceId === deviceId) {
        this.tunnelTokens.delete(token)
      }
    }
  }

  /**
   * Resolves a mobile loopback Authorization header into a LIVE authoritative MobileSessionPrincipal
   * (M-01: re-checks active status & highPrivilege from SQLite on every request!).
   */
  resolveTunnelPrincipal(authorization: string | undefined): MobileSessionPrincipal | undefined {
    if (!authorization || !authorization.startsWith('Bearer mobile.')) return undefined
    const rawToken = authorization.slice('Bearer '.length)
    const entry = this.tunnelTokens.get(rawToken)
    if (!entry) return undefined
    const dev = this.repo.findDevice(entry.deviceId)
    if (!dev || dev.status !== 'active') {
      this.tunnelTokens.delete(rawToken)
      return undefined
    }
    return {
      deviceId: dev.deviceId,
      deviceName: dev.deviceName,
      highPrivilege: dev.highPrivilege === true,
    }
  }

  touchDeviceActivity(deviceId: string): void {
    const dev = this.repo.findDevice(deviceId)
    if (!dev || dev.status !== 'active') return
    const now = Date.now()
    if (now - Date.parse(dev.lastActiveAt || '1970-01-01') > 30_000) {
      this.repo.saveDevice({ ...dev, lastActiveAt: new Date(now).toISOString() })
    }
  }

  /**
   * FR-05.2 / MOB-14: Ensures every L3 request carries a fresh, non-replayed single-use biometric attestation ID.
   */
  consumeSingleUseL3Attestation(deviceId: string, attestationId: string): boolean {
    const clean = attestationId.trim()
    if (!clean || clean.length < 8 || clean.length > 128) return false
    const key = `${deviceId}:${clean}`
    const now = Date.now()
    // Evict entries older than 10 minutes
    for (const [k, ts] of this.consumedL3Attestations) {
      if (now - ts > 10 * 60_000) this.consumedL3Attestations.delete(k)
    }
    if (this.consumedL3Attestations.has(key)) return false
    this.consumedL3Attestations.set(key, now)
    return true
  }

  /** MOB-16: Tracks which `fullAccess` conversations a specific L3 device has already passed initial L3 verification for. */
  isFullAccessSessionVerified(deviceId: string, conversationId: string): boolean {
    const dev = this.repo.findDevice(deviceId)
    if (!dev || dev.status !== 'active' || !dev.highPrivilege) return false
    return dev.fullAccessVerifiedSessions.includes(conversationId)
  }

  markFullAccessSessionVerified(deviceId: string, conversationId: string): void {
    const dev = this.repo.findDevice(deviceId)
    if (!dev || dev.status !== 'active' || !dev.highPrivilege) return
    if (dev.fullAccessVerifiedSessions.includes(conversationId)) return
    const nextSessions = [...dev.fullAccessVerifiedSessions.slice(-49), conversationId]
    this.repo.saveDevice({ ...dev, fullAccessVerifiedSessions: nextSessions })
  }

  trackDeviceInFlightJob(deviceId: string, jobId: string): void {
    let set = this.deviceInFlightJobs.get(deviceId)
    if (!set) {
      set = new Set()
      this.deviceInFlightJobs.set(deviceId, set)
    }
    set.add(jobId)
  }

  untrackInFlightJob(jobId: string): void {
    for (const [devId, set] of this.deviceInFlightJobs) {
      set.delete(jobId)
      if (set.size === 0) this.deviceInFlightJobs.delete(devId)
    }
  }

  getDeviceInFlightJobs(deviceId: string): string[] {
    return [...(this.deviceInFlightJobs.get(deviceId) ?? [])]
  }

  /** FR-04.4 / E-05: Stores unconsumed steer receipts strictly for the originating `deviceId` (survives offline reconnect). */
  queueUnconsumedSteerReceipts(receipts: readonly StoredUnconsumedSteerReceipt[]): void {
    for (const receipt of receipts) {
      if (!receipt.deviceId || receipt.deviceId === 'desktop') continue
      const existing = this.repo.findDeviceDraftSlot(receipt.deviceId)
      const list = existing?.pendingUnconsumedSteers ?? []
      if (!list.some((item) => item.steerId === receipt.steerId)) {
        this.repo.saveDeviceDraftSlot({
          deviceId: receipt.deviceId,
          pendingUnconsumedSteers: [...list.slice(-29), receipt],
          updatedAt: new Date().toISOString(),
        })
      }
      this.listeners.onUnconsumedSteerQueued?.(receipt.deviceId, receipt)
    }
  }

  listUnconsumedSteerReceipts(deviceId: string): StoredUnconsumedSteerReceipt[] {
    return this.repo.findDeviceDraftSlot(deviceId)?.pendingUnconsumedSteers ?? []
  }

  ackUnconsumedSteerReceipts(deviceId: string, steerIds: readonly string[]): void {
    const slot = this.repo.findDeviceDraftSlot(deviceId)
    if (!slot) return
    const removeSet = new Set(steerIds)
    const remaining = slot.pendingUnconsumedSteers.filter((item) => !removeSet.has(item.steerId))
    this.repo.saveDeviceDraftSlot({
      deviceId,
      pendingUnconsumedSteers: remaining,
      updatedAt: new Date().toISOString(),
    })
  }

  recordAudit(input: Omit<StoredMobileAuditEvent, 'id' | 'createdAt'>): StoredMobileAuditEvent {
    const event: StoredMobileAuditEvent = {
      id: `maud_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`,
      ...input,
      createdAt: new Date().toISOString(),
    }
    this.repo.appendAuditEvent(event)
    return event
  }

  listAudit(deviceId?: string, limit = 100): StoredMobileAuditEvent[] {
    return this.repo.listAuditEvents(deviceId, limit)
  }
}
