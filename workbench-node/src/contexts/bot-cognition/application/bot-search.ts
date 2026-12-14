import { sha256, WorkbenchError } from '../../../protocol.js'
import { sameProject } from '../domain/memory-policy.js'
import { row, str } from './search/documents.js'
import { queryTerms, toHit, type LocalSearchIndex, type SearchEntry } from './search/local-index.js'
import { SearchSources } from './search/sources.js'
import type { BotSearchHit, BotSearchQuery, BotSearchResponse, HistoryReferenceKind } from './search/types.js'
export type { BotSearchRecordType, BotSearchHit, BotSearchQuery, BotSearchResponse, HistoryReferenceKind } from './search/types.js'

type ReferenceHit = BotSearchHit & { fingerprint: string }
type AllowedProjects = ReadonlySet<string> | null
type Scope = NonNullable<BotSearchQuery['botToolScope']>

function conversationProject(conv: Record<string, unknown>): string | null {
  return str(row(conv.checkout).projectId) ?? str(conv.projectId)
}

function referenceKind(doc: SearchEntry): HistoryReferenceKind | null {
  if (doc.decision) return 'decision'
  if (doc.type === 'conversation_round') return 'history'
  if (doc.type === 'project_fact' || doc.type === 'delivery_summary') return doc.type
  return null
}

export class BotSearchService {
  private readonly sources: SearchSources

  constructor(...args: ConstructorParameters<typeof SearchSources>) {
    this.sources = new SearchSources(...args)
  }

  invalidateCache() { this.sources.invalidate() }

  private withIndex<T>(run: (index: LocalSearchIndex) => T): T {
    try {
      return run(this.sources.sync())
    } catch (error) {
      if (error instanceof WorkbenchError) throw error
      if (!(error instanceof Error) || !['ERR_SQLITE_ERROR', 'ERR_INVALID_STATE'].includes(String((error as NodeJS.ErrnoException).code))) throw error
      // A damaged/disposed FTS projection must never cause a stale result or
      // fall back to an unfiltered scan. Retry once from the source of truth.
      this.invalidateCache()
      try { return run(this.sources.sync()) }
      catch (retryError) {
        this.invalidateCache()
        if (!(retryError instanceof Error) ||
            !['ERR_SQLITE_ERROR', 'ERR_INVALID_STATE'].includes(String((retryError as NodeJS.ErrnoException).code))) throw retryError
        return run(this.sources.sync(true))
      }
    }
  }

  private activeConversation(id: string) {
    const conv = this.sources.conversations.get(id)
    if (!conv || conv.archived || conv.archivedAt || conv.invalidatedAt || conv.invalidReason ||
        conv.unavailableProject || conv.delegationIsolated ||
        (conv.checkout && !str(row(conv.checkout).projectId)) || this.sources.invalidated.has(id)) return null
    return conv
  }

  private validScope(scope: Scope, query: BotSearchQuery): boolean {
    const pid = scope.projectId
    if (pid !== null && (!this.sources.projects.has(pid) || (query.allowedProjectIds && !query.allowedProjectIds.has(pid)))) return false
    if (scope.kind === 'project_only') return !!pid
    const ownerId = scope.kind === 'solo' ? scope.assistantId : scope.channelId
    const owner = (scope.kind === 'solo' ? this.sources.assistants : this.sources.channels).get(ownerId)
    if (!owner || owner.archived) return false
    if (query.callerConversationId) {
      const conv = this.activeConversation(query.callerConversationId)
      if (!conv || conv.ownerId !== ownerId || !sameProject(conversationProject(conv), pid)) return false
    }
    if (scope.kind === 'channel' && query.callerAssistantId) {
      const assistant = this.sources.assistants.get(query.callerAssistantId)
      const members = row(owner.settings).memberIds
      if (!assistant || assistant.archived || !Array.isArray(members) || !members.includes(query.callerAssistantId)) return false
    }
    return true
  }

  private permitted(doc: SearchEntry, query: BotSearchQuery, ignored: ReadonlySet<string>): boolean {
    const { projectId: pid, assistantId, channelId, conversationId, type } = doc
    if (query.type && query.type !== type) return false
    if (query.projectId && query.projectId !== pid) return false
    if (query.assistantId && query.assistantId !== assistantId) return false
    if (query.channelId && query.channelId !== channelId) return false
    if (query.conversationId && query.conversationId !== conversationId) return false
    if (pid && (!this.sources.projects.has(pid) || (query.allowedProjectIds && !query.allowedProjectIds.has(pid)))) return false
    const personal = type === 'personal_memory'
    const history = type === 'conversation_round' || (type === 'episodic_log' && !doc.projectLog)
    if (query.delegatedBy && (history || personal || !pid)) return false
    if (query.dshReadOnly && (personal || !pid)) return false
    if (personal && (!assistantId || this.sources.paused.has(assistantId) ||
        ignored.has(doc.memoryId!) || ignored.has(doc.id))) return false
    if (history && (!conversationId || !this.sources.conversations.has(conversationId) ||
        (assistantId && !this.sources.assistants.has(assistantId)) || (channelId && !this.sources.channels.has(channelId)))) return false

    const scope = query.botToolScope
    if (!scope) return true // The user can still inspect original invalidated history.
    if (doc.blockedForModel) return false
    if (personal) {
      if (scope.kind !== 'solo' || scope.assistantId !== assistantId) return false
      // Only explicitly assistant-wide preferences can follow a change of project.
      return sameProject(pid, scope.projectId) || (pid === null && !doc.decision && !doc.localFact)
    }
    if (!sameProject(pid, scope.projectId)) return false
    if (!history) {
      if (!pid) return false
      return !doc.repoPath || this.sources.repoAllowed(query, pid, doc.repoPath)
    }
    if (scope.kind === 'project_only' || !conversationId) return false
    if (query.restrictHistoryToConversation && conversationId !== query.callerConversationId) return false
    const conv = this.activeConversation(conversationId)
    if (!conv || !sameProject(conversationProject(conv), pid) || (doc.matterId ?? null) !== (query.matterId ?? null)) return false
    if (scope.kind === 'channel') return channelId === scope.channelId && conv.ownerId === channelId
    return !channelId && assistantId === scope.assistantId && conv.ownerId === assistantId
  }

  search(query: BotSearchQuery): BotSearchResponse {
    const q = query.q.trim()
    const terms = queryTerms(q)
    const empty = { query: q, total: 0, hits: [], hasMore: false }
    if (!terms.length) return empty
    return this.withIndex(index => {
      const scope = query.botToolScope
      if (scope && !this.validScope(scope, query)) return { ...empty, denied: true }
      if (scope && query.type === 'personal_memory' && (scope.kind !== 'solo' || query.delegatedBy ||
          this.sources.paused.has(scope.assistantId))) return { ...empty, denied: true }
      this.sources.syncRepoFacts(query)
      const limit = Number.isFinite(query.limit) ? Math.max(1, Math.min(Math.floor(query.limit!), 100)) : 50
      const offset = Number.isFinite(query.offset) ? Math.max(0, Math.floor(query.offset!)) : 0
      const since = Date.parse(query.since ?? '')
      const until = Date.parse(query.until ?? '')
      const ignored = new Set(query.ignoredMemoryIds)
      const matches = index.ranked(terms, doc => !doc.card && this.permitted(doc, query, ignored) &&
        (!doc.updatedMs || !(doc.updatedMs < since || doc.updatedMs > until)))
      const hits = matches.slice(offset, offset + limit).map(({ doc }) => toHit(doc, terms, query.botToolScope ? 280 : 200))
      return { query: q, total: matches.length, hits, hasMore: offset + hits.length < matches.length }
    })
  }

  private references(conversationId: string, q: string, kind: HistoryReferenceKind | null,
    allowedProjectIds?: AllowedProjects, ignoredMemoryIds?: readonly string[], id?: string): ReferenceHit[] {
    return this.withIndex(index => {
      const target = this.activeConversation(conversationId)
      const assistantId = str(target?.ownerId)
      if (!target || !assistantId || this.sources.channels.has(assistantId))
        throw new WorkbenchError('FORBIDDEN', '仅可在当前有效的个人单聊中引用历史。', 403)
      const scope = { kind: 'solo' as const, assistantId, projectId: conversationProject(target) }
      const query = { q, allowedProjectIds, botToolScope: scope, callerConversationId: conversationId }
      if (!this.validScope(scope, query)) throw new WorkbenchError('FORBIDDEN', '助手或工程已不可用，请重新核对范围。', 403)
      if (kind === 'project_fact' || !kind) this.sources.syncRepoFacts(query)
      const terms = queryTerms(q)
      if (q.trim() && !terms.length) return []
      const ignored = new Set(ignoredMemoryIds)
      const matches = index.ranked(terms, doc => {
        if (id && doc.id !== id) return false
        const actual = referenceKind(doc)
        if (!actual || (kind && kind !== actual && !(kind === 'project_fact' && doc.type === 'project_fact'))) return false
        if (actual === 'history' && doc.conversationId === conversationId) return false
        return this.permitted(doc, query, ignored)
      })
      return matches.slice(0, 50).map(({ doc }) => {
        const hit = toHit(doc, terms, 1200)
        // Bind both the source revision and the exact excerpt previewed by the user.
        return { ...hit, fingerprint: sha256(JSON.stringify([doc.fingerprint, hit.snippet])) }
      })
    })
  }

  historyReferences(conversationId: string, q: string, kind: HistoryReferenceKind,
    allowedProjectIds?: AllowedProjects, ignoredMemoryIds?: readonly string[]) {
    return { hits: this.references(conversationId, q, kind, allowedProjectIds, ignoredMemoryIds) }
  }

  resolveHistoryReference(conversationId: string, id: string, q: string,
    allowedProjectIds?: AllowedProjects, ignoredMemoryIds?: readonly string[]): ReferenceHit {
    const hit = id && this.references(conversationId, q, null, allowedProjectIds, ignoredMemoryIds, id)[0]
    if (!hit) throw new WorkbenchError('CONFLICT', '历史引用已失效或不可访问，请重新选择。', 409)
    return hit
  }
}
