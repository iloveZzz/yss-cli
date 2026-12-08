import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { pinProjectCheckout } from './bot-delivery-worktree.js'
import {
  assertNoMemorySecrets,
  computeMemoryBudget,
  type BotMemoryFactsService,
  type MemoryBudgetSnapshot,
  type MemoryJournalEntry,
} from './bot-memory-facts.js'
import { isProtectedFileName, probeDsh } from './dsh-acp.js'
import { recordedJob, terminalJobStatus } from './history.js'
import type { LocalBots } from './local-bots.js'
import { missing } from './paths.js'
import { probePi } from './pi-runtime.js'
import { identifier, opaqueId, sha256, WorkbenchError } from './protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from './store.js'
import { getRoot, Workbench } from './workbench.js'

const BOT_CATALOG_KIND = 'botCatalog'
const BOT_CONVERSATION_KIND = 'botConversation'
const BOT_OPTIONS_KIND = 'botAssistantOptions'
const BOT_CREATION_KIND = 'botCreation'

const botProfileSchema = z.enum(['custom', 'spec', 'frontend', 'backend'])
const piModelSchema = z.object({
  provider: z.string().min(1).max(64),
  id: z.string().min(1).max(128),
}).strict()

const botRuntimeSchema = z.object({
  host: z.enum(['pi', 'dsh', 'grok']),
  model: piModelSchema.nullable().default(null),
  thinkingLevel: z.string().max(32).optional(),
})

const assistantSettingsSchema = z.object({
  name: z.string().trim().min(1).max(128),
  title: z.string().max(256).default(''),
  profile: botProfileSchema.default('custom'),
  instruction: z.string().max(32 * 1024).default(''),
  runtime: botRuntimeSchema,
})

const channelSettingsSchema = z.object({
  name: z.string().trim().min(1).max(128),
  title: z.string().max(256).default(''),
  instruction: z.string().max(32 * 1024).default(''),
  memberIds: z.array(identifier).min(1).max(100),
  defaultAssistantId: identifier,
  purpose: z.string().max(32 * 1024).default(''),
  expectedDelivery: z.string().max(32 * 1024).default(''),
  memberDuties: z.record(z.string(), z.string().max(2048)).default({}),
})

const creationBodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('saveAssistant'),
    version: z.int().nonnegative(),
    settings: assistantSettingsSchema,
    sourceId: identifier.optional(),
    sourceRevision: z.int().nonnegative().optional(),
  }).strict(),
  z.object({
    action: z.literal('saveChannel'),
    version: z.int().nonnegative(),
    settings: channelSettingsSchema,
  }).strict(),
])

const skillChoiceSchema = z.object({
  fingerprint: z.string().min(1).max(128),
  enabled: z.boolean(),
}).strict()

const optionsChangeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('memoryEnabled'), revision: z.int().nonnegative(), enabled: z.boolean() }).strict(),
  z.object({
    action: z.enum(['saveMemory', 'confirmMemory']),
    revision: z.int().nonnegative(),
    id: z.string().min(1).max(128),
    text: z.string().min(1).max(600),
    topic: z.string().trim().min(1).max(64).optional(),
    pinned: z.boolean().optional(),
  }).strict(),
  z.object({ action: z.literal('archiveMemory'), revision: z.int().nonnegative(), id: z.string().min(1).max(128) }).strict(),
  z.object({ action: z.literal('undoMemory'), revision: z.int().nonnegative() }).strict(),
  z.object({ action: z.literal('forgetMemory'), revision: z.int().nonnegative(), id: z.string().min(1).max(128) }).strict(),
  z.object({
    action: z.literal('permission'),
    revision: z.int().nonnegative(),
    permission: z.enum(['readOnly', 'requestEdit']),
  }).strict(),
  z.object({
    action: z.literal('folders'),
    revision: z.int().nonnegative(),
    projectId: identifier,
    mode: z.enum(['default', 'selected', 'blocked']),
    directories: z.array(z.string().max(512)).max(200),
  }).strict(),
  z.object({
    action: z.literal('skills'),
    revision: z.int().nonnegative(),
    choices: z.record(z.string(), skillChoiceSchema),
  }).strict(),
  z.object({
    action: z.literal('includeGlobalSkills'),
    revision: z.int().nonnegative(),
    enabled: z.boolean(),
  }).strict(),
])

interface StoredCatalog {
  [key: string]: unknown
  version: number
  assistants: ModelRow[]
  channels: ModelRow[]
  folders: ModelRow[]
}

interface StoredOptions {
  [key: string]: unknown
  revision: number
  memoryEnabled: boolean
  memories: Array<Record<string, unknown>>
  permission: 'readOnly' | 'requestEdit'
  includeGlobalSkills: boolean
  skills: Record<string, { fingerprint: string, enabled: boolean }>
  folders: Record<string, { mode: 'default' | 'selected' | 'blocked', directories: Record<string, unknown>, review: boolean }>
}

function asArray(value: unknown): ModelRow[] {
  return Array.isArray(value) ? value.filter((x): x is ModelRow => Boolean(x && typeof x === 'object' && !Array.isArray(x))) : []
}

function freshConversation(ownerId: string, title: string, runtime: unknown): ModelRow {
  return {
    id: newId(),
    ownerId,
    title,
    archived: false,
    createdAt: new Date().toISOString(),
    version: 0,
    runtime: runtime ?? null,
    checkout: null,
    draft: {
      version: 0,
      text: '',
      assistantId: null,
      needsRecipient: false,
      reference: null,
      expectedDelivery: [],
    },
    grant: null,
  }
}

function defaultOptions(): StoredOptions {
  return {
    revision: 0,
    memoryEnabled: true,
    memories: [],
    permission: 'requestEdit',
    includeGlobalSkills: false,
    skills: {},
    folders: {},
  }
}

function parseOptions(raw: ModelRow | null): StoredOptions {
  if (!raw) return defaultOptions()
  return {
    revision: typeof raw.revision === 'number' ? raw.revision : 0,
    memoryEnabled: raw.memoryEnabled !== false,
    memories: Array.isArray(raw.memories) ? (raw.memories as Array<Record<string, unknown>>) : [],
    permission: raw.permission === 'readOnly' ? 'readOnly' : 'requestEdit',
    includeGlobalSkills: raw.includeGlobalSkills === true,
    skills:
      raw.skills && typeof raw.skills === 'object' && !Array.isArray(raw.skills)
        ? (raw.skills as Record<string, { fingerprint: string, enabled: boolean }>)
        : {},
    folders:
      raw.folders && typeof raw.folders === 'object' && !Array.isArray(raw.folders)
        ? (raw.folders as StoredOptions['folders'])
        : {},
  }
}

export interface BotFolderScope {
  mode: 'default' | 'selected' | 'blocked'
  directories: Record<string, unknown>
  unavailable: string[]
  reason: string | null
}

export function parseBotAssistantOptions(raw: ModelRow | null): StoredOptions {
  return parseOptions(raw)
}

export function computeBotFolderScope(options: StoredOptions, projectId: string, rootPath: string): BotFolderScope {
  const folderCfg = options.folders[projectId]
  if (!folderCfg) {
    return { mode: 'default', directories: {}, unavailable: [], reason: null }
  }
  if (folderCfg.review) {
    return { mode: 'blocked', directories: {}, unavailable: [], reason: '复制的目录范围需重新核对' }
  }
  if (folderCfg.mode === 'blocked') {
    return { mode: 'blocked', directories: {}, unavailable: [], reason: '助手禁止访问该工程的文件' }
  }
  if (folderCfg.mode !== 'selected') {
    return { mode: 'default', directories: {}, unavailable: [], reason: null }
  }
  const directories: Record<string, unknown> = {}
  const unavailable: string[] = []
  for (const [dir, value] of Object.entries(folderCfg.directories ?? {})) {
    const clean = dir.trim()
    const segments = clean.split('/')
    const unsafe = !clean || segments.some(seg => !seg || seg === '.' || seg === '..' || isProtectedFileName(seg))
    if (!unsafe) {
      const abs = join(rootPath, clean)
      try {
        if (existsSync(abs) && lstatSync(abs).isDirectory()) {
          directories[clean] = value
          continue
        }
      } catch {
        // Invalid or unreadable directory is treated as unavailable.
      }
    }
    unavailable.push(dir)
  }
  return {
    mode: 'selected',
    directories,
    unavailable,
    reason: Object.keys(directories).length === 0 ? '当前没有已核对且有效的允许目录' : null,
  }
}

const MAX_MEMORY_ENTRIES = 64
const MAX_MEMORY_TEXT_CHARS = 500
const MAX_MEMORY_CANDIDATE_BYTES = 240
const MAX_SKILL_FILE_BYTES = 64 * 1024
const MAX_SKILL_CONTENT_BUDGET = 48 * 1024

const MEMORY_FORBIDDEN_SUBSTRINGS = [
  'bearer ',
  'password',
  'api_key',
  'api-key',
  'secret',
  'private key',
  'token=',
  'http://',
  'https://',
  '凭据',
  '密钥',
  '密码',
  '.env',
  '.git/',
  '授权码',
  '日志原文',
  'sk-',
]

const PROFILE_DEFAULT_SKILLS: Record<string, readonly string[]> = {
  custom: [],
  spec: ['yss-build-spec', 'yss-design-ui', 'yss-research', 'yss-analyze-business'],
  frontend: ['yss-frontend-application', 'vue-best-practices', 'shadcn-vue'],
  backend: ['yss-domain', 'yss-application', 'yss-repository', 'yss-web-controller'],
}

export interface DiscoveredBotSkill {
  id: string
  name: string
  description: string
  source: string
  available: boolean
  reason: string | null
  fingerprint: string
  enabled: boolean
  content: string
}

export function validateBotMemoryText(raw: string): string {
  const text = raw.trim()
  if (!text || [...text].length > MAX_MEMORY_TEXT_CHARS) {
    throw new WorkbenchError('INVALID_INPUT', '记忆内容不能为空且不超过 500 字。')
  }
  assertNoMemorySecrets('personal-memory', text)
  const lower = text.toLowerCase()
  if (
    text.split(/\r?\n/).length > 4
    || MEMORY_FORBIDDEN_SUBSTRINGS.some(part => lower.includes(part))
  ) {
    throw new WorkbenchError('INVALID_INPUT', '记忆只接受通用偏好和工作约定，请移除凭据、链接和原始日志。')
  }
  return text
}

export function proposeMemoryCandidate(
  store: WorkbenchStore,
  assistantId: string,
  conversationId: string,
  roundId: string,
  prompt: string,
): boolean {
  const firstSentence = prompt
    .trim()
    .split(/[\n。！？]/)[0]
    ?.trim() ?? ''
  if (
    !firstSentence
    || Buffer.byteLength(firstSentence, 'utf8') > MAX_MEMORY_CANDIDATE_BYTES
    || !['以后', '今后', '往后', '从现在起', '请记住'].some(prefix => firstSentence.startsWith(prefix))
    || !['结论', '清单', '语言', '格式', '简要', '详细', '依据', '步骤'].some(keyword => firstSentence.includes(keyword))
  ) {
    return false
  }
  let text: string
  try {
    text = validateBotMemoryText(firstSentence)
  } catch {
    return false
  }
  const options = parseOptions(store.extensionById(BOT_OPTIONS_KIND, assistantId))
  if (
    options.memories.length >= MAX_MEMORY_ENTRIES
    || options.memories.some(row => row.id === roundId || row.text === text)
  ) {
    return false
  }
  options.memories.push({
    id: roundId,
    text,
    state: 'candidate',
    conversationId,
    roundId,
    updatedAt: new Date().toISOString(),
  })
  options.revision += 1
  store.saveExtension(BOT_OPTIONS_KIND, assistantId, options)
  return true
}

function fingerprintMatches(stored: string, current: string): boolean {
  if (stored === current) return true
  // Backward compatibility for legacy 16-hex prefix fingerprints stored before full SHA-256 alignment.
  return stored.length === 16 && current.startsWith(stored)
}

function isProfileDefaultSkill(profile: string | undefined, name: string): boolean {
  const defaults = PROFILE_DEFAULT_SKILLS[profile ?? 'custom'] ?? []
  return defaults.includes(name)
}

export function discoverBotSkills(dir: string, sourceLabel: string) {
  return discoverSkillFiles(dir, sourceLabel).map(({ content: _content, ...rest }) => rest)
}

export function discoverAssistantSkillsWithContent(
  workbench: Workbench,
  options: StoredOptions,
  currentProjectId?: string | null,
  currentCheckoutRoot?: string | null,
  profile?: string,
  folderScope?: BotFolderScope | null,
): DiscoveredBotSkill[] {
  const seenIds = new Set<string>()
  const seenRoots = new Set<string>()
  const collected: Array<ReturnType<typeof discoverSkillFiles>[number]> = []

  const collectFromRoot = (rootPath: string, sourceLabel: string, allowedRelCheck?: (relPath: string) => boolean) => {
    if (!rootPath || seenRoots.has(rootPath)) return
    seenRoots.add(rootPath)
    for (const skill of discoverSkillFiles(rootPath, sourceLabel)) {
      if (seenIds.has(skill.id)) continue
      seenIds.add(skill.id)
      const inAllowedFolder = allowedRelCheck ? allowedRelCheck(skill.relPath) : true
      collected.push({
        ...skill,
        available: skill.available && inAllowedFolder,
        reason: skill.reason ?? (inAllowedFolder ? null : '技能来源不在本轮允许的工程目录中'),
      })
    }
  }

  const currentScopeAllows = (relPath: string) => {
    if (!folderScope || folderScope.mode === 'default') return true
    if (folderScope.mode === 'blocked') return false
    const dirs = Object.keys(folderScope.directories)
    return dirs.some(prefix => relPath === prefix || relPath.startsWith(`${prefix}/`))
  }

  if (currentProjectId && options.folders[currentProjectId]?.mode !== 'blocked') {
    try {
      const project = workbench.project(currentProjectId)
      const name = typeof project.name === 'string' && project.name.trim() ? project.name.trim() : 'project'
      collectFromRoot(currentCheckoutRoot || getRoot(project), `文件夹 · ${name}`, currentScopeAllows)
    } catch {
      if (currentCheckoutRoot) collectFromRoot(currentCheckoutRoot, 'project', currentScopeAllows)
    }
  } else if (currentCheckoutRoot && folderScope?.mode !== 'blocked') {
    collectFromRoot(currentCheckoutRoot, 'project', currentScopeAllows)
  }

  for (const [configuredProjectId, rule] of Object.entries(options.folders)) {
    if (rule.mode === 'blocked') continue
    try {
      const project = workbench.project(configuredProjectId)
      const name = typeof project.name === 'string' && project.name.trim() ? project.name.trim() : configuredProjectId
      collectFromRoot(getRoot(project), `文件夹 · ${name}`)
    } catch {
      // Ignore projects removed from workbench registry.
    }
  }

  if (options.includeGlobalSkills) {
    for (const skill of discoverSkillFiles(homedir(), 'user')) {
      if (seenIds.has(skill.id)) continue
      seenIds.add(skill.id)
      collected.push(skill)
    }
  }

  const result: DiscoveredBotSkill[] = collected.map((skill) => {
    const chosen = options.skills[skill.id]
    const drifted = Boolean(chosen && !fingerprintMatches(chosen.fingerprint, skill.fingerprint))
    const reason = drifted
      ? '技能内容已更新，请重新核对这一版本'
      : skill.reason
    const defaultEnabled = skill.source !== 'user'
      ? (profile && profile !== 'custom' ? isProfileDefaultSkill(profile, skill.name) || !PROFILE_DEFAULT_SKILLS[profile]?.length : true)
      : isProfileDefaultSkill(profile, skill.name)
    return {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      source: skill.source,
      fingerprint: skill.fingerprint,
      enabled: chosen ? chosen.enabled : defaultEnabled,
      available: reason === null,
      reason,
      content: skill.content,
    }
  })

  // Preserve explicitly configured skills whose source is currently missing or unlinked (FR-20).
  for (const [id, choice] of Object.entries(options.skills)) {
    if (result.some(skill => skill.id === id)) continue
    const segments = id.split('/')
    const derivedName = segments.length >= 2 ? (segments[segments.length - 2] || id) : id
    const derivedSource = segments.length >= 2 ? segments[0] : '原来源'
    result.push({
      id,
      name: derivedName,
      description: '',
      source: derivedSource,
      fingerprint: choice.fingerprint,
      enabled: choice.enabled,
      available: false,
      reason: '原来源当前未发现或未关联该工程',
      content: '',
    })
  }

  result.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))

  // Enforce 48 KiB total skill content budget (matches Rust settings/skills.rs).
  let remainingBudget = MAX_SKILL_CONTENT_BUDGET
  for (const skill of result) {
    if (!skill.enabled || !skill.available) continue
    const byteLen = Buffer.byteLength(skill.content, 'utf8')
    if (byteLen <= remainingBudget) {
      remainingBudget -= byteLen
    } else {
      skill.available = false
      skill.reason = '本轮技能内容达到上限'
    }
  }

  return result
}

export function discoverAssistantSkills(
  workbench: Workbench,
  options: StoredOptions,
  currentProjectId?: string | null,
  currentCheckoutRoot?: string | null,
  profile?: string,
  folderScope?: BotFolderScope | null,
) {
  return discoverAssistantSkillsWithContent(
    workbench,
    options,
    currentProjectId,
    currentCheckoutRoot,
    profile,
    folderScope,
  ).map(({ content: _content, ...rest }) => rest)
}

function parseSkillFrontmatter(text: string): {
  name?: string
  description?: string
  disableModelInvocation: boolean
} {
  const normalized = text.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '')
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
  if (!match) {
    const descMatch = normalized.match(/^description:\s*(.+)$/m)
    return {
      description: descMatch?.[1]?.trim().replace(/^['"]|['"]$/g, ''),
      disableModelInvocation: false,
    }
  }
  const header = match[1]
  const nameMatch = header.match(/^name:\s*(.+)$/m)
  const descMatch = header.match(/^description:\s*(.+)$/m)
  const disableMatch = header.match(/^disable-model-invocation:\s*(true)\s*$/m)
  return {
    name: nameMatch?.[1]?.trim().replace(/^['"]|['"]$/g, ''),
    description: descMatch?.[1]?.trim().replace(/^['"]|['"]$/g, ''),
    disableModelInvocation: Boolean(disableMatch),
  }
}

function discoverSkillFiles(dir: string, sourceLabel: string): Array<{
  id: string
  name: string
  description: string
  source: string
  relPath: string
  available: boolean
  reason: string | null
  fingerprint: string
  content: string
}> {
  const skillsDir = join(dir, '.agents', 'skills')
  const items: Array<{
    id: string
    name: string
    description: string
    source: string
    relPath: string
    available: boolean
    reason: string | null
    fingerprint: string
    content: string
  }> = []
  try {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const skillMd = join(skillsDir, entry.name, 'SKILL.md')
      if (!existsSync(skillMd)) continue
      try {
        const st = statSync(skillMd)
        if (!st.isFile() || st.size > MAX_SKILL_FILE_BYTES) continue
        const text = readFileSync(skillMd, 'utf8')
        const meta = parseSkillFrontmatter(text)
        if (meta.disableModelInvocation) continue
        const skillName = meta.name || entry.name
        items.push({
          id: entry.name,
          name: skillName,
          description: (meta.description ?? '').slice(0, 240),
          source: sourceLabel,
          relPath: `.agents/skills/${entry.name}/SKILL.md`,
          available: true,
          reason: null,
          fingerprint: sha256(text),
          content: text,
        })
      } catch {
        // Ignore unreadable skill manifest.
      }
    }
  } catch (error) {
    if (!missing(error)) throw error
  }
  return items
}

function listTopDirectories(rootPath: string): string[] {
  const dirs: string[] = []
  try {
    for (const entry of readdirSync(rootPath, { withFileTypes: true })) {
      if (!entry.isDirectory() || isProtectedFileName(entry.name) || entry.name === 'node_modules') continue
      try {
        if (!lstatSync(join(rootPath, entry.name)).isSymbolicLink()) dirs.push(entry.name)
      } catch {
        // Skip unreadable subdirectory.
      }
    }
  } catch (error) {
    if (!missing(error)) throw error
  }
  return dirs.sort()
}

/**
 * Provides Bot catalog mutations, idempotent creations, assistant configuration, checkout pinning, and archive impact.
 */
export class LocalBotsAdmin {
  private readonly busyConversations = new Set<string>()
  private memoryFacts?: BotMemoryFactsService
  private onLifecycleEvent?: (event: { kind: 'assistant_archived' | 'assistant_deleted' | 'conversation_archived', id: string }) => void

  constructor(private readonly workbench: Workbench, private readonly bots: LocalBots) {}

  setMemoryFacts(service: BotMemoryFactsService): void {
    this.memoryFacts = service
  }

  setLifecycleEventHook(cb: (event: { kind: 'assistant_archived' | 'assistant_deleted' | 'conversation_archived', id: string }) => void): void {
    this.onLifecycleEvent = cb
  }

  runWithConversationLock<T>(conversationId: string, fn: () => Promise<T>): Promise<T> {
    if (this.busyConversations.has(conversationId)) {
      throw new WorkbenchError('CONFLICT', '原请求仍在核对受理结果。', 409)
    }
    this.busyConversations.add(conversationId)
    return fn().finally(() => {
      this.busyConversations.delete(conversationId)
    })
  }

  private assertEditableConversation(conv: ModelRow, catalog: StoredCatalog, id: string, allowUnarchive = false) {
    if (this.busyConversations.has(id)) {
      throw new WorkbenchError('CONFLICT', '原请求仍在核对受理结果。', 409)
    }
    const owner = [...catalog.assistants, ...catalog.channels].find(item => item.id === conv.ownerId)
    if (owner?.archived === true) {
      throw new WorkbenchError('CONFLICT', '对象已归档，只能回看历史。', 409)
    }
    if (conv.archived === true && !allowUnarchive) {
      throw new WorkbenchError('CONFLICT', '历史对话只读。', 409)
    }
    const { rounds } = this.bots.conversation(id)
    if (rounds.some(round => !terminalJobStatus(String(round.status ?? '')))) {
      throw new WorkbenchError('CONFLICT', '当前任务结果尚未明确。', 409)
    }
    return rounds
  }

  private resolveRecipient(catalog: StoredCatalog, conv: ModelRow, namedAssistantId?: string | null): ModelRow {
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

  private get store(): WorkbenchStore {
    return this.workbench.store
  }

  private loadCatalog(): StoredCatalog {
    const raw = this.store.extensionById(BOT_CATALOG_KIND, 'main')
    return {
      version: typeof raw?.version === 'number' ? raw.version : 0,
      assistants: asArray(raw?.assistants),
      channels: asArray(raw?.channels),
      folders: asArray(raw?.folders),
    }
  }

  /** Execute Bot catalog or non-draft conversation commands on `POST /api/bots`. */
  async command(input: unknown): Promise<Record<string, unknown>> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new WorkbenchError('INVALID_INPUT', '无效的 Bot 操作请求。')
    }
    const body = input as Record<string, unknown>
    const action = typeof body.action === 'string' ? body.action : ''
    const catalog = this.loadCatalog()
    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
    let selectedId: string | null = null
    let deletedConversationIds: string[] | undefined

    const checkCatalogVersion = () => {
      if (typeof body.version === 'number' && body.version !== catalog.version) {
        throw new WorkbenchError('CONCURRENT_CHANGE', 'Bot 目录已被更新，请刷新后重试。', 409)
      }
    }

    switch (action) {
      case 'saveAssistant': {
        checkCatalogVersion()
        const settings = assistantSettingsSchema.parse(body.settings)
        const existingId = typeof body.id === 'string' ? identifier.parse(body.id) : null
        if (existingId) {
          const idx = catalog.assistants.findIndex(a => a.id === existingId)
          if (idx < 0) throw new WorkbenchError('NOT_FOUND', '助手不存在。', 404)
          const prior = catalog.assistants[idx]
          if (prior.archived === true) throw new WorkbenchError('CONFLICT', '请先恢复已归档助手。', 409)
          const priorSettings = (prior.settings ?? {}) as Record<string, unknown>
          const mergedSettings =
            body.preserveInstruction === true
              ? { ...settings, instruction: String(priorSettings.instruction ?? '') }
              : settings
          catalog.assistants[idx] = {
            ...prior,
            settings: mergedSettings,
            version: (typeof prior.version === 'number' ? prior.version : 0) + 1,
          }
        } else {
          const id = newId()
          if (typeof body.sourceId === 'string') {
            const sourceId = identifier.parse(body.sourceId)
            const sourceOpts = parseOptions(this.store.extensionById(BOT_OPTIONS_KIND, sourceId))
            if (typeof body.sourceRevision === 'number' && body.sourceRevision !== sourceOpts.revision) {
              throw new WorkbenchError('CONCURRENT_CHANGE', '复制来源的助手设置已变更，请刷新后再复制。', 409)
            }
            const copiedFolders: StoredOptions['folders'] = {}
            for (const [pid, cfg] of Object.entries(sourceOpts.folders)) {
              copiedFolders[pid] = { ...cfg, review: true }
            }
            const savedMemories = sourceOpts.memories.filter(m => m.state === 'saved')
            records.push({
              kind: BOT_OPTIONS_KIND,
              id,
              payload: {
                ...sourceOpts,
                revision: 0,
                memories: savedMemories,
                folders: copiedFolders,
              },
            })
          }
          const conv = freshConversation(id, '新会话', settings.runtime)
          selectedId = String(conv.id)
          records.push({ kind: BOT_CONVERSATION_KIND, id: selectedId, payload: conv })
          catalog.assistants.push({
            id,
            version: 0,
            folderId: null,
            settings,
            archived: false,
          })
        }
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
        catalog.assistants[idx] = {
          ...bot,
          settings: { ...priorSettings, instruction },
          version: (typeof bot.version === 'number' ? bot.version : 0) + 1,
        }
        break
      }

      case 'saveChannel': {
        checkCatalogVersion()
        const settings = channelSettingsSchema.parse(body.settings)
        for (const memberId of settings.memberIds) {
          if (!catalog.assistants.some(a => a.id === memberId)) {
            throw new WorkbenchError('INVALID_INPUT', `找不到成员助手：${memberId}`)
          }
        }
        if (!settings.memberIds.includes(settings.defaultAssistantId)) {
          throw new WorkbenchError('INVALID_INPUT', '请选择一位当前成员作为默认助手。')
        }
        const existingId = typeof body.id === 'string' ? identifier.parse(body.id) : null
        if (existingId) {
          const idx = catalog.channels.findIndex(c => c.id === existingId)
          if (idx < 0) throw new WorkbenchError('NOT_FOUND', '频道不存在。', 404)
          const channel = catalog.channels[idx]
          if (channel.archived === true) throw new WorkbenchError('CONFLICT', '请先恢复已归档频道。', 409)
          catalog.channels[idx] = { ...channel, settings }
        } else {
          const id = newId()
          const conv = freshConversation(id, '对话 1', null)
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
          if (archived) {
            for (const c of this.store.extensionRows(BOT_CONVERSATION_KIND).filter(c => c.ownerId === id)) {
              this.assertEditableConversation(c, catalog, String(c.id), true)
            }
          }
          catalog.assistants[aIdx] = { ...catalog.assistants[aIdx], archived }
          if (archived) this.onLifecycleEvent?.({ kind: 'assistant_archived', id })
        } else {
          const cIdx = catalog.channels.findIndex(c => c.id === id)
          if (cIdx >= 0) {
            if (archived) {
              for (const c of this.store.extensionRows(BOT_CONVERSATION_KIND).filter(c => c.ownerId === id)) {
                this.assertEditableConversation(c, catalog, String(c.id), true)
              }
            }
            catalog.channels[cIdx] = { ...catalog.channels[cIdx], archived }
          } else {
            const conv = this.store.extensionById(BOT_CONVERSATION_KIND, id)
            if (!conv) throw new WorkbenchError('NOT_FOUND', '目标对象不存在。', 404)
            this.assertEditableConversation(conv, catalog, id, archived === false)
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
            if (archived) this.onLifecycleEvent?.({ kind: 'conversation_archived', id })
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
        catalog.assistants.splice(idx, 1)
        const ownedConvs = this.store.extensionRows(BOT_CONVERSATION_KIND).filter(c => c.ownerId === id)
        deletedConversationIds = ownedConvs.map(c => String(c.id))
        for (const cid of deletedConversationIds) {
          if (this.busyConversations.has(cid) || this.bots.conversation(cid).rounds.some(r => !terminalJobStatus(String(r.status ?? '')))) {
            throw new WorkbenchError('CONFLICT', '助手名下仍有未结束的任务轮次，无法删除。', 409)
          }
          records.push({ kind: BOT_CONVERSATION_KIND, id: cid, payload: null })
          records.push({ kind: 'botConversationSession', id: cid, payload: null })
        }
        records.push({ kind: BOT_OPTIONS_KIND, id, payload: null })
        this.onLifecycleEvent?.({ kind: 'assistant_deleted', id })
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
          const settings = (assistant.settings ?? {}) as Record<string, unknown>
          const conv = freshConversation(ownerId, '新会话', settings.runtime)
          selectedId = String(conv.id)
          records.push({ kind: BOT_CONVERSATION_KIND, id: selectedId, payload: conv })
        } else if (channelIdx >= 0) {
          const channel = catalog.channels[channelIdx]
          if (channel.archived === true) throw new WorkbenchError('CONFLICT', '请先恢复已归档频道。', 409)
          const oldId = typeof channel.currentId === 'string' ? channel.currentId : null
          if (oldId) {
            const old = this.store.extensionById(BOT_CONVERSATION_KIND, oldId)
            if (old) {
              records.push({
                kind: BOT_CONVERSATION_KIND,
                id: oldId,
                payload: { ...old, archived: true, version: (typeof old.version === 'number' ? old.version : 0) + 1 },
              })
            }
          }
          const count = this.store.extensionRows(BOT_CONVERSATION_KIND).filter(c => c.ownerId === ownerId).length
          const conv = freshConversation(ownerId, `对话 ${count + 1}`, null)
          selectedId = String(conv.id)
          catalog.channels[channelIdx] = { ...channel, currentId: selectedId }
          records.push({ kind: BOT_CONVERSATION_KIND, id: selectedId, payload: conv })
        } else {
          throw new WorkbenchError('NOT_FOUND', '助手或频道不存在。', 404)
        }
        break
      }

      case 'saveConversation': {
        const id = opaqueId.parse(body.id)
        const conv = this.store.extensionById(BOT_CONVERSATION_KIND, id)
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
        this.assertEditableConversation(conv, catalog, id, archived === false)
        this.store.saveExtension(BOT_CONVERSATION_KIND, id, {
          ...conv,
          title,
          archived,
          ...(archived ? { grant: null } : {}),
          version: currentVersion + 1,
        })
        return this.bots.conversation(id)
      }

      case 'setRuntime': {
        const id = opaqueId.parse(body.id)
        const conv = this.store.extensionById(BOT_CONVERSATION_KIND, id)
        if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
        const currentVersion = typeof conv.version === 'number' ? conv.version : 0
        if (typeof body.version === 'number' && body.version !== currentVersion) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '对话已变更，请刷新后重试。', 409)
        }
        const rounds = this.assertEditableConversation(conv, catalog, id)
        if (rounds.length > 0 || conv.runtime == null) {
          throw new WorkbenchError('CONFLICT', '请新建助手会话后选择宿主和模型。', 409)
        }
        const runtime = botRuntimeSchema.parse(body.runtime)
        this.store.saveExtension(BOT_CONVERSATION_KIND, id, {
          ...conv,
          runtime,
          grant: null,
          version: currentVersion + 1,
        })
        return this.bots.conversation(id)
      }

      case 'setCheckout': {
        const id = opaqueId.parse(body.id)
        const conv = this.store.extensionById(BOT_CONVERSATION_KIND, id)
        if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
        const currentVersion = typeof conv.version === 'number' ? conv.version : 0
        if (typeof body.version === 'number' && body.version !== currentVersion) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '对话已变更，请刷新后重试。', 409)
        }
        const rounds = this.assertEditableConversation(conv, catalog, id)
        const existingProjectId = conv.checkout && typeof conv.checkout === 'object' && !Array.isArray(conv.checkout)
          ? (typeof (conv.checkout as ModelRow).projectId === 'string' ? String((conv.checkout as ModelRow).projectId) : null)
          : null
        const requestedProjectId = typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : null
        if (rounds.length > 0 && requestedProjectId !== existingProjectId) {
          throw new WorkbenchError('CONFLICT', '本段已经受理任务，换工程请开始新对话。', 409)
        }
        let checkout: Record<string, unknown> | null = null
        if (requestedProjectId) {
          checkout = await this.checkout(requestedProjectId)
          if (typeof body.checkout === 'string' && checkout.digest !== body.checkout) {
            throw new WorkbenchError('CONFLICT', '工程检出已变化，请重新核对。', 409)
          }
        }
        this.store.saveExtension(BOT_CONVERSATION_KIND, id, {
          ...conv,
          checkout,
          grant: null,
          version: currentVersion + 1,
        })
        return this.bots.conversation(id)
      }

      case 'grantEdit': {
        const id = opaqueId.parse(body.id)
        const assistantId = identifier.parse(body.assistantId)
        const requestedDigest = z.string().min(1).max(256).parse(body.checkout)
        const conv = this.store.extensionById(BOT_CONVERSATION_KIND, id)
        if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
        const currentVersion = typeof conv.version === 'number' ? conv.version : 0
        if (typeof body.version === 'number' && body.version !== currentVersion) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '对话已变更，请刷新后重试。', 409)
        }
        this.assertEditableConversation(conv, catalog, id)
        const view = this.bots.conversation(id)
        const effectiveDraft = (view.conversation.draft ?? {}) as ModelRow
        if (effectiveDraft.needsRecipient === true) {
          throw new WorkbenchError('CONFLICT', '点名助手已移出过，请重新选择接手助手。', 409)
        }
        const storedCheckout = conv.checkout && typeof conv.checkout === 'object' && !Array.isArray(conv.checkout)
          ? (conv.checkout as ModelRow)
          : null
        if (!storedCheckout || typeof storedCheckout.projectId !== 'string') {
          throw new WorkbenchError('INVALID_INPUT', '请先关联登记工程。')
        }
        const checked = await this.checkout(storedCheckout.projectId)
        if (requestedDigest !== checked.digest || storedCheckout.digest !== checked.digest) {
          throw new WorkbenchError('CONFLICT', '编辑授权未生效，检出已变化，请重新核对。', 409)
        }
        const bot = this.resolveRecipient(
          catalog,
          conv,
          typeof effectiveDraft.assistantId === 'string' ? effectiveDraft.assistantId : null,
        )
        if (bot.id !== assistantId) {
          throw new WorkbenchError('CONFLICT', '接手助手已变化，请重新核对。', 409)
        }
        const options = parseOptions(this.store.extensionById(BOT_OPTIONS_KIND, String(bot.id)))
        const folderScope = computeBotFolderScope(options, checked.projectId, checked.path)
        if (folderScope.reason) {
          throw new WorkbenchError('CONFLICT', folderScope.reason, 409)
        }
        if (options.permission === 'readOnly') {
          throw new WorkbenchError('CONFLICT', '助手的工程权限上限为仅只读。', 409)
        }
        const botSettings = (bot.settings ?? {}) as ModelRow
        const runtime = botRuntimeSchema.parse(conv.runtime ?? botSettings.runtime)
        const basis = body.basis && typeof body.basis === 'object' && !Array.isArray(body.basis)
          ? (body.basis as ModelRow)
          : null
        if (basis) {
          if (typeof basis.assistantVersion === 'number' && basis.assistantVersion !== Number(bot.version ?? 0)) {
            throw new WorkbenchError('CONFLICT', '接手助手或宿主设置已变化，请重新授权。', 409)
          }
          if (basis.runtime && JSON.stringify(botRuntimeSchema.parse(basis.runtime)) !== JSON.stringify(runtime)) {
            throw new WorkbenchError('CONFLICT', '接手助手或宿主设置已变化，请重新授权。', 409)
          }
          if (basis.folderScope && typeof basis.folderScope === 'object' && !Array.isArray(basis.folderScope)) {
            const basisScope = basis.folderScope as ModelRow
            const basisDirs = Object.keys(
              basisScope.directories && typeof basisScope.directories === 'object' && !Array.isArray(basisScope.directories)
                ? (basisScope.directories as Record<string, unknown>)
                : {},
            ).sort()
            const scopeDirs = Object.keys(folderScope.directories).sort()
            if (
              basisScope.mode !== folderScope.mode
              || basisDirs.length !== scopeDirs.length
              || basisDirs.some((d, idx) => d !== scopeDirs[idx])
            ) {
              throw new WorkbenchError('CONFLICT', '目录范围已变化，请重新核对后授权。', 409)
            }
          }
        }
        let runtimeIdentity: string | null = null
        let expectedModel: { provider: string, id: string } | null = null
        if (runtime.host === 'dsh') {
          const probe = await probeDsh(this.store.directory, { selectedModel: runtime.model })
          if (!probe.status.available) {
            throw new WorkbenchError('CONFLICT', probe.status.message || '当前 DSH 宿主暂不可用。', 409)
          }
          runtimeIdentity = probe.runtimeIdentity
          expectedModel = probe.status.model
        } else if (runtime.host === 'pi') {
          const probe = await probePi(this.store.directory, { selectedModel: runtime.model })
          if (!probe.status.available) {
            throw new WorkbenchError('CONFLICT', probe.status.message || '当前 Pi 宿主暂不可用。', 409)
          }
          runtimeIdentity = probe.runtimeIdentity
          expectedModel = probe.status.model
        } else {
          throw new WorkbenchError('NOT_IMPLEMENTED', '暂不支持 grok 宿主编辑授权。', 501)
        }
        const basisModel = basis?.model && typeof basis.model === 'object' && !Array.isArray(basis.model)
          ? (basis.model as { provider?: unknown, id?: unknown })
          : null
        if (
          basisModel
          && typeof basisModel.provider === 'string'
          && typeof basisModel.id === 'string'
          && (basisModel.provider !== expectedModel?.provider || basisModel.id !== expectedModel?.id)
        ) {
          throw new WorkbenchError('CONFLICT', '实际模型已变化，请重新核对后授权。', 409)
        }
        const latestConv = this.store.extensionById(BOT_CONVERSATION_KIND, id)
        if (!latestConv || Number(latestConv.version ?? 0) !== currentVersion) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '对话已变更，请刷新后重试。', 409)
        }
        const grant = {
          id: newId(),
          assistantId: String(bot.id),
          assistantVersion: Number(bot.version ?? 0),
          checkout: checked.digest,
          runtime,
          runtimeIdentity,
          expectedModel,
          folderScope,
        }
        this.store.saveExtension(BOT_CONVERSATION_KIND, id, {
          ...latestConv,
          grant,
          version: currentVersion + 1,
        })
        return this.bots.conversation(id)
      }

      case 'revokeEdit': {
        const id = opaqueId.parse(body.id)
        const conv = this.store.extensionById(BOT_CONVERSATION_KIND, id)
        if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
        const currentVersion = typeof conv.version === 'number' ? conv.version : 0
        if (typeof body.version === 'number' && body.version !== currentVersion) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '对话已变更，请刷新后重试。', 409)
        }
        this.assertEditableConversation(conv, catalog, id)
        this.store.saveExtension(BOT_CONVERSATION_KIND, id, {
          ...conv,
          grant: null,
          version: currentVersion + 1,
        })
        return this.bots.conversation(id)
      }

      default:
        throw new WorkbenchError('NOT_IMPLEMENTED', `不支持的 Bot 操作：${action || 'unknown'}`, 501)
    }

    catalog.version += 1
    records.push({ kind: BOT_CATALOG_KIND, id: 'main', payload: catalog })
    this.store.commitEffects({ records })
    return {
      selectedId,
      ...(deletedConversationIds ? { deletedConversationIds } : {}),
    }
  }

  /** Handle idempotent Bot creation (`POST /api/bots/creations/:id`). */
  async create(requestId: string, body: unknown): Promise<{ selectedId: string }> {
    const rid = identifier.parse(requestId)
    const parsed = creationBodySchema.parse(body)
    const fingerprint = sha256(JSON.stringify(parsed))
    const existing = this.store.extensionById(BOT_CREATION_KIND, rid)
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new WorkbenchError('CONFLICT', '创建请求标识已用于不同的 Bot 对象。', 409)
      }
      return { selectedId: String(existing.selectedId ?? '') }
    }
    const result = await this.command(parsed)
    const selectedId = typeof result.selectedId === 'string' ? result.selectedId : ''
    if (!selectedId) {
      throw new WorkbenchError('INVALID_INPUT', '创建请求没有生成初始会话。')
    }
    this.store.saveExtension(BOT_CREATION_KIND, rid, {
      requestId: rid,
      fingerprint,
      selectedId,
      createdAt: new Date().toISOString(),
    })
    return { selectedId }
  }

  /** Check creation receipt status (`POST /api/bots/creations/:id/receipt`). */
  creationReceipt(requestId: string) {
    const rid = identifier.parse(requestId)
    const rec = this.store.extensionById(BOT_CREATION_KIND, rid)
    if (!rec || typeof rec.selectedId !== 'string') {
      return { state: 'notSaved' as const }
    }
    if (!this.store.extensionById(BOT_CONVERSATION_KIND, rec.selectedId)) {
      return { state: 'deleted' as const }
    }
    return { state: 'saved' as const, selectedId: rec.selectedId }
  }

  /** Summarize channels and conversations affected by archiving an assistant/channel. */
  archiveImpact(id: string) {
    const targetId = identifier.parse(id)
    const catalog = this.loadCatalog()
    const channels: [string, string][] = []
    const defaultFor: [string, string][] = []
    for (const ch of catalog.channels) {
      const settings = (ch.settings ?? {}) as Record<string, unknown>
      const name = String(settings.name ?? ch.id)
      const memberIds = Array.isArray(settings.memberIds) ? settings.memberIds : []
      if (memberIds.includes(targetId)) channels.push([String(ch.id), name])
      if (settings.defaultAssistantId === targetId) defaultFor.push([String(ch.id), name])
    }
    const conversations = this.store
      .extensionRows(BOT_CONVERSATION_KIND)
      .filter(c => c.ownerId === targetId && c.archived !== true)
      .map(c => String(c.id))
    return { channels, defaultFor, conversations }
  }

  /** Resolve a pinned `BotCheckout` summary for a registered project. */
  async checkout(projectId: string) {
    const pid = identifier.parse(projectId)
    const project = this.workbench.project(pid)
    const pinned = await pinProjectCheckout(pid, getRoot(project))
    return {
      projectId: pinned.projectId,
      name: String(project.name ?? pid),
      path: pinned.rootPath,
      branch: pinned.expectedBranch,
      head: pinned.expectedHead,
      digest: pinned.gitBaseline.indexDigest,
    }
  }

  /** Load assistant preferences, directory scope, and discovered skills. */
  configuration(assistantId: string, query: { projectId?: unknown, path?: unknown, channel?: unknown }) {
    const id = identifier.parse(assistantId)
    const rawOptions = parseOptions(this.store.extensionById(BOT_OPTIONS_KIND, id))
    const channelView = query.channel === '1' || query.channel === 'true'
    const options: StoredOptions = channelView
      ? { ...rawOptions, memories: [] }
      : rawOptions
    const catalog = this.loadCatalog()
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
    if (projectId) {
      const project = this.workbench.project(projectId)
      const rootPath = getRoot(project)
      directories = listTopDirectories(rootPath)
      scope = computeBotFolderScope(options, projectId, rootPath)
    } else if (typeof query.path === 'string' && query.path.trim() && existsSync(query.path.trim())) {
      directories = listTopDirectories(query.path.trim())
    }

    const enrichedSkills = discoverAssistantSkills(this.workbench, options, projectId, undefined, profile, scope)

    return {
      options,
      scope,
      directories,
      skills: enrichedSkills,
    }
  }

  private collectScopeRevocations(assistantId: string, projectId: string | null): Array<{ kind: string, id: string, payload: ModelRow }> {
    const applies = (checkout: unknown) => {
      if (!checkout || typeof checkout !== 'object' || Array.isArray(checkout)) return false
      const pid = (checkout as ModelRow).projectId
      return typeof pid === 'string' && (projectId === null || pid === projectId)
    }
    const blocked = new Set<string>()
    for (const convId of this.busyConversations) {
      const conv = this.store.extensionById(BOT_CONVERSATION_KIND, convId)
      if (!conv || !applies(conv.checkout)) continue
      const draft = conv.draft && typeof conv.draft === 'object' && !Array.isArray(conv.draft) ? (conv.draft as ModelRow) : null
      if (conv.ownerId === assistantId || draft?.assistantId === assistantId) {
        blocked.add(convId)
      }
    }
    for (const row of this.store.extensionRows('job')) {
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
    for (const conv of this.store.extensionRows(BOT_CONVERSATION_KIND)) {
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
    const catalog = this.loadCatalog()
    const bot = catalog.assistants.find(item => item.id === id)
    if (!bot) {
      throw new WorkbenchError('NOT_FOUND', `找不到助手：${id}`, 404)
    }
    if (bot.archived === true) {
      throw new WorkbenchError('CONFLICT', '请先恢复助手。', 409)
    }
    const options = parseOptions(this.store.extensionById(BOT_OPTIONS_KIND, id))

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

    const extraRecords: Array<{ kind: string, id: string, payload: ModelRow }> = []
    const beforeMemories = structuredClone(options.memories)
    let memoryMutated = false
    let memoryAction: MemoryJournalEntry['action'] = 'edit'
    let memorySummary = ''
    let memoryUndoneEntryId: string | null = null
    let requireNewChatHint = false
    let downgradedToTopicRecall = false

    switch (change.action) {
      case 'memoryEnabled':
        options.memoryEnabled = change.enabled
        break
      case 'saveMemory': {
        const text = validateBotMemoryText(change.text)
        const topic = change.topic?.trim() || '默认'
        const pinned = change.pinned !== false
        const now = new Date().toISOString()
        const existingIdx = options.memories.findIndex(m => m.id === change.id && m.state === 'saved')
        if (existingIdx >= 0) {
          options.memories[existingIdx] = {
            ...options.memories[existingIdx],
            text,
            topic: change.topic?.trim() || (typeof options.memories[existingIdx]!.topic === 'string' ? options.memories[existingIdx]!.topic : '默认'),
            pinned: change.pinned !== undefined ? change.pinned : (options.memories[existingIdx]!.pinned !== false),
            archived: false,
            updatedAt: now,
          }
          memoryAction = 'edit'
          memorySummary = `编辑个人记忆（${topic}）`
          requireNewChatHint = true
        } else {
          if (
            change.id.length > 64
            || !/^[A-Za-z0-9-]+$/.test(change.id)
            || options.memories.length >= MAX_MEMORY_ENTRIES
            || options.memories.some(m => m.id === change.id)
          ) {
            throw new WorkbenchError('INVALID_INPUT', '新增记忆标识无效，或已达到记忆数量上限。')
          }
          options.memories.push({
            id: change.id,
            text,
            topic,
            pinned,
            archived: false,
            state: 'saved',
            conversationId: null,
            roundId: null,
            updatedAt: now,
          })
          memoryAction = 'create'
          memorySummary = `新增个人记忆（${topic}）`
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
        options.memories[candidateIdx] = {
          ...options.memories[candidateIdx],
          text,
          topic,
          pinned,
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
        memoryAction = 'confirm'
        memorySummary = `确认候选个人记忆（${topic}）`
        memoryMutated = true
        break
      }
      case 'archiveMemory': {
        const target = options.memories.find(m => m.id === change.id && m.state === 'saved')
        if (!target) throw new WorkbenchError('NOT_FOUND', '未找到可归档的已确认记忆。', 404)
        target.archived = true
        target.pinned = false
        target.updatedAt = new Date().toISOString()
        memoryAction = 'archive'
        memorySummary = '归档个人记忆'
        requireNewChatHint = true
        memoryMutated = true
        break
      }
      case 'undoMemory': {
        if (!this.memoryFacts) {
          throw new WorkbenchError('UNAVAILABLE', '记忆变更流水服务尚未就绪。', 503)
        }
        const latest = this.memoryFacts.findLatestUndoableJournal('personal', id)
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
        memoryAction = 'undo'
        memorySummary = `LIFO 回滚至修订 ${latest.revision} 之前快照${downgradedToTopicRecall ? '（超预算条目已降级为专题召回）' : ''}`
        memoryUndoneEntryId = latest.id
        requireNewChatHint = true
        memoryMutated = true
        break
      }
      case 'forgetMemory': {
        const target = options.memories.find(m => m.id === change.id)
        if (target && target.roundId) {
          target.state = 'ignored'
          target.text = ''
          target.updatedAt = new Date().toISOString()
        } else {
          options.memories = options.memories.filter(m => m.id !== change.id)
        }
        memoryAction = 'delete'
        memorySummary = '遗忘/删除个人记忆'
        requireNewChatHint = true
        memoryMutated = true
        break
      }
      case 'permission':
        if (options.permission !== change.permission) {
          extraRecords.push(...this.collectScopeRevocations(id, null))
          options.permission = change.permission
        }
        break
      case 'folders': {
        const project = this.workbench.project(change.projectId)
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
          extraRecords.push(...this.collectScopeRevocations(id, change.projectId))
          options.folders[change.projectId] = nextRule
        }
        break
      }
      case 'skills':
        options.skills = { ...options.skills, ...change.choices }
        break
      case 'includeGlobalSkills':
        options.includeGlobalSkills = change.enabled
        break
    }

    options.revision += 1
    this.store.commitEffects({
      records: [
        ...extraRecords,
        { kind: BOT_OPTIONS_KIND, id, payload: options },
      ],
    })
    if (memoryMutated && this.memoryFacts) {
      this.memoryFacts.recordJournal({
        scope: 'personal',
        ownerId: id,
        revision: options.revision,
        action: memoryAction,
        summary: memorySummary,
        ...(memoryUndoneEntryId ? { undoneEntryId: memoryUndoneEntryId } : {}),
        beforeSnapshot: beforeMemories,
        afterSnapshot: structuredClone(options.memories),
      })
    }
    const residentTexts = options.memories
      .filter(m => m.state === 'saved' && m.pinned !== false && m.archived !== true && typeof m.text === 'string')
      .map(m => String(m.text))
    const memoryBudget: MemoryBudgetSnapshot = computeMemoryBudget(residentTexts)
    return {
      ...options,
      memoryBudget,
      ...(requireNewChatHint ? { requireNewChatHint: true, newChatHintMessage: '若当前单聊使用宿主原生续接，建议新建单聊以使更新后的记忆设置干净生效（FR-19）。' } : {}),
      ...(downgradedToTopicRecall ? { downgradedToTopicRecall: true } : {}),
    } as StoredOptions
  }
}
