<script setup lang="ts">
import SpecSyncStatus from '@/components/SpecSyncStatus.vue'
import { provideSpecSync } from '@/hooks/useSpecSync'
import { computed, watch } from 'vue'
import { useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import { useRoute, useRouter, type LocationQueryRaw } from 'vue-router'
import { ArrowRight, ListChecks, ListFilter, RefreshCw } from '@lucide/vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import RegisteredSpecs from '@/components/RegisteredSpecs.vue'
import WorkItemRows from '@/components/WorkItemRows.vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import WorkbenchRailIcon from '@/components/WorkbenchRailIcon.vue'
import RunningAndRecentPanel from './components/RunningAndRecentPanel.vue'
import UnifiedInbox from './components/UnifiedInbox.vue'
import WorkbenchSkeleton from './components/WorkbenchSkeleton.vue'
import { registerWorkbenchRouteReads, useWorkbenchCatalog, useWorkbenchRefreshAction } from '@/hooks/useWorkbenchReads'
import { useDelayedBusy } from '@/hooks/useDelayedBusy'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { useWorkbench } from '@/hooks/useWorkbench'
import { useWorkbenchHomeSummary } from '@/hooks/useWorkbenchHomeSummary'
import { useProjectScope } from '@/hooks/useProjectScope'
import { dateLabel, defaultWorkQuery } from '@/services/workbench'
import { withSavedContentConfirmation, type WorkbenchOverview } from '@/services/workbench-read'
import { useWorkbenchOverview } from './hooks/useWorkbenchOverview'

const { projectId, projectName } = useProjectScope()
const { overview, loading, error, verification, reload: refreshOverview, confirmationUpdating } = useWorkbenchOverview(projectId)
const {
  summary: homeSummary,
  loading: homeSummaryLoading,
  error: homeSummaryError,
  refresh: refreshHomeSummary,
  reload: reloadHomeSummary,
} = useWorkbenchHomeSummary(projectId)
const route = useRoute()
const { selectedHomeId, homeSyncIds, homeLabel, homeIssue, refreshHomes, loading: homeLoading } = useWorkbenchHomes()
const syncHome = computed(() => route.query.scope !== 'all' && selectedHomeId.value)
watch(syncHome, id => { if (id) void refreshHomes() }, { immediate: true })
const syncIssue = computed(() => {
  if (!syncHome.value) return ''
  if (homeLoading.value) return '正在读取 Home'
  if (homeIssue.value) return homeIssue.value
  const ids = homeSyncIds.value
  return !ids?.length || (projectId.value && !ids.includes(projectId.value)) ? '当前 Home 内无匹配工程' : ''
})
const sync = provideSpecSync(() => {
  const projectIds = projectId.value ? [projectId.value] : undefined
  if (syncHome.value) {
    if (syncIssue.value) return
    return { kind: 'home', homeId: syncHome.value, projectIds: projectIds ?? homeSyncIds.value }
  }
  return projectIds ? { kind: 'projects', projectIds } : { kind: 'all' }
}, () => Promise.all([refreshOverview(), reloadHomeSummary()]))
const refresh = () => sync.refresh()
const { pendingContentConfirmation, expired } = useWorkbench()
const { busy: refreshBusy, disabled: refreshDisabled, refresh: refreshPage } = useWorkbenchRefreshAction()
const { catalog, catalogError, refreshCatalog } = useWorkbenchCatalog()
const router = useRouter()
const ready = computed(() => !!overview.value?.projectionVersion && !!overview.value.projectCount)
const hasFailed = computed(() => !!error.value || verification.value === 'failed')
const isEmpty = computed(() => overview.value?.projectCount === 0)
const hasHomeAiContent = computed(() => {
  const s = homeSummary.value
  if (!s) return false
  return (s.aiAttention.undismissedTotal ?? s.aiAttention.total) > 0
    || s.running.total > 0
    || s.running.worktrees.occupied > 0
    || s.running.worktrees.candidateCount > 0
    || s.running.worktrees.attentionCount > 0
})
const registered = computed(() => {
  const projects = new Set(catalog.value?.projects
    .filter(project => project.active && (!projectId.value || project.id === projectId.value))
    .map(project => project.id))
  return catalog.value?.specs.filter((spec) => spec.active && projects.has(spec.projectId)) ?? []
})
const showSkeleton = computed(() =>
  !expired.value &&
  !ready.value &&
  !isEmpty.value &&
  !hasFailed.value &&
  (loading.value || !overview.value || verification.value === 'pending')
)
const announceSkeleton = useDelayedBusy(showSkeleton, () => 150)
function hideLeavingSkeleton(element: Element) {
  element.setAttribute('aria-hidden', 'true')
}
registerWorkbenchRouteReads({
  sync: true,
  busy: computed(() => loading.value || homeSummaryLoading.value || sync.busy.value),
  readAt: computed(() => overview.value?.readAt ?? homeSummary.value?.generatedAt),
  refresh,
})
const definitions: { id: keyof WorkbenchOverview['groups']; label: string; query: LocationQueryRaw }[] = [
  { id: 'doing', label: '进行中', query: { status: 'doing', progressBasis: 'effective' } },
  { id: 'exploring', label: '探索中', query: { status: 'todo', progressBasis: 'effective' } },
  { id: 'completed', label: '已完成', query: { status: 'done', progressBasis: 'effective', showClosed: 'true' } },
  { id: 'blocked', label: '有阻塞', query: { status: 'blocked', progressBasis: 'effective' } },
  { id: 'attention', label: '待核实', query: { attention: 'any', progressBasis: 'effective', showClosed: 'true' } },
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
  const items = readyGroup.items.filter((item) => !pendingContentConfirmation(item.specId, current.revision))
  const removed = readyGroup.items.length - items.length
  return {
    ...current.reminders,
    ready: {
      ...readyGroup,
      items,
      total: readyGroup.total - removed,
      specTotal: readyGroup.specTotal - removed
    }
  }
})
const specReminderTotal = computed(() =>
  Object.values(reminders.value).reduce((sum, group) => sum + (group?.total ?? 0), 0),
)
const showTopHomeSummaryError = computed(() =>
  Boolean(homeSummaryError.value && !expired.value && (!ready.value || specReminderTotal.value > 0 || confirmationUpdating.value)),
)
const focus = computed(() =>
  groups.value.find((group) => group.id === route.query.focus) ??
  groups.value.find((group) => group.total > 0) ??
  groups.value[0]!
)
const progressItems = computed(() => focus.value.items)
const registrationQuery = computed(() => {
  const scope = focus.value.id
  if (scope !== 'source' && scope !== 'attention') return
  return {
    ...defaultWorkQuery(), projectIds: projectId.value ? [projectId.value] : [], includeClosed: true,
    sourceProblemsOnly: scope === 'source', attention: scope === 'attention' ? ['any'] : []
  }
})
const recent = computed(() => overview.value?.groups.completed?.items ?? [])
function specList(query: LocationQueryRaw = {}) {
  return { path: '/specs', query: { ...query, project: projectId.value, scope: route.query.scope } }
}
const pageActionsInToolbar = useDshPageActions(() => [
  { id: 'refresh', label: refreshBusy.value ? '刷新中…' : '刷新', disabled: refreshDisabled.value, run: refreshPage },
  { id: 'projects', label: '工程管理', run: () => router.push('/projects') },
  { id: 'specs', label: projectId.value ? '工程 Spec' : '全部 Spec', primary: true, run: () => router.push(specList()) }
])
const recentSpecList = computed(() => specList({ status: 'done', progressBasis: 'effective', showClosed: 'true', sort: 'updatedDesc' }))
function selectFocus(value: string | number) {
  if (typeof value === 'string' && value !== route.query.focus)
    void router.replace({ query: { ...route.query, focus: value } })
}
</script>
<template>
  <div class="workbench-home">
    <header class="home-heading">
      <div class="home-identity">
        <WorkbenchRailIcon name="workbench" class="home-brand-mark" />
        <div class="home-heading-copy">
          <WorkbenchBreadcrumb class="home-title" title="工作台" :home="false" />
          <p class="home-meta">
            <span class="home-project-name">{{ projectId ? projectName || '所选工程' : '全部工程' }}</span>
            <RouterLink v-if="projectId" to="/workbench" class="home-panel-link">切回总览</RouterLink>
            <span v-if="showSkeleton" class="home-meta-detail home-meta-skeleton" aria-hidden="true">
              <Skeleton class="home-meta-skeleton-bar" />
            </span>
            <template v-else>
              <span v-if="overview?.readAt" class="home-read-at home-meta-detail">
                最近读取 <time :datetime="overview.readAt">{{ dateLabel(overview.readAt) }}</time>
              </span>
              <template v-if="syncHome">
                <span class="home-meta-detail">{{ syncIssue || '同步范围 · ' + homeLabel }}</span>
                <RouterLink :to="{ query: { ...route.query, scope: 'all' } }" class="home-panel-link">取消 Home 限定</RouterLink>
              </template>
              <SpecSyncStatus />
            </template>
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
    <Alert v-if="showTopHomeSummaryError" class="notice warning" role="status">
      AI 协同与运行态摘要读取失败。{{ homeSummaryError }}
      <Button type="button" variant="outline" :disabled="homeSummaryLoading" @click="refreshHomeSummary()">重试</Button>
    </Alert>
    <Alert v-if="hasFailed" role="alert" class="notice error">
      {{ error || overview?.verificationError || '工作台进度核对失败。' }}
      <span v-if="overview?.projectionVersion">{{ overview.readBasis === 'recorded' ? '当前显示上次读取的本机记录。' : '当前显示上次核实结果。' }}</span>
      <Button type="button" variant="outline" :disabled="loading" @click="refresh">重试</Button>
    </Alert>
    <p v-else-if="ready && verification === 'stale'" class="home-verification muted" role="status">正在核对变化，当前显示上次核实结果。</p>
    <p v-else-if="!ready && !showSkeleton && !isEmpty && !expired && overview?.projectCount"
      class="home-verification muted" role="status">工作台进度待核对。</p>
    <RegisteredSpecs v-if="!ready && hasFailed && catalog && registered.length" :projects="catalog.projects" :specs="registered" :limit="5"
      failed />
    <Empty v-if="isEmpty && projectId" class="panel home-welcome">
      <EmptyHeader><EmptyTitle role="heading" aria-level="2">当前工程不可用</EmptyTitle></EmptyHeader>
      <EmptyContent><Button as-child><RouterLink to="/workbench">返回工作台总览</RouterLink></Button></EmptyContent>
    </Empty>
    <Empty v-else-if="isEmpty" class="panel home-welcome">
      <EmptyHeader>
        <EmptyTitle role="heading" aria-level="2">把本机 Spec 汇集到这里</EmptyTitle>
        <EmptyDescription>先登记工程，再从 Markdown 文件中选择要跟踪的 Spec。</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button as-child><RouterLink to="/projects">登记第一个工程 <ArrowRight aria-hidden="true" /></RouterLink></Button>
      </EmptyContent>
    </Empty>
    <p class="sr-only" role="status">{{ announceSkeleton ? '正在读取工作台概览…' : '' }}</p>
    <div v-if="!ready && !showSkeleton && !expired && hasHomeAiContent" class="home-datasets home-ai-fallback">
      <div class="home-inbox">
        <UnifiedInbox
          :reminders="reminders"
          :ai-attention="homeSummary?.aiAttention"
          :ai-loaded="!!homeSummary"
          :ai-loading="homeSummaryLoading"
          :ai-error="homeSummaryError"
          :ready-refreshing="confirmationUpdating"
          :ready-refresh-failed="hasFailed"
          :project-id="projectId"
          @retry-ai="refreshHomeSummary()"
        />
      </div>
      <RunningAndRecentPanel
        :running="homeSummary?.running"
        :recent="recent"
        :completed-count="overview?.groups.completed?.total"
        :recent-spec-list="recentSpecList"
      />
    </div>
    <div v-if="showSkeleton || ready" class="home-stage" :aria-busy="showSkeleton">
      <Transition name="home-skeleton-fade" @before-leave="hideLeavingSkeleton">
        <WorkbenchSkeleton v-if="showSkeleton" class="home-skeleton-layer" />
      </Transition>
      <div v-if="ready" class="home-datasets">
        <div class="home-inbox">
          <UnifiedInbox
            :reminders="reminders"
            :ai-attention="homeSummary?.aiAttention"
            :ai-loaded="!!homeSummary"
            :ai-loading="homeSummaryLoading"
            :ai-error="homeSummaryError"
            :ready-refreshing="confirmationUpdating"
            :ready-refresh-failed="hasFailed"
            :project-id="projectId"
            @retry-ai="refreshHomeSummary()"
          />
        </div>
        <div class="home-overview">
          <div class="home-layout">
          <section class="panel home-primary-panel progress-section" aria-labelledby="progress-heading" data-glass-surface>
            <div class="home-panel-heading">
              <div class="home-panel-title">
                <span class="home-panel-icon"><ListChecks :size="17" aria-hidden="true" /></span>
                <h2 id="progress-heading">Spec 推进</h2>
              </div>
              <div class="progress-heading-links">
                <RouterLink class="home-panel-link" :to="specList({ view: 'clauses' })">
                  FR/AC 条款
                </RouterLink>
                <RouterLink class="home-panel-link" :to="specList({ view: 'portfolio' })">
                  态势问答
                </RouterLink>
                <RouterLink class="home-panel-link" :to="specList(focus.query)" :aria-label="`查看筛选列表 · ${focus.label}`">
                  查看筛选列表 <ArrowRight :size="14" aria-hidden="true" />
                </RouterLink>
              </div>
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
                  <WorkItemRows :items="progressItems" :registration-query="registrationQuery" :registration-disabled="confirmationUpdating"
                    :caption="focus.label + ' Spec'" :refreshing="loading && !!progressItems.length" bounded />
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
                              : focus.id === 'completed' ? '暂无已完成的 Spec'
                                : focus.id === 'exploring' ? '暂无探索中的 Spec' : '当前没有来源异常'
                      }}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </TabsContent>
            </Tabs>
            <footer class="home-panel-footer">
              <RouterLink class="home-panel-link" :to="specList(focus.total > 0 ? focus.query : {})">
                {{ focus.total > 0 ? '查看完整列表' : '查看完整规格列表' }} <ArrowRight :size="14" aria-hidden="true" />
              </RouterLink>
              <span v-if="focus.total > 0" class="home-panel-footer-count muted">
                {{ progressItems.length < focus.total ? `已显示 ${progressItems.length} / ${focus.total} 个 Spec` : `共 ${focus.total} 个 Spec` }}
              </span>
            </footer>
          </section>
          <RunningAndRecentPanel
            :running="homeSummary?.running"
            :recent="recent"
            :completed-count="overview?.groups.completed?.total"
            :recent-spec-list="recentSpecList"
          />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
<style scoped>
.workbench-home {
  container: workbench-home / inline-size;
  --home-gap: clamp(12px, 1.3cqi, 22px);
  --home-gutter: clamp(12px, 1.4cqi, 20px);
  --home-table-header-size: 34px;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-inline-size: 0;
  min-block-size: 0;
  padding-block-end: 12px;
}
.home-heading {
  display: grid;
  flex: none;
  grid-template-columns: minmax(0, 1fr);
  align-items: center;
  gap: 6px 16px;
  margin-block-end: 10px;
}
.home-identity {
  display: flex;
  align-items: center;
  gap: 8px;
  min-inline-size: 0;
}
.home-brand-mark {
  --workbench-rail-icon-size: 42px;
  --workbench-rail-glyph-size: 1em;
}
.home-heading-copy {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 12px;
  min-inline-size: 0;
}
.home-title :deep(.breadcrumb-heading) {
  font-size: 1.25rem;
  line-height: 1.2;
}
.home-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  min-inline-size: 0;
  gap: 2px 8px;
  margin: 0;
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
.home-meta-skeleton {
  display: inline-flex;
  align-items: center;
}
.home-meta-skeleton-bar {
  inline-size: 132px;
  block-size: 12px;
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
.home-stage {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-inline-size: 0;
  min-block-size: 0;
}
.home-skeleton-fade-leave-active {
  position: absolute;
  inset: 0 0 auto;
  z-index: 2;
  pointer-events: none;
}
.home-skeleton-fade-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: no-preference) {
  .home-skeleton-fade-leave-active {
    transition: opacity 150ms ease-out;
  }
  .home-stage:has(> .home-skeleton-fade-leave-active) > .home-datasets {
    animation: home-datasets-in 150ms var(--workbench-motion-ease);
  }
}
@keyframes home-datasets-in {
  from { opacity: .68; }
}
.home-datasets {
  --home-panel-minimum: 20rem;
  --home-panel-min: calc(var(--home-panel-minimum) + var(--home-reminder-space, 0px));
}
.home-datasets:has(.reminder-help-copy[data-state='open']) {
  --home-reminder-space: 5rem;
}
.home-overview {
  display: flex;
  flex: none;
  flex-direction: column;
  min-inline-size: 0;
  min-block-size: 0;
}
.workbench-home :deep(.home-primary-panel) {
  display: flex;
  flex-direction: column;
  block-size: max(var(--home-panel-min), 48dvh);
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
:deep(.home-primary-panel .home-panel-footer) {
  flex: none;
}
:deep(.home-panel-footer) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  padding: 4px var(--home-gutter);
  border-block-start: 1px solid var(--yss-colors-border);
}
:deep(.home-panel-footer) > .home-panel-link {
  margin-inline-start: -7px;
}
:deep(.home-panel-footer-count) {
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.home-inbox,
.home-layout { align-items: start; }
.home-inbox { margin-block-end: var(--home-gap); }
.home-inbox > :deep(section) {
  min-inline-size: 0;
  margin-block: 0;
}
.home-inbox > :deep(.home-status) {
  border: 1px solid var(--workbench-glass-edge);
  border-radius: var(--brand-border-radius-lg);
  background: var(--workbench-glass-pane);
  box-shadow: var(--workbench-glass-panel-shadow);
}
.home-inbox :deep(.home-status-row) {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 10px var(--home-gutter);
  min-block-size: 64px;
}
.progress-heading-links {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 6px;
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
:deep(.recent-panel) { min-inline-size: 0; }
:deep(.recent-scroll) {
  flex: 1;
  min-block-size: 0;
  overflow-y: auto;
  scroll-padding-block: 3px;
}
:deep(.recent-scroll:focus-visible) { outline-offset: -2px; }
:deep(.compact-records) {
  list-style: none;
  margin: 0;
  padding: 0 max(6px, calc(var(--home-gutter) - 6px));
}
:deep(.compact-records li + li) { border-block-start: 1px solid var(--yss-colors-border); }
:deep(.home-recent-link) {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  min-block-size: 44px;
  margin-block: 3px;
  padding: 7px 8px;
  border-radius: var(--brand-border-radius);
}
:deep(.home-recent-copy) {
  display: grid;
  min-inline-size: 0;
  gap: 3px;
  overflow-wrap: anywhere;
}
:deep(.home-recent-title) {
  font-weight: 600;
  color: var(--yss-colors-text-title);
}
:deep(.home-recent-link svg) { color: var(--brand-color-text-secondary); }
:deep(.home-recent-link:focus-visible),
:deep(.home-panel-link:focus-visible),
.home-inbox :deep(.home-status-link:focus-visible) {
  outline-offset: 1px;
  background: var(--yss-colors-primary-bg);
}
:deep(.compact-records time) {
  color: var(--brand-color-text-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
@media (hover: hover) {
  :deep(.home-recent-link:hover),
  :deep(.home-panel-link:hover),
  .home-inbox :deep(.home-status-link:hover),
  .workbench-home :deep(.home-tabs [aria-selected='false']:hover) {
    background-color: var(--yss-colors-primary-bg);
  }
  :deep(.home-recent-link:hover .home-recent-title) { color: var(--yss-color-primary-control-active); }
}
@media (prefers-reduced-motion: no-preference) {
  :deep(.home-recent-link),
  :deep(.home-panel-link),
  .home-inbox :deep(.home-status-link),
  .workbench-home :deep(.home-tabs [data-slot='tabs-trigger']) {
    transition: background-color var(--workbench-motion-fast) ease, color var(--workbench-motion-fast) ease;
  }
}
@container workbench-home (inline-size >= 760px) {
  .home-heading:has(.home-actions) { grid-template-columns: minmax(0, 1fr) auto; }
}
@container workbench-home (inline-size >= 1040px) {
  .home-skeleton-fade-leave-active {
    inset: 0;
  }
  .home-stage :deep(.workbench-skeleton-datasets .home-primary-panel) {
    block-size: auto;
    min-block-size: 0;
  }
  .home-datasets:has(> .home-overview .home-layout) {
    display: grid;
    flex: 1 1 0;
    grid-template-columns: minmax(0, 1fr);
    grid-auto-rows: auto;
    align-content: start;
    gap: var(--home-gap);
    min-block-size: 0;
  }
  .home-datasets:has(> .home-overview .home-layout) > .home-inbox {
    margin-block-end: 0;
  }
  .home-datasets:has(> .home-overview .home-layout) > .home-inbox > :deep(.home-primary-panel) {
    block-size: clamp(var(--home-panel-min), 40dvh, 46dvh);
    min-block-size: 0;
  }
  .home-datasets:has(> .home-overview .home-layout) > .home-overview {
    min-block-size: var(--home-panel-min);
  }
  .home-datasets:has(> .home-overview .home-layout) > .home-overview :deep(.home-primary-panel) {
    block-size: max(var(--home-panel-min), 46dvh);
    min-block-size: 0;
  }
  .home-datasets:has(> .home-inbox > .home-status) {
    grid-template-rows: auto minmax(var(--home-panel-min), 1fr);
  }
  .home-datasets:has(> .home-inbox > .home-status) > .home-overview :deep(.home-primary-panel) {
    block-size: 100%;
  }
  .home-layout {
    flex: 1;
    grid-template-rows: minmax(0, 1fr);
    align-items: stretch;
    min-block-size: 0;
  }
  .home-layout:has(> .recent-panel) {
    grid-template-columns: minmax(0, 1fr) clamp(276px, 28%, 400px);
  }
}
@container home-progress (inline-size < 660px) {
  .progress-section :deep(.work-items thead th:first-child) { inline-size: 164px; }
}
@container home-progress (440px <= inline-size < 660px) {
  .progress-section :deep(.work-items-scroll) { scroll-padding-inline-start: 164px; }
}
@container workbench-home (inline-size < 476px) {
  .home-datasets { --home-panel-minimum: 25rem; }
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
  .home-datasets { --home-panel-minimum: 31rem; }
  .workbench-home :deep(.attention-filters) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container workbench-home (inline-size < 280px) {
  .home-datasets { --home-panel-minimum: 34rem; }
  .home-inbox :deep(.home-status-row) {
    grid-template-columns: auto minmax(0, 1fr);
    row-gap: 0;
  }
  .home-inbox :deep(.home-status-link),
  .home-inbox :deep(.status-links) {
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
@media (width < 720px), (pointer: coarse) {
  .workbench-home :deep(.home-tabs [data-slot='tabs-trigger']),
  :deep(.home-panel-link),
  .home-inbox :deep(.home-status-link) {
    min-block-size: var(--yss-control-min-height);
  }
}
@media (width < 720px) {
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
