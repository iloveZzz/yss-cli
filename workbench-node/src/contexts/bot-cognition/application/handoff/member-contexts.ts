import { historicalJob, recordedJob } from '../../../../kernel/storage/history.js'
import type { JobLedgerPort } from '../../../../kernel/storage/job-ledger-repository.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../../store.js'
import { getDefaultAgentRuntimeRegistry } from '../../../agent-runtime/index.js'
import { ContextPreparation, type PreparedContext } from './context-preparation.js'
import { visibleTurn } from '../rounds/channel-visibility.js'
import type { ContextUsageSnapshot, BotContextSyncService } from '../bot-context-sync.js'
import { assertNoMemorySecrets, assertNoStructuredSecrets } from '../../domain/bot-memory-security.js'
import {
  extendCoverage, packHistory, historicalTurns, snapshotHistory, type HistoryReadCache,
} from './conversation-history.js'
import { renderHandoffMarkdown, runDefaultHandoffModel, resolvePreferredZeroToolRuntime,
  type HandoffModelRunner, type HandoffServiceCallbacks, type HandoffSixSections, type ZeroToolRuntimeLookup,
} from './handoff-runtime.js'

export type ChannelReaders = (cid: string) => Map<string, { scope: string; projectId: string }>

export class MemberContexts extends ContextPreparation {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly contextSync: BotContextSyncService,
    private readonly runtimeLookup: ZeroToolRuntimeLookup,
    private readonly jobLedger: Pick<JobLedgerPort, 'listJobsByConversationId'>,
    private readonly channelReaders: ChannelReaders | undefined,
    private readonly callbacks: () => HandoffServiceCallbacks,
    private readonly getRunner: () => HandoffModelRunner | undefined,
    private readonly busy: (cid: string) => boolean,
  ) {
    super()
  }

  private get directoryRepo() { return this.runtimeLookup.directoryRepo }

  turns(cid: string, member?: string) {
    const conv = this.directoryRepo.find('botConversation', cid)
    if (!conv) return []
    const jobs = this.jobLedger.listJobsByConversationId(cid).filter(historicalJob)
      .filter(job => !conv.chatReset || !this.directoryRepo.find('botChatVisibility', String(job.id))?.cleared)
    const rounds = historicalTurns(jobs.map(recordedJob))
    const channels = this.directoryRepo.find('botCatalog','main')?.channels
    const channel = Array.isArray(channels) && channels.find(c => c.id === conv.ownerId)
    if (!channel) return rounds
    const checkout = conv.checkout as ModelRow | undefined
    let readers: ReturnType<ChannelReaders> | undefined
    const members = channel.settings?.memberIds as string[] | undefined
    // A new channel topic is shared. Only include published turns still visible
    // to every current recipient. Private preparation never widens that scope.
    return rounds.flatMap(job => {
      const bot = job.bot as ModelRow | undefined
      if (!bot || bot.consultation || bot.revoked || bot.withdrawn || job.revoked || job.withdrawn) return []
      // Legacy handoffs may include unscoped history. Never inject it into a
      // routed member session that would normally use visibleTurn().
      if (!bot.routingScope && !bot.topicAudience) return member ? [] : [job]
      const audience = bot.topicAudience as ModelRow | undefined
      if (!checkout?.projectId || !Array.isArray(members) || !members.length || !bot.routingScope ||
          (!member && (audience?.visibility !== 'channel' || audience.channelId !== conv.ownerId ||
            audience.projectId !== checkout.projectId))) return []
      readers ??= this.channelReaders?.(cid) ?? new Map()
      const recipients = member ? [member] : members
      if (!recipients.every(assistantId => {
        const reader = readers!.get(assistantId)
        return members.includes(assistantId) && reader && reader.projectId === checkout.projectId &&
          visibleTurn(conv, job, { assistantId, scope: reader.scope, checkout })
      })) return []
      // Pass a projection, never change the original routing metadata or ledger.
      return [{ ...job, bot: { ...bot, routingScope: undefined, projectedChannel: true } }]
    })
  }

  publicSourcesVisible(cid: string, ids: string[]) {
    try {
      if (this.contextSync.isConversationInvalidated(cid)) return false
      const visible = new Set(this.turns(cid).map(row => row.id))
      return ids.every(id => visible.has(id))
    } catch {
      return false
    }
  }

  checkTarget(conv: ModelRow, assistantId?: string) {
    const preferredRuntime = resolvePreferredZeroToolRuntime(this.runtimeLookup, { conversationId: String(conv.id), assistantId })
    const catalog = this.directoryRepo.find('botCatalog', 'main')
    const owners = [catalog?.assistants, catalog?.channels].flatMap(list => Array.isArray(list) ? list as ModelRow[] : [])
    const owner = owners.find(o => o.id === conv.ownerId)
    if (conv.archived || !owner || owner.archived || !preferredRuntime) {
      throw new WorkbenchError('CONFLICT', '话题已归档或当前助手、模型不可核对。请先恢复目标。', 409)
    }
    getDefaultAgentRuntimeRegistry().get(preferredRuntime.host)?.validateTarget?.(this.store.directory, preferredRuntime.model)
    const checkout = conv.checkout as ModelRow | undefined
    const root = typeof checkout?.projectId === 'string' ? this.callbacks().verifyProject?.(checkout.projectId, checkout.path) : null
    const targetAssistantId = assistantId ?? String((owner.settings as ModelRow)?.defaultAssistantId ?? owner.id)
    const options = this.directoryRepo.find('botAssistantOptions', targetAssistantId)
    const targetDigest = sha256(JSON.stringify([conv.ownerId, targetAssistantId, owner.settings, conv.checkout,
      root, preferredRuntime, conv.permission, options?.permission, options?.folders]))
    return { preferredRuntime, targetDigest, targetAssistantId }
  }

  cancelPreparation(cid: string, assistantId: string) {
    this.cancel(cid, assistantId)
  }

  /** Called only after a completed, interactive turn has committed its receipts. */
  observeContext(cid: string, assistantId: string, host: string, usage: ContextUsageSnapshot, compacted: boolean, refreshed = false) {
    const conv = this.directoryRepo.find('botConversation', cid)
    if (!conv || conv.archived || this.contextSync.isConversationInvalidated(cid)) return
    const m = this.observe(cid, String(conv.ownerId), assistantId, host, usage, compacted,
      typeof conv.contextStart === 'string' ? conv.contextStart : undefined, refreshed)
    if (!m || !['pi', 'dsh'].includes(host) || getDefaultAgentRuntimeRegistry().get(host)?.ordinaryOnly) return
    setImmediate(() => {
      try {
        if (this.member(cid, assistantId) !== m || m.usage !== usage ||
            this.callbacks().isConversationBusy?.(cid) || this.callbacks().hasPendingCoordination?.(cid) ||
            this.callbacks().isStalled?.() || this.contextSync.isConversationInvalidated(cid)) return
        const current = this.directoryRepo.find('botConversation', cid)
        if (!current || current.contextStart !== conv.contextStart || current.archived) return
        const { preferredRuntime, targetDigest } = this.checkTarget(current, assistantId)
        if (preferredRuntime.host !== host || !preferredRuntime.model ||
            preferredRuntime.model.provider !== usage.model?.provider || preferredRuntime.model.id !== usage.model.id) return
        const turns = this.turns(cid, assistantId)
        if (!turns.length) return
        const events: HistoryReadCache = new Map()
        const snapshot = snapshotHistory(this.store, this.directoryRepo, current, turns, null, events)
        const { roundCount, sourceDigest, evidenceDigest, items } = snapshot
        if (items.length < 2 || items.some(i => i.conflict || i.missingReceipt)) return
        const last = m.prepared
        const prefixDigest = last && last.targetDigest === targetDigest && last.roundCount <= roundCount
          ? snapshot.digestsThrough(last.roundCount) : undefined
        let incrementalBase: HandoffSixSections | undefined
        let packed: ReturnType<typeof packHistory>
        if (last && prefixDigest && last.sourceDigest === prefixDigest.sourceDigest &&
            last.evidenceDigest === prefixDigest.evidenceDigest) {
          const extra = items.filter(i => i.number > last.roundCount)
          // Rebuilds keep the last two originals. Small additions can wait for
          // the next batch. An explicit handoff still includes them immediately.
          if (extra.length <= 2 && extra.every(i => !i.hasFiles && !i.decisions.length &&
              i.user.length + i.reply.length <= 1200)) return
          incrementalBase = last.result.sections
          packed = packHistory(extra, '', null, incrementalBase)
          packed.coverage = extendCoverage(last.coverage, packed.coverage)
        } else {
          packed = snapshot.pack()
        }
        const { coverage, transcript } = packed
        if (coverage.omitted || coverage.legacyConstraint) return
        const title = String(current.title ?? '当前话题')
        assertNoMemorySecrets('context-title', title)
        assertNoMemorySecrets('context-source', transcript)
        assertNoStructuredSecrets('context-source', transcript, '材料含疑似凭据，跳过预备。')
        const prefix = { roundCount, sourceDigest, evidenceDigest, coverage, targetDigest }
        this.start(m, prefix, async signal => {
          if (this.busy(cid) || this.contextSync.isConversationInvalidated(cid)) return
          const runner = this.getRunner() ?? (p => runDefaultHandoffModel({ dataDir: this.store.directory, ...p }))
          m.calls++
          const result = await runner({ preferredRuntime, signal, transcript, incrementalBase, sourceTitle: title,
            complex: items.some(i => !!i.supersededBy),
            progress: (_, __, output, _chars, total) => {
              if (typeof output === 'number') m.outputTokens = (m.outputTokens ?? 0) + output
              if (typeof total === 'number') m.totalTokens = (m.totalTokens ?? 0) + total
            },
          })
          if (signal.aborted || result.host !== host || result.conflicts?.length || result.revisions?.length ||
              this.contextSync.isConversationInvalidated(cid)) return
          const live = this.directoryRepo.find('botConversation', cid)
          if (!live || live.archived || this.checkTarget(live, assistantId).targetDigest !== targetDigest ||
              !this.matchesPrefix(live, this.turns(cid, assistantId), prefix, events)) return
          const markdown = renderHandoffMarkdown(result.sections)
          assertNoMemorySecrets('context-result', markdown)
          assertNoStructuredSecrets('context-result', markdown, '摘要含疑似凭据，已丢弃。')
          return result
        })
      } catch {
        // A missing target, changed scope or unreadable source disables this optional preflight.
        // The ordinary local history and budget checks remain authoritative.
      }
    })
  }

  private matchesPrefix(conv: ModelRow, turns: ModelRow[], candidate: Omit<PreparedContext, 'result'>,
                        events?: HistoryReadCache) {
    if (turns.length < candidate.roundCount) return false
    // A later visible answer may supersede a choice in the cached prefix.
    const checked = snapshotHistory(this.store, this.directoryRepo, conv, turns, null, events).digestsThrough(candidate.roundCount)
    return checked.sourceDigest === candidate.sourceDigest && checked.evidenceDigest === candidate.evidenceDigest
  }

  preparedForTurn(cid: string, assistantId: string, host: string, model: ContextUsageSnapshot['model']) {
    const m = this.member(cid, assistantId)
    if (process.env.YSS_CONTEXT_REUSE === '0' || !m?.prepared || !model || m.host !== host || m.usage.model?.id !== model.id ||
        m.usage.model.provider !== model.provider || this.contextSync.isConversationInvalidated(cid)) return
    try {
      const conv = this.directoryRepo.find('botConversation', cid)
      if (conv && !conv.archived && this.checkTarget(conv, assistantId).targetDigest === m.prepared.targetDigest &&
          this.matchesPrefix(conv, this.turns(cid, assistantId), m.prepared)) {
        m.used++
        return m.prepared
      }
    } catch { /* ignore invalid candidates, not the original history */ }
    this.cancel(cid, assistantId)
    m.prepared = undefined
  }

  contextStatus(cid: string, assistantId: string) {
    const m = this.member(cid, assistantId)
    const conv = this.directoryRepo.find('botConversation', cid)
    if (!m || !conv || m.contextStart !== conv.contextStart || conv.archived || this.contextSync.isConversationInvalidated(cid)) return null
    const { preferredRuntime, targetDigest } = this.checkTarget(conv, assistantId)
    if (m.host !== preferredRuntime.host || m.usage.model?.id !== preferredRuntime.model?.id ||
        m.usage.model?.provider !== preferredRuntime.model?.provider) return null
    const prepared = process.env.YSS_CONTEXT_REUSE !== '0' && m.prepared?.targetDigest === targetDigest &&
      this.matchesPrefix(conv, this.turns(cid, assistantId), m.prepared) ? m.prepared : undefined
    return { assistantId, host: m.host, usage: m.usage, hostCompacted: m.hostCompacted, preparing: !!m.task, calls: m.calls, uses: m.used,
      throughRound: prepared?.roundCount, outputTokens: m.outputTokens, turnTokens: m.totalTokens }
  }
}
