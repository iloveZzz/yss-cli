import { computed, onMounted, onScopeDispose, shallowRef, watch } from 'vue'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useWorkbench } from '@/hooks/useWorkbench'
import { ApiError, errorMessage, expired } from '@/services/workbench'
import {
  pilotRequestId, progressPilotApi, readPilotCapability,
  type PilotFacts, type PilotInput, type PilotMode, type PilotModelMetrics, type PilotPlan, type PilotResult, type PilotSource
} from '@/services/workbench-progress-pilot'

export function useProgressPilotCapability() {
  const enabled = shallowRef(false)
  watch(expired, (unavailable, _previous, cleanup) => {
    enabled.value = false
    if (unavailable) return
    const request = new AbortController()
    cleanup(() => request.abort())
    void readPilotCapability(request.signal).then(result => {
      if (!request.signal.aborted) enabled.value = result.enabled
    }).catch(() => {})
  }, { immediate: true })
  return enabled
}

function denied(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status)
}

export function useProgressPilot(source: PilotSource, specId: string) {
  const api = progressPilotApi(source, specId)
  const key = 'yss.progress-pilot.' + source + '.' + specId
  const { sourceState, liveChangeConnection } = useWorkbench()
  const owner = new AbortController()
  const facts = shallowRef<PilotFacts>()
  const current = shallowRef<PilotResult>()
  const preview = shallowRef<PilotPlan>()
  const recent = shallowRef<PilotResult[]>([])
  const lastMetrics = shallowRef<PilotModelMetrics>()
  const failureSeq = shallowRef(0)
  const error = shallowRef('')
  const runError = shallowRef('')
  const historyError = shallowRef('')
  const historyLoading = shallowRef(false)
  const lastRead = shallowRef('')
  const busy = shallowRef(false)
  const historyOpen = shallowRef(false)
  const pendingId = shallowRef('')
  const requestBasis = shallowRef('')
  const oldRequest = computed(() => !!(pendingId.value && requestBasis.value && facts.value && requestBasis.value !== facts.value.basisKey))
  const loading = shallowRef(false)
  let factsPromise: Promise<void> | undefined
  let reread = false
  let historyController: AbortController | undefined
  let runController: AbortController | undefined
  let runTimer: ReturnType<typeof setTimeout> | undefined
  let input: PilotInput | undefined
  let latestAttempt = ''
  let uncertain = false
  let canResume = true

  function remember(id: string) {
    pendingId.value = id
    if (id) sessionStorage.setItem(key, id)
    else sessionStorage.removeItem(key)
  }

  function clearPrivate() {
    facts.value = undefined
    current.value = undefined
    recent.value = []
    preview.value = undefined
    lastMetrics.value = undefined
  }

  async function refreshHistory() {
    historyController?.abort()
    if (!historyOpen.value || owner.signal.aborted || expired.value) return
    const request = new AbortController()
    historyController = request
    historyLoading.value = true
    historyError.value = ''
    try {
      const response = await api.history(AbortSignal.any([owner.signal, request.signal]))
      if (!request.signal.aborted && !owner.signal.aborted) recent.value = response.items
    } catch (cause) {
      if (request.signal.aborted || owner.signal.aborted) return
      recent.value = []
      historyError.value = errorMessage(cause)
      if (denied(cause)) clearPrivate()
    } finally {
      if (historyController === request) historyLoading.value = false
    }
  }

  function refresh() {
    if (owner.signal.aborted || expired.value) return Promise.resolve()
    if (factsPromise) {
      reread = true
      return factsPromise
    }
    loading.value = !facts.value
    factsPromise = api.facts(owner.signal).then(next => {
      if (owner.signal.aborted) return
      const changed = facts.value?.basisKey !== next.basisKey
      if (next.state === 'unknown' && !next.basis && facts.value?.basis?.source === 'local') {
        error.value = next.problem || '原生命周期暂时无法核对。'
        // Stage rows and actions will be restored by a successful read.
        clearPrivate()
        return
      }
      if (changed) {
        if (facts.value) runError.value = ''
        preview.value = undefined
        recent.value = []
        const previous = current.value
        current.value = undefined
        // Prior conclusions must pass the same permission check after any basis change.
        if (previous && next.state !== 'unknown') void api.run(previous.id, owner.signal).then(status => {
          if (owner.signal.aborted || current.value || facts.value?.basisKey !== next.basisKey || status.state !== 'complete') return
          current.value = status.result
          if (status.result.model) lastMetrics.value = status.result.model
        }).catch(() => {})
      }
      facts.value = next
      lastRead.value = next.readAt
      error.value = ''
      if (historyOpen.value && (changed || next.basis?.source === 'team')) void refreshHistory()
    }).catch(cause => {
      if (owner.signal.aborted) return
      error.value = errorMessage(cause)
      if (denied(cause)) lastRead.value = ''
      clearPrivate()
    }).finally(() => {
      factsPromise = undefined
      loading.value = false
      if (reread) {
        reread = false
        void refresh()
      }
    })
    return factsPromise
  }

  function scheduleRead(id: string, time = 650) {
    clearTimeout(runTimer)
    if (!owner.signal.aborted && id === pendingId.value && !oldRequest.value) runTimer = setTimeout(() => void readRun(id), time)
  }

  function finishRequest() {
    clearTimeout(runTimer)
    busy.value = false
    preview.value = undefined
    input = undefined
    requestBasis.value = ''
    uncertain = false
    remember('')
  }

  function cancelActive() {
    runController?.abort()
    latestAttempt = ''
    finishRequest()
    runError.value = ''
  }

  async function readRun(id: string) {
    runController?.abort()
    const read = new AbortController()
    runController = read
    const signal = AbortSignal.any([owner.signal, read.signal])
    const stillCurrent = () => !signal.aborted && id === pendingId.value
    try {
      const run = await api.run(id, signal)
      if (!stillCurrent()) return
      if (run.state === 'pending') {
        uncertain = false
        requestBasis.value = run.basisKey
        preview.value = facts.value?.basisKey === run.basisKey ? run.preview : undefined
        scheduleRead(id)
        return
      }
      finishRequest()
      if (run.state === 'failed') {
        if (run.model) lastMetrics.value = run.model
        runError.value = run.message
        failureSeq.value += 1
      }
      if (run.state === 'complete') {
        await refresh()
        if (owner.signal.aborted || latestAttempt !== id) return
        if (facts.value?.basisKey === run.result.basisKey) {
          current.value = run.result
          if (run.result.model) lastMetrics.value = run.result.model
        } else {
          runError.value = '研判已保存到原轮。当前依据已更新，可在个人历史回看。'
        }
        if (historyOpen.value) void refreshHistory()
      }
    } catch (cause) {
      if (!stillCurrent()) return
      if (cause instanceof ApiError && cause.status === 404 && uncertain && input?.id === id && !oldRequest.value) {
        uncertain = false
        try {
          // On an uncertain receipt, replay the same operation only after querying it.
          await api.submit(input, signal)
          if (stillCurrent()) scheduleRead(id)
          return
        } catch (retry) {
          if (!stillCurrent()) return
          if (!(retry instanceof ApiError && [400, 401, 403, 404, 409, 422, 429].includes(retry.status))) {
            busy.value = false
            preview.value = undefined
            uncertain = true
            runError.value = '原请求受理结果待核对。'
            return
          }
          finishRequest()
          runError.value = errorMessage(retry)
          if (denied(retry)) clearPrivate()
          void refresh()
          failureSeq.value += 1
          return
        }
      }
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) {
        finishRequest()
        clearPrivate()
      } else if (cause instanceof ApiError && cause.status === 404) {
        finishRequest()
        // If Spec access was revoked mid-flight, recheck facts cleanly without flashing a stale error.
        void refresh()
      } else {
        busy.value = false
        failureSeq.value += 1
      }
      runError.value = cause instanceof ApiError && cause.status === 404
        ? '' : errorMessage(cause)
    } finally {
      if (runController === read) runController = undefined
    }
  }

  async function checkOriginal() {
    const id = pendingId.value
    if (!id || busy.value || owner.signal.aborted) return
    busy.value = true
    runError.value = ''
    await readRun(id)
  }

  async function submit(question: string, mode: PilotMode) {
    const shown = facts.value
    if (busy.value || !shown?.generation || !question.trim() || owner.signal.aborted) return
    if (pendingId.value && !oldRequest.value) return checkOriginal()
    clearTimeout(runTimer)
    runController?.abort()
    const request: PilotInput = {
      id: pilotRequestId(), basisKey: shown.basisKey, mode, question: question.trim(),
      previous: current.value?.basisKey === shown.basisKey && current.value.mode === mode ? current.value.id : undefined
    }
    input = request
    requestBasis.value = request.basisKey
    latestAttempt = request.id
    remember(request.id)
    busy.value = true
    runError.value = ''
    preview.value = undefined
    try {
      await api.submit(request, owner.signal)
      if (!owner.signal.aborted && pendingId.value === request.id) scheduleRead(request.id, 0)
    } catch (cause) {
      if (owner.signal.aborted || pendingId.value !== request.id) return
      if (cause instanceof ApiError && [400, 401, 403, 404, 409, 422, 429].includes(cause.status)) {
        finishRequest()
        runError.value = errorMessage(cause)
        if (denied(cause)) clearPrivate()
        void refresh()
        failureSeq.value += 1
      } else {
        uncertain = true
        await readRun(request.id)
      }
    }
  }

  const basisUpdated = computed(() => !!(current.value && facts.value && current.value.basisKey !== facts.value.basisKey))

  function recheck() {
    if (document.visibilityState !== 'visible') return
    void refresh()
    if (pendingId.value && !busy.value && !oldRequest.value) void checkOriginal()
  }

  onMounted(() => {
    void refresh()
    document.addEventListener('visibilitychange', recheck)
    window.addEventListener('focus', recheck)
    const previous = sessionStorage.getItem(key)
    if (canResume && previous && /^[0-9a-f]{32}$/.test(previous)) {
      latestAttempt = previous
      pendingId.value = previous
      void checkOriginal()
    }
  })
  useRealtimeTopic(
    () => (source === 'team' ? ['team', `spec:${specId}`] : `spec:${specId}`),
    () => recheck(),
  )
  watch(() => sourceState.value?.changeSequence ?? sourceState.value?.revision, () => {
    if (document.visibilityState === 'visible') void refresh()
  })
  watch(liveChangeConnection, connection => { if (connection) recheck() })
  watch(historyOpen, open => {
    if (open) void refreshHistory()
    else { historyController?.abort(); recent.value = [] }
  })
  watch(expired, value => {
    if (value) {
      canResume = false
      clearPrivate()
      lastRead.value = ''
      runController?.abort()
      finishRequest()
    }
  }, { flush: 'sync' })
  watch(oldRequest, value => {
    if (value) {
      clearTimeout(runTimer)
      runController?.abort()
      busy.value = false
      preview.value = undefined
    }
  })
  onScopeDispose(() => {
    owner.abort()
    clearTimeout(runTimer)
    document.removeEventListener('visibilitychange', recheck)
    window.removeEventListener('focus', recheck)
  })

  return {
    api, signal: owner.signal, facts, current, preview, recent, lastMetrics, failureSeq,
    lastRead, error, runError, historyError, historyLoading,
    pendingId, busy, loading, historyOpen, basisUpdated, oldRequest,
    refresh, refreshHistory, submit, checkOriginal, cancelActive, clearPrivate,
  }
}
