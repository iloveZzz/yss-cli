<script setup lang="ts">
import { computed } from 'vue'
import { Circle, CircleCheck, CircleDot, ListChecks } from '@lucide/vue'
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
  TraceIcon, TraceLine, TraceTitle } from '@/components/ui/trace'
import type { PiPlanStep } from '@/services/workbench-platform'

const props = defineProps<{ steps: PiPlanStep[]; terminal: boolean; waiting?: boolean }>()
const done = computed(() => props.steps.filter((step) => step.status === 'completed').length)
const current = computed(() => {
  if (props.terminal) return
  return props.steps.find((step) => step.status === 'inProgress') ?? props.steps.find((step) => step.status === 'pending')
})
</script>

<template>
  <Trace class="pi-live-plan" aria-label="本轮执行计划">
    <TraceCollapsible>
      <TraceCollapsibleTrigger class="pi-plan-trigger">
        <span class="pi-plan-heading" data-pi-plan-summary>
          <TraceLine>
            <TraceIcon><ListChecks :size="15" aria-hidden="true" /></TraceIcon>
            <TraceTitle>执行计划</TraceTitle>
            <span class="pi-plan-summary">{{ done }} / {{ steps.length }} 已完成</span>
          </TraceLine>
          <span v-if="steps.length > 1" class="pi-plan-meter" aria-hidden="true">
            <i v-for="(step,index) in steps" :key="index" :data-phase="step.status==='completed' ? 'done' :
              terminal ? 'unfinished' : step===current && waiting ? 'waiting' : step.status" />
          </span>
          <span v-if="current" class="pi-plan-current">
            <span class="pi-plan-current-label">{{ waiting ? '待答复' : current.status === 'inProgress' ? '正在处理' : '下一步' }}</span>
            <span>{{ current.title }}</span>
          </span>
        </span>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <ol class="pi-plan-steps">
          <li v-for="(step, index) in steps" :key="index" :aria-current="step===current ? 'step' : undefined"
            :class="{ done: step.status==='completed', waiting: step===current && waiting }">
            <TraceLine class="pi-plan-step" :status="step.status === 'inProgress' && !terminal && !waiting ? 'running' : undefined">
              <TraceIcon>
                <CircleCheck v-if="step.status === 'completed'" :size="14" aria-hidden="true" />
                <CircleDot v-else-if="step.status === 'inProgress' && !terminal" :size="14" aria-hidden="true" />
                <Circle v-else :size="14" aria-hidden="true" />
              </TraceIcon>
              <TraceTitle>{{ step.title }}</TraceTitle>
              <span class="pi-plan-summary">{{ step.status === 'completed' ? '已完成' : terminal ? '未完成' : waiting && step === current ? '待答复' : step.status === 'inProgress' ? '正在处理' : '待处理' }}</span>
            </TraceLine>
          </li>
        </ol>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  </Trace>
</template>

<style scoped>
.pi-live-plan { padding-block: 3px; }
.pi-plan-heading { display: grid; gap: 3px; min-width: 0; }
.pi-plan-current { display: flex; align-items: baseline; gap: 7px; margin-inline-start: 23px; font-size: 12px; color: var(--foreground); overflow-wrap: anywhere; }
.pi-plan-current-label, .pi-plan-summary { flex: none; color: var(--brand-color-text-secondary); font-size: 12px; }
.pi-plan-summary { font-variant-numeric: tabular-nums; }
.pi-plan-meter { display:flex;gap:2px;max-width:380px;margin:3px 0 5px 23px;overflow:hidden; }
.pi-plan-meter i { flex:1;position:relative;height:4px;border-radius:2px;background:var(--border); }
.pi-plan-meter i::before {
  content:'';position:absolute;inset:0;border-radius:inherit;transform:scaleX(0);transform-origin:left center;
  background:var(--workbench-action,var(--primary));
}
.pi-plan-meter i[data-phase=done]::before { transform:scaleX(1); }
.pi-plan-meter i[data-phase=inProgress] { background:color-mix(in srgb,var(--workbench-action) 45%, var(--border)); }
.pi-plan-meter i[data-phase=waiting] { background:var(--workbench-warning); }
.pi-plan-steps { display:grid;gap:3px; }
.pi-plan-steps li { position:relative; }
.pi-plan-steps li:not(:last-child)::before {
  content:''; position:absolute;inset:20px auto -4px 7px;border-left:1px solid var(--border);
}
.pi-plan-steps li.done::before { border-color:var(--workbench-action); }
.pi-plan-steps li.done :deep(svg),.pi-plan-steps [aria-current] :deep(svg) { color:var(--workbench-action); }
.pi-plan-steps .waiting .pi-plan-summary,.pi-plan-steps .waiting[aria-current] :deep(svg) { color:var(--workbench-warning); }
@media(prefers-reduced-motion:no-preference) {
  :root:not([data-reduced]) .pi-plan-meter i::before { transition:transform 340ms cubic-bezier(.22,.76,.2,1); }
  :root:not([data-reduced]) .pi-plan-steps li::before { transition:border-color 200ms 80ms; }
}
@media(forced-colors:active) {
  .pi-plan-meter i { background:GrayText; }
  .pi-plan-meter i[data-phase=done] { background:Highlight; }
}
.pi-plan-step { align-items: baseline; }
.pi-plan-step :deep([data-slot='trace-title']) { white-space: normal; overflow-wrap: anywhere; }
@media (pointer: coarse) {
  .pi-plan-trigger { min-height: 44px; }
}
</style>
