import { agentHostLabels } from '@/services/workbench-platform'
import type { BotRuntime } from '@/services/workbench-bots'

export function botModelLabel({ host, model }: BotRuntime) {
  if (model) return `${model.provider} / ${model.id}`
  return host === 'dsh' ? '默认模型' : '未选择模型'
}

export function botRuntimeLabel(runtime: BotRuntime) {
  return `${agentHostLabels[runtime.host]} · ${botModelLabel(runtime)}`
}

export function compactModelLabel({ host, model }: BotRuntime) {
  if (!model) return host === 'dsh' ? '默认模型' : '未选择模型'
  return model.id
}
