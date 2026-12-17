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

export function locating(m: ChannelMatter, step: ChannelStep) {
  return step.write && (!step.gated || m.plan?.confirmation === 'confirmed') && !m.readOnly && !!step.projectId &&
    !m.scopes.some(s => s.assistantId === step.assistantId && s.projectId === step.projectId &&
      ['pending', 'approved', 'rejected', 'revoked'].includes(s.status)) && !currentTask(m, step)
}

export function hasStepProof(m: ChannelMatter, step: ChannelStep) {
  const task = currentTask(m, step)
  // Delivery of a development step can be proven by the writeback and verifier.
  // Independent checks and final acceptance still require their own evidence.
  if (step.write && !step.independent && task?.status === 'completed' && task.managed && !task.readOnly &&
      task.candidate === 'written' && task.validation?.verified && task.validation.checkedHead && task.changedFiles.length) return true
  const projects = requiredProofProjects(m, step)
  const assigned = m.checks.find(c => c.stepKey === step.key)
  return m.evidence.some(e => {
    if (assigned && assigned.id !== e.checkId) return false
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

/** Only an accepted, verifier-backed, unchanged revision can supply a dependent step. */
export function canConsumeCandidate(m: ChannelMatter, step: ChannelStep, path: string[] = []): boolean {
  if (path.includes(step.key) || step.projectChanged || !step.write || step.independent ||
      m.deliveries.length || m.deliveryAmbiguous || m.writeHolds?.length || m.takenOver ||
      ['terminated','stopping'].includes(m.status)) return false
  const t = currentTask(m,step)
  const v = t?.validation
  const ref = v?.snapshot
  if (!t || t.status !== 'completed' || !t.managed || t.readOnly ||
      !(t.candidate === 'candidate' || (t.candidate === 'written' && v?.checkedHead)) ||
      !v?.verified || v.failed || !ref || ref.stale || ref.sourceKind !== 'matter' || ref.sourceTaskId !== t.id ||
      ref.projectId !== step.projectId || t.projectId !== step.projectId || ref.sourceAttempt !== t.attempt ||
      !ref.allowedFiles.length || !v.checks.some(c => c.id.startsWith('verifier:')) || !v.checks.every(c =>
        (c.id.startsWith('manual:') || (c.id.startsWith('verifier:') && c.config)) && c.evidence && c.status === 'passed')) return false
  const receipt = m.receipts.find(r => r.batchId === t.batchId)
  const decision = receipt?.decisions[t.id]
  if (receipt?.status !== 'processed' || decision?.decision !== 'accepted' || decision.attempt !== t.attempt ||
      !m.scopes.some(s => s.assistantId === step.assistantId && s.projectId === step.projectId &&
        s.status === 'approved' && !s.withdrawnAt)) return false
  if (JSON.stringify(ref.upstreamSnapshotIds) !== JSON.stringify(t.upstreamSnapshotIds ?? [])) return false
  return ref.upstreamSnapshotIds.every(id => step.needs.some(key => {
    const before = m.plan?.steps.find(s => s.key === key)
    return !!before && currentTask(m,before)?.validation?.snapshot?.id === id &&
      canConsumeCandidate(m,before,[...path,step.key])
  }))
}

export function inputSnapshots(m: ChannelMatter, step: ChannelStep) {
  return step.needs.flatMap(key => {
    const before = m.plan?.steps.find(s => s.key === key)
    if (!before || !canConsumeCandidate(m,before)) return []
    const task = currentTask(m,before)!
    return task.candidate === 'candidate' ? [task.validation!.snapshot!] : []
  })
}

export function isStepVerified(m: ChannelMatter, step: ChannelStep) {
  return stepState(m, step) === '已核实'
}

/** A receipt confirms a particular attempt. A stale result never opens a dependent step. */
export function stepState(m: ChannelMatter, step: ChannelStep, path: string[] = []): string {
  if (path.includes(step.key)) return '依赖循环，请调整分工'
  if (step.projectChanged) return '工程已变化，请核对分工'
  const awaitingRules = step.gated && m.plan?.confirmation === 'required'
  if (awaitingRules && !step.independent) return '等待用户确认规则'
  const inputs = currentTask(m,step)?.upstreamSnapshotIds ?? []
  if (inputs.length && (m.takenOver || m.writeHolds?.length)) return '已暂停使用上游候选，请核对接管或停写范围'
  let usingCandidate = false
  for (const key of step.needs) {
    const before = m.plan?.steps.find(s => s.key === key)
    if (!before) return '缺少上游分工'
    const state = stepState(m, before, [...path, step.key])
    if (state.includes('循环')) return state
    if (state !== '已核实' || (step.independent && !hasStepProof(m, before))) {
      if (!canConsumeCandidate(m,before) || currentTask(m,before)?.candidate !== 'candidate') return '等待上游有效成果'
      if (before.projectId !== step.projectId && !m.home) return '跨仓候选需先确认 Home 成员'
      usingCandidate = true
    }
  }
  if (inputs.some(id => !step.needs.some(key => {
    const source = m.plan?.steps.find(s => s.key === key)
    return source && currentTask(m,source)?.validation?.snapshot?.id === id && canConsumeCandidate(m,source)
  }))) return '等待上游重新验证，原输入已过期'
  if (awaitingRules) return '等待用户确认规则'
  if (m.unavailableMemberIds.includes(step.assistantId)) return '成员不可用'
  const task = currentTask(m, step)
  if (task) {
    if (task.status === 'unverifiable' || task.status === 'timed_out' || task.status === 'interrupted') return '先核对原执行结果'
    if (!['failed','canceled','completed'].includes(task.status)) return '办理中'
    const receipt = m.receipts.find(r => r.batchId === task.batchId)
    const decision = receipt?.decisions[task.id]
    if (receipt?.status !== 'processed' || decision?.attempt !== task.attempt) return '待核对回执'
    if (step.write && task.readOnly && task.status === 'completed' && decision.decision === 'accepted') {
      if (m.readOnly || m.takenOver || m.writeHolds?.length || m.budget.blockReason) return '自动分工已暂停'
      return m.scopes.some(s => s.assistantId === step.assistantId && s.projectId === step.projectId && s.status === 'approved')
        ? '可派发' : '已定位，等待个人写入授权'
    }
    if (task.status !== 'completed' || decision.decision !== 'accepted') return step.pinned ? '请核对点名成员的未完成工作' : '待核对剩余工作与授权'
    // A different passing check must not mask a return. Reopen only the
    // responsible review, never a writer or an already superseded attempt.
    if (step.independent && !step.write && task.jobId && m.checks.some(check =>
      (check.status === 'returned' || check.status === 'stale') &&
      m.evidence.some(e => e.id === check.evidenceId && e.independent && e.assistantId === step.assistantId &&
        (e.jobId === task.jobId || (task.endedAt && e.at > task.endedAt))))) {
      if (m.takenOver || m.proposedGoal || m.writeHolds?.length || m.budget.blockReason) return '自动分工已暂停'
      return usingCandidate ? '候选已核对，等待写回和复验' : '可派发'
    }
    // An accepted review of a frozen candidate does not verify the eventual
    // checkout. Start one independent retest only after every input is written.
    if (step.independent && inputs.length) {
      if (usingCandidate) return '候选已核对，等待写回和复验'
      if (m.takenOver || m.proposedGoal || m.writeHolds?.length || m.budget.blockReason) return '自动分工已暂停'
      return hasStepProof(m, step) ? '已核实' : '可派发'
    }
    if (step.write && task.managed) {
      if (task.candidate === 'candidate') {
        if (task.validation?.failed) return '候选验证未通过'
        if (task.validation?.snapshot?.stale) return '候选依据已过期，待重新验证'
        if (task.validation?.verified) return usingCandidate ? '候选已验证，等待上游写回和复验' : '候选已验证，待人工写回'
        return '候选待验证和写回'
      }
      if (task.candidate !== 'written') return '待核对隔离成果'
      if (!task.validation?.verified) return '已写回，未验证'
      if (!task.validation.checkedHead) return '待复核写回文件和验证凭据'
    }
    const needsProof = step.independent || step.write || m.checks.some(c => c.stepKey === step.key) ||
      m.evidence.some(e => e.jobId === task.jobId && e.assistantId === step.assistantId)
    if ((step.write && task.readOnly) || (needsProof && !hasStepProof(m, step))) return '待补本次有效证据'
    return usingCandidate ? '等待上游写回和复验' : '已核实'
  }
  if (step.write && !locating(m, step) && (m.readOnly || !m.projectId || !m.scopes.some(s => s.assistantId === step.assistantId &&
    s.status === 'approved' && s.projectId === step.projectId))) return !m.projectId ? '等待采用主工程' : m.readOnly ? '只读限制' : '等待个人写入授权'
  if (step.assistantId === m.hostId) return !usingCandidate && hasStepProof(m, step) ? '已核实' : '主持兼任，待专业回报'
  if (m.takenOver || m.proposedGoal || m.hostUnavailable || m.writeHolds?.length || m.budget.blockReason) return '自动分工已暂停'
  return '可派发'
}

export function planGaps(m: ChannelMatter) {
  if (!m.plan) return []
  const gaps = m.plan.steps.map(s => stepState(m, s)).filter(s => s !== '已核实')
  if (m.plan.confirmation === 'required') gaps.unshift('等待用户确认规则')
  return [...new Set(gaps)]
}
