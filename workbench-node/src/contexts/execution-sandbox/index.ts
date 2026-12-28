export { trackedProjectPath, projectGitFacts, checkPrivateBinding, checkoutIdentity, inspectAncestorHead, checkChannelChild, inspectChannelProject, inspectChannelParent, inspectEmptyBaseline, commitGeneratedFiles, inspectProjectGit, initializeProjectGit, initializeGeneratedGit, projectIdentityMatches } from './worktree/project-initialization.js'
export {
  OrphanGcService,
  type OrphanSweepReport,
} from './worktree/orphan-gc-service.js'
export {
  MAX_DIFF_FILES,
  MAX_WORKTREE_DIFF_BYTES,
  MAX_WORKTREE_ENTRIES,
  WORKTREES_DIR,
  applyLosslessPatchToCandidate,
  candidateProjectDirectory,
  captureLosslessFrozenArtifacts,
  clearWorktreeCleanupFailures,
  fromGitRelativePath,
  inspectCandidateAudit,
  inspectCandidateChanges,
  listCandidateInventory,
  matchesPathPrefix,
  pinProjectCheckout,
  prepareCandidateWorktree,
  probeGitBaseline,
  pruneOrphanDeliveryWorktrees,
  readCandidateFileComparison,
  recentWorktreeCleanupFailures,
  recordWorktreeCleanupFailure,
  removeCandidateWorktree,
  toGitRelativePath,
  verifyCommitExists,
  verifyPinnedCheckout,
  type CandidateAuditResult,
  type CandidateDiffSummary,
  type CandidateFileChange,
  type DeliveryCandidate,
  type GitBaseline,
  type GitIdentity,
  type LosslessFrozenArtifacts,
  type PinnedCheckout,
  type WorktreeCleanupFailure,
} from './worktree/delivery-worktree.js'
export type {
  RunVerifierOptions,
  ScopedVerifierService,
  StoredProjectVerifiers,
  StoredVerifierCredential,
  StoredVerifierSpec,
  VerifierCapabilityResult,
} from './infrastructure/scoped-verifier.js'
export type { SandboxLeaseRepository } from './infrastructure/sandbox-lease-repository.js'
export type { CuaToolCallResult } from './infrastructure/cua-client.js'
export { homeCommandAvailable, runHomeCommand } from './application/home-command.js'
export { discoverNativeTests, nativeTestCatalog, nativeEnvironment, observeNativeTest, selectTestClasses, assertionContext, type NativePlan, type TestObservation } from './application/home-tests.js'
export {
  buildBuiltinGuiGuidance,
  checkAppRedline,
  checkUrlAgainstOriginPolicy,
  computeBranchGuiControlConfig,
  computeGuiAllowlistDigest,
  computeHandoffGuiControlConfig,
  deriveDefaultConversationGuiControlConfig,
  evaluateGuiToolPolicy,
  evaluateUploadBatchPolicy,
  filterEnumeratedRecords,
  getGovernedGuiGuide,
  isLoopbackHost,
  isLoopbackUrl,
  isPathInsideSensitiveHomeDir,
  isProtectedFileName,
  isRecommendedGuiAssistantRole,
  isSuppressedExternalCuaSkill,
  normalizeAppId,
  resolveEffectiveGuiControlPolicy,
  sanitizeAssistantGuiControlConfig,
  sanitizeConversationGuiControlConfig,
  type AppIdentityInput,
  type GuiPolicyAllow,
  type GuiPolicyApprovalRequired,
  type GuiPolicyDecision,
  type GuiPolicyDenial,
  type GuiRedlineCode,
  type GuiToolEvaluationContext,
  type ResolveEffectiveGuiPolicyResult,
  type SelfIdentityContext,
  type UploadCandidateMetadata,
} from './domain/gui-control-policy.js'
export {
  buildHandoffDisciplineLines,
  canUseEmbeddedBrowserWithoutCuaDriver,
  extractExactHttpOrigin,
  formatBrowserPersistenceInfo,
  isRuntimeTccPermissionError,
  narrowBrowserModeForTarget,
  normalizeAssistantBrowserMode,
  resolveConversationBrowserMode,
  sanitizeHandoffCategory,
  sanitizeHandoffModelText,
  sanitizeUrlForDisplay,
  shouldRouteBrowserToEmbedded,
} from './domain/gui-handoff-policy.js'
export { observedTarget, verificationFileDigest } from './application/gui-control/deferred-browser.js'
export { GuiControlService, detectCompatibleStandaloneDriver } from './application/gui-control/gui-control-service.js'
export type {
  GuiApprovalDecision,
  GuiApprovalRequestPayload,
  GuiHandoffWaitHandle,
  GuiRoundBroker,
  GuiRoundBrokerParams,
  GuiRoundTraceHooks,
  GuiToolDefinition,
} from './application/gui-control/gui-types.js'
export { formatCompactBrowserState } from './application/gui-control/gui-tool-pack.js'

export * as delegationTree from './worktree/delegation-worktree.js'
export * as verificationSources from './worktree/verification-sources.js'

export { boundGit } from './worktree/bound-git.js'

export type { VerificationInputs } from './infrastructure/verification-inputs.js'
export type { TopicWrite } from './worktree/topic-merge.js'
export { verifyScaffold } from './worktree/verify-scaffold.js'
export { inspectLocalApplication } from './application/local-application.js'
