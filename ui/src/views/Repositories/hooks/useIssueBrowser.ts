import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { expired } from '@/services/workbench'
import {
  getIssueDetail, getIssuePage, getIssueSources, type IssueSource, type IssueSummary,
  type IssueState, type IssueProblem, type IssueDetail
} from '@/services/workbench-issues'
import { identityChanged, losesIssueAccess, transportIssue } from '../schemas/issues'

export type IssueFilters = { state: string; repo: string; collapsed: boolean; order: string }
export type IssueRow = {
  key: string
  names: string[]
  source: IssueSource
  item: IssueSummary
}
type Cursor = {
  source: IssueSource
  names: string[]
  items: Map<number, IssueRow>
  page: number | null
  error?: string
  incomplete?: boolean
  identity?: string
  frontier: number
}
type Reader = { source: IssueSource; number: number; result?: IssueDetail; problem?: IssueProblem; busy?: boolean }
const instance = (s: IssueSource) => s.platform + '|' + s.origin
const repository = (s: IssueSource) => instance(s) + '|' + s.slug
const updated = (item: IssueRow['item']) => Date.parse(item.updatedAt ?? '') || 0
const batchSize = 3

export function useIssueBrowser(project: Ref<string | undefined>, platform: Ref<string>,
  filters: IssueFilters, query: Ref<string>) {
  const cursors = shallowRef<Cursor[]>([])
  const notices = shallowRef<string[]>([])
  const busy = shallowRef(false)
  const readAt = shallowRef<string>()
  const reader = shallowRef<Reader>()
  const page = shallowRef(1)
  const identities = new Map<string, string>()
  const blocked = new Set<string>()
  let request: AbortController | undefined
  let detailRequest: AbortController | undefined
  const sources = computed(() => [...new Map(cursors.value.map(c => [c.source.url, c.source])).values()])
  const selected = computed(() => cursors.value.filter(c => !filters.repo || c.source.url === filters.repo))
  const warnings = computed(() => [...notices.value, ...selected.value.flatMap(c => {
    const note = c.error || (c.incomplete ? '部分记录待核对' : '')
    return note ? [c.source.origin + ' · ' + c.source.slug + ' · ' + note] : []
  })])
  const hasMore = computed(() => selected.value.some(c => c.page !== null && !c.error))
  const oldest = computed(() => filters.order === 'oldest')
  const rank = (stamp: number) => oldest.value ? -stamp : stamp
  const results = computed(() => {
    const rows = selected.value.flatMap(c => [...c.items.values()])
    // A slower source may still have newer items. Keep the tail until it is safe to merge.
    const frontier = Math.max(-Infinity, ...selected.value.map(c => c.page && !c.error ? c.frontier : -Infinity))
    return rows.filter(({ item }) => rank(updated(item)) > frontier)
      .sort((a, b) => rank(updated(b.item)) - rank(updated(a.item)) || a.key.localeCompare(b.key))
  })
  const visible = computed(() => results.value.slice((page.value - 1) * 25, page.value * 25))
  const complete = computed(() => selected.value.length > 0 && !busy.value && !hasMore.value && !warnings.value.length)
  function closeReader() {
    detailRequest?.abort()
    reader.value = undefined
  }

  function invalidate(cursor: Cursor, error: IssueProblem) {
    const key = instance(cursor.source)
    const whole = ['authentication', 'identityChanged', 'missingTool'].includes(error.code)
    if (whole) blocked.add(key)
    for (const c of cursors.value) {
      if (whole ? instance(c.source) !== key : repository(c.source) !== repository(cursor.source)) continue
      c.items.clear()
      c.identity = undefined
      c.error = error.message
      if (reader.value?.source.id === c.source.id) closeReader()
    }
    cursors.value = [...cursors.value]
    page.value = 1
  }

  async function read(cursor: Cursor, signal: AbortSignal) {
    const { source, page: next } = cursor
    const key = instance(source)
    if (!next || blocked.has(key) || cursor.error || signal.aborted) return
    try {
      const result = await getIssuePage({
        sourceId: source.id, state: filters.state as IssueState,
        oldest: oldest.value || undefined, query: query.value, page: next,
      }, signal)
      if (signal.aborted || cursor.error || blocked.has(key)) return
      if (result.identity && identities.has(key) && identities.get(key) !== result.identity) return invalidate(cursor, identityChanged)
      if ('issue' in result) {
        if (losesIssueAccess(result.issue) || result.issue.code === 'missingTool') return invalidate(cursor, result.issue)
        cursor.error = result.issue.message
        return
      }
      identities.set(key, result.identity)
      cursor.identity = result.identity
      for (const item of result.items) {
        cursor.items.set(item.number, { key: repository(source) + '|' + item.number, item, names: cursor.names, source })
        if (item.uncertain) cursor.incomplete = true
      }
      cursor.page = result.nextPage
      cursor.incomplete ||= result.incomplete
      if (result.items.length) cursor.frontier = rank(updated(result.items.at(-1)!))
      if (result.frontier) cursor.frontier = rank(Date.parse(result.frontier))
    } catch (cause) {
      if (signal.aborted) return
      const error = transportIssue(cause)
      if (losesIssueAccess(error)) invalidate(cursor, error)
      else cursor.error = error.message
    }
  }

  async function load(signal: AbortSignal) {
    busy.value = true
    try {
      const pending = selected.value.filter(c => c.page && !c.error)
      for (let i = 0; i < pending.length && !signal.aborted; i += batchSize) {
        await Promise.all(pending.slice(i, i + batchSize).map(c => read(c, signal)))
        if (!signal.aborted) cursors.value = [...cursors.value]
      }
      if (!signal.aborted) readAt.value = new Date().toISOString()
    } finally {
      if (!signal.aborted) busy.value = false
    }
  }

  async function more() {
    if (!busy.value && request) await load(request.signal)
  }

  function reset() {
    request?.abort()
    closeReader()
    page.value = 1
    cursors.value = []
    notices.value = []
    readAt.value = undefined
    busy.value = false
    blocked.clear()
    identities.clear()
  }

  async function refresh() {
    reset()
    if (expired.value) return
    busy.value = true
    request = new AbortController()
    const signal = request.signal
    const includes = (id: string) => !project.value || project.value === id
    const grouped = new Map<string, Cursor>()
    const add = (source: IssueSource, names: string[]) => {
      if (platform.value && platform.value !== source.platform) return
      const key = repository(source)
      const previous = grouped.get(key)
      if (previous) previous.names = [...new Set([...previous.names, ...names])]
      else grouped.set(key, { source, names, items: new Map(), page: 1, frontier: Infinity })
    }
    const warnings: string[] = []
    try {
      const issues = await getIssueSources(signal)
      if (signal.aborted) return
      for (const source of issues.sources) if (includes(source.projectId)) add(source, [source.projectName])
      for (const w of issues.warnings) if (includes(w.projectId)) warnings.push(w.projectName + ' · ' + w.message)
    } catch {
      if (signal.aborted) return
      warnings.push('议题来源读取失败')
    }
    cursors.value = [...grouped.values()]
    if (filters.repo && !selected.value.length) warnings.push('所选仓库当前不可用，可重试或清除筛选。')
    notices.value = [...new Set(warnings)]
    await load(signal)
  }

  async function open(row: IssueRow) {
    const { source, item } = row
    const retry = reader.value?.source === source && reader.value.number === item.number
    if (!retry && !visible.value.includes(row)) return
    closeReader()
    const cursor = cursors.value.find(c => c.source === source)
    if (!cursor?.identity) return
    detailRequest = new AbortController()
    const signal = detailRequest.signal
    const target = { source, number: item.number }
    reader.value = { ...target, busy: true }
    try {
      const result = await getIssueDetail(source.id, item.number, signal)
      if (signal.aborted) return
      if (result.identity && result.identity !== cursor.identity) return invalidate(cursor, identityChanged)
      if ('issue' in result) {
        if (losesIssueAccess(result.issue)) return invalidate(cursor, result.issue)
        if (result.issue.scope === 'item') {
          cursor.items.delete(item.number)
          cursors.value = [...cursors.value]
          page.value = Math.min(page.value, Math.max(1, Math.ceil(results.value.length / 25)))
        }
        reader.value = { ...target, problem: result.issue }
      } else reader.value = { ...target, result }
    } catch (cause) {
      if (signal.aborted) return
      const error = transportIssue(cause)
      if (losesIssueAccess(error)) invalidate(cursor, error)
      else reader.value = { ...target, problem: error }
    }
  }

  watch([project, platform, expired, () => filters.order, () => filters.repo, () => filters.state, query],
    refresh, { immediate: true })
  onScopeDispose(reset)
  return { sources, busy, readAt, results, page, visible, hasMore, warnings, complete, refresh, more,
    reader, open, closeReader }
}
