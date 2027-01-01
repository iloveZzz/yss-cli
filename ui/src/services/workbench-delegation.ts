import { apiRequest } from './workbench'
import type {
  DelegationFilterBucket,
  DelegationStatus,
  DelegationTaskRecord,
  DelegationTreeNodeView,
  WorkbenchDelegationGuardrails,
} from '../../../workbench-node/src/protocol/contracts/bot-delegation'

export {
  defaultAssistantDelegationPolicy,
  DEFAULT_DELEGATION_GUARDRAILS,
  DELEGATION_FILTER_BUCKETS,
  DELEGATION_STATUS_LABELS,
  DELEGATION_STATUSES,
  type AssistantDelegationPolicy,
  type DelegationAttemptRecord,
  type DelegationBatchRecord,
  type DelegationFilterBucket,
  type DelegationStatus,
  type DelegationTaskRecord,
  type DelegationTreeNodeView,
  type WorkbenchDelegationGuardrails,
} from '../../../workbench-node/src/protocol/contracts/bot-delegation'

export interface ConversationDelegationsSummary {
  total: number
  activeCount: number
  queuedCount: number
  waitingChildrenCount: number
  waitingHumanCount: number
  pendingWakeup: boolean
}

export interface ConversationDelegationsRestartNotice {
  pendingSummaryCount?: number
  interruptedCount: number
  completedCount: number
  traceIds: string[]
  at: string
}

export interface ConversationDelegationsResponse {
  conversationId: string
  items: DelegationTreeNodeView[]
  isolatedTask: DelegationTreeNodeView | null
  summary: ConversationDelegationsSummary
  restartNotice: ConversationDelegationsRestartNotice | null
}

export interface OverviewDelegationsResponse {
  total: number
  counts: Record<DelegationFilterBucket, number>
  items: DelegationTreeNodeView[]
  hasMore: boolean
}

export interface DelegationTraceTreeResponse {
  traceId: string
  totalNodes: number
  maxDepth: number
  roots: DelegationTreeNodeView[]
}

export interface DelegationReplyPageResponse {
  delegationId: string
  offset: number
  nextOffset: number | null
  totalChars: number
  hasMore: boolean
  text: string
}

const NON_TERMINAL_STATUSES = new Set<DelegationStatus>([
  'queued',
  'running',
  'waiting_children',
  'waiting_human',
  'canceling',
])

export function isDelegationNonTerminalStatus(status: DelegationStatus): boolean {
  return NON_TERMINAL_STATUSES.has(status)
}

export function delegationStatusTone(status: DelegationStatus): 'active' | 'warning' | 'danger' | 'success' | 'muted' {
  switch (status) {
    case 'running':
    case 'queued':
    case 'waiting_children':
      return 'active'
    case 'waiting_human':
    case 'canceling':
    case 'interrupted':
      return 'warning'
    case 'failed':
    case 'timed_out':
    case 'unverifiable':
      return 'danger'
    case 'completed':
      return 'success'
    case 'canceled':
    default:
      return 'muted'
  }
}

export function formatDelegationDuration(ms: number | null | undefined, startedAt?: string | null): string {
  const effectiveMs = typeof ms === 'number' && Number.isFinite(ms)
    ? ms
    : startedAt
      ? Math.max(0, Date.now() - Date.parse(startedAt))
      : null
  if (effectiveMs === null) return '—'
  const sec = Math.max(0, Math.round(effectiveMs / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return rem > 0 ? `${min}m ${rem}s` : `${min}m`
}

/** Strip noisy Markdown syntax for clean single/two-line summary previews. */
export function plainSummaryExcerpt(raw: string | null | undefined, maxChars = 160): string {
  if (!raw) return ''
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, ' [代码片段] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '· ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= maxChars) return cleaned
  return `${cleaned.slice(0, maxChars).trimEnd()}…`
}

export function getDelegationGuardrails(signal?: AbortSignal) {
  return apiRequest<WorkbenchDelegationGuardrails>('/api/settings/delegation-guardrails', { signal })
}

export function saveDelegationGuardrails(
  payload: Pick<WorkbenchDelegationGuardrails, 'maxDepth' | 'maxConcurrentFanOut' | 'maxCumulativeFanOut' | 'defaultTimeoutSec'>,
  signal?: AbortSignal,
) {
  return apiRequest<WorkbenchDelegationGuardrails>('/api/settings/delegation-guardrails', {
    method: 'POST',
    body: payload,
    signal,
  })
}

export function getConversationDelegations(conversationId: string, signal?: AbortSignal) {
  return apiRequest<ConversationDelegationsResponse>(
    '/api/bots/delegations/conversations/' + encodeURIComponent(conversationId),
    { signal },
  )
}

export function listOverviewDelegations(
  query: {
    taskId?: string
    rootJobId?: string
    rootConversationId?: string
    bucket?: DelegationFilterBucket
    callerAssistantId?: string
    calleeAssistantId?: string
    traceId?: string
    q?: string
    limit?: number
    offset?: number
  } = {},
  signal?: AbortSignal,
) {
  const params = new URLSearchParams()
  if (query.taskId) params.set('taskId', query.taskId)
  if (query.rootJobId) params.set('rootJobId', query.rootJobId)
  if (query.rootConversationId) params.set('rootConversationId', query.rootConversationId)
  if (query.bucket) params.set('bucket', query.bucket)
  if (query.callerAssistantId) params.set('callerAssistantId', query.callerAssistantId)
  if (query.calleeAssistantId) params.set('calleeAssistantId', query.calleeAssistantId)
  if (query.traceId) params.set('traceId', query.traceId)
  if (query.q) params.set('q', query.q)
  if (query.limit !== undefined) params.set('limit', String(query.limit))
  if (query.offset !== undefined) params.set('offset', String(query.offset))
  const qs = params.toString()
  return apiRequest<OverviewDelegationsResponse>('/api/bots/delegations' + (qs ? '?' + qs : ''), { signal })
}

export function getDelegationTrace(traceId: string, signal?: AbortSignal) {
  return apiRequest<DelegationTraceTreeResponse>(
    '/api/bots/delegations/traces/' + encodeURIComponent(traceId),
    { signal },
  )
}

export function getDelegationReplyPage(
  delegationId: string,
  offset = 0,
  limit = 6000,
  signal?: AbortSignal,
  attempt?: number,
) {
  const qs = new URLSearchParams({ offset: String(offset), limit: String(limit) })
  if (attempt !== undefined) qs.set('attempt', String(attempt))
  return apiRequest<DelegationReplyPageResponse>(
    '/api/bots/delegations/' + encodeURIComponent(delegationId) + '/reply?' + qs,
    { signal },
  )
}

export function cancelDelegation(delegationId: string, reason?: string) {
  return apiRequest<{ task: DelegationTaskRecord }>(
    '/api/bots/delegations/' + encodeURIComponent(delegationId) + '/cancel',
    { method: 'POST', body: reason ? { reason } : {}, retryUncertain: false },
  )
}

export function cancelAllConversationDelegations(conversationId: string, reason?: string) {
  return apiRequest<{ canceledIds: string[] }>(
    '/api/bots/delegations/conversations/' + encodeURIComponent(conversationId) + '/cancel-all',
    { method: 'POST', body: reason ? { reason } : {}, retryUncertain: false },
  )
}

export function retryDelegation(delegationId: string) {
  return apiRequest<{ task: DelegationTaskRecord }>(
    '/api/bots/delegations/' + encodeURIComponent(delegationId) + '/retry',
    { method: 'POST', body: {}, retryUncertain: false },
  )
}

export function retryAllInterruptedDelegations(conversationId: string) {
  return apiRequest<{ retriedIds: string[]; skipped: Array<{ id: string; reason: string }> }>(
    '/api/bots/delegations/conversations/' + encodeURIComponent(conversationId) + '/retry-interrupted',
    { method: 'POST', body: {}, retryUncertain: false },
  )
}

export function reconcileUnverifiableDelegation(delegationId: string) {
  return apiRequest<{ task: DelegationTaskRecord }>(
    '/api/bots/delegations/' + encodeURIComponent(delegationId) + '/reconcile-unverifiable',
    { method: 'POST', body: {}, retryUncertain: false },
  )
}

export const delegationReceiptLabels = {
  generated: '回执已生成', pending: '有结果待汇总', unknown: '受理待核对',
  accepted: '接收轮已受理，待处理', processed: '接收者已处理', aborted: '已取消投递',
} as const

export function recoverDelegationSummary(conversationId: string, matterId: string | null, batchId: string) {
  return apiRequest<{ resumedIds: string[]; skipped: Array<{ id: string; reason: string }> }>(
    '/api/bots/delegations/conversations/' + encodeURIComponent(conversationId) + '/recover-summaries',
    { body: { matterId, batchId }, retryUncertain: false },
  )
}
