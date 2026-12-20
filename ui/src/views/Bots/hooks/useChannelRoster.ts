import { computed, onScopeDispose, reactive, shallowRef, watch, type Ref } from 'vue'
import { useDebounceFn, useEventListener, useOnline } from '@vueuse/core'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useWorkbench } from '@/hooks/useWorkbench'
import { apiRequest, dshReadOnlyView, dshWorkbenchView, errorMessage, expired } from '@/services/workbench'
import type { ChannelCapability } from '@yss/protocol/contracts/bot-channel-capabilities.js'

interface Roster {
  permissions: { canManage: boolean; canCoordinate: boolean }
  capabilities?: ChannelCapability[]
  projectsByAssistant?: { assistantId: string; projectId: string; effective?: boolean }[]
}

export function useChannelRoster(selected: Ref<string>, isChannel: Ref<boolean>, archived: Ref<boolean>) {
  const { sourceState, changesError } = useWorkbench()
  const stalled = computed(() => sourceState.value?.runtimeHealth?.status === 'stalled')
  const online = useOnline()
  const source = computed(() => !expired.value && isChannel.value ? selected.value : '')
  const snapshot = shallowRef<Roster>()
  const readError = shallowRef('')
  const notice = shallowRef('')
  const loading = shallowRef(false)
  const canCoordinate = computed(() => !!source.value && online.value && !archived.value && !dshReadOnlyView.value &&
    !stalled.value && !changesError.value && !readError.value && !!snapshot.value?.permissions.canCoordinate)
  const canManage = computed(() => canCoordinate.value && !dshWorkbenchView.value && !!snapshot.value?.permissions.canManage)
  let controller: AbortController | undefined
  let queued = false
  const invalidate = useDebounceFn(() => {
    if (loading.value) queued = true
    else void refresh()
  }, 200, { maxWait: 1200 })
  async function refresh() {
    const id = source.value
    if (!id) return
    controller?.abort()
    const read = controller = new AbortController()
    loading.value = true
    queued = false
    try {
      const data = await apiRequest<Roster>('/api/bots/conversations/' + encodeURIComponent(id) + '/channel', { signal: read.signal })
      if (read.signal.aborted || id !== source.value) return
      snapshot.value = data
      readError.value = ''
    } catch (error) {
      if (read.signal.aborted) return
      snapshot.value = undefined
      readError.value = errorMessage(error)
    } finally {
      if (!read.signal.aborted) {
        loading.value = false
        if (queued) void invalidate()
      }
    }
  }
  watch([source, dshReadOnlyView, dshWorkbenchView], () => {
    invalidate.cancel()
    controller?.abort()
    snapshot.value = undefined
    readError.value = notice.value = ''
    loading.value = queued = false
    void refresh()
  }, { immediate: true, flush: 'sync' })
  useRealtimeTopic(['bots:overview', 'directory'], () => void invalidate(), { includeResync: true })
  useEventListener(window, 'online', () => void refresh())
  useEventListener(document, 'visibilitychange', () => { if (!document.hidden) void invalidate() })
  watch([stalled, changesError], ([blocked, error]) => { if (!blocked && !error) void invalidate() })
  onScopeDispose(() => { controller?.abort(); invalidate.cancel() })
  return reactive({ canCoordinate, canManage, stalled, refresh, invalidate, notice, loading, readError,
    summaryOnly: computed(() => dshReadOnlyView.value || !snapshot.value?.permissions.canCoordinate),
    capabilities: computed(() => snapshot.value?.capabilities ?? []),
    projectOptions: computed(() => snapshot.value?.projectsByAssistant ?? []),
  })
}

export interface ChannelSkillNeed { id: string; projectId: string; names: string[] }
