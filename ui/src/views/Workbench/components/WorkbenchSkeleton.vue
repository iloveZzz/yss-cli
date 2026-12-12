<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { Skeleton } from '@/components/ui/skeleton'
import { useDelayedBusy } from '@/hooks/useDelayedBusy'
import { useWorkbenchWaitMotion } from '@/hooks/useWorkbenchMotion'

const props = withDefaults(defineProps<{
  pulseDelay?: number
}>(), {
  pulseDelay: 150
})

const pulseReady = useDelayedBusy(() => true, () => props.pulseDelay)
const root = useTemplateRef<HTMLElement>('root')
const playing = useWorkbenchWaitMotion(pulseReady, () => root.value)

const inboxTabs = ['86px', '72px', '84px', '72px', '78px']
const inboxRows = [
  { title: '68%', sub: '38%', items: ['76%', '64%', '52%'] },
  { title: '58%', sub: '34%', items: ['68%', '56%'] },
  { title: '64%', sub: '40%', items: ['72%', '48%'] }
]
const progressTabs = ['90px', '106px', '72px', '84px']
const progressRows = [
  { title: '66%', sub: '34%', path: '82%', next: ['78%', '54%'] },
  { title: '58%', sub: '30%', path: '74%', next: ['64%'] },
  { title: '62%', sub: '36%', path: '80%', next: ['72%', '48%'] },
  { title: '54%', sub: '32%', path: '70%', next: ['66%'] }
]
const recentRows = ['84%', '74%', '88%', '66%', '80%', '72%']
</script>

<template>
  <div
    ref="root"
    class="workbench-skeleton"
    data-workbench-skeleton
    :data-workbench-wait-motion="playing || undefined"
  >
    <div class="workbench-skeleton-datasets" aria-hidden="true">
      <div class="workbench-skeleton-inbox">
        <section class="panel home-primary-panel skeleton-panel">
          <div class="home-panel-heading">
            <div class="home-panel-title">
              <Skeleton class="skeleton-panel-icon" />
              <Skeleton class="skeleton-panel-title-bar" />
            </div>
            <Skeleton class="skeleton-panel-link-bar" />
          </div>
          <div class="skeleton-tabs">
            <Skeleton
              v-for="(width, index) in inboxTabs"
              :key="index"
              class="skeleton-tab-pill"
              :style="{ inlineSize: width }"
            />
          </div>
          <div class="skeleton-table skeleton-inbox-table">
            <div class="skeleton-table-head">
              <Skeleton class="h-3 w-20" />
              <Skeleton class="h-3 w-20" />
              <Skeleton class="h-3 w-10" />
            </div>
            <div class="skeleton-table-body">
              <div v-for="(row, index) in inboxRows" :key="index" class="skeleton-table-row">
                <div class="skeleton-cell-stack">
                  <Skeleton class="h-3.5" :style="{ inlineSize: row.title }" />
                  <Skeleton class="h-2.5" :style="{ inlineSize: row.sub }" />
                </div>
                <div class="skeleton-cell-stack">
                  <Skeleton
                    v-for="(itemWidth, itemIndex) in row.items"
                    :key="itemIndex"
                    class="h-3"
                    :style="{ inlineSize: itemWidth }"
                  />
                </div>
                <div class="skeleton-cell-action">
                  <Skeleton class="h-3.5 w-16" />
                </div>
              </div>
            </div>
          </div>
          <footer class="home-panel-footer skeleton-footer">
            <Skeleton class="h-3 w-14" />
            <div class="skeleton-footer-right">
              <Skeleton class="h-3 w-16" />
              <Skeleton class="h-3 w-22" />
            </div>
          </footer>
        </section>
      </div>
      <div class="workbench-skeleton-overview">
        <div class="workbench-skeleton-layout">
          <section class="panel home-primary-panel skeleton-panel skeleton-progress-panel">
            <div class="home-panel-heading">
              <div class="home-panel-title">
                <Skeleton class="skeleton-panel-icon" />
                <Skeleton class="skeleton-panel-title-bar skeleton-panel-title-short" />
              </div>
              <Skeleton class="skeleton-panel-link-bar" />
            </div>
            <div class="skeleton-tabs">
              <Skeleton
                v-for="(width, index) in progressTabs"
                :key="index"
                class="skeleton-tab-pill"
                :style="{ inlineSize: width }"
              />
            </div>
            <div class="skeleton-table skeleton-progress-table">
              <div class="skeleton-table-head">
                <Skeleton class="h-3 w-20" />
                <Skeleton class="h-3 w-14" />
                <Skeleton class="h-3 w-16" />
                <Skeleton class="h-3 w-20 skeleton-col-next" />
                <Skeleton class="h-3 w-14 skeleton-col-updated" />
              </div>
              <div class="skeleton-table-body">
                <div v-for="(row, index) in progressRows" :key="index" class="skeleton-table-row">
                  <div class="skeleton-cell-stack">
                    <Skeleton class="h-3.5" :style="{ inlineSize: row.title }" />
                    <Skeleton class="h-2.5" :style="{ inlineSize: row.sub }" />
                    <Skeleton class="h-2.5" :style="{ inlineSize: row.path }" />
                  </div>
                  <div class="skeleton-cell-stack">
                    <Skeleton class="h-4.5 w-14 rounded-full" />
                    <Skeleton class="h-2.5 w-12" />
                  </div>
                  <div class="skeleton-cell-stack">
                    <Skeleton class="h-3 w-16" />
                  </div>
                  <div class="skeleton-cell-stack skeleton-col-next">
                    <Skeleton
                      v-for="(lineWidth, lineIndex) in row.next"
                      :key="lineIndex"
                      class="h-3"
                      :style="{ inlineSize: lineWidth }"
                    />
                  </div>
                  <div class="skeleton-cell-stack skeleton-col-updated">
                    <Skeleton class="h-2.5 w-24" />
                    <Skeleton class="h-3 w-16" />
                  </div>
                </div>
              </div>
            </div>
            <footer class="home-panel-footer skeleton-footer">
              <Skeleton class="h-3 w-22" />
              <Skeleton class="h-3 w-16" />
            </footer>
          </section>
          <aside class="panel home-primary-panel recent-panel skeleton-panel">
            <header class="home-panel-heading skeleton-recent-heading">
              <div class="home-panel-title">
                <Skeleton class="skeleton-panel-icon" />
                <Skeleton class="skeleton-panel-title-bar skeleton-panel-title-wide" />
              </div>
            </header>
            <div class="skeleton-recent-body">
              <ul class="skeleton-recent-list">
                <li v-for="(width, index) in recentRows" :key="index" class="skeleton-recent-item">
                  <div class="skeleton-recent-copy">
                    <Skeleton class="h-3.5" :style="{ inlineSize: width }" />
                    <Skeleton class="h-2.5 w-28" />
                  </div>
                  <Skeleton class="h-3 w-3 rounded-sm" />
                </li>
              </ul>
            </div>
            <footer class="home-panel-footer skeleton-footer">
              <Skeleton class="h-3 w-24" />
              <Skeleton class="h-3 w-14" />
            </footer>
          </aside>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.workbench-skeleton {
  --home-panel-minimum: 20rem;
  --home-panel-min: var(--home-panel-minimum);
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-inline-size: 0;
  min-block-size: 0;
}
.workbench-skeleton-datasets {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-inline-size: 0;
  min-block-size: 0;
}
.workbench-skeleton-inbox {
  margin-block-end: var(--home-gap);
}
.workbench-skeleton-overview {
  display: flex;
  flex: none;
  flex-direction: column;
  min-inline-size: 0;
  min-block-size: 0;
}
.workbench-skeleton-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--home-gap);
  align-items: start;
}
.skeleton-panel {
  min-inline-size: 0;
}
.skeleton-panel-icon {
  inline-size: 30px;
  block-size: 30px;
  flex: none;
  border-radius: var(--brand-border-radius);
}
.skeleton-panel-title-bar {
  inline-size: 86px;
  block-size: 16px;
}
.skeleton-panel-title-short {
  inline-size: 74px;
}
.skeleton-panel-title-wide {
  inline-size: 112px;
}
.skeleton-panel-link-bar {
  inline-size: 88px;
  block-size: 13px;
}
.skeleton-tabs {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  padding: 4px var(--home-gutter) 7px;
  border-block-end: 1px solid var(--yss-colors-border);
}
.skeleton-tab-pill {
  block-size: 32px;
  border-radius: var(--brand-border-radius);
}
.skeleton-table {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  min-block-size: 0;
  overflow: hidden;
}
.skeleton-table-head {
  display: grid;
  flex: none;
  align-items: center;
  gap: 12px;
  block-size: var(--home-table-header-size);
  padding-inline: 12px;
  background: var(--brand-color-bg-layout);
  border-block-end: 1px solid var(--yss-colors-border);
}
.skeleton-table-body {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  min-block-size: 0;
  overflow: hidden;
  background: var(--brand-color-bg-elevated);
}
.skeleton-table-row {
  display: grid;
  align-items: start;
  gap: 12px;
  padding: 11px 12px;
  border-block-end: 1px solid var(--yss-colors-border);
}
.skeleton-table-row:last-child {
  border-block-end: 0;
}
.skeleton-inbox-table .skeleton-table-head,
.skeleton-inbox-table .skeleton-table-row {
  grid-template-columns: minmax(0, 40%) minmax(0, 1fr) 130px;
}
.skeleton-inbox-table .skeleton-table-row {
  align-items: center;
  min-block-size: 74px;
}
.skeleton-progress-panel {
  container: home-progress-skeleton / inline-size;
}
.skeleton-progress-table .skeleton-table-head,
.skeleton-progress-table .skeleton-table-row {
  grid-template-columns: minmax(0, 32%) minmax(0, 13%) minmax(0, 17%) minmax(0, 1fr) 138px;
}
.skeleton-progress-table .skeleton-table-row {
  min-block-size: 68px;
}
.skeleton-cell-stack {
  display: grid;
  gap: 7px;
  min-inline-size: 0;
}
.skeleton-cell-action {
  display: flex;
  align-items: center;
}
.skeleton-recent-heading {
  padding-block-end: 9px;
  border-block-end: 1px solid var(--yss-colors-border);
}
.skeleton-recent-body {
  flex: 1 1 0%;
  min-block-size: 0;
  overflow: hidden;
}
.skeleton-recent-list {
  list-style: none;
  margin: 0;
  padding: 0 max(6px, calc(var(--home-gutter) - 6px));
}
.skeleton-recent-item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  min-block-size: 44px;
  margin-block: 3px;
  padding: 8px;
}
.skeleton-recent-item + .skeleton-recent-item {
  border-block-start: 1px solid var(--yss-colors-border);
}
.skeleton-recent-copy {
  display: grid;
  gap: 6px;
  min-inline-size: 0;
}
.skeleton-footer {
  min-block-size: 40px;
}
.skeleton-footer-right {
  display: inline-flex;
  align-items: center;
  gap: 12px;
}

@media (prefers-reduced-motion: no-preference) {
  .workbench-skeleton[data-workbench-wait-motion] :deep([data-slot='skeleton']) {
    animation: workbench-wait-pulse 2.2s ease-in-out 2;
  }
}

@container workbench-home (inline-size >= 1040px) {
  .workbench-skeleton-datasets {
    --home-card-row: minmax(var(--home-panel-min), 1fr);
    display: grid;
    flex: 1 1 0;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: var(--home-card-row) var(--home-card-row);
    gap: var(--home-gap);
    min-block-size: 0;
  }
  .workbench-skeleton-inbox {
    display: flex;
    flex-direction: column;
    min-block-size: 0;
    margin-block-end: 0;
  }
  .workbench-skeleton-datasets .skeleton-panel {
    flex: 1 1 0;
    block-size: auto;
    min-block-size: 0;
  }
  .workbench-skeleton-layout {
    flex: 1;
    grid-template-columns: minmax(0, 1fr) clamp(252px, 26%, 384px);
    grid-template-rows: minmax(0, 1fr);
    align-items: stretch;
    min-block-size: 0;
  }
}

@container home-progress-skeleton (inline-size < 660px) {
  .skeleton-progress-table .skeleton-table-head,
  .skeleton-progress-table .skeleton-table-row {
    grid-template-columns: minmax(0, 1.5fr) minmax(0, .8fr) minmax(0, 1fr);
  }
  .skeleton-col-next,
  .skeleton-col-updated {
    display: none;
  }
}

@container workbench-home (inline-size < 476px) {
  .workbench-skeleton {
    --home-panel-minimum: 25rem;
  }
  .skeleton-inbox-table .skeleton-table-head,
  .skeleton-inbox-table .skeleton-table-row {
    grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) 88px;
  }
}

@container workbench-home (inline-size < 385px) {
  .workbench-skeleton {
    --home-panel-minimum: 31rem;
  }
}

@container workbench-home (inline-size < 280px) {
  .workbench-skeleton {
    --home-panel-minimum: 34rem;
  }
}
</style>
