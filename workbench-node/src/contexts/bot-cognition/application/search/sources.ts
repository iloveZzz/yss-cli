import { hasCurrentFactSource, type StoredProjectFact } from '../../infrastructure/bot-memory-facts.js'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { ModelRow, WorkbenchStore } from '../../../../store.js'
import type { JobLedgerPort } from '../../../../kernel/storage/job-ledger-repository.js'
import { getRoot } from '../../../spec-governance/index.js'
import type { BotDirectoryRepository, BotMemoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import type { BotSearchQuery } from './types.js'
import { loadRepoProjectFacts, REPO_FACT_FILES } from '../bot-repo-facts.js'
import type { LocalBots } from '../local-bots.js'
import { decisionDocuments } from './decisions.js'
import { deliveryDocument, logDocument, memoryDocuments, repoDocument, roundDocument, row, str } from './documents.js'
import { LocalSearchIndex } from './local-index.js'

type Jobs = Pick<JobLedgerPort, 'listJobs'> & Partial<Pick<JobLedgerPort, 'findJob' | 'listJobsByConversationId'>>
const kinds = new Set(['project', 'botCatalog', 'botConversation', 'botConversationSession', 'botAssistantOptions',
  'botProjectFact', 'botEpisodicLog', 'botDelivery', 'botStructuredInput', 'job', 'jobEvent'])

/** In-memory ACL and projection. The single writer publishes mutations only after a successful commit. */
export class SearchSources {
  private current?: LocalSearchIndex
  private revision = -1
  private readonly dirty = new Map<string, Set<string>>()
  private readonly nextChange = new Map<string, { kind: string, id: string, at: number }>()
  private readonly repoDigests = new Map<string, string>()
  private readonly cardJobs = new Set<string>()
  private readonly hiddenRounds = new Set<string>()
  private readonly listening: boolean
  assistants = new Map<string, ModelRow>()
  projects = new Map<string, ModelRow>()
  channels = new Map<string, ModelRow>()
  readonly conversations = new Map<string, ModelRow>()
  readonly invalidated = new Set<string>()
  readonly paused = new Set<string>()
  readonly folders = new Map<string, ModelRow>()

  constructor(
    private readonly store: WorkbenchStore,
    private readonly bots: LocalBots,
    private readonly directory: BotDirectoryRepository,
    private readonly memory: BotMemoryRepository,
    private readonly jobs: Jobs,
    private readonly deliveries: () => ModelRow[],
  ) {
    this.listening = typeof store.onPostCommit === 'function'
    store.onPostCommit?.(({ mutations }) => {
      if (!this.current) return
      for (const { kind, id } of mutations) {
        // This changes more than the round: decisions and episodic summaries
        // share its visibility. Rebuild lazily on the next search.
        if (kind === 'botChatVisibility') return this.invalidate()
        if (kinds.has(kind)) this.mark(kind === 'jobEvent' ? 'job' : kind, id)
      }
    })
  }

  private mark(kind: string, id: string) {
    if (!this.dirty.has(kind)) this.dirty.set(kind, new Set())
    this.dirty.get(kind)!.add(id)
  }

  invalidate() {
    const old = this.current
    this.current = undefined
    this.dirty.clear()
    this.nextChange.clear()
    this.hiddenRounds.clear()
    this.repoDigests.clear()
    this.cardJobs.clear()
    this.conversations.clear()
    this.invalidated.clear()
    this.paused.clear()
    this.folders.clear()
    try { old?.close() } catch { /* already discarded */ }
  }

  sync(direct = false): LocalSearchIndex {
    try { return this.ensure(direct) } catch (error) {
      // Discard partial refreshes, including any partially loaded permission state.
      this.invalidate()
      throw error
    }
  }

  private ensure(direct: boolean): LocalSearchIndex {
    const rev = this.store.revision()
    if (rev < this.revision || (!this.listening && rev !== this.revision)) this.invalidate()
    if (!this.current) {
      this.current = new LocalSearchIndex(direct)
      this.initialize()
    }
    const now = Date.now()
    for (const { kind, id, at } of this.nextChange.values()) if (at <= now) this.mark(kind, id)
    if (this.dirty.size) this.refresh()
    this.revision = rev
    return this.current
  }

  private catalog() {
    const { catalog, projects } = this.bots.catalog()
    this.assistants = new Map(catalog.assistants.map(a => [String(a.id), a]))
    this.channels = new Map(catalog.channels.map(c => [String(c.id), c]))
    this.projects = new Map(projects.map(p => [String(p.id), p]))
  }

  private session(id: string) {
    if (this.directory.find('botConversationSession', id)?.invalidatedNeedsFresh === true) this.invalidated.add(id)
    else this.invalidated.delete(id)
  }

  private initialize() {
    this.catalog()
    for (const item of this.directory.list('botChatVisibility')) this.hiddenRounds.add(String(item.id))
    for (const conv of this.directory.list('botConversation')) {
      if (conv.delegationIsolated || conv.contextMode === 'temporary') continue
      this.conversations.set(String(conv.id), conv)
      this.session(String(conv.id))
    }
    for (const job of this.jobs.listJobs()) if (job.kind === 'botRound') this.job(String(job.id), job)
    for (const log of this.memory.list('botEpisodicLog')) this.current!.replace('log:' + log.id, this.logDocuments(log))
    for (const task of this.deliveries()) this.current!.replace('delivery:' + task.id, deliveryDocument(task))
    for (const id of this.assistants.keys()) this.options(id)
    for (const doc of this.memory.list('botProjectFact')) this.facts(String(doc.projectId), doc)
    this.cards()
  }

  private refresh() {
    let cardsDirty = this.dirty.has('botStructuredInput')
    if (this.dirty.has('project') || this.dirty.has('botCatalog')) {
      const old = this.assistants
      this.catalog()
      for (const [id, a] of this.assistants) {
        if (!old.has(id) || old.get(id)?.archived !== a.archived || row(old.get(id)?.settings).name !== row(a.settings).name)
          this.mark('botAssistantOptions', id)
      }
      for (const id of old.keys()) if (!this.assistants.has(id)) this.mark('botAssistantOptions', id)
      for (const id of this.dirty.get('project') ?? []) {
        this.mark('botProjectFact', id)
        this.repoDigests.delete(id)
        if (!this.projects.has(id)) this.current!.replace('repo:' + id, [])
      }
    }
    for (const id of this.dirty.get('botConversationSession') ?? []) this.session(id)
    for (const id of this.dirty.get('botConversation') ?? []) {
      const old = this.conversations.get(id)
      const conv = this.directory.find('botConversation', id)
      if (!conv || conv.delegationIsolated || conv.contextMode === 'temporary') this.conversations.delete(id)
      else this.conversations.set(id, conv)
      if (old?.title === conv?.title && old?.ownerId === conv?.ownerId && old?.delegationIsolated === conv?.delegationIsolated) continue
      const jobs = this.jobs.listJobsByConversationId?.(id) ??
        this.jobs.listJobs().filter(j => row(j.bot).conversationId === id)
      for (const job of jobs) this.mark('job', String(job.id))
    }
    for (const id of this.dirty.get('botAssistantOptions') ?? []) this.options(id)
    for (const id of this.dirty.get('botProjectFact') ?? []) this.facts(id, this.memory.find('botProjectFact', id))
    for (const id of this.dirty.get('botEpisodicLog') ?? []) {
      this.current!.replace('log:' + id, this.logDocuments(this.memory.find('botEpisodicLog', id)))
    }
    if (this.dirty.has('botDelivery')) {
      const tasks = new Map(this.deliveries().map(task => [task.id, task]))
      for (const id of this.dirty.get('botDelivery')!) {
        this.current!.replace('delivery:' + id, deliveryDocument(tasks.get(id) ?? null))
      }
    }
    for (const id of this.dirty.get('job') ?? []) {
      const job = this.jobs.findJob ? this.jobs.findJob(id) : this.jobs.listJobs().find(j => j.id === id)
      this.job(id, job)
      if (this.cardJobs.has(id)) cardsDirty = true
    }
    if (['job','botConversation','botConversationSession','botCatalog'].some(k=>this.dirty.has(k))) {
      for (const doc of this.memory.list('botProjectFact')) {
        if (Array.isArray(doc.facts) && doc.facts.some(f=>f.sourceConversationId)) this.facts(String(doc.projectId),doc)
      }
    }
    if (cardsDirty) this.cards()
    this.dirty.clear()
  }

  private logDocuments(log: ModelRow | null) {
    return log && this.hiddenRounds.has(String(log.roundId)) ? [] : logDocument(log)
  }

  private job(id: string, job: ModelRow | null | undefined) {
    const conv = this.conversations.get(String(row(job?.bot).conversationId))
    const channel = this.channels.has(String(conv?.ownerId))
    this.current!.replace('job:' + id, job && conv && !this.hiddenRounds.has(id) ? roundDocument(this.store, job, conv, channel) : [])
  }

  private cards() {
    const records = this.directory.list('botStructuredInput').filter(card =>
      this.conversations.has(String(card.conversationId)) && !this.hiddenRounds.has(String(card.jobId)))
    this.cardJobs.clear()
    for (const record of records) this.cardJobs.add(String(record.jobId))
    this.current!.replace('decisions', decisionDocuments(records, this.current!))
  }

  governanceRows(pid:string, assistant?:string) {
    const items = assistant ? this.directory.find('botAssistantOptions',assistant)?.memories :
      this.memory.find('botProjectFact',pid)?.facts
    return Array.isArray(items) ? items.map(row).filter(r=>assistant ? r.projectId===pid && r.scope==='project' :
      r.projectId == null || r.projectId===pid) : []
  }

  private options(id: string) {
    const assistant = this.assistants.get(id)
    const options = assistant && !assistant.archived ? this.directory.find('botAssistantOptions', id) : null
    if (options?.memoryEnabled === false) this.paused.add(id)
    else this.paused.delete(id)
    this.folders.set(id, row(options?.folders))
    this.entries(id, this.paused.has(id) ? [] : options?.memories, str(row(assistant?.settings).name) ?? id, true)
  }

  private facts(id: string, doc: ModelRow | null) {
    const project = this.projects.get(id)
    this.entries(id, project && doc?.projectId === id && Array.isArray(doc.facts)
      ? doc.facts.filter(f => !f.sourceConversationId && !f.sourceReviewId ||
        hasCurrentFactSource(this.store,f as StoredProjectFact, (kind,key) =>
          kind==='delivery' ? this.deliveries().find(d=>d.id===key)??null : null)) : null, str(project?.name) ?? id, false)
  }

  private entries(id: string, items: unknown, name: string, personal: boolean) {
    const kind = personal ? 'botAssistantOptions' : 'botProjectFact'
    const group = kind + ':' + id
    const rows = Array.isArray(items) ? items.map(row) : []
    // Effective dates can change visibility without a database mutation.
    const now = Date.now()
    let at = Infinity
    for (const item of rows) {
      for (const date of [item.validFrom, item.validUntil]) {
        if (date == null) continue
        const time = Date.parse(String(date))
        if (time > now && time < at) at = time
      }
    }
    if (at === Infinity) this.nextChange.delete(group)
    else this.nextChange.set(group, { kind, id, at })
    this.current!.replace(group, memoryDocuments(rows, id, name, personal))
  }

  repoAllowed(query: BotSearchQuery, id: string, path: string): boolean {
    if (query.repoPathAllowed && !query.repoPathAllowed(path)) return false
    const scope = query.botToolScope
    const aid = scope?.kind === 'solo' ? scope.assistantId : query.callerAssistantId
    const folder = row(aid ? this.folders.get(aid)?.[id] : null)
    if (folder.review || folder.mode === 'blocked') return false
    return folder.mode !== 'selected' || Object.keys(row(folder.directories)).some(dir => path.startsWith(dir + '/'))
  }

  // Repository changes have no workbench revision. Refresh only permitted roots.
  // Delivery tools supply their isolated checkout instead of the user's working tree.
  syncRepoFacts(query: BotSearchQuery) {
    if (query.type && query.type !== 'project_fact') return
    for (const [id, project] of this.projects) {
      if ((query.projectId && id !== query.projectId) || (query.botToolScope && query.botToolScope.projectId !== id) ||
          (query.allowedProjectIds && !query.allowedProjectIds.has(id))) continue
      const allowed = REPO_FACT_FILES.filter(path => this.repoAllowed(query, id, path))
      if (!allowed.length) continue
      const group = 'repo:' + id
      try {
        const root = query.botToolScope?.kind === 'project_only' ? query.checkoutRoot : getRoot(project)
        const bundle = root ? loadRepoProjectFacts(root) : null
        const digest = JSON.stringify([root, allowed, bundle?.digest])
        if (this.repoDigests.get(id) === digest) continue
        const docs = (bundle?.files ?? []).filter(f => f.fullSafeText.trim() && allowed.some(path => path === f.path)).map(f =>
          repoDocument(id, str(project.name) ?? id, f.path, f.fullSafeText, statSync(join(root!, f.path)).mtime.toISOString()))
        this.current!.replace(group, docs)
        this.repoDigests.set(id, digest)
      } catch {
        this.repoDigests.delete(id)
        this.current!.replace(group, [])
      }
    }
  }
}
