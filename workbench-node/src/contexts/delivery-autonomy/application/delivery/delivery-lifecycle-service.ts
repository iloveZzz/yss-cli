import { canReadScope, requireLive, requireScope } from './delivery-access.js'
import { management, checkManagement, readVersions } from './delivery-management.js'
import { type DeliveryCandidate } from '../../../execution-sandbox/index.js'
import { encodeDshRecord, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { assertDeliveryTransition } from '../../domain/delivery-state-machine.js'
import {
  asDeliveryTask,
  assertPlatformSupported, currentScope, DELIVERY_CANDIDATE_KIND,
  DELIVERY_TASK_KIND,
  DELIVERY_SESSION_KIND,
  sessionKey, currentOperator,
  type AcceptanceEntry, type DeliveryScope, type StoredDeliveryTask
} from '../bot-delivery-types.js'
import { listAcceptanceRequests } from './delivery-acceptance-service.js'
import {
  assertDeliveryTaskVersion, buildDeliveryTaskView, loadDeliveryJob,
  loadDeliveryTask,
  resolveDeliverySource, type DeliveryRuntimeContext
} from './delivery-helpers.js'

/** Retire native sessions and previews only for the affected project, revision and role. */
export function invalidatePreparedAttemptsForProject(
  ctx: DeliveryRuntimeContext,
  projectId: string,
  reason: string,
  inTx = false,
  cutoff?: string,
): number {
  let invalidated = 0
  const now = new Date().toISOString()
  for (const row of ctx.deliveryRepo.list(DELIVERY_TASK_KIND)) {
    const task = asDeliveryTask(row)
    if (!task) continue
    let touched = false
    for (const scope of task.scopes) {
      for (const role of ['implement', 'review'] as const) {
        if (scope[role]?.projectId !== projectId) continue
        const key = sessionKey(task.id, scope.revision, role)
        const session = ctx.deliveryRepo.find(DELIVERY_SESSION_KIND, key)
        const inFlight = task.attempts.some(a => a.revision === scope.revision && a.input?.role === role &&
          a.jobId && !a.settledLocallyAt && (!cutoff || a.createdAt <= cutoff))
        if (!session && !inFlight || cutoff && String(session?.updatedAt ?? '') > cutoff) continue
        const reset = { deliveryId: task.id, contextGeneration: newId(), updatedAt: now }
        if (inTx) ctx.deliveryRepo.collection(DELIVERY_SESSION_KIND).writeInTx(key, reset)
        else ctx.deliveryRepo.save(DELIVERY_SESSION_KIND, key, reset)
        touched = true
      }
    }
    for (const attempt of task.attempts) {
      if (cutoff && attempt.createdAt > cutoff) continue
      const scope = task.scopes.find(s => s.revision === attempt.revision) ?? currentScope(task)
      const target = attempt.input?.role === 'review' && scope.review ? scope.review : scope.implement
      if (target.projectId !== projectId) continue
      if (!attempt.withdrawn && !attempt.projectFactsInvalidated) {
        attempt.projectFactsInvalidated = true
        attempt.projectFactsInvalidatedReason = reason
        touched = true
        if (!attempt.jobId) invalidated += 1
      }
    }
    if (touched) {
      task.version += 1
      task.updatedAt = now
      if (inTx) ctx.deliveryRepo.collection(DELIVERY_TASK_KIND).writeInTx(task.id, task)
      else ctx.deliveryRepo.save(DELIVERY_TASK_KIND, task.id, task as ModelRow)
    }
  }
  if (!inTx && invalidated > 0) ctx.onChanged?.()
  return invalidated
}

/** Return true when the delivery task has an unsettled manual edit/admission/stop round (FR-01.2 / AC-13). */
export function hasActiveManualRound(ctx: DeliveryRuntimeContext, deliveryId: string): boolean {
  const task = loadDeliveryTask(ctx, deliveryId)
  if (['running', 'admissionPending', 'stopPending', 'canceling'].includes(task.status)) return true
  if (Array.from(ctx.activeRuns.values()).some(r => r.deliveryId === task.id)) return true
  return task.attempts.some(
    a => a.input.role === 'implement' && a.input.edit && !a.withdrawn && a.jobId !== null && a.settledLocallyAt === null,
  )
}

/** Expose loaded task, active scope, and candidate record for Mandate orchestration. */
export function getDeliveryTaskRecord(
  ctx: DeliveryRuntimeContext,
  deliveryId: string,
): { task: StoredDeliveryTask, scope: DeliveryScope, candidate: DeliveryCandidate | null } {
  const task = loadDeliveryTask(ctx, deliveryId)
  const scope = currentScope(task)
  const candidate = ctx.deliveryRepo.find(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
  requireLive(task)
  requireScope(ctx, task)
  return { task, scope, candidate }
}

export function listActiveTeamCandidatesForSpec(ctx: DeliveryRuntimeContext, specId: string) {
  return ctx.deliveryRepo.listActiveTeamCandidatesForSpec(specId)
}

/** List delivery task summaries, optionally filtered by `specId`. */
export function listDeliveries(ctx: DeliveryRuntimeContext, specId?: string, bin: 'active'|'trash'|'all' = 'active') {
  assertPlatformSupported()
  const filterId = specId ? opaqueId.parse(specId) : null
  const all = ctx.deliveryRepo.list(DELIVERY_TASK_KIND)
    .map(asDeliveryTask)
    .filter((t): t is StoredDeliveryTask => t !== null && (!filterId || t.source.specId === filterId))
    .filter(t => (bin === 'all' || Boolean(t.trash) === (bin === 'trash')) && canReadScope(ctx, t, currentScope(t).revision))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
  const versions = new Map<string, ReturnType<typeof readVersions>>()
  const info = (task: StoredDeliveryTask) => {
    const id = task.source.specId
    if (!versions.has(id)) versions.set(id, readVersions(ctx, id))
    const source = versions.get(id)!
    return management(ctx, task, source.task(task.source.version), source.disk)
  }
  return all.map(t => ({
    ...info(t),
    id: t.id,
    specId: t.source.specId,
    title: t.source.title,
    goal: currentScope(t).draft.goal ?? null,
    purpose: currentScope(t).draft.purpose,
    status: t.status,
    createdAt: t.createdAt,
  }))
}

/** Load Spec source metadata, live Git checkout, and `AC-*` acceptance declarations. */
export async function readDeliverySource(ctx: DeliveryRuntimeContext, specId: string) {
  assertPlatformSupported()
  const resolved = await resolveDeliverySource(ctx, specId)
  return {
    source: resolved.source,
    items: resolved.items,
  }
}

/** Fetch full view of an existing delivery task. */
export function getDeliveryView(
  ctx: DeliveryRuntimeContext,
  id: string,
  specId?: string,
  entry?: AcceptanceEntry,
) {
  assertPlatformSupported()
  const task = loadDeliveryTask(ctx, id)
  requireScope(ctx, task)
  const versions = readVersions(ctx, task.source.specId)
  const related = ctx.deliveryRepo.list(DELIVERY_TASK_KIND).map(asDeliveryTask).flatMap(t =>
    t && t.source.specId === task.source.specId && (t.copiedFrom?.id === task.id || task.copiedFrom?.id === t.id)
      && canReadScope(ctx, t, currentScope(t).revision)
      ? [{ id: t.id, goal: currentScope(t).draft.goal, original: task.copiedFrom?.id === t.id, trashed: !!t.trash }] : [])
  return {
    related,
    ...buildDeliveryTaskView(ctx, task, specId),
    ...management(ctx, task, versions.task(task.source.version), versions.disk),
    ...(entry && { acceptanceRequests: listAcceptanceRequests(ctx, task, entry) }),
  }
}

export async function changeTrash(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask,
  command: { action: 'trash', end: boolean } | { action: 'restore' }) {
  if (task.teamBinding?.mode === 'teamBound') {
    checkManagement(ctx, task, command.action)
    const bridge = ctx.deps?.teamBridge
    if (!bridge?.verifyDeliveryManagement) throw new WorkbenchError('CONFLICT', '暂时无法核实原团队权限。', 409)
    await bridge.verifyDeliveryManagement(task)
    assertDeliveryTaskVersion(ctx, task)
  }
  const info = checkManagement(ctx, task, command.action)
  const now = new Date().toISOString()
  if (command.action === 'restore') {
    if (!task.trash) throw new WorkbenchError('CONFLICT', '该任务已不在回收站。', 409)
    delete task.trash
  } else {
    if (info.needsEnd && !command.end) throw new WorkbenchError('CONFLICT', '请明确确认结束办理并移入回收站。', 409)
    task.trash = { at: now, by: currentOperator(), previousStatus: task.status }
    if (info.needsEnd) {
      assertDeliveryTransition(task.status, 'canceled')
      task.status = 'canceled'
    }
    for (const attempt of task.attempts) if (!attempt.jobId) attempt.withdrawn = true
  }
  // No intervening asynchronous work: status, visibility and version commit together.
  task.version++
  task.updatedAt = now
  ctx.deliveryRepo.save(DELIVERY_TASK_KIND, task.id, task)
  ctx.onChanged?.()
  return { id: task.id, version: task.version, status: task.status, trash: task.trash }
}

export async function cancelDeliveryTask(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask) {
  if (task.status === 'canceled') return buildDeliveryTaskView(ctx, task)
  if (task.status === 'passed') throw new WorkbenchError('CONFLICT', '已通过验收的交付不可取消。', 409)
  if (ctx.isMandateOccupied(task.id)) {
    throw new WorkbenchError('CONFLICT', '当前交付存在占用中的 Mandate，请先紧急撤权并核实进程封闭后再取消交付。', 409)
  }
  if (ctx.preparingWorkspaces.has(currentScope(task).candidateKey)) {
    throw new WorkbenchError('CONFLICT', '请等待候选工作区准备完成后重试。', 409)
  }
  if (['draft', 'review', 'returned'].includes(task.status)) {
    const { reason } = management(ctx, task)
    if (reason) throw new WorkbenchError('CONFLICT', reason, 409)
  }
  if (ctx.canceling.has(task.id)) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '父任务取消仍在核对。', 409)
  }
  ctx.canceling.add(task.id)
  try {
    if (task.status !== 'canceling') {
      assertDeliveryTransition(task.status, 'canceling')
      task.status = 'canceling'
      task.version += 1
      task.updatedAt = new Date().toISOString()
      ctx.deliveryRepo.save(DELIVERY_TASK_KIND, task.id, task as ModelRow)
      ctx.onChanged?.()
    }
    return await finishDeliveryCancellation(ctx, task)
  } finally {
    ctx.canceling.delete(task.id)
  }
}

async function finishDeliveryCancellation(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask) {
  const running = Array.from(ctx.activeRuns.values()).filter(r => r.deliveryId === task.id)
  for (const run of running) run.controller.abort()
  if (running.length) {
    await Promise.allSettled(running.map(r => r.done))
  }

  const refreshed = loadDeliveryTask(ctx, task.id)
  const now = new Date().toISOString()
  if (ctx.dispatching.has(task.id) || refreshed.status !== 'canceling' ||
      refreshed.attempts.some(a => a.jobId && !a.settledLocallyAt && !confirmedFinished(ctx, refreshed.id, a)) ||
      refreshed.attempts.some(a => !a.jobId && !a.withdrawn && ctx.store.jobByRequest(a.requestId)) ||
      (refreshed.dispatchRequestId && !refreshed.attempts.some(a => a.requestId === refreshed.dispatchRequestId))) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '原轮受理或进程封闭尚未核实，保留取消请求与工程占用。', 409)
  }
  for (const attempt of refreshed.attempts) {
    if (attempt.settledLocallyAt) continue
    attempt.stopRequested = true
    if (!attempt.jobId) attempt.withdrawn = true
    attempt.settledLocallyAt = now
  }

  // Cancellation revokes execution only. Historical sessions and checkouts are still owned.
  refreshed.status = 'canceled'
  delete refreshed.dispatchRequestId
  saveReconciledTask(ctx, refreshed, now)
  return buildDeliveryTaskView(ctx, refreshed)
}

function saveReconciledTask(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask, now: string) {
  const expectedVersion = task.version
  task.version++
  task.updatedAt = now
  ctx.store.commitEffects({
    guards: [{ kind: DELIVERY_TASK_KIND, id: task.id, expectedVersion }],
    records: [{ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow }],
  })
  ctx.onChanged?.()
}

type Attempt = StoredDeliveryTask['attempts'][number]

function matchingJob(ctx: DeliveryRuntimeContext, id: string, attempt: Attempt) {
  if (!attempt.jobId || ctx.activeRuns.has(attempt.jobId)) return null
  const job = loadDeliveryJob(ctx, attempt.jobId)
  const selection = job?.agentSelection as ModelRow | undefined
  return job?.id === attempt.jobId && job?.requestId === attempt.requestId && selection?.deliveryId === id ? job : null
}

function confirmedFinished(ctx: DeliveryRuntimeContext, id: string, attempt: Attempt) {
  const job = matchingJob(ctx, id, attempt)
  return job && terminalJobStatus(String(job.status)) && job.status !== 'recoveryRequired' &&
    !job.agentDispatchUncertain && ctx.deps?.hasActiveLease?.(id, attempt.jobId ?? undefined) === false
}

/** Startup is observation only for live or unconfirmed writers. Keep the original checkout and request. */
export async function startupReconcileDeliveries(ctx: DeliveryRuntimeContext): Promise<void> {
  const now = new Date().toISOString()
  for (const row of ctx.deliveryRepo.list(DELIVERY_TASK_KIND)) {
    const task = asDeliveryTask(row)
    if (!task || !['running', 'stopPending', 'canceling', 'admissionPending'].includes(task.status)
      || ctx.dispatching.has(task.id) || ctx.canceling.has(task.id)
      || [...ctx.activeRuns.values()].some(run => run.deliveryId === task.id)) continue

    const issued = task.attempts.filter(a => a.jobId || a.requestId === task.dispatchRequestId)
    if (!issued.length || (task.dispatchRequestId && !issued.some(a => a.requestId === task.dispatchRequestId))) continue
    let changed = false
    for (const attempt of issued) {
      if (attempt.settledLocallyAt) continue
      if (confirmedFinished(ctx, task.id, attempt)) {
        attempt.settledLocallyAt = now
        changed = true
        continue
      }
      const job = matchingJob(ctx, task.id, attempt)
      if (!job || job.status === 'recoveryRequired' || (terminalJobStatus(String(job.status)) && !job.agentDispatchUncertain)) continue
      const recovery = { ...job, status: 'recoveryRequired', agentDispatchUncertain: true, updatedAt: now }
      ctx.store.commitEffects({
        guards: [{ kind: DELIVERY_TASK_KIND, id: task.id, expectedVersion: task.version }],
        records: [{ kind: 'job', id: String(job.id), payload: encodeDshRecord('job', recovery) }],
      })
    }
    if (issued.every(a => a.settledLocallyAt)) {
      task.status = task.status === 'canceling' ? 'canceled' : 'review'
      delete task.dispatchRequestId
      changed = true
    }
    if (changed) saveReconciledTask(ctx, task, now)
  }
}
