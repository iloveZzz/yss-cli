import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  buildEvidenceBasis,
  basisToRecord,
  isEvidenceBasisAvailable,
  MAX_ACCEPTANCE_ITEMS,
  MAX_ACCEPTANCE_TEXT_BYTES,
  parseSpecAcceptanceItems,
  readEvidenceBasisText,
  type DeliveryAcceptanceItem,
  type FrozenBasisRef,
} from './bot-delivery-evidence.js'
import { verifyGitLabCiJob } from './bot-delivery-gitlab-ci.js'
import { mergeRequestSources } from './repository-sources.js'
import {
  candidateProjectDirectory,
  inspectCandidateAudit,
  inspectCandidateChanges,
  pinProjectCheckout,
  prepareCandidateWorktree,
  pruneOrphanDeliveryWorktrees,
  removeCandidateWorktree,
  verifyPinnedCheckout,
  WORKTREES_DIR,
  type DeliveryCandidate,
  type PinnedCheckout,
} from './bot-delivery-worktree.js'
import {
  dshSessionAvailable,
  normalizeRelativePath,
  probeDsh,
  runDshAcpPrompt,
  startEditServer,
  type EditServerHandle,
} from './dsh-acp.js'
import { encodeDshRecord, recordedJob, terminalJobStatus } from './history.js'
import { digest as digestSchema, identifier, opaqueId, sha256, WorkbenchError } from './protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from './store.js'
import { getRoot, Workbench } from './workbench.js'

export const DELIVERY_TASK_KIND = 'botDelivery'
export const DELIVERY_CANDIDATE_KIND = 'botDeliveryCandidate'
export const DELIVERY_FROZEN_KIND = 'botDeliveryFrozen'
export const DELIVERY_SESSION_KIND = 'botDeliverySession'
export const DELIVERY_REQUEST_KIND = 'deliveryRequest'
export const DELIVERY_MAX_ROUNDS = 48
const ACCEPTANCE_REQUEST_KIND = 'botDeliveryAcceptanceRequest'

const targetSchema = z.object({
  projectId: identifier,
  assistantId: identifier,
  base: z.string().max(512).nullable(),
  paths: z.array(z.string().max(512)).max(64),
}).strict()

const draftSchema = z.object({
  goal: z.string().min(1).max(8 * 1024),
  deliverable: z.string().min(1).max(8 * 1024),
  items: z.array(z.string().min(1).max(256)).max(MAX_ACCEPTANCE_ITEMS),
  implement: targetSchema,
  review: targetSchema.nullable(),
  reviewQuestion: z.string().max(8 * 1024).nullable(),
}).strict()

const roundInputSchema = z.object({
  role: z.enum(['implement', 'review']),
  edit: z.boolean(),
  includeSpec: z.boolean(),
  note: z.string().max(16 * 1024),
  materials: z.array(z.string().max(16 * 1024)).max(32),
}).strict()

const evidenceInputSchema = z.object({
  itemId: z.string().min(1).max(128),
  jobId: opaqueId,
  outcome: z.enum(['passed', 'failed', 'notRun', 'unverified']),
  method: z.string().min(1).max(2048),
  environment: z.string().min(1).max(2048),
  observation: z.string().min(1).max(8 * 1024),
}).strict()

const basisInputOptionalSchema = z.object({
  kind: z.enum(['commandOutput', 'ciResult', 'manualObservation']),
  reference: z.string().nullable().optional(),
  text: z.string(),
}).strict()

const createSchema = z.object({
  specId: opaqueId,
  specVersion: z.string().min(1).max(256),
  draft: draftSchema,
}).strict()

const acceptanceFields = z.object({
  requestId: opaqueId,
  specId: opaqueId,
  frozenId: opaqueId,
  passed: z.boolean(),
  reason: z.string().trim().min(1).max(8 * 1024),
})
type AcceptanceFields = z.infer<typeof acceptanceFields>
export type AcceptanceEntry = 'workbench' | 'dsh'
type AcceptanceRequest = AcceptanceFields & {
  deliveryId: string
  entry: AcceptanceEntry
  revision: number
  specVersion: string
  createdAt: string
  state: 'prepared' | 'pending' | 'failed'
  failure?: string
}

const commandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('revise'), version: z.int().nonnegative(), draft: draftSchema }).strict(),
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

type DeliveryStatus =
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
  revision: number
  candidateKey: string
  draft: z.infer<typeof draftSchema>
  items: DeliveryAcceptanceItem[]
  implement: ResolvedTarget
  review: ResolvedTarget | null
}

interface StoredAttempt {
  id: string
  requestId: string
  revision: number
  input: z.infer<typeof roundInputSchema>
  previewDigest: string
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
  createdAt: string
}

export interface StoredFrozenRef {
  id: string
  digest: string
  revision: number
  createdAt: string
  anchor: string | null
}

export interface StoredFrozenChange {
  path: string
  before: string | null
  after: string | null
  jobId: string | null
  beforeDescriptor: { mode: number } | null
  afterDescriptor: { mode: number } | null
}

export interface StoredFrozenSnapshot {
  [key: string]: unknown
  version: StoredFrozenRef
  deliveryId: string
  baseline: string
  checkout: Record<string, unknown>
  expectedArtifactPaths?: string[]
  manualBasis: string | null
  changes: StoredFrozenChange[]
  worktreeDigest?: string
  diffText?: string
}

interface StoredEvidence {
  id: string
  revision: number
  frozenId: string
  input: z.infer<typeof evidenceInputSchema>
  checkout: Record<string, unknown>
  operator: string
  createdAt: string
  basisKind: 'commandOutput' | 'ciResult' | 'manualObservation' | null
}

interface StoredReview {
  id: string
  revision: number
  frozenId: string
  jobId: string
  clear: boolean
  basis: string
  operator: string
  createdAt: string
}

interface StoredReceipt {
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

function receiptMatches(receipt: StoredReceipt, request: AcceptanceRequest): boolean {
  return receipt.requestId === request.requestId && receipt.source.specId === request.specId
    && receipt.source.version === request.specVersion && receipt.frozen.id === request.frozenId
    && receipt.frozen.revision === request.revision && receipt.passed === request.passed
    && receipt.reason === request.reason
}

export interface StoredDeliveryTask {
  [key: string]: unknown
  id: string
  version: number
  status: DeliveryStatus
  source: Record<string, unknown> & { specId: string, title: string, version: string }
  createdAt: string
  updatedAt: string
  blocked: string | null
  scopes: DeliveryScope[]
  attempts: StoredAttempt[]
  freezes: StoredFrozenRef[]
  evidences: StoredEvidence[]
  reviews: StoredReview[]
  receipts: StoredReceipt[]
}

interface InFlightRun {
  deliveryId: string
  jobId: string
  controller: AbortController
  done: Promise<void>
}

function currentOperator(): string {
  const uid = typeof process.geteuid === 'function' ? process.geteuid() : 'user'
  return `本机操作者 (${uid})`
}

function assertPlatformSupported(): void {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new WorkbenchError(
      'UNSUPPORTED_PLATFORM',
      'Bot 工程交付隔离执行当前仅支持 macOS Apple Silicon。',
      501,
    )
  }
}

function toBotCheckout(project: ModelRow, pinned: PinnedCheckout) {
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
    source,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    blocked: typeof raw.blocked === 'string' ? raw.blocked : null,
    scopes: raw.scopes as DeliveryScope[],
    attempts: Array.isArray(raw.attempts) ? (raw.attempts as StoredAttempt[]) : [],
    freezes: Array.isArray(raw.freezes) ? (raw.freezes as StoredFrozenRef[]) : [],
    evidences: Array.isArray(raw.evidences) ? (raw.evidences as StoredEvidence[]) : [],
    reviews: Array.isArray(raw.reviews) ? (raw.reviews as StoredReview[]) : [],
    receipts: Array.isArray(raw.receipts) ? (raw.receipts as StoredReceipt[]) : [],
  }
}

function currentScope(task: StoredDeliveryTask): DeliveryScope {
  const scope = task.scopes[task.scopes.length - 1]
  if (!scope) throw new WorkbenchError('RECOVERY_REQUIRED', '交付任务缺少作用域定义。', 409)
  return scope
}

function candidateBranch(key: string): string {
  return `yss/bot-${key}`
}

function candidatePath(dataDir: string, key: string): string {
  return join(dataDir, WORKTREES_DIR, key)
}

function sessionKey(deliveryId: string, revision: number, role: 'implement' | 'review'): string {
  return `${deliveryId}:${revision}:${role}`
}

function sessionsDirForRound(dataDir: string, deliveryId: string, revision: number, role: 'implement' | 'review'): string {
  return join(dataDir, 'bot-delivery-sessions', `${deliveryId}-r${revision}-${role}`)
}

/**
 * Coordinates isolated Spec-driven Bot Engineering Delivery on workbench-node (`macOS arm64` + DSH ACP).
 */
export class BotDeliveryService {
  private readonly activeRuns = new Map<string, InFlightRun>()
  private readonly accepting = new Set<string>()
  private closing = false
  private mandateOccupancyChecker?: (deliveryId: string) => boolean
  private acceptanceReviewChecker?: (deliveryId: string, frozenId: string) => boolean
  private projectWriteClaimAcquirer?: (
    rootPath: string,
    title: string,
  ) => Promise<{ canonicalKey?: string, release: () => void }> | { canonicalKey?: string, release: () => void }

  constructor(
    private readonly workbench: Workbench,
    private readonly onChanged?: () => void,
  ) {}

  setMandateOccupancyChecker(checker: (deliveryId: string) => boolean): void {
    this.mandateOccupancyChecker = checker
  }

  setAcceptanceReviewChecker(checker: (deliveryId: string, frozenId: string) => boolean): void {
    this.acceptanceReviewChecker = checker
  }

  setProjectWriteClaimAcquirer(
    acquirer: (
      rootPath: string,
      title: string,
    ) => Promise<{ canonicalKey?: string, release: () => void }> | { canonicalKey?: string, release: () => void },
  ): void {
    this.projectWriteClaimAcquirer = acquirer
  }

  /** Return true when the delivery task has an unsettled manual edit/admission/stop round (FR-01.2 / AC-13). */
  hasActiveManualRound(deliveryId: string): boolean {
    const task = this.loadTask(deliveryId)
    if (['running', 'admissionPending', 'stopPending', 'canceling'].includes(task.status)) return true
    if (Array.from(this.activeRuns.values()).some(r => r.deliveryId === task.id)) return true
    return task.attempts.some(
      a => a.input.role === 'implement' && a.input.edit && !a.withdrawn && a.jobId !== null && a.settledLocallyAt === null,
    )
  }

  /** Expose loaded task, active scope, and candidate record for Mandate orchestration. */
  getTaskRecord(deliveryId: string): { task: StoredDeliveryTask, scope: DeliveryScope, candidate: DeliveryCandidate | null } {
    const task = this.loadTask(deliveryId)
    const scope = currentScope(task)
    const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
    return { task, scope, candidate }
  }

  /** Public wrapper for inspecting and digesting an assistant's effective configuration for Mandate pinning/drift checks. */
  inspectAssistantConfig(
    assistantId: string,
    projectId: string,
    paths: readonly string[],
    requireEdit: boolean,
  ) {
    return this.inspectAssistantScope(assistantId, projectId, paths, requireEdit)
  }

  /** Public wrapper for verifying that a delivery task's adopted Spec version and artifactDigest have not drifted. */
  verifySpecUnchanged(deliveryId: string): Promise<void> {
    return this.verifySpecSourceUnchanged(this.loadTask(deliveryId))
  }

  /**
   * Auto-freeze candidate changes from a passing Mandate cycle and attach native Scoped Verifier credentials
   * directly into the delivery task's acceptance evidence model (FR-04.1, FR-09.2).
   */
  async commitMandateFreeze(params: {
    deliveryId: string
    mandateId: string
    mandateRevision: number
    expectedArtifactPaths: readonly string[]
    allowedWritePaths: readonly string[]
    acknowledgedStartingPaths?: readonly string[]
    nativeCredentials: ReadonlyArray<{
      id: string
      verifierId: string
      verifierName: string
      logText: string
      durationMs: number
      argv: string[]
    }>
  }): Promise<{ frozen: StoredFrozenSnapshot, evidenceIds: string[] }> {
    const task = this.loadTask(params.deliveryId)
    const scope = currentScope(task)
    await this.verifySpecSourceUnchanged(task)
    await verifyPinnedCheckout(scope.implement.checkout)

    const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
    if (!candidate || !existsSync(candidate.worktree)) {
      throw new WorkbenchError('CONFLICT', '候选工作区不存在，无法自动冻结。', 409)
    }

    const audit = await inspectCandidateAudit(candidate, {
      includePatch: true,
      expectedArtifactPaths: params.expectedArtifactPaths,
    })
    if (audit.stagedFiles.length > 0) {
      throw new WorkbenchError('CONFLICT', `冻结核查未通过：存在暂存区漂移（${audit.stagedFiles.slice(0, 6).join(', ')}）。`, 409)
    }
    if (audit.protectedFiles.length > 0) {
      throw new WorkbenchError('CONFLICT', `冻结核查未通过：存在受保护路径变化（${audit.protectedFiles.slice(0, 6).join(', ')}）。`, 409)
    }
    if (audit.unexpectedIgnoredFiles.length > 0) {
      throw new WorkbenchError('CONFLICT', `冻结核查未通过：存在未声明的被忽略越界文件（${audit.unexpectedIgnoredFiles.slice(0, 6).join(', ')}）。`, 409)
    }
    const diff = audit.diff
    if (diff.clean || diff.files.length === 0) {
      throw new WorkbenchError('CONFLICT', '冻结核查未通过：候选工作区有效业务差异为空。', 409)
    }
    const permittedPaths = [...params.allowedWritePaths, ...(params.acknowledgedStartingPaths ?? [])]
    const outOfScope = diff.files
      .map(f => f.path)
      .filter(rel => !permittedPaths.some(p => rel === p || rel.startsWith(`${p}/`)))
    if (outOfScope.length > 0) {
      throw new WorkbenchError('CONFLICT', `冻结核查未通过：包含 Mandate 白名单外改动（${outOfScope.slice(0, 6).join(', ')}）。`, 409)
    }

    const now = new Date().toISOString()
    const frozenId = newId()
    const changes: StoredFrozenChange[] = diff.files.map(f => ({
      path: f.path,
      before: f.kind === 'added' ? null : diff.baseHead,
      after: f.kind === 'removed' ? null : (f.afterDigest ?? 'modified'),
      jobId: params.mandateId,
      beforeDescriptor: f.kind === 'added' ? null : { mode: f.beforeMode ?? 0o100644 },
      afterDescriptor: f.kind === 'removed' ? null : { mode: f.afterMode ?? 0o100644 },
    }))
    const manualBasis = `Mandate ${params.mandateId} (v${params.mandateRevision}) 自动冻结`
    const frozenDigest = sha256(JSON.stringify([candidate.baseHead, changes, diff.diff, manualBasis]))
    const project = this.workbench.project(scope.implement.projectId)
    const checkout = toBotCheckout(project, scope.implement.checkout)
    const version: StoredFrozenRef = {
      id: frozenId,
      digest: frozenDigest,
      revision: scope.revision,
      createdAt: now,
      anchor: `${candidate.branch}@${candidate.baseHead.slice(0, 8)}`,
    }
    const snapshot: StoredFrozenSnapshot = {
      version,
      deliveryId: task.id,
      baseline: candidate.baseHead,
      checkout,
      expectedArtifactPaths: [...params.expectedArtifactPaths],
      manualBasis,
      changes,
      worktreeDigest: audit.worktreeDigest,
      diffText: diff.diff,
    }

    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = [
      { kind: DELIVERY_FROZEN_KIND, id: frozenId, payload: snapshot as ModelRow },
    ]
    const blobs: Array<{ sha256: string, bytes: Uint8Array }> = []
    const evidenceIds: string[] = []

    // Attach passing native verifier credentials to all selected acceptance items (FR-09.2).
    if (params.nativeCredentials.length > 0) {
      const combinedLog = params.nativeCredentials
        .map(c => `=== [${c.verifierId}] ${c.verifierName} (${c.durationMs}ms) ===\n$ ${c.argv.join(' ')}\n${c.logText}`)
        .join('\n\n')
        .slice(0, 90 * 1024)
      for (const item of scope.items) {
        const evidenceId = newId()
        const built = buildEvidenceBasis(
          {
            kind: 'commandOutput',
            reference: `mandate:${params.mandateId}:v${params.mandateRevision}:${params.nativeCredentials.map(c => c.id).join(',')}`,
            text: combinedLog || '(Scoped Verifier passed)',
          },
          { id: version.id, revision: version.revision, digest: version.digest },
        )
        records.push({ kind: 'botDeliveryEvidenceBasis', id: evidenceId, payload: basisToRecord(built.basis) })
        blobs.push({ sha256: built.basis.digest, bytes: built.bytes })
        task.evidences.push({
          id: evidenceId,
          revision: scope.revision,
          frozenId: version.id,
          input: {
            itemId: item.id,
            jobId: params.mandateId,
            outcome: 'passed',
            method: `Scoped Verifier 原生受控验证（${params.nativeCredentials.map(c => c.verifierId).join(', ')}）`,
            environment: 'macOS Apple Silicon Seatbelt 双重凭据隔离 + 断网',
            observation: `Mandate v${params.mandateRevision} 全部必跑受控验证项针对同一候选工作树摘要通过，零源码副作用。`,
          },
          checkout,
          operator: `Scoped Verifier (${params.mandateId})`,
          createdAt: now,
          basisKind: built.basis.kind,
        })
        evidenceIds.push(evidenceId)
      }
    }

    task.freezes.push(version)
    task.status = 'review'
    task.version += 1
    task.updatedAt = now
    records.push({ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow })
    this.store.commitEffects({ records, blobs })
    this.onChanged?.()
    return { frozen: snapshot, evidenceIds }
  }

  /**
   * Archive a completed pre-approved chained `auto_review` report onto the delivery task's reviews
   * so human acceptance on the Spec page can verify both native verifier credentials and the review report (FR-04.4 / FR-09.2).
   */
  recordMandateAutoReview(params: {
    deliveryId: string
    mandateId: string
    mandateRevision: number
    frozenId: string
    report: string
  }): { reviewId: string, jobId: string } {
    const task = this.loadTask(params.deliveryId)
    const scope = currentScope(task)
    const now = new Date().toISOString()
    const jobId = newId()
    const reviewId = newId()
    const reportText = params.report.trim() || '(自动只读跨仓核对已完成，无额外文字回报)'

    task.reviews.push({
      id: reviewId,
      revision: scope.revision,
      frozenId: params.frozenId,
      jobId,
      clear: false,
      basis: `Mandate ${params.mandateId} (v${params.mandateRevision}) 预批准链式只读跨仓核对回报已归档（待操作者审阅并确认无阻塞）`,
      operator: `Mandate 自动只读核对 (${params.mandateId})`,
      createdAt: now,
    })
    task.version += 1
    task.updatedAt = now
    this.store.commitEffects({
      records: [{ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow }],
      events: [
        {
          jobId,
          kind: 'item/completed',
          payload: {
            item: {
              id: newId(),
              type: 'agentMessage',
              phase: 'final_answer',
              text: reportText,
            },
          },
          createdAt: now,
        },
      ],
    })
    this.onChanged?.()
    return { reviewId, jobId }
  }

  private get store(): WorkbenchStore {
    return this.workbench.store
  }

  acceptanceBasis(task: StoredDeliveryTask, frozen: StoredFrozenRef) {
    const scope = currentScope(task)
    const evidence = task.evidences.filter(row => row.revision === scope.revision && row.frozenId === frozen.id)
    const missing = []
    let readyAt = frozen.createdAt
    for (const item of scope.items) {
      const rows = evidence.filter(row => row.input.itemId === item.id)
      const valid = rows.find(row => row.input.outcome === 'passed'
        && isEvidenceBasisAvailable(this.store, row.id, frozen))
      if (valid) {
        if (valid.createdAt > readyAt) readyAt = valid.createdAt
        continue
      }
      const outcome = rows.at(-1)?.input.outcome
      const reason = outcome === 'passed' ? '凭证原件缺失'
        : outcome === 'failed' ? '验证失败'
          : outcome === 'unverified' ? '待核实'
            : outcome === 'notRun' ? '尚未执行'
              : task.evidences.some(row => row.frozenId !== frozen.id && row.input.itemId === item.id && row.input.outcome === 'passed')
                ? '仅有旧版凭证' : '尚未执行'
      missing.push({ id: item.id, reason })
    }
    const reviewRequired = Boolean(scope.review || this.acceptanceReviewChecker?.(task.id, frozen.id))
    const review = task.reviews.findLast(row => row.revision === scope.revision && row.frozenId === frozen.id)
    const reviewClear = Boolean(review?.clear && this.hasReport(review.jobId))
    if (reviewClear && review && review.createdAt > readyAt) readyAt = review.createdAt
    return { missing, reviewRequired, reviewClear, review, readyAt }
  }

  private acceptanceRequest(requestId: string): AcceptanceRequest | null {
    return this.store.extensionById(ACCEPTANCE_REQUEST_KIND, requestId) as AcceptanceRequest | null
  }

  private saveAcceptanceRequest(request: AcceptanceRequest): void {
    this.store.saveExtension(ACCEPTANCE_REQUEST_KIND, request.requestId, request)
  }

  private matchesAcceptance(request: AcceptanceRequest, task: StoredDeliveryTask, fields: AcceptanceFields, entry: AcceptanceEntry): boolean {
    return request.entry === entry && request.deliveryId === task.id
      && request.specId === fields.specId && request.specVersion === task.source.version
      && request.frozenId === fields.frozenId && request.passed === fields.passed && request.reason === fields.reason
  }

  prepareAcceptance(id: string, body: unknown, entry: AcceptanceEntry) {
    assertPlatformSupported()
    const task = this.loadTask(id)
    const fields = acceptanceFields.strict().parse(body)
    if (task.source.specId !== fields.specId) {
      throw new WorkbenchError('INVALID_INPUT', '验收请求中的 Spec 与原任务不匹配。')
    }
    const frozen = task.freezes.findLast(row => row.revision === currentScope(task).revision)
    if (frozen?.id !== fields.frozenId || !this.store.hasExtension(DELIVERY_FROZEN_KIND, frozen.id)) {
      throw new WorkbenchError('CONFLICT', '冻结候选已更新或不可访问，请重新读取原任务。', 409)
    }
    const existing = this.acceptanceRequest(fields.requestId)
    if (existing) {
      if (!this.matchesAcceptance(existing, task, fields, entry)) {
        throw new WorkbenchError('CONFLICT', '验收请求已绑定到其他办理记录。', 409)
      }
      return existing
    }
    const request: AcceptanceRequest = {
      ...fields, deliveryId: task.id, entry, revision: frozen.revision,
      specVersion: task.source.version, createdAt: new Date().toISOString(), state: 'prepared',
    }
    this.saveAcceptanceRequest(request)
    return request
  }

  acceptanceRequests(task: StoredDeliveryTask, entry: AcceptanceEntry) {
    return (this.store.extensionRows(ACCEPTANCE_REQUEST_KIND, '$.deliveryId', task.id) as AcceptanceRequest[])
      .filter(request => request.entry === entry && request.specId === task.source.specId)
      .filter(request => !task.receipts.some(receipt => receiptMatches(receipt, request)))
      .map(({ entry: _entry, ...request }) => request)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  readAcceptanceRequests(id: string, entry: AcceptanceEntry) {
    const task = this.loadTask(id)
    if (this.workbench.project(currentScope(task).implement.projectId).active !== true) {
      throw new WorkbenchError('NOT_FOUND', '原任务关联的工程已不可访问。', 404)
    }
    return this.acceptanceRequests(task, entry)
  }

  private async decide(id: string, cmd: AcceptanceFields & { version: number }, entry: AcceptanceEntry) {
    const task = this.loadTask(id)
    const previous = task.receipts.find(receipt => receipt.requestId === cmd.requestId)
    if (previous) {
      if (previous.source.specId === cmd.specId && previous.frozen.id === cmd.frozenId
        && previous.passed === cmd.passed && previous.reason === cmd.reason) return this.buildView(task)
      throw new WorkbenchError('CONFLICT', '原验收请求已记录不同的决定。', 409)
    }
    const fields = { requestId: cmd.requestId, specId: cmd.specId, frozenId: cmd.frozenId, passed: cmd.passed, reason: cmd.reason }
    const request = this.acceptanceRequest(cmd.requestId) ?? this.prepareAcceptance(id, fields, entry)
    if (!this.matchesAcceptance(request, task, cmd, entry) || request.state === 'failed') {
      throw new WorkbenchError('CONFLICT', '原验收请求不可再次提交，请回查其结果。', 409)
    }
    if (this.accepting.has(task.id)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '原任务已有验收请求正在核对。', 409)
    }
    this.accepting.add(task.id)
    try {
      this.saveAcceptanceRequest({ ...request, state: 'pending' })
      return await this.applyDecision(task, cmd)
    } catch (cause) {
      if (!this.loadTask(task.id).receipts.some(receipt => receiptMatches(receipt, request))) {
        this.saveAcceptanceRequest({
          ...request, state: 'failed',
          failure: cause instanceof WorkbenchError ? cause.message : '验收未能写回，请核对原任务后再次办理。',
        })
      }
      throw cause
    } finally {
      this.accepting.delete(task.id)
    }
  }

  private async applyDecision(task: StoredDeliveryTask, cmd: AcceptanceFields & { version: number }) {
    if (task.version !== cmd.version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '交付任务已被更新，请刷新当前状态后重试。', 409)
    }
    const scope = currentScope(task)
    const frozenRef = task.freezes.findLast(row => row.revision === scope.revision)
    if (frozenRef?.id !== cmd.frozenId || !this.store.hasExtension(DELIVERY_FROZEN_KIND, frozenRef.id)) {
      throw new WorkbenchError('CONFLICT', '只能针对当前最新的可读冻结版本做出验收结论。', 409)
    }
    if (!['draft', 'review'].includes(task.status) || task.blocked || this.mandateOccupancyChecker?.(task.id)) {
      throw new WorkbenchError('CONFLICT', '原任务当前无法办理验收，请先处理原任务的在途步骤或阻塞。', 409)
    }
    const currentEvidences = task.evidences.filter(e => e.revision === scope.revision && e.frozenId === frozenRef.id)
    if (cmd.passed) {
      await this.verifySpecSourceUnchanged(task)
      await verifyPinnedCheckout(scope.implement.checkout)
      const basis = this.acceptanceBasis(task, frozenRef)
      const missing = basis.missing[0]
      if (missing) {
        throw new WorkbenchError('CONFLICT', `验收项 ${missing.id} 尚缺少有效的通过凭证及凭证原文。`, 409)
      }
      if (basis.reviewRequired && !basis.reviewClear) {
        throw new WorkbenchError('CONFLICT', '独立只读核对尚未得出明确通过结论（clear=true）。', 409)
      }
      const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
      if (!candidate || !existsSync(candidate.worktree)) {
        throw new WorkbenchError('CONFLICT', '候选工作区已丢失，无法核验冻结版本一致性。', 409)
      }
      const snap = this.store.extensionById(DELIVERY_FROZEN_KIND, frozenRef.id) as StoredFrozenSnapshot | null
      const audit = await inspectCandidateAudit(candidate, {
        includePatch: true,
        expectedArtifactPaths: snap?.expectedArtifactPaths,
      })
      const diff = audit.diff
      if (!snap || diff.clean) {
        throw new WorkbenchError('CONFLICT', '冻结快照已缺失或工作区已回空。', 409)
      }
      if (audit.stagedFiles.length > 0 || audit.protectedFiles.length > 0 || audit.unexpectedIgnoredFiles.length > 0) {
        throw new WorkbenchError('CONFLICT', '候选工作区在冻结后出现暂存区或越界文件变化，请重新冻结后再做决定。', 409)
      }
      const recomputed = sha256(
        JSON.stringify([
          candidate.baseHead,
          snap.changes,
          diff.diff,
          snap.manualBasis ?? null,
        ]),
      )
      const liveByPath = new Map(diff.files.map(f => [f.path, f]))
      const manifestMatches =
        snap.changes.length === diff.files.length &&
        snap.changes.every((c) => {
          const live = liveByPath.get(c.path)
          if (!live) return false
          const liveAfter = live.kind === 'removed' ? null : (live.afterDigest ?? 'modified')
          return liveAfter === c.after
        })
      const treeMatches = !snap.worktreeDigest || snap.worktreeDigest === audit.worktreeDigest
      if (!manifestMatches || !treeMatches || recomputed !== snap.version.digest) {
        throw new WorkbenchError('CONFLICT', '候选工作区改动在冻结后发生了漂移，请重新冻结后再做决定。', 409)
      }
    }

    if (this.loadTask(task.id).version !== task.version || this.mandateOccupancyChecker?.(task.id)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '验收核对期间原任务已更新，请重新读取。', 409)
    }
    const jobIds = [...new Set(currentEvidences.map(e => e.input.jobId))]
    task.receipts.push({
      requestId: cmd.requestId,
      source: task.source,
      frozen: frozenRef,
      items: scope.items.map(i => i.id),
      evidenceIds: currentEvidences.map(e => e.id),
      jobIds,
      passed: cmd.passed,
      reason: cmd.reason.trim(),
      operator: currentOperator(),
      createdAt: new Date().toISOString(),
    })
    task.status = cmd.passed ? 'passed' : 'returned'
    task.version += 1
    task.updatedAt = new Date().toISOString()
    this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task as ModelRow)
    return this.buildView(task)
  }

  private loadTask(id: string): StoredDeliveryTask {
    const task = asDeliveryTask(this.store.extensionById(DELIVERY_TASK_KIND, opaqueId.parse(id)))
    if (!task) throw new WorkbenchError('NOT_FOUND', 'Bot 交付任务不存在。', 404)
    return task
  }

  private loadJob(jobId: string): ModelRow | null {
    const raw = this.store.extensionById('job', jobId)
    return raw ? recordedJob(raw) : null
  }

  private hasReport(jobId: string): boolean {
    let cursor = 0
    for (;;) {
      const events = this.store.eventsThrough(jobId, cursor, Number.MAX_SAFE_INTEGER)
      const last = events[events.length - 1]
      if (!last) return false
      if (
        events.some((evt) => {
          if (evt.kind !== 'item/completed') return false
          const item = evt.payload.item as Record<string, unknown> | undefined
          return item?.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim().length > 0
        })
      ) {
        return true
      }
      cursor = last.id
    }
  }

  private async resolveSource(specId: string): Promise<{
    source: Record<string, unknown> & { specId: string, title: string, version: string }
    items: DeliveryAcceptanceItem[]
    markdown: string
    spec: ModelRow
    project: ModelRow
  }> {
    const spec = this.workbench.spec(opaqueId.parse(specId))
    const project = this.workbench.project(String(spec.projectId))
    const rootPath = getRoot(project)
    const src = this.workbench.source(specId)
    const markdown = typeof src.text === 'string' ? src.text : ''
    const version = this.workbench.adoptedVersion(spec, rootPath)
    const pinned = await pinProjectCheckout(String(project.id), rootPath)
    const items = parseSpecAcceptanceItems(markdown)
    const artifactDigest = typeof spec.artifactDigest === 'string' ? spec.artifactDigest : sha256(markdown)
    return {
      source: {
        specId,
        title: String(spec.title ?? specId),
        checkout: toBotCheckout(project, pinned),
        version,
        artifactDigest,
      },
      items,
      markdown,
      spec,
      project,
    }
  }

  private inspectAssistantScope(
    assistantId: string,
    projectId: string,
    paths: readonly string[],
    requireEdit: boolean,
  ): {
    assistant: ModelRow
    settings: Record<string, unknown>
    permissionLimit: 'readOnly' | 'requestEdit'
    folderMode: 'default' | 'selected' | 'blocked'
    allowedFolders: string[]
    effectiveConfigDigest: string
    runtimeHost: 'dsh' | 'pi'
  } {
    const catalog = this.store.extensionById('botCatalog', 'main')
    const assistants = Array.isArray(catalog?.assistants) ? (catalog.assistants as ModelRow[]) : []
    const assistant = assistants.find(a => a.id === assistantId && a.archived !== true)
    if (!assistant) {
      throw new WorkbenchError('CONFLICT', `助手 ${assistantId} 不存在或已归档，请重新核对配置。`, 409)
    }
    const settings = (assistant.settings ?? {}) as Record<string, unknown>
    const runtime = (settings.runtime ?? {}) as Record<string, unknown>
    if (runtime.host !== 'dsh' && runtime.host !== 'pi') {
      throw new WorkbenchError('INVALID_INPUT', `Bot 交付当前要求助手 ${String(settings.name ?? assistantId)} 使用 DeepSeek Harness 或受隔离的 Pi 运行时。`)
    }
    const runtimeHost: 'dsh' | 'pi' = runtime.host
    const rawOpts = this.store.extensionById('botAssistantOptions', assistantId)
    const permissionLimit: 'readOnly' | 'requestEdit' =
      rawOpts?.permission === 'readOnly' ? 'readOnly' : 'requestEdit'
    if (requireEdit && permissionLimit !== 'requestEdit') {
      throw new WorkbenchError('CONFLICT', `助手 ${String(settings.name ?? assistantId)} 当前权限上限为仅只读，禁止授权编辑。`, 409)
    }
    const rawFolders =
      rawOpts?.folders && typeof rawOpts.folders === 'object' && !Array.isArray(rawOpts.folders)
        ? (rawOpts.folders as Record<string, Record<string, unknown>>)
        : {}
    const projFolder = rawFolders[projectId]
    const folderMode: 'default' | 'selected' | 'blocked' =
      projFolder?.mode === 'blocked' ? 'blocked' : projFolder?.mode === 'selected' ? 'selected' : 'default'
    const allowedFolders =
      folderMode === 'selected' && projFolder?.directories && typeof projFolder.directories === 'object' && !Array.isArray(projFolder.directories)
        ? Object.keys(projFolder.directories as Record<string, unknown>).map(normalizeRelativePath).sort()
        : []
    if (folderMode === 'blocked') {
      throw new WorkbenchError('CONFLICT', `助手 ${String(settings.name ?? assistantId)} 已被禁止访问目标工程 ${projectId} 的文件。`, 409)
    }
    if (folderMode === 'selected') {
      if (allowedFolders.length === 0) {
        throw new WorkbenchError('CONFLICT', `助手 ${String(settings.name ?? assistantId)} 在目标工程未配置有效允许目录。`, 409)
      }
      for (const rel of paths) {
        const covered = allowedFolders.some(dir => rel === dir || rel.startsWith(`${dir}/`))
        if (!covered) {
          throw new WorkbenchError('CONFLICT', `路径 ${rel} 超出助手 ${String(settings.name ?? assistantId)} 的允许目录范围。`, 409)
        }
      }
    }
    const skillsObj =
      rawOpts?.skills && typeof rawOpts.skills === 'object' && !Array.isArray(rawOpts.skills)
        ? (rawOpts.skills as Record<string, unknown>)
        : {}
    const effectiveConfigDigest = sha256(
      JSON.stringify({
        assistantId,
        version: typeof assistant.version === 'number' ? assistant.version : 0,
        archived: assistant.archived === true,
        instruction: typeof settings.instruction === 'string' ? settings.instruction : '',
        profile: typeof settings.profile === 'string' ? settings.profile : 'custom',
        runtime,
        optionsRevision: typeof rawOpts?.revision === 'number' ? rawOpts.revision : 0,
        permissionLimit,
        folderMode,
        allowedFolders,
        skills: Object.keys(skillsObj).sort().map(k => [k, skillsObj[k]]),
      }),
    )
    return { assistant, settings, permissionLimit, folderMode, allowedFolders, effectiveConfigDigest, runtimeHost }
  }

  private verifyTargetStillValid(target: ResolvedTarget, requireEdit: boolean): void {
    const project = this.workbench.project(target.projectId)
    if (project.active === false) {
      throw new WorkbenchError('CONFLICT', `目标工程 ${String(project.name ?? target.projectId)} 已停用或归档。`, 409)
    }
    const inspected = this.inspectAssistantScope(target.assistantId, target.projectId, target.paths, requireEdit)
    if (target.effectiveConfigDigest && inspected.effectiveConfigDigest !== target.effectiveConfigDigest) {
      throw new WorkbenchError(
        'CONCURRENT_CHANGE',
        `助手 ${target.assistantName} 的生效配置（指令、权限、目录或技能）已发生变化，请重新核对后再执行。`,
        409,
      )
    }
  }

  private async verifySpecSourceUnchanged(task: StoredDeliveryTask): Promise<void> {
    const resolved = await this.resolveSource(task.source.specId)
    const expectedDigest = typeof task.source.artifactDigest === 'string' ? task.source.artifactDigest : null
    const currentDigest = typeof resolved.source.artifactDigest === 'string' ? resolved.source.artifactDigest : null
    if (resolved.source.version !== task.source.version || (expectedDigest && currentDigest && expectedDigest !== currentDigest)) {
      throw new WorkbenchError(
        'CONCURRENT_CHANGE',
        '原 Spec 已采用新版本或材料已变化，禁止沿用旧任务修订继续执行，请从新版 Spec 发起任务。',
        409,
      )
    }
  }

  private async resolveTarget(
    raw: z.infer<typeof targetSchema>,
    _specProjectId: string,
    role: 'implement' | 'review' = 'implement',
  ): Promise<ResolvedTarget> {
    const project = this.workbench.project(raw.projectId)
    if (project.active === false) {
      throw new WorkbenchError('CONFLICT', `目标工程 ${String(project.name ?? raw.projectId)} 已停用或归档。`, 409)
    }
    const rootPath = getRoot(project)
    const paths = [...new Set(raw.paths.map(normalizeRelativePath))].sort()
    const inspected = this.inspectAssistantScope(raw.assistantId, raw.projectId, paths, false)
    const settings = inspected.settings
    const runtime = (settings.runtime ?? {}) as Record<string, unknown>
    const rawModel = runtime.model as { provider?: string, id?: string } | null | undefined
    const model =
      rawModel && typeof rawModel.provider === 'string' && typeof rawModel.id === 'string'
        ? { provider: rawModel.provider, id: rawModel.id }
        : null
    const thinkingLevel = typeof runtime.thinkingLevel === 'string' ? runtime.thinkingLevel : null
    const pinned = await pinProjectCheckout(raw.projectId, rootPath)
    return {
      projectId: raw.projectId,
      assistantId: raw.assistantId,
      assistantName: String(settings.name ?? raw.assistantId),
      model,
      thinkingLevel,
      instruction: typeof settings.instruction === 'string' ? settings.instruction : '',
      checkout: pinned,
      base: raw.base?.trim() || null,
      paths: role === 'review' ? paths : paths,
      effectiveConfigDigest: inspected.effectiveConfigDigest,
      permissionLimit: inspected.permissionLimit,
      folderMode: inspected.folderMode,
      allowedFolders: inspected.allowedFolders,
    }
  }

  private filterScopeItems(
    allItems: DeliveryAcceptanceItem[],
    selectedIds: string[],
  ): DeliveryAcceptanceItem[] {
    const selected = new Set(selectedIds.map(s => s.trim().toUpperCase()))
    const missingId = [...selected].find(id => !allItems.some(item => item.id === id))
    if (missingId) {
      throw new WorkbenchError('INVALID_INPUT', `Spec 中不存在验收项：${missingId}`)
    }
    const filtered = allItems.filter(item => selected.has(item.id) || item.mandatory)
    if (filtered.length > MAX_ACCEPTANCE_ITEMS || filtered.some(i => Buffer.byteLength(i.text, 'utf8') > MAX_ACCEPTANCE_TEXT_BYTES)) {
      throw new WorkbenchError('INVALID_INPUT', '选定验收范围超过单轮可核对上限（48 项 / 12 KiB）。')
    }
    return filtered
  }

  private buildView(task: StoredDeliveryTask, requestedSpecId?: string) {
    if (requestedSpecId && task.source.specId !== requestedSpecId) {
      throw new WorkbenchError('CONFLICT', '交付任务与当前查看的 Spec 不匹配。', 409)
    }
    const scope = currentScope(task)
    const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
    const candidateMissing = Boolean(candidate && !existsSync(candidate.worktree))
    const canRevise = task.status === 'draft' || task.status === 'review' || task.status === 'returned'

    const attempts = task.attempts
      .filter(a => a.readable && !a.withdrawn)
      .map((a) => {
        const job = a.jobId ? this.loadJob(a.jobId) : null
        const target = a.input.role === 'review' && scope.review ? scope.review : scope.implement
        const sess = this.store.extensionById(
          DELIVERY_SESSION_KIND,
          sessionKey(task.id, a.revision, a.input.role),
        )
        const sessionId = typeof sess?.sessionId === 'string' ? sess.sessionId : null
        const sessionAvailable =
          sessionId !== null &&
          dshSessionAvailable(sessionsDirForRound(this.store.directory, task.id, a.revision, a.input.role), sessionId)
        const jobError =
          job?.error && typeof job.error === 'object'
            ? { message: String((job.error as Record<string, unknown>).message ?? '执行失败') }
            : undefined
        return {
          id: a.id,
          requestId: a.requestId,
          revision: a.revision,
          role: a.input.role,
          edit: a.input.edit,
          readable: a.readable,
          withdrawn: a.withdrawn,
          stopRequested: a.stopRequested,
          settledLocallyAt: a.settledLocallyAt,
          frozenId: a.frozenId,
          job: job
            ? {
                id: String(job.id),
                status: String(job.status),
                assistant: target.assistantName,
                startedAt: typeof job.agentStartedAt === 'string' ? job.agentStartedAt : null,
                dispatchUncertain: job.agentDispatchUncertain === true,
                ...(jobError ? { error: jobError } : {}),
              }
            : null,
          sessionId,
          sessionAvailable,
        }
      })

    const currentFreezes = task.freezes.filter(f => f.revision === scope.revision)
    const latestFrozenRef = currentFreezes[currentFreezes.length - 1] ?? null
    const frozenDetail = latestFrozenRef
      ? (this.store.extensionById(DELIVERY_FROZEN_KIND, latestFrozenRef.id) as StoredFrozenSnapshot | null)
      : null

    let currentReport = false
    if (latestFrozenRef) {
      const reviewAttempt = [...task.attempts]
        .reverse()
        .find(a => a.revision === scope.revision && a.input.role === 'review' && a.frozenId === latestFrozenRef.id && a.jobId)
      if (reviewAttempt?.jobId) {
        const job = this.loadJob(reviewAttempt.jobId)
        if (job?.status === 'completed' && typeof job.agentStartedAt === 'string' && this.hasReport(reviewAttempt.jobId)) {
          currentReport = true
        }
      }
      if (!currentReport) {
        currentReport = task.reviews.some(
          r => r.revision === scope.revision && r.frozenId === latestFrozenRef.id && this.hasReport(r.jobId),
        )
      }
    }

    const project = this.workbench.project(scope.implement.projectId)
    const implementCheckout = toBotCheckout(project, scope.implement.checkout)
    const reviewCheckout = scope.review
      ? toBotCheckout(this.workbench.project(scope.review.projectId), scope.review.checkout)
      : null

    const evidence = task.evidences
      .filter(ev => ev.revision === scope.revision)
      .map((ev) => {
        const ref = currentFreezes.find(f => f.id === ev.frozenId)
        const basisAvailable = ref
          ? isEvidenceBasisAvailable(this.store, ev.id, { id: ref.id, revision: ref.revision, digest: ref.digest })
          : false
        const current = latestFrozenRef !== null && ev.frozenId === latestFrozenRef.id
        const effectiveOutcome =
          ev.input.outcome === 'passed' && !basisAvailable ? 'unverified' : ev.input.outcome
        return {
          id: ev.id,
          frozenId: ev.frozenId,
          input: ev.input,
          checkout: ev.checkout,
          operator: ev.operator,
          createdAt: ev.createdAt,
          basisKind: ev.basisKind,
          basisAvailable,
          canAttachBasis: current && ev.basisKind === null,
          effectiveOutcome,
          current,
        }
      })

    const reviews = task.reviews
      .filter(r => r.revision === scope.revision)
      .map((r) => {
        const events = this.store.eventsThrough(r.jobId, 0, Number.MAX_SAFE_INTEGER)
        let reportText = ''
        for (const evt of events) {
          if (evt.kind !== 'item/completed') continue
          const item = evt.payload.item as Record<string, unknown> | undefined
          if (typeof item?.text === 'string' && item.text.trim()) {
            reportText = item.text.trim()
          }
        }
        return {
          ...r,
          ...(reportText ? { reportExcerpt: reportText.slice(0, 8000) } : {}),
        }
      })

    return {
      id: task.id,
      version: task.version,
      status: task.status,
      source: task.source,
      blocked: task.blocked,
      canRevise,
      currentReport,
      scope: {
        revision: scope.revision,
        draft: scope.draft,
        items: scope.items,
        implement: {
          checkout: implementCheckout,
          base: scope.implement.base ?? scope.implement.checkout.expectedBranch ?? 'HEAD',
          paths: scope.implement.paths,
        },
        review: scope.review && reviewCheckout
          ? {
              checkout: reviewCheckout,
              base: scope.review.base ?? scope.review.checkout.expectedBranch ?? 'HEAD',
              paths: scope.review.paths,
            }
          : null,
      },
      candidate: {
        path: candidatePath(this.store.directory, scope.candidateKey),
        branch: candidateBranch(scope.candidateKey),
        created: Boolean(candidate),
        missing: candidateMissing,
      },
      rounds: attempts,
      attempts,
      frozen: frozenDetail,
      freezes: currentFreezes,
      acceptanceBasis: latestFrozenRef && frozenDetail ? this.acceptanceBasis(task, latestFrozenRef) : null,
      evidence,
      reviews,
      receipts: task.receipts,
    }
  }

  /** List delivery task summaries, optionally filtered by `specId`. */
  list(specId?: string) {
    assertPlatformSupported()
    const filterId = specId ? opaqueId.parse(specId) : null
    const all = this.store.extensionRows(DELIVERY_TASK_KIND)
      .map(asDeliveryTask)
      .filter((t): t is StoredDeliveryTask => t !== null && (!filterId || t.source.specId === filterId))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
    return all.map(t => ({
      id: t.id,
      specId: t.source.specId,
      title: t.source.title,
      goal: currentScope(t).draft.goal ?? null,
      status: t.status,
      createdAt: t.createdAt,
    }))
  }

  /** Load Spec source metadata, live Git checkout, and `AC-*` acceptance declarations. */
  async source(specId: string) {
    assertPlatformSupported()
    const resolved = await this.resolveSource(specId)
    return {
      source: resolved.source,
      items: resolved.items,
    }
  }

  /** Fetch full view of an existing delivery task. */
  get(id: string, specId?: string) {
    assertPlatformSupported()
    return this.buildView(this.loadTask(id), specId)
  }

  /** Fetch frozen snapshot details for a specific frozen revision ID, with acceptance verification status (FR-07.2). */
  frozen(id: string, versionId: string, options: { requirePassed?: boolean } = {}) {
    assertPlatformSupported()
    const task = this.loadTask(id)
    if (this.workbench.project(currentScope(task).implement.projectId).active !== true) {
      throw new WorkbenchError('NOT_FOUND', '原任务关联的工程已不可访问。', 404)
    }
    const vid = opaqueId.parse(versionId)
    if (!task.freezes.some(f => f.id === vid)) {
      throw new WorkbenchError('NOT_FOUND', '找不到指定的冻结版本。', 404)
    }
    const snap = this.store.extensionById(DELIVERY_FROZEN_KIND, vid) as StoredFrozenSnapshot | null
    if (!snap) throw new WorkbenchError('NOT_FOUND', '冻结快照数据已缺失。', 404)
    const matchingReceipts = task.receipts.filter(r => r.frozen.id === vid)
    const latestReceipt = matchingReceipts[matchingReceipts.length - 1] ?? null
    const passed = matchingReceipts.some(r => r.passed === true)
    if (options.requirePassed && !passed) {
      throw new WorkbenchError('CONFLICT', '该冻结版本尚未获得人工验收通过回执，拒绝作为已通过候选取件。', 409)
    }
    return {
      ...snap,
      acceptance: {
        passed,
        receiptCount: matchingReceipts.length,
        latestReceipt,
      },
    }
  }

  /** Fetch detailed evidence text and basis metadata. */
  evidence(id: string, evidenceId: string) {
    assertPlatformSupported()
    const task = this.loadTask(id)
    const eid = opaqueId.parse(evidenceId)
    const row = task.evidences.find(e => e.id === eid)
    if (!row) throw new WorkbenchError('NOT_FOUND', '找不到指定验收凭证。', 404)
    const ref = task.freezes.find(f => f.id === row.frozenId)
    if (!ref) throw new WorkbenchError('NOT_FOUND', '凭证关联的冻结版本不存在。', 404)
    const basisData = readEvidenceBasisText(this.store, eid, {
      id: ref.id,
      revision: ref.revision,
      digest: ref.digest,
    })
    if (!basisData) {
      throw new WorkbenchError('NOT_FOUND', '该验收条目的凭证原文缺失或校验失败。', 404)
    }
    return {
      id: row.id,
      itemId: row.input.itemId,
      jobId: row.input.jobId,
      frozenId: row.frozenId,
      text: basisData.text,
      basis: {
        kind: basisData.basis.kind,
        reference: basisData.basis.reference,
        digest: basisData.basis.digest,
        frozenDigest: basisData.basis.frozenDigest,
        operator: row.operator,
        createdAt: row.createdAt,
      },
    }
  }

  /** Fetch round details (job status, session resume state, transcript messages, trace steps). */
  round(id: string, attemptId: string) {
    assertPlatformSupported()
    const task = this.loadTask(id)
    const attempt = task.attempts.find(a => a.id === opaqueId.parse(attemptId))
    if (!attempt || !attempt.jobId) throw new WorkbenchError('NOT_FOUND', '交付轮次不存在。', 404)
    const job = this.loadJob(attempt.jobId)
    if (!job) throw new WorkbenchError('NOT_FOUND', '交付执行作业不存在。', 404)
    const events = this.store.eventsThrough(attempt.jobId, 0, Number.MAX_SAFE_INTEGER)
    const messages = events
      .filter(e => e.kind === 'item/completed')
      .map((e) => {
        const item = e.payload.item as Record<string, unknown> | undefined
        return { id: e.id, text: typeof item?.text === 'string' ? item.text : '' }
      })
      .filter(m => m.text.length > 0)
    const steps = events
      .filter(e => e.kind === 'piTool')
      .map(e => ({
        id: String(e.id),
        title: String(e.payload.name ?? 'tool'),
        status: String(e.payload.status ?? 'completed'),
      }))
    const sess = this.store.extensionById(
      DELIVERY_SESSION_KIND,
      sessionKey(task.id, attempt.revision, attempt.input.role),
    )
    const sessionId = typeof sess?.sessionId === 'string' ? sess.sessionId : null
    const sessionAvailable =
      sessionId !== null &&
      dshSessionAvailable(sessionsDirForRound(this.store.directory, task.id, attempt.revision, attempt.input.role), sessionId)
    const jobError =
      job.error && typeof job.error === 'object'
        ? { message: String((job.error as Record<string, unknown>).message ?? '执行失败') }
        : undefined
    return {
      job: {
        id: String(job.id),
        status: String(job.status),
        ...(jobError ? { error: jobError } : {}),
      },
      sessionId,
      sessionAvailable,
      messages: { items: messages, hasOlder: false },
      trace: { steps },
    }
  }

  /** Fetch prepared round preview (`DeliveryPreview`) before calling `send`. */
  preview(id: string, requestId: string) {
    assertPlatformSupported()
    const task = this.loadTask(id)
    const rid = opaqueId.parse(requestId)
    const attempt = task.attempts.find(a => a.requestId === rid)
    if (!attempt) throw new WorkbenchError('NOT_FOUND', '找不到指定的发轮预览。', 404)
    const scope = task.scopes.find(s => s.revision === attempt.revision) ?? currentScope(task)
    const target = attempt.input.role === 'review' && scope.review ? scope.review : scope.implement
    const project = this.workbench.project(target.projectId)
    return {
      id: task.id,
      requestId: attempt.requestId,
      previewDigest: attempt.previewDigest,
      plan: {
        project: toBotCheckout(project, target.checkout),
        baseline: target.checkout.expectedHead,
        candidatePath:
          attempt.input.role === 'implement'
            ? candidatePath(this.store.directory, scope.candidateKey)
            : null,
        paths: target.paths,
        actualModel: attempt.model,
        runtimeIdentity: attempt.runtimeIdentity,
        prompt: attempt.prompt,
        round: {
          edit: attempt.input.edit,
          assistantName: target.assistantName,
        },
      },
    }
  }

  /** Create a new Bot Delivery task record in draft status. */
  async create(id: string, body: unknown) {
    assertPlatformSupported()
    const taskId = opaqueId.parse(id)
    if (this.store.hasExtension(DELIVERY_TASK_KIND, taskId)) {
      throw new WorkbenchError('CONFLICT', '该交付任务标识已存在。', 409)
    }
    const parsed = createSchema.parse(body)
    const resolved = await this.resolveSource(parsed.specId)
    if (resolved.source.version !== parsed.specVersion) {
      throw new WorkbenchError('CONCURRENT_CHANGE', 'Spec 版本已更新，请刷新后重建交付任务。', 409)
    }
    const items = this.filterScopeItems(resolved.items, parsed.draft.items)
    const implement = await this.resolveTarget(parsed.draft.implement, String(resolved.spec.projectId), 'implement')
    const review = parsed.draft.review
      ? await this.resolveTarget(parsed.draft.review, String(resolved.spec.projectId), 'review')
      : null

    const now = new Date().toISOString()
    const task: StoredDeliveryTask = {
      id: taskId,
      version: 1,
      status: 'draft',
      source: resolved.source,
      createdAt: now,
      updatedAt: now,
      blocked: null,
      scopes: [
        {
          revision: 1,
          candidateKey: newId(),
          draft: parsed.draft,
          items,
          implement,
          review,
        },
      ],
      attempts: [],
      freezes: [],
      evidences: [],
      reviews: [],
      receipts: [],
    }
    this.store.saveExtension(DELIVERY_TASK_KIND, taskId, task as ModelRow)
    return this.buildView(task)
  }

  /** Execute one state-transition command on a delivery task with optimistic version lock. */
  async command(id: string, body: unknown, entry: AcceptanceEntry = 'workbench') {
    assertPlatformSupported()
    const taskId = opaqueId.parse(id)
    const cmd = commandSchema.parse(body)
    if (cmd.action === 'decide') return this.decide(taskId, cmd, entry)
    const task = this.loadTask(taskId)
    if (task.version !== cmd.version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '交付任务已被更新，请刷新当前状态后重试。', 409)
    }

    switch (cmd.action) {
      case 'revise': {
        if (!['draft', 'review', 'returned'].includes(task.status)) {
          throw new WorkbenchError('CONFLICT', '当前状态不允许修改交付范围。', 409)
        }
        if (this.mandateOccupancyChecker?.(task.id)) {
          throw new WorkbenchError('CONFLICT', '当前交付存在占用中的 Mandate，禁止修改交付范围。', 409)
        }
        const resolved = await this.resolveSource(task.source.specId)
        const items = this.filterScopeItems(resolved.items, cmd.draft.items)
        const implement = await this.resolveTarget(cmd.draft.implement, String(resolved.spec.projectId), 'implement')
        const review = cmd.draft.review
          ? await this.resolveTarget(cmd.draft.review, String(resolved.spec.projectId), 'review')
          : null
        const nextRev = currentScope(task).revision + 1
        task.source = resolved.source
        task.scopes.push({
          revision: nextRev,
          candidateKey: newId(),
          draft: cmd.draft,
          items,
          implement,
          review,
        })
        task.status = 'draft'
        task.blocked = null
        task.version += 1
        task.updatedAt = new Date().toISOString()
        this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task as ModelRow)
        return this.buildView(task)
      }

      case 'workspace': {
        if (!['draft', 'review', 'returned'].includes(task.status)) {
          throw new WorkbenchError('CONFLICT', '当前状态无法创建隔离候选工作树。', 409)
        }
        const scope = currentScope(task)
        const existing = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
        if (existing && existsSync(existing.worktree)) {
          return this.buildView(task)
        }
        const candidate = await prepareCandidateWorktree({
          dataDir: this.store.directory,
          deliveryId: task.id,
          revision: scope.revision,
          pinned: scope.implement.checkout,
          key: scope.candidateKey,
        })
        try {
          task.version += 1
          task.updatedAt = new Date().toISOString()
          this.store.commitEffects({
            records: [
              { kind: DELIVERY_CANDIDATE_KIND, id: candidate.key, payload: candidate as ModelRow },
              { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
            ],
          })
        } catch (persistError) {
          await removeCandidateWorktree(candidate).catch(() => {})
          throw persistError
        }
        return this.buildView(task)
      }

      case 'prepare': {
        if (!['draft', 'review', 'returned'].includes(task.status)) {
          throw new WorkbenchError('CONFLICT', '当前状态无法准备新一轮执行。', 409)
        }
        if (task.attempts.filter(a => a.readable && !a.withdrawn).length >= DELIVERY_MAX_ROUNDS) {
          throw new WorkbenchError('CONFLICT', `单个交付任务最多支持 ${DELIVERY_MAX_ROUNDS} 轮执行。`, 409)
        }
        if (task.attempts.some(a => a.requestId === cmd.requestId)) {
          throw new WorkbenchError('CONFLICT', '该请求标识已用于其他轮次，请重新生成。', 409)
        }
        const scope = currentScope(task)
        if (cmd.input.role === 'implement' && cmd.input.edit && this.mandateOccupancyChecker?.(task.id)) {
          throw new WorkbenchError(
            'CONFLICT',
            '当前候选工作区存在占用中的 Mandate，请先退出自驱回归手工或完成撤权后再发起逐轮编辑。',
            409,
          )
        }
        if (cmd.input.role === 'review' && cmd.input.edit) {
          throw new WorkbenchError('INVALID_INPUT', '独立核对轮次只能以只读方式执行。')
        }
        await this.verifySpecSourceUnchanged(task)
        const target = cmd.input.role === 'review' ? scope.review : scope.implement
        if (!target) {
          throw new WorkbenchError('CONFLICT', '当前交付任务未配置独立核对助手。', 409)
        }
        this.verifyTargetStillValid(target, cmd.input.edit)
        await verifyPinnedCheckout(target.checkout)

        const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
        if (cmd.input.role === 'implement' && cmd.input.edit && (!candidate || !existsSync(candidate.worktree))) {
          throw new WorkbenchError('CONFLICT', '请先准备工作区隔离工作树（workspace）。', 409)
        }

        let frozenId: string | null = null
        let frozenSnapshot: StoredFrozenSnapshot | null = null
        if (cmd.input.role === 'review') {
          const revFreezes = task.freezes.filter(f => f.revision === scope.revision)
          const latest = revFreezes[revFreezes.length - 1]
          if (!latest) throw new WorkbenchError('CONFLICT', '请先冻结候选改动，再发起独立只读核对。', 409)
          frozenId = latest.id
          frozenSnapshot = this.store.extensionById(DELIVERY_FROZEN_KIND, latest.id) as StoredFrozenSnapshot | null
        }

        const probe = await probeDsh(this.store.directory, { selectedModel: target.model })
        if (!probe.status.available || !probe.runtimeIdentity) {
          throw new WorkbenchError('NOT_READY', probe.status.message || 'DeepSeek Harness 隔离运行时不可用。', 503)
        }
        const actualModel = probe.status.model ?? target.model
        let specMarkdown = ''
        if (cmd.input.includeSpec) {
          const src = this.workbench.source(task.source.specId)
          specMarkdown = typeof src.text === 'string' ? src.text : ''
        }

        const prompt = buildRoundPrompt({
          task,
          scope,
          target,
          input: cmd.input,
          specMarkdown,
          frozenId,
          frozenSnapshot,
        })
        const previewDigest = sha256(
          JSON.stringify([
            task.id,
            scope.revision,
            cmd.input,
            probe.runtimeIdentity,
            actualModel,
            target.paths,
            prompt,
          ]),
        )

        const attempt: StoredAttempt = {
          id: newId(),
          requestId: cmd.requestId,
          revision: scope.revision,
          input: cmd.input,
          previewDigest,
          runtimeIdentity: probe.runtimeIdentity,
          model: actualModel,
          thinkingLevel: target.thinkingLevel ?? probe.status.thinkingLevel,
          prompt,
          frozenId,
          readable: true,
          withdrawn: false,
          stopRequested: false,
          settledLocallyAt: null,
          jobId: null,
          createdAt: new Date().toISOString(),
        }
        task.attempts.push(attempt)
        task.version += 1
        task.updatedAt = new Date().toISOString()

        this.store.commitEffects({
          records: [
            { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
            {
              kind: DELIVERY_REQUEST_KIND,
              id: cmd.requestId,
              payload: { deliveryId: task.id, attemptId: attempt.id, createdAt: attempt.createdAt },
            },
          ],
        })
        return this.preview(task.id, cmd.requestId)
      }

      case 'freeze': {
        if (task.status === 'running' || task.status === 'stopPending' || task.status === 'canceling' || task.status === 'canceled') {
          throw new WorkbenchError('CONFLICT', '当前状态无法冻结候选版本。', 409)
        }
        if (this.mandateOccupancyChecker?.(task.id)) {
          throw new WorkbenchError('CONFLICT', '当前交付存在占用中的 Mandate，禁止手工冻结候选版本。', 409)
        }
        const scope = currentScope(task)
        if (task.freezes.filter(f => f.revision === scope.revision).length >= DELIVERY_MAX_ROUNDS) {
          throw new WorkbenchError('CONFLICT', '当前修订的冻结版本数量已达上限。', 409)
        }
        await this.verifySpecSourceUnchanged(task)
        await verifyPinnedCheckout(scope.implement.checkout)
        const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
        if (!candidate || !existsSync(candidate.worktree)) {
          throw new WorkbenchError('CONFLICT', '候选工作区不存在，无法冻结改动。', 409)
        }
        const audit = await inspectCandidateAudit(candidate, { includePatch: true })
        if (audit.stagedFiles.length > 0) {
          throw new WorkbenchError(
            'CONFLICT',
            `候选工作区存在暂存区漂移，请清理后再冻结：${audit.stagedFiles.slice(0, 8).join(', ')}`,
            409,
          )
        }
        if (audit.protectedFiles.length > 0) {
          throw new WorkbenchError(
            'CONFLICT',
            `候选工作区存在受保护路径变化，禁止冻结：${audit.protectedFiles.slice(0, 8).join(', ')}`,
            409,
          )
        }
        if (audit.unexpectedIgnoredFiles.length > 0) {
          throw new WorkbenchError(
            'CONFLICT',
            `候选工作区存在未声明的被忽略越界文件，请清理后再冻结：${audit.unexpectedIgnoredFiles.slice(0, 8).join(', ')}`,
            409,
          )
        }
        const diff = audit.diff
        if (diff.clean || diff.files.length === 0) {
          throw new WorkbenchError('CONFLICT', '当前候选工作区相对于基线没有任何文件改动，无法冻结。', 409)
        }
        if (scope.implement.paths.length > 0) {
          const outOfScope = diff.files
            .map(f => f.path)
            .filter(rel => !scope.implement.paths.some(p => rel === p || rel.startsWith(`${p}/`)))
          if (outOfScope.length > 0) {
            throw new WorkbenchError(
              'CONFLICT',
              `候选工作区包含允许范围外的改动，禁止冻结：${outOfScope.slice(0, 8).join(', ')}`,
              409,
            )
          }
        }

        const writes = new Map<string, { afterDigest: string | null, jobId: string }>()
        for (const a of task.attempts) {
          if (a.revision !== scope.revision || !a.jobId) continue
          for (const evt of this.store.fileActivityEvents(a.jobId)) {
            if (evt.kind === 'agentFileWritten' && typeof evt.payload.path === 'string') {
              writes.set(evt.payload.path, {
                afterDigest: typeof evt.payload.afterDigest === 'string' ? evt.payload.afterDigest : null,
                jobId: a.jobId,
              })
            }
          }
        }

        const changes: StoredFrozenChange[] = diff.files.map((f) => {
          const w = writes.get(f.path)
          const matchedJob = w && (!f.afterDigest || !w.afterDigest || w.afterDigest === f.afterDigest) ? w.jobId : null
          return {
            path: f.path,
            before: f.kind === 'added' ? null : diff.baseHead,
            after: f.kind === 'removed' ? null : (f.afterDigest ?? 'modified'),
            jobId: matchedJob,
            beforeDescriptor: f.kind === 'added' ? null : { mode: f.beforeMode ?? 0o100644 },
            afterDescriptor: f.kind === 'removed' ? null : { mode: f.afterMode ?? 0o100644 },
          }
        })

        const manualBasis = cmd.manualBasis?.trim() || null
        const frozenId = newId()
        const frozenDigest = sha256(JSON.stringify([candidate.baseHead, changes, diff.diff, manualBasis]))
        const now = new Date().toISOString()
        const project = this.workbench.project(scope.implement.projectId)
        const version: StoredFrozenRef = {
          id: frozenId,
          digest: frozenDigest,
          revision: scope.revision,
          createdAt: now,
          anchor: `${candidate.branch}@${candidate.baseHead.slice(0, 8)}`,
        }
        const snapshot: StoredFrozenSnapshot = {
          version,
          deliveryId: task.id,
          baseline: candidate.baseHead,
          checkout: toBotCheckout(project, scope.implement.checkout),
          manualBasis,
          changes,
          worktreeDigest: audit.worktreeDigest,
          diffText: diff.diff,
        }

        task.freezes.push(version)
        task.status = 'review'
        task.version += 1
        task.updatedAt = now
        this.store.commitEffects({
          records: [
            { kind: DELIVERY_FROZEN_KIND, id: frozenId, payload: snapshot as ModelRow },
            { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
          ],
        })
        return this.buildView(task)
      }

      case 'evidence': {
        const scope = currentScope(task)
        const frozenRef = task.freezes.find(f => f.id === cmd.frozenId && f.revision === scope.revision)
        if (!frozenRef) {
          throw new WorkbenchError('CONFLICT', '只能针对当前修订的有效冻结版本登记凭证。', 409)
        }
        if (task.evidences.length >= DELIVERY_MAX_ROUNDS * 4) {
          throw new WorkbenchError('CONFLICT', '当前交付任务的验收凭证数已达上限。', 409)
        }
        if (!scope.items.some(i => i.id === cmd.input.itemId)) {
          throw new WorkbenchError('INVALID_INPUT', `当前范围不含验收项：${cmd.input.itemId}`)
        }
        const attempt = task.attempts.find(a => a.revision === scope.revision && a.jobId === cmd.input.jobId)
        if (!attempt) {
          throw new WorkbenchError('INVALID_INPUT', '凭证关联的交付作业不属于当前修订。')
        }
        await verifyPinnedCheckout(scope.implement.checkout)

        const evidenceId = newId()
        const now = new Date().toISOString()
        const project = this.workbench.project(scope.implement.projectId)
        const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
        const blobs: Array<{ sha256: string, bytes: Uint8Array }> = []
        let basisKind: StoredEvidence['basisKind'] = null

        if (cmd.basis) {
          const built = buildEvidenceBasis(cmd.basis, {
            id: frozenRef.id,
            revision: frozenRef.revision,
            digest: frozenRef.digest,
          } satisfies FrozenBasisRef)
          basisKind = built.basis.kind
          records.push({ kind: 'botDeliveryEvidenceBasis', id: evidenceId, payload: basisToRecord(built.basis) })
          blobs.push({ sha256: built.basis.digest, bytes: built.bytes })
        }

        const evRow: StoredEvidence = {
          id: evidenceId,
          revision: scope.revision,
          frozenId: frozenRef.id,
          input: cmd.input,
          checkout: toBotCheckout(project, scope.implement.checkout),
          operator: currentOperator(),
          createdAt: now,
          basisKind,
        }
        task.evidences.push(evRow)
        task.version += 1
        task.updatedAt = now
        records.push({ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow })
        this.store.commitEffects({ records, blobs })
        return this.buildView(task)
      }

      case 'attachEvidence': {
        const scope = currentScope(task)
        const ev = task.evidences.find(e => e.id === cmd.evidenceId && e.revision === scope.revision)
        if (!ev) throw new WorkbenchError('NOT_FOUND', '找不到当前修订下的待补录凭证记录。', 404)
        const frozenRef = task.freezes.find(f => f.id === ev.frozenId && f.revision === scope.revision)
        if (!frozenRef) throw new WorkbenchError('CONFLICT', '关联冻结版本已失效。', 409)
        await verifyPinnedCheckout(scope.implement.checkout)

        const built = buildEvidenceBasis(cmd.basis, frozenRef)
        ev.basisKind = built.basis.kind
        task.version += 1
        task.updatedAt = new Date().toISOString()
        this.store.commitEffects({
          records: [
            { kind: 'botDeliveryEvidenceBasis', id: ev.id, payload: basisToRecord(built.basis) },
            { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
          ],
          blobs: [{ sha256: built.basis.digest, bytes: built.bytes }],
        })
        return this.buildView(task)
      }

      case 'verifyGitlabCi': {
        const scope = currentScope(task)
        const frozenRef = task.freezes.find(f => f.id === cmd.frozenId && f.revision === scope.revision)
        if (!frozenRef) {
          throw new WorkbenchError('CONFLICT', '只能针对当前修订的有效冻结版本核实 GitLab CI 凭证。', 409)
        }
        if (task.evidences.length >= DELIVERY_MAX_ROUNDS * 4) {
          throw new WorkbenchError('CONFLICT', '当前交付任务的验收凭证数已达上限。', 409)
        }
        if (!scope.items.some(i => i.id === cmd.itemId)) {
          throw new WorkbenchError('INVALID_INPUT', `当前范围不含验收项：${cmd.itemId}`)
        }
        const attempt = task.attempts.find(a => a.revision === scope.revision && a.jobId === cmd.jobId)
        if (!attempt) {
          throw new WorkbenchError('INVALID_INPUT', '凭证关联的交付作业不属于当前修订。')
        }
        await verifyPinnedCheckout(scope.implement.checkout)

        const rawFrozen = this.store.extensionById(DELIVERY_FROZEN_KIND, frozenRef.id) as StoredFrozenSnapshot | null
        if (!rawFrozen || typeof rawFrozen.baseline !== 'string' || !Array.isArray(rawFrozen.changes)) {
          throw new WorkbenchError('CONFLICT', '找不到目标冻结版本快照，无法核对提交树。', 409)
        }

        const sources = await mergeRequestSources(this.store, AbortSignal.timeout(15_000))
        const projectMeta = sources.projects.find(p => p.projectId === scope.implement.projectId)
        const candidateRepoIds = projectMeta
          ? [
              ...projectMeta.candidates.filter(c => c.selected).map(c => c.repositoryId),
              ...projectMeta.candidates.filter(c => !c.selected).map(c => c.repositoryId),
            ]
          : []
        const repo = candidateRepoIds
          .map(rid => sources.repositories.find(r => r.id === rid))
          .find(r => r?.platform === 'gitlab')
        if (!repo) {
          throw new WorkbenchError('INVALID_INPUT', '当前实现工程未关联有效的 GitLab 仓库，无法核实 GitLab CI 凭证。')
        }

        const result = await verifyGitLabCiJob({
          repoRoot: scope.implement.checkout.rootPath,
          repo,
          frozen: {
            id: frozenRef.id,
            revision: frozenRef.revision,
            digest: frozenRef.digest,
            baseline: rawFrozen.baseline,
            changes: rawFrozen.changes,
          },
          jobRef: cmd.gitlabJobRef,
        })

        const built = buildEvidenceBasis(
          {
            kind: 'ciResult',
            reference: result.reference,
            text: result.basisText,
          },
          {
            id: frozenRef.id,
            revision: frozenRef.revision,
            digest: frozenRef.digest,
          } satisfies FrozenBasisRef,
        )

        const evidenceId = newId()
        const now = new Date().toISOString()
        const project = this.workbench.project(scope.implement.projectId)
        const evRow: StoredEvidence = {
          id: evidenceId,
          revision: scope.revision,
          frozenId: frozenRef.id,
          input: {
            itemId: cmd.itemId,
            jobId: cmd.jobId,
            outcome: result.outcome,
            method: (cmd.method?.trim() || `GitLab CI 核验（Job #${result.jobId ?? '-'}）`).slice(0, 2048),
            environment: (cmd.environment?.trim() || `${result.repoOrigin}/${result.repoSlug}`).slice(0, 2048),
            observation: (cmd.observation?.trim() ? `${cmd.observation.trim()}\n${result.reason}` : result.reason).slice(0, 8 * 1024),
          },
          checkout: toBotCheckout(project, scope.implement.checkout),
          operator: currentOperator(),
          createdAt: now,
          basisKind: built.basis.kind,
        }
        task.evidences.push(evRow)
        task.version += 1
        task.updatedAt = now
        this.store.commitEffects({
          records: [
            { kind: 'botDeliveryEvidenceBasis', id: evidenceId, payload: basisToRecord(built.basis) },
            { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
          ],
          blobs: [{ sha256: built.basis.digest, bytes: built.bytes }],
        })
        return this.buildView(task)
      }

      case 'review': {
        const scope = currentScope(task)
        const frozenRef = task.freezes.find(f => f.id === cmd.frozenId && f.revision === scope.revision)
        if (!frozenRef) throw new WorkbenchError('CONFLICT', '找不到当前修订的目标冻结版本。', 409)
        if (task.reviews.length >= DELIVERY_MAX_ROUNDS * 2) {
          throw new WorkbenchError('CONFLICT', '此任务的核对结论数已达上限。', 409)
        }
        const attempt = task.attempts.find(a => a.revision === scope.revision && a.jobId === cmd.jobId && a.frozenId === cmd.frozenId)
        const job = this.loadJob(cmd.jobId)
        const isManualReview = Boolean(
          attempt && attempt.input.role === 'review' && job && job.status === 'completed' && job.agentStartedAt && this.hasReport(cmd.jobId),
        )
        const isMandateAutoReview = Boolean(
          task.reviews.some(r => r.revision === scope.revision && r.frozenId === frozenRef.id && r.jobId === cmd.jobId) &&
            this.hasReport(cmd.jobId),
        )
        if (!isManualReview && !isMandateAutoReview) {
          throw new WorkbenchError('CONFLICT', '请核对当前冻结版本的只读核对轮完整回报。', 409)
        }
        task.reviews.push({
          id: newId(),
          revision: scope.revision,
          frozenId: frozenRef.id,
          jobId: cmd.jobId,
          clear: cmd.clear,
          basis: cmd.basis.trim(),
          operator: currentOperator(),
          createdAt: new Date().toISOString(),
        })
        task.version += 1
        task.updatedAt = new Date().toISOString()
        this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task as ModelRow)
        return this.buildView(task)
      }

      case 'cancel': {
        if (this.mandateOccupancyChecker?.(task.id)) {
          throw new WorkbenchError('CONFLICT', '当前交付存在占用中的 Mandate，请先紧急撤权并核实进程封闭后再取消交付。', 409)
        }
        return await this.cancelTask(task)
      }
    }
  }

  private async cancelTask(task: StoredDeliveryTask) {
    const running = Array.from(this.activeRuns.values()).filter(r => r.deliveryId === task.id)
    for (const run of running) run.controller.abort()
    if (running.length) {
      await Promise.allSettled(running.map(r => r.done))
    }

    const refreshed = this.loadTask(task.id)
    const now = new Date().toISOString()
    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
    const events: Array<{ jobId: string, kind: string, payload: ModelRow, createdAt: string }> = []

    for (const attempt of refreshed.attempts) {
      attempt.stopRequested = true
      attempt.withdrawn = true
      if (!attempt.settledLocallyAt) attempt.settledLocallyAt = now
      if (attempt.jobId) {
        const job = this.loadJob(attempt.jobId)
        if (job && !terminalJobStatus(String(job.status))) {
          const canceledJob: ModelRow = { ...job, status: 'canceled', updatedAt: now }
          records.push({ kind: 'job', id: String(job.id), payload: encodeDshRecord('job', canceledJob) })
          events.push({ jobId: String(job.id), kind: 'finished', payload: canceledJob, createdAt: now })
        }
      }
    }

    const candidatesToClean: DeliveryCandidate[] = []
    for (const scope of refreshed.scopes) {
      const c = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
      if (c) candidatesToClean.push(c)
      records.push({ kind: DELIVERY_CANDIDATE_KIND, id: scope.candidateKey, payload: null })
      for (const role of ['implement', 'review'] as const) {
        rmSync(sessionsDirForRound(this.store.directory, refreshed.id, scope.revision, role), {
          recursive: true,
          force: true,
        })
        rmSync(join(this.store.directory, 'tmp', 'delivery-cwd', `${refreshed.id}-r${scope.revision}-${role}`), {
          recursive: true,
          force: true,
        })
      }
    }

    for (const candidate of candidatesToClean) {
      await removeCandidateWorktree(candidate)
    }

    refreshed.status = 'canceled'
    refreshed.version += 1
    refreshed.updatedAt = now
    records.push({ kind: DELIVERY_TASK_KIND, id: refreshed.id, payload: refreshed as ModelRow })
    this.store.commitEffects({ records, events })
    return this.buildView(refreshed)
  }

  /** Dispatch a prepared delivery round (`POST /requests/:requestId/send`). */
  async send(id: string, requestId: string, body?: unknown) {
    assertPlatformSupported()
    const taskId = opaqueId.parse(id)
    const rid = opaqueId.parse(requestId)
    const sendCheck = body && typeof body === 'object' && !Array.isArray(body)
      ? z.object({ previewDigest: digestSchema.optional(), edit: z.boolean().optional() }).parse(body)
      : undefined
    const existingJob = this.store.jobByRequest(rid)
    if (existingJob) {
      return { jobId: String(existingJob.id) }
    }

    const task = this.loadTask(taskId)
    const attempt = task.attempts.find(a => a.requestId === rid)
    if (!attempt || attempt.withdrawn) {
      throw new WorkbenchError('NOT_FOUND', '找不到或已撤回指定的发轮请求。', 404)
    }
    if (sendCheck?.previewDigest && sendCheck.previewDigest !== attempt.previewDigest) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '发轮预览摘要已过期，请重新预览后发送。', 409)
    }
    if (sendCheck?.edit !== undefined && sendCheck.edit !== attempt.input.edit) {
      throw new WorkbenchError('INVALID_INPUT', '请求权限与已准备预览不一致。')
    }
    if (this.activeRuns.size > 0 && Array.from(this.activeRuns.values()).some(r => r.deliveryId === task.id)) {
      throw new WorkbenchError('CONFLICT', '同一交付任务一次只能运行一轮 Bot。', 409)
    }
    if (attempt.input.role === 'implement' && attempt.input.edit && this.mandateOccupancyChecker?.(task.id)) {
      throw new WorkbenchError(
        'CONFLICT',
        '当前候选工作区存在占用中的 Mandate，禁止并发派发逐轮编辑。',
        409,
      )
    }

    const scope = task.scopes.find(s => s.revision === attempt.revision) ?? currentScope(task)
    const writeClaim =
      attempt.input.role === 'implement' && attempt.input.edit && this.projectWriteClaimAcquirer
        ? await this.projectWriteClaimAcquirer(scope.implement.checkout.rootPath, `Bot 交付手动编辑 · ${task.source.title}`)
        : null
    try {
      await this.verifySpecSourceUnchanged(task)
      const target = attempt.input.role === 'review' && scope.review ? scope.review : scope.implement
      this.verifyTargetStillValid(target, attempt.input.edit)
      await verifyPinnedCheckout(target.checkout)

      const probe = await probeDsh(this.store.directory, { selectedModel: attempt.model })
      if (!probe.status.available || probe.runtimeIdentity !== attempt.runtimeIdentity) {
        throw new WorkbenchError('CONCURRENT_CHANGE', 'DSH 运行时配置已变化，请重新预览本轮请求。', 409)
      }

      const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
      if (attempt.input.role === 'implement' && attempt.input.edit && (!candidate || !existsSync(candidate.worktree))) {
        throw new WorkbenchError('CONFLICT', '隔离工作树不存在，请先创建候选工作区。', 409)
      }

      const jobId = newId()
      const now = new Date().toISOString()
      const job: ModelRow = {
        id: jobId,
        agentSpecId: task.source.specId,
        agentHost: 'dsh',
        agentSelection: {
          deliveryId: task.id,
          deliveryRoundId: attempt.id,
          provider: attempt.model?.provider ?? 'deepseek-official',
          model: attempt.model?.id ?? 'deepseek-v4-flash',
          ...(attempt.thinkingLevel ? { thinkingLevel: attempt.thinkingLevel } : {}),
          runtimeIdentity: attempt.runtimeIdentity,
        },
        agentStartedAt: null,
        kind: 'botDeliveryRound',
        title: `Bot 交付 · ${attempt.input.role === 'review' ? '只读核对' : '隔离实现'} · ${task.source.title}`,
        status: 'preparing',
        requestId: rid,
        roots: [target.checkout.rootPath],
        createdAt: now,
        updatedAt: now,
        result: null,
        error: null,
      }

      attempt.jobId = jobId
      task.status = 'running'
      task.version += 1
      task.updatedAt = now

      this.store.commitEffects({
        records: [
          { kind: 'job', id: jobId, payload: encodeDshRecord('job', job) },
          { kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow },
        ],
        events: [
          {
            jobId,
            kind: 'agentDispatching',
            payload: {
              host: 'dsh',
              role: attempt.input.role,
              edit: attempt.input.edit,
              deliveryId: task.id,
              deliveryRoundId: attempt.id,
            },
            createdAt: now,
          },
        ],
      })

      const controller = new AbortController()
      const done = this.executeAttempt(task.id, attempt.id, jobId, controller.signal, writeClaim).catch(() => {
        // executeAttempt handles error settlement and cleanup internally.
      })
      this.activeRuns.set(jobId, { deliveryId: task.id, jobId, controller, done })
      done.finally(() => {
        if (this.activeRuns.get(jobId)?.done === done) this.activeRuns.delete(jobId)
      })

      return { jobId }
    } catch (error) {
      writeClaim?.release()
      throw error
    }
  }

  /** Reconcile or request stop on a prepared/running delivery request. */
  async reconcile(id: string, requestId: string, stop: boolean): Promise<{ state: 'notAccepted' | 'stopPending' | 'accepted' }> {
    assertPlatformSupported()
    const task = this.loadTask(id)
    const rid = opaqueId.parse(requestId)
    const attempt = task.attempts.find(a => a.requestId === rid)
    if (!attempt) throw new WorkbenchError('NOT_FOUND', '找不到指定请求。', 404)

    if (!attempt.jobId) {
      attempt.withdrawn = true
      attempt.stopRequested = stop
      task.version += 1
      task.updatedAt = new Date().toISOString()
      this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task as ModelRow)
      return { state: 'notAccepted' }
    }

    if (stop) {
      const running = this.activeRuns.get(attempt.jobId)
      if (running) {
        task.status = 'stopPending'
        attempt.stopRequested = true
        task.version += 1
        task.updatedAt = new Date().toISOString()
        this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task as ModelRow)
        running.controller.abort()
        await Promise.allSettled([running.done])
        return { state: 'stopPending' }
      }
      attempt.stopRequested = true
      attempt.settledLocallyAt = attempt.settledLocallyAt ?? new Date().toISOString()
      if (task.status === 'running' || task.status === 'stopPending') task.status = 'review'
      task.version += 1
      task.updatedAt = new Date().toISOString()
      this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task as ModelRow)
      return { state: 'stopPending' }
    }

    return { state: 'accepted' }
  }

  private async executeAttempt(
    deliveryId: string,
    attemptId: string,
    jobId: string,
    signal: AbortSignal,
    writeClaim?: { release: () => void } | null,
  ): Promise<void> {
    const task = this.loadTask(deliveryId)
    const attempt = task.attempts.find(a => a.id === attemptId)
    if (!attempt) {
      writeClaim?.release()
      return
    }
    const scope = task.scopes.find(s => s.revision === attempt.revision) ?? currentScope(task)
    const target = attempt.input.role === 'review' && scope.review ? scope.review : scope.implement
    const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
    if (attempt.input.role === 'implement' && attempt.input.edit && !candidate) {
      writeClaim?.release()
      return
    }

    let editServer: EditServerHandle | undefined
    const privateCwd = join(
      this.store.directory,
      'tmp',
      'delivery-cwd',
      `${deliveryId}-r${attempt.revision}-${attempt.input.role}`,
    )
    let finalStatus = 'completed'
    let finalError: { code: string, message: string } | null = null
    let resultPayload: Record<string, unknown> | null = null

    try {
      const editRoot =
        attempt.input.role === 'review'
          ? target.checkout.rootPath
          : candidate && existsSync(candidate.worktree)
            ? candidateProjectDirectory(candidate)
            : target.checkout.rootPath
      const sessionsDir = sessionsDirForRound(this.store.directory, deliveryId, attempt.revision, attempt.input.role)
      mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })
      const sessKey = sessionKey(deliveryId, attempt.revision, attempt.input.role)
      const existingSession = this.store.extensionById(DELIVERY_SESSION_KIND, sessKey)
      const priorSessionId = typeof existingSession?.sessionId === 'string' ? existingSession.sessionId : null

      const allowedPaths = target.paths
      editServer = await startEditServer({
        root: editRoot,
        readOnly: !attempt.input.edit,
        allowedPath: (relPath) => {
          if (!allowedPaths.length) return true
          return allowedPaths.some(p => relPath === p || relPath.startsWith(`${p}/`))
        },
        onFileRead: (evt) => {
          this.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'agentFileRead',
                payload: { projectId: target.projectId, path: evt.path, digest: evt.digest, bytes: evt.bytes },
                createdAt: new Date().toISOString(),
              },
            ],
          })
        },
        onFileWritten: (evt) => {
          // Throws directly on persistence failure so EditServer atomically rolls back workspace file.
          this.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'agentFileWritten',
                payload: {
                  projectId: target.projectId,
                  path: evt.path,
                  beforeDigest: evt.beforeDigest,
                  afterDigest: evt.afterDigest,
                  bytesWritten: evt.bytesWritten,
                  mode: evt.mode,
                },
                createdAt: new Date().toISOString(),
              },
            ],
          })
        },
        onFileWriteFailed: (evt) => {
          this.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'agentFileWriteFailed',
                payload: { projectId: target.projectId, path: evt.path, reason: evt.reason },
                createdAt: new Date().toISOString(),
              },
            ],
          })
        },
      })

      rmSync(privateCwd, { recursive: true, force: true })
      const startAt = new Date().toISOString()
      const currentJob = this.loadJob(jobId) ?? {}
      const runningJob: ModelRow = {
        ...currentJob,
        status: 'running',
        agentStartedAt: startAt,
        updatedAt: startAt,
      }
      this.store.commitEffects({
        records: [{ kind: 'job', id: jobId, payload: encodeDshRecord('job', runningJob) }],
        events: [{ jobId, kind: 'agentDispatched', payload: { startedAt: startAt }, createdAt: startAt }],
      })

      const res = await runDshAcpPrompt({
        dataDir: this.store.directory,
        runId: jobId,
        privateCwd,
        sessionsDir,
        prompt: attempt.prompt,
        sessionId: priorSessionId,
        model: attempt.model,
        thinkingLevel: attempt.thinkingLevel,
        readOnly: !attempt.input.edit,
        delivery: true,
        editServer,
        signal,
        onConfiguration: (cfg) => {
          this.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'acpConfiguration',
                payload: {
                  host: cfg.host,
                  provider: cfg.provider,
                  model: cfg.model,
                  version: cfg.version,
                  thinkingLevel: cfg.thinkingLevel,
                  readOnly: cfg.readOnly,
                },
                createdAt: new Date().toISOString(),
              },
            ],
          })
          this.onChanged?.()
        },
        onEvent: (kind, payload) => {
          this.store.commitEffects({
            events: [{ jobId, kind, payload, createdAt: new Date().toISOString() }],
          })
        },
      })

      this.store.saveExtension(DELIVERY_SESSION_KIND, sessKey, {
        sessionId: res.sessionId,
        runtimeIdentity: attempt.runtimeIdentity,
        updatedAt: new Date().toISOString(),
      })
      resultPayload = {
        sessionId: res.sessionId,
        stopReason: res.stopReason,
        model: res.model,
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const isCancel =
        signal.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
      finalStatus = isCancel ? 'canceled' : 'failed'
      finalError = isCancel
        ? null
        : {
            code: error instanceof WorkbenchError ? error.code : 'IO',
            message: msg,
          }
    } finally {
      await editServer?.close()
      rmSync(privateCwd, { recursive: true, force: true })
      writeClaim?.release()
    }

    if (this.closing) return

    const endAt = new Date().toISOString()
    const latestTask = this.loadTask(deliveryId)
    const latestAttempt = latestTask.attempts.find(a => a.id === attemptId)
    const latestJob = this.loadJob(jobId) ?? {}
    const settledJob: ModelRow = {
      ...latestJob,
      status: finalStatus,
      updatedAt: endAt,
      result: resultPayload,
      error: finalError,
    }
    if (latestAttempt) latestAttempt.settledLocallyAt = endAt
    if (latestTask.status === 'running' || latestTask.status === 'stopPending') {
      latestTask.status = latestTask.freezes.some(f => f.revision === currentScope(latestTask).revision)
        ? 'review'
        : 'draft'
    }
    latestTask.version += 1
    latestTask.updatedAt = endAt

    this.store.commitEffects({
      records: [
        { kind: 'job', id: jobId, payload: encodeDshRecord('job', settledJob) },
        { kind: DELIVERY_TASK_KIND, id: latestTask.id, payload: latestTask as ModelRow },
      ],
      events: [
        { jobId, kind: 'deliveryAccessRevoked', payload: { at: endAt }, createdAt: endAt },
        { jobId, kind: 'agentSettled', payload: { status: finalStatus }, createdAt: endAt },
        { jobId, kind: 'finished', payload: settledJob, createdAt: endAt },
      ],
    })
    this.onChanged?.()
  }

  /** Enforce delivery round visibility checks when querying `/api/jobs*`. */
  checkJobVisibility(job: ModelRow): void {
    const sel = job.agentSelection as Record<string, unknown> | null | undefined
    const deliveryId = typeof sel?.deliveryId === 'string' ? sel.deliveryId : null
    if (!deliveryId) return
    const task = asDeliveryTask(this.store.extensionById(DELIVERY_TASK_KIND, deliveryId))
    if (!task) throw new WorkbenchError('NOT_FOUND', '找不到关联的 Bot 交付任务。', 404)
    const attempt = task.attempts.find(a => a.requestId === job.requestId)
    if (!attempt || attempt.withdrawn || !attempt.readable) {
      throw new WorkbenchError('NOT_FOUND', '该交付轮次已撤回或不可访问。', 404)
    }
  }

  /**
   * Reconcile interrupted in-flight delivery tasks and prune orphan worktrees/branches on server startup.
   */
  async startupReconcile(): Promise<void> {
    const now = new Date().toISOString()
    const tasks = this.store.extensionRows(DELIVERY_TASK_KIND).map(asDeliveryTask).filter((t): t is StoredDeliveryTask => t !== null)
    const activeCandidates: DeliveryCandidate[] = []
    const knownGitRoots: string[] = []
    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
    const events: Array<{ jobId: string, kind: string, payload: ModelRow, createdAt: string }> = []

    for (const task of tasks) {
      let dirty = false
      for (const scope of task.scopes) {
        knownGitRoots.push(scope.implement.checkout.gitRoot)
      }
      if (task.status === 'running' || task.status === 'stopPending' || task.status === 'canceling' || task.status === 'admissionPending') {
        for (const attempt of task.attempts) {
          if (attempt.jobId && !this.activeRuns.has(attempt.jobId)) {
            const job = this.loadJob(attempt.jobId)
            if (job && !terminalJobStatus(String(job.status))) {
              const interrupted: ModelRow = { ...job, status: 'interrupted', updatedAt: now }
              records.push({ kind: 'job', id: String(job.id), payload: encodeDshRecord('job', interrupted) })
              events.push({ jobId: String(job.id), kind: 'finished', payload: interrupted, createdAt: now })
            }
          }
          if (!attempt.settledLocallyAt) attempt.settledLocallyAt = now
        }
        task.status = task.status === 'canceling' ? 'canceled' : 'review'
        task.version += 1
        task.updatedAt = now
        dirty = true
      }

      if (task.status !== 'canceled') {
        const cur = currentScope(task)
        const cand = this.store.extensionById(DELIVERY_CANDIDATE_KIND, cur.candidateKey) as DeliveryCandidate | null
        if (cand) activeCandidates.push(cand)
      }
      if (dirty) records.push({ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow })
    }

    if (records.length || events.length) {
      this.store.commitEffects({ records, events })
    }
    await pruneOrphanDeliveryWorktrees(this.store.directory, activeCandidates, knownGitRoots).catch(() => {})
  }

  /** Request cancellation of an active delivery job when triggered via `POST /api/jobs/:id/cancel`. */
  cancelJob(jobId: string): ModelRow | null {
    const running = this.activeRuns.get(jobId)
    if (!running) return null
    const now = new Date().toISOString()
    const job = this.loadJob(jobId) ?? {}
    const task = asDeliveryTask(this.store.extensionById(DELIVERY_TASK_KIND, running.deliveryId))
    const attempt = task?.attempts.find(a => a.jobId === jobId)
    const stoppingJob: ModelRow = { ...job, status: 'stopping', updatedAt: now }
    const records: Array<{ kind: string, id: string, payload: ModelRow }> = [
      { kind: 'job', id: jobId, payload: encodeDshRecord('job', stoppingJob) },
    ]
    if (task && attempt) {
      task.status = 'stopPending'
      attempt.stopRequested = true
      task.version += 1
      task.updatedAt = now
      records.push({ kind: DELIVERY_TASK_KIND, id: task.id, payload: task as ModelRow })
    }
    this.store.commitEffects({ records })
    running.controller.abort()
    this.onChanged?.()
    return recordedJob(stoppingJob)
  }

  /** Abort and cleanly await all running delivery DSH child processes prior to shutdown. */
  async close(): Promise<void> {
    this.closing = true
    const running = Array.from(this.activeRuns.values())
    for (const r of running) r.controller.abort()
    await Promise.race([
      Promise.allSettled(running.map(r => r.done)),
      new Promise<void>(resolve => setTimeout(resolve, 4_000)),
    ])
  }
}

function buildRoundPrompt(options: {
  task: StoredDeliveryTask
  scope: DeliveryScope
  target: ResolvedTarget
  input: z.infer<typeof roundInputSchema>
  specMarkdown: string
  frozenId: string | null
  frozenSnapshot?: StoredFrozenSnapshot | null
}): string {
  const { task, scope, target, input, specMarkdown, frozenId, frozenSnapshot } = options
  const lines: string[] = [
    `# Bot 工程交付轮次（${input.role === 'review' ? '只读独立核对' : input.edit ? '隔离实现' : '只读探索核对'}）`,
    `- Spec：${task.source.title} (${task.source.specId}, version=${task.source.version})`,
    `- 交付目标：${scope.draft.goal}`,
    `- 预期产物：${scope.draft.deliverable}`,
    `- 目标工程：${target.projectId}（基线提交：${target.checkout.expectedHead}）`,
    target.paths.length
      ? `- 允许路径范围：\n${target.paths.map(p => `  - ${p}`).join('\n')}`
      : '- 允许路径范围：当前工程全部非受保护文件',
    '',
    '## 选定验收条目（AC-*）',
    ...scope.items.map(item => `- ${item.id} [${item.mandatory ? '必验' : '可选'}${item.independentReview ? ' / 需独立核对' : ''}]: ${item.text}`),
  ]

  if (target.instruction.trim()) {
    lines.push('', '## 助手角色指令', target.instruction.trim())
  }
  if (input.role === 'review') {
    lines.push(
      '',
      '## 只读核对要求',
      `- 待核对冻结版本：${frozenId ?? '当前候选版本'}${frozenSnapshot ? `（digest=${frozenSnapshot.version.digest.slice(0, 12)}）` : ''}`,
      scope.draft.reviewQuestion ? `- 核对重点问题：${scope.draft.reviewQuestion}` : '',
      '- 你只能使用 `mcp__yss__list_files` / `mcp__yss__read` 读取目标核对工程允许范围内的文件，不得改写工作区。请给出明确结论与逐条依据。',
    )
    if (frozenSnapshot) {
      lines.push(
        '',
        '## 实现仓已冻结候选差异摘要',
        ...frozenSnapshot.changes.map(c => `- ${c.path} (before=${c.before ? c.before.slice(0, 8) : 'added'}, after=${c.after ? c.after.slice(0, 12) : 'removed'})`),
      )
      if (typeof frozenSnapshot.diffText === 'string' && frozenSnapshot.diffText.trim()) {
        lines.push('', '```diff', frozenSnapshot.diffText.slice(0, 48 * 1024), '```')
      }
    }
  } else {
    lines.push(
      '',
      '## 隔离实现约束',
      input.edit
        ? '- 工作区已启用隔离模式，所有文件读写必须通过 `mcp__yss__list_files` / `mcp__yss__read` / `mcp__yss__edit` / `mcp__yss__write` MCP 工具完成。'
        : '- 本轮为只读模式，仅允许使用 `mcp__yss__list_files` / `mcp__yss__read` 读取文件，禁止修改工作区。',
    )
  }
  if (input.note.trim()) {
    lines.push('', '## 本轮操作者指令', input.note.trim())
  }
  if (input.materials.length) {
    lines.push('', '## 附带材料', ...input.materials.map(m => `- ${m}`))
  }
  if (specMarkdown.trim()) {
    lines.push('', '## Spec 正文参考', specMarkdown.slice(0, 32 * 1024))
  }
  return lines.filter(Boolean).join('\n')
}
