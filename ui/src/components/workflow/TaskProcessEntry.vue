<script setup lang="ts">
import { ChevronRight, History } from '@lucide/vue'

defineProps<{ attempts: number; entries: number; number: number }>()
</script>

<template>
  <button type="button" class="task-process-entry" aria-haspopup="dialog" data-return-id="execution"
    :aria-label="'查看执行过程 · 任务 #' + number">
    <History aria-hidden="true" />执行过程
    <small v-if="attempts || entries">{{ [attempts && attempts + ' 次尝试', entries && entries + ' 条记录'].filter(Boolean).join(' · ') }}</small>
    <ChevronRight aria-hidden="true" />
  </button>
</template>

<style scoped>
button.task-process-entry {
  width:100%; display:flex; align-items:center; gap:8px; padding:6px 3px; min-height:40px;
  background:transparent; color:var(--foreground); border-radius:0;
  border-bottom:1px solid var(--border); font-size:14px; font-weight:550; text-align:start;
}
.task-process-entry small { margin-inline-start:auto; font-weight:400; font-size:12px; font-variant-numeric:tabular-nums; color:var(--muted-foreground); }
.task-process-entry svg { flex:none; width:15px; height:15px; color:var(--muted-foreground); }
.task-process-entry svg:last-child { margin-inline-start:0; }
.task-process-entry svg:first-child + svg { margin-inline-start:auto; }
button.task-process-entry:is(:hover,:focus-visible), .task-process-entry:is(:hover,:focus-visible) svg { color:var(--primary); }
@media (width < 820px), (pointer:coarse) { button.task-process-entry { min-height:44px; } }
</style>
