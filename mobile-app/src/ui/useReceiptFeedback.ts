import { onBeforeUnmount, watch } from 'vue'
import { feedback } from '@/native/feedback'
import { useMobileHubStore } from '@/stores/mobile-hub'

// Only fresh requests observed from their pending state on this screen may vibrate.
// Restores, duplicate results, later polls and background transitions are silent.
export function useReceiptFeedback(host: string, conv: string) {
  const hub = useMobileHubStore()
  const pending = new Map<string, number>()
  const reset = () => pending.clear()
  document.addEventListener('visibilitychange', reset)
  onBeforeUnmount(() => document.removeEventListener('visibilitychange', reset))
  watch(
    () =>
      Object.values(hub.operations.entries)
        .filter((op) => op.host === host && op.conv === conv)
        .map((op) => ({
          id: op.id,
          state: op.state,
          outcome: op.outcome,
          items: op.items.map((i) => i.state),
        })),
    (next, before) => {
      if (hub.appLocked || document.hidden) return reset()
      const now = performance.now()
      for (const op of next) {
        if (op.state === 'pending' && !before.some((old) => old.id === op.id && old.state === 'pending'))
          pending.set(op.id, now)
        const start = pending.get(op.id)
        if (start == null) continue
        if (now - start > 12000 || op.state === 'unknown' || op.items.includes('unknown')) {
          pending.delete(op.id)
          continue
        }
        const outcome = op.outcome || op.state
        const failed =
          ['failed', 'deliveryFailed', 'rejected'].includes(outcome) || op.items.includes('failed')
        const warning = ['changed', 'invalidated', 'expired'].includes(outcome)
        const confirmed =
          op.state === 'accepted' &&
          (op.items.length ? op.items.every((s) => s === 'stopped') : op.outcome === 'answered')
        if (!failed && !warning && !confirmed) continue
        pending.delete(op.id)
        feedback(failed ? 'error' : warning ? 'warning' : 'success')
      }
    },
  )
}
