import { experienceItems } from './bot-matter-experience.js'
import type { ChannelMatter } from './bot-matter.js'

export type ChannelPlan = NonNullable<ChannelMatter['plan']>
export type ChannelStep = ChannelPlan['steps'][number]

/** A reply can keep a confirmed rule. It never edits acceptance text or grants access. */
export function matchesRuleReply(m: ChannelMatter, text: string): boolean {
  const q = m.ruleQuestion
  if (!q || q.remaining?.length || !m.specSource || !m.specSource.acceptance.some(c => c.id === q.checkId && c.expected === q.expected)) return false
  const answer = text.trim().replace(/\s+/g,'').replace(/[。！!]$/,'')
  const matched = /^(?:请)?(?:仍然?|继续)?(?:按|保留|采用|维持|遵循)(原确认版|原规则|原条款|确认版|第\d+版)(.*)$/.exec(answer)
  if (!matched) return false
  const edition = m.specSource.businessEdition ?? m.specSource.edition
  if (matched[1].startsWith('第') && (edition ? matched[1] !== '第' + edition + '版' :
      !(m.specSource.title + ' ' + m.goal).replace(/\s+/g,'').includes(matched[1]))) return false
  if (/^(?:继续|执行|办理|处理|复验|继续办理|继续复验|继续执行)?$/.test(matched[2])) return true
  const action = matched[2]
  if (!/^(?:隐藏|保留|显示|禁用|关闭|开启|禁止|允许)[\p{L}0-9]{1,24}$/u.test(action)) return false
  const compact = (s: string) => s.replace(/\s|自助/g,'')
  const original = compact(q.expected)
  const needle = compact(action)
  const offset = original.indexOf(needle)
  return offset >= 0 && !/(?:不|不再|不要|禁止|不得|不能|无需)$/.test(original.slice(0,offset)) && !compact(q.supplement).includes(needle)
}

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
  const baseline = ref?.sourceKind === 'baseline' && t?.readOnly && t.candidate === 'reused' &&
    m.isolation?.reuseProjectIds?.includes(step.projectId) && !m.isolation.revokedAt
  if (!t || t.status !== 'completed' || (!baseline && (!t.managed || t.readOnly || ref?.sourceKind !== 'matter' ||
      !(t.candidate === 'candidate' || (t.candidate === 'written' && v?.checkedHead)))) ||
      !v?.verified || v.failed || !ref || ref.stale || ref.sourceTaskId !== t.id ||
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
  const inputs = step.needs.flatMap(key => {
    const before = m.plan?.steps.find(s => s.key === key)
    if (!before || !canConsumeCandidate(m,before)) return []
    const task = currentTask(m,before)!
    return task.candidate === 'candidate' || task.candidate === 'reused' ? [task.validation!.snapshot!] : []
  })
  return step.independent && m.repairSource ? [...inputs,...m.repairSource.retained.filter(ref => !ref.stale)] : inputs
}

/** An explicit accepted Spec with an independent reviewer is a different
 * endpoint from the historical, writeback-based plans. */
export function isolationPlan(m: ChannelMatter) {
  return !!m.specSource && !!m.plan?.steps.some(s => s.independent) &&
    m.plan.steps.some(s => s.write) && !m.deliveries.length && !m.deliveryAmbiguous
}

/** One follow-up on the same read-only assignment. The first receipt stays
 * immutable. A change of input, reviewer or permit is a different decision. */
export function returnedReview(m: ChannelMatter, step: ChannelStep, now = Date.now()) {
  const grant = m.isolation
  if (!isolationPlan(m) || !grant?.independent || !grant.executionDigest || grant.reviewerId !== step.assistantId ||
      grant.suspended || grant.revokedAt || grant.verifying || !(Date.parse(grant.expiresAt) > now) ||
      !step.independent || step.write || step.projectChanged || step.remaining || step.assistantId === m.hostId ||
      m.readOnly || m.takenOver || m.deferred || m.hostUnavailable || m.writeHolds?.length || m.proposedGoal ||
      m.sourceChange || m.ruleQuestion || m.checkingSources || m.plan?.confirmation === 'required' ||
      ['completed','terminated','stopping','signoff','takenOver'].includes(m.status) ||
      m.budget.blockReason || m.budget.blockedCount >= m.budget.blockLimit ||
      m.budget.usedActiveMs >= m.budget.maxActiveMs || m.budget.usedRounds >= m.budget.maxRounds ||
      m.rounds.some(r => r.pendingPaths?.length || r.status === 'unverifiable' || !r.endedAt && !r.systemDispatch) ||
      m.tasks.some(t => !['completed','failed','canceled'].includes(t.status)) ||
      m.receipts.some(r => !['processed','aborted'].includes(r.status)) ||
      m.plan!.steps.some(s => !permitsStep(m,s) || s.projectChanged || m.unavailableMemberIds.includes(s.assistantId) ||
        m.revokedRecipientIds?.includes(s.assistantId)) || m.revokedRecipientIds?.includes(m.hostId)) return
  const task = currentTask(m,step)
  if (!task?.jobId || task.status !== 'completed' || !task.endedAt || task.managed || !task.readOnly ||
      task.candidate || task.changedFiles.length || task.callerAssistantId !== m.hostId ||
      task.projectId !== step.projectId || task.inputVersion !== grant.reviewerHead ||
      task.audienceRevision !== m.audience?.revision || !task.upstreamSnapshotIds?.length) return
  const receipt = m.receipts.find(r => r.batchId === task.batchId)
  const decision = receipt?.decisions[task.id]
  if (!decision?.reason.trim() || decision.decision !== 'returned' || decision.attempt !== task.attempt ||
      !receipt || receipt.status !== 'processed' || receipt.recipientId !== m.hostId || receipt.recipientBlocked ||
      !receipt.taskIds.includes(task.id) || receipt.transfers?.length ||
      receipt.memberAttempts[task.id] !== task.attempt || decision.jobId !== receipt.jobId) return
  const parent = m.rounds.find(r => r.jobId === task.parentJobId && r.intent === 'scheduledContinue')
  const prior = m.rounds.find(r => r.jobId === task.jobId && r.delegationId === task.id)
  const summary = m.rounds.find(r => r.jobId === receipt.jobId && r.batchId === receipt.batchId)
  if (parent?.assistantId !== m.hostId || prior?.assistantId !== step.assistantId || prior.projectId !== step.projectId ||
      summary?.assistantId !== m.hostId || ![parent, prior, summary].every(r => !r.writable && !r.changedFiles.length &&
        r.automatic && r.endedAt && r.status === 'completed' &&
        r.automation?.grantId === grant.id && r.automation.expiresAt === grant.expiresAt &&
        r.automation.requestId === 'isolation_' + grant.id && r.automation.runId === r.automation.requestId &&
        r.automation.scopeDigest === prior.automation?.scopeDigest)) return
  const writers = m.plan!.steps.filter(s => s.write)
  const snapshots = inputSnapshots(m,step)
  const pins = JSON.stringify(task.upstreamSnapshotIds)
  if (writers.length + (m.repairSource?.retained.length ?? 0) !== snapshots.length || writers.some(w => !step.needs.includes(w.key) ||
        !m.scopes.some(s => grant.scopeIds.includes(s.id) && !s.withdrawnAt && s.status === 'approved' &&
          s.projectId === w.projectId && s.assistantId === w.assistantId)) ||
      JSON.stringify(snapshots.map(ref => ref.id)) !== pins ||
      m.tasks.filter(t => t.calleeAssistantId === step.assistantId && JSON.stringify(t.upstreamSnapshotIds) === pins).length !== 1 ||
      !m.checks.length || m.checks.some(c => c.status === 'failed') ||
      m.evidence.some(e => e.jobId === task.jobId || JSON.stringify(e.combination?.snapshots) === pins ||
        !e.stale && e.measured && !e.passed)) return
  return { task, reason: decision.reason, scopeDigest: prior.automation!.scopeDigest }
}

export function isolatedReview(m: ChannelMatter) {
  if (!isolationPlan(m) || !m.isolation?.independent || m.isolation.revokedAt || m.plan?.steps.some(s => !permitsStep(m,s))) return
  const reviewer = m.plan!.steps.find(s => s.independent && s.assistantId === m.isolation!.reviewerId)
  const writers = m.plan!.steps.filter(s => s.write)
  if (!reviewer || reviewer.write || reviewer.assistantId === m.hostId ||
      writers.some(s => !reviewer.needs.includes(s.key) || s.assistantId === reviewer.assistantId || s.assistantId === m.hostId)) return
  const task = currentTask(m, reviewer)
  const receipt = m.receipts.find(r => r.batchId === task?.batchId)
  const inputs = inputSnapshots(m,reviewer)
  if (inputs.length !== writers.length + (m.repairSource?.retained.length ?? 0) || !task?.readOnly || task.status !== 'completed' || !task.jobId ||
      !task.endedAt || receipt?.status !== 'processed' || receipt.decisions[task.id]?.decision !== 'accepted' ||
      receipt.decisions[task.id]?.attempt !== task.attempt || task.projectId !== reviewer.projectId ||
      JSON.stringify(inputs.map(i => i.id)) !== JSON.stringify(task.upstreamSnapshotIds)) return
  if (m.rounds.some(r => r.jobId === task.parentJobId && r.systemDispatch) &&
      JSON.stringify(task.reviewedSnapshots) !== JSON.stringify(task.upstreamSnapshotIds)) return
  return { reviewer, task, inputs }
}

export function isolatedProof(m: ChannelMatter) {
  const review = isolatedReview(m)
  if (!review || !m.specSource?.acceptance.length || m.specSource.acceptance.length !== m.checks.length) return false
  const snapshots = JSON.stringify(review.inputs.map(i => i.id))
  const credentials = new Set<string>()
  return m.specSource.acceptance.every(ac => {
    const check = m.checks.find(c => c.id === ac.id)
    const e = m.evidence.find(e => e.id === check?.evidenceId)
    const binding = e?.combination
    if (!e?.passed || e.stale || e.unavailable?.length || !binding || !e.independent || !e.measured ||
        check?.status !== 'passed' || e.checkId !== ac.id || e.expected !== check.expected || e.jobId !== review.task.jobId ||
        e.assistantId !== review.reviewer.assistantId || binding.specDigest !== m.specSource!.version ||
        binding.item !== ac.id || binding.verifierId !== m.isolation!.verifierId ||
        binding.reviewerHead !== m.isolation!.reviewerHead || JSON.stringify(binding.snapshots) !== snapshots ||
        review.inputs.some(i => !e.dependsOn.includes(i.projectId) || e.versions[i.projectId] !== i.id)) return false
    credentials.add(binding.credentialId)
    return credentials.size === 1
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
  if (m.isolation) {
    const review = isolatedReview(m)
    if (!review || !prior?.endedAt || prior.readOnly || !canConsumeCandidate(m, step) || m.isolation.suspended || m.takenOver ||
        !permitsStep(m,step)) return
    if (m.observations?.length && isolatedProof(m)) {
      const issues = experienceItems(m).filter(row => row.observation?.outcome === 'issue')
      for (const { check, proof, observation } of issues) {
        if (!proof || !observation) continue
        const owners = m.plan.steps.filter(s => s.write && review.reviewer.needs.includes(s.key) &&
          (check.requiredSources?.names ?? proof.dependsOn).includes(s.projectId))
        if (owners.length !== 1 || owners[0]?.key !== step.key || prior.candidate !== 'candidate' ||
            m.observations.some(old => old !== observation && old.checkId === check.id &&
              old.note === observation.note && old.outcome === 'issue')) continue
        // Personal feedback can request correction. Never overwrite a verifier's recorded result.
        return { ...proof, passed: false, actual: observation.note, steps: '本人体验反馈' }
      }
    }
    const failures = m.checks.filter(c => c.status === 'failed').map(c => m.evidence.find(e => e.id === c.evidenceId))
    if (!failures.length || failures.some(e => !e?.combination || !e.independent || !e.measured || e.stale ||
        e.passed || e.unavailable?.length || e.jobId !== review.task.jobId || e.assistantId !== review.reviewer.assistantId ||
        e.combination.ownerProjectId !== step.projectId || e.combination.specDigest !== m.specSource?.version ||
        JSON.stringify(e.combination.snapshots) !== JSON.stringify(review.inputs.map(i => i.id)) ||
        m.evidence.some(old => old !== e && old.combination && !old.passed && old.checkId === e.checkId &&
          old.environment === e.environment && old.actual === e.actual))) return
    return failures[0]
  }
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

export function pendingRules(m: ChannelMatter) {
  return m.ruleQuestion ? [m.ruleQuestion, ...m.ruleQuestion.remaining ?? []] : []
}

// A dependent step cannot bypass a hold by consuming a cached upstream snapshot.
export function ruleHold(m: ChannelMatter, step: ChannelStep, seen = new Set<string>()): string | undefined {
  if (!m.ruleQuestion || seen.has(step.key)) return
  seen.add(step.key)
  const own = pendingRules(m).find(q => step.independent || q.affected.includes(step.projectId))
  if (own) return own.checkId
  for (const key of step.needs) {
    const source = m.plan?.steps.find(s => s.key === key)
    const held = source && ruleHold(m,source,seen)
    if (held) return held
  }
}

/** Work is isolated per writer and checkout. A partial path list cannot authorize
 * the remainder of a writer's step. Sign only the current dependency closure. */
export function selectedIsolationSteps(m: ChannelMatter, scopeIds: string[], independent: boolean) {
  const steps = m.plan?.steps ?? []
  const keys = new Set<string>()
  for (const step of steps) {
    if (ruleHold(m,step) || step.projectChanged || step.independent && !independent) continue
    if (step.write) {
      const scopes = m.scopes.filter(s => !s.withdrawnAt && s.assistantId === step.assistantId &&
        s.projectId === step.projectId)
      // A refusal stays effective until a later explicit grant covers that
      // same path. Never use approval of a sibling file to bypass it.
      if (!scopes.length || scopes.some((s,i) => {
        if (s.status === 'pending' || s.status === 'approved') return !scopeIds.includes(s.id)
        return !scopes.slice(i + 1).some(next => scopeIds.includes(next.id) &&
          (next.scope === s.scope || next.scope.endsWith('/') && s.scope.startsWith(next.scope)))
      })) continue
    }
    keys.add(step.key)
  }
  for (let size = -1; size !== keys.size;) {
    size = keys.size
    for (const step of steps) if (step.needs.some(k => !keys.has(k))) keys.delete(step.key)
  }
  return [...keys]
}

export function permitsStep(m: ChannelMatter, step: ChannelStep) {
  const grant = m.isolation
  return !ruleHold(m,step) && (!grant || ((!grant.stepKeys || grant.stepKeys.includes(step.key)) &&
    (!step.independent || grant.independent)))
}

export function stepState(m: ChannelMatter, step: ChannelStep, path: string[] = []): string {
  if (path.includes(step.key)) return '依赖循环，请调整分工'
  if (step.projectChanged) return '工程已变化，请核对分工'
  const hold = ruleHold(m,step)
  if (hold) return '等待决定 ' + hold + ' 的规则冲突'
  if (!permitsStep(m,step)) return '等待确认本步骤的执行范围'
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
      if (!canConsumeCandidate(m,before) || !['candidate','reused'].includes(currentTask(m,before)?.candidate ?? '')) return '等待上游有效成果'
      if (before.projectId !== step.projectId && !m.home) return '跨仓候选需先确认 Home 成员'
      usingCandidate = true
    }
  }
  if (m.isolation && step.independent && inputs.length && usingCandidate &&
      JSON.stringify(inputs) !== JSON.stringify(inputSnapshots(m,step).map(i => i.id))) {
    const old = currentTask(m, step)!
    const receipt = m.receipts.find(r => r.batchId === old.batchId)
    if (old.status === 'completed' && old.endedAt && receipt?.status === 'processed' &&
        receipt.decisions[old.id]?.attempt === old.attempt && receipt.decisions[old.id]?.decision === 'accepted' &&
        !m.takenOver && !m.deferred && !m.writeHolds?.length && !m.isolation.suspended && !m.budget.blockReason &&
        !m.unavailableMemberIds.includes(step.assistantId) && !m.proposedGoal && !m.sourceChange) return '可派发'
  }
  if (inputs.some(id => !(step.independent && m.repairSource?.retained.some(ref => !ref.stale && ref.id === id)) && !step.needs.some(key => {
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
    if (step.write && task.readOnly && m.isolation?.reuseProjectIds?.includes(step.projectId))
      return canConsumeCandidate(m,step) ? '已核实' : '等待核对原分支与验证依据'
    if (step.write && task.readOnly && task.status === 'completed' && decision.decision === 'accepted') {
      if (m.readOnly || m.takenOver || m.writeHolds?.length || m.budget.blockReason) return '自动分工已暂停'
      const scopes = m.scopes.filter(s => s.assistantId === step.assistantId && s.projectId === step.projectId)
      if (m.repairSource && !scopes.length) return '已只读定位，未申请改动。可查看原交付版并核对复现步骤。'
      return scopes.some(s => s.status === 'approved') ? '可派发' : '已定位，等待个人写入授权'
    }
    if (decision.decision === 'returned' && step.independent && m.isolation && inputs.length) {
      if (m.checks.some(c => c.status === 'failed')) return '已有实测失败，不能重复只读核对'
      if (returnedReview(m,step)) return m.budget.maxRounds - m.budget.usedRounds <= 2
        ? '剩余自动轮次不足以补办核对、汇总并启动验证' : '可派发'
      return '独立核对已退回，请核对原回执、候选版本和剩余许可'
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
      if (usingCandidate && m.isolation) {
        if (isolatedProof(m)) return '已核实'
        if (m.checks.some(c => c.status === 'failed')) return '独立组合实测未通过，待核对失败归属或新版本'
        return isolatedReview(m) ? '候选已核对，等待组合实测' : '缺少本次独立候选核对依据'
      }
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
        if (m.isolation) {
          if (canConsumeCandidate(m,step)) return '已核实'
          return task.validation?.verified ? '隔离候选已验证，待核对授权和上游依据' : '隔离候选待验证'
        }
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
    return usingCandidate ? m.isolation ? '等待上游候选验证' : '等待上游写回和复验' : '已核实'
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
