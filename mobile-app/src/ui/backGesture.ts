import { cancelGlide, move, reducedMotion, spring } from './motion'

// Restrict interception to a rightward, single-finger drag starting at the left edge.
export function attachBackGesture(root: HTMLElement, enabled: () => boolean, back: () => void) {
  const controller = new AbortController()
  const options = { passive: true, signal: controller.signal }
  let start: Touch | undefined
  let distance = 0,
    velocity = 0,
    time = 0
  function blocked() {
    return (
      !enabled() ||
      reducedMotion() ||
      document.querySelector('dialog[open], .typing, [data-recording]') ||
      window.visualViewport?.scale !== 1 ||
      !window.getSelection()?.isCollapsed
    )
  }
  function reset() {
    start = undefined
    distance = velocity = 0
    root.style.removeProperty('transform')
    root.removeAttribute('data-sliding')
  }
  function begin(e: TouchEvent) {
    reset()
    const finger = e.touches[0]
    const edge = finger.clientX - root.getBoundingClientRect().left
    if (e.touches.length !== 1 || edge < 0 || edge > 22 || blocked()) return
    let target = e.target as HTMLElement | null
    if (target?.closest('input,textarea,button,select,a,summary,.dock,[contenteditable]')) return
    for (; target && target !== root; target = target.parentElement) {
      if (
        target.scrollWidth > target.clientWidth + 1 &&
        /scroll|auto/.test(getComputedStyle(target).overflowX)
      )
        return
    }
    start = finger
    time = performance.now()
  }
  function drag(e: TouchEvent) {
    if (!start) return
    const point = e.touches[0]
    if (e.touches.length !== 1 || point.identifier !== start.identifier || !e.cancelable || blocked())
      return reset()
    const dx = point.clientX - start.clientX,
      dy = Math.abs(point.clientY - start.clientY)
    if (!root.hasAttribute('data-sliding')) {
      if (Math.max(Math.abs(dx), dy) < 6) return
      if (dx <= dy * 1.35) return reset()
      cancelGlide(root.querySelector('main') ?? undefined)
      root
        .getAnimations()
        .find((a) => a.id === 'yss-feedback')
        ?.cancel()
      root.setAttribute('data-sliding', '')
    }
    e.preventDefault()
    const now = performance.now()
    velocity = (dx - distance) / Math.max(1, now - time)
    time = now
    distance = Math.max(0, Math.min(root.clientWidth, dx))
    root.style.transform = 'translateX(' + distance + 'px)'
  }
  function end(e: TouchEvent) {
    if (!start || !distance || blocked()) return reset()
    if (e.cancelable) e.preventDefault()
    const commit =
      e.type === 'touchend' &&
      (velocity > -0.35 || performance.now() - time > 90) &&
      (distance > root.clientWidth * 0.34 ||
        (distance > 42 && velocity > 0.55 && performance.now() - time < 90))
    const transform = root.style.transform
    reset()
    if (commit) back()
    else move(root, [{ transform }, { transform: 'none' }], 260, 0, spring)
  }
  root.addEventListener('touchstart', begin, options)
  root.addEventListener('touchmove', drag, { passive: false, signal: controller.signal })
  root.addEventListener('touchend', end, { passive: false, signal: controller.signal })
  root.addEventListener('touchcancel', end, options)
  document.addEventListener('yss-cancel-motion', reset, options)
  return () => {
    controller.abort()
    reset()
  }
}
