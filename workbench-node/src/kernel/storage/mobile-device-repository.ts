import type { MobilePrivate } from '../mobile/mobile-private-types.js'
import { createHash } from 'node:crypto'
import type { ModelRow, WorkbenchStore } from '../../store.js'
import type { PushEventCategory } from '../../protocol/mobile-e2ee.js'
import { assertRecordKindOwner } from './record-ownership.js'

const HOST_CONFIG_KIND = 'mobileHostConfig'
const PAIRED_DEVICE_KIND = 'mobilePairedDevice'
const AUDIT_EVENT_KIND = 'mobileAuditEvent'
const DEVICE_DRAFT_KIND = 'mobileDeviceDraft'
const OPERATION_KIND = 'mobileOperation'
const DESKTOP_OPEN_KIND = 'mobileDesktopOpen'

assertRecordKindOwner('mobilePrivate','kernel')
assertRecordKindOwner(HOST_CONFIG_KIND, 'kernel')
assertRecordKindOwner(PAIRED_DEVICE_KIND, 'kernel')
assertRecordKindOwner(AUDIT_EVENT_KIND, 'kernel')
assertRecordKindOwner(DEVICE_DRAFT_KIND, 'kernel')
assertRecordKindOwner(OPERATION_KIND, 'kernel')
assertRecordKindOwner(DESKTOP_OPEN_KIND, 'kernel')

export type MobileOperationItem = {
  id: string
  attempt: number
  name: string
  type: 'job' | 'task'
  state: string
  settled?: boolean
  at?: string
  reason?: string
}
export type StoredMobileOperation = {
  id: string
  device: string
  digest: string
  path: string
  state: string
  revision: number
  cid: string
  items: MobileOperationItem[]
  updatedAt: string
}

function operationKey(device: string, id: string) {
  return createHash('sha256').update(JSON.stringify([device, id])).digest('hex').slice(0, 32)
}

export interface StoredPushBridgeConfig {
  mode?: 'self' | 'official' | 'off'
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
  relayMode?: 'public' | 'custom' | 'off'
  relayUrl: string
  relayToken: string
  directUrl: string
  directListenEnabled: boolean
  privateNetworkId?: string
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
  trustVersion?: number
  iosActionKey?: { team: string; publicKey: string }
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

  retirements():string[] {
    return (this.store.extensionById('mobilePrivate','retired')?.generations as string[]|undefined)??[]
  }
  enqueueRetirement(generation:string){
    this.store.saveExtension('mobilePrivate','retired',{generations:[...new Set([...this.retirements(),generation])]})
  }
  dequeueRetirement(generation:string){
    this.store.saveExtension('mobilePrivate','retired',{generations:this.retirements().filter(g=>g!==generation)})
  }
  privateFor(device:string):MobilePrivate {
    return this.store.extensionById('mobilePrivate',device) ?? {}
  }
  savePrivate(device:string, value:MobilePrivate) {
    this.store.saveExtension('mobilePrivate',device,{ ...value })
  }
  clearPrivate(device:string) {
    this.store.deleteExtension('mobilePrivate',device)
  }

  findOperation(device: string, id: string): StoredMobileOperation | undefined {
    const record = this.store.extensionById(OPERATION_KIND, operationKey(device, id))
    if (!record || record.device !== device || record.id !== id) return
    return record as StoredMobileOperation
  }

  saveOperation(op: StoredMobileOperation) {
    this.store.saveExtension(OPERATION_KIND, operationKey(op.device, op.id), { ...op })
  }

  saveDesktopOpen(id: string, version: unknown, openedAt: string) {
    this.store.saveExtension(DESKTOP_OPEN_KIND, id, { openedAt, version })
  }

  desktopOpenedAt(id: string, version: unknown) {
    const record = this.store.extensionById(DESKTOP_OPEN_KIND, id)
    return record && record.version === version ? record.openedAt : undefined
  }

  questionHistory(id: string) {
    return this.store.mobileQuestionHistory(id)
  }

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
