<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Empty, EmptyContent, EmptyDescription, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingRegion from '@/components/LoadingRegion.vue'
import { ChevronDown, ChevronRight, ExternalLink, LocateFixed, RefreshCw, Search, ShieldAlert } from '@lucide/vue'
import { dateLabel, dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import {
  AC_BUCKET_META,
  AC_STATUS_BUCKETS,
  DRIFT_LABELS,
  FR_SUMMARY_META,
  loadSpecClauses,
  loadTeamSpecClauses,
  OQ_STATE_LABELS,
  type AcStatusBucket,
  type ClauseTargetLink,
  type ProjectedAcClause,
  type ProjectedFrClause,
  type SpecClausesResponse,
} from '@/services/workbench-clauses'

const props = withDefaults(defineProps<{
  specId?: string
  teamSpecId?: string
  includeInactive?: boolean
  hideRefreshButton?: boolean
}>(), {
  includeInactive: false,
  hideRefreshButton: false,
})

const emit = defineEmits<{
  locateSource: [clauseId: string, sectionHeading: string]
  openQuestion: [questionId: string]
  openEvidence: [link: ClauseTargetLink, ac: ProjectedAcClause]
  openRawSource: []
  loaded: [data: SpecClausesResponse]
}>()

const route = useRoute()
const router = useRouter()

const data = shallowRef<SpecClausesResponse | null>(null)
const loading = shallowRef(false)
const error = shallowRef('')
const expandedIds = ref<string[]>([])
const dshSignoffNotice = shallowRef<{ acId: string; teamSpecId?: string } | null>(null)

function patchQuery(patch: Record<string, string | undefined>) {
  void router.replace({ query: { ...route.query, ...patch } })
}

const scopeMode = computed<'disk' | 'adopted'>({
  get: () => (route.query.cScope === 'adopted' ? 'adopted' : 'disk'),
  set: (v) => patchQuery({ cScope: v === 'disk' ? undefined : v }),
})

const viewMode = computed<'fr' | 'ac'>({
  get: () => {
    if (data.value?.pureTeamNoDisk || scopeMode.value === 'adopted') return 'ac'
    return route.query.cView === 'ac' ? 'ac' : 'fr'
  },
  set: (v) => patchQuery({ cView: v === 'fr' ? undefined : v }),
})

const searchText = computed({
  get: () => (typeof route.query.cQ === 'string' ? route.query.cQ : ''),
  set: (v) => patchQuery({ cQ: v.trim() ? v : undefined }),
})

const bucketFilter = computed<AcStatusBucket | ''>({
  get: () => {
    const raw = typeof route.query.cBucket === 'string' ? route.query.cBucket : ''
    return (AC_STATUS_BUCKETS as readonly string[]).includes(raw) ? (raw as AcStatusBucket) : ''
  },
  set: (v) => patchQuery({ cBucket: v || undefined }),
})

const quickFilter = computed<'all' | 'uncovered' | 'pendingOq' | 'drift'>({
  get: () => {
    const raw = route.query.cFilter
    return raw === 'uncovered' || raw === 'pendingOq' || raw === 'drift' ? raw : 'all'
  },
  set: (v) => patchQuery({ cFilter: v === 'all' ? undefined : v }),
})

const focusedClauseIds = computed<string[]>(() => {
  const raw = typeof route.query.clause === 'string' ? route.query.clause : ''
  return raw.split(',').map(s => s.trim()).filter(Boolean)
})

const activeScope = computed<'disk' | 'adopted'>(() => {
  if (!data.value) return scopeMode.value
  return data.value.pureTeamNoDisk || data.value.scopeMode === 'adopted' ? 'adopted' : scopeMode.value
})

const activeAcs = computed<ProjectedAcClause[]>(() => {
  if (!data.value) return []
  if (activeScope.value === 'adopted' && data.value.adoptedScopeAcs.length > 0) {
    return data.value.adoptedScopeAcs
  }
  return data.value.acs
})

const activeBucketCounts = computed(() => {
  if (!data.value) return null
  if (activeScope.value === 'adopted' && data.value.adoptedScopeAcs.length > 0) {
    return data.value.summary.adoptedBucketCounts
  }
  return data.value.summary.bucketCounts
})

const activeAcTotal = computed(() => {
  if (!data.value) return 0
  if (activeScope.value === 'adopted' && data.value.adoptedScopeAcs.length > 0) {
    return data.value.summary.adoptedScopeAcTotal
  }
  return data.value.summary.acTotal
})

const acMapById = computed(() => new Map((data.value?.acs ?? []).map(ac => [ac.id, ac])))

const filteredFrs = computed<ProjectedFrClause[]>(() => {
  if (!data.value) return []
  const q = searchText.value.trim().toLowerCase()
  const focusSet = new Set(focusedClauseIds.value)
  return data.value.frs.filter(fr => {
    if (focusSet.size > 0 && !focusSet.has(fr.id) && !fr.acRefs.some(acId => focusSet.has(acId))) {
      return false
    }
    if (quickFilter.value === 'uncovered' && fr.covered) return false
    if (quickFilter.value === 'pendingOq' && fr.pendingOqs.length === 0) return false
    if (quickFilter.value === 'drift') {
      const hasDriftAc = fr.unadoptedAddedCount > 0 || fr.acRefs.some(id => {
        const ac = acMapById.value.get(id)
        return ac && ac.driftState !== 'none'
      })
      if (!hasDriftAc) return false
    }
    if (q) {
      const hay = `${fr.id} ${fr.title} ${fr.summary} ${fr.acRefs.join(' ')} ${fr.sectionHeading}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
})

const filteredAcs = computed<ProjectedAcClause[]>(() => {
  const q = searchText.value.trim().toLowerCase()
  const focusSet = new Set(focusedClauseIds.value)
  return activeAcs.value.filter(ac => {
    if (focusSet.size > 0 && !focusSet.has(ac.id) && !ac.frRefs.some(frId => focusSet.has(frId))) {
      return false
    }
    if (bucketFilter.value && ac.bucket !== bucketFilter.value) return false
    if (quickFilter.value === 'pendingOq' && ac.pendingOqs.length === 0) return false
    if (quickFilter.value === 'drift' && ac.driftState === 'none') return false
    if (q) {
      const hay = `${ac.id} ${ac.title} ${ac.summary} ${ac.frRefs.join(' ')} ${ac.sectionHeading}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
})

const hasActiveFilters = computed(() =>
  Boolean(searchText.value.trim() || bucketFilter.value || quickFilter.value !== 'all' || focusedClauseIds.value.length > 0),
)

let activeAbort: AbortController | null = null

async function refresh() {
  activeAbort?.abort()
  const controller = new AbortController()
  activeAbort = controller
  loading.value = true
  error.value = ''
  dshSignoffNotice.value = null
  try {
    const res = props.teamSpecId && !props.specId
      ? await loadTeamSpecClauses(props.teamSpecId, controller.signal)
      : props.specId
        ? await loadSpecClauses(props.specId, { scope: scopeMode.value, includeInactive: props.includeInactive }, controller.signal)
        : null
    if (controller.signal.aborted || !res) return
    data.value = res
    emit('loaded', res)
    if (focusedClauseIds.value.length > 0) {
      await focusFromQuery()
    }
  } catch (e) {
    if (!controller.signal.aborted) error.value = errorMessage(e)
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
}

async function focusFromQuery() {
  const ids = focusedClauseIds.value
  if (!ids.length || !data.value) return
  const first = ids[0]!
  const isAc = data.value.acs.some(a => a.id === first) || data.value.adoptedScopeAcs.some(a => a.id === first)
  const isFr = data.value.frs.some(f => f.id === first)
  if (isAc && !isFr && viewMode.value !== 'ac') {
    viewMode.value = 'ac'
  } else if (isFr && !isAc && viewMode.value !== 'fr' && !data.value.pureTeamNoDisk) {
    viewMode.value = 'fr'
  }
  if (!expandedIds.value.includes(first)) {
    expandedIds.value = [...expandedIds.value, first]
  }
  await nextTick()
  const el = document.getElementById(`clause-row-${first}`)
  if (el) {
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.focus({ preventScroll: true })
  }
}

watch([() => props.specId, () => props.teamSpecId, scopeMode], () => {
  void refresh()
}, { immediate: true })

watch(focusedClauseIds, (ids) => {
  if (ids.length && data.value) void focusFromQuery()
})

function toggleExpand(id: string) {
  expandedIds.value = expandedIds.value.includes(id)
    ? expandedIds.value.filter(item => item !== id)
    : [...expandedIds.value, id]
}

function clearFilters() {
  patchQuery({ cQ: undefined, cBucket: undefined, cFilter: undefined, clause: undefined })
}

function selectBucketCard(bucket: AcStatusBucket) {
  if (viewMode.value !== 'ac') {
    patchQuery({
      cView: 'ac',
      cBucket: bucketFilter.value === bucket ? undefined : bucket,
      cFilter: undefined,
      clause: undefined,
    })
  } else {
    bucketFilter.value = bucketFilter.value === bucket ? '' : bucket
  }
}

function selectFrMetric(kind: 'all' | 'uncovered' | 'pendingOq') {
  if (data.value?.pureTeamNoDisk) return
  patchQuery({
    cView: undefined,
    cBucket: undefined,
    cFilter: kind === 'all' ? undefined : (quickFilter.value === kind ? undefined : kind),
    clause: undefined,
  })
}

function jumpToClauseInOtherView(targetView: 'fr' | 'ac', id: string) {
  patchQuery({
    cView: targetView === 'fr' ? undefined : 'ac',
    cBucket: undefined,
    cFilter: undefined,
    clause: id,
  })
}

function handleOpenEvidence(ac: ProjectedAcClause) {
  if (!ac.targetLink) return
  if (ac.targetLink.kind === 'team' && dshWorkbenchView.value && ac.bucket === 'awaitingOrReview') {
    dshSignoffNotice.value = { acId: ac.id, teamSpecId: ac.targetLink.teamSpecId }
    return
  }
  emit('openEvidence', ac.targetLink, ac)
}

function frRatioText(fr: ProjectedFrClause): string {
  if (!fr.covered || fr.authoritySource === 'none' || fr.authoritySource === 'teamOfflineUnverified') return ''
  if (fr.applicableCount === 0) return ''
  return `${fr.passedCount}/${fr.applicableCount}`
}

function frZeroDetail(fr: ProjectedFrClause): string {
  if (fr.summaryState === 'zeroApplicable') {
    const parts: string[] = []
    if (fr.excludedCount > 0) parts.push(`排除 ${fr.excludedCount}`)
    if (fr.optionalCount > 0) parts.push(`可选 ${fr.optionalCount}`)
    return parts.join('、')
  }
  return ''
}

defineExpose({ refresh, data })
</script>

<template>
  <section class="clauses-panel" aria-label="规则与验收条款视图">
    <Alert v-if="error" role="alert" class="notice error">
      {{ error }}
      <Button type="button" variant="outline" size="sm" @click="refresh">重新读取</Button>
    </Alert>

    <LoadingRegion :loading="loading && !data" variant="table" :rows="6" label="正在解析 FR 与 AC 条款…">
      <template v-if="data">
        <!-- 顶部权威来源与客观实数摘要 -->
        <Card class="clauses-summary-card" data-glass-surface>
          <div class="clauses-summary-head">
            <div class="clauses-authority-meta">
              <Badge variant="secondary" class="authority-badge">
                权威来源 · {{ data.authorityLabel }}
              </Badge>
              <Badge v-if="data.teamFreshness === 'cached'" variant="outline" class="tone-warning">
                离线缓存<template v-if="data.teamReadAt"> · {{ dateLabel(data.teamReadAt) }}</template>
              </Badge>
              <Badge v-else-if="data.teamFreshness === 'offlineUnverified'" variant="outline" class="tone-warning">
                团队离线 · 状态待核对
              </Badge>
              <Badge v-if="data.offlineListSummary" variant="outline" class="tone-muted">
                离线缓存·仅汇总（{{ data.offlineListSummary.passed }}/{{ data.offlineListSummary.total }}）
              </Badge>
              <Badge v-if="data.originRestricted" variant="outline" class="tone-muted">
                仅查阅摘要（凭证原件受限）
              </Badge>
              <span v-if="data.teamReadAt && data.teamFreshness === 'online'" class="muted meta-time">
                核对时间 {{ dateLabel(data.teamReadAt) }}
              </span>
            </div>
            <div class="clauses-head-actions">
              <div v-if="data.hasDrift && data.summary.adoptedScopeAcTotal > 0 && !data.pureTeamNoDisk" class="segmented" role="group" aria-label="版本范围切换">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  :aria-pressed="activeScope === 'disk'"
                  @click="scopeMode = 'disk'"
                >
                  磁盘正文（{{ data.summary.acTotal }}）
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  :aria-pressed="activeScope === 'adopted'"
                  @click="scopeMode = 'adopted'"
                >
                  仅本轮采用版（{{ data.summary.adoptedScopeAcTotal }}）
                </Button>
              </div>
              <Button
                v-if="!hideRefreshButton"
                type="button"
                variant="outline"
                size="sm"
                :disabled="loading"
                @click="refresh"
              >
                <RefreshCw :size="14" :class="{ 'animate-spin': loading }" aria-hidden="true" />
                刷新
              </Button>
            </div>
          </div>

          <!-- 纯团队无正文 / 源不可读提示 -->
          <Alert v-if="data.pureTeamNoDisk" role="status" class="!flex flex-wrap items-center justify-between gap-2 text-left clauses-banner tone-info">
            {{ data.sourceMessage }}
          </Alert>
          <Alert v-else-if="data.sourceHealth !== 'available'" role="alert" class="!flex flex-wrap items-center justify-between gap-2 text-left clauses-banner tone-warning">
            <strong>来源异常：</strong>{{ data.sourceMessage }}
            <template v-if="data.summary.adoptedScopeAcTotal > 0">
              当前仅展示缓存采用版（{{ data.summary.adoptedScopeAcTotal }} 条 AC），磁盘正文不可读。
            </template>
          </Alert>

          <!-- 版本差异提示 -->
          <Alert v-if="data.hasDrift" role="status" class="!flex flex-wrap items-center justify-between gap-2 text-left clauses-banner tone-warning">
            <ShieldAlert :size="15" aria-hidden="true" />
            <span>
              <strong>当前磁盘正文与本轮采用版本存在差异</strong>
              <template v-if="data.driftMode === 'wholeSpecConservative'">
                （无法还原旧版原文逐条定位变更，旧版已通过项已保守降级为待复核；展开单条仍可对照旧版证据）
              </template>
              <template v-else>
                （按条文指纹精确标出新增、变更待复核与仅采用版存在项）
              </template>
              <template v-if="data.summary.adoptedOnlyRemovedCount > 0 && activeScope === 'disk'">
                · 另含 <strong>{{ data.summary.adoptedOnlyRemovedCount }}</strong> 条仅采用版存在差异行（未计入正文 AC 总数）
              </template>
            </span>
          </Alert>

          <!-- 未映射编号的待处理 OQ 提醒 -->
          <div v-if="data.unmappedPendingQuestions.length > 0" class="clauses-unmapped-oq" role="status">
            <span>存在 <strong>{{ data.unmappedPendingQuestions.length }}</strong> 条未映射至具体编号的待处理问题：</span>
            <Button
              v-for="q in data.unmappedPendingQuestions"
              :key="q.questionId"
              type="button"
              variant="link"
              size="sm"
              class="h-auto px-1.5 py-0.5 text-xs"
              @click="emit('openQuestion', q.questionId)"
            >
              {{ q.questionId }}（{{ OQ_STATE_LABELS[q.state] }}）
            </Button>
          </div>

          <!-- 客观实数统计条（无单一百分比） -->
          <div class="metric-groups">
            <div v-if="!data.pureTeamNoDisk" class="metric-group" role="group" aria-label="FR 覆盖与 OQ 统计">
              <span class="metric-group-label">FR 规则</span>
              <button
                type="button"
                class="metric-pill"
                :class="{ active: viewMode === 'fr' && quickFilter === 'all' && !focusedClauseIds.length }"
                @click="selectFrMetric('all')"
              >
                <span>FR 总数</span>
                <strong class="tabular-nums">{{ data.summary.frTotal }}</strong>
              </button>
              <button
                type="button"
                class="metric-pill"
                :class="[{ active: viewMode === 'fr' && quickFilter === 'uncovered' }, data.summary.uncoveredFrCount > 0 ? 'tone-danger' : 'tone-muted']"
                @click="selectFrMetric('uncovered')"
              >
                <span aria-hidden="true">!</span>
                <span>无 AC 覆盖</span>
                <strong class="tabular-nums">{{ data.summary.uncoveredFrCount }}</strong>
              </button>
              <button
                type="button"
                class="metric-pill"
                :class="[{ active: viewMode === 'fr' && quickFilter === 'pendingOq' }, data.summary.pendingOqFrCount > 0 ? 'tone-warning' : 'tone-muted']"
                @click="selectFrMetric('pendingOq')"
              >
                <span aria-hidden="true">?</span>
                <span>受 OQ 影响</span>
                <strong class="tabular-nums">{{ data.summary.pendingOqFrCount }}</strong>
              </button>
            </div>

            <div v-if="activeBucketCounts" class="metric-group metric-group-ac" role="group" aria-label="AC 9 互斥状态桶统计">
              <span class="metric-group-label">
                AC 验收（共 <strong class="tabular-nums">{{ activeAcTotal }}</strong> 条 · 9 桶闭合）
              </span>
              <button
                v-for="bucket in AC_STATUS_BUCKETS"
                :key="bucket"
                type="button"
                class="metric-pill"
                :class="[
                  `tone-${AC_BUCKET_META[bucket].tone}`,
                  { active: viewMode === 'ac' && bucketFilter === bucket, zero: activeBucketCounts[bucket] === 0 },
                ]"
                :title="`${AC_BUCKET_META[bucket].label}：${activeBucketCounts[bucket]} 条`"
                @click="selectBucketCard(bucket)"
              >
                <span aria-hidden="true">{{ AC_BUCKET_META[bucket].symbol }}</span>
                <span>{{ AC_BUCKET_META[bucket].shortLabel }}</span>
                <strong class="tabular-nums">{{ activeBucketCounts[bucket] }}</strong>
              </button>
            </div>
          </div>

          <!-- 解析告警折叠区 -->
          <Collapsible v-if="data.warnings.length > 0 && data.hasStandardIds" class="warnings-collapse">
            <CollapsibleTrigger class="warnings-trigger">
              解析提示（{{ data.warnings.length }} 项）
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul class="warnings-list">
                <li v-for="(w, idx) in data.warnings" :key="idx">
                  <span class="warning-msg">{{ w.message }}</span>
                  <span v-if="w.line" class="muted tabular-nums">第 {{ w.line }} 行</span>
                </li>
              </ul>
            </CollapsibleContent>
          </Collapsible>
        </Card>

        <!-- DSH 团队人工签收指引提示 -->
        <Alert v-if="dshSignoffNotice" role="status" class="!flex flex-wrap items-center justify-between gap-2 text-left clauses-banner tone-info">
          <span>
            DSH 视图仅供查阅与定位；如需对 <strong>{{ dshSignoffNotice.acId }}</strong> 办理团队人工签收或退回，请前往 Electron 桌面端或浏览器工作台规格详情办理。
          </span>
          <Button type="button" variant="ghost" size="sm" @click="dshSignoffNotice = null">关闭</Button>
        </Alert>

        <!-- 无标准编号空态 -->
        <Empty v-if="!data.hasStandardIds && data.sourceHealth === 'available'" class="clauses-empty">
          <EmptyTitle>未识别到标准 FR / AC 编号</EmptyTitle>
          <EmptyDescription>
            本规格未采用标准 FR/AC 编号（或为历史章节排版），工作台不要求改写旧文档，可直接查看原文。
          </EmptyDescription>
          <EmptyContent>
            <Button type="button" variant="outline" @click="emit('openRawSource')">打开原文预览</Button>
          </EmptyContent>
        </Empty>

        <!-- 主工具栏与双视角表 -->
        <template v-else>
          <div class="clauses-toolbar" role="region" aria-label="条款筛选工具栏">
            <div v-if="!data.pureTeamNoDisk && activeScope === 'disk'" class="segmented" role="group" aria-label="条款视角切换">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                :aria-pressed="viewMode === 'fr'"
                @click="viewMode = 'fr'"
              >
                按 FR 规则（{{ data.summary.frTotal }}）
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                :aria-pressed="viewMode === 'ac'"
                @click="viewMode = 'ac'"
              >
                按 AC 验收（{{ activeAcTotal }}）
              </Button>
            </div>

            <div class="clauses-search">
              <Search :size="14" class="search-icon" aria-hidden="true" />
              <Input
                v-model="searchText"
                type="search"
                placeholder="搜索编号、标题或规则摘要…"
                aria-label="搜索 FR 或 AC 条款"
                class="clauses-search-input"
              />
            </div>

            <div class="clauses-quick-filters">
              <Button
                v-if="data.hasDrift"
                type="button"
                size="sm"
                :variant="quickFilter === 'drift' ? 'secondary' : 'outline'"
                @click="quickFilter = quickFilter === 'drift' ? 'all' : 'drift'"
              >
                仅看版本差异
              </Button>
              <Button
                v-if="hasActiveFilters"
                type="button"
                size="sm"
                variant="ghost"
                @click="clearFilters"
              >
                重置筛选
              </Button>
            </div>
          </div>

          <div v-if="focusedClauseIds.length > 0" class="focused-chips" role="status">
            <span>已定位筛选条款：</span>
            <Badge v-for="cid in focusedClauseIds" :key="cid" variant="secondary">{{ cid }}</Badge>
            <Button type="button" variant="ghost" size="sm" @click="patchQuery({ clause: undefined })">显示全部</Button>
          </div>

          <!-- FR 视角表格 -->
          <div v-if="viewMode === 'fr'" class="clauses-table-wrap" tabindex="0" role="region" aria-label="FR 功能需求条款列表">
            <Table v-if="filteredFrs.length > 0" class="clauses-table">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col" class="col-id">FR 编号</TableHead>
                  <TableHead scope="col">规则标题与摘要</TableHead>
                  <TableHead scope="col" class="col-links">覆盖 AC</TableHead>
                  <TableHead scope="col" class="col-state">关联 AC 汇总态</TableHead>
                  <TableHead scope="col" class="col-oq">待处理 OQ</TableHead>
                  <TableHead scope="col" class="col-actions">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <template v-for="fr in filteredFrs" :key="fr.id">
                  <TableRow
                    :id="`clause-row-${fr.id}`"
                    tabindex="-1"
                    :class="{ 'row-focused': focusedClauseIds.includes(fr.id) }"
                  >
                    <TableCell class="col-id tabular-nums">
                      <button
                        type="button"
                        class="expand-btn"
                        :aria-expanded="expandedIds.includes(fr.id)"
                        @click="toggleExpand(fr.id)"
                      >
                        <component :is="expandedIds.includes(fr.id) ? ChevronDown : ChevronRight" :size="14" aria-hidden="true" />
                        <strong>{{ fr.id }}</strong>
                      </button>
                    </TableCell>
                    <TableCell class="col-title">
                      <div class="clause-title-main">{{ fr.title }}</div>
                      <p v-if="fr.summary && fr.summary !== fr.title" class="clause-summary muted">{{ fr.summary }}</p>
                    </TableCell>
                    <TableCell class="col-links">
                      <div v-if="fr.acRefs.length > 0" class="chip-list">
                        <button
                          v-for="acId in fr.acRefs"
                          :key="acId"
                          type="button"
                          class="ref-chip"
                          @click="jumpToClauseInOtherView('ac', acId)"
                        >
                          {{ acId }}
                        </button>
                      </div>
                      <Badge v-else variant="outline" class="tone-danger">! 无 AC 覆盖</Badge>
                    </TableCell>
                    <TableCell class="col-state">
                      <div class="state-cell">
                        <Badge variant="outline" :class="`tone-${FR_SUMMARY_META[fr.summaryState].tone}`">
                          <span aria-hidden="true">{{ FR_SUMMARY_META[fr.summaryState].symbol }}</span>
                          {{ FR_SUMMARY_META[fr.summaryState].label }}
                          <template v-if="frRatioText(fr)">（{{ frRatioText(fr) }}）</template>
                          <template v-else-if="frZeroDetail(fr)">（{{ frZeroDetail(fr) }}）</template>
                        </Badge>
                        <span v-if="fr.unadoptedAddedCount > 0" class="muted drift-note">
                          另含 {{ fr.unadoptedAddedCount }} 条正文新增未纳入
                        </span>
                      </div>
                    </TableCell>
                    <TableCell class="col-oq">
                      <div v-if="fr.pendingOqs.length > 0" class="chip-list">
                        <button
                          v-for="oq in fr.pendingOqs"
                          :key="oq.questionId"
                          type="button"
                          class="oq-chip"
                          :title="`${oq.title}（${OQ_STATE_LABELS[oq.state]}）`"
                          @click="emit('openQuestion', oq.questionId)"
                        >
                          {{ oq.questionId }} · {{ OQ_STATE_LABELS[oq.state] }}
                        </button>
                      </div>
                      <span v-else class="muted">—</span>
                    </TableCell>
                    <TableCell class="col-actions">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        @click="emit('locateSource', fr.id, fr.sectionHeading)"
                      >
                        <LocateFixed :size="14" aria-hidden="true" />
                        定位正文
                      </Button>
                    </TableCell>
                  </TableRow>
                  <TableRow v-if="expandedIds.includes(fr.id)" class="row-detail">
                    <TableCell colspan="6">
                      <div class="detail-grid">
                        <div>
                          <div class="detail-label">所在章节 · 第 {{ fr.line }} 行（{{ fr.sectionHeading || '正文' }}）</div>
                          <p class="detail-text">{{ fr.summary || fr.title }}</p>
                          <p v-if="fr.subClauseRefs.length > 0" class="muted detail-meta">
                            文中子条款引用：{{ fr.subClauseRefs.join('、') }}
                          </p>
                        </div>
                        <div v-if="fr.acRefs.length > 0">
                          <div class="detail-label">关联的 AC 明细（{{ fr.acRefs.length }} 条）</div>
                          <ul class="linked-ac-list">
                            <li v-for="acId in fr.acRefs" :key="acId">
                              <button type="button" class="ref-chip" @click="jumpToClauseInOtherView('ac', acId)">{{ acId }}</button>
                              <template v-if="acMapById.get(acId)">
                                <Badge variant="outline" :class="`tone-${AC_BUCKET_META[acMapById.get(acId)!.bucket].tone}`">
                                  {{ AC_BUCKET_META[acMapById.get(acId)!.bucket].symbol }}
                                  {{ AC_BUCKET_META[acMapById.get(acId)!.bucket].label }}
                                </Badge>
                                <span v-if="acMapById.get(acId)!.frRefs.length > 1" class="muted">
                                  （共享覆盖：{{ acMapById.get(acId)!.frRefs.join('、') }}）
                                </span>
                              </template>
                            </li>
                          </ul>
                        </div>
                      </div>
                    </TableCell>
                  </TableRow>
                </template>
              </TableBody>
            </Table>
            <Empty v-else class="clauses-empty-inline">
              <EmptyDescription>当前筛选条件下没有匹配的 FR 条款。</EmptyDescription>
              <EmptyContent v-if="hasActiveFilters">
                <Button type="button" variant="ghost" size="sm" @click="clearFilters">重置筛选</Button>
              </EmptyContent>
            </Empty>
          </div>

          <!-- AC 视角表格 -->
          <div v-else class="clauses-table-wrap" tabindex="0" role="region" aria-label="AC 验收条件条款列表">
            <Table v-if="filteredAcs.length > 0" class="clauses-table">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col" class="col-id">AC 编号</TableHead>
                  <TableHead scope="col">验收场景与摘要</TableHead>
                  <TableHead v-if="!data.pureTeamNoDisk" scope="col" class="col-links">关联 FR</TableHead>
                  <TableHead scope="col" class="col-state">客观状态桶</TableHead>
                  <TableHead scope="col" class="col-evidence">证据与差异</TableHead>
                  <TableHead scope="col" class="col-actions">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <template v-for="ac in filteredAcs" :key="ac.id">
                  <TableRow
                    :id="`clause-row-${ac.id}`"
                    tabindex="-1"
                    :class="{ 'row-focused': focusedClauseIds.includes(ac.id) }"
                  >
                    <TableCell class="col-id tabular-nums">
                      <button
                        type="button"
                        class="expand-btn"
                        :aria-expanded="expandedIds.includes(ac.id)"
                        @click="toggleExpand(ac.id)"
                      >
                        <component :is="expandedIds.includes(ac.id) ? ChevronDown : ChevronRight" :size="14" aria-hidden="true" />
                        <strong>{{ ac.id }}</strong>
                      </button>
                      <Badge v-if="!ac.required && !ac.excluded" variant="outline" class="tone-muted ml-1">可选验收</Badge>
                    </TableCell>
                    <TableCell class="col-title">
                      <div class="clause-title-main">{{ ac.title }}</div>
                      <p v-if="ac.summary && ac.summary !== ac.title" class="clause-summary muted">{{ ac.summary }}</p>
                    </TableCell>
                    <TableCell v-if="!data.pureTeamNoDisk" class="col-links">
                      <div v-if="ac.frRefs.length > 0" class="chip-list">
                        <button
                          v-for="frId in ac.frRefs"
                          :key="frId"
                          type="button"
                          class="ref-chip"
                          @click="jumpToClauseInOtherView('fr', frId)"
                        >
                          {{ frId }}
                        </button>
                      </div>
                      <span v-else-if="ac.undefinedFrRefs.length > 0" class="warning-inline">
                        未定义：{{ ac.undefinedFrRefs.join('、') }}
                      </span>
                      <span v-else class="muted">未关联特定 FR</span>
                    </TableCell>
                    <TableCell class="col-state">
                      <div class="state-cell">
                        <Badge variant="outline" :class="`tone-${AC_BUCKET_META[ac.bucket].tone}`">
                          <span aria-hidden="true">{{ AC_BUCKET_META[ac.bucket].symbol }}</span>
                          {{ AC_BUCKET_META[ac.bucket].label }}
                        </Badge>
                        <Badge v-if="ac.driftState !== 'none'" variant="outline" class="tone-warning">
                          {{ DRIFT_LABELS[ac.driftState] }}
                        </Badge>
                      </div>
                    </TableCell>
                    <TableCell class="col-evidence">
                      <p v-if="ac.decisionSummary" class="evidence-line">{{ ac.decisionSummary }}</p>
                      <p v-else-if="ac.evidenceSummary" class="evidence-line muted">{{ ac.evidenceSummary }}</p>
                      <p v-else-if="ac.exclusionReason" class="evidence-line muted">排除理由：{{ ac.exclusionReason }}</p>
                      <span v-else class="muted">—</span>
                    </TableCell>
                    <TableCell class="col-actions">
                      <div class="action-row">
                        <Button
                          v-if="!data.pureTeamNoDisk && ac.line"
                          type="button"
                          variant="ghost"
                          size="sm"
                          @click="emit('locateSource', ac.id, ac.sectionHeading)"
                        >
                          <LocateFixed :size="14" aria-hidden="true" />
                          定位正文
                        </Button>
                        <Button
                          v-if="ac.targetLink"
                          type="button"
                          variant="outline"
                          size="sm"
                          @click="handleOpenEvidence(ac)"
                        >
                          <ExternalLink :size="13" aria-hidden="true" />
                          {{ ac.targetLink.kind === 'team' ? '查看团队验收' : ac.targetLink.kind === 'bot' ? '查看 Bot 证据' : '查看归档证据' }}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                  <TableRow v-if="expandedIds.includes(ac.id)" class="row-detail">
                    <TableCell :colspan="data.pureTeamNoDisk ? 5 : 6">
                      <div class="detail-grid">
                        <div>
                          <div class="detail-label">
                            验收条款详情
                            <template v-if="ac.line"> · 第 {{ ac.line }} 行（{{ ac.sectionHeading || '验收' }}）</template>
                            <template v-if="ac.sourceKind === 'heading' || ac.sourceKind === 'list'"> · 非表格兼容定义</template>
                          </div>
                          <p class="detail-text">{{ ac.summary }}</p>
                          <p v-if="ac.historicalPassedNote" class="warning-inline">{{ ac.historicalPassedNote }}</p>
                          <p v-if="ac.frRefs.length > 1" class="muted detail-meta">
                            多对多关联 FR（共 {{ ac.frRefs.length }} 条）：{{ ac.frRefs.join('、') }}
                          </p>
                          <p v-if="ac.originRestricted" class="muted detail-meta">
                            凭证原件访问受限（当前账号无项目原件查阅权，仅展示共享状态与摘要）。
                          </p>
                        </div>
                        <div>
                          <div class="detail-label">关联问题与证据出处</div>
                          <div v-if="ac.pendingOqs.length > 0" class="chip-list mb-2">
                            <button
                              v-for="oq in ac.pendingOqs"
                              :key="oq.questionId"
                              type="button"
                              class="oq-chip"
                              @click="emit('openQuestion', oq.questionId)"
                            >
                              {{ oq.questionId }} · {{ OQ_STATE_LABELS[oq.state] }}
                            </button>
                          </div>
                          <p v-if="ac.evidenceSummary" class="detail-text">{{ ac.evidenceSummary }}</p>
                          <p v-if="ac.decisionSummary" class="detail-text">{{ ac.decisionSummary }}</p>
                          <p v-if="ac.exclusionReason" class="detail-text">
                            授权排除：{{ ac.exclusionReason }}<template v-if="ac.exclusionSource">（出处：{{ ac.exclusionSource }}）</template>
                          </p>
                          <p v-if="!ac.evidenceSummary && !ac.decisionSummary && !ac.exclusionReason" class="muted">
                            暂无实测证据或签收记录。
                          </p>
                        </div>
                      </div>
                    </TableCell>
                  </TableRow>
                </template>
              </TableBody>
            </Table>
            <Empty v-else class="clauses-empty-inline">
              <EmptyDescription>当前筛选条件下没有匹配的 AC 条款。</EmptyDescription>
              <EmptyContent v-if="hasActiveFilters">
                <Button type="button" variant="ghost" size="sm" @click="clearFilters">重置筛选</Button>
              </EmptyContent>
            </Empty>
          </div>

          <!-- 独立只读差异区：仅采用版存在（正文已移除）AC，不混入正文 AC 总数 -->
          <Card
            v-if="activeScope === 'disk' && data.adoptedOnlyRemovedAcs.length > 0"
            class="removed-diff-card"
            role="region"
            aria-label="仅采用版存在差异行"
          >
            <div class="removed-diff-head">
              <strong>仅本轮采用版存在（当前磁盘正文已移除 · {{ data.adoptedOnlyRemovedAcs.length }} 条）</strong>
              <span class="muted">不计入正文 AC 总数，也不强猜 FR 归属；保留原采用状态与证据供对照。</span>
            </div>
            <div class="clauses-table-wrap" tabindex="0">
              <Table class="clauses-table">
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col" class="col-id">AC 编号</TableHead>
                    <TableHead scope="col">原采用版条款说明</TableHead>
                    <TableHead scope="col" class="col-state">原采用状态</TableHead>
                    <TableHead scope="col" class="col-actions">原入口</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow v-for="rem in data.adoptedOnlyRemovedAcs" :key="rem.id">
                    <TableCell class="col-id tabular-nums"><strong>{{ rem.id }}</strong></TableCell>
                    <TableCell>{{ rem.summary }}</TableCell>
                    <TableCell>
                      <Badge variant="outline" :class="`tone-${AC_BUCKET_META[rem.bucket].tone}`">
                        {{ AC_BUCKET_META[rem.bucket].symbol }} {{ AC_BUCKET_META[rem.bucket].label }}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Button
                        v-if="rem.targetLink"
                        type="button"
                        variant="outline"
                        size="sm"
                        @click="handleOpenEvidence(rem)"
                      >
                        查看原记录
                      </Button>
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </div>
          </Card>

          <p v-if="!dshReadOnlyView && data.readAt" class="muted clauses-foot">
            纯只读条款索引 · 不修改主 Spec 正文与确认摘要 · 最近读取 {{ dateLabel(data.readAt) }}
          </p>
        </template>
      </template>
      <LoadingIndicator :active="loading && !!data" placement="overlay" />
    </LoadingRegion>
  </section>
</template>

<style scoped>
.clauses-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.clauses-summary-card {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.clauses-summary-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}
.clauses-authority-meta,
.clauses-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.meta-time {
  font-size: 12px;
}
.clauses-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  font-size: 13px;
}
.clauses-unmapped-oq {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px dashed var(--yss-colors-border);
  font-size: 12px;
}
.metric-groups {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.metric-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.metric-group-label {
  font-size: 12px;
  color: var(--brand-color-text-secondary);
  margin-inline-end: 4px;
}
.metric-pill {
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
  transition: border-color 130ms ease, background-color 130ms ease;
}
.metric-pill:hover {
  border-color: var(--yss-color-primary-control);
}
.metric-pill.active {
  border-color: var(--yss-color-primary-control);
  background: var(--yss-colors-primary-bg);
  font-weight: 600;
}
.metric-pill.zero {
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
.warnings-collapse {
  border-top: 1px solid var(--yss-colors-border);
  padding-top: 8px;
}
.warnings-trigger {
  font-size: 12px;
  font-weight: 600;
  color: #8f5600;
}
.warnings-list {
  margin: 6px 0 0;
  padding-inline-start: 18px;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.warnings-list li {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}
.clauses-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.clauses-search {
  position: relative;
  flex: 1 1 220px;
  max-inline-size: 360px;
}
.search-icon {
  position: absolute;
  inset-inline-start: 10px;
  inset-block-start: 50%;
  transform: translateY(-50%);
  color: var(--brand-color-text-secondary);
  pointer-events: none;
}
.clauses-search-input {
  padding-inline-start: 30px;
  block-size: 34px;
}
.clauses-quick-filters,
.focused-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.clauses-table-wrap {
  border: 1px solid var(--yss-colors-border);
  border-radius: 12px;
  background: var(--brand-color-bg-container);
  overflow-x: auto;
}
.clauses-table {
  font-size: 13px;
}
.col-id {
  inline-size: 128px;
  white-space: nowrap;
}
.col-links {
  min-inline-size: 150px;
}
.col-state {
  min-inline-size: 165px;
}
.col-oq {
  min-inline-size: 130px;
}
.col-evidence {
  min-inline-size: 190px;
}
.col-actions {
  inline-size: 170px;
  white-space: nowrap;
}
.expand-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 4px;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.clause-title-main {
  font-weight: 550;
  color: var(--brand-color-text-heading);
}
.clause-summary {
  margin: 2px 0 0;
  font-size: 12px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.ref-chip,
.oq-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid var(--yss-colors-border);
  background: var(--brand-color-bg-layout);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.ref-chip:hover,
.oq-chip:hover {
  border-color: var(--yss-color-primary-control);
  background: var(--yss-colors-primary-bg);
}
.oq-chip {
  border-color: color-mix(in srgb, #c27803 45%, var(--yss-colors-border));
  color: #8f5600;
}
.state-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}
.drift-note {
  font-size: 11.5px;
}
.evidence-line {
  margin: 0;
  font-size: 12px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.action-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.row-focused {
  background: var(--yss-colors-primary-bg);
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: -2px;
}
.row-detail {
  background: var(--brand-color-bg-layout);
}
.detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 12px 20px;
  padding: 4px 8px;
}
.detail-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--brand-color-text-secondary);
  margin-block-end: 4px;
}
.detail-text {
  margin: 0 0 6px;
  font-size: 12.5px;
  line-height: 1.55;
}
.detail-meta {
  margin: 0;
  font-size: 12px;
}
.linked-ac-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.linked-ac-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.warning-inline {
  color: #8f5600;
  font-size: 12px;
}
.removed-diff-card {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-style: dashed;
}
.removed-diff-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 12px;
  font-size: 13px;
}
.clauses-foot {
  margin: 0;
  font-size: 12px;
}
.clauses-empty,
.clauses-empty-inline {
  padding: 28px 16px;
}
</style>
