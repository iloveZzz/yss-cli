<script setup lang="ts">
import { ChevronRight } from '@lucide/vue'

defineProps<{ code: string; label: string }>()
</script>

<template>
  <button type="button" class="task-clause-link">
    <span class="grow">
      <span class="clause-heading"><small>{{ code }}</small><span>{{ label }}</span></span>
      <slot />
    </span>
    <ChevronRight aria-hidden="true" />
  </button>
</template>

<style scoped>
button.task-clause-link {
  display:flex; align-items:center; justify-content:space-between; width:100%; min-width:0; min-height:40px;
  gap:8px; padding:6px; border-radius:6px; text-align:start; font-size:13px; line-height:1.55;
  overflow-wrap:anywhere; cursor:pointer;
}
.task-clause-link .grow { min-width:0; }
.clause-heading { display:flex; flex-wrap:wrap; align-items:baseline; gap:1px 9px; font-weight:500; }
.clause-heading span { min-width:0; flex:1 1 8em; }
.task-clause-link .clause-heading small { margin:0; font-size:12px; color:var(--muted-foreground); font-weight:400; }
.task-clause-link > svg { flex:none; width:14px; height:14px; color:var(--muted-foreground); }
button.task-clause-link:is(:hover,:focus-visible) { color:var(--primary); background:var(--acb-tint,var(--muted)); }
.task-clause-link:is(:hover,:focus-visible) > svg { color:var(--primary); }
@media (width < 820px), (pointer:coarse) { button.task-clause-link { min-height:44px; } }
</style>
