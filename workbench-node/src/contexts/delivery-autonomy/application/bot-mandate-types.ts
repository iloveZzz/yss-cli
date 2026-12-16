import type { AgentHostKind } from '../../agent-runtime/index.js'
import { join } from 'node:path'
import { z } from 'zod'
import {
  ACTIVE_MANDATE_STATUSES,
  MANDATE_STATUSES,
  TERMINAL_MANDATE_STATUSES,
  type MandateState,
} from '../domain/mandate-state-machine.js'
import type { StoredFrozenSnapshot } from './bot-delivery-types.js'
import type { DeliveryCandidate, PinnedCheckout } from '../../execution-sandbox/index.js'
import type { EditServerHandle } from '../../agent-runtime/index.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import { assertMandatorySecurityConstraints, parseSecurityConstraintObject } from '../../../protocol/wire.js'
import type { StoredVerifierCredential, StoredVerifierSpec, VerifierCapabilityResult } from '../../execution-sandbox/index.js'
import type { ModelRow } from '../../../store.js'

export const BOT_MANDATE_KIND = 'botDeliveryMandate'
export const BOT_MANDATE_CYCLE_KIND = 'botDeliveryCycle'
export const BOT_MANDATE_RECEIPT_KIND = 'botDeliveryMandateReceipt'

export const WORKBENCH_BUDGET_CEILINGS = {
  maxRounds: 24,
  verifierTimeoutMs: 30 * 60 * 1000,
  maxActiveDurationMs: 4 * 60 * 60 * 1000,
  sameErrorThreshold: 10,
} as const

export { MANDATE_STATUSES, TERMINAL_MANDATE_STATUSES }
export type MandateStatus = MandateState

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
  | 'project_facts_invalidated'

export interface MandateLockedSkill {
  referenceContents?: Record<string,string>
  referenceDigests?: Record<string,string>
  id: string
  name: string
  description: string
  source: string
  projectId: string | null
  relPath: string
  absPath?: string
  fingerprint: string
  content: string
}

export interface CoordinatorUpstreamFreezeSummary {
  projectId: string
  frozenOid: string | null
  frozenVersionId?: string | null
  changedFiles?: string[]
  contractSummary?: string | null
}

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
  runtimeHost?: AgentHostKind
  model?: { provider: string, id: string } | null
  thinkingLevel?: string | null
  effectiveConfigDigest?: string
  checkout?: PinnedCheckout
  paths?: string[]
  question?: string | null
  materialDigests?: Record<string, string>
}

export interface StoredMandate {
  /** Assigned by the trusted issuer only, never accepted in the request body. */
  automation?: { runId: string, grantId: string }
  coordinatorId?: string
  upstreamSnapshots?: import('../../../protocol/contracts/bot-matter.js').CandidateSnapshotRef[]
  [key: string]: unknown
  id: string
  deliveryId: string
  revisionNo: number
  parentMandateId: string | null
  version: number
  status: MandateStatus
  queueItemId: string | null
  // Immutable issuance snapshot
  teamBindingId?: string
  candidateKey?: string
  specId: string
  specVersion: string
  specDigest: string
  selectedItemIds: string[]
  mandatoryItemIds: string[]
  implement: {
    projectId: string
    assistantId: string
    assistantName: string
    runtimeHost?: AgentHostKind
    runtimeIdentity?: string
    serviceDigest?: string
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
  /** FR-02.2: Immutable locked skill snapshot at Mandate issuance/revision (replaces full dump; read on demand via read_skill). */
  lockedSkills?: MandateLockedSkill[]
  /** GAP-04: Upstream frozen change summaries injected by Coordinator Mandate. */
  upstreamFreezeSummaries?: CoordinatorUpstreamFreezeSummary[]
  /** FR-03.3: Optional manually confirmed 6-section handoff summary when revising with `contextMode: 'clean'`. */
  cleanHandoffSummary?: string | null
  /** Tracked repo facts security state at issuance/sub-turn start for Category B transition checks. */
  repoFactsSecurityState?: 'clean' | 'blocked_or_removed'
  /** FR-01.2: Immutable sandbox mode locked at Mandate issuance (defaults to implement assistant setting). */
  sandboxMode?: 'off' | 'required'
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

export interface MandateReadOnlyToolTrace {
  at: string
  tool: string
  query?: string
  target?: string
  scope: string
  hitCount: number
  denied: boolean
  reason?: string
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
    memoryUsage?: import('../../../kernel/runtime/memory-security.js').MemoryUsage
    topicHitReasons?: string[]
    readOnlyToolCalls?: MandateReadOnlyToolTrace[]
  }>
  autoReviewToolCalls?: MandateReadOnlyToolTrace[]
  escalations: MandateEscalation[]
  sessionId: string | null
  hostCompacted?: boolean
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
  verifyRecipient?: () => void
  onHostCompacted?: () => void
  onProcessSpawned: (info: { pid: number, pgid: number }) => void
  onProcessExited: (closed?: boolean) => void
}

export interface SubTurnExecutionResult {
  sessionId: string | null
  text: string
  stopReason: string
  tokensUsed?: number | null
  hostCompacted?: boolean
}

export type MandateSubTurnExecutor = (ctx: SubTurnExecutionContext) => Promise<SubTurnExecutionResult>

export interface AutoReviewExecutionContext {
  mandate: StoredMandate
  frozen: StoredFrozenSnapshot
  reviewRoot: string
  signal: AbortSignal
  readonlyTools?: {
    onSearchMemoryAndHistory: (input: { query: string, scope?: string, since?: string, cursor?: string }) => Promise<{ text: string, isError?: boolean }>
    onReadProjectWiki: (input: { action: 'list' | 'search' | 'read', target?: 'project' | 'home', path?: string, query?: string }) => Promise<{ text: string, isError?: boolean }>
    onReadSkill: (input: { skillId: string }) => Promise<{ text: string, isError?: boolean }>
  } | null
  onReadOnlyToolTrace?: (evt: MandateReadOnlyToolTrace) => void
}

export type MandateAutoReviewExecutor = (ctx: AutoReviewExecutionContext) => Promise<{ report: string }>

export interface BotMandateServiceOptions {
  capabilityProbe?: (force?: boolean) => Promise<VerifierCapabilityResult>
  subTurnExecutor?: MandateSubTurnExecutor
  autoReviewExecutor?: MandateAutoReviewExecutor
  requireRuntimeProbeOnIssue?: boolean
  /** Backwards-compatible injection for existing manual test harnesses only. */
  requireDshProbeOnIssue?: boolean
}

export const OCCUPYING_MANDATE_STATUSES: ReadonlySet<MandateStatus> = ACTIVE_MANDATE_STATUSES

const budgetShape = {
  maxRounds: z.int().min(1).max(WORKBENCH_BUDGET_CEILINGS.maxRounds),
  verifierTimeoutMs: z.int().min(1_000).max(WORKBENCH_BUDGET_CEILINGS.verifierTimeoutMs),
  maxActiveDurationMs: z.int().min(1_000).max(WORKBENCH_BUDGET_CEILINGS.maxActiveDurationMs),
  sameErrorThreshold: z.int().min(1).max(WORKBENCH_BUDGET_CEILINGS.sameErrorThreshold),
  maxTokens: z.int().positive().nullable().optional(),
}

const autoReviewShape = {
  enabled: z.boolean().default(false),
  materials: z.array(z.string().max(512)).max(16).default([]),
  question: z.string().max(8 * 1024).nullable().optional(),
}

const triageSourceShape = {
  triageItemId: opaqueId,
  sourceItemIds: z.array(opaqueId).min(1).max(20).optional(),
  mrId: z.string().min(1).max(256),
  headSha: z.string().min(7).max(64),
  contentDigest: z.string().min(16).max(128),
}

const upstreamFreezeSummaryShape = {
  projectId: identifier,
  frozenOid: z.string().max(128).nullable(),
  frozenVersionId: z.string().max(128).nullable().optional(),
  changedFiles: z.array(z.string().max(512)).max(64).optional(),
  contractSummary: z.string().max(4096).nullable().optional(),
}

const budgetSchema = z.object(budgetShape)

const issueMandateShape = {
  requestId: identifier,
  readPaths: z.array(z.string().max(512)).max(64).default([]),
  forbiddenDirs: z.array(z.string().max(512)).max(64).default([]),
  writePaths: z.array(z.string().max(512)).max(64),
  requiredVerifierIds: z.array(z.string().min(1).max(64)).max(16),
  optionalVerifierIds: z.array(z.string().min(1).max(64)).max(16).default([]),
  budget: budgetSchema,
  acknowledgeExistingChanges: z.boolean().default(false),
  autoReview: z.object(autoReviewShape).default({ enabled: false, materials: [] }),
  triageSource: z.object(triageSourceShape).nullable().optional(),
  upstreamFreezeSummaries: z.array(z.object(upstreamFreezeSummaryShape)).max(16).optional(),
  sandboxMode: z.enum(['off', 'required']).optional(),
}

export const issueMandateSchema = z.object(issueMandateShape)

export type IssueMandateInput = z.infer<typeof issueMandateSchema>

export function parseIssueMandateInput(body: unknown): IssueMandateInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkbenchError('INVALID_INPUT', 'Mandate 授权签发格式无效。', 400)
  }
  const raw = body as Record<string, unknown>
  assertMandatorySecurityConstraints(raw, ['requestId', 'writePaths', 'requiredVerifierIds', 'budget'], 'Mandate 授权签发')
  if (raw.budget && typeof raw.budget === 'object' && !Array.isArray(raw.budget)) {
    assertMandatorySecurityConstraints(
      raw.budget as Record<string, unknown>,
      ['maxRounds', 'verifierTimeoutMs', 'maxActiveDurationMs', 'sameErrorThreshold'],
      'Mandate 预算约束',
    )
    parseSecurityConstraintObject(budgetShape, raw.budget, 'Mandate 预算约束')
  }
  if (raw.autoReview !== undefined) {
    parseSecurityConstraintObject(autoReviewShape, raw.autoReview, 'Mandate 链式核对约束')
  }
  if (raw.triageSource !== undefined && raw.triageSource !== null) {
    parseSecurityConstraintObject(triageSourceShape, raw.triageSource, 'Mandate 分诊来源约束')
  }
  if (Array.isArray(raw.upstreamFreezeSummaries)) {
    for (const item of raw.upstreamFreezeSummaries) {
      parseSecurityConstraintObject(upstreamFreezeSummaryShape, item, 'Mandate 上游冻结约束')
    }
  }
  return parseSecurityConstraintObject(issueMandateShape, body, 'Mandate 授权签发')
}

const resolveAnswerQuestionShape = {
  action: z.literal('answer_question'),
  version: z.int().nonnegative(),
  requestId: identifier,
  answer: z.string().trim().min(1).max(16 * 1024),
  acknowledgeExternalModification: z.boolean().default(false),
}

const resolveReviseAndResumeShape = {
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
  cleanHandoffSummary: z.string().max(12 * 1024).nullable().optional(),
  acknowledgeExternalModification: z.boolean().default(false),
}

const resolveManualHandoffShape = {
  action: z.literal('manual_handoff'),
  version: z.int().nonnegative(),
}

const resolveCancelShape = {
  action: z.literal('cancel'),
  version: z.int().nonnegative(),
}

export const resolveSuspensionSchema = z.discriminatedUnion('action', [
  z.object(resolveAnswerQuestionShape),
  z.object(resolveReviseAndResumeShape),
  z.object(resolveManualHandoffShape),
  z.object(resolveCancelShape),
])

export type ResolveSuspensionInput = z.infer<typeof resolveSuspensionSchema>

export function parseResolveSuspensionInput(body: unknown): ResolveSuspensionInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkbenchError('INVALID_INPUT', 'Mandate 挂起处置格式无效。', 400)
  }
  const raw = body as Record<string, unknown>
  assertMandatorySecurityConstraints(raw, ['action', 'version'], 'Mandate 挂起处置')
  switch (raw.action) {
    case 'answer_question':
      assertMandatorySecurityConstraints(raw, ['requestId', 'answer'], 'Mandate 答复续跑')
      return parseSecurityConstraintObject(resolveAnswerQuestionShape, body, 'Mandate 答复续跑')
    case 'revise_and_resume':
      assertMandatorySecurityConstraints(raw, ['requestId'], 'Mandate 升版续跑')
      return parseSecurityConstraintObject(resolveReviseAndResumeShape, body, 'Mandate 升版续跑')
    case 'manual_handoff':
      return parseSecurityConstraintObject(resolveManualHandoffShape, body, 'Mandate 回归手工')
    case 'cancel':
      return parseSecurityConstraintObject(resolveCancelShape, body, 'Mandate 取消终结')
    default:
      throw new WorkbenchError('INVALID_INPUT', '未知的 Mandate 挂起处置动作。', 400)
  }
}

export function parseRevokeMandateInput(body: unknown): { version: number } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkbenchError('INVALID_INPUT', 'Mandate 撤权请求格式无效。', 400)
  }
  const raw = body as Record<string, unknown>
  assertMandatorySecurityConstraints(raw, ['version'], 'Mandate 撤权')
  return parseSecurityConstraintObject({ version: z.int().nonnegative() }, body, 'Mandate 撤权')
}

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
