import { getRoot, type Workbench } from '../../../spec-governance/index.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { StoredDeliveryTask } from '../bot-delivery-types.js'

/** A bound task always consumes its own original materials, including linked interactions and prototypes. */
export function readBoundSpec(workbench: Workbench, task: StoredDeliveryTask): string {
  const { specId, version, artifactDigest } = task.source
  const spec = workbench.spec(specId)
  const project = workbench.project(String(spec.projectId))
  if (!project.active || !spec.active || typeof version !== 'string' || typeof artifactDigest !== 'string' ||
      task.teamBinding?.specDigest !== version || !artifactDigest) {
    throw new WorkbenchError('CONFLICT', '原任务的工程、材料或团队绑定无法核实。', 409)
  }
  const captured = workbench.capturedPrimary(specId, version, artifactDigest)
  if (captured !== undefined) return captured
  const current = workbench.source(specId)
  if (sha256(current.text) === artifactDigest && workbench.adoptedVersion(spec, getRoot(project)) === version) {
    return current.text
  }
  throw new WorkbenchError('RECOVERY_REQUIRED', '原任务的正文或关联材料缺失、摘要不符，请恢复原材料后重新核对。', 409)
}
