export * from './infrastructure/workbench.js'
export { SpecReadModel } from './application/spec-reads.js'
export { SpecGovernanceRepository } from './infrastructure/spec-governance-repository.js'

// Auto-consolidated bounded-context facade exports
export {
  WorkbenchViews,
} from './application/dsh-views.js'
export {
  checkQuestionResponse,
  contentQuestion,
  inspectQuestions,
  questionAction,
  questionDigest,
  questionView,
} from './application/local-questions.js'
export {
  discoverProjectSpecs,
  readProjectSummary,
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
  dshDraftLinks,
  dshProposal,
  specCheckout,
  specEdit,
  specReview,
  validDshSessionId,
} from './infrastructure/spec-edit.js'
