<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, useId } from 'vue'
import { Activity, ArrowRight, ChevronRight, GitBranch } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { dshWorkbenchView } from '@/services/workbench'
import { runningSourceKindLabel, type WorkbenchHomeSummary } from '@/services/workbench-home'

const props = defineProps<{
  running?: WorkbenchHomeSummary['running']
}>()

const headingId = useId()

const runningTotal = computed(() => props.running?.total ?? 0)
const worktrees = computed(() => props.running?.worktrees)
const hasWorktreeSignal = computed(() =>
  Boolean(worktrees.value && (worktrees.value.occupied > 0 || worktrees.value.candidateCount > 0 || worktrees.value.attentionCount > 0)),
)
const worktreeRoute = computed(() =>
  dshWorkbenchView.value
    ? { path: '/bots', query: { overviewTab: 'delegations' } }
    : { path: '/bots', query: { overviewTab: 'delegations', worktrees: '1' } },
)

</script>

<template>
  <aside
    class="panel home-primary-panel recent-panel"
    data-glass-surface
    :aria-labelledby="headingId"
  >
    <header class="home-panel-heading side-panel-heading">
      <div class="home-panel-title">
        <span class="home-panel-icon"><Activity :size="17" aria-hidden="true" /></span>
        <h2 :id="headingId">正在运行</h2>
        <Badge v-if="runningTotal > 0" variant="secondary">{{ runningTotal }}</Badge>
      </div>
    </header>

    <div class="side-panel-content min-w-0">
      <RouterLink
        v-if="hasWorktreeSignal && worktrees"
        :to="worktreeRoute"
        class="worktree-strip"
      >
        <GitBranch :size="14" aria-hidden="true" />
        <span class="worktree-strip-copy">
          工作树槽位 <strong>{{ worktrees.occupied }}/{{ worktrees.limit }}</strong>
          <template v-if="worktrees.candidateCount > 0">
            · <strong>{{ worktrees.candidateCount }}</strong> 项成果待接收
          </template>
          <template v-if="worktrees.attentionCount > 0">
            · <span class="worktree-warn">{{ worktrees.attentionCount }} 项待核对</span>
          </template>
        </span>
        <ChevronRight :size="14" aria-hidden="true" />
      </RouterLink>

      <div v-if="(running?.items.length ?? 0) > 0" class="scroll-frame">
        <div
          v-scroll-edges.frame
          class="workbench-scroll recent-scroll"
          tabindex="0"
          role="region"
          aria-label="正在运行的任务与成果"
        >
          <ul class="compact-records">
            <li v-for="item in running?.items ?? []" :key="item.id">
              <RouterLink class="home-recent-link" :to="item.route">
                <div class="home-recent-copy">
                  <span class="home-recent-title"><MarkdownReading mode="summary" :source="item.title" /></span>
                  <span class="running-meta">
                    <span class="running-pill">{{ item.stateLabel }}</span>
                    <span>{{ runningSourceKindLabel(item.sourceKind) }}</span>
                    <template v-if="item.projectName"> · {{ item.projectName }}</template>
                  </span>
                </div>
                <ChevronRight :size="14" aria-hidden="true" />
              </RouterLink>
            </li>
          </ul>
        </div>
      </div>

      <Empty v-else class="side-empty">
        <EmptyDescription>
          {{ hasWorktreeSignal ? '暂无运行中任务，可点击上方检查工作树成果' : '当前没有正在运行的 Bot 或后台作业' }}
        </EmptyDescription>
      </Empty>

      <footer class="home-panel-footer">
        <RouterLink to="/jobs" class="home-panel-link">
          查看全部执行记录 <ArrowRight :size="14" aria-hidden="true" />
        </RouterLink>
        <span class="home-panel-footer-count muted">
          {{ runningTotal > 0 ? `运行中 ${runningTotal} 项` : '空闲' }}
        </span>
      </footer>
    </div>
  </aside>
</template>

<style scoped>
.side-panel-content {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  min-inline-size: 0;
  min-block-size: 0;
}
.recent-panel .home-panel-heading.side-panel-heading {
  padding-block-end: 8px;
  border-block-end: 1px solid var(--yss-colors-border);
}
.worktree-strip {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
  padding: 7px var(--home-gutter, 14px);
  border-block-end: 1px solid var(--yss-colors-border);
  background: color-mix(in srgb, var(--yss-colors-primary-bg) 55%, transparent);
  color: var(--yss-color-primary-control-active);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.worktree-strip:hover,
.worktree-strip:focus-visible {
  background: var(--yss-colors-primary-bg);
}
.worktree-strip:focus-visible {
  outline: 2px solid var(--yss-color-primary-control-active);
  outline-offset: -2px;
}
.worktree-strip-copy {
  min-inline-size: 0;
  overflow-wrap: anywhere;
}
.worktree-warn {
  color: var(--workbench-danger, #a12830);
  font-weight: 600;
}
.running-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--brand-color-text-secondary);
}
.running-pill {
  padding: 0 5px;
  border-radius: 4px;
  background: var(--yss-colors-primary-bg);
  color: var(--yss-color-primary-control-active);
  font-weight: 500;
}
.side-empty {
  flex: 1;
  min-block-size: 0;
  overflow: auto;
  border: 0;
  padding: 20px 12px;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
@media (width < 720px), (pointer: coarse) {
  .worktree-strip {
    min-block-size: var(--yss-control-min-height, 44px);
  }
}
@media (forced-colors: active) {
  .worktree-strip {
    border-block-end-color: CanvasText;
  }
}
</style>
