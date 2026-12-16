import { onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { useDocumentVisibility } from '@vueuse/core'
import { listOverviewDelegations } from '@/services/workbench-delegation'

type RunningDelegate = { id: string; matterRound: boolean; assistantId: string; root: string; conversation: string | null }

// Isolated delegation sessions are deliberately absent from the regular overview.
// Only retain the IDs needed for sidebar motion, never the reply or task content.
export function useBackgroundDelegations(selected: Ref<string>, enabled: Ref<boolean>, revision: Ref<number | undefined>) {
  const running = shallowRef<RunningDelegate[]>([])
  const visibility = useDocumentVisibility()
  let timer: ReturnType<typeof setTimeout> | undefined
  let request: AbortController | undefined
  let dirty = false

  function schedule(delay: number) {
    clearTimeout(timer)
    timer = setTimeout(refresh, delay)
  }

  async function refresh() {
    if (request) {
      dirty = true
      return
    }
    const controller = new AbortController()
    request = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
    const next: RunningDelegate[] = []
    let pending = false
    try {
      let offset = 0
      while (!signal.aborted) {
        const page = await listOverviewDelegations({ bucket: 'active', limit: 100, offset }, signal)
        for (const { task, maskedUnauthorized, calleeArchived } of page.items) {
          if (maskedUnauthorized || calleeArchived) continue
          if (task.rootConversationId !== selected.value) pending = true
          if (task.status !== 'running') continue
          next.push({ id: task.id, matterRound: !!task.matterId, assistantId: task.calleeAssistantId,
            root: task.rootConversationId, conversation: task.calleeConversationId })
        }
        offset += page.items.length
        if (!page.hasMore || !page.items.length || offset >= page.total) break
      }
      if (!signal.aborted) running.value = next
    } catch {
      if (!controller.signal.aborted) {
        pending = running.value.length > 0
        running.value = []
      }
    } finally {
      if (request === controller) {
        request = undefined
        if (dirty || pending) schedule(dirty ? 100 : 2500)
        dirty = false
      }
    }
  }

  function stop() {
    clearTimeout(timer)
    request?.abort()
    request = undefined
    dirty = false
  }
  watch([selected, enabled, visibility], () => {
    stop()
    if (!enabled.value || visibility.value === 'hidden') running.value = []
    else void refresh()
  }, { immediate: true })
  watch(revision, () => {
    if (enabled.value && visibility.value === 'visible') schedule(200)
  })
  onScopeDispose(stop)
  return running
}
