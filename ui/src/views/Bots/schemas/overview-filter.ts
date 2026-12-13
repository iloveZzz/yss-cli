import type { BotCatalog } from '@/services/workbench-bots'
import type { OverviewFilters } from '@/domains/bot'

export function matchesOverview(filters: OverviewFilters, item: { botId: string | null; projectId: string | null; kind: string }) {
  return (filters.bot === 'all' || filters.bot === item.botId)
    && (filters.project === 'all' || (filters.project === 'none' ? !item.projectId : filters.project === item.projectId))
    && (filters.kind === 'all' || filters.kind === item.kind)
}

// The catalog already omits isolated delegations. A channel's historic assignee is not its owner.
export function activeOverviewSessions(data?: BotCatalog) {
  const owners = new Set(data && [...data.catalog.assistants, ...data.catalog.channels]
    .filter(owner => !owner.archived).map(owner => owner.id))
  return new Map(data?.conversations.filter(session => !session.archived && owners.has(session.ownerId))
    .map(session => [session.id, session]))
}
