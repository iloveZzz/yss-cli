import type { ProgressRequest, ProgressRun } from '@yss/protocol/board-progress'
import { attemptFinished } from '@/services/acceptance-board'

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
  return runs.filter(r => !r.precheckHold && canContinue(r))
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
  if (runs.some(r=>r.currentTarget)) return '按当前 Home 验收 '+count
  return (runs.every(r=>r.config?.verificationOnly) ? '继续验收 ' : '继续原委托 ')+count
}

// A pause token follows the assignment, not every heartbeat. Resumption
// always requires the precise snapshot token that was shown to the user.
export function controlRequest(action:'pause'|'resume'|'stop', rows:ProgressRun[]): Pick<ProgressRequest,'action'|'runs'|'tokens'|'currentTargets'> | undefined {
  if (!rows.length || rows.length>1000 || rows.some(r => !r.token)) return
  const targets=action==='resume' ? rows.filter(r=>r.currentTarget) : []
  if (targets.length && rows.some(r=>!r.config?.verificationOnly)) return
  return {action, runs:rows.map(r=>r.id),
    ...(targets.length ? {currentTargets:Object.fromEntries(targets.map(r=>[r.id,r.currentTarget!]))} : {}),
    tokens:Object.fromEntries(rows.map(r=>[r.id,(action==='pause' && r.pauseToken) || r.token!]))}
}
