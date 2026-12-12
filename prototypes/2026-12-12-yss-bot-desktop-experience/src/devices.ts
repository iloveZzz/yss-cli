import type { MobileAdminStatusSnapshot, MobileAuditEventItem } from '@/services/workbench-mobile'
import { initialDevices, stopTask, type Task } from './model'
const today = new Date().toISOString()
const events: MobileAuditEventItem[] = []
const status: MobileAdminStatusSnapshot = {
  hostId: 'offline-demo',
  hostAlias: 'MacBook Pro',
  hostPubKey: '',
  hostFingerprint: 'DEMO-9A4F',
  shortFingerprint: '9A4F',
  hostMode: 'desktop',
  platform: 'darwin',
  arch: 'arm64',
  canDeliver: true,
  relayUrl: '',
  relayConnected: false,
  hasRelayToken: false,
  directUrl: '',
  directListenEnabled: false,
  directBindHost: '',
  directPort: 0,
  directListeningUrl: null,
  pushBridge: {
    hasApnsGateway: false,
    apnsGatewayUrl: '',
    hasFcmGateway: false,
    fcmGatewayUrl: '',
    wecomWebhookUrl: '',
    feishuWebhookUrl: '',
    enabledCategories: { waitingInput: true, suspended: true, finished: true, interrupted: true },
  },
  activeDeviceCount: initialDevices.length,
  maxDevices: 5,
  activePairingCode: null,
  devices: initialDevices.map((d) => ({
    deviceId: d.id,
    deviceName: d.name,
    devicePlatform: d.active ? 'ios' : 'android',
    deviceFingerprint: d.id,
    highPrivilege: d.trusted,
    status: 'active',
    pairedAt: today,
    lastActiveAt: today,
    revokedAt: null,
    revokeReason: null,
    pushChannel: 'none',
    hasPushToken: false,
    inFlightJobIds: [],
  })),
}
let serial = 0
export function mobile(path: string, body: Record<string, unknown>, tasks: Task[]) {
  const found = status.devices.find((d) => path.includes('/devices/' + d.deviceId + '/'))
  if (path.includes('/audit')) return { items: events.slice() }
  if (path.endsWith('/push-test'))
    return {
      deliveredDevices: 0,
      deliveredWecom: false,
      deliveredFeishu: false,
      errors: ['离线示例未连接通知服务。'],
    }
  if (path.endsWith('/config')) {
    const { hostAlias, relayUrl, directUrl, directListenEnabled, pushBridge } = body
    Object.assign(status, { hostAlias, relayUrl, directUrl, directListenEnabled })
    Object.assign(status.pushBridge, pushBridge)
  } else if (path.endsWith('/pairing-code')) {
    const code = String(264813 + ++serial * 17)
    const expiresAt = new Date(Date.now() + 120000).toISOString()
    status.activePairingCode = { expiresAt, remainingSeconds: 120 }
    return {
      code,
      ttlSeconds: 120,
      expiresAt,
      createdAt: new Date().toISOString(),
      pairingUri: 'demo://offline/' + code,
      activeDeviceCount: status.activeDeviceCount,
      maxDevices: 5,
    }
  } else if (found) {
    const revoke = path.endsWith('/revoke')
    if (revoke) {
      found.status = 'revoked'
      if (body.stopInFlightRounds) tasks.filter((t) => t.device === found.deviceId).forEach(stopTask)
    } else found.highPrivilege = !!body.highPrivilege
    events.unshift({
      id: String(events.length),
      deviceId: found.deviceId,
      deviceName: found.deviceName,
      level: 'ADMIN',
      action: revoke ? '吊销设备' : found.highPrivilege ? '开启高权授信' : '关闭高权授信',
      path: '',
      verifyMethod: 'owner',
      outcome: 'allowed',
      createdAt: new Date().toISOString(),
    })
    return { ok: true, ...found, stoppedInFlightRounds: !!body.stopInFlightRounds }
  } else if (!path.endsWith('/status')) throw new Error('离线示例未接入该功能。')
  status.activeDeviceCount = status.devices.filter((d) => d.status === 'active').length
  for (const d of status.devices)
    d.inFlightJobIds = tasks.filter((t) => t.device === d.deviceId && t.phase !== 'finished').map((t) => t.id)
  return structuredClone(status)
}
export function canActOnPhone() {
  return status.devices.some((d) => d.deviceId === 'A71C' && d.highPrivilege && d.status === 'active')
}
