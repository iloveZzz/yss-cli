import { assertAgentHost } from './agent-policy.js'
import { WorkbenchError } from '../../protocol.js'
import type { EditServerHandle } from './shared/edit-server.js'

/**
 * Active agent runtime host identifiers. Protocol-agnostic port contract reserves
 * future extension points (e.g., standard Zed ACP / Claude Code / Codex in Phase 3).
 */
export type AgentHostKind = 'pi' | 'dsh'
export type ActiveAgentHostId = AgentHostKind
export type AgentSandboxMode = 'off' | 'required'
export type AgentExtensionPolicy = 'none' | 'readonly_only' | 'full'
export type PiRuntimeSourceKind = 'env' | 'external' | 'managed' | 'none'

export type AgentLifecycleState = 'initializing' | 'idle' | 'running' | 'error' | 'closed'

export type AgentErrorCategory =
  | 'host_missing'
  | 'platform_unsupported'
  | 'auth_or_connection_failed'
  | 'canceled'
  | 'execution_failed'

export interface NormalizedAgentError {
  readonly category: AgentErrorCategory
  readonly retryable: boolean
  readonly message: string
}

export interface AgentModelImageLimits {
  readonly minEdge?: number
  readonly maxAspectRatio?: number
  readonly maxPerMessage?: number
  readonly maxPerRequest?: number
  readonly resize?: {
    readonly maxDimension?: number
    readonly maxBytes?: number
  }
}

export interface AgentModelSpec {
  readonly provider: string
  readonly id: string
  readonly displayName?: string
  readonly reasoning?: boolean
  readonly levels?: readonly string[]
  readonly custom?: boolean
  readonly input?: readonly ('text' | 'image')[]
  readonly vision?: 'supported' | 'text_only' | 'unknown'
  readonly contextWindow?: number
  readonly inputLimits?: {
    readonly maxRequestBytes?: number
    readonly images?: AgentModelImageLimits
  }
}

export interface AgentCapabilityBadge {
  readonly state: 'available' | 'blocked' | 'unsupported'
  readonly reason: string | null
  readonly reasonCode?: string | null
  readonly isolation: 'piTools' | 'offline' | 'none'
}

export interface AgentRuntimeStatus {
  readonly host: string
  readonly available: boolean
  readonly supportsUserImages?: boolean
  readonly userImagesBlockedReason?: string | null
  readonly lifecycleState: AgentLifecycleState
  readonly errorCategory: AgentErrorCategory | null
  readonly legacyReadOnly: boolean
  readonly identity?: string | null
  readonly version: string | null
  readonly versionCompatible?: boolean
  readonly source?: PiRuntimeSourceKind
  readonly executable: string | null
  readonly nodeExecutable?: string | null
  readonly configDir?: string | null
  readonly model: { readonly provider: string, readonly id: string } | null
  /** False when discovery only suggested a candidate or could not verify the configured default. */
  readonly defaultModelConfirmed?: boolean
  readonly thinkingLevels: readonly string[]
  readonly thinkingLevel: string | null
  readonly contextWindow?: number | null
  readonly credentialsReady?: boolean | null
  readonly controlledToolsReady?: boolean
  readonly sandboxReady?: boolean
  readonly sandboxMessage?: string | null
  readonly hostCommandsSupported?: boolean
  readonly hostCommandsReady?: boolean
  readonly hostCommandsMessage?: string | null
  readonly capabilities?: {
    readonly pi: AgentCapabilityBadge
    readonly sandbox: AgentCapabilityBadge
    readonly hostCommands: AgentCapabilityBadge
  }
  readonly unknownPlugins?: readonly string[]
  readonly isolationWarning?: string | null
  readonly issue: string | null
  readonly message: string | null
}

export interface AgentProbeInput {
  readonly dataDir: string
  readonly force?: boolean
  readonly selectedModel?: { readonly provider: string, readonly id: string } | null
  readonly signal?: AbortSignal
}

export type RuntimeProbeInput = AgentProbeInput

export interface AgentModelListInput {
  readonly dataDir: string
  readonly force?: boolean
  readonly signal?: AbortSignal
}

export type RuntimeModelListInput = AgentModelListInput

export interface AgentProbeResult {
  readonly status: AgentRuntimeStatus
  readonly models: readonly AgentModelSpec[]
  readonly runtimeIdentity: string | null
  readonly unknownPlugins?: readonly string[]
  readonly autoDisabledUnknown?: readonly string[]
  readonly isolationWarning?: string | null
  readonly credentialsJson?: string | null
  readonly profileDir?: string | null
  readonly loopbackPort?: number | null
  readonly hasAccountAuth?: boolean
}

export type NormalizedProbeResult<S extends AgentRuntimeStatus = AgentRuntimeStatus> = {
  readonly status: S
  readonly models: readonly AgentModelSpec[]
  readonly runtimeIdentity?: string | null
  readonly unknownPlugins?: readonly string[]
  readonly autoDisabledUnknown?: readonly string[]
  readonly isolationWarning?: string | null
  readonly hasAccountAuth?: boolean
}

export interface NormalizedModelListResult {
  readonly host: string
  readonly models: readonly AgentModelSpec[]
  readonly errorCategory: AgentErrorCategory | null
  readonly legacyReadOnly: boolean
  readonly message?: string
}

export type AgentModelRole = 'chat' | 'delivery' | 'triage' | 'review' | 'pilot' | 'setup'
export type AgentCanonicalTool =
  | 'run_subagent'
  | 'home_workspace'
  | 'channel_home'
  | 'list_files'
  | 'read'
  | 'search'
  | 'grep'
  | 'edit'
  | 'write'
  | 'search_memory_and_history'
  | 'read_project_wiki'
  | 'read_skill'
  | 'git_status' | 'git_diff' | 'git_commit' | 'git_push'
export type AgentToolHintMode =
  | 'delivery_readonly'
  | 'delivery_writable'
  | 'delivery_search_readonly'
  | 'mandate_implement'
  | 'mandate_subturn'
  | 'mandate_review'

export interface SessionPrepareInput {
  readonly dataDir?: string
  readonly model?: { provider: string, id: string } | null
  readonly sessionsDir: string
  readonly sessionId?: string | null
  readonly sessionFile?: string | null
  readonly sessionRef?: string | null
}

export interface PreparedSessionHandle {
  readonly host: AgentHostKind
  readonly available: boolean
  readonly sessionRef: string | null
  readonly sessionId: string | null
  readonly sessionFile: string | null
}

export interface AgentTurnConfiguration {
  readonly host: AgentHostKind
  readonly provider: string
  readonly model: string
  readonly version: string
  readonly thinkingLevel: string | null
  readonly readOnly: boolean
  readonly sandboxMode?: AgentSandboxMode
  readonly extensionPolicy?: AgentExtensionPolicy
  readonly runtimeIdentity: string
}

export type MemoryAnalysisPurpose = 'memory-distill' | 'memory-tidy'

export interface AgentTurnRequest {
  /** Only supplied by a live, read-only, pre-measured review. */
  readonly reviewSchema?: Record<string,unknown>
  readonly contextControl?: boolean
  readonly attemptId?: number
  /** Absolute deadline already charged to this read-only Bot delegation. */
  readonly explorationDeadline?: number
  /** Explicitly bound, unattended continuation of a channel matter. */
  readonly automatedMatter?: boolean
  readonly collaboration?: {
    channelId?: string
    matterId?: string
    role: 'coordinator' | 'member' | 'expert' | 'summary'
    tools: readonly string[]
  }
  /** Explicit opt-in for runtimes restricted to user-directed Bot work. */
  readonly purpose?: 'delivery' | 'mandate' | 'bot-round' | 'assistant-preview' | 'bot-setup-guide' | MemoryAnalysisPurpose
  readonly dataDir: string
  readonly runId: string
  readonly privateCwd: string
  readonly workingDir?: string | null
  readonly sessionsDir?: string
  readonly sessionId?: string | null
  readonly sessionFile?: string | null
  readonly sessionRef?: string | null
  readonly prompt: string
  readonly images?: ReadonlyArray<{ readonly type: 'image', readonly data: string, readonly mimeType: string }>
  readonly model?: { readonly provider: string, readonly id: string } | null
  readonly thinkingLevel?: string | null
  readonly readOnly?: boolean
  readonly delivery?: boolean
  readonly sandboxMode?: AgentSandboxMode
  readonly extensionPolicy?: AgentExtensionPolicy
  readonly extensionSkipReason?: string | null
  readonly hasProjectCheckout?: boolean
  readonly editServer?: EditServerHandle
  readonly signal?: AbortSignal
  /** Check live recipient and conversation grants before dispatching another model request. */
  readonly verifyRecipient?: () => void
  readonly onConfiguration?: (config: AgentTurnConfiguration) => Promise<void> | void
  readonly onText?: (chunk: string) => void
  readonly onEvent?: (kind: string, payload: Record<string, unknown>) => Promise<void> | void
  readonly onProcessSpawned?: (info: { pid: number, pgid: number }) => void
  readonly onProcessExited?: (closed?: boolean) => void
}

export interface AgentTurnResult {
  readonly host: AgentHostKind
  readonly sessionId: string
  readonly sessionFile: string | null
  readonly sessionRef: string | null
  readonly text: string
  readonly stopReason: string
  readonly model: { readonly provider: string, readonly id: string }
  readonly thinkingLevel: string | null
  readonly stderrTail: string
  /** When present, distinguishes turn usage from a context occupancy reading. */
  readonly turnTokens?: number | null
  readonly tokensUsed: number | null
  readonly outputTokens?: number | null
  readonly outputTokensReason?: string
  readonly latestContextUsed?: number | null
  readonly latestContextSize?: number | null
  readonly hostCompacted?: boolean
}

export interface AgentSteerInput {
  readonly steerId: string
  readonly requestId: string
  readonly deviceId: string
  readonly text: string
  readonly createdAt: string
}

export interface AgentSteerResult {
  readonly accepted: boolean
  readonly steerId: string
  readonly disposition: string
  readonly error?: string
}

export interface AgentTrackedSteer {
  readonly steerId: string
  readonly requestId: string
  readonly deviceId: string
  readonly text: string
  readonly createdAt: string
}

export interface ChannelCollaborationCapabilities {
  readonly coordinate: boolean
  readonly delegate: boolean
  readonly receiveDelegation: boolean
  readonly receiveSummary: boolean
  readonly reportMatter: boolean
  readonly managedWorkspaceWrite: boolean
}

export const channelCollaboration: ChannelCollaborationCapabilities = Object.freeze({
  coordinate: true, delegate: true, receiveDelegation: true, receiveSummary: true,
  reportMatter: true, managedWorkspaceWrite: true,
})

export interface AutomationCapabilities {
  readonly readOnly: boolean
  readonly controlledVerify: boolean
  readonly candidateWrite: boolean
  readonly isolatedExecution: boolean
}

/** Supplied only to trusted adapters implementing the complete child lifecycle.
 * A lease never exposes parent prompts, workspace handles, or another lease. */
export interface NativeExploration {
  explore(input: {
    id: string
    depth: number
    purpose: 'code-exploration'
    model: { provider: string; id: string }
    run: (grant: {
      signal: AbortSignal
      read: (name: 'read' | 'list_files', args: Record<string, unknown>) => ReturnType<NonNullable<EditServerHandle['invoke']>>
      usage: (cumulativeTokens: number) => void
    }) => Promise<string>
    cancel: () => Promise<void>
    /** Must verify the entire child process tree exited, not just receipt of a cancel request. */
    waitForExit: () => Promise<boolean>
  }): Promise<string>
}

export interface NativeSubagentCapabilities {
  readonly observe: boolean
  readonly cancel: boolean
  readonly readOnly: boolean
}

// These are adapter features, not authorization, readiness, or an automatic host choice.
export const controlledAutomation: AutomationCapabilities = Object.freeze({
  readOnly: true, controlledVerify: true, candidateWrite: true, isolatedExecution: true,
})
export const noNativeSubagent: NativeSubagentCapabilities = Object.freeze({
  observe: false, cancel: false, readOnly: false,
})

export interface AgentExecutionPort {
  /** Granularity of reliable host evidence. A model boundary still requires a verified per-run handshake. */
  readonly contextBoundary?: 'model' | 'turn' | 'unknown'
  readonly automatedSandboxMode?: AgentSandboxMode
  readonly preparedReviewThinkingLevel?: string
  readonly automation?: AutomationCapabilities
  readonly nativeSubagent?: NativeSubagentCapabilities
  readonly channelCollaboration?: ChannelCollaborationCapabilities
  readonly hostId: AgentHostKind
  /** Project writes use EditServer receipts, including generated files. */
  readonly tracksWorkspaceWrites?: boolean
  readonly ordinaryOnly?: boolean
  /** Explicit opt-in for isolated, user-initiated analysis. Does not enable autonomous work. */
  supportsMemoryAnalysis?(purpose: MemoryAnalysisPurpose): boolean
  /** Setup may probe most hosts for discovery, even without a selected model. */
  readonly setupProbePolicy?: 'always' | 'idleSelectedModel' | 'unsupported'
  /** Setup tools are only supported by the dedicated setup guide on this host. */
  readonly setupToolsGuideOnly?: boolean
  /** Scope automatic recall and history tools to this conversation. */
  readonly conversationHistoryOnly?: boolean
  /** Explicit opt-in to text-only routing with no tools, sessions, skills or project context. */
  readonly supportsIsolatedChannelSelection?: boolean
  channelServiceTag?(dataDir: string): string
  validateTarget?(dataDir: string, model: AgentTurnRequest['model']): void
  readonly supportsWorkspaceFiles?: boolean
  readonly supportsHomeWorkspace?: boolean
  readonly supportsUserImages?: boolean
  readonly supportsMidTurnSteer?: boolean
  steerAvailability?(runId: string): 'ready' | 'unsupported' | 'starting'
  readonly supportsChannelRetryModel?: boolean
  readonly userImagesBlockedReason?: string | null
  readonly requiresExplicitModel?: boolean
  readonly displayName: string
  readonly unavailableMessage: string
  readonly configChangedMessage: string
  probe(input: AgentProbeInput): Promise<AgentProbeResult>
  isIsolatedReady(probe: AgentProbeResult | null | undefined, options?: { readonly sandboxMode?: AgentSandboxMode }): boolean
  listModels(input: AgentModelListInput): Promise<NormalizedModelListResult>
  resolveDefaultModel(role: AgentModelRole): { readonly provider: string, readonly id: string } | null
  resolveToolName(tool: AgentCanonicalTool): string
  formatToolHint(mode: AgentToolHintMode): string
  steerActiveRun?(runId: string, input: AgentSteerInput): Promise<AgentSteerResult>
  drainUnconsumedSteers?(runId: string): AgentTrackedSteer[]
  prepareSession(input: SessionPrepareInput): PreparedSessionHandle
  runTurn(request: AgentTurnRequest, exploration?: NativeExploration): Promise<AgentTurnResult>
}

const ACTIVE_HOSTS: ReadonlySet<string> = new Set<AgentHostKind>(['pi', 'dsh'])
const LEGACY_READONLY_HOSTS = new Set(['mcode', 'opencode', 'grok', 'grok-build', 'grok_build'])

export function isActiveAgentHost(host: unknown): host is AgentHostKind {
  return typeof host === 'string' && ACTIVE_HOSTS.has(host.trim().toLowerCase())
}

export function normalizeActiveAgentHost(host: unknown): AgentHostKind | null {
  if (typeof host !== 'string') return null
  const normalized = host.trim().toLowerCase()
  return ACTIVE_HOSTS.has(normalized) ? (normalized as AgentHostKind) : null
}

export function isLegacyReadOnlyHost(host: string): boolean {
  return LEGACY_READONLY_HOSTS.has(host.trim().toLowerCase())
}

/** A saved retired host is an explicit choice, never an absent preference. */
export function assertRuntimeNotRetired(host: unknown): void {
  if (host != null && host !== '') assertAgentHost(host)
  if (typeof host === 'string' && isLegacyReadOnlyHost(host))
    throw new WorkbenchError('NOT_READY', '原运行时已下线，历史记录只读。请手动选择 Pi 或 DeepSeek Harness。', 409)
}

export function classifyAgentError(input: {
  issue?: string | null
  message?: string | null
  credentialsReady?: boolean | null
  cause?: unknown
  aborted?: boolean
}): NormalizedAgentError {
  if (input.aborted) {
    return {
      category: 'canceled',
      retryable: true,
      message: input.message ?? 'Agent 运行已取消。',
    }
  }

  const cause = input.cause
  if (cause instanceof Error) {
    if (cause.name === 'AbortError' || /abort|cancel/i.test(cause.message)) {
      return { category: 'canceled', retryable: true, message: cause.message || 'Agent 运行已取消。' }
    }
    if (cause instanceof WorkbenchError) {
      if (cause.code === 'UNSUPPORTED_PLATFORM' || cause.code === 'CAPABILITY_UNSUPPORTED') {
        return { category: 'platform_unsupported', retryable: false, message: cause.message }
      }
      if (cause.code === 'NOT_FOUND' || cause.code === 'MISSING_BINARY') {
        return { category: 'host_missing', retryable: false, message: cause.message }
      }
      if (cause.code === 'UNAUTHORIZED' || cause.code === 'SESSION_EXPIRED' || cause.code === 'AUTH_FAILED') {
        return { category: 'auth_or_connection_failed', retryable: true, message: cause.message }
      }
    }
    const errno = (cause as NodeJS.ErrnoException).code
    if (errno === 'ENOENT') {
      return { category: 'host_missing', retryable: false, message: cause.message }
    }
    if (errno === 'ECONNREFUSED' || errno === 'ECONNRESET' || errno === 'ETIMEDOUT') {
      return { category: 'auth_or_connection_failed', retryable: true, message: cause.message }
    }
  }

  const issue = (input.issue ?? '').toLowerCase()
  const msg = (input.message ?? '').toLowerCase()

  if (issue.includes('cancel') || issue.includes('abort') || msg.includes('已取消')) {
    return { category: 'canceled', retryable: true, message: input.message ?? 'Agent 运行已取消。' }
  }
  if (
    issue.includes('platform') ||
    issue.includes('unsupported') ||
    issue.includes('sandbox') ||
    issue.includes('arch') ||
    issue.includes('legacy') ||
    msg.includes('不支持的平台') ||
    msg.includes('apple 芯片') ||
    msg.includes('不支持的 agent 宿主')
  ) {
    return {
      category: 'platform_unsupported',
      retryable: false,
      message: input.message ?? '当前平台或宿主不受支持。',
    }
  }
  if (
    issue.includes('missing') ||
    issue.includes('not_found') ||
    issue.includes('not-found') ||
    issue.includes('executable') ||
    issue.includes('binary') ||
    issue.includes('install') ||
    msg.includes('未安装') ||
    msg.includes('找不到')
  ) {
    return {
      category: 'host_missing',
      retryable: false,
      message: input.message ?? '未找到可用的 Agent 宿主可执行文件。',
    }
  }
  if (
    input.credentialsReady === false ||
    issue.includes('auth') ||
    issue.includes('cred') ||
    issue.includes('login') ||
    issue.includes('connect') ||
    issue.includes('rpc') ||
    issue.includes('timeout') ||
    msg.includes('登录') ||
    msg.includes('凭据') ||
    msg.includes('认证') ||
    msg.includes('连接')
  ) {
    return {
      category: 'auth_or_connection_failed',
      retryable: true,
      message: input.message ?? 'Agent 宿主认证或连接失败。',
    }
  }

  return {
    category: 'execution_failed',
    retryable: true,
    message: input.message ?? 'Agent 宿主运行失败。',
  }
}
