import type { Request, RequestHandler } from 'express'
import type { AgentRuntimeRegistry, PiRuntimeManager } from '../../contexts/agent-runtime/index.js'
import type { AsyncIoHealthProbe, RuntimeHealthSnapshot } from '../../adapters/health/async-io-probe.js'
import type { BotBaselineMetricsService } from '../../contexts/delivery-autonomy/index.js'
import type { BotCognitiveReviewService } from '../../contexts/bot-cognition/index.js'
import type {
  BotContextSyncService,
  BotConversationalSetupService,
  BotDelegationService,
  ChannelMatterRuntime,
  BotExternalRequests,
  BotHandoffService,
  BotMemoryEvolutionService,
  BotOverviewReadModel,
  BotOverviewSnapshot,
  BotRoundsService,
  BotSearchService,
  BotSetupGuideService,
  BotTraceDiagnosisService,
  LocalBots,
  SetupScenarioService,
} from '../../contexts/bot-cognition/index.js'
import type { ChatMediaStore } from '../../contexts/capability-tools/index.js'
import type {
  AutomationService,
  BotCoordinatorMandateService,
  BotDeliveryService,
  BotL1DraftService,
  BotMandateService,
  DeliveryRepository,
  QueueRepository,
} from '../../contexts/delivery-autonomy/index.js'
import type { GuiControlService, OrphanGcService } from '../../contexts/execution-sandbox/index.js'
import type { LocalExternal, SpecGovernanceRepository } from '../../contexts/spec-governance/index.js'
import type {
  BotTeamBridgeService,
  MrTriageService,
  TeamForgeRepository,
  TeamOverviewContext,
} from '../../contexts/team-forge/index.js'
import type { JobLedgerPort } from '../../kernel/storage/job-ledger-repository.js'
import type { MobileControlService } from '../../kernel/mobile/mobile-control-service.js'
import type { OpenUiSettingsRepository } from '../../kernel/storage/openui-settings-repository.js'
import type { OpenUiModelPortAdapter } from '../../entrypoints/openui-model-adapter.js'
import type { BotEpisodicLogService } from '../../contexts/bot-cognition/index.js'
import type { BotMemoryFactsService } from '../../contexts/bot-cognition/index.js'
import type { BotQueuedNotesService } from '../../contexts/bot-cognition/index.js'
import type { BotStructuredInputService } from '../../contexts/bot-cognition/index.js'
import type { BotMrReviewDraftService, BotWatcherService } from '../../contexts/bot-cognition/index.js'
import type { WorkbenchViews } from '../../contexts/spec-governance/index.js'
import type { ForgeReads } from '../../contexts/team-forge/index.js'
import type { loadJobPreview } from '../../kernel/storage/job-preview.js'
import type { LocalBotsAdmin } from '../../contexts/bot-cognition/index.js'
import type { LocalDrafts } from '../../contexts/spec-governance/index.js'
import type { LocalRunActivities } from '../../kernel/storage/local-run-activities.js'
import type { SessionInfo } from '../../protocol.js'
import type { WorkbenchHomeSummaryResponse } from '../../protocol/workbench-home.js'
import type { CapabilityPolicy } from '../../runtime/capability-policy.js'
import type { DomainEventBus } from '../../runtime/event-bus.js'
import type { ScopedVerifierService } from '../../contexts/execution-sandbox/index.js'
import type { SpecClausesService, SpecPortfolioAnalysisService, SpecReadModel } from '../../contexts/spec-governance/index.js'
import type { UnifiedQueueService } from '../../contexts/delivery-autonomy/index.js'
import type { WorkbenchWiki } from '../../contexts/spec-governance/index.js'
import type { Workbench } from '../../contexts/spec-governance/index.js'

export type SessionView =
  | {
      readonly kind: 'owner' | 'local' | 'dsh'
      readonly readOnly: boolean
      readonly specId?: string | null
      readonly jobId?: string | null
    }
  | {
      readonly kind: 'mobile'
      readonly readOnly: false
      readonly deviceId: string
      readonly deviceName: string
      readonly highPrivilege: boolean
      readonly specId?: null
      readonly jobId?: null
    }

export interface SourceStatePayload {
  revision: number
  changeSequence: number
  sourceVersions: Record<string, unknown>
  specVersions?: Record<string, string>
  specSyncSequence?: number
  specProjectVersions?: Record<string, number>
  jobsVersion: string
  activityVersions: unknown
  externalVersion: string
  readBasis: 'recorded'
  verification: 'current' | 'pending'
  projectionObservationId: number | null
  projectionRevision: number | null
  projectionVersion: string | null
  readAt: string
  runtimeHealth: RuntimeHealthSnapshot
}

/** Shared HTTP transport primitives required across route domains. */
export interface SharedHttpContext {
  readonly dataDir: string
  readonly health: AsyncIoHealthProbe
  readonly mobileControl: MobileControlService
  getSession(): SessionInfo | undefined
  isClosing(): boolean
  sessionView(authorization: string | undefined): SessionView | undefined
  assertActive(): void
  activeStream(authorization: string | undefined, localOnly?: boolean): boolean
  localRead(read: (request: Request, signal: AbortSignal) => Promise<unknown>): RequestHandler
}

/** Scoped route context for `spec-governance` routes (projects-specs, spec-portfolio-analysis, progress-pilot). */
export interface SpecRoutesContext extends SharedHttpContext {
  readonly specSync: import('../../contexts/spec-governance/index.js').SpecSyncService
  observationId(): number
  refreshProjection():number
  readonly teamBridge: BotTeamBridgeService
  readonly deliveryRepo: DeliveryRepository
  readonly workbench: Workbench
  readonly specReads: SpecReadModel
  readonly specClauses: SpecClausesService
  readonly specGovernance: SpecGovernanceRepository
  readonly portfolioAnalysis: SpecPortfolioAnalysisService
  readonly drafts: LocalDrafts
  readonly jobLedger: JobLedgerPort
  readonly runActivity: LocalRunActivities
  readonly delivery: BotDeliveryService
  readonly queue: UnifiedQueueService
}

/** Scoped route context for `bot-cognition` routes (setup, delegation, iteration, media, trace, bots-deliveries). */
export interface BotsRoutesContext extends SharedHttpContext {
  readonly deliveryRepo: DeliveryRepository
  readonly workbench: Workbench
  readonly agentRuntimes: AgentRuntimeRegistry
  readonly chatMedia: ChatMediaStore
  readonly guiControl: GuiControlService
  readonly bots: LocalBots
  readonly botsAdmin: LocalBotsAdmin
  readonly botExternalRequests: BotExternalRequests
  readonly botRounds: BotRoundsService
  readonly botDelegation: BotDelegationService
  readonly botMatters: ChannelMatterRuntime
  readonly traceDiagnosis: BotTraceDiagnosisService
  readonly delivery: BotDeliveryService
  readonly mandates: BotMandateService
  readonly l1Drafts: BotL1DraftService
  readonly baselineMetrics: BotBaselineMetricsService
  readonly watchers: BotWatcherService
  readonly mrReviewDrafts: BotMrReviewDraftService
  readonly queuedNotes: BotQueuedNotesService
  readonly cognitiveReviews: BotCognitiveReviewService
  readonly memoryFacts: BotMemoryFactsService
  readonly episodicLog: BotEpisodicLogService
  readonly handoff: BotHandoffService
  readonly memoryEvolution: BotMemoryEvolutionService
  readonly botSearch: BotSearchService
  readonly conversationalSetup: BotConversationalSetupService
  readonly structuredInputs: BotStructuredInputService
  readonly setupGuide: BotSetupGuideService
  readonly setupScenarios: SetupScenarioService
  readonly overview: BotOverviewReadModel<BotOverviewSnapshot, TeamOverviewContext>
  readonly teamBridge: BotTeamBridgeService
  readonly triage: MrTriageService
}

/** Scoped route context for `delivery-autonomy` routes (autonomy-phase2, mandates-queue). */
export interface DeliveryRoutesContext extends SharedHttpContext {
  readonly mandates: BotMandateService
  readonly queue: UnifiedQueueService
  readonly verifiers: ScopedVerifierService
  readonly l1Drafts: BotL1DraftService
  readonly coordinatorMandates: BotCoordinatorMandateService
  readonly automation: AutomationService
}

/** Scoped route context for `team-forge` & wiki routes (team, wiki-forge). */
export interface TeamRoutesContext extends SharedHttpContext {
  readonly specReads: SpecReadModel
  refreshProjection():number
  readonly workbench: Workbench
  readonly teamBridge: BotTeamBridgeService
  readonly teamForgeRepo: TeamForgeRepository
  readonly forgeReads: ForgeReads
  readonly external: LocalExternal
  readonly wiki: WorkbenchWiki
  readonly specGovernance: SpecGovernanceRepository
}

/** Scoped route context for `execution-sandbox` / `agent-runtime` capability routes (gui-control, pi-runtime, openui-settings). */
export interface GuiRoutesContext extends SharedHttpContext {
  readonly guiControl: GuiControlService
  readonly botRounds: BotRoundsService
  readonly piManager: PiRuntimeManager
  readonly openUiSettingsRepo: OpenUiSettingsRepository
  readonly openUiModelPort: OpenUiModelPortAdapter
}

/** Scoped route context for system, jobs, and view-grant routes (system-jobs, views). */
export interface SystemRoutesContext extends SharedHttpContext {
  readonly buildVersion: string
  readonly capabilities: CapabilityPolicy
  readonly jobLedger: JobLedgerPort
  readonly queueRepo: QueueRepository
  readonly workbench: Workbench
  readonly specGovernance: SpecGovernanceRepository
  readonly specReads: SpecReadModel
  readonly views: WorkbenchViews
  readonly bots: LocalBots
  readonly botRounds: BotRoundsService
  readonly delivery: BotDeliveryService
  readonly dshNotificationId: string
  readonly desktopFlushes: Map<string, { editorId: string, ok: boolean, at: number }>
  sourceState(authorization?: string): SourceStatePayload
  allPendingJobs(): ReturnType<typeof loadJobPreview>
  homeSummary(
    projectId: string | undefined,
    session: SessionView | undefined,
    fresh?: boolean,
    options?: HomeSummaryReadOptions,
  ): WorkbenchHomeSummaryResponse
  refreshProjection(): number
}

export interface HomeSummaryReadOptions {
  includeSpecReminders?: boolean
  includeFacilityAlerts?: boolean
}

/** Full composite server context owned exclusively by `entrypoints/server.ts` and `RealtimeHub`. */
export interface ServerContext
  extends SpecRoutesContext,
    BotsRoutesContext,
    DeliveryRoutesContext,
    TeamRoutesContext,
    GuiRoutesContext,
    SystemRoutesContext {
  readonly databaseId: string
  readonly deliveryRepo: DeliveryRepository
  readonly orphanGc: OrphanGcService
  readonly contextSync: BotContextSyncService
  readonly bus: DomainEventBus
}
