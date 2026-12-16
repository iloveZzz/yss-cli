import { computed, onScopeDispose, shallowReactive, watch, type Ref } from 'vue'
import { useElementVisibility } from '@vueuse/core'
import type { ChannelFlow, FlowNode } from '../schemas/channel-flow'
import { useChannelMotion } from './useChannelMotion'

export function useHandoffMotion(flow: Ref<ChannelFlow>, stage: Ref<HTMLElement | null>, paused: Ref<boolean>) {
  const { enabled } = useChannelMotion()
  const visible = useElementVisibility(stage)
  const ready = computed(() => enabled.value && visible.value && !paused.value && !flow.value.uncertain && !flow.value.stopped)
  const flashes = shallowReactive(new Map<string, { token: string; request: boolean }>())
  const seen = new Set<string>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  function clear(key: string) {
    clearTimeout(timers.get(key))
    timers.delete(key)
    flashes.delete(key)
  }
  function reset() { for (const key of timers.keys()) clear(key) }
  function token(node: FlowNode) {
    return node.requests.length ? 'scope:' + JSON.stringify(node.requests.map(r => r.id).sort()) : node.token
  }
  watch(ready, ok => { if (!ok) reset() }, { flush: 'sync' })
  watch(flow, (next, previous) => {
    // Observe all transitions, including those that occur while hidden. Never queue a replay.
    const live = previous && next.id === previous.id && next.revision === previous.revision &&
      !previous.uncertain && !previous.stopped && !next.fallback && next.version > previous.version
    if (!previous || next.revision !== previous.revision || next.id !== previous.id) {
      reset()
      seen.clear()
    }
    for (const [key, flash] of flashes) {
      const node = next.nodes.find(n => n.step.key === key)
      if (!node || token(node) !== flash.token || node.dependencies.some(d => !d.satisfied)) clear(key)
    }
    for (const node of next.nodes) {
      const prior = previous?.nodes.find(n => n.step.key === node.step.key)
      const id = token(node)
      if (!id || seen.has(id)) continue
      seen.add(id)
      const request = !!node.requests.length
      if (request && node.requests.every(r => prior?.requests.some(s => s.id === r.id))) continue
      // A later proof, release of a hold or reassessment of the same running attempt is not a new start.
      if (!request && prior?.task && prior.task.id === node.task?.id && prior.task.attempt >= node.task.attempt &&
          (prior.task.endedAt || prior.task.status === 'running')) continue
      if (!live || !ready.value || (!request && (!node.dependencies.length || node.dependencies.some(d => !d.satisfied)))) continue
      const key = node.step.key
      clear(key)
      flashes.set(key, { token: id, request })
      timers.set(key, setTimeout(() => clear(key), request ? 850 : 1750))
    }
  }, { immediate: true })
  onScopeDispose(reset)
  return flashes
}
