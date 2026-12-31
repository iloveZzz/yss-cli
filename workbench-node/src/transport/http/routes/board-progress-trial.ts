import { recordExecution } from './board-execution.js'
import { collectCase } from './board-progress-case-library.js'
import { randomUUID } from 'node:crypto'
import type { Request } from 'express'
import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { previewableSelf, reviewedBySelf, type BoardCommand } from '../../../protocol/acceptance-board.js'
import type { ProgressRequest, TrialCommand } from '../../../protocol/board-progress.js'
import { localRecheck } from '../../../contexts/execution-sandbox/index.js'
import { verifyServiceReading } from '../../../contexts/spec-governance/index.js'
import { applyBoard, conflict, inaccessible } from '../../../contexts/team-forge/index.js'
import { interactiveWorkspaceAccess } from '../project-access.js'
import { authorize, load, localContext, now, save } from './acceptance-board-source.js'
import { readableProjects } from './spec-reader.js'
import { hash, previewFacts, type Board, type Services, type Session } from './board-progress-model.js'
import { finishPreparation, preparationView, takePreparedWork } from './board-progress-preparation.js'
import { reviewSpace, reviewState, type ReviewSpace } from './board-progress-review.js'
import type { TrialRecord } from './board-progress-review-model.js'
import { verifyLocally } from './board-progress-local-service.js'
import { inspectTrials, trialBasis, type TrialPlan } from './board-progress-trial-plan.js'

type Key = Pick<Session, 'identity' | 'spec' | 'version'>
const stale = '任务或工程已更新，旧结果未采用。请按当前版本重新复验。'
const running = new Set<string>()

function selected(ctx:Services, key:Key, allowed:Set<string>, space:ReviewSpace, action:TrialCommand) {
  const board = load(ctx,key.identity)
  const state = reviewState(ctx,key,allowed,board,space,true)
  const checks = 'checks' in action ? action.checks : [action.check]
  const plans = checks.map(({clause,token})=>{
    const plan = state.trials.get(clause)
    if (!plan || state.holds.has(clause) || !state.rechecks.has(clause) || plan.view.token !== token)
      conflict(stale)
    return plan
  })
  return {board,plans}
}

function record(plan:TrialPlan, values:Pick<TrialRecord,'state'|'detail'|'receipt'|'cases'|'service'>): TrialRecord {
  if (!plan.snapshot) conflict(stale)
  return {
    id:randomUUID(),task:plan.task.id,spec:plan.task.scope!.spec,version:plan.task.scope!.version,
    clause:plan.ac.id,projects:plan.projects,basis:plan.basis,snapshot:plan.snapshot,at:now(),original:plan.original,
    scope:plan.view.scope,recipe:plan.scenario?.binding && plan.scenario.recipe
      ? {...plan.scenario.recipe,reused:plan.scenario.binding.reused} : plan.scenario?.recipe,
    previous:plan.view.previous,follow:plan.view.following ? plan.grant : undefined,...values,
  }
}

// Keep a technical result separate until the owner confirms. Completion and
// review are one save, with the same domain guards as changing task status.
function confirm(ctx: Services, key:Key, allowed:Set<string>, space: ReviewSpace, board:Board,
  command: ProgressRequest, plans:TrialPlan[]) {
  const task = plans[0].task
  const ids = plans.map(p=>p.ac.id)
  if (plans.some(p=>p.task !== task || p.view.state !== 'ready' || !p.current?.receipt ||
      p.view.scope === '真实服务' && p.current.service?.result !== 'passed')) conflict(stale)
  const local = localContext(ctx,allowed)
  const request = hash([key.identity,task.id,task.revision,command.trial])
  if (!reviewedBySelf(task)) {
    if (!previewableSelf(task) || task.stage === '等待中' || task.owner !== local.actor || task.creator !== local.actor ||
        !task.scope?.clauses.every(c=>ids.includes(c)) ||
        board.tasks.some(t=>t.parent===task.id && t.stage!=='已结束'))
      conflict('请先回到原任务处理剩余条件，未结束任务。')
    applyBoard(local, board, {key:request, task:task.id, revision:task.revision,
      action:{kind:'stage',stage:'已结束',result:'成功',reason:'本人体验并确认 '+ids.length+' 条本机复验结果'}})
  }
  const at = now()
  for (const plan of plans) {
    const operation = plan.current!.id
    ;(board.reviews ??= []).push({task:task.id,spec:key.spec,version:key.version,project:plan.project,
      clause:plan.ac.id,operation,fact:operation,basis:trialBasis(plan),decision:'use',request,at})
  }
  finishPreparation(board,key,command,ids)
  const checked = reviewState(ctx,key,allowed,board,space,true)
  if (!plans.every(p=>checked.rows.get(p.ac.id)?.row.localTrial && checked.rows.get(p.ac.id)?.row.reviewedAt===at))
    conflict(stale)
  save(ctx,board)
  return ids
}

// Only an authenticated local owner may return the independent service
// readings requested for this exact run. The caller cannot pick a checkout,
// set the task stage, or turn the runner's local result into a service test.
function receive(ctx: Services, req: Request, action: Extract<TrialCommand,{kind:'service'}>, plan: TrialPlan) {
  const current = plan.current
  if (ctx.sessionView(req.get('authorization'))?.kind !== 'owner' || plan.scenario?.binding) inaccessible()
  if (!current?.receipt || current.state!=='service' || current.scope!=='真实服务' ||
      !current.lease || !plan.view.serviceStarted || current.lease.key!==hash([current.id,action.job])) conflict(stale)
  const service = action.reading
  verifyServiceReading(plan.ac,service,current.lease.started)
  return record(plan,{state:service.result==='passed'?'ready':'failed',service,detail:service.observation,
    cases:current.cases,receipt:hash([current.id,current.receipt,service])})
}

// Create the private assignment and its scoped follow grants atomically.
// No stale preview can silently shrink the range or add a new project.
async function startScenarios(ctx:Services,req:Request,key:Key,allowed:Set<string>,source:string,
  action:Extract<TrialCommand,{kind:'start'}>) {
  const access=interactiveWorkspaceAccess(ctx,req)
  if (!access || action.checks.length>200) inaccessible()
  const space=await reviewSpace(ctx,key,source,allowed,previewFacts(ctx,source))
  if (!space?.scenarios) conflict(stale)
  const clauses=action.checks.map(c=>c.clause)
  const projects=new Set([source])
  for (const id of clauses) {
    const scenario=space.scenarios.get(id)
    if (!scenario?.project) conflict(stale)
    projects.add(scenario.project)
    for (const project of scenario.peers??[]) projects.add(project)
  }
  for (const id of projects) await access(id,'write')
  const readable=await readableProjects(ctx,req)
  if (ctx.isClosing() || authorize(ctx,req)!==key.identity || [...projects].some(id=>
      !readable.has(id) || ctx.deliveryRepo.teamIdsForProject(id).length)) inaccessible()
  const preview=preparationView(ctx,key,readable,space)
  if (!action.checks.every(c=>preview.inspection?.some(i=>i.clause===c.clause && i.scenarioToken===c.token))) conflict(stale)
  const board=load(ctx,key.identity)
  const local=localContext(ctx,readable)
  const reader=local.reader(key.spec)
  const fr=reader?.frs.find(f=>f.id===action.requirement)
  if (reader?.version!==key.version || !fr || !clauses.every(id=>reader.acs.some(c=>c.id===id && c.frRefs?.includes(fr.id))))
    conflict(stale)
  const title='验证 '+fr.id+' · '+fr.title.trim().slice(0,70)
  if (!scanManagedContent('任务标题',title).clean) inaccessible()
  const entry=preview.preparation
  const cmd:BoardCommand={key:randomUUID(),task:'',revision:0,action:{
    kind:'create',startSelf:true,independent:false,personal:false,owner:local.actor,projects:[source],
    channel:'',parent:'',responsibility:'本人处理',spec:key.spec,version:key.version,primary:fr.id,clauses,
    title,product:'按验收条件自动验证，完成后由本人体验并确认。',needsAcceptance:false,
    preparationRevision:entry?.awaitingReceiver?.some(i=>clauses.includes(i.clause))?entry.revision:undefined,
  }}
  const id=applyBoard(local,board,cmd)
  const task=board.tasks.find(t=>t.id===id)
  if (!task || task.id!==cmd.key || !previewableSelf(task)) conflict(stale)
  takePreparedWork(board,cmd,task)
  const state=reviewState(ctx,key,readable,board,space,true)
  for (const clause of clauses) {
    const plan=state.trials.get(clause)
    if (!plan || !plan.scenario || !plan.snapshot || plan.task.id!==id || state.holds.has(clause) ||
        !state.rechecks.has(clause) || plan.projects.some(p=>!projects.has(p))) conflict(stale)
    const row=record(plan,{state:'available',detail:'已加入本机验证队列。'})
    row.follow=plan.grant
    ;(board.localTrials??=[]).push(row)
  }
  save(ctx,board)
  return clauses
}

export async function runTrial(ctx:Services, req:Request, key:Key, allowed:Set<string>, source:string,
  command:ProgressRequest, reserved:(id:string)=>boolean, beforeConfirm:(identity:string,task:string,revision:number)=>Promise<void>) {
  const action = command.trial!
  if (action.kind==='start') return startScenarios(ctx,req,key,allowed,source,action)
  const access = interactiveWorkspaceAccess(ctx,req)
  if (!access) inaccessible()
  const inspect = async (readable:Set<string>, extra:string[]=[]) => {
    const space = await reviewSpace(ctx,key,source,readable,previewFacts(ctx,source))
    if (!space) conflict(stale)
    await inspectTrials(space,extra)
    if (authorize(ctx,req)!==key.identity) inaccessible()
    const selectedScope = selected(ctx,key,readable,space,action)
    if (selectedScope.plans.some(p=>reserved(p.task.id))) conflict('原任务仍有其他工作正在执行。')
    return {...selectedScope,space}
  }
  const initial = await inspect(allowed)
  if (action.kind==='confirm') await beforeConfirm(key.identity,initial.plans[0].task.id,initial.plans[0].task.revision)
  const projects = [...new Set(initial.plans.flatMap(p=>p.projects))]
  const check = async () => {
    if (ctx.isClosing() || authorize(ctx,req)!==key.identity) inaccessible()
    for (const project of projects) await access(project,'write')
    if (authorize(ctx,req)!==key.identity) inaccessible()
  }
  await check()
  const readable = await readableProjects(ctx,req)
  const before = await inspect(readable,projects)
  const {plans,space,board} = before
  if (plans.some(p=>!p.snapshot || p.projects.some(id=>!projects.includes(id)))) conflict(stale)
  const ids = plans.map(p=>p.ac.id)
  if (action.kind==='confirm') return confirm(ctx,key,readable,space,board,command,plans)
  const [plan] = plans
  if (action.kind==='follow') {
    for (const p of plans) {
      if (!p.current || !['ready','service'].includes(p.current.state) || !previewableSelf(p.task) ||
          p.task.stage==='等待中' || p.task.owner!=='local' || p.task.creator!=='local' ||
          p.view.following || p.task.id!==plan.task.id || p.view.serviceStarted) conflict(stale)
      p.current.follow=p.grant
      if (p.current.state==='service' && p.serviceGrant)
        p.current.local={grant:p.serviceGrant,attempts:0}
    }
    save(ctx,board)
    return ids
  }
  if (action.kind==='pause') {
    for (const p of plans) {
      const last = board.localTrials?.findLast(r=>r.task===p.task.id && r.clause===p.ac.id)
      if (!last || !p.view.following || last.follow!==p.grant) conflict(stale)
      delete last.follow
      delete last.local
      if (last.lease?.instance) delete last.lease
    }
    save(ctx,board)
    return ids
  }
  if (action.kind==='retry' || action.kind==='verify') {
    const row=plan.current
    if (row?.state!=='service' || !plan.serviceGrant || plan.view.serviceStarted || plan.task.owner!=='local' ||
        plan.task.creator!=='local' || plan.task.stage==='等待中' || reserved(plan.task.id)) conflict(stale)
    if (action.kind==='retry') {
      if (!['retry','paused'].includes(plan.view.localService?.phase??'')) conflict(stale)
      row.local={grant:plan.serviceGrant,attempts:0}
      save(ctx,board)
    } else {
      if (ctx.sessionView(req.get('authorization'))?.kind!=='owner') inaccessible()
      await verifyLocally(ctx,board,space,plan,check,async()=>{
        const fresh=await readableProjects(ctx,req)
        const scope=await reviewSpace(ctx,key,source,fresh,previewFacts(ctx,source))
        if (!scope) conflict(stale)
        await inspectTrials(scope,projects)
        await check()
        const latest=load(ctx,key.identity)
        const state=reviewState(ctx,key,fresh,latest,scope,true)
        const actual=state.trials.get(plan.ac.id)
        if (!actual || state.holds.has(plan.ac.id) || !state.rechecks.has(plan.ac.id) || reserved(plan.task.id)) conflict(stale)
        return {board:latest,plan:actual}
      })
    }
    return ids
  }
  if (action.kind==='claim' || action.kind==='release') {
    if (plan.scenario?.binding || ctx.sessionView(req.get('authorization'))?.kind !== 'owner') inaccessible()
    const current = plan.current
    if (current?.state!=='service' || current.scope!=='真实服务' || !current.receipt) conflict(stale)
    const key=hash([current.id,action.job])
    if (action.kind==='release') {
      if (current.lease?.key!==key) conflict(stale)
      delete current.lease
    } else {
      if (plan.view.serviceStarted || plan.profile) conflict(stale)
      current.lease={key,started:now()}
    }
    save(ctx,board)
    return ids
  }
  if (action.kind==='report' || action.kind==='service') {
    let entry:TrialRecord
    if (action.kind==='service') entry=receive(ctx,req,action,plan)
    else {
      if (plan.view.state!=='ready' && plan.view.state!=='service') conflict(stale)
      if (!scanManagedContent('体验问题',action.observation).clean ||
          /(?:^|\D)(?:1[3-9]\d{9}|\d{17}[\dXx])(?:$|\D)/iu.test(action.observation)) conflict('请移除敏感信息后再提交。')
      entry=record(plan,{state:'reported',detail:action.observation,cases:plan.current?.cases})
    }
    ;(board.localTrials ??= []).push(entry)
    save(ctx,board)
    return ids
  }
  if ((action.kind!=='run' && action.kind!=='automatic') ||
      plans.some(p=>p.view.state==='ready' || p.view.state==='service' || p.task.id!==plan.task.id)) conflict(stale)
  if (action.kind==='automatic' && plans.some(p=>!p.view.following ||
      (p.view.state!=='available' && p.view.state!=='reported'))) conflict(stale)
  const locks = projects.map(id=>hash([key.identity,id]))
  if (locks.some(id=>running.has(id))) conflict('正在复验这一组条件，完成后会自动显示结果。')
  for (const id of locks) running.add(id)
  const log=recordExecution(ctx,key.identity,plan.task,'本机验证',projects)
  try {
    const signal = AbortSignal.timeout(120_000)
    const records:TrialRecord[] = []
    // Bound the automatic batch by distinct entries, not by AC count.
    // Shared files run once. Other conditions stay queued for the next pass.
    const entries=new Set<string>()
    const work=plans.filter(p=>{
      if (action.kind!=='automatic') return true
      const files=p.scenario?.binding && p.inputs.length ? [p.project+':'+p.scenario.binding.stamp] :
        p.inputs.map(file=>p.project+':'+file)
      if (entries.size && files.some(f=>!entries.has(f)) && new Set([...entries,...files]).size>8) return false
      for (const f of files) entries.add(f)
      return true
    })
    log(action.kind==='automatic'?'工程有更新，自动核对受测版本':'核对工程和依赖','running',work.length+' 条验收条件')
    const reused=work.filter(p=>p.scenario?.binding?.reused).length
    const generated=work.filter(p=>p.scenario?.binding && !p.scenario.binding.reused).length
    const sources=[generated?'生成 '+generated+' 条':'',reused?'复用 '+reused+' 条':'',
      work.length-generated-reused?'工程用例或服务场景 '+(work.length-generated-reused)+' 条':''].filter(Boolean)
    log('匹配验收条件和用例','running',sources.join(' · '))
    for (const project of new Set(work.map(p=>p.project))) {
      const batch = work.filter(p=>p.project===project)
      const tree = space.snapshots.get(project)!
      const local=batch.filter(p=>p.inputs.length)
      if (local.length) log('执行本机测试','running',local.length+' 条验收条件')
      const result = local.length ? await localRecheck(batch[0].root,tree.files,local.flatMap(p=>p.inputs),
        local.map(p=>({id:p.ac.id,cases:p.scenario?.scripts,program:p.scenario?.binding?.program})),signal,check) : undefined
      for (const p of batch) {
        const item = result?.get(p.ac.id)
        if (!item && (!p.profile || p.inputs.length || p.view.scope!=='真实服务')) conflict(stale)
        const state = item && item.state !== 'tested' ? item.state : p.view.scope==='真实服务' ? 'service' : 'ready'
        const entry=record(p,{state,cases:item?.cases,receipt:item?.digest??(state==='service' && p.profile ? hash(['queued',p.profile.stamp,p.snapshot]) : undefined),
          detail:state==='service'?(item?'本地检查已完成，已加入本机服务复验队列。':'已生成验证场景，正在准备真实服务。'):item!.detail})
        if (state==='service' && p.serviceGrant && p.task.stage!=='等待中')
          entry.local={grant:p.serviceGrant,attempts:0}
        if (action.kind==='run' && action.follow && previewableSelf(p.task) && p.task.stage!=='等待中')
          entry.follow=p.grant
        records.push(entry)
      }
    }
    await check()
    log('复核受测版本')
    const after = await inspect(await readableProjects(ctx,req),projects)
    if (after.plans.some((p,i)=>p.snapshot!==plans[i].snapshot || p.basis!==plans[i].basis ||
      p.view.following!==plans[i].view.following)) conflict(stale)
    const byClause=new Map(work.map(p=>[p.ac.id,p.scenario]))
    for (const row of records) collectCase(after.board,row,byClause.get(row.clause))
    ;(after.board.localTrials ??= []).push(...records)
    save(ctx,after.board)
    const ready=records.filter(r=>r.state==='ready').length
    const queued=records.filter(r=>r.state==='service').length
    const failed=records.length-ready-queued
    const summary=[ready?'通过 '+ready+' 条':'',queued?'待服务复验 '+queued+' 条':'',failed?'未通过或受阻 '+failed+' 条':''].filter(Boolean)
    log(queued?'已安排服务复验':'本机测试已回填',failed?'failed':'done',summary.join(' · '))
    return work.map(p=>p.ac.id)
  } catch (error) {
    if (error instanceof Error && error.message===stale) log('版本已变化，旧结果未采用','updated')
    else log('未完成本轮验证','failed','请在验收条件中查看当前结果')
    throw error
  } finally { for (const id of locks) running.delete(id) }
}
