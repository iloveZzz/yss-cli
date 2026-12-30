import { attemptFinished, duplicatePlan, isPrivatePlan, type BoardAction, type BoardState, type Scope, type Work } from '../../../protocol/acceptance-board.js'
import { active, pending, permitted, type BoardContext } from './board-context.js'
import { conflict } from './team-protocol.js'
import { bind, impact } from './board-scope.js'

export function owned(ctx: BoardContext, task: Work) {
  return (
    !ctx.shared &&
    !task.shared &&
    !task.originLink &&
    !task.remoteOrigin &&
    !task.unsynced &&
    !task.hidden &&
    !isPrivatePlan(task) &&
    task.owner === ctx.actor &&
    task.creator === ctx.actor &&
    permitted(ctx, task, 'view') &&
    permitted(ctx, task, 'manage')
  )
}

export function assignmentObstacle(ctx: BoardContext, state: BoardState, task: Work) {
  if (task.blocked || task.needsAcceptance || task.signoffs || task.completion || task.responsibility === '独立审查')
    return '原任务另有验收或交付约定，请先核对。'
  if (task.dispatchRequest || task.dispatchTarget || task.question || task.decisions.some((d) => pending(d, ctx.now)))
    return '原任务仍有待核实的派发、确认或答复。'
  if (task.attempts.some((a) => !attemptFinished(a.status) || a.cleared)) return '原作业未结束或退出情况无法核实。'
  if (task.parent || state.tasks.some((t) => t.parent === task.id && t.stage !== '已结束'))
    return '原任务有上下级分工，请先核对交付范围。'
  if (task.manualActor && task.manualActor !== ctx.actor) return '原人工执行者已变化。'
}

export function obstacle(ctx: BoardContext, state: BoardState, task: Work) {
  const reason = assignmentObstacle(ctx, state, task)
  if (reason) return reason
  const scope = task.scope
  if (!scope || ctx.reader(scope.spec)?.version !== scope.version || bind(ctx, scope, '')?.basis !== scope.basis)
    return '原任务条款或版本已变化。'
}

// A completed read-only inspection contributes history, never a pass. Do not infer
// this from a title, a note, an unverified exit, or a task owned by someone else.
export function isDeliveryHistory(ctx: BoardContext, state: BoardState, task: Work): boolean {
  const last = task.attempts.at(-1)
  if (
    task.responsibility !== '联调验证' ||
    (task.stage !== '待确认' && task.stage !== '等待中') ||
    task.delivery?.length || task.manualActor || !task.scope?.clauses.length ||
    last?.status !== 'completed' || !last.bot || last.bot !== task.executor ||
    task.attempts.some(a => a.permission !== 'readOnly' || a.repairClause || a.delegation || a.candidate) ||
    !owned(ctx, task)
  ) return false
  try {
    return !obstacle(ctx, state, task)
  } catch {
    return false
  }
}

// Do not suggest a second assignment while an accessible original is still
// being worked. This is not coverage, and does not block an explicit new test.
export function openPriorClauses(ctx: BoardContext, state: BoardState, spec: string, version: string) {
  const ids = new Set<string>()
  for (const task of state.tasks) {
    const scope = task.scope
    if (scope?.spec !== spec || scope.version === version || !scope.clauses.length ||
        task.hidden || task.unsynced || task.stage === '已结束' || task.deliveryHistory ||
        isPrivatePlan(task) || !permitted(ctx, task, 'view') || !impact(ctx, scope).comparison) continue
    for (const id of scope.clauses) ids.add(id)
  }
  return ids
}

export function overlaps(task: Work, scope: Pick<Scope, 'spec' | 'version' | 'path' | 'clauses'>) {
  const other = task.scope
  return !isPrivatePlan(task) && other?.spec === scope.spec && other.version === scope.version &&
    other.path === scope.path && other.clauses.some(id => scope.clauses.includes(id))
}

export function holdsScope(ctx: BoardContext, state: BoardState, task: Work) {
  // Cancellation is not a receipt proving that the original worker exited.
  return active(task) || (task.stage !== '已结束' && !isDeliveryHistory(ctx, state, task))
}

type Claim = Pick<Work, 'id' | 'parent' | 'personal' | 'responsibility' | 'scope'>
function ancestor(state: BoardState, parent: string, child: Claim) {
  const visited = new Set<string>()
  let id = child.parent
  while (id && !visited.has(id)) {
    if (id === parent) return true
    visited.add(id)
    id = state.tasks.find(t => t.id === id)?.parent ?? ''
  }
  return false
}

// Scope reservations, including ordinary assignments, are checked in the same
// serialized transition as the write. FRs are navigation, never ownership keys.
function conflictsWithClaim(ctx: BoardContext, state: BoardState, claim: Claim, other: Work) {
  const { scope } = claim
  if (claim.id === other.id || !scope?.clauses.length || isPrivatePlan(claim) ||
      !overlaps(other, scope) || !holdsScope(ctx, state, other)) return false
  if (other.delivery?.some(d => d.status === 'running' && scope.clauses.includes(d.clause))) return true
  if (ancestor(state, other.id, claim) || ancestor(state, claim.id, other)) return false
  if ((claim.responsibility === '独立审查' && other.responsibility === '实现') ||
      (claim.responsibility === '实现' && other.responsibility === '独立审查')) return false
  return true
}

export const overlapReason = '所选条款已由其他任务承接，请查看原任务或仅选择尚未承接的条款。'
export function available(ctx: BoardContext, state: BoardState, task: Work) {
  return ctx.shared || !state.tasks.some(other => conflictsWithClaim(ctx, state, task, other))
}

export function claimScope(ctx: BoardContext, state: BoardState, action: Extract<BoardAction, { kind: 'create' }>,
  scope: Scope | undefined, id: string) {
  if (!scope?.clauses.length) return
  if (isPrivatePlan(action)) {
    if (!action.independent) {
      const prior=state.tasks.find(t=>duplicatePlan(t,action,scope) && permitted(ctx,t,'view'))
      if (prior) conflict('已有个人计划 #'+prior.number+'，请核对后再决定是否独立创建。')
    }
    return
  }
  const claim = { ...action, scope, id }
  const existing = state.tasks.filter(w => ctx.shared
    ? overlaps(w, scope) && w.stage !== '已结束' && !w.hidden && permitted(ctx, w, 'view')
    : conflictsWithClaim(ctx, state, claim, w))
  const first = existing[0]
  if (action.startSelf && existing.length === 1 && first.owner === ctx.actor && !first.hidden &&
      first.stage !== '已结束' && permitted(ctx, first, 'view') && !impact(ctx, first.scope).blocked &&
      scope.clauses.every(c => first.scope!.clauses.includes(c))) return first
  // Independent registrations for ordinary tasks belong to the team workflow only.
  // A second local root must not reserve even one already claimed AC.
  if (!ctx.shared && existing.length) conflict(overlapReason)
  if (ctx.shared && !action.independent && existing.some(w =>
      action.startSelf || (action.dispatchRequest && scope.clauses.every(c => w.scope!.clauses.includes(c)))))
    conflict('已有相关工作，请刷新并核对范围，或选择独立复验。')
}
