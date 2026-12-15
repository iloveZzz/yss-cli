<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, shallowRef, useId, watch } from 'vue'
import { useRoute, useRouter, type LocationQueryRaw } from 'vue-router'
import { Activity, ArrowRight, ChevronRight, FileClock, GitBranch } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { dateLabel, dshWorkbenchView } from '@/services/workbench'
import { runningSourceKindLabel, type WorkbenchHomeSummary } from '@/services/workbench-home'
import type { CompactWorkItem } from '@/services/workbench-read'

type SideTab = 'running' | 'recent'

const props = defineProps<{
  running?: WorkbenchHomeSummary['running']
  recent: CompactWorkItem[]
  completedCount?: number
  recentSpecList: { path: string; query: LocationQueryRaw }
}>()

const route = useRoute()
const router = useRouter()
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

function parseTab(val: unknown): SideTab | undefined {
  return val === 'running' || val === 'recent' ? val : undefined
}

const defaultTab = computed<SideTab>(() => (runningTotal.value > 0 || hasWorktreeSignal.value ? 'running' : 'recent'))
const selected = shallowRef<SideTab>(parseTab(route.query.side) ?? defaultTab.value)
const userTouched = shallowRef(Boolean(parseTab(route.query.side)))

watch(
  () => route.query.side,
  (val) => {
    const next = parseTab(val)
    userTouched.value = Boolean(next)
    selected.value = next ?? defaultTab.value
  },
)

watch(
  [runningTotal, hasWorktreeSignal],
  () => {
    if (!userTouched.value) {
      selected.value = defaultTab.value
    }
  },
)

function selectTab(value: string | number) {
  if (value !== 'running' && value !== 'recent') return
  if (selected.value === value) return
  selected.value = value
  userTouched.value = true
  void router.replace({ query: { ...route.query, side: value } })
}
</script>

<template>
  <aside
    class="panel home-primary-panel recent-panel"
    data-glass-surface
    :aria-labelledby="headingId"
  >
    <Tabs class="side-panel-tabs" :model-value="selected" activation-mode="manual" @update:model-value="selectTab">
      <header class="home-panel-heading side-panel-heading">
        <div class="home-panel-title">
          <span class="home-panel-icon">
            <Activity v-if="selected === 'running'" :size="17" aria-hidden="true" />
            <FileClock v-else :size="17" aria-hidden="true" />
          </span>
          <h2 :id="headingId" class="sr-only">
            {{ selected === 'running' ? '正在自动推进' : '最近完成的规格' }}
          </h2>
          <TabsList class="side-tab-switch" aria-label="右侧动态视图切换">
            <TabsTrigger value="running" class="side-tab-btn">
              <span>正在自动推进</span>
              <Badge v-if="runningTotal > 0" variant="secondary" class="tab-count">{{ runningTotal }}</Badge>
            </TabsTrigger>
            <TabsTrigger value="recent" class="side-tab-btn">
              <span>最近完成</span>
            </TabsTrigger>
          </TabsList>
        </div>
      </header>

      <TabsContent value="running" class="side-panel-content min-w-0">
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
      </TabsContent>

      <TabsContent value="recent" class="side-panel-content min-w-0">
        <div v-if="recent.length" class="scroll-frame">
          <div
            v-scroll-edges.frame
            class="workbench-scroll recent-scroll"
            tabindex="0"
            role="region"
            aria-label="最近完成的规格"
          >
            <ul class="compact-records">
              <li v-for="spec in recent" :key="spec.specId">
                <RouterLink
                  class="home-recent-link"
                  :to="{ path: `/specs/${spec.specId}`, query: { return: route.fullPath } }"
                >
                  <div class="home-recent-copy">
                    <span class="home-recent-title"><MarkdownReading mode="summary" :source="spec.title" /></span>
                    <span class="running-meta">
                      {{ spec.projectName }}
                      <time v-if="spec.progress?.lastDelivery" :datetime="spec.progress.lastDelivery.recordedAt">
                        · {{ dateLabel(spec.progress.lastDelivery.recordedAt) }}
                      </time>
                      <span v-else>· {{ spec.progress ? '历史归档' : '个人记录' }}</span>
                    </span>
                  </div>
                  <ChevronRight :size="14" aria-hidden="true" />
                </RouterLink>
              </li>
            </ul>
          </div>
        </div>

        <Empty v-else class="side-empty">
          <EmptyDescription>当前范围暂无最近完成的规格</EmptyDescription>
        </Empty>

        <footer class="home-panel-footer">
          <RouterLink :to="recentSpecList" class="home-panel-link">
            查看已完成规格 <ArrowRight :size="14" aria-hidden="true" />
          </RouterLink>
          <span v-if="completedCount" class="home-panel-footer-count muted">
            共 {{ completedCount }} 个 Spec
          </span>
        </footer>
      </TabsContent>
    </Tabs>
  </aside>
</template>

<style scoped>
.side-panel-tabs {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  gap: 0;
  min-inline-size: 0;
  min-block-size: 0;
}
.side-panel-tabs > .side-panel-content[data-state='active'] {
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
.recent-panel .side-tab-switch {
  display: inline-flex;
  align-items: center;
  block-size: auto;
  gap: 3px;
  padding: 2px;
  border: 1px solid var(--yss-colors-border);
  border-radius: var(--brand-border-radius);
  background: color-mix(in srgb, var(--brand-color-bg-layout) 72%, transparent);
}
.recent-panel .side-tab-btn {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 5px;
  min-block-size: 26px;
  block-size: auto;
  padding: 2px 8px;
  border: 0;
  border-radius: var(--brand-border-radius-sm);
  background: transparent;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  font-weight: 500;
  box-shadow: none;
  cursor: pointer;
}
.recent-panel .side-tab-btn[data-state='active'] {
  color: var(--yss-color-primary-control-active);
  background: var(--brand-color-bg-container);
  font-weight: 600;
  box-shadow: 0 1px 2px color-mix(in srgb, #19263e 8%, transparent);
}
.recent-panel .side-tab-btn:focus-visible {
  outline: 2px solid var(--yss-color-primary-control-active);
  outline-offset: 1px;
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
  .recent-panel .side-tab-btn {
    min-block-size: var(--yss-control-min-height, 44px);
    padding-inline: 10px;
  }
  .worktree-strip {
    min-block-size: var(--yss-control-min-height, 44px);
  }
}
@media (forced-colors: active) {
  .recent-panel .side-tab-switch {
    border-color: CanvasText;
  }
  .recent-panel .side-tab-btn[data-state='active'] {
    outline: 2px solid Highlight;
    outline-offset: -2px;
  }
  .worktree-strip {
    border-block-end-color: CanvasText;
  }
}
</style>
