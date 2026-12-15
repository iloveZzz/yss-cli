<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Empty, EmptyContent, EmptyDescription, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingRegion from '@/components/LoadingRegion.vue'
import SingleSelect from '@/components/SingleSelect.vue'
import { ExternalLink, LocateFixed, RefreshCw, Search } from '@lucide/vue'
import { dateLabel, dshReadOnlyView, errorMessage, type ProjectRecord } from '@/services/workbench'
import {
  AC_BUCKET_META,
  AC_STATUS_BUCKETS,
  AUTHORITY_SOURCE_LABELS,
  DRIFT_LABELS,
  FR_SUMMARY_META,
  OQ_STATE_LABELS,
  queryGlobalClauses,
  type AcStatusBucket,
  type AuthoritySourceKind,
  type GlobalAcRow,
  type GlobalClausesQuery,
  type GlobalClausesResponse,
  type GlobalFrRow,
} from '@/services/workbench-clauses'

const props = withDefaults(defineProps<{
  projects: ProjectRecord[]
  homeProjectIds?: string[]
  hideRefreshButton?: boolean
}>(), {
  hideRefreshButton: false,
})

const route = useRoute()
const router = useRouter()

const data = shallowRef<GlobalClausesResponse | null>(null)
const items = ref<Array<GlobalFrRow | GlobalAcRow>>([])
const loading = shallowRef(false)
const loadingMore = shallowRef(false)
const error = shallowRef('')

function patchQuery(patch: Record<string, string | undefined>) {
  void router.replace({ query: { ...route.query, ...patch } })
}

const dimension = computed<'fr' | 'ac'>({
  get: () => (route.query.cDim === 'fr' ? 'fr' : 'ac'),
  set: (v) => patchQuery({ cDim: v === 'ac' ? undefined : v }),
})

const searchText = computed({
  get: () => (typeof route.query.cQ === 'string' ? route.query.cQ : ''),
  set: (v) => patchQuery({ cQ: v.trim() ? v : undefined }),
})

const selectedProjectId = computed({
  get: () => {
    if (typeof route.query.cProject === 'string' && route.query.cProject) return route.query.cProject
    if (typeof route.query.project === 'string' && route.query.project) return route.query.project
    return ''
  },
  set: (v) => patchQuery({ cProject: v || undefined, cSpec: undefined }),
})

const selectedSpecId = computed({
  get: () => (typeof route.query.cSpec === 'string' ? route.query.cSpec : ''),
  set: (v) => patchQuery({ cSpec: v || undefined }),
})

const selectedBucket = computed<AcStatusBucket | ''>({
  get: () => {
    const raw = typeof route.query.cBucket === 'string' ? route.query.cBucket : ''
    return (AC_STATUS_BUCKETS as readonly string[]).includes(raw) ? (raw as AcStatusBucket) : ''
  },
  set: (v) => patchQuery({ cBucket: v || undefined }),
})

const selectedAuthority = computed<AuthoritySourceKind | ''>({
  get: () => {
    const raw = typeof route.query.cSource === 'string' ? route.query.cSource : ''
    return raw in AUTHORITY_SOURCE_LABELS ? (raw as AuthoritySourceKind) : ''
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
  if (home && home.length > 0) {
    if (chosen.length > 0) {
      return chosen.filter(id => home.includes(id))
    }
    return home
  }
  return chosen
})

const scopedEmptyByHome = computed(() => Boolean(props.homeProjectIds && props.homeProjectIds.length === 0))

const effectiveQuery = computed<GlobalClausesQuery>(() => ({
  dimension: dimension.value,
  q: searchText.value.trim(),
  projectIds: scopedProjectIds.value,
  specIds: selectedSpecId.value ? [selectedSpecId.value] : [],
  statusBuckets: selectedBucket.value ? [selectedBucket.value] : [],
  authoritySources: selectedAuthority.value ? [selectedAuthority.value] : [],
  coverage: coverageFilter.value,
  ...(pendingOqOnly.value ? { hasPendingOq: true } : {}),
  ...(driftOnly.value ? { hasDrift: true } : {}),
  activity: includeInactive.value ? 'all' : 'active',
  includeClosed: includeClosed.value,
  offset: 0,
  limit: 100,
}))

const hasActiveFilters = computed(() =>
  Boolean(
    searchText.value.trim() ||
    selectedProjectId.value ||
    selectedSpecId.value ||
    selectedBucket.value ||
    selectedAuthority.value ||
    coverageFilter.value !== 'all' ||
    pendingOqOnly.value ||
    driftOnly.value ||
    includeClosed.value ||
    includeInactive.value,
  ),
)

const projectOptions = computed(() => {
  const allowed = props.homeProjectIds ? new Set(props.homeProjectIds) : null
  const list = props.projects.filter(p => (includeInactive.value || p.active) && (!allowed || allowed.has(p.id)))
  return [
    { value: '', label: '全部工程' },
    ...list.map(p => ({ value: p.id, label: p.active ? p.name : `${p.name}（已停用）` })),
  ]
})

const specOptions = computed(() => {
  const list = (data.value?.availableSpecs ?? []).filter(s => s.specId)
  return [
    { value: '', label: '全部 Spec' },
    ...list.map(s => ({ value: s.specId!, label: `${s.title} · ${s.projectName}` })),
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

let activeAbort: AbortController | null = null
let debounceTimer: ReturnType<typeof setTimeout> | undefined

async function runQuery(append = false) {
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
  else loading.value = true
  error.value = ''
  try {
    const payload: GlobalClausesQuery = {
      ...effectiveQuery.value,
      offset: append ? items.value.length : 0,
    }
    const res = await queryGlobalClauses(payload, controller.signal)
    if (controller.signal.aborted) return
    data.value = res
    items.value = append ? [...items.value, ...res.items] : [...res.items]
  } catch (e) {
    if (!controller.signal.aborted) error.value = errorMessage(e)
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
    debounceTimer = setTimeout(() => { void runQuery(false) }, 120)
  },
  { immediate: true },
)

function clearFilters() {
  patchQuery({
    cQ: undefined,
    cProject: undefined,
    cSpec: undefined,
    cBucket: undefined,
    cSource: undefined,
    cCov: undefined,
    cOq: undefined,
    cDrift: undefined,
    cClosed: undefined,
    cInactive: undefined,
  })
}

function clickBucketCard(bucket: AcStatusBucket) {
  patchQuery({
    cDim: undefined, // 'ac'
    cBucket: selectedBucket.value === bucket ? undefined : bucket,
    cCov: undefined,
  })
}

function clickFrMetric(kind: 'all' | 'uncovered' | 'pendingOq') {
  patchQuery({
    cDim: 'fr',
    cBucket: undefined,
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
  const details: string[] = [
    `本地 ${summary.localSpecCount} 篇`,
  ]
  if (summary.pureTeamSpecCount > 0) {
    details.push(
      `纯团队未检出 ${summary.pureTeamSpecCount} 篇（仅计 AC，未解析 FR${summary.offlinePureTeamSpecCount > 0 ? `；其中 ${summary.offlinePureTeamSpecCount} 篇离线待刷新` : ''}）`,
    )
  }
  const skips: string[] = []
  if (summary.noStandardIdSpecCount > 0) skips.push(`${summary.noStandardIdSpecCount} 篇无标准编号`)
  if (summary.unreadableSpecCount > 0) skips.push(`${summary.unreadableSpecCount} 篇源不可读`)
  if (summary.adoptedOnlyRemovedCount > 0) skips.push(`另含 ${summary.adoptedOnlyRemovedCount} 条仅采用版存在差异行未计入正文 AC 总数`)
  return `当前统计基于 ${summary.visibleSpecCount} 篇可见 Spec（${modeParts.join(' · ')}；${details.join('，')}）${skips.length ? `；${skips.join('，')}` : ''}。`
}

const frRows = computed(() => items.value.filter((item): item is GlobalFrRow => item.kind === 'fr'))
const acRows = computed(() => items.value.filter((item): item is GlobalAcRow => item.kind === 'ac'))

defineExpose({ refresh: () => runQuery(false), loading })
</script>

<template>
  <section class="global-clauses" aria-label="全局 FR 与 AC 索引与统计">
    <Alert v-if="error" role="alert" class="notice error">
      {{ error }}
      <Button type="button" variant="outline" size="sm" @click="runQuery(false)">重试</Button>
    </Alert>

    <Empty v-if="scopedEmptyByHome" class="clauses-empty">
      <EmptyTitle>当前产品 Home 尚未关联本地工程</EmptyTitle>
      <EmptyDescription>切换产品 Home 或查看全部范围后即可统计对应工程的 FR 与 AC。</EmptyDescription>
    </Empty>

    <LoadingRegion v-else :loading="loading && !data" variant="table" :rows="6" label="正在聚合全局 FR 与 AC 统计…">
      <template v-if="data">
        <!-- 全局 9 桶闭合实数统计区（无单一百分比） -->
        <Card class="global-stats-card" data-glass-surface>
          <div class="stats-header">
            <div class="stats-title-group">
              <strong>全局 FR / AC 实数统计</strong>
              <Badge v-if="data.teamFreshness === 'cached'" variant="outline" class="tone-warning">
                团队离线缓存<template v-if="data.teamReadAt"> · {{ dateLabel(data.teamReadAt) }}</template>
              </Badge>
              <Badge v-else-if="data.teamFreshness === 'offlineUnverified'" variant="outline" class="tone-warning">
                团队服务不可达 · 归属项标为待核对
              </Badge>
            </div>
            <Button
              v-if="!hideRefreshButton"
              type="button"
              variant="outline"
              size="sm"
              :disabled="loading"
              @click="runQuery(false)"
            >
              <RefreshCw :size="14" :class="{ 'animate-spin': loading }" aria-hidden="true" />
              刷新统计
            </Button>
          </div>

          <p class="scope-footnote muted">{{ scopeFootnote(data.summary) }}</p>

          <div class="stat-rows">
            <div class="stat-row" role="group" aria-label="全局 FR 统计">
              <span class="stat-row-label">FR 规则</span>
              <button
                type="button"
                class="stat-chip"
                :class="{ active: dimension === 'fr' && coverageFilter === 'all' && !pendingOqOnly }"
                @click="clickFrMetric('all')"
              >
                <span>FR 总数</span>
                <strong class="tabular-nums">{{ data.summary.frTotal }}</strong>
              </button>
              <button
                type="button"
                class="stat-chip"
                :class="[data.summary.uncoveredFrCount > 0 ? 'tone-danger' : 'tone-muted', { active: dimension === 'fr' && coverageFilter === 'uncovered' }]"
                @click="clickFrMetric('uncovered')"
              >
                <span aria-hidden="true">!</span>
                <span>无 AC 覆盖</span>
                <strong class="tabular-nums">{{ data.summary.uncoveredFrCount }}</strong>
              </button>
              <button
                type="button"
                class="stat-chip"
                :class="[data.summary.pendingOqFrCount > 0 ? 'tone-warning' : 'tone-muted', { active: dimension === 'fr' && pendingOqOnly }]"
                @click="clickFrMetric('pendingOq')"
              >
                <span aria-hidden="true">?</span>
                <span>受待处理 OQ 影响</span>
                <strong class="tabular-nums">{{ data.summary.pendingOqFrCount }}</strong>
              </button>
              <Badge v-if="data.summary.driftSpecCount > 0" variant="outline" class="tone-warning">
                版本差异 Spec：{{ data.summary.driftSpecCount }} 篇
              </Badge>
            </div>

            <div class="stat-row" role="group" aria-label="全局 AC 9 互斥状态桶统计">
              <span class="stat-row-label">
                AC 验收（共 <strong class="tabular-nums">{{ data.summary.acTotal }}</strong> 条 · 9 桶闭合）
              </span>
              <button
                v-for="bucket in AC_STATUS_BUCKETS"
                :key="bucket"
                type="button"
                class="stat-chip"
                :class="[
                  `tone-${AC_BUCKET_META[bucket].tone}`,
                  { active: dimension === 'ac' && selectedBucket === bucket, zero: data.summary.bucketCounts[bucket] === 0 },
                ]"
                :title="`${AC_BUCKET_META[bucket].label}：${data.summary.bucketCounts[bucket]} 条`"
                @click="clickBucketCard(bucket)"
              >
                <span aria-hidden="true">{{ AC_BUCKET_META[bucket].symbol }}</span>
                <span>{{ AC_BUCKET_META[bucket].shortLabel }}</span>
                <strong class="tabular-nums">{{ data.summary.bucketCounts[bucket] }}</strong>
              </button>
            </div>
          </div>
        </Card>

        <!-- 全局筛选工具栏（与 Spec 列表筛选参数完全隔离） -->
        <Card class="global-filter-card" data-glass-surface>
          <div class="filter-bar">
            <div class="segmented" role="group" aria-label="明细维度切换">
              <Button type="button" variant="ghost" size="sm" :aria-pressed="dimension === 'ac'" @click="dimension = 'ac'">
                AC 验收明细（{{ data.summary.acTotal }}）
              </Button>
              <Button type="button" variant="ghost" size="sm" :aria-pressed="dimension === 'fr'" @click="dimension = 'fr'">
                FR 规则明细（{{ data.summary.frTotal }}）
              </Button>
            </div>

            <div class="filter-search">
              <Search :size="14" class="search-icon" aria-hidden="true" />
              <Input
                v-model="searchText"
                type="search"
                placeholder="跨 Spec 搜索编号、标题、规则或 Spec 名称…"
                aria-label="全局搜索 FR 或 AC"
                class="filter-search-input"
              />
            </div>

            <SingleSelect
              v-model="selectedProjectId"
              :options="projectOptions"
              name="cProject"
              aria-label="按工程筛选"
              class="filter-select"
            />
            <SingleSelect
              v-model="selectedSpecId"
              :options="specOptions"
              name="cSpec"
              aria-label="按 Spec 筛选"
              class="filter-select"
            />
            <SingleSelect
              v-model="selectedAuthority"
              :options="authorityOptions"
              name="cSource"
              aria-label="按权威来源筛选"
              class="filter-select"
            />
          </div>

          <div class="filter-toggles">
            <label class="toggle-item">
              <Checkbox :model-value="includeClosed" @update:model-value="includeClosed = $event === true" />
              <span>显示已完成/已取消</span>
            </label>
            <label class="toggle-item">
              <Checkbox :model-value="includeInactive" @update:model-value="includeInactive = $event === true" />
              <span>包含停用记录</span>
            </label>
            <label class="toggle-item">
              <Checkbox :model-value="pendingOqOnly" @update:model-value="pendingOqOnly = $event === true" />
              <span>仅看受 OQ 影响</span>
            </label>
            <label class="toggle-item">
              <Checkbox :model-value="driftOnly" @update:model-value="driftOnly = $event === true" />
              <span>仅看存在版本差异</span>
            </label>
            <Button v-if="hasActiveFilters" type="button" variant="ghost" size="sm" @click="clearFilters">
              重置全部筛选
            </Button>
            <span class="muted result-count tabular-nums">
              命中 {{ data.total }} 条（已加载 {{ items.length }}）
            </span>
          </div>
        </Card>

        <!-- 全局明细表：FR 维度 -->
        <div v-if="dimension === 'fr'" class="global-table-wrap" tabindex="0" role="region" aria-label="全局 FR 规则明细表">
          <Table v-if="frRows.length > 0" class="global-table">
            <TableHeader>
              <TableRow>
                <TableHead scope="col" class="col-id">FR 编号</TableHead>
                <TableHead scope="col" class="col-spec">所属工程 / Spec</TableHead>
                <TableHead scope="col">规则标题与摘要</TableHead>
                <TableHead scope="col" class="col-links">覆盖 AC</TableHead>
                <TableHead scope="col" class="col-state">关联 AC 汇总态</TableHead>
                <TableHead scope="col" class="col-actions">定位</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="row in frRows" :key="row.key">
                <TableCell class="col-id tabular-nums"><strong>{{ row.id }}</strong></TableCell>
                <TableCell class="col-spec">
                  <button type="button" class="spec-link-btn" @click="openSpecClauses(row.specId, null, row.id, 'fr')">
                    {{ row.specTitle }}
                  </button>
                  <div class="muted spec-sub">{{ row.projectName }}</div>
                </TableCell>
                <TableCell>
                  <div class="row-title"><MarkdownReading mode="summary" :source="row.title" /></div>
                  <p v-if="row.summary && row.summary !== row.title" class="row-summary muted"><MarkdownReading mode="summary" :source="row.summary" /></p>
                </TableCell>
                <TableCell class="col-links">
                  <span v-if="row.acRefs.length > 0" class="tabular-nums">{{ row.acRefs.join('、') }}</span>
                  <Badge v-else variant="outline" class="tone-danger">! 无 AC 覆盖</Badge>
                </TableCell>
                <TableCell class="col-state">
                  <div class="state-stack">
                    <Badge variant="outline" :class="`tone-${FR_SUMMARY_META[row.summaryState].tone}`">
                      {{ FR_SUMMARY_META[row.summaryState].symbol }} {{ FR_SUMMARY_META[row.summaryState].label }}
                      <template v-if="row.applicableCount > 0">（{{ row.passedCount }}/{{ row.applicableCount }}）</template>
                    </Badge>
                    <span v-if="row.unadoptedAddedCount > 0" class="muted sub-note">另含 {{ row.unadoptedAddedCount }} 条正文新增</span>
                    <span v-if="row.pendingOqs.length > 0" class="oq-note">
                      OQ：{{ row.pendingOqs.map(o => `${o.questionId}(${OQ_STATE_LABELS[o.state]})`).join('、') }}
                    </span>
                  </div>
                </TableCell>
                <TableCell class="col-actions">
                  <div class="action-pair">
                    <Button type="button" variant="ghost" size="sm" @click="locateClauseInSpecSource(row.specId, row.id, row.sectionHeading)">
                      <LocateFixed :size="14" aria-hidden="true" />
                      正文
                    </Button>
                    <Button type="button" variant="outline" size="sm" @click="openSpecClauses(row.specId, null, row.id, 'fr')">
                      <ExternalLink :size="13" aria-hidden="true" />
                      详情
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Empty v-else class="clauses-empty">
            <EmptyDescription>当前作用域与筛选条件下没有匹配的 FR 条款。</EmptyDescription>
            <EmptyContent v-if="hasActiveFilters">
              <Button type="button" variant="ghost" size="sm" @click="clearFilters">重置筛选</Button>
            </EmptyContent>
          </Empty>
        </div>

        <!-- 全局明细表：AC 维度 -->
        <div v-else class="global-table-wrap" tabindex="0" role="region" aria-label="全局 AC 验收明细表">
          <Table v-if="acRows.length > 0" class="global-table">
            <TableHeader>
              <TableRow>
                <TableHead scope="col" class="col-id">AC 编号</TableHead>
                <TableHead scope="col" class="col-spec">所属工程 / Spec</TableHead>
                <TableHead scope="col">验收场景与摘要</TableHead>
                <TableHead scope="col" class="col-links">关联 FR</TableHead>
                <TableHead scope="col" class="col-state">状态桶与权威来源</TableHead>
                <TableHead scope="col" class="col-actions">定位</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="row in acRows" :key="row.key">
                <TableCell class="col-id tabular-nums">
                  <strong>{{ row.id }}</strong>
                  <Badge v-if="!row.required && !row.excluded" variant="outline" class="tone-muted ml-1">可选</Badge>
                </TableCell>
                <TableCell class="col-spec">
                  <button type="button" class="spec-link-btn" @click="openSpecClauses(row.specId, row.teamSpecId, row.id, 'ac')">
                    {{ row.specTitle }}
                  </button>
                  <div class="muted spec-sub">
                    {{ row.projectName }}
                    <Badge v-if="row.pureTeamNoDisk" variant="outline" class="tone-info ml-1">纯团队·无磁盘正文</Badge>
                  </div>
                </TableCell>
                <TableCell>
                  <div class="row-title"><MarkdownReading mode="summary" :source="row.title" /></div>
                  <p v-if="row.summary && row.summary !== row.title" class="row-summary muted"><MarkdownReading mode="summary" :source="row.summary" /></p>
                  <p v-if="row.historicalPassedNote" class="oq-note">{{ row.historicalPassedNote }}</p>
                </TableCell>
                <TableCell class="col-links">
                  <span v-if="row.pureTeamNoDisk" class="muted">未解析 FR</span>
                  <span v-else-if="row.frRefs.length > 0" class="tabular-nums">{{ row.frRefs.join('、') }}</span>
                  <span v-else-if="row.undefinedFrRefs.length > 0" class="oq-note">未定义：{{ row.undefinedFrRefs.join('、') }}</span>
                  <span v-else class="muted">未关联特定 FR</span>
                </TableCell>
                <TableCell class="col-state">
                  <div class="state-stack">
                    <Badge variant="outline" :class="`tone-${AC_BUCKET_META[row.bucket].tone}`">
                      {{ AC_BUCKET_META[row.bucket].symbol }} {{ AC_BUCKET_META[row.bucket].label }}
                    </Badge>
                    <span class="muted sub-note">{{ AUTHORITY_SOURCE_LABELS[row.authoritySource] }}</span>
                    <Badge v-if="row.driftState !== 'none'" variant="outline" class="tone-warning">
                      {{ DRIFT_LABELS[row.driftState] }}
                    </Badge>
                  </div>
                </TableCell>
                <TableCell class="col-actions">
                  <div class="action-pair">
                    <Button
                      v-if="row.specId && !row.pureTeamNoDisk && row.line"
                      type="button"
                      variant="ghost"
                      size="sm"
                      @click="locateClauseInSpecSource(row.specId, row.id, row.sectionHeading)"
                    >
                      <LocateFixed :size="14" aria-hidden="true" />
                      正文
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      @click="openSpecClauses(row.specId, row.teamSpecId, row.id, 'ac')"
                    >
                      <ExternalLink :size="13" aria-hidden="true" />
                      详情
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Empty v-else class="clauses-empty">
            <EmptyDescription>当前作用域与筛选条件下没有匹配的 AC 条款。</EmptyDescription>
            <EmptyContent v-if="hasActiveFilters">
              <Button type="button" variant="ghost" size="sm" @click="clearFilters">重置筛选</Button>
            </EmptyContent>
          </Empty>
        </div>

        <div v-if="data.hasMore" class="load-more-row">
          <Button type="button" variant="outline" :disabled="loadingMore" @click="runQuery(true)">
            <LoadingIndicator :active="loadingMore" />
            {{ loadingMore ? '正在加载更多…' : `加载更多（剩余 ${data.total - items.length} 条）` }}
          </Button>
        </div>

        <p v-if="!dshReadOnlyView && data.readAt" class="muted global-foot">
          纯只读聚合视图 · 不修改 Spec 文件与确认摘要 · 最近读取 {{ dateLabel(data.readAt) }}
        </p>
      </template>
      <LoadingIndicator :active="loading && !!data" placement="overlay" />
    </LoadingRegion>
  </section>
</template>

<style scoped>
.global-clauses {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.global-stats-card,
.global-filter-card {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.stats-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.stats-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.scope-footnote {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
}
.stat-rows {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.stat-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.stat-row-label {
  font-size: 12px;
  color: var(--brand-color-text-secondary);
  margin-inline-end: 4px;
}
.stat-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-block-size: 28px;
  padding: 3px 9px;
  border-radius: 8px;
  border: 1px solid var(--yss-colors-border);
  background: var(--brand-color-bg-container);
  color: var(--brand-color-text);
  font-size: 12px;
  cursor: pointer;
}
.stat-chip:hover {
  border-color: var(--yss-color-primary-control);
}
.stat-chip.active {
  border-color: var(--yss-color-primary-control);
  background: var(--yss-colors-primary-bg);
  font-weight: 600;
}
.stat-chip.zero {
  opacity: 0.65;
}
.tone-danger {
  border-color: color-mix(in srgb, #bd3037 45%, var(--yss-colors-border));
  color: #a6262c;
}
.tone-warning {
  border-color: color-mix(in srgb, #c27803 45%, var(--yss-colors-border));
  color: #8f5600;
}
.tone-info {
  border-color: color-mix(in srgb, #3e6ae1 45%, var(--yss-colors-border));
  color: #2952be;
}
.tone-success {
  border-color: color-mix(in srgb, #1c7d48 45%, var(--yss-colors-border));
  color: #16663a;
}
.tone-muted {
  color: var(--brand-color-text-secondary);
}
.filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.filter-search {
  position: relative;
  flex: 1 1 220px;
  min-inline-size: 200px;
}
.search-icon {
  position: absolute;
  inset-inline-start: 10px;
  inset-block-start: 50%;
  transform: translateY(-50%);
  color: var(--brand-color-text-secondary);
  pointer-events: none;
}
.filter-search-input {
  padding-inline-start: 30px;
  block-size: 34px;
}
.filter-select {
  min-inline-size: 145px;
}
.filter-toggles {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  font-size: 12.5px;
}
.toggle-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}
.result-count {
  margin-inline-start: auto;
  font-size: 12px;
}
.global-table-wrap {
  border: 1px solid var(--yss-colors-border);
  border-radius: 12px;
  background: var(--brand-color-bg-container);
  overflow-x: auto;
}
.global-table {
  font-size: 13px;
}
.col-id {
  inline-size: 120px;
  white-space: nowrap;
}
.col-spec {
  min-inline-size: 185px;
  max-inline-size: 250px;
}
.col-links {
  min-inline-size: 130px;
}
.col-state {
  min-inline-size: 165px;
}
.col-actions {
  inline-size: 145px;
  white-space: nowrap;
}
.spec-link-btn {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--yss-color-primary-control);
  font-weight: 550;
  text-align: start;
  cursor: pointer;
}
.spec-link-btn:hover {
  text-decoration: underline;
}
.spec-sub,
.sub-note {
  font-size: 11.5px;
}
.row-title {
  font-weight: 550;
  color: var(--brand-color-text-heading);
}
.row-summary {
  margin: 2px 0 0;
  font-size: 12px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.state-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
}
.oq-note {
  margin: 2px 0 0;
  color: #8f5600;
  font-size: 11.5px;
}
.action-pair {
  display: flex;
  gap: 4px;
}
.load-more-row {
  display: flex;
  justify-content: center;
}
.clauses-empty {
  padding: 28px 16px;
}
.global-foot {
  margin: 0;
  font-size: 12px;
}
</style>
