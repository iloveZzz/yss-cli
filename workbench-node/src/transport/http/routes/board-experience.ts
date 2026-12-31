import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Express, Request } from 'express'
import { z } from 'zod'
import { parseSecurityConstraintObject } from '../../../protocol/wire.js'
import { digest, sha256 } from '../../../protocol.js'
import { previewableSelf, reviewedBySelf } from '../../../protocol/acceptance-board.js'
import type { ExperienceAccess, ExperienceRequest, ExperienceScope, ExperienceView } from '../../../protocol/experience.js'
import { conflict, id, inaccessible } from '../../../contexts/team-forge/index.js'
import { experienceInputs, planExperience, recoverExperience, runExperience, ServiceProblem,
  type InventoryProject } from '../../../contexts/execution-sandbox/index.js'
import { interactiveWorkspaceAccess } from '../project-access.js'
import { authorize, load, localContext } from './acceptance-board-source.js'
import { hash, previewFacts, type Services } from './board-progress-model.js'
import { reviewSpace, reviewState } from './board-progress-review.js'
import { readableProjects } from './spec-reader.js'
import { recordExecution, type Recorder } from './board-execution.js'

const scope={identity:digest,spec:id,version:digest,task:id,revision:z.int().positive()}
function readCommand(data:unknown) {
  const {action}=z.object({action:z.enum(['start','state','stop','attach','window'])}).parse(data)
  const label='本机体验'
  if (action==='window') return parseSecurityConstraintObject({action:z.literal(action),id:z.uuid(),
    event:z.enum(['opened','returned','failed'])},data,label)
  if (action==='attach') return parseSecurityConstraintObject({action:z.literal(action),id:z.uuid()},data,label)
  if (action==='state') return parseSecurityConstraintObject({...scope,action:z.literal(action)},data,label)
  if (action==='stop') return parseSecurityConstraintObject({...scope,action:z.literal(action),id:z.uuid()},data,label)
  const check=z.object({clause:id,token:digest}).catchall(z.never())
  return parseSecurityConstraintObject({...scope,action:z.literal(action),checks:z.array(check).min(1).max(500)},data,label)
}
type Start=Extract<ExperienceRequest,{action:'start'}>
const stale='任务、实测或工程已经更新。请刷新验收结果后重新体验。'
class ChangedDuringCopy extends ServiceProblem {}
class ChangedDuringStartup extends ChangedDuringCopy {}
const changed=():never=>{throw new ServiceProblem(stale)}
const scopeKey=(s:ExperienceScope)=>hash([s.identity,s.task,s.revision,s.spec,s.version])

type Live={
  id:string;identity:string;scopeTask:string;revision:number;checks:string;binding?:string
  view:ExperienceView;access?:ExperienceAccess;control:AbortController;deadline:number
  finished?:Promise<void>;check?:()=>Promise<void>;validate?:()=>Promise<void>;log?:Recorder;opened?:boolean
}

// Resolve project locations only from the current local Home. The renderer
// can request a set of current results, never a location, fixture or port.
async function resolveScope(ctx:Services,req:Request,identity:string,command:Start,reserved:(id:string)=>boolean,start?:Live) {
  const {spec,version,task,revision,checks}=command
  const key={identity,spec,version}
  const allowed=await readableProjects(ctx,req)
  const reader=localContext(ctx,allowed).reader(spec)
  if (!reader?.projectId || reader.version!==version || reader.issues?.length ||
      ctx.deliveryRepo.teamIdsForProject(reader.projectId).length) return changed()
  const source=reader.projectId
  const space=await reviewSpace(ctx,key,source,allowed,previewFacts(ctx,source))
  if (!space || reserved(task) || authorize(ctx,req)!==identity) return changed()
  const board=load(ctx,identity)
  const state=reviewState(ctx,key,allowed,board,space,true)
  const ids=new Set(checks.map(c=>c.clause))
  if (ids.size!==checks.length) return changed()
  let eligible=true
  const items=checks.map(({clause,token})=>{
    const p=state.trials.get(clause)
    if (!p || state.holds.has(clause) || !state.rechecks.has(clause) || !p.snapshot || p.task.id!==task) return changed()
    const verified=p.view.state==='ready' && p.current?.receipt &&
      (p.view.scope!=='真实服务' || p.current.service?.result==='passed')
    const checking=p.view.following && ['available','service'].includes(p.view.state)
    if (p.view.experienceToken!==token || !(verified || checking)) eligible=false
    return p
  })
  if (start && !eligible) return changed()
  const work=items[0].task
  if (work.revision!==revision || work.owner!=='local' || work.creator!=='local' || work.manualActor!=='local' ||
      work.stage==='等待中' || !reviewedBySelf(work) && (!previewableSelf(work) ||
      !work.scope?.clauses.every(c=>ids.has(c)))) return changed()
  const projects:InventoryProject[]=[]
  for (const [project,tree] of space.snapshots) {
    const c=space.checkouts.get(project)
    const binding=space.home?.projects.find(m=>m.projectId===project)
    if (!c?.root || !allowed.has(project) || ctx.deliveryRepo.teamIdsForProject(project).length ||
        project!==source && !binding || binding && (binding.root!==c.root || binding.readOnly)) continue
    projects.push({project,key:c.key,root:c.root,catalog:tree.catalog,files:tree.files,stamp:tree.stamp})
  }
  const find=(id:string)=>projects.find(p=>p.project===id)??changed()
  // Discovery itself can fail. Include it in the same run, but only
  // after authenticating the owner, version, clauses and workspace.
  if (start && !start.log) {
    start.log=recordExecution(ctx,identity,work,'本机体验',projects.map(p=>p.project))
    start.log('核对业务页面和测试数据','running',checks.length+' 条验收条件')
  }
  const plan=await planExperience(reader,items,projects)
  const web=find(plan.web.project),api=plan.api?find(plan.api.project):undefined
  const members=[...new Set([source,...items.flatMap(p=>p.projects),web.project,...api?[api.project]:[]])]
  const binding=hash([space.home?.id,work.scope,members.map(id=>{
    const {key,root}=find(id)
    return [id,key,root]
  })])
  const {page,server}=experienceInputs(plan)
  const pageStamp=space.snapshots.get(web.project)!.inputs(page)
  const serverStamp=api && space.snapshots.get(api.project)!.inputs(server)
  // Only the interactive copy is reusable. The separate trial and
  // confirmation flow still requires current, whole-workspace evidence.
  const fingerprint=hash([plan,pageStamp,serverStamp,items.map(p=>[p.grant,p.profile?.stamp])])
  const current=items.map(p=>({clause:p.ac.id,
    review:board.reviews?.findLast(r=>r.task===task && r.clause===p.ac.id)?.request}))
  return {web,api,plan,members,binding,fingerprint,current,eligible,pageStamp,serverStamp,work}
}

async function launch(ctx:Services,req:Request,job:Live,cmd:Start,reserved:(id:string)=>boolean,canRestart:boolean) {
  const {identity,control:{signal}}=job
  signal.throwIfAborted()
  const access=interactiveWorkspaceAccess(ctx,req)??inaccessible()
  let jobScope=await resolveScope(ctx,req,identity,cmd,reserved,job)
  const {plan,web,api,members,current}=jobScope
  const binding=hash([jobScope.binding,current])
  if (job.binding && binding!==job.binding) changed()
  job.binding=binding
  const {task,revision}=cmd
  let last=Date.now()
  let checking:Promise<void>|undefined
  const inspect=async()=>{
    signal.throwIfAborted()
    const fresh=await resolveScope(ctx,req,identity,cmd,reserved)
    if (hash([fresh.binding,fresh.current])!==binding) changed()
    signal.throwIfAborted()
    last=Date.now()
    return fresh
  }
  const validate=async(capturing=false)=>{
    const fresh=await inspect()
    if (fresh.fingerprint===jobScope.fingerprint) return
    if (capturing) throw new ChangedDuringCopy('工作区仍在持续保存，暂时无法取得一致的副本。改动停稳后可重新准备。')
    if (job.access && !job.access.updated) {
      job.view.updated=job.access.updated=true
      job.log?.('体验内容已变化，保留当前窗口','updated')
    }
  }
  async function guard() {
    signal.throwIfAborted()
    if (ctx.isClosing() || authorize(ctx,req)!==identity || reserved(task)) return changed()
    for (const member of members) {
      if (ctx.deliveryRepo.teamIdsForProject(member).length) return changed()
      await access(member,'write')
    }
    const board=load(ctx,identity)
    if (!board.tasks.some(t=>t.id===task && t.revision===revision && !t.hidden && !t.blocked) ||
        current.some(c=>board.reviews?.findLast(r=>r.task===task && r.clause===c.clause)?.request!==c.review)) return changed()
    if (Date.now()-last>15_000) await validate()
    if (authorize(ctx,req)!==identity) return changed()
    signal.throwIfAborted()
  }
  const check=()=>checking??=guard().catch(err=>{
    if (!signal.aborted) job.control.abort(new ServiceProblem(stale))
    throw err
  }).finally(()=>{checking=undefined})
  job.check=check
  job.validate=validate
  await check()
  job.log?.('已核对工程和验收范围','running',plan.destination.title)
  job.view.title=plan.destination.title
  await runExperience({directory:ctx.dataDir,plan,web,api,signal,check,validate,
    phase(phase) {
      if (signal.aborted || phase==='stopping' && job.view.phase==='refreshing') return
      job.view.phase=phase
      const label={building:'构建业务页面',database:'创建独立测试库',server:'启动业务服务',
        ready:'体验环境已就绪',seeding:'核对测试数据和接口返回',stopping:'清理临时服务和数据',preparing:'核对工程',refreshing:'准备新版'}
      job.log?.(label[phase])
    },
    async beforeOpen(rebuild) {
      await check()
      let fresh=await inspect()
      // A server can take much longer to start than the UI. Catch saves
      // during that interval only while the original start is still valid.
      // Bound retries so continuous edits can't starve the experience.
      for (let n=0;fresh.fingerprint!==jobScope.fingerprint;n++) {
        if (!fresh.eligible) break
        if (fresh.serverStamp!==jobScope.serverStamp || hash(fresh.plan)!==hash(plan) ||
            fresh.pageStamp===jobScope.pageStamp) {
          if (canRestart) {
            // Give the one replacement server its own bounded startup time.
            job.deadline=Date.now()+5*60_000
            job.view.phase='refreshing'
            job.log?.('服务有更新，正在重新启动')
            throw new ChangedDuringStartup(stale)
          }
          break
        }
        if (n>=2) break
        const candidate=fresh.fingerprint
        job.log?.('前端有更新，保留服务并重建页面')
        const apply=await rebuild(fresh.web)
        fresh=await inspect()
        if (fresh.eligible && fresh.fingerprint===candidate) {
          apply()
          jobScope=fresh
        }
      }
      if (fresh.fingerprint!==jobScope.fingerprint) job.view.updated=true
      await check()
    },
    ready(credentials) {
      signal.throwIfAborted()
      const expires=new Date(Date.now()+45*60_000).toISOString()
      job.access={...credentials,expires,updated:job.view.updated,destination:plan.destination,alternate:plan.api?.kind==='staff',
        id:job.id,number:jobScope.work.number}
      job.view={id:job.id,phase:'ready',updated:job.view.updated,title:plan.destination.title,hint:plan.destination.hint,expires}
      job.log?.('体验环境已就绪','ready',plan.destination.title)
    },
  })
}

// Rebuild only if preparation raced a save. Each retry rechecks the task,
// scope, authorization, current reviewer and project bindings. Never
// restart after handing a live page to the user.
async function prepare(ctx:Services,req:Request,job:Live,cmd:Start,reserved:(id:string)=>boolean) {
  const {signal}=job.control
  let restarted=false
  for (let attempt=0;;attempt++) {
    try { return await launch(ctx,req,job,cmd,reserved,!restarted && attempt<3) }
    catch (error) {
      if (!(error instanceof ChangedDuringCopy) || signal.aborted || job.access || attempt>=3) throw error
      if (error instanceof ChangedDuringStartup) restarted=true
      job.check=job.validate=undefined
      job.view={id:job.id,phase:'refreshing',title:job.view.title,started:job.view.started}
      if (!(error instanceof ChangedDuringStartup)) job.log?.('工程刚刚保存，重新核对副本')
      await delay((attempt+1)*1500,undefined,{signal})
    }
  }
}

export function registerBoardExperience(app:Express,ctx:Services,reserved:(id:string)=>boolean) {
  const jobs=new Map<string,Live>()
  const recovered=recoverExperience(ctx.dataDir).catch(()=>undefined)
  function stop(job:Live,cause?:ServiceProblem) {
    if (job.control.signal.aborted || job.view.phase==='failed') return
    if (!cause) job.log?.(job.access?'正在清理临时服务和数据':'正在取消准备')
    job.view.phase='stopping'
    job.control.abort(cause)
    job.access=undefined
  }
  function start(req:Request,identity:string,cmd:Start,key:string,checks:string) {
    if ([...jobs.values()].filter(j=>j.view.phase!=='failed').length>=2)
      conflict('已有两次体验正在运行，请先结束其中一次。')
    const id=randomUUID()
    const job:Live={id,identity,scopeTask:cmd.task,revision:cmd.revision,checks,view:{id,phase:'preparing',started:new Date().toISOString()},control:new AbortController(),deadline:Date.now()+5*60_000}
    jobs.set(key,job)
    const timer=setInterval(()=>{
      const until=job.access?Date.parse(job.access.expires):job.deadline
      if (Date.now()>=until) stop(job,new ServiceProblem(job.access?'本轮体验已结束，重新开始即可使用新数据。':'服务准备超时，请重新开始体验。'))
    },1000)
    job.finished=recovered.then(()=>prepare(ctx,req,job,cmd,reserved)).catch(error=>{
      const signal=job.control.signal
      const failure=signal.aborted?signal.reason:error
      if (signal.aborted && !(failure instanceof ServiceProblem)) {
        job.log?.(job.view.expires?'本次体验已结束':'已取消准备','stopped')
        return
      }
      const message=failure instanceof ServiceProblem?failure.message.replace(/，(?:恢复后)?工作台会自动重试。$/,'，请稍后重试。'):
        '未能准备体验。请刷新当前任务后再试。'
      job.log?.(job.view.expires?'体验已停止':'未能完成准备',job.view.expires?'stopped':'failed',message)
      job.view={id,phase:'failed',message}
    }).finally(()=>{
      clearInterval(timer)
      job.access=job.check=job.validate=undefined
      if (job.view.phase==='failed') {
        setTimeout(()=>{if (jobs.get(key)===job) jobs.delete(key)},5*60_000).unref()
      } else if (jobs.get(key)===job) jobs.delete(key)
    })
    return job.view
  }
  app.post('/api/acceptance-board/experience',ctx.localRead(async req=>{
    const identity=authorize(ctx,req)
    const cmd=readCommand(req.body)
    if (req.query.team || ctx.isClosing()) inaccessible()
    if (cmd.action==='attach' || cmd.action==='window') {
      if (ctx.sessionView(req.get('authorization'))?.kind!=='owner') inaccessible()
      const job=[...jobs.values()].find(j=>j.id===cmd.id && j.identity===identity)
      if (!job?.access || job.control.signal.aborted) return {closed:true}
      await job.check?.()
      if (!job.access || job.control.signal.aborted) return {closed:true}
      if (cmd.action==='window') {
        if (cmd.event==='opened' && !job.opened) {
          job.opened=true
          job.log?.('已打开业务页面','ready',job.view.title)
        } else if (cmd.event==='returned' && job.opened) {
          job.opened=false
          job.log?.('已返回验收','ready')
        } else if (cmd.event==='failed') job.log?.('页面未能自动打开，可再次打开','failed')
        return {received:true}
      }
      return job.access
    }
    if (cmd.identity!==sha256(identity+':')) inaccessible()
    const key=scopeKey(cmd)
    const job=jobs.get(key)
    if (cmd.action==='state') return job?.view??{phase:'idle'}
    if (cmd.action==='stop') {
      if (!job || job.id!==cmd.id) return {phase:'idle'}
      stop(job)
      await job.finished
      if (jobs.get(key)===job) jobs.delete(key)
      return {phase:'idle'}
    }
    const checks=hash([...cmd.checks].sort((a,b)=>a.clause.localeCompare(b.clause)))
    if (job && job.view.phase!=='failed') {
      if (job.checks!==checks || job.view.phase==='stopping') conflict(stale)
      return job.view
    }
    return start(req,identity,cmd,key,checks)
  }))
  function preparing() {
    return [...jobs.values()].some(j=>!['failed','stopping','ready'].includes(j.view.phase))
  }
  async function beforeConfirm(identity:string,task:string,revision:number) {
    const job=[...jobs.values()].find(j=>j.identity===identity && j.scopeTask===task && j.revision===revision)
    if (!job || job.view.phase==='failed') return
    if (job.view.phase!=='ready' || !job.validate) conflict('本次体验尚未准备好，请在体验后确认。')
    try { await job.validate() } catch { conflict(stale) }
    if (job.view.updated || job.control.signal.aborted) conflict('工程已更新，请体验当前版本后再确认。')
  }
  async function close() {
    for (const job of jobs.values()) stop(job)
    await Promise.allSettled([...jobs.values()].map(j=>j.finished))
    jobs.clear()
  }
  return {close,preparing,beforeConfirm}
}
