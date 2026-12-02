import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { expired } from '@/services/workbench'
import {
  getIssueDetail, getIssuePage, getIssueSources,
  type IssueDetail, type IssuePage, type IssueProblem, type IssueSources, type IssueState
} from '@/services/workbench-issues'
import { identityChanged, losesIssueAccess, needsSourceRefresh, sourceChanged, transportIssue } from '../schemas/issues'

interface Reader {
  number: number
  result?: IssueDetail
  problem?: IssueProblem
  busy?: boolean
}

export function useIssueBrowser(projectId: Ref<string | undefined>) {
  const sources = shallowRef<IssueSources>()
  const sourceId = shallowRef('')
  const source = computed(() => sources.value?.sources.find(entry => entry.id === sourceId.value))
  const sourcesLoading = shallowRef(false)
  const sourcesProblem = shallowRef<IssueProblem>()
  const state = shallowRef<IssueState>('open')
  const query = shallowRef('')
  const visitedPages = shallowRef([1])
  const page = computed(() => visitedPages.value.at(-1) ?? 1)
  const pageData = shallowRef<IssuePage>()
  const pageProblem = shallowRef<IssueProblem>()
  const pageLoading = shallowRef(false)
  const unavailable = shallowRef<ReadonlySet<number>>(new Set())
  const withheldCount = computed(() => pageData.value?.items.filter(item => unavailable.value.has(item.number)).length ?? 0)
  const rows = computed(() => pageData.value?.items.filter(item => !unavailable.value.has(item.number)) ?? [])
  const reader = shallowRef<Reader>()
  const readAt = shallowRef<string>()
  const busy = computed(() => sourcesLoading.value || pageLoading.value || !!reader.value?.busy)
  let identity: string | undefined
  let sourcesRequest: AbortController | undefined
  let pageRequest: AbortController | undefined
  let detailRequest: AbortController | undefined

  function rememberIdentity(next?: string) {
    if (!next) return false
    const changed = identity !== undefined && next !== identity
    if (changed) unavailable.value = new Set()
    identity = next
    return changed
  }

  function markUnavailable(number: number, hidden: boolean) {
    const updated = new Set(unavailable.value)
    if (hidden) updated.add(number)
    else updated.delete(number)
    unavailable.value = updated
  }

  function cancelPage() {
    pageRequest?.abort()
    pageRequest = undefined
    pageLoading.value = false
  }

  function cancelDetail() {
    detailRequest?.abort()
    detailRequest = undefined
  }

  function clearPageResult() {
    pageData.value = undefined
    readAt.value = undefined
  }

  function failSource(problem: IssueProblem, preservePageRequest = false) {
    if (!preservePageRequest) cancelPage()
    cancelDetail()
    clearPageResult()
    pageProblem.value = problem
    if (reader.value) reader.value = { number: reader.value.number, problem }
  }

  async function readPage(recheckUnavailable = false) {
    const id = source.value?.id
    if (!id || sourcesLoading.value || expired.value) return
    cancelPage()
    const request = new AbortController()
    pageRequest = request
    const current = () => pageRequest === request && !request.signal.aborted && !expired.value
    pageLoading.value = true
    pageProblem.value = undefined
    try {
      const next = await getIssuePage({ sourceId: id, state: state.value, query: query.value, page: page.value }, request.signal)
      if (!current()) return
      const changed = rememberIdentity(next.identity)
      if ('issue' in next) {
        if (changed || !next.identity || losesIssueAccess(next.issue)) {
          failSource(changed ? identityChanged : next.issue, true)
        } else {
          // A numbered query can lose access to its one matching item.
          if (next.issue.scope === 'item') {
            const number = pageData.value?.items[0]?.number
            if (number !== undefined && reader.value?.number === number) {
              cancelDetail()
              reader.value = { number, problem: next.issue }
            }
            clearPageResult()
          }
          pageProblem.value = next.issue
        }
        return
      }
      if (changed && reader.value) {
        cancelDetail()
        reader.value = { number: reader.value.number, problem: identityChanged }
      }
      if (recheckUnavailable && unavailable.value.size) {
        for (const item of next.items.filter(entry => unavailable.value.has(entry.number))) {
          const checked = await getIssueDetail(id, item.number, request.signal)
          if (!current()) return
          if (rememberIdentity(checked.identity)) {
            failSource(identityChanged, true)
            return
          }
          if ('issue' in checked) {
            if (!checked.identity || losesIssueAccess(checked.issue)) {
              failSource(checked.issue, true)
              return
            }
            if (checked.issue.scope !== 'item') pageProblem.value ??= checked.issue
          } else {
            markUnavailable(item.number, false)
          }
        }
      }
      pageData.value = next
      readAt.value = new Date().toISOString()
    } catch (cause) {
      if (!current()) return
      const problem = transportIssue(cause)
      if (losesIssueAccess(problem)) failSource(problem, true)
      else pageProblem.value = problem
    } finally {
      if (pageRequest === request) {
        pageRequest = undefined
        pageLoading.value = false
      }
    }
  }

  async function readDetail(number: number) {
    const id = source.value?.id
    if (!id || expired.value) return
    cancelDetail()
    const request = new AbortController()
    detailRequest = request
    const current = () => detailRequest === request && !request.signal.aborted && !expired.value
    const previous = reader.value?.number === number ? reader.value.result : undefined
    reader.value = { number, result: previous, busy: true }
    try {
      const next = await getIssueDetail(id, number, request.signal)
      if (!current()) return
      if (rememberIdentity(next.identity)) {
        failSource(identityChanged)
        return
      }
      if ('issue' in next) {
        if (!next.identity || losesIssueAccess(next.issue)) {
          failSource(next.issue)
          return
        }
        if (next.issue.scope === 'item') markUnavailable(number, true)
        reader.value = { number, problem: next.issue, result: next.issue.scope === 'item' ? undefined : previous }
      } else {
        markUnavailable(number, false)
        reader.value = { number, result: next }
      }
    } catch (cause) {
      if (!current()) return
      const problem = transportIssue(cause)
      if (losesIssueAccess(problem)) failSource(problem)
      else reader.value = { number, result: previous, problem }
    } finally {
      if (detailRequest === request) detailRequest = undefined
    }
  }

  async function refreshSources() {
    if (expired.value || sourcesLoading.value) return
    const request = new AbortController()
    sourcesRequest = request
    const scope = projectId.value
    cancelPage()
    cancelDetail()
    const reading = reader.value && { ...reader.value, busy: true, problem: undefined }
    reader.value = reading
    sourcesLoading.value = true
    sourcesProblem.value = undefined
    pageProblem.value = undefined
    const current = () => sourcesRequest === request && !request.signal.aborted && !expired.value
    try {
      const next = await getIssueSources(request.signal)
      if (!current()) return
      sources.value = scope ? {
        sources: next.sources.filter(entry => entry.projectId === scope),
        warnings: next.warnings.filter(entry => entry.projectId === scope)
      } : next
      if (!sourceId.value) sourceId.value = sources.value.sources[0]?.id ?? ''
    } catch (cause) {
      if (!current()) return
      const problem = transportIssue(cause)
      sourcesProblem.value = problem
      if (losesIssueAccess(problem)) {
        sources.value = undefined
        failSource(problem)
      } else if (reading && reader.value === reading) {
        reader.value = { ...reading, busy: false, problem }
      }
      return
    } finally {
      if (sourcesRequest === request) {
        sourcesRequest = undefined
        sourcesLoading.value = false
      }
    }
    if (!source.value) {
      // A removed source can have a replacement with different contents. Require an explicit selection.
      if (sourceId.value) failSource(sourceChanged)
      return
    }
    await readPage(true)
    if (reading && reader.value === reading && scope === projectId.value && !request.signal.aborted)
      await readDetail(reading.number)
  }

  function startCriteria() {
    visitedPages.value = [1]
    clearPageResult()
    closeReader()
    void readPage()
  }

  function selectSource(id: string) {
    if (sourcesLoading.value || id === sourceId.value || !sources.value?.sources.some(entry => entry.id === id)) return
    sourceId.value = id
    identity = undefined
    unavailable.value = new Set()
    startCriteria()
  }

  function selectState(value: IssueState) {
    if (value === state.value) return
    state.value = value
    startCriteria()
  }

  function search(value: string) {
    query.value = value.trim()
    startCriteria()
  }

  function previousPage() {
    if (visitedPages.value.length < 2 || pageLoading.value) return
    visitedPages.value = visitedPages.value.slice(0, -1)
    clearPageResult()
    void readPage()
  }

  function nextPage() {
    const next = pageData.value?.nextPage
    if (next == null || next <= page.value || pageLoading.value) return
    visitedPages.value = [...visitedPages.value, next]
    clearPageResult()
    void readPage()
  }

  function closeReader() {
    cancelDetail()
    reader.value = undefined
  }

  async function retryPage() {
    if (!source.value || (pageProblem.value && needsSourceRefresh(pageProblem.value))) await refreshSources()
    else await readPage(true)
  }

  async function retryDetail() {
    const target = reader.value
    if (!target || target.busy) return
    if (!target.problem) {
      await readDetail(target.number)
      return
    }
    if (!source.value || needsSourceRefresh(target.problem)) {
      await refreshSources()
    } else if (losesIssueAccess(target.problem)) {
      const checking = { number: target.number, busy: true }
      reader.value = checking
      await readPage()
      if (reader.value !== checking) return
      if (pageProblem.value) reader.value = { number: target.number, problem: pageProblem.value }
      else await readDetail(target.number)
    } else {
      await readDetail(target.number)
    }
  }

  watch([expired, projectId], ([isExpired, scope], previous) => {
    const changed = previous?.[1] !== scope
    if (isExpired || changed) {
      sourcesRequest?.abort()
      sourcesRequest = undefined
      sourcesLoading.value = false
      cancelPage()
      closeReader()
      sources.value = undefined
      clearPageResult()
      pageProblem.value = undefined
      identity = undefined
      unavailable.value = new Set()
      if (changed) {
        sourceId.value = ''
        visitedPages.value = [1]
      }
    }
    if (!isExpired) void refreshSources()
  }, { immediate: true, flush: 'sync' })

  onScopeDispose(() => {
    sourcesRequest?.abort()
    cancelPage()
    cancelDetail()
  })

  return {
    sources, sourceId, source, sourcesLoading, sourcesProblem, state, query, page, visitedPages,
    pageData, pageProblem, pageLoading, rows, withheldCount, reader, busy, readAt, refreshSources,
    selectSource, selectState, search, previousPage, nextPage, openReader: readDetail, closeReader, retryPage, retryDetail
  }
}
