import { preferredMotion as reducedMotion } from '@/features/appearance'
import {
  onScopeDispose,
  shallowRef,
  toValue,
  type MaybeRefOrGetter,
  type ShallowRef,
} from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { followStep } from './follow-step'

export interface UseSmoothAutoScrollOptions {
  /** Distance (px) from bottom within which scrolling re-arms bottom follow (default 8). */
  rearmThresholdPx?: number
  /** Distance (px) from bottom beyond which the jump-to-latest pill appears (default 48). */
  jumpPillThresholdPx?: number
  /** Debounce (ms) before showing the jump pill so transient layout shifts never flash it (default 150). */
  showJumpDebounceMs?: number
  /** Only count detached height growth as unseen updates when a turn is actively streaming. */
  hasLiveUpdates?: MaybeRefOrGetter<boolean>
  /** Keep the bottom anchored during interactive reflow without chasing it with a spring. */
  instantResize?: MaybeRefOrGetter<boolean>
  interactionSelector?: string
  /** Callback fired on genuine user scroll position changes (for persisting per-conversation scroll). */
  onScrollSettled?: (state: { atBottom: boolean; scrollTop: number }) => void
}

export interface UseSmoothAutoScrollReturn {
  following: ShallowRef<boolean>
  showJumpToLatest: ShallowRef<boolean>
  unseenUpdates: ShallowRef<number>
  scrollToLatest: (options?: { instant?: boolean }) => void
  detachToPosition: (scrollTop: number) => void
  setFollowing: (enabled: boolean) => void
  pin: (node: HTMLElement) => void
  resetUnseen: () => void
}

const AWAY_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])
const DAMPING_FACTOR = 0.28
const INSTANT_SNAP_DISTANCE_PX = 900

function distanceFromBottom(el: HTMLElement): number {
  return Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop)
}

/**
 * Gesture-aware damped auto-scroll for streaming AI conversations.
 *
 * Combines Orca's explicit reader-gesture intent model (wheel/touch/scrollbar/keys
 * immediately release follow without fighting the user) with velocity-damped rAF
 * bottom tracking and a 150ms debounced jump-to-latest pill.
 */
export function useSmoothAutoScroll(
  viewport: MaybeRefOrGetter<HTMLElement | null | undefined>,
  content: MaybeRefOrGetter<HTMLElement | null | undefined>,
  options: UseSmoothAutoScrollOptions = {},
): UseSmoothAutoScrollReturn {
  const rearmThreshold = options.rearmThresholdPx ?? 8
  const jumpThreshold = options.jumpPillThresholdPx ?? 48
  const showDebounceMs = options.showJumpDebounceMs ?? 150

  const following = shallowRef(true)
  const showJumpToLatest = shallowRef(false)
  const unseenUpdates = shallowRef(0)

  type Anchor = { node: HTMLElement; top: number; relative?: boolean }
  let anchor: Anchor | undefined
  let fallback: Anchor | undefined
  function releaseAnchor() {
    anchor?.node.removeAttribute('data-scroll-anchor')
    anchor = undefined
    fallback = undefined
  }
  let rafId: number | undefined
  let showPillTimer: ReturnType<typeof setTimeout> | undefined
  let expectedScrollTop: number | null = null
  let programmaticUntil = 0
  let previousScrollTop = 0
  let previousScrollHeight = 0
  let previousClientHeight = 0
  let previousDistance = 0
  let touchStartY: number | null = null

  const getViewport = () => toValue(viewport) ?? null

  const stopAnimation = () => {
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId)
      rafId = undefined
    }
  }

  const clearShowPillTimer = () => {
    if (showPillTimer !== undefined) {
      clearTimeout(showPillTimer)
      showPillTimer = undefined
    }
  }

  const hideJumpPillNow = () => {
    clearShowPillTimer()
    showJumpToLatest.value = false
  }

  const scheduleShowJumpPill = () => {
    if (showJumpToLatest.value || showPillTimer !== undefined) return
    showPillTimer = setTimeout(() => {
      showPillTimer = undefined
      const el = getViewport()
      if (!el || following.value) return
      if (distanceFromBottom(el) > jumpThreshold) {
        showJumpToLatest.value = true
      }
    }, showDebounceMs)
  }

  const writeProgrammaticScrollTop = (el: HTMLElement, nextTop: number) => {
    const clamped = Math.max(0, Math.min(nextTop, Math.max(0, el.scrollHeight - el.clientHeight)))
    expectedScrollTop = clamped
    programmaticUntil = performance.now() + 90
    el.scrollTop = clamped
    previousScrollTop = el.scrollTop
    previousScrollHeight = el.scrollHeight
    previousClientHeight = el.clientHeight
    previousDistance = distanceFromBottom(el)
  }

  const detach = (el: HTMLElement) => {
    if (following.value) {
      following.value = false
    }
    stopAnimation()
    expectedScrollTop = null
    programmaticUntil = 0
    if (distanceFromBottom(el) > jumpThreshold) {
      scheduleShowJumpPill()
    }
    options.onScrollSettled?.({ atBottom: false, scrollTop: el.scrollTop })
  }

  // Keep a field (or an existing history row) at its screen coordinate.
  // Measure the residual after native browser anchoring to avoid double compensation.
  const pin = (node: HTMLElement) => {
    const el = getViewport()
    if (!el?.contains(node)) return
    detach(el)
    releaseAnchor()
    node.setAttribute('data-scroll-anchor', '')
    anchor = { node, top: node.getBoundingClientRect().top }
    const card = options.interactionSelector && node.closest<HTMLElement>(options.interactionSelector)
    fallback = card && card !== node ? { node: card, top: card.getBoundingClientRect().top } : undefined
    showJumpToLatest.value = true
  }

  // Capture the visible paragraph before changing fonts or zoom. Browser anchoring
  // can be disabled by virtualised lists and by the streaming follow behaviour.
  useEventListener(window, 'yss:before-reflow', () => {
    const el = getViewport()
    if (!el || !el.clientHeight || following.value || anchor) return
    const rect = el.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    for (const dy of [16, 40, 72]) {
      const node = document.elementFromPoint(x, rect.top + dy)?.closest<HTMLElement>('p, li, pre, tr, h2, h3, article')
      if (!node || !el.contains(node)) continue
      anchor = { node, top: node.getBoundingClientRect().top - rect.top, relative: true }
      node.setAttribute('data-scroll-anchor', '')
      break
    }
  })

  const pinInteraction = (event: Event) => {
    if (!options.interactionSelector || !(event.target instanceof Element)) return
    const card = event.target.closest<HTMLElement>(options.interactionSelector)
    if (!card) return
    const field = event.target.closest<HTMLElement>('input, textarea, select, button, [contenteditable], [role="combobox"]')
    pin(field ?? card)
  }
  useEventListener(viewport, 'focusin', pinInteraction)
  useEventListener(viewport, 'pointerdown', pinInteraction)

  const stepFollow = (now: number, previous?: number) => {
    rafId = undefined
    const el = getViewport()
    if (!el || !following.value) {
      expectedScrollTop = null
      return
    }
    const target = Math.max(0, el.scrollHeight - el.clientHeight)
    const remaining = target - el.scrollTop

    if (remaining <= 1.25 || remaining > INSTANT_SNAP_DISTANCE_PX || reducedMotion.value === 'reduce' || toValue(options.instantResize)) {
      writeProgrammaticScrollTop(el, target)
      return
    }

    const step = followStep(remaining, DAMPING_FACTOR, now, previous)
    writeProgrammaticScrollTop(el, el.scrollTop + step)
    rafId = requestAnimationFrame(next => stepFollow(next, now))
  }

  const requestSmoothFollow = (instant = false) => {
    const el = getViewport()
    if (!el || !following.value) return
    if (instant) {
      stopAnimation()
      writeProgrammaticScrollTop(el, el.scrollHeight - el.clientHeight)
      return
    }
    if (rafId !== undefined) return
    rafId = requestAnimationFrame(stepFollow)
  }

  const scrollToLatest = (opts: { instant?: boolean } = {}) => {
    releaseAnchor()
    following.value = true
    unseenUpdates.value = 0
    hideJumpPillNow()
    const el = getViewport()
    if (el) {
      options.onScrollSettled?.({ atBottom: true, scrollTop: Math.max(0, el.scrollHeight - el.clientHeight) })
    }
    requestSmoothFollow(opts.instant === true)
  }

  const detachToPosition = (scrollTop: number) => {
    releaseAnchor()
    stopAnimation()
    following.value = false
    unseenUpdates.value = 0
    const el = getViewport()
    if (!el) return
    writeProgrammaticScrollTop(el, scrollTop)
    if (distanceFromBottom(el) > jumpThreshold) {
      showJumpToLatest.value = true
    } else {
      hideJumpPillNow()
    }
  }

  const setFollowing = (enabled: boolean) => {
    releaseAnchor()
    following.value = enabled
    if (enabled) {
      unseenUpdates.value = 0
      hideJumpPillNow()
      requestSmoothFollow(false)
    } else {
      stopAnimation()
    }
  }

  // A contained reasoning panel consumes gestures even at its edges. A regular
  // inner scroller passes them up only when it runs out of space.
  function scrollsInside(target: EventTarget | null, up: boolean) {
    if (!(target instanceof Element)) return false
    if (target.closest('.reasoning-viewport')) return true
    const inner = target.closest<HTMLElement>('.process-group-timeline, textarea')
    return inner && inner.scrollHeight > inner.clientHeight && (up ? inner.scrollTop > 0 : distanceFromBottom(inner) > 1)
  }

  // Gesture listeners: detach immediately on explicit upward reader intent.
  useEventListener(viewport, 'wheel', (event: WheelEvent) => {
    const el = getViewport()
    if (!el || event.ctrlKey || event.deltaY === 0) return
    if (scrollsInside(event.target, event.deltaY < 0)) return
    releaseAnchor()
    if (event.deltaY < 0 && el.scrollTop > 0) {
      detach(el)
    }
  }, { passive: true })

  useEventListener(viewport, 'touchstart', (event: TouchEvent) => {
    touchStartY = event.touches[0]?.clientY ?? null
  }, { passive: true })

  useEventListener(viewport, 'touchmove', (event: TouchEvent) => {
    const el = getViewport()
    const currentY = event.touches[0]?.clientY
    if (!el || touchStartY === null || currentY === undefined || event.touches.length !== 1) return
    if (scrollsInside(event.target, currentY > touchStartY)) return
    if (Math.abs(currentY - touchStartY) > 4) releaseAnchor()
    // Finger moving downward scrolls content upward away from the tail.
    if (currentY - touchStartY > 4 && el.scrollTop > 0) {
      detach(el)
    }
  }, { passive: true })

  useEventListener(viewport, 'pointerdown', (event: PointerEvent) => {
    const el = getViewport()
    if (!el) return
    const rect = el.getBoundingClientRect()
    // Clicking the scrollbar track immediately hands scroll control to the user.
    if (event.clientX > rect.left + el.clientWidth * (rect.width / el.offsetWidth)) {
      releaseAnchor()
      detach(el)
    }
  }, { passive: true })

  useEventListener(viewport, 'keydown', (event: KeyboardEvent) => {
    const el = getViewport()
    if (!el || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable], [role="combobox"]')) return
    if (event.key === ' ' && event.target instanceof Element && event.target.closest('button, summary')) return
    const isAwayKey = AWAY_KEYS.has(event.key) || (event.key === ' ' && event.shiftKey)
    if (scrollsInside(event.target, isAwayKey)) return
    if (isAwayKey || ['ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) releaseAnchor()
    if (isAwayKey && el.scrollTop > 0) {
      detach(el)
    }
  })

  useEventListener(viewport, 'scroll', () => {
    const el = getViewport()
    if (!el) return
    const now = performance.now()
    const dist = distanceFromBottom(el)

    const isProgrammatic = expectedScrollTop !== null
      && now <= programmaticUntil
      && Math.abs(el.scrollTop - expectedScrollTop) <= 3

    if (isProgrammatic || anchor) {
      previousScrollTop = el.scrollTop
      previousScrollHeight = el.scrollHeight
      previousClientHeight = el.clientHeight
      previousDistance = dist
      return
    }

    const extentUnchanged = previousScrollHeight === el.scrollHeight && previousClientHeight === el.clientHeight

    if (following.value) {
      // Only genuine upward movement with unchanged extent detaches follow mode.
      if (extentUnchanged && el.scrollTop < previousScrollTop - 1 && dist > rearmThreshold) {
        detach(el)
      }
    } else {
      if (extentUnchanged && dist <= rearmThreshold && dist <= previousDistance) {
        following.value = true
        unseenUpdates.value = 0
        hideJumpPillNow()
        options.onScrollSettled?.({ atBottom: true, scrollTop: el.scrollTop })
      } else if (dist > jumpThreshold) {
        scheduleShowJumpPill()
        options.onScrollSettled?.({ atBottom: false, scrollTop: el.scrollTop })
      } else {
        hideJumpPillNow()
        options.onScrollSettled?.({ atBottom: false, scrollTop: el.scrollTop })
      }
    }

    previousScrollTop = el.scrollTop
    previousScrollHeight = el.scrollHeight
    previousClientHeight = el.clientHeight
    previousDistance = dist
  }, { passive: true })

  useResizeObserver(() => [toValue(content), getViewport()], entries => {
    const el = getViewport()
    if (!el) return
    if (anchor && !el.contains(anchor.node)) {
      anchor = fallback && el.contains(fallback.node) ? fallback : undefined
      anchor?.node.setAttribute('data-scroll-anchor', '')
      fallback = undefined
    }
    if (anchor) {
      if (entries.some(entry => entry.target === toValue(content)) && el.scrollHeight > previousScrollHeight && toValue(options.hasLiveUpdates)) {
        unseenUpdates.value += 1
      }
      previousScrollHeight = el.scrollHeight
      const box = el.getBoundingClientRect()
      if (!box.height || !el.offsetHeight) return
      const delta = anchor.node.getBoundingClientRect().top - anchor.top - (anchor.relative ? box.top : 0)
      if (Math.abs(delta) > 0.5) {
        writeProgrammaticScrollTop(el, el.scrollTop + delta * el.offsetHeight / box.height)
        options.onScrollSettled?.({ atBottom: false, scrollTop: el.scrollTop })
      }
      return
    }
    const resizing = toValue(options.instantResize) === true
    if (following.value) {
      // Historical cards replace estimates during layout. Pin the bottom
      // before paint, reserving the damped follow for live output.
      requestSmoothFollow(resizing || (options.hasLiveUpdates !== undefined && !toValue(options.hasLiveUpdates)))
    } else if (!resizing && entries.some(entry => entry.target === toValue(content))) {
      const dist = distanceFromBottom(el)
      if (dist > jumpThreshold) {
        if (options.hasLiveUpdates === undefined || Boolean(toValue(options.hasLiveUpdates))) {
          unseenUpdates.value += 1
        }
        scheduleShowJumpPill()
      }
    }
  })

  onScopeDispose(() => {
    releaseAnchor()
    stopAnimation()
    clearShowPillTimer()
  })

  return {
    following,
    showJumpToLatest,
    unseenUpdates,
    scrollToLatest,
    detachToPosition,
    setFollowing,
    pin,
    resetUnseen: () => { unseenUpdates.value = 0 },
  }
}
