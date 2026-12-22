import type { BotAvatarChoice } from '../../../protocol/bot-avatar.js'
import type { DomainEvent, DomainEventKind } from '../../../runtime/event-bus.js'
import type { ModelRow } from '../../../store.js'

export type OverviewSection = 'attention' | 'running' | 'recent'
export type OverviewKind = 'conversation' | 'channel' | 'engineering'
export type OverviewTone = 'attention' | 'running' | 'success' | 'neutral'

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
    teamRoundId?: string
    teamStepId?: string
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
  draftAction?: 'update_existing' | 'new_delivery' | 'fix_in_spec' | 'rebind_resume'
  adoptedSpecClauses?: string[]
  untrustedExternalExcerpts?: string[]
  suggestedAllowedPaths?: string[]
  recommendedBudget?: { maxRounds: number, maxActiveDurationMinutes: number }
  teamContext?: {
    bindingId?: string | null
    roundId?: string | null
    stepId?: string | null
    online?: boolean
  } | null
  availableVerifiers?: Array<{ id: string, name: string, command: string }>
}

export interface BotOverviewItem {
  /** Active bell instances only. An empty array leaves the overview task intact. */
  reminderIds?: string[]
  id: string
  section: OverviewSection
  kind: OverviewKind
  stateCode: string
  stateLabel: string
  tone: OverviewTone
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
  teamSync?: { status: 'online' | 'cached', readAt: string }
  inlineProposal?: BotOverviewInlineProposal | null
  unconsumedQueuedCount?: number
  disagreementBadge?: string | null
  archivedAt?: string
}

export interface BotOverviewSnapshot {
  dismissedLocalReminderIds?: string[]
  generatedAt: string
  revision: number
  attentionCount: number
  items: BotOverviewItem[]
  archivedRecent: BotOverviewItem[]
  triageOnly: BotOverviewTriageOnlyItem[]
  restartPausedWatchers: {
    count: number
    items: Array<{
      id: string
      kind: string
      title: string
      projectId: string | null
      conversationId: string | null
      expiresAt: string
      updatedAt?: string
      reminderId?: string
    }>
  }
  pendingProposals: {
    memories: Array<{
      assistantId: string
      assistantName: string
      memoryId: string
      scope?: unknown
      projectId?: unknown
      category?: unknown
      reviewStatus?: unknown
      intent?: unknown
      supersedes?: unknown
      legacy?: unknown
      sourceRefs?: unknown
      memoryRevision?: number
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
  bots: Array<{ id: string, name: string, title: string, profile: string, avatar?: BotAvatarChoice }>
  projects: Array<{ id: string, name: string }>
}

export interface OverviewQuarantineWarning {
  readonly kind: string
  readonly id: string
  readonly reason: string
  readonly observedAt: string
}

export type EngineeringTarget = Extract<BotOverviewTarget, { kind: 'engineering' }>
export type EngineeringRow = Pick<BotOverviewItem,
  'id' | 'section' | 'stateCode' | 'stateLabel' | 'tone' | 'description' | 'context' | 'updatedAt' | 'sortTime' | 'actionLabel'
> & { target: EngineeringTarget; host?: string; localOnly?: boolean; teamSync?: { status: 'online' | 'cached', readAt: string } }

export function asObject(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
}

export function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function hostLabel(raw: unknown): string {
  const value = asString(raw).trim().toLowerCase()
  if (value === 'pi') return 'Pi'
  if (value === 'dsh') return 'DeepSeek Harness'
  if (value === 'opencode') return 'OpenCode'
  if (value === 'mcode') return 'MiniMax Code'
  if (value === 'grok') return 'Grok Build'
  return value ? String(raw) : '宿主待核对'
}

const OVERVIEW_INVALIDATING_KINDS = new Set<DomainEventKind>(['job', 'delivery', 'mandate', 'queue', 'triage'])

const OVERVIEW_INVALIDATING_RECORD_KINDS = new Set<string>([
  'project',
  'botCatalog',
  'botConversation',
  'botConversationSession',
  'botAssistantOptions',
  'botWatcher',
  'botCognitiveReview',
  'botQueuedNote',
  'botProjectFact',
  'botOverviewDisposition',
  'botReminderDismissal',
  'botAttentionReviewed',
  'botChatVisibility',
  'botEvidence',
  'botDelegationBatch',
  'botDelegationTask',
  'botChannelMatter',
  'botDelegationGuardrails',
  'projectVerifiers',
  'activeProcessLease',
])

/**
 * Fine-grained invalidation predicate for `BotOverviewReadModel` (FR-08 / AC-07).
 * Ignores unrelated mutations (`uiPreference`, `spec`, `stageRecord`, `health`, etc.) while
 * immediately invalidating on `job`, `delivery`, `mandate`, `queue`, `triage`, or Bot overview records.
 */
export function shouldInvalidateBotOverview(event: DomainEvent): boolean {
  if (OVERVIEW_INVALIDATING_KINDS.has(event.kind)) return true
  if (event.recordKind && OVERVIEW_INVALIDATING_RECORD_KINDS.has(event.recordKind)) return true
  return false
}
