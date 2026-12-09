export {
  assertTriageBindingTransition,
  assertTriageLifecycleTransition,
  assertTriageMrStatusTransition,
  canTransitionTriageBindingStatus,
  canTransitionTriageLifecycle,
  canTransitionTriageMrStatus,
  TRIAGE_BINDING_STATUSES,
  TRIAGE_BINDING_TRANSITIONS,
  TRIAGE_LIFECYCLE_STATUSES,
  TRIAGE_LIFECYCLE_TRANSITIONS,
  TRIAGE_MR_STATUSES,
  TRIAGE_MR_TRANSITIONS,
  type TriageBindingStatus,
  type TriageLifecycle,
  type TriageMrStatus,
} from './domain/mr-triage-state-machine.js'
export { TeamForgeRepository } from './infrastructure/team-forge-repository.js'

export interface TeamPendingReportTxPort {
  markTeamPendingReportsReviewInTx(deliveryId: string, reason: string): number
}

// Auto-consolidated bounded-context facade exports
export {
  ForgeReads,
  verifyRepository,
} from './infrastructure/forge-reads.js'
export {
  ForgeReadError,
  command,
  configuredTokenOrigin,
  connectForge,
  forgeText,
  gitBytes,
  gitlabInstance,
  malformed,
  nextPage,
  origin,
  problem,
  publicOrigin,
  record,
  records,
  setting,
  toolPath,
  type Forge,
  type Platform,
  type ReadProblem,
  type Repository,
} from './infrastructure/forge.js'
export {
  parseGitHubCiReference,
  verifyGitHubCiRun,
  type GitHubCiVerificationResult,
  type ParsedGitHubCiRef,
  type VerifyGitHubCiParams,
} from './infrastructure/github-ci.js'
export {
  buildCiBasisText,
  computeExpectedFrozenTreeOid,
  parseGitLabJobReference,
  resolveLocalCommitTreeOid,
  verifyGitLabCiJob,
  type FrozenChangeForTree,
  type FrozenSnapshotForGitLabCi,
  type GitLabCiVerificationResult,
  type VerifyGitLabCiParams,
} from './infrastructure/gitlab-ci.js'
export { issueSources, mergeRequestSources, repoFrom, saveMergeRequestSources, teamRepositoryIdentity, type IssueSource } from './infrastructure/repository-sources.js'
