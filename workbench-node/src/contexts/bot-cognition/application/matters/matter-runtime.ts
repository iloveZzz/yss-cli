import { channelPermission, conversationPermission } from '../../../../protocol/contracts/bot-access.js'
import type { MatterRuntimePorts } from './matter-runtime-ports.js'
import { checkHome, eligibleHomes } from './matter-home.js'
import { MatterAudience } from './matter-audience.js'
import { supportsCoordination } from '../channel-membership.js'
import type { DelegationTaskRecord } from '../../../../protocol/contracts/bot-delegation.js'
import { WorkbenchError } from '../../../../protocol.js'
import type { ChannelMatter } from '../../../../protocol/contracts/bot-matter.js'
import type { ModelRow } from '../../../../store.js'
import { MemberCapabilities } from './member-capabilities.js'
import { type LocalBotsAdmin } from '../admin/local-bots-admin.js'
import type { DelegationMatterPolicy } from '../delegation/delegation-types.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import { matchingDeliveries } from './matter-delivery.js'
import { instructionText } from '../../../../protocol/contracts/bot-matter-control.js'
import type { MatterContext } from './matter-selection.js'
import { MatterArchive } from './matter-service.js'

function validScope(path: string): boolean {
  if (!path || /[\\:*?"<>|\u0000-\u001f]/.test(path)) return false
  return path.replace(/\/$/, '').split('/').every(part =>
    Boolean(part) && part !== '.' && part !== '..' && part === part.trim() && !part.endsWith('.'))
}

function scopeCovers(scope: string, path: string) {
  if (!validScope(path) || !validScope(scope)) return false
  return scope.endsWith('/') ? path.startsWith(scope) : scope === path
}

function held(m: ChannelMatter, actor: string) {
  return m.writeHolds?.some(h => h.role === 'all' || h.actors.includes(actor)) ?? false
}

function forbidden(reason: string): never { throw new WorkbenchError('FORBIDDEN', reason, 403) }

const isLive = (m: ChannelMatter) => !['completed', 'terminated', 'stopping'].includes(m.status)
// Shared channel membership and read access for records from earlier versions.
export class ChannelMatterRuntime extends MatterAudience {
  readonly service: MatterArchive
  private readonly snapshots = new Map<string, { until: number, value: ReturnType<LocalBotsAdmin['checkout']> }>()
  readonly capabilities: MemberCapabilities
  constructor(protected readonly ports: MatterRuntimePorts) {
    super()
    this.capabilities = new MemberCapabilities(ports)
    this.service = new MatterArchive(ports.directory)
  }

  homes(conversationId: string) {
    const ctx = this.context(conversationId)
    return eligibleHomes(this.ports, ctx.projectId, ctx.projectIds ?? [])
  }

  capabilitySummary(conversationId: string, allowed?: readonly string[] | Set<string>) {
    return this.capabilities.summary(this.context(conversationId), () => this.homes(conversationId), allowed)
  }

  private capable(id: string) { return supportsCoordination(this.settings(id)) }

  context(conversationId: string, allowInactive = false): MatterContext {
    const conv = this.ports.directory.find('botConversation', conversationId)
    const catalog = this.ports.directory.find('botCatalog', 'main')
    const channel = asArray(catalog?.channels).find(item => item.id === conv?.ownerId)
    if (!conv || !channel) throw new WorkbenchError('NOT_FOUND', '未找到频道对话。', 404)
    const projectId = String(asObject(conv.checkout).projectId ?? '')
    const active = !channel.archived && !conv.archived && !this.ports.invalidated(conversationId) && !conv.unavailableProject && (!projectId || this.readable(projectId))
    if (!active && !allowInactive) {
      throw new WorkbenchError('CONFLICT', '频道或绑定工程已失效，请先核对原对话和检出。', 409)
    }
    const settings = asObject(channel.settings)
    const channelReadOnly = conversationPermission(conv.permission, channelPermission(settings)) === 'readOnly'
    const assignments = this.channelAssignments(channel, catalog, projectId)
    const { unassignedMemberIds } = assignments
    const result: MatterContext = {
      capability: id => this.capabilities.describe(result, id),
      ...assignments, channelReadOnly,
      routing: settings.routing as MatterContext['routing'],
      defaultAssistantId: String(settings.defaultAssistantId),
      conversationId, channelId: String(channel.id), projectId, hostId: String(settings.coordinatorId ?? settings.defaultAssistantId),
      canHost: id => active && !unassignedMemberIds.includes(id) && this.capable(id) && this.options(id).delegation.canDelegate,
    }
    return result
  }

  async projects(conversationId: string) {
    const ctx = this.context(conversationId, true)
    const rows = ctx.memberIds.filter(id => !ctx.unassignedMemberIds?.includes(id))
      .flatMap(id => [...new Set([ctx.projectId, ctx.projectsByMember?.[id] ?? ''])]
        .filter(pid => pid && this.folder(id, pid)).map(pid => ({ id, pid })))
    const result = await Promise.all(rows.map(async ({ id, pid }) => {
      // Display snapshots only. Authorization and each write do a new checkout inspection.
      let cached = this.snapshots.get(pid)
      if (!cached || cached.until < Date.now()) {
        cached = { until: Date.now() + 15000, value: this.ports.admin.checkout(pid) }
        this.snapshots.set(pid, cached)
      }
      const checkout = await cached.value.catch(() => null)
      return checkout && { assistantId: id, projectId: pid, projectName: checkout.name, effective: ctx.projectsByMember?.[id] === pid, checkout: checkout.identity,
        canWrite: !ctx.channelReadOnly && this.mayEdit(id, pid) }
    }))
    return result.filter(row => row !== null)
  }

  canReviewTree(task: DelegationTaskRecord, paths: string[], cleanup: boolean) {
    const m = task.matterId && this.service.get(task.matterId)
    const actor = task.calleeAssistantId
    const project = task.targetProjectId
    if (!m || !project || m.conversationId !== task.rootConversationId || m.channelId !== task.parentChannelId && !task.parentDelegationId ||
        this.ports.invalidated(m.conversationId) || !this.folder(actor,project)) return false
    const catalog = this.ports.directory.find('botCatalog', 'main')
    const channel = asArray(catalog?.channels).find(item => item.id === m.channelId && !item.archived)
    const members = asObject(channel?.settings).memberIds
    const ctx = this.context(m.conversationId, true)
    if (!m.projectId || ctx.unassignedMemberIds?.includes(actor) || !checkHome(m,project) || (task.effectivePermission !== 'readOnly' && ctx.channelReadOnly)) return false
    if (!Array.isArray(members) || !members.includes(actor) || !members.includes(task.callerAssistantId)) return false
    if (!cleanup && isLive(m)) {
      try { this.assertRecipient(m, actor, project, task.recipientDigest) } catch { return false }
    }
    if (!cleanup && task.effectivePermission === 'readOnly') return true
    const grants = m.scopes.filter(s => s.assistantId === actor && s.projectId === project &&
      s.checkout === task.attempts.at(-1)?.checkoutIdentity && s.status !== 'pending')
    if (cleanup && (held(m,actor) || m.status === 'stopping' || !this.mayEdit(actor, project))) return false
    return grants.some(s => s.status === 'approved' && !s.withdrawnAt) && paths.every(path => {
      const grant = grants.findLast(s => scopeCovers(s.scope, path))
      return grant?.status === 'approved' && !grant.withdrawnAt
    })
  }

  matchingDelivery(goal: string, projectId: string) {
    return matchingDeliveries(this.ports.listDeliveries(), instructionText(goal), this.readable, [projectId])
      .find(delivery => delivery.projectIds.includes(projectId))?.id
  }

  readonly policy: DelegationMatterPolicy = {
    canDelegate: caller => !caller.matterId && (!caller.channelId || this.context(caller.parentDelegationId ? caller.rootConversationId : caller.conversationId).channelId === caller.channelId),
    canTarget: (caller, target) => !caller.matterId && (!caller.channelId ||
      this.context(caller.parentDelegationId ? caller.rootConversationId : caller.conversationId).memberIds.includes(target)),
    authorize: (task, phase) => {
      if (!task.matterId) return {}
      if (phase !== 'read') forbidden('旧频道事项已停止执行。')
      const m = this.service.require(task.matterId)
      if (task.rootConversationId !== m.conversationId) forbidden('原委派来源不匹配。')
      const ctx = this.context(m.conversationId)
      if (!ctx.memberIds.includes(task.callerAssistantId)) forbidden('原发起人已不在频道内。')
      if (!m.projectId && task.targetProjectId) forbidden('原委派未获准使用工程。')
      this.assertRecipient(m, task.callerAssistantId, undefined, task.callerDigest, true)
      return {}
    },
    authorizeSummary: batch => {
      if (batch.matterId) forbidden('旧频道事项已停止执行。')
      return {}
    },
  }
}
