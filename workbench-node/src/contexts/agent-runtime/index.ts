export * from './types.js'
export {
  AgentRuntimeRegistry,
  getDefaultAgentRuntimeRegistry,
  setDefaultAgentRuntimeRegistry,
  type AgentRuntimeRegistryOptions,
} from './registry.js'
export { DshExecutionAdapter, DshExecutionAdapter as DshRuntimeAdapter, type DshAdapterDeps } from './dsh/dsh-adapter.js'
export { PiExecutionAdapter, PiExecutionAdapter as PiRuntimeAdapter, type PiAdapterDeps } from './pi/pi-adapter.js'
export {
  PiRuntimeManager,
  type PiManagerOptions,
  type PiOpsJobKind,
  type PiOpsJobRecord,
  type PiOpsJobStatus,
  type PiPrerequisiteStatus,
  type PiRuntimeOverview,
  type PiUpdatesCheckResult,
} from './pi/pi-manager.js'
export {
  PI_BUILTIN_SPECS,
  PI_CURATED_EXTENSIONS,
  PI_MIN_COMPATIBLE_VERSION,
  PI_RECOMMENDED_VERSION,
  PI_ROLE_PRESETS,
} from './pi/pi-catalog.js'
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
