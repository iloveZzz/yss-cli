import type { ModelRow } from '../../../store.js'
import type { ChannelRouting, Consultation } from '../../../protocol/contracts/bot-professional-routing.js'
import { WorkbenchError } from '../../../protocol.js'
import { type ChannelCollaborationCapabilities, getDefaultAgentRuntimeRegistry, normalizeActiveAgentHost } from '../../agent-runtime/index.js'
import { retainedMemberSettings } from '../domain/channel-member-skills.js'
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

// A snapshot can restore duties and examples. Only the current channel can
// supply grants, and only for identities that are still members.
export function routingForMembers<T extends ChannelRouting>(value: T | undefined, members: string[],
  authority: ChannelRouting | null | undefined = value) {
  if (!value) return
  const keep = new Set(members)
  const subset = <T>(items: Record<string, T>) => Object.fromEntries(Object.entries(items).filter(([id]) => keep.has(id)))
  return { ...value, examples: subset(value.examples),
    baseline: value.baseline && subset(value.baseline),
    preferred: value.preferred && Object.fromEntries(Object.entries(value.preferred).filter(([, id]) => keep.has(id))),
    textGrants: authority?.textGrants && subset(authority.textGrants),
    selectorGrant: authority?.selectorGrant }
}

// Derive restored settings and removals from the same set of active identities.
export function restoreChannelMembers(snapshot: ModelRow, current: ModelRow, active: ReadonlySet<string>) {
  const settings = structuredClone(snapshot)
  const members = (Array.isArray(settings.memberIds) ? settings.memberIds.map(String) : []).filter(id => active.has(id))
  const validSet = new Set(members)
  const removed = new Set(Array.isArray(current.memberIds) ? current.memberIds.map(String).filter(id => !validSet.has(id)) : [])
  const duties = asObject(settings.memberDuties)
  settings.memberIds = members
  settings.memberDuties = Object.fromEntries(members.filter(id => typeof duties[id] === 'string').map(id => [id, duties[id]]))
  settings.routing = routingForMembers(settings.routing as ChannelRouting | undefined, members,
    (current.routing as ChannelRouting | undefined) ?? null)
  Object.assign(settings, retainedMemberSettings(current, members, asObject(settings.memberProjects), settings.unassignedMemberIds ?? []))
  return { settings, validSet, removed }
}

// A waiting recipient has no job yet. Index the accepted roster as well as
// actual attempts, independent of ledger order and including unknown receipts.
export function pendingConsultations(history: ModelRow[]) {
  const roots = new Map<string, { conversation: string; members: string[] }>()
  const settled = new Map<string, Set<string>>()
  const pending = new Map<string, Set<string>>()
  function add(map: Map<string, Set<string>>, key: string, member: string) {
    if (!map.has(key)) map.set(key, new Set())
    map.get(key)!.add(member)
  }
  for (const row of history) {
    const bot = asObject(row.bot)
    const group = bot.consultation as Consultation | undefined
    if (!group) continue
    const conversation = String(bot.conversationId)
    const member = String(bot.assistantId)
    if (group.root === row.id) roots.set(group.root, { conversation, members: group.members })
    if (asObject(row.error).code === 'native_exit_unverified' ||
        !['completed', 'succeeded', 'failed', 'stopped', 'canceled', 'cancelled'].includes(String(row.status)))
      add(pending, conversation, member)
    else if (!group.attempt) add(settled, group.root, member)
  }
  for (const [root, { conversation, members }] of roots) {
    for (const id of members) if (!settled.get(root)?.has(id)) add(pending, conversation, id)
  }
  return pending
}

export function checkConsultationRemoval(history: ModelRow[], removed: Set<string>) {
  for (const waiting of pendingConsultations(history).values()) {
    if ([...removed].some(id => waiting.has(id)))
      throw new WorkbenchError('CONFLICT', '该成员仍有等待执行或待核实的独立答复，请先核实原请求。', 409)
  }
}
