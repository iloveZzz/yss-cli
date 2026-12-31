import type { DatabaseSync } from 'node:sqlite'

export type ExtensionProperty = '$.goal.specId' | '$.specId' | '$.projectId' | '$.status' | '$.basis.specId' | '$.requestId' | '$.bot.conversationId' | '$.agentSelection.deliveryId' | '$.deliveryId'

const indexed: Record<'$.specId' | '$.projectId' | '$.status' | '$.requestId' | '$.bot.conversationId' | '$.deliveryId', string> = {
  '$.specId': "SELECT id, payload FROM workbench_records WHERE kind=? AND json_extract(payload, '$.specId')=? ORDER BY id",
  '$.projectId': "SELECT id, payload FROM workbench_records WHERE kind=? AND json_extract(payload, '$.projectId')=? ORDER BY id",
  '$.status': "SELECT id, payload FROM workbench_records WHERE kind=? AND json_extract(payload, '$.status')=? ORDER BY id",
  '$.requestId': "SELECT id, payload FROM workbench_records WHERE kind=? AND json_extract(payload, '$.requestId')=? ORDER BY id",
  '$.bot.conversationId': "SELECT id, payload FROM workbench_records WHERE kind=? AND json_extract(payload, '$.bot.conversationId')=? ORDER BY id",
  '$.deliveryId': "SELECT id, payload FROM workbench_records WHERE kind=? AND json_extract(payload, '$.deliveryId')=? ORDER BY id",
}

export function extensionPayloads<T>(
  db: DatabaseSync, decode: (raw: unknown) => T,
  kind: string,
  property?: ExtensionProperty,
  value?: string,
): T[] {
  if (!property) {
    return db.prepare('SELECT payload FROM workbench_records WHERE kind=? ORDER BY id').all(kind).map(row => decode(row.payload))
  }
  const sql = (indexed as Record<string, string | undefined>)[property]
  if (sql) {
    return db.prepare(sql).all(kind, value ?? '').map(row => decode(row.payload))
  }
  return db.prepare('SELECT payload FROM workbench_records WHERE kind=? AND json_extract(payload,?)=? ORDER BY id')
    .all(kind, property, value ?? '')
    .map(row => decode(row.payload))
}

export function latestEngineeringJobId(db: DatabaseSync, root: string) {
  const row = db.prepare(`SELECT id FROM workbench_records WHERE kind='job'
    AND json_valid(payload) AND json_extract(payload,'$.kind')='engineering' AND json_extract(payload,'$.roots[0]')=?
    AND json_extract(payload,'$.agentSelection.deliveryId') IS NULL
    ORDER BY json_extract(payload,'$.status') IN ('running','stopping') DESC,
      json_extract(payload,'$.createdAt') DESC LIMIT 1`).get(root)
  return typeof row?.id === 'string' ? row.id : null
}

export type IndexedProperty = keyof typeof indexed

export function extensionRowsRaw(db: DatabaseSync, kind: string, property?: keyof typeof indexed, value?: string):
  Array<{ readonly id: string, readonly rawPayload: string }> {
  const read = (sql: string, ...params: string[]) => db.prepare(sql).all(...params)
    .map(row => ({ id: String(row.id), rawPayload: String(row.payload ?? '') }))
  if (!property) return read('SELECT id, payload FROM workbench_records WHERE kind=? ORDER BY id', kind)
  const sql = indexed[property]
  try {
    return read(sql, kind, value ?? '')
  } catch {
    const safeSql = sql.replace('WHERE kind=? AND ', 'WHERE kind=? AND (NOT json_valid(payload) OR (').replace(' ORDER BY id', ')) ORDER BY id')
    return read(safeSql, kind, value ?? '')
  }
}
