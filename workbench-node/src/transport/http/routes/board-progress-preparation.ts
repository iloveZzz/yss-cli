import { randomBytes } from 'node:crypto'
import { conflict, inspectDelivery, removedBoardClause } from '../../../contexts/team-forge/index.js'
import type { Inspection, ProgressRequest, ProgressView } from '../../../protocol/board-progress.js'
import { unobserved } from '../../../protocol/spec-reader.js'
import { load, localContext, now, save } from './acceptance-board-source.js'
import { scopeRows, type Board, type Services, type Session } from './board-progress-model.js'

type Key = Pick<Session, 'identity' | 'spec' | 'version'>
type Entry = NonNullable<Board['preparations']>[number]
const current = (board: Board, key: Key) =>
  board.preparations?.find(p => p.spec === key.spec && p.version === key.version)

// Inspection never binds a channel, asks for write access or dispatches work.
// An observation is an inventory item, not a verdict. Passes still need attestation.
function inventory(ctx: Services, key: Key, allowed: Set<string>, board: Board) {
  const local = localContext(ctx, allowed)
  const { spec, version } = key
  const view = local.reader(spec)
  if (!view?.projectId || view.version !== version) conflict('规格版本已变化，请重新核对。')
  const counts = new Map<string, Set<string>>()
  for (const item of view.evidence) {
    if (item.version !== version || !item.scenario || !item.environment || unobserved(item.observation)) continue
    for (const id of item.clauses) {
      const refs = counts.get(id) ?? new Set<string>()
      refs.add(item.id)
      counts.set(id, refs)
    }
  }
  function inspect(clause: string): Inspection {
    const run = board.progress?.find(p => p.spec === spec && p.version === version)?.runs.find(r => r.clause === clause)
    if (run && !run.projects.every(p => allowed.has(p)))
      return { clause, action: 'blocked', reason: '原执行范围不可访问，请先核实权限。', observations: 0 }
    const result = inspectDelivery(local, board, { spec, version, clause })
    const task = result.task && board.tasks.find(t => t.id === result.task)
    const channel = task && task.projects.every(p => allowed.has(p)) ? task.channel : undefined
    return { clause, ...result, channel, observations: counts.get(clause)?.size ?? 0 }
  }
  return { inspect, view, local }
}

type Summary = Pick<ProgressView, 'inspection' | 'preparation' | 'otherPreparations'>

export function preparationView(ctx: Services, key: Key, allowed: Set<string>): Summary {
  const board = load(ctx, key.identity)
  const { inspect, view, local } = inventory(ctx, key, allowed, board)
  const ids = new Set(view.acs.filter(c => !removedBoardClause(c)).map(c => c.id))
  const result: Summary = { inspection: Array.from(ids, inspect) }
  // Only project current, still readable work. Other ledgers' ACs and notes
  // are loaded after the user intentionally switches to that edition.
  result.otherPreparations = board.preparations?.flatMap(p => {
    if (p.spec === key.spec) return []
    try {
      if (local.reader(p.spec)?.version === p.version)
        return [{ spec: p.spec, version: p.version, count: p.clauses.length }]
    } catch {
      // A missing original in another project cannot break this inspection.
    }
    return []
  })
  const entry = current(board, key)
  if (entry) {
    const { revision, clauses, updated, verificationOnly } = entry
    result.preparation = { revision, clauses, updated, verificationOnly }
  }
  return result
}

function replace(board: Board, key: Key, prior: Entry | undefined, clauses: string[], only: string[] = []) {
  const restricted = new Set([...(prior?.verificationOnly ?? []), ...only])
  const verificationOnly = clauses.filter(id => restricted.has(id))
  const list = (board.preparations ??= [])
  if (prior) list.splice(list.indexOf(prior), 1)
  if (clauses.length) list.push({
    verificationOnly: verificationOnly.length ? verificationOnly : undefined,
    spec: key.spec, version: key.version, clauses, updated: now(), revision: randomBytes(32).toString('hex'),
  })
}

function verifyRevision(entry: Entry | undefined, request: ProgressRequest) {
  if (request.revision !== entry?.revision) conflict('准备清单已变化，请重新打开并核对条款。')
}

export function changePreparation(ctx: Services, key: Key, allowed: Set<string>, request: ProgressRequest): string[] {
  const board = load(ctx, key.identity)
  const entry = current(board, key)
  verifyRevision(entry, request)
  const { inspect, view } = inventory(ctx, key, allowed, board)
  const ids = scopeRows(view, request.scope!).map(c => c.id)
  if (request.action === 'withdraw') {
    if (!entry || ids.some(id => !entry.clauses.includes(id))) conflict('撤回范围已变化，请核对清单。')
    replace(board, key, entry, entry.clauses.filter(id => !ids.includes(id)))
    save(ctx, board)
    return ids
  }
  const existing = new Set(entry?.clauses)
  const book = board.progress?.find(b => b.spec === key.spec && b.version === key.version)
  const tracked = new Set(book?.runs.map(r => r.clause))
  const accepted = ids.filter(id => !existing.has(id) && !tracked.has(id) &&
    ['create', 'resume'].includes(inspect(id).action))
  if (!accepted.length) conflict('没有可追加的条款，请核对已有委托、任务归属和执行状态。')
  replace(board, key, entry, [...existing, ...accepted], request.verificationOnly ? accepted : [])
  save(ctx, board)
  return accepted
}

export function checkPreparation(board: Board, key: Key, request: ProgressRequest, requested: string[]) {
  if (request.action !== 'start' && request.action !== 'auto') return
  const entry = current(board, key)
  if (request.action === 'start' && requested.some(id => entry?.verificationOnly?.includes(id)) && request.config?.targets.length !== 0)
    conflict('所选委托仅限验收，不能加入修复或写回范围。')
  if (request.revision || requested.some(id => entry?.clauses.includes(id))) verifyRevision(entry, request)
}

// The same save persists the accepted run and removes only those exact IDs.
export function finishPreparation(board: Board, key: Key, request: ProgressRequest, accepted: string[]) {
  checkPreparation(board, key, request, accepted)
  const entry = current(board, key)
  if (!entry || !accepted.some(id => entry.clauses.includes(id))) return
  replace(board, key, entry, entry.clauses.filter(id => !accepted.includes(id)))
}
