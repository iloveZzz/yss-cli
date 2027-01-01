import type { BotCatalog, BotOverviewItem, BotOverviewSnapshot } from '@/services/workbench-bots'
import type { OverviewFilters } from '@/domains/bot'
import type { BoardCollaboration } from '@yss/protocol/contracts/bot-delegation'

export type CollaborationRow = {
  kind: 'collaboration'
  id: string
  botId: string
  projectId: string | null
  section: BoardCollaboration['section']
  sortTime: string
  collaboration: BoardCollaboration
}
export type RunBoardRow = BotOverviewItem | CollaborationRow

// A visible recipient round and its collaboration represent the same work.
// The caller's own job is distinct, even if it has exactly the same title.
export function mergeRuns(rows: BotOverviewItem[], cards: BoardCollaboration[] = []): RunBoardRow[] {
  if (!cards.length) return rows
  const recipients = new Set<string>()
  const unique = new Map<string, CollaborationRow>()
  for (const card of cards) {
    if (unique.has(card.id)) continue
    if (card.conversationId && card.jobId) recipients.add(card.conversationId + ':' + card.jobId)
    unique.set(card.id, {
      id: 'collaboration:' + card.id, kind: 'collaboration', botId: card.calleeId,
      projectId: card.projectId, section: card.section, sortTime: card.updatedAt, collaboration: card,
    })
  }
  const ordinary = rows.filter(({ target }) => target.kind !== 'conversation' || !target.jobId ||
    !recipients.has(target.conversationId + ':' + target.jobId))
  const order = { attention: 0, running: 1, recent: 2 }
  return [...ordinary, ...unique.values()].sort((a, b) => order[a.section] - order[b.section] ||
    (a.section === 'attention' ? 1 : -1) * (a.sortTime ?? '').localeCompare(b.sortTime ?? ''))
}

export function matchesOverview(filters: OverviewFilters, item: RunBoardRow) {
  return (filters.bot === 'all' || filters.bot === item.botId ||
      (item.kind === 'collaboration' && filters.bot === item.collaboration.callerId))
    && (filters.project === 'all' || (filters.project === 'none' ? !item.projectId : filters.project === item.projectId))
    && (filters.kind === 'all' || filters.kind === item.kind)
}

// The strip and the selector use the very same assistant IDs. Counts only
// describe visible overview entries, never schedules, capacity or success.
export function overviewRoster(bots: BotOverviewSnapshot['bots'], items: RunBoardRow[], filters: OverviewFilters) {
  const group = { ...filters, bot: 'all' }
  const names = new Map<string, number>()
  const rows = bots.map(bot => {
    names.set(bot.name, (names.get(bot.name) ?? 0) + 1)
    return { ...bot, label: bot.name, attention: 0, running: 0, recent: 0 }
  })
  const byId = new Map(rows.map(row => [row.id, row]))
  for (const row of rows) {
    if ((names.get(row.name) ?? 0) > 1) row.label += ' · ' + row.id.slice(-8)
  }
  for (const item of items) {
    if (!matchesOverview(group, item)) continue
    const participants = item.kind === 'collaboration' ? [item.botId, item.collaboration.callerId] : [item.botId]
    for (const id of new Set(participants)) {
      const row = id && byId.get(id)
      if (row) row[item.section]++
    }
  }
  return rows
}

// The catalog already omits isolated delegations. A channel's historic assignee is not its owner.
export function activeOverviewSessions(data?: BotCatalog) {
  const owners = new Set(data && [...data.catalog.assistants, ...data.catalog.channels]
    .filter(owner => !owner.archived).map(owner => owner.id))
  return new Map(data?.conversations.filter(session => !session.archived && owners.has(session.ownerId))
    .map(session => [session.id, session]))
}
