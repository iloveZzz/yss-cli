import { nextTick, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { useMediaQuery } from '@vueuse/core'

// Keep the splitter registered until its exit finishes. Margins reveal the
// whole pane without squeezing its contents or saving intermediate widths.
export function useBotPaneMotion(
  id: 'bot-nav-pane' | 'bot-settings-pane' | 'bot-canvas-pane' | 'bot-visual-drawer',
  visible: Ref<boolean>,
  available: () => boolean,
  dragging: Ref<boolean>,
) {
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const mounted = shallowRef(visible.value)
  const side = id === 'bot-nav-pane' ? 'left' : 'right'
  const drawer = id === 'bot-visual-drawer'
  const property = drawer ? 'transform' : side === 'left' ? 'marginLeft' : 'marginRight'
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
    const start = existing ? getComputedStyle(existing)[property] : undefined
    reset()
    if (!enabled || reduce || drag || open === wasOpen || (!open && !existing)) {
      mounted.value = open
      return
    }
    mounted.value = true
    await nextTick()
    if (open && !existing && !drawer) {
      // Let the other nextTick callbacks restore sibling widths, then wait
      // for Reka to apply the resulting layout before freezing it.
      await Promise.resolve()
      await nextTick()
    }
    if (revision !== token) return
    const panel = document.getElementById(id)
    const group = panel?.parentElement
    if (!panel || !group) { mounted.value = open; return }

    // Only split panes resize the centre. The narrow drawer floats above it.
    if (!drawer) {
      for (const sibling of group.querySelectorAll<HTMLElement>(':scope > .bot-pane:not(.bot-pane-main)')) {
        if (!sibling.dataset.sliding) sibling.style.setProperty('--bot-slide-width', sibling.getBoundingClientRect().width + 'px')
      }
    }
    const hidden = drawer ? 'translateX(100%)' : -panel.getBoundingClientRect().width + 'px'
    const shown = drawer ? 'translateX(0)' : '0px'
    panel.dataset.sliding = side
    const motion = animation = panel.animate([
      { [property]: start ?? hidden },
      { [property]: open ? shown : hidden },
    ], { duration: open ? 260 : 200, easing: open ? 'cubic-bezier(.2,.8,.2,1)' : 'cubic-bezier(.4,0,.6,1)', fill: 'both' })
    motion.onfinish = () => {
      if (revision !== token) return
      mounted.value = open
      reset()
    }
  })
  return mounted
}
