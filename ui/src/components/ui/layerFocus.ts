// Closing makes the panel inert. If Reka reverses the exit before unmount,
// FocusScope stays mounted and won't run its normal autofocus a second time.
const blurred = new WeakMap<HTMLElement, HTMLElement>()

export const layerFocus = {
  focusout(event: FocusEvent) {
    const panel = event.currentTarget
    if (panel instanceof HTMLElement && panel.dataset.state === 'closed' && event.target instanceof HTMLElement) {
      blurred.set(panel, event.target)
    }
  },
  enter(event: Event) {
    const panel = event.currentTarget
    if (!(panel instanceof HTMLElement)) return
    const target = blurred.get(panel)
    blurred.delete(panel)
    const doc = panel.ownerDocument
    if (!target || panel.dataset.state !== 'open' || doc.activeElement !== doc.body) return
    if (panel.contains(target)) target.focus({ preventScroll: true })
    if (doc.activeElement === doc.body) panel.focus({ preventScroll: true })
  },
}
