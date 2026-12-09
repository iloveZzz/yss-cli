<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter, type LocationQueryRaw } from 'vue-router'
import { ArrowRight, ChevronRight, FileClock, History, ListChecks, ListFilter, RefreshCw } from '@lucide/vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingRegion from '@/components/LoadingRegion.vue'
import RegisteredSpecs from '@/components/RegisteredSpecs.vue'
import WorkItemRows from '@/components/WorkItemRows.vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import ContentAttention from './components/ContentAttention.vue'
import ActiveJobs from './components/ActiveJobs.vue'
import { registerWorkbenchRouteReads, useWorkbenchCatalog, useWorkbenchRefreshAction } from '@/hooks/useWorkbenchReads'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { useWorkbench } from '@/hooks/useWorkbench'
import { useProjectScope } from '@/hooks/useProjectScope'
import { dateLabel, stages, type ChangeEvent } from '@/services/workbench'
import { eventDescription } from '@/services/workbench-history'
import { withSavedContentConfirmation, type WorkbenchOverview } from '@/services/workbench-read'
import { useWorkbenchOverview } from './hooks/useWorkbenchOverview'

const { projectId, projectName } = useProjectScope()
const { overview, loading, error, verification, refresh, confirmationUpdating } = useWorkbenchOverview(projectId)
const { pendingContentConfirmation } = useWorkbench()
const { busy: refreshBusy, disabled: refreshDisabled, refresh: refreshPage } = useWorkbenchRefreshAction()
const { catalog, catalogError, refreshCatalog } = useWorkbenchCatalog()
const route = useRoute()
const router = useRouter()
const ready = computed(() => !!overview.value?.projectionVersion && !!overview.value.projectCount)
const registered = computed(() => {
  const projects = new Set(catalog.value?.projects
    .filter(project => project.active && (!projectId.value || project.id === projectId.value))
    .map(project => project.id))
  return catalog.value?.specs.filter((spec) => spec.active && projects.has(spec.projectId)) ?? []
})
const showPlaceholder = computed(() =>
  loading.value && !ready.value && !registered.value.length && !error.value && overview.value?.projectCount !== 0
)
registerWorkbenchRouteReads({ busy: loading, readAt: computed(() => overview.value?.readAt), refresh })
const definitions: { id: keyof WorkbenchOverview['groups']; label: string; query: LocationQueryRaw }[] = [
  { id: 'attention', label: '进展提醒', query: { attention: 'any', progressBasis: 'effective', showClosed: 'true' } },
  { id: 'blocked', label: '需要解除阻塞', query: { status: 'blocked', progressBasis: 'effective' } },
  { id: 'doing', label: '进行中', query: { status: 'doing', progressBasis: 'effective' } },
  { id: 'source', label: '来源异常', query: { sourceProblems: 'true', progressBasis: 'effective', showClosed: 'true' } }
]
const groups = computed(() => {
  const current = overview.value
  return definitions.map(({ id, label, query }) => ({
    id, label, query,
    total: current?.groups[id]?.total ?? 0,
    items: current?.groups[id]?.items.map((item) =>
      pendingContentConfirmation(item.specId, current.revision) ? withSavedContentConfirmation(item) : item
    ) ?? []
  }))
})
const reminders = computed(() => {
  const current = overview.value
  if (!current) return {}
  const readyGroup = current.reminders.ready
  if (!confirmationUpdating.value || !readyGroup) return current.reminders
  return {
    ...current.reminders,
    ready: {
      ...readyGroup,
      items: readyGroup.items.filter((item) => !pendingContentConfirmation(item.specId, current.revision))
    }
  }
})
const focus = computed(() =>
  groups.value.find((group) => group.id === route.query.focus) ??
  groups.value.find((group) => group.total > 0) ??
  groups.value[0]!
)
const progressItems = computed(() => focus.value.items)
const recent = computed(() => overview.value?.recent ?? [])
function specList(query: LocationQueryRaw = {}) {
  return { path: '/specs', query: { ...query, project: projectId.value } }
}
const pageActionsInToolbar = useDshPageActions(() => [
  { id: 'refresh', label: refreshBusy.value ? '刷新中…' : '刷新', disabled: refreshDisabled.value, run: refreshPage },
  { id: 'projects', label: '工程管理', run: () => router.push('/projects') },
  { id: 'specs', label: projectId.value ? '工程 Spec' : '全部 Spec', primary: true, run: () => router.push(specList()) }
])
const recentSpecList = computed(() => specList({ progressBasis: 'effective', showClosed: 'true', sort: 'updatedDesc' }))
const activity = computed(() => overview.value?.activity ?? [])
function target(event: ChangeEvent) {
  const title = event.specId
    ? catalog.value?.specs.find((spec) => spec.id === event.specId)?.title
    : catalog.value?.projects.find((project) => project.id === event.projectId)?.name
  return event.lifecycleStage
    ? `${title ?? '未知记录'} · ${stages[event.lifecycleStage]}阶段`
    : (title ?? '未知记录')
}
function selectFocus(value: string | number) {
  if (typeof value === 'string' && value !== route.query.focus)
    void router.replace({ query: { ...route.query, focus: value } })
}
</script>
<template>
  <div class="workbench-home">
    <header class="home-heading">
      <div class="home-identity">
        <span class="home-brand-mark" aria-hidden="true">Y</span>
        <div class="home-heading-copy">
          <WorkbenchBreadcrumb class="home-title" title="工作台" :home="false" />
          <p class="home-meta">
            <span class="home-project-name">{{ projectId ? projectName || '所选工程' : '全部工程' }}</span>
            <RouterLink v-if="projectId" to="/workbench" class="home-panel-link">切回总览</RouterLink>
            <span v-if="overview?.readAt" class="home-read-at home-meta-detail">
              最近读取 <time :datetime="overview.readAt">{{ dateLabel(overview.readAt) }}</time>
            </span>
            <span v-if="overview?.readBasis === 'recorded'" class="home-meta-detail">本机登记与历史记录</span>
          </p>
        </div>
      </div>
      <div v-if="!pageActionsInToolbar" class="inline-actions home-actions">
        <Button class="home-refresh" type="button" variant="outline" :disabled="refreshDisabled" @click="refreshPage">
          <RefreshCw v-if="!refreshBusy" aria-hidden="true" />
          <LoadingIndicator :active="refreshBusy" />
          {{ refreshBusy ? '刷新中…' : '刷新' }}
        </Button>
        <Button as-child variant="ghost"><RouterLink to="/projects">工程管理</RouterLink></Button>
        <Button as-child><RouterLink :to="specList()">{{ projectId ? '工程 Spec' : '全部 Spec' }} <ArrowRight aria-hidden="true" /></RouterLink></Button>
      </div>
    </header>
    <Alert v-if="catalogError" class="notice warning" role="status">
      工程目录读取失败。{{ catalogError }}
      <Button type="button" variant="outline" @click="refreshCatalog()">重试</Button>
    </Alert>
    <Alert v-if="error || verification === 'failed'" role="alert" class="notice error">
      {{ error || overview?.verificationError || '工作台进度核对失败。' }}
      <span v-if="overview?.projectionVersion">{{ overview.readBasis === 'recorded' ? '当前显示上次读取的本机记录。' : '当前显示上次核实结果。' }}</span>
      <Button type="button" variant="outline" :disabled="loading" @click="refresh">重试</Button>
    </Alert>
    <p v-else-if="verification === 'stale'" class="home-verification muted" role="status">正在核对变化，当前显示上次核实结果。</p>
    <p v-else-if="!ready && !loading && !registered.length && overview?.projectCount && verification === 'pending'"
      class="home-verification muted" role="status">工作台进度待核对。</p>
    <RegisteredSpecs v-if="!ready && catalog && registered.length" :projects="catalog.projects" :specs="registered" :limit="5"
      :failed="!!error || verification === 'failed'" />
    <Empty v-if="overview?.projectCount === 0 && projectId" class="panel home-welcome">
      <EmptyHeader><EmptyTitle role="heading" aria-level="2">当前工程不可用</EmptyTitle></EmptyHeader>
      <EmptyContent><Button as-child><RouterLink to="/workbench">返回工作台总览</RouterLink></Button></EmptyContent>
    </Empty>
    <Empty v-else-if="overview?.projectCount === 0" class="panel home-welcome">
      <EmptyHeader>
        <EmptyTitle role="heading" aria-level="2">把本机 Spec 汇集到这里</EmptyTitle>
        <EmptyDescription>先登记工程，再从 Markdown 文件中选择要跟踪的 Spec。</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button as-child><RouterLink to="/projects">登记第一个工程 <ArrowRight aria-hidden="true" /></RouterLink></Button>
      </EmptyContent>
    </Empty>
    <div class="home-inbox">
      <ContentAttention v-if="ready" :reminders="reminders" :ready-refreshing="confirmationUpdating"
        :ready-refresh-failed="!!error || verification === 'failed'" :project-id="projectId" />
      <ActiveJobs :key="projectId ?? 'all'" :project-id="projectId" />
    </div>
    <LoadingRegion v-if="showPlaceholder || ready" class="home-overview" :loading="showPlaceholder" variant="cards" :rows="3" label="正在读取工作台概览…">
      <div class="home-layout">
        <section class="panel home-primary-panel progress-section" aria-labelledby="progress-heading" data-glass-surface>
          <div class="home-panel-heading">
            <div class="home-panel-title">
              <span class="home-panel-icon"><ListChecks :size="17" aria-hidden="true" /></span>
              <h2 id="progress-heading">Spec 推进</h2>
            </div>
            <RouterLink class="home-panel-link" :to="specList(focus.query)" :aria-label="`查看筛选列表 · ${focus.label}`">
              查看筛选列表 <ArrowRight :size="14" aria-hidden="true" />
            </RouterLink>
          </div>
          <Tabs class="home-tab-panel" :model-value="focus.id" activation-mode="manual" @update:model-value="selectFocus">
            <TabsList class="progress-filters home-tabs" aria-label="Spec 推进范围">
              <TabsTrigger v-for="group in groups" :key="group.id" :value="group.id">
                <span class="home-tab-label">{{ group.label }}</span>
                <Badge variant="secondary" class="tab-count">{{ group.total }}</Badge>
              </TabsTrigger>
            </TabsList>
            <TabsContent v-for="group in groups" :key="group.id" :value="group.id" class="min-w-0 home-tab-content">
              <div v-if="progressItems.length" class="home-progress-wrap">
                <WorkItemRows :items="progressItems" :caption="focus.label + ' Spec'" :refreshing="loading && !!progressItems.length" bounded />
                <p v-if="progressItems.length < focus.total" class="home-progress-more muted flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                  <span>已显示 {{ progressItems.length }} / {{ focus.total }} 个 Spec</span>
                  <RouterLink class="home-panel-link" :to="specList(focus.query)">
                    在规格管理中查看全部 {{ focus.total }} 项 <ArrowRight :size="14" aria-hidden="true" />
                  </RouterLink>
                </p>
              </div>
              <Empty v-else class="quiet-empty">
                <EmptyHeader>
                  <EmptyMedia variant="icon"><ListFilter aria-hidden="true" /></EmptyMedia>
                  <EmptyDescription>
                    {{
                      focus.id === 'attention'
                        ? '当前没有待确认或待核实事项'
                        : focus.id === 'blocked'
                          ? '当前没有阻塞事项'
                          : focus.id === 'doing'
                            ? '当前没有进行中的 Spec'
                            : overview?.readBasis === 'recorded' ? '本机记录中暂无来源异常' : '当前来源均可访问'
                    }}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </TabsContent>
          </Tabs>
        </section>
        <aside v-if="recent.length || activity.length" class="recent-panels" aria-label="近期动态">
          <section v-if="recent.length" class="panel home-primary-panel recent-panel" data-glass-surface aria-labelledby="recent-heading">
            <header class="home-panel-heading recent-primary-heading">
              <div class="home-panel-title">
                <span class="home-panel-icon"><FileClock :size="17" aria-hidden="true" /></span>
                <h2 id="recent-heading">最近更新的规格</h2>
              </div>
            </header>
            <div class="scroll-frame">
              <div v-scroll-edges.frame class="workbench-scroll recent-scroll" tabindex="0" role="region" aria-labelledby="recent-heading">
                <ul class="compact-records">
                  <li v-for="spec in recent" :key="spec.id">
                    <RouterLink
                      class="home-recent-link"
                      :to="{ path: `/specs/${spec.id}`, query: { return: route.fullPath } }"
                    >
                      <div class="home-recent-copy">
                        <span class="home-recent-title">{{ spec.title }}</span>
                        <time :datetime="spec.updatedAt">{{ dateLabel(spec.updatedAt) }}</time>
                      </div>
                      <ChevronRight :size="14" aria-hidden="true" />
                    </RouterLink>
                  </li>
                </ul>
              </div>
            </div>
            <RouterLink v-if="overview && recent.length < overview.activeSpecCount" :to="recentSpecList" class="home-panel-link recent-list-link">
              查看完整规格列表 <ArrowRight :size="14" aria-hidden="true" />
            </RouterLink>
          </section>
          <section v-if="activity.length" class="panel recent-panel" data-glass-surface aria-labelledby="activity-heading">
            <header class="recent-heading">
              <History :size="15" aria-hidden="true" />
              <h2 id="activity-heading">最近操作</h2>
            </header>
            <div class="scroll-frame">
              <div v-scroll-edges.frame class="workbench-scroll recent-scroll" tabindex="0" role="region" aria-labelledby="activity-heading">
                <ol class="compact-records activity-records">
                  <li v-for="event in activity" :key="event.id">
                    <RouterLink
                      class="home-recent-link"
                      :to="{
                        path: event.specId ? `/specs/${event.specId}` : `/projects/${event.projectId}`,
                        query: { return: route.fullPath }
                      }"
                    >
                      <div class="home-recent-copy">
                        <span class="home-recent-title">{{ target(event) }}</span>
                        <span class="record-meta">
                          <span>{{ eventDescription(event) }}</span>
                          <time :datetime="event.at">{{ dateLabel(event.at) }}</time>
                        </span>
                      </div>
                      <ChevronRight :size="14" aria-hidden="true" />
                    </RouterLink>
                  </li>
                </ol>
              </div>
            </div>
          </section>
        </aside>
      </div>
    </LoadingRegion>
  </div>
</template>
<style scoped>
.workbench-home {
  container: workbench-home / inline-size;
  --home-gap: clamp(12px, 1.3cqi, 22px);
  --home-gutter: clamp(12px, 1.4cqi, 20px);
  --home-table-header-size: 34px;
  --home-panel-height: calc((100dvh - 13rem - 40px) / 2);
  --home-jobs-limit: clamp(108px, 20dvh, 260px);
  --home-activity-limit: clamp(104px, 17dvh, 228px);
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-inline-size: 0;
  min-block-size: 0;
  padding-block: 4px 12px;
}
.home-heading {
  display: grid;
  flex: none;
  grid-template-columns: minmax(0, 1fr);
  align-items: center;
  gap: 14px 24px;
  margin-block-end: var(--home-gap);
}
.home-identity {
  display: flex;
  align-items: center;
  gap: 12px;
  min-inline-size: 0;
}
.home-heading-copy { min-inline-size: 0; }
.home-brand-mark {
  display: grid;
  flex: none;
  inline-size: clamp(36px, 4cqi, 48px);
  aspect-ratio: 1;
  place-items: center;
  border-radius: var(--brand-border-radius-lg);
  background: var(--yss-colors-text-title);
  color: var(--brand-color-bg-container);
  font-size: 18px;
  font-weight: 700;
}
.home-title :deep(.breadcrumb-heading) {
  font-size: clamp(1.4rem, 1.15rem + .65cqi, 1.85rem);
  line-height: 1.2;
}
.home-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin-block-start: 6px;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
.home-project-name {
  min-inline-size: 0;
  overflow-wrap: anywhere;
  color: var(--yss-colors-text-title);
  font-weight: 600;
}
.home-meta-detail {
  padding-inline-start: 8px;
  border-inline-start: 1px solid var(--yss-colors-border-control);
  overflow-wrap: anywhere;
}
.home-read-at time { font-variant-numeric: tabular-nums; }
.home-actions { flex-wrap: wrap; gap: 6px; }
.home-actions [data-slot='button'] { padding-inline: 10px; justify-content: center; }
.home-actions .home-refresh { min-inline-size: 88px; }
.home-verification {
  margin-block: 0 12px;
  font-size: 12px;
}
.home-welcome {
  gap: 16px;
  padding: 28px 16px;
  margin-block-end: 16px;
}
.home-inbox,
.home-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--home-gap);
}
.home-overview { flex: none; }
.workbench-home :deep(.home-primary-panel) {
  display: flex;
  flex-direction: column;
  block-size: clamp(var(--home-panel-min, 18rem), var(--home-panel-height), 34rem);
  overflow: clip;
}
:deep(.home-primary-panel .home-tab-panel),
:deep(.home-primary-panel [data-slot='tabs-content'][data-state='active']),
:deep(.home-primary-panel .scroll-frame),
.home-progress-wrap {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  min-block-size: 0;
}
:deep(.home-primary-panel .home-panel-heading),
:deep(.home-primary-panel .home-tabs),
.home-progress-more {
  flex: none;
}
.home-inbox,
.home-layout { align-items: start; }
.home-inbox { margin-block-end: var(--home-gap); }
.home-inbox > :deep(section) {
  min-inline-size: 0;
  margin-block: 0;
}
.home-inbox > :deep(.home-status),
.home-inbox:has(> .home-status + .home-status) {
  border: 1px solid var(--workbench-glass-edge);
  border-radius: var(--brand-border-radius-lg);
  background: var(--workbench-glass-pane);
  box-shadow: var(--workbench-glass-panel-shadow);
}
.home-inbox:has(> .home-status + .home-status) { gap: 0; }
.home-inbox:has(> .home-status + .home-status) > :deep(.home-status) {
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}
.home-inbox :deep(.home-status-row) {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 10px var(--home-gutter);
  min-block-size: 64px;
}
.home-inbox:has(> .home-status + .home-status) > :deep(.home-status + .home-status) {
  border-block-start: 1px solid var(--yss-colors-border);
}
.home-inbox :deep(.home-status-icon) {
  box-sizing: content-box;
  inline-size: 16px;
  block-size: 16px;
  padding: 6px;
  border-radius: var(--brand-border-radius);
  color: var(--yss-color-primary-control-active);
  background: var(--yss-colors-primary-bg);
}
.home-inbox :deep(.home-status-copy) {
  min-inline-size: 0;
  overflow-wrap: anywhere;
}
.home-inbox :deep(.home-status-copy h2) { font-size: 14px; }
.home-inbox :deep(.home-status-copy p) {
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
:deep(.home-panel-link),
.home-inbox :deep(.home-status-link) {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-block-size: 32px;
  padding-inline: 7px;
  border-radius: var(--brand-border-radius-sm);
  color: var(--yss-color-primary-control-active);
  font-size: 12px;
}
.home-meta :deep(.home-panel-link) { min-block-size: 26px; padding-inline: 4px; }
:deep(.home-panel-link) svg,
.home-inbox :deep(.home-status-link svg) {
  flex: none;
  inline-size: 14px;
  block-size: 14px;
}
.progress-section {
  container: home-progress / inline-size;
  min-inline-size: 0;
}
:deep(.home-panel-heading) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  padding: 10px var(--home-gutter) 4px;
}
:deep(.home-panel-title) {
  display: flex;
  align-items: center;
  min-inline-size: 0;
  gap: 8px;
}
:deep(.home-panel-icon) {
  display: grid;
  place-items: center;
  inline-size: 30px;
  block-size: 30px;
  flex: none;
  border-radius: var(--brand-border-radius);
  color: var(--yss-color-primary-control-active);
  background: var(--yss-colors-primary-bg);
}
:deep(.home-panel-heading) h2 { color: var(--yss-colors-text-title); font-size: 16px; }
.workbench-home :deep(.home-tab-panel) { gap: 0; }
.workbench-home :deep(.home-tabs) {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-start;
  inline-size: 100%;
  block-size: auto;
  gap: 5px;
  padding: 4px var(--home-gutter) 7px;
  border-block-end: 1px solid var(--yss-colors-border);
  border-radius: 0;
  background: transparent;
}
.workbench-home :deep(.home-tabs [data-slot='tabs-trigger']) {
  flex: 0 0 auto;
  max-inline-size: 100%;
  min-block-size: 32px;
  block-size: auto;
  padding-inline: 9px;
  white-space: normal;
  overflow-wrap: anywhere;
}
.workbench-home :deep(.home-tabs [aria-selected='true']) {
  color: var(--yss-color-primary-control-active);
  background-color: var(--yss-colors-primary-bg);
  border-color: color-mix(in srgb, currentColor 16%, transparent);
  box-shadow: none;
}
.workbench-home :deep(.home-tabs [aria-selected='true'] .tab-count) {
  color: inherit;
  background-color: var(--brand-color-bg-container);
}
.workbench-home :deep(.home-tab-panel > [data-slot='tabs-content']:focus-visible) { outline-offset: -2px; }
.workbench-home :deep(.tab-count) {
  flex: none;
  min-inline-size: 20px;
  font-variant-numeric: tabular-nums;
}
.home-tab-label { min-inline-size: 0; }
.workbench-home :deep(.spec-table thead th) {
  block-size: var(--home-table-header-size);
  padding-inline: 12px;
  background: var(--brand-color-bg-layout);
  border-block-end: 1px solid var(--yss-colors-border);
  font-weight: 600;
}
.workbench-home :deep(.spec-table tbody :is(th[scope='row'], td)) {
  block-size: 44px;
  padding: 7px 12px;
  background: var(--brand-color-bg-elevated);
  border-block-end: 1px solid var(--yss-colors-border);
  line-height: 1.45;
}
.workbench-home :deep(.spec-table tbody tr:last-child > *) { border-block-end: 0; }
.workbench-home :deep(.spec-table tbody tr:focus-within > *) { background: var(--brand-color-bg-layout); }
.home-inbox :deep(.scroll-frame) { --scroll-edge-top: var(--home-table-header-size); }
.home-inbox :deep(.table-scroll-capped tr > :first-child) {
  position: sticky;
  inset-inline-start: 0;
  z-index: 1;
}
.home-inbox :deep(.table-scroll-capped thead tr > :first-child) { z-index: 3; }
.home-inbox :deep([data-scroll-left='true'] .spec-table tr > :first-child) {
  box-shadow: inset -1px 0 var(--yss-colors-border);
}
.home-inbox :deep(.spec-table a:is(:hover, :focus-visible)) {
  color: var(--yss-color-primary-control-active);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.progress-section :deep(.work-items-scroll) {
  min-block-size: 0;
  scroll-padding-block-start: var(--home-table-header-size);
}
.progress-section :deep(.work-items-frame[data-scroll-top='true']) { --_st: 0; }
.progress-section :deep(.work-items-frame[data-scroll-left='true']) { --_sl: 0; }
.progress-section :deep(.work-items) {
  min-inline-size: 660px;
  table-layout: fixed;
}
.progress-section :deep(.work-items thead th:nth-child(1)) { inline-size: 32%; }
.progress-section :deep(.work-items thead th:nth-child(2)) { inline-size: 13%; }
.progress-section :deep(.work-items thead th:nth-child(3)) { inline-size: 17%; }
.progress-section :deep(.work-items thead th:last-child) { inline-size: 138px; }
.progress-section :deep(.work-items-frame[data-scroll-left='true'] .work-items tr > :first-child) {
  box-shadow: inset -1px 0 var(--yss-colors-border);
}
.progress-section :deep(.work-items .item-title > a:first-child) {
  color: var(--brand-color-text);
  font-weight: 600;
}
.progress-section :deep(.work-items .item-title > a:first-child:is(:hover, :focus-visible)) {
  color: var(--yss-color-primary-control-active);
}
.progress-section :deep(.work-items .item-path) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.progress-section :deep(.work-items .reconfirm-link) { margin-block-start: 0; }
.progress-section :deep(.work-items .item-updated time) { font-variant-numeric: tabular-nums; }
.progress-section :deep(.work-items .row-open) { margin-block-start: 4px; }
.quiet-empty {
  flex: 1;
  min-block-size: 0;
  overflow: auto;
  border: 0;
  padding: 20px var(--home-gutter);
}
.quiet-empty :deep([data-slot='empty-icon']) {
  margin-block-end: 2px;
  color: var(--yss-color-primary-control-active);
  background: var(--yss-colors-primary-bg);
}
.recent-panels {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: start;
  gap: var(--home-gap);
}
.recent-panel { min-inline-size: 0; }
.recent-primary-heading {
  padding-block-end: 9px;
  border-block-end: 1px solid var(--yss-colors-border);
}
.recent-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px var(--home-gutter) 10px;
  border-block-end: 1px solid var(--yss-colors-border);
}
.recent-heading svg { flex: none; color: var(--brand-color-text-secondary); }
.recent-heading h2 { font-size: 14px; }
.recent-list-link {
  flex: none;
  align-self: flex-start;
  margin: 4px calc(var(--home-gutter) - 7px);
}
.recent-scroll {
  min-block-size: 0;
  max-block-size: var(--home-activity-limit);
  overflow-y: auto;
  scroll-padding-block: 3px;
}
.home-primary-panel .recent-scroll {
  flex: 1;
  max-block-size: none;
}
.recent-scroll:focus-visible { outline-offset: -2px; }
.compact-records {
  list-style: none;
  margin: 0;
  padding: 0 max(6px, calc(var(--home-gutter) - 6px));
}
.compact-records li + li { border-block-start: 1px solid var(--yss-colors-border); }
.recent-panel:has(.recent-list-link) > .scroll-frame { border-block-end: 1px solid var(--yss-colors-border); }
.home-recent-link {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  min-block-size: 44px;
  margin-block: 3px;
  padding: 7px 8px;
  border-radius: var(--brand-border-radius);
}
.home-recent-copy {
  display: grid;
  min-inline-size: 0;
  gap: 3px;
  overflow-wrap: anywhere;
}
.home-recent-title {
  font-weight: 600;
  color: var(--yss-colors-text-title);
}
.home-recent-link svg { color: var(--brand-color-text-secondary); }
.home-recent-link:focus-visible,
:deep(.home-panel-link:focus-visible),
.home-inbox :deep(.home-status-link:focus-visible) {
  outline-offset: 1px;
  background: var(--yss-colors-primary-bg);
}
.compact-records time,
.record-meta {
  color: var(--brand-color-text-secondary);
  font-size: 11px;
}
.compact-records time { font-variant-numeric: tabular-nums; }
.record-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
}
@media (hover: hover) {
  .home-recent-link:hover,
  :deep(.home-panel-link:hover),
  .home-inbox :deep(.home-status-link:hover),
  .workbench-home :deep(.home-tabs [aria-selected='false']:hover) {
    background-color: var(--yss-colors-primary-bg);
  }
  .home-recent-link:hover .home-recent-title { color: var(--yss-color-primary-control-active); }
}
@media (prefers-reduced-motion: no-preference) {
  .home-recent-link,
  :deep(.home-panel-link),
  .home-inbox :deep(.home-status-link),
  .workbench-home :deep(.home-tabs [data-slot='tabs-trigger']) {
    transition: background-color var(--workbench-motion-fast) ease, color var(--workbench-motion-fast) ease;
  }
}
@container workbench-home (inline-size >= 680px) {
  .home-inbox:has(> .home-status + .home-status),
  .recent-panels:has(> .recent-panel + .recent-panel) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .home-inbox:has(> .home-status + .home-status) > :deep(.home-status + .home-status) {
    border-block-start: none;
    border-inline-start: 1px solid var(--yss-colors-border);
  }
}
@container workbench-home (inline-size >= 760px) {
  .home-heading { grid-template-columns: minmax(0, 1fr) auto; }
}
@container workbench-home (inline-size >= 1040px) {
  .home-layout:has(.recent-panels) {
    grid-template-columns: minmax(0, 1fr) clamp(252px, 26%, 384px);
  }
  .recent-panels:has(> .recent-panel + .recent-panel) { grid-template-columns: minmax(0, 1fr); }
}
@container workbench-home (inline-size >= 1420px) {
  .home-inbox:has(> .content-attention):has(> .active-jobs-panel) {
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
  }
}
@container home-progress (inline-size < 660px) {
  .progress-section :deep(.work-items thead th:first-child) { inline-size: 164px; }
}
@container home-progress (440px <= inline-size < 660px) {
  .progress-section :deep(.work-items-scroll) { scroll-padding-inline-start: 164px; }
}
@container workbench-home (inline-size < 476px) {
  .home-inbox,
  .home-layout { --home-panel-min: 25rem; }
  .home-meta-detail { padding-inline-start: 0; border-inline-start: 0; }
  .home-actions [data-slot='button'] { flex: 1 0 auto; }
  .workbench-home :deep(.attention-filters) {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .workbench-home :deep(.home-tabs [data-slot='tabs-trigger']) {
    min-inline-size: 0;
    padding-inline: 7px;
    gap: 4px;
    text-align: start;
  }
}
@container workbench-home (inline-size < 385px) {
  .home-inbox,
  .home-layout { --home-panel-min: 31rem; }
  .workbench-home :deep(.attention-filters) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container workbench-home (inline-size < 280px) {
  .home-inbox :deep(.home-status-row) {
    grid-template-columns: auto minmax(0, 1fr);
    row-gap: 0;
  }
  .home-inbox :deep(.home-status-link) {
    grid-column: 2;
    justify-self: start;
  }
}
@container workbench-home (inline-size < 440px) {
  .home-inbox :deep(.table-scroll-capped tr > :first-child) { inset-inline-start: auto; }
  .home-inbox :deep([data-scroll-left='true'] .spec-table tr > :first-child) { box-shadow: none; }
}
@container home-progress (inline-size < 440px) {
  .progress-section :deep(.work-items tr > :first-child) { inset-inline-start: auto; }
  .progress-section :deep(.work-items-frame[data-scroll-left='true'] .work-items tr > :first-child) { box-shadow: none; }
  .progress-section :deep(.progress-filters) {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (width < 720px) {
  .workbench-home :deep(.home-tabs [data-slot='tabs-trigger']),
  :deep(.home-panel-link),
  .home-inbox :deep(.home-status-link) {
    min-block-size: var(--yss-control-min-height);
  }
  .workbench-home :deep(.spec-table thead th),
  .workbench-home :deep(.spec-table tbody :is(th[scope='row'], td)) {
    padding-inline: 8px;
  }
}
@media (height < 680px) {
  .home-heading { gap: 8px 24px; }
  .home-inbox :deep(.home-status-row) { min-block-size: 56px; }
  :deep(.home-panel-heading) { padding-block-start: 8px; }
}
@media (forced-colors: active) {
  .workbench-home :deep(.home-tabs [aria-selected='true']) { border-color: Highlight; }
}
</style>
