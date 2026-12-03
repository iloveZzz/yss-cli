<script setup lang="ts">
import LoadingSkeleton from './LoadingSkeleton.vue'

defineProps<{
  loading: boolean
  label: string
  variant: 'table' | 'form' | 'detail' | 'spec-detail' | 'cards' | 'text'
  rows?: number
  columns?: 3 | 5
}>()

function hidePreviousPlaceholder(element: Element) {
  element.setAttribute('aria-hidden', 'true')
}
</script>

<template>
  <div class="loading-region">
    <Transition name="loading-region-placeholder" @before-leave="hidePreviousPlaceholder">
      <LoadingSkeleton v-if="loading" :variant="variant" :rows="rows" :columns="columns"
        :label="label" show-status />
    </Transition>
    <div class="loading-region-content" :aria-busy="loading">
      <slot v-if="!loading" />
    </div>
  </div>
</template>

<style scoped>
.loading-region {
  position: relative;
  min-inline-size: 0;
}
.loading-region-placeholder-leave-active {
  position: absolute;
  inset: 0 0 auto;
  z-index: 1;
  pointer-events: none;
}
.loading-region-placeholder-leave-to { opacity: 0; }

@media (prefers-reduced-motion: no-preference) {
  .loading-region-placeholder-leave-active[data-visible='true'] {
    transition: opacity var(--workbench-motion-fast) ease-out;
  }
  .loading-region:has(> .loading-region-placeholder-leave-active[data-visible='true']) > .loading-region-content {
    animation: loading-region-content-in var(--workbench-motion-fast) var(--workbench-motion-ease);
  }
  @keyframes loading-region-content-in {
    from { opacity: .78; }
  }
}
</style>
