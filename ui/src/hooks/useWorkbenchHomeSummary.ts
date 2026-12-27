import { computed, onScopeDispose, shallowRef, watch, type Ref, type ShallowRef } from 'vue'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useWorkbench } from '@/hooks/useWorkbench'
import { ApiError, dshTargetedView, errorMessage, expired as sessionExpired } from '@/services/workbench'
import { loadWorkbenchHomeSummary, type WorkbenchHomeSummary } from '@/services/workbench-home'

const ALL_PROJECTS_SCOPE = ''
const DEDUPE_COOLDOWN_MS = 400
const scopeSummaryRefs = new Map<string, ShallowRef<WorkbenchHomeSummary | undefined>>()
const lastFetchedAt = new Map<string, number>()
const inFlightRequests = new Map<string, Promise<WorkbenchHomeSummary>>()
const inFlightControllers = new Map<string, AbortController>()
const latestRequestSeq = new Map<string, number>()

function scopeKey(projectId?: string): string {
  return projectId ?? ALL_PROJECTS_SCOPE
}

function getScopeRef(key: string): ShallowRef<WorkbenchHomeSummary | undefined> {
  let entry = scopeSummaryRefs.get(key)
  if (!entry) {
    entry = shallowRef<WorkbenchHomeSummary | undefined>(undefined)
    scopeSummaryRefs.set(key, entry)
  }
  return entry
}

// Read the same snapshot as the rail without starting a second refresh loop.
export const globalAttentionCount = computed(() => sessionExpired.value
  ? undefined : getScopeRef(ALL_PROJECTS_SCOPE).value?.shellBadges.botsAttention)

function invalidateSummaryRequests() {
  for (const controller of inFlightControllers.values()) {
    controller.abort()
  }
  inFlightControllers.clear()
  inFlightRequests.clear()
  lastFetchedAt.clear()
}

function clearAllSummaryState() {
  invalidateSummaryRequests()
  for (const ref of scopeSummaryRefs.values()) {
    ref.value = undefined
  }
}

function isAbortError(cause: unknown): boolean {
  return cause instanceof DOMException
    ? cause.name === 'AbortError'
    : (cause instanceof Error && cause.name === 'AbortError')
}

function fetchSummaryDeduped(projectId: string | undefined, fresh: boolean): Promise<WorkbenchHomeSummary> {
  const key = scopeKey(projectId)
  const scopeRef = getScopeRef(key)
  if (!fresh) {
    const existing = inFlightRequests.get(key)
    if (existing) return existing
    const cached = scopeRef.value
    const fetchedAt = lastFetchedAt.get(key) ?? 0
    if (cached && Date.now() - fetchedAt < DEDUPE_COOLDOWN_MS) {
      return Promise.resolve(cached)
    }
  } else {
    inFlightControllers.get(key)?.abort()
  }

  const controller = new AbortController()
  inFlightControllers.set(key, controller)
  const seq = (latestRequestSeq.get(key) ?? 0) + 1
  latestRequestSeq.set(key, seq)

  const promise = loadWorkbenchHomeSummary(controller.signal, projectId, fresh)
    .then((value) => {
      if (sessionExpired.value || controller.signal.aborted) {
        return value
      }
      const isLatest = latestRequestSeq.get(key) === seq
      const prev = scopeRef.value
      const isNewer = !prev
        || value.revision > prev.revision
        || (value.revision === prev.revision && value.generatedAt >= prev.generatedAt)
      if (isLatest || isNewer) {
        scopeRef.value = value
        lastFetchedAt.set(key, Date.now())
      }
      return scopeRef.value ?? value
    })
    .finally(() => {
      if (inFlightRequests.get(key) === promise) {
        inFlightRequests.delete(key)
      }
      if (inFlightControllers.get(key) === controller) {
        inFlightControllers.delete(key)
      }
    })
  inFlightRequests.set(key, promise)
  return promise
}

// Changes to a reminder also affect the global badge and counts outside the current project.
const attentionRefresh = shallowRef(0)
export function refreshHomeAttention() {
  invalidateSummaryRequests()
  attentionRefresh.value++
}

export function useWorkbenchHomeSummary(projectId: Ref<string | undefined>) {
  const { sourceState, expired } = useWorkbench()
  const activeKey = computed(() => scopeKey(projectId.value))
  const summary = computed<WorkbenchHomeSummary | undefined>(() =>
    expired.value || dshTargetedView.value ? undefined : getScopeRef(activeKey.value).value,
  )
  const loading = shallowRef(false)
  const error = shallowRef('')
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let readSeq = 0

  async function read(fresh = false): Promise<void> {
    if (expired.value || dshTargetedView.value || disposed) return
    const targetProject = projectId.value
    const key = scopeKey(targetProject)
    const mySeq = ++readSeq
    loading.value = true
    try {
      let attempt = fetchSummaryDeduped(targetProject, fresh)
      while (true) {
        try {
          await attempt
          if (!disposed && !expired.value && targetProject === projectId.value && mySeq === readSeq) {
            error.value = ''
          }
          return
        } catch (cause) {
          if (isAbortError(cause)) {
            // If superseded by a newer fresh request for the same scope, follow it so state & loading stay in sync.
            const superseding = inFlightRequests.get(key)
            if (superseding && superseding !== attempt && !disposed && !expired.value && targetProject === projectId.value && mySeq === readSeq) {
              attempt = superseding
              continue
            }
            return
          }
          if (disposed || targetProject !== projectId.value || mySeq !== readSeq) return
          if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
            clearAllSummaryState()
          }
          error.value = errorMessage(cause)
          return
        }
      }
    } finally {
      if (!disposed && targetProject === projectId.value && mySeq === readSeq) {
        loading.value = false
      }
    }
  }

  function scheduleRefresh() {
    if (expired.value || dshTargetedView.value || disposed) return
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined
      void read(false)
    }, 200)
  }

  watch(expired, (isExpired) => {
    if (!isExpired) return
    readSeq++
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
    clearAllSummaryState()
    error.value = ''
    loading.value = false
  }, { flush: 'sync' })

  watch(projectId, () => {
    error.value = ''
    void read(false)
  }, { flush: 'sync' })

  watch(attentionRefresh, () => { void read(false) })

  let initialTrigger = true
  watch(
    [
      () => sourceState.value?.revision,
      () => sourceState.value?.jobsVersion,
      () => sourceState.value?.projectionVersion,
      () => projectId.value ? sourceState.value?.specProjectVersions?.[projectId.value]
        : JSON.stringify(sourceState.value?.specProjectVersions),
      () => sourceState.value?.runtimeHealth?.status,
    ],
    () => {
      if (expired.value) return
      if (initialTrigger) {
        initialTrigger = false
        if (!summary.value) {
          void read(false)
          return
        }
      }
      scheduleRefresh()
    },
    { immediate: true },
  )

  useRealtimeTopic(['bots:overview', 'queue'], () => {
    scheduleRefresh()
  }, { includeResync: true })

  onScopeDispose(() => {
    disposed = true
    readSeq++
    if (debounceTimer) clearTimeout(debounceTimer)
  })

  return {
    summary,
    loading,
    error,
    refresh: () => read(true),
    reload: () => read(false),
  }
}

/**
 * Shared global-scope summary hook for `App.vue` (drives rail badges & topbar unified reminders).
 */
export function useGlobalWorkbenchHomeSummary() {
  const allScope = computed<string | undefined>(() => undefined)
  return useWorkbenchHomeSummary(allScope)
}
