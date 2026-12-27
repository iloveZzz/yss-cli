import type { AgentRuntimeRegistry } from '../contexts/agent-runtime/index.js'
import type {
  OpenUiAvailableModelItem,
  OpenUiHostModelsSnapshot,
  OpenUiModelExecutionPort,
  OpenUiResolvedModel,
  OpenUiRunTurnInput,
  OpenUiRunTurnOutput,
} from '../kernel/ports/openui-ports.js'
import type { OpenUiModelSelection, OpenUiSettingsRepository } from '../kernel/storage/openui-settings-repository.js'

function parseConfiguredEnvModel(): { readonly host?: string; readonly provider: string; readonly id: string } | null {
  const raw = process.env.YSS_WORKBENCH_PROGRESS_PILOT_MODEL?.trim()
  if (!raw) return null
  const slash = raw.indexOf('/')
  if (slash <= 0 || slash === raw.length - 1) return null
  return { provider: raw.slice(0, slash), id: raw.slice(slash + 1) }
}

const INSPECT_CACHE_TTL_MS = 15_000
const INSPECT_TIMEOUT_MS = 2_500

export interface OpenUiModelPortAdapter extends OpenUiModelExecutionPort {
  clearCache(): void
}

/**
 * Bridges `AgentRuntimeRegistry` + `OpenUiSettingsRepository` into `OpenUiModelExecutionPort`.
 * - Enforces OQ-OPENUI-07 precedence: `env > settings > host_default`.
 * - Enforces OQ-OPENUI-09 max permissions: `requireIsolated: false`, `readOnly: false`.
 * - Uses registry-provided host enumeration (zero hardcoded host literals, check-arch R9 compliant).
 */
export function createOpenUiModelPort(
  dataDir: string,
  registry: AgentRuntimeRegistry,
  settingsRepo: OpenUiSettingsRepository,
): OpenUiModelPortAdapter {
  let cachedInspect: {
    hosts: string
    at: number
    value: {
      envOverride: { provider: string; id: string } | null
      settingsModel: OpenUiModelSelection | null
      resolved: OpenUiResolvedModel | null
    }
  } | null = null

  const clearCache = () => {
    cachedInspect = null
  }

  async function findHostSupportingModel(
    target: { readonly host?: string; readonly provider: string; readonly id: string },
    signal?: AbortSignal,
  ): Promise<{ host: string; thinkingLevels: readonly string[] } | null> {
    if (target.host) {
      const resolved = await registry.resolveAvailableHost(dataDir, {
        preferredHost: target.host,
        selectedModel: { provider: target.provider, id: target.id },
        requireIsolated: false,
        signal,
      })
      if (resolved && resolved.host === target.host) {
        return { host: resolved.host, thinkingLevels: [...resolved.probe.status.thinkingLevels] }
      }
    }

    const hosts = registry.listSupportedHosts().filter(host => !registry.get(host)?.ordinaryOnly)
    for (const host of hosts) {
      const listed = await registry.listModels(host, { dataDir, signal }).catch(() => null)
      if (!listed) continue
      const matched = listed.models.some(
        item => item.provider === target.provider && item.id === target.id,
      )
      if (!matched) continue
      const probe = await registry.probe(host, {
        dataDir,
        selectedModel: { provider: target.provider, id: target.id },
        signal,
      }).catch(() => null)
      if (probe?.status.available) {
        return { host, thinkingLevels: [...probe.status.thinkingLevels] }
      }
    }

    const fallback = await registry.resolveAvailableHost(dataDir, {
      preferredHost: target.host,
      selectedModel: { provider: target.provider, id: target.id },
      requireIsolated: false,
      signal,
    })
    if (!fallback) return null
    return { host: fallback.host, thinkingLevels: [...fallback.probe.status.thinkingLevels] }
  }

  async function resolveForRun(options?: {
    readonly modelOverride?: { readonly host?: string; readonly provider: string; readonly id: string }
    readonly signal?: AbortSignal
  }): Promise<OpenUiResolvedModel | null> {
    const envModel = parseConfiguredEnvModel()
    const settingsModel = settingsRepo.read()?.model ?? null

    // OQ-OPENUI-07 strict precedence: env > explicit override/settings > host_default
    const candidate = envModel
      ? { model: envModel, source: 'env' as const }
      : options?.modelOverride
        ? { model: options.modelOverride, source: 'settings' as const }
        : settingsModel
          ? { model: settingsModel, source: 'settings' as const }
          : null

    if (candidate) {
      if (candidate.model.host && (!registry.isSupportedHost(candidate.model.host) || registry.get(candidate.model.host)?.ordinaryOnly)) return null
      const matched = await findHostSupportingModel(candidate.model, options?.signal)
      if (matched) {
        return {
          host: matched.host,
          provider: candidate.model.provider,
          id: candidate.model.id,
          source: candidate.source,
          thinkingLevels: matched.thinkingLevels,
        }
      }
      // If saved settings model became unavailable, fall back to any available host default.
      if (candidate.source === 'env') return null
    }

    const defaultResolved = await registry.resolveAvailableHost(dataDir, {
      requireIsolated: false,
      signal: options?.signal,
    })
    if (!defaultResolved) return null
    const model = defaultResolved.model ?? registry.resolveDefaultModel(defaultResolved.host, 'pilot')
    if (!model) {
      const listed = await registry.listModels(defaultResolved.host, { dataDir, signal: options?.signal }).catch(() => null)
      const first = listed?.models[0]
      if (!first) return null
      return {
        host: defaultResolved.host,
        provider: first.provider,
        id: first.id,
        source: 'host_default',
        thinkingLevels: [...defaultResolved.probe.status.thinkingLevels],
      }
    }
    return {
      host: defaultResolved.host,
      provider: model.provider,
      id: model.id,
      source: 'host_default',
      thinkingLevels: [...defaultResolved.probe.status.thinkingLevels],
    }
  }

  async function inspectEffectiveModel(options?: { readonly signal?: AbortSignal; readonly force?: boolean }) {
    const now = performance.now()
    const hosts = registry.listSupportedHosts().join(',')
    if (!options?.force && cachedInspect?.hosts === hosts && now - cachedInspect.at < INSPECT_CACHE_TTL_MS) {
      return cachedInspect.value
    }
    const envOverride = parseConfiguredEnvModel()
    const settingsModel = settingsRepo.read()?.model ?? null
    const timeoutSignal = AbortSignal.timeout(INSPECT_TIMEOUT_MS)
    const signal = options?.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal
    const resolved = await resolveForRun({ signal }).catch(() => null)
    const value = { envOverride, settingsModel, resolved }
    cachedInspect = { hosts, at: performance.now(), value }
    return value
  }

  async function listConfigurableModels(options?: { readonly signal?: AbortSignal; readonly force?: boolean }) {
    const hosts: OpenUiHostModelsSnapshot[] = []
    for (const host of registry.listSupportedHosts()) {
      if (registry.get(host)?.ordinaryOnly) continue
      const [probe, listed] = await Promise.all([
        registry.probe(host, { dataDir, force: options?.force, signal: options?.signal }).catch(() => null),
        registry.listModels(host, { dataDir, force: options?.force, signal: options?.signal }).catch(() => null),
      ])
      const models: OpenUiAvailableModelItem[] = (listed?.models ?? []).map(item => ({
        host,
        provider: item.provider,
        id: item.id,
        ...(item.displayName ? { displayName: item.displayName } : {}),
      }))
      hosts.push({
        host,
        available: Boolean(probe?.status.available),
        defaultModel: probe?.status.model ?? null,
        models,
        ...(probe?.status.message ? { message: probe.status.message } : listed?.message ? { message: listed.message } : {}),
      })
    }
    const inspected = await inspectEffectiveModel({ signal: options?.signal, force: options?.force })
    return {
      envOverride: inspected.envOverride,
      settingsModel: inspected.settingsModel,
      effective: inspected.resolved,
      hosts,
    }
  }

  async function runTurn(input: OpenUiRunTurnInput): Promise<OpenUiRunTurnOutput> {
    const result = await registry.runTurn(input.host, {
      dataDir: input.dataDir,
      runId: input.runId,
      privateCwd: input.privateCwd,
      readOnly: input.readOnly,
      ...(input.model ? { model: input.model } : {}),
      ...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel } : {}),
      signal: input.signal,
      prompt: input.prompt,
      onText: input.onText,
    })
    return {
      text: result.text,
      stopReason: result.stopReason,
      model: result.model,
      ...(typeof result.tokensUsed === 'number' ? { tokensUsed: result.tokensUsed } : {}),
      ...('outputTokens' in result && typeof result.outputTokens === 'number'
        ? { outputTokens: result.outputTokens }
        : {}),
      ...('outputTokensReason' in result && typeof result.outputTokensReason === 'string'
        ? { outputTokensReason: result.outputTokensReason }
        : {}),
    }
  }

  return {
    clearCache,
    inspectEffectiveModel,
    listConfigurableModels,
    resolveForRun,
    runTurn,
  }
}
