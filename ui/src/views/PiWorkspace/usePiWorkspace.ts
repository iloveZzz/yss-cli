import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { useDebounceFn, useEventListener } from '@vueuse/core'
import { useWorkbench } from '@/hooks/useWorkbench'
import { ApiError, errorMessage } from '@/services/workbench'
import {
  getAgentRun, getAgentRounds, readAgentSessionPage,
  type AgentCiEvidence, type AgentRoundActions, type AgentRun, type AgentSessionPage
} from '@/services/workbench-agent'
import { getJob, isWorkspaceAgent, terminalJob, type JobRecord } from '@/services/workbench-platform'

export function usePiWorkspace(
  specId: Readonly<Ref<string>>,
  sessionId: Readonly<Ref<string>>,
  linkedRound: Readonly<Ref<string>>,
  historyLimits: ReadonlyMap<string, number>
) {
  const { sourceState } = useWorkbench()
  const observedSession = computed(() => sourceState.value?.agentSessionVersions?.[specId.value])
  const observedSpec = computed(() => sourceState.value?.specVersions?.[specId.value])
  const observedSource = computed(() => sourceState.value?.sourceVersions?.[specId.value])
  const observedVerification = computed(() => sourceState.value?.verification)
  const context = shallowRef<AgentSessionPage>()
  const contextError = shallowRef('')
  const pageNotice = shallowRef('')
  const listBusy = shallowRef(false)
  const search = shallowRef('')
  const attentionOnly = shallowRef(false)
  const query = shallowRef('')
  const publishSearch = useDebounceFn((value: string) => { query.value = value }, 220)
  watch(search, (value) => {
    const trimmed = value.trim()
    if (trimmed) void publishSearch(trimmed)
    else {
      publishSearch.cancel()
      query.value = ''
    }
  })

  const run = shallowRef<AgentRun>()
  const rounds = shallowRef<JobRecord[]>([])
  const roundPreviews = shallowRef<Record<string, string>>({})
  const snapshotJobs = shallowRef(new Set<string>())
  const roundCiJobs = shallowRef<Record<string, AgentCiEvidence>>({})
  const roundActions = shallowRef<Record<string, AgentRoundActions>>({})
  const runError = shallowRef('')
  const launchError = shallowRef('')
  const accepted = new Map<string, JobRecord>()
  const acceptanceKey = (spec: string, session: string) => JSON.stringify([spec, session])
  const summary = computed(() => {
    const page = context.value
    const id = sessionId.value
    if (page?.spec.id !== specId.value || !id) return undefined
    return page.selectedSession?.id === id ? page.selectedSession : page.sessions.find((item) => item.id === id)
  })
  const latest = computed(() => rounds.value.at(-1))
  const reading = shallowRef(false)
  const filterKey = computed(() => JSON.stringify([specId.value, query.value, attentionOnly.value]))
  const listKey = computed(() => JSON.stringify([filterKey.value, sessionId.value]))
  const currentListKey = shallowRef('')
  const loadedFilterKey = shallowRef('')
  const listMatchesFilters = computed(() => loadedFilterKey.value === filterKey.value)
  const listCurrent = computed(() => currentListKey.value === listKey.value)
  let contextRequest: AbortController | undefined
  let contextOwner = ''
  let contextFlight: Promise<void> | undefined
  let refreshAfterPage = false
  let roundRequest: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  function refreshContext(append = false): Promise<void> {
    if (disposed) return Promise.resolve()
    const key = listKey.value
    const requestedFilter = filterKey.value
    if (contextFlight && contextOwner === key) {
      if (!append) refreshAfterPage = true
      return contextFlight
    }
    const spec = specId.value
    const previous = listMatchesFilters.value ? context.value : undefined
    const cursor = append && listCurrent.value ? previous?.nextCursor : undefined
    if (append && !cursor) return Promise.resolve()
    contextRequest?.abort()
    const request = new AbortController()
    const projection = [observedSpec.value, observedSource.value, observedVerification.value].join('|')
    contextRequest = request
    contextOwner = key
    refreshAfterPage = false
    listBusy.value = true
    const filters = { search: query.value, attention: attentionOnly.value, runId: sessionId.value || undefined }
    const stillCurrent = () => !request.signal.aborted && listKey.value === key
    contextFlight = (async () => {
      try {
        const retainedCount = Math.max(historyLimits.get(spec) ?? 0, previous?.sessions.length ?? 0)
        const { page, restarted } = await readAgentSessionPage(
          spec, filters, retainedCount, request.signal, append ? previous : undefined
        )
        if (!stillCurrent()) return
        context.value = page
        if (restarted) pageNotice.value = '会话列表已更新，已重新读取。'
        currentListKey.value = key
        loadedFilterKey.value = requestedFilter
        contextError.value = ''
      } catch (cause) {
        if (stillCurrent()) {
          if (accessDenied(cause)) {
            context.value = undefined
            currentListKey.value = ''
            loadedFilterKey.value = ''
          }
          contextError.value = errorMessage(cause)
        }
      } finally {
        if (contextRequest === request) {
          contextFlight = undefined
          contextRequest = undefined
          listBusy.value = false
          if (refreshAfterPage && stillCurrent()) {
            refreshAfterPage = false
            if (observedSession.value !== context.value?.version ||
              projection !== [observedSpec.value, observedSource.value, observedVerification.value].join('|'))
              void refreshContext()
          }
        }
      }
    })()
    return contextFlight
  }

  async function refreshRounds() {
    const id = sessionId.value
    const spec = specId.value
    if (!id || disposed) return
    roundRequest?.abort()
    const request = new AbortController()
    roundRequest = request
    const key = acceptanceKey(spec, id)
    const pending = accepted.get(key)
    const summaryJobId = summary.value?.jobId
    const selected = linkedRound.value
    const stillCurrent = () => !request.signal.aborted && id === sessionId.value && spec === specId.value && selected === linkedRound.value
    reading.value = true
    try {
      const [runRead, roundsRead] = await Promise.allSettled([
        getAgentRun(id, request.signal).catch(missingAgentRecord),
        getAgentRounds(id, request.signal).catch(missingAgentRecord)
      ])
      if (!stillCurrent()) return
      const nextRun = runRead.status === 'fulfilled' ? runRead.value : undefined
      const mismatchedRun = nextRun && (nextRun.id !== id || !isWorkspaceAgent(nextRun.host) || nextRun.specId !== spec)
      const denied = [runRead, roundsRead].find((result): result is PromiseRejectedResult =>
        result.status === 'rejected' && accessDenied(result.reason))
      if (mismatchedRun || denied) {
        accepted.delete(key)
        run.value = undefined
        rounds.value = []
        roundPreviews.value = {}
        snapshotJobs.value = new Set()
        roundCiJobs.value = {}
        roundActions.value = {}
        launchError.value = ''
        runError.value = mismatchedRun ? '此会话不属于当前 Spec' : errorMessage(denied?.reason)
        return
      }
      const previousRun = run.value
      const verifiedRun = nextRun ??
        (runRead.status === 'rejected' && previousRun?.id === id && previousRun.specId === spec ? previousRun : undefined)
      const detailError = runRead.status === 'rejected' ? errorMessage(runRead.reason) : ''
      const roundsError = roundsRead.status === 'rejected' ? errorMessage(roundsRead.reason) : ''
      const list = roundsRead.status === 'fulfilled' ? roundsRead.value : undefined
      const jobId = pending?.id ?? verifiedRun?.jobId ?? summaryJobId
      const belongs = (item: JobRecord, allowLegacy: boolean) => item.kind === 'agent'
        && (item.agentRunId === id || (allowLegacy && item.agentRunId === undefined))
        && (item.agentSpecId === spec || (allowLegacy && item.agentSpecId === undefined))
      const visible = (list?.rounds ?? (roundsError ? rounds.value : []))
        .filter((item) => belongs(item, !!verifiedRun || item.id === jobId))
      const visibleIds = new Set(visible.map((item) => item.id))
      // A job with a persisted Spec and session binding is readable even without optional session projections.
      const linkedJob = selected || (!verifiedRun && !jobId ? id : undefined)
      const missing = [...new Set([!list ? linkedJob : undefined, verifiedRun?.jobId, jobId])]
        .filter((target): target is string => !!target && !visibleIds.has(target))
      const restored = await Promise.allSettled(missing.map(async (target) => {
        const item = await getJob(target, request.signal)
        if (item.id !== target || !belongs(item, target === jobId || target === verifiedRun?.jobId))
          throw new ApiError('此执行记录不属于当前 Spec 会话', 403)
        return item
      }))
      if (!stillCurrent()) return
      const pendingRead = restored[missing.indexOf(pending?.id ?? '')]
      const admissionDenied = pendingRead?.status === 'rejected' && accessDenied(pendingRead.reason)
      const combined = [...visible]
      for (const result of restored) {
        if (result.status === 'fulfilled') insertRound(combined, result.value)
      }
      if (pending && accepted.get(key) === pending) {
        if (admissionDenied || !belongs(pending, true)) accepted.delete(key)
        else {
          const index = combined.findIndex(item => item.id === pending.id)
          const observed = combined[index]
          const retained = !observed || Date.parse(pending.updatedAt) > Date.parse(observed.updatedAt) ? pending : observed
          if (index === -1) insertRound(combined, retained)
          else combined[index] = retained
          // Keep the most recent observed version until the round projection catches up.
          if (list && visibleIds.has(pending.id) && retained === observed) accepted.delete(key)
          else accepted.set(key, retained)
        }
      }
      const combinedIds = new Set(combined.map((item) => item.id))
      run.value = verifiedRun
      runError.value = detailError || roundsError
      snapshotJobs.value = new Set((list?.snapshotJobIds ?? (roundsError ? [...snapshotJobs.value] : [])).filter((id) => combinedIds.has(id)))
      roundCiJobs.value = list?.roundCiJobs
        ? Object.fromEntries(Object.entries(list.roundCiJobs).filter(([id]) => combinedIds.has(id)))
        : verifiedRun?.ciJob ? { [verifiedRun.jobId]: verifiedRun.ciJob } : {}
      roundActions.value = Object.fromEntries(Object.entries(list?.roundActions ?? {}).filter(([id]) => combinedIds.has(id)))
      roundPreviews.value = Object.fromEntries(Object.entries(list?.roundPreviews ?? roundPreviews.value)
        .filter(([id]) => combinedIds.has(id)))
      rounds.value = combined
      const latestJob = rounds.value.at(-1)
      if (!detailError && !roundsError && !verifiedRun && !latestJob && (list || context.value || contextError.value)) {
        const failed = restored.find((result) => result.status === 'rejected')
        if (failed) throw failed.reason
        throw new Error('当前 Spec 中找不到此会话')
      }
      launchError.value = latestJob && latestJob.id !== verifiedRun?.jobId && !latestJob.agentStartedAt &&
        latestJob.status !== 'completed' && terminalJob(latestJob.status) ? launchFailure(latestJob) : ''
    } catch (cause) {
      if (stillCurrent()) runError.value = errorMessage(cause)
    } finally {
      if (roundRequest === request) reading.value = false
    }
  }

  async function refresh() {
    await Promise.all([refreshContext(), refreshRounds()])
  }

  function scheduleRefresh() {
    if (disposed || timer) return
    timer = setTimeout(() => {
      timer = undefined
      void refresh()
    }, 160)
  }

  function recordAccepted(spec: string, session: string, job: JobRecord) {
    if (spec !== specId.value) return
    accepted.set(acceptanceKey(spec, session), job)
    if (session === sessionId.value) {
      launchError.value = ''
      roundRequest?.abort()
      rounds.value = [...rounds.value.filter((round) => round.id !== job.id), job]
    }
    scheduleRefresh()
  }

  function forgetSession(spec: string, id: string) {
    accepted.delete(acceptanceKey(spec, id))
    if (context.value?.spec.id !== spec) return
    contextRequest?.abort()
    contextFlight = undefined
    context.value = {
      ...context.value,
      selectedSession: context.value.selectedSession?.id === id ? undefined : context.value.selectedSession,
      sessions: context.value.sessions.filter((session) => session.id !== id)
    }
  }

  watch(specId, () => {
    context.value = undefined
    contextError.value = ''
    pageNotice.value = ''
  }, { flush: 'sync' })
  watch(listKey, () => {
    pageNotice.value = ''
    void refreshContext()
  }, { immediate: true })
  watch(observedSession, (version) => {
    if (version !== context.value?.version) void refreshContext()
  })
  watch([observedSpec, observedSource, observedVerification], () => void refreshContext())
  watch([specId, sessionId], ([spec, id]) => {
    roundRequest?.abort()
    run.value = undefined
    runError.value = ''
    launchError.value = ''
    reading.value = false
    snapshotJobs.value = new Set()
    roundCiJobs.value = {}
    roundActions.value = {}
    const pending = id ? accepted.get(acceptanceKey(spec, id)) : undefined
    rounds.value = pending ? [pending] : []
    roundPreviews.value = {}
    void refreshRounds()
  }, { immediate: true })
  watch([() => summary.value?.jobId, () => summary.value?.status, () => !!context.value], () => {
    if (sessionId.value) void refreshRounds()
  })
  watch(linkedRound, () => { if (sessionId.value) void refreshRounds() })
  useEventListener(window, 'focus', scheduleRefresh)
  onScopeDispose(() => {
    disposed = true
    publishSearch.cancel()
    contextRequest?.abort()
    roundRequest?.abort()
    clearTimeout(timer)
  })

  return {
    context, contextError, pageNotice, listBusy, listCurrent, listMatchesFilters, search, query, attentionOnly,
    run, rounds, roundPreviews, latest, summary, snapshotJobs, roundCiJobs, roundActions, runError, launchError, reading,
    refresh, scheduleRefresh, recordAccepted, forgetSession, loadMore: () => refreshContext(true)
  }
}

// The server orders bound rounds by lineage. Insert the missing attempt without sorting that history again.
function insertRound(rounds: JobRecord[], job: JobRecord) {
  const admitted = Date.parse(job.createdAt)
  const index = rounds.findIndex(item => Date.parse(item.createdAt) > admitted)
  if (index === -1) rounds.push(job)
  else rounds.splice(index, 0, job)
}

function accessDenied(cause: unknown) {
  return cause instanceof ApiError && (cause.status === 401 || cause.status === 403)
}

function missingAgentRecord(cause: unknown): undefined {
  if (cause instanceof ApiError && cause.status === 404) return undefined
  throw cause
}

function launchFailure(job: JobRecord) {
  return job.error?.message || (['canceled', 'cancelled'].includes(job.status)
    ? '已取消准备。' : '本轮准备未进入 Pi 会话，请查看执行记录。')
}
