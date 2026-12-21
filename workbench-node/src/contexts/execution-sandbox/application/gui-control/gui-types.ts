import type {
  BrowserProgress,
  EffectiveGuiControlPolicy,
  GuiApprovalKind,
  GuiBrowserProfileMode,
  GuiEvidenceItemDto,
  GuiEvidenceMediaRefDto,
  GuiHandoffCategory,
  GuiHostingMode,
  GuiLeaseHolderSummary,
} from '../../../../protocol/contracts/gui-control.js'
import type { EmbeddedBrowserExecutionCarrier } from '../../../../protocol/contracts/embedded-browser.js'
import type { EmbeddedBrowserBridge } from '../../infrastructure/embedded-browser-bridge.js'
import type {
  AppIdentityInput,
  GuiRedlineCode,
  SelfIdentityContext,
} from '../../domain/gui-control-policy.js'
import type {
  CuaDriverClient,
  CuaToolCallContentItem,
  CuaToolCallResult,
} from '../../infrastructure/cua-client.js'
import type { EphemeralPrototypePreviewServer } from '../../infrastructure/gui-prototype-preview.js'
import type { GuiMediaStore } from '../../../capability-tools/index.js'

export interface GuiToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface GuiApprovalRequestPayload {
  kind: GuiApprovalKind
  toolName: string
  reason: string
  summary: string
  assistantName?: string
  targetAppName?: string
  targetAppId?: string
  targetWindowTitle?: string
  targetWindowId?: string
  actionDigest?: string
  targetUrl?: string
  files?: Array<{ path: string; fileName: string; bytes: number }>
  handoffCategory?: GuiHandoffCategory
  browserMode?: GuiBrowserProfileMode
  profileName?: string
  persistenceLabel?: string
  sanitizedUrl?: string
  userActionHint?: string
  thumbnailMediaFile?: string
  expiresAt?: string
  recheckNotice?: string
  recheckNoticeRedacted?: string
  recordingSealedNote?: string
  executionCarrier?: EmbeddedBrowserExecutionCarrier
  triggerSource?: 'model_request' | 'user_pause'
}

export interface GuiApprovalDecision {
  mobile?: {
    recheck: () => void
    settle: (approved: boolean, detail: string) => void
  }
  decision: 'approved' | 'denied' | 'invalidated' | 'timed_out'
  reason?: string
}

export interface GuiHandoffWaitHandle {
  requestId: string
  waitForAnswer: () => Promise<GuiApprovalDecision>
  reopenPending: (notice: string, noticeRedacted: string) => void
  settleFinal: (
    status: 'approved' | 'denied' | 'invalidated' | 'timed_out',
    detail: string,
    recordingNote?: string,
  ) => void
}

export interface GuiRoundTraceHooks {
  onBrowserProgress?: (state: BrowserProgress) => void
  onPolicyDenied?: (event: {
    toolName: string
    redlineCode: GuiRedlineCode
    reason: string
    argsSummary: string
  }) => void
  onEvidence?: (item: GuiEvidenceItemDto) => void
  onApprovalState?: (event: {
    kind: GuiApprovalKind
    state: 'waiting' | 'approved' | 'denied' | 'invalidated' | 'timed_out'
    label: string
    detail: string
  }) => void
  onRuntimePermissionLost?: (event: {
    toolName: string
    reason: string
    activeMode: GuiHostingMode
    permissionOwnerLabel?: string
  }) => void
}

export interface GuiRoundBrokerParams {
  jobId: string
  conversationId?: string
  conversationTitle?: string
  channelId?: string
  assistantId: string
  assistantName?: string
  scopeId: string
  checkoutRoot?: string
  allowViteLaunch?: boolean
  verificationOnly?: boolean
  checkRetryAccess?: () => Promise<void>
  policy: EffectiveGuiControlPolicy
  hasBoundValidProject: boolean
  effectiveWorkspaceRoots: readonly string[]
  isWorkspaceStillValid: () => boolean
  reverifyBeforeExecute: () => { ok: true } | { ok: false; reason: string }
  requestApproval: (req: GuiApprovalRequestPayload) => Promise<GuiApprovalDecision>
  beginHandoffWait?: (req: GuiApprovalRequestPayload, timeoutMs: number) => GuiHandoffWaitHandle
  onFatalHostDisconnect?: (reason: string) => void
  traceHooks?: GuiRoundTraceHooks
}

export interface GuiRoundBroker {
  readonly browserProgress?: BrowserProgress
  readonly jobId: string
  readonly sessionTag: string
  readonly policy: EffectiveGuiControlPolicy
  readonly toolDefinitions: readonly GuiToolDefinition[]
  readonly ephemeralPreviewOrigin?: string
  readonly recordingActive: boolean
  readonly videoInactiveReason?: string
  readonly downloadsDir: string
  readonly stagingDir: string
  registerStagedFile(filePath: string): void
  invokeTool(toolName: string, args: Record<string, unknown>, toolCallId?: string): Promise<CuaToolCallResult>
  cleanup(opts?: { crashed?: boolean; switching?: boolean }): Promise<void>
}

export interface ActiveGuiRoundRecord {
  jobId: string
  conversationId?: string
  conversationTitle?: string
  assistantId: string
  assistantName?: string
  level: EffectiveGuiControlPolicy['level']
  readonly waitingApproval: boolean
  readonly executionCarrier?: EmbeddedBrowserExecutionCarrier
  readonly startedAt: string
  focusBrowser?: () => Promise<{ ok: boolean; message: string }>
  requestUserPauseHandoff?: (
    action?: 'pause' | 'cancel',
  ) => Promise<{ ok: boolean; message: string; state: 'paused_immediately' | 'pause_pending_atomic_step' | 'resumed' }>
  cleanup: (opts?: { crashed?: boolean }) => Promise<void>
}

export interface FileToctouSnapshot {
  requestedPath: string
  resolvedPath: string
  dev: number
  ino: number
  size: number
  mtimeMs: number
  sha256: string
}

export interface GuiFilteredFramesResult {
  content: CuaToolCallContentItem[]
  visionSent: boolean
  visionReason?: string
  savedFrame?: string
  clickFrame?: string
  capturedAt?: string
  mediaRefs: GuiEvidenceMediaRefDto[]
}

export interface GuiRoundLeaseHooks {
  acquireNativeDesktopLease: (
    params: GuiRoundBrokerParams,
  ) => { ok: true } | { ok: false; message: string; holder: GuiLeaseHolderSummary }
  setNativeLeaseWaitingApproval: (jobId: string, waiting: boolean) => void
  setRoundLeaseWaitingState: (
    jobId: string,
    waiting: boolean,
    reason?: 'approval' | 'handoff',
    expiresAt?: string,
  ) => void
  releaseNativeLeaseIfOwned: (jobId: string) => void
  releaseRecorderLeaseIfOwned: (jobId: string) => void
  tryReacquireRecorderLease: (
    mode: GuiHostingMode,
    params: GuiRoundBrokerParams,
    recordVideo: boolean,
  ) => Promise<{ ok: true } | { ok: false; message: string }>
  getHandoffTimeoutMinutes: () => number
  releaseRoundLeases: (jobId: string, acquiredProfileKey?: string) => void
  registerActiveRound: (record: ActiveGuiRoundRecord) => void
  deleteActiveRound: (jobId: string) => void
}

export interface GuiRoundContext {
  readonly dataDir: string
  readonly mediaStore: GuiMediaStore
  readonly client: CuaDriverClient
  readonly embeddedBridge?: EmbeddedBrowserBridge
  readonly useEmbeddedBrowser: boolean
  readonly skipCuaDriver: boolean
  readonly params: GuiRoundBrokerParams
  readonly activeMode: GuiHostingMode
  readonly boundGeneration: number
  readonly effectivePolicy: EffectiveGuiControlPolicy
  readonly sessionTag: string
  readonly roundDir: string
  readonly downloadsDir: string
  readonly roundStagingDir: string
  readonly roundStagingFiles: Set<string>
  readonly acquiredNative: boolean
  readonly acquiredProfileKey?: string
  readonly acquiredDriverProfileName?: string
  readonly activeRecord: ActiveGuiRoundRecord & { waitingApproval: boolean; executionCarrier?: EmbeddedBrowserExecutionCarrier }
  readonly leases: GuiRoundLeaseHooks
  readonly getSelfWorkbenchPort: () => number | null
  readonly getSelfIdentityContext: () => SelfIdentityContext
  readonly getDriverKernelEnforcesManifest: () => boolean
  readonly emitPolicyDenied: (
    toolName: string,
    redlineCode: GuiRedlineCode,
    reason: string,
    args: Record<string, unknown>,
  ) => void

  // Mutable per-round runtime state
  review?: import('./browser-observation.js').PreviewReview
  snapshot?: import('./browser-observation.js').Snapshot
  lastPageRevision?: string
  captureChoice?: 'light'|'smart'|'visual'
  lastCheckpoint?: string
  archivedShots?: Map<string, string>
  consecutiveReads?: number
  step?: { scenario: string; id: string; silent: boolean; checkpoint?: boolean; started: number; revision?: string; count?: number; missingFrame?: boolean }
  handoffEpoch?: number
  prototype?: { url: string; tabId?: string; valid: () => boolean; verify?: () => Promise<boolean>; release?: () => void }
  batchActive?: boolean
  ephemeralPreview?: EphemeralPrototypePreviewServer
  recordingActive: boolean
  recordingSegmentIndex: number
  activeRecordingDir: string
  videoInactiveReason?: string
  readonly knownWindows: Map<string, AppIdentityInput & { isIsolatedBrowser?: boolean }>
  readonly knownAppsByPid: Map<number, { appId: string; name: string }>
  readonly backgroundUnavailableWindows: Set<string>
  browserOpened: boolean
  attachedExistingChrome: boolean
  activeBrowserPid?: number
  activeBrowserWindowId?: number | string
  activeBrowserTargetId?: string
  activeBrowserTabId?: string
  activeBrowserPartitionKey?: string
  executionCarrier?: EmbeddedBrowserExecutionCarrier
  userPauseRequested?: boolean
  inFlightEmbeddedTool?: boolean
  activeBrowserTabs: Array<Record<string, unknown>>
  readonly observedBrowserRefs: Map<string, { role?: string; name?: string; secure?: boolean }>
  currentBrowserUrl?: string
  lastSafeBusinessUrl?: string
  lastSafeBusinessThumbnail?: string
  handoffCount: number
  revoked: boolean
  sessionExpired: boolean
  stepCounter: number
  guiCallCount: number
  releaseBrowserAndLeases: () => Promise<void>
}
