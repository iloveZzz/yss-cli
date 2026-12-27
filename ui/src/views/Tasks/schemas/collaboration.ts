import type { ProgressConfig, ProgressJob, ProgressOption, ProgressView } from '@yss/protocol/board-progress'
import type { BoardSnapshot } from '@/services/acceptance-board'

export type TestInput = NonNullable<ProgressConfig['inputs']>[number]
export function actualChannel(board: BoardSnapshot, view: ProgressView, job: ProgressJob) {
  const existing = board.channels.find(c => job.channel ? c.id === job.channel : c.conversation === job.conversation)
  return existing?.name || view.options.find(p => p.project===job.project)?.channels.find(c=>c.id===job.channel)?.name ||
    (job.channel ? '原频道 ' + job.channel.slice(0,8) : '原频道待核对')
}
export function assignedChannels(view:ProgressView, clauses:string[]) {
  return [...new Set(view.inspection?.flatMap(row=>row.channel && clauses.includes(row.clause) ? [row.channel] : []))]
}
export function assignedPlan(view:ProgressView, assigned:string[], fallback?:ProgressConfig) {
  if (assigned.length!==1 || assigned[0]===fallback?.reviewChannel) return fallback
  const candidates = view.options.flatMap(p=>verifiedChannels(p).filter(c=>c.id===assigned[0]).map(c=>({p,c})))
  const current = candidates.find(({p})=>p.project===fallback?.jointProject) ?? (candidates.length===1 && candidates[0])
  if (!current) return
  const {p,c} = current
  const available = c.members.filter(m=>m.id!==c.coordinator)
  const testers = available.filter(m=>m.tester)
  const methods = p.verifiers.filter(v=>v.reportsAcceptance)
  return {
    targets:[], jointProject:p.project, reviewChannel:c.id,
    reviewer:testers.length===1 ? testers[0].id : available.length===1 ? available[0].id : '',
    jointVerifier:p.project===fallback?.jointProject ? fallback.jointVerifier : methods.length===1 ? methods[0].id : '',
  }
}
// The legacy Home picker lists writable associations only. A current projection
// includes all effective bindings, including read-only specification sources.
export function homeProjects(view:ProgressView, source?:string) {
  const members = view.members ?? (view.home ?
    [...new Set([...(source ? [source] : []), ...view.home.bound])].map(project => ({project,entry:'',role:'',readOnly:undefined})) : [])
  return members.map(m => ({...m,name:view.options.find(p => p.project === m.project)?.name || m.entry || m.project}))
}
export function verifiedChannels(p:ProgressOption) {
  return p.channels.filter(c => c.ready && c.members.some(m => m.id!==c.coordinator))
}
export function reviewProject(options:ProgressOption[]) {
  const candidates = options.filter(p=>p.testable)
  if (candidates.length===1) return candidates[0].project
  const ready = candidates.filter(p=>verifiedChannels(p).length)
  if (ready.length===1) return ready[0].project
  const related = options.filter(p=>p.related)
  return !candidates.length && related.length===1 ? related[0].project : ''
}
export function readInputs(view:ProgressView, config?:ProgressConfig):TestInput[] {
  if (config?.inputs) return config.inputs.map(({project}) => ({project}))
  if (config && view.config===config && !config.targets.length) return []
  // Existing task channels can suggest a test repository, never a write grant.
  const candidates = config?.targets.length ? config.targets.map(t => t.project) :
    view.options.filter(p => (p.related || view.home?.bound.includes(p.project)) && p.project!==config?.jointProject).map(p => p.project)
  return [...new Set(candidates)].slice(0,12).map(project=>({project}))
}
