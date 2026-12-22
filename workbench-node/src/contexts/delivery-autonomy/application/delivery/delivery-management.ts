import { deliveryVersions, type DeliveryDelta } from '../../../spec-governance/index.js'
import { WorkbenchError } from '../../../../protocol.js'
import {
  ACCEPTANCE_REQUEST_KIND, currentScope, DELIVERY_CANDIDATE_KIND, type StoredDeliveryTask,
} from '../bot-delivery-types.js'
import type { DeliveryRuntimeContext } from './delivery-helpers.js'
import { requireLive, requireScope } from './delivery-access.js'

export function readVersions(ctx: DeliveryRuntimeContext, specId: string) {
  const spec = ctx.workbench.spec(specId)
  return deliveryVersions(ctx.workbench, spec, ctx.workbench.specView(spec, ctx.store.rows('confirmations')).content)
}

export function blocked(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask, excludeMandate = false) {
  const id = task.id
  if (['running', 'admissionPending', 'stopPending', 'canceling'].includes(task.status) ||
      ctx.dispatching.has(id) || task.dispatchRequestId || ctx.canceling.has(id) ||
      [...ctx.activeRuns.values()].some(r => r.deliveryId === id) ||
      task.attempts.some(a => a.jobId && !a.settledLocallyAt && !a.withdrawn)) return '请先停止运行并核对原请求结果。'
  if (!excludeMandate && ctx.isMandateOccupied(id)) return '请先结束执行委托并核实停止结果。'
  if (ctx.preparingWorkspaces.has(currentScope(task).candidateKey)) return '正在准备候选工作区，请稍后重试。'
  if (ctx.accepting.has(id) || ctx.deliveryRepo.listByIndex(ACCEPTANCE_REQUEST_KIND, '$.deliveryId', id)
    .some(r => r.state !== 'failed' && !task.receipts.some(receipt => receipt.frozen.id === r.frozenId))) {
    return '请先核对未完成的验收决定。'
  }
  if (task.teamBinding?.mode === 'teamBound') {
    if (['drifted', 'draftOffline'].includes(task.teamBinding.bindingState ?? '')) return '请先核对团队步骤和归属。'
    const bridge = ctx.deps?.teamBridge
    if (!bridge?.deliveryQueueBlocker) return '请连接团队服务核对原步骤。'
    try { return bridge.deliveryQueueBlocker(task) }
    catch { return '无法核对待上送记录，请检查原团队账号。' }
  }
  return null
}

export function management(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask, delta?: DeliveryDelta, diskDelta?: DeliveryDelta) {
  const scope = currentScope(task)
  const terminal = task.status === 'passed' || task.status === 'canceled'
  const team = task.teamBinding?.mode === 'teamBound'
  const pureDraft = task.status === 'draft' && !task.attempts.some(attempt => attempt.jobId) &&
    !task.freezes.length && !task.receipts.length && !task.evidences.length && !task.reviews.length &&
    !task.scopes.some(s => ctx.store.hasExtension(DELIVERY_CANDIDATE_KIND, s.candidateKey))
  const reason = blocked(ctx, task)
  const needsEnd = !terminal && !pureDraft
  const versionReason = diskDelta ? '请先在规格页核对磁盘材料。' :
    team && ['exitedReadOnly', 'ended'].includes(task.teamBinding?.bindingState ?? '') ? '该团队步骤已停写。' :
    delta && delta.kind !== 'same' &&
    (team || delta.kind !== 'materials') ? (team ? '请回到团队轮次核对采用版本。' : '请核对原规格版本。') : null
  return {
    version: task.version, trash: task.trash, copiedFrom: task.copiedFrom,
    projectId: scope.implement.projectId, projectName: String(ctx.workbench.project(scope.implement.projectId).name),
    revision: scope.revision, itemsCount: scope.items.length, executionCount: task.attempts.filter(a => a.jobId).length,
    taskVersion: task.source.version, delta, diskDelta, team, needsEnd, reason,
    copyReason: reason || (diskDelta ? '请先核对磁盘材料。' : null),
    editReason: reason || versionReason,
    trashReason: reason || (team && !terminal ? '请先结束团队绑定任务，并核对所有上送结果。' : null),
  }
}

export function checkManagement(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask, action: 'revise'|'trash'|'restore'|'copy') {
  requireScope(ctx, task)
  if (action !== 'restore') requireLive(task)
  const info = management(ctx, task)
  const reason = action === 'trash' ? info.trashReason : info.reason
  if (reason) throw new WorkbenchError('CONFLICT', reason, 409)
  return info
}
