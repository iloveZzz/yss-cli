import { attemptFinished, type Work } from '@/services/acceptance-board'
import { activeManualWork, reviewedBySelf } from '@yss/protocol/acceptance-board'
import { expectedResult, isMethodColumn, requirementBody, resultChecks, verificationNeeds } from '@yss/protocol/acceptance-criteria'
import { observationIndex, type SpecEvidence } from '@yss/protocol/spec-reader'
import { canContinue, controlLabel, editionControl, hasPendingRequest, pausableRun as pausable, verificationCandidates } from '@/features/acceptance-board'
import type { Inspection, VerificationScenario, ProgressRun, ProgressTrial, ProgressView } from '@yss/protocol/board-progress'
import { exiting, isActive, needsDecision, phaseName, selectedScope, type outcomeRows, type ProgressIntent } from './delivery'

import { clauseCells } from '@/domains/markdown'
import type { Clause, Reader } from '@/services/spec-reader'
export { pausable }

export type Row = ReturnType<typeof outcomeRows>[number]
export type Action = { label:string; icon:'pause'|'play'|'inspect'|'verify'; intent:ProgressIntent }

const hasGapUpdate = (run:ProgressRun) => run.phase==='blocked' && run.blocker==='evidence' &&
  !!run.gapUpdate?.projects.length && !!run.currentTarget && !!run.token && !!run.config?.automatic &&
  !!run.config.verificationOnly && !run.needsDecision && !exiting(run)
export const canFillGap = (run:ProgressRun, work:Work|undefined) => hasGapUpdate(run) && canRecord(run, work)
export const recheckHeld = (run:ProgressRun) => !!run.precheckHold && canContinue(run)

export const experienceRole = (run:ProgressRun) => run.phase==='blocked' && run.blocker==='evidence' &&
  !run.testUpdate && !run.precheckHold && !run.needsDecision ? run.evidence.at(-1)?.experience : undefined

export const pendingMethod = (run:ProgressRun) => run.phase==='blocked' && run.blocker==='evidence' &&
  run.evidence.at(-1)?.stage==='核对验收方式'

export const findingLabel = (run:ProgressRun) => experienceRole(run)
  ? run.experienceRecorded ? '补充反馈' : '记录体验' : '记录实测'

export const attentionLabels = ['待决定','待复验','未通过','待体验','已记反馈','方式待核对','范围待核对']

export function progressLabel(run: ProgressRun) {
  if (exiting(run)) return '确认退出中'
  if (run.priorPass) return '上次通过 · 待核实'
  if (run.blocker==='receipt' && run.phase==='paused') return '待核实'
  if (run.precheckHold) return '待复验'
  if (needsDecision(run)) return '待决定'
  if (pendingMethod(run)) return '方式待核对'
  if (run.phase==='blocked' && run.gap==='environment' && run.blocker==='evidence') return '范围待核对'
  if (experienceRole(run)) return run.experienceRecorded ? '已记反馈' : '待体验'
  if (run.phase === 'blocked') {
    if (run.testUpdate==='unknown' && run.gap) return run.gap==='service' ? '缺服务证据' : '缺少证据'
    switch (run.blocker) {
      case 'changed': return run.testUpdate==='candidate' ? '可补验' : '待核对变更'
      case 'evidence': return run.gap==='service' ? '缺服务证据' : '缺少证据'
      case 'receipt': return '待核实'
      case 'interrupted': return '执行中断'
      case 'access': return '待授权'
    }
  }
  return phaseName(run)
}

export const manualWork = (row: Row) => !row.run && row.valid ? row.work.find(activeManualWork) : undefined

export function availableForVerification(row:Row, fact?:Inspection) {
  return row.valid && !row.run && !row.reviewed && !fact?.recheck && !fact?.reviewAvailable && (fact?.action === 'create' || fact?.action === 'resume') &&
    !manualWork(row)
}

export const reviewedLabel = '本人已核对 · 待补证'

// Both the reason overview and the requirement list describe the same work.
export function precheckLabels(rows:Row[], view?:ProgressView) {
  const inventory = new Map(view?.inspection?.map(item=>[item.clause,item]))
  const saved = new Set(view?.preparation?.awaitingReceiver?.map(item=>item.clause))
  const prepared = new Set(view?.preparation?.clauses)
  const labels = new Map<string,string>()
  for (const row of rows) {
    if (!row.valid || row.run) continue
    const id = row.c.id
    const manual = manualWork(row)
    if (row.trial) labels.set(id,trialLabels[row.trial])
    else if (row.recheck) labels.set(id,row.recheck === 'unavailable' ? '暂无法核实' : row.recheck === 'failed' ? '未通过' : '待复验')
    else if (manual) labels.set(id,manual.stage==='等待中' && manual.responsibility==='本人处理' ? '本人等待中' :
      manual.stage === '待确认' ? '待确认' : manual.stage === '待开始' ? '待开始' : row.measured ? '实测待核对' : '人工跟进')
    else if (!view) labels.set(id,row.outcome)
    else if (row.experience) labels.set(id,row.experience.recorded ? '已记反馈' : '待体验')
    else if (row.reviewed) labels.set(id,'实测已采信')
    else if (inventory.get(id)?.reviewAvailable) labels.set(id,'待采信')
    else if (inventory.get(id)?.reviewIssue) labels.set(id,inventory.get(id)?.action==='blocked' ? '待核实' : '待补验')
    else if (!availableForVerification(row,inventory.get(id))) labels.set(id,'需核对')
    else if (saved.has(id)) labels.set(id,view.receiver===null ? '待配置' : '已保留')
    else if (prepared.has(id)) labels.set(id,'历史准备')
    else labels.set(id,row.work.some(reviewedBySelf) ? reviewedLabel : '待验收')
  }
  return labels
}

export function scenarioSource(plan:VerificationScenario) {
  if (plan.kind==='experience') return (plan.role ?? '本人')+'体验'
  if (plan.kind==='uncovered') return '暂未自动验证'
  const scope=plan.kind==='local' ? '本地交互' : '真实服务'
  const mode=plan.via && ({
    label:'按条件编号关联', title:'按场景名称匹配', outcome:'按预期结果匹配',
    steps:'按操作和结果匹配', checklist:'按必验项组合', table:'用规格样例扩展参数化测试',
    reused:'复用已核实的用例', composed:'组合页面与服务测试', provider:'复用本机验证场景',
    generated:'按规格生成', library:'复用已验证用例',
  })[plan.via]
  if (plan.generated) return [mode,plan.generated.source,plan.generated.target+'用例',plan.count+' 组',plan.generated.assertions+' 项业务断言',
    plan.generated.saved && plan.via==='generated' ? '已收录到本机' : ''].filter(Boolean).join(' · ')
  return [scope,mode,plan.count>1 ? plan.count+' 个用例' : ''].filter(Boolean).join(' · ')
}

export const trialLabels = {
  ready:'待体验', available:'待验证', service:'服务实测中', failed:'未通过', reported:'已反馈问题', blocked:'复验受阻',
} as const

// Retain is a separate, non-executing command. A receiver appearing between
// render and click must not turn “保留待验” into permission to dispatch.
export function verificationAction(ids:string[], view:ProgressView, label:string, requirement?:string, single=false):Action {
  const saved = new Set(view.preparation?.awaitingReceiver?.map(i => i.clause))
  const held = ids.filter(id => saved.has(id))
  if (view.receiver === null) {
    const prepared = new Set(view.preparation?.clauses)
    const fresh = ids.filter(id => !prepared.has(id))
    if (!fresh.length)
      return {icon:'inspect',label:'配置频道',intent:{action:'channel'}}
    return {icon:'verify',label:'保留待验 '+fresh.length+' 条',intent:{action:'retain',scope:selectedScope(fresh,requirement),single}}
  }
  return {icon:'verify', label:held.length === ids.length ? '继续验收 '+ids.length+' 条' : label,
    intent:{action:'auto',scope:selectedScope(ids,requirement),verificationOnly:true,single}}
}

export function controlAction(runs:ProgressRun[], whole = true): Action | undefined {
  const control = editionControl(runs)
  if (!control) return
  const selected = control.runs
  return {icon:control.action==='pause' ? 'pause' : 'play', label:controlLabel(control,whole), intent:{action:control.action,runs:selected.map(r=>r.id)}}
}

export function editionActions(rows:Row[], view:ProgressView, whole = true, requirement?:string, narrowed = false) {
  const runs = rows.flatMap(row => row.run ? [row.run] : [])
  const work = new Map(rows.filter(row=>row.valid).map(row=>[row.c.id,row.work]))
  const {ids:fresh,continuing} = verificationCandidates(view,work,new Set(work.keys()))
  const control = controlAction(runs,whole)
  const pause = control?.icon==='pause' ? control : undefined
  const primary = ():Action | undefined => {
    if (control && !pause) return control
    // The running scope has a single primary control. Further choices
    // remain available through explicit selection.
    if (pause) return
    const ready = rows.flatMap(({run,work}) => run && hasGapUpdate(run) &&
      canRecord(run,work.find(t=>t.id===run.task && !t.deliveryHistory)) ? [run] : [])
    const attention = ready.find(r=>!r.precheckHold) ?? runs.find(r=>needsDecision(r) && r.renewal?.token) ??
      runs.find(needsDecision) ?? runs.find(r => r.phase === 'failed') ??
      runs.find(r => r.phase === 'blocked' && !r.priorPass && (r.precheckHold || r.blocker!=='evidence' && r.testUpdate!=='unknown')) ??
      runs.find(r => r.phase === 'paused')
    if (attention && ready.includes(attention)) {
      const group = attention.precheckHold ? [attention] :
        ready.filter(r=>!r.precheckHold && r.gapUpdate?.group===attention.gapUpdate?.group).slice(0,1000)
      return {icon:'inspect',label:attention.precheckHold ? '修复后复验 '+attention.clause : '核对补验 · '+group.length+' 条',
        intent:{action:'gap', runs:group.map(r=>r.id)}}
    }
    if (attention && recheckHeld(attention)) return {
      icon:'play',label:attention.currentTarget ? '按当前 Home 验收' : '修复后复验 '+attention.clause,
      intent:{action:'resume',runs:[attention.id]},
    }
    if (attention?.renewal?.token) {
      const related = attention.precheckHold ? [attention] :
        runs.filter(r => r.renewal?.token && !r.precheckHold && r.renewal.group === attention.renewal?.group).slice(0,1000)
      return { icon:'inspect', label:attention.precheckHold ? '修复后复验 '+attention.clause : related.length===1 ? '核对 '+attention.clause+' 委托' : '核对 '+related.length+' 条委托',
        intent:{action:'renew',runs:related.map(r => r.id)} }
    }
    if (fresh.length && (!whole || continuing || !runs.length)) {
      const label = !requirement ? '验收' : narrowed ? '验收当前范围' : fresh.length===rows.length ? '验收本需求' : '验收可办项'
      return verificationAction(fresh,view,label+' '+fresh.length+' 条',requirement)
    }
    if (attention?.blocker==='access' && attention.config?.automatic && attention.config.verificationOnly)
      return {icon:'inspect',label:'核对频道与成员',intent:{action:'channel'}}
    if (attention) return {
      icon:'inspect', label:attention.phase==='failed' ? '查看失败依据' : '查看 '+attention.clause+' 原因',
      intent:{action:'history',runs:[attention.id]},
    }
  }
  return { primary:primary(), pause, runs }
}

export const statusLabel = (run:ProgressRun) => isActive(run) && run.phase!=='queued' ? '执行中' : progressLabel(run)

export function statusCounts(runs:ProgressRun[]) {
  const counts = new Map<string,number>()
  for (const r of runs) {
    if (r.phase==='passed') continue
    const label = statusLabel(r)
    counts.set(label,(counts.get(label) ?? 0)+1)
  }
  return [...counts].map(([label,count])=>({label,count}))
}

function clauseText(value: string) {
  return value.replace(/!?\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/\*\*|\x60/g,'')
    .replace(/<br\s*\/?>/gi, '\n').replace(/&#96;/g, '\x60').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim()
}

export function verificationContext(c: Clause) {
  const cells = c.cells ?? clauseCells(c.summary.split('\n')[0])
  const field = (match: RegExp | ((name: string) => boolean)) => {
    const index = c.headers?.findIndex(label => typeof match==='function' ? match(label) : match.test(label)) ?? -1
    const value = cells?.[index]
    return value ? clauseText(value) : undefined
  }
  const needs = verificationNeeds(c)
  const points = expectedResult(c) ? resultChecks(c).map(clauseText) : []
  return { steps: field(/操作|场景步骤|前置条件|验证步骤/),
    boundary: [field(/边界|验收依据|实测要求|所属阶段|补充对照|^依据$/), field(/^验证范围$/), needs.environment]
      .filter(v => v && v !== '-' && v !== '—').join(' · '),
    invalid: needs.invalid, points, method: field(isMethodColumn) }
}

export function trialSummary(trial:ProgressTrial) {
  const project = trial.total - (trial.service ?? 0) - trial.partial
  return [
    trial.service===undefined || !trial.total ? trial.total+' 个用例' : '',
    trial.service && trial.service+' 个服务用例',
    trial.service!==undefined && project>0 && project+' 个工程用例',
    trial.partial && '局部证据 '+trial.partial,
    trial.failed && '失败 '+trial.failed,
    trial.skipped && '跳过 '+trial.skipped,
  ].filter(Boolean).join(' · ')
}

export function coverage(run:ProgressRun) {
  // Only the contiguous checks for the most recent verdict belong together.
  const last=run.evidence.at(-1)
  if (last && ['Home 验收','修复后复验','检查测试目录'].includes(last.stage) && !pausable(run)) {
    const checks=new Set<number>(), cases=new Set<string>()
    for (let i=run.evidence.length-2;i>=0;i--) {
      const e=run.evidence[i]
      if (!e.check || e.combination!==last.combination) break
      checks.add(e.check.index)
      if (e.check.caseKey) cases.add(e.check.caseKey)
    }
    const missing=last.missing?.length ?? 0
    // Citation count and approval are different. A partially observed
    // expectation may be cited even when the reviewer withholds a verdict.
    if (checks.size || missing) return {cases:cases.size, count:checks.size, missing,
      ratio:last.result==='passed' || last.experience || missing ? checks.size+'/'+(checks.size+missing) : undefined,
      remaining:last.missingText?.join('、')}
  }
}

export function observationSummary(run:ProgressRun) {
  const seen=coverage(run)
  if (seen) return [
    seen.count && run.jobs.at(-1)?.sharedFrom && '与 '+run.jobs.at(-1)!.sharedFrom+' 共用实测',
    run.testUpdate && '上次核对', seen.cases && seen.cases+' 个对应用例',
    seen.count && (seen.ratio ? seen.ratio+' 项有实测引用' : run.phase==='failed' ? '发现实测反例' : '已有实测引用，仍需核实'),
    seen.missing && (seen.remaining ? '仍缺 '+seen.remaining : '缺 '+seen.missing+' 项实测依据'),
  ].filter(Boolean).join(' · ')
  const trial = run.evidence.findLast(e=>e.trial?.total && e.receipt)?.trial
  if (trial) return (trial.reused ? '复用上次实测' : '最近实测')+' · '+trialSummary(trial)
  const pending = run.evidence.filter(e=>e.result==='unverified').length
  if (pending) return '暂无可核验的用例回执'
  const jobs = run.jobs.filter(j=>j.job && j.status==='completed').length
  if (jobs && !run.evidence.some(e=>e.receipt)) return '已完成 '+jobs+' 个作业，尚无可核验的实测回执。'
}

export function precheckSummary(rows:Row[]) {
  const runs = rows.flatMap(row=>row.run ? [row.run] : [])
  if (!runs.length || runs.some(r=>!r.config?.verificationOnly || r.needsDecision || r.precheckHold ||
      r.gapUpdate || r.renewal?.token || exiting(r) || r.phase!=='passed' && !r.priorPass &&
      r.blocker!=='evidence' && !r.testUpdate)) return
  const candidates=runs.filter(r=>r.testUpdate==='candidate')
  if (candidates.length) return '发现 '+(candidates.length===1 ? candidates[0].clause : candidates.length+' 条')+' 的测试变更，补验沿用原任务。'
  const unresolved=runs.filter(pendingMethod)
  if (unresolved.length) return unresolved.length+' 条验收方式待核对，请确认需要的实测或体验。'
  const gaps=runs.filter(r=>!experienceRole(r) && (r.blocker==='evidence' || r.testUpdate==='unknown' && r.gap))
  const feedback=runs.filter(r=>experienceRole(r) && !r.experienceRecorded)
  // An earlier pass on the same requirement is not an assistant start in
  // the batch that produced the pending experience.
  const latest=feedback.length===1 ? feedback[0] : runs.slice().sort((a,b)=>b.updated.localeCompare(a.updated))[0]
  const batch=latest.events?.at(-1)?.batch
  const cited=runs.filter(r=>batch && r.events?.at(-1)?.batch===batch && !r.priorPass && !r.testUpdate &&
    !r.jobs.at(-1)?.structured && r.jobs.at(-1)?.job && coverage(r)?.count)
  const jobs=new Set(cited.map(r=>r.jobs.at(-1)!.job)).size
  const together=jobs<cited.length ? jobs+' 次助手核验，'+cited.length+' 条分别取证。' : ''
  const question=feedback.length===1 ? feedback[0].clause+' 待'+experienceRole(feedback[0])+'按预期体验。'
    : feedback.length ? feedback.length+' 条待指定人员体验。' : ''
  const rechecked=runs.filter(r=>r.phase==='passed' && r.evidence.some(e=>e.missing?.length) && coverage(r)?.count)
    .sort((a,b)=>b.updated.localeCompare(a.updated))[0]
  const partial=gaps.find(r=>!r.testUpdate && coverage(r)?.count && coverage(r)?.missing)
  const change=together+question || (rechecked ? rechecked.clause+' 补验通过，已覆盖 '+coverage(rechecked)!.ratio+' 项。'
    : partial ? partial.clause+' 已有 '+coverage(partial)!.ratio+' 项实测引用。' : '')
  if (!gaps.length || feedback.length) return change || undefined
  const finished=rows.every(row=>row.run || manualWork(row) || row.work.some(reviewedBySelf))
  return (change || (finished ? '本轮已查完。' : ''))+gaps.length+' 条缺证，已留在原任务，无需重复交办。'
}

export function canRecord(run:ProgressRun, work?:Work) {
  return !!work && !work.shared && !work.personal && !work.hidden && !work.unsynced && !work.blocked && !work.dispatchRequest &&
    (run.taskRevision===undefined || run.taskRevision===work.revision) &&
    !work.originLink && !work.remoteOrigin && !work.deliveryHistory && !hasPendingRequest(work) &&
    work.stage!=='已结束' && !work.attempts.some(a=>!attemptFinished(a.status)) && !work.delivery?.some(d=>d.status==='running') &&
    !exiting(run) && ['blocked','failed','paused'].includes(run.phase) && run.blocker!=='receipt' &&
    work.delivery?.some(d=>d.run===run.id && d.version===work.scope?.version && d.clause===run.clause &&
      ['blocked','failed','paused'].includes(d.status))
}

// One review must cover a single unchanged group. Only an explicit, single
// recheck may include a held counterexample.
export function canReview(mode:'gap'|'renew', runs:ProgressRun[], tasks:Work[]) {
  if (!runs.length || runs.length>1000) return false
  const group = mode==='gap' ? runs[0].gapUpdate?.group : runs[0].renewal?.group
  return !!group && runs.every(r=>{
    const task = tasks.find(t=>t.id===r.task)
    if (!r.token || (r.precheckHold && runs.length>1) || (r.taskRevision!==undefined && task?.revision!==r.taskRevision)) return false
    return mode==='gap' ? canFillGap(r,task) && r.gapUpdate?.group===group :
      r.renewal?.group===group && !!r.renewal.token
  })
}

export function precheckNote(run:ProgressRun, work?:Work, heldOnly=false) {
  if (!work?.scope || work.id!==run.task || work.hidden || work.unsynced || work.shared || work.deliveryHistory) return
  const version = work.scope.version
  const match = work.log.findLast(l => l.finding?.run===run.id && l.finding.version===version && l.finding.clause===run.clause &&
    (!heldOnly || (l.finding.category==='counterexample' && l.at>=run.updated)))
  if (match?.finding) {
    const label = match.finding.category==='counterexample' ? '预验收反例' : match.at<run.updated ? '历史观察' :
      experienceRole(run) ? '体验反馈' : '补充实测'
    return { label, text:match.finding.observation, at:match.at, recorded:true, category:match.finding.category }
  }
  if (heldOnly) return
  // Preserve a previous manual task update as context only. Never infer a verdict from prose.
  if (work.scope.clauses.length!==1 || work.scope.clauses[0]!==run.clause) return
  const manual = work.log.findLast(l=>!l.delivery)
  if (!manual || manual.by!==work.owner || !manual.label.startsWith('等待中 · ')) return
  if (work.log.some(l=>l.delivery?.run===run.id && l.delivery.version===version && l.at<=manual.at))
    return { label:'任务说明', text:manual.label.slice('等待中 · '.length), at:manual.at, recorded:false }
}

// A later measurement adds context. Only a deliberate recheck can clear a hold.
export function precheckNotes(run:ProgressRun, work?:Work) {
  const latest = precheckNote(run,work)
  const held = run.precheckHold && latest?.category==='observation' && precheckNote(run,work,true)
  return held && latest ? [held,latest] : latest ? [latest] : []
}

// Only the operator's explicit, current observation can be promoted in place.
// A task description, an old result or a model response is context only.
export function promotableObservation(run:ProgressRun, work?:Work) {
  if (!run.token || run.precheckHold || !canRecord(run,work) || !work) return
  const note = precheckNote(run,work)
  if (note?.category!=='observation' || note.at<run.updated || !note.text.trim()) return
  return { token:run.token, revision:work.revision, observation:note.text }
}

export function ruleSection(text: string) {
  return /^\[查看完整规则与例外\]\(#([^()\s]+)\)。?$/m.exec(text)?.[1]
}

export function describe(c: Clause) {
  const cells = c.cells ?? clauseCells(c.summary.split('\n')[0])
  const goal = c.headers?.findIndex(text => /业务目标|业务规则|业务结果|可观察结果|预期结果|需求描述|业务描述/.test(text)) ?? -1
  const compact = (text:string) => text.replace(/[\s*\x60：:]/g,'')
  const omit = [c.id, c.title, c.id + c.title].map(compact)
  const result = expectedResult(c)
  const text = result ?? (cells?.[goal] || cells?.find((cell,index) =>
    cell && !omit.includes(compact(cell)) && !/依据|来源|编号|关联/.test(c.headers?.[index] ?? '') &&
    !/^FR-[\w-]+$/.test(cell)) || (!cells ? (c.id.startsWith('FR-') ? requirementBody(c) : c.summary) : ''))
  if (omit.includes(compact(text))) return ''
  if (!c.id.startsWith('FR-')) return clauseText(text)
  // The conditions below the description already include every shared row.
  return clauseText(text.split('\n').filter(line => !/^\s*\|[\s|:-]+\|\s*$/.test(line) &&
      !/^(?:\*\*共享验收\*\*\s*|共享条件见)\[(?:AC-|AV-AC)/.test(line) &&
      !/^#### 验收条件\s*$/.test(line) && !ruleSection(line))
    .map(line => line.replace(/^(?:#{2,6}|>)\s+/, '').replace(/^\|\s*(.*)\s*\|$/, '$1').replace(/\s+\|\s+/g, ' · '))
    .join('\n'))
}

// A source observation is a lead only, never an execution receipt. Only an
// explicitly linked fact for this exact specification revision can appear here.
export function supplements(reader: Reader, rows:Row[]) {
  const index = observationIndex(reader)
  const result = new Map<string,SpecEvidence[]>()
  for (const {valid,c} of rows) {
    const refs = valid && index.get(c.id)
    if (!refs) continue
    const facts = [...refs.values()].filter(fact=>
      /^(?:原件标注 · )?(?:独立补验|补验发现|独立反例|预验收|supplement|counterexample)$/i.test(fact.kind ?? ''))
    if (facts.length) result.set(c.id,facts)
  }
  return result
}

export function editionState(runs:ProgressRun[], total:number, reviewed=0) {
  const workers = runs.filter(exiting)
  if (workers.some(r=>r.exitUnknown)) return '已停止派发，退出待核实'
  if (workers.length) {
    const jobs = new Set(workers.flatMap(r=>r.jobs.filter(j=>!attemptFinished(j.status) && j.job).map(j=>j.job)))
    return jobs.size ? '已停止派发，等待 '+jobs.size+' 个作业退出' : '已停止派发，正在确认退出'
  }
  const active = runs.filter(pausable)
  if (active.length) {
    const step = active.find(r=>isActive(r) && r.phase!=='queued')
    if (!step) return active.some(r=>r.phase==='queued') ? '已登记，正在排队' : progressLabel(active[0])
    const task=step.reason?.startsWith('正在') && step.reason.length<70 ? step.reason.replace(/。$/,'') : progressLabel(step)
    return step.clause+' · '+task
  }
  if (runs.some(r=>r.phase==='paused')) {
    if (runs.some(r=>r.jobs.some(j=>j.job && !attemptFinished(j.status)) || r.blocker==='receipt')) return '已暂停，退出待核实'
    return '已暂停，后台无作业'
  }
  if (reviewed && reviewed + runs.length === total && runs.every(r=>r.phase==='passed'))
    return '本版实测已通过 · 工程采信 '+reviewed+' 条'
  if (runs.length===total && total && runs.every(r=>r.phase==='passed')) return '有效验收条件均已通过'
  if (runs.length && runs.every(r=>r.phase==='stopped')) return '已撤销'
  if (runs.some(r=>r.phase==='failed')) return '已发现未通过项'
  if (runs.some(r=>r.blocker==='changed')) return '受测内容有变更'
  if (runs.some(needsDecision)) return '有委托待核对'
  if (runs.some(r=>r.precheckHold)) return '有反例待复验'
  if (runs.some(pendingMethod)) return '有验收方式待核对'
  if (runs.some(r=>experienceRole(r))) return '有验收条件待体验确认'
  if (runs.some(r=>r.blocker==='evidence')) return runs.length===total ? '本轮已查完，等待新证据' : '已核对 '+runs.length+' 条，部分待补证'
  return runs.length ? '当前进度' : '自动验收未开始'
}

export function nextStep(run?: ProgressRun) {
  if (!run) return '核对已有工作和可用证据。'
  if (pendingMethod(run)) return '请在规格中明确实测或体验方式。'
  if (experienceRole(run)) return run.experienceRecorded ? '反馈已留在原任务，等待确认。' :
    '请'+experienceRole(run)+'按本条预期体验并记录实际结果。'
  if (run.priorPass) return '可回看原始回执，当前通过数不含本条。'
  if (exiting(run)) return '确认原作业退出后才能继续。'
  if (run.phase==='stopped') return '保留原作业和已有证据。'
  if (run.blocker==='receipt') return '核实原回执，避免重复派发。'
  if (run.precheckHold && (run.renewal?.token || hasGapUpdate(run) || recheckHeld(run))) return '本条不随整组接续。修复后可单独复验。'
  if (run.precheckHold && run.blocker==='access') return '原委托无法核实。请先核对频道和工程范围，再单独复验本条。'
  if (run.precheckHold && run.blocker==='evidence') return '已保留反例，等待受测内容更新或补充证据。'
  if (run.phase==='paused') return '先核对原作业与回执，再补查未覆盖的条件。'
  if (run.testUpdate==='candidate') return '发现同编号的测试变更，可在原任务补验。'
  if (run.testUpdate==='unknown') return run.blocker==='access' ? '保留历史缺口，原授权已失效。' : '暂未定位到本条的新依据，可从原记录单独核对。'
  if (run.blocker==='changed') return '核对受测输入，保留有效观察，复验受影响的部分。'
  if (run.blocker==='interrupted') return '续办前先确认原作业已结束，保留已有证据。'
  if (run.renewal?.token) return '沿用原分工继续验收，或只核对本条。'
  if (run.blocker==='access') return '核对频道与工程授权。'
  if (hasGapUpdate(run)) return '上次实测后工程已有变化。可按当前 Home 补验，不重跑其他条款。'
  if (run.blocker==='evidence') return run.gap==='service' ? '等待真实服务证据。' : '等待新证据，无需重复交办。'
  if (run.phase==='failed') return '保留反例，修复后复验相同场景。'
  if (pausable(run)) return '结果会自动更新。'
  return ''
}
