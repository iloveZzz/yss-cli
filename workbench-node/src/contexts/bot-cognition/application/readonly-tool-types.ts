import type { Workbench, SpecGovernanceRepository } from '../../spec-governance/index.js'
import {
  type BotFolderScope,
  type DiscoveredBotSkill,
} from './admin/local-bots-admin.js'
import type { WorkbenchStore } from '../../../store.js'
import type { CliBundleProfilePort } from '../domain/bundle-profiles-port.js'
import type { BotSearchQuery, BotSearchRecordType, MemoryMatch, MemoryTrace } from './search/types.js'
import type { SeenBaselineItem } from './bot-context-sync.js'
export type { BotSearchRecordType } from './search/types.js'

export interface BotSearchServicePort {
  searchWithMemory?(query:BotSearchQuery):Promise<import('./search/types.js').BotSearchResponse>
  search(query: BotSearchQuery): {
    total: number
    hasMore?: boolean
    denied?: boolean
    conditionOwner?:string
    clarification?: import('./search/types.js').BotSearchResponse['clarification']
    currentSource?:(version:string)=>boolean
    selectSource?: (fingerprint:string)=>string | undefined
    memoryTrace?: MemoryTrace
    hits: Array<{
      sourceVersion?:string
      evidenceStatus?:string
      relevance?: 'primary' | 'related'
      memoryMatch?: MemoryMatch
      memoryBaseline?: SeenBaselineItem
      id: string
      type: BotSearchRecordType
      title: string
      snippet: string
      updatedAt: string
      projectId: string | null
      assistantId: string | null
      conversationId: string | null
      deliveryId: string | null
      sourceRef?: string
      sourceKind?: string
    }>
  }
}
export interface RetrievalAudit { toolCallId?: string; retrievalKey?: string }

export interface ReadOnlyToolTraceEvent extends RetrievalAudit {
  tool: 'search_memory_and_history' | 'read_project_wiki' | 'read_skill'
  query?: string
  target?: string
  scope: string
  hitCount: number
  denied: boolean
  reason?: string
}

export interface ScopedReadOnlyToolsConfig {
  sessionKey: string
  workbench: Workbench
  specGovernance?: Pick<SpecGovernanceRepository, 'listHomes'>
  /** A verified interactive Home may alias the bound project's own wiki, never another root. */
  verifyOwnHomeId?: (projectId: string, root: string) => Promise<string | undefined>
  store: WorkbenchStore
  searchService: BotSearchServicePort
  desktopSearch?: boolean
  askMemoryCondition?:(input:{prompt:string;reason:string;options:string[]},signal:AbortSignal)=>Promise<string>
  originalPrompt?: string
  restrictHistoryToConversation?: boolean
  conversationId?: string
  assistantId?: string
  matterId?: string | null
  ignoredMemoryIds?: readonly string[]
  /** Server-locked caller identity scope. */
  scope:
    | { kind: 'solo', assistantId: string, projectId: string | null }
    | { kind: 'channel', channelId: string, projectId: string | null }
    | { kind: 'delivery', projectId: string }
    | { kind: 'mandate', projectId: string }
    | { kind: 'auto_review', projectId: string }
  /** Optional FR-22 folder scope for solo/channel sessions. */
  folderScope?: BotFolderScope | null
  /** Checkout and path scope selected by the server for this project round. */
  skillCheckoutRoot?: string
  skillPathAllowed?: (relPath: string) => boolean
  /** Optional Mandate forbidden directories list. */
  forbiddenDirs?: readonly string[]
  /** Team/delegatedBy access control. */
  teamMode?: boolean
  delegatedBy?: string | null
  allowedProjectIds?: ReadonlySet<string> | null
  /** Enabled & available skills for this session (or Mandate locked skill snapshot!). */
  enabledSkills: readonly DiscoveredBotSkill[]
  selectedSkills?: readonly DiscoveredBotSkill[]
  /** Optional read-only loader for CLI Bundle fallback skills (`bundle:<profile>/<skill>`). */
  readBundleSkill?: CliBundleProfilePort['readBundleSkill']
  /** Called whenever a skill body is successfully read (tracks `readSkillIds` for FR-02.2 Category B). */
  onSkillRead?: (skillId: string) => void
  /** Called on every tool invocation for Trace observability (FR-04.2). */
  onTrace?: (evt: ReadOnlyToolTraceEvent) => void
  onMemoryRead?: (type: 'personal_memory' | 'project_fact', item: SeenBaselineItem) => void
}

export interface ScopedReadOnlyToolHandlers {
  onSearchMemoryAndHistory: (input: {
    query: string
    scope?: string
    since?: string
    cursor?: string
  }, signal?:AbortSignal, budget?:number, audit?: RetrievalAudit) => Promise<{ text: string, isError?: boolean, errorCode?: string }>
  onReadProjectWiki: (input: {
    action: 'list' | 'search' | 'read'
    target?: 'project' | 'home'
    path?: string
    query?: string
  }, audit?: RetrievalAudit) => Promise<{ text: string, isError?: boolean, errorCode?: string }>
  onReadSkill: (input: {
    skillId: string
    reference?: string
  }, audit?: RetrievalAudit) => Promise<{ text: string, isError?: boolean, errorCode?: string }>
}
