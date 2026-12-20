import { onScopeDispose, shallowRef, watch } from 'vue'
import { createSharedComposable, useDocumentVisibility, useEventListener } from '@vueuse/core'
import { pref } from './appearance'

// One input clock and one pointer sample per frame for the entire window.
// No pointer coordinates, animation cursors or sleep timers enter shared preferences.
export const useAvatarEnvironment = createSharedComposable(() => {
  const visibility = useDocumentVisibility()
  const sleeping = shallowRef(false)
  const pointer = shallowRef<{ x: number; y: number; target: EventTarget | null }>()
  let timer = 0
  let frame = 0
  let lastInput = Date.now()
  const minutes = () => pref.value.interactions[pref.value.avatarStyle].sleeping.minutes ?? 5
  function schedule() {
    timer = 0
    if (!minutes() || document.hidden) return
    const left = lastInput + minutes() * 60000 - Date.now()
    if (left <= 0) sleeping.value = true
    else timer = window.setTimeout(schedule, left)
  }
  function wake() {
    lastInput = Date.now()
    sleeping.value = false
    if (!timer) schedule()
  }
  function clearPointer() {
    cancelAnimationFrame(frame)
    pointer.value = undefined
  }
  function reset() {
    clearPointer()
    clearTimeout(timer)
    timer = 0
    wake()
  }
  useEventListener(window, 'pointermove', event => {
    wake()
    if (event.pointerType !== 'mouse' || document.hidden || !document.hasFocus()) return clearPointer()
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      pointer.value = { x: event.clientX, y: event.clientY, target: event.target }
    })
  }, { passive: true })
  useEventListener(window, 'pointerdown', event => {
    if (event.pointerType !== 'mouse') clearPointer()
    wake()
  }, { passive: true })
  useEventListener(window, ['keydown', 'wheel', 'focus'], wake, { passive: true })
  useEventListener(window, 'blur', clearPointer)
  useEventListener(document.documentElement, 'pointerleave', clearPointer)
  watch([visibility, minutes], reset, { immediate: true })
  onScopeDispose(() => { clearPointer(); clearTimeout(timer) })
  return { pointer, sleeping, wake }
})
