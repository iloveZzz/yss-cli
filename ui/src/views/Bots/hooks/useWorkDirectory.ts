import { onScopeDispose, shallowRef, watch } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { errorMessage } from '@/services/workbench'
import { listBotMatters, type ChannelMatter } from '@/services/workbench-matters'

export function useWorkDirectory(scope: () => string | undefined) {
  const loading = shallowRef(false)
  const rows = shallowRef<ChannelMatter[]>([])
  const error = shallowRef('')
  let read: AbortController | undefined
  async function refresh() {
    read?.abort()
    const id = scope()
    if (id === undefined) {
      rows.value = []
      error.value = ''
      loading.value = false
      return
    }
    const current = read = new AbortController()
    loading.value = true
    error.value = ''
    try {
      const result = await listBotMatters(id, current.signal)
      if (!current.signal.aborted) rows.value = result.permissions.canCoordinate ? result.matters : []
    } catch (cause) {
      if (current.signal.aborted) return
      rows.value = []
      error.value = errorMessage(cause)
    } finally {
      if (read === current) loading.value = false
    }
  }
  const update = useDebounceFn(refresh, 180, { maxWait: 1000 })
  useRealtimeTopic(['bots:overview', 'directory'], () => void update(), { includeResync: true })
  watch(scope, () => { rows.value = []; void refresh() }, { immediate: true })
  onScopeDispose(() => { update.cancel(); read?.abort() })
  return { rows, loading, error, refresh }
}
