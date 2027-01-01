<script setup lang="ts">
import { boardReviewDisplay } from '@yss/protocol/contracts/board-review-display'
import { layoutWidth, reduced as prefersReducedMotion } from '@/features/appearance'
import { computed, nextTick, onBeforeUnmount, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useEventListener, useIntervalFn, useRafFn, useResizeObserver } from '@vueuse/core'
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  Brain,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cpu,
  Highlighter,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Search,
  ShieldAlert,
  SkipBack,
  SkipForward,
  Sparkles,
  Wrench,
  X,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { BotTrace, BotTraceStep } from '@/services/workbench-bots'
import { jobStatusLabels } from '@/services/workbench-platform'
import { lazyPanel } from '../lazyPanel'
import BotTraceMinimap from './trace/BotTraceMinimap.vue'
import BotTraceContextQuality from './trace/BotTraceContextQuality.vue'
import { contextPhase, displayReading, lastOnly, lastTraceReading, newestContext, occupancyOf } from '../schemas/bot-context'
import BotTraceDiagnosisPane from './trace/diagnosis/BotTraceDiagnosisPane.vue'
import {
  ACCESS_MODE_LABELS,
  aggregateRepeatedAnomalies,
  computeKeyTimestamps,
  computeNormalizedTokenBreakdown,
  computeWallClockBreakdown,
  formatCompactDuration,
  formatCount,
  formatSandboxModeLabel,
  formatStepState,
  formatTraceTime,
  formatUsd,
  isStepAnomaly,
  resolveContextUsageAt,
  resolveUsageAt,
  STEP_KIND_LABELS,
  TOOL_SOURCE_LABELS,
  type TraceRenderRow,
  type TraceStepFilter,
} from './trace/trace-model'

const props = defineProps<{
  trace?: BotTrace
  assistant: string
  conversationId: string
  jobId: string
  error: string
  canFillDraft?: boolean
  canSendFixTurn?: boolean
  sendingFix?: boolean
  fillDraftAction?: (text: string) => Promise<boolean> | boolean
  sendFixTurnAction?: (text: string) => Promise<boolean> | boolean
}>()

const open = defineModel<boolean>({ required: true })
const emit = defineEmits<{
  question: [id: string]
  retry: []
  closed: [event: Event]
  fillDraft: [text: string]
  sendFixTurn: [text: string]
}>()

const id = useId()
const BotTraceInspector = lazyPanel('追踪检查器', () => import('./trace/BotTraceInspector.vue'))
const headingRef = useTemplateRef<HTMLElement>('headingRef')
const listScrollRef = useTemplateRef<HTMLElement>('listScrollRef')
const stepsRef = useTemplateRef<HTMLElement>('stepsRef')
const bodySplitRef = useTemplateRef<HTMLElement>('bodySplitRef')

const isNarrow = computed(() => layoutWidth.value < 900)

// Layout & overlay state
const fullscreen = shallowRef(false)
const leftRatio = shallowRef(58)
const resizingSplit = shallowRef(false)
const drawerOpen = shallowRef(false)
const statsOpen = shallowRef(false)
const tokenPopoverOpen = shallowRef(false)

// Filter & search state
const search = shallowRef('')
const searchHighlightMode = shallowRef(false)
const searchMatchCursor = shallowRef(0)
const kindFilter = shallowRef<TraceStepFilter>('all')
const anomaliesOnly = shallowRef(false)
const repeatedExpanded = shallowRef(false)

// Selection & inspector state
const selectedStepId = shallowRef<string>('')
const inspectorTab = shallowRef<'step' | 'overview' | 'diagnosis'>('overview')
const pulseStepId = shallowRef('')
const transientMarkerAt = shallowRef<number | null>(null)
let pulseTimer: number | undefined
let markerTimer: number | undefined

// Minimap zoom window state (null = full view)
const zoomStart = shallowRef<number | null>(null)
const zoomEnd = shallowRef<number | null>(null)
const hoverMs = shallowRef<number | null>(null)

// Live & replay state
const speed = shallowRef('1')
const cursor = shallowRef<number | undefined>(undefined)
const syncInspectorOnReplay = shallowRef(true)
const autoFollow = shallowRef(true)
const hasUnseenLiveSteps = shallowRef(false)
const now = shallowRef(Date.now())

const duration = computed(() => {
  if (!props.trace) return 0
  if (props.trace.terminal) return Math.max(0, props.trace.duration)
  return Math.max(props.trace.duration, now.value - new Date(props.trace.job.createdAt).valueOf())
})

const at = computed(() => (cursor.value === undefined ? duration.value : Math.min(duration.value, cursor.value)))
const isFullView = computed(() => cursor.value === undefined)
const scaleDuration = computed(() => {
  if (!props.trace) return 0
  if (props.trace.terminal) return Math.max(1, duration.value)
  return Math.max(10_000, Math.ceil(duration.value / 10_000) * 10_000)
})

const windowStart = computed(() => (zoomStart.value === null ? 0 : Math.max(0, Math.min(scaleDuration.value, zoomStart.value))))
const windowEnd = computed(() => (zoomEnd.value === null ? scaleDuration.value : Math.max(windowStart.value + 1, Math.min(scaleDuration.value, zoomEnd.value))))
const isZoomed = computed(() => zoomStart.value !== null && zoomEnd.value !== null && (windowStart.value > 0.5 || windowEnd.value < scaleDuration.value - 0.5))

const canReplay = computed(() => Boolean(props.trace?.terminal && duration.value > 0 && props.trace.steps.length > 0))
const seekMax = computed(() => Math.max(1, Math.ceil(duration.value / 50)))
const playheadPct = computed(() => (duration.value > 0 ? Math.max(0, Math.min(100, (at.value / duration.value) * 100)) : 0))
const firstStepStart = computed(() => (props.trace?.steps.length ? props.trace.steps[0]!.start : null))

// 100ms live clock paired with 110ms linear CSS bar interpolation yields smooth 60fps visual motion with low Vue overhead
const liveClockInterval = computed(() => (prefersReducedMotion.value ? 250 : 100))
const liveClock = useIntervalFn(() => {
  now.value = Date.now()
}, liveClockInterval, { immediate: false })

let lastPlaybackMs = 0
const playbackRaf = useRafFn(() => {
  const reached = performance.now()
  const dt = reached - lastPlaybackMs
  if (dt < 16) return
  lastPlaybackMs = reached
  const nextAt = Math.min(duration.value, (cursor.value ?? 0) + dt * Number(speed.value))
  cursor.value = nextAt
  panMinimapForCursor(nextAt)
  if (nextAt >= duration.value) {
    playbackRaf.pause()
  }
}, { immediate: false })

const playbackFallback = useIntervalFn(() => {
  const reached = performance.now()
  const nextAt = Math.min(duration.value, (cursor.value ?? 0) + (reached - lastPlaybackMs) * Number(speed.value))
  lastPlaybackMs = reached
  cursor.value = nextAt
  panMinimapForCursor(nextAt)
  if (nextAt >= duration.value) {
    playbackFallback.pause()
  }
}, 80, { immediate: false })

const isPlaying = computed(() => playbackRaf.isActive.value || playbackFallback.isActive.value)

function pausePlayback() {
  playbackRaf.pause()
  playbackFallback.pause()
}

// Returning to the workbench must not skip the steps played while hidden.
useEventListener(window, 'blur', pausePlayback)
useEventListener(document, 'visibilitychange', () => {
  if (document.hidden) pausePlayback()
})

function resumePlayback() {
  if (document.hidden) return
  lastPlaybackMs = performance.now()
  if (prefersReducedMotion.value) {
    playbackRaf.pause()
    playbackFallback.resume()
  } else {
    playbackFallback.pause()
    playbackRaf.resume()
  }
}

watch([open, () => props.trace?.terminal], ([visible, terminal]) => {
  if (visible && !terminal) {
    now.value = Date.now()
    liveClock.resume()
  } else {
    liveClock.pause()
  }
  if (!visible) {
    pausePlayback()
    cursor.value = undefined
    search.value = ''
    searchHighlightMode.value = false
    searchMatchCursor.value = 0
    kindFilter.value = 'all'
    anomaliesOnly.value = false
    selectedStepId.value = ''
    inspectorTab.value = 'overview'
    zoomStart.value = null
    zoomEnd.value = null
    fullscreen.value = false
    drawerOpen.value = false
    statsOpen.value = false
    tokenPopoverOpen.value = false
    autoFollow.value = true
    hasUnseenLiveSteps.value = false
    hoverMs.value = null
    transientMarkerAt.value = null
  }
}, { immediate: true })

onBeforeUnmount(() => {
  liveClock.pause()
  pausePlayback()
  if (pulseTimer) window.clearTimeout(pulseTimer)
  if (markerTimer) window.clearTimeout(markerTimer)
})

// Rows as of cursor `at` (FR-07: start > at are strictly hidden during replay)
const rowsAtCursor = computed<TraceRenderRow[]>(() => {
  const steps = props.trace?.steps ?? []
  const currentAt = at.value
  const fullTerminal = cursor.value === undefined && Boolean(props.trace?.terminal)
  const list: TraceRenderRow[] = []
  for (const step of steps) {
    if (step.start > currentAt) continue
    const ended = step.end !== null && step.end <= currentAt
    const outcome = ended || fullTerminal ? step.outcome : null
    const end = ended ? step.end! : currentAt
    const activeAtCursor = !ended && step.start <= currentAt && (!fullTerminal || step.outcome === null)
    list.push({
      step,
      outcome,
      error: ended || fullTerminal ? step.error : null,
      errorDetail: ended || fullTerminal ? (step.errorDetail ?? null) : null,
      end,
      state: formatStepState(step, outcome),
      activeAtCursor,
    })
  }
  return list
})

// Usage & Context Usage as of cursor `at` (no future spoilers during replay — FR-07 / P2-2)
const usageAtCursor = computed(() => resolveUsageAt(props.trace?.usageTimeline, props.trace?.usage, at.value, isFullView.value))
const tokenBreakdown = computed(() => computeNormalizedTokenBreakdown(usageAtCursor.value))
const context = computed(() => {
  const trace = props.trace
  if (!trace || !isFullView.value || trace.viewerAccess?.restricted || trace.job.id !== props.jobId ||
      trace.job.bot.conversationId !== props.conversationId) return
  return newestContext(trace.job, trace.contextStatus)
})
const localReview = computed(() => {
  const trace = props.trace
  if (!trace || trace.viewerAccess?.restricted || !isFullView.value || trace.job.id !== props.jobId ||
      trace.job.bot.conversationId !== props.conversationId) return
  const review = boardReviewDisplay(trace.job)
  return review?.note ? review : undefined
})
const phase = computed(() => contextPhase(props.trace?.job, context.value))
const contextUsageAtCursor = computed(() => {
  if (!context.value) {
    const trace = props.trace
    const legacy = trace && isFullView.value ? lastTraceReading(trace) : undefined
    return legacy ?? resolveContextUsageAt(trace?.contextUsageTimeline, trace?.contextUsage, at.value, isFullView.value)
  }
  const sample = displayReading(context.value, phase.value)
  return sample && { ...sample, ratio: occupancyOf(sample)?.ratio ?? null }
})

const readOnlyCallsAtCursor = computed(() => {
  const calls = props.trace?.readOnlyToolCalls ?? []
  if (isFullView.value) return calls
  return calls.filter(call => typeof call.at !== 'number' || call.at <= at.value)
})
const guiEvidenceAtCursor = computed(() => {
  const items = props.trace?.guiEvidence ?? []
  if (isFullView.value) return items
  const limit = at.value
  return items
    .filter(item => typeof item.at !== 'number' || item.at <= limit)
    .map((item) => {
      if (!item.mediaRefs?.length) return item
      const filteredRefs = item.mediaRefs.filter(
        ref => typeof ref.at !== 'number' || ref.at <= limit,
      )
      return filteredRefs.length === item.mediaRefs.length ? item : { ...item, mediaRefs: filteredRefs }
    })
})

// Host capabilities & KPI metrics (FR-02 / Q6)
const hostLabel = computed(() => props.trace?.runtime?.hostLabel ?? '历史/未知宿主')
const showTokenKpi = computed(() => Boolean(props.trace?.runtime?.capabilities?.tokenUsage || tokenBreakdown.value))
const showCostKpi = computed(() => typeof usageAtCursor.value?.costUsd === 'number')
const hostUnsupportedNote = computed(() => {
  if (showTokenKpi.value && showCostKpi.value) return null
  if (!showTokenKpi.value) {
    const label = props.trace?.runtime?.hostLabel
    return label && label !== '历史/未知宿主' ? `${label} 宿主未提供 Token/费用` : '当前宿主未提供 Token/费用'
  }
  return null
})

const modelStepCount = computed(() => rowsAtCursor.value.filter(row => row.step.kind === 'model').length)
const reasoningStepCount = computed(() => rowsAtCursor.value.filter(row => row.step.kind === 'reasoning').length)
const toolStepCount = computed(() => rowsAtCursor.value.filter(row => row.step.kind === 'tool').length)
const waitStepCount = computed(() => rowsAtCursor.value.filter(row => row.step.kind === 'wait').length)
const realFailedCount = computed(() => rowsAtCursor.value.filter(row => row.outcome === 'failed').length)
const policyDeniedCount = computed(() => rowsAtCursor.value.filter(row => row.outcome === 'denied').length)
const anomalyCount = computed(() => realFailedCount.value + policyDeniedCount.value)
const readOnlyDeniedCount = computed(() => readOnlyCallsAtCursor.value.filter(call => call.denied).length)

const wallClockPreview = computed(() => computeWallClockBreakdown(rowsAtCursor.value, at.value))

const peakAtCursor = computed(() => {
  let peak: number | null = contextUsageAtCursor.value?.used ?? null
  for (const reading of props.trace?.contextUsageTimeline ?? []) {
    if (!isFullView.value && reading.reportedAt > at.value) continue
    if (reading.used != null) peak = Math.max(peak ?? 0, reading.used)
  }
  return peak
})
const contextRatioPct = computed(() => {
  const cu = contextUsageAtCursor.value
  if (!cu || cu.ratio === null || cu.ratio === undefined) return null
  return Math.round(cu.ratio * 10000) / 100
})
const contextWarningTone = computed<'normal' | 'warn' | 'danger'>(() => {
  const pct = contextUsageAtCursor.value?.ratio
  if (pct == null) return 'normal'
  if (pct >= 0.9) return 'danger'
  if (pct >= 0.75) return 'warn'
  return 'normal'
})

const totalInjectedCount = computed(() => {
  const inj = props.trace?.contextInjection
  if (!inj) return 0
  return (inj.residentMemoryCount ?? 0)
    + (inj.dynamicMemoryCount ?? 0)
    + (inj.residentFactCount ?? 0)
    + (inj.dynamicFactCount ?? 0)
    + (inj.repoFactCount ?? 0)
    + (inj.recentWorkCount ?? 0)
    + (inj.skillIndexCount ?? 0)
})

const accessModeLabel = computed(() => {
  const mode = props.trace?.runtime?.accessMode
  return mode ? (ACCESS_MODE_LABELS[mode] ?? mode) : null
})
const sandboxModeLabel = computed(() => formatSandboxModeLabel(props.trace?.runtime?.sandboxMode))

// Minimap intersection filter (FR-04 / RQ2)
const rowsInMinimap = computed(() => {
  if (!isZoomed.value) return rowsAtCursor.value
  const ws = windowStart.value
  const we = windowEnd.value
  return rowsAtCursor.value.filter(row => row.end >= ws && row.step.start <= we)
})

// Type + independent anomaly switch filter (FR-05 / RQ2)
const rowsAfterTypeFilter = computed(() => rowsInMinimap.value.filter((row) => {
  if (kindFilter.value !== 'all' && row.step.kind !== kindFilter.value) return false
  if (anomaliesOnly.value && !isStepAnomaly(row.outcome)) return false
  return true
}))

// Search matching
function matchesSearch(row: TraceRenderRow, query: string): boolean {
  if (!query) return true
  const haystack = [
    row.step.title,
    STEP_KIND_LABELS[row.step.kind],
    row.step.source ? TOOL_SOURCE_LABELS[row.step.source] ?? row.step.source : '',
    row.step.operation ?? '',
    row.step.target ?? '',
    row.step.errorCode ?? '',
    row.state,
    row.error ?? '',
  ].join(' ').toLocaleLowerCase()
  return haystack.includes(query)
}

const normalizedQuery = computed(() => search.value.trim().toLocaleLowerCase())

const searchMatchedIds = computed(() => {
  const q = normalizedQuery.value
  if (!q) return new Set<string>()
  const set = new Set<string>()
  for (const row of rowsAfterTypeFilter.value) {
    if (matchesSearch(row, q)) set.add(row.step.id)
  }
  return set
})

const displayedRows = computed(() => {
  const q = normalizedQuery.value
  if (!q || searchHighlightMode.value) return rowsAfterTypeFilter.value
  return rowsAfterTypeFilter.value.filter(row => searchMatchedIds.value.has(row.step.id))
})

const repeatedAnomalies = computed(() => aggregateRepeatedAnomalies(rowsAtCursor.value))
const anomalyRows = computed(() => rowsAtCursor.value.filter(row => isStepAnomaly(row.outcome)))

const selectedRow = computed(() => rowsAtCursor.value.find(row => row.step.id === selectedStepId.value) ?? null)
const selectedHiddenByFilter = computed(() => {
  if (!selectedStepId.value) return false
  return !displayedRows.value.some(row => row.step.id === selectedStepId.value)
})

const keyTimestamps = computed(() => computeKeyTimestamps(props.trace?.steps ?? [], duration.value))

const replayAnomalyTicks = computed(() => {
  if (duration.value <= 0) return []
  return (props.trace?.steps ?? [])
    .filter(step => step.outcome === 'failed' || step.outcome === 'denied')
    .map(step => ({
      id: step.id,
      kind: step.outcome as 'failed' | 'denied',
      at: step.end ?? step.start,
      pct: Math.max(0, Math.min(100, ((step.end ?? step.start) / duration.value) * 100)),
    }))
})

const rulerMarks = computed(() => {
  const ws = windowStart.value
  const span = Math.max(1, windowEnd.value - ws)
  return [0, 0.25, 0.5, 0.75, 1].map(frac => ({
    frac,
    label: formatTraceTime(ws + span * frac),
  }))
})

// Native smooth scrolling emits several scroll events far from the bottom.
// Ignore only forward progress made by our own request. User input wins.
let followingFrom: number | undefined
function interruptFollow() {
  const el = listScrollRef.value
  if (followingFrom === undefined || !el) return
  followingFrom = undefined
  el.scrollTo({ top: el.scrollTop, behavior: 'instant' })
}
function finishFollow() {
  const el = listScrollRef.value
  if (!el || followingFrom === undefined) return
  followingFrom = undefined
  // Rows with content-visibility may resolve a few pixels taller during travel.
  if (autoFollow.value && !props.trace?.terminal) el.scrollTo({ top: el.scrollHeight, behavior: 'instant' })
}
// An instant scroll can finish before the new rows replace their intrinsic
// height estimates. Reconcile the measured height without starting a tween.
useResizeObserver(stepsRef, () => {
  const el = listScrollRef.value
  if (el && prefersReducedMotion.value && autoFollow.value && !props.trace?.terminal) {
    el.scrollTo({ top: el.scrollHeight, behavior: 'instant' })
  }
})
watch(listScrollRef, () => { followingFrom = undefined })
watch(prefersReducedMotion, reduce => {
  if (reduce && followingFrom !== undefined && autoFollow.value) scrollToLiveBottom()
  if (isPlaying.value) pausePlayback()
})
watch(autoFollow, enabled => { if (!enabled) interruptFollow() })

// Auto-follow live steps (FR-07)
watch(() => rowsAtCursor.value.length, (nextLen, prevLen) => {
  if (!open.value || props.trace?.terminal || nextLen <= prevLen) return
  if (autoFollow.value) {
    void nextTick(() => {
      if (open.value && autoFollow.value && !props.trace?.terminal) scrollToLiveBottom()
    })
  } else {
    hasUnseenLiveSteps.value = true
  }
})

// Replay inspector sync (FR-07)
watch(at, () => {
  if (cursor.value === undefined || !syncInspectorOnReplay.value) return
  const active = [...rowsAtCursor.value].reverse().find(row => row.activeAtCursor)
    ?? rowsAtCursor.value[rowsAtCursor.value.length - 1]
  if (active && active.step.id !== selectedStepId.value) {
    selectedStepId.value = active.step.id
    inspectorTab.value = 'step'
  }
})

function handleListScroll() {
  if (props.trace?.terminal) return
  const el = listScrollRef.value
  if (!el) return
  const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
  if (followingFrom !== undefined) {
    if (distanceFromBottom > 1 && el.scrollTop >= followingFrom) {
      followingFrom = el.scrollTop
      return
    }
    followingFrom = undefined
  }
  if (distanceFromBottom > 36 && autoFollow.value) {
    autoFollow.value = false
  } else if (distanceFromBottom <= 16 && !autoFollow.value) {
    autoFollow.value = true
    hasUnseenLiveSteps.value = false
  }
}

function scrollToLiveBottom() {
  autoFollow.value = true
  hasUnseenLiveSteps.value = false
  const el = listScrollRef.value
  if (!el) return
  const top = el.scrollHeight - el.clientHeight
  followingFrom = !prefersReducedMotion.value && top - el.scrollTop > 1 ? el.scrollTop : undefined
  el.scrollTo({ top, behavior: prefersReducedMotion.value ? 'instant' : 'smooth' })
}

// Coordinate conversions relative to active Minimap window
function percentInWindow(ms: number): number {
  const ws = windowStart.value
  const span = Math.max(1, windowEnd.value - ws)
  return ((ms - ws) / span) * 100
}

function barStyle(step: BotTraceStep, end: number) {
  const rawStart = percentInWindow(step.start)
  const rawEnd = percentInWindow(end)
  const clampedStart = Math.max(0, Math.min(99.4, rawStart))
  const clampedEnd = Math.max(clampedStart, Math.min(100, rawEnd))
  return {
    insetInlineStart: `${clampedStart}%`,
    inlineSize: `${Math.max(0.4, clampedEnd - clampedStart)}%`,
  }
}

function shouldShowBarLabel(step: BotTraceStep, end: number): boolean {
  return percentInWindow(end) < 88 && step.end !== null
}

function updateZoomWindow(start: number, end: number) {
  zoomStart.value = start
  zoomEnd.value = end
}

function resetZoom() {
  zoomStart.value = null
  zoomEnd.value = null
}

function panMinimapForCursor(targetMs: number) {
  if (!isZoomed.value) return
  const ws = windowStart.value
  const we = windowEnd.value
  if (targetMs >= ws && targetMs <= we) return
  const span = we - ws
  const nextStart = Math.max(0, Math.min(scaleDuration.value - span, targetMs - span * 0.5))
  zoomStart.value = nextStart
  zoomEnd.value = nextStart + span
}

function toggleDiagnosisTab() {
  if (inspectorTab.value === 'diagnosis') {
    inspectorTab.value = selectedStepId.value ? 'step' : 'overview'
    return
  }
  inspectorTab.value = 'diagnosis'
  if (isNarrow.value) drawerOpen.value = true
}

function selectStep(stepId: string, opts?: { manual?: boolean; pulse?: boolean; ensureVisible?: boolean; preserveTab?: boolean }) {
  selectedStepId.value = stepId
  if (!opts?.preserveTab) {
    inspectorTab.value = 'step'
  }
  if (isNarrow.value && !opts?.preserveTab) drawerOpen.value = true
  if (opts?.manual && cursor.value !== undefined) {
    syncInspectorOnReplay.value = false
  }
  const targetRow = rowsAtCursor.value.find(row => row.step.id === stepId)
  if (targetRow && opts?.ensureVisible) {
    panMinimapForCursor(targetRow.step.start)
  }
  if (opts?.pulse) {
    pulseStepId.value = stepId
    if (pulseTimer) window.clearTimeout(pulseTimer)
    pulseTimer = window.setTimeout(() => {
      if (pulseStepId.value === stepId) pulseStepId.value = ''
    }, 650)
  }
  if (opts?.ensureVisible) {
    void nextTick(() => {
      const node = listScrollRef.value?.querySelector<HTMLElement>(`[data-step-id="${CSS.escape(stepId)}"]`)
      node?.scrollIntoView({
        block: 'center',
        behavior: prefersReducedMotion.value ? 'auto' : 'smooth',
      })
    })
  }
}

function openOverviewTab() {
  inspectorTab.value = 'overview'
  if (isNarrow.value) drawerOpen.value = true
}

function jumpToTimestamp(ms: number) {
  panMinimapForCursor(ms)
  transientMarkerAt.value = ms
  if (markerTimer) window.clearTimeout(markerTimer)
  markerTimer = window.setTimeout(() => {
    transientMarkerAt.value = null
  }, 2400)
}

function jumpToAnomaly(direction: 1 | -1, filterKind?: 'failed' | 'denied') {
  const pool = filterKind
    ? anomalyRows.value.filter(row => row.outcome === filterKind)
    : anomalyRows.value
  if (!pool.length) return
  const curIdx = pool.findIndex(row => row.step.id === selectedStepId.value)
  const nextIdx = curIdx < 0
    ? (direction > 0 ? 0 : pool.length - 1)
    : (curIdx + direction + pool.length) % pool.length
  const target = pool[nextIdx]!
  selectStep(target.step.id, { manual: true, pulse: true, ensureVisible: true })
}

function jumpSearchMatch(direction: 1 | -1) {
  const matched = rowsAfterTypeFilter.value.filter(row => searchMatchedIds.value.has(row.step.id))
  if (!matched.length) return
  searchMatchCursor.value = (searchMatchCursor.value + direction + matched.length) % matched.length
  const target = matched[searchMatchCursor.value]!
  selectStep(target.step.id, { manual: true, pulse: true, ensureVisible: true })
}

function focusRepeatedGroup(stepIds: readonly string[]) {
  if (!stepIds.length) return
  const curIdx = stepIds.indexOf(selectedStepId.value)
  const nextId = stepIds[(curIdx + 1) % stepIds.length]!
  selectStep(nextId, { manual: true, pulse: true, ensureVisible: true })
}

function filterByRepeatedGroup(reason: string, title: string) {
  anomaliesOnly.value = true
  search.value = reason || title
}

// Replay controls (FR-07)
function seek(value?: number) {
  pausePlayback()
  if (value === undefined) {
    cursor.value = undefined
    resetZoom()
    return
  }
  const clamped = Math.max(0, Math.min(duration.value, value))
  cursor.value = clamped
  panMinimapForCursor(clamped)
}

function togglePlay() {
  if (!canReplay.value) return
  if (isPlaying.value) {
    pausePlayback()
    return
  }
  if (cursor.value === undefined || cursor.value >= duration.value) {
    cursor.value = 0
    panMinimapForCursor(0)
  }
  resumePlayback()
}

function stepReplay(direction: -1 | 1) {
  if (!canReplay.value) return
  pausePlayback()
  const points = keyTimestamps.value
  const current = cursor.value ?? duration.value
  if (direction < 0) {
    const prev = [...points].reverse().find(pt => pt < current - 1)
    seek(prev ?? 0)
  } else {
    const next = points.find(pt => pt > current + 1)
    seek(next ?? duration.value)
  }
}

// Lane hover scrubbing line
function handleLanePointerMove(event: PointerEvent) {
  const el = event.currentTarget as HTMLElement | null
  if (!el) return
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0) return
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  hoverMs.value = windowStart.value + (windowEnd.value - windowStart.value) * ratio
}

function clearLaneHover() {
  hoverMs.value = null
}

// Split-pane drag resize
function startSplitResize(event: PointerEvent) {
  if (isNarrow.value) return
  event.preventDefault()
  resizingSplit.value = true
  const onMove = (moveEvent: PointerEvent) => {
    const container = bodySplitRef.value
    if (!container) return
    const rect = container.getBoundingClientRect()
    if (rect.width <= 0) return
    const pct = ((moveEvent.clientX - rect.left) / rect.width) * 100
    leftRatio.value = Math.max(36, Math.min(74, pct))
  }
  const onUp = () => {
    resizingSplit.value = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
}

// Keyboard shortcuts (FR-08 & P1-2)
function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function isNativeInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (isEditableElement(target)) return true
  return Boolean(target.closest('button, a, [role="button"], [role="switch"], [role="tab"], [role="slider"], [role="combobox"], [role="listbox"]'))
}

function focusSearchInput() {
  const input = document.getElementById(`${id}-find`)
  if (input instanceof HTMLInputElement) {
    input.focus()
    input.select()
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return
  const key = event.key
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key.toLowerCase() === 'f') {
    event.preventDefault()
    focusSearchInput()
    return
  }

  const editable = isEditableElement(event.target)
  if (!editable && !event.metaKey && !event.ctrlKey && !event.altKey && key === '/') {
    event.preventDefault()
    focusSearchInput()
    return
  }

  if (key === 'Enter' && normalizedQuery.value && searchMatchedIds.value.size > 0) {
    if (event.target instanceof HTMLInputElement && event.target.id === `${id}-find`) {
      event.preventDefault()
      jumpSearchMatch(event.shiftKey ? -1 : 1)
      return
    }
  }

  if (editable || event.altKey || event.ctrlKey || event.metaKey || (event.shiftKey && key.toLowerCase() !== 'e')
    || (event.target instanceof Element && event.target.closest('[role="tablist"]'))) return

  if (key === 'ArrowDown' || key === 'ArrowUp') {
    if (!displayedRows.value.length) return
    event.preventDefault()
    const idx = displayedRows.value.findIndex(row => row.step.id === selectedStepId.value)
    const nextIdx = key === 'ArrowDown'
      ? (idx < 0 ? 0 : Math.min(displayedRows.value.length - 1, idx + 1))
      : (idx < 0 ? displayedRows.value.length - 1 : Math.max(0, idx - 1))
    selectStep(displayedRows.value[nextIdx]!.step.id, { manual: true, ensureVisible: true })
    return
  }

  if ((key === 'ArrowLeft' || key === 'ArrowRight') && canReplay.value) {
    if (event.target instanceof HTMLElement && event.target.closest('[role="slider"]')) return
    event.preventDefault()
    stepReplay(key === 'ArrowRight' ? 1 : -1)
    return
  }

  if (key === ' ' && canReplay.value && !isNativeInteractiveControl(event.target)) {
    event.preventDefault()
    togglePlay()
    return
  }

  if (key.toLowerCase() === 'e' && !event.metaKey && !event.ctrlKey && !event.altKey && anomalyRows.value.length > 0) {
    event.preventDefault()
    jumpToAnomaly(event.shiftKey ? -1 : 1)
  }
}

// Strict 5-level Escape handling (FR-08 / P1-2)
function handleEscapeKeyDown(event: KeyboardEvent) {
  if (tokenPopoverOpen.value) {
    event.preventDefault()
    tokenPopoverOpen.value = false
    return
  }
  const active = document.activeElement
  if (active instanceof HTMLInputElement && active.id === `${id}-find` && search.value.trim()) {
    event.preventDefault()
    search.value = ''
    return
  }
  if (isNarrow.value && drawerOpen.value) {
    event.preventDefault()
    drawerOpen.value = false
    return
  }
  if (fullscreen.value) {
    event.preventDefault()
    fullscreen.value = false
    return
  }
  // Level 5: Allow Dialog to close and restore focus to trigger via @close-auto-focus.
}

function focusHeading(event: Event) {
  event.preventDefault()
  void nextTick(() => headingRef.value?.querySelector<HTMLElement>('h2')?.focus())
}

const typeChips = computed<Array<{ key: TraceStepFilter; label: string; count: number }>>(() => [
  { key: 'all', label: '全部', count: rowsAtCursor.value.length },
  { key: 'model', label: '模型', count: modelStepCount.value },
  { key: 'reasoning', label: '思考', count: reasoningStepCount.value },
  { key: 'tool', label: '工具', count: toolStepCount.value },
  { key: 'wait', label: '等待', count: waitStepCount.value },
])
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent
      class="bot-trace-dialog"
      :data-fullscreen="fullscreen || undefined"
      :show-close-button="false"
      @open-auto-focus="focusHeading"
      @close-auto-focus="emit('closed', $event)"
      @escape-key-down="handleEscapeKeyDown"
      @keydown="handleKeydown"
    >
      <!-- 1. COMPACT WORKSPACE HEADER -->
      <header ref="headingRef" class="bt-head">
        <DialogHeader class="bt-head-id">
          <div class="bt-head-title-row">
            <DialogTitle tabindex="-1" class="bt-title">
              <Activity :size="17" aria-hidden="true" />
              <span>执行追踪</span>
            </DialogTitle>
            <span v-if="localReview" class="bt-env-pill">本机规则核对</span>
            <span v-else-if="trace" class="bt-env-pill">{{ hostLabel }}<template v-if="trace.model"> · {{ trace.model.id }}</template></span>
            <span v-if="accessModeLabel" class="bt-env-pill bt-env-pill-subtle">{{ accessModeLabel }}</span>
            <span v-if="sandboxModeLabel" class="bt-env-pill bt-env-pill-subtle">{{ sandboxModeLabel }}</span>
            <span v-if="trace?.partial" class="bt-env-pill bt-env-pill-warn">部分记录</span>
          </div>
          <DialogDescription class="bt-subtitle">
            {{ assistant }} · {{ conversationId.slice(0, 8) }} · {{ jobId.slice(0, 8) }}
            <span v-if="trace"> · {{ jobStatusLabels[trace.job.status] ?? trace.job.status }}</span>
          </DialogDescription>
        </DialogHeader>

        <div v-if="trace?.steps.length" class="bt-search-wrap">
          <div class="bt-search-box">
            <Search class="bt-search-icon" :size="14" aria-hidden="true" />
            <Input
              :id="`${id}-find`"
              v-model="search"
              type="search"
              aria-label="搜索步骤或错误"
              class="bt-search-input"
              placeholder="搜索步骤、错误或路径 (/)"
            />
            <span v-if="normalizedQuery" class="bt-match-badge tabular-nums">
              {{ searchMatchedIds.size }}/{{ rowsAfterTypeFilter.length }}
            </span>
          </div>
          <button
            type="button"
            class="bt-mode-toggle"
            :aria-pressed="searchHighlightMode"
            :data-active="searchHighlightMode || undefined"
            title="切换搜索模式：过滤隐藏 或 高亮定位（保留前后文）"
            @click="searchHighlightMode = !searchHighlightMode"
          >
            <Highlighter :size="13" aria-hidden="true" />
            <span>{{ searchHighlightMode ? '高亮定位' : '过滤隐藏' }}</span>
          </button>
        </div>

        <div class="bt-head-actions">
          <Button
            v-if="trace"
            type="button"
            size="sm"
            :variant="inspectorTab === 'diagnosis' ? 'secondary' : 'outline'"
            :aria-pressed="inspectorTab === 'diagnosis'"
            aria-label="智能诊断" title="在右侧检查器打开智能诊断"
            @click="toggleDiagnosisTab"
          >
            <Sparkles :size="14" aria-hidden="true" />
            <span>智能诊断</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            :aria-label="fullscreen ? '还原窗口' : '最大化全屏'"
            :title="fullscreen ? '还原窗口 (Esc)' : '最大化全屏'"
            @click="fullscreen = !fullscreen"
          >
            <Minimize2 v-if="fullscreen" :size="14" aria-hidden="true" />
            <Maximize2 v-else :size="14" aria-hidden="true" />
            <span>{{ fullscreen ? '还原' : '全屏' }}</span>
          </Button>
          <DialogClose as-child>
            <Button type="button" size="sm" variant="ghost">
              <X :size="15" aria-hidden="true" />关闭
            </Button>
          </DialogClose>
        </div>
      </header>

      <!-- REFRESH ERROR BANNER (retains last snapshot per FR-01 / P1-2) -->
      <div v-if="error && trace" class="bt-refresh-error" role="status">
        <span>{{ error }}（当前仍展示上次成功读取的快照，尚未确认服务端最新状态）</span>
        <Button type="button" size="sm" variant="outline" @click="emit('retry')">重试刷新</Button>
      </div>

      <!-- INITIAL LOAD FAILURE STATE (FR-01 / P1-2) -->
      <div v-if="!trace && error" class="bt-empty-state" role="alert">
        <AlertTriangle :size="24" class="text-[#bf2626]" aria-hidden="true" />
        <p class="bt-empty-title">无法读取本轮执行追踪</p>
        <p class="bt-empty-desc">{{ error }}</p>
        <Button type="button" size="sm" variant="outline" @click="emit('retry')">重试读取</Button>
      </div>

      <!-- STABLE DUAL-PANE SKELETON PLACEHOLDER (FR-08) -->
      <div v-else-if="!trace" class="bt-skeleton-wrap" role="status" aria-label="正在读取本轮追踪">
        <div class="bt-skeleton-kpis">
          <span v-for="n in 5" :key="n" class="bt-skel-block h-12" />
        </div>
        <div class="bt-skeleton-body">
          <div class="bt-skel-col">
            <span v-for="n in 6" :key="n" class="bt-skel-block h-9" />
          </div>
          <div class="bt-skel-col">
            <span class="bt-skel-block h-28" />
            <span class="bt-skel-block h-36" />
          </div>
        </div>
      </div>

      <!-- EMPTY ROUND STATES (FR-02 / P1-5) -->
      <div
        v-else-if="!trace.steps.length && !context && !trace.contextInjection && !trace.hostCompacted && !trace.readOnlyToolCalls?.length"
        class="bt-empty-state"
        role="status"
      >
        <span v-if="!trace.terminal" class="workbench-run-dot text-[#3e6ae1]" data-workbench-run-motion aria-hidden="true" />
        <p class="bt-empty-title">{{ trace.terminal ? '暂无追踪记录' : '正在等待宿主记录调用' }}</p>
        <p class="bt-empty-desc">
          {{ trace.terminal ? '该历史轮次未保存步骤、上下文注入或只读检索记录。' : '任务已受理，宿主产生首个模型、思考或工具事件后将自动呈现。' }}
        </p>
      </div>

      <!-- MAIN TRACE WORKSPACE -->
      <template v-else>
        <!-- 2. ADAPTIVE KPI + SINGLE-LINE CONTEXT SUMMARY STRIP -->
        <button type="button" class="bt-stats-toggle" :aria-expanded="statsOpen" :aria-controls="`${id}-stats`"
          @click="statsOpen = !statsOpen; tokenPopoverOpen = false">
          {{ isFullView ? '本轮统计' : '回放统计' }}
          <small>{{ formatTraceTime(at) }} · {{ rowsAtCursor.length }} 步 · {{ anomalyCount }} 异常</small>
          <ChevronDown :size="15" aria-hidden="true" />
        </button>
        <section :id="`${id}-stats`" class="bt-summary-strip" :data-open="statsOpen" :aria-label="isFullView ? '本轮统计与上下文摘要' : '截至回放位置的统计与摘要'">
          <div class="bt-kpi-row tabular-nums">
            <!-- Total duration + deduplicated wall-clock micro bar -->
            <div class="bt-kpi-card">
              <div class="bt-kpi-label">{{ trace.partial ? '已记录时长' : '总耗时' }}</div>
              <div class="bt-kpi-value">{{ formatTraceTime(at) }}</div>
              <div class="bt-kpi-microbar" aria-hidden="true">
                <span
                  v-for="seg in wallClockPreview"
                  :key="seg.key"
                  class="bt-breakdown-seg"
                  :data-seg="seg.key"
                  :style="{ width: `${seg.percent}%` }"
                />
              </div>
            </div>

            <!-- Context window occupancy -->
            <div class="bt-kpi-card" :data-tone="contextWarningTone">
              <div class="bt-kpi-label">{{ isFullView && lastOnly(phase) ? '末次上下文占用' : '上下文窗口' }}</div>
              <div class="bt-kpi-value">
                <template v-if="contextUsageAtCursor && contextUsageAtCursor.used !== null">
                  {{ contextRatioPct !== null ? `${contextRatioPct}%` : formatCount(contextUsageAtCursor.used) }}
                </template>
                <template v-else>—</template>
              </div>
              <div class="bt-kpi-sub">
                <template v-if="contextUsageAtCursor && contextUsageAtCursor.used !== null">
                  {{ contextUsageAtCursor.size ? `${formatCount(contextUsageAtCursor.used)} / ${formatCount(contextUsageAtCursor.size)}` : `${formatCount(contextUsageAtCursor.used)} · 上限未知` }}
                </template>
                <template v-else>窗口占用未上报</template>
              </div>
              <div class="bt-kpi-sub">
                已报峰值 {{ peakAtCursor == null ? '未知' : formatCount(peakAtCursor) + ' tokens' }}
              </div>
            </div>

            <!-- Token breakdown (adaptive for Pi / capable hosts) -->
            <div v-if="showTokenKpi" class="bt-kpi-card bt-kpi-interactive">
              <button
                type="button"
                class="bt-kpi-btn"
                :aria-expanded="tokenPopoverOpen"
                @click="tokenPopoverOpen = !tokenPopoverOpen"
              >
                <span class="bt-kpi-label">Token 用量</span>
                <span class="bt-kpi-value">{{ tokenBreakdown ? formatCount(tokenBreakdown.total) : '0' }}</span>
                <span class="bt-kpi-sub">
                  <template v-if="tokenBreakdown?.hasCacheMetrics">
                    缓存命中 {{ tokenBreakdown.cacheHitRate }}%
                  </template>
                  <template v-else>点击查看输入/输出拆解</template>
                </span>
              </button>
              <Transition name="workbench-surface">
                <div v-if="tokenPopoverOpen && tokenBreakdown" class="bt-token-popover" role="dialog" aria-label="Token 用量拆解">
                  <div class="bt-token-pop-head">
                    <strong>Token 拆解（归一化口径）</strong>
                    <button type="button" class="bt-inline-link" @click="tokenPopoverOpen = false">关闭</button>
                  </div>
                  <dl class="bt-token-pop-grid tabular-nums">
                    <div><dt>归一化总输入</dt><dd>{{ formatCount(tokenBreakdown.totalInput) }}</dd></div>
                    <div><dt>非缓存输入</dt><dd>{{ formatCount(tokenBreakdown.nonCachedInput) }}</dd></div>
                    <div><dt>缓存读取</dt><dd>{{ formatCount(tokenBreakdown.cacheRead) }} ({{ tokenBreakdown.cacheHitRate }}%)</dd></div>
                    <div><dt>缓存写入</dt><dd>{{ formatCount(tokenBreakdown.cacheWrite) }}</dd></div>
                    <div><dt>模型输出</dt><dd>{{ formatCount(tokenBreakdown.output) }}</dd></div>
                    <div><dt>总计</dt><dd>{{ formatCount(tokenBreakdown.total) }}</dd></div>
                  </dl>
                </div>
              </Transition>
            </div>

            <!-- Cost (only when actually reported — FR-02) -->
            <div v-if="showCostKpi" class="bt-kpi-card">
              <div class="bt-kpi-label">费用</div>
              <div class="bt-kpi-value">{{ formatUsd(usageAtCursor!.costUsd!) }}</div>
              <div class="bt-kpi-sub">宿主上报累计</div>
            </div>

            <!-- Model & Tool counts -->
            <div class="bt-kpi-card">
              <div class="bt-kpi-label">{{ context && context.policyVersion !== 'legacy' ? '模型请求 / 工具请求' : '模型 / 工具步骤' }}</div>
              <div v-if="context && context.policyVersion !== 'legacy'" class="bt-kpi-value">
                {{ context.capabilities.batch === 'model' ? formatCount(context.stats.calls) : '—' }} / {{ formatCount(context.stats.tools) }}
              </div>
              <div v-else class="bt-kpi-value">{{ formatCount(modelStepCount) }} / {{ formatCount(toolStepCount) }}</div>
              <div class="bt-kpi-sub">思考 {{ formatCount(reasoningStepCount) }} · 等待 {{ formatCount(waitStepCount) }}</div>
            </div>

            <!-- Errors & Policy Denials (FR-02 & RQ1) -->
            <div class="bt-kpi-card" :data-tone="realFailedCount > 0 ? 'danger' : policyDeniedCount > 0 ? 'warn' : 'normal'">
              <div class="bt-kpi-label">失败步骤</div>
              <div class="bt-kpi-error-line">
                <button
                  type="button"
                  class="bt-kpi-num-btn"
                  :disabled="realFailedCount === 0"
                  @click="jumpToAnomaly(1, 'failed')"
                >
                  {{ formatCount(realFailedCount) }}
                </button>
                <button
                  v-if="policyDeniedCount > 0"
                  type="button"
                  class="bt-kpi-deny-pill"
                  @click="jumpToAnomaly(1, 'denied')"
                >
                  <ShieldAlert :size="11" aria-hidden="true" />拒访 {{ policyDeniedCount }}
                </button>
              </div>
              <div class="bt-kpi-sub">
                {{ realFailedCount > 0 ? '点击直达首个失败' : policyDeniedCount > 0 ? '策略拒访不计入执行错误' : '未记录失败步骤' }}
              </div>
            </div>

            <!-- Host capability graceful degradation chip (Q6) -->
            <div v-if="hostUnsupportedNote" class="bt-host-cap-note" :title="`${hostUnsupportedNote}；上下文窗口与耗时均按实际记录展示`">
              <span>{{ hostUnsupportedNote }}</span>
            </div>
          </div>

          <!-- Single-line Context Injection & Read-Only Retrieval Summary Capsules (FR-03) -->
          <div
            v-if="context || trace.contextInjection || trace.hostCompacted || readOnlyCallsAtCursor.length"
            class="bt-ctx-capsules"
          >
            <button v-if="context" type="button" class="bt-capsule" :data-tone="contextWarningTone" @click="openOverviewTab">
              上下文与请求统计
              <span v-if="context.lastMeasuredUsage?.call" class="bt-capsule-meta">· 末次用量来自第 {{ context.lastMeasuredUsage.call }} 次调用</span>
            </button>
            <button
              v-if="trace.contextInjection"
              type="button"
              class="bt-capsule"
              :data-tone="trace.contextInjection.coldRebuildReason ? 'warn' : 'normal'"
              @click="openOverviewTab"
            >
              <RouterLink v-if="isFullView && !trace.viewerAccess?.restricted" class="underline" :to="{ path: '/memory-context', query: { conversation: conversationId, at: jobId, tab: '上下文' } }">查看本轮上下文</RouterLink>
              <span v-if="trace.contextInjection.automaticContext">工作台自动整理 · 原话题接续</span>
              <span v-else>{{ trace.contextInjection.sessionResumed ? '原生续接' : '冷启动基线' }}</span>
              <strong v-if="trace.contextInjection.coldRebuildReason">· {{ trace.contextInjection.coldRebuildReason }}</strong>
              <span class="bt-capsule-meta tabular-nums">· 注入 {{ totalInjectedCount }} 项</span>
            </button>
            <button
              v-if="trace.contextInjection?.hasHandoffSummary"
              type="button"
              class="bt-capsule"
              @click="openOverviewTab"
            >
              含交接摘要
            </button>
            <button
              v-if="trace.hostCompacted"
              type="button"
              class="bt-capsule"
              @click="openOverviewTab"
            >
              宿主已整理上下文
            </button>
            <button
              v-if="readOnlyCallsAtCursor.length"
              type="button"
              class="bt-capsule"
              :data-tone="readOnlyDeniedCount > 0 ? 'warn' : 'normal'"
              @click="openOverviewTab"
            >
              <span>只读检索 {{ readOnlyCallsAtCursor.length }} 次</span>
              <strong v-if="readOnlyDeniedCount > 0">· 拒访 {{ readOnlyDeniedCount }}</strong>
            </button>
            <button
              v-if="inspectorTab !== 'overview' || isNarrow"
              type="button"
              class="bt-inline-link ml-auto"
              @click="openOverviewTab"
            >
              查看上下文与检索明细
            </button>
          </div>
        </section>

        <!-- 3. DUAL-PANE MAIN WORKSPACE -->
        <div
          ref="bodySplitRef"
          class="bt-workspace"
          :data-resizing="resizingSplit || undefined"
          :style="!isNarrow ? { gridTemplateColumns: `minmax(320px, ${leftRatio}%) 5px minmax(280px, 1fr)` } : undefined"
        >
          <!-- LEFT PANE: Minimap + Filter Bar + Waterfall -->
          <section class="bt-left-pane" aria-label="执行步骤与瀑布时间轴">
            <BotTraceMinimap
              v-if="trace.steps.length"
              :steps="trace.steps"
              :total-duration="duration"
              :scale-duration="scaleDuration"
              :window-start="windowStart"
              :window-end="windowEnd"
              :visible-count="rowsInMinimap.length"
              :total-count="rowsAtCursor.length"
              :playhead-at="cursor ?? null"
              @update:window="updateZoomWindow"
              @reset="resetZoom"
            />

            <!-- Sticky Filter Toolbar & Ruler -->
            <div v-if="trace.steps.length" class="bt-sticky-header">
              <div class="bt-filter-bar">
                <div class="bt-type-chips" role="radiogroup" aria-label="按步骤类型筛选">
                  <button
                    v-for="chip in typeChips"
                    :key="chip.key"
                    type="button"
                    role="radio"
                    class="bt-filter-chip"
                    :aria-checked="kindFilter === chip.key"
                    :data-active="kindFilter === chip.key || undefined"
                    @click="kindFilter = chip.key"
                  >
                    <span>{{ chip.label }}</span>
                    <span class="bt-chip-count tabular-nums">{{ chip.count }}</span>
                  </button>
                </div>

                <div class="bt-filter-right">
                  <button
                    type="button"
                    class="bt-anomaly-toggle"
                    :aria-pressed="anomaliesOnly"
                    :data-active="anomaliesOnly || undefined"
                    @click="anomaliesOnly = !anomaliesOnly"
                  >
                    <AlertTriangle :size="13" aria-hidden="true" />
                    <span>仅异常</span>
                    <span class="bt-chip-count tabular-nums">{{ anomalyCount }}</span>
                  </button>

                  <div v-if="anomalyCount > 0" class="bt-jump-group">
                    <button
                      type="button"
                      class="bt-icon-mini"
                      aria-label="上一个异常"
                      title="上一个异常 (Shift+E)"
                      @click="jumpToAnomaly(-1)"
                    >
                      <ChevronLeft :size="14" />
                    </button>
                    <button
                      type="button"
                      class="bt-icon-mini"
                      aria-label="下一个异常"
                      title="下一个异常 (E)"
                      @click="jumpToAnomaly(1)"
                    >
                      <ChevronRight :size="14" />
                    </button>
                  </div>
                </div>
              </div>

              <div v-if="searchHighlightMode && normalizedQuery && (kindFilter !== 'all' || anomaliesOnly)" class="bt-context-hint">
                当前高亮仅在筛选子集内生效，
                <button type="button" class="bt-inline-link" @click="kindFilter = 'all'; anomaliesOnly = false">切回「全部」</button>
                可看完整前后文。
              </div>

              <!-- Collapsible Repeated Anomalies Banner (FR-04 / RQ1) -->
              <div v-if="repeatedAnomalies.length" class="bt-repeated-bar">
                <button type="button" class="bt-repeated-toggle" @click="repeatedExpanded = !repeatedExpanded">
                  <ChevronDown v-if="repeatedExpanded" :size="13" aria-hidden="true" />
                  <ChevronRight v-else :size="13" aria-hidden="true" />
                  <span>重复异常归因（{{ repeatedAnomalies.length }} 组）</span>
                </button>
                <ul v-if="repeatedExpanded" class="bt-repeated-items">
                  <li v-for="group in repeatedAnomalies" :key="group.key" class="bt-repeated-item">
                    <button type="button" class="bt-repeated-focus" :data-kind="group.kind" @click="focusRepeatedGroup(group.stepIds)">
                      <span class="truncate">{{ group.kind === 'denied' ? '[策略拒访]' : '[执行失败]' }} {{ group.label }}</span>
                      <strong class="shrink-0 tabular-nums">{{ group.count }} 次</strong>
                    </button>
                    <button type="button" class="bt-inline-link shrink-0" @click="filterByRepeatedGroup(group.reason, group.title)">
                      仅看此类
                    </button>
                  </li>
                </ul>
              </div>

              <!-- Column Header & Dynamic 5-Tick Ruler -->
              <div class="bt-columns bt-ruler-row">
                <div class="bt-col-head-left">
                  <span>步骤（{{ displayedRows.length }}）</span>
                  <span class="tabular-nums">起点 / 耗时</span>
                </div>
                <div class="bt-ruler tabular-nums" aria-hidden="true">
                  <span v-for="mark in rulerMarks" :key="mark.frac">{{ mark.label }}</span>
                </div>
              </div>
            </div>

            <!-- Scrollable Waterfall Rows -->
            <div ref="listScrollRef" class="bt-list-scroll" @scroll.passive="handleListScroll" @scrollend="finishFollow"
              @wheel.passive="!$event.ctrlKey && $event.deltaY < 0 && interruptFollow()"
              @pointerdown.passive="interruptFollow" @keydown.up="interruptFollow"
              @keydown.page-up="interruptFollow" @keydown.home="interruptFollow">
              <ol v-if="displayedRows.length" ref="stepsRef" class="bt-steps" :data-replaying="isPlaying || undefined">
                <li
                  v-for="row in displayedRows"
                  :key="row.step.id"
                  :data-step-id="row.step.id"
                  class="bt-step-li"
                  :data-selected="selectedStepId === row.step.id || undefined"
                  :data-active-replay="row.activeAtCursor && cursor !== undefined || undefined"
                  :data-dimmed="(searchHighlightMode && normalizedQuery && !searchMatchedIds.has(row.step.id)) || undefined"
                  :data-matched="(searchHighlightMode && normalizedQuery && searchMatchedIds.has(row.step.id)) || undefined"
                  :data-pulse="pulseStepId === row.step.id || undefined"
                >
                  <button
                    type="button"
                    class="bt-columns bt-step-row"
                    :aria-current="selectedStepId === row.step.id ? 'true' : undefined"
                    @click="selectStep(row.step.id, { manual: true })"
                  >
                    <span class="bt-step-left">
                      <span class="bt-step-icon" :data-kind="row.step.kind" :data-outcome="row.outcome ?? 'running'" aria-hidden="true">
                        <ShieldAlert v-if="row.outcome === 'denied'" :size="13" />
                        <AlertTriangle v-else-if="row.outcome === 'failed'" :size="13" />
                        <Cpu v-else-if="row.step.kind === 'model'" :size="13" />
                        <Brain v-else-if="row.step.kind === 'reasoning'" :size="13" />
                        <Wrench v-else-if="row.step.kind === 'tool'" :size="13" />
                        <Clock v-else :size="13" />
                      </span>
                      <span class="bt-step-text">
                        <strong class="bt-step-name" :title="row.step.title">{{ row.step.title }}</strong>
                        <small class="bt-step-meta">
                          {{ STEP_KIND_LABELS[row.step.kind] }}
                          <template v-if="row.step.source"> · {{ TOOL_SOURCE_LABELS[row.step.source] ?? row.step.source }}</template>
                          · <span :data-state-tone="row.outcome ?? 'running'">{{ row.state }}</span>
                        </small>
                      </span>
                      <span class="bt-step-time tabular-nums">
                        <span class="bt-time-start">{{ formatTraceTime(row.step.start) }}</span>
                        <small class="bt-time-dur">{{ row.outcome === 'unknown' ? '耗时未知' : formatTraceTime(row.end - row.step.start) }}</small>
                      </span>
                    </span>

                    <span
                      class="bt-lane"
                      aria-hidden="true"
                      @pointermove="handleLanePointerMove"
                      @pointerleave="clearLaneHover"
                    >
                      <span
                        v-if="hoverMs !== null && percentInWindow(hoverMs) >= 0 && percentInWindow(hoverMs) <= 100"
                        class="bt-scrub-line"
                        :style="{ left: `${percentInWindow(hoverMs)}%` }"
                      />
                      <span
                        v-if="transientMarkerAt !== null && percentInWindow(transientMarkerAt) >= 0 && percentInWindow(transientMarkerAt) <= 100"
                        class="bt-transient-line"
                        :style="{ left: `${percentInWindow(transientMarkerAt)}%` }"
                      />
                      <span
                        v-if="cursor !== undefined && percentInWindow(at) >= 0 && percentInWindow(at) <= 100"
                        class="bt-playhead-line"
                        :style="{ left: `${percentInWindow(at)}%` }"
                      />
                      <span
                        class="bt-bar"
                        :data-kind="row.step.kind"
                        :data-outcome="row.outcome ?? 'running'"
                        :data-live="row.activeAtCursor || undefined"
                        :style="barStyle(row.step, row.end)"
                      >
                        <span v-if="shouldShowBarLabel(row.step, row.end)" class="bt-bar-dur tabular-nums">
                          {{ formatCompactDuration(row.end - row.step.start) }}
                        </span>
                      </span>
                    </span>
                  </button>
                </li>
              </ol>

              <div v-else-if="trace.steps.length" class="bt-list-empty" role="status">
                <template v-if="cursor !== undefined && rowsAtCursor.length === 0">
                  <p class="tabular-nums">当前回放时点（{{ formatTraceTime(at) }}）前尚未开始任何步骤。</p>
                  <div class="bt-list-empty-actions">
                    <Button
                      v-if="firstStepStart !== null"
                      type="button"
                      size="sm"
                      variant="outline"
                      @click="seek(firstStepStart)"
                    >
                      跳至首个步骤（{{ formatTraceTime(firstStepStart) }}）
                    </Button>
                    <Button type="button" size="sm" variant="ghost" @click="seek()">
                      查看全部
                    </Button>
                  </div>
                </template>
                <template v-else>
                  <p>当前筛选或缩放范围没有匹配的步骤。</p>
                  <div class="bt-list-empty-actions">
                    <Button
                      v-if="kindFilter !== 'all' || anomaliesOnly || normalizedQuery"
                      type="button"
                      size="sm"
                      variant="outline"
                      @click="kindFilter = 'all'; anomaliesOnly = false; search = ''"
                    >
                      清除筛选
                    </Button>
                    <Button v-if="isZoomed" type="button" size="sm" variant="outline" @click="resetZoom">
                      重置缩放
                    </Button>
                  </div>
                </template>
              </div>

              <div v-else class="bt-list-empty" role="status">
                <template v-if="localReview">
                  <strong>{{ localReview.title }}</strong>
                  <p>版本 {{ localReview.version }} · 本机规则核对用时 {{ formatCompactDuration(duration) }}</p>
                  <p>{{ localReview.note }}没有可回放的助手步骤。</p>
                </template>
                <p v-else>本轮暂无步骤时间线，可在统计与上下文中查看已保存的记录。</p>
              </div>
            </div>

            <!-- Hover Timestamp Pill -->
            <div v-if="hoverMs !== null" class="bt-hover-readout tabular-nums" aria-hidden="true">
              标线时刻 {{ formatTraceTime(hoverMs) }}
            </div>

            <!-- Floating Live Auto-Follow Pill -->
            <button
              v-if="!trace.terminal && !autoFollow && hasUnseenLiveSteps"
              type="button"
              class="bt-follow-pill"
              @click="scrollToLiveBottom"
            >
              <ArrowDown :size="13" aria-hidden="true" />有新步骤 · 回到底部
            </button>
          </section>

          <!-- RESIZABLE SPLITTER (desktop >= 900px) -->
          <div
            v-if="!isNarrow"
            class="bt-splitter"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整时间轴与检查器宽度"
            @pointerdown="startSplitResize"
          />

          <!-- RIGHT PANE / NARROW DRAWER INSPECTOR -->
          <div v-if="!isNarrow || drawerOpen" class="bt-inspector-slot" :data-drawer="isNarrow || undefined">
            <div v-if="isNarrow && drawerOpen" class="bt-drawer-backdrop" @click="drawerOpen = false" />
            <BotTraceInspector
              :trace="trace"
              :selected-row="selectedRow"
              :selected-hidden-by-filter="selectedHiddenByFilter"
              :active-tab="inspectorTab"
              :show-diagnosis-tab="true"
              :all-rows="rowsAtCursor"
              :total-duration="at"
              :wall-clock-segments="wallClockPreview"
              :token-breakdown="tokenBreakdown"
              :repeated-anomalies="repeatedAnomalies"
              :read-only-calls-at-cursor="readOnlyCallsAtCursor"
              :gui-evidence-at-cursor="guiEvidenceAtCursor"
              :is-full-view="isFullView"
              :is-drawer="isNarrow"
              @update:active-tab="inspectorTab = $event"
              @select-step="selectStep($event, { manual: true, pulse: true, ensureVisible: true })"
              @jump-timestamp="jumpToTimestamp"
              @jump-question="emit('question', $event)"
              @jump-anomaly="jumpToAnomaly(1, $event)"
              @jump-full-view="pausePlayback(); cursor = undefined"
              @close-drawer="drawerOpen = false"
              @leave-trace="open = false"
            >
              <template #context>
                <BotTraceContextQuality v-if="context" :status="context" :trace="trace" :rows="rowsAtCursor" :duration="at" />
              </template>
              <template #diagnosis>
                <BotTraceDiagnosisPane
                  :open="inspectorTab === 'diagnosis'"
                  :conversation-id="conversationId"
                  :job-id="jobId"
                  :live-step-count="trace.steps.length"
                  :focused-step-title="selectedRow?.step.title ?? ''"
                  :can-fill-draft="Boolean(canFillDraft)"
                  :can-send-fix-turn="Boolean(canSendFixTurn)"
                  :sending-fix="Boolean(sendingFix)"
                  :fill-draft-action="fillDraftAction"
                  :send-fix-turn-action="sendFixTurnAction"
                  @locate-step="stepId => selectStep(stepId, { manual: true, pulse: true, ensureVisible: true, preserveTab: true })"
                  @inspect-step="inspectorTab = 'step'"
                  @fill-draft="text => emit('fillDraft', text)"
                  @send-fix-turn="text => emit('sendFixTurn', text)"
                />
              </template>
            </BotTraceInspector>
          </div>
        </div>

        <!-- 4. FOOTER PLAYBACK & LIVE CONTROL BAR -->
        <footer class="bt-footer">
          <div v-if="canReplay" class="bt-replay-bar">
            <div class="bt-replay-controls">
              <Button type="button" variant="outline" size="sm" @click="togglePlay">
                <Pause v-if="isPlaying" :size="14" />
                <Play v-else :size="14" />
                {{ isPlaying ? '暂停' : '回放' }}
              </Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="回到起点" title="回到起点" @click="seek(0)">
                <RotateCcw :size="14" />
              </Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="上一步关键时刻" title="上一步 (←)" @click="stepReplay(-1)">
                <SkipBack :size="14" />
              </Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="下一步关键时刻" title="下一步 (→)" @click="stepReplay(1)">
                <SkipForward :size="14" />
              </Button>
              <Select v-model="speed">
                <SelectTrigger size="sm" aria-label="回放倍速" class="w-[68px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent side="top">
                  <SelectItem v-for="val in ['0.5', '1', '2', '5', '10']" :key="val" :value="val">{{ val }}×</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div class="bt-replay-slider-wrap">
              <div class="bt-scrubber">
                <div class="bt-scrubber-rail" aria-hidden="true">
                  <span class="bt-scrubber-fill" :style="{ width: `${playheadPct}%` }" />
                </div>
                <div class="bt-scrubber-ticks" aria-hidden="true">
                  <button
                    v-for="tick in replayAnomalyTicks"
                    :key="tick.id"
                    type="button"
                    tabindex="-1"
                    class="bt-scrubber-tick"
                    :data-kind="tick.kind"
                    :style="{ left: `${tick.pct}%` }"
                    :title="`${tick.kind === 'denied' ? '策略拒访' : '执行失败'} · ${formatTraceTime(tick.at)}`"
                    @click="seek(tick.at)"
                  />
                </div>
                <span class="bt-scrubber-thumb" :style="{ left: `${playheadPct}%` }" aria-hidden="true" />
                <label class="sr-only" :for="`${id}-time`">回放位置</label>
                <input
                  :id="`${id}-time`"
                  type="range"
                  class="bt-scrubber-input"
                  min="0"
                  :max="seekMax"
                  :value="at >= duration ? seekMax : Math.floor(at / 50)"
                  :aria-valuetext="formatTraceTime(at)"
                  @input="seek(($event.target as HTMLInputElement).valueAsNumber * 50)"
                />
              </div>
              <small class="bt-replay-time tabular-nums">{{ formatTraceTime(at) }} / {{ formatTraceTime(duration) }}</small>
            </div>

            <div class="bt-replay-right">
              <label class="bt-check-toggle">
                <input v-model="syncInspectorOnReplay" type="checkbox" />
                <span>联动详情</span>
              </label>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                :disabled="cursor === undefined && !isZoomed"
                @click="seek()"
              >
                查看全部
              </Button>
            </div>
          </div>

          <div v-else-if="!trace.terminal" class="bt-live-bar">
            <span class="bt-live-indicator">
              <span class="workbench-run-dot text-[#3e6ae1]" data-workbench-run-motion aria-hidden="true" />
              <span>实时追踪中 · 任务结束后可回放</span>
            </span>
            <label class="bt-check-toggle">
              <input v-model="autoFollow" type="checkbox" @change="autoFollow && scrollToLiveBottom()" />
              <span>自动跟随最新步骤</span>
            </label>
          </div>

          <ul class="bt-legend" aria-label="时间线图例">
            <li data-kind="model">模型</li>
            <li data-kind="reasoning">思考</li>
            <li data-kind="tool">工具</li>
            <li data-kind="wait">等待</li>
            <li data-outcome="denied">策略拒访</li>
            <li data-outcome="failed">执行失败</li>
          </ul>
        </footer>
      </template>
    </DialogContent>
  </Dialog>
</template>
