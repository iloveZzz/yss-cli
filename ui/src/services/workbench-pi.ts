import { apiRequest } from './workbench'
import type { PiRuntimeStatus } from './workbench-platform'

export type PiPreferredSource = 'external' | 'managed'
export type PiPresetId = 'standard' | 'code-engineering' | 'frontend-e2e' | 'minimal'
export type PiSandboxMode = 'off' | 'required'
export type PiExtensionPolicy = 'none' | 'readonly_only' | 'full'
export type PiExtensionCompatibility = 'workbench_and_terminal' | 'terminal_tui_only' | 'unknown'
export type PiExtensionSafetyClass = 'readonly' | 'potential_write' | 'unknown'

export interface PiWorkbenchConfig {
  preferredSource: PiPreferredSource
  workbenchSkipIds: string[]
  registry: string | null
  proxy: string | null
}

export interface ManagedPiReleaseRecord {
  directory: string
  version: string
  installedAt: string
  source: 'registry' | 'offline_tarball'
}

export interface DiscoveredSharedExtension {
  id: string
  label: string
  kind: 'builtin' | 'package' | 'local_script'
  source: string
  version: string | null
  entryPath: string | null
  compatibility: PiExtensionCompatibility
  safetyClass: PiExtensionSafetyClass
  requiresProjectCwd: boolean
  enabledInSharedSettings: boolean
  skippedByWorkbench: boolean
  readonlyProtected: boolean
  configurable: boolean
}

export interface WebAccessConfigSummary {
  exists: boolean
  provider: string | null
  searxngUrl: string | null
  workflow: string | null
  autoOpenBrowser: boolean
  allowBrowserCookies: boolean
  githubCloneEnabled: boolean
  videoEnabled: boolean
  popupRisk: boolean
  popupRiskReason: string | null
}

export interface SharedExtensionsInspection {
  configDir: string
  builtins: DiscoveredSharedExtension[]
  packages: DiscoveredSharedExtension[]
  localScripts: DiscoveredSharedExtension[]
  mcpConflict: boolean
  mcpControlledByAdapter: boolean
  webAccessConfig: WebAccessConfigSummary
}

export interface PiPrerequisiteStatus {
  bun: { available: boolean; version: string | null; meetsMin: boolean }
  lspServers: Array<{ name: string; available: boolean; language: string }>
}

export type PiOpsJobKind =
  | 'pi_install'
  | 'pi_update'
  | 'pi_rollback'
  | 'preset_install'
  | 'wizard_setup'
  | 'extension_install'
  | 'extension_uninstall'
  | 'extension_update'

export type PiOpsJobStatus = 'running' | 'completed' | 'partial_success' | 'failed' | 'canceled' | 'interrupted'

export interface PiOpsStepStatus {
  id: string
  label: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped'
  detail?: string
}

export interface PiOpsPackageOutcome {
  id: string
  status: 'installed' | 'skipped' | 'failed' | 'removed'
  message?: string
}

export interface PiOpsJobRecord {
  id: string
  kind: PiOpsJobKind
  title: string
  status: PiOpsJobStatus
  startedAt: string
  updatedAt: string
  finishedAt: string | null
  steps: PiOpsStepStatus[]
  packageOutcomes: PiOpsPackageOutcome[]
  logs: string[]
  error: string | null
  piActivatedVersion: string | null
  cancelRequested: boolean
}

export interface PiRuntimeOverview {
  status: PiRuntimeStatus
  installations: {
    envOverride: string | null
    external: { executable: string; version: string | null; compatible: boolean } | null
    managed: {
      version: string
      installedAt: string
      source: 'registry' | 'offline_tarball'
      previous: ManagedPiReleaseRecord | null
    } | null
    preferredSource: PiPreferredSource
    activeSource: 'env' | 'external' | 'managed' | 'none'
    npmAvailable: boolean
    configDir: string | null
  }
  config: PiWorkbenchConfig
  extensions: SharedExtensionsInspection
  unmanagedBuiltins: string[]
  prerequisites: PiPrerequisiteStatus
  activeJob: PiOpsJobRecord | null
  recentJobs: PiOpsJobRecord[]
  recommendedVersion: string
  minCompatibleVersion: string
  hasBlockingBotJobs: boolean
}

export interface PiPresetCatalogItem {
  id: PiPresetId
  label: string
  subtitle: string
  recommended: boolean
  builtins: string[]
  extensions: string[]
  estimatedTimeHint: string
  installedCount: number
  missingExtensions: string[]
  allInstalled: boolean
  blocked: boolean
  blockingReasons: string[]
  warnings: string[]
}

export interface PiCuratedCatalogItem {
  id: string
  packageName: string
  installSpec: string
  recommendedVersion: string
  label: string
  description: string
  tier: 'preset_default' | 'preset_role' | 'advanced' | 'terminal_efficiency'
  compatibility: PiExtensionCompatibility
  safetyClass: PiExtensionSafetyClass
  requiresProjectCwd: boolean
  configurable?: boolean
  conflictsWith?: string[]
  prerequisite?: {
    kind: 'bun_1_4' | 'lsp_servers'
    blocking: boolean
    summary: string
    guidance: string
  }
  installed: boolean
  installedVersion: string | null
}

export interface PiExtensionCatalog {
  builtins: Array<{
    id: string
    label: string
    description: string
    safetyClass: PiExtensionSafetyClass
    defaultEnabled: boolean
  }>
  presets: PiPresetCatalogItem[]
  curated: PiCuratedCatalogItem[]
  prerequisites: PiPrerequisiteStatus
  extensions: SharedExtensionsInspection
}

export interface TurnExtensionDecisionItem {
  id: string
  label: string
  kind: 'builtin' | 'package' | 'local_script'
  safetyClass: PiExtensionSafetyClass
  compatibility: PiExtensionCompatibility
  reasonCode?: string
  reason?: string
}

export interface TurnExtensionPlanPreview {
  sandboxMode: PiSandboxMode
  extensionPolicy: PiExtensionPolicy
  loaded: TurnExtensionDecisionItem[]
  skipped: TurnExtensionDecisionItem[]
  enableBuiltinMcp: boolean
  hasWriteCapableLoaded: boolean
  webAccessPopupSuppressed: boolean
}

export interface PiUpdatesCheckResult {
  checkedAt: string
  registry: string
  pi: {
    currentVersion: string | null
    latestVersion: string | null
    updateAvailable: boolean
    compatible: boolean
    error?: string
  }
  extensions: Array<{
    id: string
    currentVersion: string | null
    latestVersion: string | null
    updateAvailable: boolean
    error?: string
  }>
}

export function classifyPiNotReady(status: {
  available?: boolean
  issue?: string | null
  executable?: string | null
  versionCompatible?: boolean
  credentialsReady?: boolean | null
  message?: string | null
} | null | undefined): 'ready' | 'missing_or_incompatible' | 'credentials' | 'other' {
  if (!status || status.available) return 'ready'
  if (
    status.issue === 'missing_pi' ||
    status.issue === 'version_incompatible' ||
    status.versionCompatible === false ||
    status.executable === null
  ) {
    return 'missing_or_incompatible'
  }
  if (
    status.issue === 'missing_credentials' ||
    status.issue === 'auth_failed' ||
    status.issue === 'model_unavailable' ||
    status.credentialsReady === false
  ) {
    return 'credentials'
  }
  const msg = status.message ?? ''
  if (/未找到\s*Pi|安装\s*Pi|版本不兼容|低于\s*1\.8|需要\s*1\.8/i.test(msg)) return 'missing_or_incompatible'
  if (/\/login|登录|凭证|API\s*Key|模型/i.test(msg)) return 'credentials'
  return 'other'
}

export const getPiOverview = (refresh = false, signal?: AbortSignal) =>
  apiRequest<PiRuntimeOverview>(`/api/runtime/pi${refresh ? '?refresh=1' : ''}`, { signal })

export const getPiExtensionCatalog = (signal?: AbortSignal) =>
  apiRequest<PiExtensionCatalog>('/api/runtime/pi/extensions/catalog', { signal })

export const previewPiTurnExtensions = (
  params: {
    sandboxMode: PiSandboxMode
    extensionPolicy: PiExtensionPolicy
    extensionSkipReason?: string | null
    hasProjectCheckout?: boolean
  },
  signal?: AbortSignal,
) => {
  const query = new URLSearchParams({
    sandboxMode: params.sandboxMode,
    extensionPolicy: params.extensionPolicy,
  })
  if (params.extensionSkipReason) query.set('extensionSkipReason', params.extensionSkipReason)
  if (params.hasProjectCheckout !== undefined) query.set('hasProjectCheckout', params.hasProjectCheckout ? '1' : '0')
  return apiRequest<TurnExtensionPlanPreview>(`/api/runtime/pi/extensions/preview-turn?${query}`, { signal })
}

export const listPiOpsJobs = (signal?: AbortSignal) =>
  apiRequest<{ items: PiOpsJobRecord[] }>('/api/runtime/pi/jobs', { signal })

export const getPiOpsJob = (jobId: string, signal?: AbortSignal) =>
  apiRequest<PiOpsJobRecord>(`/api/runtime/pi/jobs/${encodeURIComponent(jobId)}`, { signal })

export const cancelPiOpsJob = (jobId: string) =>
  apiRequest<PiOpsJobRecord>(`/api/runtime/pi/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', body: {} })

export const checkPiUpdates = (signal?: AbortSignal) =>
  apiRequest<PiUpdatesCheckResult>('/api/runtime/pi/check-updates', { method: 'POST', body: {}, signal })

export const installManagedPi = (body: {
  version?: string | null
  offlineTarballPath?: string | null
  registry?: string | null
  proxy?: string | null
  switchToManaged?: boolean
}) => apiRequest<PiOpsJobRecord>('/api/runtime/pi/install', { method: 'POST', body })

export const updateManagedPi = (body: {
  version?: string | null
  offlineTarballPath?: string | null
  registry?: string | null
  proxy?: string | null
}) => apiRequest<PiOpsJobRecord>('/api/runtime/pi/update', { method: 'POST', body })

export const rollbackManagedPi = () =>
  apiRequest<PiOpsJobRecord>('/api/runtime/pi/rollback', { method: 'POST', body: {} })

export const setPiPreferredSource = (preferredSource: PiPreferredSource) =>
  apiRequest<PiWorkbenchConfig>('/api/runtime/pi/source', { method: 'PATCH', body: { preferredSource } })

export const setPiNetworkConfig = (body: { registry?: string | null; proxy?: string | null }) =>
  apiRequest<PiWorkbenchConfig>('/api/runtime/pi/network', { method: 'PATCH', body })

export const startPiWizard = (body: {
  installManagedPi?: boolean
  piVersion?: string | null
  offlineTarballPath?: string | null
  presetId: PiPresetId
  extensions?: string[]
  registry?: string | null
  proxy?: string | null
}) => apiRequest<PiOpsJobRecord>('/api/runtime/pi/wizard', { method: 'POST', body })

export const installPiPreset = (body: {
  presetId: PiPresetId
  extensions?: string[]
  registry?: string | null
  proxy?: string | null
}) => apiRequest<PiOpsJobRecord>('/api/runtime/pi/extensions/preset', { method: 'POST', body })

export const installPiExtension = (body: {
  sourceType: 'curated' | 'npm' | 'git' | 'local' | 'offline_tgz'
  source: string
  riskAcknowledged?: boolean
  confirmDisableBuiltinMcp?: boolean
  registry?: string | null
  proxy?: string | null
}) => apiRequest<PiOpsJobRecord>('/api/runtime/pi/extensions/install', { method: 'POST', body })

export const uninstallPiExtension = (body: { id: string; restoreBuiltinMcp?: boolean }) =>
  apiRequest<PiOpsJobRecord>('/api/runtime/pi/extensions/uninstall', { method: 'POST', body })

export const updatePiExtension = (id?: string | null) =>
  apiRequest<PiOpsJobRecord>('/api/runtime/pi/extensions/update', { method: 'POST', body: { id: id ?? null } })

export const setPiBuiltinEnabled = (id: string, enabled: boolean) =>
  apiRequest<SharedExtensionsInspection>('/api/runtime/pi/extensions/builtin', { method: 'PATCH', body: { id, enabled } })

export const resolvePiMcpConflict = () =>
  apiRequest<SharedExtensionsInspection>('/api/runtime/pi/extensions/resolve-mcp-conflict', { method: 'POST', body: {} })

export const setPiWorkbenchSkip = (id: string, skipped: boolean) =>
  apiRequest<PiWorkbenchConfig>('/api/runtime/pi/extensions/workbench-skip', { method: 'PATCH', body: { id, skipped } })

export const updatePiWebAccessConfig = (body: {
  provider?: string | null
  searxngUrl?: string | null
  workflow?: 'none' | 'auto-summary' | 'summary-review'
  autoOpenBrowser?: boolean
  allowBrowserCookies?: boolean
  githubCloneEnabled?: boolean
  videoEnabled?: boolean
}) => apiRequest<WebAccessConfigSummary>('/api/runtime/pi/extensions/web-access', { method: 'PATCH', body })

export const applyPiWebAccessSafeDefaults = () =>
  apiRequest<WebAccessConfigSummary>('/api/runtime/pi/extensions/web-access/safe-defaults', { method: 'POST', body: {} })
