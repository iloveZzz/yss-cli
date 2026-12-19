import { experienceItems, experienceRequired } from '../../../../protocol/contracts/bot-matter-experience.js'
import { isolationPlan, isolatedProof, planGaps, pendingRules, selectedIsolationSteps } from '../../../../protocol/contracts/bot-channel-plan.js'
import { randomBytes } from 'node:crypto'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { ChannelMatter, MatterRound, MatterTask } from '../../../../protocol/contracts/bot-matter.js'
import type { MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import { coverage, publishSources, validScope } from './matter-requirements.js'
import { addCheck, upgrade } from './matter-objective.js'
import { businessDelivery } from '../../../../protocol/contracts/bot-channel-routing.js'
import { availableHost, explicitReadOnly, instructionText, phasedRepair, requiresRepair, type MatterContext } from './matter-selection.js'

export function uniqueId() { return randomBytes(16).toString('hex') }

export const unresolvedAutomationBlock = '原事项仍有未解决的阻塞，请核对分工与验收回执。'

export function conflict(message: string): never {
  throw new WorkbenchError('CONFLICT', message, 409)
}

export function reject(message: string): never {
  throw new WorkbenchError('INVALID_INPUT', message, 400)
}

export function denied(message: string): never {
  throw new WorkbenchError('FORBIDDEN', message, 403)
}

export function log(matter: MatterRecord, at: string, action: string, message: string) {
  matter.history.push({ at, action, message })
}

export function newMatter(
  context: MatterContext, requestId: string, goal: string, source: ChannelMatter['source'], at: string,
): MatterRecord {
  if (!goal.trim()) reject('请填写事项的具体目标。')
  if (!context.channelId) reject('请在频道建立事项。')
  const deliveries = context.matchingDeliveries?.(instructionText(goal)) ?? []
  const automatic = deliveries.length === 1 && deliveries[0]?.trusted
  const record: MatterRecord = {
    id: sha256(JSON.stringify([context.conversationId, requestId])).slice(0, 32), version: 1,
    channelId: context.channelId, projectId: context.projectId, conversationId: context.conversationId,
    homeRequired: true, audience: { revision: 0, members: [] },
    goal: goal.trim(), source, sourceRequestId: requestId, hostId: context.hostId, recipientIds: [],
    takenOver: false, readOnly: !!context.channelReadOnly || explicitReadOnly(goal), hostUnavailable: !availableHost(context, context.hostId),
    unavailableMemberIds: [], status: 'pending', nextStep: '', blockers: [], signoff: 'default', final: null,
    budget: {
      maxRounds: 12, usedRounds: 0, maxActiveMs: 30 * 60_000, usedActiveMs: 0,
      blockedCount: 0, blockLimit: 2, blockReason: null,
    },
    scopes: [], invitations: [], checks: [], evidence: [], tasks: [], rounds: [], receipts: [],
    deliveries: automatic ? deliveries : [], deliveryAmbiguous: !automatic && deliveries.length > 0, candidates: automatic ? [] : deliveries,
    versions: {}, versionDependencies: {}, changedFiles: [], history: [], createdAt: at, updatedAt: at,
    requests: [], acknowledgedFailures: [], versionProjects: {}, blockKey: null, blockEvent: null,
    writtenWithoutAutoSignoff: false, needsRepair: requiresRepair(goal),
  }
  log(record, at, 'create', source === 'manual' ? '用户手动建立事项。' : '按频道消息建立事项。')
  if (record.needsRepair) {
    upgrade(record, goal.trim(), at, phasedRepair(goal))
    if (context.channelReadOnly) record.readOnly = true
  }
  if (/研发.{0,12}(?:QA|测试)|(?:QA|测试).{0,12}研发/i.test(instructionText(goal))) {
    addCheck(record, '研发排查结果')
    addCheck(record, 'QA 独立核查结果')
  }
  const request = instructionText(goal)
  if (/前端.{0,6}抓包/.test(request) && /后端.{0,6}查日志/.test(request)) {
    addCheck(record, '前端抓包结果')
    addCheck(record, '后端日志核查结果')
  }
  if (/产品.{0,8}验收标准/.test(request) && /研发.{0,8}工作量/.test(request)) {
    addCheck(record, '产品提供验收标准')
    addCheck(record, '研发提供工作量评估')
  }
  if (!record.deliveries.length && !record.deliveryAmbiguous && (/spec|规格/i.test(request) || businessDelivery(request)) &&
      !record.readOnly && record.needsRepair && !phasedRepair(goal)) {
    const pinned = context.specSource?.(request)
    if (pinned) {
      record.specSource = pinned
      record.checks = pinned.acceptance.map(({ id, expected }) =>
        ({ id, expected, status: 'pending', evidenceId: null, reason: null }))
      log(record, at, 'specSource', '已核对确认版 ' + pinned.version.slice(0, 10) + ' · ' + pinned.acceptance.length + ' 项验收')
    } else if (businessDelivery(request)) {
      record.preparation = { sourceRequestId: requestId, conversationId: context.conversationId,
        projectId: record.projectId, originalGoal: record.goal, replies: [] }
      record.checks = []
      log(record, at, 'prepare', '新需求尚无适用的确认版，先核对已有成果和业务规则。')
    }
  }
  return record
}

export function closed(matter: ChannelMatter) {
  return matter.status === 'completed' || matter.status === 'terminated'
}

export function assertOpen(matter: ChannelMatter) {
  if (closed(matter) || matter.status === 'stopping') conflict('事项已结束或正在核对停止结果，不能启动新的工作。')
}

export function running(round: MatterRound) {
  return round.status === 'running' || round.status === 'waiting' || round.status === 'unverifiable'
}

export function unfinished(task: MatterTask) {
  return ['queued', 'running', 'waiting_children', 'waiting_human', 'canceling', 'unverifiable'].includes(task.status)
}

export function unprocessed(matter: ChannelMatter) {
  return matter.receipts.filter(receipt => receipt.status !== 'aborted' && receipt.status !== 'processed')
}

export function budgetStop(matter: ChannelMatter): string | null {
  const b = matter.budget
  if (b.blockedCount >= b.blockLimit) return '相同工作连续受阻，请先补充决定或新证据。'
  if (b.usedRounds >= b.maxRounds) return '自动轮次已用完。'
  if (b.usedActiveMs >= b.maxActiveMs) return '自动执行的活跃时间已用完。'
  return null
}

export function checkStart(matter: ChannelMatter, automatic: boolean) {
  assertOpen(matter)
  if (matter.rounds.some(round => round.status === 'unverifiable') || matter.tasks.some(task => task.status === 'unverifiable')) {
    conflict('已有执行尚未证实退出，请先核对结果。')
  }
  if (!automatic) return
  if (matter.proposedGoal) conflict('请先确认目标变化。')
  if (matter.takenOver) conflict('用户已接管，不能自动派发或汇总。')
  if (matter.hostUnavailable) conflict('原主持不可用，请接管或移交。')
  const reason = budgetStop(matter)
  if (reason) conflict(reason)
}

export { validScope }

export function heldInFlight(m: ChannelMatter, hold: NonNullable<ChannelMatter['writeHolds']>[number]) {
  return m.rounds.some(r => hold.jobIds.includes(r.jobId) && running(r)) ||
    m.tasks.some(t => t.jobId && hold.jobIds.includes(t.jobId) && unfinished(t))
}

export function scopeCovers(scope: string, path: string) {
  if (!validScope(path) || !validScope(scope)) return false
  return scope.endsWith('/') ? path.startsWith(scope) : scope === path
}

export function pendingScope(matter: ChannelMatter) {
  // Re-authorizing a new checkout resolves the gap, without revalidating the old grant.
  return matter.scopes.find(scope => scope.status === 'pending') ?? matter.scopes.find((scope, index) =>
    !scope.withdrawnAt && scope.status !== 'approved' && !matter.scopes.slice(index + 1).some(other =>
      other.status === 'approved' && scope.projectId === other.projectId && scope.assistantId === other.assistantId &&
      scopeCovers(other.scope, scope.scope)))
}

export function inFlight(matter: ChannelMatter) {
  if (matter.isolation?.verifying) return true
  return matter.rounds.some(running) || matter.tasks.some(unfinished)
}

export function expireInvitations(matter: MatterRecord, at: string) {
  for (const invite of matter.invitations) {
    if (invite.status !== 'active') continue
    if (closed(matter) || matter.status === 'stopping') {
      invite.status = 'revoked'
      invite.revokedAt = at
    } else if (Date.parse(invite.expiresAt) <= Date.parse(at)) {
      invite.status = 'expired'
    } else if (invite.evidenceIds.some(id => !matter.evidence.some(e => e.id === id && !e.stale))) {
      invite.status = 'stale'
    }
  }
}

export function reconcileMembers(matter: MatterRecord, context: MatterContext, at: string) {
  publishSources(matter, context)
  if (matter.projectId && !matter.deliveries.length && context.matchingDeliveries) {
    const matches = context.matchingDeliveries(instructionText(matter.goal))
    if (matches.length === 1 && matches[0]?.trusted && !matter.deliveryAmbiguous) matter.deliveries = matches
    matter.candidates = matter.deliveries.length ? [] : matches
    matter.deliveryAmbiguous = !matter.deliveries.length && (matches.length > 0 || matter.deliveryAmbiguous)
  }
  const unavailable = !availableHost(context, matter.hostId)
  if (unavailable && !matter.hostUnavailable) log(matter, at, 'paused', '原主持不可用，等待用户接管或移交。')
  // Loss of the host is sticky: regaining credentials alone cannot resume execution.
  matter.hostUnavailable ||= unavailable
  const removed = [...new Set([matter.hostId, ...matter.audience?.members.map(r => r.id) ?? [],
    ...matter.tasks.flatMap(t => [t.callerAssistantId,t.calleeAssistantId])])].filter(id => !context.memberIds.includes(id))
  if (removed.length) {
    matter.revokedRecipientIds = [...new Set([...matter.revokedRecipientIds ?? [], ...removed])]
    if (matter.audience?.members.some(row => removed.includes(row.id))) {
      matter.audience.members = matter.audience.members.filter(row => !removed.includes(row.id))
      matter.audience.revision++
    }
  }
  matter.unavailableMemberIds = [...new Set([...matter.recipientIds, ...matter.plan?.steps.map(s => s.assistantId) ?? []])]
    .filter(id => !context.memberIds.includes(id))
  for (const step of matter.plan?.steps ?? []) {
    const changed = !!matter.projectId && !!context.projectsByMember && step.projectId !== context.projectsByMember[step.assistantId]
    if (changed !== !!step.projectChanged) step.projectChanged = changed
  }
  for (const scope of matter.scopes) {
    if (scope.status !== 'approved') continue
    if (context.memberIds.includes(scope.assistantId) && context.projectId === matter.projectId &&
        !matter.plan?.steps.some(s => s.assistantId === scope.assistantId && s.projectChanged) &&
        (!context.canWrite || context.canWrite(scope))) continue
    scope.status = 'revoked'
    scope.decidedAt = at
    log(matter, at, 'revokeScope', '执行成员、工程、权限或检出已变，原修改许可失效。')
  }
  expireInvitations(matter, at)
  for (const invite of matter.invitations) {
    if (invite.status !== 'active') continue
    if ((context.canInvite && !context.canInvite(invite.assistantId)) ||
        (context.canShare && matter.evidence.some(e => invite.evidenceIds.includes(e.id) && !context.canShare!(invite.assistantId, e)))) {
      invite.status = 'revoked'
      invite.revokedAt = at
      log(matter, at, 'revokeInvite', '临时专家或共享材料权限已变化，邀请失效。')
    }
  }
}

export function complete(matter: MatterRecord, at: string, signed: boolean) {
  matter.status = 'completed'
  const origin = signed ? '用户已签收' : '按当前约定和有效证据自动报结'
  const changes = matter.changedFiles.length ? '涉及 ' + matter.changedFiles.length + ' 处文件变更' : '未记录文件变更'
  const evidence = matter.evidence.filter(e => matter.checks.some(check => check.evidenceId === e.id))
  const used = new Set(evidence.flatMap(e => e.dependsOn))
  const versions = Object.entries(matter.versions).filter(([name]) => used.has(name)).map(([name, version]) => name + ' ' + version).join(' × ')
  const uncovered = [...new Set(evidence.map(e => e.uncovered).filter(Boolean))].join('、')
  const onlyFiles = matter.readOnly && matter.checks.length > 0 && matter.checks.every(c => !!c.stepKey)
  const scope = !matter.checks.length && matter.deliveries.length ? '已核对关联交付的受测版本与原始依据' : onlyFiles ? '已核对 ' + matter.checks.length + ' 项工程资料，仅限所列文件和版本' : '已验证 ' + matter.checks.length + ' 项'
  const objective = matter.objective === 'diagnosis' ? (matter.changedFiles.length ? '仅完成定位，既有修改仍需核对' : '仅完成定位，未修复') : matter.goal
  matter.final = [origin, objective.trim().replace(/。+$/, ''), changes, versions, scope,
    '未覆盖范围：' + (uncovered || (onlyFiles ? '联调和独立验收' : '未说明'))].filter(Boolean).join('。')
  if (matter.isolation && isolatedProof(matter)) {
    matter.final = '隔离成果已交付。' + matter.checks.length + ' 项独立组合实测通过，可取回受测变更和基线。本次未写回原工程，未提交、未发布。'
  }
  matter.nextStep = matter.final
  matter.blockers = []
  log(matter, at, 'completed', matter.final)
  expireInvitations(matter, at)
}

// Historical failures remain visible. Only the latest attempt can block its branch.
export function unresolved(matter: MatterRecord) {
  const pending: string[] = []
  const latest = new Map<string, MatterTask>()
  for (const task of matter.tasks) {
    if ((latest.get(task.id)?.attempt ?? 0) < task.attempt) latest.set(task.id, task)
  }
  for (const task of latest.values()) {
    if (unfinished(task)) continue
    const receipt = matter.receipts.find(r => r.batchId === task.batchId)
    const decision = receipt?.decisions[task.id]
    const handled = receipt?.status === 'processed' && decision?.attempt === task.attempt
    if (handled ? decision.decision !== 'accepted' : task.status !== 'completed' || receipt?.status === 'aborted') {
      pending.push('task:' + task.id + '/' + task.attempt)
    }
  }
  for (const round of matter.rounds) {
    if (round.delegationId || round.batchId || running(round) || round.status === 'completed' ||
        matter.receipts.some(r => r.jobId === round.jobId)) continue
    pending.push('round:' + round.jobId)
  }
  return pending.filter(key => !matter.acknowledgedFailures.includes(key))
}

export function missingReceipt(matter: MatterRecord) {
  return matter.tasks.some(task => task.batchId && !unfinished(task) &&
    !matter.receipts.some(item => item.batchId === task.batchId))
}

export function readyToClose(matter: MatterRecord, checking = false) {
  const isolated = isolationPlan(matter)
  if (matter.preparation && !matter.preparation.adopted || matter.plan?.missingReviewer) return false
  if (matter.ruleQuestion || isolated && (!isolatedProof(matter) || matter.isolation?.suspended || experienceRequired(matter))) return false
  return !planGaps(matter).length && !matter.writeHolds?.length && !matter.sourceChange && !matter.proposedGoal && matter.objective !== 'phased' && !inFlight(matter) && !unprocessed(matter).length && !missingReceipt(matter) && !unresolved(matter).length &&
    !pendingScope(matter) &&
    !matter.unavailableMemberIds.length && (!matter.hostUnavailable || matter.takenOver) &&
    !matter.budget.blockReason && !matter.deliveryAmbiguous && (isolated || !matter.needsRepair || matter.repairFiles?.length || matter.deliveries.some(d => d.accepted)) &&
    matter.deliveries.every(d => d.accepted && !d.gaps.length) &&
    (matter.checks.length > 0 || matter.deliveries.length > 0) && matter.checks.every(check => check.status === 'passed' &&
      matter.evidence.some(e => e.id === check.evidenceId && !coverage(check, { names: e.dependsOn, files: e.files ?? [] }) && e.passed && !e.stale && (checking || !e.unavailable?.length) &&
        e.dependsOn.every(name => e.versions[name] === matter.versions[name])))
}

/** Derive one card, while retaining each independent gap for recovery and sign-off. */
export function assess(matter: MatterRecord, at: string, allowAuto = true) {
  expireInvitations(matter, at)
  if (closed(matter)) return
  if (matter.status === 'stopping') {
    if (!inFlight(matter)) {
      matter.status = 'terminated'
      matter.final = (matter.isolation?.revokedAt ? '本次授权已撤回' : '已终止') + '，未验收。已发生的变更和历史回报可继续核对。'
      matter.blockers = []
      log(matter, at, 'terminated', matter.final)
    }
    matter.nextStep = matter.final ?? '停止待核对，请确认全部在途任务已经退出。'
    return
  }
  const gaps: string[] = []
  const preparing = matter.preparation && !matter.preparation.adopted ? matter.preparation : undefined
  if (matter.plan?.missingReviewer) gaps.push(matter.plan.missingReviewer)
  for (const q of pendingRules(matter)) gaps.push(q.checkId + ' 补充说明与确认版存在分歧，请决定是否保持原条款。')
  const isolated = isolationPlan(matter)
  const grant = matter.isolation
  const needsSelection = isolated && grant?.stepKeys && selectedIsolationSteps(matter, grant.scopeIds, grant.independent)
    .some(key => !grant.stepKeys!.includes(key))
  if (isolated) {
    if (needsSelection) gaps.push('有步骤已具备执行条件，请核对本次继续范围。')
    if (matter.isolation?.suspended) gaps.push(matter.isolation.suspended)
    if (matter.isolation?.verifying) gaps.push('正在核对隔离版本与受控实测。')
    if (!matter.isolation?.independent && matter.scopes.some(s => s.status === 'approved')) gaps.push('等待本次独立组合验证许可。')
    if (isolatedProof(matter)) {
      const outstanding = experienceItems(matter).filter(row => row.observation?.outcome !== 'passed')
      if (outstanding.some(row => row.observation?.outcome === 'issue')) gaps.push('体验反馈有问题，等待修复后重新实测。')
      if (outstanding.some(row => row.who === 'self' && !row.observation)) gaps.push('实测通过，请在原回执体验受测版本并反馈。')
      if (outstanding.some(row => row.who === 'named')) gaps.push('等待指定体验人的可核验记录，当前用户不能代签。')
    }
  }
  const scope = pendingScope(matter)
  const pending = unprocessed(matter).length + Number(missingReceipt(matter))
  const failures = unresolved(matter)
  const blocked = budgetStop(matter)
  const recheck = matter.checks.some(check => ['returned', 'failed', 'stale'].includes(check.status))
  const uncertain = matter.tasks.some(task => task.status === 'unverifiable') || matter.rounds.some(round => round.status === 'unverifiable')
  const active = inFlight(matter)
  matter.checkingSources = false
  for (const hold of matter.writeHolds ?? []) {
    const target = hold.role === 'frontend' ? '前端' : hold.role === 'backend' ? '后端' : '本项'
    gaps.push(target + (heldInFlight(matter, hold) ? '停写待核对，正在确认在途修改。' :
      hold.group.length > 1 ? '修改已暂停，请核对涉及的 ' + hold.group.length + ' 件事项。' : '已停写。核对原许可和剩余工作后才能继续修改。'))
  }
  if (matter.sourceChange) gaps.push('等待本机用户核对验收来源迁移。')
  if (matter.checks.some(c => c.needsSources)) gaps.push('主持助手尚未核实联调涉及的工程。')
  if (matter.objective === 'clarifying') gaps.push('请确认只问可行性，还是追加修复与复验。原证据保留，暂停收尾。')
  if (matter.objective === 'conflict') gaps.push('与全程只读冲突，请先确认是否解除限制并升级目标。')
  if (matter.objective === 'narrowing') gaps.push('等待确认是否仅保留定位。')
  if (matter.objective === 'phased') gaps.push('先只读定位，确认方案和所列范围后才能修复。')
  const unavailable = matter.evidence.filter(e => !e.stale && e.unavailable?.length && matter.checks.some(c => c.evidenceId === e.id))
  if (unavailable.length) {
    const names = [...new Set(unavailable.flatMap(e => e.unavailable))].join('、')
    gaps.push(unavailable.length + ' 项暂无法核对：' + names + '。自动核验未取得有效来源。')
  }
  if (matter.deliveryAmbiguous) gaps.push('可能已有正式交付，请先确认归属。')
  if (matter.hostUnavailable) gaps.push('原主持不可用，请接管或移交。')
  if (matter.unavailableMemberIds.length) gaps.push('指定成员已不可用，请重新核对选人。')
  if (uncertain) gaps.push('尚有执行未证实退出。')
  if (matter.budget.blockReason) gaps.push(matter.budget.blockReason)
  if (!preparing) for (const gap of planGaps(matter)) if (gap !== '办理中') gaps.push(gap)
  if (scope) gaps.push(scope.status === 'pending' ? '请确认工程和动作。' : '部分工程修改未获许可，请核对缺失范围。')
  if (blocked) gaps.push(blocked)
  if (failures.length) gaps.push('有未处理的失败、中止、中断或退回分工，请重试或补充处理决定。')
  if (pending) gaps.push('有 ' + pending + ' 份回执待核对或汇总。')
  if (preparing && !gaps.length) {
    gaps.push(!matter.projectId ? '请为本次交办选择工程。'
      : active ? '需求助手正在核对已有实现，整理业务规则与验收条件。'
      : preparing.proposal ? '请核对第 ' + preparing.proposal.revision + ' 版业务规则与验收，或在原回执补充说明。'
      : '等待需求助手整理业务规则与验收条件。')
  }
  if (!preparing && active) gaps.push(matter.rounds.some(r => r.intent === 'collectEvidence' && running(r))
    ? '助手正在补测并核验实测证据。' : '尚有任务执行中或等待确认。')
  if (!preparing && !matter.checks.length && !matter.deliveries.length) gaps.push('尚未提取到可验证的验收条件。')
  if (recheck) {
    const affected = matter.checks.filter(c => ['returned', 'failed', 'stale'].includes(c.status)).length
    const retained = matter.checks.filter(c => c.status === 'passed' && !unavailable.some(e => e.id === c.evidenceId)).length
    const change = matter.checks.find(c => c.status === 'stale')?.reason?.split('，')[0]
    gaps.push((change ? change + '。' : '') + affected + ' 项需复验，' + retained + ' 项保留。旧版意见单独保留。')
  }
  const roles = matter.checks.filter(c => c.status === 'pending' && ['研发排查结果', 'QA 独立核查结果', '产品提供验收标准', '研发提供工作量评估', '前端抓包结果', '后端日志核查结果'].includes(c.expected))
  if (roles.length) gaps.push('尚缺' + roles.map(c => c.expected).join('、') + '。')
  if (matter.checks.some(check => check.status === 'pending')) {
    const latest = matter.rounds.at(-1)
    gaps.push(latest?.intent === 'collectEvidence' && latest.status === 'completed'
      ? '自动核验未取得全部实测证据，缺少证据的项目仍未通过。' : '尚缺验收证据。')
  }
  if (!preparing && !isolated && matter.needsRepair && !matter.repairFiles?.length && !matter.deliveries.some(d => d.accepted))
    gaps.push(matter.specSource ? '等待核对与本次交办相关的实现。' : '修复目标尚无实际修改记录。')
  for (const delivery of matter.deliveries) {
    if (!delivery.accepted || delivery.gaps.length) gaps.push('原交付尚未通过验收：' + delivery.title)
  }
  // A job result and a personal signature are separate. Old, unbound claims
  // cannot promote a historical job to a machine-verified success.
  const automatic = matter.checks.every(c =>
    matter.evidence.some(e => e.id === c.evidenceId && e.assistantId && e.jobId &&
      (e.toolEventIds?.length || (isolated && e.combination?.credentialId))))
  const ready = readyToClose(matter, !allowAuto && automatic && !matter.takenOver)
  if (matter.takenOver) matter.status = 'takenOver'
  else if (ready) {
    if (automatic) {
      if (!allowAuto) {
        matter.checkingSources = true
        matter.status = 'pending'
        matter.nextStep = '正在核对最新证据与工程版本。'
        matter.blockers = []
        return
      }
      complete(matter, at, false)
      return
    }
    matter.status = 'recheck'
    matter.nextStep = '缺少可核验的工具记录，未能确认实测结果。'
    matter.blockers = [matter.nextStep]
    return
  } else if (matter.writeHolds?.length || matter.sourceChange || matter.proposedGoal || unavailable.length || uncertain || matter.deliveryAmbiguous || matter.hostUnavailable || matter.unavailableMemberIds.length) matter.status = 'blocked'
  else if (matter.ruleQuestion || matter.isolation?.suspended || (isolated && experienceRequired(matter) && isolatedProof(matter)) ||
    !active && !pending && (!!matter.plan?.missingReviewer || !!matter.preparation?.proposal && !matter.preparation.adopted)) matter.status = 'blocked'
  else if (needsSelection || scope?.status === 'pending' || (isolated && !matter.isolation?.independent && matter.scopes.some(s => s.status === 'approved'))) matter.status = 'authorization'
  else if (active) matter.status = 'running'
  else if (pending) matter.status = 'summary'
  else if (blocked || matter.budget.blockReason || matter.history.at(-1)?.action === 'planBlocked') {
    matter.status = 'blocked'
    if (matter.history.at(-1)?.action === 'planBlocked') gaps.unshift(matter.history.at(-1)!.message)
  }
  else if (recheck) matter.status = 'recheck'
  else if (failures.length || scope || matter.deliveries.some(d => !d.accepted)) matter.status = 'blocked'
  else matter.status = 'pending'
  matter.blockers = ready ? [] : gaps
  matter.nextStep = matter.takenOver ? '已接管。' + (ready ? '结果已收齐，可查看原始依据。' : gaps[0] ?? '请明确办理下一步。')
    : active && grant?.stepKeys?.length && grant.stepKeys.length < (matter.plan?.steps.length ?? 0) && !grant.suspended &&
        !matter.writeHolds?.length && !blocked && !matter.budget.blockReason
      ? '已授权部分正在推进。' + (gaps[0] ?? '') : gaps[0] ?? '等待主持协调。'
}
