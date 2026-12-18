export { SpecSyncService } from './application/spec-sync.js'
export { repositoryApproval } from './application/repository-approval.js'
export { registrationChange, changeRegistrations } from './application/spec-registration.js'
export { getRoot } from '../../kernel/app-paths.js'
export type { Workbench } from './infrastructure/workbench.js'
export {
  SpecReadModel,
  type ProjectedProgressSummary,
  type TeamProgressResolution,
  type TeamProgressResolver,
} from './application/spec-reads.js'
export type { LocalArchiveProjectionResult } from './infrastructure/archive-progress-projection.js'
export type { SpecGovernanceRepository } from './infrastructure/spec-governance-repository.js'
export { SpecPortfolioAnalysisService } from './application/spec-portfolio-analysis.js'
export interface LocalExternal {
  list(): import('../../store.js').ModelRow[]
  remotes(projectId: string, signal: AbortSignal): Promise<unknown>
  add(input: unknown): import('../../store.js').ModelRow
  refresh(input: unknown, signal: AbortSignal): Promise<unknown>
}
export { WorkbenchViews } from './application/dsh-views.js'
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
export type { PendingLedgerRecord, RepoLedgerSnapshot } from './infrastructure/spec-ledger.js'
export {
  discoverProjectSpecs,
  readProjectSummary,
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
export { WorkbenchWiki, wikiReaderLayout } from './application/wiki.js'
export type { BotHomeMap, BotHomeMember } from './infrastructure/home-maps.js'
export type { CapturedFile } from './infrastructure/local-artifacts.js'
export type { LocalDrafts } from './infrastructure/local-drafts.js'
export type {
  ArchiveDecision,
  ArchiveGoal,
  ArchiveOverride,
  ArchiveProgress,
  ArchiveProof,
  ArchiveRecords,
  ArchiveReport,
  ArchiveRule,
  ArchiveStage,
  ArchiveValidity,
} from './infrastructure/progress-archive-records.js'
export {
  recommendSpecStatus,
  type RecommendationItem,
  type SpecRecommendationInput,
  type SpecRecommendationResult,
} from './domain/spec-recommendation.js'
export {
  archiveReportProjects,
  currentArtifactFile,
  materialDigest,
  validDshSessionId,
} from './domain/spec-governance-helpers.js'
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
export { acceptedClauses, acceptedSource, fragments, businessCondition, normalizedBusinessText } from './application/spec-scope.js'
export { stripFencesAndComments } from './domain/spec-markdown-lines.js'
export { deliveryVersions, type DeliveryDelta } from './application/delivery-versions.js'
