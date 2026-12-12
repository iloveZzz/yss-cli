<script setup lang="ts">
import { ref } from 'vue'
import { reducedMotion } from '@mobile/motion'
import { DialogTitle } from '@/components/ui/dialog'
import { ScanFace, OctagonAlert } from '@lucide/vue'
const props = defineProps<{ title: string }>()
const emit = defineEmits<{ dismiss: [] }>()
const pulling = ref(false)
let origin = 0
let threshold = 0
let initialOffset = 0
let surface: HTMLElement | null = null

function start(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0) return
  const heading = event.currentTarget as HTMLElement
  surface = heading.closest<HTMLElement>('.sheet')
  if (!surface) return
  heading.setPointerCapture(event.pointerId)
  pulling.value = true
  origin = event.clientY
  threshold = Math.min(88, surface.offsetHeight * 0.25)
  // 回位或入场中再次抓住时，接住面板当下的位置。
  const transform = getComputedStyle(surface).transform
  initialOffset = reducedMotion() || transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42
  surface.style.setProperty('--pull-y', initialOffset + 'px')
  surface.dataset.pulled = 'true'
  surface.dataset.dragging = 'true'
}
function move(event: PointerEvent) {
  if (!event.isPrimary || !surface) return
  const offset = Math.max(0, initialOffset + event.clientY - origin)
  // 短距离跟手，超过取消阈值后逐渐增加阻力。
  const distance = offset <= threshold ? offset : threshold + 72 * (1 - Math.exp((threshold - offset) / 90))
  if (!reducedMotion()) surface.style.setProperty('--pull-y', distance + 'px')
}
function release(event: PointerEvent) {
  if (!event.isPrimary || !surface) return
  const close = event.type === 'pointerup' && event.clientY - origin > threshold
  delete surface.dataset.dragging
  if (!close || props.title === '核对交付范围') surface.style.removeProperty('--pull-y')
  pulling.value = false
  surface = null
  if (close) emit('dismiss')
}
</script>
<template>
  <DialogTitle
    class="grip"
    :class="{ pulling }"
    @pointerdown="start"
    @pointermove="move"
    @pointerup="release"
    @pointercancel="release"
    @lostpointercapture="release"
  >
    <ScanFace v-if="title === '核验身份' || title === '核对交付范围'" />
    <OctagonAlert v-else-if="title === '解绑主机' || title === '放弃接管' || title === '中止改向'" />
    {{ title }}
  </DialogTitle>
</template>
