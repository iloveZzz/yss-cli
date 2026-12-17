import type { ModelRow, WorkbenchStore } from '../../store.js'
import type { UnitOfWork } from '../../kernel/storage/unit-of-work.js'
import { JobLedgerRepository } from '../../kernel/storage/job-ledger-repository.js'
import { assertProjectNotLockedByRecovery } from '../../kernel/storage/local-recovery-disposal.js'
import type { DomainEventBus } from '../../runtime/event-bus.js'
import { DOMAIN_EVENT_TYPES } from '../../kernel/ports/cross-context-ports.js'
import { WorkbenchError } from '../../protocol.js'
import {
  createScopedReadOnlyTools,
  discoverDeliverySkills, freezeSkill, type CliBundleProfilePort,
  formatRepoFactsForPrompt,
  isRepoFactExplicitlyAuthorized,
  loadRepoProjectFacts,
  parseBotAssistantOptions,
  type BotEpisodicLogService,
  type BotMemoryFactsService,
  type BotQueuedNotesService,
  type BotSearchService,
} from '../bot-cognition/index.js'
import type { SandboxLeaseRepository, ScopedVerifierService } from '../execution-sandbox/index.js'
import type { SpecGovernanceRepository, Workbench } from '../spec-governance/index.js'
import type {
  BotTeamBridgeService,
  MrTriageService,
} from '../team-forge/index.js'
import { BotDeliveryService } from './application/delivery/bot-delivery-service.js'
import { CoordinatorSnapshots } from './application/delivery/coordinator-snapshots.js'
import { MandateClosure } from './application/mandate/mandate-closure.js'
import type { StoredMandate } from './application/bot-mandate-types.js'
import { BotMandateService } from './application/mandate/bot-mandate-service.js'
import { BotBaselineMetricsService } from './infrastructure/bot-baseline-metrics.js'
import { BotCoordinatorMandateService } from './infrastructure/bot-coordinator-mandate.js'
import { BotL1DraftService } from './infrastructure/bot-l1-draft.js'
import { DeliveryRepository, MandateRepository, QueueRepository } from './infrastructure/delivery-autonomy-repositories.js'
import { UnifiedQueueService, type StoredQueueItem } from './infrastructure/unified-queue.js'

export interface DeliveryAutonomyContextDeps {
  readonly assertAutomation?: (mandate: StoredMandate, round?: number) => void
  readonly bundleProfiles: CliBundleProfilePort
  readonly store: WorkbenchStore
  readonly workbench: Workbench
  readonly specGovernance: SpecGovernanceRepository
  readonly bus: DomainEventBus
  readonly unitOfWork: UnitOfWork
  readonly verifiers: ScopedVerifierService
  readonly sandboxLeaseRepo: SandboxLeaseRepository
  readonly markTeamPendingReportsReviewInTx: (deliveryId: string, reason: string) => number
  readonly listCognitiveReviews: () => readonly Record<string, unknown>[]
  readonly findJob?: (jobId: string) => ModelRow | null
  readonly findBotCatalog: () => ModelRow | null
  readonly findAssistantOptions: (assistantId: string) => ModelRow | null
  readonly findTriageItem: (itemId: string) => ModelRow | null
  readonly ciVerifier: {
    mergeRequestSources(store: WorkbenchStore, signal: AbortSignal): Promise<unknown>
    verifyGitHubCiRun(params: unknown): Promise<unknown>
    verifyGitLabCiJob(params: unknown): Promise<unknown>
  }
  readonly memoryFacts: () => BotMemoryFactsService
  readonly episodicLog: () => BotEpisodicLogService
  readonly botSearch: () => BotSearchService
  readonly queuedNotes: () => BotQueuedNotesService
  readonly teamBridge: () => BotTeamBridgeService
  readonly triage: () => MrTriageService
}

export function createDeliveryAutonomyContext(deps: DeliveryAutonomyContextDeps) {
  const deliveryRepo = new DeliveryRepository(deps.store)
  const mandateRepo = new MandateRepository(deps.store)
  const queueRepo = new QueueRepository(deps.store)
  const fallbackJobLedger = deps.findJob ? null : new JobLedgerRepository(deps.store)
  const findJob = deps.findJob ?? (jobId => fallbackJobLedger!.findJob(jobId))
  const findBotCatalog = deps.findBotCatalog
  const findAssistantOptions = deps.findAssistantOptions
  const findTriageItem = deps.findTriageItem

  const cognitionPorts = {
    loadRepoProjectFacts,
    formatRepoFactsForPrompt: (bundle: unknown, allowReadOriginal?: (relPath: string) => boolean) =>
      formatRepoFactsForPrompt(bundle as Parameters<typeof formatRepoFactsForPrompt>[0], allowReadOriginal),
    isRepoFactExplicitlyAuthorized,
    parseBotAssistantOptions,
    freezeSkill: (row: Parameters<typeof freezeSkill>[0],root: string)=>freezeSkill(row,root,deps.bundleProfiles),
    discoverDeliverySkills: async (
      workbench: Workbench,
      assistantId: string,
      projectId: string,
      root: string,
      options: unknown,
      projectPathAllowed?: (relPath: string) => boolean,
    ) => discoverDeliverySkills(
      workbench,
      assistantId,
      projectId,
      root,
      options as Parameters<typeof discoverDeliverySkills>[4],
      projectPathAllowed, undefined, await deps.bundleProfiles.ensureCatalog(),
    ),
    createScopedReadOnlyTools: (config: unknown) =>
      createScopedReadOnlyTools({
        ...(config as Parameters<typeof createScopedReadOnlyTools>[0]),
        specGovernance: deps.specGovernance,
        readBundleSkill: (profile,skill,reference)=>deps.bundleProfiles.readBundleSkill(profile,skill,reference),
      }),
  }

  let mandatesInstance: BotMandateService | null = null
  const queue = new UnifiedQueueService(
    deps.store,
    undefined,
    deps.unitOfWork,
    deps.sandboxLeaseRepo,
    (item, resumeOpts) => {
      if (!mandatesInstance) throw new WorkbenchError('CONFLICT', 'Mandate 服务尚未就绪。', 409)
      return mandatesInstance.verifyBeforeQueueResume(item, resumeOpts)
    },
    queueRepo,
  )

  const delivery = new BotDeliveryService(deps.workbench, undefined, {
    verifiers: deps.verifiers,
    deliveryRepo,
    findJob,
    findBotCatalog,
    findAssistantOptions,
    assertProjectNotLockedByRecovery,
    ciVerifier: deps.ciVerifier as any,
    cognition: cognitionPorts,
    get teamBridge() { return deps.teamBridge() },
    acquireProjectWriteClaim: (rootPath, title) => queue.acquireImmediateWrite(rootPath, title),
    get memoryFacts() { return deps.memoryFacts() },
    get episodicLog() { return deps.episodicLog() },
    get botSearch() { return deps.botSearch() },
  })

  const snapshots = new CoordinatorSnapshots(deps.store, delivery, deliveryRepo, mandateRepo, deps.verifiers)
  const mandates = new BotMandateService(deps.workbench, delivery, deps.verifiers, queue, undefined, {
    unitOfWork: deps.unitOfWork,
    mandateRepo,
    deliveryRepo,
    findAssistantOptions,
    findTriageItem,
    readUpstream: mandate => mandate.coordinatorId ? snapshots.inputs(coordinatorMandates.get(mandate.coordinatorId), mandate) : undefined,
    assertAuthority: (mandate, round) => {
      if (mandate.automation) {
        if (!deps.assertAutomation) throw new WorkbenchError('FORBIDDEN', '限时授权服务不可用。', 403)
        deps.assertAutomation(mandate, round)
      }
      if (mandate.coordinatorId) {
        const parent = coordinatorMandates.get(mandate.coordinatorId)
        snapshots.inputs(parent, mandate)
        const child = parent.children.find(c => c.projectId === mandate.implement.projectId && c.deliveryId === mandate.deliveryId)
        if (!child || ['revoked', 'revoking', 'revoking_paused'].includes(child.status) || ['revoked', 'revoking'].includes(parent.status)) {
          throw new WorkbenchError('FORBIDDEN', '跨仓子委托已撤权或无法核实。', 403)
        }
        if (round) snapshots.chargeRound(parent, child, mandate, round)
      }
    },
    recheckCoordinator: async mandate => {
      if (mandate.coordinatorId) await coordinatorMandates.verifyChain(mandate.coordinatorId, mandate.implement.projectId)
      for (const rec of coordinatorMandates.list({ specId: mandate.specId })) {
        if (rec.children.some(c => c.beforeTeamDrift && c.activeMandateId === mandate.id && c.deliveryId === mandate.deliveryId)) {
          await coordinatorMandates.handleTeamDrift(rec.id, { kind: 'spec_digest_changed' })
        }
      }
    },
    cognition: cognitionPorts,
    get teamBridge() { return deps.teamBridge() },
    triageFreshnessChecker: (deliveryId, source, specDigest) =>
      deps.triage().verifyTriageSourceFresh(deliveryId, source, specDigest),
    get memoryFacts() { return deps.memoryFacts() },
    get episodicLog() { return deps.episodicLog() },
    get botSearch() { return deps.botSearch() },
    get queuedNotes() { return deps.queuedNotes() },
  })
  mandatesInstance = mandates

  const l1Drafts = new BotL1DraftService(deps.store, undefined, async (params) => {
    const out = await mandates.issue(params.deliveryId, {
      requestId: params.requestId,
      readPaths: params.readPaths,
      forbiddenDirs: params.forbiddenDirs,
      writePaths: params.writePaths,
      requiredVerifierIds: params.requiredVerifierIds,
      optionalVerifierIds: params.optionalVerifierIds,
      budget: params.budget,
      acknowledgeExistingChanges: params.acknowledgeExistingChanges,
      autoReview: params.autoReview,
      triageSource: params.triageSource,
    })
    return { mandateId: out.mandate.id }
  })

  const closure = new MandateClosure(mandates, queue)
  const coordinatorMandates: BotCoordinatorMandateService = new BotCoordinatorMandateService(
    deps.store,
    deps.workbench,
    deps.markTeamPendingReportsReviewInTx,
    {
      queue,
      verifiers: deps.verifiers,
      closure,
      capture: child => snapshots.bind(child),
      assertInputs: (parent, child) => { snapshots.collect(parent, child) },
      checkChild: async child => {
        if (!child.deliveryId) throw new WorkbenchError('CONFLICT', '尚未绑定原作业。', 409)
        const { task, scope } = delivery.getTaskRecord(child.deliveryId)
        if (scope.implement.projectId !== child.projectId || child.teamBinding?.bindingId !== task.teamBinding?.bindingId &&
            (child.teamBinding?.mode === 'teamBound' || task.teamBinding?.mode === 'teamBound')) {
          throw new WorkbenchError('CONFLICT', '原任务工程或团队绑定已变化。', 409)
        }
        if (task.teamBinding?.mode === 'teamBound') {
          const state = await deps.teamBridge().checkTeamConsistency(task, { requireOrigin: !!child.sharedPaths?.length })
          if (!state.ok) throw new WorkbenchError('CONFLICT', state.reason ?? '团队未确认该范围独立。', 409)
        } else {
          const current = await delivery.source(task.source.specId)
          if (current.source.version !== task.source.version) throw new WorkbenchError('CONFLICT', '本机规格或材料已变化。', 409)
        }
      },
      childDispatcher: async ({ coordinator, child, upstreamFreezeSummaries }) => {
        if (!child.deliveryId) {
          throw new WorkbenchError('CONFLICT', `子仓 ${child.projectId} 尚未绑定交付任务。`, 409)
        }
        const out = await mandates.issue(child.deliveryId, {
          requestId: `coord_${coordinator.id.slice(0, 12)}_${child.projectId.slice(0, 12)}_r${child.usedRounds}`,
          readPaths: child.allowedPaths,
          forbiddenDirs: [],
          writePaths: child.allowedPaths,
          requiredVerifierIds: child.requiredVerifiers,
          optionalVerifierIds: [],
          budget: {
            maxRounds: Math.min(child.budget.maxRounds - child.usedRounds + 1,
              coordinator.globalBudget.maxTotalRounds - coordinator.usedTotalRounds + 1),
            verifierTimeoutMs: 10 * 60 * 1000,
            maxActiveDurationMs: Math.min(child.budget.maxActiveDurationMs - child.usedActiveDurationMs,
              coordinator.globalBudget.maxTotalActiveDurationMs - coordinator.usedTotalActiveDurationMs, 14_400_000),
            sameErrorThreshold: 3,
          },
          acknowledgeExistingChanges: false,
          autoReview: { enabled: false },
          triageSource: null,
          upstreamFreezeSummaries,
        }, {
          coordinatorId: coordinator.id,
          upstreamSnapshots: snapshots.collect(coordinator, child).refs,
          assertActive: () => {
            const current = coordinatorMandates.get(coordinator.id)
            const live = current.children.find(row => row.projectId === child.projectId)
            if (!live || live.status !== 'running' || live.usedRounds !== child.usedRounds ||
                live.deliveryId !== child.deliveryId || current.supersededBy || ['revoked', 'revoking'].includes(current.status)) {
              throw new WorkbenchError('CONFLICT', '原跨仓授权已失效，禁止签发子委托。', 409)
            }
          },
        })
        return { mandateId: out.mandate.id }
      },
    },
  )

  const baselineMetrics = new BotBaselineMetricsService(deps.store, deps.listCognitiveReviews)

  deps.bus.subscribeDomainEvent<{ item: StoredQueueItem }>(
    DOMAIN_EVENT_TYPES.QUEUE_ITEM_TRANSITIONED,
    (env) => { mandates.syncFromQueueItem(env.payload.item) },
    { subscriberId: 'queue-to-mandate', allowReplay: false },
  )
  deps.bus.subscribeDomainEvent<{
    mandate: Parameters<typeof coordinatorMandates.syncFromChildMandate>[0]
    cycle: Parameters<typeof coordinatorMandates.syncFromChildMandate>[1]
    frozenOid: string | null
  }>(
    DOMAIN_EVENT_TYPES.MANDATE_SETTLED,
    async (env) => {
      await coordinatorMandates.syncFromChildMandate(env.payload.mandate, env.payload.cycle, env.payload.frozenOid, { dispatchDownstream: true })
    },
    {
      subscriberId: 'child-settlement',
      replayHandler: async (env) => {
        await coordinatorMandates.syncFromChildMandate(env.payload.mandate, env.payload.cycle, env.payload.frozenOid, { dispatchDownstream: false })
      },
    },
  )
  deps.bus.subscribeDomainEvent<{ projectId: string, reason: string, cutoff?: string }>(
    DOMAIN_EVENT_TYPES.BOT_PROJECT_INVALIDATED,
    (env) => {
      delivery.invalidatePreparedAttemptsForProject(env.payload.projectId, env.payload.reason, false, env.payload.cutoff ?? env.occurredAt)
    },
    { subscriberId: 'prepared-attempts' },
  )
  deps.bus.subscribeDomainEvent<{ projectId: string, reason: string, cutoff?: string }>(
    DOMAIN_EVENT_TYPES.BOT_PROJECT_INVALIDATED,
    (env) => {
      mandates.suspendRunningForProjectCategoryB(env.payload.projectId, env.payload.reason, env.payload.cutoff ?? env.occurredAt)
    },
    { subscriberId: 'suspend-mandates' },
  )

  return { closure, deliveryRepo, mandateRepo, queueRepo, queue, delivery, mandates, l1Drafts, coordinatorMandates, baselineMetrics }
}
