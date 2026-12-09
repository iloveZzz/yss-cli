<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { RotateCcw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { BotTraceStep } from '@/services/workbench-bots'
import { formatTraceTime } from './trace-model'

const props = defineProps<{
  steps: readonly BotTraceStep[]
  totalDuration: number
  scaleDuration: number
  windowStart: number
  windowEnd: number
  visibleCount: number
  totalCount: number
  playheadAt: number | null
}>()

const emit = defineEmits<{
  'update:window': [start: number, end: number]
  reset: []
}>()

const trackRef = useTemplateRef<HTMLElement>('trackRef')
const dragMode = ref<'none' | 'brush' | 'move' | 'left' | 'right'>('none')
let anchorMs = 0
let startSnapshot = 0
let endSnapshot = 0

const isZoomed = computed(() => {
  if (props.scaleDuration <= 0) return false
  return props.windowStart > 0.5 || props.windowEnd < props.scaleDuration - 0.5
})

const leftPct = computed(() => (props.scaleDuration > 0 ? Math.max(0, Math.min(100, (props.windowStart / props.scaleDuration) * 100)) : 0))
const rightPct = computed(() => (props.scaleDuration > 0 ? Math.max(leftPct.value, Math.min(100, (props.windowEnd / props.scaleDuration) * 100)) : 100))
const widthPct = computed(() => Math.max(0.6, rightPct.value - leftPct.value))
const deltaMs = computed(() => Math.max(0, props.windowEnd - props.windowStart))

const playheadPct = computed(() => {
  if (props.playheadAt === null || props.scaleDuration <= 0) return null
  return Math.max(0, Math.min(100, (props.playheadAt / props.scaleDuration) * 100))
})

// Memoized against full `props.steps` & `props.scaleDuration` — NEVER recomputed on playback ticks!
const anomalyTicks = computed(() => {
  if (props.scaleDuration <= 0) return []
  return props.steps
    .filter(step => step.outcome === 'failed' || step.outcome === 'denied')
    .map(step => ({
      id: step.id,
      kind: step.outcome as 'failed' | 'denied',
      at: step.end ?? step.start,
      pct: Math.max(0, Math.min(100, ((step.end ?? step.start) / props.scaleDuration) * 100)),
    }))
})

// Bucket into up to 6 clean lanes so 50-500 steps remain crisp and GPU-light.
const miniBars = computed(() => {
  if (props.scaleDuration <= 0 || props.steps.length === 0) return []
  const lanes = Math.min(6, Math.max(1, props.steps.length))
  return props.steps.map((step, idx) => {
    const startPct = Math.max(0, Math.min(99.3, (step.start / props.scaleDuration) * 100))
    const endMs = step.end ?? props.totalDuration
    const endPct = Math.max(startPct + 0.6, Math.min(100, (endMs / props.scaleDuration) * 100))
    const lane = idx % lanes
    const topPct = lanes === 1 ? 42 : 12 + (lane / Math.max(1, lanes - 1)) * 72
    return {
      id: step.id,
      kind: step.kind,
      outcome: step.outcome,
      start: step.start,
      left: `${startPct}%`,
      width: `${Math.max(0.7, endPct - startPct)}%`,
      top: `${topPct}%`,
    }
  })
})

function pointerToMs(clientX: number): number {
  const el = trackRef.value
  if (!el || props.scaleDuration <= 0) return 0
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0) return 0
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
  return ratio * props.scaleDuration
}

function minSpanMs(): number {
  return Math.max(50, props.scaleDuration * 0.015)
}

function startDrag(mode: 'brush' | 'move' | 'left' | 'right', event: PointerEvent) {
  if (props.scaleDuration <= 0) return
  event.preventDefault()
  event.stopPropagation()
  dragMode.value = mode
  anchorMs = pointerToMs(event.clientX)
  startSnapshot = props.windowStart
  endSnapshot = props.windowEnd
  const onMove = (moveEvent: PointerEvent) => {
    const cur = pointerToMs(moveEvent.clientX)
    const minSpan = minSpanMs()
    if (dragMode.value === 'brush') {
      const a = Math.min(anchorMs, cur)
      const b = Math.max(anchorMs, cur)
      if (b - a >= minSpan) {
        emit('update:window', a, b)
      }
    } else if (dragMode.value === 'move') {
      const span = endSnapshot - startSnapshot
      let nextStart = startSnapshot + (cur - anchorMs)
      nextStart = Math.max(0, Math.min(props.scaleDuration - span, nextStart))
      emit('update:window', nextStart, nextStart + span)
    } else if (dragMode.value === 'left') {
      const nextStart = Math.max(0, Math.min(endSnapshot - minSpan, cur))
      emit('update:window', nextStart, endSnapshot)
    } else if (dragMode.value === 'right') {
      const nextEnd = Math.min(props.scaleDuration, Math.max(startSnapshot + minSpan, cur))
      emit('update:window', startSnapshot, nextEnd)
    }
  }
  const onUp = () => {
    dragMode.value = 'none'
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
}
</script>

<template>
  <div class="bt-minimap" :data-dragging="dragMode !== 'none' || undefined">
    <div class="bt-minimap-meta">
      <span class="bt-minimap-range tabular-nums">
        <template v-if="isZoomed">
          视窗 {{ formatTraceTime(windowStart) }} – {{ formatTraceTime(windowEnd) }} · Δt {{ formatTraceTime(deltaMs) }} · 显示 {{ visibleCount }}/{{ totalCount }} 步
        </template>
        <template v-else>
          全览 0.0 秒 – {{ formatTraceTime(totalDuration) }} · 拖选局部放大
        </template>
      </span>
      <Button v-if="isZoomed" type="button" size="sm" variant="ghost" class="bt-mini-reset" @click="emit('reset')">
        <RotateCcw :size="11" aria-hidden="true" />重置缩放
      </Button>
    </div>

    <div
      ref="trackRef"
      class="bt-minimap-track"
      role="region"
      aria-label="全局时间缩略条，拖动框选局部时间窗，双击重置缩放"
      @pointerdown="startDrag('brush', $event)"
      @dblclick="emit('reset')"
    >
      <div class="bt-minimap-bars" aria-hidden="true">
        <span
          v-for="bar in miniBars"
          :key="bar.id"
          class="bt-minimap-bar"
          :data-kind="bar.kind"
          :data-outcome="bar.outcome ?? undefined"
          :data-future="(playheadAt !== null && bar.start > playheadAt) || undefined"
          :style="{ left: bar.left, width: bar.width, top: bar.top }"
        />
      </div>

      <div class="bt-minimap-ticks" aria-hidden="true">
        <span
          v-for="tick in anomalyTicks"
          :key="tick.id"
          class="bt-minimap-tick"
          :data-kind="tick.kind"
          :data-future="(playheadAt !== null && tick.at > playheadAt) || undefined"
          :style="{ left: `${tick.pct}%` }"
        />
      </div>

      <div class="bt-minimap-shade" :style="{ left: '0%', width: `${leftPct}%` }" aria-hidden="true" />
      <div class="bt-minimap-shade" :style="{ left: `${rightPct}%`, width: `${100 - rightPct}%` }" aria-hidden="true" />

      <div
        class="bt-minimap-window"
        :style="{ left: `${leftPct}%`, width: `${widthPct}%` }"
        @pointerdown="startDrag('move', $event)"
      >
        <span
          class="bt-minimap-handle bt-minimap-handle-left"
          role="slider"
          tabindex="0"
          aria-label="缩放视窗起点"
          :aria-valuetext="formatTraceTime(windowStart)"
          @pointerdown="startDrag('left', $event)"
        />
        <span
          class="bt-minimap-handle bt-minimap-handle-right"
          role="slider"
          tabindex="0"
          aria-label="缩放视窗终点"
          :aria-valuetext="formatTraceTime(windowEnd)"
          @pointerdown="startDrag('right', $event)"
        />
      </div>

      <span
        v-if="playheadPct !== null"
        class="bt-minimap-playhead"
        :style="{ left: `${playheadPct}%` }"
        aria-hidden="true"
      />
    </div>
  </div>
</template>
