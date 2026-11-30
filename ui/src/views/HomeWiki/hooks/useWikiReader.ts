import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import {
  isNavigationFailure, NavigationFailureType, onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter,
  type LocationQueryRaw
} from 'vue-router'
import type { ErrorFeedback } from '@/services/workbench'
import { ApiError, errorFeedback } from '@/services/workbench'
import {
  readWikiCatalog, readWikiDocument, type WikiAddress, type WikiCatalog, type WikiDestination, type WikiDocument
} from '@/services/workbench-wiki'

type Pane = 'directory' | 'reader' | 'references'
type ReadingVisit = { query: string; top?: number }
const visits = new Map<string, ReadingVisit>()
const trimmed = (value: unknown) => typeof value === 'string' ? value : ''
const visitLimit = 96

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

export function useWikiReader(reader: Ref<HTMLElement | null>, heading: Ref<HTMLElement | null>) {
  const router = useRouter()
  const route = useRoute()
  const home = computed(() => trimmed(route.params.homeId))
  const repo = computed(() => trimmed(route.query.repo))
  const directory = computed(() => trimmed(route.query.directory))
  const visit = shallowRef(historyVisit())
  const priorLocation = shallowRef(trimmed(window.history.state?.back))
  const queryText = ref(visits.get(visit.value)?.query ?? trimmed(route.query.q))
  const pane = ref<Pane>('reader')
  const catalog = shallowRef<WikiCatalog>()
  const document = shallowRef<WikiDocument>()
  const catalogBusy = shallowRef(true)
  const documentBusy = shallowRef(false)
  const catalogError = shallowRef<ErrorFeedback>()
  const catalogBindingProblem = shallowRef(false)
  const openError = shallowRef<ErrorFeedback>()
  const openProblem = shallowRef<Record<string, unknown>>()
  const revision = ref(0)
  const restoreTop = shallowRef<number>()
  const bindingProblem = computed(() => needsBinding(openProblem.value))
  const returnPath = computed(() => router.resolve({ path: route.path,
    query: { ...route.query, q: queryText.value.trim() || undefined }
  }).fullPath)
  const libraryKey = computed(() => JSON.stringify([home.value, repo.value, directory.value]))
  const destination = computed<WikiDestination | undefined>(() => {
    if (catalog.value?.status !== 'ready') return undefined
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
    if (failure || to.name !== 'home-wiki') return
    visit.value = historyVisit()
    priorLocation.value = trimmed(window.history.state?.back)
    queryText.value = visits.get(visit.value)?.query ?? trimmed(to.query.q)
  })
  onBeforeUnmount(stopNavigation)

  watch([libraryKey, revision], async ([key], previous, cleanup) => {
    const controller = new AbortController()
    cleanup(() => controller.abort())
    if (key !== previous?.[0]) catalog.value = undefined
    catalogBusy.value = true
    catalogError.value = undefined
    catalogBindingProblem.value = false
    try {
      const next = await readWikiCatalog(home.value, {
        repo: repo.value, directory: directory.value || undefined
      }, controller.signal)
      if (!controller.signal.aborted) catalog.value = next
    } catch (cause) {
      if (!controller.signal.aborted) {
        catalogError.value = errorFeedback(cause)
        catalogBindingProblem.value = cause instanceof ApiError && needsBinding(cause.context)
      }
    } finally {
      if (!controller.signal.aborted) catalogBusy.value = false
    }
  }, { immediate: true })

  function remember() {
    const id = visit.value
    const top = document.value && !openError.value && reader.value?.getClientRects().length
      ? window.scrollY : visits.get(id)?.top
    visits.delete(id)
    visits.set(id, { query: queryText.value, top })
    if (visits.size > visitLimit) {
      const oldest = visits.keys().next().value
      if (oldest !== undefined) visits.delete(oldest)
    }
  }

  onBeforeRouteUpdate(remember)
  onBeforeRouteLeave(remember)

  async function focusDocument(top?: number, signal?: AbortSignal) {
    await nextTick()
    // The shared reader renders Markdown after receiving its supplied document.
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const region = reader.value
    if (signal?.aborted || !region?.getClientRects().length) return
    if (top !== undefined) {
      window.scrollTo({ top, behavior: 'instant' })
      const titles = [...region.querySelectorAll<HTMLElement>('.document-markdown :is(h2, h3, h4, h5, h6)')]
      const visible = titles.find(element => {
        const bounds = element.getBoundingClientRect()
        return bounds.top >= 76 && bounds.bottom <= window.innerHeight
      })
      if (visible) visible.tabIndex = -1
      const target = visible ?? region
      target.focus({ preventScroll: true })
      return
    }
    if (fragment.value && document.value?.kind === 'markdown') return
    heading.value?.focus({ preventScroll: true })
    heading.value?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  }

  watch([requestKey, visit, revision], async ([key, id], previous, cleanup) => {
    const target = destination.value
    const controller = new AbortController()
    cleanup(() => controller.abort())
    const changed = key !== previous?.[0] || id !== previous?.[1]
    const focusAfterRead = changed || !document.value || !!openError.value
    if (changed) {
      document.value = undefined
      restoreTop.value = visits.get(id)?.top
    }
    documentBusy.value = !!target
    openError.value = undefined
    openProblem.value = undefined
    if (!target) return
    try {
      const next = await readWikiDocument(home.value, target, controller.signal)
      if (controller.signal.aborted) return
      document.value = next
      if (focusAfterRead) {
        pane.value = 'reader'
        await focusDocument(restoreTop.value, controller.signal)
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

  async function switchPane(next: Pane) {
    if (pane.value === next) return
    remember()
    pane.value = next
    const top = visits.get(visit.value)?.top
    if (next === 'reader' && top !== undefined) {
      await nextTick()
      window.scrollTo({ top, behavior: 'instant' })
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
    if (!back.startsWith('/projects/homes/')) return false
    const prior = router.resolve(back)
    return prior.name === 'home-wiki' && prior.params.homeId === home.value
  })

  async function navigate(query: LocationQueryRaw, replace = false) {
    const location = { name: 'home-wiki', params: { homeId: home.value }, query: { ...baseQuery(), ...query } }
    return replace ? router.replace({ ...location, state: { wikiReadingVisit: crypto.randomUUID() } }) : router.push(location)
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
  function retry() {
    remember()
    revision.value++
  }

  return {
    home, repo, directory, queryText, pane, catalog, document, catalogBusy, documentBusy,
    catalogError, catalogBindingProblem, openError, openProblem, bindingProblem, fragment, previousWiki, returnPath,
    switchPane, selectPage, followLink, wholePage, back, selectLibrary, retry
  }
}
