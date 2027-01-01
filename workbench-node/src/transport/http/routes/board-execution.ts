import { randomUUID } from 'node:crypto'
import type { Express } from 'express'
import { z } from 'zod'
import { parseSecurityConstraintObject } from '../../../protocol/wire.js'
import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { digest, sha256 } from '../../../protocol.js'
import { attemptHalted, type Work } from '../../../protocol/acceptance-board.js'
import type { ExecutionStatus, ExecutionRun, ExecutionView } from '../../../protocol/acceptance-execution.js'
import { id, inaccessible, visibleBoard } from '../../../contexts/team-forge/index.js'
import { authorize, load, localContext, now, original } from './acceptance-board-source.js'
import { hash, type Services, type Board } from './board-progress-model.js'
import { readableProjects } from './spec-reader.js'

// No runner output, arguments, launch URLs or user-entered observations.
function safeNote(value?:string) {
  if (!value || /(?:https?:\/\/|(?:^|\s)(?:\/|~\/|[a-z]:\\)|bearer\s|(?:^|\D)(?:1[3-9]\d{9}|\d{17}[\dXx])(?:$|\D))/iu.test(value)
      || !scanManagedContent('执行摘要',value).clean) return
  return value.replace(/\s+/g,' ').slice(0,240)
}

const localSources=['本机体验','本机验证','服务复验'] as const
const stored=z.object({
  id:z.uuid(),source:z.enum(localSources),projects:z.array(id),instance:z.string(),
  status:z.enum(['running','done','ready','failed','stopped','retry','waiting','updated']),
  steps:z.array(z.object({at:z.iso.datetime(),label:z.string().max(120),note:z.string().max(240).optional()})).min(1).max(48),
})
type Stored=z.infer<typeof stored>
const ledger=z.object({id:digest,runs:z.array(stored).max(80)})
const key=(identity:string,task:string,spec:string,version:string)=>hash(['execution/1',identity,task,spec,version])

// A separate, bounded local journal. Observations cannot advance a task,
// invalidate the board revision of a command, or become acceptance evidence.
export function recordExecution(ctx:Services,identity:string,work:Work,source:Stored['source'],projects:string[]) {
  const scope=work.scope
  const instance=ctx.getSession()?.instanceId
  const run=randomUUID()
  const members=[...new Set([...work.projects,...projects])]
  return (label:string,status:ExecutionStatus='running',note?:string)=>{
    if (!scope || !instance || work.shared || work.remoteOrigin || work.personal) return
    try {
      if (ctx.teamBridge.team.memoryIdentity()!==identity) return
      const name=key(identity,work.id,scope.spec,scope.version)
      const saved=ctx.teamForgeRepo.findForWrite('acceptanceExecution',name)
      const runs=saved?ledger.parse(saved).runs:[]
      note=safeNote(note)
      const prior=runs.find(r=>r.id===run)
      const steps=prior?.steps ?? []
      if (prior?.status===status && steps.at(-1)?.label===label && steps.at(-1)?.note===note) return
      const event={at:now(),label:label.slice(0,120),note}
      steps.push(event)
      if (steps.length>48) steps.splice(1,steps.length-48)
      const entry=stored.parse({id:run,instance,source,status,projects:members,steps})
      ctx.teamForgeRepo.save('acceptanceExecution',name,{id:name,runs:[entry,...runs.filter(r=>r.id!==run)].slice(0,80)})
    } catch { /* An unavailable journal must not fail or repeat the underlying action. */ }
  }
}
export type Recorder=ReturnType<typeof recordExecution>

const botStatus=(value:string):ExecutionStatus=>value==='completed'?'done':value==='failed'?'failed':
  value==='waitingInput'?'waiting':attemptHalted(value)?'stopped':'running'

function knownActivity(ctx:Services,board:Board,task:Work,allowed:Set<string>,since:string) {
  const scope=task.scope!
  const rows:ExecutionRun[]=[]
  const seen=new Set<string>()
  // Use only the original authorized rounds. Never infer a Bot association
  // from a name, task number or neighboring activity in a channel.
  const jobs=[...task.attempts].reverse().map(a=>({...a,channel:task.channel,stage:'执行任务',cleared:!!a.cleared}))
  const managed=board.progress?.filter(b=>b.spec===scope.spec && b.version===scope.version)
    .flatMap(b=>b.runs).filter(r=>r.task===task.id && r.projects.every(p=>allowed.has(p)))??[]
  const candidates=[...managed.flatMap(r=>r.jobs).reverse(),...jobs]
  for (const a of candidates) {
    if (!a.job || !a.conversation || !a.channel || seen.has(a.job) || 'cleared' in a && a.cleared) continue
    if (seen.size>=30) break
    seen.add(a.job)
    try {
      const {attempt}=original(ctx,a.conversation,a.job,a.channel,'history')
      if (attempt.bot!==a.bot || !attempt.projects.every(p=>allowed.has(p))) continue
      const status='intercepted' in a && a.intercepted ? 'stopped' : botStatus(attempt.status)
      const rule = status==='done' && 'structured' in a && a.structured
      rows.push({id:'bot-'+a.job,source:rule?'规则核对':'Bot',status,bot:{conversation:a.conversation,job:a.job},
        steps:[{at:attempt.at,label:rule?a.stage:attempt.actor+' · '+a.stage,
          note:rule?'未启动助手，验收结论见本版依据。':
            'intercepted' in a && a.intercepted?'派发前已停止，未启动模型':undefined}]})
    } catch { /* Removed, revoked or inaccessible conversations stay private. */ }
  }
  // Old tasks can have several rounds and free-form notes. Only include
  // unambiguous transitions for this version. Notes remain in task details.
  let current=false
  for (const [index,entry] of task.log.entries()) {
    if (entry.scope) current=entry.scope.spec===scope.spec && entry.scope.version===scope.version
    if (!current || !['本人开始处理','由本人继续处理'].includes(entry.label)) continue
    rows.push({id:'work-'+index,source:'任务',status:'done',steps:[{at:entry.at,label:entry.label}]})
  }
  const history=new Map<string,ExecutionRun>()
  for (const trial of (board.localTrials??[]).slice().reverse()) {
    if (trial.task!==task.id || trial.spec!==scope.spec || trial.version!==scope.version ||
        !trial.projects.every(p=>allowed.has(p)) || since && trial.at>=since && trial.state!=='reported') continue
    const label=trial.state==='ready'?'验证通过':trial.state==='failed'?'验证未通过':
      trial.state==='reported'?'已记录体验问题':trial.state==='service'?'已安排服务复验':
        trial.state==='blocked'?'未能完成验证':'等待验证'
    const k=trial.scope+label+(trial.state==='reported'?trial.id:'')
    const item=history.get(k)
    if (item && item.steps[0].at.slice(0,19)===trial.at.slice(0,19)) {
      const step=item.steps[0]
      if (!step.note?.includes(trial.clause) && (step.note?.length??0)<90) step.note+='、'+trial.clause
    }
    if (item) continue
    history.set(k,{id:'prior-'+trial.id,source:'验收记录',status:trial.state==='failed' || trial.state==='reported'?'failed':trial.state==='ready'?'done':'waiting',
      steps:[{at:trial.at,label:trial.scope+' · '+label,note:trial.clause}]})
  }
  rows.push(...history.values())
  const reviews=new Set<string>()
  for (const review of board.reviews??[]) {
    if (review.task!==task.id || review.spec!==scope.spec || review.version!==scope.version ||
        !allowed.has(review.project) || reviews.has(review.request)) continue
    reviews.add(review.request)
    rows.push({id:'review-'+review.request,source:'验收记录',status:'done',steps:[{at:review.at,
      label:review.decision==='use'?'已确认本轮结果':review.decision==='withdraw'?'已撤回确认':'已安排补验'}]})
  }
  return rows
}

export function registerBoardExecution(app:Express,ctx:Services) {
  app.post('/api/acceptance-board/execution',ctx.localRead(async req=>{
    const identity=authorize(ctx,req)
    const cmd=parseSecurityConstraintObject({identity:digest,task:id,spec:id,version:digest},req.body,'执行过程')
    if (req.query.team || sha256(identity+':')!==cmd.identity) inaccessible()
    const allowed=await readableProjects(ctx,req)
    if (authorize(ctx,req)!==identity) inaccessible()
    const local=localContext(ctx,allowed)
    const board=load(ctx,identity)
    const work=visibleBoard(local,board).find(t=>t.id===cmd.task)
    if (!work || work.hidden || work.personal || work.shared || work.remoteOrigin || work.originLink ||
        work.scope?.spec!==cmd.spec || work.scope.version!==cmd.version || !local.reader(cmd.spec) ||
        !work.projects.every(p=>allowed.has(p))) inaccessible()
    const entry=ctx.teamForgeRepo.find('acceptanceExecution',key(identity,cmd.task,cmd.spec,cmd.version))
    const storedRuns=entry?ledger.parse(entry).runs:[]
    const list=storedRuns.filter(r=>r.projects.every(p=>allowed.has(p) && !ctx.deliveryRepo.teamIdsForProject(p).length))
    const runs:ExecutionRun[]=list.map(({id,source,status,steps,instance})=>{
      if ((status==='running'||status==='ready'&&source==='本机体验') && instance!==ctx.getSession()?.instanceId)
        status='stopped'
      return {id,source,status,steps}
    })
    const since=runs.filter(r=>r.source!=='本机体验').map(r=>r.steps[0].at).sort()[0]??''
    runs.push(...knownActivity(ctx,board,work,allowed,since))
    runs.sort((a,b)=>b.steps.at(-1)!.at.localeCompare(a.steps.at(-1)!.at))
    return {runs,limited:storedRuns.length===80 || undefined} satisfies ExecutionView
  }))
}
