export type BotSearchRecordType =
  | 'conversation_round'
  | 'episodic_log'
  | 'delivery_summary'
  | 'personal_memory'
  | 'project_fact'

export interface BotSearchQuery {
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
  query: string
  total: number
  hits: BotSearchHit[]
  hasMore?: boolean
  denied?: boolean
}

export type HistoryReferenceKind = 'history' | 'decision' | 'project_fact' | 'delivery_summary'
