import { z } from 'zod'
import { historicalJob, recordedJob } from './history.js'
import { localActivities, readJob } from './local-activities.js'
import { identifier, opaqueId, WorkbenchError } from './protocol.js'
import type { ModelRow, WorkbenchStore } from './store.js'
import type { Workbench } from './workbench.js'

const object = (value: unknown): ModelRow => value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
const rows = (value: unknown) => Array.isArray(value) ? value.map(object) : []
const attentionKind = 'botAttentionReviewed'
const reference = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), roundId: opaqueId }).strict(),
  z.object({ kind: z.literal('conclusion'), roundId: opaqueId }).strict(),
  z.object({ kind: z.literal('message'), roundId: opaqueId, messageId: z.int().positive() }).strict(),
])
const draft = z.object({
  action: z.literal('saveDraft'), id: opaqueId, version: z.int().nonnegative(), text: z.string().max(32_768),
  assistantId: identifier.nullish(), selectRecipient: z.boolean().optional(), reference: reference.nullish(),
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
      .map(({ id, ownerId, title, archived, createdAt }) => ({ id, ownerId, title, archived, createdAt }))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    return { catalog: this.records(), conversations, projects: this.workbench.catalog().projects.filter(row => row.active) }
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
      return bot.draftVersion === original.version && bot.prompt === String(original.text ?? '').trim()
    })
    const draft = consumed ? { ...original, text: '', assistantId: null, needsRecipient: false,
      reference: null, expectedDelivery: [] } : original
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
    const conversation: ModelRow & { archived: boolean, draft: ModelRow } = {
      ...saved, archived: saved.archived === true || owner?.archived === true, draft, grant,
    }
    return { conversation, rounds }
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
      expectedDelivery: [...new Set(fields.expectedDelivery)] }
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
    const { items, hasOlder, cursor, terminal } = await localActivities(this.store, id, { before, view: 'conversation' }, signal, 'message')
    return { items, hasOlder, cursor, terminal }
  }
}
