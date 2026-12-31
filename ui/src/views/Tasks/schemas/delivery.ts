import type { Inspection, TrialSelection, ProgressRequest, ProgressConfig, ProgressPhase, ProgressRun, ProgressScope, ProgressView } from '@yss/protocol/board-progress'
import type { Work } from '@/services/acceptance-board'
import { activeManualWork } from '@yss/protocol/acceptance-board'
import { readyPreview } from './evidence-preview'
import {activeRun as isActive, canContinue, currentRuns as latestRuns, exitingRun as exiting} from '@/features/acceptance-board'
export {isActive,latestRuns,exiting}
import { removed, type progress } from './board'

export const outcomes = ['已通过', '未通过', '未验证', '受阻', '待核实归属', '本期移出']
export const phaseNames: Record<ProgressPhase, string> = {
  waiting: '等待验收环境', queued: '待派发', checking: '现状核验', developing: '研发中', validating: '联调验证',
  writing: '自动写回', retesting: '写回复验', repairing: '返修中', passed: '验收通过',
  blocked: '受阻', failed: '未通过', paused: '已暂停', stopped: '已撤销',
}
export const phaseName = (run:ProgressRun) => run.phase==='waiting' && run.config?.automatic
  ? '等待频道空闲' : phaseNames[run.phase]
export const needsDecision = (r: ProgressRun) => !!r.needsDecision && !r.precheckHold && (r.phase === 'blocked' || r.phase === 'failed')
export const canAdvance = (r?: ProgressRun) => !r || (!exiting(r) && ['failed','blocked'].includes(r.phase))
export const canResume = (r: ProgressRun) => r.config?.automatic ? canContinue(r) :
  !exiting(r) && r.blocker!=='receipt' && r.blocker!=='access' && (r.phase === 'paused' || canAdvance(r))
// Merge only an identical, known blocker. Failed checks still require individual review.
export function blockerGroups<T>(rows:T[], key:(row:T)=>string | undefined) {
  const groups = new Map<string, T[]>()
  const result: T[][] = []
  for (const row of rows) {
    const id = key(row)
    const existing = id && groups.get(id)
    if (existing) existing.push(row)
    else {
      const group = [row]
      if (id) groups.set(id, group)
      result.push(group)
    }
  }
  return result
}
// Run collections always belong to one ledger (Spec + revision).
export const runGroups = (runs:ProgressRun[]) => blockerGroups(runs, r => r.renewal?.group ??
  (r.phase === 'blocked' && r.config && r.reason?.trim() ? JSON.stringify([r.reason.trim(), r.config, r.projects]) : undefined))
export function recordLabel(rows:ReturnType<typeof outcomeRows>) {
  if (!rows.length || rows.some(row => !row.run)) return ''
  if (rows.some(row => row.run && needsDecision(row.run))) return '处理异常'
  if (rows.every(row => row.run && row.run.testUpdate!=='unknown' && canResume(row.run))) return '恢复推进'
  return '查看记录'
}
export function projectName(view: ProgressView, id: string) {
  return view.options.find(p => p.project === id)?.name || id
}
export function memberName(view: ProgressView, id: string) {
  for (const project of view.options) {
    for (const channel of project.channels) {
      const member = channel.members.find(m => m.id === id)
      if (member) return member.name
    }
  }
  return id
}
export type ClauseRow = ReturnType<typeof progress>[number]
export function inScope(row: ClauseRow, scope: ProgressScope) {
  if (scope.kind === 'requirement') return !!scope.requirement && row.c.frRefs?.includes(scope.requirement)
  if (scope.kind === 'selected') return scope.clauses?.includes(row.c.id)
  return true
}

export function resultRow(row: ClauseRow, run?: ProgressRun, fact?: Inspection) {
  const { c } = row
  const work = row.work.filter(w => !w.deliveryHistory)
  const observed = run?.evidence.findLast(item => !!item.receipt && !item.trial && item.result!=='unverified' &&
    item.stage !== '自动写回' && item.stage !== '独立验收')
  // A finished assignment, a candidate receipt or a single observation is never full coverage.
  const experience = row.valid && !run ? fact?.experience : undefined
  const trial = row.valid && !run && fact?.recheck ? fact.trial : undefined
  const reviewed = row.valid && !run && !experience && fact?.action === 'done' && !!fact.reviewedAt
  const experienceLabel = experience?.recorded ? '已记反馈' : '待体验'
  const outcome = !row.valid ? row.status : experience ? experienceLabel : run?.phase === 'passed' || reviewed ? '已通过'
    : trial === 'ready' ? '待体验'
    : run?.phase === 'failed' || observed?.result === 'failed' || (!run && fact?.recheck === 'failed') || trial==='failed' || trial==='reported' ? '未通过'
      : run?.phase === 'blocked' || (!run && work.some(w => w.blocked)) ? '受阻' : '未验证'
  const manual = work.find(activeManualWork)
  const measured = row.valid && !run && readyPreview(manual, fact)
  const history = work.find(w => w.stage !== '已结束') || work[0]
  const step = run ? phaseName(run) : !row.valid ? removed(c) ? '本期不执行' : '请核对条款'
    : experience ? experienceLabel
    : reviewed ? '工程实测已采信' : manual ? manual.stage !== '进行中' ? manual.stage : measured ? '实测待核对' : '本人处理中' : !history ? '待核查' : history.stage === '已结束' ? '工作已结束'
      : history.stage === '待开始' ? '待开始' : history.stage
  const reason = experience ? fact?.reason ?? step : reviewed ? '已核对本版工程实测，签收状态不变。' : run ? run.reason : (!row.valid ? c.summary : history?.blocked || history?.next) || ''
  const recheck = row.valid && !run && !reviewed && !experience ? fact?.recheck : undefined
  const reviewAvailable = !!(row.valid && !run && !reviewed && !experience && fact?.reviewAvailable)
  return { ...row, run, outcome, step, reason, reviewed, experience, recheck, trial, reviewAvailable, measured }
}
export function outcomeRows(rows: ClauseRow[], runs: ProgressRun[] = [], inspection?: ProgressView['inspection']) {
  const byClause = latestRuns(runs)
  const reviews = new Map(inspection?.map(i => [i.clause, i]))
  return rows.map(row => resultRow(row, byClause.get(row.c.id), reviews.get(row.c.id)))
}
export function linkedWork(run: ProgressRun, tasks: Work[]) {
  return tasks.find(w => w.id === run.task && !w.hidden && !w.unsynced)
}
export type ProgressOperation = Omit<ProgressRequest,'identity'|'version'|'spec'|'action'|'measurement'|'trial'> & {
  action: Exclude<ProgressRequest['action'], 'measure'|'trial'>
}
export type ProgressPanel = {
  expanded?: Record<string, boolean>
  scope: ProgressScope
  mode: 'scope' | 'setup' | 'runs' | 'resume' | 'prepare' | 'stop' | 'renew' | 'gap' | 'finding'
  currentTargets?: Record<string,string>
  taskRevision?: number
  initial?: string[]
  verificationOnly?: boolean
  revision?: string
  tokens?: Record<string,string>
  origin?: {spec:string;version:string}
  draft?: ProgressConfig
  runs?: string[]
  outside?: string[]
}
export const fullScope: ProgressScope = { kind: 'all' }
export const selectedScope = (ids: string[], requirement?: string): ProgressScope => ({ kind:'selected', clauses:[...new Set(ids)], requirement })
export const requirementScope = (id: string): ProgressScope => ({ kind:'requirement', requirement:id })
// A saved receipt can outlive the version the progress endpoint accepts.
export function currentReceipt(task: Work, version: string, reader?: {specId:string; version?:string}) {
  return !!task.scope && !task.hidden && !task.unsynced && !task.blocked && !task.comparison &&
    task.scope.version === version && (reader?.specId !== task.scope.spec || reader.version === version)
}

// An empty intersection deliberately opens an unchecked preview.
export function takeover(ids:string[], selected:string[]): ProgressIntent {
  const unique = [...new Set(ids)]
  const chosen = selected.length ? unique.filter(id => selected.includes(id)) : unique
  return chosen.length ? {action:'auto', scope:selectedScope(chosen), verificationOnly:true} : {action:'inspect', scope:selectedScope(unique), initial:[]}
}

export type ProgressIntent =
  | { action:'scenarios'; requirement:string; checks:TrialSelection[] }
  | { action:'finishReview'; task:string; revision:number }
  | { action:'checkResults'; clauses:string[] }
  | { action:'recheck'; clauses:string[]; requirement?:string }
  | { action:'channel' }
  | { action:'self'; clauses:string[]; requirement?:string; resume?:string; single?:boolean }
  | { action:'retain'; scope:ProgressScope; single?:boolean }
  | { action:'auto'; scope:ProgressScope; verificationOnly?:boolean; single?:boolean }
  | { action: 'inspect' | 'configure' | 'prepare'; scope: ProgressScope; initial?: string[]; outside?: string[] }
  | { action:'otherPreparation'; spec:string; version:string }
  | { action: 'original'; task: string; run:string; group?:string[] }
  | { action: 'finding'; runs:string[]; promote?:{ token:string; revision:number; observation:string } }
  | { action: 'history' | 'pause' | 'stop' | 'resume' | 'renew' | 'gap'; runs: string[] }
