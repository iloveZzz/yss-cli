import { probePi, runPiRpcPrompt, type PiProbeResult, type PiPromptOptions, type PiPromptResult } from '../../pi-runtime.js'
import {
  classifyAgentError,
  type AgentRuntimeAdapter,
  type NormalizedModelListResult,
  type NormalizedPiStatus,
  type NormalizedProbeResult,
  type RuntimeModelListInput,
  type RuntimeProbeInput,
} from './types.js'

export interface PiAdapterDeps {
  readonly probeFn?: (dataDir: string, options?: {
    force?: boolean
    selectedModel?: { provider: string, id: string } | null
  }) => Promise<PiProbeResult>
  readonly runPromptFn?: (options: PiPromptOptions) => Promise<PiPromptResult>
}

export class PiRuntimeAdapter implements AgentRuntimeAdapter<NormalizedPiStatus, PiPromptOptions, PiPromptResult> {
  readonly hostId = 'pi' as const
  private readonly probeFn: NonNullable<PiAdapterDeps['probeFn']>
  private readonly runPromptFn: NonNullable<PiAdapterDeps['runPromptFn']>

  constructor(deps: PiAdapterDeps = {}) {
    this.probeFn = deps.probeFn ?? probePi
    this.runPromptFn = deps.runPromptFn ?? runPiRpcPrompt
  }

  async probe(input: RuntimeProbeInput): Promise<NormalizedProbeResult<NormalizedPiStatus>> {
    if (input.signal?.aborted) {
      const classified = classifyAgentError({ aborted: true })
      throw Object.assign(new Error(classified.message), { name: 'AbortError', errorCategory: classified.category })
    }
    const probed = await this.probeFn(input.dataDir, {
      force: input.force,
      selectedModel: input.selectedModel,
    })
    const available = Boolean(probed.status.available)
    const classified = available
      ? null
      : classifyAgentError({
          issue: probed.status.issue,
          message: probed.status.message,
          credentialsReady: probed.status.credentialsReady,
        })
    return {
      status: {
        ...probed.status,
        host: this.hostId,
        lifecycleState: available ? 'idle' : 'error',
        errorCategory: classified?.category ?? null,
        legacyReadOnly: false,
      },
      models: probed.models,
    }
  }

  async listModels(input: RuntimeModelListInput): Promise<NormalizedModelListResult> {
    const probed = await this.probe({ dataDir: input.dataDir, force: input.force, signal: input.signal })
    return {
      host: this.hostId,
      models: probed.models,
      errorCategory: probed.status.errorCategory,
      legacyReadOnly: false,
      ...(probed.status.message ? { message: probed.status.message } : {}),
    }
  }

  runPrompt(options: PiPromptOptions): Promise<PiPromptResult> {
    return this.runPromptFn(options)
  }
}
