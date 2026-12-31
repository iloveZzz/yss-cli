import { recordExecution } from './board-execution.js'
import { collectCase } from './board-progress-case-library.js'
import { randomUUID } from 'node:crypto'
import {
  runLocalService, ServiceProblem, type ServicePhase,
} from '../../../contexts/execution-sandbox/index.js'
import { conflict } from '../../../contexts/team-forge/index.js'
import { verifyServiceReading } from '../../../contexts/spec-governance/index.js'
import { load, now, save } from './acceptance-board-source.js'
import { hash, type Services, type Board } from './board-progress-model.js'
import type { TrialRecord, ReviewSpace } from './board-progress-review-model.js'
import type { TrialPlan } from './board-progress-trial-plan.js'

const active=new Map<string,AbortController>()
const changed='本次服务复验范围已变化，已保留之前的记录。'
export function stopLocalService(directory:string) { active.get(directory)?.abort() }

type Revalidate=()=>Promise<{board:Board;plan:TrialPlan}>
export async function verifyLocally(ctx:Services,board:Board,space:ReviewSpace,plan:TrialPlan,
  check:()=>Promise<void>, revalidate:Revalidate) {
  const initial=plan.current
  const job=initial?.local
  const profile=plan.profile
  const instance=ctx.getSession()?.instanceId
  if (!instance || !initial || initial.state!=='service' || !initial.receipt || !job || !profile ||
      job.grant!==plan.serviceGrant || plan.view.serviceStarted || active.has(ctx.dataDir) ||
      (job.retryAt && Date.parse(job.retryAt)>Date.now())) conflict(changed)
  const source=(id:string)=>{
    const root=space.checkouts.get(id)?.root, files=space.snapshots.get(id)?.files
    if (!root || !files || ctx.deliveryRepo.teamIdsForProject(id).length) conflict(changed)
    return {root,files}
  }
  const web=source(plan.projects[0]),api=profile.kind==='native'||profile.kind==='request'?web:source(plan.projects[1])
  const controller=new AbortController()
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(300000)])
  const lease={key:randomUUID(),instance,started:now()}
  initial.lease=lease
  job.phase='preparing'
  delete job.retryAt
  delete job.issue
  save(ctx,board)
  active.set(ctx.dataDir,controller)
  const log=recordExecution(ctx,board.id,plan.task,'服务复验',plan.projects)
  log('准备真实服务', 'running',plan.ac.id+' · '+plan.ac.title)

  // Never persist a board loaded before an await. A changed assignment,
  // pause, user report, revoked permission or newer run retires this lease.
  const live=()=>{
    if (ctx.isClosing() || ctx.teamBridge.team.memoryIdentity()!==board.id) conflict(changed)
    const latest=load(ctx,board.id)
    const current=latest.localTrials?.findLast(r=>r.task===initial.task && r.clause===initial.clause)
    const task=latest.tasks.find(t=>t.id===initial.task)
    if (!current?.local || current.id!==initial.id || current.local.grant!==job.grant ||
        current.lease?.key!==lease.key || task?.revision!==plan.task.revision || task.hidden ||
        task.blocked || task.owner!=='local' || task.stage!==plan.task.stage) conflict(changed)
    return {latest,current,progress:current.local}
  }
  const guard=async()=>{
    await check()
    live()
    signal.throwIfAborted()
  }
  function phase(state:ServicePhase) {
    const {latest,progress}=live()
    progress.phase=state
    save(ctx,latest)
    log(({preparing:'准备真实服务',database:'创建独立数据库',server:'构建并启动服务',
      interaction:'执行用例并核对接口返回',cleanup:'清理测试环境'})[state])
  }
  try {
    const service=await runLocalService({directory:ctx.dataDir,web,api,profile,check:guard,signal,phase})
    await guard()
    const fresh=await revalidate()
    const {latest,current}=live()
    const actual=fresh.plan
    if (actual.current?.id!==initial.id || actual.current.lease?.key!==lease.key ||
        actual.snapshot!==plan.snapshot || actual.serviceGrant!==plan.serviceGrant || actual.basis!==plan.basis ||
        actual.view.serviceStarted!==lease.started) conflict(changed)
    verifyServiceReading(actual.ac,service,lease.started)
    delete current.local
    delete current.lease
    const receipt:TrialRecord={...current,id:randomUUID(),at:now(),detail:service.observation,
      cases:profile.kind==='native'?profile.cases.map(c=>c.name):current.cases,
      receipt:hash([initial.id,initial.receipt,profile.stamp,service]),service,state:service.result==='passed'?'ready':'failed'}
    if (profile.kind==='request') collectCase(latest,receipt,actual.scenario)
    latest.localTrials!.push(receipt)
    save(ctx,latest)
    log(receipt.state==='ready'?'服务验证通过，已回填结果':'服务验证未通过',receipt.state==='ready'?'done':'failed',
      plan.ac.id+' · '+service.samples.length+' 次接口核对')
  } catch (error) {
    if (ctx.isClosing()) {log('服务退出，复验已停止','stopped');return}
    const {latest,current,progress}=(()=>{
      try {return live()} catch (changed) {log('验收范围已变化，旧结果未采用','updated');throw changed}
    })()
    delete current.lease
    delete progress.phase
    progress.attempts++
    progress.issue=error instanceof ServiceProblem ? error.message : '本次运行未取得完整结果，工作台会自动重试。'
    progress.retryAt=new Date(Date.now()+Math.min(900000,30000*2**Math.min(progress.attempts-1,5))).toISOString()
    save(ctx,latest)
    log('本轮未完成，将自动重试','retry',progress.issue)
  } finally {
    active.delete(ctx.dataDir)
  }
}
