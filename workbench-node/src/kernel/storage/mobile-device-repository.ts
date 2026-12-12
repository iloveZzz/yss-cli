import type { ModelRow, WorkbenchStore } from '../../store.js'
import type { PushEventCategory } from '../../protocol/mobile-e2ee.js'
import { assertRecordKindOwner } from './record-ownership.js'

const HOST_CONFIG_KIND = 'mobileHostConfig'
const PAIRED_DEVICE_KIND = 'mobilePairedDevice'
const AUDIT_EVENT_KIND = 'mobileAuditEvent'
const DEVICE_DRAFT_KIND = 'mobileDeviceDraft'

assertRecordKindOwner(HOST_CONFIG_KIND, 'kernel')
assertRecordKindOwner(PAIRED_DEVICE_KIND, 'kernel')
assertRecordKindOwner(AUDIT_EVENT_KIND, 'kernel')
assertRecordKindOwner(DEVICE_DRAFT_KIND, 'kernel')

export interface StoredPushBridgeConfig {
  apnsGatewayUrl?: string
  apnsGatewayToken?: string
  fcmGatewayUrl?: string
  fcmGatewayToken?: string
  wecomWebhookUrl?: string
  feishuWebhookUrl?: string
  enabledCategories: Record<PushEventCategory, boolean>
}

export interface StoredMobileHostConfig {
  id: 'main'
  hostId: string
  hostAlias: string
  hostPubKey: string
  hostPrivKey: string
  hostFingerprint: string
  shortFingerprint: string
  relayUrl: string
  relayToken: string
  directUrl: string
  directListenEnabled: boolean
  directBindHost: string
  directPort: number
  pushBridge: StoredPushBridgeConfig
  updatedAt: string
}

export interface StoredPairedMobileDevice {
  deviceId: string
  deviceName: string
  devicePlatform: 'ios' | 'android' | 'web'
  devicePubKey: string
  deviceFingerprint: string
  highPrivilege: boolean
  status: 'active' | 'revoked'
  pairedAt: string
  lastActiveAt: string
  revokedAt?: string | null
  revokeReason?: string | null
  pushToken: string
  pushChannel: 'apns' | 'fcm' | 'none'
  pushCategories: Record<PushEventCategory, boolean>
  fullAccessVerifiedSessions: string[]
}

export interface StoredMobileAuditEvent {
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

export interface StoredUnconsumedSteerReceipt {
  steerId: string
  requestId: string
  conversationId: string
  jobId: string
  deviceId: string
  text: string
  createdAt: string
}

export interface StoredDeviceDraftSlot {
  deviceId: string
  pendingUnconsumedSteers: StoredUnconsumedSteerReceipt[]
  updatedAt: string
}

/**
 * Single-writer `kernel` repository for YSS Bot Mobile host identity, paired devices,
 * audit trail, and per-device offline unconsumed-steer receipts (R7 & R15 compliant).
 */
export class MobileDeviceRepository {
  constructor(private readonly store: WorkbenchStore) {}

  findHostConfig(): StoredMobileHostConfig | null {
    const row = this.store.extensionById(HOST_CONFIG_KIND, 'main')
    return row ? (row as unknown as StoredMobileHostConfig) : null
  }

  saveHostConfig(config: StoredMobileHostConfig): void {
    this.store.saveExtension(HOST_CONFIG_KIND, 'main', config as unknown as ModelRow)
  }

  findDevice(deviceId: string): StoredPairedMobileDevice | null {
    const row = this.store.extensionById(PAIRED_DEVICE_KIND, deviceId)
    return row ? (row as unknown as StoredPairedMobileDevice) : null
  }

  listDevices(): StoredPairedMobileDevice[] {
    return this.store
      .extensionRows(PAIRED_DEVICE_KIND)
      .map((row) => row as unknown as StoredPairedMobileDevice)
      .sort((a, b) => b.pairedAt.localeCompare(a.pairedAt))
  }

  saveDevice(device: StoredPairedMobileDevice): void {
    this.store.saveExtension(PAIRED_DEVICE_KIND, device.deviceId, device as unknown as ModelRow)
  }

  deleteDevice(deviceId: string): void {
    this.store.deleteExtension(PAIRED_DEVICE_KIND, deviceId)
  }

  appendAuditEvent(event: StoredMobileAuditEvent): void {
    this.store.saveExtension(AUDIT_EVENT_KIND, event.id, event as unknown as ModelRow)
    const rows = this.store.extensionRows(AUDIT_EVENT_KIND)
    if (rows.length > 500) {
      const sorted = rows
        .map((r) => r as unknown as StoredMobileAuditEvent)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      const toTrim = sorted.slice(0, sorted.length - 500)
      for (const old of toTrim) {
        this.store.deleteExtension(AUDIT_EVENT_KIND, old.id)
      }
    }
  }

  listAuditEvents(deviceId?: string, limit = 100): StoredMobileAuditEvent[] {
    const all = this.store
      .extensionRows(AUDIT_EVENT_KIND)
      .map((r) => r as unknown as StoredMobileAuditEvent)
      .filter((e) => !deviceId || e.deviceId === deviceId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return all.slice(0, Math.max(1, Math.min(500, limit)))
  }

  findDeviceDraftSlot(deviceId: string): StoredDeviceDraftSlot | null {
    const row = this.store.extensionById(DEVICE_DRAFT_KIND, deviceId)
    return row ? (row as unknown as StoredDeviceDraftSlot) : null
  }

  saveDeviceDraftSlot(slot: StoredDeviceDraftSlot): void {
    this.store.saveExtension(DEVICE_DRAFT_KIND, slot.deviceId, slot as unknown as ModelRow)
  }

  deleteDeviceDraftSlot(deviceId: string): void {
    this.store.deleteExtension(DEVICE_DRAFT_KIND, deviceId)
  }
}
