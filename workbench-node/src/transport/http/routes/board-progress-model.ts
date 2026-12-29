import { sha256, WorkbenchError } from '../../../protocol.js'
import type { ProgressRequest, ProgressConfig, ProgressJob, ProgressRun, ProgressScope } from '../../../protocol/board-progress.js'
import type { SpecReader } from '../../../protocol/spec-reader.js'
import { conflict, inaccessible, removedBoardClause } from '../../../contexts/team-forge/index.js'
import type { DeliveryRoutesContext } from '../context.js'
import type { Context, load } from './acceptance-board-source.js'

export type Services = Context & Pick<DeliveryRoutesContext, 'verifiers'>
// Per-response reads only. Execution, confirmation and recovery never receive this object.
export function previewFacts(ctx: Services, source: string) {
  let home: ReturnType<Services['specGovernance']['channelHomeBindings']> | undefined
  const pins = new Map<string,ReturnType<Services['botsAdmin']['checkout']>>()
  return {
    home: () => home ??= ctx.specGovernance.channelHomeBindings(source),
    checkout(id: string) {
      const pin = pins.get(id) ?? ctx.botsAdmin.checkout(id)
      pins.set(id,pin)
      return pin
    },
  }
}
export type PreviewFacts = ReturnType<typeof previewFacts>
export type Board = ReturnType<typeof load>
export type Target = ProgressConfig['targets'][number]
export type Seat = { channel: string; conversation: string; bot: string; tag: string; project: string }
export type Binding = {
  home?: { id: string; revision: string; members: { project: string; entry: string; role: string; writable: boolean }[]
    developer?: Seat; command: boolean; permission: string; accessRevision: string }
  inputs?: ProgressConfig['inputs']
  host?: Seat
  worktrees?: string[]
  locations?: Record<string, string>
  review: Seat
  joint: string
  checkouts: Record<string, string>
  targets: (Target & { host: Seat; tag: string; config: string })[]
}
export type WriteReceipt = { id: string; digest: string; at: string; evidence: string; head: string }
export type Candidate = {
  job: string
  digest: string
  key: string
  written?: WriteReceipt
  pending?: boolean
}
export type Dispatch = ProgressJob & { request: string; key: string; promptDigest: string; channel: string; homeProjects?: string[]; reviewClauses?:string[]; assistantStarted?:boolean }
export type TestCommand = ((input: { project:string; argv:string[]; root:string; signal:AbortSignal
  sandboxMode?:'required'|'off'; prepare?:'scripts'|'build'|'all'; verifyScope?:()=>Promise<void> }) => Promise<string>) &
  { structured?:()=>Promise<{answer?:string; prepared:boolean; schema?:Record<string,unknown>}|undefined> }
export type Step = 'current' | 'develop' | 'candidate' | 'write' | 'actual'
export type State = Omit<ProgressRun, 'jobs'> & {
  /** Present only for newly accepted, verification-only work. Never backfill from a retry. */
  firstCheck?: { size:number; at?:string; outcome?:'passed'|'failed'|'experience'|'incomplete'; extra:number }
  jobs: Dispatch[]
  owner?: { channel: string; bot: string }
  spec: string
  version: string
  binding: string
  step: Step
  cycle: number
  waitingFor?: string
  checks?: string[]
  failures?: string[]
  diagnosis?: string
  checkedInput?:string
  testHint?:string
  homeScope?:string
  counterexamples?:{project:string; path:string; name:string; index:number; assertion?:string; format?:'criterion'}[]
  homeProof?: import('./board-progress-home-run.js').Proof
  failureChecks?: Record<string, string[]>
  baseline?: string
  validated?: string
  pendingCheck?: { combination: string; at: string; receipt?: string; source?: 'direct' | 'batch' }
  candidates: Record<string, Candidate>
  // Keep the last proven write per repository even when only one side is repaired.
  previous: Record<string, Candidate>
}
export type Book = { temporary?: boolean; spec: string; version: string; config: ProgressConfig; binding: string; runs: State[] }
export const hash = (data: unknown) => sha256(JSON.stringify(data))
export const active = (run: ProgressRun) => !['passed', 'paused', 'blocked', 'failed', 'stopped'].includes(run.phase)
export function scopeRows(reader: SpecReader, scope: ProgressScope) {
  let items = reader.acs.filter((c) => !removedBoardClause(c))
  if (scope.kind === 'requirement') {
    if (!scope.requirement || scope.clauses || reader.frs.filter((f) => f.id === scope.requirement).length !== 1)
      conflict('请核对完整需求。')
    items = items.filter((c) => c.frRefs?.includes(scope.requirement!))
  } else if (scope.kind === 'selected') {
    if (!scope.clauses?.length || scope.clauses.some((id) => !items.some((c) => c.id === id)))
      conflict('勾选范围已变化，请核对有效条款。')
    items = items.filter((c) => scope.clauses!.includes(c.id))
    // A source requirement labels the selection. It can never enlarge it.
    const parent = scope.requirement
    if (parent && (reader.frs.filter(f => f.id === parent).length !== 1 || items.some(c => !c.frRefs?.includes(parent))))
      conflict('所选条款不属于此需求，请核对来源。')
  } else if (scope.clauses || scope.requirement) conflict('整版推进不能同时指定部分条款。')
  if (!items.length) conflict('该范围没有可推进的验收条款。')
  return [...new Map(items.map((c) => [c.id, c])).values()]
}

// Stable while this assignment is in flight. A heartbeat or receipt must not
// race a pause. A subsequent continuation always gets a different event.
export const pauseToken = (run:State) =>
  hash(['pause',run.id,run.binding,run.task,run.batch,run.issued,run.events?.at(-1)])

// A commit is a test input, not a new identity or a new write permission.
// Keep the original actor, worktrees, branches, Home membership and seats pinned.
export function verificationScope(s:Session, comparisonTag?:string) {
  const {binding,config}=s
  if (!binding.home?.command || !binding.locations || !config.automatic || !config.verificationOnly ||
      binding.home.developer || config.targets.length || binding.home.permission!=='fullAccess') return
  const review = comparisonTag ? { ...binding.review, tag: comparisonTag } : binding.review
  return hash([s.identity,s.spec,s.version,config,{...binding,checkouts:binding.locations,
    review,host:comparisonTag ? review : binding.host}])
}

// Old records do not carry that narrower scope. Never infer a grant from a
// digest mismatch. Offer a fresh, explicit, read-only action for exactly the
// same visible projects, reviewer, and channel, tied to the current preview.
export function currentTarget(r:State,s:Session) {
  if (r.homeScope || !verificationScope(s) || hash(r.config ?? null)!==hash(s.config) ||
      r.phase==='stopped' || r.phase==='passed' || r.needsDecision || r.step!=='current' ||
      hash([...r.projects].sort())!==hash(Object.keys(s.binding.checkouts).sort()) ||
      r.jobs.some(j=>j.channel!==s.binding.review.channel || j.bot!==s.binding.review.bot ||
        j.conversation!==s.binding.review.conversation || j.stage!=='Home 验收')) return
  return hash(['verify-current',hash(r),s.identity,s.spec,s.version,s.binding,verificationScope(s)])
}

export function attached(board: Board, run: State) {
  const task = board.tasks.find((t) => t.id === run.task)
  if (task?.scope?.spec !== run.spec || task.scope.version !== run.version || !task.scope.clauses.includes(run.clause))
    return
  return task.delivery?.find(
    (d) =>
      d.run === run.id &&
      d.version === run.version &&
      d.clause === run.clause &&
      (d.partial
        ? (!task.executor || task.executor === 'human' || (task.executor === d.bot && task.channel === d.channel)) &&
          !!d.projects?.length && d.projects.every((project) => run.projects.includes(project))
        : d.bot === task.executor && d.channel === task.channel)
  )
}

export function canInspectCurrent(r:State,s:Session,command:ProgressRequest) {
  if (command.action!=='resume') return false
  if (r.homeScope) return r.homeScope===verificationScope(s)
  const token=command.currentTargets?.[r.id]
  return !!token && token===currentTarget(r,s)
}

export function startFirstChecks(queue:State[],batch:string) {
  if (queue.every(r=>r.batch===batch && r.events?.length===1 && r.events[0].action==='start' &&
      r.config?.automatic && r.config.verificationOnly))
    for (const r of queue) r.firstCheck={size:queue.length,extra:0}
}

export function finishFirstCheck(run:State) {
  const first=run.firstCheck
  if (!first || first.at) return
  first.at=run.updated
  const last=run.evidence.at(-1)
  first.outcome=run.phase==='passed' && run.homeProof ? 'passed'
    : run.phase==='failed' && last?.result==='failed' && run.counterexamples?.length ? 'failed'
    : run.phase==='blocked' && last?.experience && last.receipt && !last.missing?.length ? 'experience' : 'incomplete'
}

export function recordControl(run:State, action:NonNullable<State['events']>[number]['action'], at:string, batch:string) {
  if (action==='resume' && run.firstCheck) {
    // An interrupted server may have left the first attempt in flight.
    if (!run.firstCheck.at) Object.assign(run.firstCheck,{at:run.updated,outcome:'incomplete'})
  }
  const events = run.events ??= []
  if (!events.length && run.issued && action!=='start')
    events.push({action:'start',at:run.issued,batch:run.batch ?? run.issued})
  events.push({at,action,batch})
}

export function projectRun(run: State): ProgressRun {
  const { id, clause, task, phase, reason, round, updated, projects, evidence } = run
  const jobs = run.jobs.map(({ project, bot, job, conversation, stage, status, channel, sharedFrom, structured, dispatch, intercepted }) => ({
    sharedFrom, structured, dispatch, intercepted,
    channel,
    project,
    bot,
    job,
    conversation,
    stage,
    status,
  }))
  // Older books have no classification. Only recover a change from a known
  // runner diagnostic, never from an arbitrary match in a reviewer's text.
  const legacyChange = run.config?.automatic && !run.needsDecision &&
    reason === '核验期间受测内容发生变化，已保留原检查记录。' &&
    !run.evidence.some(ev => ev.detail === reason)
  const interrupted=run.config?.automatic && !run.needsDecision && jobs.at(-1)?.status==='failed' &&
    reason==='原作业未完成，请查看执行回执并核实退出状态。'
  const blocker = phase === 'blocked' ? run.blocker ?? (legacyChange ? 'changed' : interrupted ? 'interrupted' :
    run.config?.automatic && !run.needsDecision && run.evidence.at(-1)?.detail === reason &&
    run.evidence.at(-1)?.result === 'unverified' ? 'evidence' : undefined) : undefined
  return { id, clause, task, phase, reason, round, updated, projects, evidence, jobs, blocker, needsDecision: run.needsDecision,
    testStarts:run.testStarts, followUp:run.followUp, config:run.config, batch:run.batch, issued:run.issued, token:hash(run), gap:run.gap ?? (blocker==='evidence' && /真实.{0,5}服务|服务.{0,5}实测|联调环境/.test(reason) ? 'service' : undefined), events:run.events,
    pauseToken:active(run) ? pauseToken(run) : undefined }
}
export type Session = {
  // An interactive command can cover multiple clauses. Neither this cache nor
  // the selected set survives a new command, restart, or revoked authorization.
  batch?: {
    selected:Set<string>; recheck?:string; dispatchMismatch?:boolean
    together?:(binding:string)=>string[]
    observations:Map<string,string>; sessions?:Map<string,Session>; followed?:Set<string>
    measured?:Map<string,{project:string; argv:string[]}>
  }
  ctx: Services
  identity: string
  allowed: Set<string>
  config: ProgressConfig
  binding: Binding
  spec: string
  version: string
  source: string
  access: (pid: string | undefined, mode: 'read' | 'write') => Promise<void>
}
export interface Execution extends Session {
  run: State
  signal: AbortSignal
  check: () => Promise<void>
  save: () => void
  reader: () => SpecReader
}

export function validateRuns(runs: State[], command: ProgressRequest, allowed: Set<string>) {
  const ids = new Set(command.runs)
  const selected = runs.filter((r) => ids.has(r.id))
  if (selected.length !== ids.size || selected.some((r) => !r.projects.every((p) => allowed.has(p)))) inaccessible()
  if (selected.some((r) => command.tokens?.[r.id] !== hash(r) &&
      (command.action!=='pause' || command.tokens?.[r.id]!==pauseToken(r)))) conflict('执行状态已变化，请核对最新进度后再操作。')
  if (command.action==='resume' && selected.some(r=>r.phase==='stopped')) conflict('此委托已撤销，不能继续。')
  if (command.currentTargets && selected.some(r=>!r.config?.automatic || !r.config.verificationOnly))
    conflict('按当前 Home 验收只适用于原仅验收委托。')
  return selected
}

export const progressMessage = (err: unknown) =>
  err instanceof WorkbenchError ? err.message.slice(0, 400) : '无法核实本次执行。请检查原任务和工程设置。'
