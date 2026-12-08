import { assertRecordKindOwner } from '../../../kernel/storage/record-ownership.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'

const DELIVERY_KINDS = new Set([
  'botDelivery',
  'botDeliveryAcceptanceRequest',
  'botDeliveryCandidate',
  'botDeliveryCycle',
  'botDeliveryEvidenceBasis',
  'botDeliveryFrozen',
  'botDeliverySession',
  'deliveryRequest',
])

const MANDATE_KINDS = new Set([
  'botDeliveryMandate',
  'botDeliveryMandateReceipt',
  'botCoordinatorMandate',
  'botL1Draft',
])

const QUEUE_KINDS = new Set([
  'agentQueue',
  'unifiedQueueItem',
  'unifiedQueueMeta',
  'unifiedQueueRequest',
])

/** Single-writer repository for delivery aggregates (`delivery-autonomy`, 8 kinds). */
export class DeliveryRepository {
  constructor(private readonly store: WorkbenchStore) {}

  find(kind: string, id: string): ModelRow | null {
    assertRecordKindOwner(kind, 'delivery-autonomy')
    if (!DELIVERY_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to DeliveryRepository`)
    return this.store.extensionById(kind, id)
  }

  list(kind: string): ModelRow[] {
    assertRecordKindOwner(kind, 'delivery-autonomy')
    if (!DELIVERY_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to DeliveryRepository`)
    return this.store.extensionRows(kind)
  }

  save(kind: string, id: string, payload: ModelRow): ModelRow {
    assertRecordKindOwner(kind, 'delivery-autonomy')
    if (!DELIVERY_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to DeliveryRepository`)
    return this.store.saveExtension(kind, id, payload)
  }
}

/** Single-writer repository for mandates, coordinator DAGs, and L1 drafts (`delivery-autonomy`, 4 kinds). */
export class MandateRepository {
  constructor(private readonly store: WorkbenchStore) {}

  find(kind: string, id: string): ModelRow | null {
    assertRecordKindOwner(kind, 'delivery-autonomy')
    if (!MANDATE_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to MandateRepository`)
    return this.store.extensionById(kind, id)
  }

  list(kind: string): ModelRow[] {
    assertRecordKindOwner(kind, 'delivery-autonomy')
    if (!MANDATE_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to MandateRepository`)
    return this.store.extensionRows(kind)
  }

  save(kind: string, id: string, payload: ModelRow): ModelRow {
    assertRecordKindOwner(kind, 'delivery-autonomy')
    if (!MANDATE_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to MandateRepository`)
    return this.store.saveExtension(kind, id, payload)
  }
}

/** Single-writer repository for unified queue & legacy agent queue records (`delivery-autonomy`, 4 kinds). */
export class QueueRepository {
  constructor(private readonly store: WorkbenchStore) {}

  find(kind: string, id: string): ModelRow | null {
    assertRecordKindOwner(kind, 'delivery-autonomy')
    if (!QUEUE_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to QueueRepository`)
    return this.store.extensionById(kind, id)
  }

  list(kind: string): ModelRow[] {
    assertRecordKindOwner(kind, 'delivery-autonomy')
    if (!QUEUE_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to QueueRepository`)
    return this.store.extensionRows(kind)
  }

  save(kind: string, id: string, payload: ModelRow): ModelRow {
    assertRecordKindOwner(kind, 'delivery-autonomy')
    if (!QUEUE_KINDS.has(kind)) throw new Error(`Kind "${kind}" does not belong to QueueRepository`)
    return this.store.saveExtension(kind, id, payload)
  }
}
