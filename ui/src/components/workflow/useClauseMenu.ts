import { ref, shallowRef, watch } from 'vue'
import './clause-actions.css'

/** Both the live and prototype menus are portalled out of their scrollable rows. */
export function useClauseMenu(onChoose: (mode: string) => void) {
  const trigger = shallowRef<{ $el: unknown }>()
  const open = ref(false)
  let skipRestore = false

  watch(open, (visible, _, cleanup) => {
    if (!visible) return
    skipRestore = false
    const button = trigger.value?.$el
    if (!(button instanceof HTMLElement) || typeof IntersectionObserver === 'undefined') return
    // Hiding the popper alone would reopen a stale menu when the row scrolls back.
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) return
      skipRestore = true
      open.value = false
    })
    observer.observe(button)
    cleanup(() => observer.disconnect())
  })

  function choose(mode: string) {
    // A sheet must remember the persistent trigger, not a disappearing menu item.
    const button = trigger.value?.$el
    if (button instanceof HTMLElement) button.focus({ preventScroll: true })
    skipRestore = true
    onChoose(mode)
  }
  function closeAutoFocus(event: Event) {
    // Keep a newly opened sheet focused, or leave a scrolled-away trigger offscreen.
    if (skipRestore) event.preventDefault()
  }
  return { trigger, open, choose, closeAutoFocus }
}
