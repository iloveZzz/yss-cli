import type { CapabilityPolicy } from '../../runtime/capability-policy.js'
import { DshRuntimeAdapter, type DshAdapterDeps } from './dsh-adapter.js'
import { PiRuntimeAdapter, type PiAdapterDeps } from './pi-adapter.js'
import {
  isLegacyReadOnlyHost,
  type ActiveAgentHostId,
  type AgentRuntimeAdapter,
  type NormalizedModelListResult,
  type NormalizedProbeResult,
  type NormalizedUnsupportedStatus,
  type RuntimeModelListInput,
  type RuntimeProbeInput,
} from './types.js'

export interface AgentRuntimeRegistryOptions {
  readonly pi?: PiAdapterDeps
  readonly dsh?: DshAdapterDeps
}

/**
 * Central registry for active agent runtime adapters (`pi` and `dsh`), replacing
 * ad-hoc host branching across HTTP routes and services (FR-07 / AC-07).
 * Preserves explicit read-only compatibility messaging for legacy hosts such as Grok.
 */
export class AgentRuntimeRegistry {
  private readonly adapters = new Map<ActiveAgentHostId, AgentRuntimeAdapter>()

  constructor(capabilities: CapabilityPolicy, options: AgentRuntimeRegistryOptions = {}) {
    this.register(new PiRuntimeAdapter(options.pi))
    this.register(new DshRuntimeAdapter(capabilities, options.dsh))
  }

  register(adapter: AgentRuntimeAdapter): void {
    this.adapters.set(adapter.hostId, adapter)
  }

  get(host: string): AgentRuntimeAdapter | undefined {
    const normalized = host.trim().toLowerCase()
    return this.adapters.get(normalized as ActiveAgentHostId)
  }

  listSupportedHosts(): ActiveAgentHostId[] {
    return [...this.adapters.keys()]
  }

  async probe(rawHost: string, input: RuntimeProbeInput): Promise<NormalizedProbeResult> {
    const host = rawHost.trim() || 'pi'
    const adapter = this.get(host)
    if (adapter) return adapter.probe(input)
    return { status: this.unsupportedStatus(host), models: [] }
  }

  async listModels(rawHost: string, input: RuntimeModelListInput): Promise<NormalizedModelListResult> {
    const host = rawHost.trim() || 'pi'
    const adapter = this.get(host)
    if (adapter) return adapter.listModels(input)
    const status = this.unsupportedStatus(host)
    return {
      host,
      models: [],
      errorCategory: status.errorCategory,
      legacyReadOnly: status.legacyReadOnly,
      ...(status.message ? { message: status.message } : {}),
    }
  }

  private unsupportedStatus(host: string): NormalizedUnsupportedStatus {
    const legacy = isLegacyReadOnlyHost(host)
    const message = legacy
      ? `历史宿主 ${host} 已停止新派发，既有会话与执行记录保持只读可查；请切换至 Pi 或 DeepSeek Harness 继续办理。`
      : `不支持的 Agent 宿主：${host}`
    return {
      host,
      available: false,
      lifecycleState: 'closed',
      errorCategory: 'platform_unsupported',
      legacyReadOnly: legacy,
      sandboxReady: false,
      sandboxMessage: message,
      version: null,
      executable: null,
      nodeExecutable: process.execPath,
      configDir: null,
      model: null,
      thinkingLevels: [],
      thinkingLevel: null,
      contextWindow: null,
      credentialsReady: null,
      issue: legacy ? 'legacy_readonly' : 'unsupported',
      message,
    }
  }
}

export * from './types.js'
export { DshRuntimeAdapter, PiRuntimeAdapter }
