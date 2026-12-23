import { TaskResultCache } from '../../infrastructure/task-result-cache.js'
import { needsRecovery, needsResultReview } from '../chat-history.js'
import { z } from 'zod'
import { pendingConsultations, routingForMembers } from '../channel-membership.js'
import type { ChannelRouting } from '../../../../protocol/contracts/bot-professional-routing.js'
import { identifier, sha256, WorkbenchError } from '../../../../protocol.js'
import type { ArchiveItem, ArchivePreview, ArchiveResult, ArchiveTarget } from '../../../../protocol/contracts/bot-archive-cleanup.js'
import { recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import type { ModelRow } from '../../../../store.js'
import { BotCanvasSnapshotRepository } from '../../infrastructure/canvas-snapshot-repository.js'
import { BOT_HOME_SELECTION_KIND } from '../../infrastructure/home-workspace-repository.js'
import { BOT_QUEUED_NOTE_KIND } from '../../infrastructure/bot-queued-notes.js'
import { BOT_MEMORY_JOURNAL_KIND, BOT_MEMORY_SUPPRESSION_KIND } from '../../infrastructure/bot-memory-facts.js'
import { BOT_CONFIG_SNAPSHOT_KIND } from '../../domain/setup-schema.js'
import {
  BOT_CATALOG_KIND, BOT_CONVERSATION_KIND, BOT_OPTIONS_KIND, toLifecycleEvent,
  type LocalBotsAdminContext, type StoredCatalog,
} from './admin-types-and-options.js'

// An explicit assistant-only contract keeps the archived-object endpoint archive-only.
const assistantIds = z.array(identifier).min(1)
const assistantBatch = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('previewAssistantDeletion'), ids: assistantIds }),
  z.strictObject({ action: z.literal('deleteAssistants'), ids: assistantIds, version: z.int().nonnegative() }),
])

const batchSchema = z.strictObject({
  action: z.literal('deleteArchivedObjects'),
  version: z.int().nonnegative(),
  targets: z.array(z.strictObject({ kind: z.enum(['assistant', 'channel']), id: identifier })).min(1),
})

const deleteChannel = z.strictObject({
  action: z.literal('deleteArchivedChannel'), id: identifier, version: z.int().nonnegative(),
  pendingSend: z.boolean().optional(),
  forceRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
})

function referenceId(row: unknown) {
  return ((row as ModelRow | undefined)?.reference as ModelRow | undefined)?.roundId
}

// Snapshot once per request. Eligibility checks must never write or publish lifecycle events.
export class ConversationDeletion {
  readonly conversations: ModelRow[]
  private readonly rounds: ModelRow[]
  private readonly notes: ModelRow[]
  private readonly cards: ModelRow[]
  private readonly matters: ModelRow[]
  readonly busyAssistants: Set<string>

  constructor(private readonly ctx: LocalBotsAdminContext) {
    this.conversations = ctx.directoryRepo.list(BOT_CONVERSATION_KIND)
    this.rounds = ctx.jobLedger.listJobs().filter(row => row.bot).map(recordedJob)
    this.notes = ctx.directoryRepo.list(BOT_QUEUED_NOTE_KIND).filter(note => note.targetKind === 'conversation')
    this.cards = ctx.directoryRepo.list('botStructuredInput')
    this.matters = ctx.directoryRepo.list('botChannelMatter')
    this.busyAssistants = new Set(ctx.busyConversations.values())
    for (const members of pendingConsultations(this.rounds).values())
      for (const id of members) this.busyAssistants.add(id)
    for (const round of this.rounds) {
      if (!terminalJobStatus(String(round.status))) this.busyAssistants.add(String((round.bot as ModelRow).assistantId))
    }
  }

  check(ids: string[], subject: string, channel?: z.infer<typeof deleteChannel>) {
    const conversations = new Set(ids)
    const rounds = this.rounds.filter(row => conversations.has(String((row.bot as ModelRow).conversationId)))
    if (ids.some(id => this.ctx.busyConversations.has(id)) || rounds.some(round => !terminalJobStatus(String(round.status)))) {
      throw new WorkbenchError('CONFLICT', subject + '仍有任务在执行，请先停止任务再删除。', 409)
    }
    if (rounds.some(needsRecovery)) {
      throw new WorkbenchError('CONFLICT', subject + '仍有工程操作待恢复，请先完成恢复再删除。', 409)
    }
    const roundIds = new Set(rounds.map(r => String(r.id)))
    const refers = (row: unknown) => {
      const id = referenceId(row)
      return typeof id === 'string' && roundIds.has(id)
    }
    if (roundIds.size && (
      this.conversations.some(c => !conversations.has(String(c.id)) && (refers(c.draft) ||
        Object.values(c.matterDrafts ?? {}).some(refers))) ||
      this.rounds.some(r => !roundIds.has(String(r.id)) && refers(r.bot))
    )) throw new WorkbenchError('CONFLICT', subject + '仍被其他会话引用，无法删除。', 409)
    const reviews = rounds.filter(r => needsResultReview(this.ctx.directoryRepo, r)).map(r => r.id)
    const notes = this.notes.filter(n => conversations.has(String(n.targetId)) &&
      ['queued', 'readyToSend', 'unconsumed_retained'].includes(String(n.status)))
    const owned = (row: ModelRow) => conversations.has(String(row.conversationId))
    const cards = this.cards.filter(row =>
      owned(row) && ['pending', 'submitting', 'deliveryFailed'].includes(String(row.status)))
    const matters = this.matters.filter(row =>
      owned(row) && row.status !== 'completed' && row.status !== 'terminated')
    if (channel && (matters.some(m => m.status === 'stopping' || m.checkingSources) ||
        this.ctx.directoryRepo.list('botChannelReceipt').some(row => owned(row) &&
          (row.state === 'binding' || row.state === 'restoring')))) {
      throw new WorkbenchError('CONFLICT', '频道正在处理工程或停止任务，请稍后重试。', 409)
    }
    const pending = reviews.length || notes.length || cards.length || matters.length || channel?.pendingSend
    if (channel && (pending || channel.forceRevision)) {
      // The second confirmation is specific to this channel and this set of outstanding work.
      const revision = sha256(JSON.stringify([
        channel.id, channel.version, !!channel.pendingSend, this.conversations.filter(c => conversations.has(String(c.id))),
        rounds.map(r => [r.id, r.status, r.updatedAt]), reviews, notes, cards, matters,
      ]))
      if (!channel.forceRevision) {
        const summary = [
          reviews.length && reviews.length + ' 项结果待核对',
          matters.length && matters.length + ' 个未结事项',
          notes.length && notes.length + ' 条排队消息',
          cards.length && cards.length + ' 个待答复请求',
          channel.pendingSend && '消息送达待确认',
        ].filter(Boolean).join('、')
        throw new WorkbenchError('CONFLICT', '频道仍有 ' + summary + '。', 409,
          { reason: 'channelPending', forceRevision: revision })
      }
      if (!pending || channel.forceRevision !== revision) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '频道任务已变化，请关闭弹窗后重新确认。', 409)
      }
    } else if (pending) {
      throw new WorkbenchError('CONFLICT', subject + '仍有待处理任务，请处理后再删除。', 409)
    }
    return [...roundIds]
  }

  records(ids: string[], roundIds: string[]) {
    const conversations = new Set(ids)
    return [
      ...ids.flatMap(id => [
        { kind: BOT_CONVERSATION_KIND, id, payload: null },
        { kind: 'botConversationSession', id, payload: null },
        { kind: BOT_HOME_SELECTION_KIND, id, payload: null },
      ]),
      ...roundIds.flatMap(id => [
        { kind: 'job', id, payload: null },
        { kind: 'botAttentionReviewed', id, payload: null },
        { kind: 'botChatVisibility', id, payload: null },
        { kind: 'botAvatarSeen', id, payload: null },
        { kind: 'botEvidence', id, payload: null },
        { kind: 'botTaskContext', id, payload: null },
      ]),
      ...this.notes.filter(n => conversations.has(String(n.targetId)))
        .map(note => ({ kind: BOT_QUEUED_NOTE_KIND, id: String(note.id), payload: null })),
      ...this.matters.filter(m => conversations.has(String(m.conversationId)))
        .map(m => ({ kind: 'botChannelMatter', id: String(m.id), payload: null })),
      ...this.cards.filter(card => conversations.has(String(card.conversationId)))
        .map(card => ({ kind: 'botStructuredInput', id: String(card.id), payload: null })),
      ...(['botChannelReceipt', 'botMatterFeedback', 'botRoutingDecision', 'botChannelIntake', 'botDirectRequest'] as const).flatMap(kind => this.ctx.directoryRepo.list(kind)
        .filter(row => conversations.has(String(row.conversationId)))
        .map(row => ({ kind, id: String(row.id), payload: null }))),
      ...new BotCanvasSnapshotRepository(this.ctx.store).deletionRecordsForConversations(conversations),
    ]
  }
}

function detachMembers(channel: ModelRow, removed: Set<string>) {
  const settings = { ...channel.settings as ModelRow }
  if (!Array.isArray(settings.memberIds) || !settings.memberIds.some(id => removed.has(id))) return channel
  for (const key of ['memberIds', 'coordinationOnlyIds', 'unassignedMemberIds']) {
    if (Array.isArray(settings[key])) settings[key] = settings[key].filter(id => !removed.has(id))
  }
  for (const key of ['memberProjects', 'memberDuties', 'memberSkillAdditions', 'memberPrototypeProjects']) {
    if (settings[key]) settings[key] = Object.fromEntries(Object.entries(settings[key]).filter(([id]) => !removed.has(id)))
  }
  if (settings.routing) settings.routing = routingForMembers(settings.routing as ChannelRouting, settings.memberIds as string[])
  // Empty requires an explicit new choice. Do not transfer existing matters or rewrite history.
  for (const key of ['defaultAssistantId', 'coordinatorId']) {
    if (removed.has(String(settings[key]))) settings[key] = ''
  }
  return { ...channel, settings, version: Number(channel.version ?? 0) + 1 }
}

export function cleanupBots(ctx: LocalBotsAdminContext, catalog: StoredCatalog, body: ModelRow) {
  const channelDelete = body.action === 'deleteArchivedChannel' ? deleteChannel.parse(body) : undefined
  if (!channelDelete && body.forceRevision !== undefined) {
    throw new WorkbenchError('INVALID_INPUT', '强制删除仅适用于单个已归档频道。')
  }
  const active = body.action === 'previewAssistantDeletion' || body.action === 'deleteAssistants'
    ? assistantBatch.parse(body) : undefined
  const preview = body.action === 'previewArchivedCleanup' || active?.action === 'previewAssistantDeletion'
  const batch = body.action === 'deleteArchivedObjects' || active?.action === 'deleteAssistants'
  const targets: ArchiveTarget[] = active ? active.ids.map(id => ({ kind: 'assistant', id })) : preview ? [
    ...catalog.assistants.filter(row => row.archived === true).map(row => ({ kind: 'assistant' as const, id: String(row.id) })),
    ...catalog.channels.filter(row => row.archived === true).map(row => ({ kind: 'channel' as const, id: String(row.id) })),
  ] : batch ? batchSchema.parse(body).targets : [{
    kind: body.action === 'deleteArchivedAssistant' ? 'assistant' : 'channel', id: identifier.parse(body.id),
  }]
  if (new Set(targets.map(t => t.id)).size !== targets.length) {
    throw new WorkbenchError('INVALID_INPUT', '清理名单包含重复对象。')
  }
  if (!preview && (batch || targets[0].kind === 'channel' || body.version !== undefined)
      && z.int().nonnegative().parse(body.version) !== catalog.version) {
    throw new WorkbenchError('CONCURRENT_CHANGE', 'Bot 目录已更新，请重新检查清理名单。', 409)
  }

  const snapshot = new ConversationDeletion(ctx)
  const owned = new Map<string, string[]>()
  for (const conversation of snapshot.conversations) {
    const owner = String(conversation.ownerId)
    const list = owned.get(owner) ?? []
    list.push(String(conversation.id))
    owned.set(owner, list)
  }
  const items: ArchivePreview['items'] = []
  const result: ArchiveResult = { deleted: [], skipped: [], deletedConversationIds: [] }
  const roundIds: string[] = []
  const events = []
  for (const { kind, id } of targets) {
    const assistant = kind === 'assistant'
    const subject = assistant ? '助手' : '频道'
    const row = (assistant ? catalog.assistants : catalog.channels).find(r => r.id === id)
    if (!row) throw new WorkbenchError('NOT_FOUND', subject + '不存在。', 404)
    if (active && row.archived === true) throw new WorkbenchError('CONCURRENT_CHANGE', '助手已归档，请重新选择。', 409)
    if (!active && row.archived !== true) throw new WorkbenchError('CONFLICT', '只能永久删除已归档的' + subject + '。', 409)
    const ids = owned.get(id) ?? []
    const channels = assistant ? catalog.channels.filter(c => {
      const members = (c.settings as ModelRow).memberIds
      return Array.isArray(members) && members.includes(id)
    }) : []
    const item: ArchiveItem = {
      kind, id, name: String((row.settings as ModelRow).name), conversationCount: ids.length,
      memberOf: channels.map(c => String((c.settings as ModelRow).name)),
    }
    try {
      if (active) {
        const defaults = catalog.channels.filter(c => !c.archived && (c.settings as ModelRow).defaultAssistantId === id)
        if (defaults.length) {
          const names = defaults.map(c => String((c.settings as ModelRow).name)).join('、')
          throw new WorkbenchError('CONFLICT', '请先为「' + names + '」更换默认助手。', 409)
        }
        const coordinated = channels.filter(c => !c.archived && (c.settings as ModelRow).coordinatorId === id)
        if (coordinated.length) item.coordinatorOf = coordinated.map(c => String((c.settings as ModelRow).name))
      }
      if (assistant && (snapshot.busyAssistants.has(id) || ctx.delegationGuard?.hasBlockingForAssistant(id))) {
        throw new WorkbenchError('CONFLICT', '助手仍有在途任务或待核销的委派。', 409)
      }
      if (channels.some(channel => owned.get(String(channel.id))?.some(cid =>
        ctx.busyConversations.has(cid) || ctx.delegationGuard?.isWorkingOnMatter?.(cid, id)))) {
        throw new WorkbenchError('CONFLICT', '关联频道正在核对发送结果或该成员仍在处理事项。', 409)
      }
      if (ids.some(cid => ctx.delegationGuard?.hasBlockingForConversation(cid) ||
        (!assistant && !channelDelete && ctx.delegationGuard?.hasOpenMatters?.(cid)))) {
        throw new WorkbenchError('CONFLICT', subject + '仍有未结事项或待处理的委派。', 409)
      }
      const rounds = snapshot.check(ids, subject, channelDelete)
      if (!preview) roundIds.push(...rounds)
    } catch (cause) {
      if ((!preview && !batch) || !(cause instanceof WorkbenchError) || cause.code !== 'CONFLICT') throw cause
      const blocked = { ...item, reason: cause.message }
      items.push(blocked)
      result.skipped.push(blocked)
      continue
    }
    items.push(item)
    if (preview) continue
    result.deleted.push(item)
    result.deletedConversationIds.push(...ids)
    events.push(toLifecycleEvent({ kind: assistant ? 'assistant_deleted' : 'channel_deleted', id, conversationIds: ids }))
    for (const cid of ids) events.push(toLifecycleEvent({ kind: 'conversation_deleted', id: cid }))
  }
  if (preview) return { version: catalog.version, items }
  if (result.deleted.length) {
    const removed = (kind: ArchiveTarget['kind']) => new Set(result.deleted.filter(d => d.kind === kind).map(d => d.id))
    const assistants = removed('assistant')
    const channels = removed('channel')
    const records = snapshot.records(result.deletedConversationIds, roundIds)
    for (const id of assistants) records.push({ kind: BOT_OPTIONS_KIND, id, payload: null })
    for (const kind of [BOT_MEMORY_JOURNAL_KIND, BOT_MEMORY_SUPPRESSION_KIND] as const) {
      for (const row of ctx.memoryRepo.list(kind)) {
        if (assistants.has(String(row.ownerId)) && (kind !== BOT_MEMORY_SUPPRESSION_KIND || row.scope === 'personal')) {
          records.push({ kind, id: String(row.id), payload: null })
        }
      }
    }
    for (const row of ctx.directoryRepo.list(BOT_CONFIG_SNAPSHOT_KIND)) {
      if ((row.targetKind === 'assistant' ? assistants : channels).has(String(row.targetId))) {
        records.push({ kind: BOT_CONFIG_SNAPSHOT_KIND, id: String(row.id), payload: null })
      }
    }
    const updated = {
      ...catalog, version: catalog.version + 1,
      assistants: catalog.assistants.filter(a => !assistants.has(String(a.id))),
      channels: catalog.channels.filter(c => !channels.has(String(c.id))).map(c => detachMembers(c, assistants)),
    }
    const effects = {
      guards: [{ kind: BOT_CATALOG_KIND, id: 'main', expectedVersion: catalog.version }],
      records: [...records, { kind: BOT_CATALOG_KIND, id: 'main', payload: updated }],
      deleteJobEvents: roundIds,
    }
    if (ctx.unitOfWork) ctx.unitOfWork.commitEffects(effects, events)
    else ctx.store.commitEffects(effects)
    new TaskResultCache(ctx.store.directory).sweep({ drop: new Set(roundIds) })
  }
  return batch ? { selectedId: null, ...result } : { selectedId: null, deletedConversationIds: result.deletedConversationIds }
}
