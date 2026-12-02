<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { useIntervalFn } from '@vueuse/core'

const props = defineProps<{ label: string; startedAt?: string; inline?: boolean }>()
const started = computed(() => Date.parse(props.startedAt ?? ''))
const now = shallowRef(Date.now())
const { pause, resume } = useIntervalFn(() => { now.value = Date.now() }, 1000, { immediate: false })
watch(started, (value) => {
  pause()
  if (Number.isFinite(value)) {
    now.value = Date.now()
    resume()
  }
}, { immediate: true })
const seconds = computed(() => Math.max(0, Math.floor((now.value - started.value) / 1000)))
const elapsed = computed(() => seconds.value < 60
  ? `${seconds.value} 秒`
  : `${Math.floor(seconds.value / 60)} 分 ${seconds.value % 60} 秒`)
</script>

<template>
  <span class="pi-execution-status" :class="{ 'pi-top-note': !inline }">
    <span class="pi-execution-label" :role="inline ? undefined : 'status'">
      <span v-if="label" class="pi-status-dot" :data-running="Number.isFinite(started)" aria-hidden="true" />
      <span :key="inline ? label : undefined" :class="{ 'pi-execution-change': inline }">{{ label }}</span>
    </span>
    <time v-if="Number.isFinite(started)" :datetime="'PT' + seconds + 'S'" aria-label="本轮已耗时">
      {{ elapsed }}
    </time>
  </span>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .pi-execution-change { animation: pi-execution-change var(--workbench-motion-fast) var(--workbench-motion-ease); }
  @keyframes pi-execution-change { from { opacity: .62; transform: translateY(2px); } }
}
</style>
