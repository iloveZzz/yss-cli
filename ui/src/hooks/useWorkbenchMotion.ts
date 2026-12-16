import { computed, inject, nextTick, onScopeDispose, provide, shallowRef, watch, type Directive, type DirectiveBinding, type InjectionKey, type WatchSource } from 'vue'
import { useDocumentVisibility, useElementVisibility, useWindowFocus } from '@vueuse/core'
import { reduced } from '@/features/appearance'
import { useWorkbench } from '@/hooks/useWorkbench'

type MotionKind = 'execution' | 'waiting' | 'live'
const motionPriority: Record<MotionKind, number> = { waiting: 0, execution: 1, live: 2 }
type MotionTarget = () => Element | undefined | null
export type WorkbenchFeedbackReceipt = () => boolean

interface Playback {
  owner: symbol
  kind: MotionKind
  startedAt: number
  jobId?: string
}

interface ExecutionPosition {
  jobId: string
  target: Element
  secondary: boolean
}

interface WorkbenchMotion {
  active: Readonly<{ value: Playback | undefined }>
  allowed: Readonly<{ value: boolean }>
  play: (owner: symbol, kind: MotionKind, target: Element) => void
  setExecutionPosition: (owner: symbol, position?: ExecutionPosition) => void
  stop: (owner?: symbol) => void
  capture: () => WorkbenchFeedbackReceipt | undefined
  highlight: (targets: (Element | null | undefined)[]) => boolean
}

const motionKey: InjectionKey<WorkbenchMotion> = Symbol('workbench-motion')
const playbackDuration = 4400

export function isVisibleFeedbackTarget(element: Element) {
  if (!element.isConnected || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false
  const { visibility } = getComputedStyle(element)
  if (visibility === 'hidden' || visibility === 'collapse') return false

  const rect = element.getBoundingClientRect()
  let left = Math.max(rect.left, 0)
  let top = Math.max(rect.top, 0)
  let right = Math.min(rect.right, window.innerWidth)
  let bottom = Math.min(rect.bottom, window.innerHeight)

  for (let parent = element.parentElement; parent && left < right && top < bottom; parent = parent.parentElement) {
    // A scroll-locked document can be shorter than a fixed sheet over its viewport.
    if (parent === document.body || parent === document.documentElement) break
    const { overflowX, overflowY } = getComputedStyle(parent)
    if (overflowX === 'visible' && overflowY === 'visible') continue

    const bounds = parent.getBoundingClientRect()
    if (overflowX !== 'visible') {
      left = Math.max(left, bounds.left)
      right = Math.min(right, bounds.right)
    }
    if (overflowY !== 'visible') {
      top = Math.max(top, bounds.top)
      bottom = Math.min(bottom, bounds.bottom)
    }
  }
  return left < right && top < bottom
}

export function provideWorkbenchMotion(scope: WatchSource<string>, permitted: () => boolean) {
  const focus = useWindowFocus()
  const visibility = useDocumentVisibility()
  const allowed = computed(() => focus.value && visibility.value === 'visible' && permitted())
  const active = shallowRef<Playback>()
  const positions = new Map<symbol, ExecutionPosition>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let observer: IntersectionObserver | undefined
  let updatingPositions = false
  let attention: Element | undefined
  let attentionTimer: ReturnType<typeof setTimeout> | undefined
  let generation = 0

  function stop(owner?: symbol) {
    if (!active.value || (owner && active.value.owner !== owner)) return
    active.value = undefined
    clearTimeout(timer)
    observer?.disconnect()
    observer = undefined
  }

  function positionsFor(jobId: string) {
    return [...positions].filter(([, position]) => position.jobId === jobId)
  }

  function choosePosition(candidates: ReturnType<typeof positionsFor>) {
    let fallback: symbol | undefined
    for (const [owner, position] of candidates) {
      if (!isVisibleFeedbackTarget(position.target)) continue
      if (!position.secondary) return owner
      fallback ??= owner
    }
    return fallback
  }

  function observeExecution(jobId: string) {
    observer?.disconnect()
    observer = undefined
    const candidates = positionsFor(jobId)
    function relocate() {
      const current = active.value
      if (!current || current.jobId !== jobId) return
      const owner = choosePosition(candidates)
      if (!owner) stop()
      else if (owner !== current.owner) active.value = { ...current, owner }
    }
    relocate()
    if (!active.value || typeof IntersectionObserver === 'undefined') return
    const own = new IntersectionObserver(() => {
      if (observer === own) relocate()
    })
    observer = own
    for (const [, position] of candidates) own.observe(position.target)
  }

  function setExecutionPosition(owner: symbol, position?: ExecutionPosition) {
    const previous = positions.get(owner)
    if (position) positions.set(owner, position)
    else positions.delete(owner)
    const jobId = active.value?.jobId
    if (!jobId || updatingPositions || (jobId !== position?.jobId && jobId !== previous?.jobId)) return
    updatingPositions = true
    void nextTick(() => {
      updatingPositions = false
      if (active.value?.jobId === jobId) observeExecution(jobId)
    })
  }

  function play(owner: symbol, kind: MotionKind, target: Element) {
    if (!allowed.value) return
    if (active.value && motionPriority[active.value.kind] >= motionPriority[kind]) return
    const jobId = kind === 'execution' ? positions.get(owner)?.jobId : undefined
    const visibleOwner = jobId ? choosePosition(positionsFor(jobId)) : isVisibleFeedbackTarget(target) ? owner : undefined
    if (!visibleOwner) return
    stop()

    const startedAt = performance.now()
    const playback: Playback = { kind, owner: visibleOwner, startedAt, jobId }
    active.value = playback
    // The visible topic row releases its own slot when execution or visibility ends.
    if (kind === 'live') return
    timer = setTimeout(() => {
      if (active.value?.startedAt === startedAt) stop()
    }, playbackDuration)
    if (jobId) observeExecution(jobId)
    else if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(([entry]) => {
        if (!entry?.isIntersecting && active.value === playback) stop(owner)
      })
      observer.observe(target)
    }
  }

  function capture() {
    if (!allowed.value) return
    const current = generation
    return () => current === generation && allowed.value
  }

  function clearAttention() {
    clearTimeout(attentionTimer)
    attention?.removeAttribute('data-workbench-attention')
    attention = undefined
  }

  function highlight(targets: (Element | null | undefined)[]) {
    if (!allowed.value) return false
    const target = targets.find(element => element && isVisibleFeedbackTarget(element))
    if (!target) return false
    clearAttention()
    attention = target
    target.setAttribute('data-workbench-attention', '')
    attentionTimer = setTimeout(clearAttention, 620)
    return true
  }

  function clearView() {
    generation++
    stop()
    clearAttention()
  }

  watch([scope, allowed], clearView, { flush: 'sync' })
  onScopeDispose(clearView)
  const motion: WorkbenchMotion = { active, allowed, play, setExecutionPosition, stop, capture, highlight }
  provide(motionKey, motion)
  return motion
}

export function useWorkbenchMotion(target: MotionTarget, motion = inject(motionKey, null),
  position?: { jobId: () => string | undefined; secondary: () => boolean }) {
  const owner = Symbol('motion-owner')
  const playback = computed(() => motion?.active.value?.owner === owner ? motion.active.value : undefined)
  const playing = computed(() => !!playback.value)
  const delay = computed(() => playback.value ? Math.min(0, playback.value.startedAt - performance.now()) : 0)
  const stop = () => motion?.stop(owner)

  function play(kind: MotionKind) {
    const element = target()
    if (element) motion?.play(owner, kind, element)
  }

  if (position) {
    watch([target, position.jobId, position.secondary], ([element, jobId, secondary]) => {
      motion?.setExecutionPosition(owner, element && jobId ? { jobId, target: element, secondary } : undefined)
    }, { flush: 'post' })
    onScopeDispose(() => motion?.setExecutionPosition(owner))
  } else {
    watch(target, (current, previous) => {
      if (previous && current !== previous) stop()
    }, { flush: 'post' })
    onScopeDispose(stop)
  }
  return { playing, delay, play, stop }
}

export function useLiveExecutionMotion(target: () => HTMLElement | null, phase: () => string) {
  const provider = inject(motionKey, null)
  const motion = useWorkbenchMotion(target, provider)
  const visible = useElementVisibility(target)
  // Turning motion back on must not replay a phase already displayed statically.
  const quiet = shallowRef(reduced.value)
  watch([phase, reduced], ([current, reduce], [previous]) => {
    if (reduce || current !== previous) quiet.value = reduce
  }, { flush: 'sync' })
  watch([visible, quiet, () => provider?.allowed.value, () => provider?.active.value], () => {
    if (!visible.value || quiet.value || !provider?.allowed.value) motion.stop()
    else if (!motion.playing.value) motion.play('live')
  }, { flush: 'post', immediate: true })
  return motion.playing
}

export function useWorkbenchWaitMotion(visible: WatchSource<boolean>, target: MotionTarget, provider = inject(motionKey, null)) {
  const motion = useWorkbenchMotion(target, provider)
  watch([visible, target], ([ready, element], [wasReady, previousElement]) => {
    if (!ready) motion.stop()
    if (ready && element && (!wasReady || !previousElement)) motion.play('waiting')
  }, { flush: 'post' })
  return motion.playing
}

export function useWorkbenchFeedback() {
  const motion = inject(motionKey, null)
  const { liveChangeConnection } = useWorkbench()
  const capture = () => motion?.capture()

  function captureLive() {
    const connection = liveChangeConnection.value
    const valid = capture()
    if (!connection || !valid) return
    return () => liveChangeConnection.value === connection && !connection.aborted && valid()
  }

  function highlight(receipt: WorkbenchFeedbackReceipt | undefined, ...targets: (Element | null | undefined)[]) {
    return !!receipt?.() && !!motion?.highlight(targets)
  }

  const reveal = (...targets: (Element | null | undefined)[]) => highlight(capture(), ...targets)
  return { capture, captureLive, highlight, reveal }
}

type Arrival = string | number | boolean | undefined
const arrivals = new WeakMap<Element, Animation>()

function animateArrival(element: Element, { value, oldValue, arg }: DirectiveBinding<Arrival>) {
  if (value === oldValue) return
  arrivals.get(element)?.cancel()
  if (!value || document.hidden || !element.animate) return
  if (reduced.value) return
  const frames = arg === 'fade' ? [{ opacity: 0 }, { opacity: 1 }] : [
    { opacity: .76, translate: '0 5px' }, { opacity: 1, translate: '0 0' }
  ]
  const animation = element.animate(frames, { duration: 220, easing: 'cubic-bezier(.16, 1, .3, 1)' })
  arrivals.set(element, animation)
  const cancel = () => animation.cancel()
  const stop = watch(reduced, cancel, { flush: 'sync' })
  document.addEventListener('visibilitychange', cancel, { once: true })
  const dispose = () => {
    stop()
    document.removeEventListener('visibilitychange', cancel)
    if (arrivals.get(element) === animation) arrivals.delete(element)
  }
  void animation.finished.then(dispose, dispose)
}

export const vWorkbenchArrival: Directive<Element, Arrival> = {
  mounted: animateArrival,
  updated: animateArrival,
  beforeUnmount: (element) => arrivals.get(element)?.cancel()
}
