import { checkSiblingSelection } from '../related-folders.js'
import { reviewLegacy, safeFields, withPendingConflicts } from '../../domain/memory-policy.js'
import { commitPersonal } from './personal-memory-transaction.js'
import { largestResidentBudget, retire, reviewMemories } from './memory-lifecycle.js'
import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import {
  pinProjectCheckout,
  sanitizeAssistantGuiControlConfig,
} from '../../../execution-sandbox/index.js'
import {
  type MemoryBudgetSnapshot,
  type MemoryJournalEntry,
} from '../../infrastructure/bot-memory-facts.js'
import { isReviewBotProfile } from '../../../../protocol/contracts/bot-profiles.js'
import { parseAssistantDelegationPolicy } from '../../../../protocol/contracts/bot-delegation.js'
import { recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { isProtectedFileName } from '../../../../kernel/paths.js'
import { identifier, sha256, WorkbenchError } from '../../../../protocol.js'
import type { StagedDomainEventInput } from '../../../../kernel/storage/unit-of-work.js'
import type { ModelRow } from '../../../../store.js'
import { getRoot } from '../../../spec-governance/index.js'
import {
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  BOT_OPTIONS_KIND,
  computeBotFolderScope,
  countActiveSavedMemories,
  listTopDirectories,
  loadBotCatalog,
  MAX_MEMORY_ENTRIES,
  optionsChangeSchema,
  parseOptions,
  toContextEvent,
  type LocalBotsAdminContext,
  type StoredOptions,
} from './admin-types-and-options.js'
import { bundleOnlySkills, memberSkillGroup, memberUnassigned } from '../../domain/channel-member-skills.js'
import { bindSkill, readComposition, legacyChoices, emptyComposition } from '../../domain/skill-composition.js'
import { compositionFor, prepareSkillImport, skillCatalog, skillMetadata, selectedBindingIds, resolveComposition, roleSkillStatus } from './skill-discovery-service.js'

/**
 * Handles assistant checkout pinning, preference/memory configuration, directory scope revocations,
 * and atomic tidy-up memory application.
 */
export class AssistantConfigService {
  constructor(private readonly ctx: LocalBotsAdminContext) {}

  /** Resolve a pinned `BotCheckout` summary for a registered project. */
  async checkout(projectId: string) {
    const pid = identifier.parse(projectId)
    const availableProject = () => {
      const project = this.ctx.workbench.project(pid)
      if (project.active !== true) throw new WorkbenchError('CONFLICT', '所关联项目已停用，请重新选择。', 409)
      return project
    }
    const pinned = await pinProjectCheckout(pid, getRoot(availableProject()))
    const project = availableProject()
    if (getRoot(project) !== pinned.rootPath) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '所关联项目的目录已变化，请重新核对。', 409)
    }
    return {
      projectId: pinned.projectId,
      name: String(project.name ?? pid),
      path: pinned.rootPath,
      branch: pinned.expectedBranch,
      head: pinned.expectedHead,
      digest: pinned.gitBaseline.indexDigest,
      identity: sha256(JSON.stringify(pinned)),
      managedIdentity: sha256(JSON.stringify({...pinned,gitBaseline:{...pinned.gitBaseline,indexDigest:undefined}})),
      worktreeKey: 'git:'+pinned.gitBaseline.gitDirIdentity.volume+':'+pinned.gitBaseline.gitDirIdentity.index,
      repositoryKey: 'git:'+pinned.gitBaseline.commonDirIdentity.volume+':'+pinned.gitBaseline.commonDirIdentity.index,
    }
  }

  /** Load assistant preferences, directory scope, and discovered skills. */
  configuration(assistantId: string, query: { projectId?: unknown, path?: unknown, channel?: unknown, channelId?: unknown, importName?: unknown, composer?: unknown, manageSkills?: boolean }) {
    const id = identifier.parse(assistantId)
    const stored = this.ctx.directoryRepo.find(BOT_OPTIONS_KIND,id)
    const rawOptions = parseOptions(stored)
    const channelView = !!query.channelId || query.channel === '1' || query.channel === 'true'
    const options: StoredOptions = channelView
      ? { ...rawOptions, memories: [] }
      : rawOptions
    const catalog = loadBotCatalog(this.ctx.directoryRepo)
    const bot = catalog.assistants.find(item => item.id === id)
    if (!bot) throw new WorkbenchError('NOT_FOUND','助手不存在。',404)
    const profile = typeof (bot?.settings as ModelRow | undefined)?.profile === 'string'
      ? String((bot?.settings as ModelRow).profile)
      : 'custom'
    let directories: string[] = []
    let scope: { mode: 'default' | 'selected' | 'blocked', directories: Record<string, unknown>, unavailable: string[], reason: string | null } = {
      mode: 'default',
      directories: {},
      unavailable: [],
      reason: null,
    }

    const channel = query.channelId ? catalog.channels.find(row=>row.id === query.channelId && !row.archived) : undefined
    const settings = channel?.settings as ModelRow | undefined
    if (query.channelId && (!Array.isArray(settings?.memberIds) || !settings.memberIds.includes(id)))
      throw new WorkbenchError('FORBIDDEN','频道成员已变化，请刷新。',403)
    const unassigned = memberUnassigned(settings, id)
    const projectId = typeof query.projectId === 'string' && query.projectId.trim() ? identifier.parse(query.projectId.trim()) : null
    const subPath = typeof query.path === 'string' && query.path.trim() ? query.path.trim() : ''
    if (unassigned && (projectId || subPath || query.importName))
      throw new WorkbenchError('FORBIDDEN', '成员未分配工程，仅可使用随包技能。', 403)
    if (unassigned) {
      scope = { ...scope, mode: 'blocked', reason: '未分配工程' }
      options.permission = 'readOnly'
      options.projectBinding = { enabled: false, projectId: null }
      options.folders = {}
    }
    if (projectId) {
      const project = this.ctx.workbench.project(projectId)
      const rootPath = getRoot(project)
      directories = listTopDirectories(rootPath, subPath || undefined)
      scope = computeBotFolderScope(options, projectId, rootPath)
    } else if (subPath && existsSync(subPath)) {
      directories = listTopDirectories(subPath)
    }

    const composer = query.composer === '1'
    const channelGroup = readComposition(settings?.skillComposition) ?? emptyComposition('inherit')
    const independent = unassigned ? bundleOnlySkills(channelGroup) : channelGroup
    const own = compositionFor(rawOptions,profile)
    const inheritedGroup = memberSkillGroup(settings ? { ...settings, skillComposition: undefined } : undefined, id, projectId, own)
    const group = independent.mode === 'independent' ? independent : inheritedGroup
    const bundle = this.ctx.bundleProfiles?.cachedCatalogSync()
    const selected = composer || query.manageSkills === false ? selectedBindingIds(group,projectId) : undefined
    const pool = (key: string) => skillCatalog(this.ctx.workbench,options,projectId,null,key,scope,undefined,bundle,selected)
    const candidates = pool(channel ? 'custom' : profile)
    const inherited = channel && profile !== 'custom' ? candidates.filter(s=>!s.id.startsWith('bundle:') || s.id.startsWith('bundle:'+profile+'/')) : candidates
    const rows = group === inheritedGroup ? inherited : candidates
    const enrichedSkills = channelView && !projectId && !unassigned ? [] : resolveComposition(this.ctx.workbench,group,projectId,rows).map(skillMetadata)
    const managing = !composer && query.manageSkills !== false
    const importPreview = managing && typeof query.importName === 'string' && query.importName
      ? skillMetadata(prepareSkillImport(query.importName).skill) : undefined
    const memoryBudget = largestResidentBudget(options.memories)
    const memoryJournal = channelView ? [] : (this.ctx.memoryFacts?.listJournal('personal', id) ?? [])
    const activeMemoryCount = countActiveSavedMemories(options.memories)
    const suppressionCount = channelView ? 0 : (this.ctx.memoryFacts?.listSuppressions('personal', id).length ?? 0)

    return {
      options: { ...options, skillMigration: undefined, skillComposition: undefined, skills: Object.fromEntries(enrichedSkills.filter(s=>s.available).map(s=>[s.id,{name:s.name,enabled:s.selectable,fingerprint:s.fingerprint}])) },
      ...(managing ? {
        skillRevision: channel ? Number(channel.version ?? 0) : options.revision,
        skillComposition: { ownerId:query.channelId ?? id, version:group.version, revision:channel ? independent.revision : own.revision,
          mode: channel ? independent.mode : 'independent', projectId },
        skillMode: channel ? independent.mode : 'independent',
        skillMigration: channel ? undefined : stored?.skillMigration,
        skillCandidates: candidates.map(skillMetadata),
        initialBundleSkills: !channel && !projectId && !own.items.some(i=>i.bindings.some(b=>b.scope !== null))
          ? enrichedSkills.filter(s=>s.available && s.id.startsWith('bundle:') && own.items.some(i=>i.name === s.name && i.origin === 'template')) : [],
        inheritedSkills: channel ? resolveComposition(this.ctx.workbench,inheritedGroup,projectId,inherited).map(skillMetadata) : undefined,
        independentSkills: channel ? resolveComposition(this.ctx.workbench,independent,projectId,candidates).map(skillMetadata) : undefined,
        templateSkills: channel ? [] : bundle?.profileCatalog[profile]?.defaultSkills ?? [],
        importPreview,
      } : {}),
      scope,
      directories,
      skills: enrichedSkills,
      skillOwner: channel && independent.mode === 'independent' ? 'channel' : 'assistant',
      roleSkill: channelView ? null : roleSkillStatus(profile, enrichedSkills.filter(skill => !skill.manualOnly), options.skills),
      ...(composer ? { composerSkills: enrichedSkills.filter(skill => skill.selectable) } : {}),
      memoryBudget,
      memoryJournal,
      activeMemoryCount,
      maxMemoryEntries: MAX_MEMORY_ENTRIES,
      suppressionCount,
    }
  }

  collectScopeRevocations(assistantId: string, projectId: string | null, narrowing = false, permissionOnly = false): Array<{ kind: string, id: string, payload: ModelRow }> {
    const applies = (checkout: unknown) => {
      if (!checkout || typeof checkout !== 'object' || Array.isArray(checkout)) return false
      const pid = (checkout as ModelRow).projectId
      return typeof pid === 'string' && (projectId === null || pid === projectId)
    }
    const blocked = new Set<string>()
    const inFlight = new Set<string>()
    for (const convId of this.ctx.busyConversations.keys()) {
      const conv = this.ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
      if (!conv || !applies(conv.checkout)) continue
      const draft = conv.draft && typeof conv.draft === 'object' && !Array.isArray(conv.draft) ? (conv.draft as ModelRow) : null
      if (conv.ownerId === assistantId || draft?.assistantId === assistantId) {
        blocked.add(convId)
      }
    }
    for (const row of this.ctx.jobLedger.listJobs()) {
      const job = recordedJob(row)
      if (terminalJobStatus(String(job.status ?? ''))) continue
      const bot = job.bot && typeof job.bot === 'object' && !Array.isArray(job.bot) ? (job.bot as ModelRow) : null
      if (!bot || bot.assistantId !== assistantId) continue
      if (!applies(bot.checkout)) continue
      if (typeof bot.conversationId === 'string' && bot.conversationId) {
        // Interactive tools cap writes at the accepted permission and recheck the live ceiling.
        if (permissionOnly && (bot.operations || (bot.homeWorkspace === true && bot.scopeVersion))) continue
        if (narrowing && bot.homeWorkspace === true && bot.scopeVersion) blocked.delete(bot.conversationId)
        else inFlight.add(bot.conversationId)
      }
    }
    for (const id of inFlight) blocked.add(id)
    if (blocked.size > 0) {
      throw new WorkbenchError(
        'CONFLICT',
        '范围仍用于未结束的轮次，请在原会话等待结果或停止运行。',
        409,
        { conversations: [...blocked].join(',') },
      )
    }

    const updates: Array<{ kind: string, id: string, payload: ModelRow }> = []
    for (const conv of this.ctx.directoryRepo.list(BOT_CONVERSATION_KIND)) {
      if (!applies(conv.checkout)) continue
      const grant = conv.grant && typeof conv.grant === 'object' && !Array.isArray(conv.grant) ? (conv.grant as ModelRow) : null
      if (!grant || grant.assistantId !== assistantId) continue
      updates.push({
        kind: BOT_CONVERSATION_KIND,
        id: String(conv.id),
        payload: {
          ...conv,
          grant: null,
          version: Number(conv.version ?? 0) + 1,
        },
      })
    }
    return updates
  }

  /** Mutate assistant preferences (`POST /api/bots/assistants/:id/configuration`). */
  changeConfiguration(assistantId: string, body: unknown, siblings?: import('../related-folders.js').SavedSibling[]): StoredOptions {
    const id = identifier.parse(assistantId)
    const change = optionsChangeSchema.parse(body)
    const catalog = loadBotCatalog(this.ctx.directoryRepo)
    const bot = catalog.assistants.find(item => item.id === id)
    if (!bot) {
      throw new WorkbenchError('NOT_FOUND', `找不到助手：${id}`, 404)
    }
    if (bot.archived === true) {
      throw new WorkbenchError('CONFLICT', '请先恢复助手。', 409)
    }
    const options = parseOptions(this.ctx.directoryRepo.findForWrite(BOT_OPTIONS_KIND, id))

    if (change.action === 'skillComposition') {
      const target = change.channelId ? loadBotCatalog(this.ctx.directoryRepo,true) : undefined
      const channel = target?.channels.find(c=>c.id === change.channelId && !c.archived)
      const settings = channel?.settings as ModelRow | undefined
      if (target && (!channel || !Array.isArray(settings?.memberIds) || !settings.memberIds.includes(id)))
        throw new WorkbenchError('FORBIDDEN','无权修改此频道组合。',403)
      if (memberUnassigned(settings, id) && (change.projectId || change.edits.some(e => e.importName || e.id && !e.id.startsWith('bundle:'))))
        throw new WorkbenchError('FORBIDDEN', '成员未分配工程，仅可使用随包技能。', 403)
      if (!channel && change.mode !== 'independent') throw new WorkbenchError('INVALID_INPUT','助手必须持有独立组合。')
      if (change.revision !== (channel ? Number(channel.version ?? 0) : options.revision))
        throw new WorkbenchError('CONCURRENT_CHANGE','技能组合已变化，请刷新后重试。',409)
      const profile = channel ? 'custom' : String((bot.settings as ModelRow).profile ?? 'custom')
      const group = channel ? readComposition(settings?.skillComposition) ?? emptyComposition() : compositionFor(options,profile)
      const scope = change.projectId
      const project = scope ? this.ctx.workbench.project(scope) : null
      if (project && !project.active) throw new WorkbenchError('CONFLICT','目标工程已停用。',409)
      const folders = scope && project ? computeBotFolderScope(options,scope,getRoot(project)) : null
      const candidates = skillCatalog(this.ctx.workbench,options,scope,null,profile,folders,undefined,this.ctx.bundleProfiles?.cachedCatalogSync())
      if (new Set(change.edits.map(e=>e.name)).size !== change.edits.length || (change.mode === 'inherit' && change.edits.length))
        throw new WorkbenchError('CONFLICT','同名技能只能修改一次，继承模式下不可改动成员组合。',409)
      const records = this.ctx.onManualConfigSnapshot?.(channel ? 'channel' : 'assistant',change.channelId ?? id,channel ?? bot,channel ? undefined : structuredClone(options),'修改技能组合') ?? []
      for (const edit of change.edits) {
        const before = group.items.find(x=>x.name === edit.name)
        const copy = edit.importName ? prepareSkillImport(edit.importName) : null
        const row = copy?.skill ?? candidates.find(s=>s.id === edit.id)
        if (edit.id || copy) {
          if (!row || !row.available || row.id !== edit.id || row.fingerprint !== edit.fingerprint || row.name !== edit.name)
            throw new WorkbenchError('CONCURRENT_CHANGE','技能来源、版本或范围已变化，请重新预览。',409)
          if (copy && !this.ctx.directoryRepo.findForWrite('botSkillSnapshot',copy.record.id)) records.push(copy.record)
        } else if (!before) throw new WorkbenchError('INVALID_INPUT','添加技能需选择来源。')
        bindSkill(group,edit.name,scope,row,edit.enabled)
      }
      group.mode = change.mode
      group.revision++
      if (target && channel) {
        channel.settings = { ...settings, skillComposition: group }
        channel.version = change.revision + 1
        target.version++
        records.push({kind: BOT_CATALOG_KIND, id:'main',payload:{ ...target }})
        this.ctx.store.commitEffects({records})
        return { ...options, memories: [], skillComposition: group, revision: change.revision + 1 }
      }
      options.skillComposition = group
      options.skills = legacyChoices(group)
      options.includeBundleSkills = false
      options.revision++
      records.push({kind:BOT_OPTIONS_KIND,id,payload:options})
      this.ctx.store.commitEffects({records})
      return options
    }

    // Idempotent duplicate confirmation of an already-saved candidate memory (FR-19 / AC-30).
    if (
      change.action === 'confirmMemory'
      && options.memories.some(m => m.id === change.id && m.state === 'saved' && !m.archived && !m.supersededBy &&
        m.text === change.text.trim() && (!change.scope || change.scope === m.scope) &&
        (!change.projectId || change.projectId === m.projectId) && (!change.supersedes || change.supersedes === m.supersedes))
    ) {
      return options
    }

    if (change.revision !== options.revision) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '助手设置已变更，请刷新后重试。', 409)
    }

    const extraRecords: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
    const beforeMemories = structuredClone(options.memories)
    let memoryMutated = false
    let memoryAction: MemoryJournalEntry['action'] = 'edit'
    let memorySummary = ''
    let memoryUndoneEntryId: string | null = null
    let requireNewChatHint = false
    let downgradedToTopicRecall = false
    let personalSyncCategory: 'A' | 'B' | null = null
    let personalSyncReason = ''
    const suppressionTextsToRecord: string[] = []
    const lifted: string[] = []
    let undo: MemoryJournalEntry | undefined

    switch (change.action) {
      case 'memoryEnabled': {
        const wasEnabled = options.memoryEnabled
        options.memoryEnabled = change.enabled
        if (wasEnabled && !change.enabled) {
          // FR-02.3: Pausing personal memory for subsequent solo chats triggers Category B for this assistant's solo chats only!
          personalSyncCategory = 'B'
          personalSyncReason = 'personal_memory_paused'
          memorySummary = '已开启暂停后续单聊使用记忆'
          requireNewChatHint = true
        } else if (!wasEnabled && change.enabled) {
          personalSyncCategory = 'A'
          personalSyncReason = 'personal_memory_resumed'
          memorySummary = '已恢复后续单聊使用记忆'
        }
        break
      }
      case 'recentWorkEnabled':
        options.recentWorkEnabled = change.enabled
        break
      case 'saveMemory':
      case 'confirmMemory':
      case 'batchReviewMemory': {
        const result = reviewMemories(options, change, pid => {
          if (this.ctx.workbench.project(pid).active !== true)
            throw new WorkbenchError('CONFLICT', '工程已停用，请重新选择。', 409)
        })
        lifted.push(...result.lifted)
        suppressionTextsToRecord.push(...result.suppressed)
        memoryAction = result.action
        const verbs = { create: '新增', edit: '修订', confirm: '确认', archive: '归档', delete: '遗忘' }
        memorySummary = verbs[result.action] + '个人记忆' + (change.action === 'batchReviewMemory' ? '（' + change.ids.length + ' 条）' : '')
        personalSyncCategory = result.invalidate ? 'B' : 'A'
        personalSyncReason = result.invalidate ? 'personal_memory_retracted' : 'personal_memory_' + result.action
        requireNewChatHint = result.invalidate
        memoryMutated = true
        break
      }
      case 'lockMemory': {
        const target = options.memories.find(m => m.id === change.id && m.state === 'saved' && m.archived !== true)
        if (!target) throw new WorkbenchError('NOT_FOUND', '未找到可设置锁定的活跃个人记忆。', 404)
        target.revision = Number(target.revision ?? 0) + 1
        target.locked = change.locked
        target.updatedAt = new Date().toISOString()
        memoryAction = 'lock'
        memorySummary = change.locked ? '锁定强约束个人记忆' : '解除个人记忆锁定'
        personalSyncCategory = 'A'
        personalSyncReason = 'personal_memory_lock_toggle'
        memoryMutated = true
        break
      }
      case 'restoreMemory': {
        const target = options.memories.find(m => m.id === change.id)
        if (!target?.archived || target.supersededBy || target.lifecycleStatus === 'superseded' ||
            (target.state === 'ignored' && target.reviewStatus !== 'confirmed' && !target.pendingReplacement))
          throw new WorkbenchError('CONFLICT', '只能恢复已归档或曾确认后遗忘的记忆。', 409)
        if (!safeFields(target)) throw new WorkbenchError('FORBIDDEN', '原条目含敏感信息，不能恢复。', 403)
        // Recovery itself cannot grant access or carry an obsolete replacement to a new scope.
        target.state = 'candidate'
        target.archived = false
        target.reviewStatus = 'pending'
        target.lifecycleStatus = 'active'
        target.updatedAt = new Date().toISOString()
        target.revision = Number(target.revision ?? 0) + 1
        target.legacy = !target.scope
        delete target.validUntil
        delete target.supersedes
        delete target.pendingReplacement
        memorySummary = '恢复个人记忆至待确认，尚未用于模型'
        memoryMutated = true
        break
      }
      case 'archiveMemory': {
        const target = options.memories.find(m => m.id === change.id && m.state === 'saved' && m.archived !== true)
        if (!target) throw new WorkbenchError('NOT_FOUND', '未找到可归档的已确认记忆。', 404)
        if (typeof target.text === 'string' && target.text.trim()) suppressionTextsToRecord.push(target.text)
        retire(target, 'archived')
        target.pinned = false
        target.updatedAt = new Date().toISOString()
        memoryAction = 'archive'
        memorySummary = '归档个人记忆'
        requireNewChatHint = true
        personalSyncCategory = 'B'
        personalSyncReason = 'personal_memory_archive'
        memoryMutated = true
        break
      }
      case 'undoMemory': {
        if (!this.ctx.memoryFacts) {
          throw new WorkbenchError('UNAVAILABLE', '记忆变更流水服务尚未就绪。', 503)
        }
        const latest = this.ctx.memoryFacts.findLatestUndoableJournal('personal', id)
        if (!latest || !Array.isArray(latest.beforeSnapshot)) {
          throw new WorkbenchError('CONFLICT', '当前助手没有可回滚的记忆变更流水。', 409)
        }
        let restored = reviewLegacy(structuredClone(latest.beforeSnapshot) as Array<Record<string, unknown>>)
        // Undoing a replacement restores the old rule. Keep the proposal for review
        // without immediately suspending the restored rule again.
        const confirmedIds = new Set((Array.isArray(latest.afterSnapshot) ? latest.afterSnapshot : [])
          .filter(m => m.state === 'saved' && m.supersedes).map(m => m.id))
        for (const m of restored) {
          if (m.state === 'candidate' && m.intent === 'replace' && confirmedIds.has(m.id)) delete m.supersedes
          if (m.state !== 'saved' || m.archived) continue
          if (!safeFields(m)) throw new WorkbenchError('FORBIDDEN', '旧版本含敏感内容，无法恢复。', 403)
          if (m.scope === 'project' && (!m.projectId || this.ctx.workbench.project(String(m.projectId)).active !== true))
            throw new WorkbenchError('CONFLICT', '原工程已失效，不能恢复此版本。', 409)
          const current = options.memories.find(row => row.id === m.id)
          if (JSON.stringify(current) !== JSON.stringify(m)) {
            m.revision = Math.max(Number(current?.revision ?? 0), Number(m.revision ?? 0)) + 1
            m.lastVerifiedAt = new Date().toISOString()
          }
        }
        const snapshotIds = new Set((Array.isArray(latest.afterSnapshot) ? latest.afterSnapshot : []).map(m => m.id))
        restored.push(...options.memories.filter(m => m.state === 'candidate' && !snapshotIds.has(m.id) && !restored.some(r => r.id === m.id)))
        const budget = largestResidentBudget(restored)
        if (budget.exceeded) {
          downgradedToTopicRecall = true
          restored = restored.map(m => (m.state === 'saved' && m.archived !== true ? { ...m, pinned: false } : m))
        }
        options.memories = restored
        undo = latest
        memoryAction = 'undo'
        memorySummary = `LIFO 回滚至修订 ${latest.revision} 之前快照${downgradedToTopicRecall ? '（超预算条目已降级为专题召回）' : ''}`
        memoryUndoneEntryId = latest.id
        requireNewChatHint = true
        personalSyncCategory = 'B'
        personalSyncReason = 'personal_memory_undo'
        memoryMutated = true
        break
      }
      case 'forgetMemory': {
        const target = options.memories.find(m => m.id === change.id)
        const wasActiveSaved = Boolean(target && target.state === 'saved' && target.archived !== true)
        if (target && typeof target.text === 'string' && target.text.trim()) {
          suppressionTextsToRecord.push(target.text)
        }
        if (!target || target.state === 'ignored' || target.lifecycleStatus === 'forgotten')
          throw new WorkbenchError('CONFLICT', '该记忆已失效，请重新核对。', 409)
        retire(target, 'forgotten')
        target.state = 'ignored'
        memoryAction = 'delete'
        memorySummary = wasActiveSaved ? '遗忘/删除个人记忆' : '拒绝候选个人记忆'
        if (wasActiveSaved) {
          requireNewChatHint = true
          personalSyncCategory = 'B'
          personalSyncReason = 'personal_memory_delete'
        }
        memoryMutated = true
        break
      }
      case 'clearMemorySuppressions': {
        this.ctx.memoryFacts?.clearSuppressions('personal', id)
        break
      }
      case 'projectBinding': {
        if (change.projectId && change.projectId !== options.projectBinding.projectId) {
          const project = this.ctx.workbench.project(change.projectId)
          if (project.active !== true) throw new WorkbenchError('CONFLICT', '所选项目已停用，请重新选择。', 409)
          getRoot(project)
        }
        if (JSON.stringify(options.projectBinding) !== JSON.stringify({ enabled: change.enabled, projectId: change.projectId })) {
          if (this.ctx.onManualConfigSnapshot) {
            extraRecords.push(...this.ctx.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), '修改助手话题默认项目'))
          }
          if (change.initialBundleSkills?.length) {
            const group = options.skillComposition
            if (!change.projectId || options.projectBinding.projectId || !group || group.items.some(i=>i.bindings.some(b=>b.scope !== null)))
              throw new WorkbenchError('CONFLICT','仅首次关联工程可沿用已确认的模板来源。',409)
            const rows = skillCatalog(this.ctx.workbench,options,null,null,String((bot.settings as ModelRow).profile),null,undefined,this.ctx.bundleProfiles?.cachedCatalogSync())
            const eligible = resolveComposition(this.ctx.workbench,group,null,rows)
            for (const sid of change.initialBundleSkills) {
              const source = eligible.find(s=>s.id === sid && s.available && s.id.startsWith('bundle:'))
              const item = group.items.find(i=>i.name === source?.name && i.origin === 'template')
              if (!item || !source) throw new WorkbenchError('CONFLICT','首次关联的技能已变化，请刷新。',409)
              bindSkill(group,item.name,change.projectId,source,item.enabled,'template')
            }
            group.revision++
            options.skills = legacyChoices(group)
          }
          options.projectBinding = { enabled: change.enabled, projectId: change.projectId }
        }
        break
      }
      case 'sandbox': {
        if (options.defaultSandbox !== change.enabled) {
          if (this.ctx.onManualConfigSnapshot) {
            extraRecords.push(...this.ctx.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), '修改默认安全沙箱隔离策略'))
          }
          options.defaultSandbox = change.enabled
        }
        break
      }
      case 'permission': {
        const botProfile = typeof (bot.settings as ModelRow | undefined)?.profile === 'string'
          ? String((bot.settings as ModelRow).profile)
          : 'custom'
        if (isReviewBotProfile(botProfile) && change.permission === 'fullAccess') {
          throw new WorkbenchError(
            'FORBIDDEN',
            '代码审查助手（Review）权限上限为「按次审批修改（requestEdit）」，禁止设为「完全访问（fullAccess）」。',
            403,
          )
        }
        if (options.permission !== change.permission) {
          if (this.ctx.onManualConfigSnapshot) {
            extraRecords.push(...this.ctx.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), '手工修改工程权限上限'))
          }
          const narrowing = change.permission === 'readOnly' || options.permission === 'fullAccess'
          extraRecords.push(...this.collectScopeRevocations(id, null, narrowing, true))
          options.permission = change.permission
        }
        break
      }
      case 'folders': {
        const project = this.ctx.workbench.project(change.projectId)
        const projectRoot = getRoot(project)
        const dirMap: Record<string, unknown> = {}
        if (change.mode === 'selected') {
          if (change.directories.length > 64) {
            throw new WorkbenchError('INVALID_INPUT', '最多选择 64 个目录。')
          }
          for (const rawDir of change.directories) {
            const clean = rawDir.trim().replace(/^\/+|\/+$/g, '')
            const segments = clean.split('/')
            if (!clean || clean.includes('\\') || clean.includes('\0') || segments.some(s => !s || s === '.' || s === '..' || isProtectedFileName(s))) {
              throw new WorkbenchError('UNSAFE_PATH', `目录属于工作台保护范围或格式无效：${rawDir}`)
            }
            const absDir = join(projectRoot, clean)
            try {
              if (!existsSync(absDir) || !lstatSync(absDir).isDirectory()) {
                throw new WorkbenchError('INVALID_INPUT', `请选择工程内现有的普通目录：${clean}`)
              }
            } catch (error) {
              if (error instanceof WorkbenchError) throw error
              throw new WorkbenchError('INVALID_INPUT', `请选择工程内现有的普通目录：${clean}`)
            }
            dirMap[clean] = true
          }
        }
        const nextRule = { mode: change.mode, directories: dirMap, review: false,
          ...(change.mode === 'related' ? { siblings: checkSiblingSelection(projectRoot, change.siblingIds ?? [], siblings) } : {}) }
        if (JSON.stringify(options.folders[change.projectId] ?? null) !== JSON.stringify(nextRule)) {
          if (this.ctx.onManualConfigSnapshot) {
            extraRecords.push(...this.ctx.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), `手工修改工程 ${change.projectId} 目录范围`))
          }
          const previous = options.folders[change.projectId]
          const narrowing = (!previous || previous.mode === 'related' && !previous.review) &&
            (change.mode === 'blocked' || change.mode === 'project' || change.mode === 'selected' ||
              change.mode === 'related' && (nextRule.siblings ?? []).every(item => previous?.siblings?.some(old => old.id === item.id)))
          extraRecords.push(...this.collectScopeRevocations(id, change.projectId, narrowing))
          options.folders[change.projectId] = nextRule
        }
        break
      }
      case 'skills':
      case 'includeGlobalSkills':
      case 'includeBundleSkills':
        throw new WorkbenchError('CONFLICT','旧版来源开关已停用，请刷新后使用技能组合。',409)
      case 'guiControl': {
        const hasActiveAssistantRound = this.ctx.jobLedger.listJobs().some(row => {
          if (terminalJobStatus(String(row.status ?? ''))) return false
          const botMeta = (row.bot && typeof row.bot === 'object' ? row.bot : {}) as ModelRow
          return String(botMeta.assistantId ?? '') === id
        })
        if (hasActiveAssistantRound) {
          throw new WorkbenchError('CONFLICT', '该助手当前存在未终态在途或待答复轮次，已锁定 GUI 权限与白名单修改。', 409)
        }
        const validated = sanitizeAssistantGuiControlConfig(change.guiControl)
        if (!validated.ok) {
          throw new WorkbenchError('INVALID_INPUT', validated.error, 400)
        }
        if (JSON.stringify(options.guiControl) !== JSON.stringify(validated.value)) {
          if (this.ctx.onManualConfigSnapshot) {
            extraRecords.push(...this.ctx.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), '手工修改桌面与浏览器控制权限与白名单'))
          }
          options.guiControl = validated.value
        }
        break
      }
      case 'delegation': {
        const nextPolicy = parseAssistantDelegationPolicy(change.delegation)
        if (JSON.stringify(options.delegation) !== JSON.stringify(nextPolicy)) {
          if (this.ctx.onManualConfigSnapshot) {
            extraRecords.push(...this.ctx.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), '手工修改多 Bot 委派协作策略'))
          }
          options.delegation = nextPolicy
        }
        break
      }
    }

    options.memories = withPendingConflicts(options.memories)
    options.revision += 1
    const optEvents: StagedDomainEventInput[] = []
    if (personalSyncCategory) {
      optEvents.push(toContextEvent({
        scope: 'personal',
        assistantId: id,
        category: personalSyncCategory,
        reason: personalSyncReason,
        summary: memorySummary || personalSyncReason,
      }))
    }
    const optEffects = {
      records: [
        ...extraRecords,
        { kind: BOT_OPTIONS_KIND, id, payload: options },
      ],
    }
    const { revoked: revokedSuppressions } = commitPersonal(this.ctx, id, optEffects, optEvents,
      personalSyncCategory === 'B' ? personalSyncReason : null, memoryMutated ? {
        revision: options.revision, action: memoryAction, summary: memorySummary, undoneEntryId: memoryUndoneEntryId,
        beforeSnapshot: beforeMemories, afterSnapshot: options.memories,
      } : undefined, suppressionTextsToRecord, lifted, undo)
    const memoryBudget = largestResidentBudget(options.memories)
    return {
      ...options,
      memoryBudget,
      activeMemoryCount: countActiveSavedMemories(options.memories),
      maxMemoryEntries: MAX_MEMORY_ENTRIES,
      suppressionCount: this.ctx.memoryFacts?.listSuppressions('personal', id).length ?? 0,
      ...(revokedSuppressions > 0 ? { revokedSuppressions } : {}),
      ...(personalSyncCategory ? { syncCategory: personalSyncCategory } : {}),
      ...(requireNewChatHint ? { requireNewChatHint: true, newChatHintMessage: '因触发类别 B 敏感撤回/回退，已断开运行中单聊的旧原生续接，请新建干净会话继续。' } : {}),
      ...(downgradedToTopicRecall ? { downgradedToTopicRecall: true } : {}),
    } as StoredOptions
  }

  /** FR-07.3: Atomic tidy-up application for personal memories with composite LIFO Undo & Category B cascade. */
  applyTidyMemories(
    assistantId: string,
    expectedRevision: number,
    nextMemories: Array<Record<string, unknown>>,
    retiredTexts: readonly string[],
    summary: string,
    hasRemovalOrMergeArchive: boolean,
  ): { options: StoredOptions, budget: MemoryBudgetSnapshot, journalId: string } {
    const id = identifier.parse(assistantId)
    const catalog = loadBotCatalog(this.ctx.directoryRepo)
    const bot = catalog.assistants.find(item => item.id === id)
    if (!bot || bot.archived === true) {
      throw new WorkbenchError('CONFLICT', '助手不存在或已归档，无法应用记忆体检整理。', 409)
    }
    const options = parseOptions(this.ctx.directoryRepo.findForWrite(BOT_OPTIONS_KIND, id))
    if (options.revision !== expectedRevision) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '个人记忆已更新，请重新发起记忆体检。', 409)
    }
    if (countActiveSavedMemories(nextMemories) > MAX_MEMORY_ENTRIES) {
      throw new WorkbenchError('CONFLICT', '体检应用后活跃记忆条数超过 64 条上限，已拒绝落账。', 409)
    }
    const budget = largestResidentBudget(nextMemories)
    if (budget.exceeded) {
      throw new WorkbenchError('CONFLICT', '体检应用后常驻个人记忆超出体积上限，已拒绝落账。', 409)
    }

    const beforeMemories = structuredClone(options.memories)
    const nextOptions: StoredOptions = {
      ...options,
      memories: nextMemories,
      revision: options.revision + 1,
    }
    const reason = hasRemovalOrMergeArchive ? 'personal_memory_tidy_retire' : 'personal_memory_tidy_demote'
    const { journalId } = commitPersonal(this.ctx, id,
      { records: [{ kind: BOT_OPTIONS_KIND, id, payload: nextOptions }] }, [toContextEvent({
        scope: 'personal', assistantId: id, category: hasRemovalOrMergeArchive ? 'B' : 'A', reason, summary,
      })], hasRemovalOrMergeArchive ? reason : null, {
        revision: nextOptions.revision, action: 'tidy', summary, beforeSnapshot: beforeMemories, afterSnapshot: nextMemories,
      }, retiredTexts)
    return { options: nextOptions, budget, journalId }
  }
}
