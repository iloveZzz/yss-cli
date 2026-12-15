export type BotSearchRecordType =
  | 'conversation_round'
  | 'episodic_log'
  | 'delivery_summary'
  | 'personal_memory'
  | 'project_fact'

export type MemoryMatch = 'exact' | 'semantic' | 'both' | 'related'
export type MemoryCandidate = { source:Exclude<MemoryMatch,'related'>; distance:number; rank:number }
export type ResultGroup = 'primary' | 'related'
export type MemoryTrace = {
  state:'used'|'discarded'|'unavailable'|'excluded'|'off'|'unsafe'
  additional?:boolean
  primary?:number
  literal?:number
  original:number
  enhanced:number
  semantic:number
  related?:number
}

export interface BotSearchQuery {
  /** Trusted callers only. Never populated from a request body or model arguments. */
  desktopSearch?: boolean
  group?: ResultGroup
  experienceOnly?: boolean
  logicalId?: string
  roundKey?: string
  originalPrompt?: string
  /** Internal only. Never read from a model argument or query string. */
  conditionOwner?:string
  conditionAnswer?: string
  signal?:AbortSignal
  allowClarification?: boolean
  q: string
  projectId?: string
  assistantId?: string
  channelId?: string
  conversationId?: string
  type?: BotSearchRecordType
  since?: string
  until?: string
  limit?: number
  offset?: number
  // Access-control & Bot-tool isolation context (FR-04 & FR-06.3)
  allowedProjectIds?: ReadonlySet<string> | null
  dshReadOnly?: boolean
  delegatedBy?: string | null
  ignoredMemoryIds?: readonly string[]
  callerConversationId?: string
  restrictHistoryToConversation?: boolean
  callerAssistantId?: string
  matterId?: string | null
  checkoutRoot?: string
  repoPathAllowed?: (path: string) => boolean
  /** Server-locked Bot tool scope: restricts record visibility strictly by caller identity. */
  botToolScope?:
    | { kind: 'solo', assistantId: string, projectId: string | null }
    | { kind: 'channel', channelId: string, projectId: string | null }
    | { kind: 'project_only', projectId: string }
    | null
}

export interface BotSearchHit {
  experience?: import('../../domain/experience.js').Experience
  evolution?: { revision:number; updatedAt:string; reason?:string; source?:string; prior?:boolean }[]
  /** Only the scoped tool receives a digest for session invalidation, never the full text. */
  memoryBaseline?: import('../bot-context-sync.js').SeenBaselineItem
  evidenceStatus?: import('./evidence.js').EvidenceStatus
  fragments?: string[]
  limitation?: string
  relevance?: ResultGroup
  matchReasons?: string[]
  evidence?: string
  memoryMatch?:MemoryMatch
  original?:boolean
  sourceVersion?: string
  active?: boolean
  referenceable?: boolean
  id: string
  type: BotSearchRecordType
  title: string
  snippet: string
  projectId: string | null
  assistantId: string | null
  channelId: string | null
  conversationId: string | null
  deliveryId: string | null
  specId: string | null
  roundId: string | null
  updatedAt: string
}

export interface BotSearchResponse {
  primaryTotal?: number
  relatedTotal?: number
  feedbackId?: string
  /** In-process tool accounting only. Never populated for HTTP searches. */
  conditionOwner?:string
  clarification?: import('../../../../kernel/runtime/memory-chinese.js').MissingCondition
  currentSource?: (version:string)=>boolean
  toolCandidates?: ReadonlySet<string>
  selectSource?: (fingerprint:string)=>string | undefined
  memoryTrace?:MemoryTrace
  query: string
  total: number
  hits: BotSearchHit[]
  hasMore?: boolean
  denied?: boolean
}

export type HistoryReferenceKind = 'history' | 'decision' | 'project_fact' | 'delivery_summary'
