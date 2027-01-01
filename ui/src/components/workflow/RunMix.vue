<script setup lang="ts">
defineProps<{ attention: number; running: number; recent: number }>()
</script>
<template>
  <span class="run-mix" aria-hidden="true">
    <i v-if="attention" :style="{ flexGrow: attention }" />
    <i v-if="running" class="active" :style="{ flexGrow: running }" />
    <i v-if="recent" class="result" :style="{ flexGrow: recent }" />
  </span>
</template>
<style scoped>
.run-mix {
  display:flex;gap:2px;align-items:center;height:3px;margin-top:6px;width:100%;border-radius:2px;overflow:hidden;
}
.run-mix i { height:100%;flex-basis:0; }
.run-mix i { background:var(--workbench-warning,light-dark(#99611d,#ffc684)); }
.run-mix i.active { background:var(--workbench-action,var(--ap-link)); }
.run-mix i.result { background:color-mix(in srgb, var(--brand-color-text-secondary,var(--ap-dim)) 42%, transparent); }
@media(prefers-reduced-motion:no-preference){
  :root:not([data-reduced]) .run-mix i { transition:flex-grow 240ms cubic-bezier(.24,.75,.22,1); }
}
</style>
