import { canReadScope, requireLive, requireScope } from './delivery-access.js'
import { management, checkManagement, readVersions } from './delivery-management.js'
import { existsSync } from 'node:fs'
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
  candidatePath,
  candidateBranch,
  DELIVERY_CANDIDATE_KIND,
  DELIVERY_TASK_KIND,
  DELIVERY_SESSION_KIND,
  sessionKey,
  draftSchema,
  currentOperator,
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
  verifyTargetStillValid,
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

/** Create a new Bot Delivery task record in draft status. */
export async function createDeliveryTask(ctx: DeliveryRuntimeContext, id: string, body: unknown) {
  assertPlatformSupported()
  const taskId = opaqueId.parse(id)
  if (ctx.store.hasExtension(DELIVERY_TASK_KIND, taskId)) {
    throw new WorkbenchError('CONFLICT', '该交付任务标识已存在。', 409)
  }
  const parsed = createSchema.parse(body)
  const original = parsed.copiedFrom && loadDeliveryTask(ctx, parsed.copiedFrom.id)
  if (original && parsed.copiedFrom) {
    checkManagement(ctx, original, 'copy')
    if (original.source.specId !== parsed.specId || original.version !== parsed.copiedFrom.version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '来源任务已变化，请重新核对。', 409)
    }
    if (original.teamBinding?.mode === 'teamBound' && (parsed.teamBinding?.mode !== 'teamBound' ||
        parsed.teamBinding.offlineDraft || parsed.teamBinding.teamSpecId !== original.teamBinding.teamSpecId ||
        parsed.teamBinding.projectId !== original.teamBinding.projectId)) {
      throw new WorkbenchError('CONFLICT', '请在有效团队步骤中创建关联任务。', 409)
    }
  }
  const resolved = await resolveDeliverySource(ctx, parsed.specId)
  if (resolved.source.version !== parsed.specVersion) {
    throw new WorkbenchError('CONCURRENT_CHANGE', 'Spec 版本已更新，请刷新后重建交付任务。', 409)
  }
  const items = filterScopeItems(resolved.items, parsed.draft.items, parsed.teamBinding?.mode)
  if (items.some(item => item.independentReview) && !parsed.draft.review) {
    throw new WorkbenchError('INVALID_INPUT', '必需的独立核对不可移除。')
  }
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
        sourceVersion: resolved.source.version,
        candidateKey: newId(),
        draft: { ...parsed.draft, items: items.map(item => item.id) },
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
  if (original) {
    assertDeliveryTaskVersion(ctx, original)
    checkManagement(ctx, original, 'copy')
    const latest = readVersions(ctx, parsed.specId)
    if (latest.disk || latest.adopted !== parsed.specVersion) throw new WorkbenchError('CONCURRENT_CHANGE', '材料已变化，请重新核对。', 409)
    if (original.teamBinding?.mode === 'teamBound' && (teamBinding?.accountId !== original.teamBinding.accountId ||
        teamBinding?.bindingState !== 'bound')) throw new WorkbenchError('CONFLICT', '请使用原团队账号在线接续。', 409)
    task.copiedFrom = { id: original.id, revision: currentScope(original).revision, sourceVersion: original.source.version }
  }
  verifyTargetStillValid(ctx, implement, false)
  if (review) verifyTargetStillValid(ctx, review, false)
  if (ctx.store.hasExtension(DELIVERY_TASK_KIND, taskId)) throw new WorkbenchError('CONCURRENT_CHANGE', '任务已创建，请刷新查看。', 409)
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
        sourceVersion: resolved.source.version,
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
  specVersion?: string,
) {
  checkManagement(ctx, task, 'revise')
  if (!['draft', 'review', 'returned'].includes(task.status)) {
    throw new WorkbenchError('CONFLICT', '当前状态不允许修改交付范围。', 409)
  }
  if (ctx.isMandateOccupied(task.id)) {
    throw new WorkbenchError('CONFLICT', '当前交付存在占用中的 Mandate，禁止修改交付范围。', 409)
  }
  const resolved = await resolveDeliverySource(ctx, task.source.specId)
  if ((specVersion ?? task.source.version) !== resolved.source.version) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '采用版本已变化，请重新查看差异后保存。', 409)
  }
  if (resolved.source.version !== task.source.version) {
    const versions = readVersions(ctx, task.source.specId)
    if (versions.disk || versions.adopted !== resolved.source.version || versions.task(task.source.version).kind !== 'materials') {
      throw new WorkbenchError('CONFLICT', '无法证明仅关联材料更新，请从当前采用版创建关联任务。', 409)
    }
  }
  const items = filterScopeItems(resolved.items, draft.items, task.teamBinding?.mode)
  draft = { ...draft, items: items.map(item => item.id) }
  if (items.some(item => item.independentReview) && !draft.review) {
    throw new WorkbenchError('INVALID_INPUT', '必需的独立核对不可移除。')
  }
  if (task.teamBinding?.mode === 'teamBound') {
    const check = await ctx.deps?.teamBridge?.checkTeamConsistency(task)
    if (!check?.ok) throw new WorkbenchError('CONFLICT', check?.reason || '团队步骤尚未核实。', 409)
    const locked = new Set(task.teamBinding.lockedItemIds ?? currentScope(task).items.map(item => item.id))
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
  checkManagement(ctx, task, 'revise')
  const versions = readVersions(ctx, task.source.specId)
  if (versions.disk || versions.adopted !== resolved.source.version) throw new WorkbenchError('CONCURRENT_CHANGE', '材料已变化，请重新核对。', 409)
  ctx.deps?.assertProjectNotLockedByRecovery?.(ctx.store, implement.projectId)
  verifyTargetStillValid(ctx, implement, false)
  if (review) verifyTargetStillValid(ctx, review, false)
  const previous = task.scopes.at(-1)!
  const nextRev = previous.revision + 1
  const changes: string[] = []
  if (task.source.version !== resolved.source.version) changes.push('更新采用版本')
  const labels = { purpose: '用途', goal: '目标', deliverable: '交付要求', note: '说明', items: '验收项',
    implement: '实施配置', review: '独立核对', reviewQuestion: '核对要求', checks: '验证命令', repairAfterCheck: '修复设置' }
  for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
    if (JSON.stringify(previous.draft[key]) !== JSON.stringify(draft[key])) changes.push(labels[key])
  }
  previous.sourceVersion ??= task.source.version
  for (const attempt of task.attempts) if (!attempt.jobId) attempt.withdrawn = true
  const lifecycle = task.source.version === resolved.source.version ? task.source.lifecycle : undefined
  task.source = lifecycle && typeof lifecycle === 'object' ? { ...resolved.source, lifecycle } : resolved.source
  task.scopes.push({
    revision: nextRev,
    sourceVersion: resolved.source.version, changes,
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
  if (existing && !existsSync(existing.worktree)) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '原候选工作树已缺失，请查阅冻结凭证并创建新修订。', 409)
  }
  if (existing) {
    return buildDeliveryTaskView(ctx, task)
  }
  if (ctx.preparingWorkspaces.has(scope.candidateKey)) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '原候选工作区正在创建，请刷新后再核对。', 409)
  }
  ctx.preparingWorkspaces.add(scope.candidateKey)
  let candidate: DeliveryCandidate | undefined
  try {
    await verifySpecSourceUnchanged(ctx, task)
    assertDeliveryTaskVersion(ctx, task)
    verifyTargetStillValid(ctx, scope.implement, false)
    candidate = await prepareCandidateWorktree({
      dataDir: ctx.store.directory,
      deliveryId: task.id,
      revision: scope.revision,
      pinned: scope.implement.checkout,
      key: scope.candidateKey,
    })
    await verifySpecSourceUnchanged(ctx, task)
    assertDeliveryTaskVersion(ctx, task)
    verifyTargetStillValid(ctx, scope.implement, false)
    task.version += 1
    task.updatedAt = new Date().toISOString()
    ctx.store.commitEffects({
      records: [
        { kind: DELIVERY_CANDIDATE_KIND, id: candidate.key, payload: candidate as ModelRow },
        { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
      ],
    })
  } catch (error) {
    if (candidate && !ctx.store.hasExtension(DELIVERY_CANDIDATE_KIND, candidate.key)) {
      await removeCandidateWorktree(candidate).catch(() => {})
    }
    throw error
  } finally {
    ctx.preparingWorkspaces.delete(scope.candidateKey)
  }
  return buildDeliveryTaskView(ctx, task)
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
  const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
  const events: Array<{ jobId: string, kind: string, payload: ModelRow, createdAt: string }> = []

  for (const attempt of refreshed.attempts) {
    if (attempt.jobId && attempt.settledLocallyAt) continue
    attempt.stopRequested = true
    if (!attempt.jobId) attempt.withdrawn = true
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

  // Cancellation revokes execution only. Historical sessions and checkouts are still owned.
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
  const activeCandidates: Pick<DeliveryCandidate, 'key'|'worktree'|'gitRoot'|'branch'>[] = []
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

    // Every revision still owns its branch, including canceled and trashed tasks.
    for (const scope of task.scopes) {
      const cand = ctx.deliveryRepo.find(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
      if (cand) activeCandidates.push(cand)
      else activeCandidates.push({ key: scope.candidateKey, worktree: candidatePath(ctx.store.directory, scope.candidateKey),
        gitRoot: scope.implement.checkout.gitRoot, branch: candidateBranch(scope.candidateKey) })
    }
    if (dirty) records.push({ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow })
  }

  // A recorded candidate may predate scopes or belong to a handoff. Missing linkage is not proof of abandonment.
  for (const row of ctx.deliveryRepo.list(DELIVERY_CANDIDATE_KIND)) {
    if (typeof row.key === 'string' && typeof row.gitRoot === 'string' && typeof row.branch === 'string' && typeof row.worktree === 'string') {
      activeCandidates.push({ key: row.key, gitRoot: row.gitRoot, branch: row.branch, worktree: row.worktree })
    }
  }
  if (records.length || events.length) {
    ctx.store.commitEffects({ records, events })
  }
  await pruneOrphanDeliveryWorktrees(ctx.store.directory, activeCandidates, knownGitRoots).catch(() => {})
}
