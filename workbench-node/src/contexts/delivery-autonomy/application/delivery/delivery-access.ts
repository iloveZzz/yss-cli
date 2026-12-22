import { existsSync } from 'node:fs'
import type { WorkbenchStore } from '../../../../store.js'
import type { Workbench } from '../../../spec-governance/index.js'
import { WorkbenchError } from '../../../../protocol.js'
import { DeliveryRepository } from '../../infrastructure/delivery-autonomy-repositories.js'
import { currentScope, candidatePath, DELIVERY_CANDIDATE_KIND, type DeliveryScope, type StoredDeliveryTask, type StoredFrozenRef } from '../bot-delivery-types.js'

export function createFrozenSnapshotCheck(store: WorkbenchStore) {
  const deliveries = new DeliveryRepository(store)
  return (deliveryId: string, ref: StoredFrozenRef) => !!deliveries.findFrozen(deliveryId, ref)
}

export function canReadScope(ctx: { workbench: Workbench }, task: StoredDeliveryTask, revision: number) {
  const scope = task.scopes.find(s => s.revision === revision)
  try {
    return !!scope && ctx.workbench.project(String(ctx.workbench.spec(task.source.specId).projectId)).active === true &&
      ctx.workbench.project(scope.implement.projectId).active === true &&
      (!scope.review || ctx.workbench.project(scope.review.projectId).active === true)
  } catch { return false }
}

export function requireScope(ctx: { workbench: Workbench }, task: StoredDeliveryTask, revision = currentScope(task).revision) {
  if (!canReadScope(ctx, task, revision)) throw new WorkbenchError('NOT_FOUND', '任务关联的规格或工程已不可访问。', 404)
}

export function requireLive(task: StoredDeliveryTask) {
  if (task.trash) throw new WorkbenchError('CONFLICT', '任务已移入回收站，仅可查阅或恢复。', 409)
}

export function revisionHistory(ctx: { store: WorkbenchStore; workbench: Workbench }, task: StoredDeliveryTask,
  allowed: Map<number, DeliveryScope>) {
  const current = currentScope(task)
  return [...allowed.values()].map(s => ({
    revision: s.revision, changes: s.changes,
    sourceVersion: s.sourceVersion ?? (s.revision === current.revision ? task.source.version : undefined),
    goal: s.draft.goal, projectName: ctx.workbench.project(s.implement.projectId).name,
    candidateMissing: ctx.store.hasExtension(DELIVERY_CANDIDATE_KIND, s.candidateKey) &&
      !existsSync(candidatePath(ctx.store.directory, s.candidateKey)),
  }))
}
