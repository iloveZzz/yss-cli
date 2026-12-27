import { conflict } from '../../../contexts/team-forge/index.js'
import { attemptFinished } from '../../../protocol/acceptance-board.js'
import { hash, type Services, type Session, type State } from './board-progress-model.js'
import { receiptOf } from './board-progress-bots.js'

// Never resubmit an unacknowledged request on a refresh. Only recover receipts
// that match the original channel, request, actor, workspace and exact prompt.
export function reconcile(ctx: Services, run: State) {
  for (const item of run.jobs) {
    if (attemptFinished(item.status)) continue
    const r = ctx.bots.receipt(item.conversation, item.request)
    if (r.state === 'accepted' && r.job?.id) {
      if (item.job && item.job !== r.job.id) conflict('原回执与作业不一致，请核实。')
      item.job = String(r.job.id)
      item.status = receiptOf({ ctx }, item).status
    } else if (item.job || !('unreserved' in r) || !r.unreserved) {
      conflict('原频道仍在核对接收情况，请稍后继续。')
    }
  }
}

export function prepareResume(run: State, s: Session, carry: boolean, combination: string, reauthorized: boolean) {
  // Keep any request whose original result may become available after answering a
  // question. Only a known, terminal failure may open another dispatch cycle.
  const current = run.jobs.filter((j) => j.key === hash([run.id, run.cycle, run.step, run.round, j.project, j.stage]))
  const settled = current.every((j) => !!j.job && attemptFinished(j.status))
  reconcile(s.ctx, run)
  if (run.jobs.some((j) => j.job && !attemptFinished(j.status)))
    conflict('原作业尚未确认退出，未派发新工作。请在原执行记录核实后继续。')
  const changed = run.binding !== hash(s.binding)
  if (changed || carry || run.phase === 'failed') {
    if (run.step === 'write' ||
      (run.step === 'actual' && run.phase !== 'failed' && run.phase !== 'passed'))
      conflict('原核验或写回待核实，请先按原授权范围接续。')
    if (changed) run.previous = {}
    resetForCheck(run)
    return
  }
  // Only an explicit resume gets here. Automatic recovery retains the digest
  // barrier, and a changed baseline requires confirmation before a fresh check.
  if (run.waitingFor && !run.pendingCheck) {
    if (!reauthorized && run.step === 'current' && run.waitingFor !== combination)
      conflict('等待期间受测内容已变更，请核对新版本并重新授权验收。')
    if (reauthorized || run.step === 'current') delete run.waitingFor
  }
  const rejected = current.some((j) => j.job && j.status !== 'completed')
  if (run.pendingCheck?.receipt && (rejected || (settled && run.phase === 'blocked'))) {
    run.cycle++
    delete run.pendingCheck
  } else if (
    run.step === 'develop' &&
    (rejected || (settled && run.phase === 'blocked' && current.some((j) => !run.candidates[j.project])))
  ) {
    run.cycle++
  }
}

export function resetForCheck(run: State) {
  run.cycle++
  delete run.blocker
  delete run.followUp
  delete run.gap
  run.step = 'current'
  run.candidates = {}
  delete run.pendingCheck
  delete run.validated
  delete run.failures
  delete run.baseline
  delete run.waitingFor
}
