<script setup lang="ts">
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { useElementVisibility } from '@vueuse/core'
import { useChannelMotion } from '../hooks/useChannelMotion'

const props = defineProps<{ identity: string; running?: boolean; pending?: boolean; arrival?: number }>()
const { enabled } = useChannelMotion()
const visible = useElementVisibility(useTemplateRef('orbit'))
const landing = shallowRef(false)
// Visibility can cancel a handoff, but only a new arrival can start one.
watch([() => props.arrival, visible, enabled, () => props.running], ([arrival, inView, allowed, active], [previous]) => {
  landing.value = arrival != null && arrival !== previous && inView && allowed && !!active
})
const delay = computed(() => -([...props.identity].reduce((n,c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0) % 2200))
</script>

<template>
  <span ref="orbit" class="orbit" :class="{ running, waiting: pending && !running, moving: enabled && visible,
    landing }" :style="{ '--phase': delay + 'ms', '--arrival': (arrival ?? 0) + 'ms' }">
    <span class="portrait"><slot /></span>
  </span>
</template>

<style scoped>
.orbit, .portrait { display: inline-grid; place-items: center; position: relative; flex: none; line-height: 1; }
.portrait { transform-origin: 50% 90%; }
.running::before, .running::after, .waiting::before { content: ''; position: absolute; inset: -3px; pointer-events: none; border-radius: 50%; }
.waiting::before { box-shadow: inset 0 0 0 1.5px #d89639; }
.running::before { box-shadow: inset 0 0 0 1.5px #4474ec30, 0 0 9px #5d91fd22; }
.running::after {
  background: conic-gradient(transparent 25%, #93c7ff69 45%, #5667df 74%, #2573ef 90%, #43ccb0 98%, transparent);
  mask: radial-gradient(closest-side,transparent calc(100% - 2.7px),#000 calc(100% - 2px),#000 calc(100% - .55px),transparent);
}
@media (prefers-reduced-motion: no-preference) {
  .running.moving::after { animation: rim 2.45s linear var(--phase) infinite; }
  .landing .portrait { animation: land .54s var(--arrival) cubic-bezier(.32,.03,.22,1) both; }
  .landing::before { animation: ripple .75s var(--arrival) ease-out backwards; }
}
@keyframes rim { to { transform: rotate(1turn); } }
@keyframes ripple { from { opacity: .85; transform: scale(.88); box-shadow: inset 0 0 0 1.5px #5b8ffbaa; } to { opacity: 0; transform: scale(1.75); } }
@keyframes land {
  0%,100% { transform: none; }
  16% { transform: translateY(1px) scale(1.04,.92); }
  46% { transform: translateY(-5px) rotate(-4deg) scale(.98,1.04); }
  71% { transform: translateY(1px) rotate(1deg) scale(1.05,.96); }
  87% { transform: translateY(-1px); }
}
</style>
