import { z } from 'zod'
const BOT_SETUP_PROPOSAL_KIND = 'botSetupProposal'
const BOT_SETUP_RECEIPT_KIND = 'botSetupReceipt'
import { BOT_STRUCTURED_INPUT_KIND, BotCanvasSnapshotRepository } from './contexts/bot-cognition/index.js'
import { BOT_SESSION_KIND, type StoredConversationSession } from './bot-context-sync.js'
import { BOT_HANDOFF_DRAFT_KIND, type StoredHandoffDraft } from './bot-handoff.js'
import { historicalJob, recordedJob } from './kernel/storage/history.js'
import { localActivities, readJob } from './kernel/storage/local-activities.js'
import { identifier, opaqueId, WorkbenchError } from './protocol.js'
import { composerReferences } from './protocol/contracts/bot-composer.js'
import type { ModelRow, WorkbenchStore } from './store.js'
import type { Workbench } from './contexts/spec-governance/index.js'

const object = (value: unknown): ModelRow => value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
const rows = (value: unknown) => Array.isArray(value) ? value.map(object) : []
const attentionKind = 'botAttentionReviewed'
const overviewDispositionKind = 'botOverviewDisposition'
const reference = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), roundId: opaqueId }).strict(),
  z.object({ kind: z.literal('conclusion'), roundId: opaqueId }).strict(),
  z.object({ kind: z.literal('message'), roundId: opaqueId, messageId: z.int().positive() }).strict(),
])
const draft = z.object({
  action: z.literal('saveDraft'), id: opaqueId, version: z.int().nonnegative(), text: z.string().max(32_768),
  assistantId: identifier.nullish(), selectRecipient: z.boolean().optional(), reference: reference.nullish(),
  composerReferences: composerReferences.optional(),
  expectedDelivery: z.array(z.string().trim().min(1).max(200)).max(30).default([]),
}).strict()

const versionConflict = () => new WorkbenchError('CONCURRENT_CHANGE', 'Bot 记录已变化，请重新读取。', 409)

export class LocalBots {
  constructor(
    private readonly workbench: Workbench,
    private readonly isPendingRequest?: (conversationId: string, requestId: string) => boolean,
  ) {}

  private get store(): WorkbenchStore { return this.workbench.store }

  private records() {
    const catalog = this.store.extensionById('botCatalog', 'main')
    return { version: catalog?.version ?? 0, assistants: rows(catalog?.assistants),
      channels: rows(catalog?.channels), folders: rows(catalog?.folders) }
  }

  catalog() {
    const conversations = this.store.extensionRows('botConversation')
      .map(({ id, ownerId, title, archived, pinned, pinnedAt, branchSource, createdAt, version }) => {
        const isArchived = archived === true
        const isPinned = !isArchived && pinned === true
        return {
          id,
          ownerId,
          title,
          archived: isArchived,
          pinned: isPinned,
          pinnedAt: isPinned && typeof pinnedAt === 'string' ? pinnedAt : null,
          isBranch: Boolean(branchSource && typeof branchSource === 'object'),
          createdAt,
          version: typeof version === 'number' ? version : 0,
        }
      })
      .sort((a, b) => {
        const pinDiff = Number(b.pinned) - Number(a.pinned)
        if (pinDiff !== 0) return pinDiff
        if (a.pinned && b.pinned) {
          const pinnedAtDiff = String(b.pinnedAt ?? '').localeCompare(String(a.pinnedAt ?? ''))
          if (pinnedAtDiff !== 0) return pinnedAtDiff
        }
        return String(b.createdAt).localeCompare(String(a.createdAt))
      })
    return {
      catalog: this.records(),
      conversations,
      projects: this.workbench.catalog().projects.filter(row => row.active),
      capabilities: { deleteArchivedConversation: true, deleteArchivedChannel: true },
    }
  }

  conversation(id: string) {
    const saved = this.store.extensionById('botConversation', opaqueId.parse(id))
    if (!saved) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
    const catalog = this.records()
    const owner = [...catalog.assistants, ...catalog.channels].find(row => row.id === saved.ownerId)
    const rounds = this.store.extensionRows('job', '$.bot.conversationId', id).filter(historicalJob)
      .map(recordedJob).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) ||
        String(a.id).localeCompare(String(b.id)))
    const original = object(saved.draft)
    const consumed = rounds.some(row => {
      const bot = object(row.bot)
      return bot.submissionSource !== 'cli' && bot.draftVersion === original.version && bot.prompt === String(original.text ?? '').trim()
    })
    const draft = consumed ? { ...original, text: '', assistantId: null, needsRecipient: false,
      reference: null, expectedDelivery: [], composerReferences: [] } : original
    const rawGrant = saved.grant && typeof saved.grant === 'object' && !Array.isArray(saved.grant)
      ? (saved.grant as ModelRow)
      : null
    let grant: ModelRow | null = null
    if (
      rawGrant
      && typeof rawGrant.id === 'string'
      && typeof rawGrant.assistantId === 'string'
      && !rounds.some(round => ((round.bot ?? {}) as ModelRow).grantId === rawGrant.id)
    ) {
      const channel = catalog.channels.find(item => item.id === saved.ownerId && item.archived !== true)
      const assistantOwner = catalog.assistants.find(item => item.id === saved.ownerId && item.archived !== true)
      const draftRecipient = typeof draft.assistantId === 'string' ? draft.assistantId : null
      let activeBot: ModelRow | undefined
      if (channel && draft.needsRecipient !== true) {
        const chSettings = (channel.settings ?? {}) as ModelRow
        const memberIds = Array.isArray(chSettings.memberIds) ? chSettings.memberIds : []
        const named = draftRecipient ?? (typeof chSettings.defaultAssistantId === 'string' ? chSettings.defaultAssistantId : null)
        if (named && memberIds.includes(named)) {
          activeBot = catalog.assistants.find(item => item.id === named && item.archived !== true)
        }
      } else if (assistantOwner) {
        activeBot = assistantOwner
      }
      if (
        activeBot
        && activeBot.id === rawGrant.assistantId
        && (typeof rawGrant.assistantVersion !== 'number' || (activeBot.version ?? 0) === rawGrant.assistantVersion)
      ) {
        grant = rawGrant
      }
    }
    const rawSession = this.store.extensionById(BOT_SESSION_KIND, id) as StoredConversationSession | null
    const contextSession = rawSession
      ? {
          invalidatedNeedsFresh: rawSession.invalidatedNeedsFresh === true,
          invalidatedReason: rawSession.invalidatedReason ?? null,
          invalidatedAt: rawSession.invalidatedAt ?? null,
          hostCompacted: rawSession.hostCompacted === true,
          waitingRoundInvalidated: rawSession.waitingRoundInvalidated === true,
          contextUsage: rawSession.contextUsage ?? null,
        }
      : {
          invalidatedNeedsFresh: false,
          invalidatedReason: null,
          invalidatedAt: null,
          hostCompacted: false,
          waitingRoundInvalidated: false,
          contextUsage: null,
        }
    const latestHandoff = this.store.extensionRows(BOT_HANDOFF_DRAFT_KIND)
      .map(r => r as unknown as StoredHandoffDraft)
      .filter(d => d.targetKind === 'conversation' && d.sourceConversationId === id && d.status !== 'discarded' && d.status !== 'failed')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null

    // FR-03.2: Safe tombstone degradation when handoff source conversation S1 has been permanently deleted!
    let handoffSource = saved.handoffSource && typeof saved.handoffSource === 'object' && !Array.isArray(saved.handoffSource)
      ? ({ ...(saved.handoffSource as ModelRow) })
      : null
    if (handoffSource && typeof handoffSource.conversationId === 'string') {
      const sourceExists = this.store.hasExtension('botConversation', handoffSource.conversationId)
      if (!sourceExists) {
        handoffSource = {
          ...handoffSource,
          sourceDeleted: true,
          tombstoneLabel: '原交接会话已删除',
        }
      } else {
        handoffSource = { ...handoffSource, sourceDeleted: false }
      }
    }

    // Safe tombstone degradation when branch source topic has been permanently deleted
    let branchSource = saved.branchSource && typeof saved.branchSource === 'object' && !Array.isArray(saved.branchSource)
      ? ({ ...(saved.branchSource as ModelRow) })
      : null
    if (branchSource && typeof branchSource.conversationId === 'string') {
      const sourceExists = this.store.hasExtension('botConversation', branchSource.conversationId)
      if (!sourceExists) {
        branchSource = {
          ...branchSource,
          sourceDeleted: true,
          tombstoneLabel: '原分支话题已删除',
        }
      } else {
        branchSource = { ...branchSource, sourceDeleted: false }
      }
    }
    const branchHistory = Array.isArray(saved.branchHistory) ? saved.branchHistory : []

    const isArchived = saved.archived === true || owner?.archived === true
    const isPinned = !isArchived && saved.pinned === true
    const conversation: ModelRow & { archived: boolean, draft: ModelRow } = {
      ...saved,
      archived: isArchived,
      pinned: isPinned,
      pinnedAt: isPinned && typeof saved.pinnedAt === 'string' ? saved.pinnedAt : null,
      draft: contextSession.invalidatedNeedsFresh ? { ...draft, reference: null } : draft,
      grant,
      contextSession,
      handoffDraft: latestHandoff,
      ...(handoffSource ? { handoffSource } : {}),
      ...(branchSource ? { branchSource } : {}),
      ...(branchHistory.length ? { branchHistory } : {}),
    }
    const assistantById = new Map(catalog.assistants.map(a => [String(a.id), a]))
    const channelById = new Map(catalog.channels.map(c => [String(c.id), c]))
    const setupProposals = this.store.extensionRows(BOT_SETUP_PROPOSAL_KIND)
      .filter(p => String(p.conversationId ?? '') === id)
      .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
      .map(p => ({
        ...p,
        appliedEntities: Array.isArray(p.appliedEntities)
          ? (p.appliedEntities as ModelRow[]).map(ent => {
              if (ent.kind === 'assistant') {
                const cur = assistantById.get(String(ent.id))
                return { ...ent, lifecycleState: !cur ? 'deleted' : cur.archived === true ? 'archived' : 'active' }
              }
              if (ent.kind === 'channel') {
                const cur = channelById.get(String(ent.id))
                return { ...ent, lifecycleState: !cur ? 'deleted' : cur.archived === true ? 'archived' : 'active' }
              }
              return ent
            })
          : [],
      }))
    const setupReceipts = this.store.extensionRows(BOT_SETUP_RECEIPT_KIND)
      .filter(r => String(r.conversationId ?? '') === id)
      .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
    const structuredInputs = this.store.extensionRows(BOT_STRUCTURED_INPUT_KIND)
      .filter(c => String(c.conversationId ?? '') === id)
      .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))

    const isChannel = catalog.channels.some(c => String(c.id) === String(saved.ownerId))
    let firstRunShapingState: 'eligible' | 'shaping' | 'completed' = 'completed'
    if (!isChannel && owner && owner.archived !== true) {
      const storedShaping = this.store.extensionById('botFirstRunShaping', String(owner.id))
      const instruction = String(object(owner.settings).instruction ?? '').trim()
      if (storedShaping?.state === 'completed' || instruction.length > 0) {
        firstRunShapingState = 'completed'
      } else if (storedShaping?.state === 'shaping') {
        firstRunShapingState = 'shaping'
      } else {
        const ownedConvIds = new Set(
          this.store.extensionRows('botConversation')
            .filter(c => String(c.ownerId) === String(owner.id))
            .map(c => String(c.id)),
        )
        const hasCompletedSolo = this.store.extensionRows('job').some(row => {
          const rec = recordedJob(row)
          const b = object(rec.bot)
          return rec.kind === 'botRound' && !b.delivery && ownedConvIds.has(String(b.conversationId ?? '')) && rec.status === 'completed'
        })
        firstRunShapingState = hasCompletedSolo ? 'completed' : 'eligible'
      }
    }

    const canvases = new BotCanvasSnapshotRepository(this.store).listForConversation(id)

    return {
      conversation,
      rounds,
      canvases,
      setupProposals,
      setupReceipts,
      structuredInputs,
      firstRunShapingState,
      contextSession,
      handoffDraft: latestHandoff,
    }
  }

  save(input: unknown) {
    const request = draft.safeParse(input)
    if (!request.success) {
      if (object(input).action === 'saveDraft') throw request.error
      throw new WorkbenchError('NOT_READY', '此操作需要已接管 Bot 办理能力的工作台服务。', 409)
    }
    const fields = request.data
    if (fields.text.includes('\0') || Buffer.byteLength(fields.text) > 32_768)
      throw new WorkbenchError('INVALID_INPUT', '任务草稿过长或格式无效。')
    const view = this.conversation(fields.id)
    const conversation = view.conversation
    if (conversation.archived) throw new WorkbenchError('CONFLICT', '归档会话仅供查看。', 409)
    // FR-02.3: Block saving pre-invalidation round reference (including FR-13 prepared continuation) on Category B invalidated sessions!
    const sessRow = this.store.extensionById(BOT_SESSION_KIND, fields.id) as StoredConversationSession | null
    if (sessRow?.invalidatedNeedsFresh === true && fields.reference) {
      throw new WorkbenchError('FORBIDDEN', '当前会话已触发类别 B 敏感失效，禁止引用失效前轮次或准备续办，请新建干净会话继续。', 403)
    }
    if (fields.reference && !view.rounds.some(row => row.id === fields.reference?.roundId))
      throw new WorkbenchError('INVALID_INPUT', '引用须来自当前 Bot 会话。')
    const current = conversation.draft
    const selected = !!fields.selectRecipient || (fields.assistantId ?? null) !== (current.assistantId ?? null)
    if (selected) {
      const catalog = this.records()
      const channel = catalog.channels.find(item => item.id === conversation.ownerId)
      const channelSettings = object(channel?.settings)
      const recipient = fields.assistantId ?? (channel ? channelSettings.defaultAssistantId : conversation.ownerId)
      if (!catalog.assistants.some(row => row.id === recipient && !row.archived) ||
          (channel ? !Array.isArray(channelSettings.memberIds) || !channelSettings.memberIds.includes(recipient)
            : recipient !== conversation.ownerId)) {
        throw new WorkbenchError('INVALID_INPUT', '接手助手已变化，请重新选择。')
      }
    }
    const version = z.int().min(0).max(Number.MAX_SAFE_INTEGER - 1).parse(current.version)
    if (version !== fields.version) throw versionConflict()
    const nextDraft = { version: version + 1, text: fields.text, assistantId: fields.assistantId ?? null,
      needsRecipient: current.needsRecipient === true && !selected, reference: fields.reference ?? null,
      expectedDelivery: [...new Set(fields.expectedDelivery)],
      composerReferences: fields.composerReferences ?? current.composerReferences ?? [] }
    const source = this.store.extensionById('botConversation', fields.id)!
    this.store.saveExtension('botConversation', fields.id, { ...source, draft: nextDraft,
      ...(selected ? { grant: null } : {}) })
    return this.conversation(fields.id)
  }

  attention() {
    const { catalog, conversations } = this.catalog()
    const owners = [...catalog.assistants, ...catalog.channels]
    const jobs = this.store.extensionRows('job').filter(historicalJob)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    return jobs.flatMap(job => {
      const bot = object(job.bot)
      if (typeof bot.conversationId !== 'string' || typeof job.id !== 'string') return []
      const state = job.status === 'waitingInput' ? 'answer' : job.status === 'stopping' ? 'stop'
        : ['interrupted', 'recoveryRequired'].includes(String(job.status)) && !this.store.hasExtension(attentionKind, job.id)
          ? 'interrupted' : null
      if (!state) return []
      const ownerId = conversations.find(row => row.id === bot.conversationId)?.ownerId
      const owner = object(owners.find(row => row.id === ownerId)?.settings).name ?? null
      return [{ conversationId: bot.conversationId, owner, assistant: bot.assistantName ?? null,
        prompt: String(bot.prompt ?? '').slice(0, 160), jobId: job.id, requestId: job.requestId, state }]
    })
  }

  review(id: string) {
    const job = readJob(this.store, id)
    if (!job.bot || !['interrupted', 'recoveryRequired'].includes(String(job.status)))
      throw new WorkbenchError('CONFLICT', '仅可关闭已到达中断终态的提醒。', 409)
    if (!this.store.hasExtension(attentionKind, id))
      this.store.saveExtension(attentionKind, id, { reviewed: true })
    return { reviewed: true }
  }

  setOverviewCardState(itemId: string, action: 'archive' | 'restore' | 'dismiss') {
    const id = z.string().trim().min(1).max(320).parse(itemId)
    if (action === 'restore') {
      this.store.deleteExtension(overviewDispositionKind, id)
      return { itemId: id, state: 'active' as const }
    }
    const state = action === 'archive' ? 'archived' as const : 'dismissed' as const
    this.store.saveExtension(overviewDispositionKind, id, {
      id,
      state,
      updatedAt: new Date().toISOString(),
    })
    return { itemId: id, state }
  }

  receipt(conversation: string, requestId: string) {
    const convId = opaqueId.parse(conversation)
    const { rounds } = this.conversation(convId)
    const id = identifier.parse(requestId)
    const job = rounds.find(row => row.requestId === id)
    if (job) return { state: 'accepted', job }
    if (this.isPendingRequest?.(convId, id)) return { state: 'pending' }
    return { state: 'notAccepted' }
  }

  async messages(conversation: string, id: string, query: unknown, signal: AbortSignal) {
    const job = readJob(this.store, id)
    if (object(job.bot).conversationId !== opaqueId.parse(conversation))
      throw new WorkbenchError('NOT_FOUND', '该执行记录不属于当前 Bot 会话。', 404)
    const { before } = z.object({ before: z.string().optional() }).strict().parse(query)
    const { items, hasOlder, cursor, terminal } = await localActivities(this.store, id, { before, view: 'conversation' }, signal)
    return { items, hasOlder, cursor, terminal }
  }

  canvasesForConversation(id: string) {
    const convId = opaqueId.parse(id)
    const saved = this.store.extensionById('botConversation', convId)
    if (!saved) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
    return new BotCanvasSnapshotRepository(this.store).listForConversation(convId)
  }

  canvasesForRound(jobId: string) {
    const id = opaqueId.parse(jobId)
    const job = readJob(this.store, id, true)
    const bot = object(job.bot)
    const conversationId = typeof bot.conversationId === 'string' ? bot.conversationId : null
    const items = new BotCanvasSnapshotRepository(this.store).listForRound(id)
    return {
      jobId: id,
      conversationId,
      items,
    }
  }
}
