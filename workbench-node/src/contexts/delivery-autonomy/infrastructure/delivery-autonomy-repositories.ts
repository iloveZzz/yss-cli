import { ACTIVE_MANDATE_STATUSES, MANDATE_STATUSES } from '../domain/mandate-state-machine.js'
import { z } from 'zod'
import { createTypedCollection, type IndexedJsonPath, type TypedCollection } from '../../../kernel/storage/typed-collection.js'
import type { RegisteredRecordKind } from '../../../kernel/storage/record-ownership.js'
import { identifier, WorkbenchError } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import { asDeliveryTask, currentScope, DELIVERY_TASK_KIND, type StoredFrozenSnapshot } from '../application/bot-delivery-types.js'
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

  /** A version id alone is not proof that the snapshot belongs to this delivery. */
  findFrozen(deliveryId: string, ref: FrozenBasisRef): StoredFrozenSnapshot | null {
    if (!ref.id || !ref.digest || !Number.isSafeInteger(ref.revision)) return null
    const snapshot = this.find('botDeliveryFrozen', ref.id) as StoredFrozenSnapshot | null
    const version = snapshot?.version
    return snapshot?.deliveryId === deliveryId && version?.id === ref.id &&
      version.revision === ref.revision && version.digest === ref.digest ? snapshot : null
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

  /** A verifier measurement may close a Bot job. Never persist it as a person's receipt. */
  forBot(id: string): ModelRow | null {
    const row = this.find(DELIVERY_TASK_KIND, id)
    const task = row && asDeliveryTask(row)
    if (!row || row.trash || !task) return null
    const scope = task.scopes.at(-1)
    const freeze = task.freezes.at(-1)
    const result = { ...row, measuredItems: [] as string[] }
    if (!scope || !freeze?.digest || freeze.revision !== scope.revision ||
        scope.sourceVersion && scope.sourceVersion !== task.source.version || task.status === 'canceled') return result
    if (!this.findFrozen(id, freeze)) return result
    for (const item of scope.items) {
      const proof = task.evidences.findLast(e => e.frozenId === freeze.id && e.revision === scope.revision && e.input.itemId === item.id)
      if (!proof?.credentialId || proof.input.kind !== 'actual' || proof.input.outcome !== 'passed') continue
      const basis = this.readEvidenceBasisText(proof.id, freeze)
      if (basis?.basis.kind !== 'commandOutput') continue
      try {
        const measurement = JSON.parse(basis.text)
        if (measurement.specDigest === task.source.version && measurement.item === item.id &&
            measurement.result === 'pass' && measurement.logDigest &&
            basis.basis.reference?.endsWith(':' + proof.credentialId)) result.measuredItems.push(item.id)
      } catch { /* No matching native observation. */ }
    }
    return result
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

  // Use the source and projects of each frozen revision. A later attempt or a receipt must
  // never replace an earlier observation or extend it to a different build.
  listLocalDeliveriesForSpec(specId: string, allowed: Set<string>) {
    const out = []
    for (const raw of this.list(DELIVERY_TASK_KIND)) {
      const task = asDeliveryTask(raw)
      if (!task || task.source.specId !== specId || task.teamBinding?.mode === 'teamBound') continue
      if (task.trash && task.status !== 'passed' && task.status !== 'canceled') continue
      for (const ref of task.freezes) {
        if (!ref?.id || !ref.digest || !Number.isInteger(ref.revision)) continue
        const scope = task.scopes.find(s => s?.revision === ref.revision)
        if (!scope?.implement || !allowed.has(scope.implement.projectId) ||
            (scope.review && !allowed.has(scope.review.projectId))) continue
        if (!Array.isArray(scope.items) || !Array.isArray(scope.draft?.items)) continue
        const ids = new Set([...scope.items.map(i => i?.id), ...scope.draft.items].filter(id => typeof id === 'string' && id.length))
        const sourceVersion = scope.sourceVersion ?? (scope === task.scopes.at(-1) ? task.source.version : undefined)
        const snapshot = this.find('botDeliveryFrozen', ref.id)
        const frozen = snapshot?.version as ModelRow | undefined
        const verified = snapshot?.deliveryId === task.id && frozen?.id === ref.id &&
          frozen.revision === scope.revision && frozen.digest === ref.digest
        const evidences = task.evidences.filter(e => e?.id && e.revision === ref.revision && e.frozenId === ref.id &&
          ids.has(e.input?.itemId) && typeof e.input.observation === 'string' && e.input.observation.trim()).map(e => ({
          id: e.id, at: e.createdAt, actor: e.operator, itemId: e.input.itemId, outcome: e.input.outcome,
          environment: e.input.environment, method: e.input.method, observation: e.input.observation,
          kind: e.input.kind, hasBasis: verified && !!this.store.hasExtension('botDeliveryEvidenceBasis', e.id),
        }))
        const receipts = task.receipts.filter(r => r?.requestId && typeof r.passed === 'boolean' && r.frozen?.revision === ref.revision && r.frozen.id === ref.id &&
          r.frozen.digest === ref.digest && r.source?.specId === specId && (!sourceVersion || r.source.version === sourceVersion)
          && Array.isArray(r.items) && r.items.length && r.items.every(id => ids.has(id))).map(r => ({
            id: r.requestId, at: r.createdAt, items: r.items, operator: r.operator,
            version: typeof r.source.version === 'string' ? r.source.version : sourceVersion,
            passed: r.passed, reason: r.reason,
          }))
        if (evidences.length || receipts.length) out.push({ id: task.id, ref, sourceVersion, evidences, receipts, verified })
      }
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
