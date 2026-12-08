import { asDeliveryTask, DELIVERY_TASK_KIND } from './bot-delivery.js'
import { BOT_PROJECT_FACT_KIND, type StoredProjectFactDoc } from './bot-memory-facts.js'
import { historicalJob, recordedJob } from './history.js'
import type { LocalBots } from './local-bots.js'
import type { ModelRow, WorkbenchStore } from './store.js'
import { scanManagedContent } from './team/sanitize.js'

export type BotSearchRecordType = 'conversation_round' | 'delivery_summary' | 'personal_memory' | 'project_fact'

export interface BotSearchQuery {
  q: string
  projectId?: string
  assistantId?: string
  type?: BotSearchRecordType
  since?: string
  until?: string
  limit?: number
  // Access-control context (FR-06.3)
  allowedProjectIds?: ReadonlySet<string> | null
  dshReadOnly?: boolean
  delegatedBy?: string | null
}

export interface BotSearchHit {
  id: string
  type: BotSearchRecordType
  title: string
  snippet: string
  projectId: string | null
  assistantId: string | null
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
}

function makeSnippet(text: string, needle: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  const idx = clean.toLowerCase().indexOf(needle)
  if (idx < 0) return clean.slice(0, 180)
  const start = Math.max(0, idx - 50)
  const end = Math.min(clean.length, idx + needle.length + 90)
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`
}

function isSafeToIndex(text: string): boolean {
  if (!text || !text.trim()) return false
  return scanManagedContent('search-index', text).clean
}

function withinRange(iso: string, sinceMs: number | null, untilMs: number | null): boolean {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return true
  if (sinceMs !== null && ms < sinceMs) return false
  if (untilMs !== null && ms > untilMs) return false
  return true
}

/**
 * Local cross-session full-text search (FR-06.3 / AC-06).
 * Dynamically projects from authoritative SQLite records so edits, archives, deletes, Undos,
 * deleted archived assistants, and revoked project permissions take effect immediately with zero stale leakage.
 * Strictly excludes raw tool output, unsanitized verifier logs, secrets, and managed `.patch`/log artifacts.
 */
export class BotSearchService {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly bots: LocalBots,
  ) {}

  search(query: BotSearchQuery): BotSearchResponse {
    const q = query.q.trim()
    if (!q) return { query: '', total: 0, hits: [] }
    const needle = q.toLowerCase()
    const limit = Math.max(1, Math.min(query.limit ?? 50, 100))
    const sinceMs = query.since ? (Number.isFinite(Date.parse(query.since)) ? Date.parse(query.since) : null) : null
    const untilMs = query.until ? (Number.isFinite(Date.parse(query.until)) ? Date.parse(query.until) : null) : null
    const allowedProjects = query.allowedProjectIds ?? null

    const { catalog, conversations, projects } = this.bots.catalog()
    const activeProjectIds = new Set(projects.map(p => String(p.id)))
    const activeAssistantIds = new Set(catalog.assistants.map(a => String(a.id)))
    const conversationById = new Map(conversations.map(c => [String(c.id), c]))

    const projectPermitted = (projectId: string | null): boolean => {
      if (!projectId) return !query.projectId && !query.delegatedBy
      if (!activeProjectIds.has(projectId)) return false
      if (query.projectId && projectId !== query.projectId) return false
      if (allowedProjects && !allowedProjects.has(projectId)) return false
      return true
    }

    const hits: BotSearchHit[] = []

    // 1. Ordinary Bot Q&A rounds (excluded for `delegatedBy` — never exposes personal solo chats!)
    if (!query.delegatedBy && (!query.type || query.type === 'conversation_round')) {
      for (const row of this.store.extensionRows('job')) {
        const job = recordedJob(row)
        if (!historicalJob(job) || job.kind !== 'botRound') continue
        const bot = (job.bot && typeof job.bot === 'object' ? job.bot : {}) as ModelRow
        if (bot.delivery) continue
        const convId = typeof bot.conversationId === 'string' ? bot.conversationId : ''
        const conv = conversationById.get(convId)
        if (!conv) continue // Deleted conversation / deleted assistant immediately excluded!
        const assistantId = typeof bot.assistantId === 'string' ? bot.assistantId : null
        if (assistantId && !activeAssistantIds.has(assistantId)) continue
        if (query.assistantId && assistantId !== query.assistantId) continue

        const checkout = (bot.checkout && typeof bot.checkout === 'object' ? bot.checkout : null) as ModelRow | null
        const projectId = typeof checkout?.projectId === 'string' ? checkout.projectId : null
        if (!projectPermitted(projectId)) continue
        // DSH read-only only searches project-scoped summaries within whitelist
        if (query.dshReadOnly && !projectId) continue

        const updatedAt = typeof job.updatedAt === 'string' ? job.updatedAt : (typeof job.createdAt === 'string' ? job.createdAt : '')
        if (!withinRange(updatedAt, sinceMs, untilMs)) continue

        const promptText = typeof bot.prompt === 'string' ? bot.prompt : ''
        const replyText = typeof job.reply === 'string' ? job.reply : (typeof job.summary === 'string' ? job.summary : '')
        const combined = `${promptText}\n${replyText}`.trim()
        if (!combined.toLowerCase().includes(needle)) continue
        if (!isSafeToIndex(combined)) continue

        hits.push({
          id: `round:${String(job.id)}`,
          type: 'conversation_round',
          title: typeof conv.title === 'string' && conv.title ? conv.title : `Bot 对话 · ${String(bot.assistantName ?? '')}`,
          snippet: makeSnippet(combined, needle),
          projectId,
          assistantId,
          conversationId: convId,
          deliveryId: null,
          specId: null,
          roundId: String(job.id),
          updatedAt,
        })
      }
    }

    // 2. Spec Delivery summaries & acceptance receipts (never indexes raw `.patch` or unsanitized logs)
    if (!query.type || query.type === 'delivery_summary') {
      for (const row of this.store.extensionRows(DELIVERY_TASK_KIND)) {
        const task = asDeliveryTask(row)
        if (!task) continue
        const latestScope = task.scopes.at(-1)
        const projectId = latestScope?.implement.projectId ?? null
        if (!projectPermitted(projectId)) continue
        const assistantId = latestScope?.implement.assistantId ?? null
        if (query.assistantId && assistantId !== query.assistantId) continue
        if (!withinRange(task.updatedAt, sinceMs, untilMs)) continue

        const receiptReasons = Array.isArray(task.acceptances)
          ? task.acceptances.map(a => String((a as { reason?: unknown }).reason ?? '')).filter(Boolean).join('\n')
          : ''
        const draftGoal = latestScope?.draft.goal ?? ''
        const draftDeliverable = latestScope?.draft.deliverable ?? ''
        const combined = [
          draftGoal,
          draftDeliverable,
          receiptReasons,
        ].filter(Boolean).join('\n')
        if (!combined.toLowerCase().includes(needle)) continue
        if (!isSafeToIndex(combined)) continue

        hits.push({
          id: `delivery:${task.id}`,
          type: 'delivery_summary',
          title: draftGoal || `Spec 交付 · ${task.source.specId}`,
          snippet: makeSnippet(combined, needle),
          projectId,
          assistantId,
          conversationId: null,
          deliveryId: task.id,
          specId: task.source.specId,
          roundId: null,
          updatedAt: task.updatedAt,
        })
      }
    }

    // 3. Confirmed personal solo-chat memories (strictly excluded for `delegatedBy` and `dshReadOnly`)
    if (!query.delegatedBy && !query.dshReadOnly && !query.projectId && (!query.type || query.type === 'personal_memory')) {
      for (const assistant of catalog.assistants) {
        const aid = String(assistant.id)
        if (query.assistantId && aid !== query.assistantId) continue
        const rawOpts = this.store.extensionById('botAssistantOptions', aid)
        const memories = Array.isArray(rawOpts?.memories) ? (rawOpts.memories as Array<Record<string, unknown>>) : []
        const name = String(((assistant.settings as ModelRow | undefined)?.name) ?? aid)
        for (const mem of memories) {
          if (mem.state !== 'saved' || mem.archived === true) continue
          const text = typeof mem.text === 'string' ? mem.text : ''
          const topic = typeof mem.topic === 'string' ? mem.topic : '默认'
          const updatedAt = typeof mem.updatedAt === 'string' ? mem.updatedAt : ''
          if (!withinRange(updatedAt, sinceMs, untilMs)) continue
          const combined = `[${topic}] ${text}`
          if (!combined.toLowerCase().includes(needle)) continue
          if (!isSafeToIndex(combined)) continue

          hits.push({
            id: `memory:${aid}:${String(mem.id ?? '')}`,
            type: 'personal_memory',
            title: `个人记忆 · ${name}（${topic}）`,
            snippet: makeSnippet(combined, needle),
            projectId: null,
            assistantId: aid,
            conversationId: typeof mem.conversationId === 'string' ? mem.conversationId : null,
            deliveryId: null,
            specId: null,
            roundId: typeof mem.roundId === 'string' ? mem.roundId : null,
            updatedAt,
          })
        }
      }
    }

    // 4. Confirmed Project Shared Facts (permitted for allowed projects, including `delegatedBy` view intersection)
    if (!query.assistantId && (!query.type || query.type === 'project_fact')) {
      for (const row of this.store.extensionRows(BOT_PROJECT_FACT_KIND)) {
        const pid = typeof row.projectId === 'string' ? row.projectId : ''
        if (!projectPermitted(pid)) continue
        const doc = row as unknown as StoredProjectFactDoc
        for (const fact of doc.facts ?? []) {
          if (fact.state !== 'saved' || fact.archived) continue
          if (!withinRange(fact.updatedAt, sinceMs, untilMs)) continue
          const combined = `[${fact.topic}] ${fact.text}`
          if (!combined.toLowerCase().includes(needle)) continue
          if (!isSafeToIndex(combined)) continue

          hits.push({
            id: `fact:${pid}:${fact.id}`,
            type: 'project_fact',
            title: `项目共享事实 · ${pid}（${fact.topic}）`,
            snippet: makeSnippet(combined, needle),
            projectId: pid,
            assistantId: null,
            conversationId: fact.sourceConversationId,
            deliveryId: null,
            specId: null,
            roundId: null,
            updatedAt: fact.updatedAt,
          })
        }
      }
    }

    hits.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return {
      query: q,
      total: hits.length,
      hits: hits.slice(0, limit),
    }
  }
}
