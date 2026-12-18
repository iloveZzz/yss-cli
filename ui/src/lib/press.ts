// Stop at the innermost control, including disabled controls and action groups.
const targets = [
  'button', 'a[href]', 'summary', 'input', 'textarea', 'select', '[data-slot="button"]',
  '[role="button"]', '[role="tab"]', '[role="option"]', '[role^="menuitem"]',
  '[role="radio"]', '[role="checkbox"]', '[role="switch"]', '[data-clickable="true"]',
  '[data-press-target]', '[data-row-control]',
].join(',')

export function pressTarget(event: Event) {
  return event.target instanceof Element ? event.target.closest(targets) : null
}

// When a press crosses between a child control and the row, the browser can
// retarget click to their common ancestor. Check both ends before opening it.
const rowPress = new WeakSet<EventTarget>()

function start(event: PointerEvent) {
  if (!event.currentTarget || !event.isPrimary) return
  if (event.button === 0 && pressTarget(event) === event.currentTarget) rowPress.add(event.currentTarget)
  else rowPress.delete(event.currentTarget)
}

function finish(event: PointerEvent) {
  if (event.currentTarget && event.isPrimary && (event.type === 'pointercancel' || pressTarget(event) !== event.currentTarget)) {
    rowPress.delete(event.currentTarget)
  }
}

export function rowAction(activate: (event: MouseEvent) => void, enabled = true) {
  if (!enabled) return {}
  return {
    'data-clickable': 'true',
    onPointerdownCapture: start,
    onPointerupCapture: finish,
    onPointercancelCapture: finish,
    onClick(event: MouseEvent) {
      const pressed = event.currentTarget && rowPress.delete(event.currentTarget)
      // Keyboard and assistive technology can activate without a pointer.
      if ((pressed || event.detail === 0) && pressTarget(event) === event.currentTarget) activate(event)
    },
  }
}
