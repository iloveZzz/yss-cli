import { sha256 } from '../../../protocol.js'
import type { ModelRow } from '../../../store.js'
import { redactTraceText } from '../domain/trace-redaction.js'

const statuses = new Set(['running', 'usage', 'completed', 'failed', 'stopped', 'denied', 'unverified'])
const causes = new Set(['timeout', 'revoked', 'canceled', 'parent_closed', 'unauthorized'])
const ended = new Set(['completed', 'failed', 'stopped', 'denied', 'unverified'])

// Reconnects may replay earlier samples after a terminal notification. Keep the
// timeline for cursor playback, without reopening a child or regressing its counter.
function timeline(events: ModelRow[]) {
  const latest = new Map<string, ModelRow>()
  const result: ModelRow[] = []
  const phase = (row: ModelRow) => ended.has(String(row.state)) ? 2 : row.state === 'usage' ? 1 : 0
  for (const event of [...events].sort((a, b) => Number(a.at) - Number(b.at) || phase(a) - phase(b))) {
    const id = String(event.id)
    const prev = latest.get(id)
    if (prev) {
      if (ended.has(String(prev.state)) && event.state !== 'unverified') continue
      // A newly reported ancestor or depth is distinct evidence of a scope violation.
      if (prev.state === 'unverified' && event.depth === prev.depth &&
          event.parentChildId === prev.parentChildId && event.reason === prev.reason) continue
      if (event.state === 'extension' || (event.state === 'running' && prev.state !== 'extension')) continue
      if (event.state === 'usage' && prev.tokens != null && Number(event.tokens) <= Number(prev.tokens)) continue
    }
    const row = prev?.tokens != null && (event.tokens == null || Number(event.tokens) < Number(prev.tokens))
      ? { ...event, tokens: prev.tokens } : event
    latest.set(id, row)
    result.push(row)
  }
  return result
}

/** Replay child evidence without projecting tool inputs, instructions, native
 * session IDs or output. An extension call alone is not proof of a child exit. */
export function explorationTrace(parentId: string, restricted: boolean) {
  const events: ModelRow[] = []
  return {
    collect(kind: string, payload: ModelRow, at: number) {
      if (restricted || typeof payload.id !== 'string' || !payload.id) return
      if (kind === 'piTool' && payload.operation === 'subagent' && payload.source === 'extension') {
        events.push({ id: sha256(JSON.stringify([parentId, payload.id])).slice(0, 24), parentId, at,
          state: 'extension', tokens: null, model: null })
        return
      }
      if (kind !== 'nativeExploration' || payload.parentId !== parentId || (payload.depth !== 1 &&
          !(payload.state === 'unverified' && Number.isSafeInteger(payload.depth) && Number(payload.depth) > 1)) ||
          !/^[a-f0-9]{24}$/.test(payload.id) || typeof payload.state !== 'string' || !statuses.has(payload.state)) return
      events.push({
        ...(payload.origin === 'managed' ? { origin: 'managed',
          index: payload.index === 2 ? 2 : 1, reads: Number.isSafeInteger(payload.reads) ? payload.reads : 0 } : {}),
        id: payload.id, parentId, at, state: payload.state, depth: payload.depth,
        ...(typeof payload.parentChildId === 'string' && /^[a-f0-9]{24}$/.test(payload.parentChildId)
          ? { parentChildId: payload.parentChildId } : {}),
        model: typeof payload.model === 'string' ? redactTraceText(payload.model, 100).text : null,
        tokens: Number.isSafeInteger(payload.tokens) && Number(payload.tokens) >= 0 ? payload.tokens : null,
        ...(typeof payload.reason === 'string' && causes.has(payload.reason) ? { reason: payload.reason } : {}),
      })
    },
    snapshot: () => events.length ? { nativeExplorations: timeline(events) } : {},
  }
}
