<script setup lang="ts">
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { useIntervalFn } from '@vueuse/core'
import { useWorkbenchMotion, vWorkbenchArrival } from '@/hooks/useWorkbenchMotion'
import type { JobExecutionFeedback } from '@/views/Jobs/schemas/job'

const props = defineProps<{
  label: string
  startedAt?: string
  inline?: boolean
  jobId?: string
  connection?: string
  secondary?: boolean
  stage?: JobExecutionFeedback['stage']
}>()
const region = useTemplateRef<HTMLElement>('region')
const motion = useWorkbenchMotion(() => region.value, undefined, {
  jobId: () => props.stage && props.label ? props.jobId : undefined,
  secondary: () => props.secondary
})
const { playing, delay } = motion
let lastEventId = 0
watch([() => props.jobId, () => props.stage?.key, () => props.stage?.eventId], ([id, key, eventId], [previousId, previousKey]) => {
  if (id !== previousId) {
    motion.stop()
    lastEventId = 0
  }
  if (!key) motion.stop()
  if (!key || !eventId || eventId <= lastEventId) return
  lastEventId = eventId
  if (props.stage?.receipt?.() && (id !== previousId || key !== previousKey))
    motion.play('execution')
}, { flush: 'post' })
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
  <span ref="region" class="pi-execution-status" :class="{ 'pi-top-note': !inline }">
    <span class="pi-execution-label" :role="inline ? undefined : 'status'">
      <span v-if="label" class="pi-status-dot" :data-running="!!stage"
        :data-workbench-run-motion="playing || undefined"
        :style="playing ? { '--workbench-run-delay': delay + 'ms' } : undefined" aria-hidden="true" />
      <span v-workbench-arrival:fade="inline ? label : undefined">
        <template v-if="connection">{{ connection }} · 最近已知：{{ label }}</template>
        <template v-else>{{ label }}</template>
      </span>
    </span>
    <time v-if="Number.isFinite(started)" :datetime="'PT' + seconds + 'S'" aria-label="本轮已耗时">
      {{ elapsed }}
    </time>
  </span>
</template>
