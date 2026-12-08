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
