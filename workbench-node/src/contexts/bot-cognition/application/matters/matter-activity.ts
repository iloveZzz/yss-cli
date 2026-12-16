import { inputSnapshots } from '../../../../protocol/contracts/bot-channel-plan.js'
import { isDeepStrictEqual } from 'node:util'
import type { DelegationBatchRecord, DelegationTaskRecord } from '../../../../protocol/contracts/bot-delegation.js'
import type { MatterReceipt, MatterRound, MatterTask } from '../../../../protocol/contracts/bot-matter.js'
import type { MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import { recordBlock } from './matter-actions.js'
import { repairScope } from './matter-objective.js'
import { scopeCovers, checkStart, closed, conflict, log, running, unfinished } from './matter-state.js'

export interface StartMatterRound {
  automation?: MatterRound['automation']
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
  if (input.automatic) matter.budget.usedRounds++
  matter.rounds.push({
    automation: input.automation, intent: input.intent, writable: input.writable, jobId: input.jobId, assistantId: input.assistantId, automatic: input.automatic,
    requestId: input.requestId ?? null, projectId: input.projectId ?? null,
    delegationId: input.delegationId ?? null, batchId: input.batchId ?? null, status: 'running',
    startedAt: at, endedAt: null, activeSince: input.automatic ? at : null, activeMs: 0,
    summary: null, reason: null, changedFiles: [],
  })
  log(matter, at, 'startRound', (input.automatic ? '自动' : '手动') + '轮次已启动：' + input.assistantId)
  return true
}

export function recordFiles(matter: MatterRecord, files: string[], projectId: string | null, assistantId: string, isolated = false, historical = false) {
  if (!files.length) return
  matter.changedFiles = [...new Set([...matter.changedFiles, ...files])]
  if (matter.signoff !== 'automatic') matter.writtenWithoutAutoSignoff = true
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
    check.reason = '取证后相关工程又有修改，请核对版本并复验。'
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
  if (round.automatic && round.status === 'running') round.activeSince ??= at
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
    log(matter, at, 'round', round.assistantId + ' 轮次' + label + (round.reason ? '：' + round.reason : '。'))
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
      upstreamSnapshotIds: prior?.upstreamSnapshotIds ?? (step && current ? inputSnapshots(matter, step).map(ref => ref.id) : []),
      service: task.recipientService, audienceRevision: task.audienceRevision,
      managed: !!task.worktreeId, candidate: current ? task.worktreeResult : prior?.candidate,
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
    else matter.tasks.push(item)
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
