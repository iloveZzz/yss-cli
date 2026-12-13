import type { DatabaseSync } from 'node:sqlite'

// Restrict the projection before loading conversation histories. Keep malformed rows
// available to the overview's quarantine reader, and delivery jobs to the engineering ledger.
const filters = {
  botConversation: `json_extract(payload, '$.ownerId') IN (SELECT value FROM json_each(?))
    AND json_extract(payload, '$.archived') IS NOT 1
    AND json_extract(payload, '$.delegationIsolated') IS NOT 1`,
  job: `json_extract(payload, '$.bot.conversationId') IN (SELECT value FROM json_each(?))
    OR json_type(payload, '$.agentSelection.deliveryId') = 'text'
    OR json_extract(payload, '$.bot.conversationId') IS NULL`,
}

export function overviewRowsRaw(db: DatabaseSync, kind: keyof typeof filters, ids: Iterable<string>) {
  const rows = db.prepare(`SELECT id, payload FROM workbench_records WHERE kind = ?
    AND CASE WHEN json_valid(payload) THEN (${filters[kind]}) ELSE 1 END ORDER BY id`)
    .all(kind, JSON.stringify([...ids]))
  return rows.map(row => ({ id: String(row.id), rawPayload: String(row.payload ?? '') }))
}
