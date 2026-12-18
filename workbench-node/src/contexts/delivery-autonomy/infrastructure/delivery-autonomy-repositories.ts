import { ACTIVE_MANDATE_STATUSES, MANDATE_STATUSES } from '../domain/mandate-state-machine.js'
import { z } from 'zod'
import { createTypedCollection, type IndexedJsonPath, type TypedCollection } from '../../../kernel/storage/typed-collection.js'
import type { RegisteredRecordKind } from '../../../kernel/storage/record-ownership.js'
import { identifier, WorkbenchError } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import { asDeliveryTask, currentScope, DELIVERY_TASK_KIND } from '../application/bot-delivery-types.js'
import { isEvidenceBasisAvailable, readEvidenceBasisText, type FrozenBasisRef } from './bot-delivery-evidence.js'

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
        writeSchema: cfg.kind === 'botDelivery'
          ? z.object({ id: z.string().min(1), status: z.enum(['draft', 'review', 'running', 'admissionPending', 'stopPending', 'canceling', 'canceled', 'passed', 'returned']) }).passthrough()
          : cfg.failClosed ? coreExecutionSchema : looseObjectSchema,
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

  teamIdsForProject(projectId: string) {
    const ids = new Set<string>()
    for (const row of this.list(DELIVERY_TASK_KIND)) {
      const task = asDeliveryTask(row)
      const binding = task?.teamBinding
      if (!task || binding?.mode !== 'teamBound' || binding.bindingState === 'ended') continue
      const scope = currentScope(task)
      if (scope.implement.projectId !== projectId && scope.review?.projectId !== projectId) continue
      if (!binding.projectId) throw new WorkbenchError('FORBIDDEN', '无法核实绑定的团队项目。', 403)
      ids.add(binding.projectId)
    }
    return [...ids].sort()
  }

  listActiveTeamCandidatesForSpec(specId: string) {
    const out: Array<{ id: string, status: string, sourceVersion: string, goal: string, items: string[] }> = []
    for (const raw of this.list(DELIVERY_TASK_KIND)) {
      const task = asDeliveryTask(raw)
      if (!task || task.source.specId !== specId) continue
      if (task.trash || task.teamBinding?.mode === 'localOnly' || task.teamBinding?.bindingState === 'ended') continue
      if (task.status === 'canceled' || task.status === 'passed') continue
      const scope = task.scopes.at(-1)
      if (!scope) continue
      out.push({ id: task.id, status: task.status, sourceVersion: task.source.version, goal: scope.draft.goal, items: scope.draft.items })
    }
    return out
  }

  teamDeliveryVersions(specId: string) {
    return this.list(DELIVERY_TASK_KIND).flatMap(raw => {
      const task = asDeliveryTask(raw)
      if (!task || task.trash || task.status === 'canceled' || task.source.specId !== specId ||
          task.teamBinding?.mode !== 'teamBound') return []
      const binding = task.teamBinding
      return [{ teamSpecId: binding.teamSpecId, roundId: binding.roundId, goal: binding.goalVersion,
        source: binding.specDigest, drifted: binding.bindingState === 'drifted' }]
    })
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
      const scope = currentScope(task)
      if ([scope.implement, scope.review].some(target => target && this.store.find('projects', target.projectId)?.active !== true)) continue
      const latestFreeze = task.freezes.findLast(f => f.revision === scope.revision)
      const snapshot = latestFreeze && this.find('botDeliveryFrozen', latestFreeze.id)
      const frozen = snapshot?.version as ModelRow | undefined
      const verified = latestFreeze && snapshot?.deliveryId === task.id && frozen?.id === latestFreeze.id &&
        frozen.revision === scope.revision && frozen.digest === latestFreeze.digest &&
        (!scope.sourceVersion || scope.sourceVersion === task.source.version)
      const evidence = task.evidences.filter(e => latestFreeze && e.revision === scope.revision && e.frozenId === latestFreeze.id)
      const receipts = task.receipts.filter(r => latestFreeze && r.frozen.revision === scope.revision &&
        r.frozen.id === latestFreeze.id && r.frozen.digest === latestFreeze.digest &&
        r.source.specId === specId && r.source.version === task.source.version)
      const accepted = receipts.at(-1)
      if (task.trash && task.status !== 'passed' && task.status !== 'canceled') continue
      out.push({
        id: task.id,
        status: task.status,
        sourceVersion: String(task.source.version ?? ''),
        goal: scope.draft.goal, revision: scope.revision, trashed: !!task.trash,
        scopedItemIds,
        latestFreezeId: latestFreeze?.id ?? null,
        evidences: evidence.map(ev => ({
          itemId: ev.input.itemId,
          frozenId: ev.frozenId,
          outcome: ev.input.outcome === 'passed' && (!verified || !ev.input.kind || !latestFreeze ||
            (accepted?.passed && !accepted.evidenceIds?.includes(ev.id)) ||
            !isEvidenceBasisAvailable(this.store, ev.id, latestFreeze)) ? 'unverified' as const : ev.input.outcome,
          method: ev.input.method,
          observation: ev.input.observation,
        })),
        receipts: receipts.map(r => ({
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
        writeSchema: cfg.kind === 'botDeliveryMandate'
          ? z.object({ id: z.string().min(1), status: z.enum(MANDATE_STATUSES) }).passthrough()
          : cfg.failClosed ? coreExecutionSchema : looseObjectSchema,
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

  protectProjectFactsInTx(projectId: string, reason: string) {
    for (const m of this.list('botDeliveryMandate')) {
      if (![m.implement, m.autoReview].some(role => (role as ModelRow | undefined)?.projectId === projectId)) continue
      if (!['running', 'queued', 'frozen', 'auto_review', 'paused', 'suspended'].includes(String(m.status))) continue
      this.store.writeExtension('mandateFactInvalidation', String(m.id), { projectId, reason, revisionNo: m.revisionNo })
    }
  }

  factInvalidation(id: string, revisionNo: number) {
    const row = this.store.extensionById('mandateFactInvalidation', id)
    return row?.revisionNo === revisionNo ? String(row.reason) : undefined
  }

  countActiveMandates(): number {
    return this.list('botDeliveryMandate').filter(m => ACTIVE_MANDATE_STATUSES.has(m.status as typeof MANDATE_STATUSES[number])).length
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
