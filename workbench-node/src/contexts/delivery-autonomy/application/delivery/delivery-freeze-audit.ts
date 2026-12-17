import { existsSync } from 'node:fs'
import { WorkbenchError } from '../../../../protocol.js'
import { inspectCandidateAudit, verifyPinnedCheckout, type DeliveryCandidate } from '../../../execution-sandbox/index.js'
import { currentScope, DELIVERY_CANDIDATE_KIND, DELIVERY_FROZEN_KIND, DELIVERY_MAX_ROUNDS, type StoredDeliveryTask } from '../bot-delivery-types.js'
import { verifySpecSourceUnchanged, verifyTargetStillValid, type DeliveryRuntimeContext } from './delivery-helpers.js'
import { inspectionChecks } from './delivery-inspection.js'

/** Distinguish an untouched, pinned checkout from a new code candidate before snapshotting. */
export async function auditFreezeInput(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask, finishingJobId?: string) {
  const scope = currentScope(task)
  const baselineOnly = scope.draft.purpose === 'verify'
  const afterEdit = !!finishingJobId && task.status === 'running' && task.attempts.some(attempt =>
    attempt.jobId === finishingJobId && attempt.revision === scope.revision && attempt.input.edit &&
    attempt.input.inspect && !attempt.stopRequested && !attempt.settledLocallyAt)
  if (scope.draft.purpose === 'analyze' || (!afterEdit && !['draft', 'review'].includes(task.status))) {
    throw new WorkbenchError('CONFLICT', '当前状态无法冻结候选版本。', 409)
  }
  if (ctx.isMandateOccupied(task.id)) {
    throw new WorkbenchError('CONFLICT', '当前交付存在占用中的 Mandate，禁止手工冻结候选版本。', 409)
  }
  verifyTargetStillValid(ctx, scope.implement, false)
  if (task.freezes.filter(f => f.revision === scope.revision).length >= DELIVERY_MAX_ROUNDS) {
    throw new WorkbenchError('CONFLICT', '当前修订的冻结版本数量已达上限。', 409)
  }
  await verifySpecSourceUnchanged(ctx, task)
  await verifyPinnedCheckout(scope.implement.checkout)
  const candidate = ctx.deliveryRepo.find(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
  if (!candidate || !existsSync(candidate.worktree)) {
    throw new WorkbenchError('CONFLICT', '候选工作区不存在，无法冻结改动。', 409)
  }
  // Registered test outputs may be ignored by Git. Tracked files always remain part of the audit.
  const outputs = [...new Set(inspectionChecks(ctx, scope).flatMap(check => check.expectedArtifactPaths))].sort()
  const audit = await inspectCandidateAudit(candidate, { includePatch: true, ignoredArtifactPaths: outputs })
  if (audit.stagedFiles.length > 0) {
    throw new WorkbenchError(
      'CONFLICT',
      `候选工作区存在暂存区漂移，请清理后再冻结：${audit.stagedFiles.slice(0, 8).join(', ')}`,
      409,
    )
  }
  if (audit.protectedFiles.length > 0) {
    throw new WorkbenchError(
      'CONFLICT',
      `候选工作区存在受保护路径变化，禁止冻结：${audit.protectedFiles.slice(0, 8).join(', ')}`,
      409,
    )
  }
  if (audit.unexpectedIgnoredFiles.length > 0) {
    throw new WorkbenchError(
      'CONFLICT',
      `候选工作区存在未声明的被忽略越界文件，请清理后再冻结：${audit.unexpectedIgnoredFiles.slice(0, 8).join(', ')}`,
      409,
    )
  }
  const diff = audit.diff
  if (baselineOnly) {
    if (!diff.clean || diff.files.length || candidate.baseHead !== scope.implement.checkout.expectedHead ||
        candidate.deliveryId !== task.id || candidate.key !== scope.candidateKey) {
      throw new WorkbenchError('CONFLICT', '隔离副本与选定提交不一致，不能作为现有版本验收。', 409)
    }
    if (task.freezes.some(f => f.revision === scope.revision)) {
      throw new WorkbenchError('CONFLICT', '当前提交已锁定，请直接复验或核对新修订。', 409)
    }
  } else if (diff.clean || diff.files.length === 0) {
    throw new WorkbenchError('CONFLICT', '当前候选工作区相对于基线没有任何文件改动，无法冻结。', 409)
  }
  if (afterEdit) {
    const prior = task.freezes.findLast(row => row.revision === scope.revision)
    if (prior && ctx.deliveryRepo.find(DELIVERY_FROZEN_KIND, prior.id)?.worktreeDigest === audit.worktreeDigest) {
      throw new WorkbenchError('CONFLICT', '本轮没有产生新的改动，保留原验收结果。可对当前版本复验。', 409)
    }
  }
  if (scope.implement.paths.length > 0) {
    const outOfScope = (diff.allFiles ?? diff.files)
      .flatMap(f => f.previousPath ? [f.path, f.previousPath] : [f.path])
      .filter(rel => !scope.implement.paths.some(p => rel === p || rel.startsWith(`${p}/`)))
    if (outOfScope.length > 0) {
      throw new WorkbenchError(
        'CONFLICT',
        `候选工作区包含允许范围外的改动，禁止冻结：${outOfScope.slice(0, 8).join(', ')}`,
        409,
      )
    }
  }

  return { scope, candidate, audit, outputs, baselineOnly, afterEdit }
}
