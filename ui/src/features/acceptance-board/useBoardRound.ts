import { ref, shallowRef, watch, type ComputedRef } from 'vue'
import { useEventListener, useIntervalFn } from '@vueuse/core'
import { readBoardRound, type BoardRound } from '@/services/acceptance-board'

export function useBoardRound(
  source: ComputedRef<Parameters<typeof readBoardRound>[0] | undefined>,
  revision: () => string | number | undefined,
) {
  const round = shallowRef<BoardRound>()
  const loading = ref(false)
  const failed = ref(false)
  const refresh = ref(0)
  // No board requests while browsing the overview. Recheck only the visible
  // round, dropping its data as soon as its source or authority changes.
  watch([() => JSON.stringify(source.value), revision, refresh], async ([key], prior, cleanup) => {
    const input = source.value
    if (!input || key !== prior?.[0]) round.value = undefined
    failed.value = false
    loading.value = !!input
    if (!input) return
    const ctrl = new AbortController()
    cleanup(() => ctrl.abort())
    try {
      const result = await readBoardRound(input, AbortSignal.any([ctrl.signal, AbortSignal.timeout(8000)]))
      if (ctrl.signal.aborted) return
      const a = result.round?.attempt
      round.value = a && a.job === input.job && a.bot === input.bot && a.conversation === input.conversation
        ? result.round ?? undefined : undefined
    } catch {
      if (ctrl.signal.aborted) return
      round.value = undefined
      failed.value = true
    } finally {
      if (!ctrl.signal.aborted) loading.value = false
    }
  }, { immediate: true })
  function reload() {
    if (source.value && !loading.value && !document.hidden) refresh.value++
  }
  const timer = useIntervalFn(reload, 30000, { immediate: false })
  watch(() => !!source.value, active => active ? timer.resume() : timer.pause(), { immediate: true })
  useEventListener(document, 'visibilitychange', reload)
  return { round, loading, failed, reload, source }
}
