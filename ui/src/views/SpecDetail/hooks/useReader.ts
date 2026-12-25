import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { provideSpecSync } from '@/hooks/useSpecSync'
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
  let pending: ReturnType<typeof setTimeout> | undefined
  function reset() {
    clearTimeout(pending)
    active?.abort()
    busy.value = false
    reader.value = undefined
    error.value = ''
    readAt.value = undefined
  }
  async function refresh(drop = false) {
    clearTimeout(pending)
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
      if (team || !(cause instanceof ApiError && [0, 408, 429, 500, 502, 503, 504].includes(cause.status))) {
        reader.value = undefined
        readAt.value = undefined
      }
      error.value = errorMessage(cause)
      return false
    } finally {
      if (request === active) busy.value = false
    }
  }
  watch([id, expired], () => void refresh(true), { immediate: true, flush: 'sync' })
  // The reader topic and the projection may describe the same save. Merge
  // them before fetching, while manual sync always awaits its own final read.
  const sync = provideSpecSync(() => !team && id() ? { kind: 'spec', specId: id() } : undefined,
    () => refresh(), false, schedule)
  function schedule() {
    if (sync.busy.value || expired.value) return
    clearTimeout(pending)
    pending = setTimeout(() => void refresh(), 100)
  }
  const version = computed(() => sourceState.value?.specVersions?.[id()])
  watch(version, (next, before) => { if (before || next && reader.value) schedule() })
  useRealtimeTopic(() => !team && id() ? 'spec:' + id() : null, schedule)
  const resourceVersion = computed(() => [reader.value?.version, version.value ?? sync.results.value[0]?.stateVersion].join(':'))
  // Never carry shared evidence across a change of identity or a reconnect.
  // The local Markdown and its own resources are independently readable.
  function reauthorize() {
    if (!team && reader.value) {
      reader.value = { ...reader.value, evidence: [], mentions: undefined, mentionCoverage: undefined, notices: [] }
    }
    void refresh(team)
  }
  useEventListener(window, 'online', reauthorize)
  useEventListener(window, 'offline', reauthorize)
  useRealtimeTopic('team', reauthorize, { includeResync: true })
  useEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState === 'visible') reauthorize()
  })
  registerWorkbenchRouteReads({ sync: !team, busy: computed(() => busy.value || sync.busy.value),
    readAt, refresh: () => sync.enabled.value ? sync.refresh() : refresh() })
  onScopeDispose(reset)
  return { reader, busy, error, readAt, refresh, resourceVersion, syncEnabled: sync.enabled, synchronize: sync.refresh }
}
