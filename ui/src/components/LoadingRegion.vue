<script setup lang="ts">
import { useTemplateRef } from 'vue'
import LoadingSkeleton from './LoadingSkeleton.vue'

defineProps<{
  loading: boolean
  label: string
  variant: 'table' | 'form' | 'detail' | 'spec-detail' | 'cards' | 'text'
  rows?: number
  columns?: 3 | 5
  scroll?: boolean
}>()

const content = useTemplateRef<HTMLElement>('content')
defineExpose({ content })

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
    <div
      ref="content"
      class="loading-region-content"
      :class="{ 'workbench-scroll': scroll, 'loading-region-scroll': scroll }"
      :aria-busy="loading"
    >
      <slot v-if="!loading" />
    </div>
  </div>
</template>

<style scoped>
.loading-region {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-inline-size: 0;
  min-block-size: 0;
  max-inline-size: 100%;
}
.loading-region-content {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-inline-size: 0;
  min-block-size: 0;
  max-inline-size: 100%;
}
.loading-region-scroll {
  overflow-y: auto;
  overscroll-behavior: contain;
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
