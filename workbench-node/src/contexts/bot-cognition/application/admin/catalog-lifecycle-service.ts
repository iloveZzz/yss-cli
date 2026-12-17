import { compositionFor, initializeProfile } from './skill-discovery-service.js'
import { emptyComposition } from '../../domain/skill-composition.js'
import { checkCoordinator } from '../channel-membership.js'
import { coordinationDuty, coordinatorScenarioId } from '../../../../protocol/contracts/bot-setup-scenarios.js'
import { z } from 'zod'
import { isReviewBotProfile } from '../../../../protocol/contracts/bot-profiles.js'
import { chooseBotAvatar, isBotAvatar, type BotAvatarChoice } from '../../../../protocol/bot-avatar.js'
import { BotCanvasSnapshotRepository } from '../../infrastructure/canvas-snapshot-repository.js'
import { BOT_QUEUED_NOTE_KIND } from '../../infrastructure/bot-queued-notes.js'
import { BOT_MEMORY_JOURNAL_KIND } from '../../infrastructure/bot-memory-facts.js'
import { getDefaultAgentRuntimeRegistry } from '../../../agent-runtime/index.js'
import { recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import type { PrepareProjects } from '../../domain/setup-schema.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import type { StagedDomainEventInput } from '../../../../kernel/storage/unit-of-work.js'
import { newId, type ModelRow } from '../../../../store.js'
import {
  assistantSettingsSchema,
  avatarSchema,
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  BOT_CREATION_KIND,
  BOT_OPTIONS_KIND,
  channelSettingsSchema,
  creationBodySchema,
  defaultOptions,
  freshAssistantConversation,
  freshConversation,
  loadBotCatalog,
  occupiedBotAvatars,
  parseOptions,
  toContextEvent,
  toLifecycleEvent,
  type LocalBotsAdminContext,
  type StoredCatalog,
  type StoredOptions,
} from './admin-types-and-options.js'
import type { AssistantConfigService } from './assistant-config-service.js'
import type { ConversationMutationService } from './conversation-mutation-service.js'

/**
 * Handles Bot catalog entity CRUD (assistants, channels, folders, conversation creation),
 * idempotent creation receipts, archiving guards & impact analysis, and permanent deletion
 * with atomic UnitOfWork Outbox event emission.
 */
export class CatalogLifecycleService {
  constructor(
    private readonly ctx: LocalBotsAdminContext,
    private readonly config: AssistantConfigService,
    private readonly conversations: ConversationMutationService,
  ) {}

  initializeAvatars(): void {
    const catalog = loadBotCatalog(this.ctx.directoryRepo, true)
    const occupied = occupiedBotAvatars(catalog)
    let changed = false
    for (const assistant of catalog.assistants) {
      const settings = (assistant.settings ?? {}) as ModelRow
      if (isBotAvatar(settings.avatar)) continue
      const avatar = chooseBotAvatar(occupied, String(assistant.id))
      assistant.settings = { ...settings, avatar }
      occupied.push(avatar)
      changed = true
    }
    if (changed) this.ctx.directoryRepo.save(BOT_CATALOG_KIND, 'main', { ...catalog, version: catalog.version + 1 })
  }

  /** Execute Bot catalog or non-draft conversation commands on `POST /api/bots`. */
  async command(
    input: unknown,
    creation?: { requestId: string; fingerprint: string },
    commandOptions?: { capPermission?: 'requestEdit', prepareProjects?: PrepareProjects },
  ): Promise<Record<string, unknown>> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new WorkbenchError('INVALID_INPUT', '无效的 Bot 操作请求。')
    }
    const body = input as Record<string, unknown>
    const action = typeof body.action === 'string' ? body.action : ''
    if (action === 'saveAssistant' && !body.id) await this.ctx.bundleProfiles?.ensureCatalog().catch(()=>null)
    const catalog = loadBotCatalog(this.ctx.directoryRepo, true)

    const conversationResult = await this.conversations.handleCommand(action, body, catalog)
    if (conversationResult !== null) {
      return conversationResult
    }

    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
    const stagedEvents: StagedDomainEventInput[] = []
    let selectedId: string | null = null
    let deletedConversationIds: string[] | undefined
    let deletedJobEventIds: string[] | undefined
    let avatarChange: { id: string; avatar: BotAvatarChoice } | undefined

    const checkCatalogVersion = () => {
      if (typeof body.version === 'number' && body.version !== catalog.version) {
        throw new WorkbenchError('CONCURRENT_CHANGE', 'Bot 目录已被更新，请刷新后重试。', 409)
      }
    }

    switch (action) {
      case 'saveAssistant': {
        checkCatalogVersion()
        const settings = assistantSettingsSchema.parse(body.settings)
        const runtimeRegistry = getDefaultAgentRuntimeRegistry()
        if (runtimeRegistry.requiresExplicitModel(settings.runtime.host) && !runtimeRegistry.get(settings.runtime.host)?.ordinaryOnly && !settings.runtime.model) {
          const hostName = runtimeRegistry.get(settings.runtime.host)?.displayName ?? settings.runtime.host
          throw new WorkbenchError('INVALID_INPUT', `请为 ${hostName} 助手手动选择一个模型。`, 400)
        }
        const existingId = typeof body.id === 'string' ? identifier.parse(body.id) : null
        if (body.repairConversation !== undefined && (!existingId || body.version !== catalog.version)) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '请先核对当前助手和对话。', 409)
        }
        if (existingId) {
          const idx = catalog.assistants.findIndex(a => a.id === existingId)
          if (idx < 0) throw new WorkbenchError('NOT_FOUND', '助手不存在。', 404)
          const prior = catalog.assistants[idx]
          if (prior.archived === true) throw new WorkbenchError('CONFLICT', '请先恢复已归档助手。', 409)
          if (body.repairConversation !== undefined) {
            records.push(this.conversations.prepareModelRepair(body.repairConversation, existingId, settings.runtime, catalog))
          }
          const priorSettings = (prior.settings ?? {}) as Record<string, unknown>
          const mergedSettings =
            body.preserveInstruction === true
              ? { ...settings, instruction: String(priorSettings.instruction ?? '') }
              : settings
          const priorProfile = String(priorSettings.profile ?? 'custom')
          const nextProfile = String(mergedSettings.profile ?? 'custom')
          const instructionChanged = String(priorSettings.instruction ?? '') !== String(mergedSettings.instruction ?? '')
            || priorProfile !== nextProfile
          const curOpts = parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, existingId))
          if (this.ctx.onManualConfigSnapshot) {
            records.push(...this.ctx.onManualConfigSnapshot('assistant', existingId, prior, curOpts, '手工编辑助手基础与模型设置'))
          }
          if (isReviewBotProfile(nextProfile) && (priorProfile !== 'review' || curOpts.permission === 'fullAccess')) {
            if (curOpts.permission !== 'readOnly') {
              const revoked = this.config.collectScopeRevocations(existingId, null)
              records.push(...revoked.filter(row => !records.some(record => record.kind === row.kind && record.id === row.id)))
              records.push({
                kind: BOT_OPTIONS_KIND,
                id: existingId,
                payload: {
                  ...curOpts,
                  permission: 'readOnly',
                  revision: curOpts.revision + 1,
                },
              })
            }
          }
          catalog.assistants[idx] = {
            ...prior,
            settings: { ...mergedSettings, scenarioId: priorSettings.scenarioId, avatar: priorSettings.avatar },
            version: (typeof prior.version === 'number' ? prior.version : 0) + 1,
          }
          if (instructionChanged) {
            stagedEvents.push(toContextEvent({
              scope: 'personal',
              assistantId: existingId,
              category: 'B',
              reason: 'assistant_instruction_reset',
              summary: '助手角色指令或模板已实质变更',
            }))
          }
        } else {
          const id = newId()
          let sourceAvatar: BotAvatarChoice | undefined
          let newOptions: StoredOptions = {
            ...defaultOptions(),
            permission: isReviewBotProfile(settings.profile) ? 'readOnly' : 'fullAccess',
          }
          if (typeof body.sourceId === 'string') {
            const sourceId = identifier.parse(body.sourceId)
            const source = catalog.assistants.find(assistant => assistant.id === sourceId)
            const avatar = (source?.settings as ModelRow | undefined)?.avatar
            if (isBotAvatar(avatar)) sourceAvatar = avatar
            const sourceOpts = parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, sourceId))
            if (typeof body.sourceRevision === 'number' && body.sourceRevision !== sourceOpts.revision) {
              throw new WorkbenchError('CONCURRENT_CHANGE', '复制来源的助手设置已变更，请刷新后再复制。', 409)
            }
            const copiedFolders: StoredOptions['folders'] = {}
            for (const [pid, cfg] of Object.entries(sourceOpts.folders)) {
              copiedFolders[pid] = { ...cfg, review: true }
            }
            // Private memories and workspace association do not follow a copied assistant.
            newOptions = {
              ...sourceOpts,
              skillComposition: { ...structuredClone(compositionFor(sourceOpts,String((source?.settings as ModelRow)?.profile ?? 'custom'))), revision: 0 },
              guiControl: defaultOptions().guiControl,
              permission: isReviewBotProfile(settings.profile) ? 'readOnly' : sourceOpts.permission,
              revision: 0,
              memories: [],
              folders: copiedFolders,
              projectBinding: defaultOptions().projectBinding,
            }
          }
          initializeProfile(this.ctx.workbench, newOptions, settings.profile, this.ctx.bundleProfiles?.cachedCatalogSync(), body.skillPreviewDigest)
          records.push({ kind: BOT_OPTIONS_KIND, id, payload: newOptions })
          const conv = freshAssistantConversation({ id, settings }, newOptions)
          selectedId = String(conv.id)
          records.push({ kind: BOT_CONVERSATION_KIND, id: selectedId, payload: conv })
          catalog.assistants.push({
            id,
            version: 0,
            folderId: null,
            settings: { ...settings, avatar: settings.avatar ?? chooseBotAvatar(occupiedBotAvatars(catalog), id, sourceAvatar) },
            archived: false,
          })
        }
        break
      }

      case 'setAssistantAvatar': {
        checkCatalogVersion()
        const id = identifier.parse(body.id)
        const avatar = avatarSchema.parse(body.avatar)
        const assistant = catalog.assistants.find(item => item.id === id)
        if (!assistant) throw new WorkbenchError('NOT_FOUND', '助手不存在。', 404)
        if (assistant.archived === true) throw new WorkbenchError('CONFLICT', '请先恢复已归档助手。', 409)
        // Avatar changes do not change the assistant configuration revision used by edit grants.
        assistant.settings = { ...(assistant.settings as ModelRow), avatar }
        avatarChange = { id, avatar }
        break
      }

      case 'saveAssistantInstruction': {
        checkCatalogVersion()
        const id = identifier.parse(body.id)
        const idx = catalog.assistants.findIndex(a => a.id === id)
        if (idx < 0) throw new WorkbenchError('NOT_FOUND', '助手不存在。', 404)
        const bot = catalog.assistants[idx]
        if (bot.archived === true) throw new WorkbenchError('CONFLICT', '请先恢复已归档助手。', 409)
        const priorSettings = (bot.settings ?? {}) as Record<string, unknown>
        const expectedInstruction = typeof body.expectedInstruction === 'string' ? body.expectedInstruction : ''
        if (String(priorSettings.instruction ?? '') !== expectedInstruction) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '角色指令已有更新，请核对已保存内容和当前草稿。', 409)
        }
        const instruction = z.string().max(32 * 1024).parse(body.instruction)
        const instructionChanged = String(priorSettings.instruction ?? '') !== instruction
        if (this.ctx.onManualConfigSnapshot) {
          const curOpts = parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, id))
          records.push(...this.ctx.onManualConfigSnapshot('assistant', id, bot, curOpts, '手工编辑助手角色指令'))
        }
        catalog.assistants[idx] = {
          ...bot,
          settings: { ...priorSettings, instruction },
          version: (typeof bot.version === 'number' ? bot.version : 0) + 1,
        }
        if (instructionChanged) {
          stagedEvents.push(toContextEvent({
            scope: 'personal',
            assistantId: id,
            category: 'B',
            reason: 'assistant_instruction_reset',
            summary: '助手角色指令已实质重设',
          }))
        }
        break
      }

      case 'saveChannel': {
        checkCatalogVersion()
        const settings = channelSettingsSchema.parse(body.settings)
        settings.memberIds = [...new Set(settings.memberIds)]
        const existingId = typeof body.id === 'string' ? identifier.parse(body.id) : null
        const idx = existingId ? catalog.channels.findIndex(c => c.id === existingId) : -1
        const channel = catalog.channels[idx]
        if (existingId && !channel) throw new WorkbenchError('NOT_FOUND', '频道不存在。', 404)
        if (channel?.archived === true) throw new WorkbenchError('CONFLICT', '请先恢复已归档频道。', 409)
        const previous = (channel?.settings as { memberIds?: string[] } | undefined)?.memberIds ?? []
        const assistants = new Map(catalog.assistants.map(assistant => [assistant.id, assistant]))
        for (const memberId of settings.memberIds) {
          const member = assistants.get(memberId)
          if (!member) throw new WorkbenchError('INVALID_INPUT', '有成员助手已不可用，请移除后重试。')
          if (member.archived === true && !previous.includes(memberId)) {
            throw new WorkbenchError('CONFLICT', '已归档的助手不能加入频道，请刷新成员列表。', 409)
          }
        }
        if (!settings.memberIds.includes(settings.defaultAssistantId) || assistants.get(settings.defaultAssistantId)?.archived === true) {
          throw new WorkbenchError('INVALID_INPUT', '请选择一位在用成员作为默认接手助手。')
        }
        const prior = (channel?.settings ?? {}) as ModelRow
        const previousHost = String(prior.coordinatorId ?? prior.defaultAssistantId ?? settings.defaultAssistantId)
        settings.coordinatorId ??= previousHost
        if (settings.addCoordinator) {
          const id = newId()
          const source = assistants.get(settings.defaultAssistantId)!.settings as ModelRow
          const base = (settings.name.slice(0, 110) + '协调员')
          const taken = new Set(catalog.assistants.map(item => (item.settings as ModelRow).name))
          let name = base
          for (let i = 2; taken.has(name); i++) name = base + ' ' + i
          const assistant = { id, version: 0, folderId: channel?.folderId ?? null, archived: false,
            settings: { name, title: '频道协调员', profile: 'custom', scenarioId: coordinatorScenarioId,
              instruction: coordinationDuty, runtime: source.runtime, avatar: chooseBotAvatar(occupiedBotAvatars(catalog), id) } }
          const options: StoredOptions = { ...defaultOptions(), permission: 'readOnly', memoryEnabled: false, skillComposition: emptyComposition() }
          const conv = freshAssistantConversation(assistant, options)
          records.push({ kind: BOT_OPTIONS_KIND, id, payload: options }, { kind: BOT_CONVERSATION_KIND, id: String(conv.id), payload: conv })
          catalog.assistants.push(assistant)
          assistants.set(id, assistant)
          settings.memberIds.push(id)
          settings.coordinatorId = id
          settings.memberDuties[id] = coordinationDuty
        }
        delete settings.addCoordinator
        if (settings.memberIds.length > 100) throw new WorkbenchError('INVALID_INPUT', '频道人数已达上限。')
        const host = settings.coordinatorId
        checkCoordinator(settings.memberIds, host, assistants.get(host), parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, host)).delegation.canDelegate, this.ctx.store.directory)
        settings.channelReadOnly = prior.channelReadOnly === true || !!settings.channelReadOnly
        settings.coordinationOnlyIds = settings.memberIds.filter(id =>
          (assistants.get(id)?.settings as ModelRow)?.scenarioId === coordinatorScenarioId ||
          (Array.isArray(prior.coordinationOnlyIds) && prior.coordinationOnlyIds.includes(id)))
        settings.memberProjectDefault = prior.memberProjectDefault === 'channel' ? 'channel' : undefined
        settings.memberProjects ??= { ...prior.memberProjects as Record<string, string> }
        for (const [id, pid] of Object.entries(settings.memberProjects)) {
          if (!settings.memberIds.includes(id)) delete settings.memberProjects[id]
          else if (this.ctx.workbench.project(pid).active !== true) throw new WorkbenchError('CONFLICT', '成员工程已停用，请重新选择。', 409)
        }
        if (channel) {
          const removed = new Set(previous.filter(id => !settings.memberIds.includes(id)))
          if (removed.size) {
            const conversations = this.ctx.directoryRepo.list(BOT_CONVERSATION_KIND).filter(conv => conv.ownerId === existingId)
            for (const conversation of conversations) {
              const conversationId = String(conversation.id)
              if (this.ctx.busyConversations.has(conversationId)) {
                throw new WorkbenchError('CONFLICT', '频道仍在核对任务受理结果，请稍后再移除成员。', 409)
              }
              const running = this.ctx.bots.conversation(conversationId).rounds.find(round =>
                removed.has(String((round.bot as ModelRow | undefined)?.assistantId)) && !terminalJobStatus(String(round.status ?? '')))
              if ([...removed].some(id => this.ctx.delegationGuard?.isWorkingOnMatter?.(conversationId, id))) {
                throw new WorkbenchError('CONFLICT', '待移出的成员仍在处理频道事项，请先等待结果或停止该项分工。', 409)
              }
              if (running) {
                const assistant = (running.bot as ModelRow).assistantName ?? '待移出的助手'
                throw new WorkbenchError('CONFLICT', '「' + String(assistant) + '」仍有未结束的频道任务，请等待本轮结果或停止后再移除。', 409)
              }
            }
          }
          const prevChSettings = (channel.settings ?? {}) as Record<string, unknown>
          const channelRuleChanged =
            String(prevChSettings.instruction ?? '') !== String(settings.instruction ?? '')
            || String(prevChSettings.purpose ?? '') !== String(settings.purpose ?? '')
            || JSON.stringify(prevChSettings.memberDuties ?? {}) !== JSON.stringify(settings.memberDuties ?? {})
          if (this.ctx.onManualConfigSnapshot && existingId) {
            records.push(...this.ctx.onManualConfigSnapshot('channel', existingId, channel, undefined, '手工编辑频道设置与成员分工'))
          }
          catalog.channels[idx] = { ...channel, settings: { ...settings, skillComposition: prevChSettings.skillComposition }, version: (typeof channel.version === 'number' ? channel.version : 0) + 1 }
          if (channelRuleChanged && existingId) {
            stagedEvents.push(toContextEvent({
              scope: 'channel',
              channelId: existingId,
              category: 'B',
              reason: 'channel_instruction_reset',
              summary: '频道协作规则已实质重设',
            }))
          }
        } else {
          const assertCurrent = () => {
            if (loadBotCatalog(this.ctx.directoryRepo).version !== catalog.version)
              throw new WorkbenchError('CONCURRENT_CHANGE', '成员或频道已变化，请核对后再创建。', 409)
          }
          const ids = [...new Set(Object.values(settings.memberProjects))]
          if (commandOptions?.prepareProjects) await commandOptions.prepareProjects(ids, assertCurrent, pid => this.config.checkout(pid))
          else for (const pid of ids) await this.config.checkout(pid)
          assertCurrent()
          const id = newId()
          const conv = freshConversation(id, '话题 1', null)
          selectedId = String(conv.id)
          records.push({ kind: BOT_CONVERSATION_KIND, id: selectedId, payload: conv })
          catalog.channels.push({
            id,
            folderId: null,
            currentId: selectedId,
            settings,
            archived: false,
          })
        }
        break
      }

      case 'setObjectArchived': {
        checkCatalogVersion()
        const id = identifier.parse(body.id)
        const archived = z.boolean().parse(body.archived)
        const aIdx = catalog.assistants.findIndex(a => a.id === id)
        if (aIdx >= 0) {
          if (archived && catalog.assistants[aIdx].archived !== true) this.assertObjectArchivable(id, catalog)
          catalog.assistants[aIdx] = { ...catalog.assistants[aIdx], archived }
          if (archived) stagedEvents.push(toLifecycleEvent({ kind: 'assistant_archived', id }))
        } else {
          const cIdx = catalog.channels.findIndex(c => c.id === id)
          if (cIdx >= 0) {
            if (archived && catalog.channels[cIdx].archived !== true) this.assertObjectArchivable(id, catalog)
            catalog.channels[cIdx] = { ...catalog.channels[cIdx], archived }
            if (archived) stagedEvents.push(toLifecycleEvent({ kind: 'channel_archived', id }))
          } else {
            const conv = this.ctx.directoryRepo.find(BOT_CONVERSATION_KIND, id)
            if (!conv) throw new WorkbenchError('NOT_FOUND', '目标对象不存在。', 404)
            this.conversations.assertEditableConversation(conv, catalog, id, archived === false)
            if (archived) this.assertNoOpenMatter(id)
            if (archived && this.ctx.delegationGuard?.hasBlockingForConversation(id)) {
              throw new WorkbenchError('CONFLICT', '该会话关联的委派调用树仍存在在途或未核销任务，请先等待完成、中止或核销后再归档。', 409)
            }
            records.push({
              kind: BOT_CONVERSATION_KIND,
              id,
              payload: {
                ...conv,
                archived,
                ...(archived ? { grant: null } : {}),
                version: (typeof conv.version === 'number' ? conv.version : 0) + 1,
              },
            })
            if (archived) stagedEvents.push(toLifecycleEvent({ kind: 'conversation_archived', id }))
          }
        }
        break
      }

      case 'deleteArchivedAssistant': {
        checkCatalogVersion()
        const id = identifier.parse(body.id)
        const idx = catalog.assistants.findIndex(a => a.id === id)
        if (idx < 0) throw new WorkbenchError('NOT_FOUND', '助手不存在。', 404)
        if (catalog.assistants[idx].archived !== true) {
          throw new WorkbenchError('CONFLICT', '只能永久删除已归档的助手。', 409)
        }
        const ownedConvs = this.ctx.directoryRepo.list(BOT_CONVERSATION_KIND).filter(c => c.ownerId === id)
        deletedConversationIds = ownedConvs.map(c => String(c.id))
        const convIdSet = new Set(deletedConversationIds)
        const ownedJobs = this.ctx.jobLedger.listJobs()
          .filter(row => convIdSet.has(String((row.bot as ModelRow | undefined)?.conversationId ?? '')))
          .map(recordedJob)
        for (const cid of deletedConversationIds) {
          if (this.ctx.busyConversations.has(cid)) {
            throw new WorkbenchError('CONFLICT', '助手名下仍有未结束的任务轮次，无法删除。', 409)
          }
        }
        if (ownedJobs.some(r => !terminalJobStatus(String(r.status ?? '')))) {
          throw new WorkbenchError('CONFLICT', '助手名下仍有未结束的任务轮次，无法删除。', 409)
        }
        if (this.ctx.delegationGuard?.hasBlockingForAssistant(id)) {
          throw new WorkbenchError('CONFLICT', '该助手仍存在在途或未核销的跨 Bot 委派任务，请先等待完成、中止或核销后再删除。', 409)
        }
        catalog.assistants.splice(idx, 1)
        const roundIds = ownedJobs.map(r => String(r.id))
        deletedJobEventIds = roundIds
        for (const cid of deletedConversationIds) {
          records.push({ kind: BOT_CONVERSATION_KIND, id: cid, payload: null })
          records.push({ kind: 'botConversationSession', id: cid, payload: null })
        }
        for (const rid of roundIds) {
          records.push({ kind: 'job', id: rid, payload: null })
          records.push({ kind: 'botAttentionReviewed', id: rid, payload: null })
          records.push({ kind: 'botEvidence', id: rid, payload: null })
        }
        // GAP-06c / FR-31: Remove queued notes, personal memory options, journal & suppression fingerprints
        // while preserving project files and local host session files on disk.
        for (const note of this.ctx.directoryRepo.list(BOT_QUEUED_NOTE_KIND)) {
          if (note.targetKind === 'conversation' && convIdSet.has(String(note.targetId ?? ''))) {
            records.push({ kind: BOT_QUEUED_NOTE_KIND, id: String(note.id), payload: null })
          }
        }
        for (const jRow of this.ctx.memoryRepo.list(BOT_MEMORY_JOURNAL_KIND)) {
          if (jRow.ownerId === id && typeof jRow.id === 'string') {
            records.push({ kind: BOT_MEMORY_JOURNAL_KIND, id: jRow.id, payload: null })
          }
        }
        records.push({ kind: BOT_OPTIONS_KIND, id, payload: null })
        this.ctx.memoryFacts?.clearSuppressions('personal', id)
        stagedEvents.push(toLifecycleEvent({ kind: 'assistant_deleted', id, conversationIds: deletedConversationIds }))
        break
      }

      case 'deleteArchivedChannel': {
        z.int().nonnegative().parse(body.version)
        checkCatalogVersion()
        const id = identifier.parse(body.id)
        const idx = catalog.channels.findIndex(channel => channel.id === id)
        if (idx < 0) throw new WorkbenchError('NOT_FOUND', '频道不存在。', 404)
        if (catalog.channels[idx].archived !== true) {
          throw new WorkbenchError('CONFLICT', '只能永久删除已归档的频道。', 409)
        }
        const conversations = this.ctx.directoryRepo.list(BOT_CONVERSATION_KIND)
          .filter(row => row.ownerId === id).map(row => String(row.id))
        const deletion = this.planConversationDeletion(conversations, '这个频道')
        catalog.channels.splice(idx, 1)
        records.push(...deletion.records)
        deletedConversationIds = conversations
        deletedJobEventIds = deletion.roundIds
        break
      }

      case 'saveFolder': {
        checkCatalogVersion()
        const name = z.string().trim().min(1).max(64).parse(body.name)
        const folderId = typeof body.id === 'string' ? identifier.parse(body.id) : null
        if (catalog.folders.some(f => f.id !== folderId && String(f.name ?? '').toLowerCase() === name.toLowerCase())) {
          throw new WorkbenchError('CONFLICT', '已有同名文件夹。', 409)
        }
        if (folderId) {
          const idx = catalog.folders.findIndex(f => f.id === folderId)
          if (idx < 0) throw new WorkbenchError('NOT_FOUND', '文件夹不存在。', 404)
          catalog.folders[idx] = { ...catalog.folders[idx], name }
        } else {
          catalog.folders.push({ id: newId(), name, collapsed: false })
        }
        break
      }

      case 'foldFolder': {
        checkCatalogVersion()
        const folderId = identifier.parse(body.id)
        const collapsed = z.boolean().parse(body.collapsed)
        const idx = catalog.folders.findIndex(f => f.id === folderId)
        if (idx < 0) throw new WorkbenchError('NOT_FOUND', '文件夹不存在。', 404)
        catalog.folders[idx] = { ...catalog.folders[idx], collapsed }
        break
      }

      case 'deleteFolder': {
        checkCatalogVersion()
        const folderId = identifier.parse(body.id)
        catalog.folders = catalog.folders.filter(f => f.id !== folderId)
        catalog.assistants = catalog.assistants.map(a => (a.folderId === folderId ? { ...a, folderId: null } : a))
        catalog.channels = catalog.channels.map(c => (c.folderId === folderId ? { ...c, folderId: null } : c))
        break
      }

      case 'move': {
        checkCatalogVersion()
        const id = identifier.parse(body.id)
        const folderId = body.folderId === null ? null : identifier.parse(body.folderId)
        if (folderId && !catalog.folders.some(f => f.id === folderId)) {
          throw new WorkbenchError('NOT_FOUND', '目标文件夹不存在。', 404)
        }
        const aIdx = catalog.assistants.findIndex(a => a.id === id)
        if (aIdx >= 0) {
          catalog.assistants[aIdx] = { ...catalog.assistants[aIdx], folderId }
        } else {
          const cIdx = catalog.channels.findIndex(c => c.id === id)
          if (cIdx < 0) throw new WorkbenchError('NOT_FOUND', '助手或频道不存在。', 404)
          catalog.channels[cIdx] = { ...catalog.channels[cIdx], folderId }
        }
        break
      }

      case 'newConversation': {
        checkCatalogVersion()
        const ownerId = identifier.parse(body.ownerId)
        const assistant = catalog.assistants.find(a => a.id === ownerId)
        const channelIdx = catalog.channels.findIndex(c => c.id === ownerId)
        if (assistant) {
          if (assistant.archived === true) throw new WorkbenchError('CONFLICT', '请先恢复已归档助手。', 409)
          const options = parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, ownerId))
          const conv = freshAssistantConversation(assistant, options)
          if (commandOptions?.capPermission === 'requestEdit' && options.permission === 'fullAccess') {
            conv.permission = 'requestEdit'
            conv.downgradedFromFullAccess = true
            conv.runOverrides = ['permission']
          }
          const binding = options.projectBinding
          if (binding.enabled && binding.projectId) {
            const projectId = binding.projectId
            try {
              conv.checkout = await this.config.checkout(projectId)
            } catch (cause) {
              const project = this.ctx.workbench.catalog().projects.find(item => item.id === projectId)
              conv.unavailableProject = {
                id: projectId, name: project?.name ?? projectId,
                reason: cause instanceof WorkbenchError ? cause.message : '绑定项目当前无法核对。',
              }
            }
            const current = parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, ownerId))
            if (current.revision !== options.revision || loadBotCatalog(this.ctx.directoryRepo).version !== catalog.version) {
              throw new WorkbenchError('CONCURRENT_CHANGE', '助手配置已变化，请重新创建会话。', 409)
            }
          }
          selectedId = String(conv.id)
          records.push({ kind: BOT_CONVERSATION_KIND, id: selectedId, payload: conv })
        } else if (channelIdx >= 0) {
          const channel = catalog.channels[channelIdx]
          if (channel.archived === true) throw new WorkbenchError('CONFLICT', '请先恢复已归档频道。', 409)
          // Resolve the requested project before touching the old topic, then re-read the catalog.
          const mobile = commandOptions?.capPermission === 'requestEdit'
          const checkout = mobile ? await this.config.checkout(identifier.parse(body.projectId)) : null
          if (mobile && (!checkout || (channel.currentId ?? null) !== body.previousId ||
              loadBotCatalog(this.ctx.directoryRepo).version !== catalog.version)) {
            throw new WorkbenchError('CONCURRENT_CHANGE', '工程或当前话题已变化，请刷新后再试。', 409)
          }
          const oldId = typeof channel.currentId === 'string' ? channel.currentId : null
          if (oldId) {
            const old = this.ctx.directoryRepo.find(BOT_CONVERSATION_KIND, oldId)
            if (old) {
              this.assertNoOpenMatter(oldId)
              this.conversations.assertEditableConversation(old, catalog, oldId, true)
              if (this.ctx.delegationGuard?.hasBlockingForConversation(oldId)) {
                throw new WorkbenchError('CONFLICT', '旧对话还有在途或待核对的委派，暂不能开始新对话。', 409)
              }
              records.push({
                kind: BOT_CONVERSATION_KIND,
                id: oldId,
                payload: { ...old, archived: true, version: (typeof old.version === 'number' ? old.version : 0) + 1 },
              })
            }
          }
          const count = this.ctx.directoryRepo.list(BOT_CONVERSATION_KIND).filter(c => c.ownerId === ownerId).length
          const conv = freshConversation(ownerId, `话题 ${count + 1}`, null)
          selectedId = String(conv.id)
          if (mobile) {
            conv.checkout = checkout
            conv.permission = body.permission==='readOnly'?'readOnly':'requestEdit'
          }
          catalog.channels[channelIdx] = { ...channel, currentId: selectedId }
          records.push({ kind: BOT_CONVERSATION_KIND, id: selectedId, payload: conv })
        } else {
          throw new WorkbenchError('NOT_FOUND', '助手或频道不存在。', 404)
        }
        break
      }

      case 'deleteArchivedConversation': {
        checkCatalogVersion()
        const id = opaqueId.parse(body.id)
        const version = z.int().nonnegative().parse(body.conversationVersion)
        const conv = this.ctx.directoryRepo.find(BOT_CONVERSATION_KIND, id)
        if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
        if (version !== (typeof conv.version === 'number' ? conv.version : 0)) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '会话已变更。请关闭弹窗后重新选择会话。', 409)
        }
        if (conv.archived !== true || !catalog.assistants.some(bot => bot.id === conv.ownerId)) {
          throw new WorkbenchError('CONFLICT', '只能永久删除已归档的助手单聊。', 409)
        }
        if (this.ctx.delegationGuard?.hasBlockingForConversation(id)) {
          throw new WorkbenchError('CONFLICT', '该会话关联的委派调用树仍存在在途或未核销任务，请先等待完成、中止或核销后再删除。', 409)
        }
        const deletion = this.planConversationDeletion([id], '这段会话')
        records.push(...deletion.records)
        deletedConversationIds = [id]
        deletedJobEventIds = deletion.roundIds
        break
      }

      default:
        throw new WorkbenchError('NOT_IMPLEMENTED', `不支持的 Bot 操作：${action || 'unknown'}`, 501)
    }

    if (creation) {
      if (!selectedId) throw new WorkbenchError('INVALID_INPUT', '创建请求没有生成初始会话。')
      records.push({ kind: BOT_CREATION_KIND, id: creation.requestId, payload: {
        id: creation.requestId,
        ...creation, selectedId, createdAt: new Date().toISOString(),
      } })
    }
    catalog.version += 1
    records.push({ kind: BOT_CATALOG_KIND, id: 'main', payload: catalog })
    if (action === 'deleteArchivedConversation') {
      const cleanupDelegations = body.cleanupDelegations === true
      for (const id of deletedConversationIds ?? []) {
        stagedEvents.push(toLifecycleEvent({ kind: 'conversation_deleted', id, cleanupDelegations }))
      }
    } else if (action === 'deleteArchivedChannel') {
      const channelId = typeof body.id === 'string' ? body.id : ''
      if (channelId) stagedEvents.push(toLifecycleEvent({ kind: 'channel_deleted', id: channelId, conversationIds: deletedConversationIds }))
      for (const id of deletedConversationIds ?? []) stagedEvents.push(toLifecycleEvent({ kind: 'conversation_deleted', id }))
    }
    if (this.ctx.unitOfWork) this.ctx.unitOfWork.commitEffects({ records, deleteJobEvents: deletedJobEventIds }, stagedEvents)
    else this.ctx.store.commitEffects({ records, deleteJobEvents: deletedJobEventIds })
    return {
      selectedId,
      ...(avatarChange ? { avatarChange: { ...avatarChange, catalogVersion: catalog.version } } : {}),
      ...(deletedConversationIds ? { deletedConversationIds } : {}),
    }
  }

  /** Handle idempotent Bot creation (`POST /api/bots/creations/:id`). */
  async create(requestId: string, body: unknown, prepareProjects?: PrepareProjects): Promise<{ selectedId: string }> {
    const rid = identifier.parse(requestId)
    const parsed = creationBodySchema.parse(body)
    const fingerprint = sha256(JSON.stringify(parsed))
    const existing = this.ctx.directoryRepo.find(BOT_CREATION_KIND, rid)
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new WorkbenchError('CONFLICT', '创建请求标识已用于不同的 Bot 对象。', 409)
      }
      return { selectedId: String(existing.selectedId ?? '') }
    }
    if (parsed.action === 'saveAssistant') await prepareProjects?.([], () => {}, pid => this.config.checkout(pid))
    const result = await this.command(parsed, { requestId: rid, fingerprint }, { prepareProjects })
    return { selectedId: String(result.selectedId) }
  }

  /** Plan permanent deletion tombstones for conversations and their dependent rounds/notes/canvases. */
  planConversationDeletion(ids: string[], subject: string) {
    const conversationIds = new Set(ids)
    const jobs = this.ctx.jobLedger.listJobs()
    const rounds = jobs.filter(row => conversationIds.has(String((row.bot as ModelRow | undefined)?.conversationId))).map(recordedJob)
    const notes = this.ctx.directoryRepo.list(BOT_QUEUED_NOTE_KIND)
      .filter(note => note.targetKind === 'conversation' && conversationIds.has(String(note.targetId)))
    if (ids.some(id => this.ctx.busyConversations.has(id)) || rounds.some(round => {
      const status = String(round.status ?? '')
      return !terminalJobStatus(status) || (['interrupted', 'recoveryRequired'].includes(status)
        && !this.ctx.directoryRepo.has('botAttentionReviewed', String(round.id)))
    }) || notes.some(note => ['queued', 'readyToSend', 'unconsumed_retained'].includes(String(note.status)))) {
      throw new WorkbenchError('CONFLICT', subject + '仍有待处理任务，请处理后再删除。', 409)
    }

    const roundIds = new Set(rounds.map(round => String(round.id)))
    const refersToRound = (details: unknown) => {
      const reference = (details as ModelRow | undefined)?.reference as ModelRow | undefined
      return typeof reference?.roundId === 'string' && roundIds.has(reference.roundId)
    }
    if (roundIds.size && (
      this.ctx.directoryRepo.list(BOT_CONVERSATION_KIND).some(row => !conversationIds.has(String(row.id)) && refersToRound(row.draft)) ||
      jobs.some(row => !roundIds.has(String(row.id)) && refersToRound(row.bot))
    )) {
      throw new WorkbenchError('CONFLICT', subject + '仍被其他会话引用，无法删除。', 409)
    }

    return {
      roundIds: [...roundIds],
      records: [
        ...ids.flatMap(id => [
          { kind: BOT_CONVERSATION_KIND, id, payload: null },
          { kind: 'botConversationSession', id, payload: null },
        ]),
        ...Array.from(roundIds, id => [
          { kind: 'job', id, payload: null },
          { kind: 'botAttentionReviewed', id, payload: null },
          { kind: 'botEvidence', id, payload: null },
        ]).flat(),
        ...notes.map(note => ({ kind: BOT_QUEUED_NOTE_KIND, id: String(note.id), payload: null })),
        ...this.ctx.directoryRepo.list('botChannelMatter').filter(m => conversationIds.has(String(m.conversationId)))
          .map(m => ({ kind: 'botChannelMatter', id: String(m.id), payload: null })),
        ...new BotCanvasSnapshotRepository(this.ctx.store).deletionRecordsForConversations(conversationIds),
      ],
    }
  }

  /** Summarize channels and conversations affected by archiving an assistant/channel. */
  archiveImpact(id: string) {
    return this.collectArchiveImpact(identifier.parse(id), loadBotCatalog(this.ctx.directoryRepo))
  }

  collectArchiveImpact(targetId: string, catalog: StoredCatalog) {
    const isAssistant = catalog.assistants.some(bot => bot.id === targetId)
    const channels: [string, string][] = []
    const defaultFor: [string, string][] = []
    for (const channel of catalog.channels) {
      const settings = (channel.settings ?? {}) as ModelRow
      const name = String(settings.name ?? channel.id)
      if (Array.isArray(settings.memberIds) && settings.memberIds.includes(targetId)) channels.push([String(channel.id), name])
      if (channel.archived !== true && settings.defaultAssistantId === targetId) defaultFor.push([String(channel.id), name])
    }

    const owned = new Set(this.ctx.directoryRepo.list(BOT_CONVERSATION_KIND)
      .filter(conversation => conversation.ownerId === targetId).map(conversation => String(conversation.id)))
    const blocked = new Set<string>()
    for (const [id, assistantId] of this.ctx.busyConversations) {
      if (owned.has(id) || (isAssistant && assistantId === targetId)) blocked.add(id)
    }
    for (const row of this.ctx.jobLedger.listJobs()) {
      const job = recordedJob(row)
      if (terminalJobStatus(String(job.status ?? ''))) continue
      const bot = job.bot as ModelRow | undefined
      const conversationId = bot?.conversationId
      if (typeof conversationId === 'string' && (owned.has(conversationId) || (isAssistant && bot?.assistantId === targetId))) {
        blocked.add(conversationId)
      }
    }
    return { channels, defaultFor, conversations: [...blocked] }
  }

  private assertNoOpenMatter(id: string) {
    if (this.ctx.delegationGuard?.hasOpenMatters?.(id)) {
      throw new WorkbenchError('CONFLICT', '请先办结或终止未结事项，期间可在原对话另建事项。', 409, { reason: 'openMatters', conversationId: id })
    }
  }

  assertObjectArchivable(id: string, catalog: StoredCatalog) {
    if (catalog.channels.some(c => c.id === id)) {
      for (const row of this.ctx.directoryRepo.list(BOT_CONVERSATION_KIND)) {
        if (row.ownerId !== id) continue
        this.assertNoOpenMatter(String(row.id))
        if (this.ctx.delegationGuard?.hasBlockingForConversation(String(row.id))) {
          throw new WorkbenchError('CONFLICT', '频道仍有在途或待核对的委派。', 409)
        }
      }
    }
    const impact = this.collectArchiveImpact(id, catalog)
    if (impact.defaultFor.length) {
      throw new WorkbenchError('CONFLICT', '请先为受影响的在用频道更换默认助手。', 409)
    }
    if (impact.conversations.length) {
      throw new WorkbenchError('CONFLICT', '仍有待核对或未结束的任务，请查看原对话后再归档。', 409)
    }
    if (this.ctx.delegationGuard?.hasBlockingForAssistant(id)) {
      throw new WorkbenchError('CONFLICT', '该助手仍存在在途或未核销的跨 Bot 委派任务，请先等待完成、中止或核销后再归档。', 409)
    }
  }
}
