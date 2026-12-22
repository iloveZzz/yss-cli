import { retiredDelivery } from '../../../protocol/retired-delivery.js'
import { DelegationSlots, resolveCanonicalProjectKey } from './project-write-slots.js'
import { z } from 'zod'
import {
  assertQueueTransition,
  isDeliveryQueueItem,
  PROJECT_BLOCKING_QUEUE_STATUSES,
  QUEUE_STATUSES,
  requiresClosureVerification,
  TERMINAL_QUEUE_STATUSES,
  type QueueState,
} from '../domain/queue-state-machine.js'
import type { SandboxLeaseRepository } from '../../execution-sandbox/index.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import { assertMandatorySecurityConstraints, parseSecurityConstraintObject } from '../../../protocol/wire.js'
import { DOMAIN_EVENT_TYPES } from '../../../kernel/ports/cross-context-ports.js'
import type { UnitOfWork } from '../../../kernel/storage/unit-of-work.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'
import { QueueRepository } from './delivery-autonomy-repositories.js'
export { resolveCanonicalProjectKey } from './project-write-slots.js'

export const UNIFIED_QUEUE_KIND = 'unifiedQueueItem'
export const UNIFIED_QUEUE_META_KIND = 'unifiedQueueMeta'
export const UNIFIED_QUEUE_REQUEST_KIND = 'unifiedQueueRequest'

export const DEFAULT_MAX_CONCURRENT_PROJECTS = 2
export const MAX_ALLOWED_CONCURRENT_PROJECTS = 4

export type QueueItemKind = 'specWrite' | 'botRound' | 'botMandate' | 'readOnlyReview'

export { QUEUE_STATUSES }
export type QueueItemStatus = QueueState

export type QueuePauseCategory =
  | 'was_running'
  | 'was_queued'
  | 'revoking_interrupted'
  | 'readonly_reconcile'

export interface QueueItemRef {
  deliveryId?: string | null
  mandateId?: string | null
  mandateRevision?: number | null
  specId?: string | null
  attemptId?: string | null
  jobId?: string | null
}

export interface QueueClosureEvidence {
  verifiedAt: string
  leasesChecked: number
  killedPids: number[]
  note: string
}

export interface StoredQueueItem {
  [key: string]: unknown
  id: string
  seq: number
  version: number
  requestId: string
  requestDigest: string
  kind: QueueItemKind
  writesProject: boolean
  projectId: string
  projectCanonicalKey: string
  title: string
  ref: QueueItemRef
  status: QueueItemStatus
  pauseCategory: QueuePauseCategory | null
  pauseReason: string | null
  closureVerified: boolean
  closureEvidence: QueueClosureEvidence | null
  createdAt: string
  updatedAt: string
}

export interface StoredQueueMeta {
  [key: string]: unknown
  version: number
  nextSeq: number
  maxConcurrentProjects: number
  updatedAt: string
}

type StoredProcessLeaseBase = {
  id: string
  kind: 'acp' | 'verifier'
  pgid: number
  pid: number
  queueItemId?: string | null
  deliveryId?: string | null
  mandateId?: string | null
  worktree?: string | null
  editServerPort?: number | null
  startedAt: string
  closedAt: string | null
}

export interface StoredProcessLease extends StoredProcessLeaseBase {
  [key: string]: unknown
}

export interface EnqueueInput {
  requestId: string
  requestPayload: unknown
  /** Optional caller-computed canonical request digest for idempotent retry matching. */
  requestDigest?: string
  kind: QueueItemKind
  writesProject: boolean
  projectId: string
  projectRootPath: string
  title: string
  ref: QueueItemRef
  autoPump?: boolean
}

export interface PreparedEnqueue {
  deduplicated: boolean
  item: StoredQueueItem
  records: Array<{ kind: string, id: string, payload: ModelRow | null }>
  guards: Array<{
    kind: string
    id: string
    expectedVersion?: number
    forbiddenStatuses?: readonly string[]
    mustNotExist?: boolean
  }>
  onCommitted: () => void
}

export interface ImmediateWriteClaim {
  canonicalKey: string
  release: () => void
}

export type QueueDispatchHandler = (item: StoredQueueItem) => Promise<void>

export function isTerminalQueueStatus(status: QueueItemStatus): boolean {
  return TERMINAL_QUEUE_STATUSES.has(status)
}

export function isProcessGroupAlive(pgid: number): boolean {
  if (!Number.isInteger(pgid) || pgid <= 0) return false
  try {
    process.kill(-pgid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

export async function terminateProcessGroup(pgid: number, graceMs = 1200): Promise<boolean> {
  if (!isProcessGroupAlive(pgid)) return true
  try {
    process.kill(-pgid, 'SIGTERM')
  } catch {
    // Group may already be gone.
  }
  const deadline = Date.now() + graceMs
  while (Date.now() < deadline) {
    if (!isProcessGroupAlive(pgid)) return true
    await new Promise(r => setTimeout(r, 80))
  }
  try {
    process.kill(-pgid, 'SIGKILL')
  } catch {
    // Ignore ESRCH.
  }
  const killDeadline = Date.now() + 800
  while (Date.now() < killDeadline) {
    if (!isProcessGroupAlive(pgid)) return true
    await new Promise(r => setTimeout(r, 60))
  }
  return !isProcessGroupAlive(pgid)
}

function asQueueItem(raw: ModelRow | null): StoredQueueItem | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.seq !== 'number' || typeof raw.status !== 'string') {
    return null
  }
  return raw as StoredQueueItem
}

function asLease(raw: ModelRow | null): StoredProcessLease | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.pgid !== 'number') return null
  return raw as StoredProcessLease
}

/**
 * Single persistent crash-safe scheduler unifying Spec writes and Bot Delivery (manual rounds & Mandates).
 * Enforces strict per-project serial execution and bounded cross-project concurrency (FR-05, FR-08).
 */
export class UnifiedQueueService {
  private readonly handlers = new Map<QueueItemKind, QueueDispatchHandler>()
  private readonly activeDispatchIds = new Set<string>()
  private readonly managedWrites = new DelegationSlots(() => { this.onChanged?.(); if (!this.closed) void this.pump() })
  private readonly activeImmediateWrites = new Map<string, { claimId: string, title: string, acquiredAt: string }>()
  private pumping = false
  private pumpAgain = false
  private closed = false

  private readonly sandboxLeases: SandboxLeaseRepository
  private readonly queueRepo: QueueRepository

  constructor(
    private readonly store: WorkbenchStore,
    private readonly onChanged?: () => void,
    private readonly unitOfWork?: UnitOfWork,
    sandboxLeases?: SandboxLeaseRepository,
    private readonly checkDeliveryOwner?: (item: StoredQueueItem) => void,
    queueRepo?: QueueRepository,
  ) {
    if (!sandboxLeases) throw new Error('SandboxLeaseRepository must be injected into UnifiedQueueService')
    this.sandboxLeases = sandboxLeases
    this.queueRepo = queueRepo ?? new QueueRepository(store)
  }

  private commitQueueEffects(effects: Parameters<WorkbenchStore['commitEffects']>[0], items: readonly StoredQueueItem[]): void {
    const events = items.map(item => ({ type: DOMAIN_EVENT_TYPES.QUEUE_ITEM_TRANSITIONED, aggregateId: item.id, projectId: item.projectId ?? undefined, payload: { item } }))
    if (this.unitOfWork) this.unitOfWork.commitEffects(effects, events)
    else this.store.commitEffects(effects)
  }

  registerHandler(kind: QueueItemKind, handler: QueueDispatchHandler): void {
    this.handlers.set(kind, handler)
  }

  private loadMeta(): StoredQueueMeta {
    const raw = this.queueRepo.find(UNIFIED_QUEUE_META_KIND, 'main')
    if (raw && typeof raw.nextSeq === 'number' && typeof raw.maxConcurrentProjects === 'number') return raw as StoredQueueMeta
    return { version: 0, nextSeq: 1, maxConcurrentProjects: DEFAULT_MAX_CONCURRENT_PROJECTS, updatedAt: '' }
  }

  /** Read queue settings (such as max cross-project concurrency). */
  getSettings(): { version: number, maxConcurrentProjects: number, limit: number } {
    const meta = this.loadMeta()
    return {
      version: meta.version,
      maxConcurrentProjects: meta.maxConcurrentProjects,
      limit: MAX_ALLOWED_CONCURRENT_PROJECTS,
    }
  }

  /** Update configurable concurrency within safe upper bound (FR-05.2). */
  updateSettings(body: unknown): { version: number, maxConcurrentProjects: number, limit: number } {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new WorkbenchError('INVALID_INPUT', '队列配置格式无效。', 400)
    }
    assertMandatorySecurityConstraints(body as Record<string, unknown>, ['version', 'maxConcurrentProjects'], '队列并发配置')
    const input = parseSecurityConstraintObject(
      {
        version: z.int().nonnegative(),
        maxConcurrentProjects: z.int().min(1).max(MAX_ALLOWED_CONCURRENT_PROJECTS),
      },
      body,
      '队列并发配置',
    )
    const meta = this.loadMeta()
    if (meta.version !== input.version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '队列配置已被更新，请刷新后重试。', 409)
    }
    const next: StoredQueueMeta = {
      ...meta,
      version: meta.version + 1,
      maxConcurrentProjects: input.maxConcurrentProjects,
      updatedAt: new Date().toISOString(),
    }
    this.queueRepo.save(UNIFIED_QUEUE_META_KIND, 'main', next)
    this.onChanged?.()
    void this.pump()
    return {
      version: next.version,
      maxConcurrentProjects: next.maxConcurrentProjects,
      limit: MAX_ALLOWED_CONCURRENT_PROJECTS,
    }
  }

  /** List all persisted queue items ordered by sequence number, plus legacy paused Pi queues for unified visibility. */
  list(options: { includeTerminal?: boolean, projectCanonicalKey?: string, requestId?: string } = {}) {
    const all = this.allItems()
    const filtered = all.filter((item) => {
      if (options.requestId) return item.requestId === options.requestId
      if (!options.includeTerminal && isTerminalQueueStatus(item.status)) return false
      if (options.projectCanonicalKey && item.projectCanonicalKey !== options.projectCanonicalKey) return false
      return true
    })
    const meta = this.loadMeta()
    const legacyPiQueues = this.queueRepo
      .list('agentQueue')
      .filter(q => Array.isArray(q.items) && q.items.length > 0)
      .map(q => ({
        runId: String(q.runId ?? ''),
        specId: String(q.specId ?? ''),
        pausedReason: typeof q.pausedReason === 'string' ? q.pausedReason : null,
        itemCount: Array.isArray(q.items) ? q.items.length : 0,
      }))
    return {
      settings: {
        version: meta.version,
        maxConcurrentProjects: meta.maxConcurrentProjects,
        limit: MAX_ALLOWED_CONCURRENT_PROJECTS,
      },
      items: filtered,
      legacyPiQueues,
    }
  }

  allItems(): StoredQueueItem[] {
    return this.queueRepo
      .list(UNIFIED_QUEUE_KIND)
      .map(asQueueItem)
      .filter((x): x is StoredQueueItem => x !== null)
      .sort((a, b) => a.seq - b.seq)
  }

  getItem(id: string): StoredQueueItem {
    const item = asQueueItem(this.queueRepo.find(UNIFIED_QUEUE_KIND, opaqueId.parse(id)))
    if (!item) throw new WorkbenchError('NOT_FOUND', '找不到指定的队列项。', 404)
    return item
  }

  findByRequestId(requestId: string, digest?: string): StoredQueueItem | null {
    const rec = this.queueRepo.find(UNIFIED_QUEUE_REQUEST_KIND, identifier.parse(requestId))
    if (!rec || typeof rec.queueItemId !== 'string' || (digest && rec.requestDigest !== digest)) return null
    return asQueueItem(this.queueRepo.find(UNIFIED_QUEUE_KIND, rec.queueItemId))
  }

  findByMandateId(mandateId: string): StoredQueueItem | null {
    return this.allItems().find(item => item.ref.mandateId === mandateId) ?? null
  }

  /**
   * Check whether a registered project (by canonical key) is currently occupied by a non-terminal write item.
   * Used to enforce strict same-project serialization across Spec writes, manual rounds, and Mandates (AC-08).
   */
  blockingWriteItemForProject(projectCanonicalKey: string, excludeItemId?: string): StoredQueueItem | null {
    return (
      this.allItems().find(
        item =>
          item.writesProject &&
          item.projectCanonicalKey === projectCanonicalKey &&
          item.id !== excludeItemId &&
          !isTerminalQueueStatus(item.status) &&
          (PROJECT_BLOCKING_QUEUE_STATUSES.has(item.status) || item.status === 'queued'),
      ) ?? null
    )
  }

  activeImmediateWriteTitle(projectCanonicalKey: string): string | null {
    return this.activeImmediateWrites.get(projectCanonicalKey)?.title
      ?? [...this.managedWrites.values()].find(c => c.key === projectCanonicalKey)?.title ?? null
  }

  /**
   * Prepare an atomic queue enqueue effect (records + guards + post-commit hook) so callers such as
   * BotMandateService can persist domain records and queue entries in a single SQLite transaction.
   */
  async prepareEnqueue(input: EnqueueInput): Promise<PreparedEnqueue> {
    if (isDeliveryQueueItem(input)) return retiredDelivery()
    const rid = identifier.parse(input.requestId)
    const requestDigest = input.requestDigest ?? sha256(
      JSON.stringify({
        kind: input.kind,
        writesProject: input.writesProject,
        projectId: input.projectId,
        ref: input.ref,
        payload: input.requestPayload,
      }),
    )

    const projectCanonicalKey = await resolveCanonicalProjectKey(input.projectRootPath)

    const existingReq = this.queueRepo.find(UNIFIED_QUEUE_REQUEST_KIND, rid)
    if (existingReq) {
      if (existingReq.requestDigest !== requestDigest) {
        throw new WorkbenchError('CONFLICT', '队列请求标识已用于不同内容，拒绝受理。', 409)
      }
      const existingItem =
        typeof existingReq.queueItemId === 'string'
          ? asQueueItem(this.queueRepo.find(UNIFIED_QUEUE_KIND, existingReq.queueItemId))
          : null
      if (!existingItem) {
        throw new WorkbenchError('RECOVERY_REQUIRED', '原队列请求记录存在但队列项缺失，请先核对。', 409)
      }
      return {
        deduplicated: true,
        item: existingItem,
        records: [],
        guards: [],
        onCommitted: () => {},
      }
    }

    // Reject reusing a requestId already consumed by another workbench mutation or job.
    if (this.store.mutationReceipt(rid) || this.store.jobByRequest(rid)) {
      throw new WorkbenchError('CONFLICT', '该请求标识已被工作台其他操作占用，请重新生成。', 409)
    }

    const now = new Date().toISOString()
    const meta = this.loadMeta()
    const item: StoredQueueItem = {
      id: newId(),
      seq: meta.nextSeq,
      version: 1,
      requestId: rid,
      requestDigest,
      kind: input.kind,
      writesProject: input.writesProject,
      projectId: input.projectId,
      projectCanonicalKey,
      title: input.title,
      ref: input.ref,
      status: 'queued',
      pauseCategory: null,
      pauseReason: null,
      closureVerified: true,
      closureEvidence: null,
      createdAt: now,
      updatedAt: now,
    }
    const nextMeta: StoredQueueMeta = {
      ...meta,
      nextSeq: meta.nextSeq + 1,
      updatedAt: now,
    }

    return {
      deduplicated: false,
      item,
      records: [
        { kind: UNIFIED_QUEUE_META_KIND, id: 'main', payload: nextMeta },
        { kind: UNIFIED_QUEUE_KIND, id: item.id, payload: item },
        {
          kind: UNIFIED_QUEUE_REQUEST_KIND,
          id: rid,
          payload: { queueItemId: item.id, requestDigest, createdAt: now },
        },
      ],
      guards: [{ kind: UNIFIED_QUEUE_REQUEST_KIND, id: rid, mustNotExist: true }],
      onCommitted: () => {
        this.onChanged?.()
        if (input.autoPump !== false) {
          void this.pump()
        }
      },
    }
  }

  /**
   * Persist a new queue item with global non-reusable `requestId` idempotency and tamper detection (FR-05.1).
   * Returns `{ item, deduplicated }` and triggers asynchronous scheduling.
   */
  async enqueue(input: EnqueueInput): Promise<{ item: StoredQueueItem, deduplicated: boolean }> {
    const prepared = await this.prepareEnqueue(input)
    if (prepared.deduplicated) {
      return { item: prepared.item, deduplicated: true }
    }
    this.store.commitEffects({
      records: prepared.records,
      guards: prepared.guards,
    })
    prepared.onCommitted()
    return { item: prepared.item, deduplicated: false }
  }

  restoreDelegationWrite(key: string, tree: string, title: string): ImmediateWriteClaim {
    return this.managedWrites.restore(key, tree, title)
  }

  async acquireDelegationWrite(root: string, tree: string, title: string): Promise<ImmediateWriteClaim> {
    const key = await resolveCanonicalProjectKey(root)
    if (this.closed) throw new WorkbenchError('UNAVAILABLE', '工作台正在停止。', 503)
    this.assertCanonicalWriteUnlocked(key, true)
    const claim = this.managedWrites.acquire(key, tree, title)
    this.onChanged?.()
    return claim
  }

  private assertCanonicalWriteUnlocked(canonicalKey: string, managed = false): void {
    const blocker = this.blockingWriteItemForProject(canonicalKey)
    if (blocker) {
      throw new WorkbenchError(
        'LOCKED',
        `工程队列正由「${blocker.title}」（状态：${blocker.status}）占用，同工程写入须严格串行。`,
        409,
      )
    }
    const immediateTitle = managed ? this.activeImmediateWrites.get(canonicalKey)?.title : this.activeImmediateWriteTitle(canonicalKey)
    if (immediateTitle) {
      throw new WorkbenchError(
        'LOCKED',
        `工程当前正由「${immediateTitle}」执行直接写入，同工程写入须严格串行。`,
        409,
      )
    }
  }

  /**
   * Synchronously claim and later release a write-lock slot for an immediate non-background Spec write
   * (`spec-edit` / `dsh-proposal`), rejecting if the same canonical project has an active/blocked head (AC-08).
   */
  async assertImmediateWriteAllowed(projectRootPath: string): Promise<string> {
    const canonicalKey = await resolveCanonicalProjectKey(projectRootPath)
    this.assertCanonicalWriteUnlocked(canonicalKey)
    return canonicalKey
  }

  async acquireImmediateWrite(projectRootPath: string, title: string): Promise<ImmediateWriteClaim> {
    return this.acquireCanonicalWrite(await resolveCanonicalProjectKey(projectRootPath), title)
  }

  // Initialization holds the directory and new Git common-dir keys before publishing HEAD.
  acquireCanonicalWrite(canonicalKey: string, title: string): ImmediateWriteClaim {
    if (this.closed) throw new WorkbenchError('UNAVAILABLE', '工作台正在停止。', 503)
    this.assertCanonicalWriteUnlocked(canonicalKey)
    const claimId = newId()
    this.activeImmediateWrites.set(canonicalKey, {
      claimId,
      title,
      acquiredAt: new Date().toISOString(),
    })
    this.onChanged?.()
    let released = false
    return {
      canonicalKey,
      release: () => {
        if (released) return
        released = true
        const current = this.activeImmediateWrites.get(canonicalKey)
        if (current?.claimId === claimId) {
          this.activeImmediateWrites.delete(canonicalKey)
          this.onChanged?.()
          if (!this.closed) void this.pump()
        }
      },
    }
  }

  /** Reserve the canonical project until the maintenance worker has exited. */
  async claimImmediateWrite(projectRootPath: string): Promise<() => void> {
    const claim = await this.acquireImmediateWrite(projectRootPath, '工程维护操作')
    return claim.release
  }

  /** Persist a live child process group lease for crash-safe restart closure verification. */
  recordProcessLease(lease: Omit<StoredProcessLeaseBase, 'closedAt'>): void {
    this.sandboxLeases.saveActiveLease(lease.id, { ...lease, closedAt: null })
  }

  /** Remove a process lease once the child process group is confirmed dead. */
  clearProcessLease(leaseId: string): void {
    this.sandboxLeases.deleteActiveLease(leaseId)
  }

  leasesForItem(item: StoredQueueItem): StoredProcessLease[] {
    return this.sandboxLeases.listActiveLeases().map(asLease).filter((lease): lease is StoredProcessLease => {
      if (!lease || lease.closedAt !== null) return false
      if (lease.queueItemId && lease.queueItemId === item.id) return true
      if (item.ref.mandateId && lease.mandateId === item.ref.mandateId) return true
      if (item.ref.deliveryId && lease.deliveryId === item.ref.deliveryId) return true
      return false
    })
  }

  /**
   * Update a queue item's status from an internal state owner (e.g. BotMandateService / BotDeliveryService).
   * Releases the project queue when transitioning to terminal or `completed`/`manual_handoff`/`terminated`.
   */
  transitionInternal(
    itemId: string,
    nextStatus: QueueItemStatus,
    details: {
      pauseCategory?: QueuePauseCategory | null
      pauseReason?: string | null
      closureVerified?: boolean
      refPatch?: Partial<QueueItemRef>
    } = {},
  ): StoredQueueItem {
    const item = this.getItem(itemId)
    assertQueueTransition(item.status, nextStatus)
    const now = new Date().toISOString()
    const updated: StoredQueueItem = {
      ...item,
      status: nextStatus,
      version: item.version + 1,
      pauseCategory: details.pauseCategory !== undefined ? details.pauseCategory : item.pauseCategory,
      pauseReason: details.pauseReason !== undefined ? details.pauseReason : item.pauseReason,
      closureVerified: details.closureVerified !== undefined ? details.closureVerified : item.closureVerified,
      ref: details.refPatch ? { ...item.ref, ...details.refPatch } : item.ref,
      updatedAt: now,
    }
    this.commitQueueEffects({
      records: [{ kind: UNIFIED_QUEUE_KIND, id: updated.id, payload: updated }],
      guards: [{ kind: UNIFIED_QUEUE_KIND, id: updated.id, expectedVersion: item.version }],
    }, [updated])
    this.onChanged?.()
    if (isTerminalQueueStatus(nextStatus) || nextStatus === 'queued' || nextStatus === 'suspended') {
      void this.pump()
    }
    return updated
  }

  // Only pause on restart. Retirement requires separate ownership and closure checks.
  startupReconcile(): { pausedIds: string[], revokingPausedIds: string[], readOnlyReconcileIds: string[] } {
    const items = this.allItems()
    const now = new Date().toISOString()
    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
    const pausedIds: string[] = []
    const revokingPausedIds: string[] = []
    const readOnlyReconcileIds: string[] = []
    const changedItems: StoredQueueItem[] = []

    for (const item of items) {
      if (isTerminalQueueStatus(item.status) || item.status === 'suspended') continue

      if (!item.writesProject) {
        if (item.status === 'running' || item.status === 'queued') {
          assertQueueTransition(item.status, 'paused')
          const next: StoredQueueItem = {
            ...item,
            status: 'paused',
            pauseCategory: 'readonly_reconcile',
            pauseReason: '服务重启，请核对原只读轮状态后一键恢复，避免重复派发。',
            closureVerified: true,
            version: item.version + 1,
            updatedAt: now,
          }
          records.push({ kind: UNIFIED_QUEUE_KIND, id: next.id, payload: next })
          readOnlyReconcileIds.push(next.id)
          changedItems.push(next)
        }
        continue
      }

      if (item.status === 'revoking' || item.status === 'revoking_paused') {
        assertQueueTransition(item.status, 'revoking_paused')
        const next: StoredQueueItem = {
          ...item,
          status: 'revoking_paused',
          pauseCategory: 'revoking_interrupted',
          pauseReason: '撤权封闭落定前发生服务重启，须先核实旧进程已退出后终结，禁止复活旧修订。',
          closureVerified: false,
          closureEvidence: null,
          version: item.version + 1,
          updatedAt: now,
        }
        records.push({ kind: UNIFIED_QUEUE_KIND, id: next.id, payload: next })
        revokingPausedIds.push(next.id)
        changedItems.push(next)
        continue
      }

      if (item.status === 'running') {
        assertQueueTransition(item.status, 'paused')
        const next: StoredQueueItem = {
          ...item,
          status: 'paused',
          pauseCategory: 'was_running',
          pauseReason: '服务异常重启前该任务处于执行中，须先核实旧执行与验证进程已封闭，再决定恢复或回归手工。',
          closureVerified: false,
          closureEvidence: null,
          version: item.version + 1,
          updatedAt: now,
        }
        records.push({ kind: UNIFIED_QUEUE_KIND, id: next.id, payload: next })
        pausedIds.push(next.id)
        changedItems.push(next)
        continue
      }

      if (item.status === 'queued') {
        assertQueueTransition(item.status, 'paused')
        const next: StoredQueueItem = {
          ...item,
          status: 'paused',
          pauseCategory: 'was_queued',
          pauseReason: '重启前处于排队中，请核对原任务及写入占用。',
          closureVerified: !isDeliveryQueueItem(item) || (item.closureVerified !== false && !this.leasesForItem(item).length),
          version: item.version + 1,
          updatedAt: now,
        }
        records.push({ kind: UNIFIED_QUEUE_KIND, id: next.id, payload: next })
        pausedIds.push(next.id)
        changedItems.push(next)
        continue
      }
    }

    if (records.length > 0) {
      this.commitQueueEffects({ records }, changedItems)
    }
    return { pausedIds, revokingPausedIds, readOnlyReconcileIds }
  }

  private requireOriginalOwner(item: StoredQueueItem) {
    if (!isDeliveryQueueItem(item)) return
    if (!this.checkDeliveryOwner) throw new WorkbenchError('LOCKED', '无法核实原执行的归属。', 409)
    this.checkDeliveryOwner(item)
  }

  // Verify process closure before releasing any paused writer.
  async verifyClosure(id: string, body: unknown): Promise<StoredQueueItem> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new WorkbenchError('INVALID_INPUT', '队列进程封闭核实格式无效。', 400)
    }
    assertMandatorySecurityConstraints(body as Record<string, unknown>, ['version'], '队列进程封闭核实')
    const input = parseSecurityConstraintObject(
      {
        version: z.int().nonnegative(),
        forceKill: z.boolean().default(false),
      },
      body,
      '队列进程封闭核实',
    )
    const item = this.getItem(id)
    if (item.version !== input.version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '队列项已被更新，请刷新后重试。', 409)
    }
    if (item.status !== 'paused' && item.status !== 'revoking_paused' && item.status !== 'revoking') {
      throw new WorkbenchError('CONFLICT', '当前队列状态无需执行进程封闭核实。', 409)
    }

    this.requireOriginalOwner(item)
    const leases = this.leasesForItem(item)
    if (isDeliveryQueueItem(item) && leases.some(lease =>
        (lease.queueItemId && lease.queueItemId !== item.id) ||
        (lease.mandateId && lease.mandateId !== item.ref.mandateId) ||
        (lease.deliveryId && lease.deliveryId !== item.ref.deliveryId))) {
      throw new WorkbenchError('LOCKED', '关联进程属于其他执行，请先核实原请求。', 409)
    }
    const killedPids: number[] = []
    const stillAlive: number[] = []

    for (const lease of leases) {
      if (isProcessGroupAlive(lease.pgid)) {
        if (input.forceKill) {
          const dead = await terminateProcessGroup(lease.pgid)
          if (dead) killedPids.push(lease.pgid)
          else stillAlive.push(lease.pgid)
        } else {
          stillAlive.push(lease.pgid)
        }
      }
    }

    if (stillAlive.length > 0) {
      throw new WorkbenchError(
        'LOCKED',
        `检测到关联执行进程组仍在运行（pgid=${stillAlive.join(', ')}），在确认写入通道完全封闭前禁止恢复、跳过或开启新写入轮。`,
        409,
      )
    }

    // Re-read after async process termination to guard against concurrent updates (FR-07.3).
    const latest = this.getItem(id)
    if (latest.version !== input.version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '队列项已被更新，请刷新后重试。', 409)
    }

    const now = new Date().toISOString()
    this.requireOriginalOwner(latest)
    const current = this.leasesForItem(latest)
    if (current.length !== leases.length || current.some(row => !leases.some(
        lease => lease.id === row.id && lease.pgid === row.pgid && lease.startedAt === row.startedAt))) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '进程占用已变化，请重新核对。', 409)
    }
    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = leases.map(l => ({
      kind: 'activeProcessLease',
      id: l.id,
      payload: null,
    }))
    const updated: StoredQueueItem = {
      ...latest,
      closureVerified: true,
      closureEvidence: {
        verifiedAt: now,
        leasesChecked: leases.length,
        killedPids,
        note: leases.length === 0 ? '未发现存活进程租约，写入通道已封闭。' : `已核实 ${leases.length} 组进程均已退出，写入通道已封闭。`,
      },
      version: latest.version + 1,
      updatedAt: now,
    }
    records.push({ kind: UNIFIED_QUEUE_KIND, id: updated.id, payload: updated })
    this.commitQueueEffects({
      records,
      guards: [{ kind: UNIFIED_QUEUE_KIND, id: updated.id, expectedVersion: latest.version }],
    }, [updated])
    this.onChanged?.()
    return updated
  }

  /**
   * Execute an operator queue recovery/control command with strict optimistic locking and closure gating (FR-05.3 / AC-09).
   */
  async command(id: string, body: unknown): Promise<StoredQueueItem> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new WorkbenchError('INVALID_INPUT', '队列恢复控制格式无效。', 400)
    }
    assertMandatorySecurityConstraints(body as Record<string, unknown>, ['action', 'version'], '队列恢复控制')
    const input = parseSecurityConstraintObject(
      {
        action: z.enum(['resume', 'manual_handoff', 'cancel', 'terminate']),
        version: z.int().nonnegative(),
        acknowledgeExternalModification: z.boolean().optional(),
      },
      body,
      '队列恢复控制',
    )
    const item = this.getItem(id)
    if (item.version !== input.version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '队列项已被更新，请刷新后重试。', 409)
    }

    if (input.action === 'resume' && isDeliveryQueueItem(item)) return retiredDelivery()
    this.requireOriginalOwner(item)
    if (isDeliveryQueueItem(item) && this.leasesForItem(item).length) {
      throw new WorkbenchError('LOCKED', '请先核实原执行进程已退出。', 409)
    }
    if (item.status === 'queued') {
      if (input.action !== 'cancel' && input.action !== 'terminate') {
        throw new WorkbenchError('CONFLICT', '排队中的任务仅支持撤回取消。', 409)
      }
      return this.transitionInternal(item.id, 'terminated', {
        pauseCategory: null,
        pauseReason: '操作者已撤回待启动队列项。',
      })
    }

    if (item.status === 'revoking_paused') {
      if (requiresClosureVerification(item)) {
        throw new WorkbenchError('LOCKED', '写入通道尚未核实封闭，禁止终结或推进该撤权项。', 409)
      }
      if (input.action !== 'terminate' && input.action !== 'cancel') {
        throw new WorkbenchError(
          'CONFLICT',
          '该任务已收到明确撤权指令，核对封闭后仅允许终结，严禁沿用已撤销的旧修订重新入队复活。',
          409,
        )
      }
      return this.transitionInternal(item.id, 'terminated', {
        pauseCategory: null,
        pauseReason: '重启核对确认封闭后已终结撤销。',
      })
    }

    if (item.status === 'paused') {
      if (requiresClosureVerification(item)) {
        throw new WorkbenchError(
          'LOCKED',
          '尚未证实旧执行与验证进程写入通道已彻底封闭，禁止恢复、跳过或开启新写入轮。',
          409,
        )
      }
      if (input.action === 'resume') {
        return this.transitionInternal(item.id, 'queued', {
          pauseCategory: null,
          pauseReason: null,
        })
      }
      if (input.action === 'manual_handoff') {
        return this.transitionInternal(item.id, 'manual_handoff', {
          pauseCategory: null,
          pauseReason: '操作者选择跳过本项回归手工，已保留候选并释放工程队列。',
        })
      }
      return this.transitionInternal(item.id, 'terminated', {
        pauseCategory: null,
        pauseReason: '操作者确认封闭后取消该暂停队列项。',
      })
    }

    throw new WorkbenchError('CONFLICT', `当前队列状态（${item.status}）不支持操作 ${input.action}。`, 409)
  }

  /**
   * Dispatch loop: enforces per-project serial order and cross-project max concurrency (FR-05.2 / AC-08).
   * Project A head suspended/paused/running never blocks unrelated Project B.
   */
  async pump(): Promise<void> {
    if (this.closed) return
    if (this.pumping) {
      this.pumpAgain = true
      return
    }
    this.pumping = true
    try {
      do {
        this.pumpAgain = false
        const meta = this.loadMeta()
        const items = this.allItems()

        // 1. Dispatch read-only items without blocking any project write queue.
        for (const item of items) {
          if (isDeliveryQueueItem(item) || item.writesProject || item.status !== 'queued' || this.activeDispatchIds.has(item.id)) continue
          const handler = this.handlers.get(item.kind)
          if (!handler) continue
          this.launchItem(item, handler)
        }

        // 2. Group non-terminal write items by canonical project key; find each project's head.
        const projectHeads = new Map<string, StoredQueueItem>()
        const activeImmediateKeys = new Set<string>(this.activeImmediateWrites.keys())
        for (const claim of this.managedWrites.values()) activeImmediateKeys.add(claim.key)
        const runningProjectKeys = new Set<string>(activeImmediateKeys)
        for (const item of items) {
          if (!item.writesProject || isTerminalQueueStatus(item.status)) continue
          if (item.status === 'running' || this.activeDispatchIds.has(item.id)) {
            runningProjectKeys.add(item.projectCanonicalKey)
          }
          if (!projectHeads.has(item.projectCanonicalKey)) {
            projectHeads.set(item.projectCanonicalKey, item)
          }
        }
        let runningWriteCount = runningProjectKeys.size

        for (const head of projectHeads.values()) {
          if (runningWriteCount >= meta.maxConcurrentProjects) break
          if (isDeliveryQueueItem(head) || head.status !== 'queued' || this.activeDispatchIds.has(head.id)) continue
          if (activeImmediateKeys.has(head.projectCanonicalKey)) continue
          const handler = this.handlers.get(head.kind)
          if (!handler) continue
          runningWriteCount += 1
          this.launchItem(head, handler)
        }
      } while (this.pumpAgain && !this.closed)
    } finally {
      this.pumping = false
    }
  }

  private launchItem(item: StoredQueueItem, handler: QueueDispatchHandler): void {
    this.activeDispatchIds.add(item.id)
    const runningItem = this.transitionInternal(item.id, 'running', {
      pauseCategory: null,
      pauseReason: null,
    })
    void Promise.resolve()
      .then(() => handler(runningItem))
      .catch(() => {
        // Handler is responsible for recording failure/suspension; ensure item doesn't stay stuck in running.
        try {
          const latest = this.getItem(runningItem.id)
          if (latest.status === 'running') {
            this.transitionInternal(latest.id, 'suspended', {
              pauseReason: '调度执行器异常中断，已按 Fail-Closed 挂起待核对。',
            })
          }
        } catch {
          // Store may already be closed during shutdown.
        }
      })
      .finally(() => {
        this.activeDispatchIds.delete(runningItem.id)
        if (!this.closed) void this.pump()
      })
  }

  close(): void {
    this.closed = true
  }
}
