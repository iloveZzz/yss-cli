import { z } from 'zod'
import { createTypedCollection, type IndexedJsonPath, type TypedCollection } from '../../../kernel/storage/typed-collection.js'
import type { RegisteredRecordKind } from '../../../kernel/storage/record-ownership.js'
import { identifier, WorkbenchError } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import { asDeliveryTask, currentScope, DELIVERY_TASK_KIND } from '../application/bot-delivery-types.js'
import { readEvidenceBasisText, type FrozenBasisRef } from './bot-delivery-evidence.js'

const looseObjectSchema = z.object({}).passthrough() as z.ZodType<ModelRow>
const coreExecutionSchema = z.object({ id: z.string().min(1), status: z.string().min(1) }).passthrough() as z.ZodType<ModelRow>
/**
 * Legacy Rust-workbench `botDelivery` records (migrated via `workbench adopt`) store `revisions[]`
 * without a top-level `status` field and are safely skipped by `asDeliveryTask()`.
 * Write paths remain strictly validated by `coreExecutionSchema`; truly corrupt rows still fail closed.
 */
const botDeliveryReadSchema = z.object({
  id: z.string().min(1),
  status: z.string().min(1).optional(),
  revisions: z.array(z.unknown()).optional(),
}).passthrough().superRefine((val, ctx) => {
  const hasStatus = typeof val.status === 'string' && val.status.length > 0
  const isLegacyRustDelivery = Array.isArray(val.revisions)
  if (!hasStatus && !isLegacyRustDelivery) {
    ctx.addIssue({
      code: 'custom',
      path: ['status'],
      message: 'missing required status (and not a legacy Rust botDelivery record with revisions[])',
    })
  }
}) as z.ZodType<ModelRow>

type DeliveryKind =
  | 'botDelivery'
  | 'botDeliveryAcceptanceRequest'
  | 'botDeliveryCandidate'
  | 'botDeliveryCycle'
  | 'botDeliveryEvidenceBasis'
  | 'botDeliveryFrozen'
  | 'botDeliverySession'
  | 'deliveryRequest'

type MandateKind =
  | 'botDeliveryMandate'
  | 'botDeliveryMandateReceipt'
  | 'botCoordinatorMandate'
  | 'botL1Draft'

type QueueKind =
  | 'agentQueue'
  | 'unifiedQueueItem'
  | 'unifiedQueueMeta'
  | 'unifiedQueueRequest'

/** Single-writer strongly-typed repository for delivery aggregates (`delivery-autonomy`, 8 kinds). */
export class DeliveryRepository {
  private readonly collections = new Map<DeliveryKind, TypedCollection<ModelRow, IndexedJsonPath>>()

  constructor(private readonly store: WorkbenchStore) {
    const configs: Array<{ kind: DeliveryKind, indexes: IndexedJsonPath[], failClosed?: boolean }> = [
      { kind: 'botDelivery', indexes: ['$.specId', '$.projectId', '$.status'], failClosed: true },
      { kind: 'botDeliveryAcceptanceRequest', indexes: ['$.deliveryId', '$.requestId'] },
      { kind: 'botDeliveryCandidate', indexes: ['$.deliveryId'] },
      { kind: 'botDeliveryCycle', indexes: ['$.deliveryId'] },
      { kind: 'botDeliveryEvidenceBasis', indexes: ['$.deliveryId'] },
      { kind: 'botDeliveryFrozen', indexes: ['$.deliveryId'] },
      { kind: 'botDeliverySession', indexes: ['$.deliveryId'] },
      { kind: 'deliveryRequest', indexes: ['$.requestId'] },
    ]
    for (const cfg of configs) {
      this.collections.set(cfg.kind, createTypedCollection(store, {
        owner: 'delivery-autonomy',
        kind: cfg.kind as RegisteredRecordKind,
        writeSchema: cfg.failClosed ? coreExecutionSchema : looseObjectSchema,
        readSchema: cfg.kind === 'botDelivery'
          ? botDeliveryReadSchema
          : (cfg.failClosed ? coreExecutionSchema : looseObjectSchema),
        readFailurePolicy: cfg.failClosed ? 'fail-closed' : 'quarantine-and-warn',
        indexedPaths: cfg.indexes,
      }))
    }
  }

  collection(kind: DeliveryKind): TypedCollection<ModelRow, IndexedJsonPath> {
    const col = this.collections.get(kind)
    if (!col) throw new Error(`Kind "${kind}" does not belong to DeliveryRepository`)
    return col
  }

  find(kind: DeliveryKind, id: string): ModelRow | null {
    return this.collection(kind).findById(id)
  }

  list(kind: DeliveryKind): ModelRow[] {
    return this.collection(kind).listAll()
  }

  listByIndex(kind: DeliveryKind, path: IndexedJsonPath, value: string): ModelRow[] {
    return this.collection(kind).listByIndex(path, value)
  }

  save(kind: DeliveryKind, id: string, payload: ModelRow): ModelRow {
    return this.collection(kind).save(id, payload)
  }

  readEvidenceBasisText(evidenceId: string, frozen: FrozenBasisRef) {
    return readEvidenceBasisText(this.store, evidenceId, frozen)
  }

  countPendingDeliveries(): number {
    return this.list(DELIVERY_TASK_KIND).filter(row => row.pendingRequest != null).length
  }

  listActiveTeamCandidatesForSpec(specId: string) {
    const out: Array<{ id: string, status: string, sourceVersion: string, goal: string, items: string[] }> = []
    for (const raw of this.list(DELIVERY_TASK_KIND)) {
      const task = asDeliveryTask(raw)
      if (!task || task.source.specId !== specId) continue
      if (task.teamBinding?.mode === 'localOnly' || task.teamBinding?.bindingState === 'ended') continue
      if (task.status === 'canceled' || task.status === 'passed') continue
      const scope = task.scopes.at(-1)
      if (!scope) continue
      out.push({ id: task.id, status: task.status, sourceVersion: task.source.version, goal: scope.draft.goal, items: scope.draft.items })
    }
    return out
  }

  /** Query local (non-teamBound) delivery summaries bound to a given specId (migrated out of composition.ts). */
  listLocalDeliveriesForSpec(specId: string) {
    const out = []
    for (const raw of this.list(DELIVERY_TASK_KIND)) {
      const task = asDeliveryTask(raw)
      if (!task || task.source.specId !== specId) continue
      if (task.teamBinding?.mode === 'teamBound') continue
      let scopedItemIds: string[] = []
      try {
        const scope = currentScope(task)
        scopedItemIds = [...new Set([...scope.items.map(i => i.id), ...scope.draft.items])]
      } catch {
        continue
      }
      const latestFreeze = task.freezes[task.freezes.length - 1]
      out.push({
        id: task.id,
        status: task.status,
        sourceVersion: String(task.source.version ?? ''),
        scopedItemIds,
        latestFreezeId: latestFreeze?.id ?? null,
        evidences: task.evidences.map(ev => ({
          itemId: ev.input.itemId,
          frozenId: ev.frozenId,
          outcome: ev.input.outcome,
          method: ev.input.method,
          observation: ev.input.observation,
        })),
        receipts: task.receipts.map(r => ({
          frozenId: r.frozen.id,
          items: r.items,
          passed: r.passed,
          operator: r.operator,
          reason: r.reason,
        })),
      })
    }
    return out
  }
}

/**
 * Single-writer strongly-typed repository for mandates, coordinator DAGs, and L1 drafts (`delivery-autonomy`, 4 kinds).
 * Core execution ledgers (`botDeliveryMandate`, `botCoordinatorMandate`) enforce strict Fail-Closed reads & writes.
 */
export class MandateRepository {
  private readonly collections = new Map<MandateKind, TypedCollection<ModelRow, IndexedJsonPath>>()

  constructor(private readonly store: WorkbenchStore) {
    const configs: Array<{ kind: MandateKind, indexes: IndexedJsonPath[], failClosed: boolean }> = [
      { kind: 'botDeliveryMandate', indexes: ['$.deliveryId', '$.projectId', '$.status', '$.specId'], failClosed: true },
      { kind: 'botDeliveryMandateReceipt', indexes: ['$.requestId'], failClosed: false },
      { kind: 'botCoordinatorMandate', indexes: ['$.status', '$.specId'], failClosed: true },
      { kind: 'botL1Draft', indexes: ['$.projectId', '$.status', '$.deliveryId'], failClosed: false },
    ]
    for (const cfg of configs) {
      this.collections.set(cfg.kind, createTypedCollection(store, {
        owner: 'delivery-autonomy',
        kind: cfg.kind as RegisteredRecordKind,
        writeSchema: cfg.failClosed ? coreExecutionSchema : looseObjectSchema,
        readSchema: cfg.failClosed ? coreExecutionSchema : looseObjectSchema,
        readFailurePolicy: cfg.failClosed ? 'fail-closed' : 'quarantine-and-warn',
        indexedPaths: cfg.indexes,
      }))
    }
  }

  collection(kind: MandateKind): TypedCollection<ModelRow, IndexedJsonPath> {
    const col = this.collections.get(kind)
    if (!col) throw new Error(`Kind "${kind}" does not belong to MandateRepository`)
    return col
  }

  find(kind: MandateKind, id: string): ModelRow | null {
    return this.collection(kind).findById(id)
  }

  list(kind: MandateKind): ModelRow[] {
    return this.collection(kind).listAll()
  }

  listByIndex(kind: MandateKind, path: IndexedJsonPath, value: string): ModelRow[] {
    return this.collection(kind).listByIndex(path, value)
  }

  save(kind: MandateKind, id: string, payload: ModelRow): ModelRow {
    return this.collection(kind).save(id, payload)
  }

  /** Indexed count of active (`running` | `pausing`) mandates using Schema v5 `$.status` index (FR-01 / FR-02). */
  countActiveMandates(): number {
    return (
      this.listByIndex('botDeliveryMandate', '$.status', 'running').length +
      this.listByIndex('botDeliveryMandate', '$.status', 'pausing').length
    )
  }
}

/**
 * Single-writer strongly-typed repository for unified queue & legacy agent queue records (`delivery-autonomy`, 4 kinds).
 * `unifiedQueueItem` enforces strict Fail-Closed reads & writes.
 */
export class QueueRepository {
  private readonly collections = new Map<QueueKind, TypedCollection<ModelRow, IndexedJsonPath>>()

  constructor(private readonly store: WorkbenchStore) {
    const configs: Array<{ kind: QueueKind, indexes: IndexedJsonPath[], failClosed: boolean }> = [
      { kind: 'unifiedQueueItem', indexes: ['$.projectId', '$.status', '$.deliveryId'], failClosed: true },
      { kind: 'unifiedQueueMeta', indexes: [], failClosed: false },
      { kind: 'unifiedQueueRequest', indexes: ['$.requestId'], failClosed: false },
      { kind: 'agentQueue', indexes: [], failClosed: false },
    ]
    for (const cfg of configs) {
      this.collections.set(cfg.kind, createTypedCollection(store, {
        owner: 'delivery-autonomy',
        kind: cfg.kind as RegisteredRecordKind,
        writeSchema: cfg.failClosed ? coreExecutionSchema : looseObjectSchema,
        readSchema: cfg.failClosed ? coreExecutionSchema : looseObjectSchema,
        readFailurePolicy: cfg.failClosed ? 'fail-closed' : 'quarantine-and-warn',
        indexedPaths: cfg.indexes,
      }))
    }
  }

  collection(kind: QueueKind): TypedCollection<ModelRow, IndexedJsonPath> {
    const col = this.collections.get(kind)
    if (!col) throw new Error(`Kind "${kind}" does not belong to QueueRepository`)
    return col
  }

  find(kind: QueueKind, id: string): ModelRow | null {
    return this.collection(kind).findById(id)
  }

  list(kind: QueueKind): ModelRow[] {
    return this.collection(kind).listAll()
  }

  listByIndex(kind: QueueKind, path: IndexedJsonPath, value: string): ModelRow[] {
    return this.collection(kind).listByIndex(path, value)
  }

  save(kind: QueueKind, id: string, payload: ModelRow): ModelRow {
    return this.collection(kind).save(id, payload)
  }

  getAgentQueue(runId: string): ModelRow {
    const id = identifier.parse(runId)
    const queue = this.find('agentQueue', id)
    if (!queue) throw new WorkbenchError('NOT_FOUND', '未找到已保存的续办队列。', 404)
    return queue
  }
}
