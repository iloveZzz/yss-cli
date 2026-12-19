import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useWorkbench } from '@/hooks/useWorkbench'
import { registerWorkbenchRouteReads } from '@/hooks/useWorkbenchReads'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { errorMessage } from '@/services/workbench'
import { readSpec, type Reader } from '@/services/spec-reader'

export function useReader(id: () => string, team: boolean) {
  const { expired, sourceState } = useWorkbench()
  const reader = shallowRef<Reader>()
  const error = shallowRef('')
  const busy = shallowRef(false)
  const readAt = shallowRef<string>()
  let active: AbortController | undefined
  function reset() {
    active?.abort()
    busy.value = false
    reader.value = undefined
    error.value = ''
    readAt.value = undefined
  }
  async function refresh(drop = false) {
    if (drop) reset()
    const key = id()
    if (!key || expired.value) return
    active?.abort()
    const request = active = new AbortController()
    busy.value = true
    error.value = ''
    try {
      const next = await readSpec(key, team, request.signal)
      if (request.signal.aborted || key !== id()) return
      if (next.specId !== key) throw new Error('规格来源已变化，请重新读取。')
      reader.value = next
      readAt.value = new Date().toISOString()
    } catch (cause) {
      if (request.signal.aborted) return
      reader.value = undefined
      error.value = errorMessage(cause)
    } finally {
      if (request === active) busy.value = false
    }
  }
  watch([id, expired], () => void refresh(true), { immediate: true, flush: 'sync' })
  const version = computed(() => sourceState.value?.specVersions?.[id()])
  watch(version, () => { if (!busy.value) void refresh() })
  useRealtimeTopic(() => !team && id() ? 'spec:' + id() : null, () => void refresh(true))
  // Reauthorize after identity and connectivity changes. Do not persist the response.
  useEventListener(window, 'online', () => void refresh(true))
  useEventListener(window, 'offline', () => void refresh(true))
  useRealtimeTopic('team', () => void refresh(true), { includeResync: true })
  useEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState === 'visible') void refresh(true)
  })
  registerWorkbenchRouteReads({ busy, readAt, refresh: () => refresh(true) })
  onScopeDispose(reset)
  return { reader, busy, error, readAt, refresh }
}
