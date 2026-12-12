import { apiRequest } from './workbench'

export type MobilePushCategory = 'waitingInput' | 'suspended' | 'finished' | 'interrupted'

export interface MobilePairedDeviceSummary {
  deviceId: string
  deviceName: string
  devicePlatform: 'ios' | 'android' | 'web'
  deviceFingerprint: string
  highPrivilege: boolean
  status: 'active' | 'revoked'
  pairedAt: string
  lastActiveAt: string
  revokedAt: string | null
  revokeReason: string | null
  pushChannel: 'apns' | 'fcm' | 'none'
  hasPushToken: boolean
  inFlightJobIds: string[]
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
  relayUrl: string
  relayConnected: boolean
  hasRelayToken: boolean
  directUrl: string
  directListenEnabled: boolean
  directBindHost: string
  directPort: number
  directListeningUrl: string | null
  pushBridge: {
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
  activePairingCode: {
    expiresAt: string
    remainingSeconds: number
  } | null
  devices: MobilePairedDeviceSummary[]
}

export interface MobilePairingCodeResult {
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
  relayUrl?: string
  relayToken?: string
  directUrl?: string
  directListenEnabled?: boolean
  directBindHost?: string
  directPort?: number
  pushBridge?: {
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

export function fetchMobileAdminStatus(signal?: AbortSignal) {
  return apiRequest<MobileAdminStatusSnapshot>('/api/mobile/admin/status', { signal })
}

export function saveMobileHostConfig(patch: MobileHostConfigUpdate) {
  return apiRequest<MobileAdminStatusSnapshot>('/api/mobile/admin/config', {
    method: 'POST',
    body: patch,
  })
}

export function generateMobilePairingCode(ttlSeconds = 120) {
  return apiRequest<MobilePairingCodeResult>('/api/mobile/admin/pairing-code', {
    method: 'POST',
    body: { ttlSeconds },
  })
}

export function setMobileDeviceHighPrivilege(deviceId: string, highPrivilege: boolean) {
  return apiRequest<{ ok: boolean; deviceId: string; highPrivilege: boolean }>(
    `/api/mobile/admin/devices/${encodeURIComponent(deviceId)}/grant`,
    {
      method: 'POST',
      body: { highPrivilege },
    },
  )
}

export function revokeMobileDevice(deviceId: string, options: { stopInFlightRounds: boolean; reason?: string }) {
  return apiRequest<{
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
  return apiRequest<{ items: MobileAuditEventItem[] }>(`/api/mobile/admin/audit?limit=${limit}`, { signal })
}

export function sendMobileTestPush() {
  return apiRequest<{
    deliveredDevices: number
    deliveredWecom: boolean
    deliveredFeishu: boolean
    errors: string[]
  }>('/api/mobile/admin/push-test', {
    method: 'POST',
    body: {},
  })
}
