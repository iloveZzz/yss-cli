/**
 * Dependency-inversion port for OpenUI orchestration model resolution & turn execution.
 * Implemented in `entrypoints/composition.ts` by adapting `AgentRuntimeRegistry` so `kernel/openui/*`
 * never reverse-depends on `contexts/agent-runtime/` (check-arch R4/R9 compliant).
 */

export interface OpenUiResolvedModel {
  readonly host: string
  readonly provider: string
  readonly id: string
  readonly source: 'env' | 'settings' | 'host_default'
  readonly thinkingLevels: readonly string[]
}

export interface OpenUiAvailableModelItem {
  readonly host: string
  readonly provider: string
  readonly id: string
  readonly displayName?: string
}

export interface OpenUiHostModelsSnapshot {
  readonly host: string
  readonly available: boolean
  readonly defaultModel: { readonly provider: string; readonly id: string } | null
  readonly models: readonly OpenUiAvailableModelItem[]
  readonly message?: string
}

export interface OpenUiRunTurnInput {
  readonly host: string
  readonly dataDir: string
  readonly runId: string
  readonly privateCwd: string
  readonly model?: { readonly provider: string; readonly id: string }
  readonly thinkingLevel?: string
  /** OQ-OPENUI-09: defaults to `false` (maximum available permissions, not restricted to read-only). */
  readonly readOnly: boolean
  readonly prompt: string
  readonly signal: AbortSignal
  readonly onText: (chunk: string) => void
}

export interface OpenUiRunTurnOutput {
  readonly text: string
  readonly stopReason: string
  readonly model: { readonly provider: string; readonly id: string }
  readonly tokensUsed?: number
  readonly outputTokens?: number
  readonly outputTokensReason?: string
}

export interface OpenUiModelExecutionPort {
  /** Fast cached snapshot used by capability endpoints so page loads are never blocked by cold probes. */
  inspectEffectiveModel(options?: { readonly signal?: AbortSignal; readonly force?: boolean }): Promise<{
    readonly envOverride: { readonly provider: string; readonly id: string } | null
    readonly settingsModel: { readonly host?: string; readonly provider: string; readonly id: string } | null
    readonly resolved: OpenUiResolvedModel | null
  }>

  /** Lists available hosts & models for the global Workbench OpenUI model setting UI. */
  listConfigurableModels(options?: { readonly signal?: AbortSignal; readonly force?: boolean }): Promise<{
    readonly envOverride: { readonly provider: string; readonly id: string } | null
    readonly settingsModel: { readonly host?: string; readonly provider: string; readonly id: string } | null
    readonly effective: OpenUiResolvedModel | null
    readonly hosts: readonly OpenUiHostModelsSnapshot[]
  }>

  /** Resolves model & host under OQ-OPENUI-07 & OQ-OPENUI-09 (`env > settings > host_default`, max permissions). */
  resolveForRun(options?: {
    readonly modelOverride?: { readonly host?: string; readonly provider: string; readonly id: string }
    readonly signal?: AbortSignal
  }): Promise<OpenUiResolvedModel | null>

  runTurn(input: OpenUiRunTurnInput): Promise<OpenUiRunTurnOutput>
}
