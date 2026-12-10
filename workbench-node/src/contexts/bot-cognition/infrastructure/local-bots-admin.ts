import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { botProfileIds, deliveryRoleSkill, deliveryRoleSkills, type RoleSkillStatus } from '../../../protocol/contracts/bot-profiles.js'
import { botAvatarColors, botAvatarShapes, chooseBotAvatar, isBotAvatar, type BotAvatarChoice } from '../../../protocol/bot-avatar.js'
import { BotHomeWorkspaceRepository } from './home-workspace-repository.js'
import { BotCanvasSnapshotRepository } from './canvas-snapshot-repository.js'
import { MAX_SKILL_FILE_BYTES, readSkillVersion } from './bot-skill-source.js'
import { BOT_QUEUED_NOTE_KIND } from './bot-queued-notes.js'
import { getDefaultAgentRuntimeRegistry } from '../../agent-runtime/index.js'
import {
  computeBranchGuiControlConfig,
  deriveDefaultConversationGuiControlConfig,
  isSuppressedExternalCuaSkill,
  pinProjectCheckout,
  sanitizeAssistantGuiControlConfig,
  sanitizeConversationGuiControlConfig,
} from '../../execution-sandbox/index.js'
import {
  assistantGuiControlConfigSchema,
  conversationGuiControlConfigSchema,
  defaultAssistantGuiControlConfig,
  type AssistantGuiControlConfig,
  type ConversationGuiControlConfig,
} from '../../../protocol/contracts/gui-control.js'
import {
  assertNoMemorySecrets,
  BOT_MEMORY_JOURNAL_KIND,
  computeMemoryBudget,
  type BotMemoryFactsService,
  type MemoryBudgetSnapshot,
  type MemoryJournalEntry,
} from './bot-memory-facts.js'
import { botPermissions, limitBotPermission, type BotPermission } from '../../../protocol/contracts/bot-access.js'
import { recordedJob, terminalJobStatus } from '../../../kernel/storage/history.js'
export interface BotFolderScope {
  mode: 'default' | 'selected' | 'blocked'
  directories: Record<string, unknown>
  unavailable: string[]
  reason: string | null
}
export interface LocalBotsConversationViewPort {
  conversation(id: string): { conversation: ModelRow; rounds: ModelRow[]; [key: string]: unknown }
}
import { inside, isProtectedFileName, missing } from '../../../kernel/paths.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import { listJobRows } from '../../../kernel/storage/job-rows.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'
import { getRoot, Workbench } from '../../spec-governance/index.js'

const BOT_CATALOG_KIND = 'botCatalog'
const BOT_CONVERSATION_KIND = 'botConversation'
const BOT_OPTIONS_KIND = 'botAssistantOptions'
const BOT_CREATION_KIND = 'botCreation'

export type BotLifecycleEvent =
  | { kind: 'assistant_archived' | 'assistant_deleted', id: string, conversationIds?: string[] }
  | { kind: 'channel_archived' | 'channel_deleted', id: string, conversationIds?: string[] }
  | { kind: 'conversation_archived' | 'conversation_deleted', id: string }

export type BotContextMutationEvent =
  | { scope: 'personal', assistantId: string, category: 'A' | 'B', reason: string, summary: string }
  | { scope: 'channel', channelId: string, category: 'A' | 'B', reason: string, summary: string }
  | { scope: 'skill', assistantId: string, disabledSkillIds: string[], addedSkillIds: string[], changedSkillIds: string[] }
const botProfileSchema = z.enum(botProfileIds)
const piModelSchema = z.object({
  provider: z.string().min(1).max(64),
  id: z.string().min(1).max(128),
}).strict()

const botRuntimeSchema = z.object({
  host: z.enum(['pi', 'dsh', 'grok']),
  model: piModelSchema.nullable().default(null),
  thinkingLevel: z.string().max(32).optional(),
})

const avatarSchema = z.object({ shape: z.enum(botAvatarShapes), color: z.enum(botAvatarColors) }).strict()

const assistantSettingsSchema = z.object({
  name: z.string().trim().min(1).max(128),
  title: z.string().max(256).default(''),
  profile: botProfileSchema.default('custom'),
  avatar: avatarSchema.optional(),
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
  recentWorkEnabled: z.boolean().optional().default(true),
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
  name: z.string().min(1).max(512).optional(),
  fingerprint: z.string().min(1).max(128),
  enabled: z.boolean(),
}).strict()

const optionsChangeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('memoryEnabled'), revision: z.int().nonnegative(), enabled: z.boolean() }).strict(),
  z.object({ action: z.literal('recentWorkEnabled'), revision: z.int().nonnegative(), enabled: z.boolean() }).strict(),
  z.object({
    action: z.enum(['saveMemory', 'confirmMemory']),
    revision: z.int().nonnegative(),
    id: z.string().min(1).max(128),
    text: z.string().min(1).max(600),
    topic: z.string().trim().min(1).max(64).optional(),
    aliases: z.array(z.string().trim().min(1).max(64)).max(16).optional(),
    pathPrefixes: z.array(z.string().trim().min(1).max(200)).max(16).optional(),
    pinned: z.boolean().optional(),
    locked: z.boolean().optional(),
    sensitiveRetraction: z.boolean().optional(),
  }).strict(),
  z.object({
    action: z.literal('lockMemory'),
    revision: z.int().nonnegative(),
    id: z.string().min(1).max(128),
    locked: z.boolean(),
  }).strict(),
  z.object({ action: z.literal('archiveMemory'), revision: z.int().nonnegative(), id: z.string().min(1).max(128) }).strict(),
  z.object({ action: z.literal('undoMemory'), revision: z.int().nonnegative() }).strict(),
  z.object({ action: z.literal('forgetMemory'), revision: z.int().nonnegative(), id: z.string().min(1).max(128) }).strict(),
  z.object({ action: z.literal('clearMemorySuppressions'), revision: z.int().nonnegative() }).strict(),
  z.object({
    action: z.literal('permission'),
    revision: z.int().nonnegative(),
    permission: z.enum(botPermissions),
  }).strict(),
  z.object({
    action: z.literal('projectBinding'),
    revision: z.int().nonnegative(),
    enabled: z.boolean(),
    projectId: identifier.nullable(),
  }).strict(),
  z.object({
    action: z.literal('sandbox'),
    revision: z.int().nonnegative(),
    enabled: z.boolean(),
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
  z.object({
    action: z.literal('guiControl'),
    revision: z.int().nonnegative(),
    guiControl: assistantGuiControlConfigSchema,
  }).strict(),
])

interface StoredCatalog {
  [key: string]: unknown
  version: number
  assistants: ModelRow[]
  channels: ModelRow[]
  folders: ModelRow[]
}

export interface StoredOptions {
  [key: string]: unknown
  revision: number
  memoryEnabled: boolean
  recentWorkEnabled: boolean
  memories: Array<Record<string, unknown>>
  permission: BotPermission
  projectBinding: { enabled: boolean; projectId: string | null }
  defaultSandbox: boolean
  includeGlobalSkills: boolean
  skills: Record<string, z.infer<typeof skillChoiceSchema>>
  folders: Record<string, { mode: 'default' | 'selected' | 'blocked', directories: Record<string, unknown>, review: boolean }>
  guiControl: AssistantGuiControlConfig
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

export function freshAssistantConversation(assistant: ModelRow, options: StoredOptions): ModelRow {
  const settings = (assistant.settings ?? {}) as ModelRow
  return {
    ...freshConversation(String(assistant.id), '新话题', settings.runtime),
    sandboxMode: options.defaultSandbox ? 'required' : 'off',
    guiControl: deriveDefaultConversationGuiControlConfig(options.guiControl),
  }
}

function defaultOptions(): StoredOptions {
  return {
    revision: 0,
    memoryEnabled: true,
    recentWorkEnabled: true,
    memories: [],
    permission: 'requestEdit',
    projectBinding: { enabled: true, projectId: null },
    defaultSandbox: false,
    includeGlobalSkills: false,
    skills: {},
    folders: {},
    guiControl: defaultAssistantGuiControlConfig(),
  }
}

function parseOptions(raw: ModelRow | null): StoredOptions {
  if (!raw) return defaultOptions()
  const binding = z.object({ enabled: z.boolean(), projectId: identifier.nullable() }).safeParse(raw.projectBinding)
  const parsedGui = assistantGuiControlConfigSchema.safeParse(raw.guiControl)
  const guiControl = parsedGui.success
    ? (() => {
        const sanitized = sanitizeAssistantGuiControlConfig(parsedGui.data)
        return sanitized.ok ? sanitized.value : defaultAssistantGuiControlConfig()
      })()
    : defaultAssistantGuiControlConfig()
  return {
    revision: typeof raw.revision === 'number' ? raw.revision : 0,
    memoryEnabled: raw.memoryEnabled !== false,
    recentWorkEnabled: raw.recentWorkEnabled !== false,
    memories: Array.isArray(raw.memories) ? (raw.memories as Array<Record<string, unknown>>) : [],
    permission: z.enum(botPermissions).safeParse(raw.permission).data ?? 'requestEdit',
    projectBinding: binding.data ?? defaultOptions().projectBinding,
    defaultSandbox: raw.defaultSandbox === true,
    includeGlobalSkills: raw.includeGlobalSkills === true,
    skills:
      raw.skills && typeof raw.skills === 'object' && !Array.isArray(raw.skills)
        ? (raw.skills as StoredOptions['skills'])
        : {},
    folders:
      raw.folders && typeof raw.folders === 'object' && !Array.isArray(raw.folders)
        ? (raw.folders as StoredOptions['folders'])
        : {},
    guiControl,
  }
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

export const MAX_MEMORY_ENTRIES = 64
const MAX_MEMORY_TEXT_CHARS = 500
const MAX_MEMORY_CANDIDATE_BYTES = 240
export { MAX_SKILL_FILE_BYTES } from './bot-skill-source.js'

const MEMORY_FORBIDDEN_SUBSTRINGS = [
  'http://',
  'https://',
  '.git/',
  '日志原文',
]

const PROFILE_DEFAULT_SKILLS: Record<string, readonly string[]> = {
  custom: [],
  test: [deliveryRoleSkills.test],
  deploy: [deliveryRoleSkills.deploy],
  spec: [
    'yss-build-spec',
    'yss-design-ui',
    'yss-research',
    'yss-analyze-business',
    'grilling',
    'yss-prototype-logic',
    'prototype-review',
    'yss-a2ui-prototype',
    'yss-technical-design',
    'yss-openapi-governance',
    'yss-spec-progress',
    'yss-spec-autopilot',
    'yss-home-repo',
    'domain-modeling',
    'yss-write-docs',
  ],
  frontend: ['yss-frontend-application', 'vue-best-practices', 'shadcn-vue'],
  backend: ['yss-domain', 'yss-application', 'yss-repository', 'yss-web-controller'],
}

export interface DiscoveredBotSkill {
  id: string
  name: string
  description: string
  source: string
  projectId: string | null
  relPath: string
  absPath?: string
  available: boolean
  reason: string | null
  fingerprint: string
  enabled: boolean
  manualOnly?: boolean
  selectable?: boolean
  suppressedByWorkbench?: boolean
  content: string
}

export function countActiveSavedMemories(memories: readonly Record<string, unknown>[]): number {
  return memories.filter(m => m.state === 'saved' && m.archived !== true).length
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
  memoryFacts?: BotMemoryFactsService,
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
  if (memoryFacts?.isSuppressed('personal', assistantId, text)) {
    return false
  }
  const options = parseOptions(store.extensionById(BOT_OPTIONS_KIND, assistantId))
  const activeSavedCount = countActiveSavedMemories(options.memories)
  if (
    activeSavedCount >= MAX_MEMORY_ENTRIES
    || options.memories.some(row => row.id === roundId || (row.archived !== true && row.state !== 'ignored' && row.text === text))
  ) {
    return false
  }
  options.memories.push({
    id: roundId,
    text,
    topic: '默认',
    pinned: true,
    locked: false,
    archived: false,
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

export function discoverBotSkills(dir: string, sourceLabel: string, namespacePrefix = 'project') {
  return discoverSkillFiles(dir, sourceLabel, namespacePrefix, null).map(({ content: _content, absPath: _abs, ...rest }) => rest)
}

/**
 * FR-01.6 (GAP-09) & FR-02.2 & FR-20:
 * Strictly scopes project skill discovery to the currently bound ACTIVE project only
 * (never scans unrelated or archived projects), namespaces IDs by project to prevent
 * same-name overwrites, enforces canonical realpath containment against symlink escapes,
 * and removes the old 48 KiB truncation loop (skills are now pointer-indexed & read on demand).
 */
export function discoverAssistantSkillsWithContent(
  workbench: Workbench,
  options: StoredOptions,
  currentProjectId?: string | null,
  currentCheckoutRoot?: string | null,
  profile?: string,
  folderScope?: BotFolderScope | null,
  includeManual = false,
  projectPathAllowed?: (relPath: string) => boolean,
): DiscoveredBotSkill[] {
  const seenIds = new Set<string>()
  const collected: Array<ReturnType<typeof discoverSkillFiles>[number]> = []

  const collectFromRoot = (
    rootPath: string,
    sourceLabel: string,
    namespacePrefix: string,
    projectId: string | null,
    allowedRelCheck?: (relPath: string) => boolean,
  ) => {
    if (!rootPath) return
    for (const skill of discoverSkillFiles(rootPath, sourceLabel, namespacePrefix, projectId, includeManual, allowedRelCheck)) {
      if (seenIds.has(skill.id)) continue
      seenIds.add(skill.id)
      collected.push(skill)
    }
  }

  const currentScopeAllows = (relPath: string) => {
    if (projectPathAllowed && !projectPathAllowed(relPath)) return false
    if (!folderScope || folderScope.mode === 'default') return true
    if (folderScope.mode === 'blocked') return false
    const dirs = Object.keys(folderScope.directories)
    return dirs.some(prefix => relPath === prefix || relPath.startsWith(`${prefix}/`))
  }

  // Strictly scan ONLY the currently bound active project (never unrelated or archived projects).
  if (currentProjectId && options.folders[currentProjectId]?.mode !== 'blocked' && folderScope?.mode !== 'blocked') {
    try {
      const project = workbench.project(currentProjectId)
      if (project.active === true) {
        const name = typeof project.name === 'string' && project.name.trim() ? project.name.trim() : currentProjectId
        collectFromRoot(
          currentCheckoutRoot || getRoot(project),
          `工程 · ${name}`,
          `project:${currentProjectId}`,
          currentProjectId,
          currentScopeAllows,
        )
      }
    } catch {
      // A checkout alone cannot establish that the bound project is active.
    }
  } else if (!currentProjectId && currentCheckoutRoot && folderScope?.mode !== 'blocked') {
    collectFromRoot(currentCheckoutRoot, 'project', 'project:local', null, currentScopeAllows)
  }

  if (options.includeGlobalSkills) {
    for (const skill of discoverSkillFiles(homedir(), 'user', 'user', null, includeManual)) {
      if (seenIds.has(skill.id)) continue
      seenIds.add(skill.id)
      collected.push(skill)
    }
  }

  // Keep a persisted source choice even when that source disappears or its content changes.
  const requiredSkill = deliveryRoleSkill(profile)
  const hasSourceChoice = requiredSkill && (Object.entries(options.skills).some(([id, choice]) =>
    choice.name === requiredSkill || id === requiredSkill || id.endsWith('/' + requiredSkill)) ||
    collected.some(skill => skill.name === requiredSkill && options.skills[skill.id]))
  const defaultSource = requiredSkill && !hasSourceChoice
    ? collected.find(skill => skill.name === requiredSkill && skill.rawDirName === requiredSkill
      && skill.available && !skill.manualOnly)?.id
    : undefined

  const result: DiscoveredBotSkill[] = collected.map((skill) => {
    // FR-02.3 / AC-15: Non-destructively suppress canonical external `cua-driver` skill
    if (isSuppressedExternalCuaSkill(skill.name) || isSuppressedExternalCuaSkill(skill.rawDirName)) {
      return {
        id: skill.id,
        name: skill.name,
        description: skill.description,
        source: skill.source,
        projectId: skill.projectId,
        relPath: skill.relPath,
        absPath: skill.absPath,
        fingerprint: skill.fingerprint,
        enabled: false,
        ...(includeManual ? { manualOnly: false, selectable: false } : {}),
        available: false,
        suppressedByWorkbench: true,
        reason: '已由工作台内置受控桌面控制纪律接管，无需手动启用',
        content: '',
      }
    }
    const legacyChoice = options.skills[skill.rawDirName]
    // A legacy name-only opt-in cannot identify which delivery method the user selected.
    const chosen = options.skills[skill.id] ?? (skill.name === requiredSkill && legacyChoice?.enabled ? undefined : legacyChoice)
    const drifted = chosen?.enabled && !skill.manualOnly && !fingerprintMatches(chosen.fingerprint, skill.fingerprint)
    const reason = skill.reason ?? (drifted ? '技能内容已更新，请重新核对这一版本' : null)
    const defaultEnabled = requiredSkill
      ? skill.id === defaultSource
      : (skill.source !== 'user' && (!profile || profile === 'custom')) || isProfileDefaultSkill(profile, skill.name)
    const enabled = !skill.manualOnly && (chosen ? chosen.enabled : defaultEnabled)
    return {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      source: skill.source,
      projectId: skill.projectId,
      relPath: skill.relPath,
      absPath: skill.absPath,
      fingerprint: skill.fingerprint,
      enabled,
      ...(includeManual ? {
        manualOnly: skill.manualOnly === true,
        selectable: reason === null && (skill.manualOnly ? chosen?.enabled !== false : enabled),
      } : {}),
      available: reason === null,
      reason,
      content: skill.content,
    }
  })

  // Preserve explicitly configured skills whose source belongs to current scope/global but is missing/unlinked (FR-20).
  const coveredRawNames = new Set(collected.map(s => s.rawDirName))
  for (const [id, choice] of Object.entries(options.skills)) {
    if (result.some(skill => skill.id === id)) continue
    if (!id.includes('/') && coveredRawNames.has(id)) continue
    // Do not expose another project's namespaced skill inside an unrelated project view.
    if (id.startsWith('project:') && currentProjectId && !id.startsWith(`project:${currentProjectId}/`)) {
      continue
    }
    const segments = id.split('/')
    const derivedName = segments.length >= 2 ? (segments[segments.length - 1] || id) : id
    const derivedSource = segments.length >= 2 ? segments[0] : '原来源'
    const suppressed = isSuppressedExternalCuaSkill(choice.name ?? derivedName)
    result.push({
      id,
      name: choice.name ?? derivedName,
      description: '',
      source: derivedSource,
      projectId: id.startsWith('project:') ? (id.slice('project:'.length).split('/')[0] ?? null) : null,
      relPath: '',
      fingerprint: choice.fingerprint,
      enabled: suppressed ? false : choice.enabled,
      ...(includeManual ? { selectable: false } : {}),
      available: false,
      ...(suppressed ? { suppressedByWorkbench: true } : {}),
      reason: suppressed ? '已由工作台内置受控桌面控制纪律接管，无需手动启用' : '原来源当前未发现或未关联该工程',
      content: '',
    })
  }

  result.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  return result
}

export function discoverDeliverySkills(
  workbench: Workbench, assistantId: string, projectId: string, root: string,
  options: StoredOptions, projectPathAllowed?: (relPath: string) => boolean,
) {
  const catalog = workbench.store.extensionById(BOT_CATALOG_KIND, 'main')
  const assistant = asArray(catalog?.assistants).find(row => row.id === assistantId && row.archived !== true)
  if (!assistant) return []
  const profile = (assistant.settings as ModelRow | undefined)?.profile
  const scope = computeBotFolderScope(options, projectId, root)
  return discoverAssistantSkillsWithContent(workbench, options, projectId, root,
    typeof profile === 'string' ? profile : 'custom', scope, false, projectPathAllowed,
  ).filter(skill => skill.available && skill.enabled)
}

function roleSkillStatus(
  profile: string, skills: Pick<DiscoveredBotSkill, 'id' | 'name' | 'enabled' | 'available' | 'reason'>[],
  choices: StoredOptions['skills'],
): RoleSkillStatus | null {
  const name = deliveryRoleSkill(profile)
  if (!name) return null
  const matches = skills.filter(skill => skill.name === name)
  if (matches.some(skill => skill.enabled && skill.available)) return { name, state: 'ready' }
  if (matches.some(skill => skill.reason?.startsWith('技能内容已更新'))) return { name, state: 'review' }
  if (matches.some(skill => skill.available && (choices[skill.id] ?? choices[name])?.enabled === false)) {
    return { name, state: 'disabled' }
  }
  if (choices[name]?.enabled && matches.some(skill => skill.available)) return { name, state: 'review' }
  return { name, state: 'missing' }
}

export function discoverAssistantSkills(
  workbench: Workbench,
  options: StoredOptions,
  currentProjectId?: string | null,
  currentCheckoutRoot?: string | null,
  profile?: string,
  folderScope?: BotFolderScope | null,
  includeManual = false,
) {
  return discoverAssistantSkillsWithContent(
    workbench,
    options,
    currentProjectId,
    currentCheckoutRoot,
    profile,
    folderScope,
    includeManual,
  ).map(({ content: _content, absPath: _abs, ...rest }) => rest)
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

function discoverSkillFiles(
  dir: string,
  sourceLabel: string,
  namespacePrefix: string,
  projectId: string | null,
  includeManual = false,
  allowed?: (relPath: string) => boolean,
): Array<{
  id: string
  rawDirName: string
  name: string
  description: string
  source: string
  projectId: string | null
  relPath: string
  absPath: string
  available: boolean
  reason: string | null
  fingerprint: string
  content: string
  manualOnly?: boolean
}> {
  const skillsDir = join(dir, '.agents', 'skills')
  const items: Array<{
    id: string
    rawDirName: string
    name: string
    description: string
    source: string
    projectId: string | null
    relPath: string
    absPath: string
    available: boolean
    reason: string | null
    fingerprint: string
    content: string
    manualOnly?: boolean
  }> = []
  let realBaseRoot: string
  let realSkillsDir: string
  try {
    realBaseRoot = realpathSync(dir)
    if (!existsSync(skillsDir)) return items
    realSkillsDir = realpathSync(skillsDir)
    // Fail-Closed: reject `.agents/skills` symlink escaping outside project/home root (GAP-09 / FR-20).
    if (!inside(realBaseRoot, realSkillsDir)) return items
  } catch (error) {
    if (!missing(error)) throw error
    return items
  }
  try {
    for (const entry of readdirSync(realSkillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const entryDir = join(realSkillsDir, entry.name)
      const skillMd = join(entryDir, 'SKILL.md')
      if (!existsSync(skillMd)) continue
      try {
        // Canonical realpath containment: reject any symlinked skill folder or SKILL.md escaping outside base root!
        const realEntryDir = realpathSync(entryDir)
        const realSkillMd = realpathSync(skillMd)
        if (!inside(realBaseRoot, realEntryDir) || !inside(realBaseRoot, realSkillMd)) continue
        const relPath = `.agents/skills/${entry.name}/SKILL.md`
        if (allowed && (!allowed(relPath) || !allowed(relative(realBaseRoot, realSkillMd).split(sep).join('/')))) continue
        const st = statSync(realSkillMd)
        if (!st.isFile() || st.size > MAX_SKILL_FILE_BYTES) continue
        const text = readFileSync(realSkillMd, 'utf8')
        const meta = parseSkillFrontmatter(text)
        if (meta.disableModelInvocation && !includeManual) continue
        const skillName = meta.name || entry.name
        const version = readSkillVersion(skillName, text, realBaseRoot, relPath, allowed)
        items.push({
          id: `${namespacePrefix}/${entry.name}`,
          rawDirName: entry.name,
          name: skillName,
          description: (meta.description ?? '').slice(0, 240),
          source: sourceLabel,
          projectId,
          relPath,
          absPath: realSkillMd,
          available: !version.reason,
          reason: version.reason ?? null,
          fingerprint: version.fingerprint,
          content: text,
          ...(meta.disableModelInvocation ? { manualOnly: true } : {}),
        })
      } catch {
        // Ignore unreadable or escaping skill manifest.
      }
    }
  } catch (error) {
    if (!missing(error)) throw error
  }
  return items
}

function listTopDirectories(rootPath: string, relativeSubDir?: string): string[] {
  const dirs: string[] = []
  let targetDir = rootPath
  let prefix = ''
  if (relativeSubDir && relativeSubDir.trim()) {
    const clean = relativeSubDir.trim().replace(/^\/+|\/+$/g, '')
    if (clean.includes('\\') || clean.includes('\0')) {
      throw new WorkbenchError('UNSAFE_PATH', '无效的子目录路径。')
    }
    const segments = clean.split('/').filter(Boolean)
    for (const seg of segments) {
      if (seg === '.' || seg === '..' || isProtectedFileName(seg)) {
        throw new WorkbenchError('UNSAFE_PATH', `禁止浏览受保护或越界目录：${seg}`)
      }
    }
    const realRoot = realpathSync(rootPath)
    const candidate = resolve(realRoot, segments.join('/'))
    if (!inside(realRoot, candidate)) {
      throw new WorkbenchError('UNSAFE_PATH', '目标目录越出工程根目录边界。')
    }
    try {
      const st = lstatSync(candidate)
      if (st.isSymbolicLink() || !st.isDirectory()) return []
      const realCandidate = realpathSync(candidate)
      if (!inside(realRoot, realCandidate)) {
        throw new WorkbenchError('UNSAFE_PATH', '符号链接越出工程根目录边界。')
      }
      targetDir = realCandidate
      prefix = segments.join('/')
    } catch (error) {
      if (missing(error)) return []
      throw error
    }
  }
  try {
    for (const entry of readdirSync(targetDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || isProtectedFileName(entry.name) || entry.name === 'node_modules') continue
      try {
        if (!lstatSync(join(targetDir, entry.name)).isSymbolicLink()) {
          dirs.push(prefix ? `${prefix}/${entry.name}` : entry.name)
        }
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
  private readonly busyConversations = new Map<string, string>()
  private memoryFacts?: BotMemoryFactsService
  private onLifecycleEvent?: (event: BotLifecycleEvent) => void
  private onContextMutation?: (event: BotContextMutationEvent) => void
  private onManualConfigSnapshot?: (
    targetKind: 'assistant' | 'channel',
    targetId: string,
    beforeObject: ModelRow,
    beforeOptions: StoredOptions | undefined,
    summary: string,
  ) => Array<{ kind: string, id: string, payload: ModelRow | null }>

  constructor(private readonly workbench: Workbench, private readonly bots: LocalBotsConversationViewPort) {}

  setMemoryFacts(service: BotMemoryFactsService): void {
    this.memoryFacts = service
  }

  setLifecycleEventHook(cb: (event: BotLifecycleEvent) => void): void {
    this.onLifecycleEvent = cb
  }

  setContextMutationHook(cb: (event: BotContextMutationEvent) => void): void {
    this.onContextMutation = cb
  }

  setManualConfigSnapshotHook(
    cb: (
      targetKind: 'assistant' | 'channel',
      targetId: string,
      beforeObject: ModelRow,
      beforeOptions: StoredOptions | undefined,
      summary: string,
    ) => Array<{ kind: string, id: string, payload: ModelRow | null }>,
  ): void {
    this.onManualConfigSnapshot = cb
  }

  runWithConversationLock<T>(conversationId: string, assistantId: string, fn: () => Promise<T>): Promise<T> {
    if (this.busyConversations.has(conversationId)) {
      throw new WorkbenchError('CONFLICT', '原请求仍在核对受理结果。', 409)
    }
    this.busyConversations.set(conversationId, assistantId)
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

  private assertCheckoutChange(conv: ModelRow, catalog: StoredCatalog, id: string, projectId: string | null) {
    const rounds = this.assertEditableConversation(conv, catalog, id)
    if (projectId === null && catalog.channels.some(channel => channel.id === conv.ownerId)) {
      throw new WorkbenchError('CONFLICT', '请选择要绑定的登记项目。', 409)
    }
    if (rounds.length && projectId !== ((conv.checkout as ModelRow | null)?.projectId ?? null)) {
      throw new WorkbenchError('CONFLICT', '本段已经受理任务，换项目请开始新会话。', 409)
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

  initializeAvatars(): void {
    const catalog = this.loadCatalog()
    const occupied = this.occupiedAvatars(catalog)
    let changed = false
    for (const assistant of catalog.assistants) {
      const settings = (assistant.settings ?? {}) as ModelRow
      if (isBotAvatar(settings.avatar)) continue
      const avatar = chooseBotAvatar(occupied, String(assistant.id))
      assistant.settings = { ...settings, avatar }
      occupied.push(avatar)
      changed = true
    }
    if (changed) this.store.saveExtension(BOT_CATALOG_KIND, 'main', { ...catalog, version: catalog.version + 1 })
  }

  private occupiedAvatars(catalog: StoredCatalog): BotAvatarChoice[] {
    return catalog.assistants.flatMap(assistant => {
      const avatar = (assistant.settings as ModelRow | undefined)?.avatar
      return assistant.archived !== true && isBotAvatar(avatar) ? [avatar] : []
    })
  }

  /** Execute Bot catalog or non-draft conversation commands on `POST /api/bots`. */
  async command(input: unknown, creation?: { requestId: string; fingerprint: string }): Promise<Record<string, unknown>> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new WorkbenchError('INVALID_INPUT', '无效的 Bot 操作请求。')
    }
    const body = input as Record<string, unknown>
    const action = typeof body.action === 'string' ? body.action : ''
    const catalog = this.loadCatalog()
    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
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
        if (runtimeRegistry.requiresExplicitModel(settings.runtime.host) && !settings.runtime.model) {
          const hostName = runtimeRegistry.get(settings.runtime.host)?.displayName ?? settings.runtime.host
          throw new WorkbenchError('INVALID_INPUT', `请为 ${hostName} 助手手动选择一个模型。`, 400)
        }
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
          const instructionChanged = String(priorSettings.instruction ?? '') !== String(mergedSettings.instruction ?? '')
            || String(priorSettings.profile ?? 'custom') !== String(mergedSettings.profile ?? 'custom')
          if (this.onManualConfigSnapshot) {
            const curOpts = parseOptions(this.store.extensionById(BOT_OPTIONS_KIND, existingId))
            records.push(...this.onManualConfigSnapshot('assistant', existingId, prior, curOpts, '手工编辑助手基础与模型设置'))
          }
          catalog.assistants[idx] = {
            ...prior,
            settings: { ...mergedSettings, avatar: priorSettings.avatar },
            version: (typeof prior.version === 'number' ? prior.version : 0) + 1,
          }
          if (instructionChanged) {
            this.onContextMutation?.({
              scope: 'personal',
              assistantId: existingId,
              category: 'B',
              reason: 'assistant_instruction_reset',
              summary: '助手角色指令或模板已实质变更',
            })
          }
        } else {
          const id = newId()
          let sourceAvatar: BotAvatarChoice | undefined
          let newOptions: StoredOptions = { ...defaultOptions(), permission: 'fullAccess' }
          if (typeof body.sourceId === 'string') {
            const sourceId = identifier.parse(body.sourceId)
            const source = catalog.assistants.find(assistant => assistant.id === sourceId)
            const avatar = (source?.settings as ModelRow | undefined)?.avatar
            if (isBotAvatar(avatar)) sourceAvatar = avatar
            const sourceOpts = parseOptions(this.store.extensionById(BOT_OPTIONS_KIND, sourceId))
            if (typeof body.sourceRevision === 'number' && body.sourceRevision !== sourceOpts.revision) {
              throw new WorkbenchError('CONCURRENT_CHANGE', '复制来源的助手设置已变更，请刷新后再复制。', 409)
            }
            const copiedFolders: StoredOptions['folders'] = {}
            for (const [pid, cfg] of Object.entries(sourceOpts.folders)) {
              copiedFolders[pid] = { ...cfg, review: true }
            }
            // Private memories and workspace association do not follow a copied assistant.
            newOptions = { ...sourceOpts, revision: 0, memories: [], folders: copiedFolders, projectBinding: defaultOptions().projectBinding }
          }
          records.push({ kind: BOT_OPTIONS_KIND, id, payload: newOptions })
          const conv = freshConversation(id, '新话题', settings.runtime)
          selectedId = String(conv.id)
          records.push({ kind: BOT_CONVERSATION_KIND, id: selectedId, payload: conv })
          catalog.assistants.push({
            id,
            version: 0,
            folderId: null,
            settings: { ...settings, avatar: settings.avatar ?? chooseBotAvatar(this.occupiedAvatars(catalog), id, sourceAvatar) },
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
        if (this.onManualConfigSnapshot) {
          const curOpts = parseOptions(this.store.extensionById(BOT_OPTIONS_KIND, id))
          records.push(...this.onManualConfigSnapshot('assistant', id, bot, curOpts, '手工编辑助手角色指令'))
        }
        catalog.assistants[idx] = {
          ...bot,
          settings: { ...priorSettings, instruction },
          version: (typeof bot.version === 'number' ? bot.version : 0) + 1,
        }
        if (instructionChanged) {
          this.onContextMutation?.({
            scope: 'personal',
            assistantId: id,
            category: 'B',
            reason: 'assistant_instruction_reset',
            summary: '助手角色指令已实质重设',
          })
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
        if (channel) {
          const removed = new Set(previous.filter(id => !settings.memberIds.includes(id)))
          if (removed.size) {
            const conversations = this.store.extensionRows(BOT_CONVERSATION_KIND).filter(conv => conv.ownerId === existingId)
            for (const conversation of conversations) {
              const conversationId = String(conversation.id)
              if (this.busyConversations.has(conversationId)) {
                throw new WorkbenchError('CONFLICT', '频道仍在核对任务受理结果，请稍后再移除成员。', 409)
              }
              const running = this.bots.conversation(conversationId).rounds.find(round =>
                removed.has(String((round.bot as ModelRow | undefined)?.assistantId)) && !terminalJobStatus(String(round.status ?? '')))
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
          if (this.onManualConfigSnapshot && existingId) {
            records.push(...this.onManualConfigSnapshot('channel', existingId, channel, undefined, '手工编辑频道设置与成员分工'))
          }
          catalog.channels[idx] = { ...channel, settings, version: (typeof channel.version === 'number' ? channel.version : 0) + 1 }
          if (channelRuleChanged && existingId) {
            this.onContextMutation?.({
              scope: 'channel',
              channelId: existingId,
              category: 'B',
              reason: 'channel_instruction_reset',
              summary: '频道协作规则已实质重设',
            })
          }
        } else {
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
          if (archived) this.onLifecycleEvent?.({ kind: 'assistant_archived', id })
        } else {
          const cIdx = catalog.channels.findIndex(c => c.id === id)
          if (cIdx >= 0) {
            if (archived && catalog.channels[cIdx].archived !== true) this.assertObjectArchivable(id, catalog)
            catalog.channels[cIdx] = { ...catalog.channels[cIdx], archived }
            if (archived) this.onLifecycleEvent?.({ kind: 'channel_archived', id })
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
        const ownedConvs = this.store.extensionRows(BOT_CONVERSATION_KIND).filter(c => c.ownerId === id)
        deletedConversationIds = ownedConvs.map(c => String(c.id))
        const convIdSet = new Set(deletedConversationIds)
        const ownedJobs = listJobRows(this.store)
          .filter(row => convIdSet.has(String((row.bot as ModelRow | undefined)?.conversationId ?? '')))
          .map(recordedJob)
        for (const cid of deletedConversationIds) {
          if (this.busyConversations.has(cid)) {
            throw new WorkbenchError('CONFLICT', '助手名下仍有未结束的任务轮次，无法删除。', 409)
          }
        }
        if (ownedJobs.some(r => !terminalJobStatus(String(r.status ?? '')))) {
          throw new WorkbenchError('CONFLICT', '助手名下仍有未结束的任务轮次，无法删除。', 409)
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
        for (const note of this.store.extensionRows(BOT_QUEUED_NOTE_KIND)) {
          if (note.targetKind === 'conversation' && convIdSet.has(String(note.targetId ?? ''))) {
            records.push({ kind: BOT_QUEUED_NOTE_KIND, id: String(note.id), payload: null })
          }
        }
        for (const jRow of this.store.extensionRows(BOT_MEMORY_JOURNAL_KIND)) {
          if (jRow.ownerId === id && typeof jRow.id === 'string') {
            records.push({ kind: BOT_MEMORY_JOURNAL_KIND, id: jRow.id, payload: null })
          }
        }
        records.push({ kind: BOT_OPTIONS_KIND, id, payload: null })
        this.memoryFacts?.clearSuppressions('personal', id)
        this.onLifecycleEvent?.({ kind: 'assistant_deleted', id, conversationIds: deletedConversationIds })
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
        const conversations = this.store.extensionRows(BOT_CONVERSATION_KIND)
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
          const options = parseOptions(this.store.extensionById(BOT_OPTIONS_KIND, ownerId))
          const conv = freshAssistantConversation(assistant, options)
          const binding = options.projectBinding
          if (binding.enabled && binding.projectId) {
            const projectId = binding.projectId
            try {
              conv.checkout = await this.checkout(projectId)
            } catch (cause) {
              const project = this.workbench.catalog().projects.find(item => item.id === projectId)
              conv.unavailableProject = {
                id: projectId, name: project?.name ?? projectId,
                reason: cause instanceof WorkbenchError ? cause.message : '绑定项目当前无法核对。',
              }
            }
            const current = parseOptions(this.store.extensionById(BOT_OPTIONS_KIND, ownerId))
            if (current.revision !== options.revision || this.loadCatalog().version !== catalog.version) {
              throw new WorkbenchError('CONCURRENT_CHANGE', '助手配置已变化，请重新创建会话。', 409)
            }
          }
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
          const conv = freshConversation(ownerId, `话题 ${count + 1}`, null)
          selectedId = String(conv.id)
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
        const conv = this.store.extensionById(BOT_CONVERSATION_KIND, id)
        if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
        if (version !== (typeof conv.version === 'number' ? conv.version : 0)) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '会话已变更。请关闭弹窗后重新选择会话。', 409)
        }
        if (conv.archived !== true || !catalog.assistants.some(bot => bot.id === conv.ownerId)) {
          throw new WorkbenchError('CONFLICT', '只能永久删除已归档的助手单聊。', 409)
        }
        const deletion = this.planConversationDeletion([id], '这段会话')
        records.push(...deletion.records)
        deletedConversationIds = [id]
        deletedJobEventIds = deletion.roundIds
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
        const hasPinned = typeof body.pinned === 'boolean'
        const pinned = archived ? false : (hasPinned ? Boolean(body.pinned) : conv.pinned === true)
        const pinnedAt = pinned
          ? (conv.pinned === true && typeof conv.pinnedAt === 'string' ? conv.pinnedAt : new Date().toISOString())
          : null
        const isManualRename = title !== conv.title || (!hasPinned && archived === (conv.archived === true))
        this.assertEditableConversation(conv, catalog, id, archived === false)
        this.store.saveExtension(BOT_CONVERSATION_KIND, id, {
          ...conv,
          title,
          ...(isManualRename ? { titleSource: 'manual' } : {}),
          archived,
          pinned,
          pinnedAt,
          ...(archived ? { grant: null } : {}),
          version: currentVersion + 1,
        })
        if (archived && conv.archived !== true) this.onLifecycleEvent?.({ kind: 'conversation_archived', id })
        return this.bots.conversation(id)
      }

      case 'branchConversation': {
        const id = opaqueId.parse(body.id)
        const roundId = opaqueId.parse(body.roundId)
        const conv = this.store.extensionById(BOT_CONVERSATION_KIND, id)
        if (!conv) throw new WorkbenchError('NOT_FOUND', '原话题不存在。', 404)
        const assistant = catalog.assistants.find(a => a.id === conv.ownerId)
        if (!assistant) {
          throw new WorkbenchError('INVALID_INPUT', '仅支持从助手独立话题分支到新话题。')
        }
        if (assistant.archived === true) {
          throw new WorkbenchError('CONFLICT', '请先恢复已归档助手后再分支话题。', 409)
        }
        const sourceSession = this.store.extensionById('botConversationSession', id)
        if (sourceSession?.invalidatedNeedsFresh === true) {
          throw new WorkbenchError('FORBIDDEN', '当前话题上下文已失效，无法从中分支，请新建干净话题继续。', 403)
        }
        const rounds = this.bots.conversation(id).rounds
          .filter(row => {
            const status = String(row.status ?? '')
            return status !== 'queued' && status !== 'draft'
          })
        const targetIndex = rounds.findIndex(row => String(row.id) === roundId)
        if (targetIndex < 0) {
          throw new WorkbenchError('NOT_FOUND', '指定的分支轮次不存在于当前话题中。', 404)
        }
        const priorBranchHistory = Array.isArray(conv.branchHistory)
          ? (conv.branchHistory as ModelRow[]).filter(item => item && typeof item === 'object')
          : []
        const assistantSettings = (assistant.settings ?? {}) as Record<string, unknown>
        const fallbackAssistantName = String(assistantSettings.name ?? '助手')
        const extractedTurns: ModelRow[] = rounds.slice(0, targetIndex + 1).map(row => {
          const bot = (row.bot && typeof row.bot === 'object' && !Array.isArray(row.bot) ? row.bot : {}) as Record<string, unknown>
          const rawPrompt = String(bot.prompt ?? '').trim().slice(0, 4000)
          const rawReply = this.extractRoundReplyText(String(row.id))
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
        const assistantOpts = parseOptions(this.store.extensionById(BOT_OPTIONS_KIND, String(assistant.id)))
        const sourceGuiParsed = conversationGuiControlConfigSchema.safeParse(conv.guiControl)
        nextConv.guiControl = computeBranchGuiControlConfig(
          sourceGuiParsed.success ? sourceGuiParsed.data : undefined,
          assistantOpts.guiControl,
        )
        if (conv.unavailableProject && typeof conv.unavailableProject === 'object') {
          nextConv.unavailableProject = structuredClone(conv.unavailableProject)
        }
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
        this.store.saveExtension(BOT_CONVERSATION_KIND, newIdStr, nextConv)
        const homeRepo = new BotHomeWorkspaceRepository(this.store)
        const sourceHomeSelection = homeRepo.selection(id)
        if (sourceHomeSelection) {
          homeRepo.saveSelection(newIdStr, structuredClone(sourceHomeSelection))
        }
        const includedRoundIds = new Set(rounds.slice(0, targetIndex + 1).map(row => String(row.id)))
        new BotCanvasSnapshotRepository(this.store).cloneForBranch(id, newIdStr, includedRoundIds)
        return this.bots.conversation(newIdStr)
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
        if ((rounds.length > 0 && !repairingUnsetModel) || conv.runtime == null) {
          throw new WorkbenchError('CONFLICT', '请新建助手会话后选择宿主和模型。', 409)
        }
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
        const requestedProjectId = typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : null
        this.assertCheckoutChange(conv, catalog, id, requestedProjectId)
        const checkout = requestedProjectId ? await this.checkout(requestedProjectId) : null
        if (checkout && typeof body.checkout === 'string' && checkout.digest !== body.checkout) {
          throw new WorkbenchError('CONFLICT', '工程检出已变化，请重新核对。', 409)
        }
        const latest = this.store.extensionById(BOT_CONVERSATION_KIND, id)
        if (!latest || Number(latest.version ?? 0) !== currentVersion) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '对话已变更，请刷新后重试。', 409)
        }
        this.assertCheckoutChange(latest, this.loadCatalog(), id, requestedProjectId)
        this.store.saveExtension(BOT_CONVERSATION_KIND, id, {
          ...latest,
          checkout,
          unavailableProject: null,
          grant: null,
          version: currentVersion + 1,
        })
        return this.bots.conversation(id)
      }

      case 'setRunSettings': {
        const change = z.object({
          action: z.literal('setRunSettings'),
          id: opaqueId,
          version: z.int().nonnegative(),
          projectId: identifier.nullable(),
          checkout: z.string().nullable(),
          permission: z.enum(botPermissions).nullable(),
          sandboxMode: z.enum(['off', 'required']).optional(),
          runtime: botRuntimeSchema.optional(),
          guiControl: conversationGuiControlConfigSchema.optional(),
        }).strict().parse(body)
        const readCurrent = () => {
          const current = this.store.extensionById(BOT_CONVERSATION_KIND, change.id)
          if (!current) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
          if (Number(current.version ?? 0) !== change.version) {
            throw new WorkbenchError('CONCURRENT_CHANGE', '会话设置已变化，请刷新并核对后重试。', 409)
          }
          return current
        }
        const conv = readCurrent()
        const rounds = this.assertCheckoutChange(conv, catalog, change.id, change.projectId)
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
          if ((rounds.length && !repairingUnsetModel) || conv.runtime == null) {
            throw new WorkbenchError('CONFLICT', '请新建助手会话后选择宿主和模型。', 409)
          }
        }
        const currentSandboxMode = conv.sandboxMode === 'required' ? 'required' : 'off'
        const sandboxChanged = change.sandboxMode !== undefined && change.sandboxMode !== currentSandboxMode
        if (sandboxChanged) {
          const hasQueuedOrPaused = this.store.extensionRows(BOT_QUEUED_NOTE_KIND).some(
            note => note.conversationId === change.id && (note.status === 'queued' || note.status === 'paused'),
          )
          if (hasQueuedOrPaused) {
            throw new WorkbenchError('CONFLICT', '存在排队中或暂停待核对的队列项，暂不能修改安全沙箱设置。', 409)
          }
          if (change.sandboxMode === 'required') {
            const targetRuntime = (change.runtime ?? conv.runtime ?? {}) as ModelRow
            const targetHost = typeof targetRuntime.host === 'string' && targetRuntime.host.trim()
              ? targetRuntime.host.trim()
              : getDefaultAgentRuntimeRegistry().resolveDefaultHost()
            const probed = await getDefaultAgentRuntimeRegistry().probe(targetHost, { dataDir: this.store.directory })
            if (!probed.status.sandboxReady) {
              throw new WorkbenchError(
                'NOT_READY',
                probed.status.sandboxMessage || '当前宿主平台不支持特别指定的 OS 安全沙箱隔离。',
                503,
              )
            }
          }
        }
        const checkout = change.projectId ? await this.checkout(change.projectId) : null
        if ((checkout?.identity ?? null) !== change.checkout) {
          throw new WorkbenchError('CONFLICT', '项目检出已变化，请重新核对。', 409)
        }
        const latest = readCurrent()
        const latestCatalog = this.loadCatalog()
        const latestRounds = this.assertCheckoutChange(latest, latestCatalog, change.id, change.projectId)
        if (change.runtime) {
          const latestRuntime = (latest.runtime && typeof latest.runtime === 'object' ? latest.runtime : null) as { host?: unknown; model?: unknown } | null
          const repairingLatestModel = runtimeRegistry.requiresExplicitModel(latestRuntime?.host)
            && !latestRuntime?.model
            && latestRuntime?.host === change.runtime.host
          if (latestRounds.length && !repairingLatestModel) {
            throw new WorkbenchError('CONFLICT', '请新建助手会话后选择宿主和模型。', 409)
          }
        }
        if (change.permission && change.permission !== latest.permission) {
          const draft = (this.bots.conversation(change.id).conversation.draft ?? {}) as ModelRow
          const recipient = this.resolveRecipient(latestCatalog, latest, typeof draft.assistantId === 'string' ? draft.assistantId : null)
          const ceiling = parseOptions(this.store.extensionById(BOT_OPTIONS_KIND, String(recipient.id))).permission
          if (limitBotPermission(change.permission, ceiling) !== change.permission) {
            throw new WorkbenchError('FORBIDDEN', '所选权限超过接手助手的权限上限。', 403)
          }
        }
        let nextGuiControl = latest.guiControl
        if (change.guiControl !== undefined) {
          const hasQueuedOrPaused = this.store.extensionRows(BOT_QUEUED_NOTE_KIND).some(
            note => note.conversationId === change.id && (note.status === 'queued' || note.status === 'paused'),
          )
          if (hasQueuedOrPaused) {
            throw new WorkbenchError('CONFLICT', '存在排队中或暂停待核对的队列项，已锁定会话 GUI 控制设置禁止修改。', 409)
          }
          const draft = (this.bots.conversation(change.id).conversation.draft ?? {}) as ModelRow
          const recipient = this.resolveRecipient(latestCatalog, latest, typeof draft.assistantId === 'string' ? draft.assistantId : null)
          const ceilingGui = parseOptions(this.store.extensionById(BOT_OPTIONS_KIND, String(recipient.id))).guiControl
          const validatedGui = sanitizeConversationGuiControlConfig(change.guiControl as Partial<ConversationGuiControlConfig>, ceilingGui, {
            hasBoundValidProject: Boolean(checkout),
            enforceCeiling: !latestCatalog.channels.some(c => c.id === latest.ownerId),
          })
          if (!validatedGui.ok) {
            throw new WorkbenchError('INVALID_INPUT', validatedGui.error, 400)
          }
          nextGuiControl = validatedGui.value
        }
        this.store.saveExtension(BOT_CONVERSATION_KIND, change.id, {
          ...latest, checkout, unavailableProject: null, permission: change.permission,
          sandboxMode: change.sandboxMode ?? (latest.sandboxMode === 'required' ? 'required' : 'off'),
          runtime: change.runtime ?? latest.runtime,
          ...(nextGuiControl !== undefined ? { guiControl: nextGuiControl } : {}),
          grant: null, version: change.version + 1,
        })
        return this.bots.conversation(change.id)
      }

      case 'grantEdit':
        throw new WorkbenchError('CONFLICT', '请在运行设置选择权限。「先询问」会在首次写入前请求确认。', 409)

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

    if (creation) {
      if (!selectedId) throw new WorkbenchError('INVALID_INPUT', '创建请求没有生成初始会话。')
      records.push({ kind: BOT_CREATION_KIND, id: creation.requestId, payload: {
        ...creation, selectedId, createdAt: new Date().toISOString(),
      } })
    }
    catalog.version += 1
    records.push({ kind: BOT_CATALOG_KIND, id: 'main', payload: catalog })
    this.store.commitEffects({ records, deleteJobEvents: deletedJobEventIds })
    if (action === 'deleteArchivedConversation') {
      for (const id of deletedConversationIds ?? []) this.onLifecycleEvent?.({ kind: 'conversation_deleted', id })
    } else if (action === 'deleteArchivedChannel') {
      const channelId = typeof body.id === 'string' ? body.id : ''
      if (channelId) this.onLifecycleEvent?.({ kind: 'channel_deleted', id: channelId, conversationIds: deletedConversationIds })
      for (const id of deletedConversationIds ?? []) this.onLifecycleEvent?.({ kind: 'conversation_deleted', id })
    }
    return {
      selectedId,
      ...(avatarChange ? { avatarChange: { ...avatarChange, catalogVersion: catalog.version } } : {}),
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
    const result = await this.command(parsed, { requestId: rid, fingerprint })
    return { selectedId: String(result.selectedId) }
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
  private planConversationDeletion(ids: string[], subject: string) {
    const conversationIds = new Set(ids)
    const jobs = listJobRows(this.store)
    const rounds = jobs.filter(row => conversationIds.has(String((row.bot as ModelRow | undefined)?.conversationId))).map(recordedJob)
    const notes = this.store.extensionRows(BOT_QUEUED_NOTE_KIND)
      .filter(note => note.targetKind === 'conversation' && conversationIds.has(String(note.targetId)))
    if (ids.some(id => this.busyConversations.has(id)) || rounds.some(round => {
      const status = String(round.status ?? '')
      return !terminalJobStatus(status) || (['interrupted', 'recoveryRequired'].includes(status)
        && !this.store.hasExtension('botAttentionReviewed', String(round.id)))
    }) || notes.some(note => ['queued', 'readyToSend', 'unconsumed_retained'].includes(String(note.status)))) {
      throw new WorkbenchError('CONFLICT', subject + '仍有待处理任务，请处理后再删除。', 409)
    }

    const roundIds = new Set(rounds.map(round => String(round.id)))
    const refersToRound = (details: unknown) => {
      const reference = (details as ModelRow | undefined)?.reference as ModelRow | undefined
      return typeof reference?.roundId === 'string' && roundIds.has(reference.roundId)
    }
    if (roundIds.size && (
      this.store.extensionRows(BOT_CONVERSATION_KIND).some(row => !conversationIds.has(String(row.id)) && refersToRound(row.draft)) ||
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
        ...new BotCanvasSnapshotRepository(this.store).deletionRecordsForConversations(conversationIds),
      ],
    }
  }

  archiveImpact(id: string) {
    return this.collectArchiveImpact(identifier.parse(id), this.loadCatalog())
  }

  private collectArchiveImpact(targetId: string, catalog: StoredCatalog) {
    const isAssistant = catalog.assistants.some(bot => bot.id === targetId)
    const channels: [string, string][] = []
    const defaultFor: [string, string][] = []
    for (const channel of catalog.channels) {
      const settings = (channel.settings ?? {}) as ModelRow
      const name = String(settings.name ?? channel.id)
      if (Array.isArray(settings.memberIds) && settings.memberIds.includes(targetId)) channels.push([String(channel.id), name])
      if (channel.archived !== true && settings.defaultAssistantId === targetId) defaultFor.push([String(channel.id), name])
    }

    const owned = new Set(this.store.extensionRows(BOT_CONVERSATION_KIND)
      .filter(conversation => conversation.ownerId === targetId).map(conversation => String(conversation.id)))
    const blocked = new Set<string>()
    for (const [id, assistantId] of this.busyConversations) {
      if (owned.has(id) || (isAssistant && assistantId === targetId)) blocked.add(id)
    }
    for (const row of listJobRows(this.store)) {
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

  private assertObjectArchivable(id: string, catalog: StoredCatalog) {
    const impact = this.collectArchiveImpact(id, catalog)
    if (impact.defaultFor.length) {
      throw new WorkbenchError('CONFLICT', '请先为受影响的在用频道更换默认助手。', 409)
    }
    if (impact.conversations.length) {
      throw new WorkbenchError('CONFLICT', '仍有待核对或未结束的任务，请查看原对话后再归档。', 409)
    }
  }

  /** Resolve a pinned `BotCheckout` summary for a registered project. */
  async checkout(projectId: string) {
    const pid = identifier.parse(projectId)
    const availableProject = () => {
      const project = this.workbench.project(pid)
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
    }
  }

  /** Load assistant preferences, directory scope, and discovered skills. */
  configuration(assistantId: string, query: { projectId?: unknown, path?: unknown, channel?: unknown, composer?: unknown }) {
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
    const subPath = typeof query.path === 'string' && query.path.trim() ? query.path.trim() : ''
    if (projectId) {
      const project = this.workbench.project(projectId)
      const rootPath = getRoot(project)
      directories = listTopDirectories(rootPath, subPath || undefined)
      scope = computeBotFolderScope(options, projectId, rootPath)
    } else if (subPath && existsSync(subPath)) {
      directories = listTopDirectories(subPath)
    }

    const composer = query.composer === '1'
    const enrichedSkills = discoverAssistantSkills(this.workbench, options, projectId, undefined, profile, scope, composer)
    const residentTexts = options.memories
      .filter(m => m.state === 'saved' && m.pinned !== false && m.archived !== true && typeof m.text === 'string')
      .map(m => String(m.text))
    const memoryBudget = computeMemoryBudget(residentTexts)
    const memoryJournal = channelView ? [] : (this.memoryFacts?.listJournal('personal', id) ?? [])
    const activeMemoryCount = countActiveSavedMemories(options.memories)
    const suppressionCount = channelView ? 0 : (this.memoryFacts?.listSuppressions('personal', id).length ?? 0)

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

  private collectScopeRevocations(assistantId: string, projectId: string | null): Array<{ kind: string, id: string, payload: ModelRow }> {
    const applies = (checkout: unknown) => {
      if (!checkout || typeof checkout !== 'object' || Array.isArray(checkout)) return false
      const pid = (checkout as ModelRow).projectId
      return typeof pid === 'string' && (projectId === null || pid === projectId)
    }
    const blocked = new Set<string>()
    for (const convId of this.busyConversations.keys()) {
      const conv = this.store.extensionById(BOT_CONVERSATION_KIND, convId)
      if (!conv || !applies(conv.checkout)) continue
      const draft = conv.draft && typeof conv.draft === 'object' && !Array.isArray(conv.draft) ? (conv.draft as ModelRow) : null
      if (conv.ownerId === assistantId || draft?.assistantId === assistantId) {
        blocked.add(convId)
      }
    }
    for (const row of listJobRows(this.store)) {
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
        this.memoryFacts?.liftSuppressionForText('personal', id, text)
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
        this.memoryFacts?.liftSuppressionForText('personal', id, text)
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
        revokedSuppressions = this.memoryFacts.removeSuppressionsByIds(latest.suppressionIds, latest.id)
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
        this.memoryFacts?.clearSuppressions('personal', id)
        break
      }
      case 'projectBinding': {
        if (change.projectId && change.projectId !== options.projectBinding.projectId) {
          const project = this.workbench.project(change.projectId)
          if (project.active !== true) throw new WorkbenchError('CONFLICT', '所选项目已停用，请重新选择。', 409)
          getRoot(project)
        }
        if (JSON.stringify(options.projectBinding) !== JSON.stringify({ enabled: change.enabled, projectId: change.projectId })) {
          if (this.onManualConfigSnapshot) {
            extraRecords.push(...this.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), '修改新会话的默认项目'))
          }
          options.projectBinding = { enabled: change.enabled, projectId: change.projectId }
        }
        break
      }
      case 'sandbox': {
        if (options.defaultSandbox !== change.enabled) {
          if (this.onManualConfigSnapshot) {
            extraRecords.push(...this.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), '修改默认安全沙箱隔离策略'))
          }
          options.defaultSandbox = change.enabled
        }
        break
      }
      case 'permission':
        if (options.permission !== change.permission) {
          if (this.onManualConfigSnapshot) {
            extraRecords.push(...this.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), '手工修改工程权限上限'))
          }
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
          if (this.onManualConfigSnapshot) {
            extraRecords.push(...this.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), `手工修改工程 ${change.projectId} 目录范围`))
          }
          extraRecords.push(...this.collectScopeRevocations(id, change.projectId))
          options.folders[change.projectId] = nextRule
        }
        break
      }
      case 'skills': {
        const prevSkills = options.skills
        if (this.onManualConfigSnapshot) {
          extraRecords.push(...this.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), '手工修改已分配技能'))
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
      case 'guiControl': {
        const hasActiveAssistantRound = listJobRows(this.store).some(row => {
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
          if (this.onManualConfigSnapshot) {
            extraRecords.push(...this.onManualConfigSnapshot('assistant', id, bot, structuredClone(options), '手工修改桌面与浏览器控制权限与白名单'))
          }
          options.guiControl = validated.value
        }
        break
      }
    }

    options.revision += 1
    this.store.commitEffects({
      records: [
        ...extraRecords,
        { kind: BOT_OPTIONS_KIND, id, payload: options },
      ],
    })
    if (memoryMutated && this.memoryFacts) {
      const journal = this.memoryFacts.recordJournal({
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
        const suppressionIds = this.memoryFacts.recordSuppressionFingerprints('personal', id, suppressionTextsToRecord, journal.id)
        if (suppressionIds.length) {
          journal.suppressionIds = suppressionIds
          this.store.saveExtension(BOT_MEMORY_JOURNAL_KIND, journal.id, journal as unknown as ModelRow)
        }
      }
    }
    if (personalSyncCategory) {
      this.onContextMutation?.({
        scope: 'personal',
        assistantId: id,
        category: personalSyncCategory,
        reason: personalSyncReason,
        summary: memorySummary || personalSyncReason,
      })
    }
    if (skillDelta) {
      this.onContextMutation?.({
        scope: 'skill',
        assistantId: id,
        ...skillDelta,
      })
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
      suppressionCount: this.memoryFacts?.listSuppressions('personal', id).length ?? 0,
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
    const catalog = this.loadCatalog()
    const bot = catalog.assistants.find(item => item.id === id)
    if (!bot || bot.archived === true) {
      throw new WorkbenchError('CONFLICT', '助手不存在或已归档，无法应用记忆体检整理。', 409)
    }
    const options = parseOptions(this.store.extensionById(BOT_OPTIONS_KIND, id))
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
    this.store.saveExtension(BOT_OPTIONS_KIND, id, nextOptions)
    let journalId = ''
    if (this.memoryFacts) {
      const journal = this.memoryFacts.recordJournal({
        scope: 'personal',
        ownerId: id,
        revision: nextOptions.revision,
        action: 'tidy',
        summary,
        beforeSnapshot: beforeMemories,
        afterSnapshot: structuredClone(nextMemories),
      })
      journalId = journal.id
      const suppressionIds = this.memoryFacts.recordSuppressionFingerprints('personal', id, retiredTexts, journal.id)
      if (suppressionIds.length) {
        journal.suppressionIds = suppressionIds
        this.store.saveExtension(BOT_MEMORY_JOURNAL_KIND, journal.id, journal as unknown as ModelRow)
      }
    }
    this.onContextMutation?.({
      scope: 'personal',
      assistantId: id,
      category: hasRemovalOrMergeArchive ? 'B' : 'A',
      reason: hasRemovalOrMergeArchive ? 'personal_memory_tidy_retire' : 'personal_memory_tidy_demote',
      summary,
    })
    return { options: nextOptions, budget, journalId }
  }

  private extractRoundReplyText(jobId: string): string {
    let cursor = 0
    let latest = ''
    let streamingId: unknown
    let streaming = ''
    for (;;) {
      const page = this.store.jobEvents(jobId, cursor)
      for (const evt of page.items) {
        if (evt.kind === 'item/agentMessage/delta') {
          const payload = evt.payload && typeof evt.payload === 'object' && !Array.isArray(evt.payload)
            ? (evt.payload as Record<string, unknown>)
            : null
          if (!payload || typeof payload.delta !== 'string') continue
          if (streamingId !== payload.itemId) streaming = ''
          streamingId = payload.itemId
          streaming = (streaming + payload.delta).slice(0, 4000)
        } else if (evt.kind === 'item/completed') {
          const payload = evt.payload && typeof evt.payload === 'object' && !Array.isArray(evt.payload)
            ? (evt.payload as Record<string, unknown>)
            : null
          const item = payload?.item && typeof payload.item === 'object' && !Array.isArray(payload.item)
            ? (payload.item as Record<string, unknown>)
            : null
          if (item?.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
            latest = item.text.trim().slice(0, 4000)
            streaming = ''
          }
        }
      }
      if (!page.hasMore || page.items.length === 0) break
      cursor = page.nextAfter
    }
    const raw = (streaming.trim() || latest).trim()
    return (raw.split('\n```bot-delivery')[0] ?? raw).trim().slice(0, 4000)
  }
}
