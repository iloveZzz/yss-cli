import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import {
  isSuppressedExternalCuaSkill,
  pinProjectCheckout,
  sanitizeAssistantGuiControlConfig,
} from '../../../execution-sandbox/index.js'
import {
  BOT_MEMORY_JOURNAL_KIND,
  computeMemoryBudget,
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
  validateBotMemoryText,
  type LocalBotsAdminContext,
  type StoredOptions,
} from './admin-types-and-options.js'
import { discoverAssistantSkills, roleSkillStatus } from './skill-discovery-service.js'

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
      repositoryKey: 'git:'+pinned.gitBaseline.commonDirIdentity.volume+':'+pinned.gitBaseline.commonDirIdentity.index,
    }
  }

  /** Load assistant preferences, directory scope, and discovered skills. */
  configuration(assistantId: string, query: { projectId?: unknown, path?: unknown, channel?: unknown, composer?: unknown }) {
    const id = identifier.parse(assistantId)
    const rawOptions = parseOptions(this.ctx.directoryRepo.find(BOT_OPTIONS_KIND, id))
    const channelView = query.channel === '1' || query.channel === 'true'
    const options: StoredOptions = channelView
      ? { ...rawOptions, memories: [] }
      : rawOptions
    const catalog = loadBotCatalog(this.ctx.directoryRepo)
    const bot = catalog.assistants.find(item => item.id === id)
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

    const projectId = typeof query.projectId === 'string' && query.projectId.trim() ? identifier.parse(query.projectId.trim()) : null
    const subPath = typeof query.path === 'string' && query.path.trim() ? query.path.trim() : ''
    if (projectId) {
      const project = this.ctx.workbench.project(projectId)
      const rootPath = getRoot(project)
      directories = listTopDirectories(rootPath, subPath || undefined)
      scope = computeBotFolderScope(options, projectId, rootPath)
    } else if (subPath && existsSync(subPath)) {
      directories = listTopDirectories(subPath)
    }

    const composer = query.composer === '1'
    const enrichedSkills = discoverAssistantSkills(
      this.ctx.workbench,
      options,
      projectId,
      undefined,
      profile,
      scope,
      composer,
      this.ctx.bundleProfiles?.cachedCatalogSync(),
    )
    const residentTexts = options.memories
      .filter(m => m.state === 'saved' && m.pinned !== false && m.archived !== true && typeof m.text === 'string')
      .map(m => String(m.text))
    const memoryBudget = computeMemoryBudget(residentTexts)
    const memoryJournal = channelView ? [] : (this.ctx.memoryFacts?.listJournal('personal', id) ?? [])
    const activeMemoryCount = countActiveSavedMemories(options.memories)
    const suppressionCount = channelView ? 0 : (this.ctx.memoryFacts?.listSuppressions('personal', id).length ?? 0)

    return {
      options,
      scope,
      directories,
      skills: composer ? enrichedSkills.filter(skill => !skill.manualOnly) : enrichedSkills,
      roleSkill: channelView ? null : roleSkillStatus(profile, enrichedSkills.filter(skill => !skill.manualOnly), options.skills),
      ...(composer ? { composerSkills: enrichedSkills.filter(skill => skill.selectable) } : {}),
      memoryBudget,
      memoryJournal,
      activeMemoryCount,
      maxMemoryEntries: MAX_MEMORY_ENTRIES,
      suppressionCount,
    }
  }

  collectScopeRevocations(assistantId: string, projectId: string | null): Array<{ kind: string, id: string, payload: ModelRow }> {
    const applies = (checkout: unknown) => {
      if (!checkout || typeof checkout !== 'object' || Array.isArray(checkout)) return false
      const pid = (checkout as ModelRow).projectId
      return typeof pid === 'string' && (projectId === null || pid === projectId)
    }
    const blocked = new Set<string>()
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
        blocked.add(bot.conversationId)
      }
    }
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
  changeConfiguration(assistantId: string, body: unknown): StoredOptions {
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

    // Idempotent duplicate confirmation of an already-saved candidate memory (FR-19 / AC-30).
    if (
      change.action === 'confirmMemory'
      && options.memories.some(m => m.id === change.id && m.state === 'saved' && m.text === change.text.trim())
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
    let revokedSuppressions = 0
    let skillDelta: { disabledSkillIds: string[], addedSkillIds: string[], changedSkillIds: string[] } | null = null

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
      case 'saveMemory': {
        const text = validateBotMemoryText(change.text)
        const topic = change.topic?.trim() || '默认'
        const pinned = change.pinned !== false
        const now = new Date().toISOString()
        const existingIdx = options.memories.findIndex(m => m.id === change.id && m.state === 'saved')
        if (existingIdx >= 0) {
          const prev = options.memories[existingIdx]!
          options.memories[existingIdx] = {
            ...prev,
            text,
            topic: change.topic?.trim() || (typeof prev.topic === 'string' ? prev.topic : '默认'),
            ...(change.aliases !== undefined ? { aliases: change.aliases } : {}),
            ...(change.pathPrefixes !== undefined ? { pathPrefixes: change.pathPrefixes } : {}),
            pinned: change.pinned !== undefined ? change.pinned : (prev.pinned !== false),
            locked: change.locked !== undefined ? change.locked : Boolean(prev.locked),
            archived: false,
            updatedAt: now,
          }
          memoryAction = 'edit'
          memorySummary = `编辑个人记忆（${topic}）`
          // CM-Q11 / FR-02.3: regular text edit uses Category A Delta; explicit sensitiveRetraction checkbox triggers Category B!
          if (change.sensitiveRetraction === true) {
            personalSyncCategory = 'B'
            personalSyncReason = 'personal_memory_sensitive_retraction'
            requireNewChatHint = true
          } else {
            personalSyncCategory = 'A'
            personalSyncReason = 'personal_memory_edit'
          }
        } else {
          const activeSavedCount = countActiveSavedMemories(options.memories)
          if (
            change.id.length > 64
            || !/^[A-Za-z0-9-]+$/.test(change.id)
            || activeSavedCount >= MAX_MEMORY_ENTRIES
            || options.memories.some(m => m.id === change.id)
          ) {
            throw new WorkbenchError('INVALID_INPUT', '新增记忆标识无效，或已达到活跃记忆数量上限（64 条）。')
          }
          options.memories.push({
            id: change.id,
            text,
            topic,
            ...(change.aliases?.length ? { aliases: change.aliases } : {}),
            ...(change.pathPrefixes?.length ? { pathPrefixes: change.pathPrefixes } : {}),
            pinned,
            locked: change.locked === true,
            archived: false,
            state: 'saved',
            conversationId: null,
            roundId: null,
            updatedAt: now,
          })
          memoryAction = 'create'
          memorySummary = `新增个人记忆（${topic}）`
          personalSyncCategory = 'A'
          personalSyncReason = 'personal_memory_create'
        }
        const residentTexts = options.memories
          .filter(m => m.state === 'saved' && m.pinned !== false && m.archived !== true && typeof m.text === 'string')
          .map(m => String(m.text))
        const budget = computeMemoryBudget(residentTexts)
        if (budget.exceeded && pinned) {
          throw new WorkbenchError(
            'CONFLICT',
            `个人记忆常驻注入已超出体积上限（${budget.residentLines}/${budget.maxLines} 行，${budget.residentBytes}/${budget.maxBytes} 字节），请先归档精简或设为专题按需召回。`,
            409,
          )
        }
        this.ctx.memoryFacts?.liftSuppressionForText('personal', id, text)
        memoryMutated = true
        break
      }
      case 'confirmMemory': {
        const text = validateBotMemoryText(change.text)
        const topic = change.topic?.trim() || '默认'
        const pinned = change.pinned !== false
        const candidateIdx = options.memories.findIndex(m => m.id === change.id && m.state === 'candidate')
        if (candidateIdx < 0) {
          throw new WorkbenchError('CONFLICT', '该候选已处理，请重新核对。', 409)
        }
        const activeSavedCount = countActiveSavedMemories(options.memories)
        if (activeSavedCount >= MAX_MEMORY_ENTRIES) {
          throw new WorkbenchError('CONFLICT', '已达到活跃个人记忆上限（64 条），请先归档精简。', 409)
        }
        options.memories[candidateIdx] = {
          ...options.memories[candidateIdx],
          text,
          topic,
          ...(change.aliases !== undefined ? { aliases: change.aliases } : {}),
          ...(change.pathPrefixes !== undefined ? { pathPrefixes: change.pathPrefixes } : {}),
          pinned,
          locked: change.locked === true,
          archived: false,
          state: 'saved',
          updatedAt: new Date().toISOString(),
        }
        const residentTexts = options.memories
          .filter(m => m.state === 'saved' && m.pinned !== false && m.archived !== true && typeof m.text === 'string')
          .map(m => String(m.text))
        const budget = computeMemoryBudget(residentTexts)
        if (budget.exceeded && pinned) {
          throw new WorkbenchError(
            'CONFLICT',
            `个人记忆常驻注入已超出体积上限（${budget.residentLines}/${budget.maxLines} 行，${budget.residentBytes}/${budget.maxBytes} 字节），请先归档精简或取消常驻。`,
            409,
          )
        }
        this.ctx.memoryFacts?.liftSuppressionForText('personal', id, text)
        memoryAction = 'confirm'
        memorySummary = `确认候选个人记忆（${topic}）`
        personalSyncCategory = 'A'
        personalSyncReason = 'personal_memory_confirm'
        memoryMutated = true
        break
      }
      case 'lockMemory': {
        const target = options.memories.find(m => m.id === change.id && m.state === 'saved' && m.archived !== true)
        if (!target) throw new WorkbenchError('NOT_FOUND', '未找到可设置锁定的活跃个人记忆。', 404)
        target.locked = change.locked
        target.updatedAt = new Date().toISOString()
        memoryAction = 'lock'
        memorySummary = change.locked ? '锁定强约束个人记忆' : '解除个人记忆锁定'
        personalSyncCategory = 'A'
        personalSyncReason = 'personal_memory_lock_toggle'
        memoryMutated = true
        break
      }
      case 'archiveMemory': {
        const target = options.memories.find(m => m.id === change.id && m.state === 'saved' && m.archived !== true)
        if (!target) throw new WorkbenchError('NOT_FOUND', '未找到可归档的已确认记忆。', 404)
        if (typeof target.text === 'string' && target.text.trim()) suppressionTextsToRecord.push(target.text)
        target.archived = true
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
        let restored = structuredClone(latest.beforeSnapshot) as Array<Record<string, unknown>>
        const budget = computeMemoryBudget(
          restored
            .filter(m => m.state === 'saved' && m.pinned !== false && m.archived !== true && typeof m.text === 'string')
            .map(m => String(m.text)),
        )
        if (budget.exceeded) {
          downgradedToTopicRecall = true
          restored = restored.map(m => (m.state === 'saved' && m.archived !== true ? { ...m, pinned: false } : m))
        }
        options.memories = restored
        revokedSuppressions = this.ctx.memoryFacts.removeSuppressionsByIds(latest.suppressionIds, latest.id)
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
        if (target && target.roundId) {
          target.state = 'ignored'
          target.text = ''
          target.updatedAt = new Date().toISOString()
        } else {
          options.memories = options.memories.filter(m => m.id !== change.id)
        }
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
            extraRecords.push(...this.ctx.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), '修改新会话的默认项目'))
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
          extraRecords.push(...this.collectScopeRevocations(id, null))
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
        const nextRule = { mode: change.mode, directories: dirMap, review: false }
        if (JSON.stringify(options.folders[change.projectId] ?? null) !== JSON.stringify(nextRule)) {
          if (this.ctx.onManualConfigSnapshot) {
            extraRecords.push(...this.ctx.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), `手工修改工程 ${change.projectId} 目录范围`))
          }
          extraRecords.push(...this.collectScopeRevocations(id, change.projectId))
          options.folders[change.projectId] = nextRule
        }
        break
      }
      case 'skills': {
        const prevSkills = options.skills
        if (this.ctx.onManualConfigSnapshot) {
          extraRecords.push(...this.ctx.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), '手工修改已分配技能'))
        }
        const disabledSkillIds: string[] = []
        const addedSkillIds: string[] = []
        const changedSkillIds: string[] = []
        for (const [skillId, nextChoice] of Object.entries(change.choices)) {
          const derived = nextChoice.name ?? skillId.split('/').pop() ?? skillId
          if (nextChoice.enabled && isSuppressedExternalCuaSkill(derived)) {
            throw new WorkbenchError(
              'FORBIDDEN',
              '原版 cua-driver 外部技能已由工作台内置受控桌面控制纪律接管，无需且不允许手动启用。',
              403,
            )
          }
          const prevChoice = prevSkills[skillId]
          if (nextChoice.enabled === false && (!prevChoice || prevChoice.enabled !== false)) {
            disabledSkillIds.push(skillId)
          } else if (nextChoice.enabled === true && (!prevChoice || prevChoice.enabled === false)) {
            addedSkillIds.push(skillId)
          } else if (prevChoice && prevChoice.fingerprint !== nextChoice.fingerprint) {
            changedSkillIds.push(skillId)
          }
        }
        options.skills = { ...options.skills, ...change.choices }
        if (disabledSkillIds.length || addedSkillIds.length || changedSkillIds.length) {
          skillDelta = { disabledSkillIds, addedSkillIds, changedSkillIds }
        }
        break
      }
      case 'includeGlobalSkills':
        options.includeGlobalSkills = change.enabled
        break
      case 'includeBundleSkills':
        options.includeBundleSkills = change.enabled
        break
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
    if (skillDelta) {
      optEvents.push(toContextEvent({
        scope: 'skill',
        assistantId: id,
        ...skillDelta,
      }))
    }
    const optEffects = {
      records: [
        ...extraRecords,
        { kind: BOT_OPTIONS_KIND, id, payload: options },
      ],
    }
    if (this.ctx.unitOfWork) this.ctx.unitOfWork.commitEffects(optEffects, optEvents)
    else this.ctx.store.commitEffects(optEffects)
    if (memoryMutated && this.ctx.memoryFacts) {
      const journal = this.ctx.memoryFacts.recordJournal({
        scope: 'personal',
        ownerId: id,
        revision: options.revision,
        action: memoryAction,
        summary: memorySummary,
        ...(memoryUndoneEntryId ? { undoneEntryId: memoryUndoneEntryId } : {}),
        beforeSnapshot: beforeMemories,
        afterSnapshot: structuredClone(options.memories),
      })
      if (suppressionTextsToRecord.length > 0) {
        const suppressionIds = this.ctx.memoryFacts.recordSuppressionFingerprints('personal', id, suppressionTextsToRecord, journal.id)
        if (suppressionIds.length) {
          journal.suppressionIds = suppressionIds
          this.ctx.memoryRepo.save(BOT_MEMORY_JOURNAL_KIND, journal.id, journal as unknown as ModelRow)
        }
      }
    }
    const residentTexts = options.memories
      .filter(m => m.state === 'saved' && m.pinned !== false && m.archived !== true && typeof m.text === 'string')
      .map(m => String(m.text))
    const memoryBudget: MemoryBudgetSnapshot = computeMemoryBudget(residentTexts)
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
    const residentTexts = nextMemories
      .filter(m => m.state === 'saved' && m.pinned !== false && m.archived !== true && typeof m.text === 'string')
      .map(m => String(m.text))
    const budget = computeMemoryBudget(residentTexts)
    if (budget.exceeded) {
      throw new WorkbenchError('CONFLICT', '体检应用后常驻个人记忆超出体积上限，已拒绝落账。', 409)
    }

    const beforeMemories = structuredClone(options.memories)
    const nextOptions: StoredOptions = {
      ...options,
      memories: nextMemories,
      revision: options.revision + 1,
    }
    if (this.ctx.unitOfWork) {
      this.ctx.unitOfWork.commitEffects({ records: [{ kind: BOT_OPTIONS_KIND, id, payload: nextOptions }] }, [toContextEvent({
        scope: 'personal', assistantId: id, category: hasRemovalOrMergeArchive ? 'B' : 'A',
        reason: hasRemovalOrMergeArchive ? 'personal_memory_tidy_retire' : 'personal_memory_tidy_demote', summary,
      })])
    } else {
      this.ctx.directoryRepo.save(BOT_OPTIONS_KIND, id, nextOptions)
    }
    let journalId = ''
    if (this.ctx.memoryFacts) {
      const journal = this.ctx.memoryFacts.recordJournal({
        scope: 'personal',
        ownerId: id,
        revision: nextOptions.revision,
        action: 'tidy',
        summary,
        beforeSnapshot: beforeMemories,
        afterSnapshot: structuredClone(nextMemories),
      })
      journalId = journal.id
      const suppressionIds = this.ctx.memoryFacts.recordSuppressionFingerprints('personal', id, retiredTexts, journal.id)
      if (suppressionIds.length) {
        journal.suppressionIds = suppressionIds
        this.ctx.memoryRepo.save(BOT_MEMORY_JOURNAL_KIND, journal.id, journal as unknown as ModelRow)
      }
    }
    return { options: nextOptions, budget, journalId }
  }
}
