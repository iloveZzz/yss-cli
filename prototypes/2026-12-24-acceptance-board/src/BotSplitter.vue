<script setup lang="ts">
import { ref } from 'vue'
const props = defineProps<{ side: 'nav' | 'settings' | 'canvas' }>()
const width = defineModel<number>()
const dragging = ref(false)
const limits = { nav: [200, 420], settings: [280, 520], canvas: [380, 920] } as const
function resize(event: PointerEvent) {
  if (!dragging.value) return
  change(props.side === 'nav' ? event.clientX : window.innerWidth - event.clientX)
}
function change(value: number) {
  const [min, max] = limits[props.side]
  width.value = Math.round(Math.min(max, Math.max(min, value)))
}
function start(event: PointerEvent) {
  if (event.button !== 0) return
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  dragging.value = true
}
function nudge(event: KeyboardEvent, step: number) {
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
  change(props.side === 'nav' ? bounds.left + step : window.innerWidth - bounds.right - step)
}
</script>
<template>
  <div
    class="bot-splitter"
    role="separator"
    aria-orientation="vertical"
    tabindex="0"
    :data-state="dragging ? 'drag' : undefined"
    :aria-label="side === 'nav' ? '调整话题管理区宽度' : '调整右侧面板宽度'"
    title="拖动调整宽度，双击恢复默认"
    @pointerdown="start"
    @pointermove="resize"
    @lostpointercapture="dragging = false"
    @dblclick="width = undefined"
    @keydown.left.prevent="nudge($event, -12)"
    @keydown.right.prevent="nudge($event, 12)"
    @keydown.home.prevent="width = undefined"
  ></div>
</template>
