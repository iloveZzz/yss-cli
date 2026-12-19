import { currentTask, inputSnapshots, isolationPlan, locating, returnedReview } from '../../../../protocol/contracts/bot-channel-plan.js'
import { isDeepStrictEqual } from 'node:util'
import type { DelegationBatchRecord, DelegationTaskRecord } from '../../../../protocol/contracts/bot-delegation.js'
import type { MatterReceipt, MatterRound, MatterTask } from '../../../../protocol/contracts/bot-matter.js'
import type { MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import { clearBlock, recordBlock } from './matter-actions.js'
import { repairScope } from './matter-objective.js'
import { scopeCovers, checkStart, closed, conflict, log, running, unfinished, budgetStop, unprocessed, missingReceipt, unresolvedAutomationBlock } from './matter-state.js'

export interface StartMatterRound {
  automation?: MatterRound['automation']
  locations?: string[]
  intent?: MatterRound['intent']
  writable?: boolean
  assistantId: string
  jobId: string
  automatic: boolean
  requestId?: string | null
  projectId?: string | null
  delegationId?: string | null
  batchId?: string | null
}
export interface MatterRoundUpdate {
  status: MatterRound['status']
  reason?: string | null
  summary?: string | null
  pendingPath?: string
  failedPath?: string
  changedFiles?: string[]
}

/** Accumulate each worker independently. Queues, suspension and offline time have no active interval. */
export function accrue(matter: MatterRecord, at: string) {
  const now = Date.parse(at)
  for (const round of matter.rounds) {
    if (!round.activeSince || !round.automatic || round.status !== 'running') continue
    const elapsed = now - Date.parse(round.activeSince)
    if (elapsed <= 0) continue
    matter.budget.usedActiveMs += elapsed
    round.activeMs += elapsed
    round.activeSince = at
  }
}

// Only the isolated, server-issued continuation is a deterministic dispatch.
// Scheduled jobs in other products keep their own execution and accounting.
export function isSystemDispatch(intent: MatterRound['intent'], binding: MatterRound['automation']) {
  return intent === 'scheduledContinue' && !!binding && binding.requestId === 'isolation_' + binding.grantId &&
    binding.runId === binding.requestId
}

export function begin(matter: MatterRecord, input: StartMatterRound, at: string) {
  const existing = matter.rounds.find(round => round.jobId === input.jobId ||
    (input.requestId && round.requestId === input.requestId))
  if (existing) {
    if (existing.jobId !== input.jobId || existing.assistantId !== input.assistantId ||
        existing.automatic !== input.automatic || existing.delegationId !== (input.delegationId ?? null) ||
        existing.batchId !== (input.batchId ?? null)) conflict('原请求已有其他受理结果，请先核对。')
    return false
  }
  checkStart(matter, input.automatic)
  const scheduled = isSystemDispatch(input.intent, input.automation)
  const system = scheduled || !!input.locations
  if (system && (!input.automatic || matter.hostId !== input.assistantId ||
      input.delegationId || input.batchId || input.writable)) conflict('系统派发仅可接续原主持的已确认只读安排。')
  if (input.locations) {
    if (!input.locations.length || input.intent !== 'continue' || input.automation || matter.isolation ||
        !isolationPlan(matter) || !matter.plan || !matter.audience || !matter.checks.length ||
        matter.plan.confirmation !== 'confirmed' && !(matter.repairSource && matter.plan.confirmation === 'none' && matter.audience.revision) ||
        matter.budget.blockReason || input.locations.some(id => id === matter.hostId ||
          !matter.plan!.steps.some(s => s.assistantId === id && locating(matter,s))))
      conflict('本次定位对象或已确认分工发生变化。')
    if (matter.budget.maxRounds - matter.budget.usedRounds < input.locations.length + 1) conflict('剩余自动轮次不足以完成本次定位和汇总。')
  }
  if (scheduled && (!matter.isolation || matter.isolation.id !== input.automation!.grantId ||
      matter.isolation.suspended || matter.isolation.revokedAt || matter.isolation.expiresAt !== input.automation!.expiresAt ||
      Date.parse(matter.isolation.expiresAt) <= Date.parse(at))) conflict('本次系统派发缺少有效的事项授权。')
  if (input.automatic && !system) matter.budget.usedRounds++
  matter.rounds.push({
    ...(system ? { systemDispatch: true } : {}),
    automation: input.automation, intent: input.intent, writable: input.writable, jobId: input.jobId, assistantId: input.assistantId, automatic: input.automatic,
    requestId: input.requestId ?? null, projectId: input.projectId ?? null,
    delegationId: input.delegationId ?? null, batchId: input.batchId ?? null, status: 'running',
    startedAt: at, endedAt: null, activeSince: input.automatic && !system ? at : null, activeMs: 0,
    summary: null, reason: null, changedFiles: [],
  })
  if (system) log(matter, at, 'dispatchStart', (scheduled ? '工作台按已确认分工派发，执行许可 ' + input.automation!.grantId :
    '工作台按已确认分工派发只读定位，未授权写入') + '，父任务 ' + input.jobId)
  else log(matter, at, 'startRound', (input.automatic ? '自动' : '手动') + '轮次已启动：' + input.assistantId)
  return true
}

export function recordFiles(matter: MatterRecord, files: string[], projectId: string | null, assistantId: string, isolated = false, historical = false) {
  if (!files.length) return
  matter.changedFiles = [...new Set([...matter.changedFiles, ...files])]
  if (matter.signoff === 'manual') matter.writtenWithoutAutoSignoff = true
  // Candidate writes count for signoff but do not repair the original or supersede evidence about it.
  if (isolated) return
  const project = projectId ?? matter.projectId
  if (!historical && matter.needsRepair && !matter.readOnly && !matter.proposedGoal) {
    for (const path of files) {
      const grant = matter.scopes.findLast(s => s.projectId === project && s.assistantId === assistantId && scopeCovers(s.scope, path))
      if (grant?.status !== 'approved' || !repairScope(grant)) continue
      const changed = matter.repairFiles ??= []
      if (!changed.some(f => f.projectId === project && f.path === path)) changed.push({ projectId: project, path })
    }
  }
  for (const e of matter.evidence) {
    const relevant = e.files?.filter(f => f.projectId === project)
    if (relevant?.length && relevant.every(f => !files.includes(f.path))) continue
    if (e.stale) continue
    const dependency = e.dependsOn.some(name => name === project || matter.versionProjects[name] === project)
    const local = !e.projectId && !e.independent && project === matter.projectId &&
      e.dependsOn.some(name => !matter.versionProjects[name] && !matter.rounds.some(r => r.projectId === name))
    if (!dependency && !local && e.projectId !== project) continue
    e.stale = true
    const check = matter.checks.find(item => item.evidenceId === e.id)
    if (!check || check.status === 'returned') continue
    check.status = 'stale'
    check.reason = '取证后相关文件已修改，原证据失效，等待自动复验。'
  }
}

export function update(matter: MatterRecord, jobId: string, patch: MatterRoundUpdate, at: string) {
  const round = matter.rounds.find(entry => entry.jobId === jobId)
  if (!round) return false
  if (!running(round) && round.status !== patch.status) return false
  if (round.status === 'unverifiable' && ['running', 'waiting'].includes(patch.status)) return false
  const before = { ...round }
  round.status = patch.status
  if (patch.summary !== undefined) round.summary = patch.summary
  if (patch.reason !== undefined) round.reason = patch.reason
  if (patch.pendingPath) round.pendingPaths = [...new Set([...(round.pendingPaths ?? []), patch.pendingPath])]
  if (round.pendingPaths && (patch.failedPath || patch.changedFiles?.length)) {
    round.pendingPaths = round.pendingPaths.filter(p => p !== patch.failedPath && !patch.changedFiles?.includes(p))
  }
  if (patch.changedFiles?.length) round.changedFiles = [...new Set([...round.changedFiles, ...patch.changedFiles])]
  if (round.automatic && !round.systemDispatch && round.status === 'running') round.activeSince ??= at
  else round.activeSince = null
  if (!running(round)) round.endedAt ??= at
  // A running write callback is an actual operation, even for a file already changed earlier.
  // The terminal file list only fills gaps if live callbacks were unavailable.
  const actualWrite = patch.status === 'running' && !!patch.changedFiles?.length
  if (!actualWrite && isDeepStrictEqual(before, round)) return false
  if (actualWrite || before.changedFiles.length !== round.changedFiles.length) {
    recordFiles(matter, patch.changedFiles ?? [], round.projectId, round.assistantId, !!round.delegationId)
  }
  if (before.status !== round.status) {
    if (round.status === 'failed' && round.reason && !closed(matter)) recordBlock(matter, round.reason, jobId)
    const label = {
      completed: '已完成', failed: '失败', interrupted: '中断', canceled: '已中止',
      waiting: '等待中', running: '继续执行', unverifiable: '退出待核对',
    }[round.status]
    if (round.systemDispatch) {
      const children = matter.tasks.filter(t => t.parentJobId === jobId)
      log(matter, at, 'dispatch', '工作台派发' + label + '，用时 ' + Math.max(0,Date.parse(at)-Date.parse(round.startedAt)) +
        ' 毫秒。' + (round.reason ?? children.map(t => t.title + ' 第 ' + t.attempt + ' 次 · ' + t.id).join('、')))
    } else log(matter, at, 'round', round.assistantId + ' 轮次' + label + (round.reason ? '：' + round.reason : '。'))
  }
  return true
}

export function syncAttempt(matter: MatterRecord, task: DelegationTaskRecord, at: string) {
  if (matter.conversationId !== task.rootConversationId) conflict('委派记录不属于原事项对话。')
  let changed = false
  for (const attempt of task.attempts) {
    const prior = matter.tasks.find(entry => entry.id === task.id && entry.attempt === attempt.attempt)
    const current = task.attemptCount === attempt.attempt && !matter.tasks.some(t => t.id === task.id && t.attempt > attempt.attempt)
    // A late attempt can contribute new file facts, never the outcome of its successor.
    if (prior && !current && prior.jobId === attempt.jobId) {
      const late = (attempt.changeFilePaths ?? []).filter(path => !prior.changedFiles.includes(path))
      if (late.length) {
        prior.changedFiles.push(...late)
        recordFiles(matter, late, prior.projectId, prior.calleeAssistantId, !!task.worktreeId, true)
        log(matter, at, 'lateFiles', prior.title + ' 第 ' + prior.attempt + ' 次补报修改，当前尝试的结论保持不变。')
        changed = true
      }
    }
    const resumingSummary = prior?.status === 'interrupted' && task.summaryBatchId && task.status === 'waiting_children'
    if (prior && (!current || prior.updatedAt > task.updatedAt ||
        (!unfinished(prior) && prior.status !== task.status && !resumingSummary))) continue
    const step = matter.plan?.steps.find(s => s.assistantId === task.calleeAssistantId)
    const item: MatterTask = {
      reviewedSnapshots: prior?.reviewedSnapshots,
      upstreamSnapshotIds: prior?.upstreamSnapshotIds ?? (step && current ? inputSnapshots(matter, step).map(ref => ref.id) : []),
      service: task.recipientService, audienceRevision: task.audienceRevision,
      managed: !!task.worktreeId, candidate: current && prior?.candidate !== 'reused' ? task.worktreeResult : prior?.candidate,
      validation: prior?.validation,
      id: task.id, readOnly: task.effectivePermission === 'readOnly', attempt: attempt.attempt, title: task.title, callerAssistantId: task.callerAssistantId,
      calleeAssistantId: task.calleeAssistantId, parentJobId: attempt.parentJobId ?? task.parentJobId,
      jobId: attempt.jobId, projectId: task.targetProjectId, batchId: attempt.batchId ?? (current ? task.batchId : null),
      status: current ? task.status : attempt.status, inputVersion: attempt.inputVersion ?? null,
      summary: current ? task.resultSummary : attempt.summary,
      reason: current ? (task.failureDetail ?? task.waitingReason ?? task.queuedReason ?? task.worktreeNote ?? null) : attempt.failureDetail,
      changedFiles: current ? task.changeFilePaths : (attempt.changeFilePaths ?? []),
      evidenceRef: current ? task.evidenceRef : (attempt.evidenceRef ?? null),
      startedAt: current ? task.startedAt : attempt.startedAt,
      endedAt: current ? task.endedAt : attempt.endedAt, updatedAt: task.updatedAt,
    }
    if (isDeepStrictEqual(prior, item)) continue
    if (item.changedFiles.some(file => !prior?.changedFiles.includes(file) &&
        !matter.rounds.some(r => r.jobId === item.jobId && r.changedFiles.includes(file)))) {
      recordFiles(matter, item.changedFiles, item.projectId, item.calleeAssistantId, !!task.worktreeId, !current)
    }
    if (prior) Object.assign(prior, item)
    else {
      matter.tasks.push(item)
      if (step?.independent && item.attempt > 1 && item.readOnly && item.upstreamSnapshotIds?.length)
        log(matter,at,'reviewFollowUp','仅补办独立候选核对，第 ' + item.attempt + ' 次。原退回和开发候选保留。')
    }
    changed = true
    if (item.jobId && current) {
      // Waiting inside an already started child is not a separate execution.
      if (item.status === 'unverifiable') {
        update(matter, item.jobId, { status: 'unverifiable', reason: item.reason }, at)
      } else if (!unfinished(item) && matter.rounds.some(r => r.jobId === item.jobId && r.status === 'unverifiable')) {
        const status = item.status === 'completed' || item.status === 'canceled' || item.status === 'interrupted' ? item.status : 'failed'
        update(matter, item.jobId, { status, reason: item.reason }, at)
      } else if (item.status === 'waiting_human' || item.status === 'waiting_children') {
        update(matter, item.jobId, { status: 'waiting', reason: item.reason }, at)
      } else if (item.status === 'running' && matter.rounds.some(r => r.jobId === item.jobId && r.status === 'waiting')) {
        update(matter, item.jobId, { status: 'running', reason: null }, at)
      }
    }
  }
  return changed
}

export function syncReceipt(matter: MatterRecord, batch: DelegationBatchRecord) {
  if (!batch.receiptStatus && batch.wakeStatus === 'waiting') return false
  const prior = matter.receipts.find(receipt => receipt.batchId === batch.id)
  if (prior && (prior.updatedAt > batch.updatedAt || prior.status === 'processed' || prior.status === 'aborted')) return false
  if (prior && prior.recipientId !== batch.wakeTargetAssistantId) conflict('不能改变回执的原接收者。')
  const transfers = prior?.transfers?.map(t => batch.transfer?.requestId === t.requestId
    ? { ...t, result: batch.receiptStatus && batch.receiptStatus !== 'generated' ? batch.receiptStatus : t.result } : t)
  const receipt: MatterReceipt = {
    ...(transfers ? { transfers } : {}), recipientBlocked: batch.recipientBlocked,
    batchId: batch.id, taskIds: batch.delegationIds, recipientId: batch.wakeTargetAssistantId,
    jobId: batch.acceptedJobId ?? null, memberAttempts: batch.memberAttempts ?? {}, decisions: batch.decisions ?? {},
    reason: batch.wakeCancelReason, updatedAt: batch.updatedAt,
    status: batch.receiptStatus ?? (batch.wakeStatus === 'aborted' ? 'aborted' : 'generated'),
  }
  if (receipt.status === 'processed' && receipt.taskIds.some(id => {
    const decision = receipt.decisions[id]
    return !decision || (receipt.memberAttempts[id] && receipt.memberAttempts[id] !== decision.attempt)
  })) {
    receipt.status = 'accepted'
    receipt.reason = '接收轮次尚未逐项处理全部回执。'
  }
  if (prior?.status === 'accepted' && receipt.status === 'generated') return false
  if (isDeepStrictEqual(prior, receipt)) return false
  if (prior) Object.assign(prior, receipt)
  else matter.receipts.push(receipt)
  return true
}

/** Older automatic location turns invoked a model after dispatch. A clipped
 * announcement is reconciled only by the completed, accepted batch itself.
 * Leave every original round, failure, permission decision and cost intact. */
export function reconcileLocation(m: MatterRecord, at: string) {
  if (!m.blockEvent || m.budget.blockedCount !== 1 || !isolationPlan(m) || closed(m) ||
      m.status === 'stopping' || m.takenOver || m.hostUnavailable || m.writeHolds?.length ||
      m.plan?.confirmation !== 'confirmed') return false
  const parent = m.rounds.find(r => r.jobId === m.blockEvent)
  if (parent?.intent !== 'continue' || !parent.automatic || parent.automation || parent.systemDispatch ||
      parent.status !== 'failed' || parent.assistantId !== m.hostId || !parent.endedAt || parent.writable ||
      parent.changedFiles.length || parent.pendingPaths?.length || parent.delegationId || parent.batchId ||
      !parent.requestId?.startsWith('step_') || parent.reason !== m.budget.blockReason ||
      parent.reason !== 'Pi 达到输出长度限制，请核对原轮已完成的操作。') return false
  const tasks = m.tasks.filter(t => t.parentJobId === parent.jobId)
  const receipt = m.receipts.find(r => r.batchId === tasks[0]?.batchId)
  if (!tasks.length || receipt?.status !== 'processed' || receipt.recipientId !== m.hostId ||
      receipt.recipientBlocked || receipt.transfers?.length || receipt.taskIds.length !== tasks.length ||
      !m.rounds.some(r => r.batchId === receipt.batchId && r.jobId === receipt.jobId && r.intent === 'receipt' &&
        r.assistantId === m.hostId && r.endedAt && r.status === 'completed' && !r.writable &&
        !r.changedFiles.length && !r.pendingPaths?.length)) return false
  for (const t of tasks) {
    const step = m.plan.steps.find(s => s.write && s.assistantId === t.calleeAssistantId && s.projectId === t.projectId)
    const decision = receipt.decisions[t.id]
    if (!step || currentTask(m,step) !== t || t.callerAssistantId !== m.hostId || !t.readOnly || t.managed ||
        t.status !== 'completed' || !t.endedAt || t.changedFiles.length || t.batchId !== receipt.batchId ||
        !receipt.taskIds.includes(t.id) || receipt.memberAttempts[t.id] !== t.attempt ||
        decision?.decision !== 'accepted' || decision.attempt !== t.attempt || decision.jobId !== receipt.jobId ||
        !m.rounds.some(r => r.delegationId === t.id && r.jobId === t.jobId && r.assistantId === t.calleeAssistantId &&
          r.status === 'completed' && r.endedAt && !r.writable && !r.changedFiles.length && !r.pendingPaths?.length) ||
        !m.scopes.some(s => s.assistantId === t.calleeAssistantId && s.projectId === t.projectId &&
          !s.withdrawnAt && ['pending','approved'].includes(s.status))) return false
  }
  m.acknowledgedFailures.push('round:' + parent.jobId)
  clearBlock(m)
  log(m,at,'dispatchReconciled','原主持复述中断，已核对本批只读定位和逐项采纳回执 ' + receipt.batchId +
    '。保留原轮次、失败记录及写入审批，未重复派工。')
  return true
}

/** A reviewer can report that its candidate reader was missing before the
 * caller returns that same attempt. Only the persisted tool call from that
 * job and its original processed batch can qualify. Keep the no-progress
 * counter until the follow-up actually reads the pinned inputs. */
export function reconcileReviewBlock(m: MatterRecord, at: string) {
  const grant = m.isolation
  if (!grant || !m.blockEvent || m.budget.blockedCount !== 1 || !m.budget.blockReason?.includes('readCandidate') ||
      m.budget.maxRounds - m.budget.usedRounds <= 2 || m.evidence.length || m.checks.some(c => c.status !== 'pending') ||
      m.rounds.some(r => !r.endedAt) || grant.suspended && (!grant.background || grant.suspended !== unresolvedAutomationBlock ||
        m.history.at(-1)?.action !== 'isolationPaused' || m.history.at(-1)?.message !== grant.suspended)) return false
  const step = m.plan?.steps.find(s => s.independent)
  const review = step && returnedReview({ ...m, isolation:{ ...grant,suspended:undefined },
    budget:{ ...m.budget,blockReason:null } },step,Date.parse(at))
  if (!review) return false
  const t = review.task
  const receipt = m.receipts.find(r => r.batchId === t.batchId)
  if (t.jobId !== m.blockEvent || !t.startedAt || !t.endedAt || t.attempt !== 1 || t.reviewedSnapshots?.length ||
      !m.rounds.some(r => r.jobId === t.parentJobId && r.systemDispatch) ||
      receipt?.taskIds.length !== 1 || m.history.some(h => h.action === 'candidateRead' && h.message.includes(t.id)) ||
      m.history.filter(h => h.action === 'block' && h.at >= t.startedAt! && h.at <= t.endedAt!).length !== 1)
    return false
  m.budget.blockReason = null
  delete grant.suspended
  log(m,at,'reviewReaderRetry','原独立核对未取得候选，批次 ' + t.batchId + ' 已退回。仅允许原任务 ' +
    t.id + ' 重新核对读取权限与原候选一次，保留受阻记录。')
  return true
}

/** Do not charge time offline. A saved verifier result carries its real exit
 * time. Unknown exits retain the original marker until checked separately. */
export function finishVerification(row: MatterRecord, at: string, pending: boolean, recoveredAt?: string | null) {
  const grant = row.isolation!
  const active = grant.verifying!
  const elapsed = recoveredAt === null ? 0 : Math.max(0, Math.min(Date.parse(at),Date.parse(recoveredAt ?? at)) - Date.parse(active.startedAt))
  if (!active.awaitingExit) row.budget.usedActiveMs += elapsed
  if (pending) {
    active.awaitingExit = true
    grant.suspended = '验证进程退出待核对，已暂停并保留现场。'
    log(row,at,'isolationPaused',grant.suspended)
  } else {
    delete grant.verifying
    const timing = recoveredAt === null ? '用时未能核实' : '用时 ' + elapsed + ' 毫秒'
    log(row,at,'verifyEnd',active.key + ' · ' + timing + (active.credentialId ? ' · 凭据 ' + active.credentialId : '') +
      (recoveredAt !== undefined ? ' · 重启对账，未重放。' : '。'))
  }
}

/** Restart only at a proven boundary. This routine never dispatches or
 * releases a suspended grant. External facts are rechecked by the runtime. */
export function recoveryBoundary(row: MatterRecord, at: string, pending: boolean, canRecover: boolean) {
  const grant = row.isolation!
  const active = grant.verifying
  const reason = active && pending ? '服务中断，原验证进程退出待核对，未重放。'
    : active && (!active.key.startsWith('joint/') || !active.configDigest) ? '验证回执不完整，请核对原执行，未重放。'
    : !grant.background ? '本机服务已重启，前台办理需要重新核对。'
    : grant.revokedAt || Date.parse(grant.expiresAt) <= Date.parse(at) ? '本次许可已到期或撤回，未继续执行。'
    : !canRecover || !grant.executionDigest || row.status === 'stopping' || row.takenOver || row.deferred ||
      row.hostUnavailable || row.proposedGoal || row.sourceChange || row.writeHolds?.length || row.ruleQuestion ||
      row.budget.blockReason || budgetStop(row) || row.unavailableMemberIds.length ? '原许可或剩余额度待核对，未重启原操作。'
    : row.rounds.some(r => running(r) || r.pendingPaths?.length || r.automation?.grantId === grant.id && r.status !== 'completed') ||
      row.tasks.some(t => !t.endedAt || t.status !== 'completed') || missingReceipt(row) ||
      unprocessed(row).some(r => r.status !== 'accepted' || !r.jobId || r.recipientBlocked || r.transfers?.length ||
        !row.rounds.some(round => round.jobId === r.jobId && round.automation?.grantId === grant.id &&
          round.status === 'completed' && round.endedAt) ||
        r.taskIds.some(id => !r.decisions[id] || r.decisions[id].attempt !== r.memberAttempts[id]))
      ? '执行结果或原回执尚待核对，未重放。' : undefined
  if (reason || grant.suspended) {
    if (active && pending) active.awaitingExit = true
    else if (active) delete grant.verifying
    if (grant.suspended || row.status === 'stopping') return false
    grant.suspended = reason
    log(row,at,'recovery',reason!)
    return false
  }
  log(row,at,'recovery','本机服务重启，正在核对原执行、候选和本次后台许可。')
  return true
}
