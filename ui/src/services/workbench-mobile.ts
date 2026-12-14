import { apiRequest } from './workbench'

export type MobilePushCategory = 'waitingInput' | 'suspended' | 'finished' | 'interrupted'

export interface MobilePairedDeviceSummary {
  deviceId: string
  deviceName: string
  devicePlatform: 'ios' | 'android' | 'web'
  deviceFingerprint: string
  pilotPublicKey?: string
  highPrivilege: boolean
  status: 'active' | 'revoked'
  pairedAt: string
  lastActiveAt: string
  revokedAt: string | null
  revokeReason: string | null
  pushChannel: 'apns' | 'fcm' | 'none'
  diagnostic?: { gateway:string; apple:string; permission:string; registration:string; openedAt?:string; at?:string; environment?:string; observedAt?:string }
  hasPushToken: boolean
  inFlightJobIds: string[]
}

export type MobileRelayMode = 'public' | 'custom' | 'off'

export interface MobilePairingStatus {
  inviteId: string
  expiresAt: string
  remainingSeconds: number
  repairDeviceId?: string
  deviceCode?: string
  bonjourName?: string
  localError?: string
  remote: boolean
  approved: boolean
  pending?: { requestId: string; deviceName: string; words: string[] }
}

export interface MobileAdminStatusSnapshot {
  hostId: string
  hostAlias: string
  hostPubKey: string
  hostFingerprint: string
  shortFingerprint: string
  hostMode: 'desktop' | 'daemon'
  platform: string
  arch: string
  canDeliver: boolean
  relayMode: MobileRelayMode
  customRelayUrl: string
  relayUrl: string
  relayConnected: boolean
  relayUnavailable: string
  privateNetworks: Array<{ id: string; name: string; address: string; prefix: number }>
  privateNetworkId: string
  directReady: boolean
  directError: string
  hasRelayToken: boolean
  directUrl: string
  directListenEnabled: boolean
  directBindHost: string
  directPort: number
  directListeningUrl: string | null
  pushBridge: {
    mode:'off'|'official'|'self'
    hasApnsGateway: boolean
    apnsGatewayUrl: string
    hasFcmGateway: boolean
    fcmGatewayUrl: string
    wecomWebhookUrl: string
    feishuWebhookUrl: string
    enabledCategories: Record<MobilePushCategory, boolean>
  }
  activeDeviceCount: number
  maxDevices: number
  activePairingCode: MobilePairingStatus | null
  devices: MobilePairedDeviceSummary[]
}

export interface MobilePairingCodeResult extends MobilePairingStatus {
  code: string
  createdAt: string
  expiresAt: string
  ttlSeconds: number
  pairingUri: string
  activeDeviceCount: number
  maxDevices: number
}

export interface MobileHostConfigUpdate {
  hostAlias?: string
  relayMode?: MobileRelayMode
  relayUrl?: string
  relayToken?: string
  directUrl?: string
  directListenEnabled?: boolean
  privateNetworkId?: string
  directBindHost?: string
  directPort?: number
  pushBridge?: {
    mode?:'off'|'official'|'self'
    apnsGatewayUrl?: string
    apnsGatewayToken?: string
    fcmGatewayUrl?: string
    fcmGatewayToken?: string
    wecomWebhookUrl?: string
    feishuWebhookUrl?: string
    enabledCategories?: Partial<Record<MobilePushCategory, boolean>>
  }
}

export interface MobileAuditEventItem {
  id: string
  deviceId: string
  deviceName: string
  level: 'L0' | 'L1' | 'L2' | 'L3' | 'ADMIN'
  action: string
  path: string
  verifyMethod: string
  outcome: 'allowed' | 'denied' | 'conflict'
  detail?: string
  createdAt: string
}

interface MobileAdminBridge {
  mobileAdmin?: (path: string, body?: unknown) => Promise<unknown>
}

// Owner credentials stay in Electron. The regular browser retains the server's access checks.
async function mobileAdminRequest<T>(
  path: string,
  options: { method?: 'POST'; body?: unknown; signal?: AbortSignal },
): Promise<T> {
  const bridge = (window as Window & { yssDesktopNavigation?: MobileAdminBridge }).yssDesktopNavigation
  if (!bridge?.mobileAdmin) {
    return apiRequest<T>(path, { ...options, trackIntent: false, persistInBrowser: false, retryUncertain: false })
  }
  options.signal?.throwIfAborted()
  const result = await bridge.mobileAdmin(path, options.body)
  options.signal?.throwIfAborted()
  return result as T
}

export function fetchMobileAdminStatus(signal?: AbortSignal) {
  return mobileAdminRequest<MobileAdminStatusSnapshot>('/api/mobile/admin/status', { signal })
}

export function saveMobileHostConfig(patch: MobileHostConfigUpdate) {
  return mobileAdminRequest<MobileAdminStatusSnapshot>('/api/mobile/admin/config', {
    method: 'POST',
    body: patch,
  })
}

export function generateMobilePairingCode(ttlSeconds = 120, repairDeviceId?: string) {
  return mobileAdminRequest<MobilePairingCodeResult>('/api/mobile/admin/pairing-code', {
    method: 'POST',
    body: { ttlSeconds, repairDeviceId },
  })
}

export function fetchMobilePairingStatus() {
  return mobileAdminRequest<{ activePairingCode: MobilePairingStatus | null }>('/api/mobile/admin/pairing-status', {})
}

export function decideMobilePairing(input: {
  inviteId: string
  requestId?: string
  action: 'approve' | 'reject' | 'cancel'
  wordsConfirmed?: true
}) {
  return mobileAdminRequest<{ ok: boolean }>('/api/mobile/admin/pairing-decision', { method: 'POST', body: input })
}

export function setMobileDeviceHighPrivilege(deviceId: string, highPrivilege: boolean) {
  return mobileAdminRequest<{ ok: boolean; deviceId: string; highPrivilege: boolean }>(
    `/api/mobile/admin/devices/${encodeURIComponent(deviceId)}/grant`,
    {
      method: 'POST',
      body: { highPrivilege },
    },
  )
}

export function revokeMobileDevice(deviceId: string, options: { stopInFlightRounds: boolean; reason?: string }) {
  return mobileAdminRequest<{
    ok: boolean
    deviceId: string
    status: string
    stoppedInFlightRounds: boolean
    inFlightJobIds: string[]
  }>(`/api/mobile/admin/devices/${encodeURIComponent(deviceId)}/revoke`, {
    method: 'POST',
    body: options,
  })
}

export function fetchMobileAuditLog(limit = 50, signal?: AbortSignal) {
  return mobileAdminRequest<{ items: MobileAuditEventItem[] }>(`/api/mobile/admin/audit?limit=${limit}`, { signal })
}

export function sendMobileTestPush(deviceId:string) {
  return mobileAdminRequest<{
    deliveredDevices: number
    deliveredWecom: boolean
    deliveredFeishu: boolean
    errors: string[]
  }>('/api/mobile/admin/push-test', {
    method: 'POST',
    body: {deviceId},
  })
}

export interface MobileMark {
  id: string
  deviceId: string
  deviceName: string
  conversationId: string
  matterId: string
  jobId: string
  projectId: string
  version: string
  note: string
  createdAt: string
  openedAt?: string
  checkedAt?: string
}
export const fetchPersonalMarks = () =>
  mobileAdminRequest<{ marks: MobileMark[] }>('/api/mobile/admin/marks', {})
export const locatePersonalMark = (m: MobileMark, action: 'locate' | 'opened' | 'checked') =>
  mobileAdminRequest<MobileMark & { title: string; text: string; label: string; archived: boolean }>(
    '/api/mobile/admin/marks',
    { method: 'POST', body: { id: m.id, deviceId: m.deviceId, action } },
  )
