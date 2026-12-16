<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { useLiveExecutionMotion } from '@/hooks/useWorkbenchMotion'

const props = defineProps<{ thinking: boolean; step?: string }>()
const label = useTemplateRef<HTMLElement>('label')
const playing = useLiveExecutionMotion(
  () => label.value,
  () => props.thinking ? 'thinking' : 'running:' + (props.step ?? ''),
)
</script>

<template>
  <span ref="label" class="bot-run-label">
    {{ thinking ? '正在思考' : '运行中' }}
    <span class="bot-run-dots" aria-hidden="true" :data-playing="playing || undefined"><i /><i /><i /></span>
  </span>
  <span v-if="step" class="bot-run-step"> {{ step }}</span>
</template>

<style scoped>
.bot-run-label {
  display: inline-flex;
  align-items: baseline;
  white-space: nowrap;
}
.bot-run-step { margin-inline-start: 8px; }
.bot-run-dots {
  display: inline-flex;
  gap: 3px;
  margin-inline-start: 4px;
  align-self: center;
  visibility: hidden;
}
.bot-run-dots i {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: currentColor;
}
@media (prefers-reduced-motion: no-preference) {
  .bot-run-dots[data-playing] { visibility: visible; }
  .bot-run-dots[data-playing] i { animation: bot-run-fade 1.35s ease-in-out infinite; }
  .bot-run-dots i:nth-child(2) { animation-delay: 150ms; }
  .bot-run-dots i:nth-child(3) { animation-delay: 300ms; }
}
@keyframes bot-run-fade {
  0%, 70%, 100% { opacity: .36; }
  30% { opacity: 1; }
}
</style>
