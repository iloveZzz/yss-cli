import type { BotContextStatusSnapshot } from '@yss/protocol/contracts/bot-context-status.js'
export type { BotContextReading, BotContextStatusSnapshot } from '@yss/protocol/contracts/bot-context-status.js'
import type { HandoffRequest, HandoffEditor, HandoffInput, HandoffProgress } from '@yss/protocol/contracts/bot-handoff'
import { readonly, shallowRef } from 'vue'
import type { Face } from '@yss/protocol/bot-interactions'
import type { ArchivePreview, ArchiveResult, ArchiveTarget } from '@yss/protocol/contracts/bot-archive-cleanup'
import type { PathCheckRequest, PathCheckResult } from '@yss/protocol/contracts/project-path-check'
import type { PreparationInput, ProjectPreparation as Preparation } from '@yss/protocol/contracts/bot-project-preparation'
import type { ProjectConfirmation, ProjectReadiness } from '@yss/protocol/contracts/bot-project-readiness'
import type { BotGuiControlLevel } from './workbench-cua'
import type { BotPermission } from '../../../workbench-node/src/protocol/contracts/bot-access'
export { botPermissions, botPermissionLabels, limitBotPermission, channelPermission, conversationPermission, type BotPermission } from '../../../workbench-node/src/protocol/contracts/bot-access'
import type { BotAvatarChoice } from '../../../workbench-node/src/protocol/bot-avatar'
export { botAvatarColors, botAvatarShapes, chooseBotAvatar, isBotAvatar, type BotAvatarChoice } from '../../../workbench-node/src/protocol/bot-avatar'
import { apiRequest, dshWorkbenchView } from './workbench'
import { getDshRuntime, getPiModels, getPiRuntime } from './workbench-agent'
import { agentHostLabels, defaultAgentHost, executableAgentHosts, type AgentHost, type ExecutableAgentHost, type ConversationPage, type JobRecord, type PiModel } from './workbench-platform'
import type { UserImageAttachment } from './workbench-media'
export type { UserImageAttachment }

import type { BotProfile, RoleSkillStatus } from '../../../workbench-node/src/protocol/contracts/bot-profiles'
export { botProfiles, type BotProfile } from '../../../workbench-node/src/protocol/contracts/bot-profiles'
import type {
  SetupScenarioCategory,
  SetupScenarioExample,
  SetupScenarioIcon,
} from '../../../workbench-node/src/protocol/contracts/bot-setup-scenarios'
export type { SetupScenarioCategory, SetupScenarioExample, SetupScenarioIcon }
export interface BotRuntime { host: AgentHost; model: PiModel | null; thinkingLevel?: string }
export const botHosts = executableAgentHosts
export const defaultBotHost = defaultAgentHost
export interface BotRuntimeStatus {
  available: boolean
  model?: PiModel | null
  message?: string | null
  issue?: string | null
  executable?: string | null
  version?: string | null
  versionCompatible?: boolean
  credentialsReady?: boolean | null
  supportsUserImages?: boolean
  userImagesBlockedReason?: string | null
  sandboxReady?: boolean
  sandboxMessage?: string | null
}

export function getBotRuntime(runtime: BotRuntime, signal?: AbortSignal, refresh = false): Promise<BotRuntimeStatus> {
  if (dshWorkbenchView.value && runtime.host !== 'dsh')
    return Promise.resolve({ available: false, issue: 'history_only', message: '当前宿主仅可查看历史，请使用 DSH 助手新建会话。' })
  const target = { selectedModel: runtime.model ?? undefined }
  switch (runtime.host) {
    default: return Promise.resolve({ available: false, issue: 'legacy_readonly', message: agentHostLabels[runtime.host] + ' 已下线，请选择 Pi 或 DeepSeek Harness。' })
    case 'dsh': return getDshRuntime(target, signal, refresh)
    case 'pi': return getPiRuntime(target, signal, refresh)
  }
}

export const getBotModels = (host: ExecutableAgentHost, signal?: AbortSignal, refresh = false) =>
  getPiModels(signal, host, refresh)
export interface AssistantSettings { name: string; title: string; profile: BotProfile; instruction: string; runtime: BotRuntime; avatar?: BotAvatarChoice; idleFace?: Face }
export type AssistantDraftSuggestion = Pick<AssistantSettings, 'title' | 'instruction'>

export function testAssistantDraftRuntime(runtime: BotRuntime, signal: AbortSignal) {
  return apiRequest<{ model: PiModel }>('/api/bots/assistant-draft/preview', {
    body: { action: 'test', runtime }, signal,
  })
}

export function suggestAssistantDraft(
  input: Pick<AssistantSettings, 'name' | 'profile' | 'runtime'> & { description: string },
  signal: AbortSignal,
) {
  return apiRequest<AssistantDraftSuggestion>('/api/bots/assistant-draft/preview', {
    body: { action: 'suggest', ...input }, signal,
  })
}

export interface ChannelSettings {
  notificationMode?: 'normal' | 'quiet'
  /** Draft only. An omitted project leaves the current checkout unchanged. */
  mainProjectId?: string | null
  routing?: import('@yss/protocol/contracts/bot-professional-routing.js').ChannelRouting
  name: string; title: string; instruction: string; memberIds: string[]; defaultAssistantId: string
  unassignedMemberIds?: string[]
  coordinatorId?: string; addCoordinator?: boolean; coordinationOnlyIds?: string[]; permission?: BotPermission; channelReadOnly?: boolean; memberProjectDefault?: 'channel'; memberProjects?: Record<string,string>
  purpose: string; expectedDelivery: string; memberDuties: Record<string, string>; recentWorkEnabled?: boolean }
export interface Assistant { id: string; version: number; folderId: string | null; settings: AssistantSettings; archived: boolean }
export interface Channel { id: string; notificationChangedAt?: string; creationProjectId?: string; topicProjectId?: string; version?: number; folderId: string | null; currentId: string; settings: ChannelSettings; archived: boolean }
export interface BotFolder { id: string; name: string; collapsed: boolean }
export interface BotProject { id: string; name: string; rootPath: string }
export interface BotCheckout { projectId: string; name: string; path: string; branch: string | null; head: string; digest: string; identity?: string }
export type BotReference =
  | { kind: 'user' | 'conclusion'; roundId: string }
  | { kind: 'message'; roundId: string; messageId: number }
export type BotComposerReference =
  | { kind: 'assistant'; id: string; name: string }
  | { kind: 'skill'; id: string; name: string; fingerprint: string }
  | { kind: 'history'; id: string; name: string; fingerprint: string; query: string }
  | { kind: 'ignore_memory'; revision?: number; id: string; name: string }
export function composerReferenceLabel(ref: BotComposerReference) {
  if (ref.kind === 'ignore_memory' && ref.name === '本轮忽略个人记忆') return ref.name + ' #' + ref.id.slice(0, 8)
  const prefixes = { assistant: '@', skill: '$', history: '@历史 · ', ignore_memory: '本轮忽略 · ' }
  return prefixes[ref.kind] + ref.name
}
export interface ChannelOrigin {
  rootRoundId: string
  sourceRoundId: string
  cardId?: string
  action?: 'retry' | 'continue'
  hasMaterials?: boolean
  activity?: { written: number; failed: number }
  supplements?: string[]
}
export interface ChannelHistory {
  supplements?: string[]
  id: string
  revision: number
  rootRoundId?: string
  text: string
  createdAt: string
  reason?: string
  status?: string
}
export interface ChannelIntake {
  history?: ChannelHistory[]
  legacy?: boolean
  origin?: ChannelOrigin
  initializationStatus?: 'preview' | 'running' | 'completed' | 'blocked'
  id: string
  suggestion?: ChannelSuggestion
  revision: number
  createdAt: string
  draft: BotDraft
  kind: 'scaffold' | 'plan' | 'selector' | 'clarify' | 'busy' | 'project' | 'expand' | 'ready'
  reason?: string
}
export interface BotDraft {
  previewOnly?: boolean
  prepared?: { id: string; at: string; path: string }
  continuation?: ChannelOrigin
  intakeId?: string
  recipientIds?: string[]
  replyMatterId?: string
  newMatter?: boolean
  version: number; text: string; assistantId: string | null; needsRecipient: boolean
  reference?: BotReference | null; expectedDelivery?: string[]
  composerReferences?: BotComposerReference[]
  images?: UserImageAttachment[]
}
export interface BotDeliveryItem { label: string; state: 'delivered' | 'partial' | 'incomplete' | 'notRun' | 'unverified'; detail: string }
export type ContextMode = 'auto' | 'lean' | 'temporary'
export interface ConversationSummary {
  contextMode?: ContextMode
  temporaryOrigin?: string
  temporaryClosed?: boolean
  projectId?: string | null
  id: string
  ownerId: string
  title: string
  archived: boolean
  pinned?: boolean
  pinnedAt?: string | null
  isBranch?: boolean
  createdAt: string
  version: number
}
export interface BotHandoffSource {
  conversationId: string
  title: string
  sourceTitle?: string
  sourceRoundCount?: number
  browserScopeNarrowed?: boolean
  handoffDraftId?: string
  handedOffAt?: string
  sourceDeleted?: boolean
  tombstoneLabel?: string
}
export interface BotBranchSource {
  conversationId: string
  title: string
  roundId: string
  roundIndex: number
  totalInherited?: number
  truncatedCount?: number
  branchedAt?: string
  sourceDeleted?: boolean
  tombstoneLabel?: string
}
export interface BotBranchTurn {
  roundId: string
  createdAt: string
  assistantName: string
  prompt: string
  reply: string
  status?: string
  images?: UserImageAttachment[]
  imageCount?: number
  sourceConversationId?: string
}
export interface BotAutomaticContext {
  trigger: 'budget' | 'watermark' | 'projection'
  previousUsed?: number | null
  previousSize?: number | null
  changed?: number
  deferredBulk?: boolean
  historyGap?: boolean
  unknownReceipt?: boolean
}
export interface BotContextUsageSnapshot {
  automaticContext?: BotAutomaticContext
  used: number | null
  size: number | null
  ratio: number | null
  warningLevel: 'none' | 'warn75' | 'warn90' | 'unknown'
  model: { provider: string; id: string } | null
  reportedAt: string
}
export interface BotContextSessionSummary {
  automaticContext?: BotAutomaticContext
  host: ExecutableAgentHost
  roundCount: number
  hostCompacted: boolean
  invalidatedNeedsFresh: boolean
  invalidatedReason: string | null
  invalidatedAt: string | null
  waitingRoundInvalidated: boolean
  contextUsage: BotContextUsageSnapshot | null
  readSkillIds: string[]
}
export interface BotHandoffSections {
  goalAndStage: string
  confirmedDecisions: string
  filesAndState: string
  excludedAttempts: string
  pendingConstraints: string
  nextSteps: string
}
export type HandoffReview = {
  kind: 'verified' | 'resolved' | 'excluded'
  note?: string
  remark?: string
  phoneRule?: 'mask' | 'omit'
}
export interface HandoffEvidence {
  number:number
  user:string
  decisions:string[]
  reply:string
  receipt:string
  assistant:string
}
export interface BotFileInventory {
  rows: Array<{ path: string; supplement?: boolean; digest?: string; line?: number; reason: string; status?: 'done' | 'todo' | 'gap' | 'waiting' }>
  truncated: boolean
}
export interface BotHandoffDraft {
  sourceDigest?: string
  confirmationId?: string
  targetAssistantId?: string
  sourceRoundCount?: number
  coverage?: {
    legacyConstraint?:boolean
    phoneRestriction?: 'mask' | 'omit'
    phoneChoice?: { maskedRound: number; plainRound: number; mask: string; omit: string }
    total:number; omitted:number; partial:number; inherited:boolean; requiresReview:boolean; matterId:string|null
    sources:Array<{ id:string; number:number; kind:'full'|'excerpt'|'omitted'; hasFiles:boolean; missingReceipt:boolean; supersededBy?:number; suggestedRevision?:number; conflict?:boolean }>
  }
  id: string
  revision: number
  targetKind: 'conversation' | 'mandate'
  sourceConversationId: string | null
  sourceMandateId: string | null
  sourceDeliveryId: string | null
  projectId: string | null
  sourceTitle: string
  status: 'handoffDrafting' | 'handoffReady' | 'handoffStaleRegular' | 'handoffStaleBlocked' | 'confirmed' | 'discarded' | 'failed'
  sections: BotHandoffSections
  renderedMarkdown: string
  hostUsed: string | null
  staleReason: string | null
  failureReason: string | null
  confirmedConversationId: string | null
  createdAt: string
  updatedAt: string
}
import type {
  AssistantGuiControlConfig,
  ConversationGuiControlConfig,
  GuiApprovalKind,
  GuiBrowserProfileMode,
  GuiEvidenceItem,
  GuiHandoffCategory,
} from './workbench-cua'
import type { AssistantDelegationPolicy } from '../../../workbench-node/src/protocol/contracts/bot-delegation'
export type { AssistantGuiControlConfig, ConversationGuiControlConfig, GuiApprovalKind, GuiEvidenceItem, AssistantDelegationPolicy }

import type { RunField } from '@yss/protocol/contracts/bot-run-inheritance'
export interface BotConversation extends ConversationSummary {
  contextStart?: string
  inheritance?: {
    assistantVersion: number
    optionsRevision: number
    pending: RunField[]
    overrides: RunField[]
    used: boolean
    legacy: boolean
    needsSync: boolean
    defaults: {
      runtime: BotRuntime
      permission: BotPermission
      project: string | null
      sandboxMode: 'required' | 'off'
      guiControl: ConversationGuiControlConfig
    }
  }
  matterDrafts?: Record<string, BotDraft>
  draft: BotDraft; runtime: BotRuntime | null; checkout: BotCheckout | null
  permission?: BotPermission | null
  channelPermissionSource?: 'channel' | 'assistant' | 'topic' | 'mobile'
  sandboxMode?: 'off' | 'required'
  guiControl?: ConversationGuiControlConfig
  delegationIsolated?: boolean
  delegationId?: string | null
  unavailableProject?: { id: string; name: string; reason: string } | null
  grant: { id: string; assistantId: string } | null
  handoffSource?: BotHandoffSource | null
  handoffSummary?: string | null
  handoffSections?: BotHandoffSections | null
  handoffRemarkLength?: number | null
  handoffPhoneRule?: 'mask' | 'omit' | null
  branchSource?: BotBranchSource | null
  branchHistory?: BotBranchTurn[]
  suggestedPrompts?: string[]
  suggestedCases?: SetupScenarioExample[]
}
export interface BotEffectiveSettings {
  skillEvidence?: {
    references: string[]
    sources: { id: string; name: string; version: string }[]
  }
  guiControl?: { level: BotGuiControlLevel; notice?: string }
  profileInstruction: string; assistantInstruction: string; channelInstruction: string | null
  memoryCount?: number; skills?: string[]; scope?: BotDirectoryScope
  channelPurpose?: string; memberDuty?: string
}
export interface BotProjectBinding { enabled: boolean; projectId: string | null }
export const botPermissionDescriptions: Record<BotPermission, string> = {
  readOnly: '读取允许的项目文件。',
  requestEdit: '首次写入前询问，批准后按本轮确认范围修改。',
  fullAccess: '直接读写工作区内允许的项目文件。',
}
export type BotFolderMode = 'default' | 'related' | 'project' | 'selected' | 'blocked'
export interface BotSibling { id: string; name: string }
export interface BotFolderWorkspace extends BotHomeWorkspace {
  canManage: boolean
  candidates: Array<BotSibling & { root: string; linked: boolean; reason?: string; permission: BotPermission; scope: BotFolderMode }>
}
export interface BotDirectoryScope {
  mode: BotFolderMode; directories: Record<string, unknown>; unavailable: string[]; reason: string | null
}
export type BotMemoryScope = 'assistant' | 'project'
export type BotMemoryCategory = 'preference' | 'rule' | 'decision' | 'correction' | 'fact'
export interface BotMemorySource {
  title?: string
  kind: string; id: string; conversationId?: string; roundId?: string; excerpt?: string
}
export interface BotMemory {
  projectOnly?: boolean
  title?: string
  validFrom?: string
  validUntil?: string
  lastVerifiedAt?: string
  scope?: BotMemoryScope
  projectId?: string | null
  reviewStatus?: 'pending' | 'confirmed' | 'recheck'
  lifecycleStatus?: 'active' | 'archived' | 'superseded' | 'forgotten'
  category?: BotMemoryCategory
  sourceRefs?: BotMemorySource[]
  revision?: number
  supersedes?: string
  supersededBy?: string
  intent?: 'replace' | 'forget'
  legacy?: boolean
  id: string; text: string; topic?: string; pinned?: boolean; locked?: boolean; archived?: boolean
  aliases?: string[]; pathPrefixes?: string[]
  state: 'candidate' | 'saved' | 'ignored'; conversationId: string | null; roundId: string | null; updatedAt: string
}
export interface BotSkillChoice { fingerprint: string; enabled: boolean; name?: string }
export interface SkillEdit {
  name: string
  enabled: boolean
  id?: string
  fingerprint?: string
  importName?: string
}
export interface BotSkill extends BotSkillChoice {
  assigned?: boolean
  selectable?: boolean
  status?: 'ready' | 'missing' | 'unassigned' | 'conflict' | 'changed' | 'migration' | 'restricted'
  limitation?: string
  bindingIds?: string[]
  referenceDigests?: Record<string,string>
  assetDigests?: Record<string,string>
  supportFiles?: Record<string, string | null>
  id: string; name: string; description: string; source: string; available: boolean; reason: string | null
  projectId?: string | null
  manualOnly?: boolean
  suppressedByWorkbench?: boolean
}
export function skillSourceStatus(row: BotSkill) {
  if (!row.assigned) return '已停用'
  if (row.status && row.status !== 'ready')
    return {
      changed: '版本变化',
      conflict: '来源冲突',
      migration: '待迁移',
      missing: '来源缺失',
      unassigned: '待指定',
      restricted: '受限',
    }[row.status]
  return row.projectId ? '工程版本' : row.id.startsWith('bundle:') ? 'CLI 内置' : '导入副本'
}
export interface BotOptions {
  revision: number; memoryEnabled: boolean; memoryCandidatesEnabled?: boolean; recentWorkEnabled?: boolean; memories: BotMemory[]; permission: BotPermission; defaultSandbox?: boolean; includeGlobalSkills?: boolean; includeBundleSkills?: boolean
  projectBinding?: BotProjectBinding
  guiControl?: AssistantGuiControlConfig
  delegation?: AssistantDelegationPolicy
  skills: Record<string, BotSkillChoice>
  folders: Record<string, { mode: BotFolderMode; directories: Record<string, unknown>; review: boolean; siblings?: BotSibling[] }>
}
export interface BotMemoryBudget {
  residentLines: number; residentBytes: number; maxLines: number; maxBytes: number; warning: boolean; exceeded: boolean
}
export interface BotMemoryJournalItem {
  id: string; revision: number; action: string; summary: string; createdAt: string; undoneEntryId?: string | null
}
export function botRoleSkillText(status?: RoleSkillStatus | null) {
  if (!status) return ''
  const label = {
    ready: '本职技能已启用',
    missing: '缺少本职技能，请核对当前工程或其他允许的技能来源',
    disabled: '本职技能已手动关闭',
    review: '本职技能需核对，请确认来源和当前版本后采用',
  }[status.state]
  return label + ' · ' + status.name
}

export interface BotConfiguration {
  workspace?: BotFolderWorkspace
  options: BotOptions; scope: BotDirectoryScope; directories: string[]; skills: BotSkill[]
  composerSkills?: BotSkill[]
  skillOwner?: string
  skillMigration?: {previous:number;assigned:number;pending:string[]}
  skillMode?: 'inherit' | 'independent'
  skillRevision?: number
  skillCandidates?: BotSkill[]
  initialBundleSkills?: BotSkill[]
  independentSkills?: BotSkill[]
  inheritedSkills?: BotSkill[]
  templateSkills?: string[]
  importPreview?: BotSkill
  roleSkill?: RoleSkillStatus | null
  memoryBudget?: BotMemoryBudget; memoryJournal?: BotMemoryJournalItem[]
  activeMemoryCount?: number; maxMemoryEntries?: number; suppressionCount?: number
}
export type BotOptionsChange =
  | { action: 'memoryCandidatesEnabled'; enabled: boolean }
  | { action: 'memoryEnabled'; enabled: boolean }
  | { action: 'recentWorkEnabled'; enabled: boolean }
  | { action: 'saveMemory' | 'confirmMemory'; scope: BotMemoryScope; projectId: string | null; category: BotMemoryCategory; supersedes?: string
      id: string; title?: string; text: string; topic?: string; pinned?: boolean; aliases?: string[]; pathPrefixes?: string[]; sensitiveRetraction?: boolean }
  | { action: 'lockMemory'; id: string; locked: boolean }
  | { action: 'clearMemorySuppressions' }
  | { action: 'restoreMemory'; id: string }
  | { action: 'archiveMemory'; id: string }
  | { action: 'undoMemory' }
  | { action: 'forgetMemory'; id: string }
  | { action: 'permission'; permission: BotPermission }
  | { action: 'sandbox'; enabled: boolean }
  | ({ action: 'projectBinding'; initialBundleSkills?: string[] } & BotProjectBinding)
  | { action: 'folders'; projectId: string; mode: BotFolderMode; directories: string[]; siblingIds?: string[] }
  | { action: 'skillComposition'; projectId: string | null; channelId?: string; mode: 'inherit' | 'independent'; edits: SkillEdit[] }
  | { action: 'guiControl'; guiControl: AssistantGuiControlConfig }
  | { action: 'delegation'; delegation: AssistantDelegationPolicy }
interface BotDecision {
  answer?: 'allow' | 'deny'
  resolvedBy?: string
  resolvedAt?: string
}

export interface BotGuiApproval extends BotDecision {
  id: string
  kind: GuiApprovalKind
  toolName: string
  reason: string
  summary: string
  assistantId?: string
  assistantName?: string
  targetAppName?: string
  targetAppId?: string
  targetWindowTitle?: string
  targetWindowId?: string
  targetUrl?: string
  files?: Array<{ path: string; fileName: string; bytes: number }>
  handoffCategory?: GuiHandoffCategory
  browserMode?: GuiBrowserProfileMode
  profileName?: string
  persistenceLabel?: string
  sanitizedUrl?: string
  userActionHint?: string
  thumbnailMediaFile?: string
  expiresAt?: string
  recheckNotice?: string
  recheckNoticeRedacted?: string
  recordingSealedNote?: string
  executionCarrier?: 'embedded_persistent' | 'embedded_ephemeral' | 'external_isolated' | 'attached_chrome'
  triggerSource?: 'model_request' | 'user_pause'
  status: 'pending' | 'checking' | 'approved' | 'denied' | 'invalidated' | 'timed_out'
  message?: string
}
export interface BotWriteApproval extends BotDecision {
  scoped?: boolean
  commitMessage?: string
  pushTarget?: string
  mixed?: string[]
  skillRevision?: number
  diff?: string
  id: string; project: string; checkoutPath: string; branch: string | null; head: string
  path: string; action: 'write' | 'edit' | 'commit'; directories: string[]
  status: 'pending' | 'checking' | 'approved' | 'denied' | 'invalidated'
  message?: string
}
interface TopicGitSummary {
  total?: number
  excluded?: number
  covered?: string[]
  skipped?: { path: string; reason: string }[]
}
export interface BotRound extends JobRecord {
  turnInput?: 'starting' | 'ready' | 'unsupported' | 'blocked'
  turnInputReason?: string
  supplements?: Array<{
    requestId: string
    text: string
    createdAt: string
    status: 'unknown' | 'accepted' | 'consumed' | 'unused' | 'rejected'
  }>
  replyExcerpt?: string
  bot: { contextMode?: ContextMode; memoryCandidatesEnabled?: boolean; fileOutcome?: import('@yss/protocol/contracts/bot-turn-outcome.js').BotFileOutcome
    turnPolicy?: import('@yss/protocol/contracts/bot-turn-outcome.js').BotTurnPolicy
    fromQueuedNote?: boolean; directRetryOf?: string; contextStart?: string; continuation?: ChannelOrigin; intakeId?: string; retryOf?: string; routingScope?: string; topicAudience?: { visibility: 'direct' | 'channel' }; routeReason?: string
    approvedOpinions?: { root: string; roundIds: string[] }
    consultation?: import('@yss/protocol/contracts/bot-professional-routing.js').Consultation
    conversationId: string; matterId?: string; recipientIds?: string[]; assistantId: string; assistantName: string; assistantProfile: BotProfile
    prompt: string; draftVersion: number; draftMatterId?: string; grantId: string | null; runtime: BotRuntime; checkout: BotCheckout | null; edit: boolean; homeWorkspace?: boolean
    operations?: { facts: string[]; commit: boolean; push?: boolean }
    accessReason?: string
    gitSummary?: TopicGitSummary
    gitPushReceipt?: TopicGitSummary & { remote: string; branch: string; sha: string; files: string[] }
    gitPushPending?: { sha: string }
    gitPushFailure?: string
    gitReceipt?: TopicGitSummary & { project: string; branch: string; sha: string; message: string; files: string[]; remaining: number | null }
    gitPending?: { sha: string }
    gitFailure?: string
    browserProgress?: import('@yss/protocol/contracts/gui-control.js').BrowserProgress
    verificationSource?: string
    verificationId?: string
    liveAccessMode?: BotPermission; accessMode?: BotPermission; writeApproval?: BotWriteApproval; guiApproval?: BotGuiApproval
    effectiveSettings?: BotEffectiveSettings; reference?: BotReference; expectedDelivery?: string[]
    composerReferences?: (BotComposerReference & { source?: string })[]
    images?: UserImageAttachment[]
    delegation?: Record<string, unknown>
    matterContinuation?: { manual: boolean; requestId: string; expertId?: string }
    delegationWakeup?: { batchId: string; summaryLabel: string } }
}
export interface ChannelRuntime {
  host: ExecutableAgentHost
  requiresExplicitModel: boolean
  coordinate: boolean
  delegate: boolean
  receiveDelegation: boolean
  receiveSummary: boolean
  reportMatter: boolean
  managedWorkspaceWrite: boolean
}

export interface SidebarReply {
  conversationId: string; jobId: string; eventId: number; at: string; preview: string
}

export interface BotCatalog {
  replies?: SidebarReply[]
  channelRuntimes?: ChannelRuntime[]
  capabilities?: { dshQueue?: boolean; deleteArchivedConversation?: boolean; deleteArchivedChannel?: boolean; forceDeleteArchivedChannel?: boolean; deleteArchivedObjects?: boolean; deleteAssistants?: boolean }
  catalog: { version: number; assistants: Assistant[]; channels: Channel[]; folders: BotFolder[] }
  conversations: ConversationSummary[]
  projects: BotProject[]
}
export type BotCanvasSnapshotStatus = 'ready' | 'incomplete' | 'invalid'
export interface BotCanvasSnapshot {
  id: string
  conversationId: string
  roundId: string
  roundIndex: number
  indexInRound: number
  logicalId: string
  explicitLogicalId: boolean
  title: string
  summary: string
  version: number | null
  status: BotCanvasSnapshotStatus
  reason: string | null
  assistantId: string
  assistantName: string
  createdAt: string
  html: string | null
  report?: string | null
  previewSnippet: string | null
  byteSize: number
  blockedExternalCount: number
  blockedExternalReasons: string[]
  inheritedFromBranch: boolean
  sourceConversationId: string | null
  /** Frontend-only flag for a closed canvas rendered live before round finalization. */
  liveInFlight?: boolean
}
export interface BotConversationView {
  draftCacheScope?: string
  historyRevision?: string
  retainedTraces?: { id: string; at: string; cleared: boolean }[]
  channelAnswers?: import('@yss/protocol/contracts/bot-channel-info').ChannelAnswer[]
  intakeVersion?: number
  continuationHistory?: ChannelHistory[]
  continuationHeads?: Record<string, string>
  continued?: { intakeId?: string; draftId?: string; roundId?: string; created?: boolean }
  intakes?: ChannelIntake[]
  unreviewedRoundIds?: string[]
  conversation: BotConversation
  rounds: BotRound[]
  canvases?: BotCanvasSnapshot[]
  contextSession?: BotContextSessionSummary | null
  handoffDraft?: BotHandoffDraft | null
  setupProposals?: BotSetupProposal[]
  setupReceipts?: BotSetupReceipt[]
  structuredInputs?: BotStructuredInputCard[]
  firstRunShapingState?: 'eligible' | 'shaping' | 'completed'
}

export function assistantLabel(assistant: Assistant, peers: readonly Assistant[]) {
  const { name, title } = assistant.settings
  const repeated = peers.some(item => item.id !== assistant.id && item.settings.name === name && item.settings.title === title)
  return [name, title === name ? '' : title, repeated ? assistant.id.slice(0, 7) : ''].filter(Boolean).join(' · ')
}
export interface BotQuestion {
  id: string
  eventId: number
  prompt: string
  reason: string
  options: { label: string }[]
  state: 'open' | 'answered' | 'closed'
  closeReason?: 'interrupted' | 'stopped' | 'unanswered'
  answer: string | null
}
export interface BotPlanStep { title: string; status: 'pending' | 'inProgress' | 'completed' }
export interface BotTraceStep {
  id: string
  kind: 'model' | 'reasoning' | 'tool' | 'wait'
  title: string
  start: number
  end: number | null
  outcome: 'completed' | 'failed' | 'denied' | 'stopped' | 'unknown' | null
  error: string | null
  errorDetail?: string | null
  errorCode?: string | null
  exitCode?: number | null
  masked?: boolean
  truncated?: boolean
  questionId: string | null
  source?: 'workbench' | 'builtin' | 'extension' | null
  operation?: string | null
  target?: string | null
  detail?: string | null
  toolCallId?: string | null
  waitType?: 'question' | 'structuredInput' | 'writeApproval' | 'guiForeground' | 'guiUpload' | 'guiHandoff' | null
  waitResolution?: 'pending' | 'answered' | 'approved' | 'denied' | 'invalidated' | 'stopped' | 'closed' | 'timedOut' | null
  charCount?: number | null
}
export interface BotTraceUsageSnapshot {
  reportedAt: number
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  tokens?: number
  costUsd?: number
}
export interface BotTraceContextUsageSnapshot {
  used: number | null
  size: number | null
  ratio: number | null
  warningLevel?: string
  reportedAt: number
}
export interface BotTraceRuntime {
  host: string | null
  hostLabel: string
  version: string | null
  thinkingLevel: string | null
  accessMode: string | null
  sandboxMode: string | null
  capabilities: {
    tokenUsage: boolean
    cacheUsage: boolean
    costUsage: boolean
    perCallModelSteps: boolean
  }
}
export interface BotTraceHomeCommand {
  commandId: string
  project: string
  checkout: string
  branch: string | null
  head: string
  argv: string[]
  at?: number
  status: 'running' | 'completed' | 'failed' | 'unknown'
  code?: number | null
  reason?: string
  output?: string
  restricted?: boolean
  masked?: boolean
  truncated?: boolean
}
export interface BotTraceReadOnlyToolCall {
  at?: number
  tool: string
  query?: string
  target?: string
  scope: string
  hitCount: number
  denied: boolean
  reason?: string
  stepId?: string
  restricted?: boolean
  masked?: boolean
}
export interface BotTrace {
  timing?: { activeMs: number | null; waitedMs?: number | null; running: boolean; finishedAt: string | null }
  nativeExplorations?: Array<{
    origin?: 'managed'; index?: number; reads?: number
    id: string; parentId: string; parentChildId?: string; depth?: number; at: number; model: string | null; tokens: number | null
    state: 'running' | 'usage' | 'completed' | 'failed' | 'stopped' | 'denied' | 'unverified' | 'extension'
    reason?: 'timeout' | 'revoked' | 'canceled' | 'parent_closed' | 'unauthorized'
  }>
  job: BotRound
  terminal: boolean
  duration: number
  partial: boolean
  steps: BotTraceStep[]
  plan: BotPlanStep[]
  questions: BotQuestion[]
  model: PiModel | null
  runtime?: BotTraceRuntime | null
  viewerAccess?: { restricted: boolean; reason: string | null } | null
  usage: BotTraceUsageSnapshot | null
  usageTimeline?: BotTraceUsageSnapshot[]
  contextStatus?: BotContextStatusSnapshot | null
  contextUsage?: BotTraceContextUsageSnapshot | null
  contextUsageTimeline?: BotTraceContextUsageSnapshot[]
  contextInjection?: {
    contextMode?: ContextMode
    ignoredMemoryIds?: string[]
    sessionResumed: boolean
    coldRebuildReason: string | null
    deltaSummary: string[]
    residentMemoryCount: number
    dynamicMemoryCount: number
    historyReferenceBytes?: number
    historyReduced?: boolean
    automaticContext?: BotAutomaticContext
    memoryUsage?: {
      items: Array<{ id: string; revision: number; source: string; topic: string; reason: string; bytes: number }>
      bytes: number; omitted: number; limitBytes: number; omittedReasons?: string[]
    }
    residentFactCount: number
    dynamicFactCount: number
    repoFactCount: number
    recentWorkCount: number
    skillIndexCount: number
    topicHitReasons: string[]
    hasHandoffSummary?: boolean
    recovery?: { host:string; restricted:boolean; source:'parent'|'current'|'branch'|'topic'|null; through?:number; rounds:number[]
      earlier:number; omitted:number; historyGap:boolean; unknownReceipt:boolean }
    compactionStates?: string[]
    excerpts?: Array<{tool:string; kind:'file'|'changed'|'excerpt'|'inventory'; inventory?: BotFileInventory; project?: string; path?:string; digest?:string; previousDigest?:string; start:number; end:number; total:number}>
  } | null
  hostCompacted?: boolean
  homeCommands?: BotTraceHomeCommand[]
  readOnlyToolCalls?: BotTraceReadOnlyToolCall[]
  guiEvidence?: GuiEvidenceItem[]
}
export interface BotEvidence {
  visibleOnly?: boolean; visiblePaths?: string[]; sourceTime?: string; sourcePrompt?: string
  observations?: { head?: string; clauses?: string[]; scenario: string; steps: string; environment: string; actual: string; version?: string
    kind: 'test' | 'prototype' | 'inspection'; outcome: 'passed' | 'failed' | 'unverified'; limits?: string }[]
  captured: boolean; changeCount?: number | null; uncertainPaths?: string[]
  reads: string[]; writes: string[]; writeFailures: { path?: string; reason: string }[]
  files: { path: string; before: string | null; after: string | null; beforeDigest: string | null
    afterDigest: string | null; confirmed: boolean; truncated: boolean
    repo?: string; area?: string; relative?: string; unavailable?: string; mixed?: boolean
    restored?: boolean; later?: boolean; changeKind?: 'added' | 'modified' | 'deleted' | 'renamed'; from?: string }[]
  delivery?: BotDeliveryItem[]
}
export interface BotWorkspaceChoice {
  root: string; projectId?: string; disposition: string; active: boolean; restored: boolean; viaHomeRoot?: boolean; scope: BotFolderMode
  source: 'project' | 'home' | 'manual'; permission: BotPermission; pending: boolean; denied?: string; directories: string[]
}
export interface BotHomeWorkspace {
  homeUnavailable?: boolean
  scopeRef?: string
  scopeVersion: string
  specQueries: boolean
  lastCheckout: string | null
  lastProject: string | null
  homeCount: number
  terminal: boolean
  permission: BotPermission
  homes: Array<{ id: string; name: string; localOnly: boolean; members: Array<{
    key: string; repositoryName?: string; description: string; readOnly: boolean; reason?: string
    choices: BotWorkspaceChoice[]
  }> }>
}
export interface BotSend {
  turnPolicy?: import('@yss/protocol/contracts/bot-turn-outcome.js').BotTurnPolicy
  retryRoundId?: string
  approvedOpinions?: { root: string; roundIds: string[]; hostTag: string }
  approveChannelWrites?: string[]
  deliveryTags?: Record<string, string>
  recipientIds?: string[]
  expectedHostId?: string
  channelProject?: string
  expectedChannelProject?: string
  expectedRuntime?: BotRuntime
  expectedDefaultId?: string
  requestId: string; prompt: string; assistantId: string; version: number; draftVersion: number; grantId: string | null
  composerReferences?: BotComposerReference[]
  images?: UserImageAttachment[]
  homeId?: string
  specChange?: { specId: string; sourceDigest: string }
  scopeVersion?: string
  scopeRef?: string
}

export function botSendScope(workspace?: BotHomeWorkspace | null, home?: string) {
  return {
    ...(workspace?.homeCount && home ? { homeId: home } : {}),
    ...(workspace?.scopeVersion ? { scopeVersion: workspace.scopeVersion, scopeRef: workspace.scopeRef } : {}),
  }
}

type BotReceipt = { state: 'accepted'; job: BotRound } | { state: 'pending' | 'notAccepted'; canWithdraw?: boolean; unreserved?: boolean }

const resource = (id: string) => '/api/bots/' + encodeURIComponent(id)
const round = (id: string, job: string) => resource(id) + '/rounds/' + encodeURIComponent(job)
export const getBotCatalog = (signal?: AbortSignal, replies = false) => apiRequest<BotCatalog>(replies ? '/api/bots?replies=1' : '/api/bots', { signal })
export const getBotConversation = (id: string, signal?: AbortSignal) => apiRequest<BotConversationView>(resource(id), { signal })
export const getBotHomeWorkspace = (id: string, home?: string, signal?: AbortSignal) =>
  apiRequest<BotHomeWorkspace | null>(resource(id) + '/home-workspace' + (home ? '?' + new URLSearchParams({ home }) : ''), { signal })
export const previewAssistantDeletion = (ids: string[]) =>
  apiRequest<ArchivePreview>('/api/bots', { body: { action: 'previewAssistantDeletion', ids } })
export const deleteAssistants = (version: number, ids: string[]) =>
  apiRequest<ArchiveResult>('/api/bots', { body: { action: 'deleteAssistants', version, ids } })
export const previewArchivedCleanup = () =>
  apiRequest<ArchivePreview>('/api/bots', { body: { action: 'previewArchivedCleanup' } })
export const deleteArchivedObjects = (version: number, targets: ArchiveTarget[]) =>
  apiRequest<ArchiveResult>('/api/bots', { body: { action: 'deleteArchivedObjects', version, targets } })
export const botCatalogCommand = (body: object) =>
  apiRequest<{
    selectedId: string | null
    deletedConversationIds?: string[]
    avatarChange?: { id: string; avatar: BotAvatarChoice; idleFace?: Face | null; catalogVersion: number }
  }>('/api/bots', { body })
export const botConversationCommand = (body: object) => apiRequest<BotConversationView>('/api/bots', { body })
const configurationPath = (id: string) => '/api/bots/assistants/' + encodeURIComponent(id) + '/configuration'
export const getBotConfiguration = (id: string, projectId?: string, path?: string, signal?: AbortSignal, channel = false, composer = false, channelId?: string, importName?: string) => {
  const query = new URLSearchParams()
  if (projectId) query.set('projectId', projectId)
  if (path !== undefined) query.set('path', path)
  if (path === '' && projectId && !channel && !composer) query.set('workspace', '1')
  if (channel) query.set('channel', '1')
  if (composer) query.set('composer', '1')
  if (channelId) query.set('channelId', channelId)
  if (importName) query.set('importName', importName)
  return apiRequest<BotConfiguration>(configurationPath(id) + (query.size ? '?' + query : ''), { signal })
}
const folderRevision = shallowRef(0)
export const botFolderRevision = readonly(folderRevision)
export async function updateBotOptions(id: string, revision: number, change: BotOptionsChange) {
  const result = await apiRequest<BotOptions>(configurationPath(id), { body: { revision, ...change } })
  if (change.action === 'folders') folderRevision.value++
  return result
}
export type BotCreation = { version: number, projectConfirmations?: ProjectConfirmation[] } & (
  | { action: 'saveAssistant'; settings: AssistantSettings; sourceId?: string; sourceRevision?: number; skillPreviewDigest?: string }
  | { action: 'saveChannel'; settings: ChannelSettings }
)
export type BotCreationReceipt = { state: 'saved'; selectedId: string } | { state: 'notSaved' | 'deleted' }
export const createBotObject = (id: string, body: BotCreation) =>
  apiRequest<{ selectedId: string }>('/api/bots/creations/' + encodeURIComponent(id), { body, trackIntent: false, retryUncertain: false })
export const verifyBotCreation = (id: string) =>
  apiRequest<BotCreationReceipt>('/api/bots/creations/' + encodeURIComponent(id) + '/receipt', { body: {} })
export const dismissBotAttention = (id: string) =>
  apiRequest('/api/bots/attention/' + encodeURIComponent(id), { body: {} })
export interface BotArchiveImpact { channels: [string, string][]; defaultFor: [string, string][]; conversations: string[] }
export const getBotArchiveImpact = (id: string) =>
  apiRequest<BotArchiveImpact>('/api/bots/objects/' + encodeURIComponent(id) + '/archive')
export const getBotCheckout = (id: string, signal?: AbortSignal) =>
  apiRequest<BotCheckout>('/api/bots/checkout?' + new URLSearchParams({ projectId: id }), { signal })
export interface ChannelSuggestion {
  id: string
  kind: 'direct' | 'coordinate' | 'resume' | 'clarify'
  member?: string
  automatic?: boolean
  scope?: string
}
export const selectChannelMember = (id: string, version: number, service: string, signal: AbortSignal, consent?: { intakeId: string; once: boolean; receivers: Record<string, string> }) =>
  apiRequest<ChannelSuggestion>(resource(id) + '/channel-selection', { body: { version, service, ...consent }, signal, trackIntent: false, retryUncertain: false })
export const resumeWaitingChannelAnswer = (id: string, root: string, member: string) =>
  apiRequest<BotRound>(resource(id) + '/consultation-resume', { body: { root, member }, trackIntent: false, retryUncertain: false })
export const retryChannelAnswer = (id: string, root: string, member: string, previous: string, images: string[]) =>
  apiRequest<BotRound>(resource(id) + '/consultation-retry', { body: { root, member, previous, images }, trackIntent: false, retryUncertain: false })
export const askChannelInfo = (id: string, body: import('@yss/protocol/contracts/bot-channel-info').ChannelQuestion) =>
  apiRequest<{ id: string }>(resource(id) + '/channel-info', { body })
export const sendBotTurn = (id: string, body: BotSend) =>
  apiRequest<BotRound>(resource(id) + '/rounds', { body, trackIntent: false, retryUncertain: false })
export const checkBotReceipt = (id: string, requestId: string, { withdraw, ...options }: { signal?: AbortSignal; priority?: RequestPriority; withdraw?: boolean } = {}) =>
  apiRequest<BotReceipt>(resource(id) + '/receipt/' + encodeURIComponent(requestId), {
    body: withdraw ? { withdraw: true } : {}, ...options,
  })
export const retryBrowserVerification = (conversation: string, id: string, item: string, requestId: string) =>
  apiRequest<BotRound>(round(conversation, id) + '/verifications/' + encodeURIComponent(item) + '/retry', {
    body: { requestId }, trackIntent: false, retryUncertain: false,
  })
export const getBotTrace = (id: string, job: string, signal?: AbortSignal) => apiRequest<BotTrace>(round(id, job) + '/trace', { signal })
export const getBotMessages = (id: string, job: string, before?: number, signal?: AbortSignal) =>
  apiRequest<Pick<ConversationPage, 'items' | 'hasOlder' | 'cursor' | 'terminal' | 'process'>>(
    round(id, job) + '/messages' + (before === undefined ? '' : '?before=' + before), { signal },
  )
export const getBotEvidence = (id: string, job: string, signal?: AbortSignal, review = false) =>
  apiRequest<BotEvidence>(round(id, job) + '/evidence' + (review ? '?view=changes' : ''), { signal })


export type BotOverviewSection = 'attention' | 'running' | 'recent'
export type BotOverviewKind = 'conversation' | 'channel' | 'engineering'
export type BotOverviewTone = 'attention' | 'running' | 'success' | 'neutral'

export interface BotOverviewTriageSummary {
  mergeRequest: string
  itemCount: number
  latestTitle: string
  checkedAt: string
  stale: boolean
}

export interface BotOverviewTriageOnlyItem {
  deliveryId: string
  specId: string
  title: string
  botId: string | null
  botName: string
  projectId: string | null
  projectName: string | null
  triage: BotOverviewTriageSummary
}

export type BotOverviewTarget =
  | {
    kind: 'conversation'
    conversationId: string
    matterRound?: boolean
    roundId: string | null
    jobId: string | null
    requestId: string | null
    state: string
    questionId?: string
  }
  | {
    kind: 'engineering'
    deliveryId: string
    specId: string
    frozenId: string | null
    mandateId: string | null
    queueItemId: string | null
    requestId: string | null
    source?: { kind: 'review' | 'draft' | 'coordinator' | 'watcher'; id: string }
    record?: 'cancel' | 'mandate' | 'rounds'
    view: 'task' | 'queue' | 'spec' | 'triage' | 'team'
    teamSpecId?: string
  }

export interface BotOverviewInlineProposal {
  kind: 'solo_readonly_question' | 'l1_draft' | 'candidate_memory' | 'candidate_project_fact'
  targetId: string
  revision: number
  questionId?: string
  prompt?: string
  questionCardType?: string
  assistantId?: string
  projectId?: string
  deliveryId?: string | null
  draftAction?: 'update_existing' | 'new_delivery' | 'fix_in_spec'
  adoptedSpecClauses?: string[]
  untrustedExternalExcerpts?: string[]
  suggestedAllowedPaths?: string[]
  recommendedBudget?: { maxRounds: number; maxActiveDurationMinutes: number }
  teamContext?: { bindingId?: string | null; roundId?: string | null; stepId?: string | null; online?: boolean } | null
  availableVerifiers?: Array<{ id: string; name: string; command: string }>
}

export interface BotOverviewItem {
  /** Active bell instances only. An empty array leaves the overview task intact. */
  reminderIds?: string[]
  id: string
  section: BotOverviewSection
  kind: BotOverviewKind
  stateCode: string
  stateLabel: string
  tone: BotOverviewTone
  title: string
  description: string
  context: string | null
  botId: string | null
  botName: string
  botProfile: string | null
  ownerId: string | null
  ownerName: string | null
  projectId: string | null
  projectName: string | null
  host: string
  updatedAt: string
  sortTime: string
  actionLabel: string
  target: BotOverviewTarget
  triage: BotOverviewTriageSummary | null
  localOnly?: boolean
  teamSync?: { status: 'online' | 'cached'; readAt: string }
  inlineProposal?: BotOverviewInlineProposal | null
  unconsumedQueuedCount?: number
  disagreementBadge?: string | null
  archivedAt?: string
}

export interface BotOverviewSnapshot {
  collaborations?: import('@yss/protocol/contracts/bot-delegation').BoardCollaboration[]
  collaborationsUnavailable?: boolean
  dismissedLocalReminderIds?: string[]
  generatedAt: string
  revision: number
  attentionCount: number
  items: BotOverviewItem[]
  archivedRecent?: BotOverviewItem[]
  triageOnly: BotOverviewTriageOnlyItem[]
  restartPausedWatchers?: {
    count: number
    items: Array<{
      id: string
      kind: string
      title: string
      projectId: string | null
      conversationId: string | null
      expiresAt: string
    }>
  }
  pendingProposals?: {
    memories: Array<{
      assistantId: string
      assistantName: string
      memoryId: string
      memoryRevision?: number
      scope?: BotMemoryScope
      projectId?: string | null
      category?: BotMemoryCategory
      intent?: BotMemory['intent']
      reviewStatus?: BotMemory['reviewStatus']
      legacy?: boolean
      sourceRefs?: BotMemorySource[]
      text: string
      topic: string
      revision: number
      updatedAt: string
    }>
    projectFacts: Array<{
      experience?: boolean
      replacementReason?: string
      projectId: string
      projectName: string
      factId: string
      text: string
      topic: string
      revision: number
      updatedAt: string
    }>
  }
  bots: Array<{ id: string; name: string; title: string; profile: string; avatar?: BotAvatarChoice }>
  projects: Array<{ id: string; name: string }>
}

export const getBotOverview = (signal?: AbortSignal) => apiRequest<BotOverviewSnapshot>('/api/bots/overview?collaborations=1', { signal })

export const dismissBotReminders = (reminderIds: string[]) =>
  apiRequest<{ ok: true }>('/api/bots/reminders/dismiss', { body: { reminderIds } })

export const updateOverviewCardState = (itemId: string, action: 'archive' | 'restore' | 'dismiss' | 'removeAttention') =>
  apiRequest<{ itemId: string; state: 'active' | 'archived' | 'dismissed' | 'attentionRemoved' }>('/api/bots/overview/cards', {
    body: { itemId, action },
  })

// === Wave 3 Closure & Iteration Enhancements (FR-01 ~ FR-07) ===

export interface L1DraftItem {
  id: string
  revision: number
  projectId: string
  specId: string
  deliveryId: string | null
  sourceKind: 'mr_triage' | 'team_return' | 'team_goal_drift'
  sourceId: string
  sourceRevision: string
  targetSpecDigest: string
  draftAction: 'fix_in_spec' | 'rebind_resume' | 'new_delivery'
  status: 'pendingReview' | 'converted' | 'dismissed' | 'stale'
  staleReason: string | null
  title: string
  goalSummary: string
  affectedAcceptanceIds: string[]
  adoptedSpecClauses: string[]
  untrustedExternalExcerpts: string[]
  suggestedAllowedPaths: string[]
  recommendedBudget: { maxRounds: number; maxActiveDurationMinutes: number }
  preAnalysis: { ranAt: string; mode: string; host: string | null; rootCauseSummary: string; suggestedFiles: string[] } | null
  convertedMandateId: string | null
  updatedAt: string
}

export interface CoordinatorChildItem {
  projectId: string
  dependsOn: string[]
  deliveryId: string | null
  activeMandateId?: string | null
  status: string
  frozenOid: string | null
  usedRounds: number
  budget: { maxRounds: number; maxActiveDurationMs: number }
  suspendedReason: string | null
  mixedModeNotice: string | null
  teamUpstreamStaleWarning: string | null
}

export interface CoordinatorMandateItem {
  id: string
  version: number
  specId: string
  specDigest: string
  status: string
  suspendedReason: string | null
  globalBudget: { maxTotalRounds: number; maxTotalActiveDurationMs: number }
  usedTotalRounds: number
  usedTotalActiveDurationMs: number
  children: CoordinatorChildItem[]
  updatedAt: string
}

export interface BaselineMetricsSnapshot {
  generatedAt: string
  windowDays: number | null
  projectId: string | null
  mandates: {
    total: number
    completed: number
    runningOrQueued: number
    suspended: number
    revoked: number
    circuitBroken: number
    failureReasons: Array<{ reason: string; count: number }>
    avgHumanInterventions: number | null
    interventionBasis: string
    sampleStatus: 'ready' | 'empty'
    emptyNotice: string | null
  }
  l1Drafts: { total: number; pendingReview: number; converted: number; dismissed: number; stale: number; adoptionRate: number | null }
  coordinatorMandates: { total: number; active: number; completed: number; suspended: number; revoked: number }
  cognitiveReviews: { total: number; advisorCount: number; committeeCount: number; convergedCount: number; splitVerdictCount: number; partialFailedCount: number; findingsTotal: number }
  l1ShadowGate: { readyForReview: boolean; reason: string }
}

export interface BotWatcherItem {
  id: string
  revision: number
  kind: 'mr_watcher' | 'conversation_heartbeat'
  status: 'active' | 'alerted' | 'paused' | 'expired' | 'closed'
  projectId: string | null
  deliveryId: string | null
  conversationId: string | null
  title: string
  prompt: string
  intervalMinutes: number
  maxChecks: number
  checksUsed: number
  expiresAt: string
  lastChangeSummary: string | null
  lastError: string | null
  pauseReason: 'manual' | 'restart_paused' | null
  updatedAt: string
}

export interface BotQueuedNoteItem {
  draft?: BotDraft
  continueOnce?: boolean
  transfer?: { request?: TurnGuide; job: string; requestId: string; mode: 'steer' | 'interrupt' }
  assistantId?: string
  originJobId?: string
  expectedRuntime?: BotRuntime
  manualRequestId?: string
  matterId?: string
  id: string
  revision: number
  targetKind: 'mandate' | 'conversation'
  targetId: string
  status: 'queued' | 'consumed' | 'readyToSend' | 'unconsumed_retained' | 'withdrawn'
  content: string
  currentPermission?: BotPermission
  taskAccess?: { permission: BotPermission; conversationId: string; revision: number }
  autoContinueReadOnly: boolean
  retainedReason: string | null
  updatedAt: string
}

export interface CognitiveReviewItem {
  id: string
  mode: 'advisor' | 'committee'
  targetKind: 'spec' | 'l1_draft' | 'frozen_candidate'
  targetId: string
  projectId: string | null
  status: 'blindReview' | 'debateR1' | 'debateR2' | 'converged' | 'splitVerdict' | 'partialFailed'
  degradedHomogeneous: boolean
  degradedWarning: string | null
  rounds: Array<{ roundNo: number; stage: string; outputs: Array<{ reviewerId: string; host: string; modelLabel: string; perspective: string; verdict: string; summary: string }> }>
  consensus: Array<{ severity: string; title: string; evidence: string; suggestion: string }>
  disagreements: Array<{ topic: string; sideA: { verdict: string; summary: string; evidence: string }; sideB: { verdict: string; summary: string; evidence: string } }>
  failureReason: string | null
  updatedAt: string
}

export interface WorkExperience {
  title:string; symptom:string; conditions:string; cause?:string; solution:string; result:string
  evidence?:string; exclusions?:string; proof?:'manual'|'acceptance'
}
export interface ProjectFactItem {
  experience?: WorkExperience
  supersedes?: string
  supersededBy?: string
  conflictCandidate?: string
  replacementReason?: string
  revision?: number
  sourceRefs?: BotMemorySource[]
  category?: 'decision' | 'fact'
  reviewStatus?: BotMemory['reviewStatus']
  id: string
  projectId: string
  topic: string
  text: string
  state: 'candidate' | 'saved' | 'ignored'
  pinned: boolean
  locked?: boolean
  aliases?: string[]
  pathPrefixes?: string[]
  archived: boolean
  updatedAt: string
}

export interface RepoFactFileResult {
  path: string
  status: 'missing' | 'loaded' | 'truncated_budget' | 'blocked_secret' | 'blocked_symlink' | 'blocked_size' | 'blocked_encoding' | 'blocked_unreadable'
  alert: string | null
  totalLines: number
  loadedLines: number
  remainingLines: number
  bytes: number
  loadedText: string
}

export interface RepoFactsBundle {
  rootPath: string
  files: RepoFactFileResult[]
  residentLines: number
  residentBytes: number
  maxLines: number
  maxBytes: number
  budgetExceeded: boolean
  hasBlockedSecret: boolean
  hasBlockedError: boolean
  alerts: string[]
  digest: string
  securityState: 'clean' | 'blocked_or_removed'
}

export interface ProjectFactsResponse {
  undoTargetId?: string | null
  undoBlockedReason?: string
  doc: { projectId: string; revision: number; facts: ProjectFactItem[]; updatedAt: string }
  budget: { residentLines: number; residentBytes: number; maxLines: number; maxBytes: number; warning: boolean; exceeded: boolean }
  journal: Array<{ id: string; revision: number; action: string; summary: string; createdAt: string }>
  suppressionCount?: number
  repoFacts?: RepoFactsBundle | null
}

export interface DesktopMemoryStatus {
  runtimeMissing?: boolean
  catalog: string
  projectId: string
  rss?: number
  updatedAt?: string
  phase: 'unsupported' | 'off' | 'restoring' | 'sleeping' | 'starting' | 'ready' | 'fallback' | 'clearing' | 'retry' | 'cleared'
  facts: number
  personal: number
  revision: string
}
export type MemoryAction = 'rebuild' | 'enable' | 'disable' | 'retry' | 'cleanup'
export const desktopMemory = (projectId: string, signal: AbortSignal,
  body?: { action: MemoryAction; revision: string }) =>
  apiRequest<DesktopMemoryStatus>(`/api/projects/${encodeURIComponent(projectId)}/claude-mem`, { signal, body })

export interface MemorySearchTrace {
  state: 'used' | 'discarded' | 'unavailable' | 'excluded' | 'off' | 'unsafe'
  original: number
  enhanced: number
  semantic: number
  related?: number
}

export type SearchGroup = 'primary' | 'related'
export interface BotSearchHit {
  evidenceStatus?: 'supported' | 'missing' | 'conflict' | 'insufficient'
  fragments?: string[]
  limitation?: string
  relevance?: SearchGroup
  matchReasons?: string[]
  experience?: WorkExperience
  evolution?: { revision:number; updatedAt:string; reason?:string; source?:string; prior?:boolean }[]
  evidence?: string
  memoryMatch?: 'exact' | 'semantic' | 'both' | 'related'
  original?: boolean
  sourceVersion?: string
  active?: boolean
  referenceable?: boolean
  id: string
  type: 'conversation_round' | 'episodic_log' | 'delivery_summary' | 'personal_memory' | 'project_fact'
  title: string
  snippet: string
  projectId: string | null
  assistantId: string | null
  channelId?: string | null
  conversationId: string | null
  deliveryId: string | null
  specId: string | null
  roundId: string | null
  updatedAt: string
}

export type BotHistoryKind = 'history' | 'decision' | 'project_fact' | 'delivery_summary'
export type BotHistoryHit = BotSearchHit & { fingerprint: string }
interface MemoryAnalysisResult {
  analysis?: { host: string, provider: string, model: string }
  failureCode?: string
}

export interface MemoryUpgrade {
  status: 'completed'
  pendingCount: number
  migratedCount: number
  migratedAt: string
  archivePath: string
  archiveDigest: string
  archiveSha256: string
}

export const getMemoryUpgrade = () =>
  apiRequest<MemoryUpgrade | { status: 'notRequired' }>('/api/bots/memory-upgrade')

export interface BotDistillRunItem extends MemoryAnalysisResult {
  excluded?: { otherModel: number, unknown: number, obsolete: number }
  coverage?: { total: number; partial: number; omitted: number; requiresReview: boolean
    sources: Array<{ number: number; id: string; kind: 'full' | 'excerpt' | 'omitted' }> }
  invalidSourceCount?: number
  id: string
  targetKind: 'conversation' | 'delivery' | 'mandate' | 'cognitive_review'
  targetId: string
  assistantId: string | null
  projectId: string | null
  status: 'distilling' | 'proposalPending' | 'filteredEmpty' | 'failed'
  generatedCount: number
  skippedDuplicateCount: number
  skippedLiveStateCount: number
  blockedSecretCount: number
  degradedPersonalOnly: boolean
  notice: string
  createdCandidateIds: string[]
  failureReason: string | null
  createdAt: string
  updatedAt: string
}

export interface BotTidyOperation {
  projectId?: string | null
  opId: string
  kind: 'merge' | 'demote' | 'retire'
  sourceIds: string[]
  beforeTexts: string[]
  mergedText?: string
  mergedTopic?: string
  mergedPinned?: boolean
  reason: string
}

export interface BotTidyPlanItem extends MemoryAnalysisResult {
  scopeCount?: number; chunkCount?: number; blockedSecretCount?: number
  id: string
  scope: 'personal' | 'project_fact'
  ownerId: string
  baseRevision: number
  status: 'analyzing' | 'planPending' | 'applied' | 'dismissed' | 'staleConflict' | 'noOp' | 'failed'
  unlockedActiveCount: number
  exemptLockedCount: number
  maxReductionAllowed: number
  highRatioNotice: string | null
  operations: BotTidyOperation[]
  appliedOpIds: string[]
  appliedJournalId: string | null
  failureReason: string | null
  createdAt: string
  updatedAt: string
}

export const listL1Drafts = (includeStale = true, signal?: AbortSignal) =>
  apiRequest<{ items: L1DraftItem[] }>(`/api/l1-drafts?includeStale=${includeStale ? '1' : '0'}`, { signal })
export const listCoordinatorMandates = (signal?: AbortSignal) =>
  apiRequest<{ items: CoordinatorMandateItem[] }>('/api/coordinator-mandates?includeSuperseded=1', { signal })
export const confirmChildRevoked = (id: string, project: string) =>
  apiRequest<CoordinatorMandateItem>('/api/coordinator-mandates/' + encodeURIComponent(id) +
    '/children/' + encodeURIComponent(project) + '/confirm-revoked', { body: {} })
export const revokeCoordinatorMandate = (id: string, body: { projectId?: string; reason?: string } = {}) =>
  apiRequest<{ mandate: CoordinatorMandateItem; stalledNotice: string | null }>(`/api/coordinator-mandates/${encodeURIComponent(id)}/revoke`, { body })

export const getBotBaselineMetrics = (windowDays: number | 'all' = 30, projectId?: string, signal?: AbortSignal) => {
  const params = new URLSearchParams({ windowDays: String(windowDays) })
  if (projectId) params.set('projectId', projectId)
  return apiRequest<BaselineMetricsSnapshot>(`/api/bots/baseline-metrics?${params}`, { signal })
}

export const listBotWatchers = (includeTerminal = false, signal?: AbortSignal) =>
  apiRequest<{ items: BotWatcherItem[] }>(`/api/bots/watchers?includeTerminal=${includeTerminal ? '1' : '0'}`, { signal })
export const createBotWatcher = (body: Record<string, unknown>) =>
  apiRequest<{ watcher: BotWatcherItem; deduplicated: boolean }>('/api/bots/watchers', { body })
export const checkBotWatcherOnce = (id: string) =>
  apiRequest<{ watcher: BotWatcherItem; outcome: string }>(`/api/bots/watchers/${encodeURIComponent(id)}/check`, { body: {} })
export const markBotWatcherRead = (id: string) =>
  apiRequest<BotWatcherItem>(`/api/bots/watchers/${encodeURIComponent(id)}/read`, { body: {} })
export const pauseBotWatcher = (id: string) =>
  apiRequest<BotWatcherItem>(`/api/bots/watchers/${encodeURIComponent(id)}/pause`, { body: {} })
export const resumeBotWatcher = (id: string) =>
  apiRequest<BotWatcherItem>(`/api/bots/watchers/${encodeURIComponent(id)}/resume`, { body: {} })
export const stopBotWatcher = (id: string) =>
  apiRequest<{ watcher: BotWatcherItem; stalledNotice: string | null }>(`/api/bots/watchers/${encodeURIComponent(id)}/stop`, { body: {} })

export const listBotQueuedNotes = (targetKind?: 'mandate' | 'conversation', targetId?: string, signal?: AbortSignal, includeTerminal = false) => {
  const params = new URLSearchParams()
  if (includeTerminal) params.set('includeTerminal', '1')
  if (targetKind) params.set('targetKind', targetKind)
  if (targetId) params.set('targetId', targetId)
  return apiRequest<{ items: BotQueuedNoteItem[] }>(`/api/bots/queued-notes${params.size ? '?' + params : ''}`, { signal })
}
export const enqueueBotQueuedNote = (body: Record<string, unknown>) =>
  apiRequest<BotQueuedNoteItem>('/api/bots/queued-notes', { body })
export const editBotQueuedNote = (id: string, body: { content: string; autoContinueReadOnly?: boolean; expectedRevision?: number }) =>
  apiRequest<BotQueuedNoteItem>(`/api/bots/queued-notes/${encodeURIComponent(id)}`, { method: 'PATCH', body })
export const withdrawBotQueuedNote = (id: string, expectedRevision?: number) =>
  apiRequest<BotQueuedNoteItem>(`/api/bots/queued-notes/${encodeURIComponent(id)}/withdraw`, { body: { expectedRevision } })
export const requeueBotQueuedNote = (id: string, expectedRevision?: number) =>
  apiRequest<BotQueuedNoteItem>(`/api/bots/queued-notes/${encodeURIComponent(id)}/requeue`, { body: { expectedRevision } })
export interface QueueRecipient {
  expectedChannelProject?: string
  deliveryTag?: string
  assistantId: string
  expectedDefaultId?: string
  expectedRuntime: BotRuntime
}
export const reorderQueuedMessages = (id: string, current: BotQueuedNoteItem[], ids: string[]) =>
  apiRequest('/api/bots/conversations/' + encodeURIComponent(id) + '/queued-notes/reorder',
    { body: { expected: current.map(({ id, revision }) => ({ id, revision })), ids }, retryUncertain: false })
export interface TurnGuide {
  continueOnce?: true
  expectedQueuedRevision?: number
  sendAfterReply?: true
  requestId: string
  assistantId?: string
  expectedAssistantVersion?: number
  mode: 'steer' | 'queue' | 'interrupt'
  composerDraftVersion?: number
  expectedConversationVersion?: number
  text: string
  confirmAbortWaiting?: boolean
  withdrawQueuedNoteId?: string
}
export const guideBotTurn = (id: string, job: string, body: TurnGuide, lookup = false) =>
  apiRequest<{ message: string; newJobId?: string; queuedNoteId?: string; clearedDraftVersion?: number
    delivered: 'native_steer' | 'queued' | 'degraded_to_queue' | 'interrupted_and_restarted' | 'write_restricted'
    disposition?: string; steerId?: string; requestId: string }>(round(id, job) + (lookup ? '/guide?receipt=1' : '/guide'), {
    body, trackIntent: false, retryUncertain: false,
  })
export const sendConversationQueuedNotes = (
  conversationId: string, recipient: QueueRecipient | undefined, expectedNotes: Pick<BotQueuedNoteItem, 'id' | 'revision'>[], reselectedNoteId?: string,
) => apiRequest<{ notes: BotQueuedNoteItem[]; job: BotRound }>(
  `/api/bots/conversations/${encodeURIComponent(conversationId)}/queued-notes/send`,
  { body: { ...recipient, expectedNotes, reselectedNoteId }, retryUncertain: false },
)
export const batchReviewBotMemories = (assistantId: string, body: {
  revision: number; ids: string[]; scope: BotMemoryScope | 'archive'; projectId?: string | null
}) => apiRequest<unknown>(`/api/bots/assistants/${encodeURIComponent(assistantId)}/memories/batch-review`, { body })
export const checkHistoryReferences = (conversationId: string, refs: BotComposerReference[], signal: AbortSignal) =>
  apiRequest<{ valid: boolean[] }>(`/api/bots/conversations/${encodeURIComponent(conversationId)}/history-references/validate`,
    { body: { references: refs.flatMap(r => r.kind==='history' ? [{id:r.id,query:r.query,fingerprint:r.fingerprint}] : []) }, signal, trackIntent:false })
export const previewHistoryReferences = (conversationId: string, q: string, kind: BotHistoryKind, signal?: AbortSignal) =>
  apiRequest<{ hits: BotHistoryHit[]; projectId?:string; scopeVersion:string }>(`/api/bots/conversations/${encodeURIComponent(conversationId)}/history-references/preview`,
    { body: { q, kind }, signal, trackIntent: false })
export const getBotMemoryJournal = (assistantId: string, signal?: AbortSignal) =>
  apiRequest<{ items: BotMemoryJournalItem[] }>(`/api/bots/assistants/${encodeURIComponent(assistantId)}/memory-journal`, { signal })

export const listCognitiveReviews = (signal?: AbortSignal) =>
  apiRequest<{ items: CognitiveReviewItem[] }>('/api/bots/cognitive-reviews', { signal })
export const startCognitiveReview = (body: Record<string, unknown>) =>
  apiRequest<CognitiveReviewItem>('/api/bots/cognitive-reviews', { body })
export const stopCognitiveReview = (id: string) =>
  apiRequest<{ review: CognitiveReviewItem; stalledNotice: string | null }>(`/api/bots/cognitive-reviews/${encodeURIComponent(id)}/stop`, { body: {} })

export const getProjectFacts = (projectId: string, signal?: AbortSignal) =>
  apiRequest<ProjectFactsResponse>(`/api/projects/${encodeURIComponent(projectId)}/facts`, { signal })
export const upsertProjectFact = (projectId: string, body: Record<string, unknown>) =>
  apiRequest<ProjectFactsResponse>(`/api/projects/${encodeURIComponent(projectId)}/facts`, { body })
export const archiveProjectFact = (projectId: string, factId: string, expectedRevision?: number) =>
  apiRequest<ProjectFactsResponse>(`/api/projects/${encodeURIComponent(projectId)}/facts/${encodeURIComponent(factId)}/archive`, { body: { expectedRevision } })
export const undoProjectFact = (projectId: string, expectedRevision: number, targetId: string) =>
  apiRequest<ProjectFactsResponse & { downgradedToTopicRecall: boolean }>(`/api/projects/${encodeURIComponent(projectId)}/facts/undo`, { body: { expectedRevision, targetId } })
export const lockProjectFact = (projectId: string, factId: string, locked: boolean, expectedRevision?: number) =>
  apiRequest<ProjectFactsResponse>(`/api/projects/${encodeURIComponent(projectId)}/facts/${encodeURIComponent(factId)}/lock`, { body: { locked, expectedRevision } })
export const exportProjectFactsMarkdown = (projectId: string, factIds?: string[]) => {
  const qs = factIds?.length ? `?factIds=${encodeURIComponent(factIds.join(','))}` : ''
  return apiRequest<{ markdown: string; count: number; targetFileHint: string }>(`/api/projects/${encodeURIComponent(projectId)}/facts/export${qs}`)
}
export const clearProjectFactSuppressions = (projectId: string) =>
  apiRequest<{ ok: boolean; cleared: number }>(`/api/projects/${encodeURIComponent(projectId)}/facts/suppressions/clear`, { body: {} })

export interface MemberContextStatus {
  assistantId: string
  host: string
  usage: BotContextUsageSnapshot
  hostCompacted?: boolean
  preparing: boolean
  throughRound?: number
  calls: number
  uses: number
  outputTokens?: number
  turnTokens?: number
}

export const getMemberContextStatus = (cid: string, memberId: string, signal?: AbortSignal) =>
  apiRequest<{ context: MemberContextStatus | null }>(
    `/api/bots/conversations/${encodeURIComponent(cid)}/handoff?contextFor=${encodeURIComponent(memberId)}`,
    { signal },
  )

export interface HandoffOverview {
  draft: BotHandoffDraft | null
  handoffV2?: boolean
  progressiveDraft?: boolean
  reusable?: boolean
  confirmedId?: string | null
  progress?: HandoffProgress
}
export type HandoffOperation = { draft: BotHandoffDraft; progress: HandoffProgress }
export const startHandoff = (id: string, body: HandoffRequest) =>
  apiRequest<HandoffOperation>(`/api/bots/conversations/${encodeURIComponent(id)}/handoff/requests`, {
    body, trackIntent: false, signal: AbortSignal.timeout(12000),
  })
export const readHandoffOperation = (id: string, operationId: string, after?: number, signal?: AbortSignal) => {
  const path = `/api/bots/conversations/${encodeURIComponent(id)}/handoff/requests/${encodeURIComponent(operationId)}`
  return apiRequest<HandoffOperation>(after ? path + '?after=' + after : path, { signal })
}
export const readHandoffEditor = (id: string) => apiRequest<HandoffEditor>(`/api/bots/handoffs/${encodeURIComponent(id)}/editor`)
export const saveHandoffEditor = (
  id: string,
  body: HandoffInput & {
    saveId: string
    expectedRevision: number
    expectedEditRevision: number
    resolved: string[]
  },
) =>
  apiRequest<HandoffEditor>(`/api/bots/handoffs/${encodeURIComponent(id)}/editor`, {
    body,
    trackIntent: false,
    keepalive: new Blob([JSON.stringify(body)]).size < 60000,
  })

export const getConversationHandoff = (conversationId: string, signal?: AbortSignal) =>
  apiRequest<HandoffOverview>(`/api/bots/conversations/${encodeURIComponent(conversationId)}/handoff`, { signal })
export const generateConversationHandoff = (
  conversationId: string,
  body: { manual: boolean; matterId?: string | null; assistantId: string },
) => apiRequest<{ draft: BotHandoffDraft }>(`/api/bots/conversations/${encodeURIComponent(conversationId)}/handoff`, { body })

export const getHandoffEvidence = (id:string, jobId:string) =>
  apiRequest<HandoffEvidence>(`/api/bots/handoffs/${encodeURIComponent(id)}/sources/${encodeURIComponent(jobId)}`)
export const reconcileHandoff = (id:string, body:{ confirmationId:string; expectedRevision:number }) =>
  apiRequest<{ accepted:boolean; conversationId:string|null }>(`/api/bots/handoffs/${encodeURIComponent(id)}/reconcile`, { body })
export const confirmConversationHandoff = (id:string, body: {
  confirmationId:string; expectedRevision:number; expectedEditRevision?:number; sections?:BotHandoffSections; review?:HandoffReview
}) => apiRequest<{ draft: BotHandoffDraft; conversation: BotConversation }>(`/api/bots/handoffs/${encodeURIComponent(id)}/confirm`, { body })
export const discardConversationHandoff = (handoffId: string,body?:{expectedRevision?:number;expectedEditRevision:number}) =>
  apiRequest<{ draft: BotHandoffDraft }>(`/api/bots/handoffs/${encodeURIComponent(handoffId)}/discard`, { body:body ?? {} })
export const stopConversationHandoff = (handoffId: string, operationId?:string) =>
  apiRequest<{ draft: BotHandoffDraft; stalledNotice: string | null }>(`/api/bots/handoffs/${encodeURIComponent(handoffId)}/stop`, { body: {operationId} })
export const runMemoryDistill = (targetKind: BotDistillRunItem['targetKind'], targetId: string) =>
  apiRequest<{ run: BotDistillRunItem; runId: string }>('/api/bots/distill', { body: { targetKind, targetId, async: true }, retryUncertain: false })
export const getMemoryDistill = (runId: string, signal?: AbortSignal) =>
  apiRequest<{ run: BotDistillRunItem }>(`/api/bots/distill/${encodeURIComponent(runId)}`, { signal })
export const stopMemoryDistill = (runId: string) =>
  apiRequest<{ run: BotDistillRunItem; stalledNotice: string | null }>(`/api/bots/distill/${encodeURIComponent(runId)}/stop`, { body: {} })

export const listTidyPlans = (scope: 'personal' | 'project_fact', ownerId: string, signal?: AbortSignal) =>
  apiRequest<{ items: BotTidyPlanItem[] }>(`/api/bots/tidy-plans?scope=${encodeURIComponent(scope)}&ownerId=${encodeURIComponent(ownerId)}`, { signal })
export const runTidyAnalysis = (scope: 'personal' | 'project_fact', ownerId: string) =>
  apiRequest<{ plan: BotTidyPlanItem }>('/api/bots/tidy-plans', { body: { scope, ownerId } })
export const applyTidyPlan = (planId: string, selectedOpIds: string[]) =>
  apiRequest<{ plan: BotTidyPlanItem; journalId: string }>(`/api/bots/tidy-plans/${encodeURIComponent(planId)}/apply`, { body: { selectedOpIds } })
export const dismissTidyPlan = (planId: string) =>
  apiRequest<{ plan: BotTidyPlanItem }>(`/api/bots/tidy-plans/${encodeURIComponent(planId)}/dismiss`, { body: {} })
export const stopTidyPlan = (planId: string) =>
  apiRequest<{ plan: BotTidyPlanItem; stalledNotice: string | null }>(`/api/bots/tidy-plans/${encodeURIComponent(planId)}/stop`, { body: {} })

export interface MemoryCounters {
  queries: number; hits: number; exact: number; semantic: number; clues: number; successes: number
  fallbacks: number; attempts: number; candidates: number; selected: number; replies: number
  cited: number; helpful: number; feedback: number
}
export interface MemoryReport {
  total: MemoryCounters
  days: (MemoryCounters & { day: string })[]
  health: { active: number; pending: number; conflict: number; expired: number; superseded: number; duplicates: number; unverified: number }
}
const governancePath = (id: string) => '/api/projects/' + encodeURIComponent(id) + '/memory-governance'
export const memoryReport = (project: string, assistantId: string, signal: AbortSignal) =>
  apiRequest<MemoryReport>(governancePath(project) + '?assistantId=' + encodeURIComponent(assistantId), { signal })
export const memoryFeedback = (project: string, assistantId: string, receipt: string, helpful: boolean) =>
  apiRequest<{ accepted: boolean }>(governancePath(project) + '/feedback', { body: { assistantId, receipt, helpful } })

export const validateBotSearch = (projectId: string, assistantId: string, version: string, enhanced: boolean, signal?: AbortSignal) =>
  apiRequest<{valid:boolean[]}>('/api/bots/search/validate', { signal, body: {projectId, assistantId, receipts:[{version, enhanced}]} })

export const searchBotRecords = (
  q: string,
  options?: { group?: SearchGroup; queryId?: string; projectId?: string; assistantId?: string; type?: string; since?: string; until?: string; offset?: number; limit?: number },
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ q })
  if (options?.group) params.set('group', options.group)
  if (options?.queryId) params.set('queryId', options.queryId)
  if (options?.projectId) params.set('projectId', options.projectId)
  if (options?.assistantId) params.set('assistantId', options.assistantId)
  if (options?.type && options.type !== 'all') params.set('type', options.type)
  if (options?.since) params.set('since', options.since)
  if (options?.until) params.set('until', options.until)
  if (options?.offset) params.set('offset', String(options.offset))
  if (options?.limit) params.set('limit', String(options.limit))
  return apiRequest<{ query: string; total: number; primaryTotal?:number; relatedTotal?:number; hits: BotSearchHit[]; hasMore?: boolean; scopeVersion?:string; feedbackId?:string; memoryTrace?: MemorySearchTrace }>(`/api/bots/search?${params}`, { signal })
}

export const submitOverviewAnswerProposal = (body: { jobId: string; requestId: string; value: unknown }) =>
  apiRequest<unknown>('/api/bots/overview/proposals/answer-question', { body })
export const submitOverviewReviewMemory = (body: { assistantId: string; memoryId: string; revision: number; decision: 'confirm' | 'reject'; text?: string; topic?: string }) =>
  apiRequest<unknown>('/api/bots/overview/proposals/review-memory', { body })
export const submitOverviewReviewFact = (body: { projectId: string; factId: string; expectedRevision: number; decision: 'confirm' | 'reject'; text?: string; topic?: string }) =>
  apiRequest<unknown>('/api/bots/overview/proposals/review-fact', { body })

// === Conversational Bot Creation, Structured Input, Config History & Effective Context (FR-02 ~ FR-06) ===

export type SetupOperation =
  | {
      kind: 'create_assistant'
      scenarioId?: string
      name: string
      title?: string
      avatar?: BotAvatarChoice
      profile?: BotProfile
      instruction?: string
      runtime?: BotRuntime & { host: ExecutableAgentHost }
      skills?: string[]
      skillVersions?: Record<string,string>
      manualSkills?: string[]
      pendingSkills?: string[]
      skillProjectId?: string | null
      permission?: BotPermission
      projectFolders?: Array<{ projectId: string; mode: BotFolderMode; directories: string[] }>
      includeBundleSkills?: boolean
      projectBindingId?: string | null
      folderId?: string | null
      folderName?: string
      suggestedPrompts?: string[]
      suggestedCases?: SetupScenarioExample[]
    }
  | {
      kind: 'update_assistant'
      assistantId: string
      name?: string
      title?: string
      avatar?: BotAvatarChoice
      profile?: BotProfile
      instruction?: string
      runtime?: BotRuntime & { host: ExecutableAgentHost }
      enableSkills?: string[]
      skillVersions?: Record<string,string>
      manualSkills?: string[]
      disableSkills?: string[]
      permission?: BotPermission
      projectFolders?: Array<{ projectId: string; mode: BotFolderMode; directories: string[] }>
      folderId?: string | null
      folderName?: string
      suggestedPrompts?: string[]
      suggestedCases?: SetupScenarioExample[]
    }
  | {
      kind: 'create_channel'
      starterCaseId?: string
      mainProjectId?: string
      memberProjectDefault?: 'channel'
      dedicatedCoordinator?: boolean
      permission?: BotPermission; channelReadOnly?: boolean
      name: string
      title?: string
      purpose?: string
      expectedDelivery?: string
      instruction?: string
      memberIds?: string[]
      memberNames?: string[]
      memberDuties?: Record<string, string>
      memberProjects?: Record<string,string>
      unassignedMemberRefs?: string[]
      coordinatorId?: string
      coordinatorName?: string
      defaultAssistantId?: string
      defaultAssistantName?: string
      folderId?: string | null
      folderName?: string
      suggestedPrompts?: string[]
      suggestedCases?: SetupScenarioExample[]
    }
  | {
      kind: 'update_channel'
      channelId: string
      name?: string
      title?: string
      purpose?: string
      expectedDelivery?: string
      instruction?: string
      addMemberIds?: string[]
      addMemberNames?: string[]
      removeMemberIds?: string[]
      memberDuties?: Record<string, string>
      memberProjects?: Record<string,string>
      coordinatorId?: string
      coordinatorName?: string
      defaultAssistantId?: string
      defaultAssistantName?: string
      folderId?: string | null
      folderName?: string
      suggestedPrompts?: string[]
      suggestedCases?: SetupScenarioExample[]
    }
  | {
      kind: 'create_folder'
      name: string
    }

export interface AppliedSetupEntity {
  opIndex: number
  kind: 'assistant' | 'channel' | 'folder'
  action: 'created' | 'updated'
  id: string
  name: string
  conversationId: string | null
  lifecycleState?: 'active' | 'archived' | 'deleted'
}

export interface BotSetupProposal {
  scenarioRequest?: { key?: string; perSeat: boolean; channelTemplateId?: string }
  id: string
  conversationId: string
  jobId: string
  sessionKind: 'setup_guide' | 'conversation'
  status: 'pending' | 'applied' | 'dismissed' | 'stale'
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

export interface BotSetupReceipt {
  id: string
  proposalId: string
  conversationId: string
  sessionKind: 'setup_guide' | 'conversation'
  summary: string
  feedback: string | null
  text: string
  createdAt: string
}

export type BotStructuredInputField = import('@yss/protocol/structured-fields').StructuredField

export interface BotStructuredInputCard {
  scopeIssue?: string
  revises?: string
  interaction?: import('@yss/protocol/bot-skill-interaction').SkillInteraction
  prototypeIssue?: string
  matterId?: string
  textOnly?: boolean
  revision?: number
  id: string
  jobId: string
  conversationId: string
  sessionKind: 'setup_guide' | 'conversation'
  isChannel: boolean
  isEditRound: boolean
  cardType: 'choice' | 'form' | 'draft' | 'confirm'
  title: string
  reason: string
  multiSelect: boolean
  options: Array<{ label: string; description?: string }>
  fields: BotStructuredInputField[]
  draftLabel: string | null
  draftContent: string | null
  confirmPreview: string | null
  confirmActions: string[]
  status: 'pending' | 'submitting' | 'answered' | 'cancelled' | 'deliveryFailed' | 'expired'
  lockedAction: 'submit' | 'cancel' | null
  lockedPayload: unknown
  readableSummary: string | null
  deliveryError: string | null
  expiredReason: string | null
  createdAt: string
  updatedAt: string
}

export interface BotSetupGuideView {
  session: {
    id: string
    status: 'idle' | 'running' | 'waitingInput' | 'cleared'
    runtime: { host: ExecutableAgentHost; model: PiModel | null; thinkingLevel?: string }
    draft: string
    activeJobId: string | null
    roundIds: string[]
    createdAt: string
    updatedAt: string
  }
  rounds: Array<{
    id: string
    status: string
    prompt: string
    reply: string
    host: string
    error: { code?: string; message?: string } | null
    createdAt: string
    updatedAt: string
  }>
  proposals: BotSetupProposal[]
  receipts: BotSetupReceipt[]
  structuredInputs: BotStructuredInputCard[]
  hostAvailability: {
    pi: { available: boolean; message: string | null; model: PiModel | null }
    dsh: { available: boolean; message: string | null; model: PiModel | null }
  }
  anyHostReady: boolean
}

export interface BotConfigSnapshot {
  id: string
  targetKind: 'assistant' | 'channel'
  targetId: string
  revision: number
  source: 'manual' | 'proposal' | 'rollback' | 'migration'
  summary: string
  windowStartedAt: string
  createdAt: string
  updatedAt: string
  snapshot: {
    name: string
    title: string
    folderId: string | null
    settings: Record<string, unknown>
    options?: {
      revision?: number
      delegation?: AssistantDelegationPolicy
      guiControl?: AssistantGuiControlConfig
      permission: BotPermission
      includeGlobalSkills: boolean
      includeBundleSkills?: boolean
      skills: Record<string, BotSkillChoice>
      folders: Record<string, { mode: BotFolderMode; directories: Record<string, unknown>; review: boolean }>
    }
  }
}

export interface BotRollbackPreview {
  snapshot: BotConfigSnapshot
  currentVersion: number
  currentOptionsRevision?: number
  restoredDelegation?: AssistantDelegationPolicy
  blockedReason: string | null
  warnings: string[]
  riskWarnings: string[]
  requiresConfirm: boolean
  requiresRiskAck: boolean
}

export interface BotEffectiveContextPreview {
  assistantId: string
  assistantName: string
  soloContextNotice: string
  selectedProject: { id: string; name: string } | null
  sections: {
    profileRule: { profile: string; text: string; chars: number; estimatedTokens: number }
    assistantInstruction: { text: string; chars: number; estimatedTokens: number }
    personalMemory: {
      enabled: boolean
      pausedNotice: string | null
      residentCount: number
      topicRecallCount: number
      budget: BotMemoryBudget
      previewItems: Array<{ topic: string; text: string }>
    }
    projectFacts: {
      projectId: string
      projectName: string
      count: number
      residentCount: number
      budget: BotMemoryBudget
      items: Array<{ topic: string; text: string; pinned: boolean }>
    } | null
    skills: {
      loadingMode: 'full_inline' | 'on_demand_index'
      totalEnabled: number
      availableCount: number
      totalBytes: number
      maxBytes: number
      driftedCount: number
      items: Array<{ id: string; name: string; source: string; bytes: number; available: boolean; drifted: boolean; reason: string | null }>
    }
  }
  totalChars: number
  estimatedTokens: number
  boundaries: string[]
}

export interface TemplateContext {
  session: Pick<BotSetupGuideView['session'], 'id' | 'status' | 'runtime'>
  hostAvailability: BotSetupGuideView['hostAvailability']
  proposals: Array<Pick<BotSetupProposal, 'appliedIdempotencyKey' | 'status' | 'appliedEntities'> & {
    scenarioRequest?: { key?: string }
  }>
}
export const getTemplateContext = () =>
  apiRequest<TemplateContext>('/api/bots/setup-guide?view=templates')
export const setTemplateRuntime = (runtime: TemplateContext['session']['runtime']) =>
  apiRequest<TemplateContext['session']>('/api/bots/setup-guide/runtime?view=templates', { body: runtime })

export const getSetupGuide = (signal?: AbortSignal) =>
  apiRequest<BotSetupGuideView>('/api/bots/setup-guide', { signal })
export const saveSetupGuideDraft = (draft: string) =>
  apiRequest<BotSetupGuideView['session']>('/api/bots/setup-guide/draft', { body: { draft } })
export const setSetupGuideRuntime = (runtime: BotSetupGuideView['session']['runtime']) =>
  apiRequest<BotSetupGuideView['session']>('/api/bots/setup-guide/runtime', { body: runtime })
export const sendSetupGuideMessage = (prompt: string, expectedRuntime: BotSetupGuideView['session']['runtime']) =>
  apiRequest<{ session: BotSetupGuideView['session']; jobId: string }>('/api/bots/setup-guide/send', { body: { prompt, expectedRuntime } })
export const stopSetupGuide = () =>
  apiRequest<{ stopped: boolean; session: BotSetupGuideView['session']; stalledNotice: string | null }>('/api/bots/setup-guide/stop', { body: {} })
export const resetSetupGuide = (mode: 'clear' | 'new') =>
  apiRequest<{ previousSessionId: string; dismissedProposalCount: number; session: BotSetupGuideView['session'] }>('/api/bots/setup-guide/reset', { body: { mode } })

export const dryRunBotSetupProposal = (
  body: { summary: string; operations: SetupOperation[] },
  proposalId: string,
  signal?: AbortSignal,
) =>
  apiRequest<{
    summary: string
    operations: SetupOperation[]
    riskWarnings: string[]
    requiresRiskAck: boolean
    advisoryNotes: string[]
    inFlightNotice: string | null
  }>('/api/bots/setup/proposals/dry-run?' + new URLSearchParams({ proposalId }), { body, signal, trackIntent: false })
export const applyBotSetupProposal = (
  proposalId: string,
  body: { idempotencyKey: string; riskAcknowledged: boolean; operationsOverride?: SetupOperation[]; projectConfirmations?: ProjectConfirmation[] },
) =>
  apiRequest<{ proposal: BotSetupProposal; appliedEntities: AppliedSetupEntity[]; idempotentReplay: boolean; requireNewChatHint: boolean }>(
    `/api/bots/setup/proposals/${encodeURIComponent(proposalId)}/apply`,
    { body },
  )
export const dismissBotSetupProposal = (proposalId: string, body: { feedback?: string } = {}) =>
  apiRequest<{ proposal: BotSetupProposal; receipt: BotSetupReceipt | null }>(
    `/api/bots/setup/proposals/${encodeURIComponent(proposalId)}/dismiss`,
    { body },
  )
export const retryBotSetupReceipt = (proposalId: string) =>
  apiRequest<{ proposal: BotSetupProposal; receipt: BotSetupReceipt | null }>(
    `/api/bots/setup/proposals/${encodeURIComponent(proposalId)}/retry-receipt`,
    { body: {} },
  )

export const reviseSkillAnswer = (cardId: string, value: import('@yss/protocol/bot-skill-interaction').SkillAnswer) =>
  apiRequest<BotStructuredInputCard>(`/api/bots/structured-inputs/${encodeURIComponent(cardId)}/revise`, { body: value })

export const getStructuredInput = (cardId: string) =>
  apiRequest<BotStructuredInputCard>(`/api/bots/structured-inputs/${encodeURIComponent(cardId)}`)

export const stopBlockedSkillRound = ({ id, jobId, conversationId, updatedAt }: BotStructuredInputCard) =>
  apiRequest<BotStructuredInputCard>(`/api/bots/structured-inputs/${encodeURIComponent(id)}/stop-waiting`, {
    body: { jobId, conversationId, updatedAt },
  })

export const submitStructuredInput = (cardId: string, value: unknown) =>
  apiRequest<BotStructuredInputCard>(`/api/bots/structured-inputs/${encodeURIComponent(cardId)}/submit`, { body: { value } })
export const cancelStructuredInput = (cardId: string, reason?: string) =>
  apiRequest<BotStructuredInputCard>(`/api/bots/structured-inputs/${encodeURIComponent(cardId)}/cancel`, { body: { reason } })
export const retryStructuredInput = (cardId: string) =>
  apiRequest<BotStructuredInputCard>(`/api/bots/structured-inputs/${encodeURIComponent(cardId)}/retry`, { body: {} })

export const listBotConfigHistory = (targetKind: 'assistants' | 'channels', id: string, signal?: AbortSignal) =>
  apiRequest<{ items: BotConfigSnapshot[] }>(`/api/bots/${targetKind}/${encodeURIComponent(id)}/history`, { signal })
export const deleteBotConfigSnapshot = (targetKind: 'assistants' | 'channels', id: string, snapshotId: string) =>
  apiRequest<void>(`/api/bots/${targetKind}/${encodeURIComponent(id)}/history/${encodeURIComponent(snapshotId)}`, { method: 'DELETE' })
export const previewBotConfigRollback = (targetKind: 'assistants' | 'channels', id: string, snapshotId: string) =>
  apiRequest<BotRollbackPreview>(`/api/bots/${targetKind}/${encodeURIComponent(id)}/history/${encodeURIComponent(snapshotId)}/preview`)
export const executeBotConfigRollback = (
  targetKind: 'assistants' | 'channels',
  id: string,
  snapshotId: string,
  body: { expectedVersion: number; expectedOptionsRevision?: number; confirmWarnings: boolean; riskAcknowledged: boolean },
) =>
  apiRequest<{ targetKind: string; targetId: string; newVersion: number; warnings: string[]; requireNewChatHint: boolean }>(
    `/api/bots/${targetKind}/${encodeURIComponent(id)}/history/${encodeURIComponent(snapshotId)}/rollback`,
    { body },
  )

export const getBotEffectiveContext = (assistantId: string, signal?: AbortSignal) =>
  apiRequest<BotEffectiveContextPreview>(`/api/bots/assistants/${encodeURIComponent(assistantId)}/effective-context`, { signal })

export interface InitialSkillPreview {
  digest: string
  items: Array<{ name: string; id?: string; fingerprint?: string; manualOnly?: boolean }>
}

export interface CliProfileCatalogSummary {
  initialSkills?: InitialSkillPreview
  id: BotProfile
  label: string
  description: string
  bundleAvailable: boolean
  defaultSkillsCount: number
  optionalSkillsCount: number
  retiredCount: number
  totalSkills: number
  defaultSkills: string[]
  optionalSkills: string[]
}

export interface SetupScenarioResolvedSkill {
  name: string
  resolvedId: string | null
  fingerprint?: string
  source: string | null
  available: boolean
  description: string
  manualOnly: boolean
  hasExample: boolean
}

export interface PlannedChannelMemberReuse {
  roleScenarioId: string
  roleName: string
  cliProfile: BotProfile
  duty: string
  status: 'reuse_unique' | 'reuse_ambiguous' | 'create_new'
  matchedAssistants: SetupScenarioCatalogView['activeAssistants']
  selectedAssistantId: string | null
  selectedAssistantName: string
  createName: string | null
  defaultMember: boolean
}

export interface SetupScenarioChannelReusePlan {
  folderAction: 'reuse_existing' | 'create_new' | 'none'
  folderId: string | null
  folderName: string | null
  members: PlannedChannelMemberReuse[]
  reuseCount: number
  ambiguousCount: number
  createCount: number
}

export interface SetupScenarioCatalogItem {
  skillPreviewDigest?: string
  id: string
  kind: 'assistant' | 'channel'
  category: SetupScenarioCategory
  name: string
  suggestedName: string
  nameConflict: boolean
  title: string
  icon: SetupScenarioIcon
  tint: string
  cliProfile: BotProfile
  cliProfiles?: BotProfile[]
  description: string
  instruction: string
  recommendedSkills: string[]
  skills: SetupScenarioResolvedSkill[]
  profileTotalSkills: number
  defaultPermission: BotPermission
  promptTemplate: string
  examples: SetupScenarioExample[]
  folderName?: string
  purpose?: string
  expectedDelivery?: string
  reusePlan: SetupScenarioChannelReusePlan | null
}

export interface SetupScenarioCatalogView {
  folderNames?: string[]
  channelRuntimes?: ChannelRuntime[]
  cliBundleReady: boolean
  bundleDigest: string | null
  categoryLabels: Record<SetupScenarioCategory | 'all', string>
  selectedProject: { id: string; name: string } | null
  cliProfiles: CliProfileCatalogSummary[]
  projects: Array<{ id: string; name: string; rootPath?: string }>
  activeAssistants: Array<{
    id: string
    name: string
    title: string
    profile: BotProfile
    runtime?: BotRuntime
    version?: number
    optionsRevision?: number
    permission?: BotPermission
    canReceive?: boolean
    canCoordinate?: boolean
    boundProjectId?: string | null
    avatar?: BotAvatarChoice
  }>
  scenarios: SetupScenarioCatalogItem[]
}

export interface InstantiateSetupScenarioResult {
  mode: 'apply_now' | 'create_proposal'
  proposal: BotSetupProposal
  appliedEntities: AppliedSetupEntity[]
  primaryEntity: AppliedSetupEntity | null
  reusePlan: SetupScenarioChannelReusePlan | null
  idempotentReplay: boolean
}

export const getSetupScenarios = (projectId?: string | null, signal?: AbortSignal) => {
  const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiRequest<SetupScenarioCatalogView>(`/api/bots/setup/scenarios${query}`, { signal })
}

export const checkCreationProjects = (projectIds: string[], signal: AbortSignal) =>
  apiRequest<{ items: ProjectReadiness[] }>('/api/bots/setup/project-readiness', {
    body: { projectIds }, signal, trackIntent: false,
  })

export type PreparationConfig = Pick<Parameters<typeof instantiateSetupScenario>[1],
  'customName' | 'coordinatorRole' | 'defaultRole' | 'memberOverrides' | 'memberRuntimes' | 'memberPermissions' | 'channelAccess' | 'starterCaseId'> & {
  runtime?: BotRuntime
}
export type ProjectPreparation = Omit<Preparation, 'proposal'> & { proposal?: PreparationConfig }
export const checkProjectPaths = (body: PathCheckRequest, signal: AbortSignal) =>
  apiRequest<PathCheckResult>('/api/home/project-paths/check', { body, signal, trackIntent: false })

const preparationPath = '/api/bots/setup/projects/'
export const getProjectPreparation = (body: Pick<PreparationInput, 'setupSessionId' | 'scenarioId'>, signal: AbortSignal) =>
  apiRequest<ProjectPreparation | null>(preparationPath + 'latest', { body, signal, trackIntent: false })
export const previewProjectPreparation = (body: PreparationInput) =>
  apiRequest<ProjectPreparation>(preparationPath + 'preview', { body })
function preparationChoices(plan:ProjectPreparation) {
  if(plan.status!=='preview'||plan.input.scenarioId!=='channel-rnd-delivery')return
  return {commits:plan.input.targets.filter(t=>t.kind==='new' && t.commit && !plan.entries.find(e=>e.role===t.role)?.done).map(t=>t.role),verify:plan.input.verify}
}
export const savePreparationProposal = (plan: ProjectPreparation, config: PreparationConfig) =>
  apiRequest<ProjectPreparation>(preparationPath + 'proposal', { body: { id:plan.id, revision:plan.revision, config,choices:preparationChoices(plan) } })
export const advanceProjectPreparation = (plan: ProjectPreparation, recoveryPreview = false,usePrepared=false) =>
  apiRequest<ProjectPreparation>(preparationPath + (recoveryPreview ? 'preview-recovery' : 'advance'), {
    body: { id:plan.id, revision:plan.revision, confirm:true,choices:preparationChoices(plan),usePrepared:usePrepared||undefined },
  })

export interface ChannelSkillsPreview {
  digest: string
  seats: Array<{ role: string; profile: BotProfile; projectId: string | null; unassigned?: boolean; assistantId: string | null; items: InitialSkillPreview['items'] }>
}

export const previewChannelSkills = (
  scenarioId: string,
  body: { projectId: string | null; coordinatorRole: string; memberOverrides: Record<string, string>; memberProjects: Record<string, string>; unassignedRoles?: string[] },
  signal: AbortSignal,
) => apiRequest<ChannelSkillsPreview>('/api/bots/setup/scenarios/' + encodeURIComponent(scenarioId) + '/skills', {
  body, signal, trackIntent: false,
})

export const instantiateSetupScenario = (
  scenarioId: string,
  body: {
    setupSessionId?: string
    preparationId?: string
    unassignedRoles?: string[]
    projectConfirmations?: ProjectConfirmation[]
    mode?: 'apply_now' | 'create_proposal'
    skillPreviewDigest?: string
    prototypePreview?: boolean
    customName?: string
    projectId?: string | null
    runtime?: BotRuntime & { host: ExecutableAgentHost }
    reuseExistingMembers?: boolean
    starterCaseId?: string
    coordinatorRole?: string
    defaultRole?: string
    memberProjects?: Record<string,string>
    memberRuntimes?: Record<string, BotRuntime>
    channelAccess?: BotPermission
    memberPermissions?: Record<string, BotPermission>
    expectedChannel?: {
      name: string; folderName: string
      members: Record<string, { name: string; version?: number; optionsRevision?: number }>
    }
    riskAcknowledged?: boolean
    memberOverrides?: Record<string, string>
    idempotencyKey?: string
  },
) =>
  apiRequest<InstantiateSetupScenarioResult>(
    `/api/bots/setup/scenarios/${encodeURIComponent(scenarioId)}/instantiate`,
    { body },
  )

export const getBotCanvases = (conversationId: string, signal?: AbortSignal) =>
  apiRequest<{ items: BotCanvasSnapshot[] }>(`/api/bots/${encodeURIComponent(conversationId)}/canvases`, { signal })

export const getJobCanvases = (jobId: string, signal?: AbortSignal) =>
  apiRequest<{ jobId: string; conversationId: string | null; items: BotCanvasSnapshot[] }>(
    `/api/jobs/${encodeURIComponent(jobId)}/canvases`,
    { signal },
  )
