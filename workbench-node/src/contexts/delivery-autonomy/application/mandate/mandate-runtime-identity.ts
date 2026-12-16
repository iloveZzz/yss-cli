import { sha256, WorkbenchError } from '../../../../protocol.js'
import { getDefaultAgentRuntimeRegistry } from '../../../agent-runtime/index.js'
import type { StoredMandate } from '../bot-mandate-types.js'

type Target = StoredMandate['implement']
type Host = NonNullable<Target['runtimeHost']>

export function serviceDigest(dataDir: string, host: Host, model: Target['model']) {
  const port = getDefaultAgentRuntimeRegistry().requirePort(host)
  port.validateTarget?.(dataDir, model)
  return sha256(JSON.stringify([host, model?.provider, model?.id, port.channelServiceTag?.(dataDir)]))
}

export async function inspectMandateHost(
  dataDir: string, host: Host, model: Target['model'], sandboxMode: StoredMandate['sandboxMode'],
) {
  const registry = getDefaultAgentRuntimeRegistry()
  const port = registry.requirePort(host)
  const capabilities = port.automation
  const original = serviceDigest(dataDir, host, model)
  const probe = await registry.probe(host, { dataDir, selectedModel: model })
  const actual = probe.status.model
  if (!capabilities?.isolatedExecution || !capabilities.candidateWrite || !capabilities.controlledVerify ||
      !probe.status.available || probe.status.host !== host || !actual || !probe.runtimeIdentity ||
      (port.ordinaryOnly && sandboxMode === 'required') ||
      (model && (model.provider !== actual.provider || model.id !== actual.id)) ||
      !registry.isIsolatedReady(host, probe, { sandboxMode }) || original !== serviceDigest(dataDir, host, model)) {
    throw new WorkbenchError('NOT_READY', probe.status.message || probe.status.sandboxMessage ||
      '指定宿主、模型或隔离能力尚未核实。', 503)
  }
  const locked = { provider: actual.provider, id: actual.id }
  return { runtimeIdentity: probe.runtimeIdentity, model: locked, serviceDigest: serviceDigest(dataDir, host, locked) }
}
