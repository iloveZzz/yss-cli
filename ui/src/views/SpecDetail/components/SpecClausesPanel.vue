<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Empty, EmptyContent, EmptyDescription, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingRegion from '@/components/LoadingRegion.vue'
import { ChevronRight, ExternalLink, Funnel, Info, LocateFixed, RefreshCw, Search, ShieldAlert, X } from '@lucide/vue'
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
  openTarget: [target: 'lifecycle' | 'delivery' | 'content' | 'overview']
  loaded: [data: SpecClausesResponse]
}>()

const route = useRoute()
const router = useRouter()
const panel = useTemplateRef<HTMLElement>('panel')
const search = useTemplateRef<InstanceType<typeof Input>>('search')

const data = shallowRef<SpecClausesResponse | null>(null)
const loading = shallowRef(false)
const error = shallowRef('')
const expandedIds = ref<string[]>([])
const inlineReferenceLimit = 2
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
    if (activeScope.value === 'adopted') return 'ac'
    return route.query.cView === 'ac' ? 'ac' : 'fr'
  },
  set: (v) => {
    if (v === viewMode.value) return
    patchQuery({
      cView: v === 'fr' ? undefined : v,
      cBucket: undefined,
      cFilter: quickFilter.value === 'drift' ? 'drift' : undefined,
      clause: undefined,
    })
  },
})

const searchQuery = computed(() => typeof route.query.cQ === 'string' ? route.query.cQ : '')
const searchText = shallowRef(searchQuery.value)
watch(searchQuery, value => { searchText.value = value })

function updateSearch(value: string | number) {
  searchText.value = String(value)
  patchQuery({ cQ: searchText.value || undefined, clause: undefined })
}

function clearSearch() {
  updateSearch('')
  search.value?.$el.focus({ preventScroll: true })
}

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
  set: (v) => patchQuery({ cFilter: v === 'all' ? undefined : v, clause: undefined }),
})

const focusedClauseQuery = computed(() => typeof route.query.clause === 'string' ? route.query.clause : '')
const focusedClauseIds = computed(() => focusedClauseQuery.value.split(',').map(s => s.trim()).filter(Boolean))

const activeScope = computed<'disk' | 'adopted'>(() => {
  if (!data.value) return scopeMode.value
  return data.value.pureTeamNoDisk || data.value.scopeMode === 'adopted' ? 'adopted' : scopeMode.value
})

const driftSummary = computed(() => {
  const current = data.value
  if (!current || !current.hasDrift) return null
  const changedCount = current.acs.filter(ac => ac.driftState === 'textChanged').length
  const addedCount = current.acs.filter(ac => ac.driftState === 'unadoptedAdded').length
  const removedCount = current.summary.adoptedOnlyRemovedCount
  const degradedPassed = current.summary.degradedPassedCount ?? 0
  const isArchive = current.authoritySource === 'localArchive'

  const headline = isArchive
    ? '当前磁盘正文与只读历史归档存在差异'
    : '当前磁盘正文与本轮采用版本存在差异'

  let detail = ''
  if (current.driftMode === 'wholeSpecConservative') {
    const reason = current.driftReason || '无法还原旧版原文逐条定位变更'
    if (degradedPassed > 0) {
      detail = `${reason}；${degradedPassed} 条旧版已通过项已保守降级为待复核，展开单条仍可对照旧版证据。`
    } else if (isArchive) {
      detail = `历史归档为只读旧版记录；${reason}，当前无受影响的旧版已通过项。`
    } else {
      detail = `${reason}；当前无受影响的旧版已通过项。`
    }
  } else {
    const parts: string[] = []
    if (changedCount > 0) parts.push(`条文变更 ${changedCount} 条`)
    if (addedCount > 0) parts.push(`正文新增 ${addedCount} 条`)
    if (removedCount > 0) parts.push(`仅采用版存在 ${removedCount} 条`)
    const summaryText = parts.length > 0 ? `已精确逐条比对（${parts.join('、')}）` : '已按条文指纹完成比对'
    detail = degradedPassed > 0
      ? `${summaryText}；${degradedPassed} 条旧版已通过项已降级为待复核，展开单条可对照旧文与证据。`
      : `${summaryText}；当前无受影响的旧版已通过项。`
  }

  const tone = isArchive && degradedPassed === 0 && current.driftMode === 'wholeSpecConservative'
    ? 'tone-info'
    : 'tone-warning'

  return { headline, detail, tone, degradedPassed, removedCount }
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
const showAllAcBuckets = shallowRef(false)
const selectedAcBucket = computed(() => viewMode.value === 'ac' ? bucketFilter.value : '')
const shownAcBuckets = computed(() => AC_STATUS_BUCKETS.filter(bucket =>
  showAllAcBuckets.value || bucket === selectedAcBucket.value || (activeBucketCounts.value?.[bucket] ?? 0) > 0
))
const hasZeroAcBuckets = computed(() => AC_STATUS_BUCKETS.some(bucket =>
  bucket !== selectedAcBucket.value && activeBucketCounts.value?.[bucket] === 0
))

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

const hasStructuredFilters = computed(() =>
  Boolean(selectedAcBucket.value || quickFilter.value !== 'all' || focusedClauseIds.value.length),
)
const hasActiveFilters = computed(() => Boolean(searchText.value.trim()) || hasStructuredFilters.value)
const resultCount = computed(() => viewMode.value === 'fr' ? filteredFrs.value.length : filteredAcs.value.length)
const resultTotal = computed(() => viewMode.value === 'fr' ? (data.value?.summary.frTotal ?? 0) : activeAcTotal.value)

let activeAbort: AbortController | null = null
onScopeDispose(() => activeAbort?.abort())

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
  } catch (e) {
    if (!controller.signal.aborted) error.value = errorMessage(e)
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
}

async function focusFromQuery() {
  const first = focusedClauseIds.value[0]
  if (!first || !data.value) return
  const isAc = data.value.acs.some(a => a.id === first) || data.value.adoptedScopeAcs.some(a => a.id === first)
  const isFr = data.value.frs.some(f => f.id === first)
  if (isAc && !isFr && viewMode.value !== 'ac') {
    patchQuery({ cView: 'ac' })
    return
  } else if (isFr && !isAc && viewMode.value !== 'fr' && activeScope.value === 'disk') {
    patchQuery({ cView: undefined })
    return
  }
  if (!expandedIds.value.includes(first)) {
    expandedIds.value = [...expandedIds.value, first]
  }
  await nextTick()
  if (focusedClauseIds.value[0] !== first) return
  const el = panel.value?.querySelector<HTMLElement>(`#${CSS.escape(`clause-row-${first}`)}`)
  const viewport = el?.closest<HTMLElement>('.clauses-table-wrap')
  if (!el || !viewport) return

  const bounds = viewport.getBoundingClientRect()
  const row = el.getBoundingClientRect()
  const headerHeight = viewport.querySelector('thead')?.offsetHeight ?? 0
  const top = bounds.top + headerHeight
  if (row.top < top || row.bottom > bounds.bottom) {
    viewport.scrollTop += row.top - top
  }

  const page = viewport.closest('.loading-region-scroll')?.getBoundingClientRect()
  const focusedRow = el.getBoundingClientRect()
  if (page && (focusedRow.bottom <= page.top || focusedRow.top >= page.bottom)) {
    viewport.closest('.clauses-results')?.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' })
  }
  el.focus({ preventScroll: true })
}

watch([() => props.specId, () => props.teamSpecId, scopeMode], () => {
  void refresh()
}, { immediate: true })

watch([focusedClauseQuery, viewMode, () => Boolean(data.value)], () => void focusFromQuery(), { flush: 'post' })

function toggleExpand(id: string) {
  expandedIds.value = expandedIds.value.includes(id)
    ? expandedIds.value.filter(item => item !== id)
    : [...expandedIds.value, id]
}

function clearFilters() {
  searchText.value = ''
  patchQuery({ cQ: undefined, cBucket: undefined, cFilter: undefined, clause: undefined })
  search.value?.$el.focus({ preventScroll: true })
}

function selectBucketCard(bucket: AcStatusBucket) {
  patchQuery({
    cView: 'ac',
    cBucket: viewMode.value === 'ac' && bucketFilter.value === bucket ? undefined : bucket,
    cFilter: quickFilter.value === 'drift' ? 'drift' : undefined,
    clause: undefined,
  })
}

function selectFrMetric(kind: 'all' | 'uncovered' | 'pendingOq') {
  if (data.value?.pureTeamNoDisk || data.value?.sourceHealth !== 'available') return
  if (kind === 'all') searchText.value = ''
  patchQuery({
    ...(kind === 'all' ? { cQ: undefined } : {}),
    cScope: undefined,
    cView: undefined,
    cBucket: undefined,
    cFilter: kind === 'all' ? undefined : (quickFilter.value === kind ? undefined : kind),
    clause: undefined,
  })
}

function jumpToClauseInOtherView(targetView: 'fr' | 'ac', id: string) {
  void router.push({ query: {
    ...route.query,
    ...(targetView === 'fr' ? { cScope: undefined } : {}),
    cView: targetView === 'fr' ? undefined : 'ac',
    cQ: undefined,
    cBucket: undefined,
    cFilter: undefined,
    clause: id,
  } })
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
  <section ref="panel" class="clauses-panel" aria-label="规则与验收条款视图">
    <Alert v-if="error" role="alert" class="notice error">
      {{ error }}
      <Button type="button" variant="outline" size="sm" @click="refresh">重新读取</Button>
    </Alert>

    <LoadingRegion :loading="loading && !data" variant="table" :rows="6" label="正在解析 FR 与 AC 条款…">
      <template v-if="data">
        <!-- 顶部权威来源与客观实数摘要 -->
        <section class="clauses-summary-card" aria-label="条款统计与来源">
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
                class="refresh-clauses"
                :disabled="loading"
                @click="refresh"
              >
                <RefreshCw :size="14" :class="{ 'motion-safe:animate-spin': loading }" aria-hidden="true" />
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

          <!-- 仅关联受控材料变化提示（主条款正文未变） -->
          <Alert
            v-if="data.materialOnlyDrift && !data.hasDrift && !data.pureTeamNoDisk"
            role="status"
            class="!flex flex-wrap items-center justify-between gap-2 text-left clauses-banner tone-info"
          >
            <div class="clauses-banner-body">
              <Info :size="15" class="clauses-banner-icon" aria-hidden="true" />
              <span>
                <strong>主规格条款正文未变</strong>，关联受控材料较采用版有更新（旧版条款状态维持有效）。
              </span>
            </div>
            <div class="clauses-banner-actions">
              <Button v-if="!dshReadOnlyView" type="button" variant="outline" size="sm" @click="emit('openTarget', 'content')">
                核对材料与确认
              </Button>
              <Button type="button" variant="ghost" size="sm" @click="emit('openTarget', 'lifecycle')">
                查看生命周期
              </Button>
            </div>
          </Alert>

          <!-- 版本差异提示 -->
          <Alert
            v-if="data.hasDrift && driftSummary"
            role="status"
            class="!flex flex-wrap items-center justify-between gap-2 text-left clauses-banner"
            :class="driftSummary.tone"
          >
            <div class="clauses-banner-body">
              <Info v-if="driftSummary.tone === 'tone-info'" :size="15" class="clauses-banner-icon" aria-hidden="true" />
              <ShieldAlert v-else :size="15" class="clauses-banner-icon" aria-hidden="true" />
              <span>
                <strong>{{ driftSummary.headline }}</strong>
                <span>：{{ driftSummary.detail }}</span>
                <template v-if="driftSummary.removedCount > 0 && activeScope === 'disk' && data.driftMode === 'wholeSpecConservative'">
                  另含 <strong>{{ driftSummary.removedCount }}</strong> 条仅采用版存在差异行（未计入正文 AC 总数）。
                </template>
              </span>
            </div>
            <div v-if="!data.pureTeamNoDisk" class="clauses-banner-actions">
              <template v-if="data.authoritySource === 'localArchive'">
                <Button type="button" variant="outline" size="sm" @click="emit('openTarget', 'lifecycle')">
                  前往生命周期开轮
                </Button>
                <Button v-if="!dshReadOnlyView" type="button" variant="ghost" size="sm" @click="emit('openTarget', 'delivery')">
                  发起 Bot 实测
                </Button>
              </template>
              <template v-else-if="data.authoritySource === 'team' || data.authoritySource === 'teamCancelled'">
                <Button type="button" variant="outline" size="sm" @click="emit('openTarget', 'lifecycle')">
                  前往生命周期采用新版
                </Button>
                <Button v-if="!dshReadOnlyView" type="button" variant="ghost" size="sm" @click="emit('openTarget', 'content')">
                  核对规格确认
                </Button>
              </template>
              <template v-else-if="data.authoritySource === 'botLocal' && !dshReadOnlyView">
                <Button type="button" variant="outline" size="sm" @click="emit('openTarget', 'delivery')">
                  前往 Bot 工程任务
                </Button>
              </template>
            </div>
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
              <button
                type="button"
                class="metric-pill"
                :aria-pressed="viewMode === 'fr' && !hasActiveFilters"
                @click="selectFrMetric('all')"
              >
                <span>FR 总数</span>
                <strong class="tabular-nums">{{ data.summary.frTotal }}</strong>
              </button>
              <button
                type="button"
                class="metric-pill"
                :class="data.summary.uncoveredFrCount > 0 ? 'tone-danger' : 'tone-muted'"
                :aria-pressed="viewMode === 'fr' && quickFilter === 'uncovered'"
                @click="selectFrMetric('uncovered')"
              >
                <span aria-hidden="true">!</span>
                <span>无 AC 覆盖</span>
                <strong class="tabular-nums">{{ data.summary.uncoveredFrCount }}</strong>
              </button>
              <button
                type="button"
                class="metric-pill"
                :class="data.summary.pendingOqFrCount > 0 ? 'tone-warning' : 'tone-muted'"
                :aria-pressed="viewMode === 'fr' && quickFilter === 'pendingOq'"
                @click="selectFrMetric('pendingOq')"
              >
                <span aria-hidden="true">?</span>
                <span>受 OQ 影响</span>
                <strong class="tabular-nums">{{ data.summary.pendingOqFrCount }}</strong>
              </button>
            </div>

            <div v-if="activeBucketCounts" class="metric-group" role="group" aria-label="AC 验收状态统计">
              <span class="metric-group-label">
                AC 验收 <strong class="tabular-nums">{{ activeAcTotal }}</strong> 条
              </span>
              <button v-if="hasZeroAcBuckets || showAllAcBuckets" type="button" class="metric-more"
                :aria-expanded="showAllAcBuckets" @click="showAllAcBuckets = !showAllAcBuckets">
                <ChevronRight :size="12" class="clause-chevron" aria-hidden="true" />
                {{ showAllAcBuckets ? '收起零值' : '全部状态' }}
              </button>
              <button
                v-for="bucket in shownAcBuckets"
                :key="bucket"
                type="button"
                class="metric-pill"
                :class="[
                  activeBucketCounts[bucket] ? `tone-${AC_BUCKET_META[bucket].tone}` : 'tone-muted',
                ]"
                :aria-pressed="viewMode === 'ac' && bucketFilter === bucket"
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
        </section>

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
        <div v-else class="clauses-results">
          <div class="clauses-toolbar" role="region" aria-label="条款筛选工具栏">
            <div v-if="activeScope === 'disk'" class="segmented clause-views" role="group" aria-label="条款视角切换">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                :aria-pressed="viewMode === 'fr'"
                @click="viewMode = 'fr'"
              >
                FR 规则 <span class="tabular-nums">{{ data.summary.frTotal }}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                :aria-pressed="viewMode === 'ac'"
                @click="viewMode = 'ac'"
              >
                AC 验收 <span class="tabular-nums">{{ activeAcTotal }}</span>
              </Button>
            </div>

            <div class="clauses-search">
              <Search :size="14" class="search-icon" aria-hidden="true" />
              <Input
                ref="search"
                :model-value="searchText"
                placeholder="搜索编号、标题或摘要"
                aria-label="搜索 FR 或 AC 条款"
                inputmode="search"
                class="clauses-search-input"
                @update:model-value="updateSearch"
              />
              <Button v-if="searchText" type="button" variant="ghost" size="icon-sm"
                class="clear-search" aria-label="清空搜索" @click="clearSearch">
                <X :size="14" aria-hidden="true" />
              </Button>
            </div>

            <div class="clauses-quick-filters">
              <Select v-if="viewMode === 'ac'" :model-value="bucketFilter || 'all'"
                @update:model-value="patchQuery({ cBucket: $event === 'all' ? undefined : String($event), clause: undefined })">
                <SelectTrigger :aria-label="bucketFilter ? `验收状态筛选 · ${AC_BUCKET_META[bucketFilter].label}` : '验收状态筛选'"
                  class="clause-filter" :data-filter-active="!!bucketFilter">
                  <Funnel :size="14" class="filter-icon" aria-hidden="true" />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="start" class="clause-filter-menu">
                  <SelectItem value="all">全部验收状态</SelectItem>
                  <SelectItem v-for="bucket in AC_STATUS_BUCKETS" :key="bucket" :value="bucket">
                    {{ AC_BUCKET_META[bucket].label }}（{{ activeBucketCounts?.[bucket] ?? 0 }}）
                  </SelectItem>
                </SelectContent>
              </Select>
              <Select v-else :model-value="quickFilter === 'drift' ? 'all' : quickFilter"
                @update:model-value="patchQuery({ cFilter: $event === 'all' ? undefined : String($event), clause: undefined })">
                <SelectTrigger aria-label="规则筛选" class="clause-filter" :data-filter-active="quickFilter !== 'all' && quickFilter !== 'drift'">
                  <Funnel :size="14" class="filter-icon" aria-hidden="true" />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="start" class="clause-filter-menu">
                  <SelectItem value="all">全部规则</SelectItem>
                  <SelectItem value="uncovered">无 AC 覆盖（{{ data.summary.uncoveredFrCount }}）</SelectItem>
                  <SelectItem value="pendingOq">受 OQ 影响（{{ data.summary.pendingOqFrCount }}）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div v-if="data.hasDrift || hasStructuredFilters" class="clause-filter-actions">
              <Button
                v-if="data.hasDrift"
                type="button"
                size="sm"
                :variant="quickFilter === 'drift' ? 'secondary' : 'outline'"
                :aria-pressed="quickFilter === 'drift'"
                @click="quickFilter = quickFilter === 'drift' ? 'all' : 'drift'"
              >
                仅看版本差异
              </Button>
              <Button
                v-if="hasStructuredFilters"
                type="button"
                size="sm"
                variant="ghost"
                @click="clearFilters"
              >
                重置筛选
              </Button>
            </div>
            <p class="clauses-result-count muted tabular-nums" role="status">
              <span class="sr-only">显示 </span>{{ resultCount }} / {{ resultTotal }} 条
            </p>
          </div>
          <div v-if="focusedClauseIds.length > 0" class="focused-chips" role="status">
            <span>已定位筛选条款：</span>
            <Badge v-for="cid in focusedClauseIds" :key="cid" variant="secondary">{{ cid }}</Badge>
            <Button type="button" variant="ghost" size="sm" @click="patchQuery({ clause: undefined })">显示全部</Button>
          </div>

          <!-- FR 视角表格 -->
          <div v-if="viewMode === 'fr'" v-scroll-edges class="clauses-table-wrap table-scroll table-scroll-capped"
            :tabindex="filteredFrs.length ? 0 : undefined" role="region" aria-label="FR 条款滚动区">
            <Table v-if="filteredFrs.length > 0" class="clauses-table clauses-table-responsive" role="table" aria-label="FR 功能需求条款列表">
              <TableHeader role="rowgroup">
                <TableRow role="row">
                  <TableHead scope="col">FR 条款</TableHead>
                  <TableHead scope="col" class="col-links">覆盖 AC</TableHead>
                  <TableHead scope="col" class="col-state">关联 AC 汇总态</TableHead>
                  <TableHead scope="col" class="col-oq">待处理 OQ</TableHead>
                  <TableHead scope="col" class="col-actions">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody role="rowgroup">
                <template v-for="fr in filteredFrs" :key="fr.id">
                  <TableRow
                    :id="`clause-row-${fr.id}`"
                    role="row"
                    tabindex="-1"
                    :class="{ 'row-focused': focusedClauseIds.includes(fr.id) }"
                  >
                    <TableCell role="cell" class="col-title">
                      <button
                        type="button"
                        class="expand-btn"
                        :aria-expanded="expandedIds.includes(fr.id)"
                        :aria-controls="expandedIds.includes(fr.id) ? `clause-detail-${fr.id}` : undefined"
                        :aria-label="`${fr.id} ${fr.title}`"
                        @click="toggleExpand(fr.id)"
                      >
                        <ChevronRight :size="14" class="clause-chevron" aria-hidden="true" />
                        <span class="clause-copy">
                          <span class="clause-title-main"><span class="clause-id tabular-nums">{{ fr.id }}</span>{{ fr.title === fr.id ? '' : fr.title }}</span>
                          <span v-if="fr.summary && fr.summary !== fr.title" class="clause-summary muted">{{ fr.summary }}</span>
                        </span>
                      </button>
                    </TableCell>
                    <TableCell role="cell" class="col-links" data-label="覆盖 AC">
                      <div v-if="fr.acRefs.length > 0" class="chip-list">
                        <button
                          v-for="acId in fr.acRefs.slice(0, inlineReferenceLimit)"
                          :key="acId"
                          type="button"
                          class="ref-chip"
                          @click="jumpToClauseInOtherView('ac', acId)"
                        >
                          {{ acId }}
                        </button>
                        <button v-if="fr.acRefs.length > inlineReferenceLimit" type="button" class="ref-chip ref-more"
                          :aria-expanded="expandedIds.includes(fr.id)"
                          :aria-label="`${fr.id} 的全部 ${fr.acRefs.length} 项关联验收`" @click="toggleExpand(fr.id)">
                          +{{ fr.acRefs.length - inlineReferenceLimit }}
                        </button>
                      </div>
                      <Badge v-else variant="outline" class="tone-danger">! 无 AC 覆盖</Badge>
                    </TableCell>
                    <TableCell role="cell" class="col-state" data-label="AC 汇总">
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
                    <TableCell role="cell" class="col-oq" :class="{ 'clause-optional-empty': !fr.pendingOqs.length }" data-label="待处理 OQ">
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
                    <TableCell role="cell" class="col-actions">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        @click="emit('locateSource', fr.id, fr.sectionHeading)"
                      >
                        <LocateFixed :size="14" aria-hidden="true" />
                        <span class="clause-action-label">定位正文</span>
                      </Button>
                    </TableCell>
                  </TableRow>
                  <TableRow v-if="expandedIds.includes(fr.id)" :id="`clause-detail-${fr.id}`" role="row" class="row-detail">
                    <TableCell role="cell" colspan="5">
                      <div class="clause-detail-grid">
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
            </Empty>
          </div>

          <!-- AC 视角表格 -->
          <div v-else v-scroll-edges class="clauses-table-wrap table-scroll table-scroll-capped"
            :tabindex="filteredAcs.length ? 0 : undefined" role="region" aria-label="AC 条款滚动区">
            <Table v-if="filteredAcs.length > 0" class="clauses-table clauses-table-responsive" role="table" aria-label="AC 验收条件条款列表">
              <TableHeader role="rowgroup">
                <TableRow role="row">
                  <TableHead scope="col">AC 条款</TableHead>
                  <TableHead v-if="!data.pureTeamNoDisk" scope="col" class="col-links">关联 FR</TableHead>
                  <TableHead scope="col" class="col-state">验收状态</TableHead>
                  <TableHead scope="col" class="col-evidence">证据与差异</TableHead>
                  <TableHead scope="col" class="col-actions">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody role="rowgroup">
                <template v-for="ac in filteredAcs" :key="ac.id">
                  <TableRow
                    :id="`clause-row-${ac.id}`"
                    role="row"
                    tabindex="-1"
                    :class="{ 'row-focused': focusedClauseIds.includes(ac.id) }"
                  >
                    <TableCell role="cell" class="col-title">
                      <button
                        type="button"
                        class="expand-btn"
                        :aria-expanded="expandedIds.includes(ac.id)"
                        :aria-controls="expandedIds.includes(ac.id) ? `clause-detail-${ac.id}` : undefined"
                        :aria-label="`${ac.id} ${ac.title}${!ac.required && !ac.excluded ? '（可选验收）' : ''}`"
                        @click="toggleExpand(ac.id)"
                      >
                        <ChevronRight :size="14" class="clause-chevron" aria-hidden="true" />
                        <span class="clause-copy">
                          <span class="clause-title-main">
                            <span class="clause-id tabular-nums">{{ ac.id }}</span>{{ ac.title === ac.id ? '' : ac.title }}
                            <span v-if="!ac.required && !ac.excluded" class="muted clause-option">可选验收</span>
                          </span>
                          <span v-if="ac.summary && ac.summary !== ac.title" class="clause-summary muted">{{ ac.summary }}</span>
                        </span>
                      </button>
                    </TableCell>
                    <TableCell v-if="!data.pureTeamNoDisk" role="cell" class="col-links" data-label="关联 FR">
                      <div v-if="ac.frRefs.length > 0" class="chip-list">
                        <button
                          v-for="frId in ac.frRefs.slice(0, inlineReferenceLimit)"
                          :key="frId"
                          type="button"
                          class="ref-chip"
                          @click="jumpToClauseInOtherView('fr', frId)"
                        >
                          {{ frId }}
                        </button>
                        <button v-if="ac.frRefs.length > inlineReferenceLimit" type="button" class="ref-chip ref-more"
                          :aria-expanded="expandedIds.includes(ac.id)"
                          :aria-label="`${ac.id} 的全部 ${ac.frRefs.length} 项关联规则`" @click="toggleExpand(ac.id)">
                          +{{ ac.frRefs.length - inlineReferenceLimit }}
                        </button>
                      </div>
                      <span v-else-if="ac.undefinedFrRefs.length > 0" class="warning-inline">
                        未定义：{{ ac.undefinedFrRefs.join('、') }}
                      </span>
                      <span v-else class="muted">未关联特定 FR</span>
                    </TableCell>
                    <TableCell role="cell" class="col-state" data-label="验收状态">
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
                    <TableCell role="cell" class="col-evidence" data-label="证据与差异"
                      :class="{ 'clause-optional-empty': !ac.decisionSummary && !ac.evidenceSummary && !ac.exclusionReason }">
                      <p v-if="ac.decisionSummary" class="evidence-line">{{ ac.decisionSummary }}</p>
                      <p v-else-if="ac.evidenceSummary" class="evidence-line muted">{{ ac.evidenceSummary }}</p>
                      <p v-else-if="ac.exclusionReason" class="evidence-line muted">排除理由：{{ ac.exclusionReason }}</p>
                      <span v-else class="muted">—</span>
                    </TableCell>
                    <TableCell role="cell" class="col-actions">
                      <div class="action-row">
                        <Button
                          v-if="!data.pureTeamNoDisk && ac.line"
                          type="button"
                          variant="ghost"
                          size="sm"
                          @click="emit('locateSource', ac.id, ac.sectionHeading)"
                        >
                          <LocateFixed :size="14" aria-hidden="true" />
                          <span class="clause-action-label">定位正文</span>
                        </Button>
                        <Button
                          v-if="ac.targetLink"
                          type="button"
                          variant="outline"
                          size="sm"
                          @click="handleOpenEvidence(ac)"
                        >
                          <ExternalLink :size="13" aria-hidden="true" />
                          <span class="clause-action-label">
                            {{ ac.targetLink.kind === 'team' ? '查看团队验收' : ac.targetLink.kind === 'bot' ? '查看 Bot 证据' : '查看归档证据' }}
                          </span>
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                  <TableRow v-if="expandedIds.includes(ac.id)" :id="`clause-detail-${ac.id}`" role="row" class="row-detail">
                    <TableCell role="cell" :colspan="data.pureTeamNoDisk ? 4 : 5">
                      <div class="clause-detail-grid">
                        <div>
                          <div class="detail-label">
                            验收条款详情
                            <template v-if="ac.line"> · 第 {{ ac.line }} 行（{{ ac.sectionHeading || '验收' }}）</template>
                            <template v-if="ac.sourceKind === 'heading' || ac.sourceKind === 'list'"> · 非表格兼容定义</template>
                          </div>
                          <div
                            v-if="ac.adoptedSummary && (ac.driftState === 'textChanged' || ac.driftState === 'wholeSpecDrifted')"
                            class="clause-diff-compare"
                          >
                            <div class="clause-diff-block clause-diff-current">
                              <div class="clause-diff-tag">当前磁盘正文</div>
                              <p class="detail-text">{{ ac.summary }}</p>
                            </div>
                            <div class="clause-diff-block clause-diff-adopted">
                              <div class="clause-diff-tag">采用版旧文</div>
                              <p class="detail-text muted">{{ ac.adoptedSummary }}</p>
                            </div>
                          </div>
                          <p v-else class="detail-text">{{ ac.summary }}</p>
                          <p v-if="ac.historicalPassedNote" class="warning-inline">{{ ac.historicalPassedNote }}</p>
                          <div v-if="!data.pureTeamNoDisk && ac.frRefs.length > 1" class="detail-linked-fr">
                            <div class="detail-label">关联 FR（{{ ac.frRefs.length }} 条）</div>
                            <div class="chip-list">
                              <button v-for="frId in ac.frRefs" :key="frId" type="button" class="ref-chip"
                                @click="jumpToClauseInOtherView('fr', frId)">{{ frId }}</button>
                            </div>
                          </div>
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
            </Empty>
          </div>

        </div>

        <template v-if="data.hasStandardIds || data.sourceHealth !== 'available'">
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
            <div v-scroll-edges class="clauses-table-wrap table-scroll table-scroll-capped"
              tabindex="0" role="region" aria-label="采用版差异滚动区">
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
            最近读取 {{ dateLabel(data.readAt) }}
          </p>
        </template>
      </template>
      <LoadingIndicator :active="loading && !!data" placement="overlay" />
    </LoadingRegion>
  </section>
</template>

<style scoped>
.clauses-panel {
  container-type: inline-size;
  min-inline-size: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.clauses-panel > :deep(.loading-region > .loading-region-content) {
  gap: 8px;
}
.clauses-summary-card {
  padding: 0 2px 2px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.clauses-summary-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 8px;
}
.clauses-authority-meta,
.clauses-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.refresh-clauses {
  min-block-size: 28px;
  block-size: 28px;
}
.meta-time {
  font-size: 12px;
}
.clauses-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 9px 12px;
  font-size: 13px;
  text-align: left;
}
.clauses-banner-body {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  flex: 1 1 24rem;
  min-inline-size: 0;
  line-height: 1.5;
}
.clauses-banner-icon {
  flex: none;
  margin-block-start: 2px;
}
.clauses-banner-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  flex: none;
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
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 4px 16px;
}
.metric-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.metric-group-label {
  font-size: 12px;
  color: var(--brand-color-text-secondary);
  margin-inline-end: 2px;
}
.metric-pill,
.metric-more {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-block-size: 25px;
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid var(--yss-colors-border);
  background: transparent;
  color: var(--brand-color-text);
  font-size: 12px;
  cursor: pointer;
}
.metric-more {
  border-color: transparent;
  color: var(--brand-color-text-secondary);
}
.metric-pill:hover,
.metric-more:hover {
  border-color: var(--yss-color-primary-control);
}
.metric-pill:focus-visible,
.metric-more:focus-visible,
.expand-btn:focus-visible,
.ref-chip:focus-visible,
.oq-chip:focus-visible {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: 2px;
}
.metric-pill[aria-pressed='true'] {
  border-color: var(--yss-color-primary-control);
  background: var(--yss-colors-primary-bg);
  font-weight: 600;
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
.clauses-results {
  min-inline-size: 0;
  border: 1px solid var(--yss-colors-border);
  border-radius: 12px;
  background: var(--brand-color-bg-container);
}
.clauses-toolbar {
  position: sticky;
  inset-block-start: 0;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  padding: 6px 8px;
  border-radius: 12px 12px 0 0;
  border-block-end: 1px solid var(--yss-colors-border);
  background: var(--brand-color-bg-container);
}
.clause-views {
  flex: none;
}
.clauses-search {
  position: relative;
  flex: 1 1 13rem;
  min-inline-size: 0;
  max-inline-size: 32rem;
}
.clauses-result-count {
  margin: 0;
  margin-inline-start: auto;
  font-size: 12px;
  white-space: nowrap;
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
  padding-inline: 30px 38px;
  block-size: 34px;
}
.clear-search {
  position: absolute;
  inset-block-start: 50%;
  inset-inline-end: 2px;
  transform: translateY(-50%);
}
.clauses-quick-filters,
.clause-filter-actions,
.focused-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.filter-icon {
  display: none;
}
.clause-filter[data-filter-active='true'] {
  border-color: var(--yss-color-primary-control);
  background: var(--yss-colors-primary-bg);
}
.focused-chips {
  padding: 6px 12px;
  border-block-end: 1px solid var(--yss-colors-border);
}
.clause-filter {
  block-size: 34px;
  min-inline-size: 0;
  inline-size: 12.5rem;
  text-align: start;
}
.clause-filter-menu {
  min-inline-size: min(13rem, calc(100vw - 24px));
}
.clauses-table-wrap {
  position: relative;
  isolation: isolate;
  min-inline-size: 0;
  max-block-size: min(60dvh, 42rem);
  scrollbar-gutter: stable;
  scroll-padding-block-start: 32px;
}
.clauses-results > .clauses-table-wrap {
  border-radius: 0 0 11px 11px;
}
.clauses-table-wrap:is([data-scroll-top], [data-scroll-bottom]) {
  overscroll-behavior-block: contain;
}
.clauses-table-wrap:focus-visible {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: -2px;
}
.clauses-table {
  table-layout: fixed;
  inline-size: 100%;
  font-size: 13px;
}
.clauses-table :deep(th),
.clauses-table :deep(td) {
  padding-inline: 9px;
  overflow-wrap: anywhere;
  white-space: normal;
}
.clauses-table :deep(th) {
  block-size: 32px;
  color: var(--brand-color-text-secondary);
  background: var(--brand-color-bg-layout);
  box-shadow: inset 0 -1px var(--yss-colors-border);
}
.clauses-table :deep(td) {
  padding-block: 4px;
  vertical-align: middle;
}
.clauses-table-responsive :deep(td.col-title) {
  padding-inline-start: 5px;
}
.col-id {
  inline-size: 6.75rem;
}
.col-links {
  inline-size: 10rem;
}
.col-state {
  inline-size: 9.5rem;
}
.col-oq {
  inline-size: 7.5rem;
}
.col-evidence {
  inline-size: 9rem;
}
.col-actions {
  inline-size: 9.25rem;
}
.expand-btn {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  inline-size: 100%;
  min-block-size: 32px;
  padding: 4px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  text-align: start;
}
.expand-btn:hover,
.expand-btn[aria-expanded='true'] {
  background: var(--yss-colors-primary-bg);
}
.clause-chevron {
  flex: none;
}
.expand-btn .clause-chevron {
  margin-block-start: 2px;
  color: var(--brand-color-text-secondary);
}
[aria-expanded='true'] > .clause-chevron {
  transform: rotate(90deg);
}
.clause-copy {
  min-inline-size: 0;
  line-height: 1.4;
  white-space: normal;
  overflow-wrap: anywhere;
}
.clause-title-main {
  display: block;
  font-weight: 550;
  color: var(--brand-color-text-heading);
}
.clause-id {
  margin-inline-end: 6px;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.clause-option {
  display: inline-block;
  margin-inline-start: 6px;
  font-size: 11px;
  font-weight: 400;
}
.clause-summary {
  margin: 2px 0 0;
  font-size: 12px;
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.45;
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
.ref-chip {
  white-space: nowrap;
}
.ref-more {
  color: var(--brand-color-text-secondary);
}
.ref-more[aria-expanded='true'] {
  border-color: var(--yss-color-primary-control);
  background: var(--yss-colors-primary-bg);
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
.state-cell :deep([data-slot='badge']) {
  max-inline-size: 100%;
  white-space: normal;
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
.col-actions :deep([data-slot='button']) {
  min-block-size: 26px;
  block-size: 26px;
  padding-inline: 6px;
  font-size: 12px;
}
.row-focused {
  background: var(--yss-colors-primary-bg);
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: -2px;
}
.row-detail {
  background: var(--brand-color-bg-layout);
}
.clause-detail-grid {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
  gap: 10px 20px;
  padding: 6px 4px;
  opacity: 1;
  white-space: normal;
  overflow-wrap: anywhere;
}
.clause-detail-grid > div {
  min-inline-size: 0;
}
.clause-detail-grid > div + div {
  border-inline-start: 1px solid var(--yss-colors-border);
  padding-inline-start: 16px;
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
  white-space: pre-line;
}
.detail-meta {
  margin: 0;
  font-size: 12px;
}
.detail-linked-fr {
  margin-block: 6px;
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
.clause-diff-compare {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-block: 4px 8px;
}
.clause-diff-block {
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--yss-colors-border);
  background: var(--brand-color-bg-container);
}
.clause-diff-current {
  border-color: color-mix(in srgb, #c27803 40%, var(--yss-colors-border));
}
.clause-diff-tag {
  font-size: 11px;
  font-weight: 600;
  color: var(--brand-color-text-secondary);
  margin-block-end: 3px;
}
.clause-diff-block .detail-text {
  margin-block-end: 0;
}
@media (max-width: 780px) {
  .clause-diff-compare {
    grid-template-columns: minmax(0, 1fr);
  }
}
.removed-diff-card {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-style: dashed;
}
.removed-diff-card .clauses-table {
  min-inline-size: 34rem;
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
@container (max-width: 54rem) {
  .clauses-results > .clauses-table-wrap {
    scroll-padding-block-start: 0;
  }
  .clauses-table-responsive,
  .clauses-table-responsive :deep(tbody) {
    display: block;
  }
  .clauses-table-responsive :deep(thead) {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .clauses-table-responsive :deep(tbody tr) {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: start;
    gap: 4px 8px;
    padding: 6px 8px;
  }
  .clauses-table-responsive :deep(tbody td) {
    display: block;
    min-inline-size: 0;
    inline-size: auto;
    padding: 0;
  }
  .clauses-table-responsive :deep(.col-actions) {
    grid-column: 1 / -1;
    justify-self: end;
  }
  .clauses-table-responsive :deep(.col-title),
  .clauses-table-responsive :deep(.row-detail td) {
    grid-column: 1 / -1;
  }
  .clauses-table-responsive :deep(td.col-title) {
    padding-inline-start: 0;
  }
  .clauses-table-responsive :deep(td.clause-optional-empty) {
    display: none;
  }
  .clauses-table-responsive :deep(td[data-label])::before {
    content: attr(data-label) / '';
    display: block;
    margin-block-end: 3px;
    color: var(--brand-color-text-secondary);
    font-size: 11px;
  }
  .clauses-table-responsive .action-row {
    justify-content: flex-end;
  }
}
@container (max-width: 36rem) {
  .metric-pill,
  .metric-more {
    min-block-size: 32px;
  }
  .clauses-toolbar {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 4px 6px;
  }
  .clauses-table-responsive :deep(tbody tr) {
    grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr) 44px;
  }
  .clauses-table-responsive :deep(.col-actions) {
    grid-area: 2 / 3;
    align-self: start;
    justify-self: stretch;
  }
  .clauses-table-responsive :deep(.col-oq),
  .clauses-table-responsive :deep(.col-evidence) {
    grid-column: 1 / 3;
  }
  .clauses-table-responsive .col-actions :deep([data-slot='button']) {
    inline-size: 44px;
  }
  .clause-action-label {
    position: absolute;
    clip-path: inset(50%);
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    white-space: nowrap;
  }
  .clause-views {
    grid-area: 1 / 1;
    justify-self: start;
  }
  .clauses-search {
    grid-area: 2 / 1;
  }
  .clauses-quick-filters {
    grid-area: 2 / 2;
  }
  .clause-filter-actions {
    grid-column: 1 / -1;
  }
  .clauses-search-input {
    block-size: 44px;
    font-size: 16px;
  }
  .clause-views button,
  .clause-filter,
  .expand-btn,
  .col-actions :deep([data-slot='button']),
  .refresh-clauses {
    min-block-size: 44px;
  }
  .clause-filter {
    inline-size: 44px;
    padding: 0;
    justify-content: center;
  }
  .clause-filter :deep([data-slot='select-value']),
  .clause-filter :deep(svg:not(.filter-icon)) {
    display: none;
  }
  .filter-icon {
    display: block;
  }
  .clauses-result-count {
    grid-area: 1 / 2;
    margin-inline-start: 0;
    justify-self: end;
    font-size: 11px;
  }
  .clause-detail-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .clause-detail-grid > div + div {
    border-inline-start: 0;
    border-block-start: 1px solid var(--yss-colors-border);
    padding: 10px 0 0;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .metric-pill,
  .metric-more,
  .expand-btn {
    transition: border-color var(--workbench-motion-fast), background-color var(--workbench-motion-fast);
  }
  .clause-chevron {
    transition: transform var(--workbench-motion-fast) var(--workbench-motion-ease);
  }
  .clause-detail-grid {
    transition: opacity var(--workbench-motion-fast) var(--workbench-motion-ease);
  }
  @starting-style {
    .clause-detail-grid {
      opacity: 0.82;
    }
  }
}
</style>
