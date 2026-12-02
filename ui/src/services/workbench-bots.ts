import { apiRequest } from './workbench'
import type { ConversationPage, JobRecord, PiModel } from './workbench-platform'

export type BotProfile = 'custom' | 'spec' | 'frontend' | 'backend'
export const botProfiles: Record<BotProfile, { label: string; description: string }> = {
  custom: { label: '自定义', description: '使用助手的角色指令' },
  spec: { label: 'Spec', description: '负责梳理业务规格、待决定的问题和可验证的验收条件' },
  frontend: { label: 'Frontend', description: '负责页面、组件、交互、可访问性与前端工程证据' },
  backend: { label: 'Backend', description: '负责领域行为、应用服务、接口与数据边界' }
}
export interface BotRuntime { model: PiModel | null }
export interface AssistantSettings { name: string; title: string; profile: BotProfile; instruction: string; runtime: BotRuntime }
export interface ChannelSettings { name: string; title: string; instruction: string; memberIds: string[]; defaultAssistantId: string }
export interface Assistant { id: string; version: number; folderId: string | null; settings: AssistantSettings }
export interface Channel { id: string; folderId: string | null; currentId: string; settings: ChannelSettings }
export interface BotFolder { id: string; name: string; collapsed: boolean }
export interface BotProject { id: string; name: string; rootPath: string }
export interface BotCheckout { projectId: string; name: string; path: string; branch: string | null; head: string; digest: string }
export interface BotDraft { version: number; text: string; assistantId: string | null; needsRecipient: boolean }
export interface ConversationSummary { id: string; ownerId: string; title: string; archived: boolean; createdAt: string }
export interface BotConversation extends ConversationSummary {
  version: number; draft: BotDraft; runtime: BotRuntime | null; checkout: BotCheckout | null
  grant: { id: string; assistantId: string } | null
}
export interface BotRound extends JobRecord {
  bot: { conversationId: string; assistantId: string; assistantName: string; assistantProfile: BotProfile
    prompt: string; draftVersion: number; grantId: string | null; runtime: BotRuntime; checkout: BotCheckout | null; edit: boolean }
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
  kind: 'model' | 'tool' | 'wait'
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
}
export interface BotSend {
  requestId: string; prompt: string; assistantId: string; version: number; draftVersion: number; grantId: string | null
}
type BotReceipt = { state: 'accepted'; job: BotRound } | { state: 'pending' | 'notAccepted' }

const resource = (id: string) => '/api/bots/' + encodeURIComponent(id)
const round = (id: string, job: string) => resource(id) + '/rounds/' + encodeURIComponent(job)
export const getBotCatalog = (signal?: AbortSignal) => apiRequest<BotCatalog>('/api/bots', { signal })
export const getBotConversation = (id: string, signal?: AbortSignal) => apiRequest<BotConversationView>(resource(id), { signal })
export const botCatalogCommand = (body: object) => apiRequest<{ selectedId: string | null }>('/api/bots', { body })
export const botConversationCommand = (body: object) => apiRequest<BotConversationView>('/api/bots', { body })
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
