import { MobilePilot } from './mobile-pilot.js'
import { MobileUploads } from './mobile-uploads.js'
import { diagnosis, modeOf, serviceOf, type MobilePrivate } from './mobile-private.js'
import { MobilePairing } from './mobile-pairing.js'
import { MobileActionProofs } from './mobile-action-proofs.js'
import {
  currentPrivateNetworks,
  relayMode,
  activeRelayUrl,
  resolveMobileHostConfig,
  relayEndpoint,
  endpointUrl,
  validInvitationEndpoint,
  deviceGrant,
} from './mobile-connectivity.js'
import { hostname } from 'node:os'
import { randomBytes } from 'node:crypto'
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

export interface MobileControlEvents {
  onConfigChanged?: (config: StoredMobileHostConfig, retryDirect: boolean) => Promise<void> | void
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

/**
 * Authoritative host-side mobile control plane (`FR-01` / `FR-02` / `FR-05` / `MOB-05a` / `MOB-11` / `MOB-16`).
 */
export class MobileControlService {
  readonly pilot:MobilePilot
  readonly uploads = new MobileUploads()
  readonly pairing = new MobilePairing((id) => {
    const device = this.findDevice(id)
    return device?.status === 'active' ? device.devicePubKey : undefined
  })
  private initPromise: Promise<StoredMobileHostConfig> | null = null
  private readonly tunnelTokens = new Map<string, { token: string; deviceId: string }>()
  readonly actionProofs: MobileActionProofs
  readonly receipts: Pick<
    MobileDeviceRepository,
    'findOperation' | 'saveOperation' | 'saveDesktopOpen' | 'desktopOpenedAt' | 'questionHistory'
  >
  private readonly deviceInFlightJobs = new Map<string, Set<string>>()
  private readonly listeners: MobileControlEvents = {}
  private relayConnected = false
  private relayGrants = false
  private relayError = ''
  private connectivityEpoch = randomBytes(16).toString('hex')
  private configuring = false
  private directError = ''
  private readonly rotateEpoch = () => {
    this.connectivityEpoch = randomBytes(16).toString('hex')
  }
  private directListeningUrl: string | null = null
  private hostMode: 'desktop' | 'daemon' = 'desktop'

  constructor(
    private readonly repo: MobileDeviceRepository,
    private readonly capabilities: CapabilityPolicy,
  ) {
    this.pilot=new MobilePilot(repo)
    this.actionProofs = new MobileActionProofs(repo)
    this.receipts = repo
  }

  privateFor(id:string) {
    if(this.findDevice(id)?.status!=='active') throw new WorkbenchError('SESSION_EXPIRED','设备授权已失效。',401)
    return this.repo.privateFor(id)
  }
  updatePrivate(id:string, change:MobilePrivate) {
    this.repo.savePrivate(id,{...this.privateFor(id),...change})
  }
  private clearPrivate(id:string) {
    this.pilot.retire(this.repo.privateFor(id).push?.binding)
    this.uploads.revoke(id)
    this.repo.clearPrivate(id)
  }

  setHostMode(mode: 'desktop' | 'daemon'): void {
    this.hostMode = mode
  }

  getHostMode(): 'desktop' | 'daemon' {
    return this.hostMode
  }

  setRuntimeBridgeState(state: {
    relayConnected?: boolean
    relayGrants?: boolean
    relayError?: string
    directListeningUrl?: string | null
    directError?: string
  }): void {
    if (state.relayConnected !== undefined) {
      if (state.relayConnected !== this.relayConnected) this.rotateEpoch()
      if (!state.relayConnected && !this.directListeningUrl) this.pairing.cancel()
      this.relayError = state.relayError ?? ''
      this.relayConnected = state.relayConnected
      this.relayGrants = this.relayConnected && state.relayGrants === true
    }
    if (state.directListeningUrl !== undefined) {
      if (this.directListeningUrl !== state.directListeningUrl) this.rotateEpoch()
      this.directListeningUrl = state.directListeningUrl
      this.directError = state.directError ?? ''
      if (!state.directListeningUrl) this.pairing.cancel()
    }
  }

  rememberPort(cfg: StoredMobileHostConfig, port: number) {
    if (cfg.directPort || !port) return
    const current = this.repo.findHostConfig()
    if (!current || current.hostId !== cfg.hostId || current.directBindHost !== cfg.directBindHost || current.directPort) return
    cfg.directPort = port
    this.repo.saveHostConfig({ ...current, directPort: port })
  }

  private computeRelayUnavailableReason(cfg: StoredMobileHostConfig): string {
    if (relayMode(cfg) === 'off') return ''
    const endpoint = relayEndpoint(activeRelayUrl(cfg), 'mobile')
    if (!validInvitationEndpoint(endpoint)) return '中继地址不可用于手机，请检查工作台配置。'
    if (!this.relayConnected) return this.relayError || '中继暂未连接，请检查工作台与中继。'
    if (!this.relayGrants) return '旧中继不支持设备接入，请升级中继。'
    return ''
  }

  getRouteDetails(cfg: StoredMobileHostConfig, deviceId: string) {
    const endpoint = relayEndpoint(activeRelayUrl(cfg), 'mobile')
    const relayUnavailable = this.computeRelayUnavailableReason(cfg)
    const relayUrl = relayUnavailable ? '' : endpoint
    return {
      directEnabled: cfg.directListenEnabled,
      directUrl: this.directEndpoint(cfg),
      relayUrl,
      relayGrant: relayUrl ? deviceGrant(cfg, deviceId) : '',
      relayUnavailable,
      relayRetryUrl: !this.relayConnected && validInvitationEndpoint(endpoint) ? endpoint : undefined,
      connectivityEpoch: this.connectivityEpoch,
      relayOnline: this.relayConnected && this.relayGrants,
    }
  }

  private directEndpoint(cfg: StoredMobileHostConfig) {
    if (!cfg.directListenEnabled || !this.directListeningUrl) return ''
    const actual = this.directListeningUrl
    if (cfg.directUrl && endpointUrl(cfg.directUrl)?.href !== endpointUrl(actual)?.href) return ''
    return validInvitationEndpoint(actual) ? actual : ''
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
    if (this.configuring) throw new WorkbenchError('CONFLICT', '正在更新移动连接，请稍后再试。', 409)
    this.configuring = true
    try {
      return await this.applyHostConfig(patch)
    } finally {
      this.configuring = false
    }
  }

  private async applyHostConfig(patch: MobileHostConfigPatch) {
    const cur = await this.ensureHostConfig()
    const next = await resolveMobileHostConfig(cur, patch)
    const routeChanged = (
      ['directBindHost', 'directPort', 'directUrl', 'directListenEnabled', 'privateNetworkId', 'relayUrl', 'relayToken', 'relayMode'] as const
    ).some((k) => cur[k] !== next[k])
    if (routeChanged) {
      this.pairing.cancel()
      this.rotateEpoch()
    }
    if (serviceOf(cur.pushBridge) !== serviceOf(next.pushBridge)) {
      for (const d of this.listActiveDevices()) {
        if (d.pushChannel === 'fcm') continue
        const state = this.privateFor(d.deviceId).push
        this.pilot.retire(state?.binding)
        this.updatePrivate(d.deviceId, {
          push: {
            focused: state?.focused ?? !d.pushToken,
            service: serviceOf(next.pushBridge),
            gateway: '通道已变更，请在手机重新订阅',
          },
        })
        this.updateDevicePushRegistration(d.deviceId, { pushChannel: 'none', pushToken: '' })
      }
    }
    this.repo.saveHostConfig(next)
    await this.listeners.onConfigChanged?.(next, Boolean(patch.privateNetworkId || patch.directListenEnabled))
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

  getFacilityHealthSnapshot() {
    const cfg = this.repo.findHostConfig()
    const activePairingCode = this.pairing.status()
    const activeDeviceCount = this.listActiveDevices().length
    const mode = cfg ? relayMode(cfg) : 'off'
    const relayReason = cfg ? this.computeRelayUnavailableReason(cfg) : ''
    return {
      configured: Boolean(cfg),
      relayMode: mode,
      relayConnected: this.relayConnected,
      relayUnavailable: Boolean(relayReason),
      relayError: relayReason || null,
      directError: this.directError,
      activeDeviceCount,
      pendingPairingCount: activePairingCode?.pending ? 1 : 0,
      pendingPairingDeviceName: activePairingCode?.pending?.deviceName ?? null,
    }
  }

  async getAdminStatus() {
    const cfg = await this.ensureHostConfig()
    const devices = this.repo.listDevices()
    const activeDevices = devices.filter((d) => d.status === 'active')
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
      relayMode: relayMode(cfg),
      relayUrl: activeRelayUrl(cfg),
      customRelayUrl: endpointUrl(cfg.relayUrl) ? cfg.relayUrl : '',
      relayUnavailable: this.getRouteDetails(cfg, '').relayUnavailable,
      privateNetworks: await currentPrivateNetworks(),
      privateNetworkId: cfg.privateNetworkId || '',
      directError: this.directError,
      directReady: Boolean(this.directEndpoint(cfg)),
      relayConnected: this.relayConnected,
      hasRelayToken: Boolean(cfg.relayToken),
      directUrl: endpointUrl(cfg.directUrl) ? cfg.directUrl : '',
      directListenEnabled: cfg.directListenEnabled,
      directBindHost: cfg.directBindHost,
      directPort: cfg.directPort,
      directListeningUrl: this.directListeningUrl,
      pushBridge: {
        mode:modeOf(cfg.pushBridge),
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
      activePairingCode: this.pairing.status(),
      devices: devices.map((d) => ({
        deviceId: d.deviceId,
        deviceName: d.deviceName,
        devicePlatform: d.devicePlatform,
        deviceFingerprint: d.deviceFingerprint,
        ...(d.status==='active' && modeOf(cfg.pushBridge)==='official' ? {pilotPublicKey:d.devicePubKey}:{}),
        highPrivilege: d.highPrivilege,
        status: d.status,
        pairedAt: d.pairedAt,
        lastActiveAt: d.lastActiveAt,
        revokedAt: d.revokedAt ?? null,
        revokeReason: d.revokeReason ?? null,
        pushChannel: d.pushChannel,
        hasPushToken: diagnosis(cfg,d,this.repo.privateFor(d.deviceId).push).bound,
        diagnostic:diagnosis(cfg,d,this.repo.privateFor(d.deviceId).push),
        inFlightJobIds: [...(this.deviceInFlightJobs.get(d.deviceId) ?? [])],
      })),
    }
  }

  /**
   * FR-02.1 / E-01 / E-02: Generates a 120-second single-use pairing code and immediately invalidates
   * any previous unused pairing code. Hard-rejects when host already has 5 active paired devices.
   */
  async generatePairingCode(ttlSeconds = DEFAULT_PAIRING_TTL_SECONDS, repairDeviceId?: string) {
    const cfg = await this.ensureHostConfig()
    const epoch = this.connectivityEpoch
    const network = cfg.privateNetworkId
      ? (await currentPrivateNetworks()).find((n) => n.id === cfg.privateNetworkId && n.address === cfg.directBindHost)
      : undefined
    const privateReady = !cfg.privateNetworkId || !!network
    if (epoch !== this.connectivityEpoch || this.configuring) {
      throw new WorkbenchError('CONFLICT', '连接配置正在变化，请刷新后重试。', 409)
    }
    const active = this.listActiveDevices()
    if (repairDeviceId && !active.some((d) => d.deviceId === repairDeviceId)) {
      throw new WorkbenchError('FORBIDDEN', '原设备不可用，不能生成修复码。', 403)
    }
    const deviceId = repairDeviceId || randomBytes(16).toString('hex')
    const { relayUrl, relayGrant, relayUnavailable } = this.getRouteDetails(cfg, deviceId)
    const directUrl = privateReady ? this.directEndpoint(cfg) : ''
    if (!relayUrl && !directUrl) {
      throw new WorkbenchError('CONFLICT', relayUnavailable || this.directError || '请先选择当前私网或开启远程连接。', 409)
    }
    if (!repairDeviceId && active.length >= MAX_PAIRED_MOBILE_DEVICES) {
      throw new WorkbenchError(
        'CONFLICT',
        `本主机已达移动设备配对上限（${MAX_PAIRED_MOBILE_DEVICES}/${MAX_PAIRED_MOBILE_DEVICES} 台），请先吊销闲置设备后再生成新配对码。`,
        409,
        { code: 'DEVICE_LIMIT_REACHED', activeCount: String(active.length), maxDevices: String(MAX_PAIRED_MOBILE_DEVICES) },
      )
    }
    const clampedTtl = Math.max(30, Math.min(DEFAULT_PAIRING_TTL_SECONDS, Math.floor(ttlSeconds)))
    const code = randomBytes(16).toString('base64url')
    const nowMs = Date.now()
    const expiresAtMs = nowMs + clampedTtl * 1000
    const createdAt = new Date(nowMs).toISOString()
    const expiresAt = new Date(expiresAtMs).toISOString()
    const qrPayload: PairingQrPayload = {
      v: 1,
      hostId: cfg.hostId,
      hostAlias: cfg.hostAlias,
      hostPubKey: cfg.hostPubKey,
      hostFingerprint: cfg.hostFingerprint,
      shortFingerprint: cfg.shortFingerprint,
      code,
      expiresAt,
      deviceId,
      ...(repairDeviceId ? { repairDeviceId } : {}),
      ...(relayUrl ? { relayUrl, relayGrant } : {}),
      ...(relayUnavailable ? { relayUnavailable } : {}),
      ...(directUrl ? { directUrl } : {}),
      platform: this.capabilities.platform,
      arch: this.capabilities.arch,
      canDeliver: this.capabilities.canDeliver(),
    }
    const pairingUri = encodeMobilePairingUri(qrPayload)
    const status = await this.pairing.create(qrPayload, cfg.hostPrivKey, network)
    this.recordAudit({
      deviceId: 'local_admin',
      deviceName: '本机高权管理面',
      level: 'ADMIN',
      action: repairDeviceId ? 'generate_repair_code' : 'generate_pairing_code',
      path: '/api/mobile/admin/pairing-code',
      verifyMethod: 'owner',
      outcome: 'allowed',
      detail: `ttl=${clampedTtl}s`,
    })
    return {
      ...status,
      code,
      createdAt,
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
  ): Promise<
    | { readonly ok: true; readonly box: SealedBoxPayload; readonly deviceId: string }
    | { readonly ok: false; readonly box?: SealedBoxPayload; readonly errorCode: string; readonly errorMessage: string }
  > {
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

    const rejectExchange = async (errorCode: string, errorMessage: string) => {
      const response = { ok: false as const, errorCode, errorMessage, challenge: req.challenge }
      const box = await sealMobileBox(req.devicePubKey, response, `pair-ack|${cfg.hostId}|${requestId}`)
      return { ...response, box }
    }
    // Atomic synchronous check-and-consume (no await inside this critical section -> race-safe for E-01!)
    const nowMs = Date.now()
    if (!this.pairing.matches(req)) {
      return rejectExchange('PAIRING_CODE_INVALID', '配对码已过期或失效，请在目标主机本机重新生成。')
    }
    if (
      !/^[A-Za-z0-9_.:-]{8,64}$/.test(req.deviceId) ||
      this.findDevice(req.deviceId) ||
      req.deviceFingerprint !== computedFp.fingerprint
    ) {
      return rejectExchange('INVALID_DEVICE', '设备身份无效或已登记，请核对原设备。')
    }
    const approved = this.pairing.status()?.approved
    this.pairing.cancel()
    if (this.listActiveDevices().length >= MAX_PAIRED_MOBILE_DEVICES) {
      return rejectExchange('DEVICE_LIMIT_REACHED', '目标主机已满额（5 台设备）。')
    }
    const nowIso = new Date(nowMs).toISOString()
    const deviceId = req.deviceId
    const record: StoredPairedMobileDevice = {
      deviceId,
      deviceName: String(req.deviceName || 'YSS 移动设备')
        .trim()
        .slice(0, 60),
      devicePlatform: req.devicePlatform === 'ios' || req.devicePlatform === 'android' ? req.devicePlatform : 'web',
      devicePubKey: req.devicePubKey,
      deviceFingerprint: computedFp.fingerprint,
      highPrivilege: false, // MOB-05a: ALWAYS defaults to false!
      status: 'active',
      pairedAt: nowIso,
      lastActiveAt: nowIso,
      revokedAt: null,
      revokeReason: null,
      pushToken: '',
      pushChannel: 'none',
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
      verifyMethod: approved ? 'device_code_owner_confirmed' : 'qr_120s_single_use',
      outcome: 'allowed',
      detail: `platform=${record.devicePlatform},highPrivilege=false`,
    })

    const responsePayload: PairingSealedResponse = {
      ok: true,
      challenge: req.challenge,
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
      iosActionKey: undefined,
      trustVersion: (dev.trustVersion ?? 0) + 1,
      fullAccessVerifiedSessions: [],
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
    this.clearPrivate(deviceId)
    this.repo.saveDevice(next)
    this.pairing.revoke(deviceId)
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
    this.clearPrivate(deviceId)
    this.repo.deleteDevice(deviceId)
    this.pairing.revoke(deviceId)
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

  /** MOB-16: Tracks which `fullAccess` conversations a specific L3 device has already passed initial L3 verification for. */
  isFullAccessSessionVerified(deviceId: string, conversationId: string): boolean {
    const dev = this.repo.findDevice(deviceId)
    if (!dev || dev.status !== 'active' || !dev.highPrivilege) return false
    return !!dev.iosActionKey && !this.actionProofs.reason(dev) && dev.fullAccessVerifiedSessions.includes(conversationId)
  }

  markFullAccessSessionVerified(deviceId: string, conversationId: string): void {
    const dev = this.repo.findDevice(deviceId)
    if (!dev || dev.status !== 'active' || !dev.highPrivilege) return
    if (dev.fullAccessVerifiedSessions.includes(conversationId)) return
    const nextSessions = [...dev.fullAccessVerifiedSessions.slice(-49), conversationId]
    this.repo.saveDevice({ ...dev, fullAccessVerifiedSessions: nextSessions })
  }

  trackDeviceInFlightJob(deviceId: string, jobId: string): void {
    const set = this.deviceInFlightJobs.get(deviceId) ?? new Set<string>()
    set.add(jobId)
    this.deviceInFlightJobs.set(deviceId, set)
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
    const event: StoredMobileAuditEvent = { id: `maud_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`, ...input, createdAt: new Date().toISOString() }
    this.repo.appendAuditEvent(event)
    return event
  }

  listAudit(deviceId?: string, limit = 100): StoredMobileAuditEvent[] {
    return this.repo.listAuditEvents(deviceId, limit)
  }
}
