import { join } from 'node:path'
import { z } from 'zod'
import type { StoredFrozenSnapshot } from './bot-delivery.js'
import type { DeliveryCandidate, PinnedCheckout } from './bot-delivery-worktree.js'
import type { EditServerHandle } from './dsh-acp.js'
import { identifier, opaqueId, sha256 } from './protocol.js'
import type { StoredVerifierCredential, StoredVerifierSpec, VerifierCapabilityResult } from './scoped-verifier.js'
import type { ModelRow } from './store.js'

export const BOT_MANDATE_KIND = 'botDeliveryMandate'
export const BOT_MANDATE_CYCLE_KIND = 'botDeliveryCycle'
export const BOT_MANDATE_RECEIPT_KIND = 'botDeliveryMandateReceipt'

export const WORKBENCH_BUDGET_CEILINGS = {
  maxRounds: 24,
  verifierTimeoutMs: 30 * 60 * 1000,
  maxActiveDurationMs: 4 * 60 * 60 * 1000,
  sameErrorThreshold: 10,
} as const

export type MandateStatus =
  | 'queued'
  | 'running'
  | 'suspended'
  | 'revoking'
  | 'revoking_paused'
  | 'paused'
  | 'manual_handoff'
  | 'frozen'
  | 'auto_review'
  | 'ready_accept'
  | 'superseded'
  | 'terminated'

export type MandateSuspendCategory =
  | 'path_out_of_bounds'
  | 'verifier_unauthorized'
  | 'budget_exhausted'
  | 'same_error_circuit_breaker'
  | 'external_drift'
  | 'verifier_side_effect'
  | 'verifier_runner_error'
  | 'freeze_audit_failed'
  | 'business_question'
  | 'capability_unavailable'
  | 'team_goal_drifted'

export interface MandateBudget {
  maxRounds: number
  verifierTimeoutMs: number
  maxActiveDurationMs: number
  sameErrorThreshold: number
  maxTokens?: number | null
}

export interface LockedAutoReviewConfig {
  enabled: boolean
  projectId?: string
  assistantId?: string
  assistantName?: string
  runtimeHost?: 'dsh' | 'pi'
  model?: { provider: string, id: string } | null
  thinkingLevel?: string | null
  effectiveConfigDigest?: string
  checkout?: PinnedCheckout
  paths?: string[]
  question?: string | null
  materialDigests?: Record<string, string>
}

export interface StoredMandate {
  [key: string]: unknown
  id: string
  deliveryId: string
  revisionNo: number
  parentMandateId: string | null
  version: number
  status: MandateStatus
  queueItemId: string | null
  // Immutable issuance snapshot
  specId: string
  specVersion: string
  specDigest: string
  selectedItemIds: string[]
  mandatoryItemIds: string[]
  implement: {
    projectId: string
    assistantId: string
    assistantName: string
    runtimeHost?: 'dsh' | 'pi'
    model: { provider: string, id: string } | null
    thinkingLevel: string | null
    instruction: string
    effectiveConfigDigest: string
    checkout: PinnedCheckout
    readPaths: string[]
    forbiddenDirs: string[]
    writePaths: string[]
  }
  verifiers: {
    required: StoredVerifierSpec[]
    optional: StoredVerifierSpec[]
    expectedArtifactPaths: string[]
  }
  budget: MandateBudget
  autoReview: LockedAutoReviewConfig
  startingTreeDigest: string
  startingPaths: string[]
  triageSource: {
    triageItemId: string
    sourceItemIds?: string[]
    mrId: string
    headSha: string
    contentDigest: string
  } | null
  contextMode: 'continue' | 'clean'
  issuedBy: string
  issuedAt: string
  // Mutable lifecycle tracking
  frozenId: string | null
  autoReviewStatus: 'not_requested' | 'skipped_drift' | 'running' | 'completed' | 'failed' | 'timeout' | 'stopped'
  autoReviewDetail: string | null
  autoReviewReport: string | null
  supersededById: string | null
  terminatedReason: string | null
  updatedAt: string
}

export interface PendingBusinessQuestion {
  id: string
  prompt: string
  reason: string
  options: string[]
  askedAt: string
  answer: string | null
  answeredAt: string | null
}

export interface MandateEscalation {
  id: string
  category: MandateSuspendCategory
  message: string
  minimalRequest: string | null
  createdAt: string
  resolvedAt: string | null
  resolution: string | null
}

export interface StoredMandateCycle {
  [key: string]: unknown
  mandateId: string
  deliveryId: string
  roundsUsed: number
  activeElapsedMs: number
  tokensReported: number | null
  lastFailureSignature: string | null
  consecutiveSameErrorCount: number
  suspendedCategory: MandateSuspendCategory | null
  suspendedMessage: string | null
  suspendedTreeDigest: string | null
  lastKnownTreeDigest?: string | null
  externalModificationDetected: boolean
  rollbackLocked: boolean
  questionCount?: number
  failureCountsByVerifier?: Record<string, { lastSignature: string | null, count: number }>
  pendingQuestion: PendingBusinessQuestion | null
  credentials: Array<{
    id: string
    verifierId: string
    status: StoredVerifierCredential['status']
    filterTarget: string | null
    worktreeDigestAfter: string
    durationMs: number
    createdAt: string
  }>
  subTurns: Array<{
    roundNo: number
    startedAt: string
    finishedAt: string
    stopReason: string
    textExcerpt: string
    filesWritten: string[]
    verifiersCalled: string[]
    queuedNotesConsumed?: Array<{ id: string, author: string, content: string, createdAt: string }>
  }>
  escalations: MandateEscalation[]
  sessionId: string | null
  updatedAt: string
}

export interface SubTurnExecutionContext {
  mandate: StoredMandate
  cycle: StoredMandateCycle
  candidate: DeliveryCandidate
  roundNo: number
  prompt: string
  editServer: EditServerHandle
  sessionsDir: string
  sessionId: string | null
  signal: AbortSignal
  onProcessSpawned: (info: { pid: number, pgid: number }) => void
  onProcessExited: (closed?: boolean) => void
}

export interface SubTurnExecutionResult {
  sessionId: string | null
  text: string
  stopReason: string
  tokensUsed?: number | null
}

export type MandateSubTurnExecutor = (ctx: SubTurnExecutionContext) => Promise<SubTurnExecutionResult>

export interface AutoReviewExecutionContext {
  mandate: StoredMandate
  frozen: StoredFrozenSnapshot
  reviewRoot: string
  signal: AbortSignal
}

export type MandateAutoReviewExecutor = (ctx: AutoReviewExecutionContext) => Promise<{ report: string }>

export interface BotMandateServiceOptions {
  capabilityProbe?: (force?: boolean) => Promise<VerifierCapabilityResult>
  subTurnExecutor?: MandateSubTurnExecutor
  autoReviewExecutor?: MandateAutoReviewExecutor
  requireDshProbeOnIssue?: boolean
}

export const OCCUPYING_MANDATE_STATUSES = new Set<MandateStatus>([
  'queued',
  'running',
  'suspended',
  'revoking',
  'revoking_paused',
  'paused',
  'frozen',
  'auto_review',
])

const budgetSchema = z.object({
  maxRounds: z.int().min(1).max(WORKBENCH_BUDGET_CEILINGS.maxRounds),
  verifierTimeoutMs: z.int().min(1_000).max(WORKBENCH_BUDGET_CEILINGS.verifierTimeoutMs),
  maxActiveDurationMs: z.int().min(1_000).max(WORKBENCH_BUDGET_CEILINGS.maxActiveDurationMs),
  sameErrorThreshold: z.int().min(1).max(WORKBENCH_BUDGET_CEILINGS.sameErrorThreshold),
  maxTokens: z.int().positive().nullable().optional(),
}).strict()

export const issueMandateSchema = z.object({
  requestId: identifier,
  readPaths: z.array(z.string().max(512)).max(64).default([]),
  forbiddenDirs: z.array(z.string().max(512)).max(64).default([]),
  writePaths: z.array(z.string().max(512)).max(64),
  requiredVerifierIds: z.array(z.string().min(1).max(64)).max(16),
  optionalVerifierIds: z.array(z.string().min(1).max(64)).max(16).default([]),
  budget: budgetSchema,
  acknowledgeExistingChanges: z.boolean().default(false),
  autoReview: z.object({
    enabled: z.boolean().default(false),
    materials: z.array(z.string().max(512)).max(16).default([]),
    question: z.string().max(8 * 1024).nullable().optional(),
  }).strict().default({ enabled: false, materials: [] }),
  triageSource: z.object({
    triageItemId: opaqueId,
    sourceItemIds: z.array(opaqueId).min(1).max(20).optional(),
    mrId: z.string().min(1).max(256),
    headSha: z.string().min(7).max(64),
    contentDigest: z.string().min(16).max(128),
  }).strict().nullable().optional(),
}).strict()

export const resolveSuspensionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('answer_question'),
    version: z.int().nonnegative(),
    requestId: identifier,
    answer: z.string().trim().min(1).max(16 * 1024),
    acknowledgeExternalModification: z.boolean().default(false),
  }).strict(),
  z.object({
    action: z.literal('revise_and_resume'),
    version: z.int().nonnegative(),
    requestId: identifier,
    contextMode: z.enum(['continue', 'clean']).default('continue'),
    addWritePaths: z.array(z.string().max(512)).max(64).default([]),
    addReadPaths: z.array(z.string().max(512)).max(64).default([]),
    requiredVerifierIds: z.array(z.string().min(1).max(64)).max(16).optional(),
    optionalVerifierIds: z.array(z.string().min(1).max(64)).max(16).optional(),
    additionalRounds: z.int().min(0).max(WORKBENCH_BUDGET_CEILINGS.maxRounds).default(0),
    additionalActiveDurationMs: z.int().min(0).max(WORKBENCH_BUDGET_CEILINGS.maxActiveDurationMs).default(0),
    verifierTimeoutMs: z.int().min(1_000).max(WORKBENCH_BUDGET_CEILINGS.verifierTimeoutMs).optional(),
    sameErrorThreshold: z.int().min(1).max(WORKBENCH_BUDGET_CEILINGS.sameErrorThreshold).optional(),
    maxTokens: z.int().positive().nullable().optional(),
    acknowledgeExternalModification: z.boolean().default(false),
  }).strict(),
  z.object({
    action: z.literal('manual_handoff'),
    version: z.int().nonnegative(),
  }).strict(),
  z.object({
    action: z.literal('cancel'),
    version: z.int().nonnegative(),
  }).strict(),
])

export function currentOperator(): string {
  const uid = typeof process.geteuid === 'function' ? process.geteuid() : 'user'
  return `本机操作者 (${uid})`
}

export function asMandate(raw: ModelRow | null): StoredMandate | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.deliveryId !== 'string' || typeof raw.revisionNo !== 'number') {
    return null
  }
  return raw as StoredMandate
}

export function asCycle(raw: ModelRow | null): StoredMandateCycle | null {
  if (!raw || typeof raw.mandateId !== 'string') return null
  return raw as StoredMandateCycle
}

export function pathCoveredBy(relPath: string, prefixes: readonly string[]): boolean {
  if (prefixes.length === 0) return true
  return prefixes.some(p => relPath === p || relPath.startsWith(`${p}/`))
}

export function pathHitsForbidden(relPath: string, forbidden: readonly string[]): boolean {
  return forbidden.some(p => relPath === p || relPath.startsWith(`${p}/`))
}

export function failureSignatureFor(cred: StoredVerifierCredential): string {
  const normalizedHead = cred.logExcerpt
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .slice(-12)
    .join('\n')
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[.\d]*Z\b/g, '<ts>')
    .replace(/\b\d+ms\b/g, '<ms>')
  return sha256(JSON.stringify([cred.verifierId, cred.status, cred.exitCode, normalizedHead]))
}

export function mandateSessionsDir(dataDir: string, deliveryId: string, mandateId: string): string {
  return join(dataDir, 'bot-mandate-sessions', `${deliveryId}-${mandateId}`)
}

/**
 * Orchestrates immutable Mandate version chains, bounded self-driving loops, early-exit verifier backfill,
 * suspension/recovery, auto-freeze, pre-approved chained auto-review, and emergency revocation (FR-01~04, FR-08~09).
 */
