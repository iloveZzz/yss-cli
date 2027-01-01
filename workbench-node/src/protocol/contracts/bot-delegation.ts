import { z } from 'zod'
import { botPermissions, type BotPermission } from './bot-access.js'

export const BOT_DELEGATION_TASK_KIND = 'botDelegationTask'
export const BOT_DELEGATION_BATCH_KIND = 'botDelegationBatch'
export const BOT_DELEGATION_GUARDRAILS_KIND = 'botDelegationGuardrails'

export const DELEGATION_STATUSES = [
  'queued',
  'running',
  'waiting_children',
  'waiting_human',
  'canceling',
  'completed',
  'failed',
  'timed_out',
  'interrupted',
  'canceled',
  'unverifiable',
] as const

export type DelegationStatus = (typeof DELEGATION_STATUSES)[number]

/** Compact, access-checked run board entry. Full replies and evidence stay in the trace. */
export interface BoardCollaboration {
  id: string
  traceId: string
  section: 'attention' | 'running' | 'recent'
  status: DelegationStatus
  title: string
  callerId: string
  caller: string
  calleeId: string
  callee: string
  projectId: string | null
  projectName: string | null
  updatedAt: string
  paused: boolean
  note: string
  canViewTrace: boolean
  conversationId: string | null
  jobId: string | null
}

export const DELEGATION_STATUS_LABELS: Readonly<Record<DelegationStatus, string>> = {
  queued: '排队中',
  running: '执行中',
  waiting_children: '等待下属收敛',
  waiting_human: '待人工确认',
  canceling: '正在中止',
  completed: '已完成',
  failed: '执行失败',
  timed_out: '已超时',
  interrupted: '已中断',
  canceled: '已中止',
  unverifiable: '状态未证实',
}

export const DELEGATION_EXECUTION_MODES = ['sync_wait', 'async_notify'] as const
export type DelegationExecutionMode = (typeof DELEGATION_EXECUTION_MODES)[number]

export const DELEGATION_JOIN_POLICIES = ['all', 'each'] as const
export type DelegationJoinPolicy = (typeof DELEGATION_JOIN_POLICIES)[number]

export const DELEGATION_FILTER_BUCKETS = [
  'all',
  'active',
  'waiting_human',
  'failed_or_interrupted',
  'completed',
] as const
export const delegationFilterBucketSchema = z.enum(DELEGATION_FILTER_BUCKETS)
export type DelegationFilterBucket = (typeof DELEGATION_FILTER_BUCKETS)[number]

export const DELEGATION_BATCH_WAKE_STATUSES = [
  'waiting',
  'wakeup_queued',
  'woken',
  'aborted',
  'interrupted',
] as const
export type DelegationBatchWakeStatus = (typeof DELEGATION_BATCH_WAKE_STATUSES)[number]

export const assistantDelegationTargetModes = ['all_active', 'selected'] as const
export type AssistantDelegationTargetMode = (typeof assistantDelegationTargetModes)[number]

export interface AssistantDelegationPolicy {
  allowBeingDelegated: boolean
  canDelegate: boolean
  allowedTargetMode: AssistantDelegationTargetMode
  allowedTargetIds: string[]
}

export function defaultAssistantDelegationPolicy(): AssistantDelegationPolicy {
  return {
    allowBeingDelegated: true,
    canDelegate: true,
    allowedTargetMode: 'all_active',
    allowedTargetIds: [],
  }
}

export const assistantDelegationPolicySchema = z.object({
  allowBeingDelegated: z.boolean().default(true),
  canDelegate: z.boolean().default(true),
  allowedTargetMode: z.enum(assistantDelegationTargetModes).default('all_active'),
  allowedTargetIds: z.array(z.string().trim().min(1).max(128)).max(100).default([]),
})

export function parseAssistantDelegationPolicy(raw: unknown): AssistantDelegationPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaultAssistantDelegationPolicy()
  }
  const parsed = assistantDelegationPolicySchema.safeParse(raw)
  if (!parsed.success) return defaultAssistantDelegationPolicy()
  return {
    allowBeingDelegated: parsed.data.allowBeingDelegated,
    canDelegate: parsed.data.canDelegate,
    allowedTargetMode: parsed.data.allowedTargetMode,
    allowedTargetIds: [...new Set(parsed.data.allowedTargetIds)],
  }
}

export interface WorkbenchDelegationGuardrails {
  maxDepth: number
  maxConcurrentFanOut: number
  maxCumulativeFanOut: number
  defaultTimeoutSec: number
  updatedAt?: string
}

export const DEFAULT_DELEGATION_GUARDRAILS: Readonly<Omit<WorkbenchDelegationGuardrails, 'updatedAt'>> = {
  maxDepth: 3,
  maxConcurrentFanOut: 4,
  maxCumulativeFanOut: 8,
  defaultTimeoutSec: 900,
}

export const DELEGATION_GUARDRAILS_BOUNDS = {
  maxDepth: { min: 1, max: 5 },
  maxConcurrentFanOut: { min: 1, max: 8 },
  maxCumulativeFanOut: { min: 1, max: 16 },
  defaultTimeoutSec: { min: 60, max: 3600 },
} as const

export const workbenchDelegationGuardrailsSchema = z.object({
  maxDepth: z.number().int().min(DELEGATION_GUARDRAILS_BOUNDS.maxDepth.min).max(DELEGATION_GUARDRAILS_BOUNDS.maxDepth.max),
  maxConcurrentFanOut: z.number().int().min(DELEGATION_GUARDRAILS_BOUNDS.maxConcurrentFanOut.min).max(DELEGATION_GUARDRAILS_BOUNDS.maxConcurrentFanOut.max),
  maxCumulativeFanOut: z.number().int().min(DELEGATION_GUARDRAILS_BOUNDS.maxCumulativeFanOut.min).max(DELEGATION_GUARDRAILS_BOUNDS.maxCumulativeFanOut.max),
  defaultTimeoutSec: z.number().int().min(DELEGATION_GUARDRAILS_BOUNDS.defaultTimeoutSec.min).max(DELEGATION_GUARDRAILS_BOUNDS.defaultTimeoutSec.max),
})

export const DELEGATION_SUMMARY_MAX_CHARS = 4_000
export const DELEGATION_REPLY_PAGE_DEFAULT_CHARS = 4_000
export const DELEGATION_REPLY_PAGE_MAX_CHARS = 16_000

export interface DelegationTimelineEntry {
  at: string
  status: DelegationStatus
  reason?: string | null
  attempt?: number
}

export interface DelegationAttemptRecord {
  attempt: number
  kind: 'initial' | 'follow_up' | 'retry'
  /** Immutable acceptance coordinates. Older rows only carried these on the task. */
  parentJobId?: string
  batchId?: string | null
  requestId?: string | null
  requestDigest?: string
  inputVersion?: string | null
  managedIdentity?: string
  checkoutIdentity?: string | null
  effectivePermission?: BotPermission
  executionMode?: DelegationExecutionMode
  joinPolicy?: DelegationJoinPolicy
  timeoutSec?: number
  calleeAssistantNameSnapshot?: string
  targetProjectName?: string | null
  evidenceRef?: string | null
  changeFilePaths?: string[]
  fullReplyLength?: number
  fullReplyTruncated?: boolean
  structuredResult?: unknown
  prompt: string
  jobId: string | null
  status: DelegationStatus
  startedAt: string
  endedAt: string | null
  durationMs: number | null
  summary: string | null
  failureCode: string | null
  failureDetail: string | null
}

export interface DelegationSourceTombstone {
  conversationId: string
  title: string
  deletedAt: string
}

export interface DelegationTaskRecord {
  callerIdentityDigest?: string
  callerScopeDigest?: string
  roleRevision?: number
  /** Only trusted dispatch may assign a managed workspace. Never expose a filesystem path here. */
  homeDelegation?: boolean
  dependencyVersions?: Record<string,string>
  worktreeId?: string
  worktreeReviewVersion?: number
  worktreeReviewRevision?: string
  worktreeKey?: string
  worktreeDependencies?: string[]
  worktreeChecks?: string[]
  boardRun?: {
    key: string
    verifier: string
    config: string
    checks: import('../acceptance-board.js').CandidateCheck[]
  }
  linkedFrom?: string
  worktreeResult?: 'candidate' | 'written' | 'reclaimed' | 'review'
  worktreeNote?: string
  id: string
  audienceRevision?: number
  callerDigest?: string
  recipientDigest?: string
  recipientService?: string
  matterId?: string | null
  /** Pinned to the original invitation even when the same assistant is later invited again. */
  matterInvitationId?: string
  permissionCap?: BotPermission
  /** Unstarted work paused by a change of control or exhausted budget. */
  paused?: boolean
  startRequestId?: string | null
  /** A nested continuation uses the same task and attempt as its originating round. */
  summaryBatchId?: string | null
  traceId: string
  batchId: string | null
  idempotencyKey: string | null
  rootConversationId: string
  rootConversationTitle: string
  rootJobId: string
  parentConversationId: string
  parentJobId: string
  parentDelegationId: string | null
  parentChannelId: string | null
  hopDepth: number
  ancestorAssistantIds: string[]
  callerAssistantId: string
  callerAssistantNameSnapshot: string
  calleeAssistantId: string
  calleeAssistantNameSnapshot: string
  calleeConversationId: string | null
  targetProjectId: string | null
  targetProjectName: string | null
  effectivePermission: BotPermission
  executionMode: DelegationExecutionMode
  joinPolicy: DelegationJoinPolicy
  title: string
  taskBrief: string
  expectedOutputHint: string | null
  timeoutSec: number
  deadlineAt: string
  status: DelegationStatus
  attemptCount: number
  queuedReason: string | null
  waitingReason: string | null
  waitingType: 'writeApproval' | 'guiForeground' | 'guiUpload' | 'guiHandoff' | 'question' | 'structuredInput' | null
  failureCode: string | null
  failureDetail: string | null
  resultSummary: string | null
  structuredResult: unknown | null
  fullReplyTruncated: boolean
  fullReplyLength: number
  changeFilePaths: string[]
  evidenceRef: string | null
  lastCalleeJobId: string | null
  protectiveWriteLockHeld: boolean
  sourceTombstone: DelegationSourceTombstone | null
  createdAt: string
  startedAt: string | null
  endedAt: string | null
  updatedAt: string
  durationMs: number | null
  attempts: DelegationAttemptRecord[]
  timeline: DelegationTimelineEntry[]
}

export type DelegationReceiptStatus = 'generated' | 'pending' | 'unknown' | 'accepted' | 'processed' | 'aborted'

export const DELEGATION_RECEIPT_DECISIONS = ['accepted', 'returned', 'follow_up', 'stale'] as const
export type DelegationReceiptDecision = typeof DELEGATION_RECEIPT_DECISIONS[number]

export interface TransferWakeup {
  requestId: string
  recipientId: string
  digest: string
}

export interface DelegationBatchRecord {
  originalRecipientId?: string
  recipientIdentityDigest?: string
  materialScopeDigest?: string
  roleRevision?: number
  transfer?: import('./bot-matter.js').ReceiptTransfer
  recipientBlocked?: boolean
  id: string
  audienceRevision?: number
  callerDigest?: string
  recipientDigest?: string
  recipientService?: string
  matterId?: string | null
  parentAttempt?: number
  memberAttempts?: Record<string, number>
  forwardedToBatchId?: string
  dispatchClosedAt?: string | null
  receiptStatus?: DelegationReceiptStatus
  deliveryRequestId?: string | null
  acceptedJobId?: string | null
  processedAt?: string | null
  coldRecoveryAt?: string | null
  decisions?: Record<string, { decision: DelegationReceiptDecision; jobId: string; attempt: number; reason: string; at: string }>
  paused?: boolean
  manualSummary?: boolean
  traceId: string
  parentConversationId: string
  parentJobId: string
  parentDelegationId: string | null
  wakeTargetAssistantId: string
  parentChannelId: string | null
  joinPolicy: DelegationJoinPolicy
  delegationIds: string[]
  wokenDelegationIds: string[]
  wakeStatus: DelegationBatchWakeStatus
  wakeCancelReason: string | null
  createdAt: string
  updatedAt: string
}

export interface DelegationCatalogEntry {
  id: string
  name: string
  title: string
  profile: string
  defaultProjectName: string | null
  effectivePermission: BotPermission
  permissionLabel: string
  enabledSkillNames: string[]
  capability?: import('./bot-channel-capabilities.js').ChannelCapability
  supportsVision: boolean
  guiControlLevel: string
  busy: boolean
}

export interface DelegationReceiptSummary {
  delegationId: string
  attempt: number
  inputVersion: string | null
  evidenceRef: string | null
  traceId: string
  calleeAssistantId: string
  calleeAssistantName: string
  status: DelegationStatus
  statusLabel: string
  durationMs: number | null
  targetProjectName: string | null
  effectivePermission: BotPermission
  summary: string | null
  structuredResult: unknown | null
  changedFiles: string[]
  hasMoreReply: boolean
  errorOrRiskNote: string | null
}

export interface DelegationTreeNodeView {
  task: DelegationTaskRecord
  receipt?: {
    batchId: string
    status: DelegationReceiptStatus
    reason: string | null
    canRecover: boolean
    recipientId: string
    coldRecoveryAt?: string | null
  }
  calleeArchived: boolean
  canRetry: boolean
  canCancel: boolean
  canReconcileUnverifiable: boolean
  canOpenConversation: boolean
  canViewTrace: boolean
  maskedUnauthorized?: boolean
  children: DelegationTreeNodeView[]
}

export const delegateToolInputSchema = z.object({
  targetAssistantId: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(120),
  taskBrief: z.string().trim().min(1).max(32_768),
  relayFrom: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  linkedFrom: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  dependsOn: z.array(z.string().regex(/^[0-9a-f]{32}$/)).max(16).optional(),
  requiredVerifierIds: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)).max(20).optional(),
  requiredChecks: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  needsLocalChanges: z.boolean().optional(),
  expectedOutputHint: z.string().trim().max(2000).optional(),
  projectTarget: z.string().trim().max(256).optional(),
  executionMode: z.enum(DELEGATION_EXECUTION_MODES).default('async_notify'),
  joinPolicy: z.enum(DELEGATION_JOIN_POLICIES).default('all'),
  permissionCap: z.enum(botPermissions).optional(),
  timeoutSec: z.number().int().optional(),
  requestId: z.string().trim().min(1).max(128).optional(),
})

export const followUpDelegationToolInputSchema = z.object({
  delegationId: z.string().trim().min(1).max(128),
  requestId: z.string().trim().min(1).max(128).optional(),
  prompt: z.string().trim().min(1).max(32_768),
  executionMode: z.enum(DELEGATION_EXECUTION_MODES).default('async_notify'),
  joinPolicy: z.enum(DELEGATION_JOIN_POLICIES).default('all'),
  timeoutSec: z.number().int().optional(),
})

export const readDelegationToolInputSchema = z.object({
  delegationId: z.string().trim().min(1).max(128),
  attempt: z.number().int().positive().optional(),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(200).max(DELEGATION_REPLY_PAGE_MAX_CHARS).default(DELEGATION_REPLY_PAGE_DEFAULT_CHARS),
})

export const cancelDelegationToolInputSchema = z.object({
  delegationId: z.string().trim().min(1).max(128),
  reason: z.string().trim().max(400).optional(),
})
