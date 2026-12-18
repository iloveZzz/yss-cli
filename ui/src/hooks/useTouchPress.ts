import { onScopeDispose } from 'vue'
import { useEventListener } from '@vueuse/core'
import { pressTarget } from '../lib/press'

// Some touch browsers defer :active until the compatibility mouse events on
// release. Paint only the held state here. Native click and scrolling stay in charge.
export function useTouchPress() {
  let held: { target: Element; pointerId: number } | undefined
  const capture = { capture: true, passive: true }
  const root = document.documentElement
  function clear() {
    held?.target.removeAttribute('data-touch-pressed')
    held = undefined
  }
  function nativeInput() {
    clear()
    root.removeAttribute('data-touch-input')
  }

  useEventListener(window, 'pointerdown', event => {
    if (event.pointerType === 'mouse') return nativeInput()
    clear()
    if (!event.isPrimary || event.button !== 0) return
    // Ignore the delayed :active pulse until real mouse or keyboard input resumes.
    root.toggleAttribute('data-touch-input', true)
    const target = pressTarget(event)
    if (!target || target.matches(':disabled, [aria-disabled="true"], [data-disabled], [data-row-control]')) return
    held = { target, pointerId: event.pointerId }
    target.setAttribute('data-touch-pressed', '')
  }, capture)
  useEventListener(window, 'keydown', nativeInput, capture)
  useEventListener(window, ['pointerup', 'pointercancel'], event => {
    if (held?.pointerId === event.pointerId) clear()
  }, capture)
  useEventListener(window, ['dragstart', 'contextmenu'], clear, capture)
  useEventListener(window, ['blur', 'pagehide'], clear)
  useEventListener(document, 'visibilitychange', clear)
  onScopeDispose(nativeInput)
}
