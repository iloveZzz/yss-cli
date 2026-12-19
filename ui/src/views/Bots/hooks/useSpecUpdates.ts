import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { apiRequest, errorMessage } from '@/services/workbench'
import type { ChannelMatter } from '@/services/workbench-matters'
import type { useBotMatters } from './useBotMatters'

type Clause = { id: string; expected: string; previous?: string }
interface Difference { version: string; edition?: number; businessEdition?: number; added: Clause[]; changed: Clause[]; removed: Clause[] }
export interface SpecUpdate { notice?: string; diff?: Difference }
export const revisionPath = (item: ChannelMatter) => '/api/bots/conversations/' + encodeURIComponent(item.conversationId) +
  '/matters/' + encodeURIComponent(item.id) + '/spec-revision'

// Only explicitly subscribed, visible deliveries may trigger comparisons.
// Keep the same result while switching between the channel and its receipts.
export function useSpecUpdates(matters: ReturnType<typeof useBotMatters>) {
  const subscriptions = computed(() => matters.canManage && !matters.uncertain ?
    matters.items.filter(m => m.status === 'completed' && m.subscribed && m.specSource) : [])
  const changes = shallowRef<Record<string, SpecUpdate>>({})
  const current = computed(() => changes.value[matters.currentId])
  const unseen = computed(() => subscriptions.value.find(m => m.id !== matters.currentId && changes.value[m.id]?.diff))
  let read: AbortController | undefined
  async function compare() {
    read?.abort()
    const request = read = new AbortController()
    const updates: Record<string, SpecUpdate> = {}
    const compared = new Map<string, SpecUpdate>()
    for (const item of subscriptions.value) {
      const key = item.specSource!.specId + '/' + item.specSource!.version
      const previous = compared.get(key)
      if (previous) { updates[item.id] = previous; continue }
      try {
        const result = await apiRequest<SpecUpdate & { subscribed: boolean; pending?: boolean }>(revisionPath(item), { signal: request.signal })
        if (request.signal.aborted) return
        if (!result.subscribed) { void matters.refresh(); continue }
        const update = { diff: result.diff, notice: result.pending ? '尚无可核对的新版，原交付保留。' : '' }
        compared.set(key, update)
        updates[item.id] = update
      } catch (cause) {
        if (request.signal.aborted) return
        updates[item.id] = { notice: errorMessage(cause) }
      }
    }
    if (!request.signal.aborted) changes.value = updates
  }
  const schedule = useDebounceFn(compare, 350, { maxWait: 2000 })
  const topics = computed(() => [...new Set(subscriptions.value.map(m => 'spec:' + m.specSource!.specId))])
  useRealtimeTopic(() => topics.value.length ? [...topics.value, 'directory'] : null,
    () => void schedule(), { includeResync: true })
  watch(() => subscriptions.value.map(m => m.id + '/' + m.version).join('|'), () => {
    schedule.cancel()
    changes.value = {}
    void compare()
  }, { immediate: true })
  onScopeDispose(() => { schedule.cancel(); read?.abort() })
  return { current, unseen, compare }
}
