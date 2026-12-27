import { attemptFinished, type Work } from '../../../protocol/acceptance-board.js'
import type { ProgressRun } from '../../../protocol/board-progress.js'
import { seatChanged } from './board-progress-autonomy.js'
import { inspectionModel } from './board-progress-bots.js'
import { hash, verificationScope, type Session, type State } from './board-progress-model.js'
import { reconcile } from './board-progress-recovery.js'

type Renewal = NonNullable<ProgressRun['renewal']>

// An explicit counterexample stays out of bulk actions until this run is
// deliberately rechecked. Free-form task notes never imply a verdict.
export function heldForRecheck(r: State, task?: Work) {
  return !!task && task.id===r.task && ['blocked','failed','paused'].includes(r.phase) &&
    task.log.some(l=>l.finding?.run===r.id && l.finding.version===r.version && l.finding.clause===r.clause &&
      l.finding.category==='counterexample' && l.at>=r.updated)
}

function compareModel(s: Session, previous: { provider: string; id: string }) {
  const seat = s.binding.review
  const channel = s.ctx.botMatters.context(seat.conversation, true)
  return s.ctx.botMatters.capabilities.compareDeliveryModel(channel, seat.bot, previous)
}

// Compare the model from the original read-only receipt with the current
// selection. A changed channel, project, branch, permission or service is
// never interchangeable, even when the visible names happen to be equal.
export function modelRenewal(r: State, s: Session, task: Work, input?: string,
  comparisons?: Map<string, ReturnType<typeof compareModel>>): Renewal | undefined {
  if (!r.config || !r.homeScope || r.task!==task.id || task.hidden || task.personal || task.stage==='已结束' ||
      r.phase !== 'blocked' || r.step !== 'current' || r.pendingCheck || r.waitingFor ||
      !(r.blocker === 'access' && r.needsDecision && r.reason===seatChanged ||
         r.blocker === 'evidence' && !r.needsDecision) ||
      hash(r.config) !== hash(s.config) || !verificationScope(s) ||
      hash([...r.projects].sort()) !== hash(Object.keys(s.binding.checkouts).sort())) return
  const seat = s.binding.review
  const job = r.jobs.at(-1)
  if (!job || job.channel !== seat.channel || job.bot !== seat.bot || job.conversation !== seat.conversation ||
      job.project !== seat.project || job.stage !== 'Home 验收') return
  try {
    const previous = inspectionModel(s.ctx, job)
    if (!previous) return
    const key = hash([seat, previous])
    const match = comparisons?.get(key) ?? compareModel(s, previous)
    if (match) comparisons?.set(key, match)
    if (!match || match.tag !== seat.tag || r.homeScope !== verificationScope(s, match.previousTag)) return
    const group = hash(['review-model', r.homeScope, s.binding])
    const change: Renewal = { group, previous: previous.provider + '/' + previous.id,
      current: match.current.provider + '/' + match.current.id }
    // A different model alone supplies no new test evidence.
    if (r.blocker==='evidence' && (!input || !r.checkedInput || input===r.checkedInput)) return change
    const copy = structuredClone(r)
    reconcile(s.ctx, copy)
    if (copy.jobs.some(j => j.job && !attemptFinished(j.status))) return
    return { ...change, token: hash([group, hash(r), task.revision, r.blocker==='evidence' ? input : null]) }
  } catch {
    // Missing or untraceable historical receipts cannot authorize a retry.
    return
  }
}
