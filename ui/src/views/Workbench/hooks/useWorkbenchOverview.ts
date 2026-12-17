import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { specActionRevision } from '@/hooks/useWorkbenchHomeSummary'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useWorkbench } from '@/hooks/useWorkbench'
import { useVerifiedWorkbenchRefresh } from '@/hooks/useWorkbenchVerification'
import { ApiError, errorMessage } from '@/services/workbench'
import { loadWorkbenchOverview, type WorkbenchOverview } from '@/services/workbench-read'

const ALL_PROJECTS_SCOPE = ''
const cachedOverviews = new Map<string, WorkbenchOverview>()
let cachedActionRevision = 0

function cacheKey(projectId?: string) {
  return projectId ?? ALL_PROJECTS_SCOPE
}

export function useWorkbenchOverview(projectId: Ref<string | undefined>) {
  const invalidateTeam = () => {
    cachedOverviews.clear()
    cachedActionRevision = specActionRevision.value
  }
  if (cachedActionRevision !== specActionRevision.value) invalidateTeam()
  const { sourceState, expired, contentConfirmationPending } = useWorkbench()
  const overview = shallowRef(expired.value ? undefined : cachedOverviews.get(cacheKey(projectId.value)))
  const reading = shallowRef(false)
  const readError = shallowRef('')
  const { refresh: verifyAndRead, refreshing, refreshError } = useVerifiedWorkbenchRefresh(() => read(true))
  const recorded = computed(() => (sourceState.value?.readBasis ?? overview.value?.readBasis) === 'recorded')
  const refresh = () => recorded.value ? read(true, true) : verifyAndRead()
  const loading = computed(() => reading.value || refreshing.value)
  const error = computed(() => refreshError.value || readError.value)
  const confirmationUpdating = computed(() =>
    contentConfirmationPending(overview.value?.projectionVersion ? overview.value.revision : -1)
  )
  const verification = computed(() => {
    const observed = sourceState.value
    const current = overview.value
    if (!observed?.verification || (observed.changeSequence ?? 0) <= (current?.changeSequence ?? 0))
      return current?.verification ?? observed?.verification
    if (current && observed.verification === 'current') {
      if (!current.projectionVersion) return 'pending'
      if (current.readBasis === 'recorded' && !observed.projectionVersion && current.revision >= observed.revision)
        return current.verification
      if (current.verification === 'stale' || current.projectionVersion !== observed.projectionVersion)
        return 'stale'
    }
    return observed.verification
  })
  let controller: AbortController | undefined
  let pending: Promise<void> | undefined
  let invalidatedWhileReading = false

  function matchesObservation() {
    const observed = sourceState.value
    const current = overview.value
    if (current?.readBasis === 'recorded') {
      return !!observed && !readError.value &&
        current.revision >= observed.revision &&
        (!observed.projectionVersion || current.projectionVersion === observed.projectionVersion)
    }
    return current && observed && !readError.value && (
      (current.changeSequence ?? 0) > (observed.changeSequence ?? 0) ||
      (current.revision === observed.revision &&
        current.projectionVersion === observed.projectionVersion && current.verification === observed.verification &&
        current.verificationError === observed.verificationError)
    )
  }

  function read(replacePending = false, fresh = false): Promise<void> {
    if (expired.value) return Promise.resolve()
    if (pending && !replacePending) {
      invalidatedWhileReading = true
      return pending
    }
    controller?.abort()
    invalidatedWhileReading = false
    const request = new AbortController()
    controller = request
    reading.value = true
    const scope = projectId.value
    pending = loadWorkbenchOverview(request.signal, scope, fresh)
      .then((value) => {
        if (request.signal.aborted || scope !== projectId.value) return
        const previous = overview.value
        if (previous?.projectionVersion && (
          !value.projectionVersion || value.revision < previous.revision ||
          (value.revision === previous.revision && (value.changeSequence ?? 0) < (previous.changeSequence ?? 0))
        )) return
        cachedOverviews.set(cacheKey(scope), value)
        overview.value = value
        readError.value = ''
      })
      .catch((cause) => {
        if (request.signal.aborted || scope !== projectId.value) return
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
          if (cause.status === 401 || cause.status === 403) cachedOverviews.clear()
          else cachedOverviews.delete(cacheKey(scope))
          overview.value = undefined
        }
        readError.value = errorMessage(cause)
      })
      .finally(() => {
        if (controller !== request) return
        controller = undefined
        pending = undefined
        reading.value = false
        if (!request.signal.aborted && invalidatedWhileReading) {
          invalidatedWhileReading = false
          if (!matchesObservation()) void read()
        }
      })
    return pending
  }

  const rereadTeam = () => {
    invalidateTeam()
    if (!expired.value) void read(true, true)
  }
  watch(specActionRevision, rereadTeam)
  useRealtimeTopic('team', rereadTeam, { includeResync: true })

  watch(expired, (isExpired) => {
    if (!isExpired) return
    controller?.abort()
    cachedOverviews.clear()
    overview.value = undefined
  }, { flush: 'sync' })

  watch(projectId, (id) => {
    overview.value = expired.value ? undefined : cachedOverviews.get(cacheKey(id))
    readError.value = ''
    void read(true)
  }, { flush: 'sync' })

  watch([
    () => sourceState.value?.revision,
    () => sourceState.value?.projectionVersion,
    () => sourceState.value?.projectionObservationId,
    () => sourceState.value?.verification,
    () => sourceState.value?.verificationError,
    confirmationUpdating,
    refreshing
  ], () => {
    if (!refreshing.value && (confirmationUpdating.value || !matchesObservation())) void read()
  }, { immediate: true })
  onScopeDispose(() => controller?.abort())

  return { overview, loading, error, verification, refresh, reload: () => read(true), confirmationUpdating }
}
