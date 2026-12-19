import { requireScope, requireLive } from './delivery-access.js'
import { existsSync } from 'node:fs'
import type { z } from 'zod'
import {
  getDefaultAgentRuntimeRegistry,
  isActiveAgentHost,
  type AgentHostKind,
} from '../../../agent-runtime/index.js'
import {
  candidateProjectDirectory,
  verifyPinnedCheckout,
  type DeliveryCandidate,
} from '../../../execution-sandbox/index.js'
import { encodeDshRecord, recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { buildRoundPrompt } from '../bot-delivery-prompt.js'
import {
  asDeliveryTask,
  assertPlatformSupported,
  candidatePath,
  currentScope,
  DELIVERY_CANDIDATE_KIND,
  DELIVERY_FROZEN_KIND,
  DELIVERY_MAX_ROUNDS,
  DELIVERY_REQUEST_KIND,
  DELIVERY_SESSION_KIND,
  DELIVERY_TASK_KIND,
  roundInputSchema,
  sessionKey,
  sessionsDirForRound,
  toBotCheckout,
  type StoredAttempt,
  type StoredDeliveryTask,
  type StoredFrozenSnapshot,
} from '../bot-delivery-types.js'
import { pathCoveredBy } from '../bot-mandate-types.js'
import { continuationNote } from './delivery-continuity.js'
import { inspectionChecks, inspectVersion } from './delivery-inspection.js'
import { readBoundSpec } from './team-source.js'
import {
  assertDeliveryTaskVersion,
  assertProjectReadable,
  defaultParseAssistantOptions,
  loadDeliveryJob,
  loadDeliveryTask,
  verifySpecSourceUnchanged,
  verifyTargetStillValid,
  type DeliveryRuntimeContext,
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

export async function prepareDeliveryRound(
  ctx: DeliveryRuntimeContext,
  task: StoredDeliveryTask,
  requestId: string,
  input: z.infer<typeof roundInputSchema>,
) {
  if (!['draft', 'review', 'returned'].includes(task.status)) {
    throw new WorkbenchError('CONFLICT', '当前状态无法准备新一轮执行。', 409)
  }
  if (task.attempts.filter(a => a.readable && !a.withdrawn).length >= DELIVERY_MAX_ROUNDS) {
    throw new WorkbenchError('CONFLICT', `单个交付任务最多支持 ${DELIVERY_MAX_ROUNDS} 轮执行。`, 409)
  }
  if (task.attempts.some(a => a.requestId === requestId)) {
    throw new WorkbenchError('CONFLICT', '该请求标识已用于其他轮次，请重新生成。', 409)
  }
  const scope = currentScope(task)
  if (input.edit && (scope.draft.purpose === 'verify' || scope.draft.purpose === 'analyze')) {
    throw new WorkbenchError('FORBIDDEN', '仅验收或分析任务不能写入工程，请先核对修复范围。', 403)
  }
  if (input.inspect && (input.role !== 'implement' || scope.draft.purpose === 'analyze' ||
      input.inspect.some(id => !scope.items.some(item => item.id === id)) || new Set(input.inspect).size !== input.inspect.length)) {
    throw new WorkbenchError('INVALID_INPUT', '请仅选择本次工程任务内的验收项。')
  }
  if (input.role === 'implement' && (input.edit || input.inspect) && ctx.isMandateOccupied(task.id)) {
    throw new WorkbenchError(
      'CONFLICT',
      '当前候选工作区存在占用中的 Mandate，请先退出自驱回归手工或完成撤权后再发起逐轮编辑。',
      409,
    )
  }
  if (input.role === 'review' && input.edit) {
    throw new WorkbenchError('INVALID_INPUT', '独立核对轮次只能以只读方式执行。')
  }
  const window = await verifySpecSourceUnchanged(ctx, task)
  const target = input.role === 'review' ? scope.review : scope.implement
  if (!target) {
    throw new WorkbenchError('CONFLICT', '当前交付任务未配置独立核对助手。', 409)
  }
  verifyTargetStillValid(ctx, target, input.edit)
  await verifyPinnedCheckout(target.checkout)

  const candidate = ctx.deliveryRepo.find(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
  if (input.role === 'implement' && input.edit && (!candidate || !existsSync(candidate.worktree))) {
    throw new WorkbenchError('CONFLICT', '请先准备工作区隔离工作树（workspace）。', 409)
  }

  let frozenId: string | null = null
  let frozenSnapshot: StoredFrozenSnapshot | null = null
  if (input.role === 'review') {
    const revFreezes = task.freezes.filter(f => f.revision === scope.revision)
    const latest = revFreezes[revFreezes.length - 1]
    if (!latest) throw new WorkbenchError('CONFLICT', '请先冻结候选改动，再发起独立只读核对。', 409)
    frozenId = latest.id
    frozenSnapshot = ctx.deliveryRepo.find(DELIVERY_FROZEN_KIND, latest.id) as StoredFrozenSnapshot | null
  }

  const checks = input.inspect ? inspectionChecks(ctx, scope) : []
  if (input.inspect && window && input.inspect.some(id => !window.items.includes(id))) {
    throw new WorkbenchError('CONFLICT', '所选验收项已暂停，请重新核对范围。', 409)
  }
  if (input.role === 'implement' && !input.edit && (input.inspect || scope.draft.purpose === 'verify')) {
    frozenId = task.freezes.findLast(row => row.revision === scope.revision)?.id ?? null
    await inspectVersion(ctx, task, candidate, frozenId, input.inspect ?? scope.items.map(item => item.id))
  }
  const registry = getDefaultAgentRuntimeRegistry()
  const host: AgentHostKind = target.runtimeHost ?? 'dsh'
  const probe = await registry.probe(host, {
    dataDir: ctx.store.directory,
    selectedModel: target.model,
  })
  if (!probe.status.available || !probe.runtimeIdentity ||
      (registry.get(host)?.ordinaryOnly && !registry.isIsolatedReady(host, probe,
        { sandboxMode: ctx.findAssistantOptions(target.assistantId)?.defaultSandbox ? 'required' : 'off' }))) {
    throw new WorkbenchError(
      'NOT_READY',
      probe.status.message || registry.unavailableMessage(host),
      503,
    )
  }
  const actualModel = probe.status.model ?? target.model
  let specMarkdown = ''
  if (input.includeSpec && !window?.paused.length) {
    specMarkdown = task.teamBinding?.mode === 'teamBound' || task.source.partial
      ? readBoundSpec(ctx.workbench, task, window?.items)
      : ctx.workbench.source(task.source.specId).text
  }

  // GAP-03 & FR-08: Inject local project shared facts + Git repo project facts (strictly from isolated candidate worktree for implement edit, or checkout for read-only/review).
  const recallInput = `${scope.draft.goal}\n${scope.draft.deliverable}\n${input.note}\n${scope.items.map(i => i.text).join('\n')}`
  const projectFactBundle = ctx.deps?.memoryFacts
    ? ctx.deps.memoryFacts.getInjectableFactsForProject(target.projectId, recallInput)
    : { resident: [], topicRecalled: [], topicHitReasons: [] }
  const projectFacts = [...projectFactBundle.resident, ...projectFactBundle.topicRecalled]
    .map(f => ({ topic: f.topic, text: f.text }))

  const repoFactsRoot =
    input.role === 'implement' && candidate && existsSync(candidate.worktree)
      ? candidateProjectDirectory(candidate)
      : target.checkout.rootPath
  const cognition = ctx.deps?.cognition
  const repoFactsBundle = cognition?.loadRepoProjectFacts
    ? cognition.loadRepoProjectFacts(repoFactsRoot)
    : { files: [], securityState: 'clean' as const }
  const repoFactsBlock = cognition?.formatRepoFactsForPrompt
    ? cognition.formatRepoFactsForPrompt(repoFactsBundle, (relPath) => {
        if (!target.paths.length) return true
        return target.paths.some(p => relPath === p || relPath.startsWith(`${p}/`))
      })
    : null

  // FR-05.2: 48h project-layer Recent Work brief (zero solo/channel leakage).
  const recentBriefObj = ctx.deps?.episodicLog?.buildRecentWorkBrief({
    layer: 'project',
    projectId: target.projectId,
  }) ?? null
  const recentWorkBrief = recentBriefObj?.text ?? null

  // FR-02.2: Enabled skills lightweight pointer index scoped to target.projectId.
  const parseOpts = cognition?.parseBotAssistantOptions ?? defaultParseAssistantOptions
  const rawTargetOpts = parseOpts(ctx.findAssistantOptions(target.assistantId))
  const targetSkills = cognition?.discoverDeliverySkills
    ? await cognition.discoverDeliverySkills(ctx.workbench, target.assistantId, target.projectId,
        repoFactsRoot, rawTargetOpts, path => pathCoveredBy(path, target.paths))
    : []

  const prompt = [continuationNote(window), ...checks.map(check => '工作台随后执行已选验证：' + check.name), buildRoundPrompt({
    task,
    scope: { ...scope, items: scope.items.filter(item => (!window || window.items.includes(item.id)) &&
      (!input.inspect || input.inspect.includes(item.id))) },
    target,
    input,
    specMarkdown,
    frozenId,
    frozenSnapshot,
    projectFacts,
    repoFactsBlock,
    recentWorkBrief,
    skillIndex: targetSkills.map(s => ({ id: s.id, name: s.name, description: s.description, source: s.source })),
  })].filter(Boolean).join('\n\n')
  const previewDigest = sha256(
    JSON.stringify([
      task.id,
      scope.revision,
      input,
      host,
      probe.runtimeIdentity,
      actualModel,
      target.paths,
      prompt,
    ]),
  )

  const attempt: StoredAttempt = {
    id: newId(),
    requestId,
    revision: scope.revision,
    input,
    previewDigest,
    ...(checks.length ? { checkNames: checks.map(check => check.name) } : {}),
    skillPins: targetSkills.map(({id,fingerprint})=>({id,fingerprint})),
    runtimeHost: host,
    runtimeIdentity: probe.runtimeIdentity,
    model: actualModel,
    thinkingLevel: target.thinkingLevel ?? probe.status.thinkingLevel,
    prompt,
    frozenId,
    readable: true,
    withdrawn: false,
    stopRequested: false,
    settledLocallyAt: null,
    jobId: null,
    repoFactsSecurityState: repoFactsBundle.securityState,
    contextInjection: {
      sessionResumed: false,
      coldRebuildReason: null,
      deltaSummary: [],
      residentMemoryCount: 0,
      dynamicMemoryCount: 0,
      residentFactCount: projectFactBundle.resident.length,
      dynamicFactCount: projectFactBundle.topicRecalled.length,
      repoFactCount: repoFactsBundle.files.filter(f => f.status === 'loaded' || f.status === 'truncated_budget').length,
      recentWorkCount: recentBriefObj?.count ?? 0,
      skillIndexCount: targetSkills.length,
      memoryUsage: projectFactBundle.memoryUsage,
      topicHitReasons: projectFactBundle.topicHitReasons.map(r => `项目事实[${r.topic}]: ${r.hitReason}`),
      hasHandoffSummary: false,
    },
    createdAt: new Date().toISOString(),
  }
  assertDeliveryTaskVersion(ctx, task)
  task.attempts.push(attempt)
  task.version += 1
  task.updatedAt = new Date().toISOString()

  ctx.store.commitEffects({
    records: [
      { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
      {
        kind: DELIVERY_REQUEST_KIND,
        id: requestId,
        payload: { deliveryId: task.id, attemptId: attempt.id, createdAt: attempt.createdAt },
      },
    ],
  })
  return readDeliveryPreview(ctx, task.id, requestId)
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
    if (ctx.dispatching.has(task.id)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '原派发请求正在受理，写入占用保留至回执明确。', 409)
    }
    attempt.withdrawn = true
    attempt.stopRequested = stop
    task.version += 1
    task.updatedAt = new Date().toISOString()
    ctx.deliveryRepo.save(DELIVERY_TASK_KIND, task.id, task as ModelRow)
    return { state: 'notAccepted' }
  }

  if (!stop) return { state: 'accepted' }
  const status = String(loadDeliveryJob(ctx, attempt.jobId)?.status)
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
