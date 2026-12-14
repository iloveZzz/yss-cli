import type { ChannelMatter } from './bot-matter.js'

export type ChannelPlan = NonNullable<ChannelMatter['plan']>
export type ChannelStep = ChannelPlan['steps'][number]

export function currentTask(m: ChannelMatter, step: ChannelStep) {
  const last = m.tasks.findLast(task => task.calleeAssistantId === step.assistantId && !step.priorTasks.includes(task.id))
  if (!last) return
  // A delayed snapshot of a previous attempt must not replace a newer result.
  return m.tasks.reduce((latest, task) => task.id === last.id && task.attempt > latest.attempt ? task : latest, last)
}

export function requiredProofProjects(m: ChannelMatter, step: ChannelStep) {
  const projects = new Set<string>()
  if (step.projectId) projects.add(step.projectId)
  if (step.independent) {
    for (const key of step.needs) {
      const upstream = m.plan?.steps.find(s => s.key === key)
      if (upstream?.projectId) projects.add(upstream.projectId)
    }
  }
  return [...projects]
}

function hasProof(m: ChannelMatter, step: ChannelStep) {
  const task = currentTask(m, step)
  const projects = requiredProofProjects(m, step)
  return m.evidence.some(e => {
    if (e.assistantId !== step.assistantId || !e.passed || e.stale || e.unavailable?.length ||
        (step.independent && !e.independent) || (e.projectId ?? '') !== step.projectId ||
        !e.jobId || !e.dependsOn.length || step.excludedEvidence?.includes(e.id)) return false
    // An explicit follow-up can supply missing proof, but a prior attempt cannot.
    if (task && task.jobId !== e.jobId) {
      const followUp = m.rounds.find(r => r.jobId === e.jobId)
      if (!followUp || followUp.delegationId || followUp.assistantId !== step.assistantId ||
          !task.endedAt || followUp.startedAt < task.endedAt || followUp.status !== 'completed') return false
    }
    const check = m.checks.find(c => c.id === e.checkId && c.evidenceId === e.id)
    return check?.status === 'passed' && !check.needsSources &&
      projects.every(project => e.dependsOn.includes(project)) &&
      e.dependsOn.every(key => !!e.versions[key] && e.versions[key] === m.versions[key])
  })
}

/** A receipt confirms a particular attempt. A stale result never opens a dependent step. */
export function stepState(m: ChannelMatter, step: ChannelStep, path: string[] = []): string {
  if (path.includes(step.key)) return '依赖循环，请调整分工'
  if (step.projectChanged) return '工程已变化，请核对分工'
  const awaitingRules = step.gated && m.plan?.confirmation === 'required'
  if (awaitingRules && !step.independent) return '等待用户确认规则'
  for (const key of step.needs) {
    const before = m.plan?.steps.find(s => s.key === key)
    if (!before) return '缺少上游分工'
    const state = stepState(m, before, [...path, step.key])
    if (state.includes('循环')) return state
    if (state !== '已核实' || (step.independent && !hasProof(m, before))) return '等待上游有效成果'
  }
  if (awaitingRules) return '等待用户确认规则'
  if (m.unavailableMemberIds.includes(step.assistantId)) return '成员不可用'
  const task = currentTask(m, step)
  if (task) {
    if (task.status === 'unverifiable' || task.status === 'timed_out' || task.status === 'interrupted') return '先核对原执行结果'
    if (!['failed','canceled','completed'].includes(task.status)) return '办理中'
    const receipt = m.receipts.find(r => r.batchId === task.batchId)
    const decision = receipt?.decisions[task.id]
    if (receipt?.status !== 'processed' || decision?.attempt !== task.attempt) return '待核对回执'
    if (task.status !== 'completed' || decision.decision !== 'accepted') return step.pinned ? '请核对点名成员的未完成工作' : '待核对剩余工作与授权'
    const needsProof = step.independent || step.write || m.evidence.some(e => e.jobId === task.jobId && e.assistantId === step.assistantId)
    if ((step.write && task.readOnly) || (needsProof && !hasProof(m, step))) return '待补本次有效证据'
    return '已核实'
  }
  if (step.write && (m.readOnly || !m.projectId || !m.scopes.some(s => s.assistantId === step.assistantId &&
    s.status === 'approved' && s.projectId === step.projectId))) return !m.projectId ? '等待采用主工程' : m.readOnly ? '只读限制' : '等待个人写入授权'
  if (step.assistantId === m.hostId) return hasProof(m, step) ? '已核实' : '主持兼任，待专业回报'
  if (m.takenOver || m.proposedGoal || m.hostUnavailable || m.writeHolds?.length || m.budget.blockReason) return '自动分工已暂停'
  return '可派发'
}

export function planGaps(m: ChannelMatter) {
  if (!m.plan) return []
  const gaps = m.plan.steps.map(s => stepState(m, s)).filter(s => s !== '已核实')
  if (m.plan.confirmation === 'required') gaps.unshift('等待用户确认规则')
  return [...new Set(gaps)]
}
