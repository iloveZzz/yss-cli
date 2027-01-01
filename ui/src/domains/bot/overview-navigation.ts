import type { RouteLocationRaw, Router } from 'vue-router'
import { shallowRef, watch } from 'vue'
import { expired } from '@/services/workbench'
import type { DelegationFilterBucket } from '@/services/workbench-delegation'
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
  recentTab?: 'active' | 'archived'
}

export const overviewOrigin = 'bot-overview'
export const lastBotOverview = shallowRef<BotOverviewSnapshot>()
let savedOverviewPosition: OverviewPosition | undefined
let pendingOverviewRestore = false

// Keep the query in this window only. Never put search text or record contents
// in the URL, persisted browser history, or another task's return position.
interface CollaborationSearch {
  bucket: DelegationFilterBucket
  caller: string
  callee: string
  keyword: string
  loaded: number
  offset: number
  row?: string
}
let historySearch: { position: number; hash: string; search: CollaborationSearch } | undefined
export function rememberCollaborationSearch(search: CollaborationSearch) {
  historySearch = { position: window.history.state?.position, hash: location.hash, search }
}
export function takeCollaborationSearch() {
  if (!historySearch || expired.value || historySearch.hash !== location.hash ||
      historySearch.position !== window.history.state?.position) return
  const { search } = historySearch
  historySearch = undefined
  return search
}

watch(expired, value => {
  if (value) {
    lastBotOverview.value = undefined
    historySearch = undefined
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
  if (target.source?.kind === 'watcher') return { name: 'workbench-bots', query: { watcher: target.source.id } }
  if (target.view === 'queue' && !target.queueItemId && !target.deliveryId) {
    return { name: 'workbench-bots', query: { section: 'restart-watchers' } }
  }
  if (target.view === 'team' && target.teamSpecId) {
    return { path: '/specs/team/' + encodeURIComponent(target.teamSpecId), query: { from } }
  }
  if ((target.view === 'team' || target.view === 'spec') && target.specId) {
    return { path: '/specs/' + encodeURIComponent(target.specId), query: { from } }
  }
  return { name: 'workbench-bots', query: { attention: overviewActionId(target) } }
}

export function overviewActionId(target: BotOverviewTarget) {
  if (target.kind === 'conversation') return ''
  return target.source?.id || target.queueItemId || target.requestId || target.frozenId || target.deliveryId
}

export function returnToBotOverview(router: Router) {
  const back = window.history.state?.back
  if (typeof back === 'string' && (back === '/bots' || back.startsWith('/bots?section=') ||
    (back.startsWith('/bots?') && /[?&](collaboration|overviewTab)=/.test(back)))) {
    router.back()
    return
  }
  pendingOverviewRestore = Boolean(savedOverviewPosition)
  void router.push({ name: 'workbench-bots' })
}
