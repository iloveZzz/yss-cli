import { requireScope, requireLive } from './delivery-access.js'
import {
  getDefaultAgentRuntimeRegistry,
  isActiveAgentHost,
  type AgentHostKind,
} from '../../../agent-runtime/index.js'
import { encodeDshRecord, recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { type ModelRow } from '../../../../store.js'
import {
  asDeliveryTask,
  assertPlatformSupported,
  candidatePath,
  currentScope, DELIVERY_SESSION_KIND,
  DELIVERY_TASK_KIND, sessionKey,
  sessionsDirForRound,
  toBotCheckout
} from '../bot-delivery-types.js'
import {
  assertProjectReadable, loadDeliveryJob,
  loadDeliveryTask, type DeliveryRuntimeContext
} from './delivery-helpers.js'

/** Fetch round details (job status, session resume state, transcript messages, trace steps). */
export function readDeliveryRound(ctx: DeliveryRuntimeContext, id: string, attemptId: string) {
  assertPlatformSupported()
  const task = loadDeliveryTask(ctx, id)
  assertProjectReadable(ctx, currentScope(task).implement.projectId)
  const attempt = task.attempts.find(a => a.id === opaqueId.parse(attemptId))
  if (!attempt || !attempt.jobId) throw new WorkbenchError('NOT_FOUND', '交付轮次不存在。', 404)
  requireScope(ctx, task, attempt.revision)
  const job = loadDeliveryJob(ctx, attempt.jobId)
  if (!job) throw new WorkbenchError('NOT_FOUND', '交付执行作业不存在。', 404)
  const events = ctx.store.eventsThrough(attempt.jobId, 0, Number.MAX_SAFE_INTEGER)
  const messages = events
    .filter(e => e.kind === 'item/completed')
    .map((e) => {
      const item = e.payload.item as Record<string, unknown> | undefined
      return { id: e.id, text: typeof item?.text === 'string' ? item.text : '' }
    })
    .filter(m => m.text.length > 0)
  const steps = events
    .filter(e => e.kind === 'piTool')
    .map(e => ({
      id: String(e.id),
      title: String(e.payload.name ?? 'tool'),
      status: String(e.payload.status ?? 'completed'),
    }))
  const sess = ctx.deliveryRepo.find(
    DELIVERY_SESSION_KIND,
    sessionKey(task.id, attempt.revision, attempt.input.role),
  )
  const sessionHost: AgentHostKind = isActiveAgentHost(sess?.host) ? sess.host : (attempt.runtimeHost ?? 'dsh')
  const sessionId = typeof sess?.sessionId === 'string' ? sess.sessionId : null
  const sessionAvailable =
    sessionId !== null &&
    getDefaultAgentRuntimeRegistry().prepareSession(sessionHost, {
      sessionsDir: sessionsDirForRound(ctx.store.directory, task.id, attempt.revision, attempt.input.role, sess?.contextGeneration),
      sessionId,
      sessionFile: typeof sess?.piSessionFile === 'string' ? sess.piSessionFile : null,
    }).available
  const jobError =
    job.error && typeof job.error === 'object'
      ? { message: String((job.error as Record<string, unknown>).message ?? '执行失败') }
      : undefined
  return {
    job: {
      id: String(job.id),
      status: String(job.status),
      ...(jobError ? { error: jobError } : {}),
    },
    sessionId,
    sessionAvailable,
    messages: { items: messages, hasOlder: false },
    trace: { steps },
  }
}

/** Fetch prepared round preview (`DeliveryPreview`) before calling `send`. */
export function automaticEdit(ctx: DeliveryRuntimeContext, scope: ReturnType<typeof currentScope>) {
  return (scope.draft.purpose === 'implement' || scope.draft.purpose === 'fix') &&
    scope.implement.permissionLimit === 'requestEdit' &&
    ctx.findAssistantOptions(scope.implement.assistantId)?.permission === 'fullAccess'
}

export function readDeliveryPreview(ctx: DeliveryRuntimeContext, id: string, requestId: string) {
  assertPlatformSupported()
  const task = loadDeliveryTask(ctx, id)
  assertProjectReadable(ctx, currentScope(task).implement.projectId)
  const rid = opaqueId.parse(requestId)
  const attempt = task.attempts.find(a => a.requestId === rid)
  if (!attempt || attempt.withdrawn) throw new WorkbenchError('NOT_FOUND', '找不到指定的发轮预览。', 404)
  requireScope(ctx, task, attempt.revision)
  if (attempt.projectFactsInvalidated)
    throw new WorkbenchError('CONCURRENT_CHANGE', '原预览引用的项目事实已撤回，请重新预览。', 409)
  const scope = attempt.revision === currentScope(task).revision ? currentScope(task)
    : task.scopes.find(s => s.revision === attempt.revision) ?? currentScope(task)
  const target = attempt.input.role === 'review' && scope.review ? scope.review : scope.implement
  const project = ctx.workbench.project(target.projectId)
  return {
    id: task.id,
    requestId: attempt.requestId,
    previewDigest: attempt.previewDigest,
    automatic: !!attempt.input.inspect && attempt.input.edit && automaticEdit(ctx,scope),
    plan: {
      project: toBotCheckout(project, target.checkout),
      baseline: target.checkout.expectedHead,
      candidatePath:
        attempt.input.role === 'implement'
          ? candidatePath(ctx.store.directory, scope.candidateKey)
          : null,
      paths: target.paths,
      inspect: attempt.input.inspect,
      checks: attempt.checkNames,
      actualModel: attempt.model,
      runtimeIdentity: attempt.runtimeIdentity,
      prompt: attempt.prompt,
      round: {
        edit: attempt.input.edit,
        assistantName: target.assistantName,
      },
    },
  }
}

/** Reconcile or request stop on a prepared/running delivery request. */
export async function reconcileDeliveryRound(
  ctx: DeliveryRuntimeContext,
  id: string,
  requestId: string,
  stop: boolean,
): Promise<{ state: 'notAccepted' | 'stopPending' | 'accepted' }> {
  assertPlatformSupported()
  const task = loadDeliveryTask(ctx, id)
  const rid = opaqueId.parse(requestId)
  const attempt = task.attempts.find(a => a.requestId === rid)
  if (!attempt) throw new WorkbenchError('NOT_FOUND', '找不到指定请求。', 404)
  requireLive(task)
  requireScope(ctx, task, attempt.revision)
  if (task.status === 'canceling') {
    throw new WorkbenchError('CONFLICT', '父任务正在统一核对取消，请从父任务查看子请求。', 409)
  }

  if (!attempt.jobId) {
    if (attempt.withdrawn) return { state: 'notAccepted' }
    if (ctx.dispatching.has(task.id) || ctx.store.jobByRequest(rid) ||
        (task.dispatchRequestId === rid && ctx.deps?.hasActiveLease?.(task.id) !== false)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '原派发请求正在受理，写入占用保留至回执明确。', 409)
    }
    if (task.dispatchRequestId === rid && task.status === 'admissionPending') {
      if (task.attempts.some(a => a.jobId && !a.settledLocallyAt)) {
        throw new WorkbenchError('RECOVERY_REQUIRED', '仍有待核对的原轮，保留工程占用。', 409)
      }
      delete task.dispatchRequestId
      task.status = 'review'
    }
    attempt.withdrawn = true
    attempt.stopRequested = stop
    task.version += 1
    task.updatedAt = new Date().toISOString()
    ctx.store.commitEffects({
      guards: [{ kind: DELIVERY_TASK_KIND, id: task.id, expectedVersion: task.version - 1 }],
      records: [{ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow }],
    })
    ctx.onChanged?.()
    return { state: 'notAccepted' }
  }

  const job = loadDeliveryJob(ctx, attempt.jobId)
  if (!job || job.requestId !== rid || (job.agentSelection as ModelRow | undefined)?.deliveryId !== task.id ||
      job.status === 'recoveryRequired' || job.agentDispatchUncertain) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '请先在本机核对原作业及进程封闭结果。', 409)
  }
  if (!stop) return { state: 'accepted' }
  const status = String(job.status)
  if (terminalJobStatus(status) && (status !== 'recoveryRequired' || attempt.settledLocallyAt)) return { state: 'accepted' }
  const running = ctx.activeRuns.get(attempt.jobId)
  if (!running) {
    if (attempt.stopRequested && !attempt.settledLocallyAt) return { state: 'stopPending' }
    throw new WorkbenchError('RECOVERY_REQUIRED', '原轮执行与封闭结果待核对，请从原任务查看。', 409)
  }
  if (!running.controller.signal.aborted) cancelDeliveryJob(ctx, attempt.jobId)
  return { state: 'stopPending' }
}

/** Enforce delivery round visibility checks when querying `/api/jobs*`. */
export function checkDeliveryJobVisibility(ctx: DeliveryRuntimeContext, job: ModelRow): void {
  const sel = job.agentSelection as Record<string, unknown> | null | undefined
  const deliveryId = typeof sel?.deliveryId === 'string' ? sel.deliveryId : null
  if (!deliveryId) return
  const task = asDeliveryTask(ctx.deliveryRepo.find(DELIVERY_TASK_KIND, deliveryId))
  if (!task) throw new WorkbenchError('NOT_FOUND', '找不到关联的 Bot 交付任务。', 404)
  const attempt = task.attempts.find(a => a.requestId === job.requestId)
  if (attempt) requireScope(ctx, task, attempt.revision)
  if (!attempt || attempt.withdrawn || !attempt.readable) {
    throw new WorkbenchError('NOT_FOUND', '该交付轮次已撤回或不可访问。', 404)
  }
}

/** Request cancellation of an active delivery job when triggered via `POST /api/jobs/:id/cancel`. */
export function cancelDeliveryJob(ctx: DeliveryRuntimeContext, jobId: string): ModelRow | null {
  const running = ctx.activeRuns.get(jobId)
  if (!running) return null
  const now = new Date().toISOString()
  const job = loadDeliveryJob(ctx, jobId) ?? {}
  const task = asDeliveryTask(ctx.deliveryRepo.find(DELIVERY_TASK_KIND, running.deliveryId))
  const attempt = task?.attempts.find(a => a.jobId === jobId)
  const stoppingJob: ModelRow = { ...job, status: 'stopping', updatedAt: now }
  const records: Array<{ kind: string, id: string, payload: ModelRow }> = [
    { kind: 'job', id: jobId, payload: encodeDshRecord('job', stoppingJob) },
  ]
  if (task && attempt) {
    if (task.status !== 'canceling') task.status = 'stopPending'
    attempt.stopRequested = true
    task.version += 1
    task.updatedAt = now
    records.push({ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow })
  }
  ctx.store.commitEffects({ records })
  running.controller.abort()
  ctx.onChanged?.()
  return recordedJob(stoppingJob)
}

/** Abort and cleanly await all running delivery DSH child processes prior to shutdown. */
export async function closeDeliveryRuns(ctx: DeliveryRuntimeContext): Promise<void> {
  ctx.setClosing(true)
  const running = Array.from(ctx.activeRuns.values())
  for (const r of running) r.controller.abort()
  await Promise.race([
    Promise.allSettled(running.map(r => r.done)),
    new Promise<void>(resolve => setTimeout(resolve, 4_000)),
  ])
}
