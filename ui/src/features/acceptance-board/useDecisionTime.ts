import { ref, watchEffect } from 'vue'
import type { Work } from '@/services/acceptance-board'

// Re-evaluate every consumer of the snapshot at expiry, even without a WS event.
export function useDecisionTime(read: () => Work[]) {
  const now = ref(Date.now())
  watchEffect(onCleanup => {
    const work = read()
    let timer: ReturnType<typeof setTimeout> | undefined
    function schedule() {
      const time = now.value = Date.now()
      let next = Infinity
      for (const t of work) for (const d of t.decisions) {
        if (!d.expires || d.invalid || d.receivedAt) continue
        const at = Date.parse(d.expires)
        if (at > time && at < next) next = at
      }
      if (Number.isFinite(next)) timer = setTimeout(schedule, Math.min(next - time, 2_147_483_647))
    }
    schedule()
    onCleanup(() => clearTimeout(timer))
  })
  return now
}
