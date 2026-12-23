import { checkAutomatedMatter } from '../shared/controlled-turn.js'
import { channelCollaboration, controlledAutomation, noNativeSubagent } from '../types.js'
import type { CapabilityPolicy } from '../../../runtime/capability-policy.js'
import {
  buildProbeCacheKey,
  dshSessionAvailable,
  probeDsh,
  runDshAcpPrompt,
  type DshProbeResult,
  type DshPromptOptions,
  type DshPromptResult,
} from './dsh-acp.js'
import {
  classifyAgentError,
  type AgentCanonicalTool,
  type AgentExecutionPort,
  type AgentModelListInput,
  type AgentModelRole,
  type AgentProbeInput,
  type AgentProbeResult,
  type AgentToolHintMode,
  type AgentTurnRequest,
  type AgentTurnResult,
  type NormalizedModelListResult,
  type PreparedSessionHandle,
  type SessionPrepareInput,
} from '../types.js'

export interface DshAdapterDeps {
  readonly probeFn?: (dataDir: string, options?: {
    force?: boolean
    selectedModel?: { provider: string, id: string } | null
    signal?: AbortSignal
  }) => Promise<DshProbeResult>
  readonly runPromptFn?: (options: DshPromptOptions) => Promise<DshPromptResult>
  readonly sessionAvailableFn?: (sessionsDir: string, sessionId: string) => boolean
}

const DSH_TOOL_MAP: Readonly<Record<AgentCanonicalTool, string>> = {
  run_subagent: 'mcp__yss__run_subagent',
  channel_home: 'mcp__yss__channel_home',
  home_workspace: 'mcp__yss__home_workspace',
  list_files: 'mcp__yss__list_files',
  read: 'mcp__yss__read',
  search: 'mcp__yss__search_files',
  grep: 'mcp__yss__search_files',
  edit: 'mcp__yss__edit',
  write: 'mcp__yss__write',
  search_memory_and_history: 'mcp__yss__search_memory_and_history',
  read_project_wiki: 'mcp__yss__read_project_wiki',
  git_status: 'mcp__yss__git_status',
  git_diff: 'mcp__yss__git_diff',
  git_push: 'mcp__yss__git_push',
  git_commit: 'mcp__yss__git_commit',
  read_skill: 'mcp__yss__read_skill',
}

export class DshExecutionAdapter implements AgentExecutionPort {
  readonly contextBoundary = 'turn' as const
  readonly automation = controlledAutomation
  readonly nativeSubagent = noNativeSubagent
  readonly channelCollaboration = channelCollaboration
  readonly supportsWorkspaceFiles = true
  readonly hostId = 'dsh' as const
  readonly supportsUserImages = false
  readonly supportsMidTurnSteer = false
  readonly displayName = 'DSH'
  readonly unavailableMessage = 'DeepSeek Harness 隔离运行时不可用。'
  channelServiceTag(dataDir: string) { return buildProbeCacheKey(dataDir).key }
  readonly configChangedMessage = 'DSH 运行时配置已变化，请重新预览本轮请求。'

  private readonly probeFn: NonNullable<DshAdapterDeps['probeFn']>
  private readonly runPromptFn: NonNullable<DshAdapterDeps['runPromptFn']>
  private readonly sessionAvailableFn: NonNullable<DshAdapterDeps['sessionAvailableFn']>

  constructor(private readonly capabilities: CapabilityPolicy, deps: DshAdapterDeps = {}) {
    this.probeFn = deps.probeFn ?? probeDsh
    this.runPromptFn = deps.runPromptFn ?? runDshAcpPrompt
    this.sessionAvailableFn = deps.sessionAvailableFn ?? dshSessionAvailable
  }

  async probe(input: AgentProbeInput): Promise<AgentProbeResult> {
    if (input.signal?.aborted) {
      const classified = classifyAgentError({ aborted: true })
      throw Object.assign(new Error(classified.message), { name: 'AbortError', errorCategory: classified.category })
    }
    const probed = await this.probeFn(input.dataDir, {
      force: input.force,
      selectedModel: input.selectedModel
        ? { provider: input.selectedModel.provider, id: input.selectedModel.id }
        : input.selectedModel,
      signal: input.signal,
    })
    const available = Boolean(probed.status.available)
    const classified = available
      ? null
      : !this.capabilities.canDeliver() && !probed.status.issue
        ? classifyAgentError({ issue: 'platform_unsupported', message: probed.status.message })
        : classifyAgentError({
            issue: probed.status.issue,
            message: probed.status.message,
            credentialsReady: probed.hasAccountAuth || Boolean(probed.credentialsJson),
          })
    return {
      status: {
        ...probed.status,
        host: this.hostId,
        supportsUserImages: false,
        lifecycleState: available ? 'idle' : 'error',
        errorCategory: classified?.category ?? null,
        legacyReadOnly: false,
      },
      models: probed.models,
      runtimeIdentity: probed.runtimeIdentity,
      unknownPlugins: probed.unknownPlugins,
      autoDisabledUnknown: probed.autoDisabledUnknown,
      isolationWarning: probed.isolationWarning,
      credentialsJson: probed.credentialsJson,
      profileDir: probed.profileDir,
      loopbackPort: probed.loopbackPort,
      hasAccountAuth: probed.hasAccountAuth,
    }
  }

  isIsolatedReady(probe: AgentProbeResult | null | undefined): boolean {
    return Boolean(probe?.status.available && probe.credentialsJson && probe.runtimeIdentity)
  }

  async listModels(input: AgentModelListInput): Promise<NormalizedModelListResult> {
    const probed = await this.probe({ dataDir: input.dataDir, force: input.force, signal: input.signal })
    return {
      host: this.hostId,
      models: probed.models,
      errorCategory: probed.status.errorCategory,
      legacyReadOnly: false,
      ...(probed.status.message ? { message: probed.status.message } : {}),
    }
  }

  resolveDefaultModel(role: AgentModelRole): { readonly provider: string, readonly id: string } | null {
    if (role === 'delivery') {
      return { provider: 'deepseek-official', id: 'deepseek-v4-flash' }
    }
    return null
  }

  resolveToolName(tool: AgentCanonicalTool): string {
    return DSH_TOOL_MAP[tool]
  }

  formatToolHint(mode: AgentToolHintMode): string {
    switch (mode) {
      case 'delivery_search_readonly':
        return '- 如需按需回溯本工程历史交付/事实、查阅工程或产品 Home `wiki/`、或读取上述技能正文，可调用只读工具：`mcp__yss__search_memory_and_history`、`mcp__yss__read_project_wiki`、`mcp__yss__read_skill`。'
      case 'delivery_readonly':
        return '- 本轮为只读模式，仅允许使用 `mcp__yss__list_files` / `mcp__yss__read` 读取文件，禁止修改工作区。'
      case 'delivery_writable':
        return '- 工作区已启用隔离模式，所有文件读写必须通过 `mcp__yss__list_files` / `mcp__yss__read` / `mcp__yss__edit` / `mcp__yss__write` MCP 工具完成。'
      case 'mandate_implement':
        return '请使用 mcp__yss__list_files / mcp__yss__read / mcp__yss__edit / mcp__yss__write 在允许写白名单内完成修改；严禁写允许列表之外或禁写目录。'
      case 'mandate_subturn':
        return '- 请使用 `mcp__yss__list_files` / `mcp__yss__read` / `mcp__yss__edit` / `mcp__yss__write` 操作文件，使用 `mcp__yss__run_verifier` 触发受控验证；遇需人拍板的业务歧义请调用 `mcp__yss__ask_bot_question`；如需按需查阅本工程历史事实、工程/产品 Home Wiki 或已锁定技能正文，可调用只读工具 `mcp__yss__search_memory_and_history` / `mcp__yss__read_project_wiki` / `mcp__yss__read_skill`。'
      case 'mandate_review':
        return '请仅使用只读工具（mcp__yss__list_files / mcp__yss__read）审查变更，严禁写文件。'
    }
  }

  prepareSession(input: SessionPrepareInput): PreparedSessionHandle {
    const candidateId = input.sessionId ?? input.sessionRef ?? null
    const available = Boolean(candidateId && this.sessionAvailableFn(input.sessionsDir, candidateId))
    return {
      host: this.hostId,
      available,
      sessionRef: available ? candidateId : null,
      sessionId: available ? candidateId : null,
      sessionFile: null,
    }
  }

  async runTurn(request: AgentTurnRequest): Promise<AgentTurnResult> {
    await checkAutomatedMatter(this, request)
    if (request.images && request.images.length > 0) {
      throw new Error('当前 DSH 运行宿主暂不支持用户图片输入，请切换至支持视觉的 Pi 助手或移除图片后发送。')
    }
    const result = await this.runPromptFn({
      dataDir: request.dataDir,
      runId: request.runId,
      privateCwd: request.privateCwd,
      sessionsDir: request.sessionsDir,
      prompt: request.prompt,
      sessionId: request.sessionId ?? request.sessionRef ?? null,
      model: request.model ? { provider: request.model.provider, id: request.model.id } : request.model,
      thinkingLevel: request.thinkingLevel,
      readOnly: request.readOnly,
      delivery: request.delivery,
      editServer: request.editServer,
      signal: request.signal,
      onConfiguration: request.onConfiguration,
      onText: request.onText,
      onEvent: request.onEvent,
      onProcessSpawned: request.onProcessSpawned,
      onProcessExited: request.onProcessExited,
    })
    return {
      host: this.hostId,
      sessionId: result.sessionId,
      sessionFile: null,
      sessionRef: result.sessionId || null,
      text: result.text,
      stopReason: result.stopReason,
      model: result.model,
      thinkingLevel: result.thinkingLevel,
      stderrTail: result.stderrTail,
      turnTokens: result.turnTokens,
      tokensUsed: result.tokensUsed ?? null,
      outputTokens: result.outputTokens,
      outputTokensReason: result.outputTokensReason,
      latestContextUsed: result.latestContextUsed,
      latestContextSize: result.latestContextSize,
      hostCompacted: result.hostCompacted,
    }
  }
}
