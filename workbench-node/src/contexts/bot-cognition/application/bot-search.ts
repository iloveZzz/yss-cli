import { DatabaseSync } from 'node:sqlite'
import { asDeliveryTask } from '../../delivery-autonomy/index.js'
import { BOT_EPISODIC_LOG_KIND, type StoredEpisodicLog } from '../infrastructure/bot-episodic-log.js'
import { BOT_PROJECT_FACT_KIND, type StoredProjectFactDoc } from '../infrastructure/bot-memory-facts.js'
import { scanStructuredSecrets } from '../domain/bot-memory-security.js'
import { loadRepoProjectFacts } from './bot-repo-facts.js'
import { historicalJob, recordedJob } from '../../../kernel/storage/history.js'
import type { JobLedgerPort } from '../../../kernel/storage/job-ledger-repository.js'
import type { LocalBots } from './local-bots.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import { getRoot } from '../../spec-governance/index.js'
import type { BotDirectoryRepository, BotMemoryRepository } from '../infrastructure/bot-cognition-repositories.js'

export type BotSearchRecordType =
  | 'conversation_round'
  | 'episodic_log'
  | 'delivery_summary'
  | 'personal_memory'
  | 'project_fact'

export interface BotSearchQuery {
  q: string
  projectId?: string
  assistantId?: string
  channelId?: string
  conversationId?: string
  type?: BotSearchRecordType
  since?: string
  until?: string
  limit?: number
  offset?: number
  // Access-control & Bot-tool isolation context (FR-04 & FR-06.3)
  allowedProjectIds?: ReadonlySet<string> | null
  dshReadOnly?: boolean
  delegatedBy?: string | null
  /** Server-locked Bot tool scope: restricts record visibility strictly by caller identity. */
  botToolScope?:
    | { kind: 'solo', assistantId: string, projectId: string | null }
    | { kind: 'channel', channelId: string, projectId: string | null }
    | { kind: 'project_only', projectId: string }
    | null
}

export interface BotSearchHit {
  id: string
  type: BotSearchRecordType
  title: string
  snippet: string
  projectId: string | null
  assistantId: string | null
  channelId: string | null
  conversationId: string | null
  deliveryId: string | null
  specId: string | null
  roundId: string | null
  updatedAt: string
}

export interface BotSearchResponse {
  query: string
  total: number
  hits: BotSearchHit[]
  hasMore?: boolean
}

interface IndexedDoc {
  id: string
  type: BotSearchRecordType
  title: string
  body: string
  bodyLower: string
  projectId: string | null
  assistantId: string | null
  channelId: string | null
  conversationId: string | null
  deliveryId: string | null
  specId: string | null
  roundId: string | null
  isChannelRound: boolean
  isRepoFact: boolean
  updatedAt: string
  updatedMs: number
}

function splitQueryTerms(q: string): string[] {
  return q
    .trim()
    .toLowerCase()
    .split(/[\s\u3000,，、;；]+/)
    .map(t => t.trim())
    .filter(Boolean)
}

function makeSnippet(text: string, terms: readonly string[], maxLen = 220): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  const lower = clean.toLowerCase()
  let idx = -1
  let matchedLen = 0
  for (const term of terms) {
    const pos = lower.indexOf(term)
    if (pos >= 0) {
      idx = pos
      matchedLen = term.length
      break
    }
  }
  if (idx < 0) return clean.slice(0, maxLen)
  const before = Math.min(50, Math.floor((maxLen - matchedLen) / 3))
  const start = Math.max(0, idx - before)
  const end = Math.min(clean.length, start + maxLen)
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`
}

function isSafeToIndex(text: string): boolean {
  if (!text || !text.trim()) return false
  return scanStructuredSecrets('search-index', text).clean
}

function escapeFtsPhrase(term: string): string {
  return `"${term.replace(/"/g, '""')}"`
}

function extractReplyFromJobEvents(store: WorkbenchStore, jobId: string): string {
  let cursor = 0
  let latest = ''
  let streamingId: unknown
  let streaming = ''
  for (;;) {
    const page = store.jobEvents(jobId, cursor)
    for (const evt of page.items) {
      const p = (evt.payload && typeof evt.payload === 'object' ? evt.payload : {}) as ModelRow
      if (evt.kind === 'item/agentMessage/delta') {
        if (typeof p.delta !== 'string') continue
        if (streamingId !== p.itemId) streaming = ''
        streamingId = p.itemId
        streaming = (streaming + p.delta).slice(0, 8000)
      } else if (evt.kind === 'item/completed') {
        const item = p.item && typeof p.item === 'object' ? (p.item as ModelRow) : null
        if (item?.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
          latest = item.text.trim().slice(0, 8000)
          streaming = ''
        }
      }
    }
    if (!page.hasMore || page.items.length === 0) break
    cursor = page.nextAfter
  }
  return streaming.trim() || latest
}

/**
 * Local high-quality Chinese/multi-term full-text search service (GAP-08 & FR-04.1).
 * Uses an isolated in-memory SQLite FTS5 (`tokenize='trigram'`) index synchronized against
 * `store.revision()` so:
 * 1) `workbench.sqlite3` stays 100% untouched (strictly honors `store.ts verifyDatabase`!)
 * 2) Chinese continuous substrings, English tokens, and multi-term intersections respond in sub-millisecond time
 * 3) Bot reply text, Spec acceptance receipts (`task.receipts`), episodic logs, confirmed memories,
 *    local project facts, and clean Git repo facts are all indexed
 * 4) Edits, archives, deletes, Undos, and permission revocations take effect IMMEDIATELY with zero stale residue
 */
export class BotSearchService {
  private ftsDb: DatabaseSync | null = null
  private builtRevision = -1
  private builtRepoDigest = ''
  private docsById = new Map<string, IndexedDoc>()
  private allDocs: IndexedDoc[] = []

  constructor(
    private readonly store: WorkbenchStore,
    private readonly bots: LocalBots,
    private readonly directoryRepo: BotDirectoryRepository,
    private readonly memoryRepo: BotMemoryRepository,
    private readonly jobLedger: Pick<JobLedgerPort, 'listJobs'>,
    private readonly listDeliveryRows: () => ModelRow[],
  ) {}

  invalidateCache(): void {
    this.builtRevision = -1
    this.builtRepoDigest = ''
  }

  private ensureIndex(): void {
    const rev = this.store.revision()
    const { catalog, conversations, projects } = this.bots.catalog()

    // Check repo facts digest across active projects so Git repo fact edits reflect immediately too.
    const repoBundles = new Map<string, ReturnType<typeof loadRepoProjectFacts>>()
    const repoDigestParts: string[] = []
    for (const proj of projects) {
      const pid = String(proj.id)
      try {
        const root = getRoot(proj)
        const bundle = loadRepoProjectFacts(root)
        repoBundles.set(pid, bundle)
        repoDigestParts.push(`${pid}:${bundle.digest}`)
      } catch {
        // Skip inaccessible project root
      }
    }
    const repoDigest = repoDigestParts.sort().join('|')
    if (this.ftsDb && this.builtRevision === rev && this.builtRepoDigest === repoDigest) {
      return
    }

    if (this.ftsDb) {
      try { this.ftsDb.close() } catch {}
    }
    const db = new DatabaseSync(':memory:')
    db.exec(`CREATE VIRTUAL TABLE bot_search_fts USING fts5(doc_id UNINDEXED, title, body, tokenize='trigram');`)

    const docsById = new Map<string, IndexedDoc>()
    const allDocs: IndexedDoc[] = []
    const insertStmt = db.prepare('INSERT INTO bot_search_fts (doc_id, title, body) VALUES (?, ?, ?)')

    const addDoc = (doc: Omit<IndexedDoc, 'bodyLower' | 'updatedMs'>) => {
      const combinedForSafety = `${doc.title}\n${doc.body}`
      if (!isSafeToIndex(combinedForSafety)) return
      const full: IndexedDoc = {
        ...doc,
        bodyLower: `${doc.title}\n${doc.body}`.toLowerCase(),
        updatedMs: Number.isFinite(Date.parse(doc.updatedAt)) ? Date.parse(doc.updatedAt) : 0,
      }
      docsById.set(full.id, full)
      allDocs.push(full)
      insertStmt.run(full.id, full.title, full.body)
    }

    const activeProjectIds = new Set(projects.map(p => String(p.id)))
    const projectNameById = new Map(projects.map(p => [String(p.id), typeof p.name === 'string' && p.name.trim() ? p.name.trim() : String(p.id)]))
    const activeAssistantIds = new Set(catalog.assistants.filter(a => a.archived !== true).map(a => String(a.id)))
    const allAssistantIds = new Set(catalog.assistants.map(a => String(a.id)))
    const channelIds = new Set(catalog.channels.map(c => String(c.id)))
    const conversationById = new Map(conversations.map(c => [String(c.id), c]))

    // 1. Ordinary Bot Q&A rounds (GAP-08: includes BOTH user prompt AND Bot reply text!)
    for (const row of this.jobLedger.listJobs()) {
      const job = recordedJob(row)
      if (!historicalJob(job) || job.kind !== 'botRound') continue
      const bot = (job.bot && typeof job.bot === 'object' ? job.bot : {}) as ModelRow
      if (bot.delivery) continue
      const convId = typeof bot.conversationId === 'string' ? bot.conversationId : ''
      const conv = conversationById.get(convId)
      if (!conv) continue // Deleted conversation/assistant immediately excluded
      const ownerId = String(conv.ownerId ?? '')
      const isChannelRound = channelIds.has(ownerId)
      const assistantId = typeof bot.assistantId === 'string' ? bot.assistantId : (isChannelRound ? null : ownerId)
      if (assistantId && !allAssistantIds.has(assistantId)) continue

      const checkout = (bot.checkout && typeof bot.checkout === 'object' ? bot.checkout : null) as ModelRow | null
      const projectId = typeof checkout?.projectId === 'string' ? checkout.projectId : null
      if (projectId && !activeProjectIds.has(projectId)) continue

      const promptText = typeof bot.prompt === 'string' ? bot.prompt : ''
      const replyText =
        typeof job.replyExcerpt === 'string' && job.replyExcerpt.trim()
          ? job.replyExcerpt.trim()
          : typeof job.reply === 'string' && job.reply.trim()
            ? job.reply.trim()
            : extractReplyFromJobEvents(this.store, String(job.id))
      const body = [promptText, replyText].filter(Boolean).join('\n')
      if (!body.trim()) continue

      const updatedAt = typeof job.updatedAt === 'string' ? job.updatedAt : (typeof job.createdAt === 'string' ? job.createdAt : '')
      addDoc({
        id: `round:${String(job.id)}`,
        type: 'conversation_round',
        title: typeof conv.title === 'string' && conv.title ? conv.title : `Bot 对话 · ${String(bot.assistantName ?? '')}`,
        body,
        projectId,
        assistantId,
        channelId: isChannelRound ? ownerId : null,
        conversationId: convId,
        deliveryId: null,
        specId: null,
        roundId: String(job.id),
        isChannelRound,
        isRepoFact: false,
        updatedAt,
      })
    }

    // 2. Deterministic Episodic Work Logs (FR-05 / FR-04.1)
    for (const row of this.memoryRepo.list(BOT_EPISODIC_LOG_KIND)) {
      const log = row as unknown as StoredEpisodicLog
      if (!log || typeof log.id !== 'string' || log.secretDropped) continue
      if (log.projectId && !activeProjectIds.has(log.projectId)) continue
      if (log.conversationId && !conversationById.has(log.conversationId)) continue
      const body = [log.title, log.summary].filter(Boolean).join('\n')
      if (!body.trim()) continue
      addDoc({
        id: `episodic:${log.id}`,
        type: 'episodic_log',
        title: `情景日志 · ${log.title}`,
        body,
        projectId: log.projectId,
        assistantId: log.assistantId,
        channelId: log.channelId,
        conversationId: log.conversationId,
        deliveryId: log.deliveryId,
        specId: log.specId,
        roundId: log.roundId,
        isChannelRound: log.scopeKind === 'channel',
        isRepoFact: false,
        updatedAt: log.createdAt,
      })
    }

    // 3. Spec Delivery summaries & acceptance receipts (GAP-08: reads `task.receipts` + `task.reviews`!)
    for (const row of this.listDeliveryRows()) {
      const task = asDeliveryTask(row)
      if (!task) continue
      const latestScope = task.scopes.at(-1)
      const projectId = latestScope?.implement.projectId ?? null
      if (projectId && !activeProjectIds.has(projectId)) continue
      const assistantId = latestScope?.implement.assistantId ?? null
      const receiptReasons = Array.isArray(task.receipts)
        ? task.receipts.map(r => `[验收:${r.passed ? '通过' : '退回'}] ${r.reason}`).filter(Boolean).join('\n')
        : ''
      const reviewConclusions = Array.isArray(task.reviews)
        ? task.reviews.map(r => `[只读核对:${r.clear ? '清晰' : '有疑问'}] ${r.basis}`).filter(Boolean).join('\n')
        : ''
      const draftGoal = latestScope?.draft.goal ?? ''
      const draftDeliverable = latestScope?.draft.deliverable ?? ''
      const body = [draftGoal, draftDeliverable, receiptReasons, reviewConclusions].filter(Boolean).join('\n')
      if (!body.trim()) continue

      addDoc({
        id: `delivery:${task.id}`,
        type: 'delivery_summary',
        title: draftGoal || `Spec 交付 · ${task.source.specId}`,
        body,
        projectId,
        assistantId,
        channelId: null,
        conversationId: null,
        deliveryId: task.id,
        specId: task.source.specId,
        roundId: null,
        isChannelRound: false,
        isRepoFact: false,
        updatedAt: task.updatedAt,
      })
    }

    // 4. Confirmed active personal solo-chat memories
    for (const assistant of catalog.assistants) {
      const aid = String(assistant.id)
      if (!activeAssistantIds.has(aid) && assistant.archived === true) continue
      const rawOpts = this.directoryRepo.find('botAssistantOptions', aid)
      const memories = Array.isArray(rawOpts?.memories) ? (rawOpts.memories as Array<Record<string, unknown>>) : []
      const name = String(((assistant.settings as ModelRow | undefined)?.name) ?? aid)
      for (const mem of memories) {
        if (mem.state !== 'saved' || mem.archived === true) continue
        const text = typeof mem.text === 'string' ? mem.text : ''
        const topic = typeof mem.topic === 'string' ? mem.topic : '默认'
        const updatedAt = typeof mem.updatedAt === 'string' ? mem.updatedAt : ''
        if (!text.trim()) continue
        addDoc({
          id: `memory:${aid}:${String(mem.id ?? '')}`,
          type: 'personal_memory',
          title: `个人记忆 · ${name}（${topic}）`,
          body: `[${topic}] ${text}`,
          projectId: null,
          assistantId: aid,
          channelId: null,
          conversationId: typeof mem.conversationId === 'string' ? mem.conversationId : null,
          deliveryId: null,
          specId: null,
          roundId: typeof mem.roundId === 'string' ? mem.roundId : null,
          isChannelRound: false,
          isRepoFact: false,
          updatedAt,
        })
      }
    }

    // 5. Confirmed active local Project Shared Facts
    for (const row of this.memoryRepo.list(BOT_PROJECT_FACT_KIND)) {
      const pid = typeof row.projectId === 'string' ? row.projectId : ''
      if (!pid || !activeProjectIds.has(pid)) continue
      const doc = row as unknown as StoredProjectFactDoc
      for (const fact of doc.facts ?? []) {
        if (fact.state !== 'saved' || fact.archived) continue
        addDoc({
          id: `fact:${pid}:${fact.id}`,
          type: 'project_fact',
          title: `项目共享事实 · ${projectNameById.get(pid) ?? pid}（${fact.topic}）`,
          body: `[${fact.topic}] ${fact.text}`,
          projectId: pid,
          assistantId: null,
          channelId: null,
          conversationId: fact.sourceConversationId,
          deliveryId: null,
          specId: null,
          roundId: null,
          isChannelRound: false,
          isRepoFact: false,
          updatedAt: fact.updatedAt,
        })
      }
    }

    // 6. Clean Git Repo Project Facts (`CONTEXT.md` & `docs/project-facts.md` passing full-file secret scan)
    for (const [pid, bundle] of repoBundles) {
      for (const file of bundle.files) {
        if ((file.status !== 'loaded' && file.status !== 'truncated_budget') || !file.fullSafeText.trim()) continue
        addDoc({
          id: `repofact:${pid}:${file.path}`,
          type: 'project_fact',
          title: `随仓工程事实 · ${projectNameById.get(pid) ?? pid}（${file.path}）`,
          body: file.fullSafeText,
          projectId: pid,
          assistantId: null,
          channelId: null,
          conversationId: null,
          deliveryId: null,
          specId: null,
          roundId: null,
          isChannelRound: false,
          isRepoFact: true,
          updatedAt: new Date().toISOString(),
        })
      }
    }

    allDocs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    this.ftsDb = db
    this.builtRevision = rev
    this.builtRepoDigest = repoDigest
    this.docsById = docsById
    this.allDocs = allDocs
  }

  search(query: BotSearchQuery): BotSearchResponse {
    const q = query.q.trim()
    if (!q) return { query: '', total: 0, hits: [], hasMore: false }
    const terms = splitQueryTerms(q)
    if (terms.length === 0) return { query: q, total: 0, hits: [], hasMore: false }

    this.ensureIndex()
    const limit = Math.max(1, Math.min(query.limit ?? 50, 100))
    const offset = Math.max(0, Math.floor(query.offset ?? 0))
    const sinceMs = query.since ? (Number.isFinite(Date.parse(query.since)) ? Date.parse(query.since) : null) : null
    const untilMs = query.until ? (Number.isFinite(Date.parse(query.until)) ? Date.parse(query.until) : null) : null
    const allowedProjects = query.allowedProjectIds ?? null

    // Use FTS5 trigram index to narrow candidates for all terms with >= 3 characters
    const ftsTerms = terms.filter(t => [...t].length >= 3)
    let candidates: IndexedDoc[]
    if (ftsTerms.length > 0 && this.ftsDb) {
      const ftsExpr = ftsTerms.map(escapeFtsPhrase).join(' AND ')
      try {
        const rows = this.ftsDb.prepare('SELECT doc_id FROM bot_search_fts WHERE bot_search_fts MATCH ? LIMIT 2000').all(ftsExpr)
        candidates = rows
          .map(r => this.docsById.get(String(r.doc_id)))
          .filter((d): d is IndexedDoc => d !== undefined)
      } catch {
        candidates = this.allDocs
      }
    } else {
      candidates = this.allDocs
    }

    // Exact multi-term intersection verification (handles 1-2 char CJK terms seamlessly alongside FTS5!)
    const matchesAllTerms = (doc: IndexedDoc): boolean => {
      for (const term of terms) {
        if (!doc.bodyLower.includes(term)) return false
      }
      return true
    }

    const projectPermitted = (projectId: string | null): boolean => {
      if (!projectId) return !query.projectId && !query.delegatedBy
      if (query.projectId && projectId !== query.projectId) return false
      if (allowedProjects && !allowedProjects.has(projectId)) return false
      return true
    }

    const passesBotToolScope = (doc: IndexedDoc): boolean => {
      const scope = query.botToolScope
      if (!scope) return true
      if (scope.kind === 'solo') {
        // Solo chat: ONLY this assistant's personal memory, solo rounds & solo episodic logs
        // + bound project's facts, project episodic logs, and delivery summaries.
        // NEVER other assistants' solo chats, NEVER any channel, NEVER unrelated projects!
        if (doc.type === 'personal_memory') return doc.assistantId === scope.assistantId
        if (doc.type === 'conversation_round') {
          return !doc.isChannelRound && doc.assistantId === scope.assistantId
            && (!doc.projectId || doc.projectId === scope.projectId)
        }
        if (doc.type === 'episodic_log') {
          if (doc.channelId) return false
          if (doc.assistantId === scope.assistantId && !doc.deliveryId) return true
          return Boolean(scope.projectId && doc.projectId === scope.projectId && !doc.assistantId)
        }
        if (doc.type === 'project_fact' || doc.type === 'delivery_summary') {
          return Boolean(scope.projectId && doc.projectId === scope.projectId)
        }
        return false
      }
      if (scope.kind === 'channel') {
        // Channel: ONLY this channel's history & episodic logs + bound project's facts/logs/deliveries.
        // NEVER any personal memory, NEVER any solo chat, NEVER other channels!
        if (doc.type === 'personal_memory') return false
        if (doc.type === 'conversation_round') return doc.isChannelRound && doc.channelId === scope.channelId
        if (doc.type === 'episodic_log') {
          if (doc.channelId === scope.channelId) return true
          return Boolean(scope.projectId && doc.projectId === scope.projectId && !doc.assistantId && !doc.channelId)
        }
        if (doc.type === 'project_fact' || doc.type === 'delivery_summary') {
          return Boolean(scope.projectId && doc.projectId === scope.projectId)
        }
        return false
      }
      // project_only (Spec Delivery / Mandate / auto_review locked to review project):
      // ONLY bound project's facts, project episodic logs, and delivery summaries.
      if (doc.type === 'personal_memory' || doc.type === 'conversation_round') return false
      if (doc.type === 'episodic_log') {
        return !doc.assistantId && !doc.channelId && doc.projectId === scope.projectId
      }
      return doc.projectId === scope.projectId
    }

    const filtered: BotSearchHit[] = []
    for (const doc of candidates) {
      if (query.type && doc.type !== query.type) continue
      if (query.delegatedBy && (doc.type === 'conversation_round' || doc.type === 'personal_memory' || (doc.type === 'episodic_log' && (doc.assistantId || doc.channelId)))) {
        continue
      }
      if (query.dshReadOnly) {
        if (doc.type === 'personal_memory') continue
        if (!doc.projectId) continue
      }
      if (!passesBotToolScope(doc)) continue
      if (query.assistantId && doc.assistantId !== query.assistantId) continue
      if (query.channelId && doc.channelId !== query.channelId) continue
      if (query.conversationId && doc.conversationId !== query.conversationId) continue
      if (!projectPermitted(doc.projectId)) continue
      if (sinceMs !== null && doc.updatedMs > 0 && doc.updatedMs < sinceMs) continue
      if (untilMs !== null && doc.updatedMs > 0 && doc.updatedMs > untilMs) continue
      if (!matchesAllTerms(doc)) continue

      filtered.push({
        id: doc.id,
        type: doc.type,
        title: doc.title,
        snippet: makeSnippet(doc.body, terms, query.botToolScope ? 280 : 200),
        projectId: doc.projectId,
        assistantId: doc.assistantId,
        channelId: doc.channelId,
        conversationId: doc.conversationId,
        deliveryId: doc.deliveryId,
        specId: doc.specId,
        roundId: doc.roundId,
        updatedAt: doc.updatedAt,
      })
    }

    filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const page = filtered.slice(offset, offset + limit)
    return {
      query: q,
      total: filtered.length,
      hits: page,
      hasMore: offset + page.length < filtered.length,
    }
  }
}
