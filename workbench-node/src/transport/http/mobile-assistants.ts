import { createHash } from 'node:crypto'
import type { BotsRoutesContext } from './context.js'
import { WorkbenchError } from '../../protocol.js'
type Row = Record<string, unknown>
function row(value: unknown): Row {
  return (value && typeof value === 'object' ? value : {}) as Row
}

export function authorizationScope(ctx: BotsRoutesContext, conv: Row, device: string) {
  const perms = ctx.bots.mobilePermissions(conv)
  const members = Object.keys(perms)
    .sort()
    .map((id) => [id, perms[id], ctx.bots.mobileAssistantRevision(id)])
  const stamp = ctx.mobileControl.findDevice(device)?.trustVersion ?? 0
  return (
    'v3:' +
    createHash('sha256')
      .update(
        JSON.stringify([
          device,
          stamp,
          conv.id,
          conv.permission,
          conv.checkout,
          conv.grant,
          conv.sandboxMode,
          conv.guiControl,
          members,
        ]),
      )
      .digest('hex')
  )
}

export async function assistantFeatures(
  ctx: BotsRoutesContext,
  id: string,
  conversationId: string,
  signal: AbortSignal,
) {
  const assistant = ctx.bots.catalog().catalog.assistants.find((a) => a.id === id && !a.archived)
  const view = conversationId ? ctx.bots.conversation(conversationId) : undefined
  const conv = view?.conversation
  if (!assistant || (conv && (conv.delegationIsolated || !ctx.bots.mobilePermissions(conv)[id])))
    throw new WorkbenchError('FORBIDDEN', '无法核对原助手。', 403)
  const runtime = row(conv?.runtime ?? row(assistant.settings).runtime)
  const host = String(runtime.host ?? ''),
    adapter = ctx.agentRuntimes.get(host)
  const requested = row(runtime.model)
  const selectedModel =
    typeof requested.id === 'string' && typeof requested.provider === 'string'
      ? { id: requested.id, provider: requested.provider }
      : null
  const probe = adapter
    ? await ctx.agentRuntimes.probe(host, { dataDir: ctx.dataDir, signal, selectedModel }).catch(() => null)
    : null
  const model = probe?.status.model
  const match =
    model && (!selectedModel || (model.provider === selectedModel.provider && model.id === selectedModel.id))
  const available = !!(probe?.status.available && match && !probe.status.legacyReadOnly)
  const spec = probe?.models.find((m) => m.provider === model?.provider && m.id === model?.id)
  const vision =
    available &&
    adapter?.supportsUserImages === true &&
    probe?.status.supportsUserImages !== false &&
    spec?.vision === 'supported'
  const canSwitch = !!(
    conv?.runtime &&
    !conv.archived &&
    (!view?.rounds.length || (!selectedModel && adapter?.requiresExplicitModel))
  )
  return {
    id,
    host,
    model: selectedModel ?? model,
    available,
    vision,
    steer: ctx.agentRuntimes.supportsMidTurnSteer(host),
    permission: conv ? ctx.bots.mobilePermissions(conv)[id] : ctx.bots.mobilePermissionCeiling(id),
    reason: !available ? '宿主或模型尚未就绪' : !vision ? '所选助手无法确认看图能力，仅支持文字' : '',
    delivery: available && !adapter?.ordinaryOnly,
    canSwitch,
    models: canSwitch
      ? (probe?.models.map(({ id, provider, displayName }) => ({ id, provider, displayName })) ?? [])
      : [],
    switchReason: canSwitch
      ? ''
      : conv?.archived
        ? '已归档话题只读'
        : !conv?.runtime
          ? '频道沿用接收助手的模型'
          : '已有执行记录，请新建会话切换模型',
  }
}
