import { computed, onScopeDispose, shallowReactive, watch, type Ref } from 'vue'
import { useDocumentVisibility } from '@vueuse/core'
import type { AvatarActivity } from '../schemas/avatar-activity'

// A terminal record can also come from opening history. Only flash the result
// of a job we actually saw live, once, in both the favorites and the list.
export function useSidebarExpressions(activity: Ref<ReadonlyMap<string, AvatarActivity>>) {
  const flashes = shallowReactive(new Map<string, ReturnType<typeof setTimeout>>())
  function clear(id: string) {
    clearTimeout(flashes.get(id))
    flashes.delete(id)
  }
  const visibility = useDocumentVisibility()
  watch(visibility, state => {
    if (state !== 'visible') for (const id of flashes.keys()) clear(id)
  })
  watch(activity, (next, previous) => {
    for (const id of flashes.keys()) {
      if (next.get(id)?.id !== previous.get(id)?.id || next.get(id)?.phase !== previous.get(id)?.phase) clear(id)
    }
    if (visibility.value !== 'visible') return
    for (const [id, task] of next) {
      if (task.phase !== 'completed') continue
      const last = previous.get(id)
      if (last?.id !== task.id || last.phase === 'completed' || last.phase === 'blocked') continue
      flashes.set(id, setTimeout(() => clear(id), 1800))
    }
  })
  onScopeDispose(() => flashes.forEach(clearTimeout))
  return computed(() => {
    const phases = new Map<string, AvatarActivity['phase']>()
    for (const [id, task] of activity.value) {
      if (task.phase !== 'completed' || flashes.has(id)) phases.set(id, task.phase)
    }
    return phases
  })
}
