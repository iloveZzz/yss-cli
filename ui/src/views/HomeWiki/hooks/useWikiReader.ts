import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import { until } from '@vueuse/core'
import {
  isNavigationFailure, NavigationFailureType, onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter,
  type LocationQueryRaw
} from 'vue-router'
import { useWorkbenchFeedback } from '@/hooks/useWorkbenchMotion'
import type { ErrorFeedback } from '@/services/workbench'
import { ApiError, errorFeedback } from '@/services/workbench'
import {
  readWikiCatalog, readWikiDocument, type WikiAddress, type WikiCatalog, type WikiDestination, type WikiDocument,
  type WikiScope
} from '@/services/workbench-wiki'

type Pane = 'directory' | 'reader' | 'references'
type ReadingVisit = { query: string; top?: number; references: string; referenceTop?: number }
const visits = new Map<string, ReadingVisit>()
const trimmed = (value: unknown) => typeof value === 'string' ? value : ''
const visitLimit = 96

function wikiScope(route: { name?: unknown; params: Record<string, unknown> }): WikiScope | undefined {
  if (route.name === 'project-wiki') return { kind: 'project', id: trimmed(route.params.projectId) }
  if (route.name === 'home-wiki') return { kind: 'home', id: trimmed(route.params.homeId) }
}

function historyVisit() {
  const state = window.history.state
  const existing = trimmed(state?.wikiReadingVisit)
  if (existing) return existing
  const id = crypto.randomUUID()
  window.history.replaceState({ ...state, wikiReadingVisit: id }, '')
  return id
}

function needsBinding(context?: Record<string, unknown>) {
  return context?.reason === 'bindingRequired' || context?.reason === 'bindingReview'
}

export function useWikiReader(reader: Ref<HTMLElement | null>, heading: Ref<HTMLElement | null>,
  scrollport: Ref<HTMLElement | null>, referencePane: Ref<HTMLElement | null>) {
  const router = useRouter()
  const route = useRoute()
  const { capture, highlight } = useWorkbenchFeedback()
  const scope = computed(() => wikiScope(route))
  const repo = computed(() => trimmed(route.query.repo))
  const directory = computed(() => trimmed(route.query.directory))
  const visit = shallowRef(historyVisit())
  const priorLocation = shallowRef(trimmed(window.history.state?.back))
  const queryText = ref(visits.get(visit.value)?.query ?? trimmed(route.query.q))
  const pane = ref<Pane>('reader')
  const references = ref(visits.get(visit.value)?.references ?? 'outline')
  const referenceList = () => referencePane.value?.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]')
  const catalog = shallowRef<WikiCatalog>()
  const document = shallowRef<WikiDocument>()
  const catalogBusy = shallowRef(true)
  const documentBusy = shallowRef(false)
  const busy = computed(() => catalogBusy.value || documentBusy.value)
  const catalogReadAt = shallowRef<string>()
  const disposed = shallowRef(false)
  const catalogError = shallowRef<ErrorFeedback>()
  const catalogProblem = shallowRef<Record<string, unknown>>()
  const catalogBindingProblem = computed(() => needsBinding(catalogProblem.value))
  const openError = shallowRef<ErrorFeedback>()
  const openProblem = shallowRef<Record<string, unknown>>()
  const catalogKey = ref('')
  const revision = ref(0)
  const restoreTop = shallowRef<number>()
  const bindingProblem = computed(() => needsBinding(openProblem.value))
  const returnPath = computed(() => router.resolve({ path: route.path,
    query: { ...route.query, q: queryText.value.trim() || undefined }
  }).fullPath)
  const libraryKey = computed(() => JSON.stringify([scope.value, repo.value, directory.value]))
  const graphView = computed(() => route.query.view === 'graph')
  let revealVisit: string | undefined
  const destination = computed<WikiDestination | undefined>(() => {
    if (catalogKey.value !== libraryKey.value || catalog.value?.status !== 'ready') return undefined
    const from = trimmed(route.query.from)
    const href = trimmed(route.query.link)
    if (from && href) return { kind: 'link', from: { repo: trimmed(route.query.fromRepo), path: from }, href }
    const path = trimmed(route.query.path)
    if (path) return { kind: 'page', address: { repo: trimmed(route.query.documentRepo), path }, fragment: trimmed(route.query.section) }
    return catalog.value.index ? { kind: 'page', address: catalog.value.index } : undefined
  })
  const requestKey = computed(() => destination.value ? JSON.stringify([libraryKey.value, destination.value]) : '')
  const fragment = computed(() => restoreTop.value === undefined ? document.value?.fragment : undefined)

  const stopNavigation = router.afterEach((to, _from, failure) => {
    if (failure || !wikiScope(to)) return
    visit.value = historyVisit()
    priorLocation.value = trimmed(window.history.state?.back)
    queryText.value = visits.get(visit.value)?.query ?? trimmed(to.query.q)
  })
  onBeforeUnmount(() => {
    disposed.value = true
    stopNavigation()
  })

  watch([libraryKey, revision], async ([key], previous, cleanup) => {
    const activeScope = scope.value
    if (!activeScope) return
    const controller = new AbortController()
    cleanup(() => controller.abort())
    if (key !== previous?.[0]) {
      catalog.value = undefined
      catalogReadAt.value = undefined
    }
    catalogBusy.value = true
    catalogError.value = undefined
    catalogProblem.value = undefined
    try {
      const next = await readWikiCatalog(activeScope, {
        repo: repo.value, directory: directory.value || undefined
      }, controller.signal)
      if (!controller.signal.aborted && key === libraryKey.value) {
        catalogKey.value = key
        catalog.value = next
        catalogReadAt.value = new Date().toISOString()
        if (activeScope.kind === 'project' && next.status === 'ready' && !destination.value) pane.value = 'directory'
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        catalogError.value = errorFeedback(cause)
        catalogProblem.value = cause instanceof ApiError ? cause.context : undefined
      }
    } finally {
      if (!controller.signal.aborted) catalogBusy.value = false
    }
  }, { immediate: true })

  function remember() {
    const id = visit.value
    const port = scrollport.value
    const previous = visits.get(id)
    const top = document.value && !openError.value && port?.getClientRects().length
      ? port.scrollTop : previous?.top
    const list = referenceList()
    const referenceTop = list?.getClientRects().length ? list.scrollTop
      : previous?.references === references.value ? previous.referenceTop : undefined
    visits.delete(id)
    visits.set(id, { query: queryText.value, top, references: references.value, referenceTop })
    if (visits.size > visitLimit) {
      const oldest = visits.keys().next().value
      if (oldest !== undefined) visits.delete(oldest)
    }
  }

  onBeforeRouteUpdate(remember)
  onBeforeRouteLeave(remember)

  // On short screens the reader may start below the page controls.
  function revealReader() {
    const port = scrollport.value
    const viewport = port?.closest<HTMLElement>('.workbench-scroll')
    if (!port || !viewport || !port.clientHeight || !reader.value) return false
    const clipped = reader.value.clientHeight > viewport.clientHeight
    const target = clipped ? port : reader.value
    target.scrollIntoView({ block: clipped ? 'start' : 'nearest', inline: 'nearest', behavior: 'instant' })
    return clipped
  }

  async function focusDocument(top?: number, signal?: AbortSignal) {
    await nextTick()
    // The shared reader renders Markdown after receiving its supplied document.
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const region = reader.value
    if (signal?.aborted || !region?.getClientRects().length) return
    const port = scrollport.value
    const clipped = revealReader()
    if (top !== undefined && port) {
      port.scrollTop = top
      const viewport = port.getBoundingClientRect()
      const titles = [...region.querySelectorAll<HTMLElement>('.document-markdown :is(h2, h3, h4, h5, h6)')]
      const visible = titles.find(element => {
        const bounds = element.getBoundingClientRect()
        return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom
      })
      if (visible) visible.tabIndex = -1
      const target = visible ?? (clipped ? port : region)
      target.focus({ preventScroll: true })
      return
    }
    if (fragment.value && document.value?.kind === 'markdown') return
    if (port) port.scrollTop = 0
    const target = clipped ? port : heading.value
    target?.focus({ preventScroll: true })
  }

  watch([requestKey, visit, revision], async ([key, id], previous, cleanup) => {
    const activeScope = scope.value
    const target = destination.value
    const controller = new AbortController()
    cleanup(() => controller.abort())
    const changed = key !== previous?.[0] || id !== previous?.[1]
    const focusAfterRead = changed || !document.value || !!openError.value
    if (changed) {
      document.value = undefined
      restoreTop.value = visits.get(id)?.top
      references.value = visits.get(id)?.references ?? 'outline'
    }
    documentBusy.value = !!target
    openError.value = undefined
    openProblem.value = undefined
    if (!target || !activeScope) return
    const receipt = id === revealVisit ? capture() : undefined
    if (id === revealVisit) revealVisit = undefined
    try {
      const next = await readWikiDocument(activeScope, target, controller.signal)
      if (controller.signal.aborted || key !== requestKey.value) return
      document.value = next
      if (focusAfterRead) {
        pane.value = 'reader'
        await focusDocument(restoreTop.value, controller.signal)
        if (!controller.signal.aborted) restoreReferenceList(id)
        if (!controller.signal.aborted && restoreTop.value === undefined && !fragment.value)
          highlight(receipt, heading.value)
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        openError.value = errorFeedback(cause)
        openProblem.value = cause instanceof ApiError ? cause.context : undefined
        pane.value = 'reader'
        await focusDocument(undefined, controller.signal)
      }
    } finally {
      if (!controller.signal.aborted) documentBusy.value = false
    }
  }, { immediate: true })

  watch([graphView, requestKey, visit], ([graph, key, id], [wasGraph, previousKey, previousId], cleanup) => {
    if (graph || !wasGraph || key !== previousKey || id !== previousId) return
    const top = visits.get(id)?.top
    if (top === undefined) return
    // Hiding the reader can reset the browser's scroll position.
    restoreTop.value = top
    const controller = new AbortController()
    cleanup(() => controller.abort())
    void focusDocument(top, controller.signal)
  })

  function restoreReferenceList(id: string) {
    const list = referenceList()
    const previous = visits.get(id)
    if (list && previous?.references === references.value) list.scrollTop = previous.referenceTop ?? 0
  }

  async function switchPane(next: Pane) {
    if (pane.value === next) {
      if (next === 'reader' && revealReader()) scrollport.value?.focus({ preventScroll: true })
      return
    }
    remember()
    pane.value = next
    const top = visits.get(visit.value)?.top
    await nextTick()
    if (next === 'references') restoreReferenceList(visit.value)
    if (next === 'reader' && scrollport.value) {
      if (top !== undefined) scrollport.value.scrollTop = top
      if (revealReader()) scrollport.value.focus({ preventScroll: true })
    }
  }

  function pathQuery(address: WikiAddress, anchor?: string): LocationQueryRaw {
    return { path: address.path, documentRepo: address.repo || undefined, section: anchor || undefined }
  }
  function baseQuery(): LocationQueryRaw {
    return { repo: repo.value || undefined, directory: directory.value || undefined, q: queryText.value.trim() || undefined }
  }
  const previousWiki = computed(() => {
    const back = priorLocation.value
    if (!back.startsWith('/') || !scope.value) return false
    const prior = wikiScope(router.resolve(back))
    return prior?.kind === scope.value.kind && prior?.id === scope.value.id
  })
  const previousGraph = computed(() => previousWiki.value && router.resolve(priorLocation.value).query.view === 'graph')

  function viewLocation(view: 'reader' | 'graph') {
    return { path: route.path, query: { ...route.query, view: view === 'graph' ? view : undefined,
      q: queryText.value.trim() || undefined }, state: { wikiReadingVisit: visit.value } }
  }

  async function navigate(query: LocationQueryRaw, replace = false) {
    const wikiReadingVisit = crypto.randomUUID()
    if (!replace && capture()) revealVisit = wikiReadingVisit
    const location = { path: route.path, query: { ...baseQuery(), ...query }, state: { wikiReadingVisit } }
    return replace ? router.replace(location) : router.push(location)
  }
  async function selectPage(address: WikiAddress, anchor?: string) {
    const failure = await navigate(pathQuery(address, anchor))
    if (isNavigationFailure(failure, NavigationFailureType.duplicated) && pane.value !== 'reader') {
      remember()
      pane.value = 'reader'
      await focusDocument(visits.get(visit.value)?.top)
    }
  }
  function followLink(from: WikiAddress, href: string) {
    void navigate({ from: from.path, fromRepo: from.repo || undefined, link: href })
  }
  function wholePage() {
    if (document.value) {
      restoreTop.value = undefined
      void navigate(pathQuery(document.value.address), true)
    }
  }
  function back() {
    if (previousWiki.value) router.back()
    else void navigate({}, true)
  }
  function selectLibrary(nextRepo: string, nextDirectory: string) {
    queryText.value = ''
    void navigate({ repo: nextRepo || undefined, directory: nextDirectory.trim() || undefined }, true)
  }
  async function retry() {
    const key = libraryKey.value
    remember()
    revision.value++
    await nextTick()
    await until(() => disposed.value || key !== libraryKey.value || !busy.value).toBeTruthy({ flush: 'post' })
  }

  return {
    scope, repo, directory, queryText, pane, references, catalog, document, catalogBusy, documentBusy, busy, catalogReadAt,
    catalogError, catalogProblem, catalogBindingProblem, openError, openProblem, bindingProblem, fragment, previousWiki, returnPath,
    graphView, previousGraph, libraryKey, viewLocation,
    switchPane, selectPage, followLink, wholePage, back, selectLibrary, retry
  }
}
