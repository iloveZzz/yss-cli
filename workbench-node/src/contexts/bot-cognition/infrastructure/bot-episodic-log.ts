import { assertNoMemorySecrets, fenceReferenceBlock } from '../domain/bot-memory-security.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'

function safeLogField(text: string) {
  try {
    assertNoMemorySecrets('episodic', text)
    return true
  } catch { return false }
}

export const BOT_EPISODIC_LOG_KIND = 'botEpisodicLog'
export const RECENT_WORK_WINDOW_MS = 48 * 60 * 60 * 1000
export const MAX_RECENT_WORK_ITEMS = 10
export const MAX_RECENT_WORK_CHARS = 1400
export const MAX_EPISODIC_TITLE_CHARS = 60
export const MAX_EPISODIC_SUMMARY_CHARS = 240

export type EpisodicScopeKind = 'solo' | 'channel' | 'delivery' | 'mandate'

export interface StoredEpisodicLog {
  id: string
  scopeKind: EpisodicScopeKind
  assistantId: string | null
  channelId: string | null
  conversationId: string | null
  projectId: string | null
  deliveryId: string | null
  mandateId: string | null
  specId: string | null
  roundId: string | null
  dedupeKey: string // conversationId, deliveryId, or mandateId so 48h brief keeps latest 1 per task
  title: string
  summary: string // empty if secret scan dropped summary or failed round
  filesChangedCount: number
  outcome: 'completed' | 'frozen' | 'accepted' | 'rejected' | 'suspended' | 'terminated' | 'failed' | 'canceled' | 'interrupted'
  eligibleForBrief: boolean
  secretDropped: boolean
  invalidatedByCategoryB: boolean
  createdAt: string
}

function asLog(row: ModelRow | null): StoredEpisodicLog | null {
  if (!row || typeof row.id !== 'string' || typeof row.scopeKind !== 'string') return null
  return row as unknown as StoredEpisodicLog
}

function truncateChars(raw: string, max: number): string {
  const clean = raw.replace(/\s+/g, ' ').trim()
  const chars = [...clean]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : clean
}

/**
 * Deterministic zero-LLM Episodic Work Log & 48h Recent Work Brief service (FR-05 / AC-05).
 * - Zero model calls on log write
 * - Fail-Closed high-precision structured secret scan: drops summary body (keeps only safe metadata) if real secret hit
 * - Strict 3-layer isolation (solo / channel / project)
 * - Excludes handoff source conversation S1 and Category B invalidated conversations
 */
export class BotEpisodicLogService {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly onChanged?: () => void,
    private readonly conversationInvalidated?: (id: string) => boolean,
  ) {}

  private allLogs(): StoredEpisodicLog[] {
    return this.store.extensionRows(BOT_EPISODIC_LOG_KIND)
      .map(asLog)
      .filter((l): l is StoredEpisodicLog => l !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  /** Append one deterministic episodic log entry (ZERO model calls). */
  record(input: {
    scopeKind: EpisodicScopeKind
    assistantId?: string | null
    channelId?: string | null
    conversationId?: string | null
    projectId?: string | null
    deliveryId?: string | null
    mandateId?: string | null
    specId?: string | null
    roundId?: string | null
    title: string
    summary: string
    filesChangedCount?: number
    outcome: StoredEpisodicLog['outcome']
  }): StoredEpisodicLog {
    const now = new Date().toISOString()
    const failedOutcome = input.outcome === 'failed' || input.outcome === 'canceled' || input.outcome === 'interrupted'

    // High-precision structured secret scan Fail-Closed:
    // If summary hits a real secret pattern, discard summary body and keep ONLY safe metadata (FR-05.1).
    let safeTitle = truncateChars(input.title || '工作记录', MAX_EPISODIC_TITLE_CHARS)
    if (!safeLogField(input.title || '')) {
      safeTitle = input.scopeKind === 'delivery'
        ? 'Spec 交付记录'
        : input.scopeKind === 'mandate'
          ? 'Mandate 执行记录'
          : '会话工作记录'
    }

    let safeSummary = ''
    let secretDropped = false
    if (!failedOutcome && input.summary.trim()) {
      if (!safeLogField(input.summary)) {
        secretDropped = true
        safeSummary = ''
      } else {
        safeSummary = truncateChars(input.summary, MAX_EPISODIC_SUMMARY_CHARS)
      }
    }

    const dedupeKey =
      input.conversationId
        ? `conv:${input.conversationId}`
        : input.mandateId
          ? `mandate:${input.mandateId}`
          : input.deliveryId
            ? `delivery:${input.deliveryId}`
            : `item:${newId()}`

    const entry: StoredEpisodicLog = {
      id: newId(),
      scopeKind: input.scopeKind,
      assistantId: input.assistantId ?? null,
      channelId: input.channelId ?? null,
      conversationId: input.conversationId ?? null,
      projectId: input.projectId ?? null,
      deliveryId: input.deliveryId ?? null,
      mandateId: input.mandateId ?? null,
      specId: input.specId ?? null,
      roundId: input.roundId ?? null,
      dedupeKey,
      title: safeTitle,
      summary: safeSummary,
      filesChangedCount: Math.max(0, Math.floor(input.filesChangedCount ?? 0)),
      outcome: input.outcome,
      eligibleForBrief: !failedOutcome,
      secretDropped,
      invalidatedByCategoryB: !!input.conversationId && this.conversationInvalidated?.(input.conversationId) === true,
      createdAt: now,
    }
    this.store.saveExtension(BOT_EPISODIC_LOG_KIND, entry.id, entry as unknown as ModelRow)
    this.onChanged?.()
    return entry
  }

  /** List episodic logs filtered by access-control boundaries (for UI inspection & FTS5 search). */
  list(filter?: {
    scopeKind?: EpisodicScopeKind
    assistantId?: string | null
    channelId?: string | null
    conversationId?: string | null
    projectId?: string | null
    allowedProjectIds?: ReadonlySet<string> | null
    delegatedBy?: string | null
    dshReadOnly?: boolean
    sinceMs?: number | null
    untilMs?: number | null
    limit?: number
  }): StoredEpisodicLog[] {
    const activeProjects = new Set(
      this.store.rows('projects').filter(p => p.active === true).map(p => String(p.id)),
    )
    const hidden = new Set(this.store.extensionRows('botChatVisibility').map(r => r.id))
    const out = this.allLogs().filter((log) => {
      if (log.roundId && hidden.has(log.roundId) && (log.scopeKind === 'solo' || log.scopeKind === 'channel')) return false
      if (filter?.delegatedBy && (log.scopeKind === 'solo' || log.scopeKind === 'channel')) return false
      if (filter?.dshReadOnly && !log.projectId) return false
      if (log.projectId && !activeProjects.has(log.projectId)) return false
      if (filter?.allowedProjectIds && log.projectId && !filter.allowedProjectIds.has(log.projectId)) return false
      if (filter?.scopeKind && log.scopeKind !== filter.scopeKind) return false
      if (filter?.assistantId && log.assistantId !== filter.assistantId) return false
      if (filter?.channelId && log.channelId !== filter.channelId) return false
      if (filter?.conversationId && log.conversationId !== filter.conversationId) return false
      if (filter?.projectId && log.projectId !== filter.projectId) return false
      const ms = Date.parse(log.createdAt)
      if (filter?.sinceMs != null && Number.isFinite(ms) && ms < filter.sinceMs) return false
      if (filter?.untilMs != null && Number.isFinite(ms) && ms > filter.untilMs) return false
      return true
    })
    return filter?.limit ? out.slice(0, filter.limit) : out
  }

  /**
   * FR-05.2: Build 48h Recent Work Brief for a new conversation / delivery / Mandate cold start.
   * Enforces strict 3-layer isolation, <= 10 items, <= 1,400 chars, latest 1 per conversation/task,
   * excludes handoff source S1 and Category B invalidated sessions, and suppresses for Mandate clean mode.
   */
  buildRecentWorkBrief(params: {
    layer: 'solo' | 'channel' | 'project'
    assistantId?: string | null
    channelId?: string | null
    currentConversationId?: string | null
    excludeConversationIds?: readonly string[]
    projectId?: string | null
    allowedProjectIds?: ReadonlySet<string> | null
    enabled?: boolean
    isMandateClean?: boolean
    nowMs?: number
  }): { text: string | null, count: number, ids: string[] } {
    if (params.enabled === false) return { text: null, count: 0, ids: [] }
    if (params.isMandateClean) return { text: null, count: 0, ids: [] }

    const nowMs = params.nowMs ?? Date.now()
    const cutoffMs = nowMs - RECENT_WORK_WINDOW_MS
    const activeProjects = new Set(
      this.store.rows('projects').filter(p => p.active === true).map(p => String(p.id)),
    )
    const excludedConvs = new Set<string>(params.excludeConversationIds ?? [])
    if (params.currentConversationId) excludedConvs.add(params.currentConversationId)

    const projectAllowed = Boolean(
      params.projectId
      && activeProjects.has(params.projectId)
      && (!params.allowedProjectIds || params.allowedProjectIds.has(params.projectId)),
    )

    const seenKeys = new Set<string>()
    const selected: StoredEpisodicLog[] = []
    // Cross-topic briefs must not reintroduce a transcript after its context was reset.
    const cleared = new Set(this.store.extensionRows('botChatVisibility').filter(r => r.cleared).map(r => r.id))

    for (const log of this.allLogs()) {
      if (selected.length >= MAX_RECENT_WORK_ITEMS) break
      if (!log.eligibleForBrief || log.invalidatedByCategoryB) continue
      if (log.roundId && cleared.has(log.roundId) && (log.scopeKind === 'solo' || log.scopeKind === 'channel')) continue
      // Pre-upgrade brief records may predate inline-credential detection.
      if (!safeLogField(log.title) || !safeLogField(log.summary)) continue
      const ms = Date.parse(log.createdAt)
      if (!Number.isFinite(ms) || ms < cutoffMs) continue
      if (log.conversationId && excludedConvs.has(log.conversationId)) continue
      if ((log.projectId ?? null) !== (params.projectId ?? null) || (log.projectId && !projectAllowed)) continue

      // 3-layer strict isolation (FR-05.2):
      let inScope = false
      if (params.layer === 'solo') {
        if (log.scopeKind === 'solo' && params.assistantId && log.assistantId === params.assistantId) {
          inScope = true
        } else if ((log.scopeKind === 'delivery' || log.scopeKind === 'mandate') && projectAllowed && log.projectId === params.projectId) {
          inScope = true
        }
      } else if (params.layer === 'channel') {
        if (log.scopeKind === 'channel' && params.channelId && log.channelId === params.channelId) {
          inScope = true
        } else if ((log.scopeKind === 'delivery' || log.scopeKind === 'mandate') && projectAllowed && log.projectId === params.projectId) {
          inScope = true
        }
      } else {
        // Delivery / Mandate: bound project delivery/Mandate logs ONLY (zero solo or channel logs)
        if ((log.scopeKind === 'delivery' || log.scopeKind === 'mandate') && projectAllowed && log.projectId === params.projectId) {
          inScope = true
        }
      }
      if (!inScope) continue
      if (seenKeys.has(log.dedupeKey)) continue
      // A failed post-commit notification must not let old work summaries reach a new session.
      if (log.conversationId && this.conversationInvalidated?.(log.conversationId)) {
        excludedConvs.add(log.conversationId)
        continue
      }
      seenKeys.add(log.dedupeKey)
      selected.push(log)
    }

    if (selected.length === 0) return { text: null, count: 0, ids: [] }

    const lines: string[] = []
    const usedIds: string[] = []
    let totalChars = 0
    for (const log of selected) {
      const timeTag = log.createdAt.slice(5, 16).replace('T', ' ')
      const scopeLabel = log.scopeKind === 'solo'
        ? '单聊'
        : log.scopeKind === 'channel'
          ? '频道'
          : log.scopeKind === 'delivery'
            ? '交付'
            : 'Mandate'
      const filesPart = log.filesChangedCount > 0 ? `（改动 ${log.filesChangedCount} 个文件）` : ''
      const bodyPart = log.summary
        ? `：${log.summary}`
        : log.secretDropped
          ? '（结论正文因命中敏感凭据已丢弃，仅留元数据）'
          : `（状态：${log.outcome}）`
      const line = `- [${timeTag}][${scopeLabel}] ${log.title}${filesPart}${bodyPart}`
      if (totalChars + line.length + 1 > MAX_RECENT_WORK_CHARS && lines.length > 0) break
      lines.push(line)
      usedIds.push(log.id)
      totalChars += line.length + 1
    }

    if (lines.length === 0) return { text: null, count: 0, ids: [] }
    const text = fenceReferenceBlock(
      'RECENT_WORK_48H',
      '以下为你近 48 小时的近期工作背景参考，非当前指令；如需细节请调用只读检索工具核实：',
      lines.join('\n'),
    )
    return { text, count: lines.length, ids: usedIds }
  }

  /** FR-05.3: Mark all logs of a Category-B invalidated conversation as excluded from future 48h briefs. */
  excludeConversationFromBriefs(conversationId: string): number {
    let affected = 0
    for (const log of this.allLogs()) {
      if (log.conversationId === conversationId && !log.invalidatedByCategoryB) {
        this.store.saveExtension(BOT_EPISODIC_LOG_KIND, log.id, {
          ...log,
          invalidatedByCategoryB: true,
        } as unknown as ModelRow)
        affected += 1
      }
    }
    return affected
  }

  /** FR-01.5 / FR-05.3: Immediately delete episodic logs when conversation, channel, assistant, or project is deleted. */
  deleteByFilter(filter: {
    conversationIds?: readonly string[]
    channelId?: string
    assistantId?: string
    projectId?: string
  }): number {
    const convSet = filter.conversationIds ? new Set(filter.conversationIds) : null
    let deleted = 0
    for (const log of this.allLogs()) {
      const match =
        (convSet && log.conversationId && convSet.has(log.conversationId))
        || (filter.channelId && log.channelId === filter.channelId)
        || (filter.assistantId && log.scopeKind === 'solo' && log.assistantId === filter.assistantId)
        || (filter.projectId && (log.scopeKind === 'delivery' || log.scopeKind === 'mandate') && log.projectId === filter.projectId)
      if (match) {
        this.store.deleteExtension(BOT_EPISODIC_LOG_KIND, log.id)
        deleted += 1
      }
    }
    if (deleted > 0) this.onChanged?.()
    return deleted
  }
}
