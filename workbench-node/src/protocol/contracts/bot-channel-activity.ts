import { z } from 'zod'
import type { ChannelMatter, MatterScope, MatterTask } from './bot-matter.js'

const id = z.string().trim().min(1).max(128)
export const channelActivitySchema = z.object({
  channelId: id, running: z.array(id), pending: z.int().nonnegative(), decisions: z.int().nonnegative().optional(), checking: z.boolean(),
})
export type ChannelActivity = z.infer<typeof channelActivitySchema>

export function latestAttempts(item: ChannelMatter) {
  const tasks = new Map<string, MatterTask>()
  for (const task of item.tasks) {
    const previous = tasks.get(task.id)
    if (!previous || previous.attempt < task.attempt ||
        (previous.attempt === task.attempt && previous.updatedAt < task.updatedAt)) tasks.set(task.id, task)
  }
  return [...tasks.values()]
}

export function onHold(item: ChannelMatter, id: string, jobId?: string | null) {
  return item.writeHolds?.some(h => h.role === 'all' || h.actors.includes(id) || (jobId && h.jobIds.includes(jobId)))
}

export function pendingScope(item: ChannelMatter, scope: MatterScope) {
  return scope.status === 'pending' && !scope.withdrawnAt && !onHold(item, scope.assistantId) &&
    !item.writeHolds?.some(h => h.scopeIds.includes(scope.id)) && !item.unavailableMemberIds.includes(scope.assistantId) &&
    !item.revokedRecipientIds?.includes(scope.assistantId)
}

export function canReviewScopes(item: ChannelMatter) {
  return !['stopping','completed','terminated'].includes(item.status) && item.plan?.confirmation !== 'required' &&
    !!item.projectId && !item.deliveryAmbiguous && !item.proposedGoal && !item.sourceChange
}

export function executing(item: ChannelMatter, task: MatterTask) {
  return task.status === 'running' && !!task.jobId && !!task.startedAt && !task.endedAt &&
    !['stopping','completed','terminated'].includes(item.status) && !onHold(item, task.calleeAssistantId, task.jobId) &&
    !item.unavailableMemberIds.includes(task.calleeAssistantId) && !item.revokedRecipientIds?.includes(task.calleeAssistantId) &&
    !item.rounds.some(r => r.jobId === task.jobId && (r.endedAt || r.status !== 'running'))
}

export function needsDecision(item: ChannelMatter) {
  if (item.status === 'completed' || item.status === 'terminated' || item.status === 'stopping') return false
  return item.status === 'authorization' || item.status === 'blocked' && !item.takenOver && !item.deferred ||
    !!item.proposedGoal || !!item.sourceChange || item.plan?.confirmation === 'required' ||
    item.hostUnavailable || !!item.unavailableMemberIds.length ||
    item.scopes.some(scope => scope.status === 'pending' && !scope.withdrawnAt)
}

// A direct conversation only needs these aggregates, never another channel's briefs or approvals.
export function channelActivity(items: ChannelMatter[], canManage: boolean): ChannelActivity[] {
  const channels = new Map<string, { running: Set<string>; pending: Set<string>; decisions: number; checking: boolean }>()
  for (const item of items) {
    if (['completed','terminated'].includes(item.status)) continue
    const row = channels.get(item.channelId) ?? { running: new Set<string>(), pending: new Set<string>(), decisions: 0, checking: false }
    channels.set(item.channelId, row)
    if (needsDecision(item)) row.decisions++
    if (item.status === 'stopping') { row.checking = true; continue }
    if (canManage && canReviewScopes(item)) {
      for (const s of item.scopes) if (pendingScope(item,s)) row.pending.add(JSON.stringify([item.id,s.id]))
    }
    for (const task of latestAttempts(item)) {
      if (executing(item, task)) row.running.add(task.calleeAssistantId)
      if (task.status === 'unverifiable' || task.status === 'canceling') row.checking = true
    }
    for (const round of item.rounds) {
      if (round.delegationId || round.endedAt) continue
      if (round.status === 'unverifiable' || onHold(item,round.assistantId,round.jobId)) row.checking = true
      else if (round.status === 'running' && !item.unavailableMemberIds.includes(round.assistantId) && !item.revokedRecipientIds?.includes(round.assistantId)) row.running.add(round.assistantId)
    }
  }
  return [...channels].map(([channelId, row]) => ({
    channelId, running: [...row.running], pending: row.pending.size, decisions: row.decisions, checking: row.checking,
  }))
}
