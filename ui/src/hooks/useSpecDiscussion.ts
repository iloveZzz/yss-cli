import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { ApiError, apiRequest, errorMessage } from '@/services/workbench'

export type Discussion = { owner: string; revision: number; text: string; base: string | null }
export const discussionPath = (id: string) => '/api/specs/' + encodeURIComponent(id) + '/discussion'
const changed = 'workbench:spec-discussion'
export function notifyDiscussion() {
  window.dispatchEvent(new Event(changed))
}

// Do not put private data into the shared snapshot, router, persisted intents or broadcasts.
export function useSpecDiscussion(specId: () => string | undefined) {
  const saved = shallowRef<Discussion>()
  const error = ref('')
  const loading = ref(false)
  const generation = ref(0)
  const refresh = () => { generation.value++ }
  useEventListener(window, changed, refresh)
  useEventListener(window, 'focus', refresh)
  watch([specId, generation], async ([id], previous, cleanup) => {
    if (previous?.[0] !== id) saved.value = undefined
    error.value = ''
    if (!id) return
    const controller = new AbortController()
    cleanup(() => controller.abort())
    loading.value = true
    try {
      const result = await apiRequest<Discussion>(discussionPath(id), { signal: controller.signal })
      if (!controller.signal.aborted) saved.value = result
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) saved.value = undefined
        error.value = errorMessage(cause)
      }
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  }, { immediate: true })
  return { saved, loading, refresh, error, available: computed(() => !!saved.value), hasDraft: computed(() => !!saved.value?.text) }
}

export function useDiscussionMarkers(ids: () => string[]) {
  const markers = shallowRef(new Set<string>())
  const generation = ref(0)
  const refresh = () => { generation.value++ }
  useEventListener(window, changed, refresh)
  useEventListener(window, 'focus', refresh)
  watch([() => [...new Set(ids())].join(','), generation], async ([keys], _, cleanup) => {
    markers.value = new Set()
    if (!keys) return
    const controller = new AbortController()
    cleanup(() => controller.abort())
    try {
      const result = await apiRequest<{ ids: string[] }>('/api/spec-discussions?ids=' + encodeURIComponent(keys), { signal: controller.signal })
      if (!controller.signal.aborted) markers.value = new Set(result.ids)
    } catch { /* Unverified identities have no markers. */ }
  }, { immediate: true })
  onScopeDispose(() => { markers.value = new Set() })
  return markers
}
