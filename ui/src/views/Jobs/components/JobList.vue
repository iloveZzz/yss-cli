<script lang="ts">
// Restore the list even when Vue Router creates a fresh component on return.
const saved = { search: '', filter: 'all', kind: 'all', top: 0, left: 0, windowY: 0 }
</script>
<script setup lang="ts">
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import TableLoadingOverlay from '@/components/TableLoadingOverlay.vue'
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import DisclosurePanel from '@/components/DisclosurePanel.vue'
import QueryCollapseToggle from '@/components/QueryCollapseToggle.vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Input } from '@/components/ui/input'
import SingleSelect from '@/components/SingleSelect.vue'
import { dateLabel } from '@/services/workbench'
import { terminalJob, type JobRecord } from '@/services/workbench-platform'
import { jobKindLabels, jobTitle } from '@/features/assistant-conversation'
import { jobNeedsAttention, useJobListMotion, type JobListChanges } from '@/features/job-monitor'
import JobStatus from './JobStatus.vue'
import PendingRequests from './PendingRequests.vue'

const props = defineProps<{
  jobs: JobRecord[]
  changes?: JobListChanges
  loaded: boolean
  loading: boolean
  failed: boolean
  actionsInToolbar?: boolean
  projectNames: (job: JobRecord) => string
}>()
const route = useRoute()
const router = useRouter()
const openAll = route.query.scope === 'all'
const search = shallowRef(openAll ? '' : saved.search)
const filter = shallowRef(openAll ? 'all' : saved.filter)
const kind = shallowRef(openAll ? 'all' : saved.kind)
const filtersCollapsed = shallowRef(false)
const filterToggle = useTemplateRef<InstanceType<typeof QueryCollapseToggle>>('filter-toggle')
const activeFilterCount = computed(() =>
  (search.value.trim() ? 1 : 0) + (filter.value !== 'all' ? 1 : 0) + (kind.value !== 'all' ? 1 : 0)
)
const scroll = useTemplateRef<HTMLElement>('scroll')
const summary = useTemplateRef<HTMLElement>('summary')
const runningSummary = useTemplateRef<HTMLElement>('runningSummary')
const requestCount = shallowRef<number>()
const historyOpen = shallowRef(false)
function openHistory() { historyOpen.value = true }
defineExpose({ openHistory })
let restored = false
let leaving = false
function remember() {
  if (!restored || leaving) return
  leaving = true
  Object.assign(saved, {
    search: search.value,
    filter: filter.value,
    kind: kind.value,
    top: scroll.value?.scrollTop ?? 0,
    left: scroll.value?.scrollLeft ?? 0,
    windowY: window.scrollY
  })
}
onBeforeRouteLeave(remember)
onBeforeRouteUpdate((to, from) => {
  if (to.path !== from.path) remember()
})
onBeforeUnmount(remember)
onMounted(() => {
  // Consume the home entry scope so browser Back still restores filters used in this list.
  if (openAll) void router.replace({ query: { ...route.query, scope: undefined } })
})
watch(
  () => [props.loaded, scroll.value],
  () => {
    if (!props.loaded || !scroll.value || restored) return
    restored = true
    scroll.value.scrollTo(openAll ? 0 : saved.left, openAll ? 0 : saved.top)
    window.scrollTo({ top: openAll ? 0 : saved.windowY, behavior: 'instant' })
  },
  { flush: 'post', immediate: true }
)
const filterOptions = [
  { value: 'all', label: '全部执行' },
  { value: 'active', label: '运行中与待输入' },
  { value: 'attention', label: '需要处理' },
  { value: 'terminal', label: '已结束' }
]
const kindOptions = computed(() => [
  { value: 'all', label: '全部类型' },
  ...[...new Set(props.jobs.map((item) => item.kind))].map((value) => ({
    value,
    label: jobKindLabels[value] ?? value
  }))
])
const visibleJobs = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  return props.jobs
    .filter((item) => {
      const matchesRange =
        filter.value === 'all' ||
        (filter.value === 'active' && !terminalJob(item.status)) ||
        (filter.value === 'terminal' && terminalJob(item.status)) ||
        (filter.value === 'attention' &&
          jobNeedsAttention(item.status))
      return (
        matchesRange &&
        (kind.value === 'all' || kind.value === item.kind) &&
        (!query ||
          [
            item.title,
            jobTitle(item),
            jobKindLabels[item.kind] ?? item.kind,
            ...item.roots,
            props.projectNames(item)
          ]
            .join(' ')
            .toLocaleLowerCase()
            .includes(query))
      )
    })
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
})
const runningCount = computed(() => visibleJobs.value.filter(job => job.status === 'running').length)
const attentionCount = computed(() => visibleJobs.value.filter(job => jobNeedsAttention(job.status)).length)
const motion = useJobListMotion(() => scroll.value, () => runningSummary.value, () => summary.value)
const runningMotion = motion.playing
watch([visibleJobs, () => props.changes], ([jobs, change], [, previous]) => {
  motion.render(jobs, change !== previous ? change : undefined)
}, { flush: 'post' })
const hasFilters = computed(() => filter.value !== 'all' || kind.value !== 'all' || !!search.value)
function clearFilters() {
  filter.value = 'all'
  kind.value = 'all'
  search.value = ''
  filterToggle.value?.focus()
}
</script>
<template>
  <PendingRequests v-model:open="historyOpen" @count="requestCount = $event" />
  <Card class="jobs-panel gap-0 py-0 shadow-none">
    <div class="jobs-summary-bar">
      <p v-if="loaded" ref="summary" class="job-count muted" role="status">
        {{ visibleJobs.length }} 条执行<template v-if="attentionCount"> · {{ attentionCount }} 项待处理</template>
        <span v-if="runningCount" ref="runningSummary"> · <span
          class="workbench-run-dot mr-1 text-emerald-700 dark:text-emerald-400"
          :data-workbench-run-motion="runningMotion || undefined" aria-hidden="true" />{{ runningCount }} 项运行中</span>
      </p>
      <span v-else class="job-count muted">筛选与执行记录</span>
      <div class="jobs-filter-actions">
        <Button v-if="hasFilters" type="button" variant="ghost" size="xs" @click="clearFilters">清除筛选</Button>
        <Button v-if="!actionsInToolbar" type="button" variant="outline" size="xs" @click="openHistory">
          请求历史{{ requestCount == null ? '' : `（${requestCount}）` }}
        </Button>
        <QueryCollapseToggle ref="filter-toggle" v-model:collapsed="filtersCollapsed" aria-controls="job-filters"
          :count="activeFilterCount" />
      </div>
    </div>
    <DisclosurePanel id="job-filters" :collapsed="filtersCollapsed">
      <div class="jobs-filters">
        <div class="jobs-filter-fields">
          <Field class="job-search gap-1.5">
            <FieldLabel for="job-search">搜索</FieldLabel>
            <Input id="job-search" v-model="search" type="search" placeholder="操作名称或工程" />
          </Field>
          <Field class="gap-1.5">
            <FieldLabel for="job-range">状态</FieldLabel>
            <SingleSelect id="job-range" v-model="filter" :options="filterOptions" />
          </Field>
          <Field class="gap-1.5">
            <FieldLabel for="job-kind">类型</FieldLabel>
            <SingleSelect id="job-kind" v-model="kind" :options="kindOptions" />
          </Field>
        </div>
      </div>
    </DisclosurePanel>
    <div v-if="loaded" class="jobs-table-result scroll-frame">
      <div
        ref="scroll"
        v-scroll-edges.frame
        class="table-scroll jobs-table-scroll"
        :aria-busy="loading"
        role="region"
        aria-label="执行记录列表"
        tabindex="0"
      >
        <Table class="spec-table jobs-table">
          <TableCaption class="sr-only">
            本机执行记录，按最近更新时间排列
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">执行内容</TableHead>
              <TableHead scope="col">状态</TableHead>
              <TableHead scope="col">类型</TableHead>
              <TableHead scope="col">工程</TableHead>
              <TableHead scope="col">最近更新</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="item in visibleJobs" :key="item.id">
              <TableHead scope="row">
                <RouterLink :to="{ path: '/jobs/' + item.id, query: item.status === 'waitingApproval' ? { detail: '1' } : {} }"
                  :data-workbench-job="item.id">{{ jobTitle(item) }}</RouterLink>
              </TableHead>
              <TableCell>
                <JobStatus :status="item.status" />
              </TableCell>
              <TableCell>{{ jobKindLabels[item.kind] ?? item.kind }}</TableCell>
              <TableCell>
                {{ projectNames(item) || '本机工作台' }}
              </TableCell>
              <TableCell class="job-time">{{ dateLabel(item.updatedAt) }}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <TableLoadingOverlay :active="loading && !!visibleJobs.length" label="正在刷新执行记录" />
      </div>
    </div>
    <LoadingSkeleton v-if="!loaded && loading" variant="table" :rows="4" label="正在读取执行记录" />
    <Empty v-else-if="(loaded || !failed) && !visibleJobs.length" class="gap-3 p-6 md:p-8" data-workbench-reveal>
      <EmptyHeader>
        <EmptyDescription>{{ hasFilters ? '没有符合筛选条件的执行记录' : '暂无执行记录' }}</EmptyDescription>
      </EmptyHeader>
      <Button v-if="hasFilters" type="button" variant="outline" @click="clearFilters">
        查看全部记录
      </Button>
    </Empty>
  </Card>
</template>

<style scoped>
.jobs-panel {
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  min-width: 0;
  min-block-size: min-content;
  overflow: hidden;
}
.jobs-filters {
  display: flex;
  flex: none;
  justify-content: space-between;
  align-items: end;
  flex-wrap: wrap;
  gap: 12px 24px;
  padding: 14px 16px 10px;
}
.jobs-summary-bar {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--yss-colors-border);
}
.jobs-filter-fields {
  flex: 1 1 360px;
  max-width: 620px;
  display: grid;
  grid-template-columns: minmax(150px, 1.6fr) repeat(2, minmax(118px, 1fr));
  gap: 12px;
}
.jobs-filter-actions {
  display: flex;
  gap: 8px;
  margin-inline-start: auto;
  flex-wrap: wrap;
}
.job-count {
  margin: 0;
  padding: 0;
  font-size: 12px;
}
.jobs-table-result {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  contain: size;
  min-block-size: 180px;
  --scroll-edge-top: 36px;
}
.jobs-table-result:has(tbody:empty) { min-block-size: 44px; }
.jobs-table-scroll {
  flex: 1 1 auto;
  min-height: 0;
  max-height: 100%;
  container-type: inline-size;
}
.jobs-table {
  border-collapse: separate;
  border-spacing: 0;
  min-width: 640px;
}
.jobs-table thead {
  position: sticky;
  top: 0;
  z-index: 2;
}
.jobs-table thead th:first-child {
  position: sticky;
  inset-inline-start: 0;
  z-index: 3;
}
.jobs-table tbody th {
  position: sticky;
  inset-inline-start: 0;
  z-index: 1;
  background: var(--brand-color-bg-container);
  font-size: 13px;
  font-weight: 500;
  padding: 10px 16px;
  border-bottom: 1px solid var(--yss-colors-border);
  white-space: normal;
  min-width: 180px;
  max-width: 420px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.jobs-table tbody th a:hover {
  color: var(--yss-color-primary-control);
  text-decoration: underline;
}
.jobs-table tbody td {
  height: 48px;
  font-size: 12px;
}
.jobs-table tbody tr:hover th {
  background: #fbfcff;
}
.job-time {
  white-space: nowrap;
}
@container (width < 700px) {
  .jobs-table tbody th {
    max-width: 300px;
  }
}
@media (width < 580px) {
  .jobs-filter-actions { column-gap: 4px; }
  .jobs-filter-fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .job-search {
    grid-column: 1 / -1;
  }
  .jobs-table tbody th {
    min-width: 148px;
    max-width: min(50cqw, 220px);
  }
}
</style>
