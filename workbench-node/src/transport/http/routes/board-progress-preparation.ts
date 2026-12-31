import { defaultClauses } from '../../../contexts/spec-governance/index.js'
import { randomBytes } from 'node:crypto'
import { conflict, inspectDelivery, openPriorClauses, removedBoardClause } from '../../../contexts/team-forge/index.js'
import type { Inspection, ProgressRequest, ProgressView } from '../../../protocol/board-progress.js'
import { activeManualWork, type BoardCommand, type Work } from '../../../protocol/acceptance-board.js'
import { observationIndex } from '../../../protocol/spec-reader.js'
import { reviewState, type ReviewSpace } from './board-progress-review.js'
import { load, localContext, now, save } from './acceptance-board-source.js'
import { hash, scopeRows, type Board, type Services, type Session } from './board-progress-model.js'

type Key = Pick<Session, 'identity' | 'spec' | 'version'>
type Entry = NonNullable<Board['preparations']>[number]
const current = (board: Board, key: Key) =>
  board.preparations?.find(p => p.spec === key.spec && p.version === key.version)

// Inspection never binds a channel, asks for write access or dispatches work.
// An observation is an inventory item, not a verdict. Passes still need attestation.
function inventory(ctx: Services, key: Key, allowed: Set<string>, board: Board, space?: ReviewSpace, preview = false) {
  const local = localContext(ctx, allowed)
  const { spec, version } = key
  const view = local.reader(spec)
  if (!view?.projectId || view.version !== version) conflict('规格版本已变化，请重新核对。')
  const counts = observationIndex(view)
  const reviews = reviewState(ctx, key, allowed, board, space, preview)
  function inspect(clause: string): Inspection {
    const run = board.progress?.find(p => p.spec === spec && p.version === version)?.runs.find(r => r.clause === clause)
    if (run && !run.projects.every(p => allowed.has(p)))
      return { clause, action: 'blocked', reason: '原执行范围不可访问，请先核实权限。', observations: 0 }
    const hold = reviews.holds.get(clause)
    if (hold) return { clause, action: 'blocked', reason: hold, reviewIssue: hold, observations: counts.get(clause)?.size ?? 0 }
    const candidate = reviews.rows.get(clause)
    if (candidate?.row.reviewedAt && candidate.row.experience) {
      const { role, notes } = candidate.row.experience
      const recorded = !!notes?.length
      return { clause, action: 'blocked', task: candidate.group.task, observations: 1,
        experience: { role, measuredAt: candidate.row.reviewedAt, recorded },
        reason: recorded ? '实测已采信，体验反馈已记录，尚未签收。' : '实测已采信，待' + role + '体验。' }
    }
    if (candidate?.row.reviewedAt)
      return { clause, action: 'done', task: candidate.group.task, reviewedAt: candidate.row.reviewedAt,
        observations: 1, reason: '已采信工程实测，保留原任务和签收状态。' }
    const result = inspectDelivery(local, board, { spec, version, clause })
    const task = result.task && board.tasks.find(t => t.id === result.task)
    const channel = task && task.projects.every(p => allowed.has(p)) ? task.channel : undefined
    const hint = result.action === 'resume' && task ? reviews.previews.get(clause) : undefined
    const delta = reviews.rechecks.get(clause)
    const verification=reviews.trials.get(clause)?.view
    const trial=verification?.state
    const scenario=verification?.scenario??space?.scenarios?.get(clause)?.view
    return { clause, ...result, channel, preview: hint, trial, scenario, observations: counts.get(clause)?.size ?? 0,
      recheck: delta ? delta.unavailable.length ? 'unavailable' :
        trial === 'reported' || trial === 'failed' || !trial && delta.checks.some(c => c.clause === clause && c.failure) ? 'failed' : 'changed' : undefined,
      reviewAvailable: candidate && !candidate.row.needsRetest || undefined,
      reviewIssue: candidate?.row.needsRetest ? '已指定单独补验，尚未派发。' : candidate ? undefined : reviews.issues.get(clause) }
  }
  return { inspect, view, local, reviews }
}

type Summary = Pick<ProgressView, 'defaultClauses' | 'inspection' | 'preparation' | 'otherPreparations' | 'reviews' | 'rechecks'>

export function preparationView(ctx: Services, key: Key, allowed: Set<string>, space?: ReviewSpace): Summary {
  const board = load(ctx, key.identity)
  const { inspect, view, local, reviews } = inventory(ctx, key, allowed, board, space, true)
  const ids = new Set(view.acs.filter(c => !removedBoardClause(c)).map(c => c.id))
  const result: Summary = { reviews: reviews.groups.length ? reviews.groups : undefined, inspection: Array.from(ids, inspect), defaultClauses: defaultClauses(view, ctx.workbench) }
  if (reviews.rechecks.size) result.rechecks = [...new Set(reviews.rechecks.values())]
  const ongoing = openPriorClauses(local, board, key.spec, key.version)
  for (const item of result.inspection ?? []) {
    if (item.action!=='create') continue
    if (ongoing.has(item.clause)) {item.priorOpen=true;continue}
    const scenario=space?.scenarios?.get(item.clause)
    if (!space || !scenario?.project || !scenario.recipe || item.run || item.recheck || item.reviewAvailable ||
        item.reviewIssue || item.reviewedAt || item.observations || local.actor!=='local' ||
        board.reviews?.some(r=>r.spec===key.spec && r.version===key.version && r.clause===item.clause)) continue
    const projects=[scenario.project,...scenario.peers??[]]
    if (projects.every(id=>space.snapshots.has(id) && allowed.has(id)))
      item.scenarioToken=hash(['start',key.identity,key.spec,key.version,item.clause,space.home?.revision,
        current(board,key)?.revision,scenario.recipe,scenario.service?.stamp,...scenario.binding?[scenario.binding.runtime]:[],
        projects.map(id=>[id,space.checkouts.get(id)?.key,space.snapshots.get(id)?.stamp])])
  }
  // Only project current, still readable work. Other ledgers' ACs and notes
  // are loaded after the user intentionally switches to that edition.
  result.otherPreparations = board.preparations?.flatMap(p => {
    if (p.spec === key.spec) return []
    try {
      if (local.reader(p.spec)?.version === p.version)
        return [{ spec: p.spec, version: p.version, count: p.clauses.length, retained: p.awaitingReceiver?.length }]
    } catch {
      // A missing original in another project cannot break this inspection.
    }
    return []
  })
  const entry = current(board, key)
  if (entry) {
    const { revision, clauses, updated, verificationOnly, awaitingReceiver } = entry
    result.preparation = { revision, clauses, updated, verificationOnly, awaitingReceiver }
  }
  return result
}

function replace(board: Board, key: Key, prior: Entry | undefined, clauses: string[], only: string[] = [], requirement?: string) {
  const restricted = new Set([...(prior?.verificationOnly ?? []), ...only])
  const verificationOnly = clauses.filter(id => restricted.has(id))
  const remaining = new Set(clauses)
  const awaitingReceiver = (prior?.awaitingReceiver ?? []).filter(item => remaining.has(item.clause))
  for (const clause of only) awaitingReceiver.push({clause, requirement})
  const list = (board.preparations ??= [])
  if (prior) list.splice(list.indexOf(prior), 1)
  if (clauses.length) list.push({
    awaitingReceiver: awaitingReceiver.length ? awaitingReceiver : undefined,
    verificationOnly: verificationOnly.length ? verificationOnly : undefined,
    spec: key.spec, version: key.version, clauses, updated: now(), revision: randomBytes(32).toString('hex'),
  })
}

function verifyRevision(entry: Entry | undefined, request: ProgressRequest) {
  if (request.revision !== entry?.revision) conflict('准备清单已变化，请重新打开并核对条款。')
}

export function changePreparation(ctx: Services, key: Key, allowed: Set<string>, request: ProgressRequest, space?: ReviewSpace): string[] {
  const board = load(ctx, key.identity)
  const entry = current(board, key)
  const { inspect, view, reviews } = inventory(ctx, key, allowed, board, space)
  const ids = scopeRows(view, request.scope!).map(c => c.id)
  // A requirement may have prepared only its remaining gap. Reopening that
  // same gap is a read. Never append newly stale checks on a lost response.
  if (request.action === 'prepare' && request.verificationOnly && entry?.awaitingReceiver) {
    const saved = new Set(entry.awaitingReceiver.filter(item =>
      item.requirement === request.scope?.requirement).map(item => item.clause))
    const remaining = ids.filter(id => {
      const plan = inspect(id)
      return plan.action !== 'blocked' && !plan.reviewedAt && !plan.reviewAvailable && !plan.experience
    })
    if (remaining.length && remaining.every(id => saved.has(id))) return remaining
  }
  verifyRevision(entry, request)
  if (request.action === 'withdraw') {
    if (!entry || ids.some(id => !entry.clauses.includes(id))) conflict('撤回范围已变化，请核对清单。')
    replace(board, key, entry, entry.clauses.filter(id => !ids.includes(id)))
    save(ctx, board)
    return ids
  }
  const existing = new Set(entry?.clauses)
  const book = board.progress?.find(b => b.spec === key.spec && b.version === key.version)
  const tracked = new Set(book?.runs.map(r => r.clause))
  const manual = new Set(board.tasks.filter(activeManualWork).map(task=>task.id))
  const accepted = ids.filter(id => {
    if (existing.has(id) || tracked.has(id)) return false
    const plan = inspect(id)
    if (plan.reviewAvailable) return false
    return plan.action === 'create' || (plan.action === 'resume' &&
      !(request.verificationOnly && plan.task && manual.has(plan.task)))
  })
  if (!accepted.length) {
    const blocked = ids.find(id => reviews.holds.has(id))
    if (blocked) conflict(blocked + ' · ' + reviews.holds.get(blocked))
    conflict('没有可追加的条款，请核对已有委托、任务归属和执行状态。')
  }
  replace(board, key, entry, [...existing, ...accepted], request.verificationOnly ? accepted : [], request.scope?.requirement)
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
export function finishPreparation(board: Board, key: Key, request: ProgressRequest, accepted: string[], retained: string[] = []) {
  checkPreparation(board, key, request, accepted)
  const entry = current(board, key)
  const remaining = (entry?.clauses ?? []).filter(id => !accepted.includes(id))
  const added = retained.filter(id => !remaining.includes(id))
  if (!added.length && remaining.length === (entry?.clauses.length ?? 0)) return
  replace(board, key, entry, [...remaining, ...added], added, request.scope?.requirement)
}

export function preparedRevision(board: Board, task: Work) {
  if (!task.scope || !task.canResumeSelf || task.personal) return
  const {spec, version, clauses} = task.scope
  const entry = current(board, {identity:board.id, spec, version})
  if (entry?.awaitingReceiver?.some(item=>clauses.includes(item.clause))) return entry.revision
}

// Local self-service and the range it claims are committed by one board save.
// Never consume another task's clauses or a legacy preparation.
export function takePreparedWork(board: Board, command: BoardCommand, task: Work) {
  const a = command.action
  if (!(a.kind === 'resumeSelf' || (a.kind === 'create' && a.startSelf)) || !task.scope || task.personal ||
      task.executor !== 'human' || task.stage !== '进行中' || task.owner !== 'local') return
  const {spec, version, clauses} = task.scope
  const key = {identity:board.id, spec, version}
  const entry = current(board, key)
  const selected = a.kind === 'create' ? a.clauses : clauses
  const taken = new Set(entry?.awaitingReceiver?.filter(item => selected.includes(item.clause) && clauses.includes(item.clause))
    .map(item => item.clause))
  if (!taken.size && !a.preparationRevision) return
  if (!entry || entry.revision !== a.preparationRevision || !taken.size)
    conflict('待验范围已变化，请核对当前任务后再接手。')
  replace(board, key, entry, entry.clauses.filter(id => !taken.has(id)))
}
