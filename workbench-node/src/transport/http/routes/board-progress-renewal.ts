import { attemptFinished, type Work } from '../../../protocol/acceptance-board.js'
import type { ProgressRun } from '../../../protocol/board-progress.js'
import { seatChanged } from './board-progress-autonomy.js'
import { inspectionModel, receiptOf } from './board-progress-bots.js'
import { currentTarget, hash, projectRun, verificationScope, type Session, type State } from './board-progress-model.js'
import type { homeVersion } from './board-progress-home-tests.js'
import { reconcile } from './board-progress-recovery.js'

type Renewal = NonNullable<ProgressRun['renewal']>

// An explicit counterexample stays out of bulk actions until this run is
// deliberately rechecked. Free-form task notes never imply a verdict.
export function heldForRecheck(r: State, task?: Work) {
  return !!task && task.id===r.task && ['blocked','failed','paused'].includes(r.phase) &&
    task.log.some(l=>l.finding?.run===r.id && l.finding.version===r.version && l.finding.clause===r.clause &&
      l.finding.category==='counterexample' && l.at>=r.updated)
}

// Older verification-only runs recorded a complete Home snapshot on the
// review itself, before checkedInput existed. Never infer it from free text.
export function priorGap(r: State) {
  const last = r.evidence.at(-1)
  const job = r.jobs.at(-1)
  const projects = hash([...r.projects].sort())
  if (r.homeScope || r.checkedInput || r.pendingCheck || r.waitingFor || r.needsDecision ||
      !r.config?.automatic || !r.config.verificationOnly || r.step !== 'current' || r.phase !== 'blocked' ||
      (r.blocker && r.blocker !== 'evidence') || last?.stage !== 'Home 验收' || last.result !== 'unverified' ||
      last.detail !== r.reason || !last.versions?.length || last.combination !== hash([r.version, last.versions]) ||
      hash(last.versions.map(v => v.project).sort()) !== projects || job?.status !== 'completed' ||
      job.project !== r.config.jointProject || hash([...(job.homeProjects ?? [])].sort()) !== projects ||
      r.jobs.some(j => !j.job || !attemptFinished(j.status))) return
  return last.versions
}

export type HomeSnapshot = Pick<Awaited<ReturnType<typeof homeVersion>>, 'digest' | 'versions'>

// A preview authorizes nothing. The same comparison is repeated on explicit
// resume, including the original task revision and the exact current tree.
export function gapPreview(r: State, s: Session, task: Work, current: HomeSnapshot) {
  const before = priorGap(r)
  const target = before && currentTarget(r, s)
  if (!before || !target || task.id !== r.task || task.hidden || task.personal || task.stage === '已结束') return
  if (current.versions.length !== before.length || current.digest === r.evidence.at(-1)?.combination) return
  const prior = new Map(before.map(v => [v.project, v]))
  const projects = current.versions.filter(v => {
    const old = prior.get(v.project)
    return old && (old.head !== v.head || old.snapshot !== v.snapshot)
  }).map(v => v.project)
  if (!projects.length) return
  // A pre-upgrade receipt cannot prove that only the model changed.
  // Display the current selection when available, without implying continuity.
  let model: string | undefined
  try {
    const seat = s.binding.review
    const job = r.jobs.at(-1)
    if (!job || job.project !== seat.project || receiptOf(s, job).status !== 'completed') return
    const channel = s.ctx.botMatters.context(seat.conversation, true)
    const member = s.ctx.botMatters.capabilities.describe(channel, seat.bot)
    if (member.blocked || member.deliveryTag !== seat.tag) return
    model = member.model ?? undefined
  } catch { return }
  const group = hash([r.binding, s.binding, current.digest, before, model])
  return { currentTarget: hash([target, task.revision, current.digest, model]), gapUpdate: { group, projects, model } }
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

// Only project actions for idle, attached tasks. No preview grants permission.
export function reviewActions(r: State, run: ProgressRun, task: Work | undefined,
  home: Session | undefined, input: HomeSnapshot | undefined,
  comparisons: Map<string, ReturnType<typeof compareModel>>) {
  if (task) {
    run.taskRevision = task.revision
    if (heldForRecheck(r, task)) run.precheckHold = true
  }
  if (run.blocker === 'evidence' && !r.checkedInput) {
    delete run.currentTarget
    if (home && input && task) Object.assign(run, gapPreview(r, home, task, input))
  }
  if (run.blocker === 'access' && home && task) {
    run.renewal = modelRenewal(r, home, task, input?.digest, comparisons)
    if (run.renewal?.token && run.precheckHold) run.reason = '反例已保留，修复后请单独复验本条。'
    else if (run.renewal?.token) run.reason = '验收助手的模型已变更，核对后可接续原委托。'
    else if (run.renewal && r.blocker === 'evidence')
      return { ...projectRun(r), precheckHold: run.precheckHold, taskRevision: task.revision }
  }
  return run
}
