import type { OverviewFilters } from '@/domains/bot'

export function matchesOverview(filters: OverviewFilters, item: { botId: string | null; projectId: string | null; kind: string }) {
  return (filters.bot === 'all' || filters.bot === item.botId)
    && (filters.project === 'all' || (filters.project === 'none' ? !item.projectId : filters.project === item.projectId))
    && (filters.kind === 'all' || filters.kind === item.kind)
}
