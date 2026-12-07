import type { DshModelSpec, DshPromptOptions, DshPromptResult, DshRuntimeStatus } from '../../dsh-acp.js'
import type { PiModelSpec, PiPromptOptions, PiPromptResult, PiRuntimeStatus } from '../../pi-runtime.js'
import { WorkbenchError } from '../../protocol.js'

export type ActiveAgentHostId = 'pi' | 'dsh'

/**
 * Unified agent runtime lifecycle states aligned with Paseo's AgentClient state machine (FR-07).
 */
export type AgentLifecycleState = 'initializing' | 'idle' | 'running' | 'error' | 'closed'

/**
 * Standard four-way (plus generic execution) error taxonomy required by FR-07 / AC-07:
 * - `host_missing`: host binary / app bundle / CLI not installed or missing
 * - `platform_unsupported`: OS / architecture / sandbox unsupported, or legacy read-only host
 * - `auth_or_connection_failed`: missing credentials, auth failure, RPC/IPC handshake failure
 * - `canceled`: caller aborted or canceled the active turn / probe
 * - `execution_failed`: other runtime failures
 */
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

export interface AgentModelSpec {
  readonly provider: string
  readonly id: string
  readonly displayName?: string
  readonly reasoning?: boolean
}

export interface RuntimeProbeInput {
  readonly dataDir: string
  readonly force?: boolean
  readonly selectedModel?: { provider: string, id: string } | null
  readonly signal?: AbortSignal
}

export interface RuntimeModelListInput {
  readonly dataDir: string
  readonly force?: boolean
  readonly signal?: AbortSignal
}

export interface NormalizedRuntimeStatusBase {
  readonly host: string
  readonly available: boolean
  readonly lifecycleState: AgentLifecycleState
  readonly errorCategory: AgentErrorCategory | null
  readonly legacyReadOnly: boolean
  readonly message: string | null
}

export type NormalizedPiStatus = PiRuntimeStatus & NormalizedRuntimeStatusBase
export type NormalizedDshStatus = DshRuntimeStatus & NormalizedRuntimeStatusBase
export type NormalizedUnsupportedStatus = NormalizedRuntimeStatusBase & {
  readonly sandboxReady: false
  readonly sandboxMessage: string
  readonly version: null
  readonly executable: null
  readonly nodeExecutable: string
  readonly configDir: null
  readonly model: null
  readonly thinkingLevels: string[]
  readonly thinkingLevel: null
  readonly contextWindow: null
  readonly credentialsReady: null
  readonly issue: string
}

export type NormalizedRuntimeStatus =
  | NormalizedPiStatus
  | NormalizedDshStatus
  | NormalizedUnsupportedStatus

export interface NormalizedProbeResult<S extends NormalizedRuntimeStatus = NormalizedRuntimeStatus> {
  readonly status: S
  readonly models: readonly (PiModelSpec | DshModelSpec | AgentModelSpec)[]
}

export interface NormalizedModelListResult {
  readonly host: string
  readonly models: readonly (PiModelSpec | DshModelSpec | AgentModelSpec)[]
  readonly errorCategory: AgentErrorCategory | null
  readonly legacyReadOnly: boolean
  readonly message?: string
}

export interface AgentRuntimeAdapter<
  S extends NormalizedRuntimeStatus = NormalizedRuntimeStatus,
  TPrompt = PiPromptOptions | DshPromptOptions,
  TResult = PiPromptResult | DshPromptResult,
> {
  readonly hostId: ActiveAgentHostId
  probe(input: RuntimeProbeInput): Promise<NormalizedProbeResult<S>>
  listModels(input: RuntimeModelListInput): Promise<NormalizedModelListResult>
  runPrompt(options: TPrompt): Promise<TResult>
}

const LEGACY_READONLY_HOSTS = new Set(['grok', 'grok-build', 'grok_build'])

/**
 * Identifies historical non-adapted hosts (e.g., Grok Build) whose saved sessions
 * remain readable in read-only history without registering a live runtime adapter (FR-07.2).
 */
export function isLegacyReadOnlyHost(host: string): boolean {
  return LEGACY_READONLY_HOSTS.has(host.trim().toLowerCase())
}

/**
 * Maps heterogeneous host probe issues or thrown runtime errors onto the canonical
 * FR-07 / AC-07 error taxonomy.
 */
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
