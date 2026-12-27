import { attemptFinished } from '@/services/acceptance-board'
import { editionControl, pausableRun as pausable } from '@/features/acceptance-board'
import type { Inspection, ProgressRun, ProgressView } from '@yss/protocol/board-progress'
import { exiting, isActive, needsDecision, phaseNames, selectedScope, type outcomeRows, type ProgressIntent } from './delivery'

import { clauseCells } from '@/domains/markdown'
import type { Clause, Reader } from '@/services/spec-reader'
export { pausable }

export type Row = ReturnType<typeof outcomeRows>[number]
export type Action = { label:string; icon:'pause'|'play'|'inspect'|'verify'; intent:ProgressIntent }

export function progressLabel(run: ProgressRun) {
  if (exiting(run)) return '确认退出中'
  if (run.blocker==='receipt' && run.phase==='paused') return '待核实'
  if (needsDecision(run)) return '待决定'
  if (run.phase === 'blocked') {
    switch (run.blocker) {
      case 'changed': return '待核对变更'
      case 'evidence': return run.gap==='service' ? '缺服务证据' : '缺少证据'
      case 'receipt': return '待核实'
      case 'interrupted': return '执行中断'
      case 'access': return '待授权'
    }
  }
  return phaseNames[run.phase]
}

export function availableForVerification(row:Row, fact?:Inspection) {
  return row.valid && !row.run && (fact?.action === 'create' || fact?.action === 'resume') &&
    !row.work.some(w => !w.deliveryHistory && w.stage !== '已结束' &&
      (w.responsibility === '本人处理' || w.executor === 'human'))
}

export function controlAction(runs:ProgressRun[], whole = true): Action | undefined {
  const control = editionControl(runs)
  if (!control) return
  const selected = control.runs
  const verify = selected.every(r => r.config?.verificationOnly)
  const pause = control.action==='pause'
  const label = pause ? (whole && selected.length===runs.filter(pausable).length ? '暂停本版' : '暂停 '+selected.length+' 条') :
    selected.some(r=>r.currentTarget) ? '按当前 Home 验收' :
    verify ? (whole ? '继续本版验收' : '继续验收 '+selected.length+' 条') : '继续原委托 '+selected.length+' 条'
  return {icon:pause ? 'pause' : 'play', label, intent:{action:control.action,runs:selected.map(r=>r.id)}}
}

export function editionActions(rows:Row[], view:ProgressView, whole = true) {
  const inventory = new Map(view.inspection?.map(item => [item.clause,item]))
  const runs = rows.flatMap(row => row.run ? [row.run] : [])
  const fresh = rows.filter(row => availableForVerification(row,inventory.get(row.c.id))).slice(0,1000).map(row => row.c.id)
  const develop = fresh.filter(id=>!view.preparation?.verificationOnly?.includes(id))
  const control = controlAction(runs,whole)
  const primary = ():Action | undefined => {
    if (control || runs.some(exiting)) return control
    if (fresh.length) return {
      icon:'verify', label:whole && fresh.length===rows.length ? '验收本版' : '验收 '+fresh.length+' 条',
      intent:{action:'auto',scope:selectedScope(fresh),verificationOnly:true},
    }
    const attention = runs.find(needsDecision) ?? runs.find(r => r.phase === 'failed') ??
      runs.find(r => r.phase === 'blocked') ?? runs.find(r => r.phase === 'paused')
    if (attention) return {
      icon:'inspect', label:attention.phase==='failed' ? '查看失败依据' : attention.blocker==='evidence' ? '查看证据缺口' : '查看原因',
      intent:{action:'history',runs:[attention.id]},
    }
  }
  return { primary:primary(), fresh, develop, runs }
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

export function describe(c: Clause) {
  const cells = c.cells ?? clauseCells(c.summary.split('\n')[0])
  const goal = c.headers?.findIndex(text => /业务目标|业务规则|业务结果|可观察结果|预期结果|需求描述|业务描述/.test(text)) ?? -1
  const compact = (text:string) => text.replace(/[\s*\x60：:]/g,'')
  const omit = [c.id, c.title, c.id + c.title].map(compact)
  const text = cells?.[goal] || cells?.find((cell,index) =>
    cell && !omit.includes(compact(cell)) && !/依据|来源|编号|关联/.test(c.headers?.[index] ?? '') &&
    !/^FR-[\w-]+$/.test(cell)) || (!cells ? c.summary : '')
  if (omit.includes(compact(text))) return ''
  return text.replace(/!?\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/\*\*|\x60/g,'').trim()
}

// A source observation is a lead only, never an execution receipt. Only an
// explicitly linked fact for this exact specification revision can appear here.
export function supplements(reader: Reader, rows:Row[]) {
  const current = new Map(rows.filter(r=>r.valid).map(row=>[row.c.id,row]))
  const keys = new Set<string>()
  return reader.evidence.flatMap(fact => {
    if (!reader.version || fact.version!==reader.version || !fact.stages.includes('verification') ||
        !fact.observation.trim() || !fact.scenario || !fact.environment ||
        !/^(?:原件标注 · )?(?:独立补验|补验发现|独立反例|预验收|supplement|counterexample)$/i.test(fact.kind ?? '')) return []
    return fact.clauses.flatMap(id=>{
      const row = current.get(id)
      const key = JSON.stringify([id,fact.id])
      if (!row || keys.has(key)) return []
      keys.add(key)
      return [{key,row,fact}]
    })
  })
}

export function editionState(runs:ProgressRun[], total:number) {
  const workers = runs.filter(exiting)
  if (workers.some(r=>r.exitUnknown)) return '已停止派发，退出待核实'
  if (workers.length) {
    const jobs = new Set(workers.flatMap(r=>r.jobs.filter(j=>!attemptFinished(j.status) && j.job).map(j=>j.job)))
    return jobs.size ? '已停止派发，等待 '+jobs.size+' 个作业退出' : '已停止派发，正在确认退出'
  }
  const active = runs.filter(pausable)
  if (active.length) {
    const step = active.find(r=>isActive(r) && r.phase!=='queued')
    if (!step) return active.some(r=>r.phase==='queued') ? '已接手，正在排队' : '等待验收环境'
    const task=step.reason?.startsWith('正在检查 ') && step.reason.length<70 ? step.reason.replace(/。$/,'') : progressLabel(step)
    return step.clause+' · '+task
  }
  if (runs.some(r=>r.phase==='paused')) {
    if (runs.some(r=>r.jobs.some(j=>j.job && !attemptFinished(j.status)) || r.blocker==='receipt')) return '已暂停，退出待核实'
    return '已暂停，后台无作业'
  }
  if (runs.length===total && total && runs.every(r=>r.phase==='passed')) return '本版验收通过'
  if (runs.length && runs.every(r=>r.phase==='stopped')) return '已撤销'
  if (runs.some(r=>r.phase==='failed')) return '已发现未通过项'
  if (runs.some(r=>r.blocker==='changed')) return '受测内容有变更'
  if (runs.some(r=>r.blocker==='evidence')) return '等待补充证据'
  return runs.length ? '当前进度' : '尚未开始'
}

export function nextStep(run?: ProgressRun) {
  if (!run) return '核对已有工作和可用证据。'
  if (exiting(run)) return '确认原作业退出后才能继续。'
  if (run.phase==='stopped') return '保留原作业和已有证据。'
  if (run.blocker==='receipt') return '核实原回执，避免重复派发。'
  if (run.phase==='paused') return '先核对原作业与回执，再补查未覆盖的条件。'
  if (run.blocker==='changed') return '核对受测输入，保留有效观察，复验受影响的部分。'
  if (run.blocker==='interrupted') return '续办前先确认原作业已结束，保留已有证据。'
  if (run.blocker==='access') return '核对频道与工程授权。'
  if (run.blocker==='evidence') return run.gap==='service' ? '等待真实服务证据，模拟结果不计为通过。' : '保留局部结果，等待新的有效证据。'
  if (run.phase==='failed') return '保留反例，修复后复验相同场景。'
  if (pausable(run)) return '结果会自动更新。'
  return ''
}
