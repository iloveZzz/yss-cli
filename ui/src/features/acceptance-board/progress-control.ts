import type { ProgressRequest, ProgressRun, ProgressView } from '@yss/protocol/board-progress'
import { activeManualWork, attemptFinished, isPrivatePlan, reviewedBySelf, type Work } from '@yss/protocol/acceptance-board'

// Single-row actions are independent of the outer selection. A batch
// removes only acknowledged items, including an explicitly retained scope.
export function remainingSelection(selected:string[], submitted:Iterable<string>, single=false) {
  if (single) return selected
  const done = new Set(submitted)
  return selected.filter(id=>!done.has(id))
}

export function linkedTasks(tasks: Work[], spec: string, version?: string, path?: string, viewer?:string) {
  const index = new Map<string, Work[]>()
  for (const task of tasks) {
    const scope = task.scope
    if (!scope || !version || scope.spec !== spec || scope.version !== version || (path && scope.path !== path) ||
        task.hidden || task.unsynced || (viewer && task.personal && task.owner!==viewer) ||
        (isPrivatePlan(task) && (!viewer || task.shared || task.originLink || task.deliveryHistory))) continue
    for (const id of new Set(scope.clauses)) {
      const list = index.get(id) ?? []
      list.push(task)
      index.set(id, list)
    }
  }
  return index
}

// Use the same scope for the Spec shortcut and task view. Explicit selections
// are handled separately so a reviewed item can still be verified on request.
export function verificationCandidates(view: ProgressView, work: Map<string, Work[]>, scope?: Set<string>) {
  const tracked = new Set(view.runs.map(r => r.clause))
  const saved = new Set(view.preparation?.awaitingReceiver?.map(item => item.clause))
  const prior = new Set(view.preparation?.clauses)
  const defaults = view.defaultClauses && new Set(view.defaultClauses)
  const held: string[] = [], fresh: string[] = []
  for (const {clause, action, priorOpen, reviewAvailable, reviewIssue, reviewedAt} of view.inspection ?? []) {
    if (reviewedAt || reviewAvailable) continue
    if ((scope && !scope.has(clause)) || tracked.has(clause) || (action !== 'create' && action !== 'resume')) continue
    const tasks = work.get(clause)
    if (tasks?.some(activeManualWork)) continue
    if (saved.has(clause)) held.push(clause)
    else if (!priorOpen && (!defaults || defaults.has(clause)) && !prior.has(clause) && (reviewIssue || !tasks?.some(reviewedBySelf))) fresh.push(clause)
  }
  // Without a receiver a scoped action can only append unsaved conditions.
  // Once a receiver is available, continue exactly the previously retained scope.
  const continuing = held.length > 0 && !(scope && view.receiver === null && fresh.length)
  return { ids: (continuing ? held : fresh).slice(0, 1000), continuing }
}

export const activeRun = (run: ProgressRun) => !['waiting','passed','blocked','failed','paused','stopped'].includes(run.phase)
export const pausableRun = (run: ProgressRun) => activeRun(run) || run.phase==='waiting'
export const exitingRun = (run: ProgressRun) => (run.phase==='paused' || run.phase==='stopped') &&
  (run.exiting ?? run.jobs.some(job => !attemptFinished(job.status)))

export function currentRuns(runs: ProgressRun[]) {
  const index = new Map<string, ProgressRun>()
  for (const run of runs) {
    const prior = index.get(run.clause)
    if (!prior || Date.parse(run.updated) >= Date.parse(prior.updated)) index.set(run.clause,run)
  }
  return index
}

export function canContinue(r: ProgressRun) {
  return !!r.config?.automatic && !r.needsDecision && !exitingRun(r) &&
    r.blocker!=='receipt' && r.blocker!=='access' &&
    (r.phase==='paused' || (r.phase==='blocked' && (r.blocker==='changed' || r.blocker==='interrupted')))
}

export function continuation(runs: ProgressRun[]) {
  const ready = runs.filter(r => !r.precheckHold && canContinue(r) && r.testUpdate!=='unknown')
  const focus = ready.find(r=>r.testUpdate==='candidate')
  return focus ? ready.filter(r=>r===focus || !!focus.testGroup && r.testGroup===focus.testGroup) : ready
}

export function editionControl(records:ProgressRun[]) {
  const runs = [...currentRuns(records).values()]
  const active = runs.filter(pausableRun)
  if (active.length) return {action:'pause' as const, runs:active.slice(0,1000)}
  if (runs.some(exitingRun)) return
  const candidates = continuation(runs)
  // The explicit current-Home action can never resume a development grant.
  const ready = candidates.some(r=>r.currentTarget)
    ? candidates.filter(r=>r.config?.verificationOnly) : candidates
  if (ready.length) return {action:'resume' as const, runs:ready.slice(0,1000)}
}

export function controlLabel(control: NonNullable<ReturnType<typeof editionControl>>, whole = true) {
  const {action, runs} = control
  const count = runs.length+' 条'
  if (action==='pause') return (whole ? '暂停本版 · ' : '暂停 ')+count
  if (runs[0].testUpdate==='candidate') return '补验 '+(runs.length===1 ? runs[0].clause : count)
  if (runs.some(r=>r.currentTarget)) return '按当前 Home 验收 '+count
  return (runs.every(r=>r.config?.verificationOnly) ? '继续验收 ' : '继续原委托 ')+count
}

// A pause token follows the assignment, not every heartbeat. Resumption
// always requires the precise snapshot token that was shown to the user.
export function controlRequest(action:'pause'|'resume'|'stop', rows:ProgressRun[]): Pick<ProgressRequest,'action'|'runs'|'tokens'|'currentTargets'|'testGroup'> | undefined {
  if (!rows.length || rows.length>1000 || rows.some(r => !r.token)) return
  const targets=action==='resume' ? rows.filter(r=>r.currentTarget) : []
  if (targets.length && rows.some(r=>!r.config?.verificationOnly)) return
  const testGroup=action==='resume' && rows.find(r=>r.testGroup)?.testGroup
  if (testGroup && (targets.length || rows.some(r=>r.testGroup!==testGroup))) return
  return {action, runs:rows.map(r=>r.id),
    ...(testGroup ? {testGroup} : {}),
    ...(targets.length ? {currentTargets:Object.fromEntries(targets.map(r=>[r.id,r.currentTarget!]))} : {}),
    tokens:Object.fromEntries(rows.map(r=>[r.id,(action==='pause' && r.pauseToken) || r.token!]))}
}
