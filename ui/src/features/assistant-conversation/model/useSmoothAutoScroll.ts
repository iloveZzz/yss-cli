import {
  nextTick,
  onScopeDispose,
  shallowRef,
  toValue,
  type MaybeRefOrGetter,
  type ShallowRef,
} from 'vue'
import { useEventListener, usePreferredReducedMotion, useResizeObserver } from '@vueuse/core'

export interface UseSmoothAutoScrollOptions {
  /** Distance (px) from bottom within which scrolling re-arms bottom follow (default 8). */
  rearmThresholdPx?: number
  /** Distance (px) from bottom beyond which the jump-to-latest pill appears (default 48). */
  jumpPillThresholdPx?: number
  /** Debounce (ms) before showing the jump pill so transient layout shifts never flash it (default 150). */
  showJumpDebounceMs?: number
  /** Only count detached height growth as unseen updates when a turn is actively streaming. */
  hasLiveUpdates?: MaybeRefOrGetter<boolean>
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
  preservePrependScroll: (mutate: () => void | Promise<void>) => Promise<void>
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

  const reducedMotion = usePreferredReducedMotion()
  const following = shallowRef(true)
  const showJumpToLatest = shallowRef(false)
  const unseenUpdates = shallowRef(0)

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

  const stepFollow = () => {
    rafId = undefined
    const el = getViewport()
    if (!el || !following.value) {
      expectedScrollTop = null
      return
    }
    const target = Math.max(0, el.scrollHeight - el.clientHeight)
    const remaining = target - el.scrollTop

    if (remaining <= 1.25 || remaining > INSTANT_SNAP_DISTANCE_PX || reducedMotion.value === 'reduce') {
      writeProgrammaticScrollTop(el, target)
      return
    }

    const step = Math.max(1.2, remaining * DAMPING_FACTOR)
    writeProgrammaticScrollTop(el, el.scrollTop + step)
    rafId = requestAnimationFrame(stepFollow)
  }

  const requestSmoothFollow = (instant = false) => {
    const el = getViewport()
    if (!el || !following.value) return
    if (instant || reducedMotion.value === 'reduce') {
      stopAnimation()
      writeProgrammaticScrollTop(el, el.scrollHeight - el.clientHeight)
      return
    }
    if (rafId !== undefined) return
    rafId = requestAnimationFrame(stepFollow)
  }

  const scrollToLatest = (opts: { instant?: boolean } = {}) => {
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
    following.value = enabled
    if (enabled) {
      unseenUpdates.value = 0
      hideJumpPillNow()
      requestSmoothFollow(false)
    } else {
      stopAnimation()
    }
  }

  const preservePrependScroll = async (mutate: () => void | Promise<void>) => {
    const el = getViewport()
    if (!el) {
      await mutate()
      return
    }
    stopAnimation()
    following.value = false
    const beforeHeight = el.scrollHeight
    const beforeTop = el.scrollTop
    await mutate()
    await nextTick()
    const delta = el.scrollHeight - beforeHeight
    writeProgrammaticScrollTop(el, beforeTop + Math.max(0, delta))
    if (distanceFromBottom(el) > jumpThreshold) {
      showJumpToLatest.value = true
    }
  }

  // Gesture listeners: detach immediately on explicit upward reader intent.
  useEventListener(viewport, 'wheel', (event: WheelEvent) => {
    const el = getViewport()
    if (!el || event.ctrlKey || event.deltaY === 0) return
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
    if (!el || touchStartY === null || currentY === undefined) return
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
    if (event.clientX > rect.left + el.clientWidth) {
      detach(el)
    }
  }, { passive: true })

  useEventListener(viewport, 'keydown', (event: KeyboardEvent) => {
    const el = getViewport()
    if (!el || event.altKey || event.ctrlKey || event.metaKey) return
    const isAwayKey = AWAY_KEYS.has(event.key) || (event.key === ' ' && event.shiftKey)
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

    if (isProgrammatic) {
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
      if (dist <= rearmThreshold && dist <= previousDistance) {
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

  useResizeObserver(content, () => {
    const el = getViewport()
    if (!el) return
    if (following.value) {
      requestSmoothFollow(false)
    } else {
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
    preservePrependScroll,
    resetUnseen: () => { unseenUpdates.value = 0 },
  }
}
