import { apiRequest } from './workbench'
import { getDshRuntime, getPiModels, getPiRuntime } from './workbench-agent'
import { executableAgentHosts, type AgentHost, type ExecutableAgentHost, type ConversationPage, type JobRecord, type PiModel } from './workbench-platform'

export type BotProfile = 'custom' | 'spec' | 'frontend' | 'backend'
export const botProfiles: Record<BotProfile, { label: string; description: string }> = {
  custom: { label: '自定义', description: '使用助手的角色指令' },
  spec: { label: 'Spec', description: '负责梳理业务规格、待决定的问题和可验证的验收条件' },
  frontend: { label: 'Frontend', description: '负责页面、组件、交互、可访问性与前端工程证据' },
  backend: { label: 'Backend', description: '负责领域行为、应用服务、接口与数据边界' }
}
export interface BotRuntime { host: AgentHost; model: PiModel | null }
export const botHosts = executableAgentHosts
export const defaultBotHost: AgentHost = 'pi'
export interface BotRuntimeStatus { available: boolean; model?: PiModel | null; message?: string | null }

export function getBotRuntime(runtime: BotRuntime, signal?: AbortSignal, refresh = false): Promise<BotRuntimeStatus> {
  const target = { selectedModel: runtime.model ?? undefined }
  switch (runtime.host) {
    case 'grok': return Promise.resolve({ available: false, message: 'Grok Build 已下线，请为 Bot 选择 Pi 或 DeepSeek Harness。' })
    case 'dsh': return getDshRuntime(target, signal, refresh)
    case 'pi': return getPiRuntime(target, signal)
  }
}

export const getBotModels = (host: ExecutableAgentHost, signal?: AbortSignal, refresh = false) =>
  getPiModels(signal, host, refresh)
export interface AssistantSettings { name: string; title: string; profile: BotProfile; instruction: string; runtime: BotRuntime }
export interface ChannelSettings { name: string; title: string; instruction: string; memberIds: string[]; defaultAssistantId: string
  purpose: string; expectedDelivery: string; memberDuties: Record<string, string> }
export interface Assistant { id: string; version: number; folderId: string | null; settings: AssistantSettings; archived: boolean }
export interface Channel { id: string; folderId: string | null; currentId: string; settings: ChannelSettings; archived: boolean }
export interface BotFolder { id: string; name: string; collapsed: boolean }
export interface BotProject { id: string; name: string; rootPath: string }
export interface BotCheckout { projectId: string; name: string; path: string; branch: string | null; head: string; digest: string }
export type BotReference =
  | { kind: 'user' | 'conclusion'; roundId: string }
  | { kind: 'message'; roundId: string; messageId: number }
export interface BotDraft {
  version: number; text: string; assistantId: string | null; needsRecipient: boolean
  reference?: BotReference | null; expectedDelivery?: string[]
}
export interface BotDeliveryItem { label: string; state: 'delivered' | 'partial' | 'incomplete' | 'notRun' | 'unverified'; detail: string }
export interface ConversationSummary { id: string; ownerId: string; title: string; archived: boolean; createdAt: string }
export interface BotConversation extends ConversationSummary {
  version: number; draft: BotDraft; runtime: BotRuntime | null; checkout: BotCheckout | null
  grant: { id: string; assistantId: string } | null
}
export interface BotEffectiveSettings {
  profileInstruction: string; assistantInstruction: string; channelInstruction: string | null
  memoryCount?: number; skills?: string[]; scope?: BotDirectoryScope
  channelPurpose?: string; memberDuty?: string
}
export type BotPermission = 'readOnly' | 'requestEdit'
export type BotFolderMode = 'default' | 'selected' | 'blocked'
export interface BotDirectoryScope {
  mode: BotFolderMode; directories: Record<string, unknown>; unavailable: string[]; reason: string | null
}
export interface BotMemory {
  id: string; text: string; state: 'candidate' | 'saved' | 'ignored'; conversationId: string | null; roundId: string | null; updatedAt: string
}
export interface BotSkillChoice { fingerprint: string; enabled: boolean }
export interface BotSkill extends BotSkillChoice {
  id: string; name: string; description: string; source: string; available: boolean; reason: string | null
}
export interface BotOptions {
  revision: number; memoryEnabled: boolean; memories: BotMemory[]; permission: BotPermission; includeGlobalSkills?: boolean
  skills: Record<string, BotSkillChoice>
  folders: Record<string, { mode: BotFolderMode; directories: Record<string, unknown>; review: boolean }>
}
export interface BotConfiguration { options: BotOptions; scope: BotDirectoryScope; directories: string[]; skills: BotSkill[] }
export type BotOptionsChange =
  | { action: 'memoryEnabled'; enabled: boolean }
  | { action: 'saveMemory' | 'confirmMemory'; id: string; text: string }
  | { action: 'forgetMemory'; id: string }
  | { action: 'permission'; permission: BotPermission }
  | { action: 'folders'; projectId: string; mode: BotFolderMode; directories: string[] }
  | { action: 'skills'; choices: Record<string, BotSkillChoice> }
  | { action: 'includeGlobalSkills'; enabled: boolean }
export interface BotRound extends JobRecord {
  bot: { conversationId: string; assistantId: string; assistantName: string; assistantProfile: BotProfile
    prompt: string; draftVersion: number; grantId: string | null; runtime: BotRuntime; checkout: BotCheckout | null; edit: boolean
    effectiveSettings?: BotEffectiveSettings; reference?: BotReference; expectedDelivery?: string[] }
}
export interface BotCatalog {
  catalog: { version: number; assistants: Assistant[]; channels: Channel[]; folders: BotFolder[] }
  conversations: ConversationSummary[]
  projects: BotProject[]
}
export interface BotConversationView { conversation: BotConversation; rounds: BotRound[] }

export function assistantLabel(assistant: Assistant, peers: readonly Assistant[]) {
  const { name, title } = assistant.settings
  const repeated = peers.some(item => item.id !== assistant.id && item.settings.name === name && item.settings.title === title)
  return [name, title, repeated ? assistant.id.slice(0, 7) : ''].filter(Boolean).join(' · ')
}
export interface BotQuestion {
  id: string
  eventId: number
  prompt: string
  reason: string
  options: { label: string }[]
  state: 'open' | 'answered' | 'closed'
  answer: string | null
}
export interface BotPlanStep { title: string; status: 'pending' | 'inProgress' | 'completed' }
export interface BotTraceStep {
  id: string
  kind: 'model' | 'tool' | 'wait' | 'request'
  title: string
  start: number
  end: number | null
  outcome: 'completed' | 'failed' | 'stopped' | 'unknown' | null
  error: string | null
  questionId: string | null
}
export interface BotTrace {
  job: BotRound
  terminal: boolean
  duration: number
  partial: boolean
  steps: BotTraceStep[]
  plan: BotPlanStep[]
  questions: BotQuestion[]
  model: PiModel | null
  usage: { reportedAt: number; tokens?: number; cacheRead?: number; costUsd?: number } | null
}
export interface BotEvidence {
  captured: boolean; changeCount?: number; reads: string[]; writes: string[]; writeFailures: { reason: string }[]
  files: { path: string; before: string | null; after: string | null; beforeDigest: string | null
    afterDigest: string | null; confirmed: boolean; truncated: boolean }[]
  delivery?: BotDeliveryItem[]
}
export interface BotSend {
  requestId: string; prompt: string; assistantId: string; version: number; draftVersion: number; grantId: string | null
}
type BotReceipt = { state: 'accepted'; job: BotRound } | { state: 'pending' | 'notAccepted' }

const resource = (id: string) => '/api/bots/' + encodeURIComponent(id)
const round = (id: string, job: string) => resource(id) + '/rounds/' + encodeURIComponent(job)
export const getBotCatalog = (signal?: AbortSignal) => apiRequest<BotCatalog>('/api/bots', { signal })
export const getBotConversation = (id: string, signal?: AbortSignal) => apiRequest<BotConversationView>(resource(id), { signal })
export const botCatalogCommand = (body: object) =>
  apiRequest<{ selectedId: string | null; deletedConversationIds?: string[] }>('/api/bots', { body })
export const botConversationCommand = (body: object) => apiRequest<BotConversationView>('/api/bots', { body })
const configurationPath = (id: string) => '/api/bots/assistants/' + encodeURIComponent(id) + '/configuration'
export const getBotConfiguration = (id: string, projectId?: string, path?: string, signal?: AbortSignal, channel = false) => {
  const query = new URLSearchParams()
  if (projectId) query.set('projectId', projectId)
  if (path !== undefined) query.set('path', path)
  if (channel) query.set('channel', '1')
  return apiRequest<BotConfiguration>(configurationPath(id) + (query.size ? '?' + query : ''), { signal })
}
export const updateBotOptions = (id: string, revision: number, change: BotOptionsChange) =>
  apiRequest<BotOptions>(configurationPath(id), { body: { revision, ...change } })
export type BotCreation = { version: number } & (
  | { action: 'saveAssistant'; settings: AssistantSettings; sourceId?: string; sourceRevision?: number }
  | { action: 'saveChannel'; settings: ChannelSettings }
)
export type BotCreationReceipt = { state: 'saved'; selectedId: string } | { state: 'notSaved' | 'deleted' }
export const createBotObject = (id: string, body: BotCreation) =>
  apiRequest<{ selectedId: string }>('/api/bots/creations/' + encodeURIComponent(id), { body, trackIntent: false, retryUncertain: false })
export const verifyBotCreation = (id: string) =>
  apiRequest<BotCreationReceipt>('/api/bots/creations/' + encodeURIComponent(id) + '/receipt', { body: {} })
export interface BotAttentionItem {
  conversationId: string; owner: string | null; assistant: string | null; prompt: string; jobId: string | null; requestId: string
  state: 'answer' | 'stop' | 'receipt' | 'interrupted'
}
export const getBotAttention = (signal?: AbortSignal) => apiRequest<BotAttentionItem[]>('/api/bots/attention', { signal })
export const dismissBotAttention = (id: string) =>
  apiRequest('/api/bots/attention/' + encodeURIComponent(id), { body: {} })
export interface BotArchiveImpact { channels: [string, string][]; defaultFor: [string, string][]; conversations: string[] }
export const getBotArchiveImpact = (id: string) =>
  apiRequest<BotArchiveImpact>('/api/bots/objects/' + encodeURIComponent(id) + '/archive')
export const getBotCheckout = (id: string, signal?: AbortSignal) =>
  apiRequest<BotCheckout>('/api/bots/checkout?' + new URLSearchParams({ projectId: id }), { signal })
export const sendBotTurn = (id: string, body: BotSend) =>
  apiRequest<BotRound>(resource(id) + '/rounds', { body, trackIntent: false, retryUncertain: false })
export const checkBotReceipt = (id: string, requestId: string) =>
  apiRequest<BotReceipt>(resource(id) + '/receipt/' + encodeURIComponent(requestId), { body: {} })
export const getBotTrace = (id: string, job: string, signal?: AbortSignal) => apiRequest<BotTrace>(round(id, job) + '/trace', { signal })
export const getBotMessages = (id: string, job: string, before?: number, signal?: AbortSignal) =>
  apiRequest<Pick<ConversationPage, 'items' | 'hasOlder' | 'cursor' | 'terminal'>>(
    round(id, job) + '/messages' + (before === undefined ? '' : '?before=' + before), { signal },
  )
export const getBotEvidence = (id: string, job: string, signal?: AbortSignal) => apiRequest<BotEvidence>(round(id, job) + '/evidence', { signal })


export type BotOverviewSection = 'attention' | 'running' | 'recent'
export type BotOverviewKind = 'conversation' | 'channel' | 'engineering'
export type BotOverviewTone = 'attention' | 'running' | 'success' | 'neutral'

export interface BotOverviewTriageSummary {
  mergeRequest: string
  itemCount: number
  latestTitle: string
  checkedAt: string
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
    roundId: string | null
    jobId: string | null
    requestId: string | null
    state: string
  }
  | {
    kind: 'engineering'
    deliveryId: string
    specId: string
    frozenId: string | null
    mandateId: string | null
    queueItemId: string | null
    requestId: string | null
    view: 'task' | 'queue' | 'spec' | 'triage'
  }

export interface BotOverviewItem {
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
}

export interface BotOverviewSnapshot {
  generatedAt: string
  revision: number
  attentionCount: number
  items: BotOverviewItem[]
  triageOnly: BotOverviewTriageOnlyItem[]
  bots: Array<{ id: string; name: string; title: string; profile: string }>
  projects: Array<{ id: string; name: string }>
}

export const getBotOverview = (signal?: AbortSignal) => apiRequest<BotOverviewSnapshot>('/api/bots/overview', { signal })

export interface PendingAcceptanceDecision {
  deliveryId: string
  requestId: string
  key: string
  specId: string
  frozenId: string
  passed: boolean
  reason: string
  createdAt: string
}

const PENDING_ACCEPTANCE_KEY = 'yss.bot.delivery.pendingDecisions'

export function readPendingAcceptanceDecisions(): Record<string, PendingAcceptanceDecision> {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_ACCEPTANCE_KEY) ?? 'null')
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, PendingAcceptanceDecision>
  } catch { /* Ignore storage errors */ }
  return {}
}

export function savePendingAcceptanceDecision(record: PendingAcceptanceDecision) {
  const all = readPendingAcceptanceDecisions()
  all[record.deliveryId] = record
  try { localStorage.setItem(PENDING_ACCEPTANCE_KEY, JSON.stringify(all)) } catch { /* Ignore */ }
}

export function removePendingAcceptanceDecision(deliveryId: string, requestId?: string) {
  const all = readPendingAcceptanceDecisions()
  const existing = all[deliveryId]
  if (!existing) return
  if (requestId && existing.requestId !== requestId) return
  delete all[deliveryId]
  try {
    if (Object.keys(all).length) localStorage.setItem(PENDING_ACCEPTANCE_KEY, JSON.stringify(all))
    else localStorage.removeItem(PENDING_ACCEPTANCE_KEY)
  } catch { /* Ignore */ }
}
