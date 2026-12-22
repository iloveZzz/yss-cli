import {
  type ScopedVerifierService, type VerifierCapabilityResult
} from '../../../execution-sandbox/index.js'
import type { Workbench } from '../../../spec-governance/index.js'
import { DOMAIN_EVENT_TYPES } from '../../../../kernel/ports/cross-context-ports.js'
import type { UnitOfWork } from '../../../../kernel/storage/unit-of-work.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { type ModelRow, type WorkbenchStore } from '../../../../store.js'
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
  BOT_MANDATE_KIND, OCCUPYING_MANDATE_STATUSES, type BotMandateServiceOptions, type MandateReadOnlyToolTrace,
  type MandateStatus, type StoredMandate,
  type StoredMandateCycle
} from '../bot-mandate-types.js'
import type { BotDeliveryService } from '../delivery/bot-delivery-service.js'
import {
  type DeliveryAssistantOptions,
  type DeliveryEpisodicLogPort,
  type DeliveryMemoryFactsPort,
  type DeliveryRepoFactsBundle,
  type DeliveryScopedReadOnlyToolHandlers,
  type DeliverySkillDescriptor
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

export interface BotMandateServiceDeps extends BotMandateServiceOptions {
  readonly listJobs?: () => readonly ModelRow[]
  readonly listProcessLeases?: () => readonly ModelRow[]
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

export function assertQueueOwner(ctx: MandateRuntimeContext, item: StoredQueueItem) {
  const deliveryId = item.ref.deliveryId
  if (!deliveryId || !item.requestId || !item.requestDigest ||
      ctx.queue.findByRequestId(item.requestId, item.requestDigest)?.id !== item.id) {
    throw new WorkbenchError('CONFLICT', '无法核实原请求与队列归属。', 409)
  }
  const { task, scope } = ctx.delivery.getTaskRecord(deliveryId)
  if (task.source.specId !== item.ref.specId || task.id !== deliveryId) {
    throw new WorkbenchError('CONFLICT', '原交付与规格归属不一致。', 409)
  }
  if (item.ref.mandateId) {
    const { mandate, cycle } = getMandateRecord(ctx, item.ref.mandateId)
    if (belongsToMandate(item, mandate) && mandate.specVersion === task.source.version &&
        scope.implement.projectId === item.projectId && (!mandate.candidateKey || mandate.candidateKey === scope.candidateKey) &&
        cycle.deliveryId === task.id && cycle.mandateId === mandate.id) return
  } else if (item.kind !== 'botMandate' && item.ref.jobId && task.attempts.some(attempt =>
    attempt.jobId === item.ref.jobId && attempt.requestId === item.requestId && attempt.revision === scope.revision &&
    item.projectId === (attempt.input.role === 'review' ? scope.review?.projectId : scope.implement.projectId))) return
  throw new WorkbenchError('CONFLICT', '原执行与当前修订不一致，无法解除工程占用。', 409)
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

export function markLatestEscalationResolved(cycle: StoredMandateCycle, resolution: string, now: string): void {
  const last = cycle.escalations[cycle.escalations.length - 1]
  if (last && !last.resolvedAt) {
    last.resolvedAt = now
    last.resolution = resolution
  }
}
