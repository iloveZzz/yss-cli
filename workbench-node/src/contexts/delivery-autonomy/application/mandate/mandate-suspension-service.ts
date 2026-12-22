import { retiredDelivery } from '../../../../protocol/retired-delivery.js'
import { normalizeRelativePath } from '../../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import {
  type StoredQueueItem
} from '../../infrastructure/unified-queue.js'
import {
  BOT_MANDATE_RECEIPT_KIND, parseResolveSuspensionInput, type StoredMandate,
  type StoredMandateCycle
} from '../bot-mandate-types.js'
import {
  belongsToMandate, getMandateRecord,
  assertQueueOwner, markLatestEscalationResolved, saveMandateAndCycle,
  transitionMandateStatus, type MandateRuntimeContext
} from './mandate-helpers.js'

/**
 * Resolve a suspended Mandate escalation card (FR-02.3 / AC-03, AC-12, AC-13, AC-14).
 */
export async function resolveMandateSuspension(
  ctx: MandateRuntimeContext,
  mandateId: string,
  body: unknown,
): Promise<{ mandate: StoredMandate, cycle: StoredMandateCycle, queueItem: StoredQueueItem | null }> {
  const cmd = parseResolveSuspensionInput(body)
  let receiptDigest: string | null = null
  if (cmd.action === 'answer_question' || cmd.action === 'revise_and_resume') {
    const canonical =
      cmd.action === 'answer_question'
        ? {
            mandateId,
            action: cmd.action,
            answer: cmd.answer,
            acknowledgeExternalModification: cmd.acknowledgeExternalModification,
          }
        : {
            mandateId,
            action: cmd.action,
            contextMode: cmd.contextMode,
            addWritePaths: [...new Set(cmd.addWritePaths.map(normalizeRelativePath))].sort(),
            addReadPaths: [...new Set(cmd.addReadPaths.map(normalizeRelativePath))].sort(),
            requiredVerifierIds: cmd.requiredVerifierIds ?? null,
            optionalVerifierIds: cmd.optionalVerifierIds ?? null,
            additionalRounds: cmd.additionalRounds,
            additionalActiveDurationMs: cmd.additionalActiveDurationMs,
            verifierTimeoutMs: cmd.verifierTimeoutMs ?? null,
            sameErrorThreshold: cmd.sameErrorThreshold ?? null,
            maxTokens: cmd.maxTokens === undefined ? 'keep' : cmd.maxTokens,
            acknowledgeExternalModification: cmd.acknowledgeExternalModification,
          }
    receiptDigest = sha256(JSON.stringify(canonical))
    const existingReceipt = ctx.mandateRepo.find(BOT_MANDATE_RECEIPT_KIND, cmd.requestId)
    if (existingReceipt) {
      if (existingReceipt.actionDigest !== receiptDigest || typeof existingReceipt.resultMandateId !== 'string') {
        throw new WorkbenchError('CONFLICT', '该 requestId 已用于其他 Mandate 处置请求，拒绝复用。', 409)
      }
      return getMandateRecord(ctx, existingReceipt.resultMandateId)
    }
    const existingQueue = ctx.queue.findByRequestId(cmd.requestId)
    if (existingQueue) {
      if (existingQueue.ref.mandateId) {
        const target = getMandateRecord(ctx, existingQueue.ref.mandateId)
        if (target.mandate.id === mandateId || target.mandate.parentMandateId === mandateId) {
          return target
        }
      }
      throw new WorkbenchError('CONFLICT', '该 requestId 已被其他队列请求占用，拒绝复用。', 409)
    }
    if (ctx.store.mutationReceipt(cmd.requestId) || ctx.store.jobByRequest(cmd.requestId)) {
      throw new WorkbenchError('CONFLICT', '该 requestId 已被工作台其他操作占用，拒绝复用。', 409)
    }
  }

  const { mandate, cycle, queueItem } = getMandateRecord(ctx, mandateId)
  if (mandate.version !== cmd.version) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '挂起升级单已被另一入口处理，请刷新查看最新权威状态。', 409)
  }
  if (mandate.status !== 'suspended') {
    throw new WorkbenchError('CONFLICT', '只有处于挂起待处置（suspended）的 Mandate 可执行处置。', 409)
  }
  if (cmd.action !== 'manual_handoff' && cmd.action !== 'cancel') return retiredDelivery()
  if (!queueItem || !belongsToMandate(queueItem, mandate) || queueItem.status !== 'suspended' ||
      cycle.mandateId !== mandate.id || cycle.deliveryId !== mandate.deliveryId || ctx.activeControllers.has(mandate.id) ||
      ctx.activeDispatches.has(mandate.id) || ctx.queue.leasesForItem(queueItem).length) {
    throw new WorkbenchError('LOCKED', '请先核对原委托、队列与进程状态。', 409)
  }
  assertQueueOwner(ctx, queueItem)

  const now = new Date().toISOString()

  if (cmd.action === 'manual_handoff') {
    const { task: deliveryTask } = ctx.delivery.getTaskRecord(mandate.deliveryId)
    if (ctx.deps.teamBridge && deliveryTask.teamBinding?.mode === 'teamBound') {
      ctx.deps.teamBridge.exitTeamToReadOnly(deliveryTask.id)
    }
    transitionMandateStatus(mandate, 'manual_handoff')
    markLatestEscalationResolved(cycle, 'manual_handoff', now)
    saveMandateAndCycle(ctx, mandate, cycle)
    const updatedQueue = queueItem
      ? ctx.queue.transitionInternal(queueItem.id, 'manual_handoff', {
          pauseReason: deliveryTask.teamBinding?.mode === 'teamBound'
            ? '操作者退出团队自驱并保留本机只读参考（不转为单机验收）。'
            : '操作者退出自驱回归手工，已保留候选并释放队列。',
        })
      : null
    return { mandate, cycle, queueItem: updatedQueue }
  }

  if (cmd.action === 'cancel') {
    transitionMandateStatus(mandate, 'terminated')
    mandate.terminatedReason = '操作者在挂起态取消并终结交付。'
    markLatestEscalationResolved(cycle, 'canceled', now)
    saveMandateAndCycle(ctx, mandate, cycle)
    const updatedQueue = queueItem
      ? ctx.queue.transitionInternal(queueItem.id, 'terminated', {
          pauseReason: mandate.terminatedReason,
        })
      : null
    return { mandate, cycle, queueItem: updatedQueue }
  }

  return retiredDelivery()
}
