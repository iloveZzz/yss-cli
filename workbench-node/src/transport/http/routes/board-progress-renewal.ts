import { attemptFinished, type Work } from '../../../protocol/acceptance-board.js'
import type { ProgressRun } from '../../../protocol/board-progress.js'
import type { SpecReader } from '../../../protocol/spec-reader.js'
import { attestHome } from './board-progress-home-run.js'
import { seatChanged } from './board-progress-autonomy.js'
import { inspectionSummary, localInspection } from './board-progress-bots.js'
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

export type HomeSnapshot = Pick<Awaited<ReturnType<typeof homeVersion>>, 'digest' | 'versions' | 'testHint'>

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
    if (!job || job.project !== seat.project || inspectionSummary(s.ctx,job)?.status !== 'completed') return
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

// The current Home and the historical model comparison must refer to the
// same checked job. A view of its metadata grants no access to the old trial.
function reviewSource(r:State,s:Session,task:Work) {
  const scope=verificationScope(s)
  if (!scope || !r.config || !r.homeScope || r.task!==task.id || task.hidden || task.personal || task.stage==='已结束' ||
      r.phase !== 'blocked' || r.step !== 'current' || r.pendingCheck || r.waitingFor ||
      !(r.blocker === 'access' && r.needsDecision && r.reason===seatChanged ||
         r.blocker === 'evidence' && !r.needsDecision) ||
      hash(r.config) !== hash(s.config) ||
      hash([...r.projects].sort()) !== hash(Object.keys(s.binding.checkouts).sort())) return
  const seat = s.binding.review
  const job = r.jobs.at(-1)
  if (!job || job.channel !== seat.channel || job.bot !== seat.bot || job.conversation !== seat.conversation ||
      job.project !== seat.project || job.stage !== 'Home 验收') return
  try {
    const source=inspectionSummary(s.ctx,job)
    return source && {...source,scope}
  } catch { return }
}

function jobsSettled(r:State, s:Session) {
  if (r.jobs.every(j=>attemptFinished(j.status))) return true
  const copy=structuredClone(r)
  reconcile(s.ctx,copy)
  return copy.jobs.every(j=>!j.job || attemptFinished(j.status))
}

// A historical trial can only use the narrower original model comparison.
export function modelRenewal(r:State,s:Session,task:Work) {
  const previous=reviewSource(r,s,task)?.model
  return previous && modelChange(r,s,task,previous)
}

// Compare the model from the original read-only receipt with the current
// selection. A changed channel, project, branch, permission or service is
// never interchangeable, even when the visible names happen to be equal.
function modelChange(r: State, s: Session, task: Work, previous:{provider:string;id:string}, input?: string,
  comparisons?: Map<string, ReturnType<typeof compareModel>>): Renewal | undefined {
  const seat=s.binding.review
  try {
    const key = hash([seat, previous])
    const match = comparisons?.get(key) ?? compareModel(s, previous)
    if (match) comparisons?.set(key, match)
    if (!match || match.tag !== seat.tag || r.homeScope !== verificationScope(s, match.previousTag)) return
    const group = hash(['review-model', r.homeScope, s.binding])
    const change: Renewal = { group, previous: previous.provider + '/' + previous.id,
      current: match.current.provider + '/' + match.current.id }
    // A different model alone supplies no new test evidence.
    if (r.blocker==='evidence' && (!input || !r.checkedInput || input===r.checkedInput)) return change
    if (!jobsSettled(r,s)) return
    return { ...change, token: hash([group, hash(r), task.revision, r.blocker==='evidence' ? input : null]) }
  } catch {
    // Missing or untraceable historical receipts cannot authorize a retry.
    return
  }
}

// A service settings change invalidates the grant, not the original job.
// Keep this path separate from current pass validation and automatic dispatch.
export function archivedInspection(r:State, s:Session, digest:string, receipt:string) {
  return r.checkedInput===digest && r.evidence.some(ev=>ev.trial && ev.receipt===receipt && ev.combination===digest) &&
    originalInspection(r,s)
}

// Historical display only. The observation endpoint additionally requires
// the same input. An archived job can never authorize a new one.
function originalInspection(r:State,s:Session) {
  if (!r.homeScope || !verificationScope(s) || !r.config || hash(r.config)!==hash(s.config) ||
      r.projects.length!==1 || r.projects[0]!==s.source || !r.checkedInput ||
      r.needsDecision ||
      !(r.phase==='passed' || r.phase==='blocked' && r.blocker==='evidence')) return false
  // A directory-only miss has no prior dispatch to authorize or resume.
  if (!r.jobs.length) {
    const [gap]=r.evidence
    return r.phase==='blocked' && r.evidence.length===1 && gap.stage==='检查测试目录' &&
      gap.combination===r.checkedInput && gap.result==='unverified' && !gap.receipt && !gap.trial
  }
  if (r.jobs.at(-1)?.status!=='completed') return false
  try {
    // Completed inspections can accumulate on the original task. Recheck
    // every round against the same seat and checkout, never count them as
    // current permission to run. Earlier trials are not the latest receipt.
    if (r.jobs.length>1 && r.jobs.every(j=>j.status==='completed')) {
      const latest=r.evidence.at(-1)
      return latest?.stage==='Home 验收' && latest.combination===r.checkedInput &&
        r.jobs.every(j=>localInspection(s,j)?.status==='completed')
    }
    // A confirmed cancellation before a completed, receipt-free gap is
    // history, not a new decision. Never extend this to pass or trial access.
    if (r.jobs.length>1 && (r.phase!=='blocked' || r.evidence.length!==1 ||
        r.evidence[0].stage!=='Home 验收' || r.evidence[0].result!=='unverified' ||
        r.evidence[0].combination!==r.checkedInput || r.evidence[0].receipt ||
        r.jobs.slice(0,-1).some(j=>j.status!=='canceled' || localInspection(s,j)?.status!=='canceled'))) return false
    return localInspection(s,r.jobs.at(-1)!)?.status==='completed'
  } catch { return false }
}

// A new confirmation of the current configuration is limited to interrupted,
// unmeasured work. A queued item can share the original batch's checkout pin,
// never another item's evidence, authority or outcome.
export function setupRenewal(r:State,s:Session,task:Work,digest:string,runs:State[]):Renewal|undefined {
  if (!r.homeScope || !verificationScope(s) || !r.config || hash(r.config)!==hash(s.config) ||
      r.binding===hash(s.binding) || r.task!==task.id || task.hidden || task.personal || task.stage==='已结束' ||
      r.projects.length!==1 || r.projects[0]!==s.source || r.step!=='current' || r.phase!=='blocked' ||
      !r.needsDecision || r.blocker!=='access' || r.reason!==seatChanged || r.pendingCheck || r.waitingFor ||
      r.evidence.length || r.jobs.length>1 || !r.batch || r.round) return
  const origin=r.jobs.length ? r : runs.find(other=>other.batch===r.batch && other.binding===r.binding &&
    other.homeScope===r.homeScope && other.checkedInput===digest && other.jobs.length===1 && other.jobs[0].status==='completed')
  if (!origin || origin.checkedInput!==digest) return
  try {
    const prior=localInspection(s,origin.jobs[0])
    if (!prior || (origin===r ? prior.status!=='canceled' : prior.status!=='completed')) return
    const group=hash(['review-setup',r.batch,r.homeScope,s.binding,digest])
    return {group,previous:'原配置无法核实',current:prior.service,branch:prior.branch,
      token:hash([group,hash(r),task.revision,origin.jobs[0].job])}
  } catch { return }
}

// A multi-project inspection may outlive the original service settings. Offer
// a fresh, explicit read-only check, never a transfer of the previous grant.
function homeRenewal(r:State,s:Session,task:Work,digest:string,source:NonNullable<ReturnType<typeof reviewSource>>):Renewal|undefined {
  const {scope,status}=source
  if (r.homeScope===scope || r.projects.length<2 || r.binding===hash(s.binding) || task.shared ||
      !attemptFinished(status) || r.blocker==='evidence' && (!r.checkedInput || digest===r.checkedInput)) return
  const seat=s.binding.review
  const projects=hash([...r.projects].sort())
  if (r.jobs.some(j=>!j.job || j.stage!=='Home 验收' || j.project!==seat.project || j.channel!==seat.channel ||
        j.conversation!==seat.conversation || j.bot!==seat.bot || projects!==hash([...(j.homeProjects ?? [])].sort()))) return
  try {
    if (!jobsSettled(r,s)) return
    const member=s.ctx.botMatters.capabilities.describe(s.ctx.botMatters.context(seat.conversation,true),seat.bot)
    if (member.blocked || !member.service || member.deliveryTag!==seat.tag) return
    const current=member.service
    const group=hash(['current-home',r.homeScope,scope,s.binding,digest,current])
    return {group,previous:'原委托已失效',current,currentHome:true,token:hash([group,hash(r),task.revision])}
  } catch { return }
}

// Preview and submission must agree on both eligibility and grouping.
export function renewal(r:State,s:Session,task:Work,digest:string|undefined,runs:State[],
  comparisons?:Map<string,ReturnType<typeof compareModel>>) {
  const source=reviewSource(r,s,task)
  const model=source?.model && modelChange(r,s,task,source.model,digest,comparisons)
  if (model || !digest) return model
  if (r.projects.length===1) return setupRenewal(r,s,task,digest,runs)
  return source && homeRenewal(r,s,task,digest,source)
}

// Only a changed test for this clause can join the suggested recheck.
// Its snapshot must still match on submit. This never authorizes a run.
export function testGroup(r:State, home:Session, input:HomeSnapshot) {
  if (!r.homeScope || r.homeScope!==verificationScope(home) || home.binding.home?.members.length!==1 ||
      !r.checkedInput || input.digest===r.checkedInput || r.needsDecision || r.pendingCheck ||
      !(r.blocker==='evidence' || r.phase==='passed')) return
  const hint=input.testHint(r.clause)
  return hint && r.testHint!==undefined && hint!==r.testHint ? hash([r.binding,home.binding,input.digest]) : null
}

// Only project actions for idle, attached tasks. No preview grants permission.
export function reviewActions(r: State, run: ProgressRun, task: Work | undefined,
  home: Session | undefined, input: HomeSnapshot | undefined,
  comparisons: Map<string, ReturnType<typeof compareModel>>, runs:State[], view:SpecReader) {
  if (task) {
    run.taskRevision = task.revision
    if (heldForRecheck(r, task)) run.precheckHold = true
    if (!run.precheckHold && run.blocker==='evidence' && run.evidence.at(-1)?.experience &&
        task.log.some(l=>l.at>=r.updated && l.finding?.run===r.id && l.finding.version===r.version &&
          l.finding.clause===r.clause && l.finding.category==='observation')) {
      run.experienceRecorded=true
      run.reason='本轮反馈已记录，保留原证据，尚未签收。'
    }
  }
  const group=task && home && input && testGroup(r,home,input)
  if (group!==undefined) {
    run.testUpdate=group ? 'candidate' : 'unknown'
    if (group) run.testGroup=group
    if (run.blocker==='changed') run.reason=run.testUpdate==='candidate'
      ? '检测到与本条编号匹配的测试变更，可在原任务补验。'
      : '受测内容有更新，暂未定位到本条的新依据。原记录已保留，可单独核对。'
  }
  if (run.blocker === 'evidence' && !r.checkedInput) {
    delete run.currentTarget
    if (home && input && task) Object.assign(run, gapPreview(r, home, task, input))
  }
  if (run.blocker === 'access' && home && task) {
    if (input && !task.hidden && originalInspection(r,home)) {
      if (r.blocker==='evidence') {
        if (input.digest===r.checkedInput) return { ...projectRun(r), precheckHold: run.precheckHold, taskRevision: task.revision }
        // No usable receipt and no new trace to approve. Keep the old gap
        // visible without converting an expired grant into a resume action.
        if (!run.precheckHold && !input.testHint(r.clause) && !r.evidence.some(e=>e.receipt)) {
          run.needsDecision=false
          run.testUpdate='unknown'
          run.reason='上次未取得实测依据。原委托的配置已变化，未自动重新派发。'
          return run
        }
      } else {
        try {
          if (r.validated && r.validated===r.checkedInput && task.delivery?.some(d=>d.run===r.id && d.status==='passed') &&
              attestHome(home,r,r.validated,view)) {
            run.priorPass=true
            run.needsDecision=false
            run.reason='原验收通过，回执已核实。当前配置或受测版本有变化，不计入本版通过。'
          }
        } catch { /* Missing originals cannot imply a verified result. */ }
        return run
      }
    }
    run.renewal = renewal(r,home,task,input?.digest,runs,comparisons)
    if (run.renewal?.token && run.precheckHold) run.reason = '反例已保留，修复后请单独复验本条。'
    else if (run.renewal?.currentHome) run.reason = '原委托已失效。可核对当前工程范围，重新发起只读验收。'
    else if (run.renewal?.branch) run.reason = '原验收配置无法核实。核对当前配置后仅接续未完成项。'
    else if (run.renewal?.token) run.reason = '验收助手的模型已变更，核对后可接续原委托。'
    else if (run.renewal && r.blocker === 'evidence')
      return { ...projectRun(r), precheckHold: run.precheckHold, taskRevision: task.revision }
  }
  return run
}
