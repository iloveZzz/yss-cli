<script setup lang="ts">
import { ArrowRight } from '@lucide/vue'

defineProps<{ caller: string; callee: string; moving?: boolean }>()
</script>

<template>
  <span class="collaboration-pair" :aria-label="caller + ' 发起，' + callee + ' 接手'" role="img">
    <span :title="'发起 · ' + caller"><slot name="caller" /><strong>{{ caller }}</strong></span>
    <span class="handoff" :data-moving="moving || undefined"><ArrowRight aria-hidden="true" /></span>
    <span :title="'接手 · ' + callee"><slot name="callee" /><strong>{{ callee }}</strong></span>
  </span>
</template>

<style scoped>
.collaboration-pair, .collaboration-pair > span {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  gap: 6px;
}
.collaboration-pair {
  max-width: 100%;
  color: inherit;
  font-size: 12px;
  line-height: 1.6;
}
.collaboration-pair strong {
  font-weight: 550;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.collaboration-pair :deep(img) { flex: none }
.collaboration-pair .handoff {
  flex: none;
  position: relative;
  color: var(--workbench-action, var(--primary));
}
.handoff svg { width: 18px; height: 18px }
</style>

<style>
@media (prefers-reduced-motion: no-preference) {
  :root:not([data-reduced]) .collaboration-pair .handoff[data-moving]::after {
    position: absolute;
    left: 0;
    content: '';
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0;
    animation: collaboration-handoff 760ms ease-out 2;
  }
  @keyframes collaboration-handoff {
    18% { opacity: 1 }
    85%, 100% { transform: translateX(14px); opacity: 0 }
  }
}
</style>
