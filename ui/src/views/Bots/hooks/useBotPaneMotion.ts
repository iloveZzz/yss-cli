import { nextTick, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { reduced } from '@/features/appearance'

// Keep the splitter registered until its exit finishes. Margins reveal the
// whole pane without squeezing its contents or saving intermediate widths.
export function useBotPaneMotion(
  id: 'bot-nav-pane' | 'bot-settings-pane' | 'bot-canvas-pane',
  visible: Ref<boolean>,
  available: () => boolean,
  dragging: Ref<boolean>,
) {
  const mounted = shallowRef(visible.value)
  const side = id === 'bot-nav-pane' ? 'left' : 'right'
  const property = side === 'left' ? 'marginLeft' : 'marginRight'
  let animation: Animation | undefined
  let preparingEntry = false
  let revision = 0

  function reset() {
    animation?.cancel()
    animation = undefined
    const panel = document.getElementById(id)
    if (panel) delete panel.dataset.sliding
  }
  onScopeDispose(() => { revision++; reset() })

  watch([visible, available, reduced, dragging], async ([open, enabled, reduce, drag], [wasOpen]) => {
    const token = ++revision
    // Closing between splitter registration and its first paint must not
    // reveal an untouched, full-width pane just to animate it out.
    const cancelledEntry = preparingEntry && !open
    preparingEntry = false
    const existing = document.getElementById(id)
    const start = existing ? parseFloat(getComputedStyle(existing)[property]) : undefined
    reset()
    if (!enabled || reduce || drag || cancelledEntry || open === wasOpen || (!open && !existing)) {
      mounted.value = open
      return
    }
    preparingEntry = open && !existing
    mounted.value = true
    await nextTick()
    if (open && !existing) {
      // Let the other nextTick callbacks restore sibling widths, then wait
      // for Reka to apply the resulting layout before freezing it.
      await Promise.resolve()
      await nextTick()
    }
    if (revision !== token) return
    preparingEntry = false
    const panel = document.getElementById(id)
    const group = panel?.parentElement
    if (!panel || !group) { mounted.value = open; return }

    // An interrupted slide only needs to cover the remaining distance.
    const width = panel.offsetWidth
    const from = start ?? -width
    const to = open ? 0 : -width
    const distance = Math.abs(to - from)
    if (!width || distance < 1) { mounted.value = open; return }
    const duration = (open ? 260 : 200) * Math.min(1, distance / width)
    for (const sibling of group.querySelectorAll<HTMLElement>(':scope > .bot-pane:not(.bot-pane-main)')) {
      if (!sibling.dataset.sliding) sibling.style.setProperty('--bot-slide-width', sibling.offsetWidth + 'px')
    }
    panel.dataset.sliding = side
    const motion = animation = panel.animate([
      { [property]: from + 'px' },
      { [property]: to + 'px' },
    ], { duration, easing: open ? 'cubic-bezier(.2,.8,.2,1)' : 'cubic-bezier(.4,0,.6,1)', fill: 'both' })
    motion.onfinish = () => {
      if (revision !== token) return
      mounted.value = open
      reset()
    }
  })
  return mounted
}
