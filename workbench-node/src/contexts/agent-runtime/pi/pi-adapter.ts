import { channelServiceTag } from './pi-environment.js'
import { checkAutomatedMatter } from '../shared/controlled-turn.js'
import { channelCollaboration, controlledAutomation, noNativeSubagent } from '../types.js'
import { WorkbenchError } from '../../../protocol.js'
import { existsSync } from 'node:fs'
import {
  findLatestPiSessionFile,
  probePi,
  runPiRpcPrompt,
  type PiProbeResult,
  type PiPromptOptions,
  type PiPromptResult,
} from './pi-runtime.js'
import { drainPiUnconsumedSteers, piSteerAvailability, sendPiSteer } from './pi-steer-channel.js'
import {
  classifyAgentError,
  type AgentCanonicalTool,
  type AgentExecutionPort,
  type AgentModelListInput,
  type AgentModelRole,
  type AgentProbeInput,
  type AgentProbeResult,
  type AgentSteerInput,
  type AgentSteerResult,
  type AgentToolHintMode,
  type AgentTrackedSteer,
  type AgentTurnRequest,
  type AgentTurnResult,
  type NormalizedModelListResult,
  type PreparedSessionHandle,
  type SessionPrepareInput,
} from '../types.js'

export interface PiAdapterDeps {
  readonly probeFn?: (dataDir: string, options?: {
    force?: boolean
    selectedModel?: { provider: string, id: string } | null
  }) => Promise<PiProbeResult>
  readonly runPromptFn?: (options: PiPromptOptions) => Promise<PiPromptResult>
  readonly findSessionFileFn?: (sessionsDir: string) => string | null
}

const PI_TOOL_MAP: Readonly<Record<AgentCanonicalTool, string>> = {
  run_subagent: 'run_subagent',
  channel_home: 'channel_home',
  home_workspace: 'home_workspace',
  list_files: 'list_files',
  read: 'read',
  search: 'search_files',
  grep: 'search_files',
  edit: 'edit',
  write: 'write',
  search_memory_and_history: 'search_memory_and_history',
  read_project_wiki: 'read_project_wiki',
  git_status: 'git_status',
  git_diff: 'git_diff',
  git_push: 'git_push',
  git_commit: 'git_commit',
  read_skill: 'read_skill',
}

export class PiExecutionAdapter implements AgentExecutionPort {
  readonly contextBoundary = 'model' as const
  readonly automatedSandboxMode = 'required' as const
  readonly preparedReviewThinkingLevel = 'minimal'
  readonly automation = controlledAutomation
  readonly nativeSubagent = noNativeSubagent
  readonly channelCollaboration = channelCollaboration
  readonly tracksWorkspaceWrites = true
  readonly supportsWorkspaceFiles = true
  readonly hostId = 'pi' as const
  readonly supportsHomeWorkspace = true
  readonly supportsUserImages = true
  readonly supportsMidTurnSteer = true
  readonly supportsChannelRetryModel = true
  readonly requiresExplicitModel = true
  readonly displayName = 'Pi'
  readonly unavailableMessage = 'Pi 运行时不可用。'
  readonly supportsIsolatedChannelSelection = true
  readonly channelServiceTag = channelServiceTag
  readonly configChangedMessage = 'Pi 运行时配置已变化，请重新预览本轮请求。'

  private readonly probeFn: NonNullable<PiAdapterDeps['probeFn']>
  private readonly runPromptFn: NonNullable<PiAdapterDeps['runPromptFn']>
  private readonly findSessionFileFn: NonNullable<PiAdapterDeps['findSessionFileFn']>

  constructor(deps: PiAdapterDeps = {}) {
    this.probeFn = deps.probeFn ?? probePi
    this.runPromptFn = deps.runPromptFn ?? runPiRpcPrompt
    this.findSessionFileFn = deps.findSessionFileFn ?? findLatestPiSessionFile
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
    })
    const available = Boolean(probed.status.available)
    const classified = available
      ? null
      : classifyAgentError({
          issue: probed.status.issue,
          message: probed.status.message,
          credentialsReady: probed.status.credentialsReady,
        })
    const matchedModel = probed.status.model
      ? probed.models.find(
          (m) => m.provider === probed.status.model?.provider && m.id === probed.status.model?.id,
        )
      : undefined
    const imagesBlocked = probed.status.imagesBlocked === true
    return {
      status: {
        ...probed.status,
        model: probed.status.model
          ? {
              ...probed.status.model,
              ...(matchedModel?.input ? { input: matchedModel.input } : {}),
              ...(matchedModel?.vision ? { vision: matchedModel.vision } : {}),
              ...(matchedModel?.contextWindow !== undefined ? { contextWindow: matchedModel.contextWindow } : {}),
              ...(matchedModel?.inputLimits ? { inputLimits: matchedModel.inputLimits } : {}),
            }
          : probed.status.model,
        host: this.hostId,
        supportsUserImages: !imagesBlocked,
        ...(imagesBlocked
          ? {
              userImagesBlockedReason:
                '本机 Pi 配置（settings.json）已启用 images.blockImages: true，禁止向模型发送图片；请先关闭该选项后再发图。',
            }
          : {}),
        lifecycleState: available ? 'idle' : 'error',
        errorCategory: classified?.category ?? null,
        legacyReadOnly: false,
      },
      models: probed.models,
      runtimeIdentity: probed.runtimeIdentity,
    }
  }

  isIsolatedReady(
    probe: AgentProbeResult | null | undefined,
    options?: { readonly sandboxMode?: 'off' | 'required' },
  ): boolean {
    if (!probe?.status.available) return false
    if (options?.sandboxMode === 'required') {
      return Boolean(probe.status.sandboxReady)
    }
    return true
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
      return { provider: 'openai', id: 'default' }
    }
    return null
  }

  resolveToolName(tool: AgentCanonicalTool): string {
    return PI_TOOL_MAP[tool]
  }

  formatToolHint(mode: AgentToolHintMode): string {
    switch (mode) {
      case 'delivery_search_readonly':
        return '- 如需按需回溯本工程历史交付/事实、查阅工程或产品 Home `wiki/`、或读取上述技能正文，可调用只读工具：`search_memory_and_history`、`read_project_wiki`、`read_skill`。'
      case 'delivery_readonly':
        return '- 本轮为只读模式，仅允许使用 `list_files` / `read` 读取文件，禁止修改工作区。'
      case 'delivery_writable':
        return '- 工作区已启用隔离模式，所有文件读写必须通过 `list_files` / `read` / `edit` / `write` 工具完成。'
      case 'mandate_implement':
        return '请使用 list_files / read / edit / write 在允许写白名单内完成修改；严禁写允许列表之外或禁写目录。'
      case 'mandate_subturn':
        return '- 请使用 `list_files` / `read` / `edit` / `write` 操作文件，使用 `run_verifier` 触发受控验证；遇需人拍板的业务歧义请调用 `ask_bot_question`；如需按需查阅本工程历史事实、工程/产品 Home Wiki 或已锁定技能正文，可调用只读工具 `search_memory_and_history` / `read_project_wiki` / `read_skill`。'
      case 'mandate_review':
        return '请仅使用只读工具（list_files / read）审查变更，严禁写文件。'
    }
  }

  prepareSession(input: SessionPrepareInput): PreparedSessionHandle {
    const explicitFile = input.sessionFile ?? input.sessionRef ?? null
    const resolvedFile = explicitFile && existsSync(explicitFile)
      ? explicitFile
      : this.findSessionFileFn(input.sessionsDir)
    const available = Boolean(resolvedFile)
    return {
      host: this.hostId,
      available,
      sessionRef: resolvedFile,
      sessionId: null,
      sessionFile: resolvedFile,
    }
  }

  readonly steerAvailability = piSteerAvailability

  steerActiveRun(runId: string, input: AgentSteerInput): Promise<AgentSteerResult> {
    return sendPiSteer(runId, input)
  }

  drainUnconsumedSteers(runId: string): AgentTrackedSteer[] {
    return drainPiUnconsumedSteers(runId)
  }

  async runTurn(request: AgentTurnRequest): Promise<AgentTurnResult> {
    await checkAutomatedMatter(this, request)
    const result = await this.runPromptFn({
      dataDir: request.dataDir,
      runId: request.runId,
      contextControl: request.contextControl,
      reviewSchema: request.reviewSchema,
      attemptId: request.attemptId,
      privateCwd: request.privateCwd,
      workingDir: request.workingDir,
      sessionsDir: request.sessionsDir,
      sessionFile: request.attemptId ? null : request.sessionFile ?? request.sessionRef ?? null,
      prompt: request.prompt,
      images: request.images,
      model: request.model ? { provider: request.model.provider, id: request.model.id } : request.model,
      thinkingLevel: request.thinkingLevel,
      readOnly: request.readOnly,
      sandboxMode: request.sandboxMode,
      extensionPolicy: request.extensionPolicy,
      extensionSkipReason: request.extensionSkipReason,
      hasProjectCheckout: request.hasProjectCheckout,
      editServer: request.editServer,
      signal: request.signal,
      onConfiguration: request.onConfiguration,
      onText: request.onText,
      onEvent: request.onEvent,
      onProcessSpawned: request.onProcessSpawned,
      onProcessExited: request.onProcessExited,
    })
    if (request.purpose === 'bot-round' && result.stopReason === 'length') {
      throw new WorkbenchError('MODEL_OUTPUT_LIMIT', 'Pi 达到输出长度限制，请核对原轮已完成的操作。', 503)
    }
    return {
      host: this.hostId,
      sessionId: result.sessionId,
      sessionFile: result.sessionFile,
      sessionRef: result.sessionFile ?? (result.sessionId || null),
      text: result.text,
      stopReason: result.stopReason,
      model: result.model,
      thinkingLevel: result.thinkingLevel,
      stderrTail: result.stderrTail,
      tokensUsed: result.tokensUsed ?? null,
      outputTokens: result.outputTokens,
      latestContextUsed: result.latestContextUsed,
      latestContextSize: result.latestContextSize,
      hostCompacted: result.hostCompacted,
    }
  }
}
