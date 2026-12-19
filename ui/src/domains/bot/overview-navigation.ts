import type { RouteLocationRaw, Router } from 'vue-router'
import { shallowRef, watch } from 'vue'
import { expired } from '@/services/workbench'
import type { BotOverviewItem, BotOverviewSection, BotOverviewSnapshot, BotOverviewTarget } from '@/services/workbench-bots'

export interface OverviewFilters {
  bot: string
  project: string
  kind: string
}

export interface OverviewPosition {
  filters: OverviewFilters
  scroll: number
  columnScroll?: Partial<Record<BotOverviewSection, number>>
  section?: BotOverviewSection
  trigger?: string
  triageOpen: boolean
  recentTab?: 'active' | 'archived'
}

export const overviewOrigin = 'bot-overview'
export const lastBotOverview = shallowRef<BotOverviewSnapshot>()
let savedOverviewPosition: OverviewPosition | undefined
let pendingOverviewRestore = false

watch(expired, value => {
  if (value) {
    lastBotOverview.value = undefined
    savedOverviewPosition = undefined
    pendingOverviewRestore = false
  }
}, { flush: 'sync' })

export function rememberOverviewPosition(position: OverviewPosition) {
  savedOverviewPosition = position
  pendingOverviewRestore = false
}

export function consumePendingOverviewPosition(): OverviewPosition | undefined {
  if (!pendingOverviewRestore) return undefined
  pendingOverviewRestore = false
  const position = savedOverviewPosition
  savedOverviewPosition = undefined
  return position
}

function compactQuery(entries: Record<string, string | null | undefined>): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(entries)) {
    if (typeof value === 'string' && value.length > 0) result[key] = value
  }
  return result
}

// Older snapshots carried the source type in the row key, with an unrelated delivery in the target.
export function withOverviewSource(row: BotOverviewItem): BotOverviewItem {
  if (row.target.kind !== 'engineering' || row.target.source) return row
  const [prefix, id, extra] = row.id.split(':')
  if (!id || extra !== undefined) return row
  const kind = prefix === 'cognitive' ? 'review' : prefix === 'l1-draft' ? 'draft'
    : prefix === 'coordinator' || prefix === 'watcher' ? prefix : undefined
  return kind ? { ...row, target: { ...row.target, source: { kind, id } } } : row
}

export function overviewDestination(target: BotOverviewTarget): RouteLocationRaw {
  const from = overviewOrigin
  if (target.kind === 'conversation') {
    return {
      name: 'workbench-bots',
      query: compactQuery({
        from,
        conversation: target.conversationId,
        round: target.roundId,
        question: target.questionId,
        receipt: target.state === 'receipt' ? target.requestId : undefined,
        record: target.state,
      }),
    }
  }
  if (target.source) {
    const { kind, id } = target.source
    return kind === 'watcher'
      ? { name: 'workbench-bots', query: { watcher: id } }
      : { name: 'bot-deliveries', query: { from, [kind]: id } }
  }
  if (target.view === 'queue' && !target.queueItemId && !target.deliveryId) {
    return { name: 'workbench-bots', query: { section: 'restart-watchers' } }
  }
  if (target.view === 'queue' && target.queueItemId) {
    return { path: '/jobs', query: compactQuery({ from, queue: target.queueItemId }) }
  }
  const baseQuery = compactQuery({
    from,
    frozen: target.frozenId,
    request: target.requestId,
    mandate: target.mandateId,
    record: target.record,
  })
  if (target.view === 'team' && target.teamSpecId) {
    return { path: '/specs/team/' + encodeURIComponent(target.teamSpecId), query: { from } }
  }
  if ((target.view === 'team' || target.view === 'spec') && target.specId) {
    return { path: '/specs/' + encodeURIComponent(target.specId), query: { from } }
  }
  return {
    name: 'bot-deliveries',
    params: { deliveryId: target.deliveryId },
    query: compactQuery({ ...baseQuery, section: target.view }),
  }
}

export function returnToBotOverview(router: Router) {
  const back = window.history.state?.back
  if (typeof back === 'string' && (back === '/bots' || back.startsWith('/bots?section='))) {
    router.back()
    return
  }
  pendingOverviewRestore = Boolean(savedOverviewPosition)
  void router.push({ name: 'workbench-bots' })
}
