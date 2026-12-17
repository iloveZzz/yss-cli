import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { z } from 'zod'
import {
  prepareCandidateWorktree,
  pruneOrphanDeliveryWorktrees,
  removeCandidateWorktree,
  type DeliveryCandidate,
} from '../../../execution-sandbox/index.js'
import { encodeDshRecord, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { recordedDeliveryLifecycle } from '../../../../kernel/storage/local-records.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { assertDeliveryTransition } from '../../domain/delivery-state-machine.js'
import {
  asDeliveryTask,
  assertPlatformSupported,
  createSchema,
  currentScope,
  DELIVERY_CANDIDATE_KIND,
  DELIVERY_TASK_KIND,
  DELIVERY_SESSION_KIND,
  sessionKey,
  draftSchema,
  sessionsDirForRound,
  type AcceptanceEntry,
  type DeliveryHandoffOrigin,
  type DeliveryReturnedOrigin,
  type DeliveryScope,
  type DeliveryTeamBinding,
  type StoredDeliveryTask,
} from '../bot-delivery-types.js'
import { listAcceptanceRequests } from './delivery-acceptance-service.js'
import {
  assertDeliveryTaskVersion,
  assertProjectReadable,
  buildDeliveryTaskView,
  filterScopeItems,
  loadDeliveryJob,
  loadDeliveryTask,
  resolveDeliverySource,
  resolveDeliveryTarget,
  verifySpecSourceUnchanged,
  type DeliveryRuntimeContext,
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
  return { task, scope, candidate }
}

export function listActiveTeamCandidatesForSpec(ctx: DeliveryRuntimeContext, specId: string) {
  return ctx.deliveryRepo.listActiveTeamCandidatesForSpec(specId)
}

/** List delivery task summaries, optionally filtered by `specId`. */
export function listDeliveries(ctx: DeliveryRuntimeContext, specId?: string) {
  assertPlatformSupported()
  const filterId = specId ? opaqueId.parse(specId) : null
  const all = ctx.deliveryRepo.list(DELIVERY_TASK_KIND)
    .map(asDeliveryTask)
    .filter((t): t is StoredDeliveryTask => t !== null && (!filterId || t.source.specId === filterId))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
  return all.map(t => ({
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
  assertProjectReadable(ctx, currentScope(task).implement.projectId)
  return {
    ...buildDeliveryTaskView(ctx, task, specId),
    ...(entry && { acceptanceRequests: listAcceptanceRequests(ctx, task, entry) }),
  }
}

/** Create a new Bot Delivery task record in draft status. */
export async function createDeliveryTask(ctx: DeliveryRuntimeContext, id: string, body: unknown) {
  assertPlatformSupported()
  const taskId = opaqueId.parse(id)
  if (ctx.store.hasExtension(DELIVERY_TASK_KIND, taskId)) {
    throw new WorkbenchError('CONFLICT', '该交付任务标识已存在。', 409)
  }
  const parsed = createSchema.parse(body)
  const resolved = await resolveDeliverySource(ctx, parsed.specId)
  if (resolved.source.version !== parsed.specVersion) {
    throw new WorkbenchError('CONCURRENT_CHANGE', 'Spec 版本已更新，请刷新后重建交付任务。', 409)
  }
  const items = filterScopeItems(resolved.items, parsed.draft.items, parsed.teamBinding?.mode)
  const implement = await resolveDeliveryTarget(ctx, parsed.draft.implement, String(resolved.spec.projectId), 'implement')
  ctx.deps?.assertProjectNotLockedByRecovery?.(ctx.store, implement.projectId)
  const review = parsed.draft.review
    ? await resolveDeliveryTarget(ctx, parsed.draft.review, String(resolved.spec.projectId), 'review')
    : null

  let teamBinding: DeliveryTeamBinding | undefined
  if (parsed.teamBinding) {
    if (parsed.teamBinding.mode === 'localOnly') {
      teamBinding = { mode: 'localOnly' }
    } else {
      if (!ctx.deps?.teamBridge) {
        throw new WorkbenchError('NOT_READY', '当前工作台未启用团队交付桥接。', 501)
      }
      const specDigest = resolved.source.version
      teamBinding = await ctx.deps.teamBridge.resolveTeamBindingForCreate({
        deliveryId: taskId,
        specId: parsed.specId,
        specDigest,
        implementProjectId: parsed.draft.implement.projectId,
        selectedItems: items.map(item => item.id),
        input: parsed.teamBinding,
      })
    }
  }

  const now = new Date().toISOString()
  const lifecycle = teamBinding?.mode === 'teamBound' ? undefined
    : recordedDeliveryLifecycle(ctx.store, parsed.specId, parsed.specVersion)
  const task: StoredDeliveryTask = {
    id: taskId,
    version: 1,
    status: 'draft',
    source: { ...resolved.source, ...(lifecycle && { lifecycle }) },
    createdAt: now,
    updatedAt: now,
    blocked: null,
    scopes: [
      {
        revision: 1,
        candidateKey: newId(),
        draft: parsed.draft,
        items,
        implement,
        review,
      },
    ],
    attempts: [],
    freezes: [],
    evidences: [],
    reviews: [],
    receipts: [],
    ...(teamBinding ? { teamBinding } : {}),
    ...(parsed.returnedOrigin ? { returnedOrigin: parsed.returnedOrigin as DeliveryReturnedOrigin } : {}),
  }
  ctx.deliveryRepo.save(DELIVERY_TASK_KIND, taskId, task as ModelRow)
  return buildDeliveryTaskView(ctx, task)
}

/** Create a brand-new read-only starting delivery task initialized from cross-member handoff (FR-07.2 / AC-10). */
export async function createHandoffDeliveryTask(
  ctx: DeliveryRuntimeContext,
  params: {
    deliveryId: string
    specId: string
    specVersion: string
    draft: z.infer<typeof draftSchema>
    candidate: DeliveryCandidate
    teamBinding: DeliveryTeamBinding
    handoffOrigin: DeliveryHandoffOrigin
  },
) {
  assertPlatformSupported()
  const taskId = opaqueId.parse(params.deliveryId)
  if (ctx.store.hasExtension(DELIVERY_TASK_KIND, taskId)) {
    throw new WorkbenchError('CONFLICT', '该交付任务标识已存在。', 409)
  }
  const resolved = await resolveDeliverySource(ctx, params.specId)
  if (resolved.source.version !== params.specVersion) {
    throw new WorkbenchError('CONCURRENT_CHANGE', 'Spec 版本已更新，请刷新后重试跨成员接力。', 409)
  }
  const items = filterScopeItems(resolved.items, params.draft.items, params.teamBinding.mode)
  const implement = await resolveDeliveryTarget(ctx, params.draft.implement, String(resolved.spec.projectId), 'implement')
  const now = new Date().toISOString()
  const task: StoredDeliveryTask = {
    id: taskId,
    version: 1,
    status: 'draft',
    source: resolved.source,
    createdAt: now,
    updatedAt: now,
    blocked: null,
    scopes: [
      {
        revision: 1,
        candidateKey: params.candidate.key,
        draft: params.draft,
        items,
        implement,
        review: null,
      },
    ],
    attempts: [],
    freezes: [],
    evidences: [],
    reviews: [],
    receipts: [],
    teamBinding: params.teamBinding,
    handoffOrigin: params.handoffOrigin,
  }
  ctx.store.commitEffects({
    records: [
      { kind: DELIVERY_CANDIDATE_KIND, id: params.candidate.key, payload: params.candidate as ModelRow },
      { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
    ],
  })
  return buildDeliveryTaskView(ctx, task)
}

export async function reviseDeliveryTask(
  ctx: DeliveryRuntimeContext,
  task: StoredDeliveryTask,
  draft: z.infer<typeof draftSchema>,
) {
  if (!['draft', 'review', 'returned'].includes(task.status)) {
    throw new WorkbenchError('CONFLICT', '当前状态不允许修改交付范围。', 409)
  }
  if (ctx.isMandateOccupied(task.id)) {
    throw new WorkbenchError('CONFLICT', '当前交付存在占用中的 Mandate，禁止修改交付范围。', 409)
  }
  const resolved = await resolveDeliverySource(ctx, task.source.specId)
  const items = filterScopeItems(resolved.items, draft.items, task.teamBinding?.mode)
  if (task.teamBinding?.mode === 'teamBound') {
    const locked = new Set(task.teamBinding.lockedItemIds)
    if (task.source.version !== resolved.source.version || draft.implement.projectId !== currentScope(task).implement.projectId ||
        locked.size !== items.length || items.some(item => !locked.has(item.id))) {
      throw new WorkbenchError('CONFLICT', '不能把已绑定任务改为其他版本、工程或验收范围，请按新版范围另行接续。', 409)
    }
  }
  const implement = await resolveDeliveryTarget(ctx, draft.implement, String(resolved.spec.projectId), 'implement')
  const review = draft.review
    ? await resolveDeliveryTarget(ctx, draft.review, String(resolved.spec.projectId), 'review')
    : null
  assertDeliveryTaskVersion(ctx, task)
  const nextRev = currentScope(task).revision + 1
  const lifecycle = task.source.version === resolved.source.version ? task.source.lifecycle : undefined
  task.source = lifecycle && typeof lifecycle === 'object' ? { ...resolved.source, lifecycle } : resolved.source
  task.scopes.push({
    revision: nextRev,
    candidateKey: newId(),
    draft,
    items,
    implement,
    review,
  })
  task.status = 'draft'
  task.blocked = null
  task.version += 1
  task.updatedAt = new Date().toISOString()
  ctx.deliveryRepo.save(DELIVERY_TASK_KIND, task.id, task as ModelRow)
  return buildDeliveryTaskView(ctx, task)
}

export async function prepareDeliveryWorkspace(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask) {
  const scope = currentScope(task)
  assertProjectReadable(ctx, scope.implement.projectId)
  if (!['draft', 'review', 'returned'].includes(task.status)) {
    throw new WorkbenchError('CONFLICT', '当前状态无法创建隔离候选工作树。', 409)
  }
  const existing = ctx.deliveryRepo.find(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
  if (existing && existsSync(existing.worktree)) {
    return buildDeliveryTaskView(ctx, task)
  }
  if (ctx.preparingWorkspaces.has(scope.candidateKey)) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '原候选工作区正在创建，请刷新后再核对。', 409)
  }
  ctx.preparingWorkspaces.add(scope.candidateKey)
  let candidate: DeliveryCandidate | undefined
  try {
    if (task.teamBinding?.mode === 'teamBound') await verifySpecSourceUnchanged(ctx, task)
    candidate = await prepareCandidateWorktree({
      dataDir: ctx.store.directory,
      deliveryId: task.id,
      revision: scope.revision,
      pinned: scope.implement.checkout,
      key: scope.candidateKey,
    })
    assertDeliveryTaskVersion(ctx, task)
    assertProjectReadable(ctx, scope.implement.projectId)
    task.version += 1
    task.updatedAt = new Date().toISOString()
    ctx.store.commitEffects({
      records: [
        { kind: DELIVERY_CANDIDATE_KIND, id: candidate.key, payload: candidate as ModelRow },
        { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
      ],
    })
  } catch (error) {
    if (candidate) await removeCandidateWorktree(candidate).catch(() => {})
    throw error
  } finally {
    ctx.preparingWorkspaces.delete(scope.candidateKey)
  }
  return buildDeliveryTaskView(ctx, task)
}

export async function cancelDeliveryTask(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask) {
  if (task.status === 'canceled') return buildDeliveryTaskView(ctx, task)
  if (task.status === 'passed') throw new WorkbenchError('CONFLICT', '已通过验收的交付不可取消。', 409)
  if (ctx.isMandateOccupied(task.id)) {
    throw new WorkbenchError('CONFLICT', '当前交付存在占用中的 Mandate，请先紧急撤权并核实进程封闭后再取消交付。', 409)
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
  const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
  const events: Array<{ jobId: string, kind: string, payload: ModelRow, createdAt: string }> = []

  for (const attempt of refreshed.attempts) {
    attempt.stopRequested = true
    attempt.withdrawn = true
    if (!attempt.settledLocallyAt) attempt.settledLocallyAt = now
    if (attempt.jobId) {
      const job = loadDeliveryJob(ctx, attempt.jobId)
      if (job && !terminalJobStatus(String(job.status))) {
        const canceledJob: ModelRow = { ...job, status: 'canceled', updatedAt: now }
        records.push({ kind: 'job', id: String(job.id), payload: encodeDshRecord('job', canceledJob) })
        events.push({ jobId: String(job.id), kind: 'finished', payload: canceledJob, createdAt: now })
      }
    }
  }

  const candidatesToClean: DeliveryCandidate[] = []
  for (const scope of refreshed.scopes) {
    const c = ctx.deliveryRepo.find(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
    if (c) candidatesToClean.push(c)
    records.push({ kind: DELIVERY_CANDIDATE_KIND, id: scope.candidateKey, payload: null })
    for (const role of ['implement', 'review'] as const) {
      rmSync(sessionsDirForRound(ctx.store.directory, refreshed.id, scope.revision, role), {
        recursive: true,
        force: true,
      })
      rmSync(join(ctx.store.directory, 'tmp', 'delivery-cwd', `${refreshed.id}-r${scope.revision}-${role}`), {
        recursive: true,
        force: true,
      })
    }
  }

  for (const candidate of candidatesToClean) {
    await removeCandidateWorktree(candidate)
  }

  refreshed.status = 'canceled'
  delete refreshed.dispatchRequestId
  refreshed.version += 1
  refreshed.updatedAt = now
  records.push({ kind: DELIVERY_TASK_KIND, id: refreshed.id, payload: refreshed as ModelRow })
  ctx.store.commitEffects({ records, events })
  return buildDeliveryTaskView(ctx, refreshed)
}

/** Reconcile interrupted in-flight delivery tasks and prune orphan worktrees/branches on server startup. */
export async function startupReconcileDeliveries(ctx: DeliveryRuntimeContext): Promise<void> {
  const now = new Date().toISOString()
  const tasks = ctx.deliveryRepo.list(DELIVERY_TASK_KIND).map(asDeliveryTask).filter((t): t is StoredDeliveryTask => t !== null)
  const activeCandidates: DeliveryCandidate[] = []
  const knownGitRoots: string[] = []
  const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
  const events: Array<{ jobId: string, kind: string, payload: ModelRow, createdAt: string }> = []

  for (const task of tasks) {
    let dirty = false
    for (const scope of task.scopes) {
      knownGitRoots.push(scope.implement.checkout.gitRoot)
    }
    if (task.status === 'running' || task.status === 'stopPending' || task.status === 'canceling' || task.status === 'admissionPending') {
      for (const attempt of task.attempts) {
        if (attempt.jobId && !ctx.activeRuns.has(attempt.jobId)) {
          const job = loadDeliveryJob(ctx, attempt.jobId)
          if (job && !terminalJobStatus(String(job.status))) {
            const interrupted: ModelRow = { ...job, status: 'interrupted', updatedAt: now }
            records.push({ kind: 'job', id: String(job.id), payload: encodeDshRecord('job', interrupted) })
            events.push({ jobId: String(job.id), kind: 'finished', payload: interrupted, createdAt: now })
          }
        }
        if (!attempt.settledLocallyAt) attempt.settledLocallyAt = now
      }
      task.status = task.status === 'canceling' ? 'canceled' : 'review'
      delete task.dispatchRequestId
      task.version += 1
      task.updatedAt = now
      dirty = true
    }

    if (task.status !== 'canceled') {
      const cur = currentScope(task)
      const cand = ctx.deliveryRepo.find(DELIVERY_CANDIDATE_KIND, cur.candidateKey) as DeliveryCandidate | null
      if (cand) activeCandidates.push(cand)
    }
    if (dirty) records.push({ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow })
  }

  if (records.length || events.length) {
    ctx.store.commitEffects({ records, events })
  }
  await pruneOrphanDeliveryWorktrees(ctx.store.directory, activeCandidates, knownGitRoots).catch(() => {})
}
