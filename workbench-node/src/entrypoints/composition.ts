import { piOccupancy } from './pi-occupancy.js'
import { AsyncIoHealthProbe, type AsyncIoProbeOptions } from '../adapters/health/async-io-probe.js'
import { createAgentRuntimeContext } from '../contexts/agent-runtime/bootstrap.js'
import type { AgentRuntimeRegistryOptions } from '../contexts/agent-runtime/index.js'
import { analyzeScheduleSummary, automationActor } from '../contexts/bot-cognition/index.js'
import { createBotCognitionContext } from '../contexts/bot-cognition/bootstrap.js'
import { createCapabilityToolsContext } from '../contexts/capability-tools/bootstrap.js'
import { AutomationService } from '../contexts/delivery-autonomy/index.js'
import { createDeliveryAutonomyContext } from '../contexts/delivery-autonomy/bootstrap.js'
import { createExecutionSandboxContext } from '../contexts/execution-sandbox/bootstrap.js'
import { createSpecGovernanceContext } from '../contexts/spec-governance/bootstrap.js'
import { createTeamForgeContext } from '../contexts/team-forge/bootstrap.js'
import { resolveGitRepoIdentity } from '../contexts/team-forge/index.js'
import { EngineeringService } from '../kernel/storage/engineering-worker.js'
import { JobLedgerRepository } from '../kernel/storage/job-ledger-repository.js'
import { LocalRunActivities } from '../kernel/storage/local-run-activities.js'
import { MobileDeviceRepository } from '../kernel/storage/mobile-device-repository.js'
import { MobileControlService } from '../kernel/mobile/mobile-control-service.js'
import { OpenUiSettingsRepository } from '../kernel/storage/openui-settings-repository.js'
import { UnitOfWork } from '../kernel/storage/unit-of-work.js'
import { CapabilityPolicy, type PlatformIdentity } from '../runtime/capability-policy.js'
import { DomainEventBus } from '../runtime/event-bus.js'
import type { WorkbenchStore } from '../store.js'
import { createOpenUiModelPort } from './openui-model-adapter.js'

export interface ComposeWorkbenchOptions {
  readonly healthProbe?: AsyncIoProbeOptions
  readonly platform?: PlatformIdentity
  readonly agentRuntimes?: AgentRuntimeRegistryOptions
}

/**
 * Thin bounded-context composition root (FR-04 / AC-04, <=250 LOC, 0 instance setXxx(), 0 inline business logic).
 * Wires kernel primitives + 7 bounded-context bootstrap factories using explicit constructor injection.
 */
export function composeWorkbenchServices(store: WorkbenchStore, options: ComposeWorkbenchOptions = {}) {
  const bus = new DomainEventBus()
  const unitOfWork = new UnitOfWork(store, bus)
  const capabilities = new CapabilityPolicy(options.platform)
  const jobLedger = new JobLedgerRepository(store)
  const openUiSettingsRepo = new OpenUiSettingsRepository(store)
  const mobileDeviceRepo = new MobileDeviceRepository(store)
  const mobileControl = new MobileControlService(mobileDeviceRepo, capabilities)

  const health = new AsyncIoHealthProbe({
    ...options.healthProbe,
    onTransition: (next, previous, snapshot) => {
      bus.emit('health', { aggregateId: 'health' })
      options.healthProbe?.onTransition?.(next, previous, snapshot)
    },
  })

  let deliveryCtxRef: ReturnType<typeof createDeliveryAutonomyContext> | null = null
  let botCtxRef: ReturnType<typeof createBotCognitionContext> | null = null
  let teamBridgeAndTriageRef: ReturnType<ReturnType<typeof createTeamForgeContext>['createBridgeAndTriage']> | null = null

  const agentCtx = createAgentRuntimeContext({
    dataDir: store.directory,
    capabilities,
    bus,
    options: options.agentRuntimes,
    piOccupancy: () => piOccupancy(
      jobLedger.listJobs(), deliveryCtxRef?.deliveryRepo.list('botDelivery') ?? [],
      deliveryCtxRef?.mandateRepo.list('botDeliveryMandate') ?? [],
      botCtxRef?.botDirectoryRepo.list('botQueuedNote') ?? [],
    ),
  })
  const openUiModelPort = createOpenUiModelPort(store.directory, agentCtx.agentRuntimes, openUiSettingsRepo)

  const specCtx = createSpecGovernanceContext({
    store,
    jobLedger,
    openUiModelPort,
    teamProgressResolver: () => teamBridgeAndTriageRef!.teamProgressResolver,
    teamDevice: () => teamBridgeAndTriageRef!.teamBridge.team,
    clausesDeps: {
      resolveRepoIdentity: (root, signal) => resolveGitRepoIdentity(root, signal),
      teamDeliveryVersions: specId => deliveryCtxRef!.deliveryRepo.teamDeliveryVersions(specId),
      listLocalDeliveriesForSpec: specId => deliveryCtxRef!.deliveryRepo.listLocalDeliveriesForSpec(specId),
    },
  })

  const capabilityCtx = createCapabilityToolsContext({ dataDir: store.directory })
  const sandboxCtx = createExecutionSandboxContext({ store, workbench: specCtx.workbench, guiMedia: capabilityCtx.guiMedia })

  const teamCtx = createTeamForgeContext({
    store,
    workbench: specCtx.workbench,
    delivery: () => deliveryCtxRef!.delivery,
    l1Drafts: () => deliveryCtxRef!.l1Drafts,
    activeProjects: specCtx.specGovernance,
    specGovernance: specCtx.specGovernance,
    deliveryPort: () => ({
      saveDeliveryTask: task => {
        deliveryCtxRef!.deliveryRepo.save('botDelivery', task.id, task)
      },
      findFrozenSnapshot: frozenId =>
        deliveryCtxRef!.deliveryRepo.find('botDeliveryFrozen', frozenId) as any,
      findDeliveryCandidate: candidateKey =>
        deliveryCtxRef!.deliveryRepo.find('botDeliveryCandidate', candidateKey) as any,
      listDeliveryTaskRows: () => deliveryCtxRef!.deliveryRepo.list('botDelivery'),
      listMandateRows: () => deliveryCtxRef!.mandateRepo.list('botDeliveryMandate'),
      readEvidenceBasisText: (evidenceId, frozen) =>
        deliveryCtxRef!.deliveryRepo.readEvidenceBasisText(evidenceId, frozen),
    }),
  })

  const deliveryCtx = createDeliveryAutonomyContext({
    assertAutomation: (mandate, round) => automation.assertMandate(mandate, round),
    bundleProfiles: {
      cachedCatalogSync: () => engineering.cachedCatalogSync(),
      ensureCatalog: signal => engineering.ensureBundleCatalog(signal),
      readBundleSkill: (profile,skill,reference,signal) => engineering.readBundleSkill({profile,skill,reference},signal),
    },
    store,
    workbench: specCtx.workbench,
    specGovernance: specCtx.specGovernance,
    bus,
    unitOfWork,
    verifiers: sandboxCtx.verifiers,
    sandboxLeaseRepo: sandboxCtx.sandboxLeaseRepo,
    findJob: jobId => jobLedger.findJob(jobId),
    findBotCatalog: () => botCtxRef!.botDirectoryRepo.find('botCatalog', 'main'),
    findAssistantOptions: id => botCtxRef!.botDirectoryRepo.find('botAssistantOptions', id),
    findTriageItem: id => teamCtx.teamForgeRepo.find('mrTriageItem', id),
    ciVerifier: teamCtx.ciVerifier,
    markTeamPendingReportsReviewInTx: (deliveryId, reason) =>
      teamCtx.teamForgeRepo.markTeamPendingReportsReviewInTx(deliveryId, reason),
    listCognitiveReviews: () => botCtxRef!.botDirectoryRepo.list('botCognitiveReview'),
    memoryFacts: () => botCtxRef!.memoryFacts,
    episodicLog: () => botCtxRef!.episodicLog,
    botSearch: () => botCtxRef!.botSearch,
    queuedNotes: () => botCtxRef!.queuedNotes,
    teamBridge: () => teamBridgeAndTriageRef!.teamBridge,
    triage: () => teamBridgeAndTriageRef!.triage,
  })
  deliveryCtxRef = deliveryCtx

  const teamBridgeAndTriage = teamCtx.createBridgeAndTriage()
  teamBridgeAndTriageRef = teamBridgeAndTriage

  const { specClauses, portfolioAnalysis } = specCtx.createClausesAndPortfolio()

  const engineering = new EngineeringService(store, deliveryCtx.queue, () => {})

  const botCtx = createBotCognitionContext({
    store,
    jobLedger,
    listDeliveryRows: () => deliveryCtx.deliveryRepo.list('botDelivery').filter(row => !row.trash),
    listCoordinators: () => deliveryCtx.coordinatorMandates.list(),
    teamDetail: (specId, roundId) => teamBridgeAndTriage.teamBridge.team.detail(specId, roundId),
    findDelivery: id => {
      const row = deliveryCtx.deliveryRepo.find('botDelivery', id)
      return row?.trash ? null : row
    },
    findMandate: id => deliveryCtx.mandateRepo.find('botDeliveryMandate', id),
    findDeliveryCycle: id => deliveryCtx.deliveryRepo.find('botDeliveryCycle', id),
    workbench: specCtx.workbench,
    specGovernance: specCtx.specGovernance,
    specReads: specCtx.specReads,
    bus,
    unitOfWork,
    openUiModelPort,
    artifactStore: capabilityCtx.artifactStore,
    guiControl: sandboxCtx.guiControl,
    verifiers: sandboxCtx.verifiers,
    isStalled: () => health.snapshot().status === 'stalled',
    onUnconsumedSteers: items => mobileControl.queueUnconsumedSteerReceipts(items),
    delivery: () => deliveryCtx.delivery,
    mandates: () => deliveryCtx.mandates,
    queue: () => deliveryCtx.queue,
    l1Drafts: () => deliveryCtx.l1Drafts,
    coordinatorMandates: () => deliveryCtx.coordinatorMandates,
    triage: () => teamBridgeAndTriage.triage,
    teamBridge: () => teamBridgeAndTriage.teamBridge,
    bundleProfiles: {
      cachedCatalogSync: () => engineering.cachedCatalogSync(),
      ensureCatalog: signal => engineering.ensureBundleCatalog(signal),
      readBundleSkill: (profile, skill, reference, signal) =>
        engineering.readBundleSkill({ profile, skill, reference }, signal),
    },
  })
  botCtxRef = botCtx
  const { watchers, overview } = botCtx.createWatchersAndOverview()

  const runActivity = new LocalRunActivities(specCtx.workbench)
  const automation: AutomationService = new AutomationService({
    store, ...deliveryCtx, verifiers: sandboxCtx.verifiers, runtimes: agentCtx.agentRuntimes,
    stalled: () => health.snapshot().status === 'stalled',
    actor: id => automationActor(botCtx.botDirectoryRepo.find('botCatalog', 'main'), id),
    analyze: (...args) => analyzeScheduleSummary(agentCtx.agentRuntimes, store.directory, ...args),
    matters: botCtx.botMatters,
  })

  return {
    dataDir: store.directory,
    databaseId: store.databaseId,
    jobLedger,
    mobileControl,
    openUiSettingsRepo,
    openUiModelPort,
    bus,
    unitOfWork,
    capabilities,
    health,
    engineering,
    runActivity,
    automation,
    ...agentCtx,
    ...specCtx,
    specClauses,
    portfolioAnalysis,
    ...capabilityCtx,
    ...sandboxCtx,
    ...teamCtx,
    teamBridge: teamBridgeAndTriage.teamBridge,
    triage: teamBridgeAndTriage.triage,
    ...deliveryCtx,
    ...botCtx,
    watchers,
    overview,
  }
}
