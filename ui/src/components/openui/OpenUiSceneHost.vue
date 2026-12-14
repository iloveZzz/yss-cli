<script setup lang="ts">
import { Renderer, type Library } from '@openuidev/vue-lang'
import { onErrorCaptured } from 'vue'

/**
 * Reusable controlled OpenUI renderer host (Phase 2 frontend kernel).
 * - Renders canonical OpenUI Lang produced by the backend orchestrator (single authoritative merge on server).
 * - Captures Vue render errors and non-warning parser errors to trigger lossless fallback to fixed Vue.
 */
defineProps<{
  library: Library
  program: string
  streaming: boolean
  actionName: string
}>()

const emit = defineEmits<{
  failure: []
  action: [params: Record<string, unknown>]
}>()

onErrorCaptured(() => {
  emit('failure')
  return false
})
</script>

<template>
  <div class="openui-scene" data-density="compact">
    <Renderer
      :library="library"
      :response="program"
      :is-streaming="streaming"
      @error="errors => { if (errors.some(error => error.severity !== 'warning')) emit('failure') }"
      @action="event => { if (event.type === actionName) emit('action', event.params) }"
    />
  </div>
</template>

<style scoped>
.openui-scene {
  /* Both the utility classes and the pilot components inherit the workbench palette. */
  --brand-color-text: var(--workbench-text);
  --brand-color-text-secondary: var(--workbench-secondary);
  --yss-colors-border: var(--workbench-border);
  --yss-color-primary-control: var(--workbench-action);
  --yss-colors-primary-bg: var(--workbench-selection);
  --primary: var(--workbench-action);
  --border: var(--workbench-border);
  --radius: var(--brand-border-radius);
  --card: var(--workbench-surface);
  --card-foreground: var(--workbench-text);
  --muted-foreground: var(--workbench-secondary);
  --muted: var(--brand-color-bg-layout);
  min-width: 0;
  color: var(--workbench-text);
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
  accent-color: var(--workbench-action);
}
.openui-scene[data-density='compact'] {
  --text-xs: 12px;
  --text-sm: 13px;
  --openui-gap: 8px;
  --openui-padding: 8px 10px;
  font-size: 12px;
  line-height: 1.5;
}
.openui-scene :deep(.openui-card) {
  min-width: 0;
  padding: var(--openui-padding);
  border: 1px solid var(--workbench-border);
  border-radius: var(--brand-border-radius);
  background: var(--card);
}
.openui-scene :deep(button) {
  min-height: var(--workbench-field-height, 24px);
  max-width: 100%;
}
.openui-scene :deep([data-slot='button']:not([data-size^='icon'])) {
  height: auto;
  padding-block: 3px;
  white-space: normal;
}
@media (width < 720px), (pointer: coarse) {
  .openui-scene :deep(button) { min-height: 44px; }
  .openui-scene :deep([data-size^='icon']) { min-width: 44px; }
}
</style>
