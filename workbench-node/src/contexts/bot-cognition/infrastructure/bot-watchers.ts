import { z } from 'zod'
import type { BotL1DraftService } from '../../delivery-autonomy/index.js'
import { assertWatcherTransition } from '../domain/watcher-state-machine.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'

export const BOT_WATCHER_KIND = 'botWatcher'

// Suggested default quotas & bounds (FR-02.1 & FR-02.2)
export const MAX_ACTIVE_WATCHERS_PER_PROJECT = 5
export const MAX_ACTIVE_HEARTBEATS_PER_ASSISTANT = 3
export const MIN_WATCHER_INTERVAL_MINUTES = 5
export const MAX_EXTERNAL_WATCHER_CHECKS = 24
export const MAX_HEARTBEAT_CHECKS = 12
export const MAX_EXTERNAL_WATCHER_HOURS = 24
export const MAX_HEARTBEAT_HOURS = 72

export type WatcherKind = 'mr_watcher' | 'team_watcher' | 'conversation_heartbeat'
export type WatcherStatus = 'active' | 'alerted' | 'paused' | 'expired' | 'closed'

export interface WatcherCheckLogEntry {
  at: string
  outcome: 'no_change' | 'changed' | 'skipped_busy' | 'transient_error'
  summary: string
}

export interface StoredBotWatcher {
  id: string
  revision: number
  kind: WatcherKind
  status: WatcherStatus
  projectId: string | null
  specId: string | null
  deliveryId: string | null
  assistantId: string | null
  conversationId: string | null
  targetKey: string
  title: string
  prompt: string
  intervalMinutes: number
  maxChecks: number
  checksUsed: number
  expiresAt: string
  lastCheckedAt: string | null
  lastSuccessAt: string | null
  lastChangeSummary: string | null
  lastAlertRevision?: number
  lastError: string | null
  linkedL1DraftId: string | null
  reachedLimitPendingRead: boolean
  pauseReason: 'manual' | 'restart_paused' | null
  closeReason: string | null
  accessHidden: boolean
  delegatedBy: string | null
  recentLogs: WatcherCheckLogEntry[]
  createdAt: string
  updatedAt: string
}

const createWatcherSchema = z.object({
  kind: z.enum(['mr_watcher', 'team_watcher', 'conversation_heartbeat']),
  projectId: identifier.nullable().optional().default(null),
  specId: identifier.nullable().optional().default(null),
  deliveryId: opaqueId.nullable().optional().default(null),
  assistantId: identifier.nullable().optional().default(null),
  conversationId: opaqueId.nullable().optional().default(null),
  targetRef: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(200).optional(),
  prompt: z.string().trim().max(2000).optional().default(''),
  intervalMinutes: z.number().int().optional(),
  maxChecks: z.number().int().optional(),
  expiresInMinutes: z.number().int().positive().optional(),
  expiresAt: z.string().datetime().optional(),
  delegatedBy: z.string().max(128).nullable().optional().default(null),
})

export interface WatcherCheckOutcome {
  kind: 'no_change' | 'changed' | 'transient_error'
  summary: string
  mrClosedOrMerged?: boolean
  authRevoked?: boolean
  targetTerminated?: boolean
  l1DraftId?: string | null
}

export interface WatcherHostCallbacks {
  isConversationBusy?: (conversationId: string) => boolean
  isConversationInvalidated?: (conversationId: string) => boolean
  hasPendingAutoContinue?: (conversationId: string) => boolean
  validateConversationIsSingleChat?: (conversationId: string) => { ok: boolean, assistantId?: string, projectId?: string | null, reason?: string }
  validateMrBound?: (deliveryId: string) => { ok: boolean, projectId?: string, specId?: string, mrKey?: string, reason?: string }
  runReadOnlyHeartbeatTurn?: (watcher: StoredBotWatcher) => Promise<string>
  checkExternalTarget?: (watcher: StoredBotWatcher) => Promise<WatcherCheckOutcome>
  onChanged?: () => void
}

function asWatcher(row: ModelRow | null): StoredBotWatcher | null {
  if (!row || typeof row.id !== 'string') return null
  return row as unknown as StoredBotWatcher
}

function isActiveStatus(status: WatcherStatus): boolean {
  return status === 'active' || status === 'alerted' || status === 'paused'
}

/**
 * Bounded read-only Watcher (MR) & Heartbeat (single-chat follow-up) service (FR-02 / AC-02).
 * Strictly zero-write, zero worktree mutation, zero auto-Mandate resume, forced pause on cold restart.
 */
export class BotWatcherService {
  private readonly timers = new Map<string, NodeJS.Timeout>()
  private readonly inFlight = new Set<string>()
  private closed = false
  private callbacks: WatcherHostCallbacks
  private l1Drafts?: BotL1DraftService

  constructor(
    private readonly store: WorkbenchStore,
    callbacks: WatcherHostCallbacks = {},
    l1Drafts?: BotL1DraftService,
  ) {
    this.callbacks = callbacks
    this.l1Drafts = l1Drafts
  }

  setCallbacks(callbacks: Partial<WatcherHostCallbacks>): void {
    this.callbacks = { ...this.callbacks, ...callbacks }
  }

  setL1Drafts(l1Drafts: BotL1DraftService): void {
    this.l1Drafts = l1Drafts
  }

  private allWatchers(): StoredBotWatcher[] {
    return this.store.extensionRows(BOT_WATCHER_KIND)
      .map(asWatcher)
      .filter((w): w is StoredBotWatcher => w !== null && w.kind !== 'team_watcher')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  list(filter?: {
    projectId?: string
    conversationId?: string
    includeTerminal?: boolean
    allowedProjectIds?: ReadonlySet<string> | null
    delegatedBy?: string | null
  }): StoredBotWatcher[] {
    return this.allWatchers().filter(w => {
      if (w.accessHidden) return false
      if (filter?.delegatedBy && w.kind === 'conversation_heartbeat') return false
      if (filter?.allowedProjectIds && (!w.projectId || !filter.allowedProjectIds.has(w.projectId))) return false
      if (filter?.projectId && w.projectId !== filter.projectId) return false
      if (filter?.conversationId && w.conversationId !== filter.conversationId) return false
      if (!filter?.includeTerminal && (w.status === 'expired' || w.status === 'closed')) return false
      return true
    })
  }

  get(id: string): StoredBotWatcher {
    const w = asWatcher(this.store.extensionById(BOT_WATCHER_KIND, opaqueId.parse(id)))
    if (!w || w.accessHidden || w.kind === 'team_watcher') {
      throw new WorkbenchError('NOT_FOUND', '未找到可查阅的盯盘或会话跟进记录。', 404)
    }
    return w
  }

  /**
   * FR-02.4 & DDD FR-03.3: Cold-restart reconciliation — closes lingering watchers whose
   * owning assistant/conversation was archived or deleted, marks expired items `expired`,
   * and forces unexpired `active`/`alerted` items to `paused`.
   */
  startupReconcile(): void {
    const nowMs = Date.now()
    const nowIso = new Date(nowMs).toISOString()
    const catalog = this.store.extensionById('botCatalog', 'main')
    const assistants = Array.isArray(catalog?.assistants) ? (catalog.assistants as ModelRow[]) : []
    const activeAssistantIds = new Set(
      assistants.filter(a => a.archived !== true && typeof a.id === 'string').map(a => String(a.id)),
    )
    for (const w of this.allWatchers()) {
      if (w.status === 'expired' || w.status === 'closed') continue
      if (w.assistantId && catalog && !activeAssistantIds.has(w.assistantId)) {
        this.closeInternal(w, '归属助手已归档或删除，启动对账自动收敛关闭', false, nowIso)
        continue
      }
      if (w.conversationId) {
        const conv = this.store.extensionById('botConversation', w.conversationId)
        if (!conv || conv.archived === true) {
          this.closeInternal(w, '归属会话已归档或删除，启动对账自动收敛关闭', false, nowIso)
          continue
        }
      }
      if (w.kind === 'conversation_heartbeat' && w.conversationId && this.callbacks.isConversationInvalidated?.(w.conversationId)) {
        this.closeInternal(w, '原会话上下文已失效，请新建干净会话后按需重设', false, nowIso)
        continue
      }
      const expired = Date.parse(w.expiresAt) <= nowMs
      if (expired) {
        const next: StoredBotWatcher = {
          ...w,
          revision: w.revision + 1,
          status: 'expired',
          pauseReason: null,
          updatedAt: nowIso,
        }
        this.store.saveExtension(BOT_WATCHER_KIND, w.id, next as unknown as ModelRow)
      } else if (w.status === 'active' || w.status === 'alerted') {
        const next: StoredBotWatcher = {
          ...w,
          revision: w.revision + 1,
          status: 'paused',
          pauseReason: 'restart_paused',
          updatedAt: nowIso,
        }
        this.store.saveExtension(BOT_WATCHER_KIND, w.id, next as unknown as ModelRow)
      }
    }
  }

  create(body: unknown, actor?: { delegatedBy?: string | null }): { watcher: StoredBotWatcher, deduplicated: boolean } {
    if ((body as { kind?: unknown } | null)?.kind === 'team_watcher') {
      throw new WorkbenchError('NOT_IMPLEMENTED', '团队规格进度盯盘已停用。', 410)
    }
    const input = createWatcherSchema.parse(body)
    const delegatedBy = actor?.delegatedBy ?? input.delegatedBy ?? null

    if (delegatedBy && input.kind === 'conversation_heartbeat') {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止创建他人个人单聊会话跟进（Heartbeat）。', 403)
    }
    if (delegatedBy && input.kind === 'mr_watcher') {
      throw new WorkbenchError('FORBIDDEN', '受托账号不能创建 MR 盯盘。', 403)
    }

    const isHeartbeat = input.kind === 'conversation_heartbeat'
    const intervalMinutes = input.intervalMinutes ?? 15
    if (intervalMinutes < MIN_WATCHER_INTERVAL_MINUTES) {
      throw new WorkbenchError('INVALID_INPUT', `盯盘检查间隔不得小于 ${MIN_WATCHER_INTERVAL_MINUTES} 分钟。`, 400)
    }

    const maxChecksCap = isHeartbeat ? MAX_HEARTBEAT_CHECKS : MAX_EXTERNAL_WATCHER_CHECKS
    const maxChecks = input.maxChecks ?? (isHeartbeat ? 6 : 12)
    if (maxChecks < 1 || maxChecks > maxChecksCap) {
      throw new WorkbenchError('INVALID_INPUT', `最大检查次数须在 1～${maxChecksCap} 之间。`, 400)
    }

    const maxHoursCap = isHeartbeat ? MAX_HEARTBEAT_HOURS : MAX_EXTERNAL_WATCHER_HOURS
    const nowMs = Date.now()
    const expiresAtMs = input.expiresAt
      ? Date.parse(input.expiresAt)
      : nowMs + (input.expiresInMinutes ?? (isHeartbeat ? 24 * 60 : 2 * 60)) * 60_000
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
      throw new WorkbenchError('INVALID_INPUT', '盯盘截止时间必须晚于当前时间。', 400)
    }
    if (expiresAtMs - nowMs > maxHoursCap * 60 * 60 * 1000) {
      throw new WorkbenchError('INVALID_INPUT', `盯盘有效期不得超过 ${maxHoursCap} 小时。`, 400)
    }

    let projectId = input.projectId
    let specId = input.specId
    let assistantId = input.assistantId
    let deliveryId = input.deliveryId
    let conversationId = input.conversationId

    if (isHeartbeat) {
      if (!conversationId) {
        throw new WorkbenchError('INVALID_INPUT', '创建会话跟进（Heartbeat）必须指定存量普通单聊会话 ID。', 400)
      }
      if (this.callbacks.isConversationInvalidated?.(conversationId)) {
        throw new WorkbenchError('CONFLICT', '原会话上下文已失效，请新建干净会话后再创建会话跟进（Heartbeat）。', 409)
      }
      if (this.callbacks.validateConversationIsSingleChat) {
        const check = this.callbacks.validateConversationIsSingleChat(conversationId)
        if (!check.ok) {
          throw new WorkbenchError('INVALID_INPUT', check.reason || 'Heartbeat 仅允许绑定存量普通单聊会话，禁止绑定频道或已归档会话。', 400)
        }
        assistantId = check.assistantId ?? assistantId
        projectId = check.projectId ?? projectId
      }
      if (!assistantId) {
        throw new WorkbenchError('INVALID_INPUT', '会话跟进（Heartbeat）缺少所属助手 ID。', 400)
      }
      const activeForAssistant = this.allWatchers().filter(
        w => w.kind === 'conversation_heartbeat' && w.assistantId === assistantId && isActiveStatus(w.status) && !w.accessHidden,
      )
      if (activeForAssistant.length >= MAX_ACTIVE_HEARTBEATS_PER_ASSISTANT) {
        throw new WorkbenchError('CONFLICT', `单助手活跃会话跟进上限为 ${MAX_ACTIVE_HEARTBEATS_PER_ASSISTANT} 条，请先关闭旧项。`, 409)
      }
    } else {
      if (input.kind === 'mr_watcher') {
        if (!deliveryId) {
          throw new WorkbenchError('INVALID_INPUT', '创建 MR 盯盘必须关联已绑定 MR 的 Spec 交付任务。', 400)
        }
        if (this.callbacks.validateMrBound) {
          const check = this.callbacks.validateMrBound(deliveryId)
          if (!check.ok) {
            throw new WorkbenchError('CONFLICT', check.reason || '目标交付任务尚未显式绑定有效 MR，禁止创建盯盘。', 409)
          }
          projectId = check.projectId ?? projectId
          specId = check.specId ?? specId
        }
      }
      if (!projectId) {
        throw new WorkbenchError('INVALID_INPUT', '外部盯盘（Watcher）必须关联明确工程 ID。', 400)
      }
      const activeForProject = this.allWatchers().filter(
        w => w.kind !== 'conversation_heartbeat' && w.projectId === projectId && isActiveStatus(w.status) && !w.accessHidden,
      )
      const targetKeyCandidate = sha256(JSON.stringify([input.kind, projectId, deliveryId ?? '', input.targetRef]))
      const duplicate = activeForProject.find(w => w.targetKey === targetKeyCandidate)
      if (duplicate) {
        return { watcher: duplicate, deduplicated: true }
      }
      if (activeForProject.length >= MAX_ACTIVE_WATCHERS_PER_PROJECT) {
        throw new WorkbenchError('CONFLICT', `单工程活跃外部盯盘上限为 ${MAX_ACTIVE_WATCHERS_PER_PROJECT} 条，请先关闭旧项。`, 409)
      }
    }

    const targetKey = sha256(JSON.stringify([input.kind, projectId ?? '', deliveryId ?? conversationId ?? '', input.targetRef]))
    const existingDup = this.allWatchers().find(
      w => w.targetKey === targetKey && isActiveStatus(w.status) && !w.accessHidden,
    )
    if (existingDup) {
      return { watcher: existingDup, deduplicated: true }
    }

    const now = new Date(nowMs).toISOString()
    const watcher: StoredBotWatcher = {
      id: newId(),
      revision: 1,
      kind: input.kind,
      status: 'active',
      projectId,
      specId,
      deliveryId,
      assistantId,
      conversationId,
      targetKey,
      title: input.title || (isHeartbeat ? `单聊跟进提醒（${input.targetRef}）` : `外部盯盘（${input.targetRef}）`),
      prompt: input.prompt,
      intervalMinutes,
      maxChecks,
      checksUsed: 0,
      expiresAt: new Date(expiresAtMs).toISOString(),
      lastCheckedAt: null,
      lastSuccessAt: null,
      lastChangeSummary: null,
      lastError: null,
      linkedL1DraftId: null,
      reachedLimitPendingRead: false,
      pauseReason: null,
      closeReason: null,
      accessHidden: false,
      delegatedBy,
      recentLogs: [],
      createdAt: now,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_WATCHER_KIND, watcher.id, watcher as unknown as ModelRow)
    this.scheduleNext(watcher)
    this.callbacks.onChanged?.()
    return { watcher, deduplicated: false }
  }

  /** Execute one read-only check tick (used by timer and deterministic test/manual trigger). */
  async runCheckOnce(
    id: string,
    overrideOutcome?: WatcherCheckOutcome,
  ): Promise<{ watcher: StoredBotWatcher, outcome: WatcherCheckLogEntry['outcome'] }> {
    const current = this.get(id)
    if (current.status !== 'active' && current.status !== 'alerted') {
      throw new WorkbenchError('CONFLICT', `当前盯盘状态为 ${current.status}，无法执行检查。`, 409)
    }
    if (this.inFlight.has(current.id)) {
      throw new WorkbenchError('CONFLICT', '该盯盘正在执行只读检查中，请稍候。', 409)
    }
    this.inFlight.add(current.id)
    const nowMs = Date.now()
    const now = new Date(nowMs).toISOString()

    try {
      if (Date.parse(current.expiresAt) <= nowMs) {
        return this.finishExpired(current, now)
      }
      // FR-02.3: If already reached maxChecks while alerted, wait for markRead without firing extra ticks.
      if (current.checksUsed >= current.maxChecks) {
        if (current.status === 'alerted') {
          return { watcher: current, outcome: 'no_change' }
        }
        return this.finishExpired(current, now)
      }

      if (current.kind === 'conversation_heartbeat') {
        if (current.conversationId && this.callbacks.isConversationInvalidated?.(current.conversationId)) {
          const closed = this.closeInternal(current, '原会话上下文已失效，请新建干净会话后按需重设', false, now)
          return { watcher: closed, outcome: 'no_change' }
        }
        if (current.conversationId && this.callbacks.validateConversationIsSingleChat) {
          const valid = this.callbacks.validateConversationIsSingleChat(current.conversationId)
          if (!valid.ok) {
            const closed = this.closeInternal(current, valid.reason || 'conversation_archived_or_deleted', false, now)
            return { watcher: closed, outcome: 'no_change' }
          }
        }
        // FR-02.3 & FR-03.2 strict non-preemption: busy conversation, handoffDrafting, or pending FR-04 auto-continue -> deterministic skipped_busy without consuming checksUsed!
        const busy = Boolean(
          current.conversationId && (
            this.callbacks.isConversationBusy?.(current.conversationId) ||
            this.callbacks.hasPendingAutoContinue?.(current.conversationId)
          ),
        )
        if (busy) {
          const log: WatcherCheckLogEntry = {
            at: now,
            outcome: 'skipped_busy',
            summary: '会话当前忙碌、正在生成交接摘要或存在待触发的队列自动接续，本次跟进跳过（不扣减检查次数、不抢占用户交互）。',
          }
          const updated: StoredBotWatcher = {
            ...current,
            revision: current.revision + 1,
            lastCheckedAt: now,
            recentLogs: [...current.recentLogs.slice(-19), log],
            updatedAt: now,
          }
          this.store.saveExtension(BOT_WATCHER_KIND, updated.id, updated as unknown as ModelRow)
          this.scheduleNext(updated)
          this.callbacks.onChanged?.()
          return { watcher: updated, outcome: 'skipped_busy' }
        }

        let summary: string
        try {
          if (overrideOutcome?.summary) {
            summary = overrideOutcome.summary
          } else if (this.callbacks.runReadOnlyHeartbeatTurn) {
            summary = await this.callbacks.runReadOnlyHeartbeatTurn(current)
          } else {
            throw new WorkbenchError('NOT_READY', '未装配只读跟进执行回调，已禁止输出静态占位文案。', 503)
          }
        } catch (err) {
          const live = this.get(id)
          if (live.revision !== current.revision) return { watcher: live, outcome: 'no_change' }
          const errMsg = err instanceof Error ? err.message : String(err)
          const log: WatcherCheckLogEntry = { at: now, outcome: 'transient_error', summary: errMsg }
          const updated: StoredBotWatcher = {
            ...current,
            revision: current.revision + 1,
            lastCheckedAt: now,
            lastError: errMsg,
            recentLogs: [...current.recentLogs.slice(-19), log],
            updatedAt: now,
          }
          this.store.saveExtension(BOT_WATCHER_KIND, updated.id, updated as unknown as ModelRow)
          this.scheduleNext(updated)
          this.callbacks.onChanged?.()
          return { watcher: updated, outcome: 'transient_error' }
        }
        const live = this.get(id)
        if (live.revision !== current.revision) return { watcher: live, outcome: 'no_change' }
        const nextChecks = current.checksUsed + 1
        const reachedLimit = nextChecks >= current.maxChecks
        const log: WatcherCheckLogEntry = { at: now, outcome: 'changed', summary }
        const updated: StoredBotWatcher = {
          ...current,
          revision: current.revision + 1,
          status: 'alerted',
          lastAlertRevision: current.revision + 1,
          checksUsed: nextChecks,
          lastCheckedAt: now,
          lastSuccessAt: now,
          lastChangeSummary: summary,
          lastError: null,
          reachedLimitPendingRead: reachedLimit,
          recentLogs: [...current.recentLogs.slice(-19), log],
          updatedAt: now,
        }
        this.store.saveExtension(BOT_WATCHER_KIND, updated.id, updated as unknown as ModelRow)
        if (!reachedLimit) this.scheduleNext(updated)
        this.callbacks.onChanged?.()
        return { watcher: updated, outcome: 'changed' }
      }

      // External MR watcher
      const checkRes: WatcherCheckOutcome = overrideOutcome
        ?? (this.callbacks.checkExternalTarget
          ? await this.callbacks.checkExternalTarget(current)
          : { kind: 'no_change', summary: '目标无新变化。' })

      if (checkRes.authRevoked) {
        const closed = this.closeInternal(current, 'auth_or_permission_revoked', true, now)
        return { watcher: closed, outcome: 'no_change' }
      }
      if (checkRes.mrClosedOrMerged || checkRes.targetTerminated) {
        const closed = this.closeInternal(current, checkRes.mrClosedOrMerged ? 'mr_closed_or_merged' : 'target_terminated', false, now)
        return { watcher: closed, outcome: 'no_change' }
      }

      // FR-02.2: Transient network/rate-limit errors keep status active/alerted and NEVER decrement checksUsed!
      if (checkRes.kind === 'transient_error') {
        const log: WatcherCheckLogEntry = { at: now, outcome: 'transient_error', summary: checkRes.summary }
        const updated: StoredBotWatcher = {
          ...current,
          revision: current.revision + 1,
          lastCheckedAt: now,
          lastError: checkRes.summary,
          recentLogs: [...current.recentLogs.slice(-19), log],
          updatedAt: now,
        }
        this.store.saveExtension(BOT_WATCHER_KIND, updated.id, updated as unknown as ModelRow)
        this.scheduleNext(updated)
        this.callbacks.onChanged?.()
        return { watcher: updated, outcome: 'transient_error' }
      }

      const nextChecks = current.checksUsed + 1
      const reachedLimit = nextChecks >= current.maxChecks
      if (checkRes.kind === 'changed') {
        const log: WatcherCheckLogEntry = { at: now, outcome: 'changed', summary: checkRes.summary }
        const updated: StoredBotWatcher = {
          ...current,
          revision: current.revision + 1,
          status: 'alerted',
          lastAlertRevision: current.revision + 1,
          checksUsed: nextChecks,
          lastCheckedAt: now,
          lastSuccessAt: now,
          lastChangeSummary: checkRes.summary,
          lastError: null,
          linkedL1DraftId: checkRes.l1DraftId ?? current.linkedL1DraftId,
          reachedLimitPendingRead: reachedLimit,
          recentLogs: [...current.recentLogs.slice(-19), log],
          updatedAt: now,
        }
        this.store.saveExtension(BOT_WATCHER_KIND, updated.id, updated as unknown as ModelRow)
        if (!reachedLimit) this.scheduleNext(updated)
        this.callbacks.onChanged?.()
        return { watcher: updated, outcome: 'changed' }
      }

      // No change
      const log: WatcherCheckLogEntry = { at: now, outcome: 'no_change', summary: checkRes.summary }
      const nextStatus: WatcherStatus = reachedLimit && current.status !== 'alerted' ? 'expired' : current.status
      const updated: StoredBotWatcher = {
        ...current,
        revision: current.revision + 1,
        status: nextStatus,
        checksUsed: nextChecks,
        lastCheckedAt: now,
        lastSuccessAt: now,
        lastError: null,
        reachedLimitPendingRead: current.status === 'alerted' && reachedLimit ? true : current.reachedLimitPendingRead,
        recentLogs: [...current.recentLogs.slice(-19), log],
        updatedAt: now,
      }
      this.store.saveExtension(BOT_WATCHER_KIND, updated.id, updated as unknown as ModelRow)
      if (nextStatus === 'active' || (nextStatus === 'alerted' && !reachedLimit)) {
        this.scheduleNext(updated)
      } else {
        this.clearTimer(updated.id)
      }
      this.callbacks.onChanged?.()
      return { watcher: updated, outcome: 'no_change' }
    } finally {
      this.inFlight.delete(current.id)
    }
  }

  private finishExpired(current: StoredBotWatcher, now: string): { watcher: StoredBotWatcher, outcome: 'no_change' } {
    this.clearTimer(current.id)
    const updated: StoredBotWatcher = {
      ...current,
      revision: current.revision + 1,
      status: 'expired',
      pauseReason: null,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_WATCHER_KIND, updated.id, updated as unknown as ModelRow)
    this.callbacks.onChanged?.()
    return { watcher: updated, outcome: 'no_change' }
  }

  private closeInternal(current: StoredBotWatcher, reason: string, hideAccess: boolean, now: string): StoredBotWatcher {
    this.clearTimer(current.id)
    const updated: StoredBotWatcher = {
      ...current,
      revision: current.revision + 1,
      status: 'closed',
      pauseReason: null,
      closeReason: reason,
      accessHidden: hideAccess ? true : current.accessHidden,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_WATCHER_KIND, updated.id, updated as unknown as ModelRow)
    this.callbacks.onChanged?.()
    return updated
  }

  markRead(id: string): StoredBotWatcher {
    const w = this.get(id)
    if (w.status !== 'alerted') {
      throw new WorkbenchError('CONFLICT', `仅 alerted 状态允许标记已阅（当前：${w.status}）。`, 409)
    }
    const nowMs = Date.now()
    const now = new Date(nowMs).toISOString()
    const shouldExpire = w.reachedLimitPendingRead || w.checksUsed >= w.maxChecks || Date.parse(w.expiresAt) <= nowMs
    const updated: StoredBotWatcher = {
      ...w,
      revision: w.revision + 1,
      status: shouldExpire ? 'expired' : 'active',
      reachedLimitPendingRead: false,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_WATCHER_KIND, updated.id, updated as unknown as ModelRow)
    if (updated.status === 'active') this.scheduleNext(updated)
    else this.clearTimer(updated.id)
    this.callbacks.onChanged?.()
    return updated
  }

  pause(id: string): StoredBotWatcher {
    const w = this.get(id)
    assertWatcherTransition(w.status, 'paused')
    this.clearTimer(w.id)
    const updated: StoredBotWatcher = {
      ...w,
      revision: w.revision + 1,
      status: 'paused',
      pauseReason: 'manual',
      updatedAt: new Date().toISOString(),
    }
    this.store.saveExtension(BOT_WATCHER_KIND, updated.id, updated as unknown as ModelRow)
    this.callbacks.onChanged?.()
    return updated
  }

  /** FR-02.4: Re-verify target validity & permissions on resume; never resets checksUsed or expiresAt. */
  resume(id: string, actor?: { delegatedBy?: string | null }): StoredBotWatcher {
    const w = this.get(id)
    if (actor?.delegatedBy && w.kind === 'conversation_heartbeat') {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止恢复个人单聊会话跟进。', 403)
    }
    if (w.status !== 'paused') {
      throw new WorkbenchError('CONFLICT', `仅 paused 状态允许恢复盯盘（当前：${w.status}）。`, 409)
    }
    assertWatcherTransition(w.status, 'active')
    const nowMs = Date.now()
    const now = new Date(nowMs).toISOString()
    if (Date.parse(w.expiresAt) <= nowMs || w.checksUsed >= w.maxChecks) {
      return this.finishExpired(w, now).watcher
    }
    if (w.kind === 'conversation_heartbeat' && w.conversationId && this.callbacks.isConversationInvalidated?.(w.conversationId)) {
      this.closeInternal(w, '原会话上下文已失效，请新建干净会话后按需重设', false, now)
      throw new WorkbenchError('CONFLICT', '原会话上下文已失效，该会话跟进已直转关闭，请新建干净会话后按需重设。', 409)
    }
    if (w.kind === 'conversation_heartbeat' && w.conversationId && this.callbacks.validateConversationIsSingleChat) {
      const check = this.callbacks.validateConversationIsSingleChat(w.conversationId)
      if (!check.ok) {
        this.closeInternal(w, check.reason || 'target_unavailable', false, now)
        throw new WorkbenchError('CONFLICT', check.reason || '原会话已归档或不可用，盯盘已关闭。', 409)
      }
    }
    if (w.kind === 'mr_watcher' && w.deliveryId && this.callbacks.validateMrBound) {
      const check = this.callbacks.validateMrBound(w.deliveryId)
      if (!check.ok) {
        this.closeInternal(w, check.reason || 'mr_unbound_or_revoked', true, now)
        throw new WorkbenchError('CONFLICT', check.reason || '原 MR 绑定已失效或鉴权已撤销，盯盘已关闭。', 409)
      }
    }
    const updated: StoredBotWatcher = {
      ...w,
      revision: w.revision + 1,
      status: 'active',
      pauseReason: null,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_WATCHER_KIND, updated.id, updated as unknown as ModelRow)
    this.scheduleNext(updated)
    this.callbacks.onChanged?.()
    return updated
  }

  /** Emergency stop / close (allowed during `stalled` for operable entries per FR-07.2). */
  stopOrClose(id: string, reason = 'manual_closed', stalled = false): { watcher: StoredBotWatcher, stalledNotice: string | null } {
    this.clearTimer(id)
    try {
      const w = this.get(id)
      if (w.status === 'closed' || w.status === 'expired') {
        return { watcher: w, stalledNotice: null }
      }
      const closed = this.closeInternal(w, reason, false, new Date().toISOString())
      return {
        watcher: closed,
        stalledNotice: stalled ? '止损已下发并落账；已停止该盯盘后续检查。' : null,
      }
    } catch (error) {
      if (stalled) {
        const w = asWatcher(this.store.extensionById(BOT_WATCHER_KIND, opaqueId.parse(id)))
        if (w && w.kind !== 'team_watcher') {
          return { watcher: w, stalledNotice: '止损已下发、终态待重启核对。' }
        }
      }
      throw error
    }
  }

  closeHeartbeatsInTx(conversationId: string, reason: string) {
    for (const w of this.allWatchers()) {
      if (w.conversationId !== conversationId || w.kind !== 'conversation_heartbeat' || ['closed', 'expired'].includes(w.status)) continue
      this.store.writeExtension(BOT_WATCHER_KIND, w.id, {
        ...w, status: 'closed', revision: w.revision + 1, pauseReason: null, closeReason: reason, updatedAt: new Date().toISOString(),
      })
    }
  }

  /** Cascade close when target MR/conversation/assistant is terminated, archived, deleted, or revoked. */
  closeByTarget(filter: {
    projectId?: string
    deliveryId?: string
    conversationId?: string
    assistantId?: string
    reason: string
    hideAccess?: boolean
  }): number {
    const now = new Date().toISOString()
    let affected = 0
    for (const w of this.allWatchers()) {
      if (filter.projectId && w.projectId !== filter.projectId) continue
      if (filter.deliveryId && w.deliveryId !== filter.deliveryId) continue
      if (filter.conversationId && w.conversationId !== filter.conversationId) continue
      if (filter.assistantId && w.assistantId !== filter.assistantId) continue
      if (!filter.hideAccess && (w.status === 'closed' || w.status === 'expired')) continue
      this.closeInternal(w, filter.reason, Boolean(filter.hideAccess), now)
      affected += 1
    }
    return affected
  }

  private scheduleNext(watcher: StoredBotWatcher): void {
    this.clearTimer(watcher.id)
    if (this.closed) return
    if (watcher.status !== 'active' && watcher.status !== 'alerted') return
    if (watcher.checksUsed >= watcher.maxChecks) return
    const delayMs = Math.max(MIN_WATCHER_INTERVAL_MINUTES * 60_000, watcher.intervalMinutes * 60_000)
    const timer = setTimeout(() => {
      this.timers.delete(watcher.id)
      void this.runCheckOnce(watcher.id).catch(() => {})
    }, delayMs)
    timer.unref()
    this.timers.set(watcher.id, timer)
  }

  private clearTimer(id: string): void {
    const existing = this.timers.get(id)
    if (existing) {
      clearTimeout(existing)
      this.timers.delete(id)
    }
  }

  close(): void {
    this.closed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }
}
