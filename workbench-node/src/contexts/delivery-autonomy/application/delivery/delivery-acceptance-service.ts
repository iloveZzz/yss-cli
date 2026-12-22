import { canReadScope, requireLive, requireScope } from './delivery-access.js'
import { deliveryInputs } from './delivery-continuity.js'
import { existsSync } from 'node:fs'
import {
  inspectCandidateAudit,
  verifyPinnedCheckout,
  type DeliveryCandidate,
} from '../../../execution-sandbox/index.js'
import { WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { assertDeliveryTransition } from '../../domain/delivery-state-machine.js'
import {
  ACCEPTANCE_REQUEST_KIND,
  acceptanceFields,
  asDeliveryTask,
  assertPlatformSupported,
  currentOperator,
  currentScope,
  DELIVERY_CANDIDATE_KIND, DELIVERY_MAX_ROUNDS,
  DELIVERY_TASK_KIND,
  frozenDigest,
  receiptMatches,
  type AcceptanceEntry,
  type AcceptanceFields,
  type AcceptanceRequest,
  type StoredDeliveryTask
} from '../bot-delivery-types.js'
import {
  assertProjectReadable,
  buildDeliveryTaskView,
  computeAcceptanceBasis,
  hasDeliveryJobReport,
  loadDeliveryJob,
  loadDeliveryTask,
  verifySpecSourceUnchanged,
  type DeliveryRuntimeContext,
} from './delivery-helpers.js'

function getAcceptanceRequest(ctx: DeliveryRuntimeContext, requestId: string): AcceptanceRequest | null {
  return ctx.deliveryRepo.find(ACCEPTANCE_REQUEST_KIND, requestId) as AcceptanceRequest | null
}

function saveAcceptanceRequest(ctx: DeliveryRuntimeContext, request: AcceptanceRequest): void {
  ctx.deliveryRepo.save(ACCEPTANCE_REQUEST_KIND, request.requestId, request as unknown as ModelRow)
}

function matchesAcceptance(
  request: AcceptanceRequest,
  task: StoredDeliveryTask,
  fields: AcceptanceFields,
  entry: AcceptanceEntry,
): boolean {
  return request.entry === entry && request.deliveryId === task.id
    && request.specId === fields.specId && request.specVersion === task.source.version
    && request.frozenId === fields.frozenId && request.passed === fields.passed && request.reason === fields.reason
}

/**
 * Archive a completed pre-approved chained `auto_review` report onto the delivery task's reviews
 * so human acceptance on the Spec page can verify both native verifier credentials and the review report (FR-04.4 / FR-09.2).
 */
export function recordMandateAutoReview(
  ctx: DeliveryRuntimeContext,
  params: {
    deliveryId: string
    mandateId: string
    mandateRevision: number
    frozenId: string
    report: string
  },
): { reviewId: string, jobId: string } {
  const task = loadDeliveryTask(ctx, params.deliveryId)
  const scope = currentScope(task)
  const now = new Date().toISOString()
  const jobId = newId()
  const reviewId = newId()
  const reportText = params.report.trim() || '(自动只读跨仓核对已完成，无额外文字回报)'

  task.reviews.push({
    id: reviewId,
    revision: scope.revision,
    frozenId: params.frozenId,
    jobId,
    clear: false,
    basis: `Mandate ${params.mandateId} (v${params.mandateRevision}) 预批准链式只读跨仓核对回报已归档（待操作者审阅并确认无阻塞）`,
    operator: `Mandate 自动只读核对 (${params.mandateId})`,
    createdAt: now,
  })
  task.version += 1
  task.updatedAt = now
  ctx.store.commitEffects({
    records: [{ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow }],
    events: [
      {
        jobId,
        kind: 'item/completed',
        payload: {
          item: {
            id: newId(),
            type: 'agentMessage',
            phase: 'final_answer',
            text: reportText,
          },
        },
        createdAt: now,
      },
    ],
  })
  ctx.onChanged?.()
  return { reviewId, jobId }
}

export function listAcceptanceRequests(
  ctx: DeliveryRuntimeContext,
  task: StoredDeliveryTask,
  entry: AcceptanceEntry,
) {
  return (ctx.deliveryRepo.listByIndex(ACCEPTANCE_REQUEST_KIND, '$.deliveryId', task.id) as AcceptanceRequest[])
    .filter(request => request.entry === entry && request.specId === task.source.specId)
    .filter(request => !task.receipts.some(receipt => receiptMatches(receipt, request)))
    .map(({ entry: _entry, ...request }): Omit<AcceptanceRequest, 'entry'> => {
      if (request.state === 'prepared' && task.receipts.some(receipt => receipt.frozen.id === request.frozenId)) {
        return { ...request, state: 'failed', failure: '原决定尚未提交，该候选已有生效验收回执。' }
      }
      return request
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function prepareDeliveryAcceptance(
  ctx: DeliveryRuntimeContext,
  id: string,
  body: unknown,
  entry: AcceptanceEntry,
) {
  assertPlatformSupported()
  const task = loadDeliveryTask(ctx, id)
  requireLive(task)
  requireScope(ctx, task)
  if (task.teamBinding?.mode === 'teamBound') {
    throw new WorkbenchError(
      'FORBIDDEN',
      '已绑定团队共享轮次的交付任务不可使用单机直接验收，请在核对后上送团队轮次，由获权验收人在 Electron 桌面或浏览器逐条签收。',
      403,
    )
  }
  const scope = currentScope(task)
  assertProjectReadable(ctx, scope.implement.projectId)
  const fields = acceptanceFields.strict().parse(body)
  if (task.source.specId !== fields.specId) {
    throw new WorkbenchError('INVALID_INPUT', '验收请求中的 Spec 与原任务不匹配。')
  }
  const frozen = task.freezes.findLast(row => row.revision === scope.revision)
  if (frozen?.id !== fields.frozenId || !ctx.deliveryRepo.findFrozen(task.id, frozen)) {
    throw new WorkbenchError('CONFLICT', '冻结候选已更新或不可访问，请重新读取原任务。', 409)
  }
  const existing = getAcceptanceRequest(ctx, fields.requestId)
  if (existing) {
    if (!matchesAcceptance(existing, task, fields, entry)) {
      throw new WorkbenchError('CONFLICT', '验收请求已绑定到其他办理记录。', 409)
    }
    return existing
  }
  if (!['draft', 'review'].includes(task.status) || task.blocked || ctx.isMandateOccupied(task.id)) {
    throw new WorkbenchError('CONFLICT', '原任务当前无法办理验收，请先核对在途步骤或阻塞。', 409)
  }
  if (task.receipts.some(receipt => receipt.frozen.id === frozen.id)) {
    throw new WorkbenchError('CONFLICT', '该冻结候选已有生效验收回执。', 409)
  }
  if (listAcceptanceRequests(ctx, task, entry).some(request => request.frozenId === frozen.id && request.state !== 'failed')) {
    throw new WorkbenchError('CONFLICT', '该候选有一条本入口验收请求尚待核对。', 409)
  }
  const request: AcceptanceRequest = {
    ...fields, deliveryId: task.id, entry, revision: frozen.revision,
    specVersion: task.source.version, createdAt: new Date().toISOString(), state: 'prepared',
  }
  saveAcceptanceRequest(ctx, request)
  return request
}

export async function decideDeliveryAcceptance(
  ctx: DeliveryRuntimeContext,
  id: string,
  cmd: AcceptanceFields & { version: number },
  entry: AcceptanceEntry,
) {
  const task = loadDeliveryTask(ctx, id)
  assertProjectReadable(ctx, currentScope(task).implement.projectId)
  requireScope(ctx, task)
  const previous = task.receipts.find(receipt => receipt.requestId === cmd.requestId)
  if (previous) {
    if (previous.source.specId === cmd.specId && previous.frozen.id === cmd.frozenId
      && previous.passed === cmd.passed && previous.reason === cmd.reason) return buildDeliveryTaskView(ctx, task)
    throw new WorkbenchError('CONFLICT', '原验收请求已记录不同的决定。', 409)
  }
  requireLive(task)
  const fields = { requestId: cmd.requestId, specId: cmd.specId, frozenId: cmd.frozenId, passed: cmd.passed, reason: cmd.reason }
  const request = getAcceptanceRequest(ctx, cmd.requestId) ?? prepareDeliveryAcceptance(ctx, id, fields, entry)
  if (!matchesAcceptance(request, task, cmd, entry) || request.state === 'failed') {
    throw new WorkbenchError('CONFLICT', '原验收请求不可再次提交，请回查其结果。', 409)
  }
  const accepting = ctx.accepting.get(task.id)
  if (accepting) {
    const message = '原任务已有验收请求正在核对。'
    if (accepting !== cmd.requestId) saveAcceptanceRequest(ctx, { ...request, state: 'failed', failure: message })
    throw new WorkbenchError('CONCURRENT_CHANGE', message, 409)
  }
  ctx.accepting.set(task.id, cmd.requestId)
  try {
    saveAcceptanceRequest(ctx, { ...request, state: 'pending' })
    return await applyAcceptanceDecision(ctx, task, cmd)
  } catch (cause) {
    if (!loadDeliveryTask(ctx, task.id).receipts.some(receipt => receiptMatches(receipt, request))) {
      saveAcceptanceRequest(ctx, {
        ...request, state: 'failed',
        failure: cause instanceof WorkbenchError ? cause.message : '验收未能写回，请核对原任务后再次办理。',
      })
    }
    throw cause
  } finally {
    ctx.accepting.delete(task.id)
  }
}

async function applyAcceptanceDecision(
  ctx: DeliveryRuntimeContext,
  task: StoredDeliveryTask,
  cmd: AcceptanceFields & { version: number },
) {
  if (task.teamBinding?.mode === 'teamBound') {
    throw new WorkbenchError(
      'FORBIDDEN',
      '已绑定团队共享轮次的交付任务不可使用单机直接验收，请在核对后上送团队轮次，由获权验收人在 Electron 桌面或浏览器逐条签收。',
      403,
    )
  }
  if (task.version !== cmd.version) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '交付任务已被更新，请刷新当前状态后重试。', 409)
  }
  const scope = currentScope(task)
  const frozenRef = task.freezes.findLast(row => row.revision === scope.revision)
  if (frozenRef?.id !== cmd.frozenId || !ctx.deliveryRepo.findFrozen(task.id, frozenRef)) {
    throw new WorkbenchError('CONFLICT', '只能针对当前最新的可读冻结版本做出验收结论。', 409)
  }
  if (!['draft', 'review'].includes(task.status) || task.blocked || ctx.isMandateOccupied(task.id)) {
    throw new WorkbenchError('CONFLICT', '原任务当前无法办理验收，请先处理原任务的在途步骤或阻塞。', 409)
  }
  if (task.receipts.some(receipt => receipt.frozen.id === frozenRef.id)) {
    throw new WorkbenchError('CONFLICT', '该冻结候选已有生效验收回执。', 409)
  }
  const currentEvidences = task.evidences.filter(e => e.revision === scope.revision && e.frozenId === frozenRef.id)
  if (cmd.passed) {
    await verifySpecSourceUnchanged(ctx, task)
    await verifyPinnedCheckout(scope.implement.checkout)
    const basis = computeAcceptanceBasis(ctx, task, frozenRef)
    const missing = basis.missing[0]
    if (missing) {
      throw new WorkbenchError('CONFLICT', `验收项 ${missing.id} 未满足通过条件（${missing.reason}）。`, 409)
    }
    if (basis.reviewRequired && !basis.reviewClear) {
      throw new WorkbenchError('CONFLICT', '独立只读核对尚未得出明确通过结论（clear=true）。', 409)
    }
    const candidate = ctx.deliveryRepo.find(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
    if (!candidate || candidate.deliveryId !== task.id || candidate.key !== scope.candidateKey ||
        candidate.revision !== scope.revision || candidate.baseHead !== scope.implement.checkout.expectedHead ||
        !existsSync(candidate.worktree)) {
      throw new WorkbenchError('CONFLICT', '候选工作区已丢失，无法核验冻结版本一致性。', 409)
    }
    const snap = ctx.deliveryRepo.findFrozen(task.id, frozenRef)
    const audit = await inspectCandidateAudit(candidate, {
      includePatch: true,
      expectedArtifactPaths: snap?.expectedArtifactPaths, ignoredArtifactPaths: snap?.ignoredArtifactPaths,
    })
    const diff = audit.diff
    const baselineOnly = scope.draft.purpose === 'verify' && snap?.baselineOnly === true
    if (!snap || (baselineOnly
      ? !diff.clean || snap.changes.length > 0 || candidate.baseHead !== scope.implement.checkout.expectedHead ||
        snap.baseline !== candidate.baseHead || !snap.worktreeDigest || snap.deliveryId !== task.id
      : diff.clean)) {
      throw new WorkbenchError('CONFLICT', '冻结快照已缺失或工作区已回空。', 409)
    }
    if (audit.stagedFiles.length > 0 || audit.protectedFiles.length > 0 || audit.unexpectedIgnoredFiles.length > 0) {
      throw new WorkbenchError('CONFLICT', '候选工作区在冻结后出现暂存区或越界文件变化，请重新冻结后再做决定。', 409)
    }
    const recomputed = frozenDigest(snap, diff.diff, candidate.baseHead)
    const liveFiles = diff.allFiles ?? diff.files
    const liveByPath = new Map(liveFiles.map(f => [f.path, f]))
    const manifestMatches =
      snap.changes.length === liveFiles.length &&
      snap.changes.every((c) => {
        const live = liveByPath.get(c.path)
        if (!live) return false
        const liveAfter = live.kind === 'removed' ? null : (live.afterDigest ?? 'modified')
        return liveAfter === c.after
      })
    const treeMatches = !snap.worktreeDigest || snap.worktreeDigest === audit.worktreeDigest
    deliveryInputs(ctx.store, task, undefined, snap)
    if (!manifestMatches || !treeMatches || recomputed !== snap.version.digest || recomputed !== frozenRef.digest) {
      throw new WorkbenchError('CONFLICT', '候选工作区改动在冻结后发生了漂移，请重新冻结后再做决定。', 409)
    }
  }

  if (loadDeliveryTask(ctx, task.id).version !== task.version || ctx.isMandateOccupied(task.id)) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '验收核对期间原任务已更新，请重新读取。', 409)
  }
  assertProjectReadable(ctx, scope.implement.projectId)
  const jobIds = [...new Set(currentEvidences.map(e => e.input.jobId))]
  task.receipts.push({
    requestId: cmd.requestId,
    source: task.source,
    frozen: frozenRef,
    items: scope.items.map(i => i.id),
    evidenceIds: currentEvidences.map(e => e.id),
    jobIds,
    passed: cmd.passed,
    reason: cmd.reason.trim(),
    operator: currentOperator(),
    createdAt: new Date().toISOString(),
  })
  const nextStatus = cmd.passed ? 'passed' : 'returned'
  assertDeliveryTransition(task.status, nextStatus)
  task.status = nextStatus
  task.version += 1
  task.updatedAt = new Date().toISOString()
  ctx.deliveryRepo.save(DELIVERY_TASK_KIND, task.id, task as ModelRow)
  ctx.deps?.episodicLog?.record({
    scopeKind: 'delivery',
    projectId: scope.implement.projectId,
    deliveryId: task.id,
    specId: task.source.specId,
    title: `Spec 验收${cmd.passed ? '通过' : '退回'} · ${task.source.title}`,
    summary: cmd.reason.trim().slice(0, 240),
    filesChangedCount: 0,
    outcome: cmd.passed ? 'accepted' : 'rejected',
  })
  return buildDeliveryTaskView(ctx, task)
}

export function recordDeliveryReview(
  ctx: DeliveryRuntimeContext,
  task: StoredDeliveryTask,
  cmd: { frozenId: string, jobId: string, clear: boolean, basis: string },
) {
  const scope = currentScope(task)
  const frozenRef = task.freezes.findLast(f => f.revision === scope.revision)
  if (!frozenRef || frozenRef.id !== cmd.frozenId || !ctx.deliveryRepo.findFrozen(task.id, frozenRef) ||
      !['draft', 'review'].includes(task.status) || task.blocked || task.teamBinding?.mode === 'teamBound' ||
      ctx.isMandateOccupied(task.id) || !cmd.basis.trim() || task.receipts.some(r => r.frozen.id === frozenRef.id) ||
      ctx.deliveryRepo.listByIndex(ACCEPTANCE_REQUEST_KIND, '$.deliveryId', task.id)
        .some(r => r.frozenId === frozenRef.id && r.state !== 'failed')) {
    throw new WorkbenchError('CONFLICT', '请核对当前修订的最新冻结版本及验收状态。', 409)
  }
  if (task.reviews.length >= DELIVERY_MAX_ROUNDS * 2) {
    throw new WorkbenchError('CONFLICT', '此任务的核对结论数已达上限。', 409)
  }
  const attempt = task.attempts.find(a => a.revision === scope.revision && a.jobId === cmd.jobId && a.frozenId === cmd.frozenId)
  const job = loadDeliveryJob(ctx, cmd.jobId)
  const isManualReview = Boolean(
    attempt?.readable && !attempt.withdrawn && attempt.input.role === 'review' && job && job.status === 'completed' && job.agentStartedAt && hasDeliveryJobReport(ctx, cmd.jobId),
  )
  const isMandateAutoReview = Boolean(
    !attempt && task.reviews.some(r => r.revision === scope.revision && r.frozenId === frozenRef.id && r.jobId === cmd.jobId) &&
      hasDeliveryJobReport(ctx, cmd.jobId),
  )
  if (!isManualReview && !isMandateAutoReview) {
    throw new WorkbenchError('CONFLICT', '请核对当前冻结版本的只读核对轮完整回报。', 409)
  }
  task.reviews.push({
    id: newId(),
    revision: scope.revision,
    frozenId: frozenRef.id,
    jobId: cmd.jobId,
    clear: cmd.clear,
    basis: cmd.basis.trim(),
    operator: currentOperator(),
    createdAt: new Date().toISOString(),
  })
  task.version += 1
  task.updatedAt = new Date().toISOString()
  ctx.deliveryRepo.save(DELIVERY_TASK_KIND, task.id, task as ModelRow)
  return buildDeliveryTaskView(ctx, task)
}

export function listReceiptsForJob(ctx: DeliveryRuntimeContext, jobId: string) {
  const matches = []
  for (const row of ctx.deliveryRepo.list(DELIVERY_TASK_KIND)) {
    const task = asDeliveryTask(row)
    if (!task) continue
    const receipts = task.receipts.filter(receipt => Array.isArray(receipt.jobIds) && receipt.jobIds.includes(jobId) &&
      canReadScope(ctx, task, receipt.frozen.revision))
    if (!receipts.length) continue
    assertProjectReadable(ctx, currentScope(task).implement.projectId)
    for (const receipt of receipts) matches.push({ deliveryId: task.id, ...receipt })
  }
  return matches
}
