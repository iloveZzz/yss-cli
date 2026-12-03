<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { useDelayedBusy } from '@/hooks/useDelayedBusy'
import { useWorkbenchWaitMotion } from '@/hooks/useWorkbenchMotion'

const props = withDefaults(defineProps<{
  variant?: 'table' | 'form' | 'detail' | 'spec-detail' | 'cards' | 'text'
  rows?: number
  columns?: 3 | 5
  label?: string
  delay?: number
  showStatus?: boolean
}>(), { variant: 'text', rows: 3, columns: 3, delay: 160 })
const visible = useDelayedBusy(() => true, () => props.delay)
const skeleton = useTemplateRef<HTMLElement>('skeleton')
const playing = useWorkbenchWaitMotion(visible, () => skeleton.value)
</script>

<template>
  <div ref="skeleton" data-loading-skeleton :data-variant="variant" :data-visible="visible" :data-columns="columns"
    :data-workbench-wait-motion="playing || undefined" class="loading-skeleton">
    <span v-if="label" class="sr-only" role="status">{{ visible ? label : '' }}</span>
    <div aria-hidden="true" class="skeleton-layout">
      <template v-if="variant === 'table'">
        <div class="skeleton-table-head">
          <Skeleton class="h-3 w-2/5" />
          <Skeleton class="h-3 w-1/2" />
          <Skeleton class="h-3 w-1/3" />
          <Skeleton v-if="columns === 5" class="h-3 w-2/5" />
          <Skeleton v-if="columns === 5" class="h-3 w-1/2" />
        </div>
        <div v-for="row in rows" :key="row" class="skeleton-table-row">
          <Skeleton class="h-3.5 w-3/4" />
          <Skeleton class="h-3.5 w-1/2" />
          <Skeleton class="h-3.5 w-2/3" />
          <Skeleton v-if="columns === 5" class="h-3.5 w-3/4" />
          <Skeleton v-if="columns === 5" class="h-3.5 w-1/2" />
        </div>
      </template>
      <template v-else-if="variant === 'form'">
        <div v-for="row in rows" :key="row" class="skeleton-field">
          <Skeleton class="h-3 w-24 max-w-full" />
          <Skeleton class="skeleton-control" />
        </div>
      </template>
      <template v-else-if="variant === 'detail' || variant === 'spec-detail'">
        <div class="skeleton-detail-heading">
          <Skeleton class="h-6 w-2/5" />
          <Skeleton class="h-3 w-3/5" />
        </div>
        <template v-if="variant === 'spec-detail'">
          <div class="skeleton-detail-body skeleton-spec-summary">
            <Skeleton class="h-4 w-1/4" />
            <Skeleton class="h-2 w-full" />
          </div>
          <div class="skeleton-spec-tabs">
            <Skeleton v-for="tab in 5" :key="tab" class="h-3" />
          </div>
        </template>
        <div class="skeleton-detail-body">
          <Skeleton class="h-4 w-1/4" />
          <Skeleton v-for="row in rows" :key="row" class="skeleton-line" />
        </div>
      </template>
      <template v-else-if="variant === 'cards'">
        <div v-for="row in rows" :key="row" class="skeleton-card">
          <Skeleton class="h-4 w-2/5" />
          <Skeleton class="h-3 w-4/5" />
          <Skeleton class="h-3 w-3/5" />
        </div>
      </template>
      <div v-else class="skeleton-text">
        <Skeleton v-for="row in rows" :key="row" class="skeleton-line" />
      </div>
    </div>
    <div v-if="showStatus && visible && label" class="skeleton-status" aria-hidden="true">
      <span class="skeleton-status-pill"><Spinner />{{ label }}</span>
    </div>
  </div>
</template>

<style scoped>
.loading-skeleton { position: relative; min-width: 0; }
.skeleton-layout { opacity: 0; transition: opacity 140ms ease-out; }
.loading-skeleton[data-visible='true'] .skeleton-layout { opacity: 1; }
.skeleton-table-head, .skeleton-table-row {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  min-height: 48px;
  padding: 0 16px;
  border-bottom: 1px solid var(--yss-colors-border);
  background: var(--brand-color-bg-container);
}
.skeleton-table-head { min-height: 36px; background: var(--brand-color-bg-layout); }
[data-columns='5'] :is(.skeleton-table-head, .skeleton-table-row) {
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.65fr) minmax(0, .8fr);
}
[data-columns='5'] .skeleton-table-row { min-height: 56px; }
[data-variant='table'] .skeleton-layout, .skeleton-card, .skeleton-detail-body {
  overflow: hidden;
  border: 1px solid var(--yss-colors-border);
  border-radius: var(--brand-border-radius-lg);
  background: var(--brand-color-bg-container);
}
.skeleton-table-row:last-child { border-bottom: 0; }
.skeleton-field { display: grid; gap: 6px; padding-block-end: 14px; }
.skeleton-control { min-height: var(--yss-control-min-height, 34px); }
.skeleton-detail-heading { display: grid; gap: 10px; margin-bottom: 18px; }
.skeleton-detail-body, .skeleton-card { display: grid; gap: 14px; padding: 20px; }
.skeleton-spec-summary { margin-block-end: 18px; }
.skeleton-spec-tabs {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 3.5rem));
  gap: 16px;
  padding-block: 8px 12px;
  margin-block-end: 12px;
  border-block-end: 1px solid var(--yss-colors-border);
}
.skeleton-text { display: grid; gap: 10px; }
.skeleton-line { height: 12px; width: 86%; }
.skeleton-line:nth-child(even) { width: 67%; }
.skeleton-line:last-child { width: 56%; }
[data-variant='cards'] .skeleton-layout {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
  gap: 14px;
}
.skeleton-status {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  pointer-events: none;
}
.skeleton-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border: 1px solid var(--yss-colors-border);
  border-radius: var(--brand-border-radius);
  background: var(--brand-color-bg-elevated);
  color: var(--brand-color-text);
  font-size: 12px;
}
.skeleton-status :deep([data-slot='spinner']) {
  inline-size: 14px;
  block-size: 14px;
  flex: none;
  color: var(--yss-color-primary-control);
}
@media (forced-colors: active) {
  .skeleton-status-pill { border-color: CanvasText; }
}
@media (prefers-reduced-motion: reduce) {
  .skeleton-layout { transition: none; }
}
</style>
