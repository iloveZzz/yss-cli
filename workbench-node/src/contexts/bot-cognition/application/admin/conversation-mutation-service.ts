import { memoryContext } from './memory-context.js'
import { contextMode } from '../rounds/memory-selection.js'
import { TaskResultCache } from '../../infrastructure/task-result-cache.js'
import { hasPendingChatWork, needsRecovery, needsResultReview } from '../chat-history.js'
import { channelRequests } from '../rounds/channel-continuation.js'
import { intakeList } from '../rounds/channel-intake.js'
import { defaultPermission, recordPermissionChange } from '../task-access.js'
import { z } from 'zod'
import { BOT_SESSION_KIND } from '../bot-context-sync.js'
import { BOT_HOME_SELECTION_KIND, BotHomeWorkspaceRepository } from '../../infrastructure/home-workspace-repository.js'
import { BotCanvasSnapshotRepository } from '../../infrastructure/canvas-snapshot-repository.js'
import { BOT_QUEUED_NOTE_KIND } from '../../infrastructure/bot-queued-notes.js'
import { assertRuntimeNotRetired, isLegacyReadOnlyHost, getDefaultAgentRuntimeRegistry } from '../../../agent-runtime/index.js'
import {
  computeBranchGuiControlConfig,
  sanitizeConversationGuiControlConfig,
} from '../../../execution-sandbox/index.js'
import {
  conversationGuiControlConfigSchema,
  type ConversationGuiControlConfig,
} from '../../../../protocol/contracts/gui-control.js'
import { conversationPermission } from '../../../../protocol/contracts/bot-access.js'
import { terminalJobStatus } from '../../../../kernel/storage/history.js'
import { applyDefaults, childOverrides, different, hasContext, projectOf, resolveOverrides, runInheritance, targetOf } from './run-inheritance.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import {
  BOT_CONVERSATION_KIND,
  BOT_OPTIONS_KIND,
  botRuntimeSchema,
  extractRoundReplyText,
  freshConversation,
  loadBotCatalog,
  parseOptions,
  runSettingsChangeSchema,
  toLifecycleEvent,
  type LocalBotsAdminContext,
  type StoredCatalog,
} from './admin-types-and-options.js'
import type { AssistantConfigService } from './assistant-config-service.js'

function inheritedLegacyScope(conv: ModelRow) {
  return isLegacyReadOnlyHost(String((conv.runtime as ModelRow | undefined)?.host)) &&
    Boolean(conv.branchSource || conv.handoffSource || conv.handoffSummary ||
      (Array.isArray(conv.branchHistory) && conv.branchHistory.length))
}

/**
 * Handles conversation-level mutations (`saveConversation`, `branchConversation`, `setRuntime`,
 * `setCheckout`, `setRunSettings`, `grantEdit`, `revokeEdit`) and conversation editability guards.
 */
export class ConversationMutationService {
  constructor(
    private readonly ctx: LocalBotsAdminContext,
    private readonly config: AssistantConfigService,
  ) {}

  private resetHandoff(id:string) {
    const memory = this.ctx.memoryRepo
    const attempts = memory.list('botHandoffAttempt').filter(row=>row.cid===id)
    if (attempts.some(row=>!['ready','failed','stopped'].includes(String(row.phase))))
      throw new WorkbenchError('CONFLICT','请先停止交接整理再切换上下文。',409)
    return [
      ...attempts.map(row=>({kind:'botHandoffAttempt',id:String(row.id),payload:null})),
      ...memory.list('botHandoffDraft').filter(row=>row.sourceConversationId===id)
        .flatMap(row=>['botHandoffEdit',...(row.status === 'confirmed' ? [] : ['botHandoffDraft'])]
          .map(kind=>({kind,id:String(row.id),payload:null}))),
    ]
  }

  assertEditableConversation(conv: ModelRow, catalog: StoredCatalog, id: string, allowUnarchive = false) {
    if (conv.temporaryClosed) throw new WorkbenchError('FORBIDDEN', '已退出的临时话题仅供回看。', 403)
    if (this.ctx.busyConversations.has(id)) {
      throw new WorkbenchError('CONFLICT', '原请求仍在核对受理结果。', 409)
    }
    const owner = [...catalog.assistants, ...catalog.channels].find(item => item.id === conv.ownerId)
    if (owner?.archived === true) {
      throw new WorkbenchError('CONFLICT', '对象已归档，只能回看历史。', 409)
    }
    if (conv.archived === true && !allowUnarchive) {
      throw new WorkbenchError('CONFLICT', '历史对话只读。', 409)
    }
    const { rounds } = this.ctx.bots.conversation(id)
    if (rounds.some(round => !terminalJobStatus(String(round.status ?? '')))) {
      throw new WorkbenchError('CONFLICT', '当前任务结果尚未明确。', 409)
    }
    return rounds
  }

  assertCheckoutChange(conv: ModelRow, catalog: StoredCatalog, id: string, projectId: string | null, allowUnbind = false) {
    const rounds = this.assertEditableConversation(conv, catalog, id)
    if (!allowUnbind && projectId === null && catalog.channels.some(channel => channel.id === conv.ownerId)) {
      throw new WorkbenchError('CONFLICT', '请选择要绑定的登记项目。', 409)
    }
    if (projectId && !conv.checkout && !conv.unavailableProject && catalog.channels.some(c => c.id === conv.ownerId)) return rounds
    if ((rounds.length || inheritedLegacyScope(conv) || this.ctx.delegationGuard?.hasOpenMatters?.(id)) && projectId !== ((conv.checkout as ModelRow | null)?.projectId ?? null)) {
      throw new WorkbenchError('CONFLICT', '本段已经受理任务，换项目请开始新会话。', 409)
    }
    return rounds
  }

  resolveRecipient(catalog: StoredCatalog, conv: ModelRow, namedAssistantId?: string | null): ModelRow {
    const channel = catalog.channels.find(item => item.id === conv.ownerId)
    if (channel) {
      if (channel.archived === true) throw new WorkbenchError('CONFLICT', '频道已归档。', 409)
      const chSettings = (channel.settings ?? {}) as ModelRow
      const memberIds = Array.isArray(chSettings.memberIds) ? chSettings.memberIds.map(String) : []
      const targetId = namedAssistantId || (typeof chSettings.defaultAssistantId === 'string' ? chSettings.defaultAssistantId : '')
      if (!targetId || !memberIds.includes(targetId)) {
        throw new WorkbenchError('CONFLICT', '接手助手不在当前频道成员中。', 409)
      }
      const bot = catalog.assistants.find(item => item.id === targetId && item.archived !== true)
      if (!bot) throw new WorkbenchError('CONFLICT', '接手助手不存在或已归档。', 409)
      return bot
    }
    const bot = catalog.assistants.find(item => item.id === conv.ownerId && item.archived !== true)
    if (!bot) throw new WorkbenchError('CONFLICT', '所属助手不存在或已归档。', 409)
    return bot
  }

  /**
   * Handle conversation-scoped actions on `POST /api/bots`.
   * Returns the updated conversation view if handled, or `null` if `action` belongs to catalog lifecycle.
   */
  async handleCommand(
    action: string,
    body: Record<string, unknown>,
    catalog: StoredCatalog,
  ): Promise<Record<string, unknown> | null> {
    switch (action) {
      case 'memoryContext': return memoryContext(this.ctx, catalog, body)
      case 'changeContext': return this.changeContext(body, catalog)
      case 'removeChatRound':
      case 'clearChatHistory':
        return this.cleanHistory(body, catalog)
      case 'saveConversation':
        return this.saveConversation(body, catalog)
      case 'branchConversation':
        return this.branchConversation(body, catalog)
      case 'setRuntime':
        return this.setRuntime(body, catalog)
      case 'setCheckout':
        return this.setCheckout(body, catalog)
      case 'syncRunSettings':
        return this.syncRunSettings(body, catalog)
      case 'setRunSettings':
        return this.setRunSettings(body, catalog)
      case 'grantEdit':
        throw new WorkbenchError('CONFLICT', '请在运行设置选择权限。「先询问」会在首次写入前请求确认。', 409)
      case 'revokeEdit':
        return this.revokeEdit(body, catalog)
      default:
        return null
    }
  }

  private changeContext(body: ModelRow, catalog: StoredCatalog) {
    const { id, version, mode, draftVersion, discard } = z.strictObject({
      action: z.literal('changeContext'), id: opaqueId, version: z.int().nonnegative(),
      draftVersion: z.int().nonnegative(), mode: z.enum(['auto', 'lean', 'temporary', 'exit', 'fresh']),
      discard: z.boolean().optional(),
    }).parse(body)
    const { directoryRepo, bots, delegationGuard, store } = this.ctx
    const conv = directoryRepo.findForWrite(BOT_CONVERSATION_KIND, id)
    if (!conv || conv.delegationIsolated || conv.unavailableProject || conv.temporaryClosed ||
        !catalog.assistants.some(a => a.id === conv.ownerId && !a.archived))
      throw new WorkbenchError('FORBIDDEN', '仅可操作当前可用的普通单聊。', 403)
    if (mode !== 'exit' && isLegacyReadOnlyHost(String((conv.runtime as ModelRow | undefined)?.host)))
      throw new WorkbenchError('FORBIDDEN', '只读宿主不支持切换话题模式。', 403)
    const temporary = contextMode(conv) === 'temporary'
    if (temporary !== (mode === 'exit') || (mode !== 'fresh' && mode !== 'exit' &&
        directoryRepo.find(BOT_SESSION_KIND, id)?.invalidatedNeedsFresh))
      throw new WorkbenchError('FORBIDDEN', '话题不可切换，请返回原话题或新建干净话题。', 403)
    const rounds = this.assertEditableConversation(conv, catalog, id)
    const view = bots.conversation(id)
    const draft = view.conversation.draft as ModelRow
    if (version !== conv.version || draftVersion !== draft.version)
      throw new WorkbenchError('CONCURRENT_CHANGE', '话题或草稿已变化，请重新核对。', 409)
    if (this.hasQueue(id) || hasPendingChatWork(directoryRepo, conv) || delegationGuard?.hasOpenMatters?.(id) ||
        delegationGuard?.hasBlockingForConversation(id) || rounds.some(r => needsRecovery(r) || needsResultReview(directoryRepo, r)) ||
        (view.handoffDraft as ModelRow | null)?.status === 'handoffDrafting')
      throw new WorkbenchError('CONFLICT', '请先处理排队、待答、交接或待核实的执行回执。', 409)
    if (mode === 'fresh' || mode === 'temporary') {
      const child = freshConversation(String(conv.ownerId), mode === 'temporary' ? '临时话题' : '新话题', conv.runtime)
      Object.assign(child, { checkout: conv.checkout, permission: conv.permission, sandboxMode: conv.sandboxMode,
        guiControl: conv.guiControl, contextMode: mode === 'temporary' ? mode : 'auto',
        ...(mode === 'temporary' ? { temporaryOrigin: id } : {}) })
      // A blank topic has no history to prevent implicit rebinding on its first send.
      const opts = parseOptions(directoryRepo.find(BOT_OPTIONS_KIND, String(conv.ownerId)))
      const overrides = new Set(childOverrides(conv, child, opts))
      overrides.add('project')
      overrides.add('runtime')
      child.runOverrides = [...overrides]
      directoryRepo.save(BOT_CONVERSATION_KIND, String(child.id), child)
      return { selectedId: child.id }
    }
    const refs = Array.isArray(draft.composerReferences) ? draft.composerReferences : []
    const next = { ...conv, version: version + 1 }
    if (mode === 'exit') {
      if (!discard && (draft.text || refs.length || draft.reference || (Array.isArray(draft.images) && draft.images.length)))
        throw new WorkbenchError('CONFLICT', '临时草稿尚未发送，请继续编辑或确认放弃。', 409)
      Object.assign(next, { archived: true, temporaryClosed: true, grant: null, draft: {
        version: draftVersion + 1, text: '', reference: null, images: [], expectedDelivery: [], composerReferences: [],
      } })
    } else {
      if (refs.some(r => r.kind === 'ignore_memory'))
        throw new WorkbenchError('CONFLICT', '请先移除草稿中的单轮忽略。', 409)
      Object.assign(next, { contextMode: mode })
    }
    store.commitEffects({ guards: [{ kind: BOT_CONVERSATION_KIND, id, expectedVersion: version }],
      records: [{ kind: BOT_CONVERSATION_KIND, id, payload: next }] })
    return { selectedId: mode === 'exit' ? conv.temporaryOrigin : id }
  }

  private cleanHistory(body: Record<string, unknown>, catalog: StoredCatalog) {
    const command = z.discriminatedUnion('action', [
      z.strictObject({ action: z.literal('removeChatRound'), id: opaqueId, roundId: opaqueId }),
      z.strictObject({ action: z.literal('clearChatHistory'), id: opaqueId, version: z.int().nonnegative(),
        historyRevision: z.string().length(64) }),
    ]).parse(body)
    const { id } = command
    const { directoryRepo, store, bots, delegationGuard } = this.ctx
    const conv = directoryRepo.findForWrite(BOT_CONVERSATION_KIND, id)
    const owner = [...catalog.assistants, ...catalog.channels].find(o => o.id === conv?.ownerId)
    if (!conv || !owner || conv.archived || owner.archived || conv.delegationIsolated ||
        directoryRepo.findForWrite(BOT_SESSION_KIND, id)?.invalidatedNeedsFresh)
      throw new WorkbenchError('FORBIDDEN', '仅可清理当前可编辑的话题。', 403)

    const view = bots.conversation(id)
    const visibility = (job: ModelRow, cleared: boolean) => ({
      kind: 'botChatVisibility', id: String(job.id),
      payload: { id: job.id, bot: { conversationId: id }, at: String(job.createdAt ?? job.updatedAt ?? ''), cleared },
    })
    if (command.action === 'removeChatRound') {
      // This action does not change the topic or the in-flight run's version.
      const existing = directoryRepo.findForWrite('botChatVisibility', command.roundId)
      if ((existing?.bot as ModelRow)?.conversationId === id) return view
      const target = view.rounds.find(r => r.id === command.roundId)
      if (!target || target.kind !== 'botRound' || (target.bot as ModelRow)?.conversationId !== id)
        throw new WorkbenchError('NOT_FOUND', '当前话题没有这轮对话。', 404)
      if (!terminalJobStatus(String(target.status)) || needsRecovery(target) || needsResultReview(directoryRepo, target))
        throw new WorkbenchError('CONFLICT', '请等待本轮结束并核实执行结果后再移除。', 409)
      store.commitEffects({ records: [visibility(target, false)] })
      return bots.conversation(id)
    }

    if ((conv.version ?? 0) !== command.version || view.historyRevision !== command.historyRevision)
      throw new WorkbenchError('CONCURRENT_CHANGE', '话题已有新消息或记录已变化，请刷新后重新确认。', 409)
    this.assertEditableConversation(conv, catalog, id)
    if (view.rounds.some(needsRecovery))
      throw new WorkbenchError('CONFLICT', '还有文件恢复或 Git 操作未处理完成。', 409)
    if (view.rounds.some(r => needsResultReview(directoryRepo, r)))
      throw new WorkbenchError('CONFLICT', '还有待核实的执行结果，请先核对原轮回执。', 409)
    if (this.hasQueue(id) || hasPendingChatWork(directoryRepo, conv) || delegationGuard?.hasOpenMatters?.(id) || delegationGuard?.hasBlockingForConversation(id) ||
        (view.handoffDraft as ModelRow | null)?.status === 'handoffDrafting')
      throw new WorkbenchError('CONFLICT', '请先处理排队消息、交接或协作事项。', 409)
    const inbox = channelRequests(intakeList(directoryRepo, id, conv.contextStart), {
      conversation: view.conversation, rounds: view.rounds,
      structuredInputs: view.structuredInputs as ModelRow[], unreviewedRoundIds: [],
    })
    if (inbox.intakes.length)
      throw new WorkbenchError('CONFLICT', '频道有未处理的消息，请处理后再清空。', 409)
    const draft = view.conversation.draft as ModelRow
    const drafts = [draft, ...Object.values((view.conversation.matterDrafts ?? {}) as Record<string, ModelRow>)]
    if (drafts.some(r => r.reference || r.continuation || r.prepared || r.intakeId ||
        [r.images, r.composerReferences].some(v => Array.isArray(v) && v.length)))
      throw new WorkbenchError('CONFLICT', '请先处理草稿中的引用、附件或续办内容，普通文字草稿会保留。', 409)

    // Reset the host binding and the visible history in one transaction. Keep the
    // ledger, evidence, receipts and checkout intact. Never revive a consumed draft.
    const now = new Date().toISOString()
    const next = {
      ...conv, version: command.version + 1, contextStart: now, chatReset: now, grant: null,
      draft: { ...draft, version: Number(draft.version ?? 0) + 1 },
      matterDrafts: view.conversation.matterDrafts,
      branchSource: null, branchHistory: [], handoffSource: null, handoffSummary: null,
      handoffSections: null, handoffRemarkLength: null, handoffPhoneRule: null,
    }
    store.commitEffects({
      guards: [{ kind: BOT_CONVERSATION_KIND, id, expectedVersion: command.version }],
      records: [
        ...this.resetHandoff(id),
        ...view.rounds.map(job => visibility(job, true)),
        ...view.rounds.map(job => ({ kind:'botTaskContext', id:String(job.id), payload:null })),
        { kind: BOT_CONVERSATION_KIND, id, payload: next },
        { kind: BOT_SESSION_KIND, id, payload: null },
      ],
    })
    new TaskResultCache(store.directory).sweep({ drop: new Set(view.rounds.map(job => String(job.id))) })
    return bots.conversation(id)
  }

  private saveConversation(body: Record<string, unknown>, catalog: StoredCatalog): Record<string, unknown> {
    const id = opaqueId.parse(body.id)
    const conv = this.ctx.directoryRepo.find(BOT_CONVERSATION_KIND, id)
    if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
    const currentVersion = typeof conv.version === 'number' ? conv.version : 0
    if (typeof body.version === 'number' && body.version !== currentVersion) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '对话已变更，请刷新后重试。', 409)
    }
    if (catalog.channels.some(c => c.id === conv.ownerId)) {
      throw new WorkbenchError('INVALID_INPUT', '请从频道设置开始新对话。')
    }
    const title = z.string().trim().min(1).max(256).parse(body.title)
    const archived = typeof body.archived === 'boolean' ? body.archived : conv.archived === true
    if (archived && conv.contextMode === 'temporary')
      throw new WorkbenchError('CONFLICT', '请从记忆与上下文返回原话题，确认是否放弃临时草稿。', 409)
    const hasPinned = typeof body.pinned === 'boolean'
    const pinned = archived ? false : (hasPinned ? Boolean(body.pinned) : conv.pinned === true)
    const pinnedAt = pinned
      ? (conv.pinned === true && typeof conv.pinnedAt === 'string' ? conv.pinnedAt : new Date().toISOString())
      : null
    const isManualRename = title !== conv.title || (!hasPinned && archived === (conv.archived === true))
    this.assertEditableConversation(conv, catalog, id, archived === false)
    if (archived && this.ctx.delegationGuard?.hasBlockingForConversation(id)) {
      throw new WorkbenchError('CONFLICT', '该会话关联的委派调用树仍存在在途或未核销任务，请先等待完成、中止或核销后再归档。', 409)
    }
    const updatedConv: ModelRow = {
      ...conv,
      title,
      ...(isManualRename ? { titleSource: 'manual' } : {}),
      archived,
      pinned,
      pinnedAt,
      ...(archived ? { grant: null } : {}),
      version: currentVersion + 1,
    }
    const convEvents = archived && conv.archived !== true ? [toLifecycleEvent({ kind: 'conversation_archived', id })] : []
    if (this.ctx.unitOfWork && convEvents.length > 0) {
      this.ctx.unitOfWork.commitEffects({ records: [{ kind: BOT_CONVERSATION_KIND, id, payload: updatedConv }] }, convEvents)
    } else {
      this.ctx.directoryRepo.save(BOT_CONVERSATION_KIND, id, updatedConv)
    }
    return this.ctx.bots.conversation(id)
  }

  private branchConversation(body: Record<string, unknown>, catalog: StoredCatalog): Record<string, unknown> {
    const id = opaqueId.parse(body.id)
    const roundId = opaqueId.parse(body.roundId)
    const conv = this.ctx.directoryRepo.find(BOT_CONVERSATION_KIND, id)
    if (!conv) throw new WorkbenchError('NOT_FOUND', '原话题不存在。', 404)
    const assistant = catalog.assistants.find(a => a.id === conv.ownerId)
    if (!assistant) {
      throw new WorkbenchError('INVALID_INPUT', '仅支持从助手独立话题分支到新话题。')
    }
    if (assistant.archived === true) {
      throw new WorkbenchError('CONFLICT', '请先恢复已归档助手后再分支话题。', 409)
    }
    if (conv.contextMode === 'temporary') throw new WorkbenchError('FORBIDDEN', '临时话题不能创建分支。', 403)
    const sourceSession = this.ctx.directoryRepo.find(BOT_SESSION_KIND, id)
    if (sourceSession?.invalidatedNeedsFresh === true) {
      throw new WorkbenchError('FORBIDDEN', '当前话题上下文已失效，无法从中分支，请新建干净话题继续。', 403)
    }
    const rounds = this.ctx.bots.conversation(id).rounds
      .filter(row => {
        const status = String(row.status ?? '')
        return status !== 'queued' && status !== 'draft' && (row.bot as ModelRow)?.contextStart === conv.contextStart
      })
    const targetIndex = rounds.findIndex(row => String(row.id) === roundId)
    if (targetIndex < 0) {
      throw new WorkbenchError('NOT_FOUND', '指定的分支轮次不存在于当前话题中。', 404)
    }
    const priorBranchHistory = !conv.contextStart && Array.isArray(conv.branchHistory)
      ? (conv.branchHistory as ModelRow[]).filter(item => item && typeof item === 'object')
      : []
    const assistantSettings = (assistant.settings ?? {}) as Record<string, unknown>
    const fallbackAssistantName = String(assistantSettings.name ?? '助手')
    const extractedTurns: ModelRow[] = rounds.slice(0, targetIndex + 1).map(row => {
      const bot = (row.bot && typeof row.bot === 'object' && !Array.isArray(row.bot) ? row.bot : {}) as Record<string, unknown>
      const rawPrompt = String(bot.prompt ?? '').trim().slice(0, 4000)
      const rawReply = extractRoundReplyText(this.ctx.store, String(row.id))
      const rawImages = Array.isArray(bot.images) ? bot.images : []
      return {
        roundId: String(row.id),
        sourceConversationId: id,
        createdAt: String(row.createdAt ?? new Date().toISOString()),
        assistantName: String(bot.assistantName ?? fallbackAssistantName),
        prompt: rawPrompt,
        reply: rawReply,
        status: String(row.status ?? 'completed'),
        ...(rawImages.length > 0 ? { images: rawImages, imageCount: rawImages.length } : {}),
      }
    })
    const allInherited = [...priorBranchHistory, ...extractedTurns]
    const MAX_BRANCH_TURNS = 40
    const truncatedCount = Math.max(0, allInherited.length - MAX_BRANCH_TURNS)
    const branchHistory = truncatedCount > 0 ? allInherited.slice(-MAX_BRANCH_TURNS) : allInherited
    const rawSourceTitle = String(conv.title ?? '新话题').trim() || '新话题'
    const cleanBaseTitle = rawSourceTitle.replace(/（分支）$/u, '').trim() || '新话题'
    const branchTitle = `${cleanBaseTitle.slice(0, 240)}（分支）`
    const nextConv = freshConversation(String(conv.ownerId), branchTitle, conv.runtime ?? assistantSettings.runtime ?? null)
    if (conv.checkout && typeof conv.checkout === 'object') {
      nextConv.checkout = structuredClone(conv.checkout)
    }
    if (typeof conv.permission === 'string') {
      nextConv.permission = conv.permission
    }
    if (conv.sandboxMode === 'off' || conv.sandboxMode === 'required') {
      nextConv.sandboxMode = conv.sandboxMode
    }
    const assistantOpts = parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, String(assistant.id)))
    const sourceGuiParsed = conversationGuiControlConfigSchema.safeParse(conv.guiControl)
    nextConv.guiControl = computeBranchGuiControlConfig(
      sourceGuiParsed.success ? sourceGuiParsed.data : undefined,
      assistantOpts.guiControl,
    )
    if (conv.unavailableProject && typeof conv.unavailableProject === 'object') {
      nextConv.unavailableProject = structuredClone(conv.unavailableProject)
    }
    nextConv.runOverrides = childOverrides(conv, nextConv, assistantOpts)
    nextConv.titleSource = 'branch'
    nextConv.branchSource = {
      conversationId: id,
      title: rawSourceTitle,
      roundId,
      roundIndex: targetIndex + 1,
      totalInherited: branchHistory.length,
      truncatedCount,
      branchedAt: new Date().toISOString(),
    }
    nextConv.branchHistory = branchHistory
    const newIdStr = String(nextConv.id)
    this.ctx.directoryRepo.save(BOT_CONVERSATION_KIND, newIdStr, nextConv)
    const homeRepo = new BotHomeWorkspaceRepository(this.ctx.store)
    const sourceHomeSelection = homeRepo.selection(id)
    if (sourceHomeSelection) {
      homeRepo.saveSelection(newIdStr, structuredClone(sourceHomeSelection))
    }
    const includedRoundIds = new Set(rounds.slice(0, targetIndex + 1).map(row => String(row.id)))
    new BotCanvasSnapshotRepository(this.ctx.store).cloneForBranch(id, newIdStr, includedRoundIds)
    return this.ctx.bots.conversation(newIdStr)
  }

  // Stage this together with saveAssistant so a conflict cannot leave only one side changed.
  prepareModelRepair(target: unknown, assistantId: string, runtime: z.infer<typeof botRuntimeSchema>, catalog: StoredCatalog) {
    const { id, version } = z.object({ id: opaqueId, version: z.number().int().nonnegative() }).parse(target)
    const conv = this.ctx.directoryRepo.findForWrite(BOT_CONVERSATION_KIND, id)
    if (!conv || conv.ownerId !== assistantId || conv.version !== version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '当前对话已变化，请刷新后再保存。', 409)
    }
    const rounds = this.assertEditableConversation(conv, catalog, id)
    const registry = getDefaultAgentRuntimeRegistry()
    const current = conv.runtime as ModelRow | null
    if (rounds.length || conv.delegationIsolated || conv.handoffSource || conv.branchSource ||
        !registry.requiresExplicitModel(current?.host) || current?.model != null) {
      throw new WorkbenchError('CONFLICT', '仅能同步到还未受理任务且缺少必选模型的普通单聊。', 409)
    }
    if (!registry.isSupportedHost(runtime.host) || (registry.requiresExplicitModel(runtime.host) && !runtime.model)) {
      throw new WorkbenchError('INVALID_INPUT', '请先选择可用的 Agent 和模型。', 400)
    }
    return { kind: BOT_CONVERSATION_KIND, id, payload: { ...conv, runtime, grant: null, version: version + 1 } }
  }

  private setRuntime(body: Record<string, unknown>, catalog: StoredCatalog): Record<string, unknown> {
    const id = opaqueId.parse(body.id)
    const conv = this.ctx.directoryRepo.find(BOT_CONVERSATION_KIND, id)
    if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
    const currentVersion = typeof conv.version === 'number' ? conv.version : 0
    if (typeof body.version === 'number' && body.version !== currentVersion) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '对话已变更，请刷新后重试。', 409)
    }
    const rounds = this.assertEditableConversation(conv, catalog, id)
    const runtime = botRuntimeSchema.parse(body.runtime)
    const runtimeRegistry = getDefaultAgentRuntimeRegistry()
    if (runtimeRegistry.requiresExplicitModel(runtime.host) && !runtime.model) {
      const hostName = runtimeRegistry.get(runtime.host)?.displayName ?? runtime.host
      throw new WorkbenchError('INVALID_INPUT', `请为 ${hostName} 会话手动选择一个模型。`, 400)
    }
    const currentRuntime = (conv.runtime && typeof conv.runtime === 'object' ? conv.runtime : null) as { host?: unknown; model?: unknown } | null
    const repairingUnsetModel = runtimeRegistry.requiresExplicitModel(currentRuntime?.host)
      && !currentRuntime?.model
      && currentRuntime?.host === runtime.host
    if (catalog.assistants.some(a => a.id === conv.ownerId) && !conv.delegationIsolated &&
        (hasContext(conv, rounds.length) || !Array.isArray(conv.runOverrides))) {
      throw new WorkbenchError('CONFLICT', '请在运行设置中核对宿主和模型。', 409)
    }
    if (inheritedLegacyScope(conv) || (rounds.length > 0 && !repairingUnsetModel) || conv.runtime == null) {
      throw new WorkbenchError('CONFLICT', '请新建助手会话后选择宿主和模型。', 409)
    }
    this.ctx.directoryRepo.save(BOT_CONVERSATION_KIND, id, {
      ...conv,
      runOverrides: [...new Set([...(Array.isArray(conv.runOverrides) ? conv.runOverrides : []), 'runtime',
        ...(runtime.thinkingLevel !== (conv.runtime as ModelRow)?.thinkingLevel ? ['thinkingLevel'] : [])])],
      runtime,
      grant: null,
      version: currentVersion + 1,
    })
    return this.ctx.bots.conversation(id)
  }

  private async setCheckout(body: Record<string, unknown>, catalog: StoredCatalog): Promise<Record<string, unknown>> {
    const id = opaqueId.parse(body.id)
    const conv = this.ctx.directoryRepo.find(BOT_CONVERSATION_KIND, id)
    if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
    const currentVersion = typeof conv.version === 'number' ? conv.version : 0
    if (typeof body.version === 'number' && body.version !== currentVersion) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '对话已变更，请刷新后重试。', 409)
    }
    const requestedProjectId = typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : null
    this.assertCheckoutChange(conv, catalog, id, requestedProjectId)
    if (catalog.assistants.some(a => a.id === conv.ownerId) && !conv.delegationIsolated &&
        (!Array.isArray(conv.runOverrides) || (hasContext(conv, 0) && projectOf(conv) !== requestedProjectId))) {
      throw new WorkbenchError('CONFLICT', '请在运行设置中核对项目。', 409)
    }
    const checkout = requestedProjectId ? await this.config.checkout(requestedProjectId) : null
    if (checkout && typeof body.checkout === 'string' && checkout.digest !== body.checkout) {
      throw new WorkbenchError('CONFLICT', '工程检出已变化，请重新核对。', 409)
    }
    const latest = this.ctx.directoryRepo.findForWrite(BOT_CONVERSATION_KIND, id)
    if (!latest || Number(latest.version ?? 0) !== currentVersion) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '对话已变更，请刷新后重试。', 409)
    }
    this.assertCheckoutChange(latest, loadBotCatalog(this.ctx.directoryRepo), id, requestedProjectId)
    this.ctx.directoryRepo.save(BOT_CONVERSATION_KIND, id, {
      ...latest,
      runOverrides: [...new Set([...(Array.isArray(latest.runOverrides) ? latest.runOverrides : []), 'project'])],
      checkout,
      unavailableProject: null,
      grant: null,
      version: currentVersion + 1,
    })
    return this.ctx.bots.conversation(id)
  }

  hasQueue(id: string) {
    return this.ctx.directoryRepo.list(BOT_QUEUED_NOTE_KIND).some(note =>
      note.targetKind === 'conversation' && note.targetId === id &&
      ['queued', 'readyToSend', 'unconsumed_retained'].includes(String(note.status)))
  }

  // Materialise only unambiguous inherited values. GETs never change a conversation.
  private async syncRunSettings(body: Record<string, unknown>, catalog: StoredCatalog) {
    const { id, version } = z.object({ id: opaqueId, version: z.int().nonnegative() }).parse(body)
    const current = this.ctx.directoryRepo.findForWrite(BOT_CONVERSATION_KIND, id)
    const owner = catalog.assistants.find(a => a.id === current?.ownerId)
    if (!current || !owner || current.delegationIsolated || current.archived || owner.archived || Number(current.version ?? 0) !== version)
      throw new WorkbenchError('CONCURRENT_CHANGE', '话题已变化，请刷新运行设置。', 409)
    const rounds = this.assertEditableConversation(current, catalog, id)
    const options = parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, String(owner.id)))
    const plan = runInheritance(current, owner, options, rounds.length)
    if (!plan.needsSync) return this.ctx.bots.conversation(id)
    const patch: ModelRow = {
      ...applyDefaults(current, { ...plan, overrides: [...plan.overrides, ...plan.pending] }),
      runOverrides: plan.overrides,
    }
    const projectId = plan.defaults.project
    if (plan.automatic.includes('project')) {
      patch.checkout = null
      patch.unavailableProject = null
      if (projectId) {
        try { patch.checkout = await this.config.checkout(projectId) }
        catch (error) {
          patch.unavailableProject = { id: projectId, name: projectId,
            reason: error instanceof WorkbenchError ? error.message : '绑定项目无法核对。' }
        }
      }
    }
    const live = this.ctx.directoryRepo.findForWrite(BOT_CONVERSATION_KIND, id)
    const latest = loadBotCatalog(this.ctx.directoryRepo)
    const bot = latest.assistants.find(a => a.id === owner.id)
    if (!live || Number(live.version ?? 0) !== version || !bot || bot.version !== owner.version ||
        (plan.legacy && (live.draft as ModelRow)?.version !== (current.draft as ModelRow)?.version) ||
        parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, String(owner.id))).revision !== options.revision ||
        this.assertEditableConversation(live, latest, id).length !== rounds.length)
      throw new WorkbenchError('CONCURRENT_CHANGE', '助手或话题已变化，请刷新运行设置。', 409)
    if (plan.automatic.length && (this.hasQueue(id) || this.ctx.delegationGuard?.hasOpenMatters?.(id)))
      throw new WorkbenchError('CONFLICT', '请先处理排队消息或协作事项，再同步运行设置。', 409)
    this.ctx.directoryRepo.save(BOT_CONVERSATION_KIND, id, { ...live, ...patch, grant: null, version: version + 1 })
    return this.ctx.bots.conversation(id)
  }

  private switchContext(id: string, next: ModelRow) {
    const view = this.ctx.bots.conversation(id).conversation
    const draft = view.draft as ModelRow
    if (this.ctx.directoryRepo.find(BOT_SESSION_KIND, id)?.invalidatedNeedsFresh)
      throw new WorkbenchError('FORBIDDEN', '原话题已因敏感配置失效，请新建话题。', 403)
    if (this.hasQueue(id) || this.ctx.delegationGuard?.hasOpenMatters?.(id) ||
        this.ctx.delegationGuard?.hasBlockingForConversation(id) ||
        (view.handoffDraft as ModelRow)?.status === 'handoffDrafting')
      throw new WorkbenchError('CONFLICT', '请先处理排队消息、交接或协作事项，再切换上下文。', 409)
    if (draft.reference || [draft.images, draft.composerReferences].some(a => Array.isArray(a) && a.length))
      throw new WorkbenchError('CONFLICT', '切换上下文前请先移除草稿里的附件和引用，文字会保留。', 409)
    // Keep job history visible. New turns carry a distinct boundary even when switching back to A.
    const now = new Date().toISOString()
    this.ctx.store.commitEffects({ records: [
      ...this.resetHandoff(id),
      { kind: BOT_CONVERSATION_KIND, id, payload: { ...next, contextStart: now } },
      { kind: BOT_SESSION_KIND, id, payload: null },
      { kind: BOT_HOME_SELECTION_KIND, id, payload: null },
    ] })
  }

  private async setRunSettings(body: Record<string, unknown>, catalog: StoredCatalog): Promise<Record<string, unknown>> {
    const change = runSettingsChangeSchema.parse(body)
    const readCurrent = () => {
      const current = this.ctx.directoryRepo.findForWrite(BOT_CONVERSATION_KIND, change.id)
      if (!current) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
      if (Number(current.version ?? 0) !== change.version) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '会话设置已变化，请刷新并核对后重试。', 409, { reason: 'conversationVersion' })
      }
      return current
    }
    const conv = readCurrent()
    const personal = !conv.delegationIsolated && catalog.assistants.some(a => a.id === conv.ownerId)
    if (personal && change.expectedRecipient && change.expectedRecipient.id !== conv.ownerId)
      throw new WorkbenchError('CONCURRENT_CHANGE', '所属助手已变化，请刷新运行设置。', 409)
    if (conv.delegationIsolated) throw new WorkbenchError('FORBIDDEN', '委派任务沿用发起会话的权限。', 403)
    const checkPermissionSource = (current: StoredCatalog) => {
      if (change.expectedPermissionVersion === undefined || change.permission != null) return
      const channel = current.channels.find(row => row.id === conv.ownerId)
      const revision = channel ? Number(channel.version ?? 0)
        : parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, String(conv.ownerId))).revision
      if (change.expectedPermissionVersion !== revision)
        throw new WorkbenchError('CONCURRENT_CHANGE', '上级运行设置已变化，请重新打开设置并核对跟随的权限。', 409)
    }
    if (change.permissionOnly) {
      checkPermissionSource(catalog)
      const owner = [...catalog.assistants, ...catalog.channels].find(row => row.id === conv.ownerId)
      if (!owner || owner.archived || conv.archived || this.ctx.busyConversations.has(change.id))
        throw new WorkbenchError('CONFLICT', '请确认会话可用且消息已受理后再调整权限。', 409)
      const parent = defaultPermission(this.ctx.directoryRepo, conv)
      const next: ModelRow = { ...conv, permission: change.permission, grant: null, version: change.version + 1 }
      if (personal) {
        const plan = runInheritance(conv, owner, parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, String(owner.id))), this.ctx.bots.conversation(change.id).rounds.length)
        const overrides = new Set([...plan.overrides, ...plan.pending])
        if (change.permission == null) overrides.delete('permission')
        else overrides.add('permission')
        next.runOverrides = [...overrides]
      } else next.channelPermissionSource = change.permission == null ? 'channel' : 'topic'
      recordPermissionChange(next, conversationPermission(conv.permission, parent), conversationPermission(next.permission, parent))
      this.ctx.directoryRepo.save(BOT_CONVERSATION_KIND, change.id, next)
      return this.ctx.bots.conversation(change.id)
    }
    const confirmed = Boolean(personal && change.confirmSwitch && change.expectedRecipient)
    const sameTarget = personal && !different(targetOf(conv.runtime), targetOf(change.runtime))
    const rounds = confirmed ? this.assertEditableConversation(conv, catalog, change.id)
      : this.assertCheckoutChange(conv, catalog, change.id, change.projectId)
    const runtimeRegistry = getDefaultAgentRuntimeRegistry()
    if (change.runtime) {
      if (runtimeRegistry.requiresExplicitModel(change.runtime.host) && !change.runtime.model) {
        const hostName = runtimeRegistry.get(change.runtime.host)?.displayName ?? change.runtime.host
        throw new WorkbenchError('INVALID_INPUT', `请为 ${hostName} 会话手动选择一个模型。`, 400)
      }
      const currentRuntime = (conv.runtime && typeof conv.runtime === 'object' ? conv.runtime : null) as { host?: unknown; model?: unknown } | null
      const repairingUnsetModel = runtimeRegistry.requiresExplicitModel(currentRuntime?.host)
        && !currentRuntime?.model
        && currentRuntime?.host === change.runtime.host
      if (!confirmed && !sameTarget && (inheritedLegacyScope(conv) || (rounds.length && !repairingUnsetModel) || conv.runtime == null)) {
        throw new WorkbenchError('CONFLICT', '请新建助手会话后选择宿主和模型。', 409)
      }
    }
    const currentSandboxMode = conv.sandboxMode === 'required' ? 'required' : 'off'
    const sandboxChanged = change.sandboxMode !== undefined && change.sandboxMode !== currentSandboxMode
    if (sandboxChanged) {
      if (this.hasQueue(change.id)) {
        throw new WorkbenchError('CONFLICT', '存在排队中或暂停待核对的队列项，暂不能修改安全沙箱设置。', 409)
      }
      if (change.sandboxMode === 'required') {
        const targetRuntime = (change.runtime ?? conv.runtime ?? {}) as ModelRow
        const targetHost = typeof targetRuntime.host === 'string' && targetRuntime.host.trim()
          ? targetRuntime.host.trim()
          : getDefaultAgentRuntimeRegistry().resolveDefaultHost()
        const probed = await getDefaultAgentRuntimeRegistry().probe(targetHost, { dataDir: this.ctx.store.directory })
        if (!probed.status.sandboxReady) {
          throw new WorkbenchError(
            'NOT_READY',
            probed.status.sandboxMessage || '当前宿主平台不支持特别指定的 OS 安全沙箱隔离。',
            503,
          )
        }
      }
    }
    const checkout = change.projectId ? await this.config.checkout(change.projectId) : null
    if ((checkout?.identity ?? null) !== change.checkout) {
      throw new WorkbenchError('CONFLICT', '项目检出已变化，请重新核对。', 409)
    }
    const latest = readCurrent()
    const latestCatalog = loadBotCatalog(this.ctx.directoryRepo)
    checkPermissionSource(latestCatalog)
    const latestRounds = confirmed ? this.assertEditableConversation(latest, latestCatalog, change.id)
      : this.assertCheckoutChange(latest, latestCatalog, change.id, change.projectId)
    if (change.runtime) {
      const latestRuntime = (latest.runtime && typeof latest.runtime === 'object' ? latest.runtime : null) as { host?: unknown; model?: unknown } | null
      const repairingLatestModel = runtimeRegistry.requiresExplicitModel(latestRuntime?.host)
        && !latestRuntime?.model
        && latestRuntime?.host === change.runtime.host
      if (!confirmed && !sameTarget && latestRounds.length && !repairingLatestModel) {
        throw new WorkbenchError('CONFLICT', '请新建助手会话后选择宿主和模型。', 409)
      }
    }
    if (change.expectedRecipient || (change.permission && change.permission !== latest.permission)) {
      const draft = (this.ctx.bots.conversation(change.id).conversation.draft ?? {}) as ModelRow
      const recipient = this.resolveRecipient(latestCatalog, latest, typeof draft.assistantId === 'string' ? draft.assistantId : null)
      const options = parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, String(recipient.id)))
      const expected = change.expectedRecipient
      if (expected && (expected.id !== recipient.id || expected.version !== Number(recipient.version ?? 0) ||
          expected.optionsRevision !== options.revision)) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '接手人或助手配置已变化，请重新核对运行设置。', 409)
      }
    }
    let nextGuiControl = latest.guiControl
    if (change.guiControl !== undefined) {
      if (this.hasQueue(change.id)) {
        throw new WorkbenchError('CONFLICT', '存在排队中或暂停待核对的队列项，已锁定会话 GUI 控制设置禁止修改。', 409)
      }
      const draft = (this.ctx.bots.conversation(change.id).conversation.draft ?? {}) as ModelRow
      const recipient = this.resolveRecipient(latestCatalog, latest, typeof draft.assistantId === 'string' ? draft.assistantId : null)
      const ceilingGui = parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, String(recipient.id))).guiControl
      const validatedGui = sanitizeConversationGuiControlConfig(change.guiControl as Partial<ConversationGuiControlConfig>, ceilingGui, {
        hasBoundValidProject: Boolean(checkout),
        enforceCeiling: !latestCatalog.channels.some(c => c.id === latest.ownerId),
      })
      if (!validatedGui.ok) {
        throw new WorkbenchError('INVALID_INPUT', validatedGui.error, 400)
      }
      nextGuiControl = validatedGui.value
    }
    const next: ModelRow = {
      ...latest, checkout, unavailableProject: null, permission: change.permission,
      ...(!personal && (change.permission !== latest.permission || change.confirmChannelLimit) &&
        { channelPermissionSource: change.permission == null ? 'channel' : 'topic' }),
      sandboxMode: change.sandboxMode ?? (latest.sandboxMode === 'required' ? 'required' : 'off'),
      runtime: change.runtime ?? latest.runtime,
      ...(nextGuiControl !== undefined ? { guiControl: nextGuiControl } : {}),
      grant: null, version: change.version + 1,
    }
    const parent = defaultPermission(this.ctx.directoryRepo, latest)
    const markChange = () => recordPermissionChange(next, conversationPermission(latest.permission, parent), conversationPermission(next.permission, parent))
    if (personal) {
      const owner = this.resolveRecipient(latestCatalog, latest)
      const options = parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, String(owner.id)))
      const plan = runInheritance(latest, owner, options, latestRounds.length)
      if (plan.pending.some(k => !change.choices?.[k]) || (change.choices && !change.expectedRecipient))
        throw new WorkbenchError('CONFLICT', '请逐项确认跟随助手或保留本话题设置。', 409)
      const overrides = resolveOverrides(latest, next, options, plan, change.choices ?? {})
      if (overrides.includes('permission') && next.permission == null) next.permission = latest.permission ?? options.permission
      const patch = applyDefaults(next, { ...plan, overrides })
      if ((!overrides.includes('project') && change.projectId !== plan.defaults.project) ||
          different(targetOf(patch.runtime), targetOf(next.runtime)) ||
          (patch.sandboxMode ?? 'off') !== next.sandboxMode)
        throw new WorkbenchError('CONCURRENT_CHANGE', '助手默认设置有变化，请重新核对。', 409)
      if (change.runtime || different(targetOf(latest.runtime), targetOf(patch.runtime))) assertRuntimeNotRetired(patch.runtime.host)
      Object.assign(next, patch)
      markChange()
      const switching = hasContext(latest, latestRounds.length) &&
        (projectOf(latest) !== change.projectId || different(targetOf(latest.runtime), targetOf(next.runtime)))
      if (switching) {
        if (!confirmed) throw new WorkbenchError('CONFLICT', '请确认在本话题使用新上下文。', 409)
        this.switchContext(change.id, next)
        return this.ctx.bots.conversation(change.id)
      }
    } else markChange()
    this.ctx.directoryRepo.save(BOT_CONVERSATION_KIND, change.id, next)
    return this.ctx.bots.conversation(change.id)
  }

  private revokeEdit(body: Record<string, unknown>, catalog: StoredCatalog): Record<string, unknown> {
    const id = opaqueId.parse(body.id)
    const conv = this.ctx.directoryRepo.find(BOT_CONVERSATION_KIND, id)
    if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
    const currentVersion = typeof conv.version === 'number' ? conv.version : 0
    if (typeof body.version === 'number' && body.version !== currentVersion) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '对话已变更，请刷新后重试。', 409)
    }
    this.assertEditableConversation(conv, catalog, id)
    this.ctx.directoryRepo.save(BOT_CONVERSATION_KIND, id, {
      ...conv,
      grant: null,
      version: currentVersion + 1,
    })
    return this.ctx.bots.conversation(id)
  }
}
