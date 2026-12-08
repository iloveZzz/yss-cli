import { onScopeDispose, toValue, watch, type MaybeRefOrGetter } from 'vue'
import {
  getRealtimeClient,
  type RealtimeTopicEvent,
  type RealtimeTopicListener,
} from '@/services/realtime-client'

/**
 * Subscribe reactively to one or more `WS /api/changes/ws` topics (`v1` / `v2` negotiated).
 * Automatically unsubscribes on reactive topic change or component scope disposal.
 */
export function useRealtimeTopic(
  topics: MaybeRefOrGetter<string | readonly string[] | null | undefined>,
  onUpdate: (event: RealtimeTopicEvent) => void,
  options?: { readonly includeResync?: boolean },
): void {
  const client = getRealtimeClient()
  let cleanups: Array<() => void> = []

  const clear = () => {
    for (const dispose of cleanups) dispose()
    cleanups = []
  }

  const handleEvent: RealtimeTopicListener = (event) => {
    if (event.type === 'update') {
      onUpdate(event)
    } else if (event.type === 'resync' && options?.includeResync) {
      onUpdate(event)
    }
  }

  watch(
    () => {
      const val = toValue(topics)
      if (!val) return [] as string[]
      return Array.isArray(val) ? val.filter(Boolean) : [val]
    },
    (list) => {
      clear()
      for (const topic of list) {
        cleanups.push(client.subscribe(topic, handleEvent))
      }
    },
    { immediate: true },
  )

  onScopeDispose(clear)
}
