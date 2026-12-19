import { migratePersonalMemory } from './infrastructure/migrate-personal-memory.js'
import { WorkbenchError } from '../../protocol.js'
import { reviewedChecks } from '../../protocol/contracts/bot-matter.js'
import { getRoot } from '../spec-governance/index.js'
import type { WorkbenchStore } from '../../store.js'
import type { UnitOfWork } from '../../kernel/storage/unit-of-work.js'
import type { DomainEventBus } from '../../runtime/event-bus.js'
import type { OpenUiModelExecutionPort } from '../../kernel/ports/openui-ports.js'
import { DOMAIN_EVENT_TYPES } from '../../kernel/ports/cross-context-ports.js'
import type { JobLedgerPort } from '../../kernel/storage/job-ledger-repository.js'
import { BotContextSyncService } from './application/bot-context-sync.js'
import { BotHandoffService } from './application/handoff/bot-handoff-service.js'
import { BotMemoryEvolutionService } from './application/memory-evolution/bot-memory-evolution-service.js'
import { BotOverviewQuery } from './queries/bot-overview-query.js'
import { shouldInvalidateBotOverview, type BotOverviewSnapshot } from './queries/bot-overview-types.js'
import { BotSearchService } from './application/bot-search.js'
import { BotSetupGuideService } from './application/bot-setup-guide.js'
import { SetupScenarioService } from './application/setup-scenario-service.js'
import type { CliBundleProfilePort } from './domain/bundle-profiles-port.js'
import { BotRoundsService } from './application/rounds/bot-rounds-service.js'
import { LocalBots } from './application/local-bots.js'
import type { BotCoordinatorMandateService, BotDeliveryService, BotL1DraftService, BotMandateService, UnifiedQueueService } from '../delivery-autonomy/index.js'
import type { BotTeamBridgeService, MrTriageService } from '../team-forge/index.js'
import type { GuiControlService, ScopedVerifierService } from '../execution-sandbox/index.js'
import type { SpecGovernanceRepository, SpecReadModel, Workbench } from '../spec-governance/index.js'
import { BotConversationalSetupService } from './application/conversational-setup-service.js'
import { BotHomeService } from './application/home-workspace.js'
import { BotOverviewReadModel } from './application/bot-overview-read-model.js'
import { BotTraceDiagnosisService } from './application/bot-trace-diagnosis.js'
import { createWatcherTargetCallbacks } from './application/watcher-target-adapter.js'
import { BotDirectoryRepository, BotMemoryRepository } from './infrastructure/bot-cognition-repositories.js'
import { BotCognitiveReviewService } from './infrastructure/bot-cognitive-review.js'
import type { MatterOriginPorts } from './application/matters/matter-delivery-origin.js'
import { ChannelMatterRuntime } from './application/matters/matter-runtime.js'
import { BotDelegationService } from './application/delegation/bot-delegation-service.js'
import { BotEpisodicLogService } from './infrastructure/bot-episodic-log.js'
import { BotMemoryFactsService } from './infrastructure/bot-memory-facts.js'
import { BotQueuedNotesService } from './infrastructure/bot-queued-notes.js'
import { BotStructuredInputService } from './infrastructure/bot-structured-input.js'
import { BotWatcherService } from './infrastructure/bot-watchers.js'
import { BotMrReviewDraftService } from './infrastructure/bot-mr-review-drafts.js'
import { BotExternalRequests } from './infrastructure/external-requests.js'
import type { ArtifactStore } from '../capability-tools/index.js'
import { LocalBotsAdmin } from './application/admin/local-bots-admin.js'

export interface BotCognitionContextDeps extends MatterOriginPorts {
  readonly store: WorkbenchStore
  readonly jobLedger: Pick<JobLedgerPort, 'findJob' | 'listJobs' | 'listJobsByConversationId'>
  readonly listDeliveryRows: () => import('../../store.js').ModelRow[]
  readonly findDelivery?: (id: string) => import('../../store.js').ModelRow | null
  readonly findMandate?: (id: string) => import('../../store.js').ModelRow | null
  readonly findDeliveryCycle?: (id: string) => import('../../store.js').ModelRow | null
  readonly workbench: Workbench
  readonly specGovernance: SpecGovernanceRepository
  readonly specReads: SpecReadModel
  readonly bus: DomainEventBus
  readonly unitOfWork: UnitOfWork
  readonly openUiModelPort: OpenUiModelExecutionPort
  readonly artifactStore: ArtifactStore
  readonly guiControl: GuiControlService
  readonly verifiers: ScopedVerifierService
  readonly isStalled: () => boolean
  readonly delivery: () => BotDeliveryService
  readonly mandates: () => BotMandateService
  readonly queue: () => UnifiedQueueService
  readonly l1Drafts: () => BotL1DraftService
  readonly coordinatorMandates: () => BotCoordinatorMandateService
  readonly triage: () => MrTriageService
  readonly teamBridge: () => BotTeamBridgeService
  readonly bundleProfiles?: CliBundleProfilePort
  readonly onUnconsumedSteers?: (items: ReadonlyArray<{
    readonly steerId: string
    readonly requestId: string
    readonly conversationId: string
    readonly jobId: string
    readonly deviceId: string
    readonly text: string
    readonly createdAt: string
  }>) => void
}

export function createBotCognitionContext(deps: BotCognitionContextDeps) {
  const botDirectoryRepo = new BotDirectoryRepository(deps.store)
  const botMemoryRepo = new BotMemoryRepository(deps.store)
  const chatMedia = deps.artifactStore.chatMedia
  const pendingAccepts = new Map<string, string>()

  let heartbeatService: BotWatcherService | undefined
  const memoryFacts = new BotMemoryFactsService(deps.store, deps.unitOfWork, undefined, botMemoryRepo, (pid, reason) => {
    for (const id of contextSync.invalidateProjectBoundContexts(pid, reason, true)) {
      queuedNotes.cancelForCategoryB(id, reason, true)
      heartbeatService?.closeHeartbeatsInTx(id, reason)
    }
    deps.delivery().invalidatePreparedAttemptsForProject(pid, reason, true)
    deps.mandates().protectProjectFactsInTx(pid, reason)
  })
  const contextSync = new BotContextSyncService(deps.store, botDirectoryRepo, deps.jobLedger, deps.unitOfWork)
  const episodicLog = new BotEpisodicLogService(deps.store, undefined, id => contextSync.isConversationInvalidated(id))
  const queuedNotes = new BotQueuedNotesService(deps.store)
  const structuredInputs = new BotStructuredInputService(deps.store)

  let conversationalSetupRef: BotConversationalSetupService | null = null
  let delegationRef: BotDelegationService | null = null
  let overviewRef: BotOverviewReadModel<BotOverviewSnapshot, Parameters<BotOverviewQuery['snapshot']>[1]> | null = null

  const bots = new LocalBots(
    deps.workbench,
    botDirectoryRepo,
    botMemoryRepo,
    deps.jobLedger,
    (convId, reqId) => pendingAccepts.get(reqId) === convId,
    chatMedia,
  )
  const botsAdmin = new LocalBotsAdmin(deps.workbench, bots, deps.unitOfWork, {
    directoryRepo: botDirectoryRepo,
    memoryRepo: botMemoryRepo,
    jobLedger: deps.jobLedger,
    memoryFacts,
    bundleProfiles: deps.bundleProfiles,
    protectPersonal: (id, reason) => {
      for (const cid of contextSync.invalidatePersonalSoloChats(id, reason, true)) {
        queuedNotes.cancelForCategoryB(cid, reason, true)
        heartbeatService?.closeHeartbeatsInTx(cid, reason)
      }
    },
    delegationGuard: {
      hasBlockingForAssistant: id => delegationRef?.hasBlockingForAssistant(id) ?? false,
      hasBlockingForConversation: id => delegationRef?.hasBlockingForConversation(id) ?? false,
      hasOpenMatters: id => botMatters.service.hasOpen(id),
      hasProjectHistory: id => botMatters.service.list(id).some(item => !!item.projectId),
      pendingHomeTransfer: (source, target, project) => botMatters.service.pendingHomeTransfer(source, target, project),
      isWorkingOnMatter: (id, assistantId) => botMatters.isWorking(id, assistantId) ||
        botMatters.service.list(id).some(m => !['completed', 'terminated'].includes(m.status) &&
          (m.hostId === assistantId || !!m.plan?.steps.some(s => s.assistantId === assistantId &&
            m.tasks.some(t => t.calleeAssistantId === assistantId)))),
    },
    onManualConfigSnapshot: (targetKind, targetId, beforeObject, beforeOptions, summary) =>
      conversationalSetupRef?.recordManualSnapshot(targetKind, targetId, beforeObject, beforeOptions, summary) ?? [],
  })

  const botSearch = new BotSearchService(deps.store, bots, botDirectoryRepo, botMemoryRepo, deps.jobLedger, deps.listDeliveryRows)
  const homeWorkspace = new BotHomeService(deps.workbench, deps.specReads, deps.specGovernance)

  let botRoundsInstance: BotRoundsService | null = null
  const findDelivery = deps.findDelivery ?? ((id: string) => deps.listDeliveryRows().find(row => row.id === id) ?? null)
  const findMandate = deps.findMandate ?? ((id: string) => {
    try { return deps.mandates().getMandate(id).mandate as unknown as import('../../store.js').ModelRow } catch { return null }
  })
  const findDeliveryCycle = deps.findDeliveryCycle ?? ((id: string) => {
    try { return deps.mandates().getMandate(id).cycle as unknown as import('../../store.js').ModelRow } catch { return null }
  })
  const botMatters: ChannelMatterRuntime = new ChannelMatterRuntime({
    guiControl: deps.guiControl,
    ensureSkillCatalog: () => deps.bundleProfiles?.ensureCatalog() ?? Promise.resolve(null),
    assistantBusy: id => botRoundsInstance?.hasAssistantInFlight(id) ?? false,
    dataDir: deps.store.directory,
    directory: botDirectoryRepo, admin: botsAdmin, workbench: deps.workbench, maps: deps.specGovernance, verifiers: deps.verifiers, findDelivery,
    listCoordinators: deps.listCoordinators, teamDetail: deps.teamDetail,
    listDeliveries: deps.listDeliveryRows, rounds: () => botRoundsInstance!, delegation: () => delegationRef!,
    recoveryStatus: id => {
      const status = deps.jobLedger.findJob(id)?.status
      return status === 'completed' || status === 'failed' || status === 'canceled' || status === 'interrupted' ? status : undefined
    },
    invalidated: id => contextSync.isConversationInvalidated(id), isStalled: deps.isStalled,
    onChanged: () => overviewRef?.invalidate(),
  })
  const handoff = new BotHandoffService(deps.store, contextSync, {
    verifyProject(id, path) {
      const project = deps.workbench.project(id)
      const root = getRoot(project)
      if (!project.active || (path && root !== path)) throw new WorkbenchError('CONFLICT', '原工程暂不可核对，请恢复原检出后继续。', 409)
      return root
    },
    hasPendingCoordination: id => botMatters.service.hasOpen(id) || !!delegationRef?.hasBlockingForConversation(id),
    directoryRepo: botDirectoryRepo,
    memoryRepo: botMemoryRepo,
    jobLedger: deps.jobLedger,
    findDelivery,
    findMandate,
    isStalled: deps.isStalled,
    isConversationBusy: convId => botRoundsInstance?.isConversationBusy(convId) ?? false,
  })
  const memoryEvolution = new BotMemoryEvolutionService(deps.store, memoryFacts, botsAdmin, contextSync, {
    onChanged: () => overviewRef?.invalidate(),
    directoryRepo: botDirectoryRepo,
    memoryRepo: botMemoryRepo,
    jobLedger: deps.jobLedger,
    findDelivery,
    findMandate,
    findDeliveryCycle,
    isStalled: deps.isStalled,
    isConversationBusy: convId => botRoundsInstance?.isConversationBusy(convId) ?? false,
  })
  const conversationalSetup = new BotConversationalSetupService(deps.workbench, {
    channelCapabilities: (id, allowed) => botMatters.capabilitySummary(id, allowed),
    claimInitialization: key => deps.queue().acquireCanonicalWrite(key, '初始化创建所选工程').release,
    checkout: id => botsAdmin.checkout(id),
    memoryFacts,
    bundleProfiles: deps.bundleProfiles,
    inFlightChecker: {
      hasAssistantInFlight: id => botRoundsInstance?.hasAssistantInFlight(id) ?? false,
      hasChannelInFlight: id => botRoundsInstance?.hasChannelInFlight(id) ?? false,
    },
  })
  conversationalSetupRef = conversationalSetup
  const setupGuide = new BotSetupGuideService(deps.store, botDirectoryRepo, deps.jobLedger, conversationalSetup, structuredInputs)
  const setupScenarios = new SetupScenarioService(deps.workbench, conversationalSetup, setupGuide, deps.bundleProfiles)

  const botRounds = new BotRoundsService(
    deps.workbench,
    bots,
    botsAdmin,
    undefined,
    jobId => deps.delivery().cancelJob(jobId),
    {
      pendingAccepts,
      directoryRepo: botDirectoryRepo,
      memoryRepo: botMemoryRepo,
      jobLedger: deps.jobLedger,
      specGovernance: deps.specGovernance,
      chatMedia,
      homeWorkspace,
      guiControl: deps.guiControl,
      memoryFacts,
      queuedNotes,
      conversationalSetup,
      structuredInputs,
      bundleProfiles: deps.bundleProfiles,
      isStalled: deps.isStalled,
      onUnconsumedSteers: deps.onUnconsumedSteers,
      contextSync,
      episodicLog,
      handoff,
      botSearch,
      delegation: () => delegationRef ?? undefined,
      matters: botMatters,
      acquireProjectWriteClaim: (rootPath, title) => deps.queue().acquireImmediateWrite(rootPath, title),
    },
  )
  botRoundsInstance = botRounds

  const botDelegation = new BotDelegationService(deps.store, deps.workbench, botsAdmin, {
    matter: botMatters.policy,
    directoryRepo: botDirectoryRepo,
    jobLedger: deps.jobLedger,
    startRound: (conversationId, body, internal) => botRounds.start(conversationId, body, internal),
    cancelJob: jobId => botRounds.cancelJob(jobId),
    isJobActive: jobId => botRounds.isJobActive(jobId),
    isConversationBusy: conversationId => botRounds.isConversationBusy(conversationId),
    isConversationInvalidated: conversationId => contextSync.isConversationInvalidated(conversationId),
    isStalled: deps.isStalled,
    verifiers: deps.verifiers,
    acquireTree: (root, tree, title) => deps.queue().acquireDelegationWrite(root, tree, title),
    restoreTree: (key, tree, title) => deps.queue().restoreDelegationWrite(key, tree, title),
    canReviewMatterTree: (task, paths, cleanup) => botMatters.canReviewTree(task, paths, cleanup),
    matchingDelivery: (goal, projectId) => botMatters.matchingDelivery(goal, projectId),
    canWriteMatter: (...args) => botMatters.canWrite(...args),
    onWriteback: id => botMatters.queueProgress(id),
    onCandidateValidation: (task, result, interactive) => {
      botMatters.inputs.record(task, result)
      // Scheduled checks have their own continuation and budget. A manual
      // verification can unblock an independent test before writeback.
      if (interactive && task.matterId && result.verified && result.snapshot) botMatters.queueProgress(task.matterId)
    },
    verificationInputs: task => botMatters.inputs.verification(task),
    verifyMatterInputs: (task, writingBack) => botMatters.inputs.verify(task, writingBack),
    stageWriteback: (task,paths,records,validation) => botMatters.service.stageWriteback(task,paths,records,validation),
    matterGrants: task => botMatters.service.require(task.matterId!).scopes.filter(s =>
      s.assistantId===task.calleeAssistantId && s.projectId===task.targetProjectId),
    matterChecks: id => reviewedChecks(botMatters.service.require(id)).map(c => c.expected),
    acquireProjectWriteLock: (projectRootPath, title) => deps.queue().acquireImmediateWrite(projectRootPath, title),
    onChanged: () => { overviewRef?.invalidate() },
  })
  delegationRef = botDelegation

  const cognitiveReviews = new BotCognitiveReviewService(deps.store, {
    isStalled: deps.isStalled,
    isL1DraftPending: (draftId) => {
      try {
        const d = deps.l1Drafts().get(draftId)
        return d.status === 'pendingReview' ? { ok: true } : { ok: false, reason: `L1-Draft 已处于 ${d.status} 状态。` }
      } catch {
        return { ok: false, reason: '找不到有效的 L1-Draft 草稿。' }
      }
    },
  })

  const mrReviewDrafts = new BotMrReviewDraftService(deps.store)

  const createWatchersAndOverview = () => {
    const watchers = new BotWatcherService(
      deps.store,
      createWatcherTargetCallbacks({
        botDirectory: botDirectoryRepo,
        bots,
        botRounds,
        contextSync,
        queuedNotes,
        triage: deps.triage(),
        delivery: deps.delivery(),
        l1Drafts: deps.l1Drafts(),
        teamBridge: deps.teamBridge(),
        mrReviewDrafts,
      }),
      deps.l1Drafts(),
    )
    heartbeatService = watchers
    const overviewQuery = new BotOverviewQuery(deps.store)
    const overview = new BotOverviewReadModel(overviewQuery)
    overviewRef = overview
    deps.bus.onAny((event) => {
      if (shouldInvalidateBotOverview(event)) overview.invalidate()
    })

    const onInvalidation = (subscriberId: string, apply: (id: string, reason: string) => void) => {
      deps.bus.subscribeDomainEvent<{ conversationId: string, reason: string }>(
        DOMAIN_EVENT_TYPES.BOT_CONVERSATION_INVALIDATED,
        ({ payload }) => { apply(payload.conversationId, payload.reason) },
        { subscriberId },
      )
    }
    onInvalidation('notes', (id, reason) => queuedNotes.cancelForCategoryB(id, reason))
    onInvalidation('watchers', id => watchers.closeByTarget({ conversationId: id, reason: '原会话上下文已失效，请新建干净会话后按需重设' }))
    onInvalidation('handoff', (id, reason) => handoff.onCategoryBInvalidated(id, reason))
    onInvalidation('delegation', (id, reason) => botDelegation.onCategoryBInvalidated(id, reason))
    onInvalidation('briefs', id => episodicLog.excludeConversationFromBriefs(id))
    deps.bus.subscribeDomainEvent<{ category: string, projectId: string, summary?: string, reason: string, protectionApplied?: boolean }>(
      DOMAIN_EVENT_TYPES.BOT_PROJECT_FACT_CHANGED,
      (env) => {
        if (env.payload.category === 'B' && !env.payload.protectionApplied) {
          contextSync.invalidateProjectBoundContexts(env.payload.projectId, env.payload.summary || env.payload.reason, false, env.occurredAt)
        }
      },
      { subscriberId: 'project-context' },
    )
    deps.bus.subscribeDomainEvent<{
      protectionApplied?: boolean, scope: string, category: string, assistantId?: string, channelId?: string,
      summary?: string, reason: string, disabledSkillIds: string[], changedSkillIds: string[],
    }>(
      DOMAIN_EVENT_TYPES.BOT_CONTEXT_MUTATED,
      (env) => {
        const evt = env.payload
        if (evt.scope === 'personal' && evt.category === 'B' && evt.assistantId && !evt.protectionApplied) {
          contextSync.invalidatePersonalSoloChats(evt.assistantId, evt.summary || evt.reason)
        } else if (evt.scope === 'channel' && evt.category === 'B' && evt.channelId) {
          contextSync.invalidateChannelConversations(evt.channelId, evt.summary || evt.reason)
        } else if (evt.scope === 'skill' && evt.assistantId && (evt.disabledSkillIds.length || evt.changedSkillIds.length)) {
          contextSync.handleSkillChanges(evt.assistantId, evt.disabledSkillIds, evt.changedSkillIds)
        }
      },
      { subscriberId: 'context-sync' },
    )
    deps.bus.subscribeDomainEvent<{ kind: string, id: string, conversationIds?: string[], cleanupDelegations?: boolean }>(
      DOMAIN_EVENT_TYPES.BOT_ENTITY_LIFECYCLE,
      (env) => {
        const evt = env.payload
        if (evt.kind === 'assistant_archived' || evt.kind === 'assistant_deleted') {
          watchers.closeByTarget({ assistantId: evt.id, reason: evt.kind })
          if (evt.kind === 'assistant_deleted') {
            episodicLog.deleteByFilter({ assistantId: evt.id })
            handoff.deleteByOwner(evt.id)
            memoryEvolution.cleanupByTarget({ assistantId: evt.id })
            deps.guiControl.cleanupAssistantResources(evt.id)
            deps.artifactStore.deleteByOwner({ assistantId: evt.id })
          }
        } else if (evt.kind === 'channel_archived' || evt.kind === 'channel_deleted') {
          if (evt.kind === 'channel_deleted') {
            episodicLog.deleteByFilter({ channelId: evt.id })
            handoff.deleteByOwner(evt.id)
            if (evt.conversationIds?.length) memoryEvolution.cleanupByTarget({ conversationIds: evt.conversationIds })
            deps.artifactStore.deleteByOwner({ channelId: evt.id })
          }
        } else {
          watchers.closeByTarget({ conversationId: evt.id, reason: evt.kind })
          if (evt.kind === 'conversation_archived') void botDelegation.trees.archive(evt.id)
          if (evt.kind === 'conversation_deleted') {
            episodicLog.deleteByFilter({ conversationIds: [evt.id] })
            handoff.deleteByConversation(evt.id)
            memoryEvolution.cleanupByTarget({ conversationIds: [evt.id] })
            deps.artifactStore.deleteByOwner({ conversationId: evt.id })
            botDelegation.onParentConversationDeleted(evt.id, evt.cleanupDelegations === true)
          }
        }
      },
      { subscriberId: 'entity-lifecycle' },
    )
    return { watchers, overview }
  }

  const traceDiagnosis = new BotTraceDiagnosisService(
    deps.store.directory,
    (conversationId, jobId, viewer) => botRounds.trace(conversationId, jobId, viewer),
    (conversationId) => {
      try {
        const conv = botDirectoryRepo.find('botConversation', conversationId)
        return Boolean(conv && !conv.archivedAt && !conv.invalidatedAt && !conv.invalidReason)
      } catch {
        return false
      }
    },
    deps.openUiModelPort,
  )

  const botExternalRequests = new BotExternalRequests(
    deps.workbench,
    botsAdmin,
    botRounds,
    id => deps.delivery().receiptsForJob(id),
  )

  return {
    botDirectoryRepo, botMemoryRepo, chatMedia, bots, botsAdmin, botRounds, botDelegation, botMatters,
    botExternalRequests, traceDiagnosis, memoryFacts, episodicLog, contextSync, handoff, memoryEvolution,
    botSearch, queuedNotes, cognitiveReviews, conversationalSetup, structuredInputs, setupGuide, setupScenarios,
    mrReviewDrafts,
    migratePersonalMemory: (archive?: Parameters<typeof migratePersonalMemory>[2]) => migratePersonalMemory(deps.store, contextSync, archive),
    createWatchersAndOverview,
  }
}

export { preparePersonalMemoryUpgrade } from './infrastructure/migrate-personal-memory.js'
