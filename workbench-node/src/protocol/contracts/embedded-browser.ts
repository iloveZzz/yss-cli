import { z } from 'zod'
import { wireObject } from '../wire.js'

export const EMBEDDED_BROWSER_MAX_TABS_PER_CONVERSATION = 6
export const EMBEDDED_BROWSER_MAX_GLOBAL_ACTIVE_VIEWS = 6
export const EMBEDDED_BROWSER_IDLE_DISCARD_MS = 15 * 60_000

export const embeddedBrowserExecutionCarriers = [
  'embedded_persistent',
  'embedded_ephemeral',
  'external_isolated',
  'attached_chrome',
] as const
export type EmbeddedBrowserExecutionCarrier = (typeof embeddedBrowserExecutionCarriers)[number]
export const embeddedBrowserExecutionCarrierSchema = z.enum(embeddedBrowserExecutionCarriers)

export const EMBEDDED_BROWSER_CARRIER_LABELS: Record<EmbeddedBrowserExecutionCarrier, string> = {
  embedded_persistent: '内置浏览器（持久化档案）',
  embedded_ephemeral: '内置浏览器（无痕内存）',
  external_isolated: '外部隔离浏览器',
  attached_chrome: '本机 Chrome',
}

export function isEmbeddedBrowserCarrier(carrier?: string | null): boolean {
  return carrier === 'embedded_persistent' || carrier === 'embedded_ephemeral'
}

export const embeddedBrowserControlStates = ['idle', 'bot_driving', 'human_handoff'] as const
export type EmbeddedBrowserControlState = (typeof embeddedBrowserControlStates)[number]

export type EmbeddedBrowserProtectedReason =
  | 'bot_driving'
  | 'waiting_input'
  | 'human_handoff'
  | 'downloading'

export interface EmbeddedBrowserTabDto {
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
  protectedReason?: EmbeddedBrowserProtectedReason
  lastActiveAt: number
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
  devToolsOpen: boolean
  previewExpired?: boolean
  /** In-memory only (zero disk, zero backend upload). */
  discardThumbnailDataUrl?: string
  /** True when tab originated from a previous isolated_new round and is now manual-only. */
  historicalEphemeral?: boolean
}

export interface EmbeddedBrowserControlBannerDto {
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

export interface EmbeddedBrowserConversationStateDto {
  conversationId: string
  activeTabId: string | null
  tabs: EmbeddedBrowserTabDto[]
  controlState: EmbeddedBrowserControlState
  controlBanner?: EmbeddedBrowserControlBannerDto
  canOpenNewTab: boolean
  openTabDisabledReason?: string
  maxTabsPerConversation: number
  globalActiveCount: number
  maxGlobalActive: number
  toastMessage?: string
}

export const embeddedBrowserHostRegistrationSchema = wireObject({
  endpointUrl: z.string().trim().min(1).max(320),
  token: z.string().trim().min(16).max(256),
  instanceId: z.string().trim().min(1).max(160),
  dataDir: z.string().trim().min(1).max(1024),
  desktopPid: z.number().int().positive(),
})
export type EmbeddedBrowserHostRegistration = z.infer<typeof embeddedBrowserHostRegistrationSchema>

export const embeddedBrowserHostUnregisterSchema = wireObject({
  token: z.string().trim().min(16).max(256),
  instanceId: z.string().trim().min(1).max(160),
})
export type EmbeddedBrowserHostUnregister = z.infer<typeof embeddedBrowserHostUnregisterSchema>

export const idleEmbeddedOriginAllowSchema = wireObject({
  origin: z.string().trim().min(1).max(320),
  targetAssistantId: z.string().trim().min(1).max(120).optional(),
  confirmAssistantUpdate: z.boolean().optional(),
})
export type IdleEmbeddedOriginAllowInput = z.infer<typeof idleEmbeddedOriginAllowSchema>

export interface IdleEmbeddedOriginAllowResultDto {
  ok: true
  origin: string
  scope: 'session_only' | 'assistant_and_session'
  assistantId: string
  assistantName: string
  alreadyCovered?: boolean
}

export interface EmbeddedBrowserDegradedProjectionDto {
  conversationId: string
  available: boolean
  desktopHostOnline: boolean
  viewKind: 'owner' | 'local' | 'dsh_writable' | 'dsh_readonly'
  browserModeLabel: string
  executionCarrier?: EmbeddedBrowserExecutionCarrier
  executionCarrierLabel?: string
  jobId?: string
  /** Sanitized URL (redacted to domain/external placeholder per viewKind). */
  displayUrl?: string
  displayHostOnly?: string
  isExternalRedacted?: boolean
  screenshotMediaFile?: string
  screenshotCapturedAt?: string
  canOpenExternal: boolean
}

export type EmbeddedBrowserRpcMethod =
  | 'ping'
  | 'prepare'
  | 'get_browser_state'
  | 'capture_screenshot'
  | 'navigate'
  | 'click'
  | 'type'
  | 'select'
  | 'pointer'
  | 'dialog'
  | 'set_input_files'
  | 'download'
  | 'focus_tab'
  | 'set_control_state'
  | 'probe_handoff'
  | 'release_round'
  | 'clear_partition'
  | 'cleanup_assistant'

export interface EmbeddedBrowserRpcRequest {
  method: EmbeddedBrowserRpcMethod
  params: Record<string, unknown>
}

export interface EmbeddedBrowserRpcResponse {
  ok: boolean
  errorCode?: string
  error?: string
  result?: Record<string, unknown>
}

/**
 * Matches all IPv4/IPv6 loopback & wildcard-local aliases (FR-04.1 / AC-03):
 * localhost, *.localhost, 127.0.0.0/8, 0.0.0.0, ::1, [::1], ::ffff:127.x.x.x, [::ffff:127.x.x.x].
 */
export function isAnyLoopbackHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!host) return false
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '::1' || host === '0.0.0.0' || host === '::' || host === '::ffff:0:0' || host === '::ffff:0.0.0.0') return true
  if (/^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(host)) {
    return true
  }
  if (/^::ffff:127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(host)) {
    return true
  }
  if (/^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(host)) return true
  return false
}

export function normalizeEmbeddedBrowserInputUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return 'about:blank'
  if (trimmed === 'about:blank') return 'about:blank'
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(?::\d+)?(?:\/|$)/i.test(trimmed)) {
    return `http://${trimmed}`
  }
  if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?::\d+)?(?:\/|$)/.test(trimmed)) {
    return `https://${trimmed}`
  }
  return `http://${trimmed}`
}

export type EmbeddedBrowserKernelUrlCheck =
  | { allowed: true; normalizedUrl: string }
  | { allowed: false; code: 'SELF_WORKBENCH_BLOCKED' | 'PROTOCOL_BLOCKED' | 'INVALID_URL'; reason: string }

/**
 * Hard kernel URL guard applied uniformly to BOTH manual user navigation and Bot automation
 * (initial requests, navigations, and 3xx redirects) per FR-04.1 / AC-03.
 */
export function checkEmbeddedBrowserKernelUrl(
  rawUrl: string,
  selfWorkbenchPort: number | null | undefined,
): EmbeddedBrowserKernelUrlCheck {
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed === 'about:blank') {
    return { allowed: true, normalizedUrl: 'about:blank' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { allowed: false, code: 'INVALID_URL', reason: '网址格式无效，请输入合法的 http:// 或 https:// 地址。' }
  }
  const proto = parsed.protocol.toLowerCase()
  if (proto !== 'http:' && proto !== 'https:') {
    return {
      allowed: false,
      code: 'PROTOCOL_BLOCKED',
      reason: `安全拦截：内置浏览器禁止访问 ${proto} 协议，仅允许 http:// 与 https:// 页面。`,
    }
  }
  if (selfWorkbenchPort && selfWorkbenchPort > 0) {
    const portNum = parsed.port
      ? Number.parseInt(parsed.port, 10)
      : (proto === 'https:' ? 443 : 80)
    if (portNum === selfWorkbenchPort && isAnyLoopbackHost(parsed.hostname)) {
      return {
        allowed: false,
        code: 'SELF_WORKBENCH_BLOCKED',
        reason: '安全拦截：内置浏览器禁止访问当前工作台宿主自身端口（含全部本机回环别名与重定向）。',
      }
    }
  }
  return { allowed: true, normalizedUrl: parsed.href }
}
