import { WorkbenchError } from '../../../protocol.js'
import { getDefaultAgentRuntimeRegistry } from '../../agent-runtime/index.js'
import { runtimeInputSchema, type SetupOperation, type StoredBotSetupProposal, type SetupRuntime } from '../domain/setup-schema.js'

export function sameSetupRuntime(a: SetupRuntime, b: SetupRuntime): boolean {
  return a.host === b.host && a.model?.provider === b.model?.provider &&
    a.model?.id === b.model?.id && a.thinkingLevel === b.thinkingLevel
}

// Probe only the selected host. Pi needs a concrete model even when the picker shows its default.
// Keep DSH's supported "default model" preference and omit discovery metadata from saved settings.
export async function resolveSetupRuntime(
  dataDir: string,
  selection: SetupRuntime,
  expected?: SetupRuntime,
): Promise<SetupRuntime> {
  const { host, model, thinkingLevel } = selection
  const registry = getDefaultAgentRuntimeRegistry()
  const port = registry.requirePort(host)
  if (port.setupProbePolicy === 'idleSelectedModel' && !model) {
    throw new WorkbenchError('INVALID_INPUT', `请在顶部选择 ${port.displayName} 的服务商和模型。`, 400)
  }
  const { status } = await registry.probe(host, { dataDir, selectedModel: model })
  const actual = status.model
  if (!status.available || (port.requiresExplicitModel && (!actual || (!model && status.defaultModelConfirmed === false))) ||
      (model && (actual?.provider !== model.provider || actual.id !== model.id))) {
    const hint = port.requiresExplicitModel && !model ? '无法确认 Pi 的默认模型，请在顶部选择具体模型。' : '所选 Agent 或模型不可用，请重新选择后再搭建。'
    throw new WorkbenchError('INVALID_INPUT', status.message ? hint + ' ' + status.message : hint, 400)
  }
  if (port.ordinaryOnly && thinkingLevel && !status.thinkingLevels.includes(thinkingLevel)) {
    throw new WorkbenchError('INVALID_INPUT', `所选 ${port.displayName} 模型不支持当前推理档位。`, 400)
  }
  const resolved = runtimeInputSchema.parse({ ...selection, model: port.requiresExplicitModel ? actual : model })
  if (expected && !sameSetupRuntime(expected, selection) && !sameSetupRuntime(expected, resolved)) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '顶部选择或默认模型已变化，请刷新并核对后再搭建。', 409)
  }
  return resolved
}

export async function resolveChannelSeats(
  dataDir: string, creates: SetupOperation[], reviewOnly: boolean, guideProposal?: StoredBotSetupProposal,
) {
  const verified = new Map<string, SetupRuntime>()
  const seats = new Map<string, SetupRuntime>()
  for (const op of creates) {
    if (op.kind !== 'create_assistant') continue
    const role = op.scenarioId
    const pinned = guideProposal?.operations.find(row => row.kind === 'create_assistant' && row.scenarioId === role)
    if (!role || seats.has(role) || !op.runtime || !getDefaultAgentRuntimeRegistry().get(op.runtime.host)?.channelCollaboration?.receiveDelegation ||
        (guideProposal && (pinned?.kind !== 'create_assistant' || !pinned.runtime ||
         pinned.profile !== op.profile || !sameSetupRuntime(op.runtime, pinned.runtime)))) {
      throw new WorkbenchError('CONFLICT', op.name + '：成员身份或模型已变化，请重新生成提案。',409)
    }
    if ((reviewOnly || role === 'channel-coordinator' || op.profile === 'review') && op.permission === 'requestEdit') {
      throw new WorkbenchError('FORBIDDEN', op.name + '：此席位仅允许只读。',403)
    }
    const key = JSON.stringify(op.runtime)
    try {
      const rt = verified.get(key) ?? await resolveSetupRuntime(dataDir, op.runtime)
      verified.set(key,rt)
      seats.set(role,rt)
    } catch (error) {
      throw new WorkbenchError('CONFLICT', op.name + '：' + (error instanceof Error ? error.message : '运行时不可用。'),409)
    }
  }
  return seats
}

export async function probeAvailableRuntimes(dataDir: string): Promise<{
  hosts: Array<{ host: 'pi' | 'dsh', available: boolean, defaultModel: { provider: string, id: string } | null, models: Array<{ provider: string, id: string, displayName?: string }>, message: string | null }>
  defaultRuntime: { host: 'pi' | 'dsh', model: { provider: string, id: string } | null }
}> {
  const registry = getDefaultAgentRuntimeRegistry()
  const [piRes, dshRes] = await Promise.all([
    registry.probe('pi', { dataDir }).catch(() => null),
    registry.probe('dsh', { dataDir }).catch(() => null),
  ])
  const hosts: Array<{
    host: 'pi' | 'dsh'
    available: boolean
    defaultModel: { provider: string, id: string } | null
    models: Array<{ provider: string, id: string, displayName?: string }>
    message: string | null
  }> = [
    {
      host: 'pi',
      available: Boolean(piRes?.status.available),
      defaultModel: piRes?.status.model ?? null,
      models: (piRes?.models ?? []).map(m => ({ provider: m.provider, id: m.id, ...(m.displayName ? { displayName: m.displayName } : {}) })),
      message: piRes?.status.message ?? null,
    },
    {
      host: 'dsh',
      available: Boolean(dshRes?.status.available),
      defaultModel: dshRes?.status.model ?? null,
      models: (dshRes?.models ?? []).map(m => ({ provider: m.provider, id: m.id, ...(m.displayName ? { displayName: m.displayName } : {}) })),
      message: dshRes?.status.message ?? null,
    },
  ]
  const ready = hosts.find(h => h.available) ?? hosts[0]!
  return {
    hosts,
    defaultRuntime: { host: ready.host, model: ready.defaultModel },
  }
}
