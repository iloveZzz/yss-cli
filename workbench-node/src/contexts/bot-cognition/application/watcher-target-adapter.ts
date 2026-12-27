import { assertAgentHost } from '../../agent-runtime/index.js'
import type { ModelRow } from '../../../store.js'
import type { BotDirectoryRepository } from '../infrastructure/bot-cognition-repositories.js'

export interface WatcherTargetSnapshot {
  readonly id: string
  readonly kind: 'mr_watcher' | 'team_watcher' | 'conversation_heartbeat'
  readonly projectId: string | null
  readonly specId: string | null
  readonly deliveryId: string | null
  readonly linkedL1DraftId: string | null
  readonly lastCheckedAt: string | null
  readonly recentLogs: ReadonlyArray<{ readonly summary: string }>
}

export interface WatcherBotRoundsPort {
  isConversationBusy(convId: string): boolean
  runReadOnlyHeartbeat(watcher: WatcherTargetSnapshot): Promise<string>
}

export interface WatcherBotsCatalogPort {
  catalog(): {
    catalog: {
      assistants: ReadonlyArray<ModelRow>
      channels: ReadonlyArray<ModelRow>
    }
    conversations: ReadonlyArray<ModelRow>
  }
}

export interface WatcherContextSyncPort {
  isConversationInvalidated(convId: string): boolean
}

export interface WatcherQueuedNotesPort {
  hasPendingAutoContinue(convId: string): boolean
}

export interface WatcherTargetCallbacks {
  isConversationBusy?: (conversationId: string) => boolean
  isConversationInvalidated?: (conversationId: string) => boolean
  hasPendingAutoContinue?: (conversationId: string) => boolean
  validateConversationIsSingleChat?: (conversationId: string) => { ok: boolean, assistantId?: string, projectId?: string | null, reason?: string }
  runReadOnlyHeartbeatTurn?: (watcher: WatcherTargetSnapshot) => Promise<string>
  onChanged?: () => void
}

export interface WatcherTargetAdapterDeps {
  readonly botDirectory: Pick<BotDirectoryRepository, 'find'>
  readonly bots: WatcherBotsCatalogPort
  readonly botRounds: WatcherBotRoundsPort
  readonly contextSync: WatcherContextSyncPort
  readonly queuedNotes: WatcherQueuedNotesPort
}

export function createWatcherTargetCallbacks(deps: WatcherTargetAdapterDeps): WatcherTargetCallbacks {
  const {
    botDirectory, bots, botRounds, contextSync, queuedNotes,
  } = deps
  return {
    isConversationBusy: convId => botRounds.isConversationBusy(convId),
    isConversationInvalidated: convId => contextSync.isConversationInvalidated(convId),
    hasPendingAutoContinue: convId => queuedNotes.hasPendingAutoContinue(convId),
    validateConversationIsSingleChat: (convId) => {
      const { catalog, conversations } = bots.catalog()
      const conv = conversations.find(c => String(c.id) === convId)
      if (!conv || conv.archived === true) {
        return { ok: false, reason: '目标会话不存在或已归档，禁止绑定会话跟进（Heartbeat）。' }
      }
      const ownerId = String(conv.ownerId)
      const isChannel = catalog.channels.some(ch => String(ch.id) === ownerId)
      if (isChannel) {
        return { ok: false, reason: 'Heartbeat 严禁绑定频道多人群聊，仅允许绑定存量普通单聊会话。' }
      }
      const assistant = catalog.assistants.find(a => String(a.id) === ownerId)
      if (!assistant || assistant.archived === true) {
        return { ok: false, reason: '所属助手不存在或已归档。' }
      }
      const fullConv = botDirectory.find('botConversation', convId)
      const settings = assistant.settings as Record<string, unknown> | undefined
      const runtime = (fullConv?.runtime ?? settings?.runtime) as Record<string, unknown> | undefined
      assertAgentHost(runtime?.host)
      const checkout = fullConv?.checkout && typeof fullConv.checkout === 'object' ? fullConv.checkout as Record<string, unknown> : null
      return {
        ok: true,
        assistantId: ownerId,
        projectId: typeof checkout?.projectId === 'string' ? checkout.projectId : null,
      }
    },
    runReadOnlyHeartbeatTurn: watcher => botRounds.runReadOnlyHeartbeat(watcher),
  }
}
