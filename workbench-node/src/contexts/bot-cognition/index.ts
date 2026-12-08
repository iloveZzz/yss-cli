export {
  compileMemoryContext,
  formatSkillPointerIndexBlock,
  MemoryContextCompiler,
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
export { BotSetupRepository } from './infrastructure/setup-repository.js'
