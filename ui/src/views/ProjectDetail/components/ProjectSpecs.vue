<script setup lang="ts">
import { computed, nextTick, shallowRef, toRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import WorkItemRows from '@/components/WorkItemRows.vue'
import { Alert } from '@/components/ui/alert'
import DisclosurePanel from '@/components/DisclosurePanel.vue'
import QueryCollapseToggle from '@/components/QueryCollapseToggle.vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { FieldLabel } from '@/components/ui/field'
import { useDelayedBusy } from '@/hooks/useDelayedBusy'
import { dshReadOnlyView, defaultWorkQuery, type ProjectView } from '@/services/workbench'
import { useSpecWorkItems } from '@/domains/spec'
import { encodeWorkQuery } from '@/domains/spec'
import DiscoverSpecs from './DiscoverSpecs.vue'

const props = defineProps<{
  project: ProjectView
  directoryKnown: boolean
  registeredCount?: number
  active: boolean
  refresh: () => Promise<boolean>
  refreshing: boolean
  refreshError: string
  reloadProject: (minimumRevision?: number) => Promise<boolean>
}>()
const route = useRoute()
const router = useRouter()
const showInactive = computed({
  get: () => route.query.activity === 'all',
  set: (value) => {
    void router.replace({ query: { ...route.query, activity: value ? 'all' : undefined } })
  }
})
const query = computed(() => ({
  ...defaultWorkQuery(),
  projectIds: [props.project.record.id],
  activity: showInactive.value ? ('all' as const) : ('active' as const)
}))
const {
  result, resultsCurrent, loading, loadingMore, verification, verificationError,
  writable, error, reload, loadMore
} = useSpecWorkItems(query, toRef(() => props.active))

// Pending responses have no verified rows or coverage, even when their counts are zero.
const page = computed(() => result.value?.projectionVersion ? result.value : undefined)
const coverage = computed(() => page.value?.coverage)
const listBusy = computed(() => props.refreshing || (loading.value && !loadingMore.value))
const delayedRefresh = useDelayedBusy(() => listBusy.value && !!page.value?.items.length, () => 180)
const refreshLabel = computed(() => {
  if (props.refreshing) return '正在核验工程 Spec'
  return resultsCurrent.value ? '正在刷新工程 Spec' : '正在筛选，暂显示上次结果'
})
const listError = computed(() => props.refreshError || error.value ||
  (verification.value === 'failed' ? verificationError.value || '规格来源核对失败。' : ''))
const awaitingFirstPage = computed(() => !page.value && !listError.value &&
  (listBusy.value || verification.value === 'pending' || verification.value === 'stale'))
const allLink = computed(() => ({
  path: '/specs',
  query: encodeWorkQuery({ ...query.value, activity: 'all' })
}))

function reloadFailed() {
  if (props.active) return reload()
}
function retry() {
  return props.refreshError || verification.value === 'failed' ? props.refresh() : reload()
}
defineExpose({ reloadFailed })

const discoverOpen = shallowRef(false)
const discoverMounted = shallowRef(false)
const discovery = useTemplateRef<HTMLSpanElement>('discovery')
const canDiscover = computed(() => props.directoryKnown && props.project.available && props.project.record.active && !dshReadOnlyView.value)
watch(() => props.active && canDiscover.value && route.query.associate === '1' && route.params.projectId === props.project.record.id,
  async requested => {
    if (!requested) return
    discoverMounted.value = true
    discoverOpen.value = true
    await nextTick()
    discovery.value?.closest('button')?.focus()
    discovery.value?.scrollIntoView({ block: 'center' })
    if (route.params.projectId === props.project.record.id && route.query.associate === '1')
      void router.replace({ query: { ...route.query, associate: undefined } })
  }, { immediate: true, flush: 'post' })
const filtersCollapsed = shallowRef(false)
const activeFilterCount = computed(() => (showInactive.value ? 1 : 0))
watch(discoverOpen, (open) => {
  if (open) discoverMounted.value = true
})
watch(() => props.project.record.rootPath, () => {
  discoverOpen.value = false
  discoverMounted.value = false
})
</script>

<template>
  <div class="section-heading">
    <h2>已纳管 Spec</h2>
    <div class="inline-actions">
      <RouterLink :to="allLink" class="all-specs-link">查看项目全部记录 →</RouterLink>
      <QueryCollapseToggle v-model:collapsed="filtersCollapsed" aria-controls="project-spec-filters"
        :count="activeFilterCount" />
    </div>
  </div>
  <DisclosurePanel id="project-spec-filters" :collapsed="filtersCollapsed">
    <div class="toolbar project-spec-toolbar">
      <span v-if="coverage" class="project-spec-count">
        共 {{ coverage.total }} 项 · 停用 {{ coverage.inactive }}
      </span>
      <span v-else-if="registeredCount !== undefined" class="project-spec-count">已登记 {{ registeredCount }} 项</span>
      <FieldLabel for="project-spec-inactive" class="check-label has-data-[state=checked]:bg-transparent has-data-[state=checked]:border-transparent">
        <Checkbox id="project-spec-inactive" v-model="showInactive" />
        显示停用记录
      </FieldLabel>
    </div>
  </DisclosurePanel>
  <Alert v-if="listError" class="notice error" role="alert" variant="destructive">
    {{ listError }}{{ page ? ' 保留上次读取的记录。' : '' }}
    <Button type="button" variant="outline" :disabled="loading || refreshing" @click="retry">重试</Button>
  </Alert>
  <p v-if="refreshing" class="project-result-status muted" role="status">
    正在核验工程 Spec。{{ page ? ' 保留上次核实结果。' : '' }}
  </p>
  <p v-else-if="page && !resultsCurrent && !listBusy" class="project-result-status muted">
    下方显示上次读取的记录，请重试以应用当前筛选。
  </p>
  <p v-else-if="page && verification === 'stale' && !listBusy" class="project-result-status muted" role="status">
    正在核对变化，当前显示上次核实结果。
  </p>
  <p v-else-if="!page && !listError && (verification === 'pending' || verification === 'stale')" class="project-result-status muted" role="status">
    规格来源待核验。
  </p>
  <p class="sr-only" role="status">{{ delayedRefresh && !refreshing ? refreshLabel : '' }}</p>
  <div v-if="page" class="relative project-specs-results">
    <Card class="panel project-specs-card gap-0 py-0 shadow-none" :aria-busy="loading || refreshing">
      <div class="project-specs-inert" :inert="!resultsCurrent">
        <WorkItemRows
          :items="page.items" :refreshing="listBusy" :refresh-label="refreshLabel" bounded>
          <template #empty>
            <Empty>
              <EmptyDescription>
                {{ resultsCurrent ? '当前筛选没有匹配记录，可调整条件或查看全部记录。' : '上次筛选没有匹配记录。' }}
              </EmptyDescription>
            </Empty>
          </template>
        </WorkItemRows>
      </div>
      <div v-if="page.total > page.items.length" class="load-more">
        <Button type="button" variant="outline" :disabled="loading || refreshing || !writable" @click="loadMore()">
          <LoadingIndicator :active="loadingMore" />
          {{ loadingMore ? '正在加载更多…' : '加载更多' }}（已显示 {{ page.items.length }} / {{ page.total }}）
        </Button>
      </div>
    </Card>
    <LoadingIndicator v-if="!page.items.length" :active="listBusy" placement="overlay" :label="refreshLabel" />
  </div>
  <LoadingSkeleton v-else-if="awaitingFirstPage" variant="table" :rows="4" label="正在读取工程 Spec" />
  <p class="view-note muted">
    包含自动纳管和手动关联的 Spec。其他候选文件可在下方选择关联；不扫描外部平台。
  </p>
  <Collapsible
    v-if="canDiscover"
    v-model:open="discoverOpen"
    :key="project.record.rootPath"
    :unmount-on-hide="false"
    class="discover-disclosure"
  >
    <CollapsibleTrigger><span ref="discovery">自动发现与关联 Spec 文件</span></CollapsibleTrigger>
    <CollapsibleContent>
      <DiscoverSpecs
        v-if="discoverMounted"
        :project-id="project.record.id"
        :root-path="project.record.rootPath"
        :directories="project.sourceDirectories"
        :visible="active && discoverOpen"
        :reload-project="reloadProject"
      />
    </CollapsibleContent>
  </Collapsible>
</template>

<style scoped>
.project-specs-results,
.project-specs-card,
.project-specs-inert {
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  min-block-size: 0;
}
.project-specs-results {
  min-block-size: 200px;
}
.project-result-status {
  flex: none;
  margin: 0 0 8px;
  font-size: 12px;
}
.load-more {
  display: flex;
  flex: none;
  justify-content: center;
  padding-top: 12px;
}
@media (width < 720px), (pointer: coarse) {
  .all-specs-link { display: inline-flex; align-items: center; min-height: 44px; }
}
@media (width < 720px) {
  .project-spec-toolbar {
    column-gap: 12px;
    row-gap: 0;
  }
  .project-spec-count {
    flex-basis: 100%;
  }
}
.discover-disclosure {
  flex: none;
  margin-top: 16px;
  border-top: 1px solid var(--yss-colors-border);
}
.discover-disclosure :deep(.discover-panel) {
  margin-top: 0;
}
</style>
