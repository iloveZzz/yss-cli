<script setup lang="ts">
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useDebounceFn, useEventListener, useOnline } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption } from '@/components/ui/table'
import LoadingRegion from '@/components/LoadingRegion.vue'
import MarkdownReading from '@/components/MarkdownReading.vue'
import SingleSelect from '@/components/SingleSelect.vue'
import { requirementBody } from '@yss/protocol/acceptance-criteria'
import { clauseCells } from '@/domains/markdown'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { expired, type ProjectRecord, type WorkQuery } from '@/services/workbench'
import type { CatalogSpec } from '@/services/workbench-read'
import {
  queryGlobalClauses, type GlobalClause, type GlobalClausesQuery, type GlobalClausesResponse
} from '@/services/workbench-clauses'

const props = defineProps<{
  projects: ProjectRecord[]
  specs: CatalogSpec[]
  homeProjectIds?: string[]
  selection: WorkQuery
  viewUnavailable: boolean
  hideRefreshButton?: boolean
}>()

const online = useOnline()
const route = useRoute()
const router = useRouter()
function change(patch: Record<string, string | undefined>) {
  void router.replace({ query: { ...route.query, ...patch } })
}
const text = computed(() => typeof route.query.cQ === 'string' ? route.query.cQ : '')
const dimension = computed(() => route.query.cDim === 'ac' ||
  (!route.query.cDim && /^AC-/i.test(text.value.trim())) ? 'ac' : 'fr')
// Preserve list and bookmark scope until the user changes these filters here.
const projectIds = computed(() => scopeIds('cProject', props.selection.projectIds))
const specIds = computed(() => scopeIds('cSpec', props.selection.specIds))
function scopeIds(key: string, inherited: string[]) {
  const value = route.query[key]
  if (value == null) return inherited
  return (Array.isArray(value) ? value : [value]).filter((id): id is string => !!id)
}
const project = computed(() => projectIds.value.length === 1 ? projectIds.value[0]! : '')
const spec = computed(() => specIds.value.length === 1 ? specIds.value[0]! : '')
const includeInactive = computed(() => route.query.cInactive === '1')
const projectOptions = computed(() => [
  { value: '', disabled: projectIds.value.length > 1, label: projectIds.value.length > 1 ? '已选 ' + projectIds.value.length + ' 个工程' : '全部工程' },
  ...props.projects.filter(p => (!props.homeProjectIds || props.homeProjectIds.includes(p.id)) &&
    (p.active || includeInactive.value)).map(p => ({ value: p.id, label: p.name }))
])
const specOptions = computed(() => {
  const ids = new Set(projectOptions.value.map(option => option.value))
  return [
    { value: '', disabled: specIds.value.length > 1, label: specIds.value.length > 1 ? '已选 ' + specIds.value.length + ' 份规格' : '全部规格' },
    ...props.specs.filter(s => ids.has(s.projectId) && (!projectIds.value.length || projectIds.value.includes(s.projectId))
      && (s.active || includeInactive.value)).map(s => ({ value: s.id, label: s.title, description: s.sourcePath }))
  ]
})
// Never widen a stale project selection to the whole Home.
const unavailable = computed(() => props.viewUnavailable || props.homeProjectIds?.length === 0 ||
  projectIds.value.some(id => !projectOptions.value.some(option => option.value === id)) ||
  specIds.value.some(id => !specOptions.value.some(option => option.value === id)))
const query = computed<GlobalClausesQuery>(() => ({
  dimension: dimension.value, q: text.value.trim(),
  projectIds: projectIds.value.length ? projectIds.value : props.homeProjectIds ?? [],
  specIds: specIds.value,
  activity: includeInactive.value ? 'all' : 'active',
  includePureTeam: online.value && !projectIds.value.length && !specIds.value.length && !props.homeProjectIds,
  offset: 0, limit: 100
}))
const result = shallowRef<GlobalClausesResponse>()
const loading = shallowRef(false)
const error = shallowRef('')
let request: AbortController | undefined

function clear() {
  debounce.cancel()
  request?.abort()
  loading.value = false
  result.value = undefined
  error.value = ''
}
async function read(append = false) {
  const previous = append ? result.value : undefined
  if (append && (loading.value || !previous?.hasMore)) return
  if (!append) clear()
  if (expired.value || unavailable.value || document.hidden) return
  request?.abort()
  const controller = new AbortController()
  request = controller
  loading.value = true
  error.value = ''
  try {
    const page = await queryGlobalClauses({ ...query.value, offset: previous?.items.length ?? 0 }, controller.signal)
    if (controller.signal.aborted) return
    if (previous && !!previous.notices?.length !== !!page.notices?.length) {
      // A change in available sources shifts the offsets of mixed local/team results.
      await read()
      return
    }
    result.value = previous ? { ...page, items: [...previous.items, ...page.items] } : page
  } catch {
    if (controller.signal.aborted) return
    result.value = undefined
    error.value = '暂时无法读取当前范围的条款。'
  } finally {
    if (request === controller) loading.value = false
  }
}
const debounce = useDebounceFn(() => read(), 180)
function refresh() { return read() }
watch([() => JSON.stringify(query.value), unavailable, expired], () => {
  clear()
  if (!unavailable.value && !expired.value) {
    loading.value = true
    void debounce()
  }
}, { immediate: true, flush: 'sync' })
useRealtimeTopic('team', () => { if (query.value.includePureTeam) void refresh() }, { includeResync: true })
useEventListener(document, 'visibilitychange', () => {
  if (document.hidden && query.value.includePureTeam) clear()
  else if (!document.hidden) void refresh()
})
onScopeDispose(clear)

// 只对列表预览去重。展开、查看原文和全文检索仍使用完整条款。
function clausePreview(row: GlobalClause) {
  const [first = '', ...tail] = row.summary.split('\n')
  const cells = row.cells ?? clauseCells(first)
  if (!cells) return row.kind === 'fr' ? requirementBody(row) || row.title : row.summary
  const compact = (value: string) => value.replace(/[\s*`：:]/g, '')
  const parts = cells.slice()
  const head = compact(parts[0] ?? '')
  if (head === compact(row.id + row.title)) parts.shift()
  else if (head === compact(row.id)) {
    parts.shift()
    if (compact(parts[0] ?? '') === compact(row.title)) parts.shift()
  }
  return [parts.filter(Boolean).join(' · '), ...tail].join('\n').trim()
}

function destination(row: GlobalClause) {
  const path = row.specId ? '/specs/' + encodeURIComponent(row.specId)
    : row.teamSpecId ? '/specs/team/' + encodeURIComponent(row.teamSpecId) : undefined
  return path ? { path, query: { tab: 'clauses', clause: row.id, return: route.fullPath } } : undefined
}
defineExpose({ refresh, loading })
</script>

<template>
  <section class="panel flex min-h-0 flex-1 flex-col gap-3" aria-label="需求与验收索引">
    <div class="flex flex-wrap items-center gap-2 px-3 pt-3">
      <div role="group" class="segmented" aria-label="条款类型">
        <Button type="button" variant="ghost" size="sm" :aria-pressed="dimension === 'fr'" @click="change({ cDim: 'fr' })">需求 FR</Button>
        <Button type="button" variant="ghost" size="sm" :aria-pressed="dimension === 'ac'" @click="change({ cDim: 'ac' })">验收 AC</Button>
      </div>
      <Input class="min-w-36 flex-1" type="search" :model-value="text" maxlength="1024" placeholder="搜索编号或原文" aria-label="搜索编号或原文"
        @update:model-value="change({ cQ: String($event) || undefined })" />
      <SingleSelect class="max-w-52" :model-value="project" :options="projectOptions" aria-label="限定工程"
        @update:model-value="change({ cProject: $event, cSpec: '' })" />
      <SingleSelect class="clause-spec-trigger" content-class="clause-spec-menu"
        :model-value="spec" :options="specOptions" aria-label="限定规格"
        @update:model-value="change({ cSpec: $event })" />
      <Button v-if="projectIds.length > 1 || specIds.length > 1 || (unavailable && !viewUnavailable)" type="button" variant="ghost" size="sm"
        @click="change({ cProject: '', cSpec: '' })">清除范围筛选</Button>
      <label class="flex items-center gap-1.5">
        <Checkbox :model-value="includeInactive" @update:model-value="change({ cInactive: $event ? '1' : undefined })" />
        显示停用记录
      </label>
      <Button v-if="!hideRefreshButton" type="button" variant="outline" size="sm" :disabled="loading || unavailable" @click="refresh">刷新条款</Button>
    </div>
    <p v-if="unavailable" role="status" class="muted px-3 pb-3">当前工程或规格范围不可用，请重新选择。</p>
    <p v-else-if="error" role="alert" class="notice error">
      {{ error }} <Button type="button" variant="outline" @click="refresh">重试</Button>
    </p>
    <LoadingRegion v-else :loading="loading && !result" variant="table" :columns="3" :rows="5" label="正在读取条款">
      <template v-if="result">
        <p v-if="!online" class="muted px-3" role="status">当前离线，只显示可读取的本机条款。</p>
        <p v-for="notice in result.notices" :key="notice" role="status" class="muted px-3">{{ notice }}</p>
        <p v-if="result.total || !result.notices?.length" role="status" class="muted mb-2 px-3">当前可查 {{ result.total }} 条{{ dimension === 'fr' ? '需求' : '验收' }}</p>
        <div v-if="result.items.length" v-scroll-edges class="clause-results table-scroll table-scroll-bounded scroll-fade-y" tabindex="0">
          <Table class="spec-table clause-table">
            <TableCaption class="sr-only">条款与原规格</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" class="clause-id">编号</TableHead>
                <TableHead scope="col">{{ dimension === 'fr' ? '需求' : '验收条件' }}</TableHead>
                <TableHead scope="col" class="clause-origin">规格 / 工程</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="row in result.items" :key="row.key">
                <TableHead scope="row" class="clause-id">
                  <RouterLink v-if="destination(row)" class="text-link" :to="destination(row)!">{{ row.id }}</RouterLink>
                  <span v-else>{{ row.id }}</span>
                </TableHead>
                <TableCell class="whitespace-normal wrap-anywhere">
                  <strong class="clause-title">{{ row.title }}</strong>
                  <MarkdownReading v-if="row.summary && row.summary !== row.title" class="clause-description"
                    mode="disclosure" :source="row.summary" :preview-source="clausePreview(row)"
                    :headers="row.headers" :label="row.id + ' 条款'" />
                  <span class="clause-origin-inline row-sub">{{ row.specTitle }} · {{ row.projectName }}{{ row.specVersion ? " · " + row.specVersion.slice(0,10) : "" }}</span>
                </TableCell>
                <TableCell class="clause-origin whitespace-normal wrap-anywhere">
                  {{ row.specTitle }}
                  <span class="row-sub">{{ row.projectName }}<span v-if="row.specVersion" :title="row.specVersion"> · {{ row.specVersion.slice(0,10) }}</span></span>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Button v-if="result.hasMore" type="button" variant="outline" class="mx-auto mt-3 flex" :disabled="loading" @click="read(true)">
            {{ loading ? '正在读取…' : '加载更多' }}
          </Button>
        </div>
        <p v-else-if="!result.notices?.length" class="muted px-3">当前范围内未找到匹配条款。没有标准编号的内容可从规格正文查阅。</p>
      </template>
    </LoadingRegion>
  </section>
</template>

<style scoped>
:global(.single-select-trigger.clause-spec-trigger) { max-width: min(240px, 100%); }
/* 菜单挂载在页面外，宽度仍受 SingleSelect 的可用视口限制。 */
:global(.single-select-content.clause-spec-menu) {
  width: max(360px, var(--reka-select-trigger-width));
}
:global(.clause-spec-menu [data-slot="select-item"] > span:has(.single-select-description)) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  flex: 1;
  gap: 2px;
}
:global(.clause-spec-menu .single-select-description) {
  overflow-wrap: anywhere;
  font-size: 11.5px;
  font-weight: 400;
  color: var(--workbench-secondary);
}
.clause-results { container-type: inline-size; }
.clause-table { table-layout: fixed; }
.clause-table .clause-id { width: 108px; white-space: normal; overflow-wrap: anywhere; }
.clause-origin { width: clamp(176px, 22cqi, 320px); }
.clause-title { color: var(--workbench-text); font-size: 13px; font-weight: 500; }
.clause-description { color: var(--workbench-secondary); line-height: 1.55; }
.clause-origin-inline { display: none; }
@container (width < 620px) {
  .clause-origin { display: none; }
  .clause-origin-inline { display: block; margin-top: 4px; }
  .clause-table .clause-id { width: 80px; }
  .clause-table :is(th, td) { padding-inline: 8px; }
}
</style>
