export { createManagedSubagents, type SubagentScope } from './shared/managed-subagents.js'
export { HOME_ACTIONS, HOME_FILE_ACTIONS, homeActionHint, homeInputHint } from './shared/file-tool-definitions.js'
export { searchWorkspaceFiles, listAllowedFiles, workspaceSampler } from './shared/workspace-files.js'
export {
  assertRuntimeNotRetired,
  classifyAgentError,
  isActiveAgentHost,
  isLegacyReadOnlyHost,
  normalizeActiveAgentHost,
  type ActiveAgentHostId,
  type AgentCapabilityBadge,
  type AgentErrorCategory,
  type AgentExecutionPort,
  type AutomationCapabilities,
  type NativeSubagentCapabilities,
  type ChannelCollaborationCapabilities,
  type MemoryAnalysisPurpose,
  type AgentExtensionPolicy,
  type AgentHostKind,
  type AgentLifecycleState,
  type AgentModelImageLimits,
  type AgentModelRole,
  type AgentModelSpec,
  type AgentProbeInput,
  type AgentProbeResult,
  type AgentRuntimeStatus,
  type AgentSandboxMode,
  type AgentSteerInput,
  type AgentSteerResult,
  type AgentToolHintMode,
  type AgentTrackedSteer,
  type AgentTurnConfiguration,
  type AgentTurnRequest,
  type AgentTurnResult,
  type AgentCanonicalTool,
  type NormalizedAgentError,
  type NormalizedModelListResult,
  type NormalizedProbeResult,
  type PiRuntimeSourceKind,
  type PreparedSessionHandle,
  type RuntimeModelListInput,
  type RuntimeProbeInput,
  type SessionPrepareInput,
} from './types.js'
export {
  AgentRuntimeRegistry,
  getDefaultAgentRuntimeRegistry,
  setDefaultAgentRuntimeRegistry,
  type AgentRuntimeRegistryOptions,
} from './registry.js'
export type {
  PiManagerOptions,
  PiOpsJobKind,
  PiOpsJobRecord,
  PiOpsJobStatus,
  PiPrerequisiteStatus,
  PiRuntimeManager,
  PiRuntimeOverview,
  PiUpdatesCheckResult,
} from './pi/pi-manager.js'
export type {
  DiscoveredSharedExtension,
  SharedExtensionsInspection,
  TurnExtensionDecisionItem,
  TurnExtensionPlan,
  WebAccessConfigSummary,
} from './pi/pi-extensions-resolver.js'
export type { PiPreferredSource, PiWorkbenchConfig } from './pi/pi-workbench-config.js'
export { DSH_SANDBOX_EXEC_PATH } from './shared/constants.js'
export function isPiAgentHost(value: unknown): boolean {
  return value === 'pi'
}
export { StderrRingBuffer } from './shared/stderr-ring-buffer.js'
export {
  startEditServer,
  type DshFileReadEvent,
  type DshFileWriteEvent,
  type EditServerHandle,
  type EditServerOptions,
  type StructuredInputField,
  type StructuredInputRequest,
} from './shared/edit-server.js'

export { createResultBatch, diagnosticPage, mergePage, type PageLedger } from './shared/context-page.js'
export { assertAgentHost, captureAgentPolicy, dshOnlyMessage, withAgentPolicy, type AgentPolicy } from './agent-policy.js'
