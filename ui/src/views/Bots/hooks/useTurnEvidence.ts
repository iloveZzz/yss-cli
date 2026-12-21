import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { useDocumentVisibility, useWindowFocus } from '@vueuse/core'
import { botFolderRevision, getBotEvidence, type BotEvidence } from '@/services/workbench-bots'
import { ApiError, errorMessage } from '@/services/workbench'

type Source = { conversation: string; job: string; details: boolean; active: boolean; running: boolean; inspecting?: boolean }

// The conversation and job are always supplied together. Never retarget an old request to the latest turn.
export function useTurnEvidence(source: () => Source) {
  const target = computed<Source>((previous) => {
    const value = source()
    return previous && previous.conversation === value.conversation && previous.job === value.job &&
      previous.details === value.details && previous.active === value.active && previous.running === value.running &&
      previous.inspecting === value.inspecting
      ? previous : value
  })
  const evidence = shallowRef<BotEvidence>()
  const evidenceError = shallowRef('')
  const evidenceRetry = shallowRef(0)
  const reviewVisible = shallowRef(false)
  const pause = shallowRef<'checking' | 'retry'>()
  const focus = useWindowFocus()
  const visibility = useDocumentVisibility()
  let request: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  function cancel() {
    request?.abort()
    clearTimeout(timer)
  }
  async function refresh() {
    cancel()
    const { active, conversation, job, details, running, inspecting } = target.value
    if (!active && !reviewVisible.value) return false
    const controller = request = new AbortController()
    try {
      const value = await getBotEvidence(conversation, job, controller.signal, details)
      if (controller.signal.aborted) return false
      if (JSON.stringify(value) !== JSON.stringify(evidence.value)) evidence.value = value
      pause.value = undefined
      evidenceError.value = ''
      return true
    } catch (cause) {
      if (!controller.signal.aborted) {
        evidence.value = undefined
        const denied = cause instanceof ApiError && [401, 403, 404, 410].includes(cause.status)
        pause.value = reviewVisible.value && !denied ? 'retry' : undefined
        evidenceError.value = denied ? '当前无法访问原轮文件。' : errorMessage(cause)
      }
      return false
    } finally {
      if (!controller.signal.aborted && !pause.value && (running || (!evidenceError.value && (reviewVisible.value || inspecting))))
        timer = setTimeout(refresh, running ? 1500 : 3000)
      if (request === controller) request = undefined
    }
  }
  watch([target, evidenceRetry, focus, visibility, botFolderRevision], ([value, , , , revision], before) => {
    const prev = before?.[0]
    if (!prev || prev.conversation !== value.conversation || prev.job !== value.job || prev.details !== value.details ||
        (value.inspecting && !prev.inspecting)) {
      evidence.value = undefined
      evidenceError.value = ''
      pause.value = undefined
    } else if (revision !== before[4]) {
      // Invalidate even offscreen cards before deciding whether to fetch again.
      evidence.value = undefined
      pause.value = reviewVisible.value ? 'checking' : undefined
    }
    if ((!value.active && !reviewVisible.value) || visibility.value !== 'visible') {
      cancel()
      return
    }
    void refresh()
  }, { immediate: true })
  watch(reviewVisible, open => {
    // Entering already performed a fresh read. Closing must not retry a denied request.
    if (open) {
      clearTimeout(timer)
      timer = setTimeout(refresh, target.value.running ? 1500 : 3000)
    } else {
      pause.value = undefined
      if (!target.value.active || !target.value.running) cancel()
    }
  })
  onScopeDispose(cancel)
  return { evidence, evidenceError, evidenceRetry, reviewVisible, pause, refresh }
}
