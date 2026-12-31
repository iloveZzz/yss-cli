import { watch, type FSWatcher } from 'node:fs'
import { call } from '../client.js'
import { sha256, type SessionInfo } from '../protocol.js'
import { previewableSelf, reviewedBySelf, type Work } from '../protocol/acceptance-board.js'
import type { ProgressView, TrialCommand } from '../protocol/board-progress.js'
import { recoverLocalService } from '../contexts/execution-sandbox/index.js'
import { load } from '../transport/http/routes/acceptance-board-source.js'
import { stopLocalService } from '../transport/http/routes/board-progress-local-service.js'
import type { TrialRecord } from '../transport/http/routes/board-progress-review-model.js'
import type { Board, Services } from '../transport/http/routes/board-progress-model.js'

const path='/api/acceptance-board/progress'
type Assignment={ task:Work; items:TrialRecord[] }

// A previous intentional start, not a page read or the presence of a
// profile, determines which private assignments may be considered.
function assignments(board:Board,ctx:Services) {
  const latest=new Map<string,TrialRecord>()
  for(const row of board.localTrials??[]) latest.set(JSON.stringify([row.task,row.clause]),row)
  const tasks=new Map(board.tasks.map(t=>[t.id,t]))
  const result=new Map<string,Assignment>()
  for(const row of latest.values()) {
    if (!row.follow && !row.local) continue
    const task=tasks.get(row.task)
    if (!task?.scope || task.creator!=='local' || task.owner!=='local' || task.hidden || task.blocked ||
        task.shared || task.stage==='等待中' || task.scope.spec!==row.spec || task.scope.version!==row.version ||
        !task.scope.clauses.includes(row.clause) || !previewableSelf(task) && !(row.local && reviewedBySelf(task)) ||
        row.projects.some(id=>ctx.deliveryRepo.teamIdsForProject(id).length)) continue
    const group=result.get(task.id)??{task,items:[]}
    group.items.push(row)
    result.set(task.id,group)
  }
  return [...result.values()]
}

export function startLocalRechecks(ctx:Services,session:SessionInfo,preparingExperience:()=>boolean) {
  const watchers=new Map<string,FSWatcher>()
  let closed=false
  let current:Promise<void>|undefined
  let measuring:Promise<void>|undefined
  let signature=''
  let observed:{actor:string;revision:number}|undefined
  let next=0
  let settle=0
  let recovery=true
  const changed=()=>{ settle=Date.now()+1300; next=0 }
  async function watchProjects(projects:Set<string>,actor:string) {
    for (const [id,w] of watchers) if (!projects.has(id)) { w.close();watchers.delete(id) }
    for(const id of projects) {
      if (closed || watchers.has(id) || watchers.size>=32) continue
      try {
        const checkout=await ctx.botsAdmin.checkout(id)
        if (closed || ctx.teamBridge.team.memoryIdentity()!==actor || checkout.projectId!==id) return
        const watcher=watch(checkout.path,{recursive:true,persistent:false},(_event,file)=>{
          // Ignore generated output and Git bookkeeping caused by reading
          // the inventory itself. A periodic check covers missed FS events.
          if (!file || !/^(?:\.git\/(?!HEAD$|refs\/)|node_modules\/(?!\.modules\.yaml|\.pnpm\/lock\.yaml|\.package-lock\.json|(?:vitest|vue|@vue\/compiler-sfc|express)\/package\.json)|(?:dist|target|build|coverage|\.idea|\.claude|\.cache)\/)|\/(?:target|node_modules|dist|build)\//.test(file)) changed()
        })
        watchers.set(id,watcher)
        watcher.on('error',()=>{watcher.close();watchers.delete(id)})
      } catch { /* A missing checkout is retried by the reconciliation pass. */ }
    }
  }

  async function reconcile() {
    if (ctx.isClosing() || closed) return
    const actor=ctx.teamBridge.team.memoryIdentity()
    // Poll the store's scalar revision, not every private task and receipt.
    // A filesystem event wakes the worker even when nothing was saved here.
    const revision=ctx.jobLedger.revision()
    const now=Date.now()
    if (observed?.actor===actor && observed.revision===revision && (now<next || now<settle)) return
    if (observed?.actor!==actor) {
      for (const watcher of watchers.values()) watcher.close()
      watchers.clear()
    }
    const board=load(ctx,actor)
    observed={actor,revision}
    if (recovery) {
      recovery=false
      if (board.localTrials?.some(row=>row.lease?.instance && row.lease.instance!==session.instanceId))
        await recoverLocalService(ctx.dataDir).catch(()=>undefined)
    }
    const groups=assignments(board,ctx)
    const key=JSON.stringify([actor,groups.map(({task,items})=>[task.id,task.revision,
      items.map(i=>[i.id,i.follow,i.local?.grant,i.local?.retryAt,i.lease?.key])])])
    if (key===signature && (now<next || now<settle)) return
    signature=key
    next=now+60000
    const identity=sha256(actor+':')
    const projects=new Set<string>()
    for (const {task,items} of groups) {
      if (closed || actor!==ctx.teamBridge.team.memoryIdentity()) return
      const {spec,version}=task.scope!
      const submit=async (trial:TrialCommand)=>{
        if (closed || actor!==ctx.teamBridge.team.memoryIdentity()) throw new Error('授权已变更')
        return await call(session,path,{identity,spec,version,action:'trial',trial},330000) as ProgressView
      }
      try {
        const read=await call(session,path+'?'+new URLSearchParams({spec,version}),undefined,40000) as ProgressView
        const rows=(data:ProgressView)=>data.rechecks?.filter(r=>r.task===task.id).flatMap(r=>r.checks)??[]
        const checks=rows(read).flatMap(({clause,trial})=>{
          if (!trial?.following || !items.some(i=>i.clause===clause && i.follow)) return []
          for(const id of items.find(row=>row.clause===clause)!.projects) projects.add(id)
          return trial.state==='available'||trial.state==='reported' ? [{clause,token:trial.token}] : []
        })
        const page=checks.length ? await submit({kind:'automatic',checks}) : read
        if (checks.length && (page.accepted?.length??0)<checks.length) next=0
        for (const {clause,trial} of rows(page)) {
          const service=trial?.localService
          if (!service || trial.state!=='service' || trial.serviceStarted ||
              (service.phase!=='queued' && service.phase!=='retry')) continue
          const due=service.retryAt?Date.parse(service.retryAt):0
          if (due>Date.now()) { next=Math.min(next,due); continue }
          // Keep a single database/HTTP run in flight, but continue to
          // watch files and service other assignments' local checks.
          if (measuring) break
          // Give a user waiting on the desktop priority over a new heavy
          // build. Existing work is never interrupted or marked as done.
          if (preparingExperience()) { next=Math.min(next,Date.now()+5000);break }
          measuring=submit({kind:'verify',check:{clause,token:trial.token}})
            .then(()=>{ next=0 })
            .catch(()=>{ next=Math.min(next,Date.now()+15000) })
            .finally(()=>{ measuring=undefined })
          break
        }
      } catch {
        // A lost reply must be followed by a fresh inventory, not a replay.
        next=Math.min(next,Date.now()+15000)
      }
    }
    if (!closed) await watchProjects(projects,actor)
  }
  function tick() {
    if (!closed && !current) current=reconcile().catch(()=>{next=Date.now()+15000}).finally(()=>{current=undefined})
  }
  const timer=setInterval(tick,2500).unref()
  tick()
  return async ()=>{
    closed=true
    clearInterval(timer)
    for(const watcher of watchers.values()) watcher.close()
    watchers.clear()
    stopLocalService(ctx.dataDir)
    await current
    await measuring
  }
}
