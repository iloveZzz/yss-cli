import { agentHostLabels } from '@/services/workbench-platform'
import type { AgentModelOption } from '@/services/workbench-agent'
import { miniMaxModelLabel } from './minimax-model-label'
import type { BotRuntime } from '@/services/workbench-bots'

export function controlledModelLabel(host: 'mcode' | 'opencode', item: AgentModelOption) {
  if (host === 'mcode') return miniMaxModelLabel(item)
  const suffix = ' · ' + item.id
  const service = item.provider.split('@')[0]!
  const source = item.displayName?.endsWith(suffix) ? item.displayName.slice(0, -suffix.length)
    : item.provider.replace(/@([a-f0-9]{6})[a-f0-9]{18}$/, ' · $1')
  return { name: item.id, title: source + suffix, service, source, route: '' }
}

export function botModelLabel({ host, model }: BotRuntime) {
  if (host === 'opencode' && model) return controlledModelLabel(host, model).title
  if (model) return `${model.provider} / ${model.id}`
  return host === 'dsh' ? '默认模型' : '未选择模型'
}

export function botRuntimeLabel(runtime: BotRuntime) {
  return `${agentHostLabels[runtime.host]} · ${botModelLabel(runtime)}`
}

export function compactModelLabel({ host, model }: BotRuntime) {
  if (!model) return host === 'dsh' ? '默认模型' : '未选择模型'
  if (host === 'mcode' || host === 'opencode') {
    const { service, name } = controlledModelLabel(host, model)
    return service + ' · ' + name
  }
  return model.id
}
