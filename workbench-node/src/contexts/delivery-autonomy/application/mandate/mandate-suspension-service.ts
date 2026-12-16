import { existsSync } from 'node:fs'
import {
  candidateProjectDirectory,
  inspectCandidateAudit,
  verifyPinnedCheckout,
} from '../../../execution-sandbox/index.js'
import { normalizeRelativePath } from '../../../../kernel/paths.js'
import { assertNoStructuredSecrets } from '../../../../kernel/runtime/memory-security.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import {
  isTerminalQueueStatus,
  type StoredQueueItem,
  type UnifiedQueueService,
} from '../../infrastructure/unified-queue.js'
import {
  BOT_MANDATE_CYCLE_KIND,
  BOT_MANDATE_KIND,
  BOT_MANDATE_RECEIPT_KIND,
  currentOperator,
  parseResolveSuspensionInput,
  pathCoveredBy,
  pathHitsForbidden,
  WORKBENCH_BUDGET_CEILINGS,
  type StoredMandate,
  type StoredMandateCycle,
} from '../bot-mandate-types.js'
import {
  assertMandateAuthority,
  assertCapabilitiesReady,
  belongsToMandate,
  captureLockedSkills,
  getMandateRecord,
  markLatestEscalationResolved,
  resolveLockedVerifiers,
  saveMandateAndCycle,
  transitionMandateStatus,
  verifyLockedVerifiersUnchanged,
  type MandateRuntimeContext,
} from './mandate-helpers.js'

/**
 * Resolve a suspended Mandate escalation card (FR-02.3 / AC-03, AC-12, AC-13, AC-14).
 */
export async function resolveMandateSuspension(
  ctx: MandateRuntimeContext,
  mandateId: string,
  body: unknown,
): Promise<{ mandate: StoredMandate, cycle: StoredMandateCycle, queueItem: StoredQueueItem | null }> {
  const cmd = parseResolveSuspensionInput(body)
  let receiptDigest: string | null = null
  if (cmd.action === 'answer_question' || cmd.action === 'revise_and_resume') {
    const canonical =
      cmd.action === 'answer_question'
        ? {
            mandateId,
            action: cmd.action,
            answer: cmd.answer,
            acknowledgeExternalModification: cmd.acknowledgeExternalModification,
          }
        : {
            mandateId,
            action: cmd.action,
            contextMode: cmd.contextMode,
            addWritePaths: [...new Set(cmd.addWritePaths.map(normalizeRelativePath))].sort(),
            addReadPaths: [...new Set(cmd.addReadPaths.map(normalizeRelativePath))].sort(),
            requiredVerifierIds: cmd.requiredVerifierIds ?? null,
            optionalVerifierIds: cmd.optionalVerifierIds ?? null,
            additionalRounds: cmd.additionalRounds,
            additionalActiveDurationMs: cmd.additionalActiveDurationMs,
            verifierTimeoutMs: cmd.verifierTimeoutMs ?? null,
            sameErrorThreshold: cmd.sameErrorThreshold ?? null,
            maxTokens: cmd.maxTokens === undefined ? 'keep' : cmd.maxTokens,
            acknowledgeExternalModification: cmd.acknowledgeExternalModification,
          }
    receiptDigest = sha256(JSON.stringify(canonical))
    const existingReceipt = ctx.mandateRepo.find(BOT_MANDATE_RECEIPT_KIND, cmd.requestId)
    if (existingReceipt) {
      if (existingReceipt.actionDigest !== receiptDigest || typeof existingReceipt.resultMandateId !== 'string') {
        throw new WorkbenchError('CONFLICT', '该 requestId 已用于其他 Mandate 处置请求，拒绝复用。', 409)
      }
      return getMandateRecord(ctx, existingReceipt.resultMandateId)
    }
    const existingQueue = ctx.queue.findByRequestId(cmd.requestId)
    if (existingQueue) {
      if (existingQueue.ref.mandateId) {
        const target = getMandateRecord(ctx, existingQueue.ref.mandateId)
        if (target.mandate.id === mandateId || target.mandate.parentMandateId === mandateId) {
          return target
        }
      }
      throw new WorkbenchError('CONFLICT', '该 requestId 已被其他队列请求占用，拒绝复用。', 409)
    }
    if (ctx.store.mutationReceipt(cmd.requestId) || ctx.store.jobByRequest(cmd.requestId)) {
      throw new WorkbenchError('CONFLICT', '该 requestId 已被工作台其他操作占用，拒绝复用。', 409)
    }
  }

  const { mandate, cycle, queueItem } = getMandateRecord(ctx, mandateId)
  if (mandate.version !== cmd.version) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '挂起升级单已被另一入口处理，请刷新查看最新权威状态。', 409)
  }
  if (mandate.status !== 'suspended') {
    throw new WorkbenchError('CONFLICT', '只有处于挂起待处置（suspended）的 Mandate 可执行处置。', 409)
  }
  if (cmd.action === 'revise_and_resume' && cmd.contextMode === 'clean' && cmd.cleanHandoffSummary?.trim()) {
    assertNoStructuredSecrets(`mandate-clean-handoff:${mandate.id}`, cmd.cleanHandoffSummary.trim())
  }

  const now = new Date().toISOString()

  if (cmd.action === 'manual_handoff') {
    const { task: deliveryTask } = ctx.delivery.getTaskRecord(mandate.deliveryId)
    if (ctx.deps.teamBridge && deliveryTask.teamBinding?.mode === 'teamBound') {
      ctx.deps.teamBridge.exitTeamToReadOnly(deliveryTask.id)
    }
    transitionMandateStatus(mandate, 'manual_handoff')
    markLatestEscalationResolved(cycle, 'manual_handoff', now)
    saveMandateAndCycle(ctx, mandate, cycle)
    const updatedQueue = queueItem
      ? ctx.queue.transitionInternal(queueItem.id, 'manual_handoff', {
          pauseReason: deliveryTask.teamBinding?.mode === 'teamBound'
            ? '操作者退出团队自驱并保留本机只读参考（不转为单机验收）。'
            : '操作者退出自驱回归手工，已保留候选并释放队列。',
        })
      : null
    return { mandate, cycle, queueItem: updatedQueue }
  }

  if (cmd.action === 'cancel') {
    if (queueItem && ctx.queue.leasesForItem(queueItem).length > 0) {
      throw new WorkbenchError('LOCKED', '检测到仍有未清理的关联进程租约，请先核实进程封闭后再取消。', 409)
    }
    transitionMandateStatus(mandate, 'terminated')
    mandate.terminatedReason = '操作者在挂起态取消并终结交付。'
    markLatestEscalationResolved(cycle, 'canceled', now)
    saveMandateAndCycle(ctx, mandate, cycle)
    const updatedQueue = queueItem
      ? ctx.queue.transitionInternal(queueItem.id, 'terminated', {
          pauseReason: mandate.terminatedReason,
        })
      : null
    return { mandate, cycle, queueItem: updatedQueue }
  }

  if (cycle.suspendedCategory === 'team_goal_drifted') await ctx.deps.recheckCoordinator?.(mandate)
  assertMandateAuthority(ctx, mandate)
  if (mandate.automation && cmd.action === 'revise_and_resume') {
    throw new WorkbenchError('CONFLICT', '限时授权不能扩大范围或追加预算。请先回归手工，再核对原任务。', 409)
  }
  // Resume paths (`answer_question` or `revise_and_resume`):
  // Checkpoint #3: Fail-Closed capability check before recovery (FR-08.3 / AC-15).
  await assertCapabilitiesReady(ctx, '挂起恢复前')

  if (cycle.rollbackLocked) {
    throw new WorkbenchError('CONFLICT', '上次验证源码副作用自动回滚失败，请人工清污并退出回归手工后再处理。', 409)
  }

  // Verify candidate directory exists & check external disk modification against suspendedTreeDigest (FR-02.3 / AC-13).
  const { task, candidate } = ctx.delivery.getTaskRecord(mandate.deliveryId)
  if (!candidate || !existsSync(candidate.worktree)) {
    throw new WorkbenchError('CONFLICT', '候选工作区目录已丢失，阻断续跑并保留历史可查证据。', 409)
  }
  const liveAudit = await inspectCandidateAudit(candidate, {
    includePatch: false,
    expectedArtifactPaths: mandate.verifiers.expectedArtifactPaths,
  })
  if (cycle.suspendedTreeDigest && liveAudit.worktreeDigest !== cycle.suspendedTreeDigest) {
    if (!cmd.acknowledgeExternalModification) {
      cycle.externalModificationDetected = true
      saveMandateAndCycle(ctx, mandate, cycle)
      throw new WorkbenchError(
        'CONFLICT',
        '检测到候选工作区在挂起期间被外部手工改动（来源待核实），已阻断自动续跑；请追溯清理或显式确认人工接收依据。',
        409,
      )
    }
    cycle.externalModificationDetected = false
  }

  // Recheck original materials and accepted team continuity before resuming.
  await ctx.delivery.verifySpecUnchanged(task.id, mandate)
  await verifyPinnedCheckout(mandate.implement.checkout)

  const resumeOriginal = cmd.action === 'revise_and_resume' && cycle.suspendedCategory === 'team_goal_drifted' &&
    cmd.contextMode === 'continue' && !cmd.addReadPaths.length && !cmd.addWritePaths.length &&
    !cmd.additionalRounds && !cmd.additionalActiveDurationMs && !cmd.requiredVerifierIds && !cmd.optionalVerifierIds &&
    cmd.verifierTimeoutMs === undefined && cmd.sameErrorThreshold === undefined && cmd.maxTokens === undefined
  if (cmd.action === 'answer_question' || resumeOriginal) {
    if (cmd.action === 'answer_question' && (cycle.suspendedCategory !== 'business_question' || !cycle.pendingQuestion)) {
      throw new WorkbenchError('CONFLICT', '仅「业务待答问题」挂起单可沿用原修订答复续跑。', 409)
    }
    // Verify no drift on Bot config or locked verifiers.
    const inspected = ctx.delivery.inspectAssistantConfig(
      mandate.implement.assistantId,
      mandate.implement.projectId,
      mandate.implement.writePaths,
      true,
    )
    if (inspected.effectiveConfigDigest !== mandate.implement.effectiveConfigDigest) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '实现 Bot 配置已漂移，请改为增量签发新修订续跑。', 409)
    }
    const verifierDrift = verifyLockedVerifiersUnchanged(ctx, mandate)
    if (verifierDrift) {
      throw new WorkbenchError('CONCURRENT_CHANGE', verifierDrift, 409)
    }

    // Reuse exact same Mandate v(n) (Q11 / FR-02.3 / AC-03)!
    let preparedQueue: Awaited<ReturnType<UnifiedQueueService['prepareEnqueue']>> | null = null
    if (!queueItem) {
      preparedQueue = await ctx.queue.prepareEnqueue({
        requestId: cmd.requestId,
        requestPayload: { deliveryId: mandate.deliveryId, mandateId: mandate.id, action: cmd.action },
        requestDigest: receiptDigest ?? undefined,
        kind: 'botMandate',
        writesProject: true,
        projectId: mandate.implement.projectId,
        projectRootPath: mandate.implement.checkout.rootPath,
        title: `Mandate v${mandate.revisionNo}（已答复续跑）· ${task.source.title}`,
        ref: { deliveryId: mandate.deliveryId, mandateId: mandate.id, mandateRevision: mandate.revisionNo, specId: mandate.specId },
        autoPump: false,
      })
      if (preparedQueue.deduplicated) {
        return getMandateRecord(ctx, mandate.id)
      }
    }

    await ctx.delivery.verifySpecUnchanged(task.id, mandate)
    const liveAnswerCheck = getMandateRecord(ctx, mandateId)
    if (liveAnswerCheck.mandate.version !== cmd.version || liveAnswerCheck.mandate.status !== 'suspended') {
      throw new WorkbenchError('CONCURRENT_CHANGE', '挂起升级单已被另一入口处理，请刷新查看最新权威状态。', 409)
    }

    if (cmd.action === 'answer_question' && cycle.pendingQuestion) {
      cycle.pendingQuestion.answer = cmd.answer
      cycle.pendingQuestion.answeredAt = now
    }
    cycle.suspendedCategory = null
    cycle.suspendedMessage = null
    cycle.suspendedTreeDigest = null
    markLatestEscalationResolved(cycle, cmd.action === 'answer_question' ? `answered:${cmd.answer.slice(0, 120)}` : 'team_scope_verified', now)
    transitionMandateStatus(mandate, 'queued')
    mandate.version += 1
    mandate.updatedAt = now
    cycle.updatedAt = now
    if (preparedQueue) {
      mandate.queueItemId = preparedQueue.item.id
    }

    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = [
      { kind: BOT_MANDATE_KIND, id: mandate.id, payload: mandate },
      { kind: BOT_MANDATE_CYCLE_KIND, id: cycle.mandateId, payload: cycle },
      {
        kind: BOT_MANDATE_RECEIPT_KIND,
        id: cmd.requestId,
        payload: {
          requestId: cmd.requestId,
          actionDigest: receiptDigest,
          resultMandateId: mandate.id,
          createdAt: now,
        },
      },
    ]
    const guards: Array<{
      kind: string
      id: string
      expectedVersion?: number
      forbiddenStatuses?: readonly string[]
      mustNotExist?: boolean
    }> = [
      { kind: BOT_MANDATE_KIND, id: mandate.id, expectedVersion: cmd.version },
      { kind: BOT_MANDATE_RECEIPT_KIND, id: cmd.requestId, mustNotExist: true },
    ]

    let updatedQueue: StoredQueueItem
    if (queueItem) {
      const liveQueue = ctx.queue.getItem(queueItem.id)
      if (!belongsToMandate(liveQueue, mandate) || liveQueue.status !== 'suspended' ||
          liveQueue.version !== queueItem.version) {
        throw new WorkbenchError('CONFLICT', '原队列已停写、改派或发生变化，禁止恢复。', 409)
      }
      updatedQueue = {
        ...liveQueue,
        status: 'queued',
        pauseCategory: null,
        pauseReason: null,
        version: liveQueue.version + 1,
        updatedAt: now,
      }
      records.push({ kind: 'unifiedQueueItem', id: updatedQueue.id, payload: updatedQueue })
      guards.push({ kind: 'unifiedQueueItem', id: updatedQueue.id, expectedVersion: liveQueue.version })
    } else {
      updatedQueue = preparedQueue!.item
      records.push(...preparedQueue!.records)
      guards.push(...preparedQueue!.guards)
    }

    assertMandateAuthority(ctx, mandate)
    ctx.store.commitEffects({ records, guards })
    preparedQueue?.onCommitted()
    ctx.onChanged?.()
    void ctx.queue.pump()
    return { mandate, cycle, queueItem: updatedQueue }
  }

  if (mandate.coordinatorId) {
    throw new WorkbenchError('CONFLICT', '跨仓子委托须在原跨仓委托中调整授权和预算。', 409)
  }
  // Incremental revision `v(n) -> v(n+1)` (FR-01.4 / FR-02.3 / AC-03)!
  const nextReadPaths = [...new Set([...mandate.implement.readPaths, ...cmd.addReadPaths.map(normalizeRelativePath)])].sort()
  const nextWritePaths = [...new Set([...mandate.implement.writePaths, ...cmd.addWritePaths.map(normalizeRelativePath)])].sort()
  for (const wp of nextWritePaths) {
    if (pathHitsForbidden(wp, mandate.implement.forbiddenDirs)) {
      throw new WorkbenchError('INVALID_INPUT', `新增写入路径与禁止目录冲突：${wp}`)
    }
    if (nextReadPaths.length > 0 && !pathCoveredBy(wp, nextReadPaths)) {
      throw new WorkbenchError('INVALID_INPUT', `新增写入路径须在允许读取范围内：${wp}`)
    }
  }

  const nextInspected = ctx.delivery.inspectAssistantConfig(
    mandate.implement.assistantId,
    mandate.implement.projectId,
    nextWritePaths,
    true,
  )
  const nextVerifiers = resolveLockedVerifiers(
    ctx,
    mandate.implement.projectId,
    cmd.requiredVerifierIds ?? mandate.verifiers.required.map(v => v.id),
    cmd.optionalVerifierIds ?? mandate.verifiers.optional.map(v => v.id),
  )
  for (const artifactPath of nextVerifiers.expectedArtifactPaths) {
    if (nextWritePaths.some(wp => wp === artifactPath || wp.startsWith(`${artifactPath}/`) || artifactPath.startsWith(`${wp}/`))) {
      throw new WorkbenchError('INVALID_INPUT', `预期验证产物路径不得与业务写入白名单重叠：${artifactPath}`)
    }
  }

  const remainingRounds = Math.max(0, mandate.budget.maxRounds - cycle.roundsUsed)
  const rawNextRounds = remainingRounds + cmd.additionalRounds
  if (rawNextRounds < 1) {
    throw new WorkbenchError('INVALID_INPUT', '原自驱轮次预算已耗尽，签发新修订续跑须至少追加 1 轮（additionalRounds >= 1）。')
  }
  const nextMaxRounds = Math.min(WORKBENCH_BUDGET_CEILINGS.maxRounds, rawNextRounds)
  const remainingActiveMs = Math.max(0, mandate.budget.maxActiveDurationMs - cycle.activeElapsedMs)
  const rawNextActiveMs = remainingActiveMs + cmd.additionalActiveDurationMs
  if (rawNextActiveMs < 1_000) {
    throw new WorkbenchError('INVALID_INPUT', '原活跃自驱时长预算已耗尽，签发新修订续跑须至少追加 1000ms 活跃时长。')
  }
  const nextMaxActiveMs = Math.min(WORKBENCH_BUDGET_CEILINGS.maxActiveDurationMs, rawNextActiveMs)
  const remainingTokens = task.teamBinding?.mode === 'teamBound' && mandate.budget.maxTokens != null
    ? mandate.budget.maxTokens - (cycle.tokensReported ?? 0)
    : mandate.budget.maxTokens ?? null
  const nextMaxTokens = cmd.maxTokens === undefined ? remainingTokens : cmd.maxTokens
  if (nextMaxTokens !== null && nextMaxTokens <= 0) {
    throw new WorkbenchError('INVALID_INPUT', '原委托的 Token 额度已耗尽，不能按原额度继续。')
  }

  const nextId = newId()
  const nextRevNo = mandate.revisionNo + 1
  const revCandidateDir = candidateProjectDirectory(candidate)
  const nextLockedSkills = await captureLockedSkills(ctx, mandate.implement.assistantId, mandate.implement.projectId,
    revCandidateDir, nextReadPaths, mandate.implement.forbiddenDirs)
  const nextRepoFacts = ctx.deps.cognition?.loadRepoProjectFacts
    ? ctx.deps.cognition.loadRepoProjectFacts(revCandidateDir)
    : { files: [], securityState: 'clean' as const }
  const nextMandate: StoredMandate = {
    ...mandate,
    ...(task.teamBinding?.bindingId && { teamBindingId: task.teamBinding.bindingId }),
    id: nextId,
    revisionNo: nextRevNo,
    parentMandateId: mandate.id,
    version: 1,
    status: 'queued',
    queueItemId: null,
    implement: {
      ...mandate.implement,
      effectiveConfigDigest: nextInspected.effectiveConfigDigest,
      readPaths: nextReadPaths,
      writePaths: nextWritePaths,
    },
    verifiers: nextVerifiers,
    budget: {
      maxRounds: nextMaxRounds,
      verifierTimeoutMs: cmd.verifierTimeoutMs ?? mandate.budget.verifierTimeoutMs,
      maxActiveDurationMs: nextMaxActiveMs,
      sameErrorThreshold: cmd.sameErrorThreshold ?? mandate.budget.sameErrorThreshold,
      maxTokens: nextMaxTokens,
    },
    startingTreeDigest: liveAudit.worktreeDigest,
    startingPaths: [...new Set([...mandate.startingPaths, ...liveAudit.diff.files.map(f => f.path)])].sort(),
    contextMode: cmd.contextMode,
    lockedSkills: nextLockedSkills,
    cleanHandoffSummary: cmd.contextMode === 'clean' ? (cmd.cleanHandoffSummary ?? null) : null,
    repoFactsSecurityState: nextRepoFacts.securityState,
    issuedBy: currentOperator(),
    issuedAt: now,
    frozenId: null,
    autoReviewStatus: 'not_requested',
    autoReviewDetail: null,
    autoReviewReport: null,
    supersededById: null,
    terminatedReason: null,
    updatedAt: now,
  }

  const nextCycle: StoredMandateCycle = {
    mandateId: nextId,
    deliveryId: mandate.deliveryId,
    roundsUsed: 0,
    activeElapsedMs: 0,
    tokensReported: null,
    lastFailureSignature: null,
    consecutiveSameErrorCount: 0,
    suspendedCategory: null,
    suspendedMessage: null,
    suspendedTreeDigest: null,
    lastKnownTreeDigest: liveAudit.worktreeDigest,
    externalModificationDetected: false,
    rollbackLocked: false,
    questionCount: 0,
    failureCountsByVerifier: {},
    pendingQuestion: null,
    credentials: [],
    subTurns: [],
    escalations: [],
    sessionId: cmd.contextMode === 'continue' ? cycle.sessionId : null,
    updatedAt: now,
  }

  const preparedQueue = await ctx.queue.prepareEnqueue({
    requestId: cmd.requestId,
    requestPayload: { deliveryId: mandate.deliveryId, mandateId: nextId, revisionNo: nextRevNo, contextMode: cmd.contextMode },
    requestDigest: receiptDigest ?? undefined,
    kind: 'botMandate',
    writesProject: true,
    projectId: nextMandate.implement.projectId,
    projectRootPath: nextMandate.implement.checkout.rootPath,
    title: `Mandate v${nextRevNo} · ${task.source.title}`,
    ref: { deliveryId: nextMandate.deliveryId, mandateId: nextId, mandateRevision: nextRevNo, specId: nextMandate.specId },
    autoPump: false,
  })
  if (preparedQueue.deduplicated) {
    if (preparedQueue.item.ref.mandateId) {
      return getMandateRecord(ctx, preparedQueue.item.ref.mandateId)
    }
    throw new WorkbenchError('CONFLICT', '该 requestId 已被其他队列请求占用，拒绝复用。', 409)
  }

  // Re-verify persisted mandate version/status right before commit to eliminate async TOCTOU (FR-07.3 / AC-12).
  await ctx.delivery.verifySpecUnchanged(task.id, mandate)
  const recheckBeforeCommit = getMandateRecord(ctx, mandateId)
  if (recheckBeforeCommit.mandate.version !== cmd.version || recheckBeforeCommit.mandate.status !== 'suspended') {
    throw new WorkbenchError('CONCURRENT_CHANGE', '挂起升级单已被另一入口处理，请刷新查看最新权威状态。', 409)
  }

  // Mark old revision v(n) as superseded (immutable audit history!) and terminate its queue slot atomically with v(n+1).
  transitionMandateStatus(mandate, 'superseded')
  mandate.supersededById = nextId
  mandate.version += 1
  mandate.updatedAt = now
  markLatestEscalationResolved(cycle, `superseded_by:v${nextRevNo}`, now)
  cycle.updatedAt = now
  nextMandate.queueItemId = preparedQueue.item.id

  const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = [
    { kind: BOT_MANDATE_KIND, id: mandate.id, payload: mandate },
    { kind: BOT_MANDATE_CYCLE_KIND, id: cycle.mandateId, payload: cycle },
    { kind: BOT_MANDATE_KIND, id: nextMandate.id, payload: nextMandate },
    { kind: BOT_MANDATE_CYCLE_KIND, id: nextCycle.mandateId, payload: nextCycle },
    {
      kind: BOT_MANDATE_RECEIPT_KIND,
      id: cmd.requestId,
      payload: {
        requestId: cmd.requestId,
        actionDigest: receiptDigest,
        resultMandateId: nextMandate.id,
        createdAt: now,
      },
    },
    ...preparedQueue.records,
  ]
  const guards: Array<{
    kind: string
    id: string
    expectedVersion?: number
    forbiddenStatuses?: readonly string[]
    mustNotExist?: boolean
  }> = [
    { kind: BOT_MANDATE_KIND, id: mandate.id, expectedVersion: cmd.version },
    { kind: BOT_MANDATE_KIND, id: nextMandate.id, mustNotExist: true },
    { kind: BOT_MANDATE_RECEIPT_KIND, id: cmd.requestId, mustNotExist: true },
    ...preparedQueue.guards,
  ]

  if (recheckBeforeCommit.queueItem && !isTerminalQueueStatus(recheckBeforeCommit.queueItem.status)) {
    const oldQ = recheckBeforeCommit.queueItem
    records.push({
      kind: 'unifiedQueueItem',
      id: oldQ.id,
      payload: {
        ...oldQ,
        status: 'terminated',
        pauseCategory: null,
        pauseReason: `已被新修订 Mandate v${nextRevNo} 替代。`,
        version: oldQ.version + 1,
        updatedAt: now,
      },
    })
    guards.push({ kind: 'unifiedQueueItem', id: oldQ.id, expectedVersion: oldQ.version })
  }

  ctx.store.commitEffects({ records, guards })
  preparedQueue.onCommitted()
  ctx.onChanged?.()
  void ctx.queue.pump()
  return { mandate: nextMandate, cycle: nextCycle, queueItem: preparedQueue.item }
}
