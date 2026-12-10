export * from './infrastructure/workbench.js'
export {
  SpecReadModel,
  type ProjectedProgressSummary,
  type TeamProgressResolution,
  type TeamProgressResolver,
} from './application/spec-reads.js'
export {
  projectLocalArchiveSummary,
  type LocalArchiveProjectionResult,
} from './infrastructure/archive-progress-projection.js'
export { SpecGovernanceRepository } from './infrastructure/spec-governance-repository.js'
export { SpecPortfolioAnalysisService } from './application/spec-portfolio-analysis.js'

// Auto-consolidated bounded-context facade exports
export {
  WorkbenchViews,
} from './application/dsh-views.js'
export {
  activeQuestionLeafIds,
  checkQuestionResponse,
  contentQuestion,
  inspectQuestions,
  questionAction,
  questionDigest,
  questionView,
} from './application/local-questions.js'
export {
  SPEC_LEDGER_DIR,
  SPEC_LEDGER_PENDING_KIND,
  deterministicLedgerConfirmId,
  isSafeLedgerRelativePath,
  ledgerEventFilename,
  ledgerEventSchema,
  normalizeUtf8Bytes,
  resolveRenameChain,
  type LedgerAnomaly,
  type LedgerConfirmEvent,
  type LedgerEvent,
  type LedgerFileEntry,
  type LedgerQuestionDecisionEvent,
  type LedgerRenameEvent,
  type RenameChainResolution,
} from './domain/spec-ledger-types.js'
export {
  listPendingLedgerEvents,
  readRepoLedger,
  resolveGitHistoricalText,
  writeLedgerEvent,
  type PendingLedgerRecord,
  type RepoLedgerSnapshot,
} from './infrastructure/spec-ledger.js'
export {
  discoverProjectSpecs,
  readProjectSummary,
  syncAllActiveProjectSpecs,
  syncConventionalProjectSpecs,
} from './application/project-reads.js'
export {
  builtPrototypePath,
  isPrototypeAsset,
  maxPrototypeBytes,
  prototypeDigest,
  prototypeDirectory,
  prototypeMime,
  readPrototype,
  readPrototypeFile,
  resolvePrototypeEntry,
  type PrototypeBundle,
} from './application/prototype-files.js'
export {
  checkWikiPath,
  deniedWikiPath,
  openWikiFiles,
  wikiPathKey,
} from './application/wiki-files.js'
export {
  WorkbenchWiki,
  wikiReaderLayout,
} from './application/wiki.js'
export {
  assertHomeWriteAllowed,
  bindHome,
  discoverBotHomeMaps,
  verifyBotHomeMember,
  type BotHomeMap,
  type BotHomeMember,
  homeIdForProject,
  importHome,
  listHomes,
  recordedHomes,
  rowRemote,
} from './infrastructure/home-maps.js'
export {
  artifactFile,
  confirmationDiff,
  currentArtifactFile,
  findConfirmation,
  historicalArtifactFile,
  historicalPrototype,
  manifest,
  materialDigest,
  observedWithArchivedMaterials,
  saveSnapshot,
  type CapturedFile,
} from './infrastructure/local-artifacts.js'
export {
  LocalDrafts,
  draftId,
} from './infrastructure/local-drafts.js'
export {
  localAdoptedSource,
  localIssueMatch,
  localIssueRound,
} from './infrastructure/local-issue-lifecycle.js'
export { readLocalLifecycleSync } from './infrastructure/local-lifecycle-sync.js'
export {
  archiveProjectVisible,
  archiveReportProjects,
  compareArchiveRecords,
  readArchiveRecords,
  type ArchiveDecision,
  type ArchiveGoal,
  type ArchiveOverride,
  type ArchiveProgress,
  type ArchiveProof,
  type ArchiveRecords,
  type ArchiveReport,
  type ArchiveRule,
  type ArchiveStage,
  type ArchiveValidity,
} from './infrastructure/progress-archive-records.js'
export {
  readLocalArchive,
} from './infrastructure/progress-archive.js'
export {
  recommendSpecStatus,
  type RecommendationItem,
  type SpecRecommendationInput,
  type SpecRecommendationResult,
} from './domain/spec-recommendation.js'
export {
  dshDraftLinks,
  dshProposal,
  specCheckout,
  specEdit,
  specReview,
  validDshSessionId,
} from './infrastructure/spec-edit.js'
export {
  clauseFingerprint,
  expandClauseReferences,
  normalizeClauseText,
  parseSpecClauses,
  type AcSourceKind,
  type FrSourceKind,
  type ParsedAcClause,
  type ParsedFrClause,
  type ParsedSpecClauses,
  type ParseWarning,
  type ParseWarningKind,
  type ReferenceExpansionResult,
} from './domain/spec-clauses-parser.js'
export {
  AC_STATUS_BUCKETS,
  addBucketCounts,
  emptyBucketCounts,
  mapArchiveItemStateToBucket,
  mapPendingQuestionImpacts,
  mapTeamItemStateToBucket,
  projectSpecClauses,
  sumBucketCounts,
  type AcStatusBucket,
  type AuthorityAcRecord,
  type AuthoritySourceKind,
  type BucketCounts,
  type ClauseDriftState,
  type FrSummaryState,
  type NonResolvedQuestionState,
  type OqImpactRef,
  type ProjectedAcClause,
  type ProjectedFrClause,
  type UnmappedQuestionSummary,
} from './domain/spec-clauses-model.js'
export {
  globalClausesQuerySchema,
  SpecClausesService,
  type GlobalAcRow,
  type GlobalClausesQuery,
  type GlobalClausesResponse,
  type GlobalFrRow,
  type SpecClausesResponse,
} from './application/spec-clauses-service.js'
