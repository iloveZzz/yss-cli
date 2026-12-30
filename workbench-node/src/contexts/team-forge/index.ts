export { measurementComparisons } from './domain/board-impact.js'
export { isDeliveryHistory, openPriorClauses, owned as ownedBoardTask, obstacle as boardObstacle, assignmentObstacle } from './domain/board-ownership.js'
export { inspectDelivery, startDelivery, finishDelivery, type DeliveryTarget, type DeliveryInspection } from './domain/board-delivery.js'
export { currentScope } from './domain/board-scope.js'
export { applyBoard, removed as removedBoardClause, command as boardCommand, visible as visibleBoard, pending as pendingDecision, type BoardContext } from './domain/acceptance-board.js'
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
export {
  DEFAULT_POLL_INTERVAL_MS,
  MAX_POLL_INTERVAL_MS,
  MIN_POLL_INTERVAL_MS,
  asBinding,
  asDraft,
  asItem,
  defaultReadOnlyAnalyzer,
  detectPromptInjection,
  enforceTriageGuardrails,
  sanitizeUntrustedText,
  type FetchedMrSnapshot,
  type FetchedRemoteEvent,
  type MrTriageServiceOptions,
  type StoredTriageBinding,
  type StoredTriageDraft,
  type StoredTriageItem,
  type TriageAnalysisInput,
  type TriageAnalysisOutput,
  type TriageAnalyzer,
  type TriageFetcher,
  type TriageL1DraftSink,
  type TriageSourceKind,
  type TriageVerdict,
  type UntrustedRemotePayload,
} from './domain/triage-guardrails.js'
export { MrTriageService } from './application/triage/mr-triage-service.js'
export {
  BotTeamBridgeService,
} from './application/bridge/bot-team-bridge-service.js'
export {
  type TeamBridgeDeliveryPort,
  type TeamBridgeDeliveryServicePort,
  type TeamConsistencyResult,
  type TeamOverviewContext,
} from './application/bridge/team-bridge-types.js'
export {
  createTeamProgressResolver,
  resolveGitRepoIdentity,
  type ActiveProjectRootPort,
  type TeamProgressSourcePort,
} from './application/team-progress-resolver.js'
export {
  TeamDevice,
  type TeamTarget,
} from './application/team-device.js'
export {
  listForgeRemotesForProject,
  normalizeExternalTargetRepo,
  normalizeForgeOrigin,
  readExternalForgeItem,
  type ExternalLinkTargetInput,
} from './application/forge-external-client.js'
export {
  candidate,
  configuration,
  conflict,
  digest,
  evidenceBasis,
  fingerprint,
  id,
  inaccessible,
  locator,
  managedArtifactKind,
  oldRoundSchema,
  parseAction,
  retiredTeamWorkflow,
  roles,
  source,
  sourceKey,
  type Account,
  type Configuration,
  type DecisionInput,
  type DeliveryArtifact,
  type EvidenceBasis,
  type Goal,
  type Grant,
  type Locator,
  type ManagedArtifactKind,
  type ManagedArtifactRef,
  type OldRound,
  type ReportInput,
  type Role,
  type TeamAction,
} from './domain/team-protocol.js'
export type { TeamForgeRepository } from './infrastructure/team-forge-repository.js'

export interface TeamPendingReportTxPort {
  markTeamPendingReportsReviewInTx(deliveryId: string, reason: string): number
}

export type { ForgeReads } from './infrastructure/forge-reads.js'
export type { Forge, Platform, ReadProblem, Repository } from './infrastructure/forge.js'
export type {
  GitHubCiVerificationResult,
  ParsedGitHubCiRef,
  VerifyGitHubCiParams,
} from './infrastructure/github-ci.js'
export type {
  FrozenChangeForTree,
  FrozenSnapshotForGitLabCi,
  GitLabCiVerificationResult,
  VerifyGitLabCiParams,
} from './infrastructure/gitlab-ci.js'
export type { IssueSource } from './infrastructure/repository-sources.js'
