import { apiRequest } from './workbench'

export type EmbeddedBrowserExecutionCarrier =
  | 'embedded_persistent'
  | 'embedded_ephemeral'
  | 'external_isolated'
  | 'attached_chrome'

export function isEmbeddedBrowserCarrier(carrier?: string | null): boolean {
  return carrier === 'embedded_persistent' || carrier === 'embedded_ephemeral'
}

export type EmbeddedBrowserControlState = 'idle' | 'bot_driving' | 'human_handoff'

export interface EmbeddedBrowserTab {
  tabId: string
  conversationId: string
  partitionKey: string
  persistenceKind: 'persistent' | 'ephemeral'
  assistantId?: string
  assistantName?: string
  url: string
  title: string
  favicon?: string
  state: 'active' | 'discarded'
  protectedReason?: 'bot_driving' | 'waiting_input' | 'human_handoff' | 'downloading'
  lastActiveAt: number
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
  devToolsOpen: boolean
  previewExpired?: boolean
  discardThumbnailDataUrl?: string
  historicalEphemeral?: boolean
}

export interface EmbeddedBrowserControlBanner {
  jobId: string
  state: EmbeddedBrowserControlState
  actionSummary?: string
  persistenceLabel?: string
  controlledTabId?: string
  handoffApprovalId?: string
  handoffReason?: string
  handoffExpiresAt?: string
  recheckNotice?: string
  devToolsConflictMessage?: string
  triggerSource?: 'model_request' | 'user_pause'
}

export interface EmbeddedBrowserConversationState {
  conversationId: string
  activeTabId: string | null
  tabs: EmbeddedBrowserTab[]
  controlState: EmbeddedBrowserControlState
  controlBanner?: EmbeddedBrowserControlBanner
  canOpenNewTab: boolean
  openTabDisabledReason?: string
  maxTabsPerConversation: number
  globalActiveCount: number
  maxGlobalActive: number
}

export interface EmbeddedBrowserProjection {
  conversationId: string
  available: boolean
  desktopHostOnline: boolean
  viewKind: 'owner' | 'local' | 'dsh_writable' | 'dsh_readonly'
  browserModeLabel: string
  executionCarrier?: EmbeddedBrowserExecutionCarrier
  executionCarrierLabel?: string
  jobId?: string
  displayUrl?: string
  displayHostOnly?: string
  isExternalRedacted?: boolean
  screenshotMediaFile?: string
  screenshotCapturedAt?: string
  canOpenExternal: boolean
  partitionKey?: string
  profileKey?: string
  defaultAssistantId?: string
  defaultAssistantName?: string
}

export interface IdleEmbeddedOriginAllowResult {
  ok: true
  origin: string
  scope: 'session_only' | 'assistant_and_session'
  assistantId: string
  assistantName: string
  alreadyCovered?: boolean
}

export interface DesktopBrowserBridge {
  available: boolean
  getState: (conversationId: string) => Promise<EmbeddedBrowserConversationState | null>
  setViewport: (payload: {
    conversationId: string | null
    visible: boolean
    fullscreen?: boolean
    bounds?: { x: number; y: number; width: number; height: number }
  }) => Promise<EmbeddedBrowserConversationState | null>
  setOcclusion: (payload: {
    occluded: boolean
    conversationId: string | null
  }) => Promise<{ snapshotDataUrl: string | null; masked: boolean }>
  openTab: (payload: {
    conversationId: string
    partitionKey: string
    persistenceKind: 'persistent' | 'ephemeral'
    assistantId?: string
    assistantName?: string
    url?: string
    activate?: boolean
  }) => Promise<{ ok: true; tab: EmbeddedBrowserTab; state: EmbeddedBrowserConversationState } | { ok: false; errorCode: string; error: string }>
  activateTab: (
    conversationId: string,
    tabId: string,
  ) => Promise<{ ok: true; state: EmbeddedBrowserConversationState } | { ok: false; errorCode: string; error: string }>
  closeTab: (
    conversationId: string,
    tabId: string,
  ) => Promise<{ ok: boolean; error?: string; state: EmbeddedBrowserConversationState }>
  navigate: (
    conversationId: string,
    tabId: string,
    url: string,
  ) => Promise<{ ok: boolean; error?: string; state: EmbeddedBrowserConversationState }>
  navCommand: (
    conversationId: string,
    tabId: string,
    command: 'back' | 'forward' | 'reload' | 'stop' | 'toggle_devtools',
  ) => Promise<EmbeddedBrowserConversationState | null>
  openExternalUrl: (url: string) => void
  onStateChanged: (listener: (payload: { conversationId: string; state: EmbeddedBrowserConversationState }) => void) => () => void
  onAutoOpenRequested: (listener: (payload: { conversationId: string; reason: 'prepare' | 'handoff' | 'focus'; tabId?: string }) => void) => () => void
  onEscapePressed: (listener: () => void) => () => void
  onManualInputBlocked: (listener: (payload: { conversationId: string; message: string }) => void) => () => void
}

declare global {
  interface Window {
    yssDesktopBrowser?: DesktopBrowserBridge
  }
}

export function getDesktopBrowserBridge(): DesktopBrowserBridge | null {
  if (typeof window === 'undefined') return null
  return window.yssDesktopBrowser?.available ? window.yssDesktopBrowser : null
}

export function isDesktopEmbeddedBrowserAvailable(): boolean {
  return Boolean(getDesktopBrowserBridge())
}

export async function getEmbeddedBrowserProjection(conversationId: string): Promise<EmbeddedBrowserProjection> {
  return await apiRequest<EmbeddedBrowserProjection>(`/api/bots/${encodeURIComponent(conversationId)}/embedded-browser/projection`)
}

export async function pauseRoundGuiHandoff(
  conversationId: string,
  jobId: string,
  action: 'pause' | 'cancel' = 'pause',
): Promise<{ ok: boolean; message: string; state: 'paused_immediately' | 'pause_pending_atomic_step' | 'resumed' }> {
  return await apiRequest(`/api/bots/${encodeURIComponent(conversationId)}/rounds/${encodeURIComponent(jobId)}/gui-pause-handoff`, {
    method: 'POST',
    body: { action },
  })
}

export async function allowIdleEmbeddedBrowserOrigin(
  conversationId: string,
  body: { origin: string; targetAssistantId?: string; confirmAssistantUpdate?: boolean },
): Promise<IdleEmbeddedOriginAllowResult> {
  return await apiRequest<IdleEmbeddedOriginAllowResult>(
    `/api/bots/${encodeURIComponent(conversationId)}/embedded-browser/origin-allow`,
    {
      method: 'POST',
      body,
    },
  )
}
