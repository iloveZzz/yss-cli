import { hasCase } from './board-progress-case-library.js'
import { acceptanceMethod, verificationNeeds } from '../../../protocol/acceptance-criteria.js'
import type { ReaderClause } from '../../../protocol/spec-reader.js'
import { previewableSelf, reviewedBySelf, type Work } from '../../../protocol/acceptance-board.js'
import type { ProjectCheck, ProjectReview, TrialResult } from '../../../protocol/board-progress.js'
import { sha256 } from '../../../protocol.js'
import type { Context } from './acceptance-board-source.js'
import { recheckSnapshot, selectServiceProfile, serviceProfile, type ServiceProfile, type ScenarioPlan } from '../../../contexts/execution-sandbox/index.js'
import type { ReviewSpace, ReviewReceipt, TrialRecord } from './board-progress-review-model.js'
import { hash, type Board } from './board-progress-model.js'

export type TrialPlan = {
  task: Work; ac: ReaderClause; project: string; root: string; projects: string[]
  basis: string; inputs: string[]; snapshot?: string; current?: TrialRecord
  view: TrialResult; grant: string; original: string; profile?:ServiceProfile | ScenarioPlan['service']; serviceGrant?:string
  scenario?:ScenarioPlan
}

// The same read-only inventory powers discovery and verification. It does
// not itself authorize an execution or a workspace mutation.
export async function inspectTrials(space: ReviewSpace, projects: Iterable<string>) {
  const selected=[...new Set(projects)].filter(id=>!space.snapshots.has(id))
  for (let i=0;i<selected.length;i+=4) {
    await Promise.all(selected.slice(i,i+4).map(async project=>{
      const checkout=space.checkouts.get(project)
      const pin=space.pins.get(project)
      if (!pin?.head || !checkout?.root || !checkout.inventory) return
      try { space.snapshots.set(project,await recheckSnapshot(checkout.root,pin.head)) }
      catch { /* Never reuse a reading if the current checkout is uncertain. */ }
    }))
  }
}

export function planTrial(ctx:Context, space: ReviewSpace, board: Board, task: Work, ac: ReaderClause,
  project: string, peers: string[], files: {path:string;sha256?:string}[], origin: string, scope: TrialResult['scope'],
  original: string) {
  const root = space.checkouts.get(project)?.root
  if (!root || !task.scope || task.shared || task.remoteOrigin || task.originLink || task.unsynced ||
      task.parent || task.completion || task.deliveryHistory || task.needsAcceptance || task.signoffs ||
      task.scope.clauses.length > 500 || !task.scope.clauses.includes(ac.id)) return
  const needs = verificationNeeds(ac)
  if (needs.browser || needs.invalid || needs.environment) return
  const boundary = needs.declared === '本地交互' ? '本地交互' : needs.service ? '真实服务' : scope
  const proposed=space.scenarios?.get(ac.id)
  const scenario=proposed?.project===project && (proposed.service?.kind!=='journey' ||
    peers.length===1 && proposed.peers?.[0]===peers[0]) && (boundary==='真实服务' ? proposed.view.kind==='service' : proposed.view.kind==='local')
    ? proposed : undefined
  const projects = [project,...(boundary === '真实服务' ? peers : [])]
  const sources: TrialResult['sources'] = []
  const stamps: string[] = []
  for (const id of projects) {
    const pin = space.pins.get(id)
    const checkout = space.checkouts.get(id)
    const tree = space.snapshots.get(id)
    if (!pin || !checkout?.inventory || space.home?.projects.find(member=>member.projectId===id)?.readOnly) return
    if (tree) stamps.push(tree.stamp)
    sources.push({entry:pin.entry,head:pin.head,files:tree?.count ?? 0,changes:tree?.changes(checkout.inventory.status) ?? 0})
  }
  const originals=files.map(f=>f.path)
  const generated=scenario?.binding
  const inputs=generated ? generated.program.engine==='http'?[]:[generated.program.file] : scenario ? [...new Set(scenario.scripts?.map(c=>c.file))] : originals
  const profile = boundary==='真实服务' && !projects.some(id=>ctx.deliveryRepo.teamIdsForProject(id).length)
    ? selectServiceProfile(serviceProfile(ctx.dataDir,{identity:sha256(board.id+':'),spec:task.scope.spec,
      version:task.scope.version,clause:ac.id,projects}),scenario?.service)
    : undefined
  if (!profile && !generated && !inputs.some(name=>/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(name))) return
  if ((profile?.kind==='native' || profile?.kind==='request') && projects.length!==1) return
  if (generated && (generated.program.engine==='http' ? profile?.kind!=='request' : boundary!=='本地交互')) return
  const snapshot = stamps.length === projects.length
    ? hash(generated ? [projects,stamps,generated.stamp,generated.runtime] : profile ? [projects,stamps,profile.stamp] : [projects,stamps]) : undefined
  const basis = hash([task.id,task.creator,task.owner,task.scope,project,projects,origin,files,boundary,
    projects.map(id=>space.pins.get(id))])
  // Scope consent to a private task and the exact checked-out branches. A
  // different assignment, member, branch or test entry needs its own start.
  const grant = hash([task.id,task.revision,task.scope,task.owner,task.creator,task.channel,space.home?.id,
    projects.map(id=>[id,space.checkouts.get(id)?.key]),boundary,originals,original,...generated?[generated.stamp]:[]])
  // A new claim, including a failure on a later checkout, always supersedes
  // the old reading. Switching branches back must not resurrect that result.
  const last = board.localTrials?.findLast(r => r.task === task.id && r.clause === ac.id)
  const current = last && snapshot && last.snapshot === snapshot && last.basis === basis ? last : undefined
  const previous = last && (last.state === 'reported' || last.state === 'failed' ? last.detail : last.previous)
  const following = last?.follow===grant && previewableSelf(task) && task.stage!=='等待中' && !!snapshot
  const serviceGrant=profile && hash([grant,profile.stamp])
  const serviceStarted = current?.lease && Date.now()-Date.parse(current.lease.started)<10*60_000 &&
    (!current.lease.instance || current.lease.instance===ctx.getSession()?.instanceId)
    ? current.lease.started : undefined
  const localService=():TrialResult['localService']=>{
    if (current?.state!=='service') return
    if (serviceStarted && !current.lease?.instance) return
    if (!profile) return {phase:'unavailable'}
    const job=current.local
    if (!job || job.grant!==serviceGrant) return {phase:'paused'}
    if (serviceStarted) return {phase:job.phase??'preparing'}
    return job.retryAt ? {phase:'retry',retryAt:job.retryAt,issue:job.issue} : {phase:'queued'}
  }
  const token = hash([basis,task.revision,task.stage,last?.id,current?.id,last && snapshot,following,serviceStarted,current?.lease?.key,current?.local?.grant,current?.local?.retryAt,board.reviews?.findLast(r =>
    r.task === task.id && r.clause === ac.id)?.request])
  let description:TrialResult['scenario']=profile && profile.kind!=='native' && profile.kind!=='journey' && profile.kind!=='request'
    ? {kind:'service',via:'provider',count:1,entries:2} : scenario?.view ??
      (proposed?.view.kind==='uncovered' ? proposed.view : undefined)
  if (generated && description?.generated && current?.recipe?.reused!==undefined) {
    const saved=current.state==='ready' && !!current.receipt && hasCase(board,current.recipe)
    description={...description,via:current.recipe.reused?'library':'generated',generated:{...description.generated,saved}}
  }
  // A followed task may advance to a new verified working tree while
  // starting a preview. The confirmation token above is always versioned.
  const hasPage=[...space.snapshots.values()].some(s=>s.files.has('index.html') ||
    generated?.program.engine==='dom' && generated.program.file.endsWith('.html') && s.files.has(generated.program.file))
  const experienceToken=snapshot && hasPage?hash(['experience/2',grant,task.stage,ac.id,following?'follow':snapshot]):undefined
  const view: TrialResult = {token,experienceToken,scope:boundary,sources,following,serviceStarted,localService:localService(),scenario:description,
    state:current?.state ?? (last && !snapshot ? 'blocked' : 'available'),
    at:current?.at,cases:current?.cases,detail:current?.detail,service:current?.service,previous}
  if (last && !snapshot) view.detail='当前工作区暂时无法核实，已保留上次记录。'
  return {task,ac,project,root,projects,basis,inputs,snapshot,current,view,grant,original,profile,serviceGrant,scenario} satisfies TrialPlan
}

export function trialBasis(plan: TrialPlan) {
  return hash(['local-trial',plan.basis,plan.current,plan.task.revision])
}

// The original failed observation stays separate. This row is a new local
// receipt and only enters the passed count after a deliberate, current decision.
export function confirmedTrial(plan: TrialPlan, row: ProjectCheck|undefined, last?: ReviewReceipt) {
  const { task, current, view, project } = plan
  if (!current || current.state !== 'ready' || !reviewedBySelf(task) || last?.decision !== 'use' ||
      last.task !== task.id || last.fact !== current.id || last.basis !== trialBasis(plan)) return
  const method=acceptanceMethod(plan.ac)
  const item: ProjectCheck = {
    clause:plan.ac.id,record:current.id,digest:hash(current),fact:current.id,at:current.at,
    experience:method.kind==='both'?{role:method.role,notes:last.notes?.map(({at,observation})=>({at,observation}))}:undefined,
    previous:row?[{fact:row.fact,at:row.at},...row.previous]:[],reviewedAt:last.at,
    localTrial:view,priorReview:{decision:'use',changed:false,at:last.at},
  }
  const group: ProjectReview = {
    task:task.id,number:task.number,revision:hash([last.request,last.basis,current,last.notes]),project,
    source:'工作台 · 本机复验',files:[],operations:[{
      id:current.id, scope:view.scope, environment:current.service?.environment ?? '本机隔离运行',
      revisions:view.sources.map(({entry,head})=>({entry,head})),artifacts:[],checks:[item],
    }],
  }
  return {group,row:item,basis:last.basis,operation:current.id,last}
}
