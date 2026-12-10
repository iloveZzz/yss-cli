/**
 * Authoritative Single-Writer Record Ownership Registry (FR-04 / AC-04, SQLite Schema v3/v4 zero DDL change).
 * Registers all 8 business core tables, 4 system tables, 83 active `workbench_records.kind` entries,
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
  'specMaterialReview',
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
] as const // 26

export const DELIVERY_AUTONOMY_RECORD_KINDS = [
  'botDelivery',
  'botDeliveryAcceptanceRequest',
  'botDeliveryCandidate',
  'botDeliveryCycle',
  'botDeliveryEvidenceBasis',
  'botDeliveryFrozen',
  'botDeliveryMandate',
  'botDeliveryMandateReceipt',
  'botDeliverySession',
  'botCoordinatorMandate',
  'botL1Draft',
  'deliveryRequest',
  'agentQueue',
  'unifiedQueueItem',
  'unifiedQueueMeta',
  'unifiedQueueRequest',
] as const // 16

export const BOT_COGNITION_RECORD_KINDS = [
  'botAssistantOptions',
  'botAttentionReviewed',
  'botOverviewDisposition',
  'botCanvasSnapshot',
  'botCatalog',
  'botCognitiveReview',
  'botConfigSnapshot',
  'botConversation',
  'botHomeSelection',
  'botHomeRestore',
  'botConversationSession',
  'botCreation',
  'botExternalRequest',
  'botDistillRun',
  'botEpisodicLog',
  'botEvidence',
  'botFirstRunShaping',
  'botHandoffDraft',
  'botMemoryJournal',
  'botMemorySuppression',
  'botMemoryTidyPlan',
  'botProjectFact',
  'botProjectFactJournal',
  'botQueuedNote',
  'botSetupGuide',
  'botSetupProposal',
  'botSetupReceipt',
  'botStructuredInput',
  'botWatcher',
] as const // 24

export const TEAM_FORGE_RECORD_KINDS = [
  'mergeRequestSources',
  'mrTriageBinding',
  'mrTriageDraft',
  'mrTriageItem',
  'teamPendingReport',
] as const // 5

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
  'mutationReceipt',
  'requestAck',
  'workbenchOpenUiSettings',
] as const // 10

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

export const OWNER_OF_RECORD_KIND: ReadonlyMap<string, BoundedContextOwner> = ownerMap

export const ACTIVE_RECORD_KIND_COUNT = ownerMap.size // 25 + 16 + 24 + 5 + 3 + 9 = 82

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
