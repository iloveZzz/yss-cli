import { automaticEdit } from './delivery-round-prepare.js'
import { advanceDelivery } from './delivery-followup.js'
import { requireLive, requireScope } from './delivery-access.js'
import { inspectionChecks, inspectVersion, readFindings, runInspection } from './delivery-inspection.js'
import { freezeDeliveryCandidate } from './delivery-freeze-service.js'
import { checkIsolatedPath, continuationNote } from './delivery-continuity.js'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  getDefaultAgentRuntimeRegistry,
  startEditServer,
  type AgentHostKind,
  type EditServerHandle,
} from '../../../agent-runtime/index.js'
import {
  candidateProjectDirectory,
  verifyPinnedCheckout,
  type DeliveryCandidate,
} from '../../../execution-sandbox/index.js'
import { encodeDshRecord } from '../../../../kernel/storage/history.js'
import { digest as digestSchema, opaqueId, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import {
  assertPlatformSupported,
  currentScope,
  DELIVERY_CANDIDATE_KIND,
  DELIVERY_SESSION_KIND,
  DELIVERY_TASK_KIND,
  sessionKey,
  sessionsDirForRound,
} from '../bot-delivery-types.js'
import { pathCoveredBy } from '../bot-mandate-types.js'
import {
  defaultIsRepoFactExplicitlyAuthorized,
  defaultParseAssistantOptions,
  assertDeliveryTaskVersion,
  loadDeliveryJob,
  loadDeliveryTask,
  verifySpecSourceUnchanged,
  verifyTargetStillValid,
  type DeliveryRuntimeContext,
} from './delivery-helpers.js'

/** Dispatch a prepared delivery round (`POST /requests/:requestId/send`). */
export async function sendDeliveryRound(
  ctx: DeliveryRuntimeContext,
  id: string,
  requestId: string,
  body?: unknown,
) {
  assertPlatformSupported()
  const taskId = opaqueId.parse(id)
  const rid = opaqueId.parse(requestId)
  const sendCheck = body && typeof body === 'object' && !Array.isArray(body)
    ? z.object({ automatic:z.boolean().optional(), previewDigest: digestSchema.optional(), edit: z.boolean().optional() }).parse(body)
    : undefined
  const task = loadDeliveryTask(ctx, taskId)
  requireLive(task)
  requireScope(ctx, task)
  const attempt = task.attempts.find(a => a.requestId === rid)
  if (!attempt || attempt.withdrawn || (attempt.stopRequested && !attempt.jobId)) {
    throw new WorkbenchError('NOT_FOUND', '找不到或已撤回指定的发轮请求。', 404)
  }
  requireScope(ctx, task, attempt.revision)
  if (attempt.jobId) return { jobId: attempt.jobId }
  if (sendCheck?.automatic && attempt.input.edit && !automaticEdit(ctx,currentScope(task)))
    throw new WorkbenchError('FORBIDDEN','原工程编辑授权已变化，已停止自动执行。',403)
  if (attempt.projectFactsInvalidated) {
    throw new WorkbenchError(
      'CONCURRENT_CHANGE',
      attempt.projectFactsInvalidatedReason || '绑定工程项目共享事实发生敏感撤回或随仓拒载，请重新预览确认。',
      409,
    )
  }
  if (sendCheck?.previewDigest && sendCheck.previewDigest !== attempt.previewDigest) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '发轮预览摘要已过期，请重新预览后发送。', 409)
  }
  if (sendCheck?.edit !== undefined && sendCheck.edit !== attempt.input.edit) {
    throw new WorkbenchError('INVALID_INPUT', '请求权限与已准备预览不一致。')
  }
  if (!['draft', 'review'].includes(task.status) || ctx.dispatching.has(task.id)
    || Array.from(ctx.activeRuns.values()).some(run => run.deliveryId === task.id)) {
    throw new WorkbenchError('CONFLICT', '同一交付任务一次只能运行一轮 Bot。', 409)
  }
  if (attempt.input.role === 'implement' && (attempt.input.edit || attempt.input.inspect) && ctx.isMandateOccupied(task.id)) {
    throw new WorkbenchError(
      'CONFLICT',
      '当前候选工作区存在占用中的 Mandate，禁止并发派发逐轮编辑。',
      409,
    )
  }

  const scope = currentScope(task)
  if (attempt.input.edit && (scope.draft.purpose === 'verify' || scope.draft.purpose === 'analyze')) {
    throw new WorkbenchError('FORBIDDEN', '此任务仅供核对。', 403)
  }
  if (scope.revision !== attempt.revision) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '原预览所属修订已更换，请重新预览。', 409)
  }
  if (loadDeliveryTask(ctx, taskId).version !== task.version)
    throw new WorkbenchError('CONCURRENT_CHANGE', '权限核对期间交付或项目事实已变化，请重新预览。', 409)
  const previousStatus = task.status
  task.status = 'admissionPending'
  task.dispatchRequestId = rid
  task.updatedAt = new Date().toISOString()
  task.version += 1
  const admissionVersion = task.version
  ctx.deliveryRepo.save(DELIVERY_TASK_KIND, task.id, task as ModelRow)
  ctx.dispatching.set(task.id, rid)
  ctx.onChanged?.()
  let writeClaim: { release: () => void } | null = null
  try {
    const checks = attempt.input.inspect ? inspectionChecks(ctx, scope) : []
    if (checks.length && !ctx.deps?.acquireProjectWriteClaim) {
      throw new WorkbenchError('NOT_READY', '当前工程无法独占验证，请稍后重试。', 409)
    }
    if (attempt.input.role === 'implement' && (attempt.input.edit || checks.length) && ctx.deps?.acquireProjectWriteClaim) {
      writeClaim = await ctx.deps.acquireProjectWriteClaim(scope.implement.checkout.rootPath, `Bot 交付手动编辑 · ${task.source.title}`)
    }
    await verifySpecSourceUnchanged(ctx, task)
    const target = attempt.input.role === 'review' && scope.review ? scope.review : scope.implement
    verifyTargetStillValid(ctx, target, attempt.input.edit)
    await verifyPinnedCheckout(target.checkout)

    const registry = getDefaultAgentRuntimeRegistry()
    const host: AgentHostKind = attempt.runtimeHost ?? target.runtimeHost ?? 'dsh'
    const probe = await registry.probe(host, {
      dataDir: ctx.store.directory,
      selectedModel: attempt.model,
    })
    if (!probe.status.available || probe.runtimeIdentity !== attempt.runtimeIdentity) {
      throw new WorkbenchError(
        'CONCURRENT_CHANGE',
        registry.configChangedMessage(host),
        409,
      )
    }

    const candidate = ctx.deliveryRepo.find(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
    if (attempt.input.role === 'implement' && attempt.input.edit && (!candidate || !existsSync(candidate.worktree))) {
      throw new WorkbenchError('CONFLICT', '隔离工作树不存在，请先创建候选工作区。', 409)
    }
    if (attempt.input.role === 'implement' && !attempt.input.edit && (attempt.input.inspect || scope.draft.purpose === 'verify')) {
      await inspectVersion(ctx, task, candidate, attempt.frozenId, attempt.input.inspect ?? scope.items.map(item => item.id))
    }
    // FR-02.3: Check live Git repo facts security transition (clean -> blocked_or_removed) before dispatch!
    const liveRepoRoot =
      attempt.input.role === 'implement' && candidate && existsSync(candidate.worktree)
        ? candidateProjectDirectory(candidate)
        : target.checkout.rootPath
    const liveRepoBundle = ctx.deps?.cognition?.loadRepoProjectFacts
      ? ctx.deps.cognition.loadRepoProjectFacts(liveRepoRoot)
      : { files: [], securityState: 'clean' as const }
    if (attempt.repoFactsSecurityState === 'clean' && liveRepoBundle.securityState === 'blocked_or_removed') {
      throw new WorkbenchError(
        'CONCURRENT_CHANGE',
        '随仓工程事实发生密钥拒载或安全拦截，请重新预览确认。',
        409,
      )
    }
    if (task.teamBinding?.mode === 'teamBound') await verifySpecSourceUnchanged(ctx, task)
    if (loadDeliveryTask(ctx, task.id).version !== admissionVersion) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '派发核对期间原任务已更新，请重新读取。', 409)
    }

    const jobId = newId()
    const now = new Date().toISOString()
    const job: ModelRow = {
      id: jobId,
      agentSpecId: task.source.specId,
      agentHost: host,
      agentSelection: {
        deliveryId: task.id,
        deliveryRoundId: attempt.id,
        provider: attempt.model?.provider ?? registry.resolveDefaultModel(host, 'delivery')?.provider ?? 'deepseek-official',
        model: attempt.model?.id ?? registry.resolveDefaultModel(host, 'delivery')?.id ?? 'deepseek-v4-flash',
        ...(attempt.thinkingLevel ? { thinkingLevel: attempt.thinkingLevel } : {}),
        runtimeIdentity: attempt.runtimeIdentity,
      },
      agentStartedAt: null,
      kind: 'botDeliveryRound',
      title: `Bot 交付 · ${attempt.input.role === 'review' ? '独立核对' : attempt.input.edit ? '隔离实现' : attempt.input.inspect ? '只读验收' : '分析核对'} · ${task.source.title}`,
      status: 'preparing',
      requestId: rid,
      roots: [target.checkout.rootPath],
      createdAt: now,
      updatedAt: now,
      result: null,
      error: null,
    }

    attempt.jobId = jobId
    task.status = 'running'
    delete task.dispatchRequestId
    task.version += 1
    task.updatedAt = now

    ctx.store.commitEffects({
      records: [
        { kind: 'job', id: jobId, payload: encodeDshRecord('job', job) },
        { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
      ],
      events: [
        {
          jobId,
          kind: 'agentDispatching',
          payload: {
            host,
            role: attempt.input.role,
            edit: attempt.input.edit,
            deliveryId: task.id,
            deliveryRoundId: attempt.id,
          },
          createdAt: now,
        },
      ],
    })

    const controller = new AbortController()
    const done = executeDeliveryAttempt(ctx, task.id, attempt.id, jobId, controller.signal, writeClaim).catch(() => {
      // executeDeliveryAttempt handles error settlement and cleanup internally.
    })
    ctx.activeRuns.set(jobId, { deliveryId: task.id, jobId, controller, done })
    done.finally(() => {
      if (ctx.activeRuns.get(jobId)?.done !== done) return
      ctx.activeRuns.delete(jobId)
      if (!controller.signal.aborted && attempt.input.inspect) {
        void advanceDelivery(ctx,task.id,jobId,(key,previewDigest,edit) =>
          sendDeliveryRound(ctx,task.id,key,{previewDigest,edit,automatic:true})).catch(() => {
          if (ctx.isClosing()) return
          ctx.store.commitEffects({ events:[{jobId,kind:'deliveryFollowupBlocked',createdAt:new Date().toISOString(),
            payload:{reason:'无法核实后续执行权限、版本或工作区，已保留本次报告。'}}] })
          ctx.onChanged?.()
        })
      }
    })

    return { jobId }
  } catch (error) {
    writeClaim?.release()
    const current = loadDeliveryTask(ctx, task.id)
    // A concurrent invalidation may change another preview. Release only this request on the latest task.
    if (current.dispatchRequestId === rid && current.status === 'admissionPending') {
      delete current.dispatchRequestId
      ctx.deliveryRepo.save(DELIVERY_TASK_KIND, task.id, {
        ...current, status: previousStatus, version: current.version + 1, updatedAt: new Date().toISOString(),
      } as ModelRow)
      ctx.onChanged?.()
    }
    throw error
  } finally {
    ctx.dispatching.delete(task.id)
  }
}

async function executeDeliveryAttempt(
  ctx: DeliveryRuntimeContext,
  deliveryId: string,
  attemptId: string,
  jobId: string,
  signal: AbortSignal,
  writeClaim?: { release: () => void } | null,
): Promise<void> {
  const task = loadDeliveryTask(ctx, deliveryId)
  const attempt = task.attempts.find(a => a.id === attemptId)
  if (!attempt) {
    writeClaim?.release()
    return
  }
  const scope = currentScope(task)
  const target = attempt.input.role === 'review' && scope.review ? scope.review : scope.implement
  const candidate = ctx.deliveryRepo.find(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null

  let editServer: EditServerHandle | undefined
  const privateCwd = join(
    ctx.store.directory,
    'tmp',
    'delivery-cwd',
    `${deliveryId}-r${attempt.revision}-${attempt.input.role}`,
  )
  let finalStatus = 'completed'
  let finalError: { code: string, message: string } | null = null
  let resultPayload: Record<string, unknown> | null = null
  const sessKey = sessionKey(deliveryId, attempt.revision, attempt.input.role)
  const existingSession = ctx.deliveryRepo.find(DELIVERY_SESSION_KIND, sessKey)
  const contextGeneration = existingSession?.contextGeneration
  const sessionCurrent = () => ctx.deliveryRepo.find(DELIVERY_SESSION_KIND, sessKey)?.contextGeneration === contextGeneration
  let observedHostCompacted = false

  try {
    let note = ''
    if (task.teamBinding?.mode === 'teamBound') {
      note = continuationNote(await verifySpecSourceUnchanged(ctx, task))
      if (signal.aborted || attempt.stopRequested || task.status !== 'running') {
        throw new WorkbenchError('CONFLICT', '任务已要求停写，禁止开始执行。', 409)
      }
    }
    if ((attempt.input.edit || attempt.input.inspect || (attempt.input.role === 'implement' && scope.draft.purpose === 'verify')) && (!candidate || !existsSync(candidate.worktree))) {
      throw new WorkbenchError('CONFLICT', '隔离候选已丢失，禁止在原工程写入。', 409)
    }
    const editRoot =
      attempt.input.role === 'review'
        ? target.checkout.rootPath
        : candidate && existsSync(candidate.worktree)
          ? candidateProjectDirectory(candidate)
          : target.checkout.rootPath
    const sessionsDir = sessionsDirForRound(ctx.store.directory, deliveryId, attempt.revision, attempt.input.role, contextGeneration)
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })
    const priorSessionId = typeof existingSession?.sessionId === 'string' ? existingSession.sessionId : null

    const allowedPaths = target.paths
    const cognition = ctx.deps?.cognition
    const parseOpts = cognition?.parseBotAssistantOptions ?? defaultParseAssistantOptions
    const allowRepoFactFn = cognition?.isRepoFactExplicitlyAuthorized ?? defaultIsRepoFactExplicitlyAuthorized
    const rawTargetOpts = parseOpts(ctx.findAssistantOptions(target.assistantId))
    const skillPathAllowed = (path: string) => pathCoveredBy(path, allowedPaths)
    const enabledSkills = cognition?.discoverDeliverySkills
      ? await cognition.discoverDeliverySkills(ctx.workbench, target.assistantId, target.projectId,
          editRoot, rawTargetOpts, skillPathAllowed)
      : []
    if (attempt.skillPins && (attempt.skillPins.length !== enabledSkills.length ||
      attempt.skillPins.some(pin=>!enabledSkills.some(s=>s.id === pin.id && s.fingerprint === pin.fingerprint))))
      throw new WorkbenchError('CONCURRENT_CHANGE','本次交付的技能来源已变化，请重新预览。',409)
    const scopedReadOnlyTools = ctx.deps?.botSearch && cognition?.createScopedReadOnlyTools
      ? cognition.createScopedReadOnlyTools({
          sessionKey: `delivery:${deliveryId}:${jobId}`,
          workbench: ctx.workbench,
          store: ctx.store,
          searchService: ctx.deps.botSearch,
          scope: { kind: 'delivery', projectId: target.projectId },
          skillCheckoutRoot: editRoot,
          skillPathAllowed,
          enabledSkills,
          onTrace: (evt) => {
            ctx.store.commitEffects({
              events: [
                {
                  jobId,
                  kind: 'botReadOnlyToolCall',
                  payload: evt as ModelRow,
                  createdAt: new Date().toISOString(),
                },
              ],
            })
          },
        })
      : null
    const host: AgentHostKind = attempt.runtimeHost ?? target.runtimeHost ?? 'dsh'
    const controlled = !!getDefaultAgentRuntimeRegistry().get(host)?.ordinaryOnly
    editServer = await startEditServer({
      root: editRoot, host, controlledHost: 'delivery', textToolErrorCodes: controlled, skipUnchangedWrites: controlled,
      verifyToolAccess: controlled ? async () => {
        signal.throwIfAborted()
        verifyTargetStillValid(ctx, target, attempt.input.edit)
        await verifyPinnedCheckout(target.checkout)
      } : undefined,
      readOnly: !attempt.input.edit,
      beforeWrite: async change => {
        const window = await verifySpecSourceUnchanged(ctx, task)
        if (window?.paths) {
          await checkIsolatedPath(candidate!, window.paths, change)
          if (JSON.stringify(window) !== JSON.stringify(await verifySpecSourceUnchanged(ctx, task))) {
            throw new WorkbenchError('CONFLICT', '续办范围已变化，请按当前范围重试。', 409)
          }
          assertDeliveryTaskVersion(ctx, task)
        }
        if (signal.aborted || attempt.stopRequested || task.status !== 'running') {
          throw new WorkbenchError('CONFLICT', '原任务已停写。', 409)
        }
        verifyTargetStillValid(ctx, target, true)
      },
      // FR-08.2 / CM-Q10: CONTEXT.md & docs/project-facts.md writable ONLY when explicitly listed in allowedPaths inside isolated candidate worktree.
      allowRepoFactWrite: relPath => attempt.input.edit && allowRepoFactFn(relPath, scope.draft.implement.paths),
      allowedPath: skillPathAllowed,
      ...(scopedReadOnlyTools
        ? {
            onSearchMemoryAndHistory: scopedReadOnlyTools.onSearchMemoryAndHistory,
            onReadProjectWiki: scopedReadOnlyTools.onReadProjectWiki,
            onReadSkill: scopedReadOnlyTools.onReadSkill,
          }
        : {}),
      onFileRead: (evt) => {
        ctx.store.commitEffects({
          events: [
            {
              jobId,
              kind: 'agentFileRead',
              payload: { projectId: target.projectId, path: evt.path, digest: evt.digest, bytes: evt.bytes },
              createdAt: new Date().toISOString(),
            },
          ],
        })
      },
      onFileWritten: (evt) => {
        // Throws directly on persistence failure so EditServer atomically rolls back workspace file.
        ctx.store.commitEffects({
          events: [
            {
              jobId,
              kind: 'agentFileWritten',
              payload: {
                projectId: target.projectId,
                path: evt.path,
                beforeDigest: evt.beforeDigest,
                afterDigest: evt.afterDigest,
                bytesWritten: evt.bytesWritten,
                mode: evt.mode,
              },
              createdAt: new Date().toISOString(),
            },
          ],
        })
      },
      onFileWriteFailed: (evt) => {
        ctx.store.commitEffects({
          events: [
            {
              jobId,
              kind: 'agentFileWriteFailed',
              payload: { projectId: target.projectId, path: evt.path, reason: evt.reason },
              createdAt: new Date().toISOString(),
            },
          ],
        })
      },
    })

    rmSync(privateCwd, { recursive: true, force: true })
    const startAt = new Date().toISOString()
    const currentJob = loadDeliveryJob(ctx, jobId) ?? {}
    const runningJob: ModelRow = {
      ...currentJob,
      status: 'running',
      agentStartedAt: startAt,
      updatedAt: startAt,
    }
    ctx.store.commitEffects({
      records: [{ kind: 'job', id: jobId, payload: encodeDshRecord('job', runningJob) }],
      events: [{ jobId, kind: 'agentDispatched', payload: { startedAt: startAt }, createdAt: startAt }],
    })

    const onConfiguration = (cfg: {
      host: string
      provider: string
      model: string
      version: string | null
      thinkingLevel: string | null
      readOnly: boolean
    }) => {
      ctx.store.commitEffects({
        events: [
          {
            jobId,
            kind: 'acpConfiguration',
            payload: {
              host: cfg.host,
              provider: cfg.provider,
              model: cfg.model,
              version: cfg.version,
              thinkingLevel: cfg.thinkingLevel,
              readOnly: cfg.readOnly,
            },
            createdAt: new Date().toISOString(),
          },
        ],
      })
      ctx.onChanged?.()
    }
    const onEvent = (kind: string, payload: Record<string, unknown>) => {
      if (kind === 'hostCompacted' || kind === 'botHostCompacted') {
        observedHostCompacted = true
      }
      ctx.store.commitEffects({
        events: [{ jobId, kind, payload, createdAt: new Date().toISOString() }],
      })
    }

    const registry = getDefaultAgentRuntimeRegistry()
    const wasHostCompacted = existingSession?.hostCompacted === true
    if (!sessionCurrent()) throw new WorkbenchError('CONCURRENT_CHANGE', '项目事实已撤回，请重新预览。', 409)
    const preparedSession = !controlled && !wasHostCompacted && (priorSessionId || existingSession?.piSessionFile)
      ? registry.prepareSession(host, {
          sessionsDir,
          sessionId: priorSessionId,
          sessionFile: typeof existingSession?.piSessionFile === 'string' ? existingSession.piSessionFile : null,
        })
      : null
    if (attempt.contextInjection) {
      ctx.store.commitEffects({
        events: [
          {
            jobId,
            kind: 'botContextInjection',
            payload: {
              ...attempt.contextInjection,
              sessionResumed: preparedSession?.available === true,
              coldRebuildReason: wasHostCompacted ? '检测到上次宿主发生压缩，已强制冷重建并重注静态基线。' : attempt.contextInjection.coldRebuildReason,
            },
            createdAt: new Date().toISOString(),
          },
        ],
      })
    }
    const deliverySandboxMode = rawTargetOpts.defaultSandbox ? 'required' as const : 'off' as const
    const res = await registry.runTurn(host, {
      dataDir: ctx.store.directory,
      runId: jobId,
      privateCwd,
      purpose: 'delivery',
      workingDir: controlled ? null : editRoot,
      sessionsDir: controlled ? undefined : sessionsDir,
      sessionId: preparedSession?.sessionId ?? null,
      sessionFile: preparedSession?.sessionFile ?? null,
      sessionRef: preparedSession?.sessionRef ?? null,
      prompt: note ? [note, attempt.prompt, note].join('\n\n') : attempt.prompt,
      model: attempt.model,
      thinkingLevel: attempt.thinkingLevel,
      readOnly: !attempt.input.edit,
      delivery: true,
      sandboxMode: deliverySandboxMode,
      extensionPolicy: controlled ? 'none' : 'readonly_only',
      extensionSkipReason: 'delivery_or_mandate',
      hasProjectCheckout: Boolean(editRoot),
      editServer,
      signal,
      onConfiguration,
      onEvent,
    })
    if (attempt.input.inspect && candidate) {
      signal.throwIfAborted()
      await editServer.close()
      editServer = undefined
      if (attempt.input.edit) {
        await freezeDeliveryCandidate(ctx, task, null, jobId)
        attempt.frozenId = task.freezes.at(-1)!.id
      }
      await runInspection(ctx, task, attempt, candidate, signal)
    }
    const turnCompacted = observedHostCompacted || Boolean(res.hostCompacted)
    if (turnCompacted && !observedHostCompacted) {
      ctx.store.commitEffects({
        events: [
          {
            jobId,
            kind: 'hostCompacted',
            payload: { host, notice: '检测到宿主发生压缩，下轮将自动冷重建并重注静态基线。' },
            createdAt: new Date().toISOString(),
          },
        ],
      })
    }
    const nextSessionFile = res.sessionFile ?? registry.prepareSession(host, { sessionsDir }).sessionFile
    if (sessionCurrent()) ctx.deliveryRepo.save(DELIVERY_SESSION_KIND, sessKey, {
      host, deliveryId, contextGeneration,
      sessionId: res.sessionId,
      ...(nextSessionFile ? { piSessionFile: nextSessionFile } : {}),
      hostCompacted: turnCompacted,
      runtimeIdentity: attempt.runtimeIdentity,
      updatedAt: new Date().toISOString(),
    })
    resultPayload = {
      sessionId: res.sessionId,
      ...(nextSessionFile ? { sessionFile: nextSessionFile } : {}),
      stopReason: res.stopReason,
      model: res.model,
      ...(res.tokensUsed !== null ? { tokensUsed: res.tokensUsed } : {}),
      ...(turnCompacted ? { hostCompacted: true } : {}),
    }
  } catch (error) {
    if (observedHostCompacted && sessionCurrent()) {
      ctx.deliveryRepo.save(DELIVERY_SESSION_KIND, sessKey, {
        ...(existingSession ?? {}),
        host: attempt.runtimeHost ?? target.runtimeHost ?? 'dsh',
        hostCompacted: true,
        runtimeIdentity: attempt.runtimeIdentity,
        updatedAt: new Date().toISOString(),
      })
    }
    const msg = error instanceof Error ? error.message : String(error)
    const isCancel =
      signal.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
    finalStatus = isCancel ? 'canceled' : 'failed'
    finalError = isCancel
      ? null
      : {
          code: error instanceof WorkbenchError ? error.code : 'IO',
          message: msg,
        }
  } finally {
    await editServer?.close()
    rmSync(privateCwd, { recursive: true, force: true })
    writeClaim?.release()
  }

  if (ctx.isClosing()) return

  const endAt = new Date().toISOString()
  const latestTask = loadDeliveryTask(ctx, deliveryId)
  const latestAttempt = latestTask.attempts.find(a => a.id === attemptId)
  const latestJob = loadDeliveryJob(ctx, jobId) ?? {}
  const settledJob: ModelRow = {
    ...latestJob,
    status: finalStatus,
    updatedAt: endAt,
    result: resultPayload,
    error: finalError,
  }
  if (latestAttempt) {
    latestAttempt.settledLocallyAt = endAt
    if (attempt.input.inspect && finalStatus === 'completed' && !signal.aborted) {
      latestAttempt.frozenId = attempt.frozenId
      latestAttempt.findings = readFindings(ctx, jobId, attempt.input.inspect)
    }
  }
  if (latestTask.status === 'running' || latestTask.status === 'stopPending') {
    latestTask.status = latestTask.freezes.some(f => f.revision === currentScope(latestTask).revision)
      ? 'review'
      : 'draft'
  }
  latestTask.version += 1
  latestTask.updatedAt = endAt

  ctx.store.commitEffects({
    records: [
      { kind: 'job', id: jobId, payload: encodeDshRecord('job', settledJob) },
      { kind: DELIVERY_TASK_KIND, id: latestTask.id, payload: latestTask as ModelRow },
    ],
    events: [
      { jobId, kind: 'deliveryAccessRevoked', payload: { at: endAt }, createdAt: endAt },
      { jobId, kind: 'agentSettled', payload: { status: finalStatus }, createdAt: endAt },
      { jobId, kind: 'finished', payload: settledJob, createdAt: endAt },
    ],
  })
  ctx.onChanged?.()
}
