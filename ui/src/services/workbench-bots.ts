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
  id: string; text: string; topic?: string; pinned?: boolean; archived?: boolean
  state: 'candidate' | 'saved' | 'ignored'; conversationId: string | null; roundId: string | null; updatedAt: string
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
  | { action: 'saveMemory' | 'confirmMemory'; id: string; text: string; topic?: string; pinned?: boolean }
  | { action: 'archiveMemory'; id: string }
  | { action: 'undoMemory' }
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
export const dismissBotAttention = (id: string) =>
  apiRequest('/api/bots/attention/' + encodeURIComponent(id), { body: {} })
export interface BotArchiveImpact { channels: [string, string][]; defaultFor: [string, string][]; conversations: string[] }
export const getBotArchiveImpact = (id: string) =>
  apiRequest<BotArchiveImpact>('/api/bots/objects/' + encodeURIComponent(id) + '/archive')
export const getBotCheckout = (id: string, signal?: AbortSignal) =>
  apiRequest<BotCheckout>('/api/bots/checkout?' + new URLSearchParams({ projectId: id }), { signal })
export const sendBotTurn = (id: string, body: BotSend) =>
  apiRequest<BotRound>(resource(id) + '/rounds', { body, trackIntent: false, retryUncertain: false })
export const checkBotReceipt = (id: string, requestId: string, options: { signal?: AbortSignal; priority?: RequestPriority } = {}) =>
  apiRequest<BotReceipt>(resource(id) + '/receipt/' + encodeURIComponent(requestId), {
    body: {}, ...options,
  })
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
    record?: 'cancel' | 'mandate' | 'rounds'
    view: 'task' | 'queue' | 'spec' | 'triage' | 'team'
    teamSpecId?: string
    teamRoundId?: string
    teamStepId?: string
  }

export interface BotOverviewInlineProposal {
  kind: 'solo_readonly_question' | 'l1_draft' | 'candidate_memory' | 'candidate_project_fact'
  targetId: string
  revision: number
  questionId?: string
  prompt?: string
  assistantId?: string
  projectId?: string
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
  teamSync?: { status: 'online' | 'cached'; readAt: string }
  inlineProposal?: BotOverviewInlineProposal | null
  unconsumedQueuedCount?: number
  disagreementBadge?: string | null
}

export interface BotOverviewSnapshot {
  generatedAt: string
  revision: number
  attentionCount: number
  items: BotOverviewItem[]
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
      text: string
      topic: string
      revision: number
      updatedAt: string
    }>
    projectFacts: Array<{
      projectId: string
      projectName: string
      factId: string
      text: string
      topic: string
      revision: number
      updatedAt: string
    }>
  }
  bots: Array<{ id: string; name: string; title: string; profile: string }>
  projects: Array<{ id: string; name: string }>
}

export const getBotOverview = (signal?: AbortSignal) => apiRequest<BotOverviewSnapshot>('/api/bots/overview', { signal })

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
  kind: 'mr_watcher' | 'team_watcher' | 'conversation_heartbeat'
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
  id: string
  revision: number
  targetKind: 'mandate' | 'conversation'
  targetId: string
  status: 'queued' | 'consumed' | 'readyToSend' | 'unconsumed_retained' | 'withdrawn'
  content: string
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

export interface ProjectFactItem {
  id: string
  projectId: string
  topic: string
  text: string
  state: 'candidate' | 'saved' | 'ignored'
  pinned: boolean
  archived: boolean
  updatedAt: string
}

export interface ProjectFactsResponse {
  doc: { projectId: string; revision: number; facts: ProjectFactItem[]; updatedAt: string }
  budget: { residentLines: number; residentBytes: number; maxLines: number; maxBytes: number; warning: boolean; exceeded: boolean }
  journal: Array<{ id: string; revision: number; action: string; summary: string; createdAt: string }>
}

export interface BotSearchHit {
  id: string
  type: 'conversation_round' | 'delivery_summary' | 'personal_memory' | 'project_fact'
  title: string
  snippet: string
  projectId: string | null
  assistantId: string | null
  conversationId: string | null
  deliveryId: string | null
  specId: string | null
  roundId: string | null
  updatedAt: string
}

export const listL1Drafts = (includeStale = true, signal?: AbortSignal) =>
  apiRequest<{ items: L1DraftItem[] }>(`/api/l1-drafts?includeStale=${includeStale ? '1' : '0'}`, { signal })
export const runL1PreAnalysis = (id: string) =>
  apiRequest<L1DraftItem>(`/api/l1-drafts/${encodeURIComponent(id)}/pre-analysis`, { body: {} })
export const updateL1Draft = (id: string, body: Record<string, unknown>) =>
  apiRequest<L1DraftItem>(`/api/l1-drafts/${encodeURIComponent(id)}`, { method: 'PATCH', body })
export const dismissL1Draft = (id: string) =>
  apiRequest<L1DraftItem>(`/api/l1-drafts/${encodeURIComponent(id)}/dismiss`, { body: {} })
export const convertL1Draft = (id: string, body: Record<string, unknown>) =>
  apiRequest<L1DraftItem>(`/api/l1-drafts/${encodeURIComponent(id)}/convert`, { body })

export const listCoordinatorMandates = (signal?: AbortSignal) =>
  apiRequest<{ items: CoordinatorMandateItem[] }>('/api/coordinator-mandates', { signal })
export const dispatchCoordinatorMandate = (id: string) =>
  apiRequest<{ mandate: CoordinatorMandateItem }>(`/api/coordinator-mandates/${encodeURIComponent(id)}/dispatch`, { body: {} })
export const resumeCoordinatorChild = (id: string, projectId: string) =>
  apiRequest<CoordinatorMandateItem>(`/api/coordinator-mandates/${encodeURIComponent(id)}/children/${encodeURIComponent(projectId)}/resume`, { body: {} })
export const resolveCoordinatorUpstream = (id: string, body: { projectId: string; action: 'rerun' | 'waive'; reason?: string }) =>
  apiRequest<CoordinatorMandateItem>(`/api/coordinator-mandates/${encodeURIComponent(id)}/resolve-upstream`, { body })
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
export const markBotWatcherRead = (id: string) =>
  apiRequest<BotWatcherItem>(`/api/bots/watchers/${encodeURIComponent(id)}/read`, { body: {} })
export const pauseBotWatcher = (id: string) =>
  apiRequest<BotWatcherItem>(`/api/bots/watchers/${encodeURIComponent(id)}/pause`, { body: {} })
export const resumeBotWatcher = (id: string) =>
  apiRequest<BotWatcherItem>(`/api/bots/watchers/${encodeURIComponent(id)}/resume`, { body: {} })
export const stopBotWatcher = (id: string) =>
  apiRequest<{ watcher: BotWatcherItem; stalledNotice: string | null }>(`/api/bots/watchers/${encodeURIComponent(id)}/stop`, { body: {} })

export const listBotQueuedNotes = (targetKind?: 'mandate' | 'conversation', targetId?: string, signal?: AbortSignal) => {
  const params = new URLSearchParams()
  if (targetKind) params.set('targetKind', targetKind)
  if (targetId) params.set('targetId', targetId)
  return apiRequest<{ items: BotQueuedNoteItem[] }>(`/api/bots/queued-notes${params.size ? '?' + params : ''}`, { signal })
}
export const enqueueBotQueuedNote = (body: Record<string, unknown>) =>
  apiRequest<BotQueuedNoteItem>('/api/bots/queued-notes', { body })
export const withdrawBotQueuedNote = (id: string) =>
  apiRequest<BotQueuedNoteItem>(`/api/bots/queued-notes/${encodeURIComponent(id)}/withdraw`, { body: {} })
export const requeueBotQueuedNote = (id: string) =>
  apiRequest<BotQueuedNoteItem>(`/api/bots/queued-notes/${encodeURIComponent(id)}/requeue`, { body: {} })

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
export const undoProjectFact = (projectId: string, expectedRevision?: number) =>
  apiRequest<ProjectFactsResponse & { downgradedToTopicRecall: boolean }>(`/api/projects/${encodeURIComponent(projectId)}/facts/undo`, { body: { expectedRevision } })

export const searchBotRecords = (q: string, options?: { projectId?: string; type?: string }, signal?: AbortSignal) => {
  const params = new URLSearchParams({ q })
  if (options?.projectId) params.set('projectId', options.projectId)
  if (options?.type && options.type !== 'all') params.set('type', options.type)
  return apiRequest<{ query: string; total: number; hits: BotSearchHit[] }>(`/api/bots/search?${params}`, { signal })
}

export const submitOverviewAnswerProposal = (body: { jobId: string; requestId: string; value: unknown }) =>
  apiRequest<unknown>('/api/bots/overview/proposals/answer-question', { body })
export const submitOverviewSignL1Draft = (body: Record<string, unknown>) =>
  apiRequest<L1DraftItem>('/api/bots/overview/proposals/sign-l1-draft', { body })
export const submitOverviewReviewMemory = (body: { assistantId: string; memoryId: string; revision: number; decision: 'confirm' | 'reject'; text?: string; topic?: string }) =>
  apiRequest<unknown>('/api/bots/overview/proposals/review-memory', { body })
export const submitOverviewReviewFact = (body: { projectId: string; factId: string; expectedRevision: number; decision: 'confirm' | 'reject'; text?: string; topic?: string }) =>
  apiRequest<unknown>('/api/bots/overview/proposals/review-fact', { body })
