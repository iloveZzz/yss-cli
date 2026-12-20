import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useWorkbench } from '@/hooks/useWorkbench'
import { registerWorkbenchRouteReads } from '@/hooks/useWorkbenchReads'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { ApiError, errorMessage } from '@/services/workbench'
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
      // Only transient transport failures may keep the last readable result.
      // Denied, missing or mismatched sources must disappear immediately.
      if (!(cause instanceof ApiError && [0, 408, 429, 500, 502, 503, 504].includes(cause.status))) {
        reader.value = undefined
        readAt.value = undefined
      }
      error.value = errorMessage(cause)
    } finally {
      if (request === active) busy.value = false
    }
  }
  watch([id, expired], () => void refresh(true), { immediate: true, flush: 'sync' })
  const version = computed(() => sourceState.value?.specVersions?.[id()])
  watch(version, () => { void refresh() })
  // A directory projection can invalidate both topics, even when the source
  // hasn't changed. Keep the mounted reader and its focus on ordinary updates.
  useRealtimeTopic(() => !team && id() ? 'spec:' + id() : null, () => void refresh())
  // Never carry shared evidence across a change of identity or a reconnect.
  // The local Markdown and its own resources are independently readable.
  function reauthorize() {
    if (!team && reader.value) {
      reader.value = { ...reader.value, evidence: [], notices: [] }
    }
    void refresh(team)
  }
  useEventListener(window, 'online', reauthorize)
  useEventListener(window, 'offline', reauthorize)
  useRealtimeTopic('team', event => {
    if (team || event.type === 'resync') reauthorize()
    else void refresh()
  }, { includeResync: true })
  useEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState === 'visible') reauthorize()
  })
  registerWorkbenchRouteReads({ busy, readAt, refresh: () => refresh() })
  onScopeDispose(reset)
  return { reader, busy, error, readAt, refresh }
}
