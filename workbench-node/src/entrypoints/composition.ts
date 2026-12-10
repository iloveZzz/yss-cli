import { relative, sep } from 'node:path'
import { AsyncIoHealthProbe, type AsyncIoProbeOptions } from '../adapters/health/async-io-probe.js'
import { BotBaselineMetricsService } from '../contexts/delivery-autonomy/index.js'
import { BotCognitiveReviewService } from '../contexts/bot-cognition/index.js'
import { BotContextSyncService } from '../bot-context-sync.js'
import {
  BotConversationalSetupService,
  BotDirectoryRepository,
  BotMemoryRepository,
  BotOverviewReadModel,
  BotTraceDiagnosisService,
  ChatMediaStore,
  createWatcherTargetCallbacks,
} from '../contexts/bot-cognition/index.js'
import {
  asDeliveryTask,
  currentScope,
  DELIVERY_TASK_KIND,
  DeliveryRepository,
  MandateRepository,
  QueueRepository,
} from '../contexts/delivery-autonomy/index.js'
import { GuiControlService, OrphanGcService, SandboxLeaseRepository } from '../contexts/execution-sandbox/index.js'
import { SpecGovernanceRepository } from '../contexts/spec-governance/index.js'
import { command, TeamForgeRepository, teamRepositoryIdentity } from '../contexts/team-forge/index.js'
import { JobLedgerRepository } from '../kernel/storage/job-ledger-repository.js'
import { OpenUiSettingsRepository } from '../kernel/storage/openui-settings-repository.js'
import { createOpenUiModelPort } from './openui-model-adapter.js'
import { BotCoordinatorMandateService } from '../contexts/delivery-autonomy/index.js'
import { BotDeliveryService } from '../bot-delivery.js'
import { BotEpisodicLogService } from '../contexts/bot-cognition/index.js'
import { BotHandoffService } from '../bot-handoff.js'
import { BotL1DraftService } from '../contexts/delivery-autonomy/index.js'
import { BotMandateService } from '../bot-mandate.js'
import { BotMemoryEvolutionService } from '../bot-memory-evolution.js'
import { BotMemoryFactsService } from '../contexts/bot-cognition/index.js'
import { BotOverviewService } from '../bot-overview.js'
import { BotQueuedNotesService } from '../contexts/bot-cognition/index.js'
import { BotSearchService } from '../bot-search.js'
import { BotSetupGuideService } from '../bot-setup-guide.js'
import { BotStructuredInputService } from '../contexts/bot-cognition/index.js'
import { BotTeamBridgeService } from '../bot-team-bridge.js'
import { BotWatcherService } from '../contexts/bot-cognition/index.js'
import {
  AgentRuntimeRegistry,
  isPiAgentHost,
  PiRuntimeManager,
  setDefaultAgentRuntimeRegistry,
  type AgentRuntimeRegistryOptions,
} from '../contexts/agent-runtime/index.js'
import { recordedJob, terminalJobStatus } from '../kernel/storage/history.js'
import { WorkbenchViews } from '../contexts/spec-governance/index.js'
import { EngineeringService } from '../engineering.js'
import { ForgeReads } from '../contexts/team-forge/index.js'
import {
  DOMAIN_EVENT_TYPES,
} from '../kernel/ports/cross-context-ports.js'
import { DomainEventBus } from '../kernel/runtime/event-bus.js'
import { UnitOfWork } from '../kernel/storage/unit-of-work.js'
import { BotHomeService } from '../contexts/bot-cognition/index.js'
import { BotRoundsService } from '../local-bot-rounds.js'
import { LocalBotsAdmin } from '../contexts/bot-cognition/index.js'
import { LocalBots } from '../local-bots.js'
import { LocalDrafts } from '../contexts/spec-governance/index.js'
import { LocalExternal } from '../local-external.js'
import { LocalRunActivities } from '../kernel/storage/local-run-activities.js'
import { createIsolatedReadOnlyTriageAnalyzer, MrTriageService } from '../mr-triage.js'
import { sha256, WorkbenchError } from '../protocol.js'
import { CapabilityPolicy, type PlatformIdentity } from '../runtime/capability-policy.js'
import { ScopedVerifierService } from '../contexts/execution-sandbox/index.js'
import {
  SpecClausesService,
  SpecPortfolioAnalysisService,
  SpecReadModel,
  type ProjectedProgressSummary,
  type TeamProgressResolution,
  type TeamProgressResolver,
} from '../contexts/spec-governance/index.js'
import { createWorkbenchRepositories } from '../storage/repositories/index.js'
import { type WorkbenchStore } from '../store.js'
import { UnifiedQueueService, type StoredQueueItem } from '../contexts/delivery-autonomy/index.js'
import { WorkbenchWiki } from '../contexts/spec-governance/index.js'
import { Workbench } from '../contexts/spec-governance/index.js'

export interface ComposeWorkbenchOptions {
  readonly healthProbe?: AsyncIoProbeOptions
  readonly platform?: PlatformIdentity
  readonly agentRuntimes?: AgentRuntimeRegistryOptions
}

/**
 * Three-way cross-context composition root (FR-03 / AC-03):
 * - Type A: Synchronous pre-write guards / read queries (BeforeResumePolicy, TriageFreshnessQuery, ProjectWriteClaim)
 * - Type B: Same-transaction atomic cross-aggregate flip (Wave 2 FR-04.2 `markTeamPendingReportsReviewInTx`)
 * - Type C: UnitOfWork post-commit strongly-typed domain events via `DomainEventBus`
 */
export function composeWorkbenchServices(store: WorkbenchStore, options: ComposeWorkbenchOptions = {}) {
  const workbench = new Workbench(store)
  const specReads = new SpecReadModel(workbench)
  const wiki = new WorkbenchWiki(workbench)
  const forgeReads = new ForgeReads(store)
  const drafts = new LocalDrafts(workbench)
  const external = new LocalExternal(workbench)
  const bus = new DomainEventBus()
  const unitOfWork = new UnitOfWork(store, bus)
  const capabilities = new CapabilityPolicy(options.platform)
  const repositories = createWorkbenchRepositories(store)
  const jobLedger = new JobLedgerRepository(store)
  const specGovernance = new SpecGovernanceRepository(store, workbench)
  const deliveryRepo = new DeliveryRepository(store)
  const mandateRepo = new MandateRepository(store)
  const queueRepo = new QueueRepository(store)
  const botDirectoryRepo = new BotDirectoryRepository(store)
  const botMemoryRepo = new BotMemoryRepository(store)
  const teamForgeRepo = new TeamForgeRepository(store, forgeReads)
  const sandboxLeaseRepo = new SandboxLeaseRepository(store)
  const agentRuntimes = new AgentRuntimeRegistry(capabilities, options.agentRuntimes)
  setDefaultAgentRuntimeRegistry(agentRuntimes)
  const openUiSettingsRepo = new OpenUiSettingsRepository(store)
  const openUiModelPort = createOpenUiModelPort(store.directory, agentRuntimes, openUiSettingsRepo)

  const health = new AsyncIoHealthProbe({
    ...options.healthProbe,
    onTransition: (next, previous, snapshot) => {
      bus.emit('health', { aggregateId: 'health' })
      options.healthProbe?.onTransition?.(next, previous, snapshot)
    },
  })

  // Core services (zero manual bus.emit callbacks needed for DB writes — UnitOfWork emits post-commit!)
  const delivery = new BotDeliveryService(workbench)
  const verifiers = new ScopedVerifierService(workbench)
  const guiControl = new GuiControlService({
    dataDir: store.directory,
  })
  const queue = new UnifiedQueueService(
    store,
    undefined,
    (item) => {
      unitOfWork.publishNow({
        type: DOMAIN_EVENT_TYPES.QUEUE_ITEM_TRANSITIONED,
        aggregateId: item.id,
        projectId: item.projectId ?? undefined,
        payload: { item },
      })
    },
    sandboxLeaseRepo,
  )
  const engineering = new EngineeringService(store, queue, () => {})
  const mandates = new BotMandateService(workbench, delivery, verifiers, queue)
  const teamBridge = new BotTeamBridgeService(workbench, delivery)
  const createTeamProgressResolver = (): TeamProgressResolver => {
    let lastLoadedAt = 0
    let lastDigest = ''
    let failedReason: string | null = null
    let projectsAvailable = false
    let knownTeamRepos = new Set<string>()
    let itemsByRepoPath = new Map<string, ProjectedProgressSummary>()
    const repoIdentityCache = new Map<string, { repo: string, prefix: string } | null>()

    const mapStatus = (raw: unknown): ProjectedProgressSummary['status'] => {
      if (raw === 'done' || raw === 'closed') return 'done'
      if (raw === 'canceled' || raw === 'cancelled') return 'canceled'
      if (raw === 'blocked') return 'blocked'
      if (raw === 'doing' || raw === 'inProgress' || raw === 'active') return 'doing'
      return 'todo'
    }

    const computeDigest = () => sha256(JSON.stringify({
      failedReason,
      projectsAvailable,
      knownTeamRepos: [...knownTeamRepos].sort(),
      items: [...itemsByRepoPath.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    }))

    return {
      async refresh(fresh = false, signal?: AbortSignal) {
        if (!teamBridge.team.configured()) {
          failedReason = null
          projectsAvailable = false
          knownTeamRepos = new Set()
          itemsByRepoPath = new Map()
          const nextDigest = computeDigest()
          const changed = nextDigest !== lastDigest
          lastDigest = nextDigest
          return changed
        }
        if (!fresh && lastLoadedAt && performance.now() - lastLoadedAt < 2500) return false
        const activeSignal = signal ?? new AbortController().signal
        // Resolve repository identities & monorepo subdir prefixes for active registered projects
        for (const project of store.rows('projects')) {
          if (project.active !== true) continue
          const root = String(project.rootPath)
          if (!fresh && repoIdentityCache.has(root)) continue
          try {
            const [topOut, remoteOut] = await Promise.all([
              command('git', ['-C', root, 'rev-parse', '--show-toplevel'], activeSignal),
              command('git', ['-C', root, 'remote', 'get-url', '--all', 'origin'], activeSignal),
            ])
            const repositories = remoteOut.code === 0
              ? [...new Set(remoteOut.stdout.trim().split('\n').map(teamRepositoryIdentity).filter((v): v is string => !!v))]
              : []
            if (repositories.length === 1 && topOut.code === 0) {
              const prefix = relative(topOut.stdout.trim(), root).split(sep).filter(Boolean).join('/')
              repoIdentityCache.set(root, { repo: repositories[0], prefix })
            } else {
              repoIdentityCache.set(root, null)
            }
          } catch {
            repoIdentityCache.set(root, null)
          }
        }
        // Discover team project repositories (online or cached) so non-team repos never get wiped out on outage
        try {
          const projectList = await teamBridge.team.projects()
          const nextKnown = new Set<string>()
          for (const item of projectList.value.items) {
            for (const repo of item.repositories) nextKnown.add(repo)
          }
          knownTeamRepos = nextKnown
          projectsAvailable = true
        } catch {
          if (knownTeamRepos.size === 0) projectsAvailable = false
        }
        try {
          const result = await teamBridge.team.list('') as {
            freshness: 'online' | 'cached'
            readAt: string
            value: {
              items?: Array<{
                source?: { kind?: string, repository?: string, path?: string }
                round?: {
                  id: string
                  revision: number
                  goalVersion: string
                  status: string
                  acceptance?: { passed: number, total: number }
                  stages?: Array<{ stage: string, completed: number, total: number }>
                  blockers?: string[]
                } | null
              }>
            }
          }
          const next = new Map<string, ProjectedProgressSummary>()
          for (const item of result.value.items ?? []) {
            if (item.source?.repository) knownTeamRepos.add(item.source.repository)
            if (!item.round || item.source?.kind !== 'file' || !item.source.repository || !item.source.path) continue
            const status = mapStatus(item.round.status)
            const stages = (item.round.stages ?? [])
              .filter((s): s is { stage: ProjectedProgressSummary['stages'][number]['stage'], completed: number, total: number } =>
                ['research', 'analysis', 'spec', 'prototype', 'handoff', 'implementation', 'verification', 'delivery'].includes(s.stage))
              .map(s => ({
                stage: s.stage,
                progress: (s.total === 0 ? 'skipped' : s.completed >= s.total ? 'done' : s.completed > 0 ? 'doing' : 'todo') as ProjectedProgressSummary['stages'][number]['progress'],
              }))
            const primaryStage = status === 'done' || status === 'canceled'
              ? 'delivery'
              : (stages.find(s => s.progress !== 'done' && s.progress !== 'skipped')?.stage ?? 'implementation')
            const blocker = item.round.blockers?.[0] ?? ''
            const summaryCore = {
              sourceKind: 'team' as const,
              goalVersion: item.round.goalVersion,
              primaryStage,
              status,
              validity: (result.freshness === 'online' ? 'current' : 'unverified') as ProjectedProgressSummary['validity'],
              attention: result.freshness === 'online' ? [] : ['unverified'],
              summary: result.freshness === 'online' ? '团队轮次' : '团队轮次（离线缓存）',
              blocker,
              nextAction: blocker || '',
              lastVerifiedAt: result.readAt,
              hasOverride: false,
              materialReview: false,
              activeStages: [primaryStage],
              stages,
              acceptance: item.round.acceptance
                ? { passed: item.round.acceptance.passed, total: item.round.acceptance.total, items: [] }
                : undefined,
              teamFreshness: result.freshness,
              teamReadAt: result.readAt,
            }
            next.set(`${item.source.repository}::${item.source.path}`, {
              ...summaryCore,
              evidenceDigest: sha256(JSON.stringify(summaryCore)),
            })
          }
          itemsByRepoPath = next
          failedReason = null
          lastLoadedAt = performance.now()
        } catch (cause) {
          failedReason = cause instanceof Error ? cause.message : '团队服务查询失败且无有效缓存。'
          itemsByRepoPath = new Map()
          lastLoadedAt = performance.now()
        }
        const nextDigest = computeDigest()
        const changed = nextDigest !== lastDigest
        lastDigest = nextDigest
        return changed
      },
      resolve(projectRoot: string, sourcePath: string): TeamProgressResolution {
        if (!teamBridge.team.configured()) return { kind: 'none' }
        const info = repoIdentityCache.get(projectRoot)
        if (!info) return { kind: 'none' }
        if (failedReason) {
          if (projectsAvailable) {
            return knownTeamRepos.has(info.repo)
              ? { kind: 'unavailable', reason: failedReason }
              : { kind: 'none' }
          }
          return { kind: 'unavailable', reason: failedReason, unconfirmedMembership: true }
        }
        const fullPath = info.prefix ? `${info.prefix}/${sourcePath}` : sourcePath
        const match = itemsByRepoPath.get(`${info.repo}::${fullPath}`)
        return match ? { kind: 'projected', progress: match } : { kind: 'none' }
      },
    }
  }
  specReads.setTeamResolver(createTeamProgressResolver())
  const specClauses = new SpecClausesService(workbench, specReads, teamBridge.team, {
    resolveRepoIdentity: async (root, signal) => {
      const activeSignal = signal ?? new AbortController().signal
      const [topOut, remoteOut] = await Promise.all([
        command('git', ['-C', root, 'rev-parse', '--show-toplevel'], activeSignal),
        command('git', ['-C', root, 'remote', 'get-url', '--all', 'origin'], activeSignal),
      ])
      const repos = remoteOut.code === 0
        ? [...new Set(remoteOut.stdout.trim().split('\n').map(line => teamRepositoryIdentity(line)).filter((v): v is string => typeof v === 'string' && v.length > 0))]
        : []
      if (repos.length !== 1 || topOut.code !== 0) return null
      return { repo: repos[0]!, prefix: relative(topOut.stdout.trim(), root).split(sep).filter(Boolean).join('/') }
    },
    listLocalDeliveriesForSpec: (specId) => {
      const out = []
      for (const raw of deliveryRepo.list(DELIVERY_TASK_KIND)) {
        const task = asDeliveryTask(raw)
        if (!task || task.source.specId !== specId) continue
        if (task.teamBinding?.mode === 'teamBound') continue
        let scopedItemIds: string[] = []
        try {
          const scope = currentScope(task)
          scopedItemIds = [...new Set([...scope.items.map(i => i.id), ...scope.draft.items])]
        } catch {
          continue
        }
        const latestFreeze = task.freezes[task.freezes.length - 1]
        out.push({
          id: task.id,
          status: task.status,
          sourceVersion: String(task.source.version ?? ''),
          scopedItemIds,
          latestFreezeId: latestFreeze?.id ?? null,
          evidences: task.evidences.map(ev => ({
            itemId: ev.input.itemId,
            frozenId: ev.frozenId,
            outcome: ev.input.outcome,
            method: ev.input.method,
            observation: ev.input.observation,
          })),
          receipts: task.receipts.map(r => ({
            frozenId: r.frozen.id,
            items: r.items,
            passed: r.passed,
            operator: r.operator,
            reason: r.reason,
          })),
        })
      }
      return out
    },
  })
  const triage = new MrTriageService(workbench, delivery, undefined, {
    analyzer: createIsolatedReadOnlyTriageAnalyzer({ dataDir: store.directory }),
  })
  const l1Drafts = new BotL1DraftService(store)

  // Type B: Same-transaction atomic flip for Wave 2 FR-04.2 (never downgraded to post-commit event!)
  const coordinatorMandates = new BotCoordinatorMandateService(
    store,
    workbench,
    (deliveryId, reason) => { teamForgeRepo.markTeamPendingReportsReviewInTx(deliveryId, reason) },
    {
      queue,
      verifiers,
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
            maxRounds: child.budget.maxRounds,
            verifierTimeoutMs: 10 * 60 * 1000,
            maxActiveDurationMs: child.budget.maxActiveDurationMs,
            sameErrorThreshold: 3,
          },
          acknowledgeExistingChanges: false,
          autoReview: { enabled: false },
          triageSource: null,
          upstreamFreezeSummaries,
        })
        return { mandateId: out.mandate.id }
      },
    },
  )

  let botRoundsRef: BotRoundsService | null = null
  const chatMedia = new ChatMediaStore(store.directory)
  const bots = new LocalBots(workbench, (convId, reqId) => botRoundsRef?.isPendingRequest(convId, reqId) ?? false)
  bots.setChatMedia(chatMedia)
  const botsAdmin = new LocalBotsAdmin(workbench, bots)
  const botRounds = new BotRoundsService(
    workbench,
    bots,
    botsAdmin,
    undefined,
    jobId => delivery.cancelJob(jobId),
  )
  botRounds.setChatMedia(chatMedia)
  botRoundsRef = botRounds

  const memoryFacts = new BotMemoryFactsService(store)
  const episodicLog = new BotEpisodicLogService(store)
  const contextSync = new BotContextSyncService(store)
  const handoff = new BotHandoffService(store, contextSync, {
    isStalled: () => health.snapshot().status === 'stalled',
    isConversationBusy: convId => botRounds.isConversationBusy(convId),
  })
  const memoryEvolution = new BotMemoryEvolutionService(store, memoryFacts, botsAdmin, contextSync, {
    isStalled: () => health.snapshot().status === 'stalled',
    isConversationBusy: convId => botRounds.isConversationBusy(convId),
  })
  const botSearch = new BotSearchService(store, bots)
  const queuedNotes = new BotQueuedNotesService(store)
  const watchers = new BotWatcherService(
    store,
    createWatcherTargetCallbacks({
      botDirectory: botDirectoryRepo,
      bots,
      botRounds,
      contextSync,
      queuedNotes,
      triage,
      delivery,
      l1Drafts,
      teamBridge,
    }),
    l1Drafts,
  )
  const cognitiveReviews = new BotCognitiveReviewService(store, {
    isStalled: () => health.snapshot().status === 'stalled',
    isL1DraftPending: (draftId) => {
      try {
        const d = l1Drafts.get(draftId)
        return d.status === 'pendingReview'
          ? { ok: true }
          : { ok: false, reason: `L1-Draft 已处于 ${d.status} 状态。` }
      } catch {
        return { ok: false, reason: '找不到有效的 L1-Draft 草稿。' }
      }
    },
  })
  const baselineMetrics = new BotBaselineMetricsService(store)
  const structuredInputs = new BotStructuredInputService(store)
  const conversationalSetup = new BotConversationalSetupService(workbench, {
    memoryFacts,
    inFlightChecker: {
      hasAssistantInFlight: assistantId => botRounds.hasAssistantInFlight(assistantId),
      hasChannelInFlight: channelId => botRounds.hasChannelInFlight(channelId),
    },
  })
  const setupGuide = new BotSetupGuideService(store, conversationalSetup, structuredInputs)

  // Type A: Synchronous pre-write guards & direct ports
  delivery.setTeamBridge(teamBridge)
  mandates.setTeamBridge(teamBridge)
  delivery.setProjectWriteClaimAcquirer((rootPath, title) => queue.acquireImmediateWrite(rootPath, title))
  botRounds.setProjectWriteClaimAcquirer((rootPath, title) => queue.acquireImmediateWrite(rootPath, title))
  queue.setBeforeResumeHook((item, resumeOpts) => mandates.verifyBeforeQueueResume(item, resumeOpts))
  mandates.setTriageFreshnessChecker((deliveryId, source, specDigest) =>
    triage.verifyTriageSourceFresh(deliveryId, source, specDigest),
  )
  l1Drafts.setMandateIssuer(async (params) => {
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
  triage.setL1DraftSink(l1Drafts)
  teamBridge.setL1DraftSink(l1Drafts)

  // Read-only memory/context ports wired into cognition & delivery consumers
  botsAdmin.setMemoryFacts(memoryFacts)
  botRounds.setMemoryFacts(memoryFacts)
  botRounds.setContextSync(contextSync)
  botRounds.setEpisodicLog(episodicLog)
  botRounds.setHandoff(handoff)
  botRounds.setBotSearch(botSearch)
  botRounds.setHomeWorkspace(new BotHomeService(workbench, specReads))
  botRounds.setGuiControl(guiControl)
  botRounds.setQueuedNotes(queuedNotes)
  botRounds.setConversationalSetup(conversationalSetup)
  botRounds.setStructuredInputs(structuredInputs)
  delivery.setMemoryFacts(memoryFacts)
  delivery.setEpisodicLog(episodicLog)
  delivery.setBotSearch(botSearch)
  mandates.setMemoryFacts(memoryFacts)
  mandates.setEpisodicLog(episodicLog)
  mandates.setBotSearch(botSearch)
  mandates.setQueuedNotes(queuedNotes)

  // Type B (Same-Transaction): Manual config snapshot records committed atomically inside botsAdmin's commitEffects
  botsAdmin.setManualConfigSnapshotHook((targetKind, targetId, beforeObject, beforeOptions, summary) =>
    conversationalSetup.recordManualSnapshot(targetKind, targetId, beforeObject, beforeOptions, summary),
  )

  // Type C: Strongly-typed DomainEventBus subscriptions (isolated error handling, zero circular callbacks!)
  bus.subscribeDomainEvent<{ item: StoredQueueItem }>(
    DOMAIN_EVENT_TYPES.QUEUE_ITEM_TRANSITIONED,
    (env) => { mandates.syncFromQueueItem(env.payload.item) },
  )
  bus.subscribeDomainEvent<{ mandate: Parameters<typeof coordinatorMandates.syncFromChildMandate>[0], cycle: Parameters<typeof coordinatorMandates.syncFromChildMandate>[1], frozenOid: string | null }>(
    DOMAIN_EVENT_TYPES.MANDATE_SETTLED,
    async (env) => {
      await coordinatorMandates.syncFromChildMandate(env.payload.mandate, env.payload.cycle, env.payload.frozenOid)
    },
  )
  bus.subscribeDomainEvent<{ conversationId: string, reason: string }>(
    DOMAIN_EVENT_TYPES.BOT_CONVERSATION_INVALIDATED,
    (env) => {
      queuedNotes.cancelForCategoryB(env.payload.conversationId, env.payload.reason)
      watchers.closeByTarget({
        conversationId: env.payload.conversationId,
        reason: '原会话上下文已失效，请新建干净会话后按需重设',
      })
      handoff.onCategoryBInvalidated(env.payload.conversationId, env.payload.reason)
      episodicLog.excludeConversationFromBriefs(env.payload.conversationId)
    },
  )
  bus.subscribeDomainEvent<{ projectId: string, reason: string }>(
    DOMAIN_EVENT_TYPES.BOT_PROJECT_INVALIDATED,
    (env) => {
      delivery.invalidatePreparedAttemptsForProject(env.payload.projectId, env.payload.reason)
      mandates.suspendRunningForProjectCategoryB(env.payload.projectId, env.payload.reason)
    },
  )
  bus.subscribeDomainEvent<{ category: string, projectId: string, summary?: string, reason: string }>(
    DOMAIN_EVENT_TYPES.BOT_PROJECT_FACT_CHANGED,
    (env) => {
      if (env.payload.category === 'B') {
        contextSync.invalidateProjectBoundContexts(env.payload.projectId, env.payload.summary || env.payload.reason)
      }
    },
  )
  bus.subscribeDomainEvent<{
    scope: string
    category: string
    assistantId?: string
    channelId?: string
    summary?: string
    reason: string
    disabledSkillIds: string[]
    changedSkillIds: string[]
  }>(
    DOMAIN_EVENT_TYPES.BOT_CONTEXT_MUTATED,
    (env) => {
      const evt = env.payload
      if (evt.scope === 'personal' && evt.category === 'B' && evt.assistantId) {
        contextSync.invalidatePersonalSoloChats(evt.assistantId, evt.summary || evt.reason)
      } else if (evt.scope === 'channel' && evt.category === 'B' && evt.channelId) {
        contextSync.invalidateChannelConversations(evt.channelId, evt.summary || evt.reason)
      } else if (evt.scope === 'skill' && evt.assistantId && (evt.disabledSkillIds.length || evt.changedSkillIds.length)) {
        contextSync.handleSkillChanges(evt.assistantId, evt.disabledSkillIds, evt.changedSkillIds)
      }
    },
  )
  bus.subscribeDomainEvent<{ kind: string, id: string, conversationIds?: string[] }>(
    DOMAIN_EVENT_TYPES.BOT_ENTITY_LIFECYCLE,
    (env) => {
      const evt = env.payload
      if (evt.kind === 'assistant_archived' || evt.kind === 'assistant_deleted') {
        watchers.closeByTarget({ assistantId: evt.id, reason: evt.kind })
        if (evt.kind === 'assistant_deleted') {
          episodicLog.deleteByFilter({ assistantId: evt.id })
          handoff.deleteByOwner(evt.id)
          memoryEvolution.cleanupByTarget({ assistantId: evt.id })
          guiControl.cleanupAssistantResources(evt.id)
          chatMedia.deleteByOwner({ assistantId: evt.id })
        }
      } else if (evt.kind === 'channel_archived' || evt.kind === 'channel_deleted') {
        if (evt.kind === 'channel_deleted') {
          episodicLog.deleteByFilter({ channelId: evt.id })
          handoff.deleteByOwner(evt.id)
          if (evt.conversationIds?.length) {
            memoryEvolution.cleanupByTarget({ conversationIds: evt.conversationIds })
          }
          guiControl.mediaStore.deleteByOwner({ channelId: evt.id })
          chatMedia.deleteByOwner({ channelId: evt.id })
        }
      } else {
        watchers.closeByTarget({ conversationId: evt.id, reason: evt.kind })
        if (evt.kind === 'conversation_deleted') {
          episodicLog.deleteByFilter({ conversationIds: [evt.id] })
          handoff.deleteByConversation(evt.id)
          memoryEvolution.cleanupByTarget({ conversationIds: [evt.id] })
          guiControl.mediaStore.deleteByOwner({ conversationId: evt.id })
          chatMedia.deleteByOwner({ conversationId: evt.id })
        }
      }
    },
  )
  // Publish domain events from producer hooks onto DomainEventBus
  mandates.setOnMandateSettled(async (mandate, cycle, frozenOid) => {
    unitOfWork.publishNow({
      type: DOMAIN_EVENT_TYPES.MANDATE_SETTLED,
      aggregateId: mandate.id,
      projectId: mandate.implement.projectId,
      payload: { mandate, cycle, frozenOid },
    })
  })
  contextSync.setCallbacks({
    onConversationInvalidated: (convId, reason) => {
      unitOfWork.publishNow({
        type: DOMAIN_EVENT_TYPES.BOT_CONVERSATION_INVALIDATED,
        aggregateId: convId,
        payload: { conversationId: convId, reason },
      })
    },
    onProjectInvalidated: (projectId, reason) => {
      unitOfWork.publishNow({
        type: DOMAIN_EVENT_TYPES.BOT_PROJECT_INVALIDATED,
        aggregateId: projectId,
        projectId,
        payload: { projectId, reason },
      })
    },
  })
  memoryFacts.setOnProjectFactChange((evt) => {
    unitOfWork.publishNow({
      type: DOMAIN_EVENT_TYPES.BOT_PROJECT_FACT_CHANGED,
      aggregateId: evt.projectId,
      projectId: evt.projectId,
      payload: evt,
    })
  })
  botsAdmin.setContextMutationHook((evt) => {
    const aggregateId = evt.scope === 'channel' ? evt.channelId : evt.assistantId
    unitOfWork.publishNow({
      type: DOMAIN_EVENT_TYPES.BOT_CONTEXT_MUTATED,
      aggregateId: aggregateId || 'global',
      payload: evt,
    })
  })
  botsAdmin.setLifecycleEventHook((evt) => {
    unitOfWork.publishNow({
      type: DOMAIN_EVENT_TYPES.BOT_ENTITY_LIFECYCLE,
      aggregateId: evt.id,
      payload: evt,
    })
  })

  const orphanGc = new OrphanGcService(store.directory)

  const overviewService = new BotOverviewService(
    store, bots, delivery, mandates, queue, triage, l1Drafts, coordinatorMandates,
    watchers, cognitiveReviews, memoryFacts, queuedNotes, verifiers,
  )
  const overview = new BotOverviewReadModel(overviewService)
  bus.onAny(() => { overview.invalidate() })
  const runActivity = new LocalRunActivities(workbench)
  const views = new WorkbenchViews()
  const piManager = new PiRuntimeManager({
    dataDir: store.directory,
    hasBlockingPiBotJobs: () => {
      let count = 0
      for (const row of store.extensionRows('job')) {
        const job = recordedJob(row)
        const status = String(job.status ?? '')
        if (terminalJobStatus(status)) continue
        const sel = job.agentSelection && typeof job.agentSelection === 'object'
          ? (job.agentSelection as Record<string, unknown>)
          : null
        if (isPiAgentHost(job.agentHost) || isPiAgentHost(sel?.host)) {
          count += 1
        }
      }
      for (const row of store.extensionRows('botDelivery')) {
        if (row.pendingRequest != null) count += 1
      }
      for (const row of store.extensionRows('botQueuedNote')) {
        if (row.status === 'queued' || row.status === 'dispatching') count += 1
      }
      for (const row of store.extensionRows('botMandate')) {
        if (row.status === 'running' || row.status === 'pausing') count += 1
      }
      return {
        blocked: count > 0,
        count,
        reason: count > 0
          ? `当前存在 ${count} 项运行中、待答复、排队中或待核对的 Pi 相关作业，请待作业结束后再执行此操作。`
          : null,
      }
    },
    onJobChanged: (job) => {
      bus.emit('job', { jobId: job.id, aggregateId: job.id })
    },
  })

  return {
    dataDir: store.directory,
    databaseId: store.databaseId,
    jobLedger,
    specGovernance,
    deliveryRepo,
    mandateRepo,
    queueRepo,
    botDirectoryRepo,
    botMemoryRepo,
    teamForgeRepo,
    sandboxLeaseRepo,
    orphanGc,
    workbench,
    specReads,
    specClauses,
    portfolioAnalysis: new SpecPortfolioAnalysisService(
      store.directory,
      store.databaseId,
      specClauses,
      specGovernance,
      openUiModelPort,
    ),
    wiki,
    forgeReads,
    drafts,
    external,
    bus,
    unitOfWork,
    capabilities,
    repositories,
    agentRuntimes,
    openUiSettingsRepo,
    openUiModelPort,
    piManager,
    guiControl,
    chatMedia,
    health,
    bots,
    botsAdmin,
    botRounds,
    traceDiagnosis: new BotTraceDiagnosisService(
      store.directory,
      (conversationId, jobId, viewer) => botRounds.trace(conversationId, jobId, viewer),
      (conversationId) => {
        try {
          const conv = botDirectoryRepo.find('botConversation', conversationId)
          return Boolean(conv && !conv.archivedAt && !conv.invalidatedAt && !conv.invalidReason)
        } catch {
          return false
        }
      },
      openUiModelPort,
    ),
    delivery,
    verifiers,
    queue,
    engineering,
    mandates,
    teamBridge,
    triage,
    l1Drafts,
    coordinatorMandates,
    baselineMetrics,
    watchers,
    queuedNotes,
    cognitiveReviews,
    memoryFacts,
    episodicLog,
    contextSync,
    handoff,
    memoryEvolution,
    botSearch,
    conversationalSetup,
    structuredInputs,
    setupGuide,
    overview,
    runActivity,
    views,
  }
}
