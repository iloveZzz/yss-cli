import { retiredDelivery } from '../../../../protocol/retired-delivery.js'
import { normalizeRelativePath } from '../../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { type ModelRow } from '../../../../store.js'
import { canTransitionMandate } from '../../domain/mandate-state-machine.js'
import { isTerminalQueueStatus, type StoredQueueItem } from '../../infrastructure/unified-queue.js'
import {
  asMandate, BOT_MANDATE_KIND, parseIssueMandateInput,
  parseRevokeMandateInput, type MandateStatus,
  type StoredMandate,
  type StoredMandateCycle
} from '../bot-mandate-types.js'
import {
  assertQueueOwner, belongsToMandate, getMandateRecord, saveMandateAndCycle,
  transitionMandateStatus,
  type MandateAdmission,
  type MandateRuntimeContext
} from './mandate-helpers.js'

/** FR-02.3: Flag running/queued Mandates for a project so they safely suspend at sub-turn boundary on Category B project-fact retraction. */
export function suspendRunningForProjectCategoryB(
  ctx: MandateRuntimeContext,
  projectId: string,
  reason: string,
  cutoff?: string,
): number {
  let flagged = 0
  for (const row of ctx.mandateRepo.list('botDeliveryMandate')) {
    const m = asMandate(row)
    if (!m || m.implement.projectId !== projectId || (cutoff && m.issuedAt > cutoff)) continue
    if (m.status === 'running' || m.status === 'queued') {
      ctx.pendingCategoryBSuspend.set(m.id, reason)
      flagged += 1
    }
  }
  if (flagged > 0) ctx.onChanged?.()
  return flagged
}

/** Called by UnifiedQueueService whenever a queue item changes state (e.g., startupReconcile or operator command). */
export function syncMandateFromQueueItem(ctx: MandateRuntimeContext, item: StoredQueueItem): void {
  const mandateId = item.ref.mandateId
  if (!mandateId) return
  const mandate = asMandate(ctx.mandateRepo.find(BOT_MANDATE_KIND, mandateId))
  if (!mandate || !belongsToMandate(item, mandate)) return

  const map: Partial<Record<StoredQueueItem['status'], MandateStatus>> = {
    queued: 'queued',
    paused: 'paused',
    revoking_paused: 'revoking_paused',
    manual_handoff: 'manual_handoff',
    terminated: 'terminated',
  }
  const mapped = map[item.status]
  if (!mapped || mandate.status === mapped) return
  // Do not overwrite terminal/post-freeze states (`frozen`/`auto_review`/`ready_accept`/`superseded`).
  if (['frozen', 'auto_review', 'ready_accept', 'superseded'].includes(mandate.status)) return
  if (!canTransitionMandate(mandate.status, mapped)) return

  transitionMandateStatus(mandate, mapped)
  mandate.version += 1
  mandate.updatedAt = new Date().toISOString()
  if (mapped === 'terminated' && item.pauseReason) {
    mandate.terminatedReason = item.pauseReason
  }
  ctx.mandateRepo.save(BOT_MANDATE_KIND, mandate.id, mandate as ModelRow)
  if (mapped === 'paused' || mapped === 'revoking_paused' || mapped === 'terminated') {
    ctx.deps.queuedNotes?.retainUnconsumed('mandate', mandate.id, `mandate_${mapped}`)
  }
  ctx.onChanged?.()
}

/** Replay an already admitted request. New assignments are retired. */
export async function issueMandate(
  ctx: MandateRuntimeContext,
  deliveryId: string,
  body: unknown,
  admission?: MandateAdmission,
): Promise<{ mandate: StoredMandate, cycle: StoredMandateCycle, queueItem: StoredQueueItem }> {
  const parsed = parseIssueMandateInput(body)
  if (parsed.upstreamFreezeSummaries?.length && !admission?.coordinatorId) {
    throw new WorkbenchError('FORBIDDEN', '上游快照须由原跨仓委托提供。', 403)
  }

  const readPaths = [...new Set(parsed.readPaths.map(normalizeRelativePath))].sort()
  const forbiddenDirs = [...new Set(parsed.forbiddenDirs.map(normalizeRelativePath))].sort()
  const writePaths = [...new Set(parsed.writePaths.map(normalizeRelativePath))].sort()
  const canonicalRequestPayload = {
    deliveryId,
    ...(admission?.automation && { automation: admission.automation }),
    ...(admission?.coordinatorId && { coordinatorId: admission.coordinatorId, snapshots: admission.upstreamSnapshots }),
    readPaths,
    forbiddenDirs,
    writePaths,
    requiredVerifierIds: [...parsed.requiredVerifierIds],
    optionalVerifierIds: [...parsed.optionalVerifierIds],
    budget: parsed.budget,
    acknowledgeExistingChanges: parsed.acknowledgeExistingChanges,
    autoReview: parsed.autoReview,
    triageSource: parsed.triageSource ?? null,
    ...(parsed.upstreamFreezeSummaries && { upstreamFreezeSummaries: parsed.upstreamFreezeSummaries }),
  }
  const expectedRequestDigest = sha256(JSON.stringify(canonicalRequestPayload))

  // Idempotent check via existing queue requestId with strict requestDigest validation (FR-05.1 / AC-08).
  const existingQueue = ctx.queue.findByRequestId(parsed.requestId)
  if (existingQueue) {
    if (existingQueue.requestDigest !== expectedRequestDigest) {
      throw new WorkbenchError('CONFLICT', '同一 requestId 对应的 Mandate 签发请求内容已变化，拒绝受理。', 409)
    }
    if (existingQueue.ref.mandateId) {
      const existing = getMandateRecord(ctx, existingQueue.ref.mandateId)
      return { mandate: existing.mandate, cycle: existing.cycle, queueItem: existingQueue }
    }
    throw new WorkbenchError('CONFLICT', '该 requestId 已被其他队列请求占用，拒绝复用。', 409)
  }

  ctx.delivery.getTaskRecord(deliveryId)
  return retiredDelivery()
}

/**
 * Emergency stop & revoke a queued or running Mandate (FR-08.1 / AC-14).
 * Keeps write occupancy locked in `revoking` until all associated processes are confirmed closed.
 */
export async function revokeMandate(
  ctx: MandateRuntimeContext,
  mandateId: string,
  body: unknown,
): Promise<StoredMandate> {
  const input = parseRevokeMandateInput(body)
  const { mandate, cycle, queueItem } = getMandateRecord(ctx, mandateId)
  if (mandate.version !== input.version) {
    throw new WorkbenchError('CONCURRENT_CHANGE', 'Mandate 状态已被更新，请刷新后重试。', 409)
  }

  if (!queueItem || !belongsToMandate(queueItem, mandate) ||
      cycle.mandateId !== mandate.id || cycle.deliveryId !== mandate.deliveryId) {
    throw new WorkbenchError('CONFLICT', '原队列、授权或修订不一致，请核对原执行记录。', 409)
  }

  assertQueueOwner(ctx, queueItem)
  if (mandate.status === 'queued') {
    if (queueItem.status !== 'queued' || queueItem.closureVerified === false ||
        ctx.queue.leasesForItem(queueItem).length || ctx.activeDispatches.has(mandate.id)) {
      throw new WorkbenchError('CONFLICT', '无法确认原排队请求尚未启动，请先核对执行状态。', 409)
    }
    transitionMandateStatus(mandate, 'terminated')
    mandate.terminatedReason = '操作者撤回待启动 Mandate。'
    saveMandateAndCycle(ctx, mandate, cycle)
    if (queueItem && !isTerminalQueueStatus(queueItem.status)) {
      ctx.queue.transitionInternal(queueItem.id, 'terminated', {
        pauseReason: mandate.terminatedReason,
      })
    }
    return mandate
  }

  if (mandate.status === 'running') {
    transitionMandateStatus(mandate, 'revoking')
    mandate.terminatedReason = '操作者触发紧急停止并撤销 Mandate，等待在途进程封闭。'
    saveMandateAndCycle(ctx, mandate, cycle)
    if (queueItem) {
      ctx.queue.transitionInternal(queueItem.id, 'revoking', {
        closureVerified: false,
        pauseReason: mandate.terminatedReason,
      })
    }
    const controller = ctx.activeControllers.get(mandate.id)
    controller?.abort()
    ctx.deps.queuedNotes?.retainUnconsumed('mandate', mandate.id, 'mandate_revoking')
    return getMandateRecord(ctx, mandate.id).mandate
  }

  if (mandate.status === 'auto_review') {
    const controller = ctx.activeControllers.get(mandate.id)
    if (controller) {
      controller.abort()
      return getMandateRecord(ctx, mandate.id).mandate
    }
    if (queueItem.status !== 'completed' || ctx.activeDispatches.has(mandate.id) ||
        ctx.queue.leasesForItem(queueItem).length || !ctx.deps.listProcessLeases ||
        ctx.deps.listProcessLeases().some(lease => !lease.closedAt &&
          (lease.mandateId === mandate.id || lease.deliveryId === mandate.deliveryId))) {
      throw new WorkbenchError('CONFLICT', '原核对进程尚未确认结束，请先核实进程。', 409)
    }
    mandate.autoReviewStatus = 'stopped'
    mandate.autoReviewDetail = '操作者手动停止自动只读核对，已保留冻结实现候选，请核对原记录。'
    transitionMandateStatus(mandate, 'ready_accept')
    saveMandateAndCycle(ctx, mandate, cycle)
    return mandate
  }

  throw new WorkbenchError('CONFLICT', `当前 Mandate 状态（${mandate.status}）不支持撤权操作。`, 409)
}
