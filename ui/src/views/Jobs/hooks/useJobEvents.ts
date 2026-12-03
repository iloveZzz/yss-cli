import { computed, shallowRef, watch, type Ref } from 'vue'
import { useWorkbenchFeedback, type WorkbenchFeedbackReceipt } from '@/hooks/useWorkbenchMotion'
import { ApiError, errorMessage } from '@/services/workbench'
import { getJobActivities, isWorkspaceAgent, objectValue, piPhaseLabels, streamJob, terminalJob, type ActivityPage, type JobEvent, type JobRecord, type PiPhase } from '@/services/workbench-platform'
import { useWorkbenchChat } from './useWorkbenchChat'
import { isConversationTextDelta, useJobConversation } from './useJobConversation'

// Read a consistent snapshot, then subscribe strictly after its persisted event cursor.
// Reconnection repeats that handshake, including pending inputs and already-started commands.
export function useJobEvents(
  jobId: Readonly<Ref<string>>, updated: () => void,
  options: { piRound?: boolean; knownPiJob?: Readonly<Ref<boolean>>; trackFirstText?: () => boolean } = {}
) {
  const feedback = useWorkbenchFeedback()
  const latest = shallowRef<ActivityPage>()
  const error = shallowRef('')
  const statusLabel = shallowRef('')
  const retryKey = shallowRef(0)
  const livePlan = shallowRef<{ id: number; receipt: WorkbenchFeedbackReceipt }>()
  const liveStage = shallowRef<{ id: number; phase: PiPhase; receipt: WorkbenchFeedbackReceipt }>()
  const liveInput = shallowRef<{ event: JobEvent; receipt: WorkbenchFeedbackReceipt }>()
  const liveJobStatus = shallowRef<{ status: string; at: string }>()
  const liveFinished = shallowRef(false)
  const livePhase = shallowRef<{ id: number; phase: PiPhase; at?: string }>()
  const connectAgent = useWorkbenchChat()
  const conversation = useJobConversation(jobId, options.trackFirstText)
  watch(
    // Parent refreshes may replace a job record without changing the subscribed job.
    [() => jobId.value, () => retryKey.value, () => options.knownPiJob?.value],
    ([id, , knownPiJob], previous, onCleanup) => {
      if (previous?.[0] !== id) {
        latest.value = undefined
        livePhase.value = undefined
        liveFinished.value = false
        conversation.reset()
      }
      error.value = ''
      livePlan.value = undefined
      liveStage.value = undefined
      liveInput.value = undefined
      liveJobStatus.value = undefined
      if (!id) return
      const connection = new AbortController()
      const { signal } = connection
      let timer: ReturnType<typeof setTimeout> | undefined
      let syncing: Promise<void> | undefined
      let observed = 0
      let overviewObserved = 0
      function accessLost(cause: unknown) {
        if (!(cause instanceof ApiError) || ![401, 403, 404].includes(cause.status)) return false
        latest.value = undefined
        livePlan.value = undefined
        liveStage.value = undefined
        livePhase.value = undefined
        liveInput.value = undefined
        liveJobStatus.value = undefined
        liveFinished.value = false
        conversation.reset()
        statusLabel.value = '读取失败'
        clearTimeout(timer)
        connection.abort()
        return true
      }
      onCleanup(() => {
        connection.abort()
        clearTimeout(timer)
      })

      async function readOverview() {
        const page = await getJobActivities(id, undefined, signal)
        if (signal.aborted) return
        const prior = latest.value
        if (!prior || page.cursor >= prior.cursor) {
          latest.value = page
          if (prior?.runId !== page.runId || prior?.terminal !== page.terminal) updated()
        }
        return page.host
      }
      async function sync() {
        if (options.piRound || knownPiJob) {
          // The workspace round already knows its host. Each snapshot keeps its own cursor.
          const results = await Promise.allSettled([readOverview(), conversation.open(id, signal)])
          for (const result of results) if (result.status === 'rejected') throw result.reason
        } else if (isWorkspaceAgent(await readOverview()) && !signal.aborted) {
          await conversation.open(id, signal)
        }
        if (!signal.aborted) error.value = ''
      }
      function flush() {
        if (!syncing)
          syncing = sync().finally(() => {
            syncing = undefined
          })
        return syncing
      }
      function schedule(delay = 350) {
        if (timer || signal.aborted) return
        timer = setTimeout(async () => {
          timer = undefined
          if (overviewObserved <= (latest.value?.cursor ?? 0)) return
          try {
            await flush()
          } catch (cause) {
            if (!signal.aborted) {
              error.value = errorMessage(cause)
              if (!accessLost(cause)) schedule(1500)
            }
            return
          }
          if (overviewObserved > (latest.value?.cursor ?? 0)) schedule()
        }, delay)
      }
      function showPendingFinalization() {
        if (!latest.value?.finalizationPending) return false
        statusLabel.value = '结果待核对'
        error.value = '本轮已结束，结果暂无法确认。请重新读取，仍无法确认时重启工作台后查看本轮。'
        return true
      }

      async function connect() {
        try {
          livePlan.value = undefined
          liveStage.value = undefined
          liveInput.value = undefined
          const reconnecting = !!latest.value
          statusLabel.value = latest.value ? '正在重连' : '正在读取记录'
          await flush()
          if (signal.aborted) return
          if (reconnecting) updated()
          if (showPendingFinalization()) return
          const after = conversation.getCursor() ?? latest.value?.cursor ?? 0
          // The conversation snapshot can include a phase event newer than the parallel overview.
          // That event will not arrive on the live stream again, so bring the overview up to its cursor.
          if (after > (latest.value?.cursor ?? 0)) {
            overviewObserved = Math.max(overviewObserved, after)
            schedule(0)
          }
          if (!latest.value?.terminal || after < latest.value.cursor) {
            // Any older events delivered after this handshake are a snapshot backfill.
            const snapshotCursor = Math.max(after, latest.value?.cursor ?? 0)
            statusLabel.value = '实时连接'
            const host = latest.value?.host
            const connectStream = isWorkspaceAgent(host) || (!host && (options.piRound || knownPiJob))
              ? connectAgent : streamJob
            conversation.startConnection()
            await connectStream(id, after, signal, (event, sdkText?: string, incremental?: boolean) => {
              if (signal.aborted) return
              const fresh = event.id > Math.max(observed, snapshotCursor)
              observed = Math.max(observed, event.id)
              const receipt = fresh ? feedback.capture() : undefined
              if (fresh && event.kind === 'finished') liveFinished.value = true
              if (fresh && event.kind === 'status') {
                const status = objectValue(event.payload).status
                if (typeof status === 'string') liveJobStatus.value = { status, at: event.createdAt }
              }
              if (receipt && event.kind === 'inputRequested') liveInput.value = { event, receipt }
              if (receipt && options.piRound && event.kind === 'piPlan') livePlan.value = { id: event.id, receipt }
              if (event.kind === 'piPhase') {
                const { phase, at } = objectValue(event.payload)
                if (typeof phase === 'string' && Object.hasOwn(piPhaseLabels, phase)) {
                  const stage = phase as PiPhase
                  if (receipt && options.piRound) liveStage.value = { id: event.id, phase: stage, receipt }
                  if (event.id > Math.max(latest.value?.cursor ?? 0, livePhase.value?.id ?? 0)) {
                    livePhase.value = { id: event.id, phase: stage, at: typeof at === 'string' ? at : undefined }
                    updated()
                  }
                }
              }
              conversation.receive(event, receipt, sdkText, incremental)
              if (!options.piRound || !isConversationTextDelta(event)) {
                overviewObserved = Math.max(overviewObserved, event.id)
                if (overviewObserved > (latest.value?.cursor ?? 0)) schedule()
              }
              if (
                [
                  'status',
                  'stateChanged',
                  'finished',
                  'agentDispatching',
                  'agentDispatched',
                  'agentSettled',
                  'inputRequested',
                  'inputResolved',
                  'piQuestionResult',
                  'run'
                ].includes(event.kind)
              )
                updated()
            }).finally(() => {
              if (!signal.aborted) {
                statusLabel.value = '正在重连'
                conversation.flushPending()
              }
            })
            await flush()
            // A scheduled read could have started before the last event was committed.
            if (!signal.aborted && observed > (latest.value?.cursor ?? 0)) await flush()
          }
          if (signal.aborted || showPendingFinalization()) return
          if (latest.value?.terminal && (conversation.getCursor() ?? latest.value.cursor) >= latest.value.cursor) {
            statusLabel.value = '已读取记录'
            return
          }
        } catch (cause) {
          if (signal.aborted) return
          error.value = errorMessage(cause)
          if (accessLost(cause)) return
        }
        if (!signal.aborted) {
          statusLabel.value = '正在重连'
          reconnect = setTimeout(() => void connect(), 1500)
        }
      }
      let reconnect: ReturnType<typeof setTimeout> | undefined
      onCleanup(() => clearTimeout(reconnect))
      void connect()
    },
    { immediate: true }
  )
  function resolved(requestId: string) {
    conversation.accepted(requestId)
    const page = latest.value
    if (page)
      latest.value = {
        ...page,
        pendingInputs: page.pendingInputs.filter(
          (e) => String((e.payload as { requestId?: string })?.requestId ?? e.id) !== requestId
        )
      }
  }
  return {
    latest,
    error,
    statusLabel,
    livePlan,
    livePlanEventId: computed(() => livePlan.value?.id),
    liveStage,
    liveInput,
    statusOf(job: JobRecord | undefined) {
      const live = liveJobStatus.value
      if (job && !terminalJob(job.status) && live && Date.parse(live.at) >= Date.parse(job.updatedAt)) return live.status
      return job?.status ?? ''
    },
    liveFinished,
    piPhase: computed(() => {
      const page = latest.value
      const live = livePhase.value
      return live && live.id > (page?.cursor ?? 0)
        ? { phase: live.phase, at: live.at }
        : page?.piPhase ? { phase: page.piPhase, at: page.piPhaseAt } : undefined
    }),
    resolved,
    retry: () => retryKey.value++,
    pendingInputs: computed(() => latest.value?.pendingInputs ?? []),
    conversation
  }
}
