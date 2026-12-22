import { retiredDelivery } from '../../../../protocol/retired-delivery.js'
import { requireLive, requireScope } from './delivery-access.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import {
  assertPlatformSupported
} from '../bot-delivery-types.js'
import {
  loadDeliveryTask, type DeliveryRuntimeContext
} from './delivery-helpers.js'

/** Resolve only the original accepted request (`POST /requests/:requestId/send`). */
export async function sendDeliveryRound(
  ctx: DeliveryRuntimeContext,
  id: string,
  requestId: string,
  _body?: unknown,
) {
  assertPlatformSupported()
  const taskId = opaqueId.parse(id)
  const rid = opaqueId.parse(requestId)
  const task = loadDeliveryTask(ctx, taskId)
  requireLive(task)
  requireScope(ctx, task)
  const attempt = task.attempts.find(a => a.requestId === rid)
  if (!attempt || attempt.withdrawn || (attempt.stopRequested && !attempt.jobId)) {
    throw new WorkbenchError('NOT_FOUND', '找不到或已撤回指定的发轮请求。', 404)
  }
  requireScope(ctx, task, attempt.revision)
  if (attempt.jobId) return { jobId: attempt.jobId }
  return retiredDelivery()
}
