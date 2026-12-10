import type { z } from 'zod'
import { WorkbenchError } from '../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../store.js'
import { assertRecordKindOwner, type BoundedContextOwner, type RegisteredRecordKind } from './record-ownership.js'

export type IndexedJsonPath =
  | '$.specId'
  | '$.projectId'
  | '$.status'
  | '$.bot.conversationId'
  | '$.requestId'
  | '$.deliveryId'

export type ReadFailurePolicy = 'fail-closed' | 'quarantine-and-warn'

export interface RecordQuarantineWarning {
  readonly level: 'warn'
  readonly event: 'typed_collection_row_quarantined'
  readonly kind: string
  readonly id: string
  readonly reason: string
  readonly timestamp: string
}

export interface TypedCollectionSpec<
  TKind extends RegisteredRecordKind,
  TRecord extends Record<string, unknown>,
  TIndexPath extends IndexedJsonPath = never,
> {
  readonly owner: BoundedContextOwner
  readonly kind: TKind
  /** Strict schema enforced on every write path (normal records preserve unknown legacy fields via passthrough/looseObject). */
  readonly writeSchema: z.ZodType<TRecord>
  /** Read schema tolerant of unknown append-only fields. */
  readonly readSchema: z.ZodType<TRecord>
  /** Core ledgers use 'fail-closed'; normal historical lists use 'quarantine-and-warn'. */
  readonly readFailurePolicy: ReadFailurePolicy
  readonly indexedPaths?: readonly TIndexPath[]
  readonly onQuarantine?: (warning: RecordQuarantineWarning) => void
}

export interface TypedCollection<
  TRecord extends Record<string, unknown>,
  TIndexPath extends IndexedJsonPath = never,
> {
  readonly kind: RegisteredRecordKind
  readonly owner: BoundedContextOwner
  /** Read-only lookup (applies readFailurePolicy). */
  findById(id: string): TRecord | null
  /** Read-Modify-Write pre-load: ALWAYS Fail-Closed on malformed rows to prevent silent data overwrite. */
  findByIdForWrite(id: string): TRecord | null
  /** Read-only full list (applies readFailurePolicy; never use quarantined output for bulk overwrite). */
  listAll(): TRecord[]
  /** Compile-time constrained Schema v5 indexed lookup (hits EXPLAIN QUERY PLAN USING INDEX). */
  listByIndex(path: TIndexPath, value: string): TRecord[]
  /** Validated transactional save (outside active tx). */
  save(id: string, record: TRecord): TRecord
  /** Validated write inside an active SQLite transaction. */
  writeInTx(id: string, record: TRecord): TRecord
  /** Transactional delete. */
  delete(id: string): boolean
  /** Delete inside an active SQLite transaction. */
  deleteInTx(id: string): void
  /** Recent quarantine diagnostics emitted by this collection. */
  recentQuarantineWarnings(): readonly RecordQuarantineWarning[]
}

const MAX_QUARANTINE_HISTORY = 100

/**
 * Generic strongly-typed collection repository over `WorkbenchStore` (FR-02 / Q5):
 * - Enforces compile-time RegisteredRecordKind + runtime single-writer ownership
 * - Enforces Write-Strict Zod validation on every save / writeInTx
 * - Enforces Read-Tolerant + quarantine-and-warn for non-core lists, and Fail-Closed for RMW & core ledgers
 * - Binds Schema v5 json_extract expression indexes at compile time via `IndexedJsonPath`
 */
export function createTypedCollection<
  TKind extends RegisteredRecordKind,
  TRecord extends Record<string, unknown>,
  TIndexPath extends IndexedJsonPath = never,
>(
  store: WorkbenchStore,
  spec: TypedCollectionSpec<TKind, TRecord, TIndexPath>,
): TypedCollection<TRecord, TIndexPath> {
  assertRecordKindOwner(spec.kind, spec.owner)
  const allowedIndexes = new Set<string>(spec.indexedPaths ?? [])
  const quarantineHistory: RecordQuarantineWarning[] = []

  const recordQuarantine = (id: string, reason: string) => {
    const warning: RecordQuarantineWarning = {
      level: 'warn',
      event: 'typed_collection_row_quarantined',
      kind: spec.kind,
      id,
      reason,
      timestamp: new Date().toISOString(),
    }
    quarantineHistory.push(warning)
    if (quarantineHistory.length > MAX_QUARANTINE_HISTORY) quarantineHistory.shift()
    if (spec.onQuarantine) {
      spec.onQuarantine(warning)
    } else {
      console.warn(JSON.stringify(warning))
    }
  }

  const parseRaw = (
    id: string,
    rawPayload: string,
    mode: 'read' | 'rmw',
  ): { ok: true, value: TRecord } | { ok: false, reason: string } => {
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawPayload)
    } catch {
      const reason = `记录 ${spec.kind}/${id} 的 JSON 载荷已损坏。`
      if (mode === 'rmw' || spec.readFailurePolicy === 'fail-closed') {
        throw new WorkbenchError('UNSUPPORTED_FORMAT', reason)
      }
      recordQuarantine(id, reason)
      return { ok: false, reason }
    }
    if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
      const reason = `记录 ${spec.kind}/${id} 不是有效的 JSON 对象。`
      if (mode === 'rmw' || spec.readFailurePolicy === 'fail-closed') {
        throw new WorkbenchError('UNSUPPORTED_FORMAT', reason)
      }
      recordQuarantine(id, reason)
      return { ok: false, reason }
    }
    const validated = spec.readSchema.safeParse(parsedJson)
    if (!validated.success) {
      const detail = validated.error.issues.map(i => `${i.path.join('.') || '<root>'}: ${i.message}`).join('; ')
      const reason = `记录 ${spec.kind}/${id} 未通过读校验：${detail}`
      if (mode === 'rmw' || spec.readFailurePolicy === 'fail-closed') {
        throw new WorkbenchError('UNSUPPORTED_FORMAT', reason)
      }
      recordQuarantine(id, reason)
      return { ok: false, reason }
    }
    return { ok: true, value: validated.data }
  }

  const parseWrite = (id: string, record: TRecord): TRecord => {
    assertRecordKindOwner(spec.kind, spec.owner)
    const validated = spec.writeSchema.safeParse(record)
    if (!validated.success) {
      const detail = validated.error.issues.map(i => `${i.path.join('.') || '<root>'}: ${i.message}`).join('; ')
      throw new WorkbenchError('INVALID_INPUT', `写入记录 ${spec.kind}/${id} 校验失败：${detail}`, 400)
    }
    return validated.data
  }

  return {
    kind: spec.kind,
    owner: spec.owner,

    findById(id: string): TRecord | null {
      const raw = store.extensionByIdRaw(spec.kind, id)
      if (raw === null) return null
      const res = parseRaw(id, raw, 'read')
      return res.ok ? res.value : null
    },

    findByIdForWrite(id: string): TRecord | null {
      const raw = store.extensionByIdRaw(spec.kind, id)
      if (raw === null) return null
      const res = parseRaw(id, raw, 'rmw')
      return res.ok ? res.value : null
    },

    listAll(): TRecord[] {
      const rows = store.extensionRowsRaw(spec.kind)
      const out: TRecord[] = []
      for (const row of rows) {
        const res = parseRaw(row.id, row.rawPayload, 'read')
        if (res.ok) out.push(res.value)
      }
      return out
    },

    listByIndex(path: TIndexPath, value: string): TRecord[] {
      if (!allowedIndexes.has(path)) {
        throw new Error(`Index path "${path}" is not declared on TypedCollection "${spec.kind}".`)
      }
      const rows = store.extensionRowsRaw(spec.kind, path, value)
      const out: TRecord[] = []
      for (const row of rows) {
        const res = parseRaw(row.id, row.rawPayload, 'read')
        if (res.ok) out.push(res.value)
      }
      return out
    },

    save(id: string, record: TRecord): TRecord {
      const valid = parseWrite(id, record)
      store.saveExtension(spec.kind, id, valid as ModelRow)
      return valid
    },

    writeInTx(id: string, record: TRecord): TRecord {
      const valid = parseWrite(id, record)
      store.writeExtension(spec.kind, id, valid as ModelRow)
      return valid
    },

    delete(id: string): boolean {
      assertRecordKindOwner(spec.kind, spec.owner)
      return store.deleteExtension(spec.kind, id)
    },

    deleteInTx(id: string): void {
      assertRecordKindOwner(spec.kind, spec.owner)
      store.deleteExtensionInTx(spec.kind, id)
    },

    recentQuarantineWarnings(): readonly RecordQuarantineWarning[] {
      return quarantineHistory
    },
  }
}
