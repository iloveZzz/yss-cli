/**
 * Authoritative Single-Writer Record Ownership Registry (FR-01 / FR-02 / AC-01, SQLite Schema v5).
 * Registers all 8 business core tables, 4 system tables, all active `workbench_records.kind` entries,
 * and 3 adopt-only legacy lease kinds. Consumed by `check-arch.mjs` rule R7 (`SINGLE_WRITER_STORE`).
 */

export type BoundedContextOwner =
  | 'spec-governance'
  | 'delivery-autonomy'
  | 'bot-cognition'
  | 'team-forge'
  | 'execution-sandbox'
  | 'kernel'

export const CORE_TABLES_OWNERSHIP: Readonly<Record<string, BoundedContextOwner>> = {
  projects: 'spec-governance',
  specs: 'spec-governance',
  tasks: 'spec-governance',
  stage_records: 'spec-governance',
  saved_views: 'spec-governance',
  question_responses: 'spec-governance',
  confirmations: 'spec-governance',
  history: 'spec-governance',
}

export const SYSTEM_TABLES_OWNERSHIP: Readonly<Record<string, BoundedContextOwner>> = {
  workbench_meta: 'kernel',
  node_receipts: 'kernel',
  job_events: 'kernel',
  artifact_blobs: 'kernel',
}

export const ADOPT_LEGACY_LEASE_KINDS = [
  'piCommandRecovery',
  'grokCleanupLease',
  'idleAcpLease',
] as const

export const SPEC_GOVERNANCE_RECORD_KINDS = [
  'confirmationSnapshot',
  'privateSpecDiscussion',
  'specEvidence',
  'specChangeReceipt',
  'draft',
  'dshDraftLink',
  'externalLink',
  'homeBinding',
  'homeImport',
  'nodeSpecEdit',
  'personalSpecPortfolioAnalysis',
  'personalSpecProgressAnalysis',
  'specDshProposal',
  'specFileEdit',
  'specFileEditUnaccepted',
  'specLedgerPending',
  'specLedgerCompleted',
  'specMaterialReview',
  'specAutoExclusion',
  'specReadOnlyReview',
  'uiPreference',
  'currentLifecycleGoal',
  'issueLifecycleAdopted',
  'issueLifecycleBinding',
  'lifecycleAcceptedCandidate',
  'lifecycleDecisionBasis',
  'lifecycleGoal',
  'lifecycleGoalCancellation',
  'lifecycleGoalRound',
  'lifecycleReportDetails',
  'lifecycleSyncBinding',
  'lifecycleSyncProjection',
] as const // 28

export const DELIVERY_AUTONOMY_RECORD_KINDS = [
  'botDelivery',
  'botDeliveryAcceptanceRequest',
  'botDeliveryCandidate',
  'botDeliveryCycle',
  'botDeliveryEvidenceBasis',
  'botDeliveryFrozen',
  'botDeliveryMandate',
  'botDeliveryMandateReceipt',
  'mandateFactInvalidation',
  'botDeliverySession',
  'botCoordinatorMandate',
  'botSchedule',
  'botScheduleRun',
  'botAutomationGrant',
  'botExecutionClaim',
  'botL1Draft',
  'deliveryRequest',
  'agentQueue',
  'unifiedQueueItem',
  'unifiedQueueMeta',
  'unifiedQueueRequest',
] as const // 16

export const BOT_COGNITION_RECORD_KINDS = [
  'botAssistantOptions',
  'botSkillSnapshot',
  'botMemoryUpgrade',
  'botAttentionReviewed',
  'botChatVisibility',
  'botAvatarSeen',
  'botOverviewDisposition',
  'botReminderDismissal',
  'botCanvasSnapshot',
  'botCatalog',
  'botChannelMatter',
  'botMatterFeedback',
  'botChannelReceipt',
  'botRoutingDecision',
  'botChannelIntake',
  'botDirectRequest',
  'botCognitiveReview',
  'botConfigSnapshot',
  'botConversation',
  'botHomeSelection',
  'botHomeRestore',
  'botProjectPreparation', 'botHomeSetup',
  'botConversationSession',
  'botCreation',
  'botDelegationBatch',
  'botDelegationGuardrails',
  'botDelegationTask',
  'botDelegationWorktree',
  'botDelegationWrite',
  'botDelegationTrial',
  'botCandidateRevision',
  'botIntegrationSnapshot',
  'botExternalRequest',
  'botDistillRun',
  'botEpisodicLog',
  'botEvidence',
  'botTaskContext',
  'botFirstRunShaping',
  'botHandoffDraft', 'botHandoffEdit', 'botHandoffAttempt',
  'botMemoryJournal',
  'botMemorySuppression',
  'botMemoryTidyPlan',
  'botMrReviewDraft',
  'botProjectFact',
  'botProjectFactJournal',
  'botQueuedNote',
  'botSetupGuide',
  'botSetupProposal',
  'botSetupReceipt',
  'botStructuredInput',
  'botWatcher',
] as const // 48

export const TEAM_FORGE_RECORD_KINDS = [
  'mergeRequestSources',
  'acceptanceBoard',
  'acceptanceExecution',
  'acceptanceObservation',
  'acceptanceScreenshot',
  'mrTriageBinding',
  'mrTriageDraft',
  'mrTriageItem',
  'teamPendingReport',
] as const // 9

export const EXECUTION_SANDBOX_RECORD_KINDS = [
  'activeProcessLease',
  'projectVerifiers',
  'verifierCredential',
] as const // 3

export const KERNEL_RECORD_KINDS = [
  'agentReviewAttempt',
  'agentRound',
  'agentRun',
  'deletedJobRequest',
  'engineeringPreview',
  'job',
  'jobRequest',
  'recoveryReminderDismissal',
  'mobileAuditEvent',
  'mobileDeviceDraft',
  'mobileOperation',
  'mobileDesktopOpen',
  'mobilePrivate',
  'mobileHostConfig',
  'mobilePairedDevice',
  'mutationReceipt',
  'requestAck',
  'workbenchOpenUiSettings',
] as const

export const RECORD_OWNERSHIP_BY_CONTEXT: Readonly<Record<BoundedContextOwner, readonly string[]>> = {
  'spec-governance': SPEC_GOVERNANCE_RECORD_KINDS,
  'delivery-autonomy': DELIVERY_AUTONOMY_RECORD_KINDS,
  'bot-cognition': BOT_COGNITION_RECORD_KINDS,
  'team-forge': TEAM_FORGE_RECORD_KINDS,
  'execution-sandbox': EXECUTION_SANDBOX_RECORD_KINDS,
  kernel: KERNEL_RECORD_KINDS,
}

const ownerMap = new Map<string, BoundedContextOwner>()
for (const [context, kinds] of Object.entries(RECORD_OWNERSHIP_BY_CONTEXT) as Array<[BoundedContextOwner, readonly string[]]>) {
  for (const kind of kinds) {
    if (ownerMap.has(kind)) {
      throw new Error(`Duplicate record ownership registration for kind "${kind}"`)
    }
    ownerMap.set(kind, context)
  }
}

export type RegisteredRecordKind =
  | (typeof SPEC_GOVERNANCE_RECORD_KINDS)[number]
  | (typeof DELIVERY_AUTONOMY_RECORD_KINDS)[number]
  | (typeof BOT_COGNITION_RECORD_KINDS)[number]
  | (typeof TEAM_FORGE_RECORD_KINDS)[number]
  | (typeof EXECUTION_SANDBOX_RECORD_KINDS)[number]
  | (typeof KERNEL_RECORD_KINDS)[number]

export const OWNER_OF_RECORD_KIND: ReadonlyMap<string, BoundedContextOwner> = ownerMap

export const ACTIVE_RECORD_KIND_COUNT = ownerMap.size

export function ownerOfRecordKind(kind: string): BoundedContextOwner | null {
  return OWNER_OF_RECORD_KIND.get(kind) ?? null
}

export function assertRecordKindOwner(kind: string, expectedOwner: BoundedContextOwner): void {
  const actual = OWNER_OF_RECORD_KIND.get(kind)
  if (actual !== expectedOwner) {
    throw new Error(
      `SINGLE_WRITER_STORE violation: record kind "${kind}" is owned by "${actual ?? 'unregistered'}", not "${expectedOwner}".`,
    )
  }
}
