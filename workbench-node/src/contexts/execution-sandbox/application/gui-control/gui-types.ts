import type {
  EffectiveGuiControlPolicy,
  GuiApprovalKind,
  GuiEvidenceItemDto,
  GuiEvidenceMediaRefDto,
  GuiHostingMode,
  GuiLeaseHolderSummary,
} from '../../../../protocol/contracts/gui-control.js'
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
  targetUrl?: string
  files?: Array<{ path: string; fileName: string; bytes: number }>
}

export interface GuiApprovalDecision {
  decision: 'approved' | 'denied' | 'invalidated'
  reason?: string
}

export interface GuiRoundTraceHooks {
  onPolicyDenied?: (event: {
    toolName: string
    redlineCode: GuiRedlineCode
    reason: string
    argsSummary: string
  }) => void
  onEvidence?: (item: GuiEvidenceItemDto) => void
  onApprovalState?: (event: {
    kind: GuiApprovalKind
    state: 'waiting' | 'approved' | 'denied' | 'invalidated'
    label: string
    detail: string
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
  policy: EffectiveGuiControlPolicy
  hasBoundValidProject: boolean
  effectiveWorkspaceRoots: readonly string[]
  isWorkspaceStillValid: () => boolean
  reverifyBeforeExecute: () => { ok: true } | { ok: false; reason: string }
  requestApproval: (req: GuiApprovalRequestPayload) => Promise<GuiApprovalDecision>
  traceHooks?: GuiRoundTraceHooks
}

export interface GuiRoundBroker {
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
  cleanup(opts?: { crashed?: boolean }): Promise<void>
}

export interface ActiveGuiRoundRecord {
  jobId: string
  conversationId?: string
  conversationTitle?: string
  assistantId: string
  assistantName?: string
  level: EffectiveGuiControlPolicy['level']
  waitingApproval: boolean
  startedAt: string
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
  releaseNativeLeaseIfOwned: (jobId: string) => void
  releaseRoundLeases: (jobId: string, acquiredProfileKey?: string) => void
  registerActiveRound: (record: ActiveGuiRoundRecord) => void
  deleteActiveRound: (jobId: string) => void
}

export interface GuiRoundContext {
  readonly dataDir: string
  readonly mediaStore: GuiMediaStore
  readonly client: CuaDriverClient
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
  readonly activeRecord: ActiveGuiRoundRecord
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
  ephemeralPreview?: EphemeralPrototypePreviewServer
  recordingActive: boolean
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
  activeBrowserTabs: Array<Record<string, unknown>>
  currentBrowserUrl?: string
  revoked: boolean
  sessionExpired: boolean
  stepCounter: number
  guiCallCount: number
}
