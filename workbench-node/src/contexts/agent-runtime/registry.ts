import { assertAgentHost, dshOnly, dshOnlyMessage } from './agent-policy.js'
import { runWithExploration } from './shared/native-exploration.js'
import { WorkbenchError } from '../../protocol.js'
import { CapabilityPolicy } from '../../runtime/capability-policy.js'
import { DshExecutionAdapter, type DshAdapterDeps } from './dsh/dsh-adapter.js'
import { PiExecutionAdapter, type PiAdapterDeps } from './pi/pi-adapter.js'
import {
  assertRuntimeNotRetired,
  isLegacyReadOnlyHost,
  normalizeActiveAgentHost,
  type AgentCanonicalTool,
  type AgentExecutionPort,
  type AgentHostKind,
  type AgentModelListInput,
  type AgentModelRole,
  type AgentProbeInput,
  type AgentProbeResult,
  type AgentRuntimeStatus,
  type AgentSteerInput,
  type AgentSteerResult,
  type AgentToolHintMode,
  type AgentTrackedSteer,
  type AgentTurnRequest,
  type MemoryAnalysisPurpose,
  type AgentTurnResult,
  type NormalizedModelListResult,
  type PreparedSessionHandle,
  type SessionPrepareInput,
} from './types.js'

export interface AgentRuntimeRegistryOptions {
  readonly pi?: PiAdapterDeps
  readonly dsh?: DshAdapterDeps
}

/**
 * Anti-Corruption Layer registry for active agent runtime ports,
 * eliminating direct host imports and `pi`/`dsh` conditionals in business layers (FR-05 / AC-05).
 */
export class AgentRuntimeRegistry {
  private readonly ports = new Map<AgentHostKind, AgentExecutionPort>()

  constructor(capabilities: CapabilityPolicy = new CapabilityPolicy(), options: AgentRuntimeRegistryOptions = {}) {
    this.register(new PiExecutionAdapter(options.pi))
    this.register(new DshExecutionAdapter(capabilities, options.dsh))
  }

  channelCapabilities() {
    return this.listSupportedHosts().map(host => this.requirePort(host)).map(port => ({
      name: port.displayName, host: port.hostId, capabilities: port.channelCollaboration ?? null,
    }))
  }

  register(port: AgentExecutionPort): void {
    this.ports.set(port.hostId, port)
  }

  get(host: string): AgentExecutionPort | undefined {
    const normalized = normalizeActiveAgentHost(host)
    return normalized && (!dshOnly() || normalized === 'dsh') ? this.ports.get(normalized) : undefined
  }

  requirePort(host: string): AgentExecutionPort {
    assertAgentHost(host)
    const port = this.get(host)
    if (!port) {
      throw new WorkbenchError('UNSUPPORTED_PLATFORM', this.unsupportedStatus(host).message ?? `不支持的 Agent 宿主：${host}`, 400)
    }
    return port
  }

  isSupportedHost(host: unknown): host is AgentHostKind {
    return typeof host === 'string' && this.get(host) !== undefined
  }

  requiresExplicitModel(host: unknown): boolean {
    if (typeof host !== 'string') return false
    return this.get(host)?.requiresExplicitModel === true
  }

  resolveDefaultHost(preferred?: unknown): AgentHostKind {
    assertRuntimeNotRetired(preferred)
    const host = normalizeActiveAgentHost(preferred)
    if (dshOnly()) {
      if (preferred != null && preferred !== '') assertAgentHost(host)
      return 'dsh'
    }
    if (host && this.ports.has(host)) return host
    return this.ports.has('pi') ? 'pi' : (this.listSupportedHosts()[0] ?? 'pi')
  }

  listSupportedHosts(): AgentHostKind[] {
    return [...this.ports.keys()].filter(host => !dshOnly() || host === 'dsh')
  }

  isIsolatedReady(
    rawHost: string,
    probe: AgentProbeResult | null | undefined,
    options?: { readonly sandboxMode?: 'off' | 'required' },
  ): boolean {
    const port = this.get(rawHost)
    return port ? port.isIsolatedReady(probe, options) : false
  }

  async listAvailableIsolatedHosts(
    dataDir: string,
    options?: {
      readonly preferredOrder?: readonly AgentHostKind[]
      readonly signal?: AbortSignal
      readonly force?: boolean
    },
  ): Promise<Array<{ readonly host: AgentHostKind, readonly probe: AgentProbeResult, readonly modelLabel: string }>> {
    const order = options?.preferredOrder?.length ? options.preferredOrder : this.listSupportedHosts()
    const out: Array<{ readonly host: AgentHostKind, readonly probe: AgentProbeResult, readonly modelLabel: string }> = []
    for (const host of order) {
      const port = this.get(host)
      if (!port || port.ordinaryOnly) continue
      const probe = await port.probe({ dataDir, force: options?.force, signal: options?.signal }).catch(() => null)
      if (probe && port.isIsolatedReady(probe)) {
        out.push({ host, probe, modelLabel: probe.status.model?.id ?? `${host}-default` })
      }
    }
    return out
  }

  async resolveAvailableHost(
    dataDir: string,
    options?: {
      readonly preferredHost?: string | null
      readonly preferredOrder?: readonly AgentHostKind[]
      readonly selectedModel?: { readonly provider: string, readonly id: string } | null
      readonly requireIsolated?: boolean
      readonly analysisPurpose?: MemoryAnalysisPurpose
      readonly signal?: AbortSignal
      readonly force?: boolean
    },
  ): Promise<{ readonly host: AgentHostKind, readonly probe: AgentProbeResult, readonly model: { readonly provider: string, readonly id: string } | null } | null> {
    const baseOrder = options?.preferredOrder?.length ? [...options.preferredOrder] : this.listSupportedHosts()
    const preferred = normalizeActiveAgentHost(options?.preferredHost)
    if (options?.preferredHost && (!preferred || !this.get(preferred))) return null
    const purpose = options?.analysisPurpose
    const specific = purpose && preferred && this.get(preferred)?.supportsMemoryAnalysis?.(purpose)
    if (purpose && !preferred) return null
    if (preferred && this.get(preferred)?.ordinaryOnly && !specific) return null
    const order = purpose && preferred ? [preferred] : preferred
      ? [preferred, ...baseOrder.filter(h => h !== preferred)]
      : baseOrder
    const requireIsolated = options?.requireIsolated ?? true
    for (let i = 0; i < order.length; i += 1) {
      const host = order[i]
      const port = this.get(host)
      if (!port || (port.ordinaryOnly && !specific)) continue
      if (specific) {
        if (!options?.selectedModel) return null
        port.validateTarget?.(dataDir, options.selectedModel)
      }
      const probe = await port.probe({
        dataDir,
        force: options?.force,
        selectedModel: i === 0 ? options?.selectedModel : undefined,
        signal: options?.signal,
      }).catch(() => null)
      if (!probe) continue
      const ready = specific ? probe.status.available : requireIsolated ? port.isIsolatedReady(probe) : Boolean(probe.status.available)
      if (ready) {
        return { host, probe, model: probe.status.model }
      }
    }
    return null
  }

  async probe(rawHost: string, input: AgentProbeInput): Promise<AgentProbeResult> {
    const host = rawHost.trim() || this.resolveDefaultHost()
    const port = this.get(host)
    if (port) return port.probe(input)
    return { status: this.unsupportedStatus(host), models: [], runtimeIdentity: null }
  }

  async listModels(rawHost: string, input: AgentModelListInput): Promise<NormalizedModelListResult> {
    const host = rawHost.trim() || this.resolveDefaultHost()
    const port = this.get(host)
    if (port) return port.listModels(input)
    const status = this.unsupportedStatus(host)
    return {
      host,
      models: [],
      errorCategory: status.errorCategory,
      legacyReadOnly: status.legacyReadOnly,
      ...(status.message ? { message: status.message } : {}),
    }
  }

  prepareSession(rawHost: string, input: SessionPrepareInput): PreparedSessionHandle {
    return this.requirePort(rawHost).prepareSession(input)
  }

  runTurn(rawHost: string, request: AgentTurnRequest): Promise<AgentTurnResult> {
    return runWithExploration(this.requirePort(rawHost), request)
  }

  supportsMidTurnSteer(rawHost: string): boolean {
    return this.get(rawHost)?.supportsMidTurnSteer === true
  }

  steerAvailability(host: string, runId: string) {
    const port = this.get(host)
    if (!port?.supportsMidTurnSteer || !port.steerActiveRun) return 'unsupported'
    return port.steerAvailability?.(runId) ?? 'starting'
  }

  async steerActiveRun(rawHost: string, runId: string, input: AgentSteerInput): Promise<AgentSteerResult> {
    const port = this.get(rawHost)
    if (!port?.supportsMidTurnSteer || !port.steerActiveRun) {
      return { accepted: false, steerId: input.steerId, disposition: 'unsupported_host' }
    }
    return port.steerActiveRun(runId, input)
  }

  drainUnconsumedSteers(rawHost: string, runId: string): AgentTrackedSteer[] {
    return this.get(rawHost)?.drainUnconsumedSteers?.(runId) ?? []
  }

  resolveDefaultModel(rawHost: string, role: AgentModelRole): { readonly provider: string, readonly id: string } | null {
    return this.get(rawHost)?.resolveDefaultModel(role) ?? null
  }

  resolveToolName(rawHost: string, tool: AgentCanonicalTool): string {
    return this.requirePort(rawHost).resolveToolName(tool)
  }

  formatToolHint(rawHost: string, mode: AgentToolHintMode): string {
    return this.requirePort(rawHost).formatToolHint(mode)
  }

  displayName(rawHost: string): string {
    return this.get(rawHost)?.displayName ?? rawHost
  }

  unavailableMessage(rawHost: string): string {
    return this.get(rawHost)?.unavailableMessage ?? `不支持的 Agent 宿主：${rawHost}`
  }

  configChangedMessage(rawHost: string): string {
    return this.get(rawHost)?.configChangedMessage ?? `${rawHost} 运行时配置已变化，请重新预览本轮请求。`
  }

  private unsupportedStatus(host: string): AgentRuntimeStatus {
    const legacy = isLegacyReadOnlyHost(host)
    const message = dshOnly() ? dshOnlyMessage : legacy
      ? `历史宿主 ${host} 已停止新派发，既有会话与执行记录保持只读可查；请切换至 Pi 或 DeepSeek Harness 继续办理。`
      : `不支持的 Agent 宿主：${host}`
    return {
      host,
      available: false,
      lifecycleState: 'closed',
      errorCategory: 'platform_unsupported',
      legacyReadOnly: legacy || dshOnly(),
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

let defaultRegistry: AgentRuntimeRegistry | null = null

export function getDefaultAgentRuntimeRegistry(): AgentRuntimeRegistry {
  if (!defaultRegistry) {
    defaultRegistry = new AgentRuntimeRegistry()
  }
  return defaultRegistry
}

export function setDefaultAgentRuntimeRegistry(registry: AgentRuntimeRegistry | null): void {
  defaultRegistry = registry
}
