import { WorkbenchError } from '../../../protocol.js'
import { type ChannelCollaborationCapabilities, getDefaultAgentRuntimeRegistry, normalizeActiveAgentHost } from '../../agent-runtime/index.js'
import { asObject } from './local-bot-prompt.js'

export function channelRuntimeCatalog() {
  const registry = getDefaultAgentRuntimeRegistry()
  return registry.listSupportedHosts().flatMap(host => {
    const capabilities = registry.requirePort(host).channelCollaboration
    return capabilities ? [{ host, requiresExplicitModel: registry.requiresExplicitModel(host), ...capabilities }] : []
  })
}

export function collaborationIssue(settings: unknown, capability: keyof ChannelCollaborationCapabilities, dataDir?: string) {
  const runtime = asObject(asObject(settings).runtime)
  const host = normalizeActiveAgentHost(runtime.host)
  const registry = getDefaultAgentRuntimeRegistry()
  const model = asObject(runtime.model)
  const port = host && registry.get(host)
  if (!host || !port?.channelCollaboration?.[capability]) return '当前运行时不支持此频道职责，请更换支持协作的运行时。'
  if (registry.requiresExplicitModel(host) && !(model.id && model.provider)) return '请先选择服务商和模型。'
  if (dataDir && port.validateTarget) {
    try { port.validateTarget(dataDir, { provider: String(model.provider), id: String(model.id) }) }
    catch { return '服务或模型已失效，请重新选择。' }
  }
  return null
}

export function supportsCoordination(settings: unknown, capability: keyof ChannelCollaborationCapabilities = 'coordinate') {
  return !collaborationIssue(settings, capability)
}

export function checkCoordinator(ids: string[], id: string, member: { archived?: unknown; settings?: unknown } | undefined, canDelegate: boolean, dataDir?: string) {
  const issue = !ids.includes(id) || !member || member.archived ? '请重新选择在用频道成员。'
    : !canDelegate ? '请启用主动委派或更换成员。'
    : collaborationIssue(member.settings, 'coordinate', dataDir) ?? collaborationIssue(member.settings, 'delegate')
  if (issue) throw new WorkbenchError('CONFLICT', String(asObject(member?.settings).name || '频道协调员') + '：' + issue, 409)
}
