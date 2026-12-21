import { apiRequest } from './workbench'

export const guiControlLevels = ['G0', 'G1', 'G2', 'G3'] as const
export type BotGuiControlLevel = (typeof guiControlLevels)[number]
export type GuiHostingMode = 'standalone' | 'embedded'
export type GuiPermissionKind = 'accessibility' | 'screen_recording'
export type GuiVisionMode = 'on_demand' | 'disabled'
export type GuiBrowserProfileMode = 'isolated_new' | 'isolated_named' | 'attach_chrome'
export type GuiApprovalKind = 'single_foreground' | 'cross_boundary_upload' | 'human_browser_handoff'
export type GuiHandoffCategory = 'login' | 'sso_redirect' | 'captcha_or_mfa' | 'password_field'

export const guiHandoffCategoryLabels: Record<GuiHandoffCategory, string> = {
  login: '登录认证',
  sso_redirect: 'SSO 跳转',
  captcha_or_mfa: '验证码或二次验证',
  password_field: '密码框人工输入',
}

export const guiBrowserProfileModeLabels: Record<GuiBrowserProfileMode, string> = {
  isolated_named: '隔离持久化档案（推荐）',
  isolated_new: '每次全新隔离',
  attach_chrome: '附着本机运行中的 Chrome',
}

export const guiDesktopBrowserProfileModeLabels: Record<GuiBrowserProfileMode, string> = {
  isolated_named: '内置浏览器 · 持久化档案（推荐）',
  isolated_new: '内置浏览器 · 每次全新无痕',
  attach_chrome: '附着本机运行中的 Chrome',
}

export function getGuiBrowserProfileModeLabels(isDesktopEmbedded: boolean): Record<GuiBrowserProfileMode, string> {
  return isDesktopEmbedded ? guiDesktopBrowserProfileModeLabels : guiBrowserProfileModeLabels
}

export interface GuiNativeAppAllowEntry {
  appId: string
  label?: string
  platform?: 'darwin' | 'win32' | 'linux' | 'any'
}

export interface AssistantGuiControlConfig {
  maxLevel: BotGuiControlLevel
  blockedSites: string[]
  allowProjectPrototypePreview: boolean
  allowedNativeApps: GuiNativeAppAllowEntry[]
  allowAttachChrome?: boolean
  browserProfileMode?: GuiBrowserProfileMode
  browserProfileName?: string
}

export interface ConversationGuiControlConfig {
  level: BotGuiControlLevel
  allowProjectPrototypePreview: boolean
  allowedNativeApps: GuiNativeAppAllowEntry[]
  visionMode: GuiVisionMode
  captureMode?: 'light' | 'smart' | 'visual'
  autoEchoScreenshots?: boolean
  recordTrace: boolean
  recordVideo: boolean
  browserProfileMode?: GuiBrowserProfileMode
  browserProfileName?: string
}

export interface GuiLeaseHolderSummary {
  leaseKind: 'native_desktop' | 'recorder' | 'isolated_named' | 'attach_chrome'
  holderType: 'workbench_round' | 'external_client'
  jobId?: string
  conversationId?: string
  conversationTitle?: string
  assistantId?: string
  assistantName?: string
  waitingApproval?: boolean
  waitingReason?: 'approval' | 'handoff'
  handoffExpiresAt?: string
  profileKey?: string
  recordVideo?: boolean
  acquiredAt: string
}

export interface GuiIsolatedProfileSummary {
  profileKey: string
  assistantId: string
  scopeId: string
  profileName: string
  lastUsedAt?: string
  bytes?: number
}

export interface GuiRuntimeStatus {
  capability: 'gui-control-v1'
  platform: string
  isDesktopHost: boolean
  embeddedAvailable: boolean
  embeddedBrowserAvailable?: boolean
  preferredMode: GuiHostingMode
  activeMode: GuiHostingMode | 'unavailable'
  installed: boolean
  version?: string
  minRequiredVersion: string
  versionCompatible: boolean
  daemonRunning: boolean
  daemonGeneration: number
  attribution: 'host' | 'standalone' | 'mismatch' | 'unknown'
  permissionOwnerLabel: string
  permissionOwnerBundleId?: string
  permissionOwnerAppPath?: string
  isAdhocSigned: boolean
  adhocSignatureWarning?: string
  permissions: {
    accessibility: 'granted' | 'denied' | 'unknown'
    screenRecording: 'granted' | 'denied' | 'unknown'
    automation?: 'granted' | 'denied' | 'unknown'
  }
  ready: boolean
  issues: Array<{
    code: string
    severity: 'error' | 'warning'
    message: string
    remediation?: string
  }>
  canSwitchMode: boolean
  modeLockReason?: string
  activeLeases: GuiLeaseHolderSummary[]
  isolatedProfiles: GuiIsolatedProfileSummary[]
  handoffTimeoutMinutes?: number
  checkedAt: string
  binaryPath?: string
  socketPath?: string
}

export interface GuiPermissionGrantResult {
  ok: boolean
  permission: GuiPermissionKind
  platform: string
  activeMode: GuiHostingMode | 'unavailable'
  permissionOwnerLabel: string
  actionTaken: 'opened_system_settings' | 'launched_driver_guide' | 'already_granted' | 'unsupported_platform'
  systemSettingsUrl?: string
  guideRunning?: boolean
  message: string
  status: GuiRuntimeStatus
}

export interface GuiMediaStats {
  totalBytes: number
  roundCount: number
  downloadBytes: number
  quotaBytes: number
  usageRatio: number
}

export interface GuiRunningApp {
  appId: string
  name: string
  pid?: number
  windowCount?: number
}

export interface GuiEvidenceMediaRef {
  mediaId: string
  file: string
  kind: 'before' | 'after' | 'click' | 'capture' | 'download'
  mimeType: string
  visionSent: boolean
  capturedAt?: string
  at?: number
}

export interface GuiEvidenceItem {
  at?: number
  capturedAt?: string
  id: string
  jobId: string
  stepId?: string
  stepCount?: number
  toolCallId?: string
  toolName: string
  actionSummary: string
  outcome: 'confirmed' | 'partial' | 'unverifiable' | 'suspected_noop' | 'refused'
  route?: 'semantic' | 'pixel' | 'browser_dom' | 'single_foreground' | 'policy_denied'
  visionSent?: boolean
  visionReason?: string
  captureMode?: 'light' | 'smart' | 'visual' | 'trace'
  observation?: 'verified' | 'missing'
  revision?: string
  actionExecuted?: boolean
  clickPoint?: { x: number; y: number }
  timingsMs?: Record<string, number>
  scenario?: string
  assertion?: 'passed' | 'failed' | 'unverified'
  detail?: string
  redlineCode?: string
  beforeImageFile?: string
  afterImageFile?: string
  clickImageFile?: string
  videoFile?: string
  mediaRefs?: GuiEvidenceMediaRef[]
  downloads?: Array<{ fileName: string; bytes: number; origin?: string; mediaId?: string }>
  recordedPartial?: boolean
  videoInactiveReason?: string
  mediaHiddenForReadonly?: boolean
  executionCarrier?: 'embedded_persistent' | 'embedded_ephemeral' | 'external_isolated' | 'attached_chrome'
  executionCarrierLabel?: string
  createdAt?: string
}

export const guiControlLevelLabels: Record<BotGuiControlLevel, string> = {
  G0: 'G0 · 关闭',
  G1: 'G1 · 白名单原生应用只读观测',
  G2: 'G2 · 隔离浏览器受控操作',
  G3: 'G3 · 白名单原生应用后台控制',
}

export const guiControlLevelShortLabels: Record<BotGuiControlLevel, string> = {
  G0: 'G0 关闭',
  G1: 'G1 只读观测',
  G2: 'G2 隔离浏览器',
  G3: 'G3 原生后台控制',
}

export const guiControlLevelDescriptions: Record<BotGuiControlLevel, string> = {
  G0: '关闭桌面与浏览器控制，不暴露任何 GUI 工具，不占用桌面租约。',
  G1: '须登记至少 1 项原生应用白名单；仅允许只读观测白名单应用窗口，禁止任何点击、输入或浏览器操作。',
  G2: '默认使用内置隔离浏览器，可访问未被限制的 HTTP 和 HTTPS 网站。默认不访问本机应用。',
  G3: '在 G2 基础上将白名单原生应用升级为后台无感操控（默认不抢焦点），单次切前台与跨边界上传须经本机原轮审批。',
}

export function guiControlLevelRank(level: BotGuiControlLevel): number {
  return guiControlLevels.indexOf(level)
}

export function defaultAssistantGuiControl(): AssistantGuiControlConfig {
  return {
    maxLevel: 'G2',
    blockedSites: [],
    allowAttachChrome: false,
    browserProfileMode: 'isolated_named',
    browserProfileName: 'default',
    allowProjectPrototypePreview: false,
    allowedNativeApps: [],
  }
}

export function defaultConversationGuiControl(assistant?: AssistantGuiControlConfig): ConversationGuiControlConfig {
  return {
    level: assistant?.maxLevel ?? 'G0',
    allowProjectPrototypePreview: assistant?.allowProjectPrototypePreview ?? false,
    allowedNativeApps: assistant?.allowedNativeApps.map(app => ({ ...app })) ?? [],
    browserProfileMode: assistant?.browserProfileMode,
    browserProfileName: assistant?.browserProfileName,
    visionMode: 'on_demand',
    autoEchoScreenshots: true,
    recordTrace: false,
    recordVideo: false,
  }
}

export function canGuideCuaPermissions(status: GuiRuntimeStatus | null) {
  return Boolean(status?.platform === 'darwin' && status.versionCompatible && status.permissionOwnerAppPath &&
    status.permissionOwnerBundleId && (status.activeMode === 'standalone' ? status.attribution === 'standalone' :
      status.activeMode === 'embedded' && status.attribution === 'host'))
}

export const getCuaRuntimeStatus = (refresh = false, signal?: AbortSignal) =>
  apiRequest<GuiRuntimeStatus>(`/api/runtime/cua${refresh ? '?refresh=1' : ''}`, { signal })

export const setCuaHostingMode = (preferredMode: GuiHostingMode) =>
  apiRequest<GuiRuntimeStatus>('/api/runtime/cua/mode', { body: { preferredMode } })

export const setCuaHandoffTimeout = (timeoutMinutes: number) =>
  apiRequest<GuiRuntimeStatus>('/api/runtime/cua/handoff-timeout', { body: { timeoutMinutes } })

export const focusRoundGuiBrowser = (conversationId: string, jobId: string) =>
  apiRequest<{ ok: boolean; message: string }>(
    `/api/bots/${encodeURIComponent(conversationId)}/rounds/${encodeURIComponent(jobId)}/gui-focus`,
    { body: {} },
  )

export const restartEmbeddedCuaDaemon = () =>
  apiRequest<GuiRuntimeStatus>('/api/runtime/cua/restart', { body: {} })

export type GuiPermissionResetTarget = 'accessibility' | 'screen_recording' | 'all'

export interface GuiPermissionRevealResult {
  ok: boolean
  appPath?: string
  permissionOwnerLabel: string
  message: string
}

export interface GuiPermissionResetResult {
  ok: boolean
  permission: GuiPermissionResetTarget
  bundleId: string
  permissionOwnerLabel: string
  resetServices: string[]
  message: string
  status: GuiRuntimeStatus
}

export const requestCuaPermissionGrant = (
  permission: GuiPermissionKind,
  options: { expectedAppPath?: string; launchGuide?: boolean; openOnlySettings?: boolean },
) =>
  apiRequest<GuiPermissionGrantResult>('/api/runtime/cua/permissions/grant', {
    body: { permission, ...options },
  })

export const revealCuaOwnerInFinder = (expectedAppPath: string) =>
  apiRequest<GuiPermissionRevealResult>('/api/runtime/cua/permissions/reveal-app', { body: { expectedAppPath } })

export const resetCuaOwnerTcc = (permission: GuiPermissionResetTarget, bundleId: string, expectedAppPath: string) =>
  apiRequest<GuiPermissionResetResult>('/api/runtime/cua/permissions/reset', {
    body: { permission, bundleId, expectedAppPath, confirm: true },
  })

export async function requestDesktopEmbeddedMacPermission(
  permission: GuiPermissionKind,
): Promise<{ ok: boolean; systemSettingsUrl?: string; accessibilityTrusted?: boolean; error?: string } | null> {
  const bridge = (
    window as Window & {
      yssDesktopNavigation?: {
        requestMacPermission?: (
          perm: GuiPermissionKind,
        ) => Promise<{ ok: boolean; systemSettingsUrl?: string; accessibilityTrusted?: boolean; error?: string }>
      }
    }
  ).yssDesktopNavigation
  if (!bridge?.requestMacPermission) return null
  return await bridge.requestMacPermission(permission)
}

export async function controlDesktopEmbeddedCua(
  action: 'ensure_started' | 'restart' | 'stop',
): Promise<{ ok: boolean; error?: string } | null> {
  const bridge = (
    window as Window & {
      yssDesktopNavigation?: {
        controlEmbeddedCua?: (action: 'ensure_started' | 'restart' | 'stop') => Promise<{ ok: boolean; error?: string }>
      }
    }
  ).yssDesktopNavigation
  if (!bridge?.controlEmbeddedCua) return null
  return await bridge.controlEmbeddedCua(action)
}

export function hasDesktopCuaPermissionGuide(): boolean {
  const bridge = (
    window as Window & {
      yssDesktopNavigation?: {
        openCuaPermissionGuide?: (permission: GuiPermissionKind) => Promise<{ ok: boolean; error?: string }>
      }
    }
  ).yssDesktopNavigation
  return Boolean(bridge?.openCuaPermissionGuide)
}

export async function openDesktopCuaPermissionGuide(
  permission: GuiPermissionKind,
  expectedAppPath?: string,
): Promise<{ ok: boolean; error?: string } | null> {
  const bridge = (
    window as Window & {
      yssDesktopNavigation?: {
        openCuaPermissionGuide?: (permission: GuiPermissionKind, expectedAppPath?: string) => Promise<{ ok: boolean; error?: string }>
      }
    }
  ).yssDesktopNavigation
  if (!bridge?.openCuaPermissionGuide) return null
  return await bridge.openCuaPermissionGuide(permission, expectedAppPath)
}

export function onDesktopCuaStatusChanged(listener: () => void): () => void {
  const bridge = (
    window as Window & {
      yssDesktopNavigation?: {
        onCuaStatusChanged?: (cb: () => void) => () => void
      }
    }
  ).yssDesktopNavigation
  if (!bridge?.onCuaStatusChanged) return () => {}
  return bridge.onCuaStatusChanged(listener)
}

export const clearCuaIsolatedProfile = (profileKey: string) =>
  apiRequest<{ ok: boolean; cleared: boolean; profileKey: string }>(
    `/api/runtime/cua/profiles/${encodeURIComponent(profileKey)}/clear`,
    { body: {} },
  )

export const listCuaRunningApps = (signal?: AbortSignal) =>
  apiRequest<{ available: boolean; apps: GuiRunningApp[]; error?: string }>('/api/runtime/cua/running-apps', { signal })

export const getGuiMediaStats = (signal?: AbortSignal) =>
  apiRequest<GuiMediaStats>('/api/storage/gui-media/stats', { signal })

export const purgeGuiMedia = () =>
  apiRequest<{ removedRounds: number; freedBytes: number }>('/api/storage/gui-media/purge', { body: {} })

export function guiMediaAssetUrl(conversationId: string, jobId: string, file: string): string {
  return `/api/bots/${encodeURIComponent(conversationId)}/rounds/${encodeURIComponent(jobId)}/gui-media?file=${encodeURIComponent(file)}`
}
