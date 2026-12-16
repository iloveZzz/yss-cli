<script setup lang="ts">
import ClauseOverview from './ClauseOverview.vue'
import ClauseResults from './ClauseResults.vue'
import ClauseDrawer from './ClauseDrawer.vue'
import type { GlobalClause } from './clauseStatus'
import { computed, ref, shallowRef, watch, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import LoadingRegion from '@/components/LoadingRegion.vue'
import SingleSelect from '@/components/SingleSelect.vue'
import { FolderOpen, Search, SlidersHorizontal, X, CloudOff, LockKeyhole } from '@lucide/vue'
import { dateLabel, errorMessage, type ProjectRecord } from '@/services/workbench'
import {
  AC_BUCKET_META,
  AC_STATUS_BUCKETS,
  AUTHORITY_SOURCE_LABELS,
  queryGlobalClauses,
  type AcStatusBucket,
  type AuthoritySourceKind,
  type GlobalClausesQuery,
  type GlobalClausesResponse,
} from '@/services/workbench-clauses'

const props = withDefaults(
  defineProps<{
    projects: ProjectRecord[]
    homeProjectIds?: string[]
    hideRefreshButton?: boolean
  }>(),
  {
    hideRefreshButton: false,
  },
)

const route = useRoute()
const router = useRouter()

const data = shallowRef<GlobalClausesResponse | null>(null)
const items = shallowRef<GlobalClause[]>([])
const loading = shallowRef(false)
const loadingMore = shallowRef(false)
const error = shallowRef('')

function patchQuery(patch: Record<string, string | undefined>) {
  void router.replace({ query: { ...route.query, ...patch } })
}

const dimension = computed<'fr' | 'ac'>({
  get: () => (route.query.cDim === 'fr' ? 'fr' : 'ac'),
  set: (v) => patchQuery({ cDim: v === 'ac' ? undefined : v, cBucket: undefined, cCov: undefined }),
})

const searchText = computed({
  get: () => (typeof route.query.cQ === 'string' ? route.query.cQ : ''),
  set: (v) => patchQuery({ cQ: v.trim() ? v : undefined }),
})

const selectedProjectId = computed({
  get: () => {
    const chosen = route.query.cProject ?? route.query.project
    if (typeof chosen !== 'string' || (props.homeProjectIds && !props.homeProjectIds.includes(chosen))) return ''
    return chosen
  },
  set: (v) => patchQuery({ cProject: v, cSpec: undefined }),
})

const selectedSpecId = computed({
  get: () => (typeof route.query.cSpec === 'string' ? route.query.cSpec : ''),
  set: (v) => patchQuery({ cSpec: v || undefined }),
})

const selectedBucket = computed<AcStatusBucket | ''>(() => {
  const raw = typeof route.query.cBucket === 'string' ? route.query.cBucket : ''
  return (AC_STATUS_BUCKETS as readonly string[]).includes(raw) ? (raw as AcStatusBucket) : ''
})

const selectedAuthority = computed<AuthoritySourceKind | ''>({
  get: () => {
    const raw = typeof route.query.cSource === 'string' ? route.query.cSource : ''
    return Object.hasOwn(AUTHORITY_SOURCE_LABELS, raw) ? (raw as AuthoritySourceKind) : ''
  },
  set: (v) => patchQuery({ cSource: v || undefined }),
})

const coverageFilter = computed<'all' | 'covered' | 'uncovered'>({
  get: () => (route.query.cCov === 'covered' || route.query.cCov === 'uncovered' ? route.query.cCov : 'all'),
  set: (v) => patchQuery({ cCov: v === 'all' ? undefined : v }),
})

const pendingOqOnly = computed({
  get: () => route.query.cOq === '1',
  set: (v) => patchQuery({ cOq: v ? '1' : undefined }),
})

const driftOnly = computed({
  get: () => route.query.cDrift === '1',
  set: (v) => patchQuery({ cDrift: v ? '1' : undefined }),
})

const includeClosed = computed({
  get: () => route.query.cClosed === '1',
  set: (v) => patchQuery({ cClosed: v ? '1' : undefined }),
})

const includeInactive = computed({
  get: () => route.query.cInactive === '1',
  set: (v) => patchQuery({ cInactive: v ? '1' : undefined }),
})

const scopedProjectIds = computed<string[]>(() => {
  const home = props.homeProjectIds
  const chosen = selectedProjectId.value ? [selectedProjectId.value] : []
  return chosen.length ? chosen : (home ?? [])
})

const scopedEmptyByHome = computed(() => Boolean(props.homeProjectIds && props.homeProjectIds.length === 0))

// A stale project in a deep link must never turn an empty Home intersection into a global query.
const effectiveQuery = computed<GlobalClausesQuery>(() => ({
  dimension: dimension.value,
  sort: route.query.cSort === 'number' ? 'number' : 'risk',
  q: searchText.value.trim(),
  projectIds: scopedProjectIds.value,
  includeSpecOptions: !!selectedSpecId.value,
  specIds: selectedSpecId.value ? [selectedSpecId.value] : [],
  statusBuckets: dimension.value === 'ac' && selectedBucket.value ? [selectedBucket.value] : [],
  authoritySources: selectedAuthority.value ? [selectedAuthority.value] : [],
  coverage: dimension.value === 'fr' ? coverageFilter.value : 'all',
  ...(pendingOqOnly.value ? { hasPendingOq: true } : {}),
  ...(driftOnly.value ? { hasDrift: true } : {}),
  activity: includeInactive.value ? 'all' : 'active',
  includeClosed: includeClosed.value,
  offset: 0,
  limit: 100,
}))

const projectOptions = computed(() => {
  const allowed = props.homeProjectIds ? new Set(props.homeProjectIds) : null
  const list = props.projects.filter((p) => (includeInactive.value || p.active) && (!allowed || allowed.has(p.id)))
  return [
    { value: '', label: '全部工程' },
    ...list.map((p) => ({ value: p.id, label: p.active ? p.name : `${p.name}（已停用）` })),
  ]
})

const specOptions = computed(() => {
  const list = (data.value?.availableSpecs ?? []).filter((s) => s.specId)
  return [
    { value: '', label: '全部 Spec' },
    ...list.map((s) => ({ value: s.specId!, label: `${s.title} · ${s.projectName}` })),
  ]
})

const authorityOptions = [
  { value: '', label: '全部权威来源' },
  { value: 'team', label: AUTHORITY_SOURCE_LABELS.team },
  { value: 'teamOfflineUnverified', label: AUTHORITY_SOURCE_LABELS.teamOfflineUnverified },
  { value: 'teamCancelled', label: AUTHORITY_SOURCE_LABELS.teamCancelled },
  { value: 'localArchive', label: AUTHORITY_SOURCE_LABELS.localArchive },
  { value: 'botLocal', label: AUTHORITY_SOURCE_LABELS.botLocal },
  { value: 'none', label: AUTHORITY_SOURCE_LABELS.none },
]

const position = ref(-1)
const pageChanged = ref(false)
const linked = ref('')
const trigger = shallowRef<HTMLElement>()
const row = computed(() => items.value[position.value])
function closeDrawer() {
  position.value = -1
  linked.value = ''
}
function open(i: number, element: HTMLElement, link = '') {
  trigger.value = element
  position.value = i
  linked.value = link
}
async function move(step: number) {
  const target = position.value + step
  const origin = row.value
  if (target >= items.value.length && data.value?.hasMore) await runQuery(true)
  if (origin !== row.value) return
  if (position.value >= 0 && items.value[target] && target === position.value + step) {
    linked.value = ''
    position.value = target
  }
}
let activeAbort: AbortController | null = null
let debounceTimer: ReturnType<typeof setTimeout> | undefined

async function runQuery(append = false) {
  clearTimeout(debounceTimer)
  if (!append) closeDrawer()
  if (scopedEmptyByHome.value) {
    data.value = null
    items.value = []
    loading.value = false
    return
  }
  activeAbort?.abort()
  const controller = new AbortController()
  activeAbort = controller
  if (append) loadingMore.value = true
  else {
    loading.value = true
    loadingMore.value = false
  }
  error.value = ''
  try {
    const payload: GlobalClausesQuery = {
      ...effectiveQuery.value,
      offset: append ? items.value.length : 0,
    }
    const res = await queryGlobalClauses(payload, controller.signal)
    if (controller.signal.aborted) return
    if (
      append &&
      data.value &&
      (res.snapshot !== data.value.snapshot ||
        res.total !== data.value.total ||
        JSON.stringify(res.availableSpecs) !== JSON.stringify(data.value.availableSpecs))
    ) {
      pageChanged.value = true
      await runQuery(false)
      return
    }
    data.value = res
    items.value = append ? [...items.value, ...res.items] : [...res.items]
  } catch (e) {
    if (!controller.signal.aborted) {
      error.value = errorMessage(e)
      if (!append) {
        data.value = null
        items.value = []
      }
    }
  } finally {
    if (!controller.signal.aborted) {
      loading.value = false
      loadingMore.value = false
    }
  }
}

watch(
  () => JSON.stringify([effectiveQuery.value, scopedEmptyByHome.value]),
  () => {
    clearTimeout(debounceTimer)
    activeAbort?.abort()
    closeDrawer()
    loading.value = true
    loadingMore.value = false
    error.value = ''
    pageChanged.value = false
    items.value = []
    debounceTimer = setTimeout(() => {
      void runQuery(false)
    }, 120)
  },
  { immediate: true },
)

const clearedDetails = {
  cQ: undefined,
  cBucket: undefined,
  cSource: undefined,
  cCov: undefined,
  cOq: undefined,
  cDrift: undefined,
}
function clearFilters(all = false) {
  patchQuery({ ...clearedDetails, ...(all ? { cClosed: undefined, cInactive: undefined } : {}) })
}

function clickBucketCard(bucket: AcStatusBucket | '') {
  patchQuery({
    ...(!bucket ? clearedDetails : {}),
    cDim: undefined, // 'ac'
    cBucket: !bucket || selectedBucket.value === bucket ? undefined : bucket,
    cCov: undefined,
  })
}

function clickFrMetric(kind: 'all' | 'uncovered' | 'pendingOq') {
  patchQuery({
    ...clearedDetails,
    cDim: 'fr',
    cCov: kind === 'uncovered' ? (coverageFilter.value === 'uncovered' ? undefined : 'uncovered') : undefined,
    cOq: kind === 'pendingOq' ? (pendingOqOnly.value ? undefined : '1') : undefined,
  })
}

function openSpecClauses(specId: string | null, teamSpecId: string | null, clauseId: string, dim: 'fr' | 'ac') {
  if (specId) {
    void router.push({
      path: `/specs/${specId}`,
      query: { tab: 'clauses', cView: dim === 'ac' ? 'ac' : undefined, clause: clauseId },
    })
  } else if (teamSpecId) {
    void router.push({
      path: `/specs/team/${teamSpecId}`,
      query: { tab: 'clauses', clause: clauseId },
    })
  }
}

function locateClauseInSpecSource(specId: string, clauseId: string, sectionHeading: string) {
  void router.push({
    path: `/specs/${specId}`,
    query: { locate: clauseId, locateSection: sectionHeading || undefined },
  })
}

function scopeFootnote(summary: GlobalClausesResponse['summary']): string {
  const modeParts = [
    summary.activity === 'all' ? '含停用记录' : '仅启用记录',
    summary.includesClosed ? '含已完成/已取消' : '仅活跃未关闭',
  ]
  const details: string[] = [`本地 ${summary.localSpecCount} 篇`]
  if (summary.pureTeamSpecCount > 0) {
    details.push(
      `纯团队未检出 ${summary.pureTeamSpecCount} 篇（仅计 AC，未解析 FR${summary.offlinePureTeamSpecCount > 0 ? `；其中 ${summary.offlinePureTeamSpecCount} 篇离线待刷新` : ''}）`,
    )
  }
  const skips: string[] = []
  if (summary.noStandardIdSpecCount > 0) skips.push(`${summary.noStandardIdSpecCount} 篇无标准编号`)
  if (summary.unreadableSpecCount > 0) skips.push(`${summary.unreadableSpecCount} 篇源不可读`)
  if (summary.adoptedOnlyRemovedCount > 0)
    skips.push(`另含 ${summary.adoptedOnlyRemovedCount} 条仅采用版存在差异行未计入正文 AC 总数`)
  return `当前统计基于 ${summary.visibleSpecCount} 篇可见 Spec（${modeParts.join(' · ')}；${details.join('，')}）${skips.length ? `；${skips.join('，')}` : ''}。`
}

onBeforeUnmount(() => {
  activeAbort?.abort()
  clearTimeout(debounceTimer)
})
const chips = computed(() =>
  [
    [
      'cBucket',
      dimension.value === 'ac' && selectedBucket.value ? AC_BUCKET_META[selectedBucket.value].label : '',
    ],
    [
      'cCov',
      dimension.value === 'fr' && coverageFilter.value !== 'all'
        ? coverageFilter.value === 'covered'
          ? '有 AC 覆盖'
          : '无 AC 覆盖'
        : '',
    ],
    ['cSource', selectedAuthority.value ? AUTHORITY_SOURCE_LABELS[selectedAuthority.value] : ''],
    ['cOq', pendingOqOnly.value ? '受待确认事项影响' : ''],
    ['cDrift', driftOnly.value ? '版本差异' : ''],
    ['cClosed', includeClosed.value ? '含已完成 / 已取消' : ''],
    ['cInactive', includeInactive.value ? '含停用记录' : ''],
  ].filter(([, label]) => label),
)
const scopeMessage = computed(() => {
  const s = data.value?.summary
  if (!s) return ''
  return [
    s.pureTeamSpecCount && '纯团队 ' + s.pureTeamSpecCount + ' 篇仅计 AC',
    s.offlinePureTeamSpecCount && '离线待刷新 ' + s.offlinePureTeamSpecCount + ' 篇',
    s.noStandardIdSpecCount && '无标准编号 ' + s.noStandardIdSpecCount + ' 篇',
    s.unreadableSpecCount && '不可读取 ' + s.unreadableSpecCount + ' 篇',
    s.adoptedOnlyRemovedCount && '仅采用版存在 ' + s.adoptedOnlyRemovedCount + ' 条，未计入正文',
  ]
    .filter(Boolean)
    .join(' · ')
})
defineExpose({ refresh: () => runQuery(false), loading })
</script>
<template>
  <section class="global-clauses" aria-label="全局 FR 与 AC 索引与统计" :aria-busy="loading">
    <div v-if="error" class="notice" role="alert">
      {{ error }}<Button variant="outline" @click="runQuery(!!data)">重试</Button>
    </div>
    <div v-if="scopedEmptyByHome" class="empty panel">
      <FolderOpen />
      <h2>当前产品 Home 尚未关联本地工程</h2>
      请切换产品 Home 或查看全部范围。
    </div>
    <LoadingRegion v-else-if="!data && loading" :loading="true" variant="table" :rows="6" label="正在读取规格…" />
    <template v-else-if="data">
      <div v-if="data.teamFreshness === 'cached' || data.teamFreshness === 'offlineUnverified'" class="notice">
        <CloudOff />{{ data.teamFreshness === 'cached' ? '团队离线，显示缓存数据' : '团队服务不可达，归属待核对' }}
        {{ data.teamReadAt ? dateLabel(data.teamReadAt) : '' }}
      </div>
      <div v-if="pageChanged" role="status" class="notice">
        条款列表已变化，已从第一页重新加载。<Button variant="ghost" @click="pageChanged = false">知道了</Button>
      </div>
      <div v-if="scopeMessage" class="notice">{{ scopeMessage }}</div>
      <ClauseOverview
        v-if="data.summary.visibleSpecCount"
        :summary="data.summary"
        :scope="scopeFootnote(data.summary)"
        :bucket="dimension === 'ac' ? selectedBucket : ''"
        :active="
          dimension === 'fr'
            ? pendingOqOnly
              ? 'pendingOq'
              : coverageFilter === 'uncovered'
                ? 'uncovered'
                : 'all'
            : ''
        "
        :hide-refresh="hideRefreshButton"
        :loading="loading"
        :updated="new Date(data.readAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })"
        @metric="clickFrMetric"
        @select="clickBucketCard"
        @refresh="runQuery()"
      />
      <section class="panel list">
        <div class="bar">
          <div class="seg">
            <Button variant="ghost" :aria-pressed="dimension === 'ac'" @click="dimension = 'ac'"
              >验收项 <small>{{ data.summary.acTotal }}</small></Button
            >
            <Button variant="ghost" :aria-pressed="dimension === 'fr'" @click="dimension = 'fr'"
              >规则 <small>{{ data.summary.frTotal }}</small></Button
            >
          </div>
          <div class="search">
            <Search /><Input
              v-model="searchText"
              aria-label="搜索条款"
              placeholder="搜索编号、标题或内容"
            /><Button v-if="searchText" variant="ghost" aria-label="清空搜索" @click="searchText = ''"
              ><X
            /></Button>
          </div>
          <span class="grow" />
          <SingleSelect
            v-model="selectedProjectId"
            :options="projectOptions"
            name="cProject"
            aria-label="按工程筛选"
            class="ctrl"
          />
          <SingleSelect
            v-model="selectedSpecId"
            :options="specOptions"
            name="cSpec"
            aria-label="按 Spec 筛选"
            class="ctrl"
          />
          <Popover
            ><PopoverTrigger as-child
              ><Button variant="outline" class="ctrl"
                ><SlidersHorizontal />筛选 {{ chips.length || '' }}</Button
              ></PopoverTrigger
            >
            <PopoverContent align="end" class="global-clause-filters"
              ><div class="filter">
                <strong>统计范围</strong>
                <label><Checkbox v-model="includeClosed" />包含已完成 / 已取消</label>
                <label><Checkbox v-model="includeInactive" />包含停用记录</label>
                <strong>明细条件</strong>
                <SingleSelect
                  v-model="selectedAuthority"
                  :options="authorityOptions"
                  name="cSource"
                  aria-label="按权威来源筛选"
                />
                <label><Checkbox v-model="pendingOqOnly" />受待确认事项影响</label>
                <label><Checkbox v-model="driftOnly" />存在版本差异</label>
                <Button variant="outline" @click="clearFilters()">清除明细条件</Button>
              </div></PopoverContent
            ></Popover
          >
          <SingleSelect
            :model-value="effectiveQuery.sort"
            @update:model-value="patchQuery({ cSort: $event === 'number' ? 'number' : undefined })"
            :options="[
              { value: 'risk', label: '异常优先' },
              { value: 'number', label: '编号顺序' },
            ]"
            class="ctrl"
            aria-label="排序"
          />
        </div>
        <div v-if="chips.length || searchText" class="chips">
          <Button
            v-for="[key, label] in chips"
            :key="key"
            variant="secondary"
            @click="patchQuery({ [key]: undefined })"
            >{{ label }}<X /></Button
          ><Button variant="link" @click="clearFilters(true)">清除条件</Button><span class="grow" />命中
          {{ data.total }} 条
        </div>
        <LoadingRegion v-if="loading" :loading="true" variant="table" :rows="6" label="正在查询…" />
        <div v-else-if="!data.summary.visibleSpecCount" class="empty">
          <FolderOpen />
          <h2>当前范围暂无可统计的规格</h2>
          <p>切换工程或调整统计范围，查看规则覆盖和验收状态。</p>
          <Button v-if="selectedProjectId || selectedSpecId" @click="selectedProjectId = ''"
            >重置工程和规格</Button
          >
          <Button v-else @click="router.push('/projects')">查看关联工程</Button
          ><Button variant="ghost" @click="runQuery()">刷新</Button>
        </div>
        <ClauseResults
          v-else-if="items.length"
          :items="items"
          :dimension="dimension"
          :has-more="data.hasMore"
          :busy="loadingMore"
          @more="runQuery(true)"
          @open="open"
          @locate="locateClauseInSpecSource"
        />
        <div v-else class="empty">
          <Search />
          <h2>
            {{
              data.summary.frTotal + data.summary.acTotal
                ? '没有匹配的' + (dimension === 'fr' ? '规则' : '验收项')
                : '暂无可识别条款'
            }}
          </h2>
          <Button
            v-if="chips.some(([key]) => !['cClosed', 'cInactive'].includes(key)) || searchText"
            variant="outline"
            @click="clearFilters()"
            >清除明细条件</Button
          ><Button v-else variant="outline" @click="router.replace({ query: { ...route.query, view: undefined } })"
            >查看 Spec 列表</Button
          >
        </div>
        <footer>
          共 {{ data.total }} 条 · 已加载 {{ items.length }} 条<span class="grow" /><LockKeyhole />只读
        </footer>
      </section>
      <ClauseDrawer
        v-if="row"
        :row="row"
        :link="linked"
        :include-inactive="includeInactive"
        :position="position"
        :total="data.total"
        :busy="loadingMore"
        :error="error"
        :trigger="trigger"
        @close="closeDrawer"
        @move="move"
        @locate="locateClauseInSpecSource"
        @detail="openSpecClauses"
      />
    </template>
  </section>
</template>

<style scoped>
.global-clauses,
.drawer,
.filter {
  --ink: #192943;
  --mut: #62728b;
  --line: #e2e8f1;
  --blue: #335cdb;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.grow {
  flex: 1;
}
svg {
  width: 16px;
  height: 16px;
  flex: none;
}
small,
.refresh,
.info,
footer {
  font-size: 12px;
  color: var(--mut);
  font-weight: 400;
}
.panel {
  border-radius: 13px;
  background: #fffffff5;
  border: 1px solid #dbe3ee;
  box-shadow: 0 2px 5px #19294304;
}
.list {
  min-height: 0;
  display: flex;
  flex-direction: column;
  flex: 1;
  overflow: hidden;
}
.bar,
.chips {
  padding: 13px 17px;
  flex-wrap: wrap;
}
.chips {
  padding-top: 0;
  color: var(--mut);
  font-size: 12px;
}
.seg {
  background: #eef2f8;
  padding: 3px;
  border-radius: 8px;
  gap: 2px;
}
.seg button {
  height: 27px;
  font-size: 13px;
  padding: 0 13px;
  gap: 7px;
  color: #52607b;
}
.seg button[aria-pressed='true'] {
  background: white;
  box-shadow: 0 1px 4px #25304b20;
  color: var(--blue);
  font-weight: 600;
}
.seg small {
  color: inherit;
}
.search {
  position: relative;
  flex: 1 1 210px;
  max-width: 410px;
}
.search input {
  height: 32px;
  font-size: 13px;
  padding-inline: 32px;
  border: 1px solid #d6dfec;
  box-shadow: none;
}
.search > svg,
.search button {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--mut);
}
.search button {
  left: auto;
  right: 6px;
}
button.ctrl {
  font-size: 12.5px;
  height: 32px;
  gap: 7px;
  padding: 0 11px;
  border-color: #d9e1ee;
  box-shadow: none;
  border-radius: 7px;
  color: #384963;
}
.ctrl svg,
.refresh svg,
.chips svg {
  width: 15px !important;
  height: 15px !important;
}
.filter {
  display: grid;
  gap: 13px;
}
footer {
  padding: 10px 20px;
  border-top: 1px solid var(--line);
  gap: 6px;
}
footer svg {
  width: 13px;
}
.empty {
  display: flex;
  align-items: center;
  flex-direction: column;
  justify-content: center;
  gap: 12px;
  flex: 1;
  color: var(--mut);
  padding: 20px;
  text-align: center;
}
.empty > svg {
  width: 78px;
  height: 78px;
  padding: 16px;
  background: #eff5ff;
  color: #4a75e1;
  border-radius: 24px;
  stroke-width: 1.4;
}
.notice,
.hint {
  background: #fff6e3;
  color: #916019;
  padding: 6px 14px;
  border-radius: 7px;
}
@container clauses (max-width: 1090px) {
  .bar .grow {
    display: none;
  }
  .bar {
    gap: 6px;
  }
  .seg button {
    padding: 0 8px;
  }
  .search {
    flex-basis: 145px;
  }
}
@container clauses (max-width: 610px) {
  .bar {
    padding: 10px;
  }
  .search {
    max-width: none;
  }
  .ctrl {
    max-width: 100%;
  }
}
.global-clauses {
  container: clauses / inline-size;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  min-height: 420px;
  overflow-y: auto;
  height: calc(100dvh - 140px);
  flex: 1;
}
.bar,
.seg,
.chips,
footer,
.notice,
.filter label {
  display: flex;
  align-items: center;
  gap: 9px;
}
.bar .ctrl {
  width: auto;
  max-width: 160px;
  min-height: 32px;
}
:global(.global-clause-filters) {
  width: 235px;
}
.list {
  min-height: 235px;
}
@container clauses (max-width:900px) {
  .list {
    flex: none;
    min-height: 390px;
  }
}
</style>
