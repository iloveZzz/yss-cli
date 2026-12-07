import { probeDsh, runDshAcpPrompt, type DshProbeResult, type DshPromptOptions, type DshPromptResult } from '../../dsh-acp.js'
import type { CapabilityPolicy } from '../../runtime/capability-policy.js'
import {
  classifyAgentError,
  type AgentRuntimeAdapter,
  type NormalizedDshStatus,
  type NormalizedModelListResult,
  type NormalizedProbeResult,
  type RuntimeModelListInput,
  type RuntimeProbeInput,
} from './types.js'

export interface DshAdapterDeps {
  readonly probeFn?: (dataDir: string, options?: {
    force?: boolean
    selectedModel?: { provider: string, id: string } | null
    signal?: AbortSignal
  }) => Promise<DshProbeResult>
  readonly runPromptFn?: (options: DshPromptOptions) => Promise<DshPromptResult>
}

export class DshRuntimeAdapter implements AgentRuntimeAdapter<NormalizedDshStatus, DshPromptOptions, DshPromptResult> {
  readonly hostId = 'dsh' as const
  private readonly probeFn: NonNullable<DshAdapterDeps['probeFn']>
  private readonly runPromptFn: NonNullable<DshAdapterDeps['runPromptFn']>

  constructor(private readonly capabilities: CapabilityPolicy, deps: DshAdapterDeps = {}) {
    this.probeFn = deps.probeFn ?? probeDsh
    this.runPromptFn = deps.runPromptFn ?? runDshAcpPrompt
  }

  async probe(input: RuntimeProbeInput): Promise<NormalizedProbeResult<NormalizedDshStatus>> {
    if (input.signal?.aborted) {
      const classified = classifyAgentError({ aborted: true })
      throw Object.assign(new Error(classified.message), { name: 'AbortError', errorCategory: classified.category })
    }
    const probed = await this.probeFn(input.dataDir, {
      force: input.force,
      selectedModel: input.selectedModel,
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

  runPrompt(options: DshPromptOptions): Promise<DshPromptResult> {
    return this.runPromptFn(options)
  }
}
