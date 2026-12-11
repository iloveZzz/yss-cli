import {
  computed,
  onScopeDispose,
  shallowRef,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'
import { useEventListener, usePreferredReducedMotion } from '@vueuse/core'
import {
  advancePacedText,
  arrivePacedText,
  computeFadeFromOffset,
  createPacedTextState,
  DEFAULT_REVEAL_DELAY_MS,
  WORD_FADE_WINDOW_MS,
  type PacedTextState,
} from './paced-text'
import { sharedRevealScheduler } from './reveal-scheduler'

export interface UsePacedTextOptions {
  /** Optional container element used to preserve user text selection while fading. */
  container?: MaybeRefOrGetter<HTMLElement | null | undefined>
  /** Override base arrival pacing window in milliseconds (default 260ms). */
  revealDelayMs?: number
  /** Disable pacing entirely (e.g. static preview). */
  enabled?: MaybeRefOrGetter<boolean>
}

export interface UsePacedTextReturn {
  /** Paced text to feed into Markdown or plain text rendering. */
  text: ComputedRef<string>
  /** True while buffered characters are still draining onto the screen. */
  revealing: ComputedRef<boolean>
  /** True while either streaming or draining/fading is still active. */
  active: ComputedRef<boolean>
  /** Character offset in `text` where the recent fade-in tail begins. */
  fadeFrom: ComputedRef<number>
  /** True when the user currently holds a non-collapsed text selection inside `container`. */
  selectionHeld: Readonly<Ref<boolean>>
}

function hasSelectionInside(container: HTMLElement | null | undefined): boolean {
  if (!container) return false
  const selection = container.ownerDocument?.getSelection()
  if (!selection || selection.isCollapsed) return false
  return (
    (selection.anchorNode !== null && container.contains(selection.anchorNode))
    || (selection.focusNode !== null && container.contains(selection.focusNode))
  )
}

export function usePacedText(
  source: MaybeRefOrGetter<string>,
  streaming: MaybeRefOrGetter<boolean>,
  options: UsePacedTextOptions = {},
): UsePacedTextReturn {
  const reducedMotion = usePreferredReducedMotion()
  const clock = sharedRevealScheduler()
  const revealDelayMs = options.revealDelayMs ?? DEFAULT_REVEAL_DELAY_MS

  const initialSource = toValue(source)
  let state: PacedTextState = createPacedTextState(initialSource)
  const samples: Array<{ at: number; length: number }> = [{ at: -Infinity, length: state.shown }]

  const displayedLength = shallowRef(state.shown)
  const displayedSource = shallowRef(state.source)
  const fadeFromRef = shallowRef(state.shown)
  const fadingActive = shallowRef(false)
  const selectionHeld = shallowRef(false)

  let pendingFrame: number | undefined
  let fadeClearTimer: ReturnType<typeof setTimeout> | undefined

  const isReducedMotion = () => reducedMotion.value === 'reduce'
  const isEnabled = () => toValue(options.enabled) !== false && !isReducedMotion()

  const cancelScheduled = () => {
    if (pendingFrame !== undefined) {
      clock.cancel(pendingFrame)
      pendingFrame = undefined
    }
  }

  const clearFadeTimer = () => {
    if (fadeClearTimer !== undefined) {
      clearTimeout(fadeClearTimer)
      fadeClearTimer = undefined
    }
  }

  const syncSelection = () => {
    selectionHeld.value = hasSelectionInside(toValue(options.container))
  }

  if (typeof document !== 'undefined') {
    useEventListener(document, 'selectionchange', syncSelection, { passive: true })
  }

  const recordSample = (now: number, length: number) => {
    const last = samples.at(-1)
    if (!last || last.length !== length) {
      samples.push({ at: now, length })
      // Prune stale samples older than twice the fade window, keeping one anchor before cutoff.
      const keepAfter = now - WORD_FADE_WINDOW_MS * 2
      while (samples.length > 2 && samples[1]!.at <= keepAfter) {
        samples.shift()
      }
    }
  }

  const scheduleFadeCleanup = () => {
    clearFadeTimer()
    if (!fadingActive.value) return
    fadeClearTimer = setTimeout(() => {
      fadeClearTimer = undefined
      fadeFromRef.value = displayedLength.value
      fadingActive.value = false
    }, WORD_FADE_WINDOW_MS + 40)
  }

  const commitState = (now: number) => {
    const prevLength = displayedLength.value
    displayedSource.value = state.source
    displayedLength.value = state.shown

    if (state.shown > prevLength && isEnabled()) {
      recordSample(now, state.shown)
      syncSelection()
      if (selectionHeld.value) {
        fadeFromRef.value = state.shown
        fadingActive.value = false
      } else {
        fadeFromRef.value = computeFadeFromOffset(samples, state.shown, now)
        fadingActive.value = fadeFromRef.value < state.shown
      }
    } else if (!isEnabled() || state.shown < prevLength) {
      samples.length = 0
      samples.push({ at: -Infinity, length: state.shown })
      fadeFromRef.value = state.shown
      fadingActive.value = false
    }
  }

  const tick = () => {
    pendingFrame = undefined
    const start = clock.now()
    const isStreaming = Boolean(toValue(streaming))
    const next = advancePacedText(state, start, {
      streaming: isStreaming,
      revealDelayMs: clock.isSlowRender() ? Math.min(revealDelayMs, 160) : revealDelayMs,
    })
    state = next
    commitState(start)

    const elapsed = clock.now() - start
    clock.reportStepCost(elapsed)

    if (state.shown < state.source.length) {
      pendingFrame = clock.request(tick)
    } else if (!isStreaming) {
      scheduleFadeCleanup()
    }
  }

  const requestNextTick = () => {
    if (pendingFrame !== undefined) return
    pendingFrame = clock.request(tick)
  }

  watch(
    [() => toValue(source), () => Boolean(toValue(streaming)), () => isEnabled()],
    ([nextSource, isStreaming, enabled]) => {
      const now = clock.now()
      if (!enabled) {
        cancelScheduled()
        clearFadeTimer()
        state = createPacedTextState(nextSource)
        commitState(now)
        return
      }

      const prevShown = state.shown
      state = arrivePacedText(state, nextSource, now, isStreaming)

      if (state.shown === state.source.length && state.arrivals.length === 0) {
        cancelScheduled()
        commitState(now)
        if (!isStreaming) scheduleFadeCleanup()
        return
      }

      // Immediately advance once if we were caught up so first token has minimal latency.
      if (prevShown === state.shown && state.arrivals.length === 1 && state.shown === state.arrivals[0]!.from) {
        requestNextTick()
      } else if (state.shown < state.source.length) {
        requestNextTick()
      }
    },
    { flush: 'sync' },
  )

  onScopeDispose(() => {
    cancelScheduled()
    clearFadeTimer()
  })

  const text = computed(() =>
    displayedLength.value >= displayedSource.value.length
      ? displayedSource.value
      : displayedSource.value.slice(0, displayedLength.value),
  )

  const revealing = computed(() => displayedLength.value < displayedSource.value.length)
  const active = computed(() => Boolean(toValue(streaming)) || revealing.value || fadingActive.value)
  const fadeFrom = computed(() => (selectionHeld.value || !isEnabled() ? text.value.length : fadeFromRef.value))

  return {
    text,
    revealing,
    active,
    fadeFrom,
    selectionHeld,
  }
}
