import { nextTick, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { useMediaQuery } from '@vueuse/core'

// Keep the splitter registered until its exit finishes. Margins reveal the
// whole pane without squeezing its contents or saving intermediate widths.
export function useBotPaneMotion(
  side: 'left' | 'right',
  visible: Ref<boolean>,
  available: () => boolean,
  dragging: Ref<boolean>,
) {
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const mounted = shallowRef(visible.value)
  const id = side === 'left' ? 'bot-nav-pane' : 'bot-settings-pane'
  const margin = side === 'left' ? 'marginLeft' : 'marginRight'
  let animation: Animation | undefined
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
    const existing = document.getElementById(id)
    const start = existing ? getComputedStyle(existing)[margin] : undefined
    reset()
    if (!enabled || reduce || drag || open === wasOpen || (!open && !existing)) {
      mounted.value = open
      return
    }
    mounted.value = true
    await nextTick()
    if (revision !== token) return
    const panel = document.getElementById(id)
    const group = panel?.parentElement
    if (!panel || !group) { mounted.value = open; return }

    // Leave only the centre flexible, even when both edges move together.
    for (const sibling of group.querySelectorAll<HTMLElement>(':scope > .bot-pane:not(.bot-pane-main)')) {
      if (!sibling.dataset.sliding) sibling.style.setProperty('--bot-slide-width', sibling.getBoundingClientRect().width + 'px')
    }
    const hidden = -panel.getBoundingClientRect().width + 'px'
    panel.dataset.sliding = side
    const motion = animation = panel.animate([
      { [margin]: start ?? hidden },
      { [margin]: open ? '0px' : hidden },
    ], { duration: open ? 260 : 200, easing: open ? 'cubic-bezier(.2,.8,.2,1)' : 'cubic-bezier(.4,0,.6,1)', fill: 'both' })
    motion.onfinish = () => {
      if (revision !== token) return
      mounted.value = open
      reset()
    }
  })
  return mounted
}
