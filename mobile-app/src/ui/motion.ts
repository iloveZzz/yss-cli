import { resetEdge } from './edgeSpring'

/** Only the new, live target is animated. No snapshots of hosts, drafts or dialogs. */
export const spring = 'cubic-bezier(.2,.86,.24,1.06)'
const easeOut = 'cubic-bezier(.2,.78,.2,1)'
const motionId = 'yss-feedback'

export function setReducedMotion(reduced: boolean) {
  document.documentElement.dataset.motion = reduced ? 'reduce' : 'full'
  if (reduced) cancelMotion()
}

export function cancelMotion() {
  document.dispatchEvent(new Event('yss-cancel-motion'))
  document.querySelectorAll<HTMLElement>('.phone main').forEach(cancelGlide)
  for (const effect of document.getAnimations?.() ?? []) {
    if (effect.id === motionId || effect.id === 'yss-edge') effect.cancel()
  }
}

export function reducedMotion() {
  return document.hidden || document.documentElement.dataset.motion === 'reduce'
}

// Each element owns just one interruptible effect. Native CSS transitions remain independent.
export function move(el: Element | null, frames: Keyframe[], duration = 220, delay = 0, easing = easeOut) {
  if (!el?.animate || reducedMotion()) return
  try {
    for (const effect of el.getAnimations?.() ?? []) {
      if (effect.id === motionId) effect.cancel()
    }
    return el.animate(frames, { id: motionId, duration, delay, easing, fill: 'backwards' })
  } catch {
    return
  }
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
    if (!view.isConnected || document.hidden) return stop()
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

// Measure once before a Vue patch and once after it. No leaving controls or copied data.
export function measureStack(el?: HTMLElement, selector = ':scope > *') {
  if (!el || reducedMotion()) return
  const height = el.offsetHeight
  const old = new Map(Array.from(el.querySelectorAll<HTMLElement>(selector), (n) => [n, n.offsetTop]))
  return () => {
    if (!el.isConnected || reducedMotion()) return
    el.getAnimations?.()
      .find((a) => a.id === motionId)
      ?.cancel()
    const next = el.offsetHeight
    const children = Array.from(el.querySelectorAll<HTMLElement>(selector), (n) => ({ n, top: n.offsetTop }))
    if (Math.abs(next - height) > 1) {
      move(
        el,
        [
          { height: height + 'px', overflow: 'clip' },
          { height: next + 'px', overflow: 'clip' },
        ],
        235,
      )
    }
    for (const { n, top } of children) {
      const before = old.get(n)
      if (before == null) enter(n, 0, 7, 180)
      else if (Math.abs(before - top) > 1) {
        const dy = Math.max(-48, Math.min(48, before - top))
        move(n, [{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }], 220)
      }
    }
  }
}
