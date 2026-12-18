import type { AgentHostKind } from '../../agent-runtime/index.js'
import { join } from 'node:path'
import { z } from 'zod'
import { MAX_ACCEPTANCE_ITEMS, type DeliveryAcceptanceItem } from '../infrastructure/bot-delivery-evidence.js'
import { WORKTREES_DIR, type PinnedCheckout } from '../../execution-sandbox/index.js'
import { digest as digestSchema, identifier, opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import type { ModelRow } from '../../../store.js'

export const DELIVERY_TASK_KIND = 'botDelivery'
export const DELIVERY_CANDIDATE_KIND = 'botDeliveryCandidate'
export const DELIVERY_FROZEN_KIND = 'botDeliveryFrozen'
export const DELIVERY_SESSION_KIND = 'botDeliverySession'
export const DELIVERY_REQUEST_KIND = 'deliveryRequest'
export const DELIVERY_MAX_ROUNDS = 48
export const ACCEPTANCE_REQUEST_KIND = 'botDeliveryAcceptanceRequest'

export const targetSchema = z.object({
  projectId: identifier,
  assistantId: identifier,
  base: z.string().max(512).nullable(),
  paths: z.array(z.string().max(512)).max(64),
}).strict()

export const draftSchema = z.object({
  purpose: z.enum(['verify', 'implement', 'fix', 'analyze']).optional(),
  note: z.string().max(8000).optional(),
  repairAfterCheck: z.boolean().optional(),
  checks: z.array(z.object({ id: z.string().min(1).max(64), configDigest: digestSchema }).strict()).max(32).optional(),
  goal: z.string().min(1).max(8 * 1024),
  deliverable: z.string().min(1).max(8 * 1024),
  items: z.array(z.string().min(1).max(256)).max(MAX_ACCEPTANCE_ITEMS),
  implement: targetSchema,
  review: targetSchema.nullable(),
  reviewQuestion: z.string().max(8 * 1024).nullable(),
}).strict()

export const roundInputSchema = z.object({
  // Focus only narrows this round. It never removes an item from the acceptance basis.
  inspect: z.array(z.string().trim().min(1).max(256)).min(1).max(MAX_ACCEPTANCE_ITEMS).optional(),
  role: z.enum(['implement', 'review']),
  edit: z.boolean(),
  includeSpec: z.boolean(),
  note: z.string().max(16 * 1024),
  materials: z.array(z.string().max(16 * 1024)).max(32),
}).strict()

export const evidenceInputSchema = z.object({
  itemId: z.string().min(1).max(128),
  jobId: opaqueId,
  outcome: z.enum(['passed', 'failed', 'notRun', 'unverified']),
  kind: z.enum(['actual', 'integration', 'environment']).optional(),
  method: z.string().trim().min(1).max(2048),
  environment: z.string().trim().min(1).max(2048),
  observation: z.string().trim().min(1).max(8 * 1024),
}).strict()

export const basisInputOptionalSchema = z.object({
  kind: z.enum(['commandOutput', 'ciResult', 'manualObservation']),
  reference: z.string().nullable().optional(),
  text: z.string(),
}).strict()

export const teamBindingInputSchema = z.object({
  mode: z.enum(['teamBound', 'localOnly']),
  projectId: z.string().min(1).max(100).optional(),
  teamSpecId: z.string().min(1).max(100).optional(),
  roundId: z.string().min(1).max(100).optional(),
  goalVersion: z.string().min(1).max(100).optional(),
  stepId: z.string().min(1).max(100).optional(),
  offlineDraft: z.boolean().optional(),
}).strict()

/** Intersection with the original authorization, recalculated for each operation. */
export interface DeliveryWindow {
  items: string[]
  paused: string[]
  paths?: string[]
}

export interface DeliveryTeamBinding {
  mode: 'teamBound' | 'localOnly'
  projectId?: string
  teamSpecId?: string
  roundId?: string
  goalVersion?: string
  stepId?: string
  repository?: string
  specDigest?: string
  roundCandidate?: string
  lockedItemIds?: string[]
  bindingId?: string | null
  bindingState?: 'bound' | 'draftOffline' | 'drifted' | 'exitedReadOnly' | 'ended'
  driftReason?: string | null
  driftSpecChanged?: boolean
  accountId?: string
  boundAt?: string
}

export interface DeliveryHandoffOrigin {
  roundId: string
  stepId: string
  reportId: string
  originalActor: string
  patchDigest: string
  baselineHead: string
  losslessTreeOid: string
}

export interface DeliveryReturnedOrigin {
  roundId: string
  stepId: string
  itemIds: string[]
  reasons: Array<{ itemId: string, actor: string, at: string, reason: string }>
  resolvesReportIds: string[]
}

export const createSchema = z.object({
  copiedFrom: z.object({ id: opaqueId, version: z.int().positive() }).strict().optional(),
  specId: opaqueId,
  specVersion: z.string().min(1).max(256),
  draft: draftSchema,
  teamBinding: teamBindingInputSchema.optional(),
  returnedOrigin: z.object({
    roundId: z.string().min(1).max(100),
    stepId: z.string().min(1).max(100),
    itemIds: z.array(z.string().min(1).max(128)).max(200),
    reasons: z.array(z.object({
      itemId: z.string().min(1).max(128),
      actor: z.string().min(1).max(100),
      at: z.string().min(1).max(64),
      reason: z.string().min(1).max(4000),
    }).strict()).max(200),
    resolvesReportIds: z.array(z.string().min(1).max(100)).max(64).default([]),
  }).strict().optional(),
}).strict()

export const acceptanceFields = z.object({
  requestId: opaqueId,
  specId: opaqueId,
  frozenId: opaqueId,
  passed: z.boolean(),
  reason: z.string().trim().min(1).max(8 * 1024),
})
export type AcceptanceFields = z.infer<typeof acceptanceFields>
export type AcceptanceEntry = 'workbench' | 'dsh'
export type AcceptanceRequest = AcceptanceFields & {
  deliveryId: string
  entry: AcceptanceEntry
  revision: number
  specVersion: string
  createdAt: string
  state: 'prepared' | 'pending' | 'failed'
  failure?: string
}

export const commandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('revise'), version: z.int().nonnegative(), draft: draftSchema,
    specVersion: z.string().min(1).max(256).optional() }).strict(),
  z.object({ action: z.literal('trash'), version: z.int().positive(), end: z.boolean().default(false) }).strict(),
  z.object({ action: z.literal('restore'), version: z.int().positive() }).strict(),
  z.object({ action: z.literal('workspace'), version: z.int().nonnegative() }).strict(),
  z.object({
    action: z.literal('prepare'),
    version: z.int().nonnegative(),
    requestId: opaqueId,
    input: roundInputSchema,
  }).strict(),
  z.object({
    action: z.literal('freeze'),
    version: z.int().nonnegative(),
    manualBasis: z.string().max(16 * 1024).nullable().optional(),
  }).strict(),
  z.object({
    action: z.literal('evidence'),
    version: z.int().nonnegative(),
    frozenId: opaqueId,
    input: evidenceInputSchema,
    basis: basisInputOptionalSchema.nullable().optional(),
  }).strict(),
  z.object({
    action: z.literal('attachEvidence'),
    version: z.int().nonnegative(),
    evidenceId: opaqueId,
    basis: basisInputOptionalSchema,
  }).strict(),
  z.object({
    action: z.literal('verifyGitlabCi'),
    version: z.int().nonnegative(),
    frozenId: opaqueId,
    itemId: z.string().min(1).max(128),
    jobId: opaqueId,
    gitlabJobRef: z.string().min(1).max(2048),
    method: z.string().max(2048).optional(),
    environment: z.string().max(2048).optional(),
    observation: z.string().max(8 * 1024).optional(),
  }).strict(),
  z.object({
    action: z.literal('verifyCi'),
    version: z.int().nonnegative(),
    frozenId: opaqueId,
    itemId: z.string().min(1).max(128),
    jobId: opaqueId,
    ciRef: z.string().min(1).max(2048),
    platform: z.enum(['auto', 'gitlab', 'github']).default('auto'),
    method: z.string().max(2048).optional(),
    environment: z.string().max(2048).optional(),
    observation: z.string().max(8 * 1024).optional(),
  }).strict(),
  z.object({
    action: z.literal('review'),
    version: z.int().nonnegative(),
    frozenId: opaqueId,
    jobId: opaqueId,
    clear: z.boolean(),
    basis: z.string().min(1).max(16 * 1024),
  }).strict(),
  acceptanceFields.extend({ action: z.literal('decide'), version: z.int().nonnegative() }).strict(),
  z.object({ action: z.literal('cancel'), version: z.int().nonnegative() }).strict(),
])

export type DeliveryStatus =
  | 'draft'
  | 'review'
  | 'running'
  | 'admissionPending'
  | 'stopPending'
  | 'canceling'
  | 'canceled'
  | 'passed'
  | 'returned'

export interface ResolvedTarget {
  projectId: string
  assistantId: string
  assistantName: string
  runtimeHost?: AgentHostKind
  model: { provider: string, id: string } | null
  thinkingLevel: string | null
  instruction: string
  checkout: PinnedCheckout
  base: string | null
  paths: string[]
  effectiveConfigDigest?: string
  permissionLimit?: 'readOnly' | 'requestEdit'
  folderMode?: 'default' | 'selected' | 'blocked'
  allowedFolders?: string[]
}

export interface DeliveryScope {
  sourceVersion?: string
  changes?: string[]
  revision: number
  candidateKey: string
  draft: z.infer<typeof draftSchema>
  items: DeliveryAcceptanceItem[]
  implement: ResolvedTarget
  review: ResolvedTarget | null
}

export interface StoredAttempt {
  checkNames?: string[]
  findings?: { item: string; observation: string; result: 'issue' | 'needsTest' | 'experience' | 'blocked' }[]
  checks?: { name: string; credentialId: string; status: string; covered: number }[]
  skillPins?: Array<{id:string,fingerprint:string}>
  id: string
  requestId: string
  revision: number
  input: z.infer<typeof roundInputSchema>
  previewDigest: string
  runtimeHost?: AgentHostKind
  runtimeIdentity: string
  model: { provider: string, id: string } | null
  thinkingLevel: string | null
  prompt: string
  frozenId: string | null
  readable: boolean
  withdrawn: boolean
  stopRequested: boolean
  settledLocallyAt: string | null
  jobId: string | null
  /** FR-02.3: Category B project-fact invalidation marker (forces 409 on prepare->send). */
  projectFactsInvalidated?: boolean
  projectFactsInvalidatedReason?: string | null
  repoFactsSecurityState?: 'clean' | 'blocked_or_removed'
  contextInjection?: {
    sessionResumed: boolean
    coldRebuildReason: string | null
    deltaSummary: string[]
    residentMemoryCount: number
    dynamicMemoryCount: number
    residentFactCount: number
    dynamicFactCount: number
    repoFactCount: number
    recentWorkCount: number
    skillIndexCount: number
    memoryUsage?: import('../../../kernel/runtime/memory-security.js').MemoryUsage
    topicHitReasons: string[]
    hasHandoffSummary: boolean
  }
  createdAt: string
}

export interface StoredFrozenRef {
  format?: 2
  id: string
  digest: string
  revision: number
  createdAt: string
  anchor: string | null
}

export interface StoredFrozenChange {
  path: string
  previousPath?: string | null
  before: string | null
  after: string | null
  afterBlobSha256?: string | null
  afterByteLength?: number | null
  jobId: string | null
  beforeDescriptor: { mode: number } | null
  afterDescriptor: { mode: number } | null
}

export interface StoredFrozenSnapshot {
  baselineOnly?: boolean
  [key: string]: unknown
  version: StoredFrozenRef
  itemIds?: string[]
  component?: string
  dependencyDigest?: string
  upstreamSnapshots?: import('../../../protocol/contracts/bot-matter.js').CandidateSnapshotRef[]
  verifierRuns?: { id: string, verifierId: string, logDigest: string, covered: unknown[] }[]
  proofVersion?: 1
  inputs?: Array<{ repository: string, version: string }>
  teamBindingId?: string
  deliveryId: string
  baseline: string
  prefix?: string
  checkout: Record<string, unknown>
  ignoredArtifactPaths?: string[]
  expectedArtifactPaths?: string[]
  manualBasis: string | null
  changes: StoredFrozenChange[]
  worktreeDigest?: string
  losslessTreeOid?: string | null
  patchBlobSha256?: string | null
  patchByteLength?: number | null
  diffText?: string
}

export function frozenDigest(snapshot: StoredFrozenSnapshot, diff = snapshot.diffText, baseline = snapshot.baseline) {
  const material: unknown[] = [baseline]
  if (snapshot.losslessTreeOid) material.push(snapshot.losslessTreeOid)
  material.push(snapshot.changes, diff, snapshot.manualBasis ?? null)
  if (snapshot.version.format === 2) material.push(2, snapshot.teamBindingId, snapshot.itemIds,
    snapshot.component, snapshot.dependencyDigest, snapshot.inputs, snapshot.worktreeDigest, snapshot.patchBlobSha256)
  if (snapshot.ignoredArtifactPaths) material.push('ignored-output/v1', snapshot.ignoredArtifactPaths)
  if (snapshot.baselineOnly) material.push('baseline/v1')
  if (snapshot.proofVersion === 1) material.push('verified/v1', snapshot.upstreamSnapshots, snapshot.verifierRuns)
  return sha256(JSON.stringify(material))
}

export interface StoredEvidence {
  credentialId?: string
  id: string
  revision: number
  frozenId: string
  input: z.infer<typeof evidenceInputSchema>
  checkout: Record<string, unknown>
  operator: string
  createdAt: string
  basisKind: 'commandOutput' | 'ciResult' | 'manualObservation' | null
}

export interface StoredReview {
  id: string
  revision: number
  frozenId: string
  jobId: string
  clear: boolean
  basis: string
  operator: string
  createdAt: string
}

export interface StoredReceipt {
  requestId: string
  source: Record<string, unknown>
  frozen: StoredFrozenRef
  items: string[]
  evidenceIds: string[]
  jobIds: string[]
  passed: boolean
  reason: string
  operator: string
  createdAt: string
}

export function receiptMatches(receipt: StoredReceipt, request: AcceptanceRequest): boolean {
  return receipt.requestId === request.requestId && receipt.source.specId === request.specId
    && receipt.source.version === request.specVersion && receipt.frozen.id === request.frozenId
    && receipt.frozen.revision === request.revision && receipt.passed === request.passed
    && receipt.reason === request.reason
}

export interface StoredDeliveryTask {
  trash?: { at: string, by: string, previousStatus: DeliveryStatus }
  copiedFrom?: { id: string, revision: number, sourceVersion: string }
  [key: string]: unknown
  id: string
  version: number
  status: DeliveryStatus
  source: Record<string, unknown> & { specId: string, title: string, version: string }
  createdAt: string
  updatedAt: string
  blocked: string | null
  dispatchRequestId?: string
  scopes: DeliveryScope[]
  attempts: StoredAttempt[]
  freezes: StoredFrozenRef[]
  evidences: StoredEvidence[]
  reviews: StoredReview[]
  receipts: StoredReceipt[]
  teamBinding?: DeliveryTeamBinding
  handoffOrigin?: DeliveryHandoffOrigin
  returnedOrigin?: DeliveryReturnedOrigin
}

export interface InFlightRun {
  deliveryId: string
  jobId: string
  controller: AbortController
  done: Promise<void>
}

export function currentOperator(): string {
  const uid = typeof process.geteuid === 'function' ? process.geteuid() : 'user'
  return `本机操作者 (${uid})`
}

export function assertPlatformSupported(): void {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new WorkbenchError(
      'UNSUPPORTED_PLATFORM',
      'Bot 工程交付隔离执行当前仅支持 macOS Apple Silicon。',
      501,
    )
  }
}

export function toBotCheckout(project: ModelRow, pinned: PinnedCheckout) {
  return {
    projectId: pinned.projectId,
    name: String(project.name ?? pinned.projectId),
    path: pinned.rootPath,
    branch: pinned.expectedBranch,
    head: pinned.expectedHead,
    digest: pinned.gitBaseline.indexDigest,
  }
}

export function asDeliveryTask(raw: ModelRow | null): StoredDeliveryTask | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.version !== 'number' || typeof raw.status !== 'string' || !Array.isArray(raw.scopes)) {
    return null
  }
  const source = raw.source as (Record<string, unknown> & { specId: string, title: string, version: string }) | undefined
  if (!source || typeof source.specId !== 'string') return null
  return {
    id: raw.id,
    version: raw.version,
    status: raw.status as DeliveryStatus,
    ...(raw.trash && typeof raw.trash === 'object' ? { trash: raw.trash as StoredDeliveryTask['trash'] } : {}),
    ...(raw.copiedFrom && typeof raw.copiedFrom === 'object' ? { copiedFrom: raw.copiedFrom as StoredDeliveryTask['copiedFrom'] } : {}),
    source,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    blocked: typeof raw.blocked === 'string' ? raw.blocked : null,
    ...(typeof raw.dispatchRequestId === 'string' ? { dispatchRequestId: raw.dispatchRequestId } : {}),
    scopes: raw.scopes as DeliveryScope[],
    attempts: Array.isArray(raw.attempts) ? (raw.attempts as StoredAttempt[]) : [],
    freezes: Array.isArray(raw.freezes) ? (raw.freezes as StoredFrozenRef[]) : [],
    evidences: Array.isArray(raw.evidences) ? (raw.evidences as StoredEvidence[]) : [],
    reviews: Array.isArray(raw.reviews) ? (raw.reviews as StoredReview[]) : [],
    receipts: Array.isArray(raw.receipts) ? (raw.receipts as StoredReceipt[]) : [],
    ...(raw.teamBinding && typeof raw.teamBinding === 'object' ? { teamBinding: raw.teamBinding as DeliveryTeamBinding } : {}),
    ...(raw.handoffOrigin && typeof raw.handoffOrigin === 'object' ? { handoffOrigin: raw.handoffOrigin as DeliveryHandoffOrigin } : {}),
    ...(raw.returnedOrigin && typeof raw.returnedOrigin === 'object' ? { returnedOrigin: raw.returnedOrigin as DeliveryReturnedOrigin } : {}),
  }
}

export function currentScope(task: StoredDeliveryTask): DeliveryScope {
  const scope = task.scopes[task.scopes.length - 1]
  if (!scope) throw new WorkbenchError('RECOVERY_REQUIRED', '交付任务缺少作用域定义。', 409)
  // Pre-existing drafts may carry an empty path list alongside a restricted folder snapshot.
  const effective = (target: ResolvedTarget) => {
    if (target.folderMode !== 'selected' || target.paths.length || !target.allowedFolders?.length) return target
    return { ...target, paths: target.allowedFolders }
  }
  return { ...scope, implement: effective(scope.implement), review: scope.review && effective(scope.review) }
}

export function candidateBranch(key: string): string {
  return `yss/bot-${key}`
}

export function candidatePath(dataDir: string, key: string): string {
  return join(dataDir, WORKTREES_DIR, key)
}

export function sessionKey(deliveryId: string, revision: number, role: 'implement' | 'review'): string {
  return `${deliveryId}:${revision}:${role}`
}

export function sessionsDirForRound(dataDir: string, deliveryId: string, revision: number, role: 'implement' | 'review', generation?: unknown): string {
  const base = join(dataDir, 'bot-delivery-sessions', `${deliveryId}-r${revision}-${role}`)
  // Pi may discover the last session in a directory even without an explicit file.
  return generation == null ? base : join(base, opaqueId.parse(generation))
}

/**
 * Coordinates isolated Spec-driven Bot Engineering Delivery on workbench-node (`macOS arm64` + DSH ACP).
 */
