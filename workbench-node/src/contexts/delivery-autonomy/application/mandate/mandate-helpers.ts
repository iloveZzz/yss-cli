import { existsSync } from 'node:fs'
import { inspectMandateHost, serviceDigest } from './mandate-runtime-identity.js'
import {
  inspectCandidateAudit,
  verifyPinnedCheckout,
  type DeliveryCandidate,
  type ScopedVerifierService,
  type StoredVerifierCredential,
  type StoredVerifierSpec,
  type VerifierCapabilityResult,
} from '../../../execution-sandbox/index.js'
import type { Workbench } from '../../../spec-governance/index.js'
import { DOMAIN_EVENT_TYPES } from '../../../../kernel/ports/cross-context-ports.js'
import type { UnitOfWork } from '../../../../kernel/storage/unit-of-work.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../../store.js'
import { assertMandateTransition } from '../../domain/mandate-state-machine.js'
import type {
  DeliveryRepository,
  MandateRepository,
} from '../../infrastructure/delivery-autonomy-repositories.js'
import type { StoredQueueItem, UnifiedQueueService } from '../../infrastructure/unified-queue.js'
import {
  asCycle,
  asMandate,
  BOT_MANDATE_CYCLE_KIND,
  BOT_MANDATE_KIND,
  failureSignatureFor,
  OCCUPYING_MANDATE_STATUSES,
  pathCoveredBy,
  pathHitsForbidden,
  type BotMandateServiceOptions,
  type MandateAutoReviewExecutor,
  type MandateLockedSkill,
  type MandateReadOnlyToolTrace,
  type MandateStatus,
  type MandateSubTurnExecutor,
  type MandateSuspendCategory,
  type StoredMandate,
  type StoredMandateCycle,
} from '../bot-mandate-types.js'
import type { BotDeliveryService } from '../delivery/bot-delivery-service.js'
import {
  defaultParseAssistantOptions,
  type DeliveryAssistantOptions,
  type DeliveryEpisodicLogPort,
  type DeliveryMemoryFactsPort,
  type DeliveryRepoFactsBundle,
  type DeliveryScopedReadOnlyToolHandlers,
  type DeliverySkillDescriptor,
} from '../delivery/delivery-helpers.js'

export interface MandateTeamBridgePort {
  checkTeamConsistency: (
    task: ReturnType<BotDeliveryService['getTaskRecord']>['task'],
    options?: { allowCachedWhenOffline?: boolean, persistDrift?: boolean },
  ) => Promise<{ ok: boolean, canRebind: boolean, specDigestChanged: boolean, reason?: string }>
  exitTeamToReadOnly: (deliveryId: string) => unknown
}

export interface MandateQueuedNotesPort {
  retainUnconsumed: (scopeKind: 'mandate', scopeId: string, reason: string) => unknown
  consumeForMandateSubTurn: (
    mandateId: string,
    roundNo: number,
  ) => {
    consumed: ReadonlyArray<{ id: string, author: string, content: string, createdAt: string }>
    promptSection: string | null
  }
}

export interface MandateTriageItemRecord {
  readonly id: string
  readonly lifecycle?: string
  readonly verdict?: string
  readonly headSha?: string
  readonly contentDigest?: string
  readonly sourceKind?: string
  readonly summary?: string
  readonly untrustedPayload?: {
    readonly author?: string | null
    readonly filePath?: string | null
    readonly line?: number | null
    readonly url?: string | null
    readonly rawExcerpt?: string | null
  }
}

export interface MandateCognitionPorts {
  readonly loadRepoProjectFacts?: (rootPath: string) => DeliveryRepoFactsBundle
  readonly formatRepoFactsForPrompt?: (
    bundle: DeliveryRepoFactsBundle | null | undefined,
    allowReadOriginal?: (relPath: string) => boolean,
  ) => string | null
  readonly isRepoFactExplicitlyAuthorized?: (relPath: string, explicitWritePaths: readonly string[]) => boolean
  readonly parseBotAssistantOptions?: (raw: ModelRow | null) => DeliveryAssistantOptions
  readonly discoverDeliverySkills?: (
    workbench: Workbench,
    assistantId: string,
    projectId: string,
    root: string,
    options: DeliveryAssistantOptions,
    projectPathAllowed?: (relPath: string) => boolean,
  ) => Promise<DeliverySkillDescriptor[]>
  readonly freezeSkill?: (row: DeliverySkillDescriptor,root:string)=>Promise<{content:string,referenceContents:Record<string,string>,referenceDigests?:Record<string,string>}>
  readonly createScopedReadOnlyTools?: (config: {
    sessionKey: string
    workbench: Workbench
    store: WorkbenchStore
    searchService: unknown
    scope: { kind: 'mandate' | 'auto_review', projectId: string }
    skillCheckoutRoot?: string
    skillPathAllowed?: (relPath: string) => boolean
    forbiddenDirs?: readonly string[]
    enabledSkills: readonly DeliverySkillDescriptor[]
    onTrace?: (evt: Omit<MandateReadOnlyToolTrace, 'at'>) => void
  }) => DeliveryScopedReadOnlyToolHandlers
}

export interface MandateAdmission {
  automation?: StoredMandate['automation']
  coordinatorId?: string
  upstreamSnapshots?: StoredMandate['upstreamSnapshots']
  assertActive(): void
}

export function assertMandateAuthority(ctx: MandateRuntimeContext, mandate: StoredMandate, round?: number) {
  if (!mandate.automation && !mandate.coordinatorId) return
  const { runtimeHost, model, serviceDigest: expected } = mandate.implement
  if (!runtimeHost || !expected || !mandate.implement.runtimeIdentity ||
      serviceDigest(ctx.store.directory, runtimeHost, model) !== expected) {
    throw new WorkbenchError('CONFLICT', '原执行宿主、模型或服务配置已变化，请重新核对授权。', 409)
  }
  if (!ctx.deps.assertAuthority) throw new WorkbenchError('FORBIDDEN', '授权核对服务未就绪。', 403)
  ctx.deps.assertAuthority(mandate, round)
}

export interface BotMandateServiceDeps extends BotMandateServiceOptions {
  readonly readUpstream?: (mandate: StoredMandate) => import('../../../execution-sandbox/index.js').VerificationInputs | undefined
  readonly assertAuthority?: (mandate: StoredMandate, round?: number) => void
  readonly unitOfWork?: UnitOfWork
  readonly mandateRepo?: MandateRepository
  readonly deliveryRepo?: DeliveryRepository
  readonly findAssistantOptions?: (assistantId: string) => ModelRow | null
  readonly findTriageItem?: (itemId: string) => ModelRow | null
  readonly teamBridge?: MandateTeamBridgePort
  readonly recheckCoordinator?: (mandate: StoredMandate) => Promise<void>
  readonly triageFreshnessChecker?: (
    deliveryId: string,
    source: { triageItemId: string, sourceItemIds?: string[], mrId: string, headSha: string, contentDigest: string },
    currentSpecDigest: string,
  ) => void
  readonly queuedNotes?: MandateQueuedNotesPort
  readonly memoryFacts?: DeliveryMemoryFactsPort
  readonly episodicLog?: DeliveryEpisodicLogPort
  readonly botSearch?: unknown
  readonly cognition?: MandateCognitionPorts
}

export interface MandateRuntimeContext {
  readonly workbench: Workbench
  readonly store: WorkbenchStore
  readonly delivery: BotDeliveryService
  readonly verifiers: ScopedVerifierService
  readonly queue: UnifiedQueueService
  readonly mandateRepo: MandateRepository
  readonly deliveryRepo: DeliveryRepository
  readonly unitOfWork?: UnitOfWork
  readonly onChanged?: () => void
  readonly deps: BotMandateServiceDeps
  readonly activeControllers: Map<string, AbortController>
  readonly activeDispatches: Map<string, Promise<void>>
  readonly pendingCategoryBSuspend: Map<string, string>
  readonly capabilityProbe: (force?: boolean) => Promise<VerifierCapabilityResult>
  readonly subTurnExecutor: MandateSubTurnExecutor
  readonly autoReviewExecutor: MandateAutoReviewExecutor
  readonly requireRuntimeProbeOnIssue: boolean
  readonly findAssistantOptions: (assistantId: string) => ModelRow | null
  readonly findTriageItem: (itemId: string) => ModelRow | null
}

export function transitionMandateStatus(mandate: StoredMandate, to: MandateStatus): void {
  assertMandateTransition(mandate.status, to)
  mandate.status = to
}

export function listMandatesForDelivery(ctx: MandateRuntimeContext, deliveryId: string): StoredMandate[] {
  const did = opaqueId.parse(deliveryId)
  return ctx.mandateRepo
    .listByIndex(BOT_MANDATE_KIND, '$.deliveryId', did)
    .map(asMandate)
    .filter((m): m is StoredMandate => m !== null && m.deliveryId === did)
    .sort((a, b) => a.revisionNo - b.revisionNo)
}

export function hasOccupyingMandate(ctx: MandateRuntimeContext, deliveryId: string): boolean {
  return listMandatesForDelivery(ctx, deliveryId).some(m => OCCUPYING_MANDATE_STATUSES.has(m.status))
}

export function getMandateRecord(
  ctx: MandateRuntimeContext,
  mandateId: string,
): { mandate: StoredMandate, cycle: StoredMandateCycle, queueItem: StoredQueueItem | null } {
  const mid = opaqueId.parse(mandateId)
  const mandate = asMandate(ctx.mandateRepo.find(BOT_MANDATE_KIND, mid))
  if (!mandate) throw new WorkbenchError('NOT_FOUND', '找不到指定的 Mandate 授权单。', 404)
  const cycle = asCycle(ctx.deliveryRepo.find(BOT_MANDATE_CYCLE_KIND, mid))
  if (!cycle) throw new WorkbenchError('RECOVERY_REQUIRED', 'Mandate 自驱周期记录缺失。', 409)
  const queueItem = mandate.queueItemId
    ? (() => {
        try {
          return ctx.queue.getItem(mandate.queueItemId)
        } catch {
          return null
        }
      })()
    : null
  return { mandate, cycle, queueItem }
}

export function belongsToMandate(item: StoredQueueItem, mandate: StoredMandate): boolean {
  return item.kind === 'botMandate' && item.id === mandate.queueItemId &&
    item.ref.mandateId === mandate.id && item.ref.mandateRevision === mandate.revisionNo &&
    item.ref.deliveryId === mandate.deliveryId && item.ref.specId === mandate.specId &&
    item.projectId === mandate.implement.projectId
}

export function saveMandateAndCycle(
  ctx: MandateRuntimeContext,
  mandate: StoredMandate,
  cycle: StoredMandateCycle,
  options: { forbiddenStatuses?: readonly MandateStatus[], skipGuards?: boolean, settledOid?: string | null } = {},
): void {
  const prevVersion = mandate.version
  const now = new Date().toISOString()
  mandate.version += 1
  mandate.updatedAt = now
  cycle.updatedAt = now
  const effects = {
    records: [
      { kind: BOT_MANDATE_KIND, id: mandate.id, payload: mandate },
      { kind: BOT_MANDATE_CYCLE_KIND, id: cycle.mandateId, payload: cycle },
    ],
    guards: options.skipGuards
      ? undefined
      : [
          {
            kind: BOT_MANDATE_KIND,
            id: mandate.id,
            expectedVersion: prevVersion,
            ...(options.forbiddenStatuses ? { forbiddenStatuses: options.forbiddenStatuses } : {}),
          },
        ],
  }
  const events = options.settledOid !== undefined
    ? [{
        type: DOMAIN_EVENT_TYPES.MANDATE_SETTLED,
        aggregateId: mandate.id,
        projectId: mandate.implement.projectId,
        payload: { mandate, cycle, frozenOid: options.settledOid },
      }]
    : []
  if (ctx.unitOfWork && events.length > 0) ctx.unitOfWork.commitEffects(effects, events)
  else ctx.store.commitEffects(effects)
  ctx.onChanged?.()
}

export function persistCycleSnapshotOnly(
  ctx: MandateRuntimeContext,
  mandateId: string,
  cycle: StoredMandateCycle,
): void {
  const liveMandate = asMandate(ctx.mandateRepo.find(BOT_MANDATE_KIND, mandateId))
  if (!liveMandate || liveMandate.status !== 'running') return
  cycle.updatedAt = new Date().toISOString()
  try {
    ctx.store.commitEffects({
      records: [{ kind: BOT_MANDATE_CYCLE_KIND, id: cycle.mandateId, payload: cycle }],
      guards: [
        {
          kind: BOT_MANDATE_KIND,
          id: mandateId,
          forbiddenStatuses: ['revoking', 'revoking_paused', 'paused', 'terminated', 'superseded'],
        },
      ],
    })
    ctx.onChanged?.()
  } catch {
    // Ignore concurrent transition while persisting intermediate tree snapshot.
  }
}

/** Fail-Closed capability check across all 4 mandatory checkpoints (FR-08.3 / AC-15). */
export async function assertCapabilitiesReady(ctx: MandateRuntimeContext, checkpoint: string): Promise<void> {
  const cap = await ctx.capabilityProbe(true)
  if (!cap.ready) {
    throw new WorkbenchError(
      'NOT_READY',
      `[${checkpoint}] 宿主隔离能力校验未通过（Fail-Closed）：${cap.reason || cap.missingCapabilities.join(', ')}`,
      503,
    )
  }
}

export async function captureLockedSkills(
  ctx: MandateRuntimeContext,
  assistantId: string,
  projectId: string,
  rootDir: string,
  readPaths: readonly string[],
  forbiddenDirs: readonly string[],
): Promise<MandateLockedSkill[]> {
  const cognition = ctx.deps.cognition
  if (!cognition?.discoverDeliverySkills) return []
  const parseOpts = cognition.parseBotAssistantOptions ?? defaultParseAssistantOptions
  const rawOpts = parseOpts(ctx.findAssistantOptions(assistantId))
  const effective = await cognition.discoverDeliverySkills(
    ctx.workbench,
    assistantId,
    projectId,
    rootDir,
    rawOpts,
    path => pathCoveredBy(path, readPaths) && !pathHitsForbidden(path, forbiddenDirs),
  )
  return Promise.all(effective.map(async s => ({
    id: s.id,
    name: s.name,
    description: s.description,
    source: s.source,
    projectId: s.projectId,
    relPath: s.relPath,
    fingerprint: s.fingerprint,
    ...(cognition.freezeSkill ? await cognition.freezeSkill(s,rootDir) : {content:s.content}),
  })))
}

export function resolveLockedVerifiers(
  ctx: MandateRuntimeContext,
  projectId: string,
  requiredIds: readonly string[],
  optionalIds: readonly string[],
): { required: StoredVerifierSpec[], optional: StoredVerifierSpec[], expectedArtifactPaths: string[] } {
  if (requiredIds.length === 0) {
    throw new WorkbenchError(
      'INVALID_INPUT',
      '签发有界自驱 Mandate 必须至少勾选 1 项必跑预登记受控验证项，否则请沿用默认逐轮授权模式。',
    )
  }
  const projVerifiers = ctx.verifiers.listProjectVerifiers(projectId)
  const byId = new Map(projVerifiers.items.map(v => [v.id, v]))
  const required: StoredVerifierSpec[] = []
  const optional: StoredVerifierSpec[] = []
  const seen = new Set<string>()
  const artifactPaths = new Set<string>()

  for (const id of requiredIds) {
    if (seen.has(id)) continue
    const spec = byId.get(id)
    if (!spec || !spec.enabled) {
      throw new WorkbenchError('CONFLICT', `必跑受控验证项不存在或已停用：${id}`, 409)
    }
    seen.add(id)
    required.push(spec)
    for (const p of spec.expectedArtifactPaths) artifactPaths.add(p)
  }
  for (const id of optionalIds) {
    if (seen.has(id)) continue
    const spec = byId.get(id)
    if (!spec || !spec.enabled) {
      throw new WorkbenchError('CONFLICT', `可选受控验证项不存在或已停用：${id}`, 409)
    }
    seen.add(id)
    optional.push(spec)
    for (const p of spec.expectedArtifactPaths) artifactPaths.add(p)
  }
  return { required, optional, expectedArtifactPaths: [...artifactPaths].sort() }
}

export function verifyLockedVerifiersUnchanged(
  ctx: MandateRuntimeContext,
  mandate: StoredMandate,
): string | null {
  const current = ctx.verifiers.listProjectVerifiers(mandate.implement.projectId)
  const byId = new Map(current.items.map(v => [v.id, v]))
  for (const locked of [...mandate.verifiers.required, ...mandate.verifiers.optional]) {
    const live = byId.get(locked.id)
    if (!live || !live.enabled) {
      return `已锁定的受控验证项「${locked.id}」已被移除或停用。`
    }
    if (live.configDigest !== locked.configDigest) {
      return `已锁定的受控验证项「${locked.id}」配置已变更，禁止静默套用新命令。`
    }
  }
  return null
}

export async function detectRuntimeDrift(
  ctx: MandateRuntimeContext,
  mandate: StoredMandate,
  candidate: DeliveryCandidate | null,
): Promise<string | null> {
  if (!candidate || !existsSync(candidate.worktree)) return '候选工作区目录不存在。'
  const project = ctx.workbench.project(mandate.implement.projectId)
  if (project.active === false) return `登记工程 ${String(project.name ?? mandate.implement.projectId)} 已停用。`
  try {
    await verifyPinnedCheckout(mandate.implement.checkout)
  } catch (error) {
    return error instanceof Error ? error.message : '登记工程检出基线已漂移。'
  }
  try {
    const inspected = ctx.delivery.inspectAssistantConfig(
      mandate.implement.assistantId,
      mandate.implement.projectId,
      mandate.implement.writePaths,
      true,
    )
    if (mandate.implement.runtimeIdentity) {
      const live = await inspectMandateHost(ctx.store.directory, inspected.runtimeHost, mandate.implement.model, mandate.sandboxMode)
      if (live.runtimeIdentity !== mandate.implement.runtimeIdentity || live.serviceDigest !== mandate.implement.serviceDigest) {
        return '宿主身份、模型或服务配置已变化。'
      }
    }
    if (inspected.effectiveConfigDigest !== mandate.implement.effectiveConfigDigest) {
      return `实现 Bot（${mandate.implement.assistantName}）生效配置、权限上限或目录范围已变化。`
    }
  } catch (error) {
    return error instanceof Error ? error.message : '实现 Bot 不可用或权限已收窄。'
  }
  return verifyLockedVerifiersUnchanged(ctx, mandate)
}

export function markLatestEscalationResolved(cycle: StoredMandateCycle, resolution: string, now: string): void {
  const last = cycle.escalations[cycle.escalations.length - 1]
  if (last && !last.resolvedAt) {
    last.resolvedAt = now
    last.resolution = resolution
  }
}

export async function suspendMandate(
  ctx: MandateRuntimeContext,
  mandate: StoredMandate,
  cycle: StoredMandateCycle,
  candidate: DeliveryCandidate | null,
  queueItemId: string,
  category: MandateSuspendCategory,
  message: string,
  minimalRequest: string | null = null,
): Promise<void> {
  let snapshotDigest: string | null = null
  if (candidate && existsSync(candidate.worktree)) {
    try {
      const audit = await inspectCandidateAudit(candidate, {
        includePatch: false,
        expectedArtifactPaths: mandate.verifiers.expectedArtifactPaths,
      })
      snapshotDigest = audit.worktreeDigest
    } catch {
      snapshotDigest = null
    }
  }
  const persisted = asMandate(ctx.mandateRepo.find(BOT_MANDATE_KIND, mandate.id))
  if (
    !persisted ||
    ['revoking', 'revoking_paused', 'paused', 'terminated', 'superseded'].includes(persisted.status)
  ) {
    return
  }
  const now = new Date().toISOString()
  transitionMandateStatus(mandate, 'suspended')
  cycle.suspendedCategory = category
  cycle.suspendedMessage = message
  cycle.suspendedTreeDigest = snapshotDigest
  if (snapshotDigest) cycle.lastKnownTreeDigest = snapshotDigest
  cycle.escalations.push({
    id: newId(),
    category,
    message,
    minimalRequest,
    createdAt: now,
    resolvedAt: null,
    resolution: null,
  })
  try {
    saveMandateAndCycle(ctx, mandate, cycle, {
      forbiddenStatuses: ['revoking', 'revoking_paused', 'paused', 'terminated', 'superseded'],
      settledOid: null,
    })
  } catch (error) {
    if (error instanceof WorkbenchError && (error.code === 'CONCURRENT_CHANGE' || error.code === 'CONFLICT')) {
      return
    }
    throw error
  }
  try {
    ctx.queue.transitionInternal(queueItemId, 'suspended', {
      pauseReason: message,
    })
  } catch {
    // Queue item may have already transitioned concurrently (e.g., revoking/paused).
  }
  ctx.deps.queuedNotes?.retainUnconsumed('mandate', mandate.id, `mandate_suspended:${category}`)
  ctx.deps.episodicLog?.record({
    scopeKind: 'mandate',
    projectId: mandate.implement.projectId,
    deliveryId: mandate.deliveryId,
    mandateId: mandate.id,
    specId: mandate.specId,
    title: `Mandate v${mandate.revisionNo} 挂起（${category}）`,
    summary: message.slice(0, 240),
    filesChangedCount: 0,
    outcome: 'suspended',
  })
}

export function recordCredentialOnCycle(cycle: StoredMandateCycle, cred: StoredVerifierCredential): void {
  cycle.credentials.push({
    id: cred.id,
    verifierId: cred.verifierId,
    status: cred.status,
    filterTarget: cred.filterTarget ?? null,
    worktreeDigestAfter: cred.worktreeDigestAfter,
    durationMs: cred.durationMs,
    createdAt: cred.finishedAt,
  })
}

export function evaluateVerifierOutcome(
  mandate: StoredMandate,
  cycle: StoredMandateCycle,
  cred: StoredVerifierCredential,
): { category: MandateSuspendCategory, message: string, minimalRequest?: string } | null {
  if (cred.status === 'side_effect_blocked') {
    if (cred.sideEffect.rollbackStatus === 'rollback_failed') {
      cycle.rollbackLocked = true
    }
    const paths = cred.sideEffect.violations.map(v => `${v.path}(${v.kind})`).join(', ')
    return {
      category: 'verifier_side_effect',
      message: `受控验证项「${cred.verifierId}」产生业务源码副作用（${paths}），回滚状态：${cred.sideEffect.rollbackStatus}。`,
      minimalRequest:
        cred.sideEffect.rollbackStatus === 'rollback_failed'
          ? '自动回滚失败，请人工清污并退出回归手工。'
          : '已自动回滚至验证前快照，请核查测试脚本为何修改业务文件。',
    }
  }
  if (cred.status === 'runner_error') {
    return {
      category: 'verifier_runner_error',
      message: `受控验证运行器异常（Fail-Closed）：${cred.logExcerpt.slice(0, 500)}`,
    }
  }
  const byVerifier = (cycle.failureCountsByVerifier ??= {})
  if (cred.status === 'passed') {
    delete byVerifier[cred.verifierId]
    const remainingStreaks = Object.values(byVerifier)
    if (remainingStreaks.length === 0) {
      cycle.lastFailureSignature = null
      cycle.consecutiveSameErrorCount = 0
    } else {
      const top = remainingStreaks.reduce((a, b) => (b.count > a.count ? b : a))
      cycle.lastFailureSignature = top.lastSignature
      cycle.consecutiveSameErrorCount = top.count
    }
    return null
  }
  // `failed` or `timeout` counts toward per-verifier same-error circuit breaker (FR-02.2 / AC-04).
  const sig = `${cred.verifierId}:${failureSignatureFor(cred)}`
  const prev = byVerifier[cred.verifierId]
  const nextCount = prev?.lastSignature === sig ? prev.count + 1 : 1
  byVerifier[cred.verifierId] = { lastSignature: sig, count: nextCount }
  cycle.lastFailureSignature = sig
  cycle.consecutiveSameErrorCount = nextCount
  if (nextCount >= mandate.budget.sameErrorThreshold) {
    return {
      category: 'same_error_circuit_breaker',
      message: `验证项「${cred.verifierId}」连续 ${nextCount} 次出现相同失败签名（状态：${cred.status}），触发同错熔断挂起。`,
      minimalRequest: '请核查报错并决定签发新修订（可选干净上下文）或退出回归手工。',
    }
  }
  return null
}
