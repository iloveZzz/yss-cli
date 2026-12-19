<script setup lang="ts">
import { shallowRef, useTemplateRef, watch } from 'vue'
import { reduced } from '@/features/appearance'

const props = defineProps<{ collapsed: boolean; persistent?: boolean }>()
const panel = useTemplateRef<HTMLElement>('panel')
const visible = shallowRef(!props.collapsed)

// Keep the same grid and content through reversals. Only release the content
// after this particular close finishes, including a change to reduced motion.
watch(() => props.collapsed, async (closed, _, onCleanup) => {
  if (!closed || reduced.value) {
    visible.value = !closed
    return
  }
  let cancelled = false
  onCleanup(() => { cancelled = true })
  const transitions = panel.value?.getAnimations?.() ?? []
  await Promise.allSettled(transitions.map(animation => animation.finished))
  if (!cancelled) visible.value = false
}, { flush: 'post' })
</script>

<template>
  <div ref="panel" class="disclosure-panel" :inert="collapsed">
    <div v-show="visible" class="disclosure-body">
      <slot v-if="visible || persistent" />
    </div>
  </div>
</template>

<style scoped>
.disclosure-panel {
  display: grid;
  flex: none;
  min-inline-size: 0;
  grid-template-rows: 1fr;
}
.disclosure-body {
  min-inline-size: 0;
  min-block-size: 0;
  overflow: clip;
  overflow-clip-margin: 4px;
}
.disclosure-panel[inert] {
  grid-template-rows: 0fr;
  opacity: 0;
}
@media (width < 720px), (pointer: coarse) {
  .disclosure-body :deep([data-slot='select-trigger']) {
    min-block-size: var(--workbench-field-height);
  }
}
@media (prefers-reduced-motion: no-preference) {
  .disclosure-panel {
    transition: grid-template-rows var(--workbench-motion-panel) cubic-bezier(.25, .65, .3, 1),
      opacity var(--workbench-motion-switch) ease-out;
  }
  /* Tab can reach a field before the opening transition finishes. */
  .disclosure-panel:focus-within { transition: none; }
  .disclosure-panel[inert] {
    transition-duration: var(--workbench-motion-enter), var(--workbench-motion-fast);
  }
}
</style>
