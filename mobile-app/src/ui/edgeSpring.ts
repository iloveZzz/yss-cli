const resets = new WeakMap<HTMLElement, () => void>()

export function resetEdge(view: HTMLElement) {
  resets.get(view)?.()
}

/**
 * Keep browser scrolling, text selection, pinch zoom and inertia intact. Only
 * displace the clipped reading surface after reaching a scroll boundary.
 */
export function attachEdgeSpring(view: HTMLElement) {
  if (!view.animate || !CSS.supports('overscroll-behavior-y', 'none')) return
  const control = new AbortController()
  const options = { passive: true, signal: control.signal }
  let spring: Animation | undefined
  let finger: Touch | undefined
  let pull = 0
  let offset = 0
  let lastDrag = -Infinity
  let coastUntil = 0
  let lastTop = view.scrollTop
  let lastWheel = -Infinity
  let wheelHit = 0
  let wheelDirection = 0

  function clear() {
    spring?.cancel()
    spring = undefined
    view.style.removeProperty('transform')
    pull = offset = coastUntil = wheelHit = wheelDirection = 0
    lastDrag = lastWheel = -Infinity
    finger = undefined
  }

  // Positive displacement exposes the top edge. No movement on short pages.
  function edge(direction: number) {
    if (
      document.documentElement.dataset.motion === 'reduce' ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return false
    const limit = view.scrollHeight - view.clientHeight
    if (limit <= 1) return false
    return direction > 0 ? view.scrollTop <= 1 : view.scrollTop >= limit - 1
  }

  // Sample one damped spring at 60 Hz. The only overshoot is about 3%.
  // Touch release starts where the finger left it. Momentum adds a short rise.
  function rebound(distance: number, impact = false) {
    if (Math.abs(distance) < 0.5) return
    spring?.cancel()
    const lead = impact ? 75 : 0
    const frames: Keyframe[] = []
    if (impact) frames.push({ transform: 'translateY(0)', offset: 0, easing: 'cubic-bezier(.22,.68,.42,1)' })
    for (let i = 0; i <= 18; i++) {
      const t = i / 60
      const displacement = Math.exp(-17 * t) * (Math.cos(15 * t) + (17 / 15) * Math.sin(15 * t))
      const y = i === 18 ? 0 : distance * displacement
      frames.push({ transform: 'translateY(' + y + 'px)', offset: (lead + t * 1000) / (lead + 300) })
    }
    spring = view.animate(frames, { duration: lead + 300, id: 'yss-edge' })
  }

  function start(event: TouchEvent) {
    clear()
    if (event.touches.length !== 1) return
    finger = event.touches[0]
    lastTop = view.scrollTop
  }

  function drag(event: TouchEvent) {
    if (!finger) return
    const next = event.touches[0]
    if (!next || event.touches.length !== 1 || next.identifier !== finger.identifier) return clear()
    const delta = next.clientY - finger.clientY
    const dx = next.clientX - finger.clientX
    finger = next
    if (!delta || Math.abs(dx) > Math.abs(delta)) return
    lastDrag = performance.now()
    if (!edge(delta)) {
      if (offset) rebound(offset)
      pull = offset = 0
      view.style.removeProperty('transform')
      return
    }
    spring?.cancel()
    pull += delta
    const cap = Math.min(36, view.clientHeight * 0.1)
    offset = Math.sign(pull) * cap * (1 - Math.exp((-Math.abs(pull) * 0.48) / cap))
    view.style.transform = 'translateY(' + offset + 'px)'
  }

  function release() {
    if (!finger) return
    finger = undefined
    view.style.removeProperty('transform')
    if (offset) rebound(offset)
    else if (performance.now() - lastDrag < 85) coastUntil = lastDrag + 650
    pull = offset = 0
  }

  // A trackpad sends a stream of wheel events after release. Count each edge
  // once per gesture, including the final event that crosses the boundary.
  function wheel(event: WheelEvent) {
    if (event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
    const now = performance.now()
    const direction = -Math.sign(event.deltaY)
    if (direction !== wheelDirection) spring?.cancel()
    if (now - lastWheel > 150 || direction !== wheelDirection) wheelHit = 0
    lastWheel = now
    wheelDirection = direction
    coastUntil = 0
    if (wheelHit) return
    const delta = Math.abs(event.deltaY) * (event.deltaMode === 0 ? 1 : 16)
    if (edge(direction)) {
      wheelHit = direction
      rebound(direction * Math.min(22, 9 + delta * 0.16), true)
    }
  }

  function scroll() {
    const delta = lastTop - view.scrollTop
    lastTop = view.scrollTop
    if (!delta || finger || !edge(delta)) return
    const now = performance.now()
    if (now < coastUntil || (!wheelHit && now - lastWheel < 90 && Math.sign(delta) === wheelDirection)) {
      coastUntil = 0
      wheelHit = Math.sign(delta)
      rebound(Math.sign(delta) * Math.min(19, 7 + Math.abs(delta) * 0.36), true)
    }
  }

  resets.set(view, clear)
  view.addEventListener('pointerdown', clear, options)
  view.addEventListener('keydown', clear, options)
  view.addEventListener('touchstart', start, options)
  view.addEventListener('touchmove', drag, options)
  view.addEventListener('touchend', release, options)
  view.addEventListener('touchcancel', clear, options)
  view.addEventListener('wheel', wheel, options)
  view.addEventListener('scroll', scroll, options)
  return () => {
    resets.delete(view)
    control.abort()
    clear()
  }
}
