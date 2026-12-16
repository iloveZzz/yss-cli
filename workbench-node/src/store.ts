import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync, closeSync, constants, createReadStream, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, statSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { overviewRowsRaw } from './kernel/storage/overview-rows.js'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { acquireDirectoryLock, dataDirectory, inside, missing, publishPrivateFile, readLocal, syncDirectory } from './kernel/app-paths.js'
import { digest, maxStateBytes, opaqueId, sha256, WorkbenchError } from './protocol.js'

const applicationId = 0x59535357
const dataVersion = 3
const walDataVersion = 4
const v5DataVersion = 5
const databaseName = 'workbench.sqlite3'
const markerName = 'state.json'
const migrationName = 'workbench-migration.json'
const migration = z.object({
  databaseId: opaqueId,
  revision: z.int().nonnegative(),
  sourceStorageVersion: z.int().min(1).max(3),
  sourceMarkerSha256: digest,
  sourceDatabaseSha256: digest,
  backupSha256: digest,
  carriedRecoveryRequiredIds: z.array(z.string().min(1)).optional(),
}).strict()
type Migration = z.infer<typeof migration>
const marker = z.object({
  format: z.literal('yss.workbench.node'),
  version: z.literal(1),
  phase: z.enum(['preparing', 'active']),
  databaseId: opaqueId,
  adoption: z.object({ backupDir: z.string().min(1), receipt: migration }).strict().optional(),
}).strict()
const legacyMarker = z.object({
  schemaVersion: z.literal(0), markerVersion: z.literal(1), storage: z.literal('sqlite'),
  phase: z.literal('active'), databaseName: z.literal(databaseName), databaseId: opaqueId,
  stagedName: z.string(),
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('empty') }).strict(),
    z.object({ kind: z.literal('legacy-json'), version: z.int().min(1).max(3), backupName: z.string(), sha256: digest }).strict(),
  ]),
  initialRevision: z.int().nonnegative(),
}).strict()

const modelSchema = `
CREATE TABLE workbench_meta (id INTEGER PRIMARY KEY CHECK(id=1), database_id TEXT NOT NULL, source_sha256 TEXT, initial_revision INTEGER NOT NULL, model_version INTEGER NOT NULL, revision INTEGER NOT NULL);
CREATE TABLE projects (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL);
CREATE TABLE specs (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE tasks (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL, spec_id TEXT NOT NULL REFERENCES specs(id) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE stage_records (spec_id TEXT NOT NULL REFERENCES specs(id) DEFERRABLE INITIALLY DEFERRED, stage TEXT NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(spec_id,stage));
CREATE TABLE saved_views (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL);
CREATE TABLE question_responses (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL, spec_id TEXT NOT NULL REFERENCES specs(id) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE confirmations (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL, spec_id TEXT NOT NULL REFERENCES specs(id) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE history (position INTEGER PRIMARY KEY, payload TEXT NOT NULL);
`
const extensionSchema = `
CREATE TABLE workbench_records (kind TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(kind,id));
CREATE TABLE artifact_blobs (sha256 TEXT PRIMARY KEY NOT NULL, bytes BLOB NOT NULL);
CREATE TABLE job_events (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL);
`
const eventIndex = 'CREATE INDEX job_events_job_id_id ON job_events(job_id,id)'
const receiptsTable = 'CREATE TABLE node_receipts (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL)'
const outboxTable = 'CREATE TABLE domain_event_outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, event_type TEXT NOT NULL, aggregate_id TEXT NOT NULL, project_id TEXT, revision INTEGER NOT NULL, occurred_at TEXT NOT NULL, payload TEXT NOT NULL, dispatched_at TEXT, dispatch_error TEXT)'
const v5Indexes = [
  "CREATE INDEX idx_workbench_records_spec_id ON workbench_records(kind, json_extract(payload, '$.specId'))",
  "CREATE INDEX idx_workbench_records_project_id ON workbench_records(kind, json_extract(payload, '$.projectId'))",
  "CREATE INDEX idx_workbench_records_status ON workbench_records(kind, json_extract(payload, '$.status'))",
  "CREATE INDEX idx_workbench_records_conv_id ON workbench_records(kind, json_extract(payload, '$.bot.conversationId'))",
  "CREATE INDEX idx_workbench_records_request_id ON workbench_records(kind, json_extract(payload, '$.requestId'))",
  "CREATE INDEX idx_workbench_records_delivery_id ON workbench_records(kind, json_extract(payload, '$.deliveryId'))",
  'CREATE INDEX idx_domain_event_outbox_pending ON domain_event_outbox(dispatched_at, seq)',
] as const

export function newId(): string {
  return randomBytes(16).toString('hex')
}

export function parseJson(data: string | Buffer): unknown {
  try {
    return JSON.parse(typeof data === 'string' ? data : new TextDecoder('utf-8', { fatal: true }).decode(data))
  } catch {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '工作台 JSON 无效，原文件已保留。')
  }
}

function rowValue(row: Record<string, unknown> | undefined, key: string): unknown {
  return row?.[key]
}

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '工作台数据库整数超出可验证范围。')
  }
  return value
}

function assertDatabaseFiles(directory: string, allowMissing = false): void {
  const isWindows = process.platform === 'win32'
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    try {
      const info = lstatSync(join(directory, databaseName + suffix))
      const uid = isWindows ? undefined : process.getuid?.()
      if (!info.isFile() || (!isWindows && info.nlink !== 1) ||
          (uid !== undefined && (info.uid !== uid || (info.mode & 0o077) !== 0))) {
        throw new WorkbenchError('UNSAFE_PATH', '工作台数据库及日志须为当前账号的私有文件。')
      }
    } catch (cause) {
      if (!missing(cause) || (!suffix && !allowMissing)) throw cause
    }
  }
}

function expectedSchemaObjects(version: number, includeReceipts: boolean): string[] {
  const expected = modelSchema.split(';').map(sql => sql.trim()).filter(Boolean)
  if (version >= 2) {
    expected.push(...extensionSchema.split(';').map(sql => sql.trim()).filter(Boolean), 'CREATE TABLE sqlite_sequence(name,seq)')
  }
  if (version >= 3) expected.push(eventIndex)
  if (includeReceipts) expected.push(receiptsTable)
  if (version >= v5DataVersion) {
    expected.push(outboxTable, ...v5Indexes)
  }
  return expected
}

function applyV5SchemaMigration(db: DatabaseSync): void {
  db.exec(receiptsTable.replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS'))
  db.exec(outboxTable.replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS'))
  for (const idx of v5Indexes) {
    db.exec(idx.replace('CREATE INDEX', 'CREATE INDEX IF NOT EXISTS'))
  }
  db.exec(`PRAGMA user_version=${v5DataVersion}`)
}

function verifyDatabase(db: DatabaseSync, id: string, legacy = false, allowSplit = false) {
  const app = rowValue(db.prepare('PRAGMA application_id').get(), 'application_id')
  const version = integer(rowValue(db.prepare('PRAGMA user_version').get(), 'user_version'))
  const maxVersion = legacy ? dataVersion : v5DataVersion
  if (app !== applicationId || version < (legacy ? 1 : dataVersion) || version > maxVersion) {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '该工作台数据库版本尚不支持，请保留原数据。')
  }
  const observed = db.prepare('SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL LIMIT 128').all().map(row => row.sql)
  const expected = expectedSchemaObjects(version, !legacy && (version >= v5DataVersion || observed.includes(receiptsTable)))
  const journalMode = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode ?? '').toLowerCase()
  if (JSON.stringify(observed.sort()) !== JSON.stringify(expected.sort()) ||
      db.prepare('SELECT COUNT(*) AS total FROM workbench_meta').get()?.total !== 1) {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '无法核对工作台数据库结构或日志模式，原数据已保留。')
  }
  if (!legacy) {
    const isSplit = (version === dataVersion && journalMode === 'wal') || (version === walDataVersion && journalMode === 'delete')
    if (isSplit && !allowSplit) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '工作台数据库处于日志模式升级/降级中断分裂态，请先执行对应续跑命令。', 409)
    }
    const validMode =
      (version === dataVersion && journalMode === 'delete') ||
      (version === walDataVersion && journalMode === 'wal') ||
      (version === v5DataVersion && (journalMode === 'delete' || journalMode === 'wal')) ||
      (allowSplit && isSplit)
    if (!validMode) {
      throw new WorkbenchError('UNSUPPORTED_FORMAT', '无法核对工作台数据库结构或日志模式，原数据已保留。')
    }
  } else if (journalMode !== 'delete') {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '无法核对工作台数据库结构或日志模式，原数据已保留。')
  }
  const meta = db.prepare('SELECT * FROM workbench_meta WHERE id=1').get()
  if (meta?.database_id !== id || meta.model_version !== dataVersion) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '数据目录与数据库身份不匹配，未接管原数据。', 409)
  }
  const revision = integer(meta.revision)
  const initial = integer(meta.initial_revision)
  if (revision < initial) throw new WorkbenchError('RECOVERY_REQUIRED', '工作台数据库版本已回退，需先核对。', 409)
  const sourceHash = digest.nullable().parse(meta.source_sha256)
  return { initial, revision, sourceHash, version, journalMode }
}

export type ModelRow = Record<string, unknown>
type MutationReceipt = { requestDigest: string, result: ModelRow, legacy: boolean }

export interface WalCloseCheckpointStatus {
  journalMode: string
  checked: boolean
  ok: boolean
  busy: number | null
  log: number | null
  checkpointed: number | null
  error: string | null
}

function object(text: unknown): ModelRow {
  if (typeof text !== 'string') throw new WorkbenchError('UNSUPPORTED_FORMAT', '数据库中的记录格式无效。')
  const data = parseJson(text)
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '数据库中的对象格式无效。')
  }
  return data as ModelRow
}

function legacyReceipt(receipt: ModelRow): MutationReceipt {
  const parsed = z.object({ request_digest: digest, result: z.record(z.string(), z.unknown()) }).parse(receipt)
  return { requestDigest: parsed.request_digest, result: parsed.result, legacy: true }
}

type Table = 'projects' | 'specs' | 'tasks' | 'stage_records' | 'saved_views' | 'question_responses' | 'confirmations' | 'history'
type AppTable = 'projects' | 'specs' | 'confirmations'
type HeldLock = ReturnType<typeof acquireDirectoryLock>

import type { DomainEventEnvelope } from './runtime/event-bus.js'

export interface CommittedMutation {
  readonly kind: string
  readonly id: string
  readonly op: 'write' | 'delete' | 'event'
}

export interface PostCommitBatch {
  readonly revision: number
  readonly mutations: readonly CommittedMutation[]
  readonly stagedEvents: readonly DomainEventEnvelope[]
}

export type PostCommitListener = (batch: PostCommitBatch) => void

export class WorkbenchStore {
  readonly databaseId: string
  private readonly identity: { dev: number, ino: number }
  private readonly postCommitListeners = new Set<PostCommitListener>()
  private txMutations: CommittedMutation[] | null = null
  private txStagedEvents: DomainEventEnvelope[] | null = null
  lastCloseCheckpoint: WalCloseCheckpointStatus | null = null

  private constructor(readonly directory: string, id: string, private readonly db: DatabaseSync, private readonly lock: HeldLock) {
    this.databaseId = id
    this.identity = statSync(join(directory, databaseName))
  }

  static open(raw: string, initialize: boolean, expectedId?: string, deferSchemaUpgrade = false): WorkbenchStore {
    let directory: string
    try {
      directory = dataDirectory(raw, initialize && expectedId === undefined)
    } catch (error) {
      if (!missing(error)) throw error
      throw new WorkbenchError('RECOVERY_REQUIRED', '找不到所选数据目录。请恢复原目录或明确选择一个新目录。', 409)
    }
    const lock = acquireDirectoryLock(directory)
    const path = join(directory, markerName)
    let db: DatabaseSync | undefined
    try {
      let observed: unknown
      try { observed = parseJson(readLocal(path, maxStateBytes)) } catch (error) {
        if (!missing(error)) throw error
        if (expectedId || readdirSync(directory).some(name => name !== 'lock')) {
          throw new WorkbenchError('RECOVERY_REQUIRED', '来源待核对，请明确选择现有工作台或新的空目录。', 409)
        }
        observed = { format: 'yss.workbench.node', version: 1, phase: 'preparing', databaseId: newId() }
        publishPrivateFile(path, JSON.stringify(observed))
      }
      const parsed = marker.safeParse(observed)
      if (!parsed.success) {
        throw new WorkbenchError('LEGACY_DATA', '目录含旧版或未知资料。请选择已核验的迁移路径，服务未接管。', 409)
      }
      const state = parsed.data
      if (state.phase === 'preparing' && state.adoption) {
        throw new WorkbenchError('RECOVERY_REQUIRED', '已备份的迁移尚未完成。请使用原目录和备份位置重新执行接管。', 409)
      }
      if (expectedId && state.databaseId !== expectedId) {
        throw new WorkbenchError('RECOVERY_REQUIRED', '所选位置已不是原工作台。请恢复原数据目录后重试。', 409)
      }
      const dbPath = join(directory, databaseName)
      lock.assertHeld()
      assertDatabaseFiles(directory, state.phase === 'preparing')
      if (state.phase === 'preparing') {
        try { closeSync(openSync(dbPath, 'wx', 0o600)) } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
      }
      db = new DatabaseSync(dbPath, { enableForeignKeyConstraints: true })
      db.exec('PRAGMA busy_timeout=1500; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;')
      if (state.phase === 'preparing' && db.prepare('PRAGMA application_id').get()?.application_id === 0) {
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get()) {
          throw new WorkbenchError('RECOVERY_REQUIRED', '待初始化的数据库含未知数据，未覆盖。', 409)
        }
        db.exec('BEGIN IMMEDIATE')
        try {
          db.exec(modelSchema + extensionSchema + eventIndex)
          db.prepare('INSERT INTO workbench_meta VALUES (1,?,NULL,0,?,0)').run(state.databaseId, dataVersion)
          db.exec(`PRAGMA application_id=${applicationId}`)
          applyV5SchemaMigration(db)
          db.exec('COMMIT')
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK')
          throw error
        }
      }
      verifyDatabase(db, state.databaseId)
      const store = new WorkbenchStore(directory, state.databaseId, db, lock)
      if (!deferSchemaUpgrade) store.completeSchemaUpgrade()
      if (state.phase === 'preparing') {
        lock.assertHeld()
        publishPrivateFile(path, JSON.stringify({ ...state, phase: 'active' }))
      }
      return store
    } catch (cause) {
      try { db?.close() } finally { lock.close() }
      throw cause
    }
  }

  close(
    onDiagnostic?: (event: {
      level: 'warn'
      event: 'wal_checkpoint_blocked'
      directory: string
      databaseId: string
      busy: number | null
      log: number | null
      checkpointed: number | null
      error: string | null
      message: string
      timestamp: string
    }) => void,
  ): WalCloseCheckpointStatus {
    let status: WalCloseCheckpointStatus = {
      journalMode: 'unknown',
      checked: false,
      ok: true,
      busy: null,
      log: null,
      checkpointed: null,
      error: null,
    }
    try {
      try {
        const mode = String(this.db.prepare('PRAGMA journal_mode').get()?.journal_mode ?? '').toLowerCase()
        status.journalMode = mode || 'unknown'
        if (mode === 'wal') {
          status.checked = true
          const ckpt = this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as Record<string, unknown> | undefined
          const busy = Number(ckpt?.busy ?? 1)
          const log = Number(ckpt?.log ?? -1)
          const checkpointed = Number(ckpt?.checkpointed ?? -2)
          status.busy = busy
          status.log = log
          status.checkpointed = checkpointed
          status.ok = busy === 0 && log === checkpointed
        }
      } catch (cause) {
        status.checked = true
        status.ok = false
        status.error = cause instanceof Error ? cause.message : String(cause)
      }
      this.lastCloseCheckpoint = status
      if (status.checked && !status.ok) {
        const diagnostic = {
          level: 'warn' as const,
          event: 'wal_checkpoint_blocked' as const,
          directory: this.directory,
          databaseId: this.databaseId,
          busy: status.busy,
          log: status.log,
          checkpointed: status.checkpointed,
          error: status.error,
          message: 'WAL 停服检查点截断受阻，可能存在外部只读连接占用；已继续关闭数据库并释放目录锁。',
          timestamp: new Date().toISOString(),
        }
        onDiagnostic?.(diagnostic)
        process.stderr.write(JSON.stringify(diagnostic) + '\n')
      }
      this.db.close()
    } finally {
      this.lock.close()
    }
    return status
  }

  /** Startup can defer schema writes until the recovery archive is verified under this lock. */
  completeSchemaUpgrade() {
    const db = this.db
    if (this.schemaVersion() < v5DataVersion) {
      db.exec('BEGIN IMMEDIATE')
      try { applyV5SchemaMigration(db); db.exec('COMMIT') }
      catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
      verifyDatabase(db, this.databaseId)
    }
    db.exec(receiptsTable.replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS'))
  }

  schemaVersion() { return integer(rowValue(this.db.prepare('PRAGMA user_version').get(), 'user_version')) }
  journalMode() { return String(this.db.prepare('PRAGMA journal_mode').get()?.journal_mode ?? 'delete').toLowerCase() }

  async exportSnapshot(targetFile: string): Promise<{ sha256: string, size: number, schemaVersion: number, revision: number }> {
    this.assertCurrent()
    await backup(this.db, targetFile)
    if (process.platform !== 'win32') chmodSync(targetFile, 0o600)
    const verify = new DatabaseSync(targetFile, { readOnly: true })
    try {
      verify.exec('PRAGMA trusted_schema=OFF')
      verifyIntegrity(verify)
      const version = integer(rowValue(verify.prepare('PRAGMA user_version').get(), 'user_version'))
      const revision = integer(rowValue(verify.prepare('SELECT revision FROM workbench_meta WHERE id=1').get(), 'revision'))
      const hash = createHash('sha256')
      let size = 0
      for await (const chunk of createReadStream(targetFile)) {
        const buf = Buffer.from(chunk)
        hash.update(buf)
        size += buf.length
      }
      return { sha256: hash.digest('hex'), size, schemaVersion: version, revision }
    } finally {
      verify.close()
    }
  }

  revision(): number {
    return integer(rowValue(this.db.prepare('SELECT revision FROM workbench_meta WHERE id=1').get(), 'revision'))
  }

  rows(table: Table): ModelRow[] {
    return this.db.prepare(`SELECT payload FROM ${table} ORDER BY position`).all().map(row => object(row.payload))
  }

  find(table: AppTable, id: string): ModelRow | null {
    const row = this.db.prepare(`SELECT payload FROM ${table} WHERE id=?`).get(id)
    return row ? object(row.payload) : null
  }

  questionResponses(specId: string): ModelRow[] {
    return this.db.prepare('SELECT payload FROM question_responses WHERE spec_id=? ORDER BY position')
      .all(specId).map(row => object(row.payload))
  }

  latestConfirmation(specId: string): ModelRow | null {
    const row = this.db.prepare('SELECT payload FROM confirmations WHERE spec_id=? ORDER BY position DESC LIMIT 1').get(specId)
    return row ? object(row.payload) : null
  }

  saveProject(record: ModelRow & { id: string }): void {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    this.db.prepare(`INSERT INTO projects (id,position,payload)
      VALUES (?,COALESCE((SELECT MAX(position)+1 FROM projects),0),?)
      ON CONFLICT(id) DO UPDATE SET payload=excluded.payload`).run(record.id, JSON.stringify(record))
    this.recordMutation('project', record.id, 'write')
  }

  saveSpec(record: ModelRow & { id: string, projectId: string }): void {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    this.db.prepare(`INSERT INTO specs (id,position,payload,project_id)
      VALUES (?,COALESCE((SELECT MAX(position)+1 FROM specs),0),?,?)
      ON CONFLICT(id) DO UPDATE SET payload=excluded.payload`).run(record.id, JSON.stringify(record), record.projectId)
    this.recordMutation('spec', record.id, 'write')
  }

  saveStageRecord(record: ModelRow & { specId: string, stage: string }): void {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    this.db.prepare(`INSERT INTO stage_records (spec_id,stage,position,payload)
      VALUES (?,?,COALESCE((SELECT MAX(position)+1 FROM stage_records),0),?)
      ON CONFLICT(spec_id,stage) DO UPDATE SET payload=excluded.payload`).run(record.specId, record.stage, JSON.stringify(record))
    this.recordMutation('stageRecord', record.specId, 'write')
  }

  saveQuestionResponse(record: ModelRow & { id: string, specId: string }): void {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    this.db.prepare(`INSERT INTO question_responses (id,spec_id,position,payload)
      VALUES (?,?,COALESCE((SELECT MAX(position)+1 FROM question_responses),0),?)`)
      .run(record.id, record.specId, JSON.stringify(record))
    this.recordMutation('questionResponse', record.specId, 'write')
  }

  saveConfirmation(record: ModelRow & { id: string, specId: string }): void {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    this.db.prepare(`INSERT INTO confirmations (id,spec_id,position,payload)
      VALUES (?,?,COALESCE((SELECT MAX(position)+1 FROM confirmations),0),?)`)
      .run(record.id, record.specId, JSON.stringify(record))
    this.recordMutation('confirmation', record.specId, 'write')
  }

  storeArtifactBlob(hash: string, bytes: Uint8Array): void {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    if (sha256(bytes) !== hash) throw new WorkbenchError('RECOVERY_REQUIRED', '规格材料摘要不一致。', 409)
    const result = this.db.prepare('INSERT OR IGNORE INTO artifact_blobs (sha256,bytes) VALUES (?,?)').run(hash, bytes)
    if (Number(result.changes) === 0) this.readArtifactBlob(hash, bytes.length)
  }

  readArtifactBlob(hash: string, size?: number): Uint8Array {
    const row = this.db.prepare('SELECT bytes FROM artifact_blobs WHERE sha256=?').get(digest.parse(hash))
    if (!(row?.bytes instanceof Uint8Array) || (size !== undefined && row.bytes.byteLength !== size) || sha256(row.bytes) !== hash)
      throw new WorkbenchError('RECOVERY_REQUIRED', '确认版本文件缺失或摘要不一致。', 409)
    return row.bytes
  }

  appendHistory(payload: ModelRow): void {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    this.db.prepare('INSERT INTO history (position,payload) SELECT COALESCE(MAX(position)+1,0),? FROM history').run(JSON.stringify(payload))
  }

  private static readonly INDEXED_EXT_SQL: Record<'$.specId' | '$.projectId' | '$.status' | '$.requestId' | '$.bot.conversationId' | '$.deliveryId', string> = {
    '$.specId': "SELECT id, payload FROM workbench_records WHERE kind=? AND json_extract(payload, '$.specId')=? ORDER BY id",
    '$.projectId': "SELECT id, payload FROM workbench_records WHERE kind=? AND json_extract(payload, '$.projectId')=? ORDER BY id",
    '$.status': "SELECT id, payload FROM workbench_records WHERE kind=? AND json_extract(payload, '$.status')=? ORDER BY id",
    '$.requestId': "SELECT id, payload FROM workbench_records WHERE kind=? AND json_extract(payload, '$.requestId')=? ORDER BY id",
    '$.bot.conversationId': "SELECT id, payload FROM workbench_records WHERE kind=? AND json_extract(payload, '$.bot.conversationId')=? ORDER BY id",
    '$.deliveryId': "SELECT id, payload FROM workbench_records WHERE kind=? AND json_extract(payload, '$.deliveryId')=? ORDER BY id",
  }

  extensionRows(
    kind: string,
    property?: '$.goal.specId' | '$.specId' | '$.projectId' | '$.status' | '$.basis.specId' | '$.requestId' | '$.bot.conversationId' | '$.agentSelection.deliveryId' | '$.deliveryId',
    value?: string,
  ): ModelRow[] {
    if (!property) {
      return this.db.prepare('SELECT payload FROM workbench_records WHERE kind=? ORDER BY id').all(kind).map(row => object(row.payload))
    }
    const sql = (WorkbenchStore.INDEXED_EXT_SQL as Record<string, string | undefined>)[property]
    if (sql) {
      return this.db.prepare(sql).all(kind, value ?? '').map(row => object(row.payload))
    }
    return this.db.prepare('SELECT payload FROM workbench_records WHERE kind=? AND json_extract(payload,?)=? ORDER BY id')
      .all(kind, property, value ?? '')
      .map(row => object(row.payload))
  }

  // One bounded projection per conversation. Never load entire transcripts for navigation.
  botSidebarReplies(ids: string[]) {
    return this.db.prepare(`
      WITH ranked AS (
        SELECT id, json_extract(payload,'$.bot.conversationId') AS conversationId,
          ROW_NUMBER() OVER (PARTITION BY json_extract(payload,'$.bot.conversationId')
            ORDER BY json_extract(payload,'$.updatedAt') DESC, id DESC) AS position
        FROM workbench_records WHERE kind='job'
          AND json_extract(payload,'$.bot.conversationId') IN (SELECT value FROM json_each(?))
          AND json_type(payload,'$.agentSelection.deliveryId') IS NOT 'text'
          AND json_extract(payload,'$.status') IN ('completed','succeeded','failed','canceled','cancelled','interrupted','stopped','recoveryRequired')
          AND json_extract(payload,'$.replyExcerpt') IS NOT ''
      )
      SELECT r.conversationId, e.job_id AS jobId, e.id AS eventId, e.created_at AS at,
        substr(json_extract(e.payload,'$.item.text'),1,120) AS preview
      FROM ranked r JOIN job_events e ON e.id=(
        SELECT id FROM job_events WHERE job_id=r.id AND kind='item/completed'
          AND json_extract(payload,'$.item.type')='agentMessage'
          AND json_type(payload,'$.item.text')='text' AND trim(json_extract(payload,'$.item.text'))<>''
        ORDER BY id DESC LIMIT 1
      ) WHERE r.position=1
    `).all(JSON.stringify(ids)).map(row => ({
      conversationId: String(row.conversationId), jobId: String(row.jobId), eventId: Number(row.eventId),
      at: String(row.at), preview: String(row.preview).replace(/\s+/gu, ' ').trim(),
    }))
  }

  extensionRowsRaw(kind: string, property?: keyof typeof WorkbenchStore.INDEXED_EXT_SQL, value?: string):
    Array<{ readonly id: string, readonly rawPayload: string }> {
    const read = (sql: string, ...params: string[]) => this.db.prepare(sql).all(...params)
      .map(row => ({ id: String(row.id), rawPayload: String(row.payload ?? '') }))
    if (!property) return read('SELECT id, payload FROM workbench_records WHERE kind=? ORDER BY id', kind)
    const sql = WorkbenchStore.INDEXED_EXT_SQL[property]
    try {
      return read(sql, kind, value ?? '')
    } catch {
      const safeSql = sql.replace('WHERE kind=? AND ', 'WHERE kind=? AND (NOT json_valid(payload) OR (').replace(' ORDER BY id', ')) ORDER BY id')
      return read(safeSql, kind, value ?? '')
    }
  }

  overviewRowsRaw(kind: 'botConversation' | 'job', ids: Iterable<string>) {
    return overviewRowsRaw(this.db, kind, ids)
  }

  extensionByIdRaw(kind: string, id: string): string | null {
    const row = this.db.prepare('SELECT payload FROM workbench_records WHERE kind=? AND id=?').get(kind, id) as Record<string, unknown> | undefined
    return row ? String(row.payload ?? '') : null
  }

  extensionById(kind: string, id: string): ModelRow | null {
    const row = this.db.prepare('SELECT payload FROM workbench_records WHERE kind=? AND id=?').get(kind, id)
    return row ? object(row.payload) : null
  }

  hasExtension(kind: string, id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM workbench_records WHERE kind=? AND id=?').get(kind, id)
  }

  saveExtension(kind: string, id: string, payload: ModelRow | (() => ModelRow)): ModelRow {
    return this.changeExtension(() => {
      const record = typeof payload === 'function' ? payload() : payload
      this.writeExtension(kind, id, record)
      return { record, changed: kind !== 'privateSpecDiscussion' }
    })
  }

  // Also fence asynchronous submissions that passed HTTP admission before shutdown.
  private stopAdmission?: (kind: string, id: string, payload: ModelRow) => boolean
  restrictForShutdown(admit: NonNullable<WorkbenchStore['stopAdmission']>) { this.stopAdmission = admit }

  writeExtension(kind: string, id: string, payload: ModelRow): void {
    if (this.stopAdmission && !this.stopAdmission(kind, id, payload)) {
      throw new WorkbenchError('UNAVAILABLE', '服务正在停止，新请求未受理。', 503)
    }
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    this.db.prepare(`INSERT INTO workbench_records (kind,id,payload) VALUES (?,?,?)
      ON CONFLICT(kind,id) DO UPDATE SET payload=excluded.payload`).run(kind, id, JSON.stringify(payload))
    if (kind !== 'privateSpecDiscussion') this.recordMutation(kind, id, 'write')
  }

  appendJobEvent(id: string, kind: string, payload: ModelRow, at: string): void {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    this.db.prepare('INSERT INTO job_events (job_id,kind,payload,created_at) VALUES (?,?,?,?)')
      .run(id, kind, JSON.stringify(payload), at)
    this.recordMutation('jobEvent', id, 'event')
  }

  deleteExtension(kind: string, id: string): boolean {
    return this.changeExtension(() => {
      const deleted = this.deleteExtensionInTx(kind, id)
      return { record: deleted, changed: deleted }
    })
  }

  deleteExtensionInTx(kind: string, id: string): boolean {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    const result = this.db.prepare('DELETE FROM workbench_records WHERE kind=? AND id=?').run(kind, id)
    const deleted = Number(result.changes) > 0
    if (deleted) this.recordMutation(kind, id, 'delete')
    return deleted
  }

  onPostCommit(listener: PostCommitListener): () => void {
    this.postCommitListeners.add(listener)
    return () => { this.postCommitListeners.delete(listener) }
  }

  stageDomainEvent(event: DomainEventEnvelope): void {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    if (!this.txStagedEvents) this.txStagedEvents = []
    this.txStagedEvents.push(event)
  }

  private recordMutation(kind: string, id: string, op: 'write' | 'delete' | 'event'): void {
    if (!this.txMutations) this.txMutations = []
    this.txMutations.push({ kind, id, op })
  }

  private beginTxBuffers(): void {
    this.txMutations = []
    this.txStagedEvents = []
  }

  private clearTxBuffers(): void {
    this.txMutations = null
    this.txStagedEvents = null
  }

  private persistStagedOutboxInTx(revision: number): void {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    const staged = this.txStagedEvents
    if (!staged || staged.length === 0) return
    const stmt = this.db.prepare(
      'INSERT INTO domain_event_outbox (event_id, event_type, aggregate_id, project_id, revision, occurred_at, payload, dispatched_at, dispatch_error) VALUES (?,?,?,?,?,?,?,NULL,NULL)',
    )
    for (const ev of staged) {
      stmt.run(
        ev.eventId,
        ev.type,
        ev.aggregateId,
        ev.projectId ?? null,
        revision,
        ev.occurredAt,
        JSON.stringify(ev.payload ?? null),
      )
    }
  }

  outboxWatermark(): number {
    return Number(this.db.prepare('SELECT max(seq) AS n FROM domain_event_outbox').get()?.n ?? 0)
  }
  firstPendingEvent(aggregateId: string) {
    return this.db.prepare('SELECT event_id FROM domain_event_outbox WHERE dispatched_at IS NULL AND aggregate_id=? ORDER BY seq LIMIT 1').get(aggregateId)?.event_id
  }

  listPendingOutboxEvents(limit = 200, after = 0, through = Number.MAX_SAFE_INTEGER) {
    this.assertCurrent()
    const rows = this.db.prepare('SELECT seq, dispatch_error, event_id, event_type, aggregate_id, project_id, revision, occurred_at, CASE WHEN json_valid(payload) THEN payload END AS payload FROM domain_event_outbox WHERE dispatched_at IS NULL AND seq>? AND seq<=? ORDER BY seq ASC LIMIT ?').all(after, through, limit) as Array<Record<string, unknown>>
    return rows.map(row => ({
      seq: Number(row.seq), error: String(row.dispatch_error ?? ''), eventId: String(row.event_id),
      type: String(row.event_type),
      aggregateId: String(row.aggregate_id),
      ...(typeof row.project_id === 'string' && row.project_id ? { projectId: row.project_id } : {}),
      revision: Number(row.revision ?? 0),
      occurredAt: String(row.occurred_at),
      payload: row.payload == null ? undefined : parseJson(String(row.payload)),
    }))
  }

  markOutboxDispatched(eventIds: readonly string[], diagnostic: string | null = null): void {
    if (eventIds.length === 0) return
    this.assertCurrent()
    const now = new Date().toISOString()
    const stmt = this.db.prepare('UPDATE domain_event_outbox SET dispatched_at=?, dispatch_error=? WHERE event_id=? AND dispatched_at IS NULL')
    for (const id of eventIds) stmt.run(now, diagnostic, id)
  }

  markOutboxError(eventId: string, errorMessage: string): void {
    this.assertCurrent()
    this.db.prepare('UPDATE domain_event_outbox SET dispatch_error=? WHERE event_id=?').run(errorMessage, eventId)
  }

  pruneDispatchedOutbox(retainCount = 2000): number {
    this.assertCurrent()
    const res = this.db.prepare(
      'DELETE FROM domain_event_outbox WHERE dispatched_at IS NOT NULL AND seq NOT IN (SELECT seq FROM domain_event_outbox WHERE dispatched_at IS NOT NULL ORDER BY seq DESC LIMIT ?)',
    ).run(retainCount)
    return Number(res.changes ?? 0)
  }

  private flushPostCommit(revision: number): void {
    const mutations = this.txMutations ?? []
    const stagedEvents = this.txStagedEvents ?? []
    this.clearTxBuffers()
    if (mutations.length === 0 && stagedEvents.length === 0) return
    for (const listener of [...this.postCommitListeners]) {
      try { listener({ revision, mutations, stagedEvents }) } catch (err) { console.error('提交后通知失败', err) }
    }
  }

  commitEffectsInTx(effects: {
    records?: Array<{ kind: string, id: string, payload: ModelRow | null }>
    deleteJobEvents?: string[]
    blobs?: Array<{ sha256: string, bytes: Uint8Array }>
    events?: Array<{ jobId: string, kind: string, payload: ModelRow, createdAt: string }>
    guards?: Array<{
      kind: string, id: string, expectedVersion?: number
      forbiddenStatuses?: readonly string[], mustNotExist?: boolean
    }>
  }): boolean {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    for (const guard of effects.guards ?? []) {
      const live = this.extensionById(guard.kind, guard.id)
      if (guard.mustNotExist && live) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '记录已存在，并发状态已变化，请刷新后重试。', 409)
      }
      if (guard.expectedVersion !== undefined) {
        const liveVersion = typeof live?.version === 'number' ? live.version : null
        if (!live || liveVersion !== guard.expectedVersion) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '状态已被另一操作更新，请刷新查看最新权威状态。', 409)
        }
      }
      if (guard.forbiddenStatuses && guard.forbiddenStatuses.length > 0 && live) {
        const liveStatus = typeof live.status === 'string' ? live.status : ''
        if (guard.forbiddenStatuses.includes(liveStatus)) {
          throw new WorkbenchError('CONFLICT', `当前持久化状态（${liveStatus}）禁止覆盖写入。`, 409)
        }
      }
    }
    let changed = false
    const insertBlob = this.db.prepare('INSERT OR IGNORE INTO artifact_blobs (sha256, bytes) VALUES (?, ?)')
    for (const blob of effects.blobs ?? []) {
      const expected = digest.parse(blob.sha256)
      if (sha256(blob.bytes) !== expected) {
        throw new WorkbenchError('UNSUPPORTED_FORMAT', '制品内容摘要与校验值不一致。')
      }
      const inserted = insertBlob.run(expected, blob.bytes)
      if (Number(inserted.changes) > 0) changed = true
    }
    for (const rec of effects.records ?? []) {
      if (rec.payload === null) {
        if (this.deleteExtensionInTx(rec.kind, rec.id)) changed = true
      } else {
        this.writeExtension(rec.kind, rec.id, rec.payload)
        changed = true
      }
    }
    if (effects.deleteJobEvents?.length) {
      const deleteEvents = this.db.prepare('DELETE FROM job_events WHERE job_id=?')
      for (const id of effects.deleteJobEvents) {
        if (Number(deleteEvents.run(id).changes) > 0) {
          this.recordMutation('job', id, 'delete')
          changed = true
        }
      }
    }
    for (const evt of effects.events ?? []) {
      this.appendJobEvent(evt.jobId, evt.kind, evt.payload, evt.createdAt)
    }
    return changed
  }

  commitEffects(effects: Parameters<WorkbenchStore['commitEffectsInTx']>[0]): void {
    this.changeExtension(() => {
      const changed = this.commitEffectsInTx(effects)
      return { record: undefined, changed }
    })
  }

  jobByRequest(requestId: string): ModelRow | null {
    return this.extensionRows('job', '$.requestId', requestId)[0] ?? null
  }

  lastEventId(jobId: string): number {
    this.assertCurrent()
    const row = this.db.prepare('SELECT COALESCE(MAX(id),0) AS last_id FROM job_events WHERE job_id=?').get(jobId)
    return integer(row?.last_id ?? 0)
  }

  eventsThrough(jobId: string, after: number, through = Number.MAX_SAFE_INTEGER) {
    this.assertCurrent()
    const rows = this.db.prepare(
      'SELECT id,kind,payload,created_at FROM job_events WHERE job_id=? AND id>? AND id<=? ORDER BY id LIMIT 200',
    ).all(jobId, after, through)
    return rows.map(row => ({
      id: integer(row.id),
      jobId,
      kind: String(row.kind),
      payload: object(row.payload),
      createdAt: String(row.created_at),
    }))
  }

  mobileQuestionHistory(jobId:string) {
    const history=this.db.prepare("SELECT payload,created_at FROM job_events WHERE job_id=? AND kind='botQuestionResult' ORDER BY id DESC LIMIT 100").all(jobId)
    return history.map(r=>{
      const answer=object(r.payload)
      return {id:answer.requestId,answer:answer.answer,by:answer.resolvedBy,at:r.created_at,status:'answered'}
    })
  }

  latestJobEvent(jobId: string, kind: string): { payload: ModelRow, createdAt: string } | null {
    this.assertCurrent()
    const row = this.db.prepare(
      'SELECT payload,created_at FROM job_events WHERE job_id=? AND kind=? ORDER BY id DESC LIMIT 1',
    ).get(jobId, kind)
    return row ? { payload: object(row.payload), createdAt: String(row.created_at) } : null
  }

  fileActivityEvents(jobId: string): Array<{ kind: string, payload: ModelRow }> {
    this.assertCurrent()
    const rows = this.db.prepare(
      "SELECT kind,payload FROM job_events WHERE job_id=? AND kind IN ('agentFileRead','agentFileWritten','agentFileWriteFailed') ORDER BY id",
    ).all(jobId)
    return rows.map(row => ({
      kind: String(row.kind),
      payload: object(row.payload),
    }))
  }

  private changeExtension<T>(apply: () => { record: T, changed: boolean }): T {
    this.assertCurrent()
    this.db.exec('BEGIN IMMEDIATE')
    this.beginTxBuffers()
    try {
      const { record, changed } = apply()
      const nextRev = changed ? integer(this.revision() + 1) : this.revision()
      if (changed) this.db.prepare('UPDATE workbench_meta SET revision=? WHERE id=1').run(nextRev)
      this.persistStagedOutboxInTx(nextRev)
      this.assertCurrent()
      this.db.exec('COMMIT')
      this.flushPostCommit(nextRev)
      return record
    } catch (error) {
      this.clearTxBuffers()
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  storageUsage() {
    this.assertCurrent()
    const metrics = this.db.prepare(`SELECT
      (SELECT COALESCE(SUM(length(bytes)),0) FROM artifact_blobs) AS blobBytes,
      (SELECT COALESCE(SUM(length(payload)),0) FROM workbench_records) AS recordBytes,
      (SELECT COALESCE(SUM(length(payload)),0) FROM job_events) AS eventBytes`).get()
    const page = integer(this.db.prepare('PRAGMA page_size').get()?.page_size)
    const free = integer(this.db.prepare('PRAGMA freelist_count').get()?.freelist_count)
    return {
      databaseBytes: lstatSync(join(this.directory, databaseName)).size,
      freePageBytes: page * free,
      storage: { schemaVersion: this.schemaVersion(), journalMode: this.journalMode(), blobBytes: integer(metrics?.blobBytes),
        recordBytes: integer(metrics?.recordBytes), eventBytes: integer(metrics?.eventBytes) },
    }
  }

  maintainStorage(input: {
    cutoff?: string
    expectedDigest: string
    compact: boolean
    onArchiveEvents?: (events: Array<{ id: number, jobId: string, kind: string, payload: unknown, createdAt: string }>) => void
  }): { removedJobs: number, removedEvents: number, removedBlobs: number, compacted: boolean } {
    this.assertCurrent()
    const normalizedCutoff = input.cutoff && input.cutoff.length === 10 ? `${input.cutoff}T00:00:00Z` : input.cutoff
    this.db.exec(`CREATE TEMP TABLE storage_maintain_keys(kind TEXT, key TEXT, bytes INTEGER, PRIMARY KEY(kind,key));
      CREATE TEMP TABLE storage_maintain_events(id INTEGER PRIMARY KEY, job_id TEXT, bytes INTEGER);`)
    try {
      if (normalizedCutoff) {
        this.db.prepare(`INSERT INTO temp.storage_maintain_events
          SELECT event.id,event.job_id,length(CAST(event.payload AS BLOB))
          FROM main.job_events event JOIN main.workbench_records job ON job.kind='job' AND job.id=event.job_id
          WHERE json_extract(job.payload,'$.status') IN ('completed','failed','canceled','interrupted')
            AND julianday(json_extract(job.payload,'$.updatedAt'))<julianday(?)
            AND event.kind IN ('item/commandExecution/outputDelta','item/piReasoning/delta')`).run(normalizedCutoff)
      } else {
        this.db.exec(`INSERT INTO temp.storage_maintain_keys
          SELECT DISTINCT 'job',event.job_id,0 FROM main.job_events event
          WHERE NOT EXISTS(SELECT 1 FROM main.workbench_records WHERE kind='job' AND id=event.job_id);
          INSERT INTO temp.storage_maintain_keys SELECT 'blob',sha256,length(bytes) FROM main.artifact_blobs;
          DELETE FROM temp.storage_maintain_keys WHERE key IN (SELECT id FROM main.workbench_records);`)
        const retain = (table: string, column: string, predicate = '1') => {
          this.db.exec(`DELETE FROM temp.storage_maintain_keys WHERE (kind,key) IN (
            SELECT candidate.kind,candidate.key FROM main.${table} source CROSS JOIN json_tree(source.${column}) field
            JOIN temp.storage_maintain_keys candidate ON (field.type='text' AND field.atom=candidate.key) OR field.key=candidate.key
            WHERE ${predicate})`)
        }
        for (const table of ['workbench_records', 'projects', 'specs', 'tasks', 'stage_records', 'saved_views',
          'question_responses', 'confirmations', 'history']) retain(table, 'payload')
        retain('node_receipts', 'result')
        retain('job_events', 'payload', "candidate.kind='job' AND candidate.key<>source.job_id")
        this.db.exec(`INSERT INTO temp.storage_maintain_events
          SELECT event.id,event.job_id,length(CAST(event.payload AS BLOB))
          FROM temp.storage_maintain_keys candidate JOIN main.job_events event ON event.job_id=candidate.key
          WHERE candidate.kind='job';
          DELETE FROM temp.storage_maintain_keys WHERE kind='job';`)
        retain('job_events', 'payload', 'NOT EXISTS(SELECT 1 FROM temp.storage_maintain_events WHERE id=source.id)')
      }
      const proof = createHash('sha256').update(JSON.stringify([this.databaseId, normalizedCutoff ?? 'reclaim']))
      for (const row of this.db.prepare('SELECT id,job_id,bytes FROM temp.storage_maintain_events ORDER BY id').iterate())
        proof.update(JSON.stringify(row))
      for (const row of this.db.prepare('SELECT key,bytes FROM temp.storage_maintain_keys ORDER BY key').iterate())
        proof.update(JSON.stringify(row))
      if (proof.digest('hex') !== input.expectedDigest) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '可清理的数据已变化，请重新预览。', 409)
      }
      if (input.cutoff && input.onArchiveEvents) {
        const archiveRows = this.db.prepare(`SELECT e.id, e.job_id, e.kind, e.payload, e.created_at
          FROM main.job_events e JOIN temp.storage_maintain_events t ON t.id = e.id ORDER BY e.id`).all()
          .map(r => ({
            id: integer(r.id), jobId: String(r.job_id), kind: String(r.kind),
            payload: parseJson(String(r.payload)), createdAt: String(r.created_at),
          }))
        input.onArchiveEvents(archiveRows)
      }
      const totals = this.db.prepare(`SELECT count(DISTINCT job_id) AS jobs, count(*) AS events FROM temp.storage_maintain_events`).get()
      const blobs = this.db.prepare(`SELECT count(*) AS blobs FROM temp.storage_maintain_keys`).get()
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.db.exec('DELETE FROM main.job_events WHERE id IN (SELECT id FROM temp.storage_maintain_events)')
        if (!input.cutoff) {
          this.db.exec("DELETE FROM main.artifact_blobs WHERE sha256 IN (SELECT key FROM temp.storage_maintain_keys WHERE kind='blob')")
        }
        this.assertCurrent()
        this.db.exec('COMMIT')
      } catch (error) {
        if (this.db.isTransaction) this.db.exec('ROLLBACK')
        throw error
      }
      if (input.compact) {
        this.db.exec('VACUUM')
      }
      return {
        removedJobs: integer(totals?.jobs ?? 0),
        removedEvents: integer(totals?.events ?? 0),
        removedBlobs: integer(blobs?.blobs ?? 0),
        compacted: input.compact,
      }
    } finally {
      this.db.exec('DROP TABLE IF EXISTS temp.storage_maintain_keys; DROP TABLE IF EXISTS temp.storage_maintain_events;')
    }
  }

  storagePreview(cutoff?: string) {
    this.assertCurrent()
    const normalizedCutoff = cutoff && cutoff.length === 10 ? `${cutoff}T00:00:00Z` : cutoff
    this.db.exec(`CREATE TEMP TABLE storage_preview_keys(kind TEXT, key TEXT, bytes INTEGER, PRIMARY KEY(kind,key));
      CREATE TEMP TABLE storage_preview_events(id INTEGER PRIMARY KEY, job_id TEXT, bytes INTEGER);`)
    try {
      if (normalizedCutoff) {
        this.db.prepare(`INSERT INTO temp.storage_preview_events
          SELECT event.id,event.job_id,length(CAST(event.payload AS BLOB))
          FROM main.job_events event JOIN main.workbench_records job ON job.kind='job' AND job.id=event.job_id
          WHERE json_extract(job.payload,'$.status') IN ('completed','failed','canceled','interrupted')
            AND julianday(json_extract(job.payload,'$.updatedAt'))<julianday(?)
            AND event.kind IN ('item/commandExecution/outputDelta','item/piReasoning/delta')`).run(normalizedCutoff)
      } else {
        this.db.exec(`INSERT INTO temp.storage_preview_keys
          SELECT DISTINCT 'job',event.job_id,0 FROM main.job_events event
          WHERE NOT EXISTS(SELECT 1 FROM main.workbench_records WHERE kind='job' AND id=event.job_id);
          INSERT INTO temp.storage_preview_keys SELECT 'blob',sha256,length(bytes) FROM main.artifact_blobs;
          DELETE FROM temp.storage_preview_keys WHERE key IN (SELECT id FROM main.workbench_records);`)
        const retain = (table: string, column: string, predicate = '1') => {
          this.db.exec(`DELETE FROM temp.storage_preview_keys WHERE (kind,key) IN (
            SELECT candidate.kind,candidate.key FROM main.${table} source CROSS JOIN json_tree(source.${column}) field
            JOIN temp.storage_preview_keys candidate ON (field.type='text' AND field.atom=candidate.key) OR field.key=candidate.key
            WHERE ${predicate})`)
        }
        for (const table of ['workbench_records', 'projects', 'specs', 'tasks', 'stage_records', 'saved_views',
          'question_responses', 'confirmations', 'history']) retain(table, 'payload')
        retain('node_receipts', 'result')
        retain('job_events', 'payload', "candidate.kind='job' AND candidate.key<>source.job_id")
        this.db.exec(`INSERT INTO temp.storage_preview_events
          SELECT event.id,event.job_id,length(CAST(event.payload AS BLOB))
          FROM temp.storage_preview_keys candidate JOIN main.job_events event ON event.job_id=candidate.key
          WHERE candidate.kind='job';
          DELETE FROM temp.storage_preview_keys WHERE kind='job';`)
        retain('job_events', 'payload', 'NOT EXISTS(SELECT 1 FROM temp.storage_preview_events WHERE id=source.id)')
      }
      const proof = createHash('sha256').update(JSON.stringify([this.databaseId, normalizedCutoff ?? 'reclaim']))
      for (const row of this.db.prepare('SELECT id,job_id,bytes FROM temp.storage_preview_events ORDER BY id').iterate())
        proof.update(JSON.stringify(row))
      for (const row of this.db.prepare('SELECT key,bytes FROM temp.storage_preview_keys ORDER BY key').iterate())
        proof.update(JSON.stringify(row))
      const totals = this.db.prepare(`SELECT count(DISTINCT job_id) AS jobs,count(*) AS events,
        COALESCE(sum(bytes),0) AS eventBytes FROM temp.storage_preview_events`).get()
      const blobs = this.db.prepare(`SELECT count(*) AS blobs,COALESCE(sum(bytes),0) AS blobBytes
        FROM temp.storage_preview_keys`).get()
      const { databaseBytes, freePageBytes } = this.storageUsage()
      return { previewDigest: proof.digest('hex'), databaseBytes, freePageBytes, ...totals, ...blobs }
    } finally {
      this.db.exec('DROP TABLE IF EXISTS temp.storage_preview_keys; DROP TABLE IF EXISTS temp.storage_preview_events;')
    }
  }

  jobEvents(id: string, after: number) {
    const rows = this.db.prepare('SELECT id,job_id,kind,payload,created_at FROM job_events WHERE job_id=? AND id>? ORDER BY id LIMIT 101')
      .all(id, after)
    const items = rows.slice(0, 100).map(item => ({
      id: integer(item.id), jobId: item.job_id, kind: item.kind, payload: parseJson(String(item.payload)), createdAt: item.created_at,
    }))
    return { items, hasMore: rows.length > items.length, nextAfter: items.at(-1)?.id ?? after }
  }

  firstJobEventPayload(id: string, kind: string): ModelRow | null {
    const row = this.db.prepare('SELECT payload FROM job_events WHERE job_id=? AND kind=? ORDER BY id LIMIT 1').get(id, kind)
    return row ? object(row.payload) : null
  }

  desktopNotificationCursor(): number {
    this.assertCurrent()
    const row = this.db.prepare('SELECT COALESCE(MAX(id),0) AS cursor FROM job_events').get()
    return integer(row?.cursor ?? 0)
  }

  desktopNotificationPage(after: number) {
    this.assertCurrent()
    if (!Number.isSafeInteger(after) || after < 0) {
      throw new WorkbenchError('INVALID_INPUT', '作业事件游标无效。')
    }
    const rows = this.db.prepare(`SELECT e.id, e.job_id, e.kind,
      CASE WHEN json_type(j.payload,'$.title')='text'
           THEN substr(json_extract(j.payload,'$.title'),1,120)
           ELSE '工作台作业' END AS title,
      CASE WHEN json_type(e.payload,'$.requestId')='text'
                AND length(json_extract(e.payload,'$.requestId'))<=128
           THEN json_extract(e.payload,'$.requestId') ELSE NULL END AS request_id,
      CASE WHEN json_type(e.payload,'$.status')='text'
                AND length(json_extract(e.payload,'$.status'))<=64
           THEN json_extract(e.payload,'$.status') ELSE NULL END AS status
      FROM job_events e
      LEFT JOIN workbench_records j ON j.kind='job' AND j.id=e.job_id
      WHERE e.id>? AND e.kind IN ('inputRequested','finished')
      ORDER BY e.id LIMIT 201`).all(after)
    const hasMore = rows.length > 200
    const items = rows.slice(0, 200).map(item => ({
      id: integer(item.id),
      jobId: String(item.job_id),
      kind: String(item.kind),
      title: String(item.title ?? '工作台作业'),
      requestId: typeof item.request_id === 'string' ? item.request_id : null,
      status: typeof item.status === 'string' ? item.status : null,
    }))
    const nextAfter = hasMore
      ? (items.at(-1)?.id ?? after)
      : Math.max(after, this.desktopNotificationCursor())
    return { items, nextAfter, hasMore }
  }

  mutationReceipt(id: string): MutationReceipt | null {
    const prior = this.extensionById('mutationReceipt', id)
    if (prior) return legacyReceipt(prior)
    const row = this.db.prepare('SELECT fingerprint,result FROM node_receipts WHERE id=?').get(id)
    return row ? { requestDigest: digest.parse(row.fingerprint), result: object(row.result), legacy: false } : null
  }

  requestReceipt(id: string) {
    const mutation = this.mutationReceipt(id)
    if (mutation) return { found: true, result: mutation.result, requestDigest: mutation.requestDigest }
    const job = this.extensionRows('job', '$.requestId', id)[0]
    return job ? { found: true, result: job } : { found: false }
  }

  acknowledgeRequest(id: string) {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    this.assertCurrent()
    this.db.prepare("INSERT OR IGNORE INTO workbench_records (kind,id,payload) VALUES ('requestAck',?,?)")
      .run(id, JSON.stringify(new Date().toISOString()))
  }

  pendingRequests() {
    const items = new Map<string, ModelRow>()
    const acknowledged = new Set(this.db.prepare("SELECT id FROM workbench_records WHERE kind='requestAck'").all().map(row => row.id))
    const add = (id: unknown, item: ModelRow) => {
      if (typeof id === 'string' && !acknowledged.has(id)) items.set(id, { ...item, requestId: id })
    }
    for (const row of this.db.prepare('SELECT id,result FROM node_receipts').all()) {
      add(row.id, { kind: 'mutation', status: 'completed', result: object(row.result) })
    }
    for (const row of this.db.prepare("SELECT id,payload FROM workbench_records WHERE kind='mutationReceipt'").all()) {
      add(row.id, { kind: 'mutation', status: 'completed', result: legacyReceipt(object(row.payload)).result })
    }
    for (const row of this.db.prepare("SELECT id FROM workbench_records WHERE kind='jobRequest'").all()) {
      if (!items.has(String(row.id))) add(row.id, { kind: 'job', status: 'unconfirmed' })
    }
    for (const job of this.extensionRows('job')) {
      add(job.requestId, { kind: job.kind, status: job.status, jobId: job.id, result: job.result,
        createdAt: job.createdAt, updatedAt: job.updatedAt })
    }
    const sorted = Array.from(items).sort(([a], [b]) => a < b ? 1 : a > b ? -1 : 0)
    return { total: sorted.length, items: sorted.slice(0, 200).map(([, item]) => item) }
  }

  findReceipt(id: string, fingerprint: string): ModelRow | null {
    this.assertCurrent()
    const stored = this.db.prepare('SELECT fingerprint,result FROM node_receipts WHERE id=?').get(id)
    if (!stored) return null
    if (stored.fingerprint !== fingerprint) {
      throw new WorkbenchError('CONFLICT', '请求标识已用于不同操作。', 409)
    }
    return object(stored.result)
  }

  saveReceipt(id: string, fingerprint: string, result: ModelRow): void {
    if (!this.db.isTransaction) throw new Error('Missing workbench transaction')
    this.assertCurrent()
    this.db.prepare('INSERT OR REPLACE INTO node_receipts VALUES(?,?,?)').run(id, fingerprint, JSON.stringify(result))
  }

  mutateExtension<T extends ModelRow>(run: () => { changed: boolean, result: T }): T {
    this.assertCurrent()
    this.db.exec('BEGIN IMMEDIATE')
    this.beginTxBuffers()
    try {
      const before = this.revision()
      const change = run()
      const nextRev = change.changed ? integer(before + 1) : before
      if (change.changed) {
        this.db.prepare('UPDATE workbench_meta SET revision=? WHERE id=1').run(nextRev)
      }
      this.persistStagedOutboxInTx(nextRev)
      this.assertCurrent()
      this.db.exec('COMMIT')
      this.flushPostCommit(nextRev)
      return change.result
    } catch (error) {
      this.clearTxBuffers()
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  mutate(id: string, fingerprint: string, expected: number | undefined, run: () => { changed: boolean, result: ModelRow }): ModelRow {
    this.assertCurrent()
    this.db.exec('BEGIN IMMEDIATE')
    this.beginTxBuffers()
    try {
      const stored = this.db.prepare('SELECT fingerprint,result FROM node_receipts WHERE id=?').get(id)
      if (stored) {
        if (stored.fingerprint !== fingerprint) throw new WorkbenchError('CONFLICT', '请求标识已用于不同操作。', 409)
        this.clearTxBuffers()
        this.db.exec('COMMIT')
        return object(stored.result)
      }
      if (this.hasExtension('botExternalRequest', id) || this.extensionById('mutationReceipt', id) || this.db.prepare(
        "SELECT 1 FROM workbench_records WHERE (kind='jobRequest' AND id=?) OR (kind='job' AND json_extract(payload,'$.requestId')=?) LIMIT 1",
      ).get(id, id)) {
        throw new WorkbenchError('CONFLICT', '请求标识已由旧工作台受理，请查阅原回执。', 409)
      }
      const before = this.revision()
      if (expected !== undefined && before !== expected) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '工作台资料已改变，请核对当前版本后重试。', 409)
      }
      const change = run()
      const revision = change.changed ? integer(before + 1) : before
      if (change.changed) this.db.prepare('UPDATE workbench_meta SET revision=? WHERE id=1').run(revision)
      const result = { ...change.result, revision }
      this.db.prepare('INSERT INTO node_receipts VALUES(?,?,?)').run(id, fingerprint, JSON.stringify(result))
      this.persistStagedOutboxInTx(revision)
      this.assertCurrent()
      this.db.exec('COMMIT')
      this.flushPostCommit(revision)
      return result
    } catch (error) {
      this.clearTxBuffers()
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  assertCurrent(): void {
    try {
      this.lock.assertHeld()
      assertDatabaseFiles(this.directory)
      const info = lstatSync(join(this.directory, databaseName))
      const current = marker.safeParse(parseJson(readLocal(join(this.directory, markerName), 16 * 1024)))
      if (info.dev === this.identity.dev && info.ino === this.identity.ino &&
          current.success && current.data.phase === 'active' && current.data.databaseId === this.databaseId) return
    } catch (cause) {
      if (!(cause instanceof WorkbenchError) && !missing(cause)) throw cause
    }
    throw new WorkbenchError('RECOVERY_REQUIRED', '数据目录在运行中发生变化，请重启后核对。', 409)
  }
}

async function databaseDigest(directory: string): Promise<string> {
  assertDatabaseFiles(directory)
  const path = join(directory, databaseName)
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const before = fstatSync(fd, { bigint: true })
    if (!before.isFile() || before.nlink !== 1n) throw new WorkbenchError('UNSAFE_PATH', '无法核对数据库文件。')
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path, { fd, autoClose: false })) hash.update(chunk)
    const after = lstatSync(path, { bigint: true })
    if (!after.isFile() || after.nlink !== 1n || after.dev !== before.dev || after.ino !== before.ino ||
        after.ctimeNs !== before.ctimeNs || after.size !== before.size) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '数据库在备份校验时发生变化。', 409)
    }
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}

function assertSettledDatabase(directory: string): void {
  for (const suffix of ['-journal', '-wal']) {
    try {
      if (lstatSync(join(directory, databaseName + suffix)).size > 0) {
        throw new WorkbenchError('RECOVERY_REQUIRED', '旧数据库仍有待恢复的日志。请先从原入口正常关闭。', 409)
      }
    } catch (error) {
      if (!missing(error)) throw error
    }
  }
}

function legacyJson(directory: string, state: z.infer<typeof legacyMarker>): Buffer | undefined {
  const { source } = state
  if (state.stagedName !== `workbench-migrate-${state.databaseId}.sqlite3` ||
      (source.kind === 'empty' && state.initialRevision !== 0)) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '无法核对旧版存储标记。', 409)
  }
  if (source.kind === 'empty') return
  if (source.backupName !== `state.v${source.version}-backup-${source.sha256}.json`) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '无法核对旧版 JSON 备份名称。', 409)
  }
  const bytes = readLocal(join(directory, source.backupName), maxStateBytes)
  if (sha256(bytes) !== source.sha256) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '旧 JSON 备份与标记不符。', 409)
  }
  return bytes
}

async function preparedBackup(directory: string): Promise<Migration> {
  try {
    if (dataDirectory(directory) !== directory) throw new WorkbenchError('UNSAFE_PATH', '迁移备份路径已改变。', 409)
    const root = lstatSync(directory, { bigint: true })
    const receipt = migration.parse(parseJson(readLocal(join(directory, migrationName), 16 * 1024)))
    const bytes = readLocal(join(directory, markerName), 16 * 1024)
    const state = legacyMarker.parse(parseJson(bytes))
    if (state.databaseId === receipt.databaseId && sha256(bytes) === receipt.sourceMarkerSha256 &&
        await databaseDigest(directory) === receipt.backupSha256) {
      legacyJson(directory, state)
      const current = lstatSync(directory, { bigint: true })
      if (!current.isDirectory() || current.dev !== root.dev || current.ino !== root.ino ||
          !readLocal(join(directory, markerName), 16 * 1024).equals(bytes)) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '备份在校验时发生变化。', 409)
      }
      return receipt
    }
  } catch (error) {
    if (!missing(error) && !(error instanceof z.ZodError)) throw error
  }
  throw new WorkbenchError('RECOVERY_REQUIRED', '备份缺失或不完整。请保留该目录并使用新的独立备份位置。', 409)
}

function verifyIntegrity(db: DatabaseSync): void {
  if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok') {
    throw new WorkbenchError('RECOVERY_REQUIRED', '工作台数据库完整性校验失败，原数据已保留。', 409)
  }
}

function verifyRecoveredUpgrade(db: DatabaseSync, snapshot: DatabaseSync, source: Migration): void {
  const baseline = verifyDatabase(snapshot, source.databaseId, true)
  if (baseline.revision !== source.revision || baseline.version !== source.sourceStorageVersion) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '迁移备份的数据库身份或版本不匹配。', 409)
  }
  const originalTables = ['workbench_meta', 'projects', 'specs', 'tasks', 'stage_records', 'saved_views',
    'question_responses', 'confirmations', 'history']
  const extraTables = ['workbench_records', 'artifact_blobs', 'job_events', 'sqlite_sequence']
  for (const table of [...originalTables, ...extraTables]) {
    const sql = `SELECT * FROM ${table} ORDER BY rowid`
    const rows = db.prepare(sql)
    rows.setReadBigInts(true)
    const before = baseline.version >= 2 || originalTables.includes(table) ? snapshot.prepare(sql) : undefined
    before?.setReadBigInts(true)
    const cursor = before?.iterate()[Symbol.iterator]()
    for (const row of rows.iterate()) {
      if (!isDeepStrictEqual(row, cursor?.next().value)) {
        throw new WorkbenchError('RECOVERY_REQUIRED', '待接管的数据库与备份记录不一致。', 409)
      }
    }
    if (cursor?.next().done === false) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '待接管的数据库缺少备份中的记录。', 409)
    }
  }
}

function upgradeLegacySchema(db: DatabaseSync, id: string, version: number): void {
  if (version === dataVersion) return
  db.exec('PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE')
  try {
    if (version === 1) db.exec(extensionSchema)
    db.exec(eventIndex)
    db.exec(`PRAGMA user_version=${dataVersion}`)
    verifyDatabase(db, id, true)
    db.exec('COMMIT')
  } catch (cause) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw cause
  }
}

export async function adoptLegacy(
  raw: string,
  backupPath: string,
  options?: { carryRecoveryRequired?: boolean },
): Promise<{ dataDir: string, backupDir: string, databaseId: string, carriedRecoveryRequiredIds: string[] }> {
  const carryRecoveryRequired = options?.carryRecoveryRequired === true
  const directory = dataDirectory(raw)
  if (!isAbsolute(backupPath)) throw new WorkbenchError('INVALID_INPUT', '备份位置必须使用绝对路径。')
  const normalizedBackup = resolve(backupPath)
  const name = basename(normalizedBackup)
  if (!name) throw new WorkbenchError('INVALID_INPUT', '备份须有独立目录名称。')
  const backupDir = join(dataDirectory(dirname(normalizedBackup)), name)
  if (inside(directory, backupDir) || inside(backupDir, directory)) {
    throw new WorkbenchError('UNSAFE_PATH', '请选择原数据目录之外的独立备份位置。')
  }
  const lock = acquireDirectoryLock(directory)
  let original: DatabaseSync | undefined
  let snapshot: DatabaseSync | undefined
  try {
    const path = join(directory, markerName)
    const bytes = readLocal(path, 16 * 1024)
    const assertUnchanged = () => {
      lock.assertHeld()
      if (!readLocal(path, 16 * 1024).equals(bytes)) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '存储标记在备份后发生变化。', 409)
      }
    }
    const observed = parseJson(bytes)
    const current = marker.safeParse(observed)
    if (current.success && current.data.adoption) {
      const { adoption, databaseId } = current.data
      if (adoption.backupDir !== backupDir) {
        throw new WorkbenchError('CONFLICT', '该目录已接管，请使用原迁移记录中的备份目录。', 409)
      }
      if (JSON.stringify(await preparedBackup(backupDir)) !== JSON.stringify(adoption.receipt)) {
        throw new WorkbenchError('RECOVERY_REQUIRED', '迁移备份与记录不一致。', 409)
      }
      assertDatabaseFiles(directory)
      assertSettledDatabase(directory)
      assertUnchanged()
      const preparing = current.data.phase === 'preparing'
      original = new DatabaseSync(join(directory, databaseName), { readOnly: !preparing })
      original.exec('PRAGMA trusted_schema=OFF')
      const info = verifyDatabase(original, databaseId, preparing)
      verifyIntegrity(original)
      if (info.revision < adoption.receipt.revision || adoption.receipt.databaseId !== databaseId) {
        throw new WorkbenchError('RECOVERY_REQUIRED', '现用数据库与迁移记录不一致。', 409)
      }
      if (preparing) {
        if (info.revision !== adoption.receipt.revision || (info.version !== dataVersion &&
            (info.version !== adoption.receipt.sourceStorageVersion ||
              await databaseDigest(directory) !== adoption.receipt.sourceDatabaseSha256))) {
          throw new WorkbenchError('RECOVERY_REQUIRED', '待接管的数据库在备份后发生变化。', 409)
        }
        if (info.version === dataVersion && adoption.receipt.sourceStorageVersion < dataVersion) {
          snapshot = new DatabaseSync(join(backupDir, databaseName), { readOnly: true })
          snapshot.exec('PRAGMA trusted_schema=OFF')
          verifyRecoveredUpgrade(original, snapshot, adoption.receipt)
        }
        assertUnchanged()
        upgradeLegacySchema(original, databaseId, info.version)
        assertUnchanged()
        publishPrivateFile(path, JSON.stringify({ ...current.data, phase: 'active' }))
      }
      return {
        dataDir: directory, backupDir, databaseId,
        carriedRecoveryRequiredIds: adoption.receipt.carriedRecoveryRequiredIds ?? [],
      }
    }
    const legacy = legacyMarker.safeParse(observed)
    if (!legacy.success) throw new WorkbenchError('UNSUPPORTED_FORMAT', '仅支持已有有效标记的旧 SQLite，原数据已保留。')
    const state = legacy.data
    const hash = state.source.kind === 'legacy-json' ? state.source.sha256 : null
    const oldJson = legacyJson(directory, state)
    assertDatabaseFiles(directory)
    assertSettledDatabase(directory)
    original = new DatabaseSync(join(directory, databaseName), { readOnly: true })
    original.exec('PRAGMA trusted_schema=OFF')
    const info = verifyDatabase(original, state.databaseId, true)
    if (info.initial !== state.initialRevision || info.sourceHash !== hash) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '旧数据的数据库与标记不一致。', 409)
    }
    const carriedRecoveryRequiredIds: string[] = []
    // Strict terminal whitelist (FR-04). When explicitly opted in, only `recoveryRequired` jobs may be carried as-is.
    if (info.version >= 2) {
      const leaseCheck = original.prepare(
        "SELECT kind,id FROM workbench_records WHERE kind IN ('piCommandRecovery','grokCleanupLease','idleAcpLease') LIMIT 1",
      ).get()
      if (leaseCheck) {
        throw new WorkbenchError('RECOVERY_REQUIRED', '旧工作台存在未清理的恢复暂存或进程租约，请先核实处置。', 409)
      }
      const pending = original.prepare(
        "SELECT kind,id,payload FROM workbench_records WHERE kind IN ('job','agentQueue','specFileEdit','specDshProposal')",
      ).iterate()
      for (const row of pending) {
        const record = object(row.payload)
        const status = String(record.status)
        if (row.kind === 'job') {
          if (['completed', 'failed', 'canceled', 'interrupted', 'stopped'].includes(status)) continue
          if (carryRecoveryRequired && status === 'recoveryRequired') {
            carriedRecoveryRequiredIds.push(String(row.id))
            continue
          }
          throw new WorkbenchError('RECOVERY_REQUIRED', '旧工作台存在未收敛作业，请在原入口处置或使用显式带入参数。', 409)
        }
        const settled = row.kind === 'agentQueue'
          ? Array.isArray(record.items) && (record.items.length === 0 ||
            (typeof record.pausedReason === 'string' && record.pausedReason.trim().length > 0 &&
              record.items.every(item => item?.dispatching === false)))
          : row.kind === 'specDshProposal'
            ? ['failed', 'canceled'].includes(status)
            : ['completed', 'failed', 'canceled', 'interrupted', 'stopped'].includes(status)
        const basis = record.basis as ModelRow | undefined
        const edit = row.kind === 'specDshProposal' && typeof basis?.requestId === 'string'
          ? original.prepare("SELECT payload FROM workbench_records WHERE kind='specFileEdit' AND id=?").get(basis.requestId)
          : undefined
        if (!settled && !(edit && object(edit.payload).status === 'completed')) {
          throw new WorkbenchError('RECOVERY_REQUIRED', '旧工作台存在待核对的作业、队列或写入，请在原入口处置。', 409)
        }
      }
    }
    carriedRecoveryRequiredIds.sort()
    const sourceMarkerSha256 = sha256(bytes)
    const sourceDatabaseSha256 = await databaseDigest(directory)
    let created = false
    try {
      mkdirSync(backupDir, { mode: 0o700 })
      created = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (!lstatSync(backupDir).isDirectory()) throw new WorkbenchError('UNSAFE_PATH', '备份路径已被其他文件占用。')
    }
    let receipt: Migration
    if (created) {
      const backupFile = join(backupDir, databaseName)
      await backup(original, backupFile)
      if (process.platform !== 'win32') chmodSync(backupFile, 0o600)
      const backupSha256 = await databaseDigest(backupDir)
      snapshot = new DatabaseSync(backupFile, { readOnly: true })
      verifyIntegrity(snapshot)
      const verified = verifyDatabase(snapshot, state.databaseId, true)
      if (verified.initial !== info.initial || verified.revision !== info.revision ||
          verified.sourceHash !== info.sourceHash || verified.version !== info.version) {
        throw new WorkbenchError('RECOVERY_REQUIRED', '备份身份与旧数据库不一致。', 409)
      }
      publishPrivateFile(join(backupDir, markerName), bytes)
      if (state.source.kind === 'legacy-json' && oldJson !== undefined) {
        publishPrivateFile(join(backupDir, state.source.backupName), oldJson)
      }
      receipt = {
        databaseId: state.databaseId, revision: info.revision, sourceStorageVersion: info.version,
        sourceMarkerSha256, sourceDatabaseSha256, backupSha256,
        ...(carriedRecoveryRequiredIds.length > 0 ? { carriedRecoveryRequiredIds } : {}),
      }
    } else {
      receipt = await preparedBackup(backupDir)
      if (receipt.databaseId !== state.databaseId || receipt.revision !== info.revision ||
          receipt.sourceMarkerSha256 !== sourceMarkerSha256 || receipt.sourceDatabaseSha256 !== sourceDatabaseSha256) {
        throw new WorkbenchError('RECOVERY_REQUIRED', '旧数据在备份后发生变化，请使用新的独立备份位置。', 409)
      }
    }
    if (created) {
      publishPrivateFile(join(backupDir, migrationName), JSON.stringify(receipt))
      syncDirectory(dirname(backupDir))
    }
    if (await databaseDigest(directory) !== sourceDatabaseSha256) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '旧存储在备份后发生变化。', 409)
    }
    assertSettledDatabase(directory)
    legacyJson(directory, state)
    assertUnchanged()
    const stateUpdate = {
      format: 'yss.workbench.node', version: 1, databaseId: state.databaseId,
      adoption: { backupDir, receipt },
    }
    if (info.version < dataVersion) {
      const pending = JSON.stringify({ ...stateUpdate, phase: 'preparing' })
      publishPrivateFile(path, pending)
      original.close()
      original = undefined
      original = new DatabaseSync(join(directory, databaseName))
      upgradeLegacySchema(original, state.databaseId, info.version)
      lock.assertHeld()
      if (readLocal(path, 16 * 1024).toString() !== pending) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '存储标记在接管后发生变化。', 409)
      }
    }
    publishPrivateFile(path, JSON.stringify({ ...stateUpdate, phase: 'active' }))
    return { dataDir: directory, backupDir, databaseId: state.databaseId, carriedRecoveryRequiredIds }
  } finally {
    try { snapshot?.close() } finally {
      try { original?.close() } finally { lock.close() }
    }
  }
}

function assertSafeColdBackupPath(directory: string, coldBackupPath: string, projectRoots: string[]): string {
  if (!isAbsolute(coldBackupPath)) throw new WorkbenchError('INVALID_INPUT', '冷备路径必须使用绝对路径。')
  const normalized = resolve(coldBackupPath)
  const parent = dataDirectory(dirname(normalized))
  const fileName = basename(normalized)
  if (!fileName) throw new WorkbenchError('INVALID_INPUT', '冷备路径必须包含有效文件名。')
  const target = join(parent, fileName)
  if (inside(directory, target) || inside(target, directory)) {
    throw new WorkbenchError('UNSAFE_PATH', '冷备文件必须位于工作台数据目录之外。')
  }
  for (const root of projectRoots) {
    if (!root || !isAbsolute(root)) continue
    const resolvedRoot = resolve(root)
    if (inside(resolvedRoot, target) || inside(target, resolvedRoot)) {
      throw new WorkbenchError('UNSAFE_PATH', '冷备文件不能位于已登记工程目录内。')
    }
  }
  try {
    lstatSync(target)
    throw new WorkbenchError('CONFLICT', '冷备目标路径已存在，禁止覆盖。', 409)
  } catch (cause) {
    if (!missing(cause)) throw cause
  }
  return target
}

function assertV3DowngradeSchemaCompatible(db: DatabaseSync): void {
  const observed = db.prepare('SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL LIMIT 128').all().map(row => String(row.sql))
  const allowed = new Set(expectedSchemaObjects(dataVersion, true))
  for (const sql of observed) {
    if (!allowed.has(sql)) {
      throw new WorkbenchError('UNSUPPORTED_FORMAT', '检测到旧版不兼容的数据库结构扩展，请使用升级前冷备恢复。', 409)
    }
  }
}

export async function upgradeToWal(raw: string, coldBackupPath: string): Promise<{
  dataDir: string, databaseId: string, schemaVersion: number, journalMode: string,
  coldBackupPath: string | null, coldBackupSha256: string | null, resumedSplitState: boolean,
}> {
  const directory = dataDirectory(raw)
  const lock = acquireDirectoryLock(directory)
  let db: DatabaseSync | undefined
  let verifySnap: DatabaseSync | undefined
  try {
    const markerPath = join(directory, markerName)
    const parsed = marker.safeParse(parseJson(readLocal(markerPath, maxStateBytes)))
    if (!parsed.success || parsed.data.phase !== 'active') {
      throw new WorkbenchError('RECOVERY_REQUIRED', '仅已完成接管的活跃 Node.js 工作台支持 WAL 升级。', 409)
    }
    const databaseId = parsed.data.databaseId
    assertDatabaseFiles(directory)
    db = new DatabaseSync(join(directory, databaseName), { enableForeignKeyConstraints: true })
    db.exec('PRAGMA busy_timeout=1500; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;')
    const info = verifyDatabase(db, databaseId, false, true)
    verifyIntegrity(db)
    if ((info.version === walDataVersion || info.version === v5DataVersion) && info.journalMode === 'wal') {
      return {
        dataDir: directory, databaseId, schemaVersion: info.version, journalMode: 'wal',
        coldBackupPath: null, coldBackupSha256: null, resumedSplitState: false,
      }
    }
    if (info.version === walDataVersion && info.journalMode === 'delete') {
      throw new WorkbenchError('RECOVERY_REQUIRED', '数据库处于降级中断分裂态（v4 delete），请先执行离线降级续跑命令。', 409)
    }
    if (info.version === dataVersion && info.journalMode === 'wal') {
      // Idempotent resume of split state (v3, wal) -> complete user_version = 4
      db.exec(`PRAGMA user_version=${walDataVersion}`)
      verifyDatabase(db, databaseId, false, false)
      return {
        dataDir: directory, databaseId, schemaVersion: walDataVersion, journalMode: 'wal',
        coldBackupPath: null, coldBackupSha256: null, resumedSplitState: true,
      }
    }
    // Normal (v3 or v5, delete) -> mandatory standalone delete cold backup -> WAL -> v5 (or v4)
    const targetVersion = info.version >= v5DataVersion ? v5DataVersion : walDataVersion
    const projectRoots = db.prepare('SELECT payload FROM projects').all()
      .map(r => String(object(r.payload).rootPath ?? '')).filter(Boolean)
    const targetCold = assertSafeColdBackupPath(directory, coldBackupPath, projectRoots)
    await backup(db, targetCold)
    if (process.platform !== 'win32') chmodSync(targetCold, 0o600)
    verifySnap = new DatabaseSync(targetCold, { readOnly: true })
    verifySnap.exec('PRAGMA trusted_schema=OFF')
    verifyIntegrity(verifySnap)
    const snapInfo = verifyDatabase(verifySnap, databaseId, false, false)
    if (snapInfo.version !== info.version || snapInfo.journalMode !== 'delete' || snapInfo.revision !== info.revision) {
      throw new WorkbenchError('RECOVERY_REQUIRED', 'WAL 升级前冷备校验失败，已中止升级且原库未改。', 409)
    }
    const coldHash = createHash('sha256')
    for await (const chunk of createReadStream(targetCold)) coldHash.update(Buffer.from(chunk))
    const coldBackupSha256 = coldHash.digest('hex')
    verifySnap.close()
    verifySnap = undefined

    // Two-step SQLite mode & user_version transition
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=1000;')
    const modeAfter = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode ?? '').toLowerCase()
    if (modeAfter !== 'wal') {
      throw new WorkbenchError('RECOVERY_REQUIRED', '切换 SQLite WAL 日志模式失败。', 409)
    }
    if (targetVersion !== info.version) {
      db.exec(`PRAGMA user_version=${targetVersion}`)
    }
    verifyDatabase(db, databaseId, false, false)
    return {
      dataDir: directory, databaseId, schemaVersion: targetVersion, journalMode: 'wal',
      coldBackupPath: targetCold, coldBackupSha256, resumedSplitState: false,
    }
  } finally {
    try { verifySnap?.close() } finally {
      try { db?.close() } finally { lock.close() }
    }
  }
}

export async function downgradeToDelete(raw: string): Promise<{
  dataDir: string, databaseId: string, schemaVersion: number, journalMode: string, resumedSplitState: boolean,
}> {
  const directory = dataDirectory(raw)
  const lock = acquireDirectoryLock(directory)
  let db: DatabaseSync | undefined
  try {
    const markerPath = join(directory, markerName)
    const parsed = marker.safeParse(parseJson(readLocal(markerPath, maxStateBytes)))
    if (!parsed.success || parsed.data.phase !== 'active') {
      throw new WorkbenchError('RECOVERY_REQUIRED', '仅已完成接管的活跃 Node.js 工作台支持离线降级。', 409)
    }
    const databaseId = parsed.data.databaseId
    assertDatabaseFiles(directory)
    db = new DatabaseSync(join(directory, databaseName), { enableForeignKeyConstraints: true })
    db.exec('PRAGMA busy_timeout=1500; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;')
    const currentVer = integer(rowValue(db.prepare('PRAGMA user_version').get(), 'user_version'))
    if (currentVer < v5DataVersion) {
      // Schema whitelist check BEFORE verifyDatabase so unknown schema objects fail with explicit downgrade message
      assertV3DowngradeSchemaCompatible(db)
    }
    const info = verifyDatabase(db, databaseId, false, true)
    verifyIntegrity(db)
    if ((info.version === dataVersion || info.version === v5DataVersion) && info.journalMode === 'delete') {
      return { dataDir: directory, databaseId, schemaVersion: info.version, journalMode: 'delete', resumedSplitState: false }
    }
    if (info.version === dataVersion && info.journalMode === 'wal') {
      throw new WorkbenchError('RECOVERY_REQUIRED', '数据库处于升级中断分裂态（v3 wal），请先完成 WAL 升级再降级。', 409)
    }
    const resumedSplitState = info.version === walDataVersion && info.journalMode === 'delete'
    if (!resumedSplitState) {
      const ckpt = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as Record<string, unknown> | undefined
      const busy = Number(ckpt?.busy ?? 1)
      const log = Number(ckpt?.log ?? -1)
      const checkpointed = Number(ckpt?.checkpointed ?? -2)
      if (busy !== 0 || log !== checkpointed) {
        throw new WorkbenchError('RECOVERY_REQUIRED', 'WAL 检查点截断受阻，无法安全降级，原库保持 WAL 不变。', 409)
      }
      db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;')
      const modeAfter = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode ?? '').toLowerCase()
      if (modeAfter !== 'delete') {
        throw new WorkbenchError('RECOVERY_REQUIRED', '切换回 delete 日志模式失败。', 409)
      }
    }
    for (const suffix of ['-wal', '-shm']) {
      try {
        const st = lstatSync(join(directory, databaseName + suffix))
        if (st.size > 0) {
          throw new WorkbenchError('RECOVERY_REQUIRED', '检测到残留 WAL 伴生文件，降级中止。', 409)
        }
      } catch (cause) {
        if (!missing(cause)) throw cause
      }
    }
    const targetVersion = info.version >= v5DataVersion ? v5DataVersion : dataVersion
    if (targetVersion !== info.version) {
      db.exec(`PRAGMA user_version=${targetVersion}`)
    }
    verifyIntegrity(db)
    verifyDatabase(db, databaseId, false, false)
    return { dataDir: directory, databaseId, schemaVersion: targetVersion, journalMode: 'delete', resumedSplitState }
  } finally {
    try { db?.close() } finally { lock.close() }
  }
}
