import { executableAgentHostSchema } from '../../../protocol/contracts/bot-cognition.js'
import type { BotPermission } from '../../../protocol/contracts/bot-access.js'
import type { AssistantDelegationPolicy } from '../../../protocol/contracts/bot-delegation.js'
import type { AssistantGuiControlConfig } from '../../../protocol/contracts/gui-control.js'
import { z } from 'zod'
import { botProfileIds } from '../../../protocol/contracts/bot-profiles.js'
import { botAvatarColors, botAvatarShapes } from '../../../protocol/bot-avatar.js'
import { identifier } from '../../../protocol.js'

type ModelRow = Record<string, unknown>

export const BOT_SETUP_PROPOSAL_KIND = 'botSetupProposal'
export const BOT_SETUP_RECEIPT_KIND = 'botSetupReceipt'
export const BOT_CONFIG_SNAPSHOT_KIND = 'botConfigSnapshot'
export const BOT_SETUP_GUIDE_KIND = 'botSetupGuide'

export const BOT_CATALOG_KIND = 'botCatalog'
export const BOT_CONVERSATION_KIND = 'botConversation'
export const BOT_OPTIONS_KIND = 'botAssistantOptions'
export const MAX_PROPOSAL_OPS = 10
export const MAX_CONFIG_SNAPSHOTS = 20
export const MANUAL_SNAPSHOT_MERGE_WINDOW_MS = 60_000

const avatarSchema = z.object({
  shape: z.enum(botAvatarShapes),
  color: z.enum(botAvatarColors),
})

export const runtimeInputSchema = z.object({
  host: executableAgentHostSchema,
  model: z.object({
    provider: z.string().trim().min(1).max(64),
    id: z.string().trim().min(1).max(128),
  }).nullable().optional().default(null),
  thinkingLevel: z.string().trim().max(32).optional(),
})

export type SetupRuntime = z.infer<typeof runtimeInputSchema>

const projectFolderRuleInputSchema = z.object({
  projectId: identifier,
  mode: z.enum(['default', 'selected', 'blocked']),
  directories: z.array(z.string().trim().min(1).max(512)).max(64).optional().default([]),
})

const suggestedCaseSchema = z.object({
  caseId: identifier.optional(),
  recipientRefs: z.array(z.string().trim().min(1).max(136)).max(50).optional(),
  title: z.string().trim().min(1).max(128),
  prompt: z.string().trim().min(1).max(800),
  expectedOutcome: z.string().trim().min(1).max(400),
})

const setupSkillIds = z.array(z.string().trim().min(1).max(768)).max(512)

const createAssistantOpSchema = z.object({
  kind: z.literal('create_assistant'),
  skillVersions: z.record(z.string().max(768), z.string().length(64)).optional(),
  manualSkills: setupSkillIds.optional(),
  scenarioId: identifier.optional(),
  name: z.string().trim().min(1, '助手名称不能为空').max(128, '助手名称过长'),
  title: z.string().trim().max(256).optional().default(''),
  avatar: avatarSchema.optional(),
  profile: z.enum(botProfileIds).optional().default('custom'),
  instruction: z.string().max(32 * 1024).optional().default(''),
  runtime: runtimeInputSchema.optional(),
  skills: setupSkillIds.optional().default([]),
  permission: z.enum(['readOnly', 'requestEdit', 'fullAccess']).optional().default('fullAccess'),
  includeBundleSkills: z.boolean().optional(),
  skillProjectId: identifier.nullable().optional(),
  pendingSkills: setupSkillIds.optional(),
  defaultSelectionDigest: z.string().length(64).optional(),
  projectBindingId: identifier.nullable().optional(),
  projectFolders: z.array(projectFolderRuleInputSchema).max(16).optional().default([]),
  folderId: identifier.nullable().optional(),
  folderName: z.string().trim().min(1).max(64).optional(),
  suggestedPrompts: z.array(z.string().trim().min(1).max(800)).max(3).optional().default([]),
  suggestedCases: z.array(suggestedCaseSchema).max(3).optional().default([]),
})

const updateAssistantOpSchema = z.object({
  kind: z.literal('update_assistant'),
  skillVersions: z.record(z.string().max(768), z.string().length(64)).optional(),
  manualSkills: setupSkillIds.optional(),
  assistantId: identifier,
  name: z.string().trim().min(1).max(128).optional(),
  title: z.string().trim().max(256).optional(),
  avatar: avatarSchema.optional(),
  profile: z.enum(botProfileIds).optional(),
  instruction: z.string().max(32 * 1024).optional(),
  runtime: runtimeInputSchema.optional(),
  enableSkills: setupSkillIds.optional(),
  disableSkills: setupSkillIds.optional(),
  permission: z.enum(['readOnly', 'requestEdit', 'fullAccess']).optional(),
  projectFolders: z.array(projectFolderRuleInputSchema).max(16).optional(),
  folderId: identifier.nullable().optional(),
  folderName: z.string().trim().min(1).max(64).optional(),
})

const createChannelOpSchema = z.object({
  kind: z.literal('create_channel'),
  starterCaseId: identifier.optional(),
  mainProjectId: identifier.optional(),
  memberProjectDefault: z.literal('channel').optional(),
  unassignedMemberRefs: z.array(z.string().min(1).max(136)).max(2).optional(),
  dedicatedCoordinator: z.boolean().optional(),
  permission: z.enum(['readOnly', 'requestEdit', 'fullAccess']).optional(),
  channelReadOnly: z.boolean().optional(),
  name: z.string().trim().min(1, '频道名称不能为空').max(128, '频道名称过长'),
  title: z.string().trim().max(256).optional().default(''),
  purpose: z.string().max(32 * 1024).optional().default(''),
  expectedDelivery: z.string().max(32 * 1024).optional().default(''),
  instruction: z.string().max(32 * 1024).optional().default(''),
  memberIds: z.array(identifier).max(50).optional().default([]),
  memberNames: z.array(z.string().trim().min(1).max(128)).max(50).optional().default([]),
  memberDuties: z.record(z.string(), z.string().max(2048)).optional().default({}),
  defaultAssistantId: identifier.optional(),
  coordinatorId: identifier.optional(),
  coordinatorName: z.string().trim().min(1).max(128).optional(),
  memberProjects: z.record(z.string().min(1).max(136), identifier).optional(),
  defaultAssistantName: z.string().trim().min(1).max(128).optional(),
  folderId: identifier.nullable().optional(),
  folderName: z.string().trim().min(1).max(64).optional(),
  suggestedPrompts: z.array(z.string().trim().min(1).max(800)).max(3).optional().default([]),
  suggestedCases: z.array(suggestedCaseSchema).max(3).optional().default([]),
})

const updateChannelOpSchema = z.object({
  kind: z.literal('update_channel'),
  channelId: identifier,
  name: z.string().trim().min(1).max(128).optional(),
  title: z.string().trim().max(256).optional(),
  purpose: z.string().max(32 * 1024).optional(),
  expectedDelivery: z.string().max(32 * 1024).optional(),
  instruction: z.string().max(32 * 1024).optional(),
  addMemberIds: z.array(identifier).max(50).optional(),
  addMemberNames: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  removeMemberIds: z.array(identifier).max(50).optional(),
  memberDuties: z.record(z.string(), z.string().max(2048)).optional(),
  defaultAssistantId: identifier.optional(),
  coordinatorId: identifier.optional(),
  coordinatorName: z.string().trim().min(1).max(128).optional(),
  memberProjects: z.record(z.string().min(1).max(136), identifier).optional(),
  defaultAssistantName: z.string().trim().min(1).max(128).optional(),
  folderId: identifier.nullable().optional(),
  folderName: z.string().trim().min(1).max(64).optional(),
})

const createFolderOpSchema = z.object({
  kind: z.literal('create_folder'),
  name: z.string().trim().min(1, '文件夹名称不能为空').max(64, '文件夹名称过长'),
})

export const setupOperationSchema = z.discriminatedUnion('kind', [
  createAssistantOpSchema,
  updateAssistantOpSchema,
  createChannelOpSchema,
  updateChannelOpSchema,
  createFolderOpSchema,
])

export type SetupOperation = z.infer<typeof setupOperationSchema>

export const proposeBotSetupInputSchema = z.object({
  summary: z.string().trim().min(1, '请提供一句话提案摘要').max(400),
  operations: z.array(setupOperationSchema).min(1, '至少包含 1 项配置子操作').max(MAX_PROPOSAL_OPS, `单批提案最多包含 ${MAX_PROPOSAL_OPS} 项子操作`),
})

export type SetupProposalStatus = 'pending' | 'applied' | 'dismissed' | 'stale'

export interface AppliedSetupEntity {
  opIndex: number
  kind: 'assistant' | 'channel' | 'folder'
  action: 'created' | 'updated'
  id: string
  name: string
  conversationId: string | null
}

export interface StoredBotSetupProposal {
  scenarioRequest?: { key?: string; preparationId?: string; digest: string; perSeat: boolean; channelTemplateId?: string; prototypePreview?: boolean; reusedSkills?: Record<string, string> }
  id: string
  conversationId: string
  jobId: string
  sessionKind: 'setup_guide' | 'conversation'
  status: SetupProposalStatus
  summary: string
  operations: SetupOperation[]
  riskWarnings: string[]
  requiresRiskAck: boolean
  advisoryNotes: string[]
  inFlightNotice: string | null
  targetRevisions: Record<string, number>
  staleReasons: string[]
  staleUnrecoverable: boolean
  appliedIdempotencyKey: string | null
  appliedOverrideDigest?: string
  appliedAt: string | null
  appliedEntities: AppliedSetupEntity[]
  requireNewChatHint: boolean
  dismissFeedback: string | null
  dismissedAt: string | null
  receiptSyncState: 'none' | 'synced' | 'failed' | 'skipped_readonly'
  receiptId: string | null
  createdAt: string
  updatedAt: string
}

export interface StoredBotSetupReceipt {
  id: string
  proposalId: string
  conversationId: string
  sessionKind: 'setup_guide' | 'conversation'
  summary: string
  feedback: string | null
  text: string
  createdAt: string
}

export interface StoredBotConfigSnapshot {
  id: string
  targetKind: 'assistant' | 'channel'
  targetId: string
  revision: number
  source: 'manual' | 'proposal' | 'rollback' | 'migration'
  summary: string
  windowStartedAt: string
  mergeClosed?: boolean
  createdAt: string
  updatedAt: string
  snapshot: {
    name: string
    title: string
    folderId: string | null
    settings: ModelRow
    options?: {
      revision?: number
      delegation?: AssistantDelegationPolicy
      permission: BotPermission
      projectBinding?: { enabled: boolean; projectId: string | null }
      skillComposition?: import('./skill-composition.js').SkillComposition
      includeGlobalSkills: boolean
      includeBundleSkills?: boolean
      skills: Record<string, { fingerprint: string, enabled: boolean }>
      folders: Record<string, { mode: 'default' | 'related' | 'project' | 'selected' | 'blocked', siblings?: { id: string, name: string }[], directories: Record<string, unknown>, review: boolean }>
      guiControl?: AssistantGuiControlConfig
    }
  }
}

export interface StoredCatalog {
  [key: string]: unknown
  version: number
  assistants: ModelRow[]
  channels: ModelRow[]
  folders: ModelRow[]
}

export type PrepareProjects = (
  ids: string[], guard: () => void, checkout: (id: string) => Promise<ModelRow>,
) => Promise<Map<string, ModelRow>>

export interface SetupActorContext {
  readonly canViewProjectPaths?: boolean
  readonly canGrantPrototypePreview?: boolean
  readonly canChangeAssistantControls?: boolean
  readonly prepareProjects?: PrepareProjects
  readonly checkReplay?: (operations: readonly SetupOperation[]) => Promise<void>
  readonly viewKind?: 'owner' | 'local' | 'dsh'
  readonly readOnly?: boolean
  readonly dshReadOnly?: boolean
  readonly delegatedBy?: string | null
  readonly allowedProjectIds?: ReadonlySet<string> | null
}

export interface SetupInFlightChecker {
  hasAssistantInFlight(assistantId: string): boolean
  hasChannelInFlight(channelId: string): boolean
}

export function batchCreatedChannelsCheck(ops: SetupOperation[], lowerName: string): boolean {
  return ops.some(o => o.kind === 'create_channel' && o.name.trim().toLowerCase() === lowerName)
}
