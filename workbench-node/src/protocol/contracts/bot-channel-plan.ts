import type { ChannelMatter } from './bot-matter.js'

export type ChannelPlan = NonNullable<ChannelMatter['plan']>
export type ChannelStep = ChannelPlan['steps'][number]

export function currentTask(m: ChannelMatter, step: ChannelStep) {
  const last = m.tasks.findLast(task => task.calleeAssistantId === step.assistantId && !step.priorTasks.includes(task.id))
  if (!last) return
  // A delayed snapshot of a previous attempt must not replace a newer result.
  return m.tasks.reduce((latest, task) => task.id === last.id && task.attempt > latest.attempt ? task : latest, last)
}

/** A returned read-only inspection can be acknowledged by the user. Never
 * replay an implementation or infer a grant from the user's message. */
export function returnedInspections(m: ChannelMatter) {
  if (!m.plan || m.status !== 'blocked' || m.readOnly || m.proposedGoal || m.deliveryAmbiguous || m.deliveries.length ||
      m.takenOver || m.deferred || m.hostUnavailable || m.checkingSources || m.sourceChange || m.writeHolds?.length ||
      m.budget.blockReason || m.plan.confirmation === 'required' || m.rounds.some(r => !r.endedAt) ||
      m.tasks.some(t => !['completed','failed','canceled'].includes(t.status)) ||
      m.receipts.some(r => !['processed','aborted'].includes(r.status))) return []
  return m.plan.steps.flatMap(step => {
    if (!step.write || step.readOnly || step.independent || step.projectChanged || step.remaining ||
        m.unavailableMemberIds.includes(step.assistantId) || m.revokedRecipientIds?.includes(step.assistantId)) return []
    const task = currentTask(m, step)
    if (!task?.readOnly || task.status !== 'completed' || task.changedFiles.length || task.candidate ||
        task.projectId !== step.projectId || m.tasks.some(t => t.calleeAssistantId === step.assistantId &&
          !step.priorTasks.includes(t.id) && !t.readOnly)) return []
    const receipt = m.receipts.find(r => r.batchId === task.batchId)
    const decision = receipt?.decisions[task.id]
    if (receipt?.status !== 'processed' || decision?.attempt !== task.attempt || decision.decision !== 'returned') return []
    const scopes = m.scopes.filter(s => s.assistantId === step.assistantId && s.projectId === step.projectId &&
      s.status === 'approved' && !s.withdrawnAt)
    return scopes.length ? [{ step, task, scopes, reason: decision.reason }] : []
  })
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

/** Manual handoff is limited to unstarted or explicitly returned work. */
export function handoffIssue(m: ChannelMatter, step: ChannelStep) {
  if (step.assistantId === m.hostId) return '主持人的工作请通过移交主持办理。'
  if (step.projectChanged || m.proposedGoal || m.deliveries.length || m.deliveryAmbiguous || m.writeHolds?.length ||
      m.hostUnavailable || m.checkingSources || m.status === 'signoff') return '请先核对工程、目标、停写或交付状态。'
  if (m.rounds.some(r => !r.endedAt || ['running','waiting','unverifiable'].includes(r.status)) ||
      m.tasks.some(t => !['completed','failed','canceled'].includes(t.status)) ||
      m.receipts.some(r => !['processed','aborted'].includes(r.status))) return '仍有工作在途或停止结果未知，请先核对原回执。'
  if (m.scopes.some(s => s.assistantId === step.assistantId && ['pending','approved'].includes(s.status)))
    return '先处理或撤销原成员的写入许可。'
  if (stepState(m, step) === '已核实' ||
      m.plan?.steps.some(s => s.needs.includes(step.key) && currentTask(m, s))) return '成果已核实或存在下游工作，请核对已采纳部分。'
  const task = currentTask(m, step)
  if (!task) return
  const receipt = m.receipts.find(r => r.batchId === task.batchId)
  const result = receipt?.decisions[task.id]
  if (!task.endedAt || receipt?.status !== 'processed' || result?.attempt !== task.attempt || result.decision !== 'returned')
    return '请先确认原执行已结束，并退回尚未完成的部分。'
  if (task.candidate && !['written','discarded'].includes(task.candidate)) return '请先核对原成员的候选修改。'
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
// A reviewer can identify a broken upstream only when exactly one authorized
// writer owns the affected input. The reviewer remains read-only.
export function reviewFailure(m: ChannelMatter, step: ChannelStep) {
  if (!m.plan || !step.write || step.independent || step.readOnly || step.remaining || step.projectChanged ||
      m.takenOver || m.readOnly || m.writeHolds?.length || m.deferred || m.proposedGoal || m.sourceChange ||
      m.budget.blockReason || m.deliveryAmbiguous || m.deliveries.length || m.plan.confirmation === 'required' ||
      m.rounds.some(r => r.pendingPaths?.length) || !m.scopes.some(s => s.status === 'approved' &&
        !s.withdrawnAt && s.projectId === step.projectId && s.assistantId === step.assistantId)) return
  const prior = currentTask(m,step)
  if (!prior?.endedAt || prior.candidate !== 'written' || !prior.validation?.checkedHead || !prior.validation.verified) return
  for (const check of m.checks) {
    if (check.status !== 'failed') continue
    const e = m.evidence.find(item => item.id === check.evidenceId)
    if (!e?.measured || !e.independent || !e.toolEventIds?.length || !e.jobId || e.stale || e.unavailable?.length ||
        e.passed || e.at <= prior.endedAt || !e.dependsOn.includes(step.projectId) ||
        e.versions[step.projectId] !== prior.validation.checkedHead ||
        !prior.changedFiles.length || !e.files?.some(f => f.projectId === step.projectId && prior.changedFiles.includes(f.path)) ||
        e.dependsOn.some(id => !e.versions[id] || e.versions[id] !== m.versions[id])) continue
    const reviewer = m.plan.steps.find(s => s.independent && s.assistantId === e.assistantId && s.needs.includes(step.key))
    if (!reviewer || currentTask(m,reviewer)?.jobId !== e.jobId) continue
    const owners = m.plan.steps.filter(s => s.write && reviewer.needs.includes(s.key) &&
      (check.requiredSources?.names ?? e.dependsOn).includes(s.projectId))
    if (owners.length !== 1 || owners[0]?.key !== step.key) continue
    const start = m.rounds.findLast(r => !r.automatic && ['coordinate','continue'].includes(r.intent ?? ''))?.startedAt ?? m.createdAt
    const failures = m.evidence.filter(item => item.at >= start && item.checkId === check.id &&
      item.environment === e.environment && item.measured && !item.passed)
    if (e.at >= start && failures.length < 4 && failures.filter(item => item.actual === e.actual).length === 1) return e
  }
}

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
    if (reviewFailure(m,step)) return '可派发'
    // A read-only reviewer may supply missing proof once more for this advance.
    // A failed observation is a result, not a reason to retry until it passes.
    if (!step.write && task.readOnly && !usingCandidate && !inputs.length &&
        (step.independent || m.checks.some(c => c.stepKey === step.key))) {
      const missing = m.checks.some(c => {
        const proof = m.evidence.find(e => e.id === c.evidenceId)
        if (c.stepKey ? c.stepKey !== step.key : !step.independent || (proof && proof.assistantId !== step.assistantId)) return false
        return c.status === 'pending' || c.status === 'returned' || c.status === 'stale' || !!proof?.unavailable?.length
      })
      if (missing) {
        if (m.takenOver || m.proposedGoal || m.writeHolds?.length || m.budget.blockReason || m.sourceChange || m.deferred)
          return '自动分工已暂停'
        const since = m.rounds.findLast(r => !r.automatic && (r.intent === 'coordinate' || r.intent === 'continue'))?.startedAt ?? m.createdAt
        const returned = m.history.findLast(h => h.action === 'return')?.at
        const start = returned && returned > since ? returned : since
        const attempts = m.tasks.filter(t => t.calleeAssistantId === step.assistantId && !step.priorTasks.includes(t.id) &&
          t.readOnly && !t.upstreamSnapshotIds?.length && (t.startedAt ?? t.updatedAt) >= start)
        return attempts.length < 2 ? '可派发' : '待补本次有效证据'
      }
    }
    // An accepted review of a frozen candidate does not verify the eventual
    // checkout. Start one independent retest only after every input is written.
    if (step.independent && inputs.length) {
      if (usingCandidate) return '候选已核对，等待写回和复验'
      if (m.takenOver || m.proposedGoal || m.writeHolds?.length || m.budget.blockReason) return '自动分工已暂停'
      if (hasStepProof(m, step)) return '已核实'
      const settledFailure = m.checks.some(c => c.status === 'failed' && m.evidence.some(e =>
        e.id === c.evidenceId && e.jobId === task.jobId && !e.stale && e.measured))
      return settledFailure ? '独立实测失败，尚无可用的新版本' : '可派发'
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
