import { getDefaultAgentRuntimeRegistry } from '../../agent-runtime/index.js'
import { fenceReferenceBlock } from '../domain/bot-memory-security.js'
import { sha256 } from '../../../protocol.js'
import { DOMAIN_EVENT_TYPES } from '../../../kernel/ports/cross-context-ports.js'
import type { JobLedgerPort } from '../../../kernel/storage/job-ledger-repository.js'
import type { UnitOfWork } from '../../../kernel/storage/unit-of-work.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import type { BotDirectoryRepository } from '../infrastructure/bot-cognition-repositories.js'

export const BOT_SESSION_KIND = 'botConversationSession'
export const BOT_CONVERSATION_KIND = 'botConversation'

export const CONTEXT_WARN_75_THRESHOLD = 0.75
export const CONTEXT_WARN_90_THRESHOLD = 0.90
export const MAX_DELTA_LINES_BEFORE_FULL_REFRESH = 30
export const DELTA_FULL_REFRESH_BYTE_RATIO = 0.6

export interface ContextUsageSnapshot {
  used: number | null // latest single model call context tokens ONLY (never cumulative across tool calls!)
  size: number | null // context window of the currently selected model
  ratio: number | null
  warningLevel: 'none' | 'warn75' | 'warn90' | 'unknown'
  model: { provider: string, id: string } | null
  reportedAt: string
}

export interface SeenBaselineItem {
  id: string
  topic: string
  text: string
  pinned: boolean
  revision?: number
  digest?: string
  recalled?: boolean
}

export function usedBaseline(current: SeenBaselineItem[], prior: SeenBaselineItem[] | undefined) {
  const seen = new Map(prior?.map(m => [m.id, m]))
  return current.filter(m => m.pinned || m.recalled || seen.has(m.id)).map(m => {
    const { id, topic, revision, digest, pinned } = m.pinned || m.recalled ? m : seen.get(m.id)!
    return { id, topic, revision, digest, pinned, text: '' }
  })
}

export interface SeenSkillItem {
  id: string
  name: string
  description: string
  fingerprint: string
}

export interface StoredConversationSession {
  [key: string]: unknown
  host: 'dsh' | 'pi' | 'mcode' | 'opencode'
  assistantId: string
  roundCount: number
  /** Static/resident baseline digest ONLY — excludes dynamic topic-recalled items & visual metadata like avatar. */
  staticBaselineDigest: string
  dshSessionId?: string | null
  piSessionFile?: string | null
  /** Tracked "last seen by model" snapshots for Category A Delta hot-sync (FR-02.3). */
  contextMode?: 'auto' | 'lean' | 'temporary'
  seenMemories?: SeenBaselineItem[]
  seenProjectFacts?: SeenBaselineItem[]
  seenRepoFactsDigest?: string | null
  seenRepoFactsSecurityState?: 'clean' | 'blocked_or_removed'
  seenSkills?: SeenSkillItem[]
  /** Skills whose full body was actually read via `read_skill` in this native session (FR-02.2). */
  readSkillIds?: string[]
  /** Set when host reports unexpected compaction so next turn forces deterministic cold rebuild (FR-02.1). */
  hostCompacted?: boolean
  /** A manually invoked skill must not be carried to the next native turn. */
  usedManualSkill?: boolean
  /** Category B terminal invalidation state — forbids native resume, handoff, FR-13 continuation & auto-continue. */
  invalidatedNeedsFresh?: boolean
  invalidatedReason?: string | null
  invalidatedAt?: string | null
  /** Latest single-call context occupancy snapshot (FR-03.1). */
  contextUsage?: ContextUsageSnapshot | null
  /** Active waitingInput round flagged invalidated by Category B. */
  waitingRoundInvalidated?: boolean
  updatedAt: string
}

export function computeContextUsageSnapshot(params: {
  used: number | null | undefined
  size: number | null | undefined
  model: { provider: string, id: string } | null
  reportedAt?: string
}): ContextUsageSnapshot {
  const used = typeof params.used === 'number' && Number.isFinite(params.used) && params.used >= 0
    ? Math.round(params.used)
    : null
  const size = typeof params.size === 'number' && Number.isFinite(params.size) && params.size > 0
    ? Math.round(params.size)
    : null
  const reportedAt = params.reportedAt ?? new Date().toISOString()
  if (used === null || size === null) {
    return { used, size, ratio: null, warningLevel: 'unknown', model: params.model, reportedAt }
  }
  const ratio = used / size
  const warningLevel: ContextUsageSnapshot['warningLevel'] =
    ratio >= CONTEXT_WARN_90_THRESHOLD
      ? 'warn90'
      : ratio >= CONTEXT_WARN_75_THRESHOLD
        ? 'warn75'
        : 'none'
  return { used, size, ratio, warningLevel, model: params.model, reportedAt }
}

/**
 * Compute static/resident baseline digest for native session continuity (FR-02.1).
 * Strictly excludes dynamic on-demand topic-recalled items and pure visual metadata (e.g. avatar).
 */
export function computeStaticBaselineDigest(params: {
  profileInstruction: string
  assistantInstruction: string
  channelInstruction: string | null
  channelPurpose?: string
  memberDuty?: string
  folderScope: { mode: string, directories: Record<string, unknown> } | null
  boundProjectId: string | null
  accessMode?: string
  homeWorkspace?: boolean
  /** FR-02.3 / AC-15: Static GUI discipline digest (level, allowlist, effectiveVisionMode; excludes recording toggle). */
  guiControlDigest?: string | null
}): string {
  return sha256(JSON.stringify({
    profileInstruction: params.profileInstruction,
    assistantInstruction: params.assistantInstruction,
    channelInstruction: params.channelInstruction,
    channelPurpose: params.channelPurpose ?? '',
    memberDuty: params.memberDuty ?? '',
    boundProjectId: params.boundProjectId,
    accessMode: params.accessMode ?? 'readOnly',
    homeWorkspace: Boolean(params.homeWorkspace),
    guiControlDigest: params.guiControlDigest ?? 'G0',
    folderScope: params.folderScope
      ? { mode: params.folderScope.mode, dirs: Object.keys(params.folderScope.directories).sort() }
      : null,
  }))
}

/**
 * Build minimal Category A Delta block comparing model's last-seen snapshot against current state (FR-02.3).
 * Falls back to full fenced resident refresh if delta exceeds 30 lines or 60% of full resident bytes.
 */
export function buildCategoryADeltaBlock(params: {
  prevMemories: readonly SeenBaselineItem[]
  nextMemories: readonly SeenBaselineItem[]
  prevProjectFacts: readonly SeenBaselineItem[]
  nextProjectFacts: readonly SeenBaselineItem[]
  prevSkills: readonly SeenSkillItem[]
  nextSkills: readonly SeenSkillItem[]
  prevRepoFactsDigest: string | null
  nextRepoFactsDigest: string | null
  nextRepoFactsFormatted: string | null
}): { text: string | null, summary: string[] } {
  const diffLines: string[] = []
  const summary: string[] = []

  const diffList = (label: string, prev: readonly SeenBaselineItem[], next: readonly SeenBaselineItem[]) => {
    const prevMap = new Map(prev.map(i => [i.id, i]))
    const nextMap = new Map(next.map(i => [i.id, i]))
    const lines: string[] = []
    for (const [id, item] of nextMap) {
      const old = prevMap.get(id)
      if (!old) {
        if (item.pinned) lines.push(`+ [${label} · ${item.topic}] ${item.text}`)
      } else if (item.recalled || (!item.pinned && !old.pinned && item.recalled === false)) {
        // The complete latest text is already in this turn's topic section.
        continue
      } else if (old.pinned !== item.pinned) {
        if (item.pinned) {
          lines.push(`+ [${label} · 升为常驻 · ${item.topic}] ${item.text}`)
        } else {
          lines.push(`- [${label} · 降为按需 · ${item.topic}] ${item.text}`)
        }
      } else if (old.digest ? old.digest !== item.digest : old.text !== item.text || old.topic !== item.topic) {
        lines.push(`~ [${label} · 修订 · ${item.topic}] ${item.text}`)
      }
    }
    if (lines.length === 0) return
    diffLines.push(label + '变更\n' + lines.join('\n'))
    summary.push(label + '增量同步 ' + lines.length + ' 项')
  }

  diffList('个人记忆', params.prevMemories, params.nextMemories)
  diffList('项目共享事实', params.prevProjectFacts, params.nextProjectFacts)

  // Skills index delta (added skills or unread disabled skills)
  const prevSkillMap = new Map(params.prevSkills.map(s => [s.id, s]))
  const nextSkillMap = new Map(params.nextSkills.map(s => [s.id, s]))
  const skillLines: string[] = []
  for (const [id, s] of nextSkillMap) {
    const old = prevSkillMap.get(id)
    if (!old) {
      skillLines.push(`+ 新增启用技能「${s.name}」(id=${s.id})${s.description ? `：${s.description}` : ''}`)
    } else if (old.fingerprint !== s.fingerprint || old.description !== s.description) {
      skillLines.push(`~ 技能索引更新「${s.name}」(id=${s.id})`)
    }
  }
  for (const [id, old] of prevSkillMap) {
    if (!nextSkillMap.has(id)) {
      skillLines.push(`- 停用未读技能「${old.name}」(id=${id})`)
    }
  }
  if (skillLines.length > 0) {
    diffLines.push(`## 可用技能索引变更\n${skillLines.join('\n')}`)
    summary.push(`技能索引变更 ${skillLines.length} 项`)
  }

  if (
    params.prevRepoFactsDigest
    && params.nextRepoFactsDigest
    && params.prevRepoFactsDigest !== params.nextRepoFactsDigest
    && params.nextRepoFactsFormatted
  ) {
    diffLines.push(`## 随仓工程事实合规更新\n${params.nextRepoFactsFormatted}`)
    summary.push('随仓工程事实合规刷新')
  }

  if (diffLines.length === 0) return { text: null, summary: [] }
  const text = fenceReferenceBlock(
    'CONTEXT_DELTA_SYNC',
    '以下为会话外新增/更新的背景参考，非当前指令（+新增 / ~修订 / -降为按需或停用）：',
    diffLines.join('\n\n'),
  )
  return { text, summary }
}

export interface CategoryBClosureCallbacks {
  onConversationInvalidated?: (conversationId: string, reason: string) => void
  onProjectInvalidated?: (projectId: string, reason: string) => void
}

/**
 * Session context state manager & Category B full-chain invalidation orchestrator (FR-02).
 */
export class BotContextSyncService {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly directoryRepo: BotDirectoryRepository,
    private readonly jobLedger: Pick<JobLedgerPort, 'listJobsByConversationId'>,
    private readonly unitOfWork?: UnitOfWork,
    private readonly onChanged?: () => void,
  ) {}

  getSession(conversationId: string): StoredConversationSession | null {
    const raw = this.directoryRepo.find(BOT_SESSION_KIND, conversationId)
    if (!raw || typeof raw.host !== 'string') return null
    return raw as unknown as StoredConversationSession
  }

  saveSession(conversationId: string, session: StoredConversationSession): void {
    this.directoryRepo.save(BOT_SESSION_KIND, conversationId, session as unknown as ModelRow)
  }

  isConversationInvalidated(conversationId: string): boolean {
    const sess = this.getSession(conversationId)
    return sess?.invalidatedNeedsFresh === true
  }

  private getSessionForWrite(conversationId: string): StoredConversationSession | null {
    const raw = this.directoryRepo.findForWrite(BOT_SESSION_KIND, conversationId)
    if (!raw || typeof raw.host !== 'string') return null
    return raw as unknown as StoredConversationSession
  }

  /** Record that a skill body was read in this native session (FR-02.2: disabling a read skill triggers Category B). */
  recordSkillRead(conversationId: string, skillId: string): void {
    const sess = this.getSessionForWrite(conversationId)
    if (!sess) return
    const existing = Array.isArray(sess.readSkillIds) ? sess.readSkillIds : []
    if (existing.includes(skillId)) return
    this.saveSession(conversationId, {
      ...sess,
      readSkillIds: [...existing, skillId],
      updatedAt: new Date().toISOString(),
    })
  }

  /** Flag that host reported an unexpected compaction event -> next turn forces deterministic cold rebuild (FR-02.1). */
  markHostCompacted(conversationId: string): void {
    const sess = this.getSessionForWrite(conversationId)
    if (!sess) return
    this.saveSession(conversationId, {
      ...sess,
      hostCompacted: true,
      updatedAt: new Date().toISOString(),
    })
  }

  /** Update latest single-call context occupancy for a conversation (FR-03.1). */
  updateContextUsage(conversationId: string, usage: ContextUsageSnapshot): void {
    const sess = this.getSessionForWrite(conversationId)
    if (!sess) return
    this.saveSession(conversationId, {
      ...sess,
      contextUsage: usage,
      updatedAt: new Date().toISOString(),
    })
  }

  /**
   * FR-02.3: Mark a single conversation `invalidatedNeedsFresh` and execute full-chain Category B closure:
   * - Clear `draft.reference` pointing to pre-invalidation rounds (blocks FR-13 continuation leakage)
   * - Invoke callbacks to cancel Queued Notes auto-continue, close Heartbeats directly to `closed`,
   *   abort/block handoff drafts, and exclude episodic logs from future 48h briefs.
   */
  invalidateConversation(conversationId: string, reason: string, inTx = false): boolean {
    const now = new Date().toISOString()
    const conv = this.directoryRepo.findForWrite(BOT_CONVERSATION_KIND, conversationId)
    if (!conv) return false
    const sess = this.getSessionForWrite(conversationId)
    if (sess?.invalidatedNeedsFresh) return false
    const nextSess: StoredConversationSession = sess
      ? {
          ...sess,
          invalidatedNeedsFresh: true,
          invalidatedReason: reason,
          invalidatedAt: now,
          waitingRoundInvalidated: true,
          seenMemories: [], seenProjectFacts: [],
          dshSessionId: null,
          piSessionFile: null,
          updatedAt: now,
        }
      : {
          host: getDefaultAgentRuntimeRegistry().resolveDefaultHost(),
          assistantId: String(conv.ownerId ?? ''),
          roundCount: 0,
          staticBaselineDigest: '',
          invalidatedNeedsFresh: true,
          invalidatedReason: reason,
          invalidatedAt: now,
          waitingRoundInvalidated: true,
          updatedAt: now,
        }

    // Clear draft.reference so pre-invalidation round excerpts & FR-13 prepared drafts cannot flow into a new turn.
    const rawDraft = conv.draft && typeof conv.draft === 'object' && !Array.isArray(conv.draft)
      ? (conv.draft as ModelRow)
      : null
    const records: Array<{ kind: string, id: string, payload: ModelRow }> = [
      { kind: BOT_SESSION_KIND, id: conversationId, payload: nextSess as unknown as ModelRow },
    ]
    const references = Array.isArray(rawDraft?.composerReferences) ? rawDraft.composerReferences : []
    const kept = references.filter(r => r.kind !== 'history' && r.kind !== 'ignore_memory')
    if (rawDraft?.reference || kept.length !== references.length || conv.handoffSummary || conv.handoffSource || conv.branchSource) {
      records.push({
        kind: BOT_CONVERSATION_KIND,
        id: conversationId,
        payload: {
          ...conv,
          handoffSummary: null, handoffSource: null, handoffSections: null, handoffRemarkLength: null, handoffPhoneRule: null,
          branchSource: null,
          draft: { ...rawDraft, composerReferences: kept, reference: null, version: Number(rawDraft?.version ?? 0) + 1 },
          version: Number(conv.version ?? 0) + 1,
        },
      })
    }
    const events = [{
      type: DOMAIN_EVENT_TYPES.BOT_CONVERSATION_INVALIDATED,
      aggregateId: conversationId,
      payload: { conversationId, reason },
    }]
    if (inTx) this.unitOfWork!.applyInTx({ records }, events)
    else if (this.unitOfWork) this.unitOfWork.commitEffects({ records }, events)
    else this.store.commitEffects({ records })
    if (!inTx) this.onChanged?.()
    return true
  }

  /**
   * FR-02.3: Category B for personal assistant changes — ONLY invalidates this assistant's SOLO chats!
   * Never kills channels or Delivery/Mandate!
   */
  invalidatePersonalSoloChats(assistantId: string, reason: string, inTx = false): string[] {
    const catalog = this.directoryRepo.find('botCatalog', 'main')
    const channelIds = new Set(
      Array.isArray(catalog?.channels)
        ? (catalog.channels as ModelRow[]).map(c => String(c.id))
        : [],
    )
    const affected: string[] = []
    for (const conv of this.directoryRepo.list(BOT_CONVERSATION_KIND)) {
      const cid = String(conv.id ?? '')
      if (!cid) continue
      const ownerId = String(conv.ownerId ?? '')
      if ((conv.contextMode === 'temporary' && reason.startsWith('personal_memory_')) || ownerId !== assistantId || channelIds.has(ownerId)) continue
      // Only invalidate conversations that have an established native session or rounds
      const sess = this.getSession(cid)
      if (!sess && !conv.handoffSummary && !conv.handoffSource && !conv.branchSource && this.jobLedger.listJobsByConversationId(cid).length === 0) continue
      this.invalidateConversation(cid, reason, inTx)
      affected.push(cid)
    }
    return affected
  }

  /** FR-02.3: Category B for channel instruction/rule reset — invalidates active conversations of that channel. */
  invalidateChannelConversations(channelId: string, reason: string): string[] {
    const affected: string[] = []
    for (const conv of this.directoryRepo.list(BOT_CONVERSATION_KIND)) {
      const cid = String(conv.id ?? '')
      if (!cid || conv.archived === true || String(conv.ownerId ?? '') !== channelId) continue
      const sess = this.getSession(cid)
      if (!sess && this.jobLedger.listJobsByConversationId(cid).length === 0) continue
      this.invalidateConversation(cid, reason)
      affected.push(cid)
    }
    return affected
  }

  /**
   * FR-02.2: Deterministic skill change classification:
   * - Disabling a skill that was ALREADY READ in a native session -> Category B for THAT session.
   * - Disabling an unread skill or adding a skill -> Category A (next turn Delta updates index).
   */
  handleSkillChanges(assistantId: string, disabledSkillIds: readonly string[], changedSkillIds: readonly string[]): string[] {
    const triggerSet = new Set([...disabledSkillIds, ...changedSkillIds])
    if (triggerSet.size === 0) return []
    const affected: string[] = []
    for (const conv of this.directoryRepo.list(BOT_CONVERSATION_KIND)) {
      const cid = String(conv.id ?? '')
      if (!cid || conv.archived === true) continue
      const sess = this.getSession(cid)
      if (!sess || sess.assistantId !== assistantId) continue
      const readIds = Array.isArray(sess.readSkillIds) ? sess.readSkillIds : []
      const hitReadSkill = readIds.find(id => triggerSet.has(id) || triggerSet.has(id.split('/').at(-1) ?? ''))
      if (hitReadSkill) {
        this.invalidateConversation(cid, `本原生会话已读取的技能（${hitReadSkill}）已停用或版本失效`)
        affected.push(cid)
      }
    }
    return affected
  }

  /**
   * FR-02.3: Category B for project-scoped changes (local project facts delete/archive/Undo/sensitive-retraction,
   * repo facts removed or secret-blocked, project archived or permission revoked).
   * Cascades to bound conversations, prepared Delivery previews (409 on send), and running Mandates (suspend).
   */
  invalidateProjectBoundContexts(projectId: string, reason: string, inTx = false, cutoff?: string): string[] {
    const affected: string[] = []
    for (const conv of this.directoryRepo.list(BOT_CONVERSATION_KIND)) {
      const cid = String(conv.id ?? '')
      // Archived conversations can be restored later and keep their native session.
      if (!cid) continue
      const checkout = conv.checkout && typeof conv.checkout === 'object' && !Array.isArray(conv.checkout)
        ? (conv.checkout as ModelRow)
        : null
      if (String(checkout?.projectId ?? '') !== projectId) continue
      if (cutoff && (!conv.createdAt || String(conv.createdAt) > cutoff)) continue
      this.invalidateConversation(cid, reason, inTx)
      affected.push(cid)
    }
    if (inTx) return affected
    if (this.unitOfWork) {
      this.unitOfWork.run((tx) => {
        tx.emit({
          type: DOMAIN_EVENT_TYPES.BOT_PROJECT_INVALIDATED,
          aggregateId: projectId,
          projectId,
          payload: { projectId, reason, cutoff },
        })
        return { changed: false, result: { ok: true } }
      })
    }
    this.onChanged?.()
    return affected
  }
}
