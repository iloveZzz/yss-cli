import { sha256, WorkbenchError } from '../../../protocol.js'
import { assertNoMemorySecrets } from '../domain/bot-memory-security.js'
import { experienceScope } from '../domain/experience.js'
import { Governance, health } from './search/governance.js'
import { ClaudeMem, type SearchAuthority } from './search/claude-mem.js'
import { rankEvidence } from './search/relevance.js'
import type { MemoryTrace, MemoryCandidate } from './search/types.js'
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
  private metrics?: Governance
  private memory?: ClaudeMem
  private readonly workspace: string

  constructor(...args: ConstructorParameters<typeof SearchSources>) {
    this.workspace = args[0].databaseId
    this.sources = new SearchSources(...args)
    args[0].onPostCommit?.(({mutations}) => {
      if (this.memory && mutations.some(m => ['botProjectFact','botAssistantOptions','botCatalog','project'].includes(m.kind)))
        this.memory.changed()
    })
  }

  attachDesktop(directory:string, runtime:string | undefined, authority: SearchAuthority) {
    this.memory = new ClaudeMem(directory, runtime, authority, pid => this.withIndex(index => {
      if (!this.sources.projects.has(pid)) throw new WorkbenchError('FORBIDDEN','工程已不可用。',403)
      return index.approvedMemory(pid).filter(doc => {
        if (doc.assistantId && (this.sources.paused.has(doc.assistantId) ||
          !this.sources.assistants.has(doc.assistantId) || this.sources.assistants.get(doc.assistantId)?.archived)) return false
        try {
          for (const field of [doc.body,...(doc.terms ?? [])]) assertNoMemorySecrets('memory-projection',field)
          return true
        } catch { return false }
      })
    }))
    this.metrics = new Governance(directory)
    return () => { this.metrics?.close(); return this.memory!.shutdown() }
  }

  async setMemoryRuntime(root?: string) {
    await this.memory?.setRuntime(root)
  }

  memoryStatus(pid:string, action?:string, revision?:string) {
    return this.memory?.status(pid,action,revision) ?? {phase:'unsupported'}
  }

  projectIds() { return this.withIndex(() => [...this.sources.projects.keys()]) }

  // Bind receipts to the actual allowed projection, including time-based expiry.
  // Index readiness is deliberately not part of an original-search receipt.
  searchVersion(identity: string, projects: ReadonlySet<string>, pid: string | undefined,
    assistant: string | undefined, enhanced: boolean) {
    return this.withIndex(index => {
      const rows = index.memoryRows().filter(row =>
        (row.projectId ? projects.has(row.projectId) : !pid) &&
        (!assistant || !row.assistantId || row.assistantId === assistant) &&
        (!row.assistantId || !this.sources.paused.has(row.assistantId) &&
          !!this.sources.assistants.has(row.assistantId) && !this.sources.assistants.get(row.assistantId)?.archived))
      return sha256(JSON.stringify([this.workspace,identity,[...projects].sort(),pid,assistant,
        enhanced && pid ? this.memory?.generation(pid) : null, rows.map(r => r.fingerprint).sort()]))
    })
  }

  evolution(id:string, version:string, projectId:string, assistantId?:string) {
    return this.withIndex(index => {
      const doc = index.get(id)
      if (!doc?.memoryBaseline || doc.fingerprint !== version || doc.projectId !== projectId ||
          !this.sources.projects.has(projectId) || doc.assistantId &&
            (doc.assistantId !== assistantId || this.sources.paused.has(doc.assistantId)))
        throw new WorkbenchError('FORBIDDEN','当前资料已不可核验。',403)
      return {evolution:doc.evolution ?? []}
    })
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
    if (query.experienceOnly && !doc.experience) return false
    if (doc.experience && query.botToolScope && (!query.desktopSearch || query.botToolScope.kind === 'project_only' ||
        experienceScope(doc.experience,query.conditionAnswer
          ? query.originalPrompt+'，当前'+query.conditionAnswer : query.originalPrompt ?? '')!=='applicable' && !query.allowClarification)) return false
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

  private async metricsKey(pid:string, assistant?:string) {
    if (!this.memory || !this.metrics) throw new WorkbenchError('FORBIDDEN','仅本机桌面可查看记忆治理。',403)
    const owner = await this.memory.owner(pid)
    return this.withIndex(()=>{
      if (!this.sources.projects.has(pid) || assistant && (!this.sources.assistants.has(assistant) ||
          this.sources.assistants.get(assistant)?.archived || this.sources.paused.has(assistant)))
        throw new WorkbenchError('FORBIDDEN','当前范围不可用。',403)
      return sha256(JSON.stringify([this.workspace,owner,pid,assistant || null]))
    })
  }

  async governance(pid:string, assistant?:string) {
    const key = await this.metricsKey(pid,assistant)
    return {health:health(this.sources.governanceRows(pid,assistant),!!assistant),...this.metrics!.report(key)}
  }

  async feedback(pid:string, assistant:string|undefined, receipt:string, helpful:boolean) {
    const key = await this.metricsKey(pid,assistant)
    return this.metrics!.vote(key,receipt,helpful)
  }

  async completeMemoryAnswer(round:string, reply:string, pid:string, assistant?:string) {
    try {
      if (!this.metrics?.hasRound(round)) return
      const key = await this.metricsKey(pid,assistant)
      this.withIndex(index=>this.metrics!.complete(round,reply,(source,k)=>k===key &&
        index.approvedMemory(pid).some(item=>item.fingerprint===source && (!item.assistantId || item.assistantId===assistant))))
    } catch { /* Optional counters must never disturb a finished reply. */ }
  }

  async searchWithMemory(query: BotSearchQuery): Promise<BotSearchResponse> {
    const scope = query.botToolScope
    const pid = scope ? scope.projectId : query.projectId
    if (!pid || !this.metrics || !query.desktopSearch || query.matterId || query.delegatedBy || query.dshReadOnly ||
        scope?.kind==='project_only' || query.allowedProjectIds && !query.allowedProjectIds.has(pid)) return this.retrieve(query)
    const assistant = scope ? scope.kind==='solo' ? scope.assistantId : undefined : query.assistantId
    // Keep all-assistant private-only searches out of the project bucket.
    if (!assistant && query.type==='personal_memory') return this.retrieve(query)
    let key:string
    try { key = await this.metricsKey(pid,assistant) }
    catch {
      // A failed authority check must not be downgraded to a literal read.
      return {query:query.q.trim(),hits:[],total:0,denied:true}
    }
    if (scope && query.conditionOwner && query.conditionOwner!==key)
      return {query:query.q,hits:[],total:0,denied:true}
    const result = await this.retrieve(query)
    if(scope && result.clarification) result.conditionOwner=key
    if(scope && query.conditionAnswer) {
      try {
        if(await this.metricsKey(pid,assistant)!==key) return {query:query.q,hits:[],total:0,denied:true}
      } catch { return {query:query.q,hits:[],total:0,denied:true} }
    }
    if (query.signal?.aborted || (scope && query.allowedProjectIds && !query.allowedProjectIds.has(pid))) return {query:query.q,hits:[],total:0,denied:true}
    if (!result.denied && !result.clarification) this.metrics.record(key,query,result)
    return result
  }

  private async retrieve(query: BotSearchQuery): Promise<BotSearchResponse> {
    if (!this.memory || !query.desktopSearch || query.matterId || query.delegatedBy || query.dshReadOnly ||
      query.botToolScope?.kind === 'project_only') return this.search(query)
    const q = query.q.trim()
    try { assertNoMemorySecrets('search-query', q) } catch {
      throw new WorkbenchError('FORBIDDEN','检索词包含敏感内容，已阻止检索。',403)
    }
    const scope = query.botToolScope
    const pid = scope ? scope.projectId : query.projectId
    const assistant = scope ? scope.kind === 'solo' ? scope.assistantId : undefined : query.assistantId
    const privateAllowed = () => !!assistant && !!this.sources.assistants.get(assistant) &&
      !this.sources.assistants.get(assistant)?.archived && !this.sources.paused.has(assistant)
    const originalOnly = (state:MemoryTrace['state']) => this.search(query, {state})
    if (!pid || (query.allowedProjectIds && !query.allowedProjectIds.has(pid))) return originalOnly('excluded')
    if (!this.memory.active(pid)) return originalOnly('off')
    const valid = () => (!scope || this.validScope(scope,query)) && this.sources.projects.has(pid)
    if (!this.withIndex(valid)) return {query:q,hits:[],total:0,denied:true}
    if (query.type === 'personal_memory' && assistant && !privateAllowed()) return {query:q,hits:[],total:0,denied:true}
    if (query.type && query.type !== 'project_fact' && !(query.type === 'personal_memory' && privateAllowed()))
      return originalOnly('excluded')
    const normalize = (value:string) => value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'')
    if (!queryTerms(q).length || [...q].length > 64 || /[\p{Cc}\p{Cf}{}]/u.test(q) ||
        (query.originalPrompt && normalize(q) === normalize(query.originalPrompt))) return originalOnly('unsafe')
    const ignored = new Set(query.ignoredMemoryIds)
    const since = Date.parse(query.since ?? '')
    const until = Date.parse(query.until ?? '')
    const eligible = (doc:SearchEntry) => valid() && doc.projectId === pid &&
      (doc.type === 'project_fact' || privateAllowed() && doc.assistantId === assistant) &&
      (!doc.updatedMs || !(doc.updatedMs < since || doc.updatedMs > until)) &&
      this.permitted(doc, doc.type === 'project_fact' ? {...query, assistantId:undefined} : query, ignored)
    let result
    try { result = await this.memory.search(pid,q,eligible) }
    catch { return {query:q,hits:[],total:0,denied:true} }
    if (!result) return originalOnly('unavailable')
    if (result.discarded || !result.current()) return originalOnly('discarded')
    return this.search(query, {state:'used', matches:result.matches, eligible, pid})
  }

  search(query: BotSearchQuery, enhancement?: {
    state:MemoryTrace['state'], matches?: Map<string,MemoryCandidate>, eligible?:(entry:SearchEntry)=>boolean, pid?:string,
  }): BotSearchResponse {
    const q = query.q.trim()
    const terms = queryTerms(q)
    const empty = { query: q, total: 0, primaryTotal:0, relatedTotal:0, hits: [], hasMore: false }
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
      const {primary,related} = rankEvidence(q,matches,enhancement?.matches,
        enhancement?.pid ? index.approvedMemory(enhancement.pid) : [],enhancement?.eligible,scope ? query.originalPrompt : undefined,query.conditionAnswer)
      let needsEnvironment=false
      if(scope && query.allowClarification) {
        for(const rows of [primary,related]) {
          for(let i=rows.length-1;i>=0;i--) {
            const item=rows[i].doc.experience
            if(!item) continue
            const status=experienceScope(item,query.originalPrompt??'')
            if(status==='applicable') continue
            if(status==='unknown' && rows===primary) needsEnvironment=true
            rows.splice(i,1)
          }
        }
      }
      const missing=scope && query.allowClarification && !query.conditionAnswer && !primary.length
        ? related.find(r=>r.assessment?.missing)?.assessment?.missing ?? (needsEnvironment?'运行环境':undefined) : undefined
      const clues = scope ? [] : related
      const page = scope || query.group === 'primary' ? primary : query.group === 'related' ? clues : [...primary,...clues]
      const hits = page.slice(offset,offset + limit).map(({doc,method,original,relevance,matchReasons,assessment}) => ({
        ...toHit(doc, terms, scope ? 280 : 200), relevance, matchReasons,
        ...(assessment && {
          evidenceStatus:relevance==='related' && assessment.status==='supported' ? 'insufficient' as const : assessment.status,
          ...(relevance==='primary' && assessment.fragments && {fragments:assessment.fragments,snippet:assessment.fragments.join('\n')}),
          ...(relevance==='related' && {limitation:matchReasons[0]}),
          ...(!scope && query.desktopSearch && {evidence:doc.body}),
        }),
        ...(relevance === 'related' && {referenceable:false}),
        ...(query.desktopSearch && !scope && doc.evolution ? { evolution:doc.evolution, experience:doc.experience } : {}),
        ...(scope && doc.experience ? {snippet:'已核验经验，仅作参考，不授予操作权限。适用：'+doc.experience.conditions+
          '；不适用：'+(doc.experience.exclusions || '未另列')+'；解法：'+doc.experience.solution+'；验证：'+doc.experience.result} : {}),
        ...(enhancement && {original,memoryMatch:method}),
        ...(method && (scope ? {memoryBaseline:doc.memoryBaseline} : {evidence:doc.body})),
      }))
      const personal = query.assistantId || scope?.kind === 'solo'
      const counted = primary.filter(({doc})=>personal || doc.type !== 'personal_memory')
      const enhanced = counted.filter(r=>r.method)
      const semantic = enhanced.filter(r=>r.method === 'semantic' || r.method === 'both')
      const memoryTrace = enhancement && {state:enhancement.state,original:matches.length,enhanced:enhanced.length,
        primary:counted.length,literal:counted.filter(r=>r.original).length,
        additional:semantic.some(r=>!r.original),semantic:semantic.length,related:clues.length}
      const toolCandidates = scope && query.roundKey ? new Set(enhanced.map(r=>r.doc.fingerprint)) : undefined
      return {query:q, toolCandidates,
        ...(scope && {clarification:missing,currentSource:(version:string)=>this.withIndex(live=>{
          if(!this.validScope(scope,query)) return false
          const hit=hits.find(row=>row.sourceVersion===version)
          const doc=hit && live.get(hit.id)
          return !!doc && doc.fingerprint===version && this.permitted(doc,{...query,allowClarification:false},ignored)
        })}),
        total:page.length, primaryTotal:primary.length, relatedTotal:clues.length,
        hits, hasMore:offset + hits.length < page.length, memoryTrace}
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
