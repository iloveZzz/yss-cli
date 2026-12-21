import { z } from 'zod'
import { wireObject } from '../wire.js'
import type { EmbeddedBrowserExecutionCarrier } from './embedded-browser.js'

export const guiControlLevels = ['G0', 'G1', 'G2', 'G3'] as const
export type BotGuiControlLevel = (typeof guiControlLevels)[number]
export const guiControlLevelSchema = z.enum(guiControlLevels)

export const guiHostingModes = ['standalone', 'embedded'] as const
export type GuiHostingMode = (typeof guiHostingModes)[number]
export const guiHostingModeSchema = z.enum(guiHostingModes)

export const guiVisionModes = ['on_demand', 'disabled'] as const
export type GuiVisionMode = (typeof guiVisionModes)[number]
export const guiVisionModeSchema = z.enum(guiVisionModes)

export const guiBrowserProfileModes = ['isolated_new', 'isolated_named', 'attach_chrome'] as const
export type GuiBrowserProfileMode = (typeof guiBrowserProfileModes)[number]
export const guiBrowserProfileModeSchema = z.enum(guiBrowserProfileModes)

export const guiApprovalKinds = [
  'single_foreground',
  'cross_boundary_upload',
  'human_browser_handoff',
] as const
export type GuiApprovalKind = (typeof guiApprovalKinds)[number]
export const guiApprovalKindSchema = z.enum(guiApprovalKinds)

export const guiHandoffCategories = [
  'login',
  'sso_redirect',
  'captcha_or_mfa',
  'password_field',
] as const
export type GuiHandoffCategory = (typeof guiHandoffCategories)[number]
export const guiHandoffCategorySchema = z.enum(guiHandoffCategories)

export const GUI_HANDOFF_TIMEOUT_MIN_MINUTES = 3
export const GUI_HANDOFF_TIMEOUT_MAX_MINUTES = 30
export const GUI_HANDOFF_TIMEOUT_DEFAULT_MINUTES = 10

export const guiHandoffTimeoutPatchSchema = wireObject({
  timeoutMinutes: z.number().int().min(GUI_HANDOFF_TIMEOUT_MIN_MINUTES).max(GUI_HANDOFF_TIMEOUT_MAX_MINUTES),
})
export type GuiHandoffTimeoutPatch = z.infer<typeof guiHandoffTimeoutPatchSchema>

export const guiNativeAppAllowEntrySchema = wireObject({
  appId: z.string().trim().min(1).max(240),
  label: z.string().trim().max(160).optional(),
  platform: z.enum(['darwin', 'win32', 'linux', 'any']).optional(),
})
export type GuiNativeAppAllowEntry = z.infer<typeof guiNativeAppAllowEntrySchema>

export const assistantGuiControlConfigSchema = wireObject({
  maxLevel: guiControlLevelSchema.default('G0'),
  blockedSites: z.array(z.string().trim().min(1).max(320)).max(64),
  allowProjectPrototypePreview: z.boolean().default(false),
  allowedNativeApps: z.array(guiNativeAppAllowEntrySchema).max(64).default([]),
  allowAttachChrome: z.boolean().optional(),
  browserProfileMode: guiBrowserProfileModeSchema.optional(),
  browserProfileName: z.string().trim().max(80).optional(),
})
export type AssistantGuiControlConfig = z.infer<typeof assistantGuiControlConfigSchema>

export const conversationGuiControlConfigSchema = wireObject({
  level: guiControlLevelSchema.default('G0'),
  allowProjectPrototypePreview: z.boolean().default(false),
  allowedNativeApps: z.array(guiNativeAppAllowEntrySchema).max(64).default([]),
  visionMode: guiVisionModeSchema.default('on_demand'),
  /** Pure session-level key-node local screenshot echo switch (default true, never enters staticBaselineDigest). */
  captureMode: z.enum(['light', 'smart', 'visual']).optional(),
  autoEchoScreenshots: z.boolean().default(true),
  recordTrace: z.boolean().default(false),
  recordVideo: z.boolean().default(false),
  browserProfileMode: guiBrowserProfileModeSchema.optional(),
  browserProfileName: z.string().trim().max(80).optional(),
})
export type ConversationGuiControlConfig = z.infer<typeof conversationGuiControlConfigSchema>

export const guiHostingModePatchSchema = wireObject({
  preferredMode: guiHostingModeSchema,
})
export type GuiHostingModePatch = z.infer<typeof guiHostingModePatchSchema>

export const guiPermissionKinds = ['accessibility', 'screen_recording'] as const
export type GuiPermissionKind = (typeof guiPermissionKinds)[number]
export const guiPermissionKindSchema = z.enum(guiPermissionKinds)

export const guiPermissionOwnerRequestSchema = wireObject({
  expectedAppPath: z.string().min(1).max(4096).optional(),
})

export const guiPermissionGrantRequestSchema = wireObject({
  ...guiPermissionOwnerRequestSchema.shape,
  permission: guiPermissionKindSchema,
  launchGuide: z.boolean().optional(),
  openOnlySettings: z.boolean().optional(),
})
export type GuiPermissionGrantRequest = z.infer<typeof guiPermissionGrantRequestSchema>

export interface GuiPermissionGrantResultDto {
  ok: boolean
  permission: GuiPermissionKind
  platform: string
  activeMode: GuiHostingMode | 'unavailable'
  permissionOwnerLabel: string
  actionTaken: 'opened_system_settings' | 'launched_driver_guide' | 'already_granted' | 'unsupported_platform'
  systemSettingsUrl?: string
  guideRunning?: boolean
  message: string
  status: GuiRuntimeStatusDto
}

export const guiPermissionResetTargets = ['accessibility', 'screen_recording', 'all'] as const
export type GuiPermissionResetTarget = (typeof guiPermissionResetTargets)[number]

export const guiPermissionResetRequestSchema = wireObject({
  ...guiPermissionOwnerRequestSchema.shape,
  permission: z.enum(guiPermissionResetTargets),
  bundleId: z.string().min(1).max(128),
  confirm: z.literal(true),
})
export type GuiPermissionResetRequest = z.infer<typeof guiPermissionResetRequestSchema>

export interface GuiPermissionRevealResultDto {
  ok: boolean
  appPath?: string
  permissionOwnerLabel: string
  message: string
}

export interface GuiPermissionResetResultDto {
  ok: boolean
  permission: GuiPermissionResetTarget
  bundleId: string
  permissionOwnerLabel: string
  resetServices: string[]
  message: string
  status: GuiRuntimeStatusDto
}

export type BrowserAvailability = 'unused' | 'preparing' | 'ready' | 'busy' | 'unavailable' | 'retrying' | 'released'
export interface PendingVerification {
  id: string
  sourceRoundId: string
  target: string
  targetDigest: string
  specId?: string
  scopeVersion?: string
  kind: 'prototype' | 'website' | 'manual'
  reason: string
  status: 'pending' | 'running' | 'passed' | 'failed' | 'stale'
  retryCount: number
  verificationRoundId?: string
  evidence?: string[]
  expectedText?: string
}
export interface BrowserProgress {
  state: BrowserAvailability
  holderConversationId?: string
  items: PendingVerification[]
}

export interface EffectiveGuiControlPolicy {
  level: BotGuiControlLevel
  blockedSites: string[]
  notice?: string
  browserUnavailable?: boolean
  allowProjectPrototypePreview: boolean
  allowedNativeApps: GuiNativeAppAllowEntry[]
  visionMode: GuiVisionMode
  effectiveVisionMode: GuiVisionMode
  visionDowngradeReason?: 'user_disabled' | 'text_only_model'
  captureMode?: ConversationGuiControlConfig['captureMode']
  autoEchoScreenshots: boolean
  recordTrace: boolean
  recordVideo: boolean
  allowAttachChrome?: boolean
  browserProfileMode: GuiBrowserProfileMode
  browserProfileName?: string
  allowlistDigest: string
  /** Optional ephemeral loopback preview origin bound to the current round only. */
  ephemeralPreviewOrigin?: string
}

export interface GuiControlPermissionStatus {
  accessibility: 'granted' | 'denied' | 'unknown'
  screenRecording: 'granted' | 'denied' | 'unknown'
  automation?: 'granted' | 'denied' | 'unknown'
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

export interface GuiRuntimeStatusDto {
  capability: 'gui-control-v1'
  platform: string
  isDesktopHost: boolean
  embeddedAvailable: boolean
  /** True when an Electron desktop embedded browser host is dynamically registered and alive. */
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
  permissions: GuiControlPermissionStatus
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
  handoffTimeoutMinutes: number
  checkedAt: string
  /** Redacted when viewed by DSH readonly. */
  binaryPath?: string
  socketPath?: string
}

export interface GuiMediaStatsDto {
  totalBytes: number
  roundCount: number
  downloadBytes: number
  quotaBytes: number
  usageRatio: number
}

export interface GuiRunningAppDto {
  appId: string
  name: string
  pid?: number
  windowCount?: number
}

export interface GuiEvidenceMediaRefDto {
  mediaId: string
  file: string
  kind: 'before' | 'after' | 'click' | 'capture' | 'download'
  capturedAt: string
  mimeType: string
  visionSent: boolean
}

export interface GuiEvidenceItemDto {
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
  executionCarrier?: EmbeddedBrowserExecutionCarrier
  executionCarrierLabel?: string
  beforeImageFile?: string
  afterImageFile?: string
  clickImageFile?: string
  videoFile?: string
  capturedAt?: string
  mediaRefs?: GuiEvidenceMediaRefDto[]
  downloads?: Array<{
    fileName: string
    bytes: number
    origin?: string
    mediaId?: string
  }>
  recordedPartial?: boolean
  videoInactiveReason?: string
  createdAt: string
}

export function guiControlLevelRank(level: BotGuiControlLevel): number {
  switch (level) {
    case 'G0':
      return 0
    case 'G1':
      return 1
    case 'G2':
      return 2
    case 'G3':
      return 3
  }
}

export function limitGuiControlLevel(
  requested: BotGuiControlLevel,
  ceiling: BotGuiControlLevel,
): BotGuiControlLevel {
  return guiControlLevelRank(requested) <= guiControlLevelRank(ceiling) ? requested : ceiling
}

export function defaultAssistantGuiControlConfig(): AssistantGuiControlConfig {
  return {
    maxLevel: 'G2',
    blockedSites: [],
    browserProfileMode: 'isolated_named',
    browserProfileName: 'default',
    allowAttachChrome: false,
    allowProjectPrototypePreview: false,
    allowedNativeApps: [],
  }
}

// Missing or invalid stored permissions must never turn into a fresh browser grant.
export function disabledAssistantGuiControlConfig(): AssistantGuiControlConfig {
  return { ...defaultAssistantGuiControlConfig(), maxLevel: 'G0' }
}

export function defaultConversationGuiControlConfig(): ConversationGuiControlConfig {
  return {
    level: 'G0',
    allowProjectPrototypePreview: false,
    allowedNativeApps: [],
    visionMode: 'on_demand',
    autoEchoScreenshots: true,
    recordTrace: false,
    recordVideo: false,
  }
}
