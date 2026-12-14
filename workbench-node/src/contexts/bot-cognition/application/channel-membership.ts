import { WorkbenchError } from '../../../protocol.js'
import { getDefaultAgentRuntimeRegistry, normalizeActiveAgentHost } from '../../agent-runtime/index.js'
import { asObject } from './local-bot-prompt.js'

export function supportsCoordination(settings: unknown) {
  const runtime = asObject(asObject(settings).runtime)
  const host = normalizeActiveAgentHost(runtime.host)
  const registry = getDefaultAgentRuntimeRegistry()
  const model = asObject(runtime.model)
  return !!host && !!registry.get(host) && !registry.get(host)?.ordinaryOnly &&
    (!registry.requiresExplicitModel(host) || !!(model.id && model.provider))
}

export function checkCoordinator(ids: string[], id: string, member: { archived?: unknown; settings?: unknown } | undefined, canDelegate: boolean) {
  if (!ids.includes(id) || !member || member.archived || !canDelegate || !supportsCoordination(member.settings)) {
    throw new WorkbenchError('CONFLICT', '协调员须为在用频道成员，具备委派能力并配置可用的运行时和模型。请重新选择。', 409)
  }
}
