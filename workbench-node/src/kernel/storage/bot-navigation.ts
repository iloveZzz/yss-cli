import type { DatabaseSync } from 'node:sqlite'

// Use the event ledger rather than timestamps or the truncated recent-activity list.
// An entire newer run can occur between two reads, including while a client is offline.
export function botAvatarActivity(db: DatabaseSync, ids: string[]) {
  return db.prepare(`
    WITH jobs AS MATERIALIZED (
      SELECT j.id, json_extract(j.payload,'$.bot.assistantId') assistantId,
        json_extract(j.payload,'$.bot.conversationId') conversationId,
        CASE WHEN json_extract(j.payload,'$.status')='waitingInput' AND
          (json_extract(j.payload,'$.bot.writeApproval.status')='pending' OR json_extract(j.payload,'$.bot.guiApproval.status')='pending')
          THEN 'waitingApproval'
          WHEN json_extract(j.payload,'$.status')='running' AND
            (SELECT e.kind='item/piReasoning/delta' OR (e.kind='item/started'
               AND json_extract(e.payload,'$.item.type')='piReasoning'
               AND coalesce(json_extract(e.payload,'$.item.status'),'inProgress')='inProgress')
             FROM job_events e WHERE e.job_id=j.id AND e.kind LIKE 'item/%' ORDER BY e.id DESC LIMIT 1)
          THEN 'thinking'
          ELSE json_extract(j.payload,'$.status') END status,
        (SELECT id FROM job_events WHERE job_id=j.id AND kind='run' ORDER BY id LIMIT 1) started,
        CASE WHEN json_extract(j.payload,'$.status')='failed' THEN
          (SELECT id FROM job_events WHERE job_id=j.id AND kind='finished'
            AND json_extract(payload,'$.status')='failed' ORDER BY id DESC LIMIT 1) END failure
      FROM workbench_records j WHERE j.kind='job'
        AND NOT EXISTS (SELECT 1 FROM workbench_records h WHERE h.kind='botChatVisibility' AND h.id=j.id)
        AND json_extract(j.payload,'$.kind')='botRound'
        AND json_extract(j.payload,'$.bot.conversationId') IN (SELECT value FROM json_each(?))
        AND json_extract(j.payload,'$.bot.verificationSource') IS NULL
        AND json_extract(j.payload,'$.agentSelection.deliveryId') IS NULL
    ), latest AS (SELECT assistantId, max(started) started FROM jobs GROUP BY assistantId)
    SELECT j.* FROM jobs j JOIN latest l USING(assistantId)
    WHERE j.status IN ('running','thinking','waitingInput','waitingApproval','stopping','queued','preparing')
      OR (j.started=l.started AND j.status IN ('interrupted','stopped','cancelled','canceled','recoveryRequired'))
      OR (j.failure>l.started AND NOT EXISTS (
        SELECT 1 FROM workbench_records r WHERE r.kind='botAvatarSeen' AND r.id=j.id
          AND json_extract(r.payload,'$.version')=j.failure))
    ORDER BY coalesce(j.failure, j.started), j.id
  `).all(JSON.stringify(ids)).map(row => ({
    id: String(row.id), assistantId: String(row.assistantId), conversationId: String(row.conversationId),
    status: String(row.status), version: Number(row.failure ?? row.started ?? 0),
  }))
}

export function matchesAvatarFailure(db: DatabaseSync, conversationId: string, assistantId: string, jobId: string, version: number) {
  return !!db.prepare(`
    SELECT 1 FROM workbench_records j JOIN job_events e ON e.job_id=j.id
    WHERE j.kind='job' AND j.id=? AND json_extract(j.payload,'$.kind')='botRound'
      AND json_extract(j.payload,'$.status')='failed'
      AND json_extract(j.payload,'$.bot.conversationId')=?
      AND json_extract(j.payload,'$.bot.assistantId')=?
      AND json_extract(j.payload,'$.bot.verificationSource') IS NULL
      AND e.id=? AND e.kind='finished' AND json_extract(e.payload,'$.status')='failed'
      AND e.id=(SELECT max(id) FROM job_events WHERE job_id=j.id AND kind='finished')
  `).get(jobId, conversationId, assistantId, version)
}

// One bounded projection per conversation. Never load entire transcripts for navigation.
export function botSidebarReplies(db: DatabaseSync, ids: string[]) {
  return db.prepare(`
    WITH ranked AS (
      SELECT id, json_extract(payload,'$.bot.conversationId') AS conversationId,
        ROW_NUMBER() OVER (PARTITION BY json_extract(payload,'$.bot.conversationId')
          ORDER BY json_extract(payload,'$.updatedAt') DESC, id DESC) AS position
      FROM workbench_records j WHERE j.kind='job'
        AND NOT EXISTS (SELECT 1 FROM workbench_records h WHERE h.kind='botChatVisibility' AND h.id=j.id)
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

// Avoid decoding model deltas and tool payloads on each conversation refresh.
export function guidanceEvents(db: DatabaseSync, jobIds: string[], parse: (value: unknown) => Record<string, unknown>) {
  if (!jobIds.length) return []
  return db.prepare(`SELECT job_id,kind,payload,created_at FROM job_events
    WHERE job_id IN (SELECT value FROM json_each(?))
    AND kind IN ('botSteerSubmitted','botSteerAccepted','botSteerRejected','botSteerDegradedToQueue','botSteerStatus','botGuideReceipt')
    ORDER BY id`).all(JSON.stringify(jobIds)).map(row => ({
      jobId: String(row.job_id), kind: String(row.kind), payload: parse(row.payload), createdAt: String(row.created_at),
    }))
}

type HistoryEventSelection = 'all' | 'answers' | 'reply'

export function botHistoryEvents(db: DatabaseSync, parse: (value: unknown) => Record<string, unknown>) {
  return {
    cursors: (ids: string[]) => historyEventCursors(db, ids),
    rows: (ids: string[], selection: HistoryEventSelection) => historyEventRows(db, ids, parse, selection),
  }
}

// A job's event ledger only appends or deletes the entire stream. IDs are
// AUTOINCREMENT, so a deleted and recreated stream cannot match an old cursor.
function historyEventCursors(db: DatabaseSync, jobIds: string[]) {
  const found = db.prepare(`
    SELECT j.value AS jobId, (SELECT id FROM job_events WHERE job_id=j.value ORDER BY id DESC LIMIT 1) AS lastId
    FROM json_each(?) j`).all(JSON.stringify(jobIds))
  return new Map(found.map(row => [String(row.jobId), Number(row.lastId ?? 0)]))
}

// The last nonblank completed message replaces everything streamed before it.
// Preserve later deltas and all user answers, in order, without loading tool logs.
function* historyEventRows(db: DatabaseSync, ids: string[], parse: (value: unknown) => Record<string, unknown>,
                                  selection: HistoryEventSelection) {
  const completed = selection === 'answers' ? undefined : db.prepare(`
    SELECT id,payload FROM job_events WHERE job_id=? AND kind='item/completed'
      AND json_extract(payload,'$.item.type')='agentMessage'
      AND json_type(payload,'$.item.text')='text'
    ORDER BY id DESC`)
  const answers = "kind IN ('inputRequested','botQuestionResult','botSteerSubmitted','botSteerStatus')"
  const deltas = "(kind='item/agentMessage/delta' AND id>?)"
  const filter = selection === 'reply' ? deltas : selection === 'answers' ? answers : answers + ' OR ' + deltas
  const relevant = db.prepare(`SELECT kind,payload FROM job_events WHERE job_id=? AND (${filter}) ORDER BY id`)
  for (const jobId of ids) {
    let after = 0
    for (const entry of completed?.iterate(jobId) ?? []) {
      const payload = parse(entry.payload)
      const item = payload.item as { text?: unknown } | undefined
      if (typeof item?.text !== 'string' || !item.text.trim()) continue
      after = Number(entry.id)
      yield { jobId, kind: 'item/completed', payload }
      break
    }
    const events = completed ? relevant.iterate(jobId, after) : relevant.iterate(jobId)
    for (const event of events)
      yield { jobId, kind: String(event.kind), payload: parse(event.payload) }
  }
}

export function lastMeasuredContext(db: DatabaseSync, jobId: string) {
    const row = db.prepare(`SELECT u.payload, u.created_at,
      (SELECT json_extract(c.payload,'$.index') FROM job_events c WHERE c.job_id=u.job_id
        AND c.kind='botModelCall' AND c.id<=u.id ORDER BY c.id DESC LIMIT 1) AS call_index
      FROM job_events u WHERE u.job_id=? AND u.kind='acpContextUsage'
        AND json_type(u.payload,'$.used') IN ('real','integer') AND json_extract(u.payload,'$.used')>=0
      ORDER BY u.id DESC LIMIT 1`).get(jobId)
    return row ? { payload: JSON.parse(String(row.payload)) as Record<string, unknown>, createdAt: String(row.created_at),
      call: typeof row.call_index === 'number' ? row.call_index + 1 : null } : null
  }
