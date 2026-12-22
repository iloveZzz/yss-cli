import { terminalJobStatus } from '../../../../kernel/storage/history.js'
import { DOMAIN_EVENT_TYPES } from '../../../../kernel/ports/cross-context-ports.js'
import { WorkbenchError } from '../../../../protocol.js'
import { assertQueueTransition } from '../../domain/queue-state-machine.js'
import { AutomationRepository } from '../../infrastructure/automation-repository.js'
import { UNIFIED_QUEUE_KIND, type StoredQueueItem } from '../../infrastructure/unified-queue.js'
import { DELIVERY_TASK_KIND } from '../bot-delivery-types.js'
import { BOT_MANDATE_KIND, OCCUPYING_MANDATE_STATUSES, type StoredMandate } from '../bot-mandate-types.js'
import { belongsToMandate, getMandateRecord, transitionMandateStatus, type MandateRuntimeContext } from './mandate-helpers.js'

const reason = '工程任务已退役，已核实无在途执行，结束排队并保留原交付记录。'

/** A paused writer is eligible only if it never ran or has explicit process-closure evidence. */
function idle(item: StoredQueueItem) {
  if (item.kind !== 'botMandate' || !item.ref.mandateId || !item.ref.deliveryId ||
      item.ref.jobId || !item.requestId || !item.projectCanonicalKey || item.closureVerified === false) return false
  if (item.status === 'completed') return item.closureVerified === true
  if (item.status === 'queued' || item.status === 'suspended') return true
  return item.status === 'paused' && item.closureVerified &&
    (item.pauseCategory === 'was_queued' || !!item.closureEvidence?.verifiedAt)
}

function matchesRequest(ctx: MandateRuntimeContext, item: StoredQueueItem, mandate: StoredMandate) {
  return belongsToMandate(item, mandate) && !!item.requestId && !!item.requestDigest &&
    ctx.queue.findByRequestId(item.requestId, item.requestDigest)?.id === item.id
}

function closeOne(ctx: MandateRuntimeContext, original: StoredQueueItem, automation: AutomationRepository) {
  const { mandate, cycle, queueItem: item } = getMandateRecord(ctx, original.ref.mandateId!)
  if (!item || item.id !== original.id || item.version !== original.version || !idle(item) ||
      !matchesRequest(ctx, item, mandate) || item.requestId !== original.requestId ||
      !Number.isSafeInteger(item.version) || !Number.isSafeInteger(mandate.version) ||
      ctx.store.jobByRequest(item.requestId) ||
      cycle.mandateId !== mandate.id || cycle.deliveryId !== mandate.deliveryId ||
      !Array.isArray(cycle.subTurns) || cycle.subTurns.some(turn => !turn.finishedAt) ||
      cycle.externalModificationDetected || cycle.rollbackLocked || mandate.autoReviewStatus === 'running' ||
      (item.status === 'completed' ? mandate.status !== 'frozen' :
        !['queued', 'paused', 'suspended'].includes(mandate.status)) ||
      ctx.activeControllers.has(mandate.id) || ctx.activeDispatches.has(mandate.id) ||
      ctx.queue.activeImmediateWriteTitle(item.projectCanonicalKey) || ctx.queue.leasesForItem(item).length) return

  const { task, scope, candidate } = ctx.delivery.getTaskRecord(mandate.deliveryId)
  if (!Number.isSafeInteger(task.version) || task.id !== item.ref.deliveryId || task.source.specId !== mandate.specId ||
      ctx.mandateRepo.listByIndex(BOT_MANDATE_KIND, '$.deliveryId', task.id).some(other =>
        other.id !== mandate.id && OCCUPYING_MANDATE_STATUSES.has(other.status as StoredMandate['status'])) ||
      scope.implement.projectId !== item.projectId || mandate.specVersion !== task.source.version ||
      (mandate.candidateKey && mandate.candidateKey !== scope.candidateKey) ||
      ctx.delivery.closeoutBlocker(task) || task.teamBinding?.mode === 'teamBound' || mandate.teamBindingId ||
      (candidate && (candidate.deliveryId !== task.id || ctx.verifiers.hasActiveWorktreeLease(candidate.worktree)))) return

  if (!ctx.deps.listProcessLeases || !ctx.deps.listJobs || ctx.deps.listProcessLeases().some(lease => !lease.closedAt &&
      (lease.queueItemId === item.id || lease.mandateId === mandate.id || lease.deliveryId === task.id))) return
  if (ctx.deps.listJobs().some(job => {
    const selection = job.agentSelection as { deliveryId?: string; mandateId?: string } | undefined
    return (selection?.deliveryId === task.id || selection?.mandateId === mandate.id) &&
      (job.agentDispatchUncertain || job.status === 'recoveryRequired' || !terminalJobStatus(String(job.status)))
  })) return

  const parents = ctx.mandateRepo.list('botCoordinatorMandate')
  if (parents.some(row => {
    if (!Array.isArray(row.children)) return true
    if (['completed', 'revoked', 'superseded'].includes(String(row.status))) return false
    return row.children.some(child => child.deliveryId === task.id || child.activeMandateId === mandate.id)
  })) return
  if (mandate.coordinatorId && !parents.some(p => p.id === mandate.coordinatorId &&
      ['completed', 'revoked', 'superseded'].includes(String(p.status)))) return

  const bound = (row: { source: { kind: string, id: string } }) =>
    row.source.kind === 'delivery' && row.source.id === task.id
  if (automation.claims.listAll().some(row => bound(row) && !row.releasedAt) ||
      automation.grants.listAll().some(row => bound(row) && row.status === 'active') ||
      automation.runs.listAll().some(row => bound(row) && !row.endedAt)) return
  if (mandate.automation) {
    const run = automation.runs.findById(mandate.automation.runId)
    if (!run?.endedAt || !bound(run) || run.grantId !== mandate.automation.grantId || run.refId !== mandate.id) return
  }

  const guards = [
    { kind: DELIVERY_TASK_KIND, id: task.id, expectedVersion: task.version },
    { kind: BOT_MANDATE_KIND, id: mandate.id, expectedVersion: mandate.version },
    { kind: UNIFIED_QUEUE_KIND, id: item.id, expectedVersion: item.version },
  ]
  const now = new Date().toISOString()
  if (item.status === 'completed') {
    // The old writer finished and persisted its freeze, but never started the optional review.
    const ref = task.freezes.findLast(row => row.revision === scope.revision)
    if (!ref || ref.id !== mandate.frozenId || mandate.autoReviewStatus !== 'not_requested') return
    if (!ctx.deliveryRepo.findFrozen(task.id, ref)) return
    const next = { ...mandate, version: mandate.version + 1, updatedAt: now }
    transitionMandateStatus(next, 'ready_accept')
    ctx.store.commitEffects({ guards, records: [{ kind: BOT_MANDATE_KIND, id: next.id, payload: next }] })
    ctx.deps.queuedNotes?.retainUnconsumed('mandate', mandate.id, 'mandate_frozen')
    ctx.onChanged?.()
    return
  }

  // Commit both state transitions together. A stale request cannot release a replacement writer.
  assertQueueTransition(item.status, 'terminated')
  const ended: StoredQueueItem = { ...item, status: 'terminated', version: item.version + 1, updatedAt: now, pauseReason: reason }
  const next = { ...mandate, version: mandate.version + 1, updatedAt: now, terminatedReason: reason }
  transitionMandateStatus(next, 'terminated')
  const effects = {
    guards,
    records: [
      { kind: BOT_MANDATE_KIND, id: next.id, payload: next },
      { kind: UNIFIED_QUEUE_KIND, id: ended.id, payload: ended },
    ],
  }
  if (ctx.unitOfWork) ctx.unitOfWork.commitEffects(effects, [{
    type: DOMAIN_EVENT_TYPES.QUEUE_ITEM_TRANSITIONED, aggregateId: item.id,
    projectId: item.projectId, payload: { item: ended },
  }])
  else ctx.store.commitEffects(effects)
  ctx.deps.queuedNotes?.retainUnconsumed('mandate', mandate.id, 'mandate_terminated')
  ctx.onChanged?.()
  void ctx.queue.pump()
}

/** Run after recovery and grant reconciliation. No dispatch, forced termination or task status changes. */
export function retireIdleMandates(ctx: MandateRuntimeContext, recoverNotes = false) {
  const automation = new AutomationRepository(ctx.store)
  for (const item of ctx.queue.allItems()) {
    try {
      if (item.status === 'terminated' && item.pauseReason === reason && item.ref.mandateId && recoverNotes) {
        // Re-read the original request after a crash between closure and note retention.
        const { mandate } = getMandateRecord(ctx, item.ref.mandateId)
        if (mandate.status === 'terminated' && mandate.terminatedReason === reason && matchesRequest(ctx, item, mandate)) {
          ctx.deps.queuedNotes?.retainUnconsumed('mandate', mandate.id, 'mandate_terminated')
        }
        continue
      }
      if (!idle(item)) continue
      if (item.status === 'completed') {
        const row = ctx.mandateRepo.find(BOT_MANDATE_KIND, item.ref.mandateId!)
        if (row?.status === 'ready_accept' && recoverNotes && matchesRequest(ctx, item, row as StoredMandate)) {
          ctx.deps.queuedNotes?.retainUnconsumed('mandate', String(row.id), 'mandate_frozen')
        }
        if (row?.status !== 'frozen') continue
      }
      closeOne(ctx, item, automation)
    } catch (cause) {
      // Unavailable projects, missing links and concurrent writes require another read.
      if (!(cause instanceof WorkbenchError)) console.warn('[delivery] 无法核实旧队列项，保留原占用', item.id)
    }
  }
}
