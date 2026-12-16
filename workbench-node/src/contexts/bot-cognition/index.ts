export { requiredRecipients } from './application/matters/matter-routing.js'
export {
  compileMemoryContext,
  formatSkillPointerIndexBlock,
  MemoryContextCompiler,
  type BotFolderScope,
  type CompiledMemoryContext,
  type MemoryContextBudgetConfig,
  type MemoryContextBudgetReport,
  type MemoryContextCompileInput,
} from './application/memory-context-compiler.js'
export {
  createWatcherTargetCallbacks,
  type WatcherTargetAdapterDeps,
} from './application/watcher-target-adapter.js'
export {
  BotConversationalSetupService,
} from './application/conversational-setup-service.js'
export {
  BotContextSyncService,
  buildCategoryADeltaBlock,
  computeContextUsageSnapshot,
  computeStaticBaselineDigest,
  type ContextUsageSnapshot,
  type SeenBaselineItem,
  type SeenSkillItem,
  type StoredConversationSession,
} from './application/bot-context-sync.js'
export { BotSearchService } from './application/bot-search.js'
export { LocalBots } from './application/local-bots.js'
export { BotSetupGuideService, type StoredSetupGuideSession } from './application/bot-setup-guide.js'
export { SetupScenarioService, type InstantiateScenarioResult } from './application/setup-scenario-service.js'
export type { CliBundleCatalogSnapshot, CliBundleProfilePort } from './domain/bundle-profiles-port.js'
export { BotOverviewQuery } from './queries/bot-overview-query.js'
export {
  shouldInvalidateBotOverview,
  type BotOverviewInlineProposal,
  type BotOverviewItem,
  type BotOverviewSnapshot,
  type BotOverviewTarget,
  type BotOverviewTriageOnlyItem,
  type BotOverviewTriageSummary,
  type OverviewKind,
  type OverviewQuarantineWarning,
  type OverviewSection,
  type OverviewTone,
} from './queries/bot-overview-types.js'
export {
  proposeBotSetupInputSchema,
  setupOperationSchema,
  type AppliedSetupEntity,
  type SetupActorContext,
  type SetupInFlightChecker,
  type SetupOperation,
  type SetupProposalStatus,
  type StoredBotConfigSnapshot,
  type StoredBotSetupProposal,
  type StoredBotSetupReceipt,
} from './domain/setup-schema.js'
export {
  assertWatcherTransition,
  canTransitionWatcherStatus,
  isTerminalWatcherStatus,
  TERMINAL_WATCHER_STATUSES,
  WATCHER_STATUSES,
  WATCHER_TRANSITIONS,
  type WatcherStatus,
} from './domain/watcher-state-machine.js'
export {
  assertCognitiveReviewTransition,
  canTransitionCognitiveReviewStatus,
  COGNITIVE_REVIEW_STATUSES,
  COGNITIVE_REVIEW_TRANSITIONS,
  isTerminalCognitiveReviewStatus,
  TERMINAL_COGNITIVE_REVIEW_STATUSES,
  type CognitiveReviewStatus,
} from './domain/cognitive-review-state-machine.js'
export {
  assertDelegationTransition,
  assertValidDelegationGuardrails,
  canTransitionDelegation,
  computeDelegationFilterBucket,
  DELEGATION_FOLLOWUP_ALLOWED_STATUSES,
  DELEGATION_NON_TERMINAL_STATUSES,
  DELEGATION_RETRYABLE_STATUSES,
  DELEGATION_TERMINAL_STATUSES,
  DELEGATION_TRANSITIONS,
  detectDelegationCycle,
  isDelegationBlockingLifecycle,
  isDelegationFollowUpAllowed,
  isDelegationNonTerminal,
  isDelegationRetryable,
  isDelegationTerminal,
  resolveDelegationPermission,
  resolveDelegationTimeoutSec,
} from './domain/delegation-state-machine.js'
export {
  delegationFilterBucketSchema,
} from '../../protocol/contracts/bot-delegation.js'
export {
  BotDelegationService,
  type DelegationCallerContext,
  type DelegationRuntimePorts,
  type DelegationToolBridge,
  type DelegationToolDefinition,
  type DelegationViewAccess,
} from './application/delegation/bot-delegation-service.js'
export { pendingPatch } from './application/rounds/write-preview.js'
export type { ChannelMatterRuntime } from './application/matters/matter-runtime.js'
export {
  BotRoundsService,
  type BotRoundsDeps,
  type ProjectWriteClaimAcquirer,
  type RoundInternalOptions,
} from './application/rounds/bot-rounds-service.js'
export {
  BotOverviewReadModel,
  type BotOverviewReadPort,
} from './application/bot-overview-read-model.js'
export type {
  BotDirectoryRepository,
  BotMemoryRepository,
} from './infrastructure/bot-cognition-repositories.js'
export type { BotSetupRepository } from './infrastructure/setup-repository.js'
export { previewBotAssistant, analyzeScheduleSummary, automationActor } from './application/assistant-draft-preview.js'
export {
  createScopedReadOnlyTools,
  type ReadOnlyToolTraceEvent,
  type ScopedReadOnlyToolHandlers,
  type ScopedReadOnlyToolsConfig,
} from './application/bot-readonly-tools.js'
export {
  MAX_REPO_FACT_FILE_BYTES,
  MAX_REPO_FACT_RESIDENT_BYTES,
  MAX_REPO_FACT_RESIDENT_LINES,
  REPO_FACT_FILES,
  formatRepoFactsForPrompt,
  isRepoFactExplicitlyAuthorized,
  isRepoFactFile,
  loadRepoProjectFacts,
  type RepoFactFileResult,
  type RepoFactFileStatus,
  type RepoFactsBundle,
} from './application/bot-repo-facts.js'
export {
  buildBotRoundTrace,
  type TraceViewerAccess,
} from './application/local-bot-trace.js'
export { BotTraceDiagnosisService } from './application/bot-trace-diagnosis.js'
export {
  MAX_TOPIC_RECALL_PER_TURN,
  assertNoStructuredSecrets,
  computeSuppressionFingerprint,
  detectLiveWorkStatePollution,
  fenceReferenceBlock,
  matchTopicRecall,
  normalizeForSuppression,
  scanStructuredSecrets,
  type TopicRecallCandidate,
  type TopicRecallMatch,
} from './domain/bot-memory-security.js'
export type {
  BotCognitiveReviewService,
  CognitiveReviewCallbacks,
  CognitiveReviewMode,
  CognitiveReviewTargetKind,
  ReviewFinding,
  ReviewMemberOutput,
  ReviewModelCandidate,
  ReviewModelRunner,
  ReviewRoundRecord,
  StoredCognitiveReview,
} from './infrastructure/bot-cognitive-review.js'
export type {
  BotEpisodicLogService,
  EpisodicScopeKind,
  StoredEpisodicLog,
} from './infrastructure/bot-episodic-log.js'
export type {
  BotMemoryFactsService,
  MemoryBudgetSnapshot,
  MemoryJournalEntry,
  ProjectFactChangeEvent,
  StoredProjectFact,
  StoredProjectFactDoc,
  StoredSuppressionFingerprint,
} from './infrastructure/bot-memory-facts.js'
export type {
  BotQueuedNotesService,
  QueuedNoteStatus,
  QueuedNoteTargetKind,
  StoredQueuedNote,
} from './infrastructure/bot-queued-notes.js'
export type {
  BotStructuredInputService,
  StoredStructuredInputCard,
  StructuredInputStatus,
} from './infrastructure/bot-structured-input.js'
export type {
  ApprovePostActor,
  BotMrReviewDraftService,
  CreateMrReviewDraftInput,
  MrReviewDraftStatus,
  MrReviewRemoteState,
  StoredMrReviewDraft,
} from './infrastructure/bot-mr-review-drafts.js'
export type {
  BotWatcherService,
  StoredBotWatcher,
  WatcherCheckLogEntry,
  WatcherCheckOutcome,
  WatcherHostCallbacks,
  WatcherKind,
} from './infrastructure/bot-watchers.js'
export type { BotExternalRequests } from './infrastructure/external-requests.js'
export {
  LocalBotsAdmin,
  MAX_SKILL_FILE_BYTES,
  computeBotFolderScope,
  discoverAssistantSkillsWithContent,
  discoverDeliverySkills,
  parseBotAssistantOptions,
  proposeMemoryCandidate,
  validateBotMemoryText,
  type StoredOptions,
} from './application/admin/local-bots-admin.js'
export {
  PREVIEW_BYTES,
  PROFILE_INSTRUCTIONS,
  asArray,
  asObject,
  composeBotPrompt,
  decodePreview,
  epochMs,
  failureLabel,
  formatSkillPointerIndex,
  inputSchema,
  sendSchema,
  toolTitle,
  type FileDiffRecord,
  type TraceStep,
} from './application/local-bot-prompt.js'
export { BotHomeService } from './application/home-workspace.js'
export {
  BotAutoTitleService,
  DEFAULT_SOLO_CONVERSATION_TITLE,
  deriveFallbackConversationTitle,
  sanitizeConversationTitle,
  shouldAutoTitleConversation,
  type AutoTitleScheduleInput,
} from './application/bot-auto-title.js'
export {
  BOT_VISUALIZATION_GUIDANCE,
  MAX_CANVASES_PER_ROUND,
  MAX_CANVAS_HTML_BYTES,
  MAX_CANVAS_LOGICAL_ID_CHARS,
  MAX_CANVAS_PREVIEW_SNIPPET_CHARS,
  MAX_CANVAS_SUMMARY_CHARS,
  MAX_CANVAS_TITLE_CHARS,
  explicitlyRequestsCanvas,
  extractCanvasBlocks,
  matchCanvasFenceOpening,
  sanitizeLogicalId,
  scanCanvasExternalResources,
  validateCanvasBlock,
  wantsNoCanvas,
  wantsPlainTextOnly,
  type CanvasSnapshotStatus,
  type ExternalResourceScanResult,
  type ParsedCanvasBlock,
  type StoredCanvasSnapshot,
  type ValidatedCanvasBlock,
} from './domain/canvas-snapshots.js'
export type {
  BotCanvasSnapshotRepository,
  RecordRoundCanvasesInput,
} from './infrastructure/canvas-snapshot-repository.js'
export {
  inspectBitmapBuffer,
  mimeToImageExt,
  prepareModelImagePayload,
  sanitizeImageFilename,
  validateWorkspaceSvgBuffer,
  type InspectedBitmapImage,
  type PreparedModelImage,
} from '../../kernel/image-processor.js'
export {
  DEFAULT_HANDOFF_TIMEOUT_MS,
  MAX_HANDOFF_SUMMARY_CHARS,
  formatConfirmedHandoffForPrompt,
  handoffSectionsSchema,
  renderHandoffMarkdown,
  resolvePreferredZeroToolRuntime,
  runIsolatedZeroToolPrompt,
  type HandoffDraftStatus,
  type HandoffModelRunner,
  type HandoffServiceCallbacks,
  type HandoffSixSections,
  type PreferredZeroToolRuntime,
  type StoredHandoffDraft,
  type ZeroToolRuntimeLookup,
} from './application/handoff/handoff-runtime.js'
export {
  BotHandoffService,
  type BotHandoffServiceDeps,
} from './application/handoff/bot-handoff-service.js'
export {
  DEFAULT_EVOLUTION_TIMEOUT_MS,
  MAX_DISTILL_CANDIDATES,
  type BotMemoryEvolutionDeps,
  type DistillModelRunner,
  type DistillRawCandidate,
  type DistillStatus,
  type DistillTargetKind,
  type MemoryEvolutionActor,
  type MemoryEvolutionCallbacks,
  type StoredDistillRun,
  type StoredTidyPlan,
  type TidyModelRunner,
  type TidyOperation,
  type TidyPlanStatus,
  type TidyScope,
} from './application/memory-evolution/types.js'
export {
  BotMemoryEvolutionService,
} from './application/memory-evolution/bot-memory-evolution-service.js'

export { preparePersonalMemoryUpgrade } from './bootstrap.js'

export { freezeSkill } from './application/admin/skill-discovery-service.js'
