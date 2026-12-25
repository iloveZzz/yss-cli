<script lang="ts">
interface DisplayState {
  anchor?: { id: string; top: number }
  scrollTop: number
  tableTop: number
  tableLeft: number
}
const displays = new Map<string, DisplayState>()
</script>
<script setup lang="ts">
import ModalDialog from '@/components/ModalDialog.vue'
import { associateSpecLocation, singleProject } from '@/router/project-navigation'
import { dshReadOnlyView } from '@/services/workbench'
import SpecSyncStatus from '@/components/SpecSyncStatus.vue'
import { provideSpecSync } from '@/hooks/useSpecSync'
import { layoutZoom } from '@/lib/layout-geometry'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Alert } from '@/components/ui/alert'
import { computed, reactive, shallowRef, watch, nextTick, useId, useTemplateRef } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import DisclosurePanel from '@/components/DisclosurePanel.vue'
import QueryCollapseToggle from '@/components/QueryCollapseToggle.vue'
import { Button } from '@/components/ui/button'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import { Card } from '@/components/ui/card'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingRegion from '@/components/LoadingRegion.vue'
import TeamSpecList from './components/TeamSpecList.vue'
import RegisteredSpecs from '@/components/RegisteredSpecs.vue'
import SingleSelect from '@/components/SingleSelect.vue'
import WorkItemRows from '@/components/WorkItemRows.vue'
import { registerWorkbenchRouteReads, useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { homeManagementLink, useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import type { WorkQuery } from '@/services/workbench'
import { useSpecFilters } from './hooks/useSpecFilters'
import { useSpecWorkItems } from '@/domains/spec'
import SavedViews from './components/SavedViews.vue'
import WorkFilters from './components/WorkFilters.vue'
import GlobalClausesView from './components/GlobalClausesView.vue'
const { catalog, catalogError, refreshCatalog } = useWorkbenchCatalog()
const { selectedHomeId, activeHome, homeLabel, homeProjectIds, homeSyncIds, homeIssue, loading: homeLoading, refreshHomes, selectHome } = useWorkbenchHomes()
const route = useRoute()
const scopedHome = computed(() => route.query.scope !== 'all' && selectedHomeId.value)
const ancestors = computed(() => scopedHome.value && homeLabel.value ? [{ label: homeLabel.value, to: '/settings?section=homes&home=' + encodeURIComponent(selectedHomeId.value) }] : [])
const { filters, viewId, savedViewOnly, update, toggle, apply, clear, detachView } =
  useSpecFilters()
const id = useId()
const scopedProjectIds = computed(() => {
  const ids = homeProjectIds.value
  const selected = filters.value.projectIds
  return ids ? (selected.length ? selected.filter(id => ids.includes(id)) : ids) : selected
})
const query = computed(() => scopedHome.value ? { ...filters.value, projectIds: scopedProjectIds.value } : filters.value)
const queryEnabled = computed(() => !savedViewOnly.value && route.query.view !== 'clauses' && (!scopedHome.value || scopedProjectIds.value.length > 0))
const {
  result: lastResult, resultsCurrent, loading, loadingMore, error,
  verification, verificationError, writable, refresh: reread, loadMore
} = useSpecWorkItems(query, queryEnabled)
const result = computed(() => queryEnabled.value && (!scopedHome.value || resultsCurrent.value) ? lastResult.value : undefined)
// Keep explicit project filters when switching Home. Clearing an empty intersection
// would unexpectedly widen a subsequent refresh to every member of that Home.
const sync = provideSpecSync(() => {
  if (route.query.view === 'clauses') return
  const projectIds = filters.value.projectIds
  if (scopedHome.value) {
    if (homeLoading.value || homeIssue.value) return
    const ids = homeSyncIds.value.filter(id => !projectIds.length || projectIds.includes(id))
    if (!ids.length) return
    return { kind: 'home', homeId: selectedHomeId.value, projectIds: ids }
  }
  return projectIds.length ? { kind: 'projects', projectIds } : { kind: 'all' }
}, reread, false)
const globalClausesRef = useTemplateRef<InstanceType<typeof GlobalClausesView>>('global-clauses-view')
const refresh = async () => route.query.view === 'clauses'
  ? globalClausesRef.value?.refresh()
  : sync.refresh()
const busy = computed(() => loading.value || sync.busy.value || !!globalClausesRef.value?.loading)
registerWorkbenchRouteReads({ sync: true, busy, readAt: computed(() => result.value?.readAt), refresh })
const showPlaceholder = computed(() =>
  queryEnabled.value && !registered.value.length && !error.value && verification.value !== 'failed' &&
  (loading.value || verification.value === 'pending') &&
  (!result.value?.projectionVersion || (!resultsCurrent.value && !result.value.items.length))
)
const resultsLoading = computed(() => showPlaceholder.value ||
  (!queryEnabled.value && homeLoading.value) || (savedViewOnly.value && !catalog.value && !catalogError.value))
const displayKey = computed(() => JSON.stringify([scopedHome.value, filters.value]))
const display = computed(() => {
  let value = displays.get(displayKey.value)
  if (!value) {
    value = reactive({ scrollTop: 0, tableTop: 0, tableLeft: 0 })
    displays.set(displayKey.value, value)
    if (displays.size > 20) displays.delete(displays.keys().next().value!)
  }
  return value
})
const restorePosition = shallowRef(true)
const queryCollapsed = shallowRef(true)
const filterToggle = useTemplateRef<InstanceType<typeof QueryCollapseToggle>>('filter-toggle')
const activeFilterCount = computed(() => {
  const q = filters.value
  return (q.q ? 1 : 0) +
    q.projectIds.length +
    q.specIds.length +
    Number(q.activity !== 'active') +
    Number(q.sourceProblemsOnly)
})
function tableScrollEl() {
  return document.querySelector<HTMLElement>('#main .work-items-scroll')
}
function pageScrollEl() {
  return document.querySelector<HTMLElement>('#main .loading-region-scroll:has(.spec-query)')
}
function rows() {
  return Array.from(document.querySelectorAll<HTMLElement>('#main [data-spec-id]'))
}
function rememberPosition(value: DisplayState = display.value) {
  const page = pageScrollEl()
  value.scrollTop = page?.scrollTop ?? window.scrollY
  const tableEl = tableScrollEl()
  value.tableTop = tableEl?.scrollTop ?? 0
  value.tableLeft = tableEl?.scrollLeft ?? 0
  const top = Math.max(page?.getBoundingClientRect().top ?? 0, tableEl?.querySelector('thead th')?.getBoundingClientRect().bottom ?? 0)
  const bottom = Math.min(page?.getBoundingClientRect().bottom ?? window.innerHeight, tableEl?.getBoundingClientRect().bottom ?? window.innerHeight)
  const row = rows().find((element) => {
    const rect = element.getBoundingClientRect()
    return rect.bottom > top && rect.top < bottom && rect.right > 0 && rect.left < window.innerWidth
  })
  value.anchor = row?.dataset.specId
    ? { id: row.dataset.specId, top: row.getBoundingClientRect().top }
    : undefined
}
function updateFromFilters(patch: Partial<WorkQuery>) {
  rememberPosition()
  update(patch)
}
function toggleFromFilters(...args: Parameters<typeof toggle>) {
  rememberPosition()
  toggle(...args)
}
onBeforeRouteLeave(() => rememberPosition())
watch(displayKey, (_next, previous) => {
  const before = displays.get(previous)
  if (before) rememberPosition(before)
  restorePosition.value = true
})
watch(loading, (busy) => {
  if (busy && !loadingMore.value && !restorePosition.value && result.value?.projectionVersion) {
    rememberPosition()
    restorePosition.value = true
  }
})
watch(
  result,
  async (value) => {
    if (!restorePosition.value || !resultsCurrent.value || !value?.projectionVersion) return
    const key = displayKey.value
    await nextTick()
    if (key === displayKey.value) {
      const saved = display.value
      const tableEl = tableScrollEl()
      if (tableEl) tableEl.scrollTo({ top: saved.tableTop, left: saved.tableLeft, behavior: 'instant' })
      const anchor = saved.anchor
      const row = anchor && rows().find((element) => element.dataset.specId === anchor.id)
      const page = pageScrollEl()
      const offset = page?.scrollTop ?? window.scrollY
      const top = anchor && row ? offset + (row.getBoundingClientRect().top - anchor.top) / (page ? layoutZoom(page) : 1) : saved.scrollTop
      const viewport = page ?? window
      viewport.scrollTo({ top, behavior: 'instant' })
      restorePosition.value = false
    }
  },
  { flush: 'post', immediate: true }
)
const projects = computed(() => catalog.value?.projects ?? [])
const registered = computed(() => {
  if (!queryEnabled.value || query.value.q || query.value.sourceProblemsOnly || result.value?.projectionVersion) return []
  const { projectIds, specIds, activity } = query.value
  const enabled = new Set(projects.value.filter((project) => project.active).map((project) => project.id))
  return catalog.value?.specs.filter((spec) => {
    const active = spec.active && enabled.has(spec.projectId)
    return (!projectIds.length || projectIds.includes(spec.projectId)) &&
      (!specIds.length || specIds.includes(spec.id)) &&
      (activity === 'all' || active === (activity === 'active'))
  }) ?? []
})
const missingScope = computed(
  () => !!catalog.value && (
    filters.value.projectIds.some((id) => !projects.value.some((p) => p.id === id)) ||
    filters.value.specIds.some((id) => !catalog.value?.specs.some((s) => s.id === id))
  )
)
const coverage = computed(() => resultsCurrent.value ? result.value?.coverage : undefined)
const router = useRouter()
const specsViewMode = computed<'specs' | 'clauses'>({
  get: () => (route.query.view === 'clauses' ? 'clauses' : 'specs'),
  set: (v) => {
    void router.replace({ query: { ...route.query, view: v === 'specs' ? undefined : v } })
  }
})
const choosingProject = shallowRef(false)
const candidates = computed(() => projects.value.filter(project => project.active &&
  (!scopedHome.value || homeProjectIds.value?.includes(project.id))))
function associate() {
  if (dshReadOnlyView.value) return
  const id = specsViewMode.value === 'clauses' && route.query.cProject != null
    ? singleProject(route.query.cProject)
    : singleProject(filters.value.projectIds)
  if (id && candidates.value.some(project => project.id === id))
    return router.push(associateSpecLocation(id))
  choosingProject.value = true
}
const refreshLabel = computed(() => busy.value && !loadingMore.value && result.value ? '刷新中…' : '刷新结果')
const pageActionsInToolbar = useDshPageActions(() => {
  if (specsViewMode.value === 'clauses') {
    return [
      { id: 'refresh-clauses', label: '刷新条款', run: () => { void globalClausesRef.value?.refresh() } },
      { id: 'associate-spec', label: '关联更多 Spec', disabled: dshReadOnlyView.value, run: associate }
    ]
  }
  return [
    { id: 'refresh', label: refreshLabel.value, disabled: busy.value || !queryEnabled.value, run: refresh },
    { id: 'associate-spec', label: '关联更多 Spec', disabled: dshReadOnlyView.value, run: associate }
  ]
})
function clearFromResults() {
  clear()
  filterToggle.value?.focus()
}
function all() {
  update({ activity: 'all' })
}
</script>
<template>
  <ModalDialog v-model="choosingProject" title="选择要关联 Spec 的工程">
    <ul v-if="candidates.length" class="divide-y">
      <li v-for="project in candidates" :key="project.id">
        <RouterLink class="block py-2 break-all" :to="associateSpecLocation(project.id)">
          <strong>{{ project.name }}</strong>
          <p class="path-text">{{ project.rootPath }}</p>
        </RouterLink>
      </li>
    </ul>
    <p v-else-if="catalogError" role="alert">{{ catalogError }}</p>
    <p v-else-if="!catalog || (scopedHome && homeLoading)" role="status">正在读取工程…</p>
    <RouterLink v-else-if="scopedHome" class="text-link" :to="homeManagementLink(selectedHomeId)">当前 Home 无可用工程，检查绑定</RouterLink>
    <RouterLink v-else class="text-link" to="/workbench">前往工作台登记本机工程</RouterLink>
  </ModalDialog>
  <div class="page-heading specs-heading">
    <WorkbenchBreadcrumb title="规格" :ancestors="ancestors" />
    <div class="specs-heading-right">
      <div class="segmented" role="group" aria-label="规格视图切换">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          :aria-pressed="specsViewMode === 'specs'"
          @click="specsViewMode = 'specs'"
        >
          Spec 列表
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          :aria-pressed="specsViewMode === 'clauses'"
          @click="specsViewMode = 'clauses'"
        >
          需求与验收
        </Button>
      </div>
      <Button v-if="!pageActionsInToolbar && !dshReadOnlyView" variant="ghost" @click="associate">关联更多 Spec ↗</Button>
    </div>
  </div>
  <GlobalClausesView
    v-if="specsViewMode === 'clauses'"
    ref="global-clauses-view"
    class="spec-clauses"
    :projects="projects"
    :specs="catalog?.specs ?? []"
    :home-project-ids="scopedHome ? homeProjectIds : undefined"
    :selection="filters"
    :view-unavailable="savedViewOnly"
    :hide-refresh-button="pageActionsInToolbar"
  />
  <template v-else>
  <TeamSpecList />
  <Card class="spec-query gap-0 p-0 shadow-none" role="region" aria-label="Spec 查询与视图" data-glass-surface>
    <div class="query-toolbar" :class="{ 'query-toolbar-collapsed': queryCollapsed }">
      <SavedViews
        :query="filters"
        :view-id="viewId"
        @apply="apply"
        @removed="detachView"
      />
      <div class="query-toolbar-right">
        <label class="inline-field sort-control" :for="id + 'sort'">
          <span>排序</span>
          <SingleSelect
            :id="id + 'sort'"
            :model-value="filters.sort"
            :options="[
              { value: 'updatedDesc', label: '最近更新' },
              { value: 'titleAsc', label: '标题顺序' }
            ]"
            name="sort"
            class="sort-select"
            @update:model-value="updateFromFilters({ sort: $event as 'updatedDesc' | 'titleAsc' })"
          />
        </label>
        <QueryCollapseToggle ref="filter-toggle" v-model:collapsed="queryCollapsed" aria-controls="spec-filters"
          :count="activeFilterCount" chevron />
      </div>
    </div>
    <DisclosurePanel id="spec-filters" :collapsed="queryCollapsed" persistent>
      <WorkFilters
        :query="filters"
        :projects="projects"
        :home-project-ids="scopedHome ? homeProjectIds : undefined"
        :specs="catalog?.specs ?? []"
        :catalog-ready="!!catalog && !homeLoading"
        embedded
        @update="updateFromFilters"
        @toggle="toggleFromFilters"
        @clear="clear"
      />
    </DisclosurePanel>
  </Card>
  <div class="results-toolbar">
    <span class="result-count" role="status">
      <template v-if="result?.projectionVersion">
        <strong>{{ result.total }}</strong>
        项结果
        <span v-if="result.readBasis === 'recorded'" class="muted">· 本机登记</span>
        <span v-if="result.items.length < result.total">· 已显示 {{ result.items.length }} 项</span>
      </template>
      <span v-if="loading && result?.projectionVersion" class="muted">{{ loadingMore ? ' · 正在追加' : ' · 刷新中' }}</span>
    </span>
    <SpecSyncStatus />
    <Button v-if="!pageActionsInToolbar" type="button" variant="ghost" :disabled="busy || !queryEnabled" @click="refresh">
      {{ refreshLabel }}
    </Button>
  </div>
  <Alert v-if="scopedHome && homeIssue" class="notice warning" role="status">
    {{ homeIssue }}
    <Button v-if="activeHome" as-child variant="outline">
      <RouterLink :to="homeManagementLink(activeHome.id)">检查 Home 绑定</RouterLink>
    </Button>
    <Button v-else type="button" variant="outline" :disabled="homeLoading" @click="refreshHomes()">重试读取</Button>
  </Alert>
  <Alert v-if="catalogError" class="notice warning" role="status">
    工程与保存的视图读取失败。{{ catalogError }}
    <Button type="button" variant="outline" @click="refreshCatalog()">重试</Button>
  </Alert>
  <Alert v-if="missingScope" class="notice warning" role="status">
    部分筛选条件不可用，可移除相应条件后再查。
  </Alert>
  <Alert v-if="error || verification === 'failed'" role="alert" class="notice error">
    {{ error || verificationError || '规格来源核对失败。' }}
    {{ result?.projectionVersion ? '保留上次查询结果。' : '' }}
    <Button type="button" variant="outline" :disabled="loading" @click="refresh">重试</Button>
  </Alert>
  <p v-else-if="verification === 'stale'" class="muted" role="status">正在核对变化，当前显示上次核实结果。</p>
  <p v-else-if="loading && result?.items.length && !resultsCurrent" class="muted view-note">正在载入新结果，以下暂为上次查询。</p>
  <LoadingRegion :loading="resultsLoading" class="specs-results-region" variant="table" :columns="3" :rows="4" label="正在载入 Spec 列表…">
    <RegisteredSpecs v-if="registered.length" :projects="projects" :specs="registered"
      :failed="!!error || verification === 'failed'" />
    <Empty v-if="savedViewOnly" class="panel query-empty">
      <EmptyHeader><EmptyTitle>当前视图不可用</EmptyTitle></EmptyHeader>
      <EmptyContent>
        <Button type="button" variant="outline" @click="clearFromResults">返回规格列表</Button>
      </EmptyContent>
    </Empty>
    <Empty v-else-if="!queryEnabled" class="panel query-empty">
      <EmptyHeader>
        <EmptyTitle><h2>当前 Home 内无匹配规格</h2></EmptyTitle>
      </EmptyHeader>
      <EmptyContent class="query-empty-actions">
        <Button v-if="filters.projectIds.length" type="button" variant="outline" @click="clearFromResults">清除筛选</Button>
        <Button type="button" variant="outline" @click="selectHome('')">切换到全部项目</Button>
      </EmptyContent>
    </Empty>
    <template v-else-if="result?.projectionVersion">
      <Empty v-if="!result.items.length" class="panel query-empty" :aria-busy="loading" aria-label="查询结果为空">
        <EmptyHeader>
          <EmptyTitle><h2>{{ resultsCurrent ? '没有匹配的 Spec' : '上次查询没有匹配的 Spec' }}</h2></EmptyTitle>
          <EmptyDescription>可清除筛选，或将停用记录纳入当前查询。</EmptyDescription>
        </EmptyHeader>
        <EmptyContent class="query-empty-actions">
          <Button type="button" variant="outline" @click="clearFromResults">清除筛选</Button>
          <Button type="button" variant="ghost" @click="all">显示停用记录</Button>
        </EmptyContent>
      </Empty>
      <Card v-else-if="result.items.length" class="panel result-list gap-0 p-0 shadow-none" :inert="!resultsCurrent" data-glass-surface>
        <WorkItemRows :items="result.items" bounded :refreshing="loading && !loadingMore" />
        <div v-if="result.total > result.items.length" class="load-more">
          <Button type="button" variant="outline" :disabled="loading || !writable" @click="loadMore()">
            <LoadingIndicator :active="loadingMore" />
            {{ loadingMore ? '正在加载更多…' : '加载更多' }}（已显示 {{ result.items.length }} / {{ result.total }}）
          </Button>
        </div>
      </Card>
    </template>
  </LoadingRegion>
  <Collapsible v-if="coverage" class="coverage-note">
    <CollapsibleTrigger>纳管范围 · 当前工程范围共 {{ coverage.total }} 项</CollapsibleTrigger>
    <CollapsibleContent>
      <div>
        <p>
          停用
          {{ coverage.inactive }} 项。未登记目录和未接入平台不在当前覆盖范围。
        </p>
        <Button type="button" variant="ghost" @click="all">显示停用记录</Button>
      </div>
    </CollapsibleContent>
  </Collapsible>
  </template>
</template>
<style scoped>
.spec-clauses {
  min-block-size: min-content;
}
.spec-clauses :deep(.table-scroll-bounded) {
  contain: size;
}
/* Both view switches have two choices. Move only the highlight. */
:is(.specs-heading-right, .spec-clauses) :deep(.segmented) {
  position: relative;
  display: inline-grid;
  grid-template-columns: repeat(2, 1fr);
}
:is(.specs-heading-right, .spec-clauses) :deep(.segmented::before) {
  content: '';
  position: absolute;
  pointer-events: none;
  inset: 2px auto 2px 2px;
  width: calc(50% - 2px);
  border-radius: 5px;
  background: var(--brand-color-bg-container);
  box-shadow: 0 1px 3px #17213614;
}
:is(.specs-heading-right, .spec-clauses) :deep(.segmented:has(> button:last-child[aria-pressed='true'])::before) {
  transform: translateX(100%);
}
:is(.specs-heading-right, .spec-clauses) :deep(.segmented > button[aria-pressed]) {
  z-index: 1;
  min-block-size: var(--workbench-field-height);
}
:is(.specs-heading-right, .spec-clauses) :deep(.segmented > button[aria-pressed='true']) {
  background: transparent;
  box-shadow: none;
}
@media (prefers-reduced-motion: no-preference) {
  :is(.specs-heading-right, .spec-clauses) :deep(.segmented::before) {
    transition: transform var(--workbench-motion-switch) ease-out;
  }
}
@media (forced-colors: active) {
  :is(.specs-heading-right, .spec-clauses) :deep(.segmented > button[aria-pressed='true']) {
    text-decoration: underline;
  }
}
.specs-heading-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
}
.spec-query {
  flex: none;
  min-width: 0;
  margin-bottom: 12px;
  background: var(--workbench-glass-pane);
  border: 1px solid var(--workbench-glass-edge);
  border-radius: 10px;
}
.query-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
  padding: 10px 14px;
  border-bottom: 1px solid #edf0f4;
  min-width: 0;
}
.query-toolbar-collapsed {
  border-bottom-color: transparent;
}
.query-toolbar-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-left: auto;
}
.sort-control, .query-collapse-toggle, .query-toolbar :deep(button) {
  min-block-size: var(--workbench-field-height);
  block-size: var(--workbench-field-height);
  border-radius: 6px;
}
.sort-control {
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
.sort-control :deep(.sort-select) {
  width: 140px;
  min-width: 0;
}
.results-toolbar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
  margin-bottom: 8px;
}
.specs-results-region {
  flex: 1;
  min-block-size: 0;
}
/* Preserve the existing table viewport and let the page scroll when filters wrap. */
.specs-results-region:has(.query-empty) { min-block-size: min-content; }
.specs-results-region:has(.result-list) { min-block-size: 182px; }
.specs-results-region:has(.load-more) { min-block-size: 258px; }
.result-count {
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
.result-count strong {
  color: #303743;
  font-size: 15px;
  font-weight: 600;
}
.results-toolbar > button {
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
.results-toolbar > button:disabled { opacity: 1; }
.query-empty {
  min-block-size: min-content;
  padding: 28px 20px;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
.query-empty-actions {
  flex-flow: row wrap;
  justify-content: center;
  gap: 8px;
}
.result-list {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-block-size: 0;
}
.load-more {
  flex: none;
}
.coverage-note {
  flex: none;
  margin: 10px 0 4px;
  color: var(--brand-color-text-secondary);
  font-size: 11px;
}
.coverage-note [data-slot='collapsible-trigger'] {
  cursor: pointer;
  width: fit-content;
}
.coverage-note > div {
  margin-top: 10px;
}
.coverage-note p {
  margin: 4px 0;
}
.coverage-note :deep(button) {
  color: var(--brand-color-text-secondary);
  font-size: 11px;
  margin-top: 4px;
  padding-left: 0;
}
@media (width < 720px), (pointer: coarse) {
  .spec-clauses :deep(:is(label, [data-slot='select-trigger'], [data-slot='button'])) {
    min-block-size: var(--workbench-field-height);
  }
}
@media (width<720px) {
  .specs-heading {
    flex-wrap: wrap;
    gap: 12px;
  }
  .query-toolbar {
    padding: 12px;
  }
  .query-toolbar :deep(.saved-views) {
    flex-basis: 100%;
  }
  .sort-control :deep(.sort-select) {
    width: 126px;
  }
}
@media (max-height: 680px), (width < 820px) {
  .spec-query { margin-bottom: 6px; }
  .query-toolbar { padding: 6px 10px; }
  .query-toolbar, .query-toolbar-right { gap: 6px; }
  .sort-control :deep(.sort-select) { width: 112px; }
  .query-toolbar :deep(.saved-views) { flex-basis: auto; }
  .query-toolbar :deep(.saved-views .view-select) { width: 136px; flex: 0 1 136px; }
}
</style>
