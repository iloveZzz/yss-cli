import type { Request, RequestHandler } from 'express'
import type { AgentRuntimeRegistry } from '../../adapters/agent-runtime/index.js'
import type { PiRuntimeManager } from '../../contexts/agent-runtime/index.js'
import type { AsyncIoHealthProbe, RuntimeHealthSnapshot } from '../../adapters/health/async-io-probe.js'
import type { BotBaselineMetricsService } from '../../contexts/delivery-autonomy/index.js'
import type { BotCognitiveReviewService } from '../../contexts/bot-cognition/index.js'
import type { BotContextSyncService } from '../../bot-context-sync.js'
import type {
  BotConversationalSetupService,
  BotOverviewReadModel,
  BotTraceDiagnosisService,
  ChatMediaStore,
} from '../../contexts/bot-cognition/index.js'
import type { DeliveryRepository } from '../../contexts/delivery-autonomy/index.js'
import type { GuiControlService, OrphanGcService } from '../../contexts/execution-sandbox/index.js'
import type { SpecGovernanceRepository } from '../../contexts/spec-governance/index.js'
import type { TeamForgeRepository } from '../../contexts/team-forge/index.js'
import type { JobLedgerPort } from '../../kernel/storage/job-ledger-repository.js'
import type { OpenUiSettingsRepository } from '../../kernel/storage/openui-settings-repository.js'
import type { OpenUiModelPortAdapter } from '../../entrypoints/openui-model-adapter.js'
import type { BotCoordinatorMandateService } from '../../contexts/delivery-autonomy/index.js'
import type { BotDeliveryService } from '../../bot-delivery.js'
import type { BotEpisodicLogService } from '../../contexts/bot-cognition/index.js'
import type { BotHandoffService } from '../../bot-handoff.js'
import type { BotL1DraftService } from '../../contexts/delivery-autonomy/index.js'
import type { BotMandateService } from '../../bot-mandate.js'
import type { BotMemoryEvolutionService } from '../../bot-memory-evolution.js'
import type { BotMemoryFactsService } from '../../contexts/bot-cognition/index.js'
import type { BotOverviewSnapshot } from '../../bot-overview.js'
import type { TeamOverviewContext } from '../../bot-team-bridge.js'
import type { BotQueuedNotesService } from '../../contexts/bot-cognition/index.js'
import type { BotSearchService } from '../../bot-search.js'
import type { BotSetupGuideService } from '../../bot-setup-guide.js'
import type { BotStructuredInputService } from '../../contexts/bot-cognition/index.js'
import type { BotTeamBridgeService } from '../../bot-team-bridge.js'
import type { BotWatcherService } from '../../contexts/bot-cognition/index.js'
import type { WorkbenchViews } from '../../contexts/spec-governance/index.js'
import type { ForgeReads } from '../../contexts/team-forge/index.js'
import type { loadJobPreview } from '../../kernel/storage/job-preview.js'
import type { BotRoundsService } from '../../local-bot-rounds.js'
import type { LocalBotsAdmin } from '../../contexts/bot-cognition/index.js'
import type { LocalBots } from '../../local-bots.js'
import type { LocalDrafts } from '../../contexts/spec-governance/index.js'
import type { LocalExternal } from '../../local-external.js'
import type { LocalRunActivities } from '../../kernel/storage/local-run-activities.js'
import type { MrTriageService } from '../../mr-triage.js'
import type { SessionInfo } from '../../protocol.js'
import type { CapabilityPolicy } from '../../runtime/capability-policy.js'
import type { DomainEventBus } from '../../runtime/event-bus.js'
import type { ScopedVerifierService } from '../../contexts/execution-sandbox/index.js'
import type { SpecClausesService, SpecPortfolioAnalysisService, SpecReadModel } from '../../contexts/spec-governance/index.js'
import type { WorkbenchRepositories } from '../../storage/repositories/index.js'
import type { UnifiedQueueService } from '../../contexts/delivery-autonomy/index.js'
import type { WorkbenchWiki } from '../../contexts/spec-governance/index.js'
import type { Workbench } from '../../contexts/spec-governance/index.js'

export interface SessionView {
  readonly kind: 'owner' | 'local' | 'dsh'
  readonly readOnly: boolean
  readonly specId?: string | null
  readonly jobId?: string | null
}

export interface SourceStatePayload {
  revision: number
  changeSequence: number
  sourceVersions: Record<string, unknown>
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

export interface ServerContext {
  readonly buildVersion: string
  readonly dataDir: string
  readonly databaseId: string
  readonly jobLedger: JobLedgerPort
  readonly specGovernance: SpecGovernanceRepository
  readonly deliveryRepo: DeliveryRepository
  readonly teamForgeRepo: TeamForgeRepository
  readonly orphanGc: OrphanGcService
  readonly repositories: WorkbenchRepositories
  readonly agentRuntimes: AgentRuntimeRegistry
  readonly openUiSettingsRepo: OpenUiSettingsRepository
  readonly openUiModelPort: OpenUiModelPortAdapter
  readonly piManager: PiRuntimeManager
  readonly guiControl: GuiControlService
  readonly chatMedia: ChatMediaStore
  readonly workbench: Workbench
  readonly specReads: SpecReadModel
  readonly specClauses: SpecClausesService
  readonly portfolioAnalysis: SpecPortfolioAnalysisService
  readonly wiki: WorkbenchWiki
  readonly forgeReads: ForgeReads
  readonly drafts: LocalDrafts
  readonly external: LocalExternal
  readonly bots: LocalBots
  readonly botsAdmin: LocalBotsAdmin
  readonly botRounds: BotRoundsService
  readonly traceDiagnosis: BotTraceDiagnosisService
  readonly delivery: BotDeliveryService
  readonly verifiers: ScopedVerifierService
  readonly queue: UnifiedQueueService
  readonly mandates: BotMandateService
  readonly triage: MrTriageService
  readonly l1Drafts: BotL1DraftService
  readonly coordinatorMandates: BotCoordinatorMandateService
  readonly baselineMetrics: BotBaselineMetricsService
  readonly watchers: BotWatcherService
  readonly queuedNotes: BotQueuedNotesService
  readonly cognitiveReviews: BotCognitiveReviewService
  readonly memoryFacts: BotMemoryFactsService
  readonly episodicLog: BotEpisodicLogService
  readonly contextSync: BotContextSyncService
  readonly handoff: BotHandoffService
  readonly memoryEvolution: BotMemoryEvolutionService
  readonly botSearch: BotSearchService
  readonly conversationalSetup: BotConversationalSetupService
  readonly structuredInputs: BotStructuredInputService
  readonly setupGuide: BotSetupGuideService
  readonly overview: BotOverviewReadModel<BotOverviewSnapshot, TeamOverviewContext>
  readonly teamBridge: BotTeamBridgeService
  readonly runActivity: LocalRunActivities
  readonly views: WorkbenchViews
  readonly bus: DomainEventBus
  readonly capabilities: CapabilityPolicy
  readonly health: AsyncIoHealthProbe
  readonly dshNotificationId: string
  readonly desktopFlushes: Map<string, { editorId: string, ok: boolean, at: number }>

  getSession(): SessionInfo | undefined
  isClosing(): boolean
  sessionView(authorization: string | undefined): SessionView | undefined
  assertActive(): void
  activeStream(authorization: string | undefined, localOnly?: boolean): boolean
  sourceState(): SourceStatePayload
  allPendingJobs(): ReturnType<typeof loadJobPreview>
  refreshProjection(): number
  localRead(read: (request: Request, signal: AbortSignal) => Promise<unknown>): RequestHandler
}
