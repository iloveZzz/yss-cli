import type { DatabaseSync } from 'node:sqlite'

export const v5DataVersion = 5
export const modelSchema = `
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
export const extensionSchema = `
CREATE TABLE workbench_records (kind TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(kind,id));
CREATE TABLE artifact_blobs (sha256 TEXT PRIMARY KEY NOT NULL, bytes BLOB NOT NULL);
CREATE TABLE job_events (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL);
`
export const eventIndex = 'CREATE INDEX job_events_job_id_id ON job_events(job_id,id)'
export const receiptsTable = 'CREATE TABLE node_receipts (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL)'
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

export function expectedSchemaObjects(version: number, includeReceipts: boolean): string[] {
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

export function applyV5SchemaMigration(db: DatabaseSync): void {
  db.exec(receiptsTable.replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS'))
  db.exec(outboxTable.replace('CREATE TABLE', 'CREATE TABLE IF NOT EXISTS'))
  for (const idx of v5Indexes) {
    db.exec(idx.replace('CREATE INDEX', 'CREATE INDEX IF NOT EXISTS'))
  }
  db.exec(`PRAGMA user_version=${v5DataVersion}`)
}
