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
  BOT_CONFIG_SNAPSHOT_KIND,
  BOT_SETUP_GUIDE_KIND,
  BOT_SETUP_PROPOSAL_KIND,
  BOT_SETUP_RECEIPT_KIND,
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
  BotOverviewReadModel,
  type BotOverviewReadPort,
} from './application/bot-overview-read-model.js'
export {
  BotDirectoryRepository,
  BotMemoryRepository,
} from './infrastructure/bot-cognition-repositories.js'
export { BotSetupRepository } from './infrastructure/setup-repository.js'
export { previewBotAssistant } from './infrastructure/assistant-draft-preview.js'

// Auto-consolidated bounded-context facade exports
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
export {
  BotCognitiveReviewService,
  DEFAULT_COMMITTEE_MAX_DEBATE_ROUNDS,
  DEFAULT_REVIEW_MEMBER_TIMEOUT_MS,
  type CognitiveReviewCallbacks,
  type CognitiveReviewMode,
  type CognitiveReviewTargetKind,
  type ReviewFinding,
  type ReviewMemberOutput,
  type ReviewModelCandidate,
  type ReviewModelRunner,
  type ReviewRoundRecord,
  type StoredCognitiveReview,
} from './infrastructure/bot-cognitive-review.js'
export {
  BOT_EPISODIC_LOG_KIND,
  BotEpisodicLogService,
  MAX_EPISODIC_SUMMARY_CHARS,
  MAX_EPISODIC_TITLE_CHARS,
  MAX_RECENT_WORK_CHARS,
  MAX_RECENT_WORK_ITEMS,
  RECENT_WORK_WINDOW_MS,
  type EpisodicScopeKind,
  type StoredEpisodicLog,
} from './infrastructure/bot-episodic-log.js'
export {
  BOT_MEMORY_JOURNAL_KIND,
  BOT_MEMORY_SUPPRESSION_KIND,
  BOT_PROJECT_FACT_JOURNAL_KIND,
  BOT_PROJECT_FACT_KIND,
  BUDGET_WARNING_RATIO,
  BotMemoryFactsService,
  MAX_RESIDENT_MEMORY_BYTES,
  MAX_RESIDENT_MEMORY_LINES,
  SUPPRESSION_TTL_DAYS,
  assertNoMemorySecrets,
  computeMemoryBudget,
  type MemoryBudgetSnapshot,
  type MemoryJournalEntry,
  type ProjectFactChangeEvent,
  type StoredProjectFact,
  type StoredProjectFactDoc,
  type StoredSuppressionFingerprint,
} from './infrastructure/bot-memory-facts.js'
export {
  BOT_QUEUED_NOTE_KIND,
  BotQueuedNotesService,
  MAX_QUEUED_NOTE_CHARS,
  MAX_UNCONSUMED_QUEUED_NOTES,
  type QueuedNoteStatus,
  type QueuedNoteTargetKind,
  type StoredQueuedNote,
} from './infrastructure/bot-queued-notes.js'
export {
  BOT_STRUCTURED_INPUT_KIND,
  BotStructuredInputService,
  type StoredStructuredInputCard,
  type StructuredInputStatus,
} from './infrastructure/bot-structured-input.js'
export {
  BOT_WATCHER_KIND,
  BotWatcherService,
  MAX_ACTIVE_HEARTBEATS_PER_ASSISTANT,
  MAX_ACTIVE_WATCHERS_PER_PROJECT,
  MAX_EXTERNAL_WATCHER_CHECKS,
  MAX_EXTERNAL_WATCHER_HOURS,
  MAX_HEARTBEAT_CHECKS,
  MAX_HEARTBEAT_HOURS,
  MIN_WATCHER_INTERVAL_MINUTES,
  type StoredBotWatcher,
  type WatcherCheckLogEntry,
  type WatcherCheckOutcome,
  type WatcherHostCallbacks,
  type WatcherKind,
} from './infrastructure/bot-watchers.js'
export { BotExternalRequests } from './infrastructure/external-requests.js'
export * from './infrastructure/local-bots-admin.js'
export { asArray, asObject, composeBotPrompt, decodePreview, epochMs, failureLabel, formatSkillPointerIndex, inputSchema, PREVIEW_BYTES, PROFILE_INSTRUCTIONS, sendSchema, toolTitle, type FileDiffRecord, type TraceStep } from './application/local-bot-prompt.js'

export { BotHomeService } from './application/home-workspace.js'
export { BOT_HOME_SELECTION_KIND } from './infrastructure/home-workspace-repository.js'
export {
  BotAutoTitleService,
  DEFAULT_SOLO_CONVERSATION_TITLE,
  deriveFallbackConversationTitle,
  sanitizeConversationTitle,
  shouldAutoTitleConversation,
  type AutoTitleScheduleInput,
} from './application/bot-auto-title.js'
export {
  BOT_CANVAS_SNAPSHOT_KIND,
  BOT_VISUALIZATION_GUIDANCE,
  MAX_CANVAS_HTML_BYTES,
  MAX_CANVAS_LOGICAL_ID_CHARS,
  MAX_CANVAS_PREVIEW_SNIPPET_CHARS,
  MAX_CANVAS_SUMMARY_CHARS,
  MAX_CANVAS_TITLE_CHARS,
  MAX_CANVASES_PER_ROUND,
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
export {
  BotCanvasSnapshotRepository,
  type RecordRoundCanvasesInput,
} from './infrastructure/canvas-snapshot-repository.js'
export {
  ChatMediaStore,
  type ChatMediaIndexEntry,
  type ChatMediaReadResult,
} from './infrastructure/chat-media-store.js'
export {
  inspectBitmapBuffer,
  mimeToImageExt,
  prepareModelImagePayload,
  sanitizeImageFilename,
  validateWorkspaceSvgBuffer,
  type InspectedBitmapImage,
  type PreparedModelImage,
} from '../../kernel/image-processor.js'
