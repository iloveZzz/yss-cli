<script setup lang="ts">
import { DeliveryDifference } from '@/features/bot-delivery'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from '@/components/ui/dialog'
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, nextTick, onScopeDispose, shallowRef, useTemplateRef, watch } from 'vue'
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
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useVisibleSelection } from '@/hooks/useVisibleSelection'
import { useFrReading } from '../hooks/useFrReading'
import { frAcceptance, frStatuses } from '../hooks/frAcceptance'
import SpecClauseDetail from './SpecClauseDetail.vue'
import { ChevronRight, Info, RefreshCw, Search, ShieldAlert, X } from '@lucide/vue'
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
  inspect: [items: string[]]
  loaded: [data: SpecClausesResponse]
}>()

const route = useRoute()
const router = useRouter()
const panel = useTemplateRef<HTMLElement>('panel')
const search = useTemplateRef<InstanceType<typeof Input>>('search')
const listPane = useTemplateRef<HTMLElement>('list-pane')
const detailPane = useTemplateRef<HTMLElement>('detail-pane')

const data = shallowRef<SpecClausesResponse | null>(null)
const loading = shallowRef(false)
const error = shallowRef('')
const selectedClauseId = shallowRef('')
const dshSignoffNotice = shallowRef<{ acId: string; teamSpecId?: string } | null>(null)

function patchQuery(patch: Record<string, string | undefined>) {
  void router.replace({ query: { ...route.query, ...patch } })
}

const scopeMode = computed<'disk' | 'adopted'>({
  get: () => (route.query.cScope === 'adopted' ? 'adopted' : 'disk'),
  set: (v) => patchQuery({ cScope: v === 'disk' ? undefined : v }),
})

const activeScope = computed<'disk' | 'adopted'>(() => {
  if (!data.value) return scopeMode.value
  return data.value.pureTeamNoDisk || data.value.scopeMode === 'adopted' ? 'adopted' : scopeMode.value
})

const viewMode = computed<'fr' | 'ac'>({
  get: () => {
    if (activeScope.value === 'adopted') return 'ac'
    return route.query.cView === 'ac' ? 'ac' : 'fr'
  },
  set: (v) => {
    if (v === viewMode.value) return
    if (v === 'fr' && returnRule.value) {
      router.back()
      return
    }
    const query = {
      ...route.query,
      cView: v === 'fr' ? undefined : v,
      cBucket: undefined,
      cFilter: hasDriftFilter.value ? 'drift' : undefined,
      clause: undefined,
    }
    if (v === 'ac') void router.push({ query })
    else void router.replace({ query })
  },
})

const searchQuery = computed(() => typeof route.query.cQ === 'string' ? route.query.cQ : '')
const searchText = shallowRef(searchQuery.value)
watch(searchQuery, value => { searchText.value = value })

function updateSearch(value: string | number) {
  searchText.value = String(value)
  patchQuery({ cQ: searchText.value || undefined, clause: isMultiClauseFilter.value ? undefined : route.query.clause as string | undefined })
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
  set: (v) => patchQuery({ cBucket: v || undefined, clause: undefined }),
})

const quickFilter = computed<'all' | 'uncovered' | 'pendingOq' | 'drift' | 'missing'>({
  get: () => {
    const raw = route.query.cFilter
    return raw === 'missing' || raw === 'uncovered' || raw === 'pendingOq' || raw === 'drift' ? raw : 'all'
  },
  set: (v) => patchQuery({ cFilter: v === 'all' ? undefined : v, clause: undefined }),
})

const focusedClauseQuery = computed(() => typeof route.query.clause === 'string' ? route.query.clause : '')
const focusedClauseIds = computed(() => focusedClauseQuery.value.split(',').map(s => s.trim()).filter(Boolean))
const isMultiClauseFilter = computed(() => focusedClauseIds.value.length > 1)

const parseNotes = computed(() => data.value?.warnings.filter(w => w.kind === 'nonTableAc') ?? [])
const warnings = computed(() => data.value?.warnings.filter(w => w.kind !== 'nonTableAc') ?? [])
const outdated = computed(() => data.value?.taskDeltas ?? [])
const single = computed(() => outdated.value.length === 1 ? outdated.value[0] : undefined)
const versionNotice = computed(() => {
  const info = data.value
  if (!info || info.sourceHealth !== 'available') return ''
  if (info.teamVersionChanged) return '团队目标或采用版本已更新。'
  if (info.diskDelta) return info.diskDelta.files.length ? '有 ' + info.diskDelta.files.length + ' 份材料变化待核对。' : '磁盘版本差异待核实。'
  if (outdated.value.length > 1) return outdated.value.length + ' 个工程任务使用旧版本。'
  const delta = single.value?.delta
  if (!delta) return ''
  if (delta.kind === 'materials') return 'Bot 任务使用旧版规格，' + delta.files.length + ' 份关联材料已更新。'
  if (delta.kind === 'rules') return delta.clauses.length ? delta.clauses.length + ' 条规则或验收条件发生变化。' : '主规格或采用范围已变化。'
  return '版本差异待核实。'
})
function openDelivery(task?: NonNullable<SpecClausesResponse['taskDeltas']>[number]) {
  if (!props.specId || !route.path.endsWith('/' + props.specId)) {
    emit('openTarget', 'delivery')
    return
  }
  const manage = !task || dshReadOnlyView.value ? undefined
    : ['draft', 'review', 'returned', 'passed'].includes(task.status)
      ? task.delta.kind === 'materials' && task.status !== 'passed' ? 'revise' : 'copy'
      : undefined
  void router.push({ query: { ...route.query, tab: 'delivery', delivery: task?.id, manage, frozen: undefined, request: undefined, deliveryRound: undefined } })
}
const driftSummary = computed(() => {
  const current = data.value
  if (!current || !current.hasDrift || (versionNotice.value && current.authoritySource === 'botLocal')) return null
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
      detail = `${reason}；${degradedPassed} 条旧版已通过项已保守降级为待复核，选中单条仍可对照旧版证据。`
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
      ? `${summaryText}；${degradedPassed} 条旧版已通过项已降级为待复核，选中单条可对照旧文与证据。`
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
const frMapById = computed(() => new Map((data.value?.frs ?? []).map(fr => [fr.id, fr])))

const showMoreFr = shallowRef(false)
const frFilters = computed(() => {
  const raw = route.query.cFilter
  const keys = new Set(typeof raw === 'string' ? raw.split(',') : [])
  return new Set(['uncovered', 'pendingOq', 'drift', ...frStatuses.map(s => s.id)].filter(key => keys.has(key)))
})
const hasDriftFilter = computed(() => viewMode.value === 'fr' ? frFilters.value.has('drift') : quickFilter.value === 'drift')
const acceptanceByFr = computed(() => new Map(data.value?.frs.map(fr => [fr.id, frAcceptance(fr, acMapById.value)])))
const selectedFrStates = computed(() => frStatuses.map(s => s.id).filter(id => frFilters.value.has(id)))
const noSource = computed(() => data.value?.authoritySource === 'none')
const conditions = computed(() => [
  { id: 'uncovered', label: '无 AC 覆盖', tone: 'danger', test: (fr: ProjectedFrClause) => !fr.covered },
  { id: 'pendingOq', label: '受 OQ 影响', tone: 'warning', test: (fr: ProjectedFrClause) => fr.pendingOqs.length > 0 },
  { id: 'drift', label: '版本差异', tone: 'warning', test: (fr: ProjectedFrClause) =>
    fr.unadoptedAddedCount > 0 || fr.acRefs.some(id => (acMapById.value.get(id)?.driftState ?? 'none') !== 'none') },
].filter(condition => condition.id !== 'drift' || data.value?.hasDrift || frFilters.value.has('drift')))

// 每个筛选项的数量忽略自身条件，保留搜索、定位和其余维度。一个 FR 在每项中只计一次。
const frResults = computed(() => {
  const q = searchText.value.trim().toLowerCase()
  const focus = isMultiClauseFilter.value ? new Set(focusedClauseIds.value) : null
  const flags = conditions.value.map(condition => ({ ...condition, count: 0, selected: frFilters.value.has(condition.id) }))
  const counts = new Map<string, number>()
  const rows: ProjectedFrClause[] = []
  let total = 0
  for (const fr of data.value?.frs ?? []) {
    if (focus && !focus.has(fr.id) && !fr.acRefs.some(id => focus.has(id))) continue
    if (q && ![fr.id, fr.title, fr.summary, ...fr.acRefs, fr.sectionHeading].join(' ').toLowerCase().includes(q)) continue
    const states = acceptanceByFr.value.get(fr.id)?.states
    const matches = !selectedFrStates.value.length || selectedFrStates.value.some(id => states?.has(id))
    const present = flags.filter(flag => flag.test(fr))
    if (flags.some(flag => flag.selected && !present.includes(flag))) continue
    total++
    states?.forEach(id => counts.set(id, (counts.get(id) ?? 0) + 1))
    if (matches) {
      rows.push(fr)
      for (const flag of present) flag.count++
    }
  }
  return { rows, total, counts, flags }
})
const visibleFrChips = computed(() => frStatuses.map(status => ({
  ...status, count: frResults.value.counts.get(status.id) ?? 0, selected: frFilters.value.has(status.id),
})).filter(chip => chip.selected || showMoreFr.value || (chip.primary && chip.count > 0)))
const filteredFrs = computed(() => frResults.value.rows)

function requiresCheck(ac: ProjectedAcClause) {
  return !['passed', 'excluded', 'unadoptedAdded'].includes(ac.bucket)
}
const filteredAcs = computed<ProjectedAcClause[]>(() => {
  const q = searchText.value.trim().toLowerCase()
  const focusSet = isMultiClauseFilter.value ? new Set(focusedClauseIds.value) : null
  return activeAcs.value.filter(ac => {
    if (focusSet && !focusSet.has(ac.id) && !ac.frRefs.some(frId => focusSet.has(frId))) {
      return false
    }
    if (quickFilter.value === 'missing' && !requiresCheck(ac)) return false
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

const activeFr = computed<ProjectedFrClause | undefined>(() => {
  if (viewMode.value !== 'fr' || filteredFrs.value.length === 0) return undefined
  return filteredFrs.value.find(fr => fr.id === selectedClauseId.value) ?? filteredFrs.value[0]
})

const ruleId = computed(() => activeFr.value?.id ?? '')
const { expanded, all, returnRule } = useFrReading(ruleId, listPane, detailPane, showMoreFr, selectedClauseId)
const hits = computed(() => {
  const fr = activeFr.value
  if (!fr || !selectedFrStates.value.length) return []
  const linked = acceptanceByFr.value.get(fr.id)?.linked
  return fr.acRefs.filter(id => {
    const state = linked?.get(id)
    return state && selectedFrStates.value.includes(state)
  })
})
function toggleAll() {
  all.value = !all.value
  if (!all.value && !hits.value.includes(expanded.value)) expanded.value = ''
}

const inspectIds = shallowRef<string[]>([])
const canInspect = computed(() => props.specId && !props.includeInactive && !dshReadOnlyView.value &&
  !data.value?.pureTeamNoDisk && viewMode.value === 'ac')
const inspectable = (ac: ProjectedAcClause) => !ac.excluded && (activeScope.value === 'adopted' || ac.driftState === 'none')
const visibleChecks = computed(() => filteredAcs.value.filter(inspectable).map(ac => ac.id))
const hiddenChecks = computed(() => inspectIds.value.filter(id => !visibleChecks.value.includes(id)).length)
const inspectionTargets = computed(() => inspectIds.value.length ? inspectIds.value : visibleChecks.value)
const { all: checkedAll, partial: checkedSome, toggle: toggleChecks, disabled: noneVisible } =
  useVisibleSelection(inspectIds, () => visibleChecks.value)
watch([() => props.specId, activeScope], () => { inspectIds.value = [] })
watch(activeAcs, rows => {
  const available = new Set(rows.filter(inspectable).map(row => row.id))
  inspectIds.value = inspectIds.value.filter(id => available.has(id))
})

const activeAc = computed<ProjectedAcClause | undefined>(() => {
  if (viewMode.value !== 'ac' || filteredAcs.value.length === 0) return undefined
  return filteredAcs.value.find(ac => ac.id === selectedClauseId.value) ?? filteredAcs.value[0]
})

const activeSelectedId = computed(() =>
  viewMode.value === 'fr' ? (activeFr.value?.id ?? '') : (activeAc.value?.id ?? '')
)

const hasStructuredFilters = computed(() =>
  Boolean(selectedAcBucket.value || (viewMode.value === 'fr' ? frFilters.value.size : quickFilter.value !== 'all') || isMultiClauseFilter.value),
)
const hasActiveFilters = computed(() => Boolean(searchText.value.trim()) || hasStructuredFilters.value)
const resultCount = computed(() => viewMode.value === 'fr' ? filteredFrs.value.length : filteredAcs.value.length)
const resultTotal = computed(() => viewMode.value === 'fr' ? (data.value?.summary.frTotal ?? 0) : activeAcTotal.value)

let activeAbort: AbortController | null = null
let deliveryRefresh: ReturnType<typeof setTimeout> | undefined
useRealtimeTopic(() => props.specId ? 'bots:overview' : null, event => {
  if (event.type !== 'resync' && !event.aggregateId) return
  clearTimeout(deliveryRefresh)
  deliveryRefresh = setTimeout(() => void refresh(true), 350)
}, { includeResync: true })
onScopeDispose(() => { activeAbort?.abort(); clearTimeout(deliveryRefresh) })

async function refresh(background = false) {
  activeAbort?.abort()
  const controller = new AbortController()
  activeAbort = controller
  if (!background || !data.value) {
    loading.value = true
    dshSignoffNotice.value = null
  }
  error.value = ''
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

async function scrollSelectedItemIntoView(id: string, focusElement = false) {
  await nextTick()
  const el = panel.value?.querySelector<HTMLElement>(`#${CSS.escape(`clause-item-${id}`)}`)
  if (!el) return
  const container = listPane.value
  if (container && container.scrollHeight > container.clientHeight) {
    const bounds = container.getBoundingClientRect()
    const itemBounds = el.getBoundingClientRect()
    if (itemBounds.top < bounds.top + 8 || itemBounds.bottom > bounds.bottom - 8) {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }
  if (focusElement) el.focus({ preventScroll: true })
}

async function syncFocusFromQuery() {
  const first = focusedClauseIds.value[0]
  if (!first || !data.value) return
  const isAc = data.value.acs.some(a => a.id === first) || data.value.adoptedScopeAcs.some(a => a.id === first)
  const isFr = data.value.frs.some(f => f.id === first)
  if (isAc && !isFr && viewMode.value !== 'ac') {
    patchQuery({ cView: 'ac' })
    return
  }
  if (isFr && !isAc && viewMode.value !== 'fr' && activeScope.value === 'disk') {
    patchQuery({ cView: undefined })
    return
  }
  if (isMultiClauseFilter.value && selectedClauseId.value && activeSelectedId.value === selectedClauseId.value) {
    await scrollSelectedItemIntoView(selectedClauseId.value)
    return
  }
  if (selectedClauseId.value !== first) {
    selectedClauseId.value = first
  }
  await scrollSelectedItemIntoView(first)
}

watch([() => props.specId, () => props.teamSpecId, scopeMode], () => {
  void refresh()
}, { immediate: true })

watch([focusedClauseQuery, viewMode, () => Boolean(data.value)], () => void syncFocusFromQuery(), { flush: 'post' })

watch(activeSelectedId, () => {
  if (detailPane.value) detailPane.value.scrollTop = 0
})

function selectClause(id: string) {
  selectedClauseId.value = id
  if (!isMultiClauseFilter.value && focusedClauseQuery.value !== id) {
    patchQuery({ clause: id })
  }
}

function handleListKeydown(event: KeyboardEvent) {
  if (event.target instanceof HTMLInputElement) return
  const ids = viewMode.value === 'fr'
    ? filteredFrs.value.map(fr => fr.id)
    : filteredAcs.value.map(ac => ac.id)
  if (ids.length === 0) return
  const currentIdx = Math.max(0, ids.indexOf(activeSelectedId.value))
  let nextIdx = -1
  if (event.key === 'ArrowDown') nextIdx = Math.min(ids.length - 1, currentIdx + 1)
  else if (event.key === 'ArrowUp') nextIdx = Math.max(0, currentIdx - 1)
  else if (event.key === 'Home') nextIdx = 0
  else if (event.key === 'End') nextIdx = ids.length - 1
  if (nextIdx < 0 || nextIdx === currentIdx) return
  event.preventDefault()
  const targetId = ids[nextIdx]!
  selectClause(targetId)
  void scrollSelectedItemIntoView(targetId, true)
}

function clearFilters() {
  showMoreFr.value = false
  searchText.value = ''
  selectedClauseId.value = ''
  patchQuery({ cQ: undefined, cBucket: undefined, cFilter: undefined, clause: undefined })
  search.value?.$el.focus({ preventScroll: true })
}

function selectBucketPill(bucket: AcStatusBucket | '') {
  selectedClauseId.value = ''
  patchQuery({
    cView: 'ac',
    cBucket: !bucket ? undefined : (bucketFilter.value === bucket ? undefined : bucket),
    cFilter: hasDriftFilter.value ? 'drift' : undefined,
    clause: undefined,
  })
}

function selectFrPill(kind: string) {
  selectedClauseId.value = ''
  const next = new Set(frFilters.value)
  if (kind === 'all') frStatuses.forEach(status => next.delete(status.id))
  else if (next.has(kind)) next.delete(kind)
  else next.add(kind)
  patchQuery({ cFilter: [...next].join(',') || undefined, clause: isMultiClauseFilter.value ? focusedClauseQuery.value : undefined, cBucket: undefined })
}

function toggleDrift() {
  quickFilter.value = hasDriftFilter.value ? 'all' : 'drift'
}

function jumpToClauseInOtherView(targetView: 'fr' | 'ac', id: string) {
  if (targetView === 'fr' && returnRule.value === id) {
    router.back()
    return
  }
  void router.push({
    query: {
      ...route.query,
      ...(targetView === 'fr' ? { cScope: undefined } : {}),
      cView: targetView === 'fr' ? undefined : 'ac',
      cQ: undefined,
      cBucket: undefined,
      cFilter: undefined,
      clause: id,
    },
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
        <!-- 异常、差异与解析提示横幅（仅在存在时出现，常态零高度） -->
        <div
          v-if="versionNotice || data.pureTeamNoDisk || data.sourceHealth !== 'available' || (data.materialOnlyDrift && !data.hasDrift && !data.pureTeamNoDisk) || (data.hasDrift && driftSummary) || data.unmappedPendingQuestions.length > 0 || (warnings.length > 0 && data.hasStandardIds) || dshSignoffNotice"
          class="clauses-alerts"
        >
          <Alert v-if="data.pureTeamNoDisk" role="status" class="!flex flex-wrap items-center justify-between gap-2 text-left clauses-banner tone-info">
            {{ data.sourceMessage }}
          </Alert>
          <Alert v-else-if="data.sourceHealth !== 'available'" role="alert" class="!flex flex-wrap items-center justify-between gap-2 text-left clauses-banner tone-warning">
            <span>
              <strong>来源异常：</strong>{{ data.sourceMessage }}
              <template v-if="data.summary.adoptedScopeAcTotal > 0">
                当前仅展示缓存采用版（{{ data.summary.adoptedScopeAcTotal }} 条 AC），磁盘正文不可读。
              </template>
            </span>
          </Alert>

          <Alert v-if="versionNotice" role="status" class="!flex clauses-banner tone-info">
            <div class="clauses-banner-body">
              <Info :size="15" class="clauses-banner-icon" aria-hidden="true" />
              <span>{{ versionNotice }}</span>
            </div>
            <div v-if="data.teamVersionChanged" class="clauses-banner-actions">
              <Button variant="outline" size="sm" @click="emit('openTarget','lifecycle')">查看团队轮次</Button>
              <Button v-if="!dshReadOnlyView" variant="ghost" size="sm" @click="openDelivery()">查看相关任务</Button>
            </div>
            <div v-else-if="data.diskDelta" class="clauses-banner-actions">
              <DeliveryDifference :delta="data.diskDelta" disk />
              <Button v-if="!dshReadOnlyView" variant="outline" size="sm" @click="emit('openTarget','content')">核对材料</Button>
            </div>
            <div v-else-if="single" class="clauses-banner-actions">
              <DeliveryDifference :goal="single.goal + ' · 修订 ' + single.revision" :delta="single.delta" />
              <Button v-if="!dshReadOnlyView" variant="outline" size="sm" @click="openDelivery(single)">
                {{ !['draft','review','returned','passed'].includes(single.status) ? '查看相关任务'
                  : single.delta.kind === 'materials' && single.status !== 'passed' ? '更新任务版本' : '创建关联任务' }}
              </Button>
            </div>
            <Dialog v-else>
              <DialogTrigger as-child><Button variant="outline" size="sm">查看相关任务</Button></DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>使用旧版本的工程任务</DialogTitle><DialogDescription>逐项核对任务来源与已采用版本。</DialogDescription></DialogHeader>
                <ul class="max-h-[60vh] overflow-auto">
                  <li v-for="task in outdated" :key="task.id" class="flex flex-wrap items-center gap-2 py-2">
                    <span class="flex-1 break-words">{{ task.goal }} · {{ task.delta.from.slice(0, 10) }}</span>
                    <DeliveryDifference :goal="task.goal" :delta="task.delta" />
                    <Button v-if="!dshReadOnlyView" size="sm" variant="outline" @click="openDelivery(task)">
                      {{ ['draft','review','returned','passed'].includes(task.status)
                        ? task.delta.kind === 'materials' && task.status !== 'passed' ? '更新任务版本' : '创建关联任务'
                        : '查看任务' }}
                    </Button>
                  </li>
                </ul>
              </DialogContent>
            </Dialog>
          </Alert>

          <Alert
            v-if="!versionNotice && data.materialOnlyDrift && !data.hasDrift && !data.pureTeamNoDisk"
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
                <Button v-if="!dshReadOnlyView && props.specId && !includeInactive" type="button" variant="ghost" size="sm" @click="emit('inspect', [])">
                  验收已采用版本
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

          <Collapsible v-if="warnings.length > 0 && data.hasStandardIds" class="warnings-collapse">
            <CollapsibleTrigger class="warnings-trigger">
              解析异常（{{ warnings.length }} 项）
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul class="warnings-list">
                <li v-for="(w, idx) in warnings" :key="idx">
                  <Button v-if="w.clauseId" variant="link" size="xs" @click="emit('locateSource', w.clauseId, '')">{{ w.clauseId }} · 定位原文</Button>
                  <Button v-else variant="link" size="xs" @click="emit('openRawSource')">查看原文</Button>
                  <span class="warning-msg">{{ w.message }}</span>
                  <span v-if="w.line" class="muted tabular-nums">第 {{ w.line }} 行</span>
                </li>
              </ul>
            </CollapsibleContent>
          </Collapsible>

          <Alert v-if="dshSignoffNotice" role="status" class="!flex flex-wrap items-center justify-between gap-2 text-left clauses-banner tone-info">
            <span>
              DSH 视图仅供查阅与定位；如需对 <strong>{{ dshSignoffNotice.acId }}</strong> 办理团队人工签收或退回，请前往 Electron 桌面端或浏览器工作台规格详情办理。
            </span>
            <Button type="button" variant="ghost" size="sm" @click="dshSignoffNotice = null">关闭</Button>
          </Alert>
        </div>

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

        <!-- 2 行精简控制区 + 主从双栏工作区 -->
        <template v-else>
          <section class="clauses-controls" aria-label="条款视角与统计筛选">
            <!-- 第 1 行：视角切换 + 搜索 + 右侧权威来源/范围/计数/刷新 -->
            <div class="controls-primary">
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
              <span v-else class="scope-only-label">
                AC 验收 <strong class="tabular-nums">{{ activeAcTotal }}</strong>
              </span>

              <div v-if="canInspect" class="inspection-actions">
                <label>
                  <input class="batch-checkbox" type="checkbox" :checked="checkedAll" :indeterminate="checkedSome" :disabled="noneVisible" @change="toggleChecks" />
                  {{ filteredAcs.length < activeAcs.length ? '全选筛选结果' : '全选' }}
                </label>
                <Button type="button" size="sm" :disabled="!inspectionTargets.length" @click="emit('inspect', inspectionTargets)">
                  发起 Bot 验收 · {{ inspectionTargets.length }} 项
                </Button>
                <span v-if="hiddenChecks" role="status" class="muted">含筛选外 {{ hiddenChecks }} 项</span>
                <Button v-if="inspectIds.length" type="button" size="sm" variant="ghost" @click="inspectIds = []">清空选择</Button>
              </div>
              <Button v-if="viewMode === 'ac' && returnRule" type="button" variant="outline" size="xs" @click="router.back()">
                ← 返回 {{ returnRule }}
              </Button>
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
                <Button
                  v-if="searchText"
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  class="clear-search"
                  aria-label="清空搜索"
                  @click="clearSearch"
                >
                  <X :size="14" aria-hidden="true" />
                </Button>
              </div>

              <div class="controls-meta">
                <Dialog v-if="parseNotes.length">
                  <DialogTrigger as-child><Button variant="ghost" size="xs">解析说明 {{ parseNotes.length }}</Button></DialogTrigger>
                  <DialogContent>
                    <DialogHeader><DialogTitle>解析说明</DialogTitle><DialogDescription>已兼容解析以下非表格验收条件。</DialogDescription></DialogHeader>
                    <ul class="grid gap-2 text-sm max-h-[55vh] overflow-auto">
                      <li v-for="(note, index) in parseNotes" :key="index">{{ note.line ? '第 ' + note.line + ' 行 · ' : '' }}{{ note.message }}</li>
                    </ul>
                  </DialogContent>
                </Dialog>
                <Badge variant="secondary" class="authority-badge">
                  权威来源 · {{ data.authorityLabel }}
                </Badge>
                <Badge v-if="data.teamFreshness === 'cached'" variant="outline" class="tone-warning">
                  离线缓存<template v-if="data.teamReadAt"> · {{ dateLabel(data.teamReadAt) }}</template>
                </Badge>
                <Badge v-else-if="data.teamFreshness === 'offlineUnverified'" variant="outline" class="tone-warning">
                  团队离线 · 待核对
                </Badge>
                <Badge v-if="data.offlineListSummary" variant="outline" class="tone-muted">
                  仅汇总 {{ data.offlineListSummary.passed }}/{{ data.offlineListSummary.total }}
                </Badge>
                <Badge v-if="data.originRestricted" variant="outline" class="tone-muted">
                  仅摘要
                </Badge>
                <div
                  v-if="data.hasDrift && data.summary.adoptedScopeAcTotal > 0 && !data.pureTeamNoDisk"
                  class="segmented scope-switch"
                  role="group"
                  aria-label="版本范围切换"
                >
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
                    本轮采用版（{{ data.summary.adoptedScopeAcTotal }}）
                  </Button>
                </div>
                <span class="clauses-result-count muted tabular-nums" role="status">
                  <span class="sr-only">显示 </span>{{ resultCount }} / {{ resultTotal }} 条
                </span>
                <Button
                  v-if="!hideRefreshButton"
                  type="button"
                  variant="outline"
                  size="sm"
                  class="refresh-clauses"
                  :disabled="loading"
                  title="刷新条款与状态"
                  @click="refresh"
                >
                  <RefreshCw :size="13" :class="{ 'motion-safe:animate-spin': loading }" aria-hidden="true" />
                  <span class="refresh-label">刷新</span>
                </Button>
              </div>
            </div>

            <div v-if="viewMode === 'fr'" class="controls-stats" role="group" aria-label="验收状态">
              <strong class="filter-label">验收状态</strong>
              <button type="button" class="stat-chip" :aria-pressed="!selectedFrStates.length" @click="selectFrPill('all')">
                全部 <strong class="tabular-nums">{{ frResults.total }}</strong>
              </button>
              <button
                v-for="chip in visibleFrChips"
                :key="chip.id"
                type="button"
                class="stat-chip"
                :class="`tone-${chip.count ? chip.tone : 'muted'}`"
                :aria-pressed="chip.selected"
                :disabled="!chip.selected && !chip.count"
                title="可多选，匹配任一状态。每项按规则去重，同一规则可命中多项。"
                @click="selectFrPill(chip.id)"
              >
                <span aria-hidden="true">{{ chip.symbol }}</span>
                <span>{{ chip.label }}</span>
                <strong class="tabular-nums">{{ chip.count }}</strong>
              </button>
              <button
                type="button"
                class="stat-more"
                :aria-expanded="showMoreFr"
                @click="showMoreFr = !showMoreFr"
              >
                <ChevronRight :size="12" class="stat-more-chevron" :class="{ open: showMoreFr }" aria-hidden="true" />
                {{ showMoreFr ? '收起状态' : '更多状态' }}
              </button>
            </div>
            <div class="controls-stats" role="group" :aria-label="viewMode === 'fr' ? '规则条件' : 'AC 验收状态筛选'">
              <template v-if="viewMode === 'fr'">
                <strong class="filter-label">规则条件</strong>
                <button
                  v-for="flag in frResults.flags"
                  :key="flag.id"
                  type="button"
                  class="stat-chip"
                  :class="`tone-${flag.count ? flag.tone : 'muted'}`"
                  :aria-pressed="flag.selected"
                  :disabled="!flag.selected && !flag.count"
                  @click="selectFrPill(flag.id)"
                >
                  {{ flag.label }} <strong class="tabular-nums">{{ flag.count }}</strong>
                </button>
              </template>
              <template v-else-if="activeBucketCounts">
                <button
                  type="button"
                  class="stat-chip"
                  :aria-pressed="!bucketFilter && quickFilter === 'all' && !isMultiClauseFilter"
                  @click="selectBucketPill('')"
                >
                  <span>全部状态</span>
                  <strong class="tabular-nums">{{ activeAcTotal }}</strong>
                </button>
                <button
                  type="button"
                  class="stat-chip tone-warning"
                  :aria-pressed="quickFilter === 'missing'"
                  @click="patchQuery({ cFilter: quickFilter === 'missing' ? undefined : 'missing', cBucket: undefined, clause: undefined })"
                >
                  <span>只看未通过</span>
                  <strong class="tabular-nums">{{ activeAcs.filter(requiresCheck).length }}</strong>
                </button>
                <button
                  v-for="bucket in shownAcBuckets"
                  :key="bucket"
                  type="button"
                  class="stat-chip"
                  :class="activeBucketCounts[bucket] ? `tone-${AC_BUCKET_META[bucket].tone}` : 'tone-muted'"
                  :aria-pressed="bucketFilter === bucket"
                  :title="`${AC_BUCKET_META[bucket].label}：${activeBucketCounts[bucket]} 条`"
                  @click="selectBucketPill(bucket)"
                >
                  <span aria-hidden="true">{{ AC_BUCKET_META[bucket].symbol }}</span>
                  <span>{{ AC_BUCKET_META[bucket].shortLabel }}</span>
                  <strong class="tabular-nums">{{ activeBucketCounts[bucket] }}</strong>
                </button>
                <button
                  v-if="hasZeroAcBuckets || showAllAcBuckets"
                  type="button"
                  class="stat-more"
                  :aria-expanded="showAllAcBuckets"
                  @click="showAllAcBuckets = !showAllAcBuckets"
                >
                  <ChevronRight :size="12" class="stat-more-chevron" :class="{ open: showAllAcBuckets }" aria-hidden="true" />
                  {{ showAllAcBuckets ? '收起零值' : '展开全部 9 桶' }}
                </button>
              </template>

              <button
                v-if="viewMode === 'ac' && data.hasDrift"
                type="button"
                class="stat-chip tone-warning"
                :aria-pressed="hasDriftFilter"
                @click="toggleDrift"
              >
                仅看版本差异
              </button>

              <Button
                v-if="hasActiveFilters"
                type="button"
                size="xs"
                variant="ghost"
                class="reset-filters-btn"
                @click="clearFilters"
              >
                重置筛选
              </Button>

              <span v-if="!dshReadOnlyView && data.teamReadAt && data.teamFreshness === 'online'" class="muted controls-read-time">
                核对 {{ dateLabel(data.teamReadAt) }}
              </span>
            </div>

            <div v-if="isMultiClauseFilter" class="focused-chips" role="status">
              <span>已定位筛选条款：</span>
              <Badge v-for="cid in focusedClauseIds" :key="cid" variant="secondary">{{ cid }}</Badge>
              <Button type="button" variant="ghost" size="xs" @click="patchQuery({ clause: undefined })">显示全部</Button>
            </div>
          </section>

          <!-- 主从双栏条款工作区 -->
          <div
            v-if="resultCount > 0"
            class="clauses-workspace"
            role="region"
            :aria-label="viewMode === 'fr' ? 'FR 功能需求主从视图' : 'AC 验收条件主从视图'"
          >
            <!-- 左栏：极简 2 行舒展列表 -->
            <div
              ref="list-pane"
              v-scroll-edges
              class="clauses-list-pane"
              role="listbox"
              :aria-label="viewMode === 'fr' ? 'FR 条款列表' : 'AC 条款列表'"
              :aria-activedescendant="activeSelectedId ? `clause-item-${activeSelectedId}` : undefined"
              @keydown="handleListKeydown"
            >
              <template v-if="viewMode === 'fr'">
                <div
                  v-for="fr in filteredFrs"
                  :key="fr.id"
                  class="clause-list-entry"
                >
                  <button
                    :id="`clause-item-${fr.id}`"
                    type="button"
                    role="option"
                    :aria-selected="activeFr?.id === fr.id"
                    class="clause-list-item"
                    :class="{ 'is-selected': activeFr?.id === fr.id }"
                    @click="selectClause(fr.id)"
                  >
                    <div class="item-line-1">
                      <span class="item-id tabular-nums">{{ fr.id }}</span>
                      <span class="item-title"><MarkdownReading mode="summary" :source="fr.title === fr.id ? fr.summary : fr.title" /></span>
                    </div>
                    <div class="item-line-2">
                      <div v-if="!noSource || fr.summaryState !== 'noEvidenceSource'" class="item-status-group">
                        <Badge variant="outline" class="item-status-badge" :class="`tone-${FR_SUMMARY_META[fr.summaryState].tone}`">
                          <span aria-hidden="true">{{ FR_SUMMARY_META[fr.summaryState].symbol }}</span>
                          {{ FR_SUMMARY_META[fr.summaryState].label }}
                          {{ acceptanceByFr.get(fr.id)?.mainCount }}
                        </Badge>
                        <Badge
                          v-for="issue in acceptanceByFr.get(fr.id)?.extra"
                          :key="issue.id"
                          variant="outline"
                          class="item-status-badge"
                          :class="`tone-${issue.tone}`"
                        >
                          {{ issue.shortLabel }} {{ issue.count }}
                        </Badge>
                      </div>
                      <div class="item-counts">
                        <span v-if="frRatioText(fr)" class="count-tag tabular-nums" :title="`关联 AC 共 ${fr.acRefs.length} 条`">
                          必验通过 {{ frRatioText(fr) }}
                        </span>
                        <span v-else-if="fr.acRefs.length > 0" class="count-tag tabular-nums">
                          AC {{ fr.acRefs.length }}
                        </span>

                        <span
                          v-if="fr.pendingOqs.length > 0"
                          class="count-tag count-tag-oq tabular-nums"
                          :title="`${fr.pendingOqs.length} 项待处理 OQ`"
                        >
                          OQ {{ fr.pendingOqs.length }}
                        </span>
                      </div>
                    </div>
                  </button>
                  <!-- 窄屏退化：选中项下方行内展示完整详情 -->
                  <div v-if="activeFr?.id === fr.id" class="inline-detail-slot">
                    <SpecClauseDetail
                      mode="fr"
                      inline
                      :fr="fr"
                      :hits="hits"
                      :no-source="noSource"
                      :show-all="all"
                      :expanded="expanded"
                      @expand="expanded = $event"
                      @toggle-all="toggleAll"
                      :ac-map-by-id="acMapById"
                      :fr-map-by-id="frMapById"
                      :pure-team-no-disk="data.pureTeamNoDisk"
                      @locate-source="(id, heading) => emit('locateSource', id, heading)"
                      @jump-clause="jumpToClauseInOtherView"
                      @open-question="emit('openQuestion', $event)"
                      @open-evidence="handleOpenEvidence"
                    />
                  </div>
                </div>
              </template>

              <template v-else>
                <div
                  v-for="ac in filteredAcs"
                  :key="ac.id"
                  class="clause-list-entry"
                  :class="{ 'inspectable-row': canInspect }"
                >
                  <label v-if="canInspect" class="inspection-check" :title="inspectable(ac) ? '选择验收 ' + ac.id : '当前条款已排除或与采用版本不一致'">
                    <input v-model="inspectIds" class="batch-checkbox" type="checkbox" :value="ac.id"
                      :disabled="!inspectable(ac)" :aria-label="'选择验收 ' + ac.id" />
                  </label>
                  <button
                    :id="`clause-item-${ac.id}`"
                    type="button"
                    role="option"
                    :aria-selected="activeAc?.id === ac.id"
                    class="clause-list-item"
                    :class="{ 'is-selected': activeAc?.id === ac.id }"
                    @click="selectClause(ac.id)"
                  >
                    <div class="item-line-1">
                      <span class="item-id tabular-nums">{{ ac.id }}</span>
                      <span class="item-title"><MarkdownReading mode="summary" :source="ac.title === ac.id ? ac.summary : ac.title" /></span>
                      <span v-if="!ac.required && !ac.excluded" class="muted item-optional">可选</span>
                    </div>
                    <div class="item-line-2">
                      <div class="item-status-group">
                        <Badge v-if="!noSource || ac.bucket !== 'noEvidenceSource'" variant="outline" class="item-status-badge" :class="`tone-${AC_BUCKET_META[ac.bucket].tone}`">
                          <span aria-hidden="true">{{ AC_BUCKET_META[ac.bucket].symbol }}</span>
                          {{ AC_BUCKET_META[ac.bucket].shortLabel }}
                        </Badge>
                        <Badge v-if="ac.driftState !== 'none'" variant="outline" class="item-status-badge tone-warning">
                          {{ DRIFT_LABELS[ac.driftState] }}
                        </Badge>
                      </div>
                      <div class="item-counts">
                        <span v-if="!data.pureTeamNoDisk && ac.frRefs.length > 0" class="count-tag tabular-nums">
                          FR {{ ac.frRefs.length }}
                        </span>
                        <span
                          v-if="ac.pendingOqs.length > 0"
                          class="count-tag count-tag-oq tabular-nums"
                          :title="`${ac.pendingOqs.length} 项待处理 OQ`"
                        >
                          OQ {{ ac.pendingOqs.length }}
                        </span>
                      </div>
                    </div>
                  </button>
                  <!-- 窄屏退化：选中项下方行内展示完整详情 -->
                  <div v-if="activeAc?.id === ac.id" class="inline-detail-slot">
                    <SpecClauseDetail
                      mode="ac"
                      inline
                      :ac="ac"
                      :no-source="noSource"
                      :ac-map-by-id="acMapById"
                      :fr-map-by-id="frMapById"
                      :pure-team-no-disk="data.pureTeamNoDisk"
                      @locate-source="(id, heading) => emit('locateSource', id, heading)"
                      @jump-clause="jumpToClauseInOtherView"
                      @open-question="emit('openQuestion', $event)"
                      @open-evidence="handleOpenEvidence"
                    />
                  </div>
                </div>
              </template>
            </div>

            <!-- 右栏：常驻完整详情面板（宽屏展示） -->
            <div ref="detail-pane" v-scroll-edges class="clauses-detail-pane" tabindex="0" aria-label="条款详情区">
              <SpecClauseDetail
                :mode="viewMode"
                :fr="activeFr"
                :hits="hits"
                :no-source="noSource"
                :show-all="all"
                :expanded="expanded"
                @expand="expanded = $event"
                @toggle-all="toggleAll"
                :ac="activeAc"
                :ac-map-by-id="acMapById"
                :fr-map-by-id="frMapById"
                :pure-team-no-disk="data.pureTeamNoDisk"
                @locate-source="(id, heading) => emit('locateSource', id, heading)"
                @jump-clause="jumpToClauseInOtherView"
                @open-question="emit('openQuestion', $event)"
                @open-evidence="handleOpenEvidence"
              />
            </div>
          </div>

          <!-- 筛选结果空态 -->
          <div v-else class="clauses-empty-box">
            <Empty class="clauses-empty-inline">
              <EmptyDescription>
                当前筛选条件下没有匹配的 {{ viewMode === 'fr' ? 'FR' : 'AC' }} 条款。
              </EmptyDescription>
              <EmptyContent v-if="hasActiveFilters">
                <Button type="button" variant="outline" size="sm" @click="clearFilters">重置筛选</Button>
              </EmptyContent>
            </Empty>
          </div>
        </template>

        <!-- 独立只读差异区：仅采用版存在（正文已移除）AC，不混入正文 AC 总数 -->
        <template v-if="data.hasStandardIds || data.sourceHealth !== 'available'">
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
            <div v-scroll-edges class="removed-table-wrap table-scroll" tabindex="0" role="region" aria-label="采用版差异滚动区">
              <Table class="removed-table">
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
                    <TableCell><MarkdownReading mode="summary" :source="rem.summary" /></TableCell>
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
  gap: 10px;
}
.clauses-panel > :deep(.loading-region > .loading-region-content) {
  gap: 10px;
}
.clauses-alerts {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.clauses-banner {
  display: flex;
  flex-direction: row;
  min-height: 44px;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 12px;
  font-size: 12.5px;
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
  max-width: 100%;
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
.warnings-collapse {
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--yss-colors-border);
  background: var(--brand-color-bg-container);
}
.warnings-trigger {
  font-size: 12px;
  font-weight: 600;
  color: #8f5600;
  cursor: pointer;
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

/* 2 行精简控制区 */
.clauses-controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.controls-primary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
}
.clause-views,
.scope-switch {
  flex: none;
}
.scope-only-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--brand-color-text-heading);
}
.clauses-search {
  position: relative;
  flex: 1 1 14rem;
  min-inline-size: 12rem;
  max-inline-size: 24rem;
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
  padding-inline: 30px 34px;
  block-size: 32px;
  min-block-size: 32px;
  font-size: 12.5px;
}
.clear-search {
  position: absolute;
  inset-block-start: 50%;
  inset-inline-end: 2px;
  transform: translateY(-50%);
  height: 26px;
  min-height: 26px;
}
.controls-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  margin-inline-start: auto;
}
.authority-badge {
  font-size: 11.5px;
  font-weight: 500;
}
.clauses-result-count {
  font-size: 12px;
  white-space: nowrap;
}
.refresh-clauses {
  gap: 4px;
  min-block-size: 28px;
  block-size: 28px;
  padding: 0 9px;
  font-size: 12px;
}
.filter-label { font-size: 12px; color: var(--brand-color-text-secondary); }
.stat-chip:disabled { cursor: default; opacity: .6; }
.controls-stats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.stat-chip,
.stat-more {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-block-size: 26px;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid var(--yss-colors-border);
  background: var(--brand-color-bg-container);
  color: var(--brand-color-text);
  font-size: 12px;
  line-height: 1.3;
  cursor: pointer;
}
.stat-more {
  border-color: transparent;
  background: transparent;
  color: var(--brand-color-text-secondary);
  padding-inline: 6px;
}
.stat-more-chevron {
  flex: none;
}
.stat-more-chevron.open {
  transform: rotate(90deg);
}
.stat-chip:hover,
.stat-more:hover {
  border-color: var(--yss-color-primary-control);
}
.stat-chip[aria-pressed='true'] {
  border-color: var(--yss-color-primary-control);
  background: var(--yss-colors-primary-bg);
  color: var(--yss-color-primary-control);
}
.stat-chip:focus-visible,
.stat-more:focus-visible,
.clause-list-item:focus-visible,
.clauses-detail-pane:focus-visible {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: -2px;
}
.reset-filters-btn {
  height: 26px;
  min-height: 26px;
  padding: 0 8px;
  font-size: 12px;
}
.controls-read-time {
  margin-inline-start: auto;
  font-size: 11.5px;
  white-space: nowrap;
}
.focused-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--yss-colors-border);
  background: var(--brand-color-bg-container);
  font-size: 12px;
}

/* 主从双栏工作区 */
.clauses-workspace {
  display: grid;
  grid-template-columns: minmax(290px, 41%) minmax(0, 1fr);
  block-size: clamp(26rem, calc(100dvh - 18.5rem), 58rem);
  min-inline-size: 0;
  border: 1px solid var(--yss-colors-border);
  border-radius: 12px;
  background: var(--brand-color-bg-container);
  overflow: hidden;
}
.clauses-list-pane {
  min-inline-size: 0;
  min-block-size: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  border-inline-end: 1px solid var(--yss-colors-border);
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: color-mix(in srgb, var(--brand-color-bg-layout) 45%, var(--brand-color-bg-container));
}
.clause-list-entry {
  min-inline-size: 0;
}
.clause-list-item {
  --press-fill: var(--workbench-choice-pressed);
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  inline-size: 100%;
  padding: 10px 12px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: inherit;
  text-align: start;
  cursor: pointer;
  transition: var(--workbench-choice-transition);
}
@media (hover: hover) {
  .clause-list-item:hover { background-color: var(--workbench-choice-hover); }
}
.clause-list-item.is-selected {
  background-color: var(--workbench-choice-selected);
  border-color: var(--workbench-choice-edge);
}
@media (prefers-contrast: more) {
  .clause-list-item.is-selected { outline: 1px solid currentColor; outline-offset: -2px; }
}
.item-line-1 {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-inline-size: 0;
}
.item-id {
  transition: color var(--workbench-motion-fast) ease-out;
  flex: none;
  font-size: 11.5px;
  font-weight: 650;
  color: var(--brand-color-text-secondary);
  white-space: nowrap;
}
.clause-list-item.is-selected .item-id {
  color: var(--workbench-action-hover);
}
.item-title {
  min-inline-size: 0;
  flex: 1 1 auto;
  font-size: 13.5px;
  font-weight: 560;
  line-height: 1.45;
  color: var(--brand-color-text-heading);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.item-optional {
  flex: none;
  font-size: 11px;
  white-space: nowrap;
}
.item-line-2 {
  flex-wrap: wrap;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-inline-size: 0;
}
.item-status-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-inline-size: 0;
}
.item-status-badge {
  font-size: 11px;
  line-height: 1.25;
  padding: 1px 7px;
  white-space: nowrap;
}
.item-counts {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
}
.count-tag {
  transition: var(--workbench-choice-transition);
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid var(--yss-colors-border);
  background: var(--brand-color-bg-layout);
  font-size: 11px;
  font-weight: 500;
  color: var(--brand-color-text-secondary);
  white-space: nowrap;
}
.clause-list-item.is-selected .count-tag:not(.count-tag-oq) {
  color: var(--workbench-action-hover);
  border-color: var(--workbench-choice-edge);
  background-color: var(--workbench-surface);
}
.count-tag-oq {
  border-color: color-mix(in srgb, #c27803 45%, var(--yss-colors-border));
  background: color-mix(in srgb, #c27803 8%, transparent);
  color: #8f5600;
  font-weight: 600;
}
.clauses-detail-pane {
  min-inline-size: 0;
  min-block-size: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  background: var(--brand-color-bg-container);
}
.inline-detail-slot {
  display: none;
}
.clauses-empty-box {
  border: 1px solid var(--yss-colors-border);
  border-radius: 12px;
  background: var(--brand-color-bg-container);
}
.clauses-empty,
.clauses-empty-inline {
  padding: 36px 20px;
}

/* 仅采用版存在差异区 */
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
.removed-table-wrap {
  max-block-size: 20rem;
}
.removed-table {
  min-inline-size: 34rem;
  font-size: 12.5px;
}
.col-id {
  inline-size: 6.75rem;
}
.col-state {
  inline-size: 9.5rem;
}
.col-actions {
  inline-size: 8.5rem;
}

/* 语义色 */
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

/* 窄屏与 DSH 侧栏容器退化为单栏行内展开 */
@container (max-width: 53.99rem) {
  .clauses-workspace {
    display: block;
    block-size: auto;
  }
  .clauses-list-pane {
    border-inline-end: 0;
    overflow: visible;
    padding: 6px;
    gap: 6px;
  }
  .clause-list-entry {
    border: 1px solid var(--yss-colors-border);
    border-radius: 9px;
    background: var(--brand-color-bg-container);
    overflow: hidden;
  }
  .clause-list-entry:has(> .clause-list-item.is-selected) {
    border-color: var(--workbench-choice-edge);
  }
  .clause-list-item {
    border: 0;
    border-radius: 0;
  }
  .clauses-detail-pane {
    display: none;
  }
  .inline-detail-slot {
    display: block;
  }
  .controls-meta {
    margin-inline-start: 0;
  }
}

@container (max-width: 36rem) {
  .clauses-search {
    flex: 1 1 100%;
    max-inline-size: none;
  }
  .clauses-search-input {
    block-size: 40px;
    min-block-size: 40px;
    font-size: 16px;
  }
  .stat-chip,
  .stat-more {
    min-block-size: 32px;
  }
  .refresh-label {
    display: none;
  }
  .refresh-clauses {
    min-block-size: 34px;
    block-size: 34px;
    inline-size: 34px;
    padding: 0;
  }
}

@media (prefers-reduced-motion: no-preference) {
  .stat-more-chevron {
    transition: transform var(--workbench-motion-fast) var(--workbench-motion-ease);
  }
}
.inspection-actions, .inspection-actions label {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  font-size: 12px;
}
.inspection-actions label { gap: 6px; min-height: 28px; white-space: nowrap; }
.inspectable-row { display: grid; grid-template-columns: 32px minmax(0, 1fr); }
.inspectable-row .inline-detail-slot { grid-column: 1 / -1; }
.inspection-check { display: flex; justify-content: center; align-items: start; padding-top: 13px; }
.inspection-actions label:has(:enabled), .inspection-check:has(:enabled), .clauses-panel input[type=checkbox]:enabled { cursor: pointer; }
@container (max-width: 36rem) {
  .inspection-actions { width: 100%; }
  .inspection-actions :is(button, label) { min-height: 44px; }
  .clauses-panel input.batch-checkbox { height: 18px; width: 18px; }
  .inspectable-row { grid-template-columns: 38px minmax(0, 1fr); }
  .inspectable-row .clause-list-item { padding-inline-start: 4px; }
}
</style>
