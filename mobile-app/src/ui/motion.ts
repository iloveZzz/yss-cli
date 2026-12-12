import { resetEdge } from './edgeSpring'

/** Only the new, live target is animated. No snapshots of hosts, drafts or dialogs. */
const easeOut = 'cubic-bezier(.2,.78,.2,1)'
const motionId = 'yss-feedback'

export function setReducedMotion(reduced: boolean) {
  document.documentElement.dataset.motion = reduced ? 'reduce' : 'full'
  if (reduced) {
    for (const effect of document.getAnimations?.() ?? []) {
      if (effect.id === motionId) effect.cancel()
    }
  }
}

export function reducedMotion() {
  return document.documentElement.dataset.motion === 'reduce'
}

// Each element owns just one interruptible effect. Native CSS transitions remain independent.
export function move(el: Element | null, frames: Keyframe[], duration = 220, delay = 0) {
  if (!el?.animate || reducedMotion()) return
  for (const effect of el.getAnimations()) {
    if (effect.id === motionId) effect.cancel()
  }
  el.animate(frames, { id: motionId, duration, delay, easing: easeOut, fill: 'backwards' })
}

export function enter(el: Element | null, x: number, y = 0, duration = 220) {
  move(
    el,
    [
      { opacity: 0.42, transform: 'translate3d(' + x + 'px,' + y + 'px,0)' },
      { opacity: 1, transform: 'none' },
    ],
    duration,
  )
}

const scrolling = new WeakMap<HTMLElement, () => void>()

export function cancelGlide(view?: HTMLElement) {
  if (!view) return
  resetEdge(view)
  scrolling.get(view)?.()
}

// Limit movement to the phone's scroller. Direct touch, wheel or keyboard input always wins.
export function glide(view: HTMLElement, destination: number, duration = 260) {
  cancelGlide(view)
  const start = view.scrollTop
  const delta = destination - start
  if (reducedMotion() || Math.abs(delta) < 2) {
    view.scrollTop = destination
    return
  }
  const control = new AbortController()
  const since = performance.now()
  let frame = 0
  function stop() {
    cancelAnimationFrame(frame)
    control.abort()
    scrolling.delete(view)
  }
  function tick(now: number) {
    if (!view.isConnected) return stop()
    const t = reducedMotion() ? 1 : Math.min(1, Math.max(0, (now - since) / duration))
    view.scrollTop = start + delta * (1 - (1 - t) ** 3)
    if (t < 1) frame = requestAnimationFrame(tick)
    else stop()
  }
  for (const key of ['pointerdown', 'touchstart', 'wheel', 'keydown']) {
    view.addEventListener(key, stop, { passive: true, signal: control.signal })
  }
  scrolling.set(view, stop)
  frame = requestAnimationFrame(tick)
}

// Use the geometry of the action that was touched, never a copy of its content.
export function openCard(view: HTMLElement, source?: DOMRect) {
  const card = view.querySelector('.receipt, .decision')
  if (!card || !source) return enter(view, 24)
  const target = card.getBoundingClientRect()
  const offset = Math.max(-45, Math.min(88, source.y - target.y))
  move(
    card,
    [
      { transform: 'translateY(' + offset + 'px) scale(.965)', opacity: 0.38 },
      { transform: 'none', opacity: 1 },
    ],
    280,
  )
  enter(view.querySelector('.history-fold'), 0, 12, 260)
}

// Read the two layouts once. Text moves at its native size, without stretching glyphs.
export function captureReview(view?: HTMLElement) {
  if (!view || reducedMotion()) return
  const selectors = ['.review-intro h3', '.review-intro p', '.scope-label', '.history-fold']
  const measure = (el: Element) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    return el.matches('h3, p') ? range.getBoundingClientRect() : el.getBoundingClientRect()
  }
  const before = selectors.map((selector) => {
    const el = view.querySelector(selector)
    return el && { el, old: measure(el) }
  })
  return () => {
    const items = before.filter((item) => item?.el.isConnected)
    const after = items.map((item) => measure(item!.el))
    items.forEach((item, i) => {
      const { el, old } = item!
      const dx = old.x - after[i].x
      const dy = old.y - after[i].y
      if (Math.abs(dx) + Math.abs(dy) < 1) return
      move(el, [{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }], 260)
    })
    const details = view.querySelector('.scope')
    if (details) {
      move(
        details,
        [
          { opacity: 0, clipPath: 'inset(96% 0 0)' },
          { opacity: 1, clipPath: 'inset(0% 0 0)' },
        ],
        260,
      )
    }
  }
}
