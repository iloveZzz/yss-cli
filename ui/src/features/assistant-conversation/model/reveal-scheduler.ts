// Global single-clock reveal scheduler inspired by Orca's frame-budgeted pacing:
// shares one requestAnimationFrame loop across all live streaming blocks in the
// window, yields when user input is pending, and backs off under slow renders.

export interface RevealFrameClock {
  now: () => number
  request: (step: () => void) => number
  cancel: (handle: number) => void
  reportStepCost: (ms: number) => void
  isSlowRender: () => boolean
}

interface NavigatorWithScheduling extends Navigator {
  scheduling?: {
    isInputPending?: () => boolean
  }
}

export function isUserInputPending(): boolean {
  if (typeof navigator === 'undefined') return false
  const scheduling = (navigator as NavigatorWithScheduling).scheduling
  if (!scheduling || typeof scheduling.isInputPending !== 'function') return false
  try {
    return scheduling.isInputPending() === true
  } catch {
    return false
  }
}

const FRAME_MS = 1000 / 60
const STEP_COST_SAMPLES = 3
const SLOW_RENDER_STEP_MS = 80
const HIDDEN_STEP_MS = 100
const PARK_THRESHOLD_MS = FRAME_MS * 2.5

interface ScheduledRow {
  stepCosts: number[]
  steppedAt: number
  waiting?: { id: number; step: () => void }
}

function medianCost(costs: readonly number[]): number {
  if (!costs.length) return 0
  const sorted = [...costs].sort((a, b) => a - b)
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0
}

export function createRevealScheduler(
  baseStepMs = 36,
  busyShare = 0.25,
  inputPending: () => boolean = isUserInputPending,
): () => RevealFrameClock {
  const waiting = new Set<ScheduledRow>()
  let nextId = 0
  let rafId: number | undefined
  let parkTimer: ReturnType<typeof setTimeout> | undefined
  let hiddenTimer: ReturnType<typeof setTimeout> | undefined

  const computeSpacing = (): number => {
    let totalCost = 0
    for (const row of waiting) {
      totalCost += medianCost(row.stepCosts)
    }
    return Math.max(baseStepMs, totalCost / Math.max(0.05, busyShare))
  }

  const pickNextRow = (): ScheduledRow | undefined => {
    let earliest: ScheduledRow | undefined
    for (const row of waiting) {
      if (!earliest || row.steppedAt < earliest.steppedAt) {
        earliest = row
      }
    }
    return earliest
  }

  const clearTimers = () => {
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId)
      rafId = undefined
    }
    if (parkTimer !== undefined) {
      clearTimeout(parkTimer)
      parkTimer = undefined
    }
    if (hiddenTimer !== undefined) {
      clearTimeout(hiddenTimer)
      hiddenTimer = undefined
    }
  }

  const fireRow = (row: ScheduledRow, at: number) => {
    const job = row.waiting
    if (!job) return
    row.waiting = undefined
    waiting.delete(row)
    row.steppedAt = Math.max(at, performance.now())
    job.step()
  }

  const scheduleNext = () => {
    clearTimers()
    const row = pickNextRow()
    if (!row) return

    const now = performance.now()
    const due = row.steppedAt + computeSpacing()
    const delay = due - now

    if (typeof document !== 'undefined' && document.hidden) {
      hiddenTimer = setTimeout(() => {
        hiddenTimer = undefined
        const next = pickNextRow()
        if (next) fireRow(next, performance.now())
        scheduleNext()
      }, Math.max(HIDDEN_STEP_MS, delay))
      return
    }

    if (delay > PARK_THRESHOLD_MS) {
      parkTimer = setTimeout(() => {
        parkTimer = undefined
        scheduleNext()
      }, Math.max(16, delay - FRAME_MS))
      return
    }

    rafId = requestAnimationFrame((frameTime) => {
      rafId = undefined
      const current = performance.now()
      if (inputPending()) {
        // Yield the current frame to typing / clicking / scrolling.
        scheduleNext()
        return
      }
      const next = pickNextRow()
      if (!next) return
      const nextDue = next.steppedAt + computeSpacing()
      if (current >= nextDue - FRAME_MS * 0.35) {
        fireRow(next, Math.max(frameTime, current))
      }
      scheduleNext()
    })
  }

  return () => {
    const row: ScheduledRow = {
      stepCosts: [],
      steppedAt: 0,
    }

    return {
      now: () => performance.now(),
      request(step: () => void): number {
        const id = ++nextId
        row.waiting = { id, step }
        waiting.add(row)
        if (rafId === undefined && parkTimer === undefined && hiddenTimer === undefined) {
          scheduleNext()
        }
        return id
      },
      cancel(handle: number) {
        if (row.waiting?.id !== handle) return
        row.waiting = undefined
        waiting.delete(row)
        if (!waiting.size) clearTimers()
      },
      reportStepCost(ms: number) {
        if (!Number.isFinite(ms) || ms < 0) return
        row.stepCosts.push(ms)
        if (row.stepCosts.length > STEP_COST_SAMPLES) {
          row.stepCosts.shift()
        }
      },
      isSlowRender() {
        return medianCost(row.stepCosts) >= SLOW_RENDER_STEP_MS
      },
    }
  }
}

/** Shared window-wide reveal scheduler for live messages and reasoning blocks. */
export const sharedRevealScheduler = createRevealScheduler(36, 0.25)
