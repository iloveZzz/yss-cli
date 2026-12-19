<script setup lang="ts">
import { preferredMotion as reducedMotion } from '@/features/appearance'
import { computed, nextTick, onScopeDispose, shallowRef, useTemplateRef, watch } from 'vue'
import { useIntervalFn, useResizeObserver } from '@vueuse/core'
import { Brain, LoaderCircle } from '@lucide/vue'
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle
} from '@/components/ui/trace'
import type { JobActivity } from '@/services/workbench-platform'
import { followStep } from '../model/follow-step'
import { splitFadeTailTokens } from '../model/paced-text'
import { usePacedText } from '../model/usePacedText'

const props = defineProps<{ row: JobActivity; terminal: boolean; manualOnly?: boolean; singleInGroup?: boolean }>()
const emit = defineEmits<{ manualToggle: [open: boolean] }>()

const streaming = computed(() => !props.terminal && props.row.status === 'inProgress')
const open = shallowRef(props.manualOnly ? props.singleInGroup === true : streaming.value)
const manual = shallowRef(props.manualOnly)
const startedAt = shallowRef(props.row.createdAt ? new Date(props.row.createdAt).valueOf() : Date.now())
const now = shallowRef(Date.now())

const viewportRef = useTemplateRef<HTMLElement>('viewportRef')
const bodyRef = useTemplateRef<HTMLElement>('bodyRef')
const fadeTop = shallowRef(false)
const fadeBottom = shallowRef(false)

let atLiveEdge = true
let scrollRaf: number | undefined
let expectedScrollTop: number | null = null

const paced = usePacedText(
  () => props.row.text,
  streaming,
  {
    container: viewportRef,
    enabled: () => !props.manualOnly || open.value,
    revealDelayMs: 220,
  },
)

const liveActive = computed(() => streaming.value || paced.revealing.value)
const displayText = computed(() => paced.text.value.trim())
const splitDisplay = computed(() => {
  const value = displayText.value
  if (!liveActive.value || paced.selectionHeld.value || !value) {
    return { stable: value, tokens: [] }
  }
  const tailLen = Math.max(0, paced.text.value.length - paced.fadeFrom.value)
  return splitFadeTailTokens(value, tailLen)
})

const ticker = useIntervalFn(() => {
  now.value = Date.now()
}, 500, { immediate: false })

function stopAutoScroll() {
  if (scrollRaf !== undefined) {
    cancelAnimationFrame(scrollRaf)
    scrollRaf = undefined
  }
  expectedScrollTop = null
}

function updateScrollMasks() {
  const el = viewportRef.value
  if (!el) {
    fadeTop.value = false
    fadeBottom.value = false
    return
  }
  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
  fadeTop.value = maxScroll > 4 && el.scrollTop > 4
  fadeBottom.value = maxScroll > 4 && maxScroll - el.scrollTop > 4
}

function stepFollowBottom(now: number, previous?: number) {
  scrollRaf = undefined
  const el = viewportRef.value
  if (!el || !liveActive.value || !open.value || !atLiveEdge) {
    expectedScrollTop = null
    return
  }
  const target = Math.max(0, el.scrollHeight - el.clientHeight)
  const remaining = target - el.scrollTop
  if (remaining <= 1.25 || reducedMotion.value === 'reduce') {
    expectedScrollTop = target
    el.scrollTop = target
    updateScrollMasks()
    return
  }
  const nextTop = el.scrollTop + followStep(remaining, 0.34, now, previous)
  expectedScrollTop = nextTop
  el.scrollTop = nextTop
  updateScrollMasks()
  scrollRaf = requestAnimationFrame(next => stepFollowBottom(next, now))
}

function requestFollowBottom() {
  if (!liveActive.value || !open.value || !atLiveEdge) return
  if (scrollRaf !== undefined) return
  scrollRaf = requestAnimationFrame(stepFollowBottom)
}

function onViewportWheel(event: WheelEvent) {
  const el = viewportRef.value
  if (event.deltaY < 0 && !event.ctrlKey && el && el.scrollHeight > el.clientHeight) {
    atLiveEdge = false
    stopAutoScroll()
  }
}

function onViewportScroll() {
  const el = viewportRef.value
  if (!el) return
  updateScrollMasks()
  if (expectedScrollTop !== null && Math.abs(el.scrollTop - expectedScrollTop) <= 2) {
    return
  }
  expectedScrollTop = null
  const distanceFromEnd = Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop)
  atLiveEdge = distanceFromEnd <= 10
  if (!atLiveEdge) stopAutoScroll()
}

useResizeObserver(bodyRef, () => {
  updateScrollMasks()
  if (liveActive.value && open.value && atLiveEdge) {
    requestFollowBottom()
  }
})

watch(liveActive, (active, previous) => {
  if (active) {
    if (!Number.isFinite(startedAt.value)) startedAt.value = Date.now()
    now.value = Date.now()
    ticker.resume()
    if (!manual.value) {
      open.value = true
      atLiveEdge = true
    }
    void nextTick(() => {
      updateScrollMasks()
      requestFollowBottom()
    })
  } else {
    ticker.pause()
    stopAutoScroll()
    if (previous && !manual.value) {
      open.value = false
    }
  }
}, { immediate: true })

watch(displayText, () => {
  if (!open.value) return
  void nextTick(() => {
    updateScrollMasks()
    if (liveActive.value && atLiveEdge) requestFollowBottom()
  })
})

onScopeDispose(() => {
  stopAutoScroll()
  ticker.pause()
})

const durationMs = computed(() => {
  if (typeof props.row.durationMs === 'number' && Number.isFinite(props.row.durationMs) && props.row.durationMs >= 0) {
    return props.row.durationMs
  }
  if (streaming.value && Number.isFinite(startedAt.value)) {
    return Math.max(0, now.value - startedAt.value)
  }
  return undefined
})

function formatDuration(ms?: number): string {
  if (ms === undefined) return ''
  if (ms < 1000) return '不到 1 秒'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  return remainder ? `${minutes} 分 ${remainder} 秒` : `${minutes} 分`
}

const title = computed(() => {
  const duration = formatDuration(durationMs.value)
  if (streaming.value) return duration ? `思考中 · ${duration}` : '思考中…'
  return duration ? `已思考 ${duration}` : '查看思考过程'
})

function toggle(next: boolean) {
  manual.value = true
  open.value = next
  emit('manualToggle', next)
  if (next) {
    void nextTick(() => {
      updateScrollMasks()
      if (liveActive.value) {
        atLiveEdge = true
        requestFollowBottom()
      }
    })
  } else {
    stopAutoScroll()
  }
}
</script>

<template>
  <Trace class="conversation-reasoning" :data-live="liveActive || undefined">
    <TraceCollapsible :open="open" @update:open="toggle">
      <TraceCollapsibleTrigger v-if="!singleInGroup" class="reasoning-trigger">
        <TraceLine :status="streaming ? 'running' : undefined" class="reasoning-line">
          <TraceIcon>
            <LoaderCircle v-if="streaming" class="size-3.5 animate-spin" aria-hidden="true" />
            <Brain v-else class="size-3.5" aria-hidden="true" />
          </TraceIcon>
          <TraceTitle class="tabular-nums">{{ title }}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent class="reasoning-content">
        <div
          ref="viewportRef"
          class="reasoning-viewport"
          :data-fixed="manualOnly || undefined"
          :class="liveActive ? 'reasoning-viewport-live' : 'reasoning-viewport-settled'"
          :data-fade-top="fadeTop || undefined"
          :data-fade-bottom="fadeBottom || undefined"
          @wheel.passive="onViewportWheel"
          @scroll.passive="onViewportScroll"
        >
          <div ref="bodyRef" class="reasoning-body">
            <template v-if="displayText">
              <template v-if="splitDisplay.tokens.length">
                {{ splitDisplay.stable }}<span
                  v-for="token in splitDisplay.tokens"
                  :key="token.key"
                  class="reasoning-fade-word"
                >{{ token.text }}</span>
              </template>
              <template v-else>{{ displayText }}</template>
              <span v-if="liveActive" class="reasoning-caret" aria-hidden="true" />
            </template>
            <span v-else class="reasoning-placeholder">正在整理思路…</span>
          </div>
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  </Trace>
</template>

<style scoped>
.conversation-reasoning {
  font-size: 12px;
}

.reasoning-trigger {
  padding-block: 1px;
}

.reasoning-line {
  font-size: 12px;
  gap: 5px;
}

.reasoning-content {
  padding-top: 3px;
  padding-bottom: 2px;
}

.reasoning-viewport {
  margin-left: 6px;
  border-left: 2px solid color-mix(in srgb, var(--border) 88%, var(--primary) 12%);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  transition: max-height 220ms cubic-bezier(0.22, 1, 0.36, 1), border-color 200ms ease;
}

.reasoning-viewport[data-fixed] {
  height: min(184px, 36vh);
  max-height: none;
  transition: none;
}

.reasoning-viewport-live {
  max-height: 184px;
  border-left-color: color-mix(in srgb, var(--primary) 42%, var(--border));
}

.reasoning-viewport-settled {
  max-height: 360px;
}

.reasoning-viewport[data-fade-top="true"]:not([data-fade-bottom="true"]) {
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 22px, #000 100%);
  mask-image: linear-gradient(to bottom, transparent 0, #000 22px, #000 100%);
}

.reasoning-viewport[data-fade-bottom="true"]:not([data-fade-top="true"]) {
  -webkit-mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 22px), transparent 100%);
  mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 22px), transparent 100%);
}

.reasoning-viewport[data-fade-top="true"][data-fade-bottom="true"] {
  -webkit-mask-image: linear-gradient(
    to bottom,
    transparent 0,
    #000 22px,
    #000 calc(100% - 22px),
    transparent 100%
  );
  mask-image: linear-gradient(
    to bottom,
    transparent 0,
    #000 22px,
    #000 calc(100% - 22px),
    transparent 100%
  );
}

.reasoning-body {
  padding: 6px 12px 8px;
  color: color-mix(in srgb, var(--foreground) 72%, var(--muted-foreground));
  font-size: 12.5px;
  line-height: 1.66;
  letter-spacing: 0.005em;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

.reasoning-placeholder {
  opacity: 0.72;
}

.reasoning-fade-word {
  display: inline;
  animation: reasoning-word-in 240ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.reasoning-caret {
  display: inline-block;
  width: 5px;
  height: 5px;
  margin-inline-start: 4px;
  vertical-align: 1px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--primary) 75%, var(--muted-foreground));
  animation: reasoning-pulse 1.1s ease-in-out infinite;
}

@keyframes reasoning-word-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes reasoning-pulse {
  0%, 100% {
    opacity: 0.3;
    transform: scale(0.85);
  }
  50% {
    opacity: 1;
    transform: scale(1.1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .reasoning-viewport {
    transition: none;
  }
  .reasoning-fade-word,
  .reasoning-caret {
    animation: none;
  }
}
</style>
