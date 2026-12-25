import { assertRuntimeNotRetired } from '../../../agent-runtime/index.js'
import { executableAgentHostSchema } from '../../../../protocol/contracts/bot-cognition.js'
import { reviewLegacy, isActiveMemory, withPendingConflicts } from '../../domain/memory-policy.js'
import { detectLiveWorkStatePollution } from '../../domain/bot-memory-security.js'
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { compositionChange, legacyChoices, readComposition, type SkillComposition } from '../../domain/skill-composition.js'
import { z } from 'zod'
import { botProfileIds } from '../../../../protocol/contracts/bot-profiles.js'
import { faceSchema } from '../../../../protocol/bot-interactions.js'
import { botAvatarColors, botAvatarShapes, isBotAvatar, type BotAvatarChoice } from '../../../../protocol/bot-avatar.js'
import {
  deriveDefaultConversationGuiControlConfig,
  sanitizeAssistantGuiControlConfig,
} from '../../../execution-sandbox/index.js'
import {
  assistantGuiControlConfigSchema,
  conversationGuiControlConfigSchema,
  defaultAssistantGuiControlConfig,
  disabledAssistantGuiControlConfig,
  limitGuiControlLevel,
  type AssistantGuiControlConfig,
} from '../../../../protocol/contracts/gui-control.js'
import {
  assertNoMemorySecrets,
  type BotMemoryFactsService,
} from '../../infrastructure/bot-memory-facts.js'
import {
  assistantDelegationPolicySchema,
  defaultAssistantDelegationPolicy,
  parseAssistantDelegationPolicy,
  type AssistantDelegationPolicy,
} from '../../../../protocol/contracts/bot-delegation.js'
import { runFields } from '../../../../protocol/contracts/bot-run-inheritance.js'
import { botPermissions, type BotPermission } from '../../../../protocol/contracts/bot-access.js'
import type { CliBundleProfilePort } from '../../domain/bundle-profiles-port.js'
import { identifier, opaqueId, WorkbenchError } from '../../../../protocol.js'
import { missing, inside } from '../../../../kernel/app-paths.js'
import { isProtectedFileName } from '../../../../kernel/paths.js'
import { DOMAIN_EVENT_TYPES } from '../../../../kernel/ports/cross-context-ports.js'
import type { JobLedgerPort } from '../../../../kernel/storage/job-ledger-repository.js'
import type { StagedDomainEventInput, UnitOfWork } from '../../../../kernel/storage/unit-of-work.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../../store.js'
import type { Workbench } from '../../../spec-governance/index.js'
import { BotDirectoryRepository, type BotMemoryRepository } from '../../infrastructure/bot-cognition-repositories.js'

export const BOT_CATALOG_KIND = 'botCatalog'
export const BOT_CONVERSATION_KIND = 'botConversation'
export const BOT_OPTIONS_KIND = 'botAssistantOptions'
export const BOT_CREATION_KIND = 'botCreation'

export const MAX_MEMORY_ENTRIES = 64
const MAX_MEMORY_TEXT_CHARS = 500
const MAX_MEMORY_CANDIDATE_BYTES = 2000

const MEMORY_FORBIDDEN_SUBSTRINGS = [
  'http://',
  'https://',
  '.git/',
  '日志原文',
]

export interface BotFolderScope {
  mode: 'default' | 'selected' | 'blocked'
  directories: Record<string, unknown>
  unavailable: string[]
  reason: string | null
}

export interface LocalBotsConversationViewPort {
  conversation(id: string): { conversation: ModelRow; rounds: ModelRow[]; [key: string]: unknown }
}

export type BotLifecycleEvent =
  | { kind: 'assistant_archived' | 'assistant_deleted', id: string, conversationIds?: string[] }
  | { kind: 'channel_archived' | 'channel_deleted', id: string, conversationIds?: string[] }
  | { kind: 'conversation_archived' | 'conversation_deleted', id: string, cleanupDelegations?: boolean }

export type BotContextMutationEvent =
  | { scope: 'personal', assistantId: string, category: 'A' | 'B', reason: string, summary: string }
  | { scope: 'channel', channelId: string, category: 'A' | 'B', reason: string, summary: string }
  | { scope: 'skill', assistantId: string, disabledSkillIds: string[], addedSkillIds: string[], changedSkillIds: string[] }

export type LocalBotsAdminJobLedger = Pick<JobLedgerPort, 'findJob' | 'listJobs' | 'listJobsByConversationId'>

export interface LocalBotsAdminDelegationGuard {
  hasBlockingForAssistant(assistantId: string): boolean
  hasBlockingForConversation(conversationId: string): boolean
  hasOpenMatters?(conversationId: string): boolean
  hasProjectHistory?(conversationId: string): boolean
  pendingHomeTransfer?(sourceId: string, targetId?: string, targetProjectId?: string): {
    digest: string, records: Array<{ kind: string, id: string, payload: ModelRow | null }>
  } | null
  isWorkingOnMatter?(conversationId: string, assistantId: string): boolean
}

export type ManualConfigSnapshotRecorder = (
  targetKind: 'assistant' | 'channel',
  targetId: string,
  beforeObject: ModelRow,
  beforeOptions: StoredOptions | undefined,
  summary: string,
) => Array<{ kind: string, id: string, payload: ModelRow | null }>

export interface LocalBotsAdminDeps {
  readonly protectPersonal?: (assistantId: string, reason: string) => void
  readonly memoryFacts?: BotMemoryFactsService
  readonly delegationGuard?: LocalBotsAdminDelegationGuard
  readonly onManualConfigSnapshot?: ManualConfigSnapshotRecorder
  readonly directoryRepo?: BotDirectoryRepository
  readonly memoryRepo?: BotMemoryRepository
  readonly jobLedger?: LocalBotsAdminJobLedger
  readonly bundleProfiles?: CliBundleProfilePort
}

export interface LocalBotsAdminContext {
  readonly workbench: Workbench
  readonly store: WorkbenchStore
  readonly bots: LocalBotsConversationViewPort
  readonly unitOfWork?: UnitOfWork
  readonly directoryRepo: BotDirectoryRepository
  readonly memoryRepo: BotMemoryRepository
  readonly jobLedger: LocalBotsAdminJobLedger
  readonly busyConversations: Map<string, string>
  readonly protectPersonal?: (assistantId: string, reason: string) => void
  readonly memoryFacts?: BotMemoryFactsService
  readonly delegationGuard?: LocalBotsAdminDelegationGuard
  readonly onManualConfigSnapshot?: ManualConfigSnapshotRecorder
  readonly bundleProfiles?: CliBundleProfilePort
}

export const botProfileSchema = z.enum(botProfileIds)

export const piModelSchema = z.object({
  provider: z.string().min(1).max(64),
  id: z.string().min(1).max(128),
}).strict()

export const botRuntimeSchema = z.object({
  host: executableAgentHostSchema,
  model: piModelSchema.nullable().default(null),
  thinkingLevel: z.string().max(32).optional(),
})

export const avatarSchema = z.object({ shape: z.enum(botAvatarShapes), color: z.enum(botAvatarColors) }).strict()

export const assistantSettingsSchema = z.object({
  name: z.string().trim().min(1).max(128),
  title: z.string().max(256).default(''),
  profile: botProfileSchema.default('custom'),
  avatar: avatarSchema.optional(),
  idleFace: faceSchema.optional(),
  instruction: z.string().max(32 * 1024).default(''),
  runtime: botRuntimeSchema,
})

const routeExamples = z.object({
  include: z.array(z.string().trim().min(1).max(120)).max(24),
  exclude: z.array(z.string().trim().min(1).max(120)).max(24),
}).strict()
export const channelSettingsSchema = z.object({
  notificationMode: z.enum(['normal', 'quiet']).optional(),
  mainProjectId: identifier.nullable().optional(),
  routing: z.object({
    enabled: z.boolean(),
    preferred: z.record(identifier, identifier).optional(),
    legacy: z.boolean().optional(),
    selectorGrant: z.string().length(64).optional(),
    textGrants: z.record(identifier, z.string().length(64)).optional(),
    template: z.enum(['channel-rnd-delivery','channel-release-ops','channel-review-qa']).optional(),
    revision: z.int().nonnegative().optional(),
    examples: z.record(identifier, routeExamples),
    baseline: z.record(identifier, routeExamples.extend({ duty: z.string().max(2048) })).optional(),
  }).strict().optional(),
  name: z.string().trim().min(1).max(128),
  title: z.string().max(256).default(''),
  instruction: z.string().max(32 * 1024).default(''),
  memberIds: z.array(identifier).min(1).max(100),
  defaultAssistantId: identifier,
  coordinatorId: identifier.optional(),
  addCoordinator: z.boolean().optional(),
  memberProjectDefault: z.literal('channel').optional(),
  memberProjects: z.record(identifier, identifier).optional(),
  unassignedMemberIds: z.array(identifier).max(100).optional(),
  coordinationOnlyIds: z.array(identifier).max(100).optional(),
  channelReadOnly: z.boolean().optional(),
  permission: z.enum(botPermissions).optional(),
  purpose: z.string().max(32 * 1024).default(''),
  expectedDelivery: z.string().max(32 * 1024).default(''),
  memberDuties: z.record(z.string(), z.string().max(2048)).default({}),
  recentWorkEnabled: z.boolean().optional().default(true),
})

export const creationBodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('saveAssistant'),
    version: z.int().nonnegative(),
    settings: assistantSettingsSchema,
    sourceId: identifier.optional(),
    sourceRevision: z.int().nonnegative().optional(),
    skillPreviewDigest: z.string().length(64).optional(),
  }).strict(),
  z.object({
    action: z.literal('saveChannel'),
    version: z.int().nonnegative(),
    settings: channelSettingsSchema,
  }).strict(),
])

export const skillChoiceSchema = z.object({
  name: z.string().min(1).max(512).optional(),
  fingerprint: z.string().min(1).max(128),
  enabled: z.boolean(),
}).strict()

export const optionsChangeSchema = z.discriminatedUnion('action', [
  compositionChange,
  z.object({ action: z.literal('memoryEnabled'), revision: z.int().nonnegative(), enabled: z.boolean() }).strict(),
  z.object({ action: z.literal('memoryCandidatesEnabled'), revision: z.int().nonnegative(), enabled: z.boolean() }).strict(),
  z.object({ action: z.literal('recentWorkEnabled'), revision: z.int().nonnegative(), enabled: z.boolean() }).strict(),
  z.object({
    action: z.enum(['saveMemory', 'confirmMemory']),
    revision: z.int().nonnegative(),
    id: z.string().min(1).max(128),
    text: z.string().min(1).max(600),
    title: z.string().trim().min(1).max(128).optional(),
    topic: z.string().trim().min(1).max(64).optional(),
    aliases: z.array(z.string().trim().min(1).max(64)).max(16).optional(),
    pathPrefixes: z.array(z.string().trim().min(1).max(200)).max(16).optional(),
    pinned: z.boolean().optional(),
    locked: z.boolean().optional(),
    sensitiveRetraction: z.boolean().optional(),
    scope: z.enum(['assistant', 'project']).optional(),
    projectId: identifier.nullable().optional(),
    category: z.enum(['preference', 'rule', 'decision', 'correction', 'fact']).optional(),
    supersedes: z.string().min(1).max(128).nullable().optional(),
  }).strict(),
  z.object({
    action: z.literal('batchReviewMemory'), revision: z.int().nonnegative(),
    ids: z.array(z.string().min(1).max(128)).min(1).max(256),
    scope: z.enum(['assistant', 'project', 'archive']), projectId: identifier.nullable().optional(),
  }).strict(),
  z.object({
    action: z.literal('lockMemory'),
    revision: z.int().nonnegative(),
    id: z.string().min(1).max(128),
    locked: z.boolean(),
  }).strict(),
  z.object({ action: z.literal('restoreMemory'), revision: z.int().nonnegative(), id: z.string().min(1).max(128) }).strict(),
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
    initialBundleSkills: z.array(z.string().max(768)).max(512).optional(),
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
    mode: z.enum(['default', 'related', 'project', 'selected', 'blocked']),
    siblingIds: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(64).optional(),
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
    action: z.literal('includeBundleSkills'),
    revision: z.int().nonnegative(),
    enabled: z.boolean(),
  }).strict(),
  z.object({
    action: z.literal('guiControl'),
    revision: z.int().nonnegative(),
    guiControl: assistantGuiControlConfigSchema,
  }).strict(),
  z.object({
    action: z.literal('delegation'),
    revision: z.int().nonnegative(),
    delegation: assistantDelegationPolicySchema,
  }).strict(),
])

export const runSettingsChangeSchema = z.object({
  action: z.literal('setRunSettings'),
  choices: z.partialRecord(z.enum(runFields), z.enum(['keep', 'follow'])).optional(),
  confirmSwitch: z.boolean().optional(),
  expectedRecipient: z.object({
    id: identifier,
    version: z.int().nonnegative(),
    optionsRevision: z.int().nonnegative(),
  }).strict().optional(),
  id: opaqueId,
  version: z.int().nonnegative(),
  projectId: identifier.nullable(),
  checkout: z.string().nullable(),
  permission: z.enum(botPermissions).nullable(),
  permissionOnly: z.literal(true).optional(),
  expectedPermissionVersion: z.int().nonnegative().optional(),
  confirmChannelLimit: z.literal(true).optional(),
  sandboxMode: z.enum(['off', 'required']).optional(),
  runtime: botRuntimeSchema.optional(),
  guiControl: conversationGuiControlConfigSchema.optional(),
}).strict()

export interface StoredCatalog {
  [key: string]: unknown
  version: number
  assistants: ModelRow[]
  channels: ModelRow[]
  folders: ModelRow[]
}

export interface StoredOptions {
  skillComposition?: SkillComposition
  [key: string]: unknown
  revision: number
  memoryEnabled: boolean
  memoryCandidatesEnabled: boolean
  candidateEpoch: number
  recentWorkEnabled: boolean
  memories: Array<Record<string, unknown>>
  permission: BotPermission
  projectBinding: { enabled: boolean; projectId: string | null }
  defaultSandbox: boolean
  includeGlobalSkills: boolean
  includeBundleSkills: boolean
  skills: Record<string, z.infer<typeof skillChoiceSchema>>
  folders: Record<string, { mode: 'default' | 'related' | 'project' | 'selected' | 'blocked', siblings?: { id: string, name: string }[], directories: Record<string, unknown>, review: boolean }>
  guiControl: AssistantGuiControlConfig
  delegation: AssistantDelegationPolicy
}

export function asArray(value: unknown): ModelRow[] {
  return Array.isArray(value) ? value.filter((x): x is ModelRow => Boolean(x && typeof x === 'object' && !Array.isArray(x))) : []
}

export function loadBotCatalog(directoryRepo: BotDirectoryRepository, forWrite = false): StoredCatalog {
  const raw = forWrite
    ? directoryRepo.findForWrite(BOT_CATALOG_KIND, 'main')
    : directoryRepo.find(BOT_CATALOG_KIND, 'main')
  return {
    version: typeof raw?.version === 'number' ? raw.version : 0,
    assistants: asArray(raw?.assistants),
    channels: asArray(raw?.channels),
    folders: asArray(raw?.folders),
  }
}

export function occupiedBotAvatars(catalog: StoredCatalog): BotAvatarChoice[] {
  return catalog.assistants.flatMap(assistant => {
    const avatar = (assistant.settings as ModelRow | undefined)?.avatar
    return assistant.archived !== true && isBotAvatar(avatar) ? [avatar] : []
  })
}

export function freshConversation(ownerId: string, title: string, runtime: unknown): ModelRow {
  assertRuntimeNotRetired((runtime as ModelRow | null)?.host)
  return {
    id: newId(),
    ownerId,
    title,
    archived: false,
    createdAt: new Date().toISOString(),
    version: 0,
    runtime: runtime ?? null,
    checkout: null,
    permission: null,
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
    runOverrides: [],
    sandboxMode: options.defaultSandbox ? 'required' : 'off',
    guiControl: deriveDefaultConversationGuiControlConfig(options.guiControl),
  }
}

export function defaultOptions(): StoredOptions {
  return {
    revision: 0,
    memoryEnabled: true,
    memoryCandidatesEnabled: true,
    candidateEpoch: 0,
    recentWorkEnabled: true,
    memories: [],
    permission: 'requestEdit',
    projectBinding: { enabled: true, projectId: null },
    defaultSandbox: false,
    includeGlobalSkills: false,
    includeBundleSkills: false,
    skills: {},
    folders: {},
    guiControl: defaultAssistantGuiControlConfig(),
    delegation: defaultAssistantDelegationPolicy(),
  }
}

// Read the previous two-level format without granting its (possibly higher) ceiling.
// The first ordinary settings save persists the normalized single-level format.
const previousGuiConfig = assistantGuiControlConfigSchema.omit({ blockedSites: true }).extend({
  defaultLevel: assistantGuiControlConfigSchema.shape.maxLevel,
})

function readAssistantGui(raw: unknown): AssistantGuiControlConfig {
  const current = assistantGuiControlConfigSchema.safeParse(raw)
  if (current.success) {
    const result = sanitizeAssistantGuiControlConfig(current.data)
    return result.ok ? result.value : disabledAssistantGuiControlConfig()
  }
  if (!raw || typeof raw !== 'object' || 'blockedSites' in raw) return disabledAssistantGuiControlConfig()
  const legacy = previousGuiConfig.safeParse(raw)
  if (!legacy.success) return disabledAssistantGuiControlConfig()
  const old = legacy.data
  const level = limitGuiControlLevel(old.defaultLevel, old.maxLevel)
  const result = sanitizeAssistantGuiControlConfig({
    ...defaultAssistantGuiControlConfig(),
    maxLevel: level === 'G3' ? 'G2' : level,
    allowProjectPrototypePreview: old.allowProjectPrototypePreview,
    allowedNativeApps: level === 'G1' ? old.allowedNativeApps : [],
    browserProfileName: old.browserProfileName ?? 'default',
  })
  return result.ok ? result.value : disabledAssistantGuiControlConfig()
}

export function parseOptions(raw: ModelRow | null): StoredOptions {
  if (!raw) return { ...defaultOptions(), guiControl: disabledAssistantGuiControlConfig() }
  const binding = z.object({ enabled: z.boolean(), projectId: identifier.nullable() }).safeParse(raw.projectBinding)
  const guiControl = readAssistantGui(raw.guiControl)
  const skillComposition = readComposition(raw.skillComposition)
  return {
    revision: typeof raw.revision === 'number' ? raw.revision : 0,
    memoryEnabled: raw.memoryEnabled !== false,
    memoryCandidatesEnabled: (raw.memoryCandidatesEnabled ?? raw.memoryEnabled) !== false,
    candidateEpoch: Number(raw.candidateEpoch ?? 0),
    recentWorkEnabled: raw.recentWorkEnabled !== false,
    memories: Array.isArray(raw.memories) ? withPendingConflicts(reviewLegacy(structuredClone(raw.memories as Array<Record<string, unknown>>))) : [],
    permission: z.enum(botPermissions).safeParse(raw.permission).data ?? 'requestEdit',
    projectBinding: binding.data ?? defaultOptions().projectBinding,
    defaultSandbox: raw.defaultSandbox === true,
    skillComposition,
    ...(raw.skillMigration ? {skillMigration: raw.skillMigration} : {}),
    includeGlobalSkills: false,
    includeBundleSkills: false,
    skills: skillComposition ? legacyChoices(skillComposition) :
      raw.skills && typeof raw.skills === 'object' && !Array.isArray(raw.skills)
        ? (raw.skills as StoredOptions['skills'])
        : {},
    folders:
      raw.folders && typeof raw.folders === 'object' && !Array.isArray(raw.folders)
        ? (raw.folders as StoredOptions['folders'])
        : {},
    guiControl,
    delegation: parseAssistantDelegationPolicy(raw.delegation),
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
  directoryRepo?: BotDirectoryRepository,
  projectId: string | null = null,
): boolean {
  const repo = directoryRepo ?? new BotDirectoryRepository(store)
  const options = parseOptions(repo.find(BOT_OPTIONS_KIND, assistantId))
  if (!options.memoryCandidatesEnabled || options.memories.some(m => m.id === roundId)) return false
  const sentences = prompt.split(/[\n。！？]/u).map(v => v.trim()).reverse()
  const sentence = sentences.find(v => /^(?:请|帮我|麻烦|只在|仅在|在|这个工程|当前项目|本项目|我)?(?:记住|记一下|记下|以后|今后|往后|从现在起|偏好|习惯|喜欢|纠正|更正|改为|取消|撤销|忘掉|忘记|遗忘|不要再|不再|默认|每次|(?:当前|本|这个)(?:项目|工程).*(?:记住|以后|默认|只用|使用))/.test(v))
  if (!sentence || /本次|这次|本轮|临时|仅一次|例外|暂时|构建失败|不要记住|别记住/.test(sentence)
    || detectLiveWorkStatePollution(sentence) || Buffer.byteLength(sentence) > MAX_MEMORY_CANDIDATE_BYTES) return false
  if (!projectId && /(?:当前|本|这个)(?:项目|工程)/.test(sentence)) return false
  let text: string
  try {
    assertNoMemorySecrets('candidate-source', prompt)
    text = validateBotMemoryText(sentence)
  } catch { return false }
  if (memoryFacts?.isSuppressed('personal', assistantId, text)) return false
  const forget = /^(?:请|帮我)?(?:取消|撤销|忘掉|忘记|遗忘)/.test(text)
  const correction = !forget && /纠正|更正|改为|改成|不要再|不再|取代/.test(text)
  const norm = (v: unknown) => String(v).toLowerCase().replace(/^(?:请|帮我)?(?:记住|记下|以后|今后|纠正|更正|取消|撤销|忘掉|忘记|遗忘)[:：，, ]*/, '').replace(/[\s，。！]/g, '')
  const key = norm(text)
  if (!key) return false
  const rows = options.memories.filter(m => !m.archived && (m.projectId ?? null) === projectId && m.state !== 'ignored')
  const replacement = correction && text.split(/改为|改成|换成/).at(-1)?.trim()
  if (replacement && (memoryFacts?.isSuppressed('personal', assistantId, replacement) ||
    rows.some(m => m.state === 'saved' && norm(m.text) === norm(replacement)))) return false
  const duplicate = rows.find(m => (norm(m.text) === key || (m.state === 'candidate' && m.proposalKey === key)) && (m.intent === 'forget') === forget)
  const ref = { kind: 'round', id: roundId, conversationId, roundId }
  const now = new Date().toISOString()
  if (duplicate) {
    if (duplicate.state !== 'candidate' || duplicate.locked || duplicate.legacy) return false
    const refs = Array.isArray(duplicate.sourceRefs) ? duplicate.sourceRefs : []
    if (refs.some(r => r.id === roundId)) return false
    Object.assign(duplicate, { sourceRefs: [...refs, { ...ref, excerpt: text }], updatedAt: now, revision: Number(duplicate.revision ?? 0) + 1 })
  } else {
    const oldKey = key.split(/改为|改成|换成/)[0]?.replace(/^把|^将|^不再|^不要再/, '') ?? ''
    const matches = (correction || forget) && oldKey.length >= 2 ? rows.filter(m => isActiveMemory(m) &&
      [m.text, m.topic, ...Array.isArray(m.aliases) ? m.aliases : []].some(value => {
        const label = norm(value ?? '')
        return label !== '默认' && label.length >= 2 && (oldKey.includes(label) || label.includes(oldKey))
      })) : []
    const target = matches.length === 1 && !matches[0]!.locked ? matches[0] : null
    if (countActiveSavedMemories(options.memories) >= MAX_MEMORY_ENTRIES && !forget && !correction) return false
    options.memories.push({
      id: roundId, text: replacement || text, proposalKey: key, topic: target?.topic ?? '默认', pinned: target?.pinned ?? true, locked: false,
      state: 'candidate', reviewStatus: 'pending', lifecycleStatus: 'active', archived: false,
      scope: projectId ? 'project' : undefined, projectId, revision: 1,
      category: correction || forget ? 'correction' : /决定|约定|规定/.test(text) ? 'decision' : 'preference',
      ...((correction || forget) ? { intent: forget ? 'forget' : 'replace', supersedes: target?.id } : {}),
      sourceRefs: [{ ...ref, excerpt: text }], conversationId, roundId, updatedAt: now,
    })
  }
  options.memories = withPendingConflicts(options.memories)
  options.revision += 1
  repo.save(BOT_OPTIONS_KIND, assistantId, options)
  return true
}

export function toContextEvent(evt: BotContextMutationEvent): StagedDomainEventInput {
  const aggregateId = evt.scope === 'channel' ? evt.channelId : evt.assistantId
  return { type: DOMAIN_EVENT_TYPES.BOT_CONTEXT_MUTATED, aggregateId: aggregateId || 'global', payload: evt }
}

export function toLifecycleEvent(evt: BotLifecycleEvent): StagedDomainEventInput {
  return { type: DOMAIN_EVENT_TYPES.BOT_ENTITY_LIFECYCLE, aggregateId: evt.id, payload: evt }
}

export function listTopDirectories(rootPath: string, relativeSubDir?: string): string[] {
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

export function extractRoundReplyText(store: WorkbenchStore, jobId: string): string {
  let cursor = 0
  let latest = ''
  let streamingId: unknown
  let streaming = ''
  for (;;) {
    const page = store.jobEvents(jobId, cursor)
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
