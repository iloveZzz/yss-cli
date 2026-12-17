import { existsSync } from 'node:fs'
import { inspectMandateHost } from './mandate-runtime-identity.js'
import { getDefaultAgentRuntimeRegistry } from '../../../agent-runtime/index.js'
import {
  candidateProjectDirectory,
  inspectCandidateAudit,
  verifyPinnedCheckout,
} from '../../../execution-sandbox/index.js'
import { getRoot } from '../../../spec-governance/index.js'
import { normalizeRelativePath } from '../../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { canTransitionMandate } from '../../domain/mandate-state-machine.js'
import { isTerminalQueueStatus, type StoredQueueItem } from '../../infrastructure/unified-queue.js'
import {
  asCycle,
  asMandate,
  BOT_MANDATE_CYCLE_KIND,
  BOT_MANDATE_KIND,
  currentOperator,
  parseIssueMandateInput,
  parseRevokeMandateInput,
  pathCoveredBy,
  pathHitsForbidden,
  type MandateStatus,
  type StoredMandate,
  type StoredMandateCycle,
} from '../bot-mandate-types.js'
import { defaultParseAssistantOptions } from '../delivery/delivery-helpers.js'
import { lockAutoReviewConfig } from './mandate-auto-review.js'
import {
  assertMandateAuthority,
  assertCapabilitiesReady,
  belongsToMandate,
  captureLockedSkills,
  getMandateRecord,
  hasOccupyingMandate,
  listMandatesForDelivery,
  resolveLockedVerifiers,
  saveMandateAndCycle,
  transitionMandateStatus,
  type MandateAdmission,
  type MandateRuntimeContext,
} from './mandate-helpers.js'

/** FR-02.3: Flag running/queued Mandates for a project so they safely suspend at sub-turn boundary on Category B project-fact retraction. */
export function suspendRunningForProjectCategoryB(
  ctx: MandateRuntimeContext,
  projectId: string,
  reason: string,
  cutoff?: string,
): number {
  let flagged = 0
  for (const row of ctx.mandateRepo.list('botDeliveryMandate')) {
    const m = asMandate(row)
    if (!m || m.implement.projectId !== projectId || (cutoff && m.issuedAt > cutoff)) continue
    if (m.status === 'running' || m.status === 'queued') {
      ctx.pendingCategoryBSuspend.set(m.id, reason)
      flagged += 1
    }
  }
  if (flagged > 0) ctx.onChanged?.()
  return flagged
}

/** Called by UnifiedQueueService whenever a queue item changes state (e.g., startupReconcile or operator command). */
export function syncMandateFromQueueItem(ctx: MandateRuntimeContext, item: StoredQueueItem): void {
  const mandateId = item.ref.mandateId
  if (!mandateId) return
  const mandate = asMandate(ctx.mandateRepo.find(BOT_MANDATE_KIND, mandateId))
  if (!mandate || !belongsToMandate(item, mandate)) return

  const map: Partial<Record<StoredQueueItem['status'], MandateStatus>> = {
    queued: 'queued',
    paused: 'paused',
    revoking_paused: 'revoking_paused',
    manual_handoff: 'manual_handoff',
    terminated: 'terminated',
  }
  const mapped = map[item.status]
  if (!mapped || mandate.status === mapped) return
  // Do not overwrite terminal/post-freeze states (`frozen`/`auto_review`/`ready_accept`/`superseded`).
  if (['frozen', 'auto_review', 'ready_accept', 'superseded'].includes(mandate.status)) return
  if (!canTransitionMandate(mandate.status, mapped)) return

  transitionMandateStatus(mandate, mapped)
  mandate.version += 1
  mandate.updatedAt = new Date().toISOString()
  if (mapped === 'terminated' && item.pauseReason) {
    mandate.terminatedReason = item.pauseReason
  }
  ctx.mandateRepo.save(BOT_MANDATE_KIND, mandate.id, mandate as ModelRow)
  if (mapped === 'paused' || mapped === 'revoking_paused' || mapped === 'terminated') {
    ctx.deps.queuedNotes?.retainUnconsumed('mandate', mandate.id, `mandate_${mapped}`)
  }
  ctx.onChanged?.()
}

/**
 * Checkpoint #3 pre-resume check invoked before `paused -> queued` recovery (FR-05.3, FR-08.3 / AC-13, AC-15).
 * Enforces Fail-Closed capability probe, candidate directory existence, and external disk modification check.
 */
export async function verifyBeforeQueueResume(
  ctx: MandateRuntimeContext,
  queueItem: StoredQueueItem,
  options: { acknowledgeExternalModification?: boolean } = {},
): Promise<void> {
  const mandateId = queueItem.ref.mandateId
  if (!mandateId) return
  await assertCapabilitiesReady(ctx, '暂停恢复前')
  const { mandate, cycle } = getMandateRecord(ctx, mandateId)
  if (!belongsToMandate(queueItem, mandate) || !['paused', 'queued'].includes(mandate.status)) {
    throw new WorkbenchError('CONFLICT', '原队列、委托修订或授权状态不一致，禁止恢复。', 409)
  }
  assertMandateAuthority(ctx, mandate)
  if (cycle.rollbackLocked) {
    throw new WorkbenchError('CONFLICT', '上次验证源码副作用自动回滚失败，请人工清污并退出回归手工后再处理。', 409)
  }
  const { task, candidate } = ctx.delivery.getTaskRecord(mandate.deliveryId)
  await ctx.delivery.verifySpecUnchanged(task.id, mandate)
  if (!candidate || !existsSync(candidate.worktree)) {
    throw new WorkbenchError('CONFLICT', '候选工作区目录已丢失，阻断恢复并保留历史可查证据。', 409)
  }
  const expectedDigest = cycle.suspendedTreeDigest ?? cycle.lastKnownTreeDigest ?? mandate.startingTreeDigest
  if (expectedDigest) {
    const liveAudit = await inspectCandidateAudit(candidate, {
      includePatch: false,
      expectedArtifactPaths: mandate.verifiers.expectedArtifactPaths,
    })
    if (liveAudit.worktreeDigest !== expectedDigest) {
      if (options.acknowledgeExternalModification) {
        cycle.externalModificationDetected = false
        cycle.lastKnownTreeDigest = liveAudit.worktreeDigest
        if (cycle.suspendedTreeDigest) cycle.suspendedTreeDigest = liveAudit.worktreeDigest
        saveMandateAndCycle(ctx, mandate, cycle)
        return
      }
      cycle.externalModificationDetected = true
      saveMandateAndCycle(ctx, mandate, cycle)
      throw new WorkbenchError(
        'CONFLICT',
        '检测到暂停期间候选工作区与最近已记录快照不一致（可能发生外部修改或重启中断了在途写入），已阻断自动恢复；请核实差异后确认承接再恢复，或退出回归手工。',
        409,
      )
    }
  }
}

/**
 * Explicitly issue immutable `Mandate v1` and enqueue it into the unified crash-safe queue (FR-01 / AC-01, AC-13, AC-15).
 */
export async function issueMandate(
  ctx: MandateRuntimeContext,
  deliveryId: string,
  body: unknown,
  admission?: MandateAdmission,
): Promise<{ mandate: StoredMandate, cycle: StoredMandateCycle, queueItem: StoredQueueItem }> {
  const parsed = parseIssueMandateInput(body)
  if (parsed.upstreamFreezeSummaries?.length && !admission?.coordinatorId) {
    throw new WorkbenchError('FORBIDDEN', '上游快照须由原跨仓委托提供。', 403)
  }

  const readPaths = [...new Set(parsed.readPaths.map(normalizeRelativePath))].sort()
  const forbiddenDirs = [...new Set(parsed.forbiddenDirs.map(normalizeRelativePath))].sort()
  const writePaths = [...new Set(parsed.writePaths.map(normalizeRelativePath))].sort()
  const canonicalRequestPayload = {
    deliveryId,
    ...(admission?.automation && { automation: admission.automation }),
    ...(admission?.coordinatorId && { coordinatorId: admission.coordinatorId, snapshots: admission.upstreamSnapshots }),
    readPaths,
    forbiddenDirs,
    writePaths,
    requiredVerifierIds: [...parsed.requiredVerifierIds],
    optionalVerifierIds: [...parsed.optionalVerifierIds],
    budget: parsed.budget,
    acknowledgeExistingChanges: parsed.acknowledgeExistingChanges,
    autoReview: parsed.autoReview,
    triageSource: parsed.triageSource ?? null,
    ...(parsed.upstreamFreezeSummaries && { upstreamFreezeSummaries: parsed.upstreamFreezeSummaries }),
  }
  const expectedRequestDigest = sha256(JSON.stringify(canonicalRequestPayload))

  // Idempotent check via existing queue requestId with strict requestDigest validation (FR-05.1 / AC-08).
  const existingQueue = ctx.queue.findByRequestId(parsed.requestId)
  if (existingQueue) {
    if (existingQueue.requestDigest !== expectedRequestDigest) {
      throw new WorkbenchError('CONFLICT', '同一 requestId 对应的 Mandate 签发请求内容已变化，拒绝受理。', 409)
    }
    if (existingQueue.ref.mandateId) {
      const existing = getMandateRecord(ctx, existingQueue.ref.mandateId)
      return { mandate: existing.mandate, cycle: existing.cycle, queueItem: existingQueue }
    }
    throw new WorkbenchError('CONFLICT', '该 requestId 已被其他队列请求占用，拒绝复用。', 409)
  }

  // Checkpoint #1: Fail-Closed capability check before issuance (FR-08.3 / AC-15).
  await assertCapabilitiesReady(ctx, '签发前')

  const { task, scope, candidate } = ctx.delivery.getTaskRecord(deliveryId)
  if (scope.draft.purpose === 'verify' || scope.draft.purpose === 'analyze') {
    throw new WorkbenchError('FORBIDDEN', '此任务仅供核对，请先在原任务确认修复范围。', 403)
  }
  if (writePaths.some(p => p === '*' || p === '**')) {
    throw new WorkbenchError('INVALID_INPUT', '自动修复需要具体文件或目录，不支持通配符。')
  }
  if (task.status === 'stopPending' || task.status === 'passed' || task.status === 'returned' || task.status === 'canceled' || task.status === 'canceling') {
    throw new WorkbenchError('CONFLICT', `当前交付状态（${task.status}）已终结或撤回中，禁止签发新 Mandate。`, 409)
  }
  if (ctx.delivery.hasActiveManualRound(task.id)) {
    throw new WorkbenchError('CONFLICT', '当前候选工作区存在未终结的逐轮编辑或待核对轮次，禁止签发 Mandate。', 409)
  }
  if (hasOccupyingMandate(ctx, task.id)) {
    throw new WorkbenchError('CONFLICT', '当前候选工作区已存在占用中的 Mandate，请先退出自驱或完成撤权。', 409)
  }
  if (!candidate || !existsSync(candidate.worktree)) {
    throw new WorkbenchError('CONFLICT', '请先创建隔离候选工作区，再签发 Mandate。', 409)
  }

  // Validate non-empty write whitelist & readable/forbidden dirs (FR-01.3 / AC-01).
  if (writePaths.length === 0) {
    throw new WorkbenchError('INVALID_INPUT', '签发 Mandate 必须指定非空的候选写入路径白名单。')
  }
  for (const wp of writePaths) {
    if (pathHitsForbidden(wp, forbiddenDirs)) {
      throw new WorkbenchError('INVALID_INPUT', `写入白名单路径与禁止目录冲突：${wp}`)
    }
    if (readPaths.length > 0 && !pathCoveredBy(wp, readPaths)) {
      throw new WorkbenchError('INVALID_INPUT', `写入白名单路径必须位于允许读取范围内：${wp}`)
    }
  }

  // Verify the original scope, checkout, selected model, host and isolation policy.
  await ctx.delivery.verifySpecUnchanged(task.id)
  if (parsed.triageSource) {
    const specRow = ctx.workbench.spec(task.source.specId)
    const specProj = ctx.workbench.project(String(specRow.projectId))
    const liveSpecDigest = ctx.workbench.captureVersion(specRow, getRoot(specProj)).digest
    if (ctx.deps.triageFreshnessChecker) {
      ctx.deps.triageFreshnessChecker(task.id, parsed.triageSource, liveSpecDigest)
    } else {
      const idsToCheck = parsed.triageSource.sourceItemIds?.length
        ? [...new Set([parsed.triageSource.triageItemId, ...parsed.triageSource.sourceItemIds])]
        : [parsed.triageSource.triageItemId]
      for (const itemId of idsToCheck) {
        const triageRec = ctx.findTriageItem(itemId)
        if (!triageRec || triageRec.lifecycle !== 'active' || triageRec.verdict !== 'in_spec') {
          throw new WorkbenchError('CONFLICT', '来源分诊项已过期或不满足「原 Spec 范围内」条件，禁止盲签。', 409)
        }
        if (triageRec.headSha !== parsed.triageSource.headSha) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '绑定 MR 头提交已漂移，请重新拉取分诊后再签发。', 409)
        }
        if (itemId === parsed.triageSource.triageItemId && triageRec.contentDigest !== parsed.triageSource.contentDigest) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '绑定 MR 评审评论内容已漂移，请重新拉取分诊后再签发。', 409)
        }
      }
    }
  }
  await verifyPinnedCheckout(scope.implement.checkout)
  const implementInspected = ctx.delivery.inspectAssistantConfig(
    scope.implement.assistantId,
    scope.implement.projectId,
    writePaths,
    true,
  )
  const parseOpts = ctx.deps.cognition?.parseBotAssistantOptions ?? defaultParseAssistantOptions
  const implementOpts = parseOpts(ctx.findAssistantOptions(scope.implement.assistantId))
  const host = implementInspected.runtimeHost
  if (admission && (scope.implement.effectiveConfigDigest !== implementInspected.effectiveConfigDigest ||
      scope.implement.runtimeHost !== host)) {
    throw new WorkbenchError('CONFLICT', '原交付执行人、宿主或模型配置已变化，须回到原交付核对。', 409)
  }
  const mode = getDefaultAgentRuntimeRegistry().requirePort(host).automatedSandboxMode
  const lockedSandboxMode = admission
    ? (implementOpts.defaultSandbox || mode === 'required' ? 'required' : 'off')
    : parsed.sandboxMode ?? (implementOpts.defaultSandbox ? 'required' : 'off')
  const runtime = ctx.requireRuntimeProbeOnIssue || admission
    ? await inspectMandateHost(ctx.store.directory, host, scope.implement.model, lockedSandboxMode) : undefined

  const lockedVerifiers = resolveLockedVerifiers(
    ctx,
    scope.implement.projectId,
    parsed.requiredVerifierIds,
    parsed.optionalVerifierIds,
  )
  const autoReview = lockAutoReviewConfig(ctx, scope, parsed.autoReview)

  // Audit pre-existing candidate changes (FR-01.2).
  const startAudit = await inspectCandidateAudit(candidate, {
    includePatch: false,
    expectedArtifactPaths: lockedVerifiers.expectedArtifactPaths,
  })
  if (startAudit.stagedFiles.length > 0 || startAudit.protectedFiles.length > 0) {
    throw new WorkbenchError('CONFLICT', '候选工作区存在暂存区或受保护路径异常，请清理后再签发 Mandate。', 409)
  }
  const startingPaths = startAudit.diff.files.map(f => f.path).sort()
  if (startingPaths.length > 0 && !parsed.acknowledgeExistingChanges) {
    throw new WorkbenchError(
      'CONFLICT',
      `候选工作区存在前序未冻结改动（${startingPaths.slice(0, 6).join(', ')}），请先冻结或明确确认承接为起点。`,
      409,
    )
  }

  const priorMandates = listMandatesForDelivery(ctx, task.id)
  const nextRevNo = (priorMandates[priorMandates.length - 1]?.revisionNo ?? 0) + 1
  const mandateId = newId()
  const now = new Date().toISOString()
  const candidateRootDir = candidateProjectDirectory(candidate)
  const lockedSkills = await captureLockedSkills(ctx, scope.implement.assistantId, scope.implement.projectId,
    candidateRootDir, readPaths, forbiddenDirs)
  const initialRepoFacts = ctx.deps.cognition?.loadRepoProjectFacts
    ? ctx.deps.cognition.loadRepoProjectFacts(candidateRootDir)
    : { files: [], securityState: 'clean' as const }

  const mandate: StoredMandate = {
    id: mandateId,
    automation: admission?.automation,
    coordinatorId: admission?.coordinatorId,
    upstreamSnapshots: admission?.upstreamSnapshots,
    deliveryId: task.id,
    revisionNo: nextRevNo,
    parentMandateId: null,
    version: 1,
    status: 'queued',
    queueItemId: null,
    specId: task.source.specId,
    specVersion: task.source.version,
    candidateKey: scope.candidateKey,
    ...(task.teamBinding?.bindingId && { teamBindingId: task.teamBinding.bindingId }),
    specDigest: typeof task.source.artifactDigest === 'string' ? task.source.artifactDigest : '',
    selectedItemIds: scope.items.map(i => i.id),
    mandatoryItemIds: scope.items.filter(i => i.mandatory).map(i => i.id),
    implement: {
      projectId: scope.implement.projectId,
      assistantId: scope.implement.assistantId,
      assistantName: scope.implement.assistantName,
      runtimeHost: implementInspected.runtimeHost,
      model: scope.implement.model,
      ...runtime,
      thinkingLevel: scope.implement.thinkingLevel,
      instruction: scope.implement.instruction,
      effectiveConfigDigest: implementInspected.effectiveConfigDigest,
      checkout: scope.implement.checkout,
      readPaths,
      forbiddenDirs,
      writePaths,
    },
    verifiers: lockedVerifiers,
    budget: parsed.budget,
    autoReview,
    startingTreeDigest: startAudit.worktreeDigest,
    startingPaths,
    triageSource: parsed.triageSource ?? null,
    contextMode: 'continue',
    lockedSkills,
    ...(parsed.upstreamFreezeSummaries?.length ? { upstreamFreezeSummaries: parsed.upstreamFreezeSummaries } : {}),
    repoFactsSecurityState: initialRepoFacts.securityState,
    sandboxMode: lockedSandboxMode,
    issuedBy: currentOperator(),
    issuedAt: now,
    frozenId: null,
    autoReviewStatus: autoReview.enabled ? 'not_requested' : 'not_requested',
    autoReviewDetail: null,
    autoReviewReport: null,
    supersededById: null,
    terminatedReason: null,
    updatedAt: now,
  }

  const cycle: StoredMandateCycle = {
    mandateId,
    deliveryId: task.id,
    roundsUsed: 0,
    activeElapsedMs: 0,
    tokensReported: null,
    lastFailureSignature: null,
    consecutiveSameErrorCount: 0,
    suspendedCategory: null,
    suspendedMessage: null,
    suspendedTreeDigest: null,
    lastKnownTreeDigest: startAudit.worktreeDigest,
    externalModificationDetected: false,
    rollbackLocked: false,
    questionCount: 0,
    failureCountsByVerifier: {},
    pendingQuestion: null,
    credentials: [],
    subTurns: [],
    escalations: [],
    sessionId: null,
    updatedAt: now,
  }

  for (const artifactPath of mandate.verifiers.expectedArtifactPaths) {
    if (writePaths.some(wp => wp === artifactPath || wp.startsWith(`${artifactPath}/`) || artifactPath.startsWith(`${wp}/`))) {
      throw new WorkbenchError('INVALID_INPUT', `预期验证产物路径不得与业务写入白名单重叠：${artifactPath}`)
    }
  }

  const preparedQueue = await ctx.queue.prepareEnqueue({
    requestId: parsed.requestId,
    requestPayload: canonicalRequestPayload,
    requestDigest: expectedRequestDigest,
    kind: 'botMandate',
    writesProject: true,
    projectId: scope.implement.projectId,
    projectRootPath: scope.implement.checkout.rootPath,
    title: `Mandate v${nextRevNo} · ${task.source.title}`,
    ref: { deliveryId: task.id, mandateId, mandateRevision: nextRevNo, specId: task.source.specId },
    autoPump: false,
  })
  if (preparedQueue.deduplicated) {
    if (preparedQueue.item.ref.mandateId) {
      const existing = getMandateRecord(ctx, preparedQueue.item.ref.mandateId)
      return { mandate: existing.mandate, cycle: existing.cycle, queueItem: preparedQueue.item }
    }
    throw new WorkbenchError('CONFLICT', '该 requestId 已被其他队列请求占用，拒绝复用。', 409)
  }

  await ctx.delivery.verifySpecUnchanged(task.id, mandate)
  if (ctx.delivery.getTaskRecord(task.id).task.version !== task.version) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '排队前原交付任务已变化，请重新核对。', 409)
  }
  // Re-check occupancy synchronously right before committing to prevent async TOCTOU double-issuance (FR-07.3).
  if (ctx.delivery.hasActiveManualRound(task.id) || hasOccupyingMandate(ctx, task.id)) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '当前候选工作区并发状态已变化，请刷新后重试。', 409)
  }
  const latestTask = ctx.delivery.getTaskRecord(deliveryId).task
  if (latestTask.status === 'stopPending' || latestTask.status === 'passed' || latestTask.status === 'returned' || latestTask.status === 'canceled' || latestTask.status === 'canceling') {
    throw new WorkbenchError('CONFLICT', `当前交付状态（${latestTask.status}）已终结或撤回中，禁止签发新 Mandate。`, 409)
  }

  admission?.assertActive()
  assertMandateAuthority(ctx, mandate)
  mandate.queueItemId = preparedQueue.item.id
  ctx.store.commitEffects({
    records: [
      { kind: BOT_MANDATE_KIND, id: mandate.id, payload: mandate },
      { kind: BOT_MANDATE_CYCLE_KIND, id: cycle.mandateId, payload: cycle },
      ...preparedQueue.records,
    ],
    guards: [
      { kind: BOT_MANDATE_KIND, id: mandate.id, mustNotExist: true },
      ...preparedQueue.guards,
    ],
  })

  preparedQueue.onCommitted()
  ctx.onChanged?.()
  void ctx.queue.pump()
  return { mandate, cycle, queueItem: preparedQueue.item }
}

/**
 * Emergency stop & revoke a queued or running Mandate (FR-08.1 / AC-14).
 * Keeps write occupancy locked in `revoking` until all associated processes are confirmed closed.
 */
export async function revokeMandate(
  ctx: MandateRuntimeContext,
  mandateId: string,
  body: unknown,
): Promise<StoredMandate> {
  const input = parseRevokeMandateInput(body)
  const { mandate, cycle, queueItem } = getMandateRecord(ctx, mandateId)
  if (mandate.version !== input.version) {
    throw new WorkbenchError('CONCURRENT_CHANGE', 'Mandate 状态已被更新，请刷新后重试。', 409)
  }

  if (mandate.status === 'queued') {
    transitionMandateStatus(mandate, 'terminated')
    mandate.terminatedReason = '操作者撤回待启动 Mandate。'
    saveMandateAndCycle(ctx, mandate, cycle)
    if (queueItem && !isTerminalQueueStatus(queueItem.status)) {
      ctx.queue.transitionInternal(queueItem.id, 'terminated', {
        pauseReason: mandate.terminatedReason,
      })
    }
    return mandate
  }

  if (mandate.status === 'running') {
    transitionMandateStatus(mandate, 'revoking')
    mandate.terminatedReason = '操作者触发紧急停止并撤销 Mandate，等待在途进程封闭。'
    saveMandateAndCycle(ctx, mandate, cycle)
    if (queueItem) {
      ctx.queue.transitionInternal(queueItem.id, 'revoking', {
        closureVerified: false,
        pauseReason: mandate.terminatedReason,
      })
    }
    const controller = ctx.activeControllers.get(mandate.id)
    controller?.abort()
    ctx.deps.queuedNotes?.retainUnconsumed('mandate', mandate.id, 'mandate_revoking')
    return getMandateRecord(ctx, mandate.id).mandate
  }

  if (mandate.status === 'auto_review') {
    const controller = ctx.activeControllers.get(mandate.id)
    if (controller) {
      controller.abort()
      return getMandateRecord(ctx, mandate.id).mandate
    }
    mandate.autoReviewStatus = 'stopped'
    mandate.autoReviewDetail = '操作者手动停止自动只读核对，已保留冻结实现候选，可手工重派只读核对。'
    transitionMandateStatus(mandate, 'ready_accept')
    saveMandateAndCycle(ctx, mandate, cycle)
    return mandate
  }

  throw new WorkbenchError('CONFLICT', `当前 Mandate 状态（${mandate.status}）不支持撤权操作。`, 409)
}

/** Reconcile any Mandate left in `auto_review` across a service restart, preserving frozen candidate (FR-04.4). */
export function startupReconcileMandates(ctx: MandateRuntimeContext): void {
  const all = ctx.mandateRepo
    .list(BOT_MANDATE_KIND)
    .map(asMandate)
    .filter((m): m is StoredMandate => m !== null)
  for (const mandate of all) {
    if (mandate.status === 'auto_review') {
      const cycle = asCycle(ctx.deliveryRepo.find(BOT_MANDATE_CYCLE_KIND, mandate.id))
      mandate.autoReviewStatus = 'stopped'
      mandate.autoReviewDetail = '服务重启中断了自动只读核对，已保留冻结实现候选，可按原基线手工重派只读核对。'
      transitionMandateStatus(mandate, 'ready_accept')
      if (cycle) {
        saveMandateAndCycle(ctx, mandate, cycle)
      } else {
        mandate.version += 1
        mandate.updatedAt = new Date().toISOString()
        ctx.mandateRepo.save(BOT_MANDATE_KIND, mandate.id, mandate as ModelRow)
      }
    }
  }
}
