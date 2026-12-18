<script setup lang="ts">
import SpecSyncStatus from '@/components/SpecSyncStatus.vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Alert } from '@/components/ui/alert'
import { Checkbox } from '@/components/ui/checkbox'
import { computed, defineAsyncComponent, nextTick, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Copy, FilePenLine, Layers } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Input } from '@/components/ui/input'
import ModalDialog from '@/components/ModalDialog.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingRegion from '@/components/LoadingRegion.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import ProgressSummary from '@/components/ProgressSummary.vue'
import SpecAdoption from '@/components/SpecAdoption.vue'
import { useSpecDiscussion } from '@/hooks/useSpecDiscussion'
import { nextTeamAction, teamStatus, type TeamRoundSummary } from '@/services/workbench-team'
import RoundSummaryStrip from './components/RoundSummaryStrip.vue'
import './components/detail-tabs.css'
import LifecycleOverview from './components/LifecycleOverview.vue'
import LifecycleSync from './components/LifecycleSync.vue'
import TeamLifecyclePanel from './components/TeamLifecyclePanel.vue'
import LifecycleIssue from './components/LifecycleIssue.vue'
import type { RoundOutcome, RemoteRound, RoundScope } from '@/services/workbench-issue-lifecycle'
import DraftNotice from '@/components/DraftNotice.vue'
import ConflictResolver from '@/components/ConflictResolver.vue'
import ExternalLinks from '@/components/ExternalLinks.vue'
import { homeName, useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import { provideSpecDetailWorkbench } from '@/hooks/useSpecDetailWorkbench'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import {
  stages,
  healthLabels,
  dateLabel,
  errorMessage,
  type Stage
} from '@/services/workbench'
import { useSpecEditor } from './hooks/useSpecEditor'
import { SourcePreview } from '@/features/document-viewer'
import ResourceEditor from './components/ResourceEditor.vue'
import ResourceList from './components/ResourceList.vue'
import LifecyclePanel from './components/LifecyclePanel.vue'
import ContentPanel from './components/ContentPanel.vue'
import SpecClausesPanel from './components/SpecClausesPanel.vue'
import DshSpecActions from './components/DshSpecActions.vue'
import type { ClauseTargetLink, SpecClausesResponse } from '@/services/workbench-clauses'
import { DeliveryPanel } from '@/features/bot-delivery'
import { ResourceViewer } from '@/features/document-viewer'
import PagedHistory from './components/PagedHistory.vue'
import { canPrepareContentConfirmation, contentReminders, lifecycleLabel, matchesContentReminder, materialNeedsReview } from '@/services/workbench-content'
import { isWebLink } from '@/domains/markdown'
import { readAdoptedSpec } from '@/services/workbench-issue-lifecycle'
import { dshWorkbenchView, type SourceDocument } from '@/services/workbench'
import { useProgressPilotCapability } from './progress-pilot/useProgressPilot'
const ProgressPilotPanel = defineAsyncComponent(() => import('./progress-pilot/ProgressPilotPanel.vue'))
const progressPilot = useProgressPilotCapability()
const route = useRoute()
const router = useRouter()
const workbench = provideSpecDetailWorkbench(() =>
  typeof route.params.specId === 'string' ? route.params.specId : undefined
)
const { snapshot, sourceState, loading: snapshotLoading, error: snapshotError, refresh } = workbench
const detailHeading = useTemplateRef<InstanceType<typeof WorkbenchBreadcrumb>>('detail-heading')
const detailRetry = useTemplateRef<InstanceType<typeof Button>>('detail-retry')
const contentPanel = useTemplateRef<InstanceType<typeof ContentPanel>>('content-panel')
const clausesPanel = useTemplateRef<InstanceType<typeof SpecClausesPanel>>('clauses-panel')
const dshActions = useTemplateRef<InstanceType<typeof DshSpecActions>>('dsh-actions')
const clausesData = shallowRef<SpecClausesResponse | null>(null)
const knownFrIds = computed(() => clausesData.value?.frs.map(f => f.id) ?? [])
const knownAcIds = computed(() => clausesData.value?.acs.map(a => a.id) ?? [])

async function retryDetail(event: MouseEvent) {
  const specId = route.params.specId
  const returnFocus = document.activeElement === event.currentTarget
  const recovered = await refresh()
  if (!returnFocus || route.params.specId !== specId) return
  await nextTick()
  if (document.activeElement !== document.body) return
  if (recovered) detailHeading.value?.focus({ preventScroll: true })
  else detailRetry.value?.$el.focus({ preventScroll: true })
}

const stageDirty = shallowRef(false)
const questionDirty = shallowRef(false)
const lifecycleDirty = shallowRef(false)
const teamSummary = shallowRef<TeamRoundSummary>()
const waitingForSharedGoal = shallowRef(false)
const tabs = computed(() => [
  { id: 'overview', label: '规格' },
  { id: 'clauses', label: '规则与验收' },
  { id: 'content', label: '待确认事项' },
  { id: 'lifecycle', label: '生命周期' },
  { id: 'analysis', label: '下一步与依据' },
  { id: 'resources', label: '关联资源' },
  { id: 'development', label: '研发关联' },
  { id: 'delivery', label: 'Bot 工程任务' },
  { id: 'history', label: '变更历史' },
  { id: 'settings', label: '设置' }
])
function setQuery(patch: Record<string, string | undefined>) {
  void router.replace({ query: { ...route.query, ...patch } })
}
function pushQuery(patch: Record<string, string | undefined>) {
  void router.push({ query: { ...route.query, ...patch } })
}
const tab = computed({
  get: () =>
    tabs.value.some((item) => item.id === route.query.tab) ? String(route.query.tab)
      : route.query.round && route.query.item ? 'lifecycle' : 'overview',
  set: (value) => setQuery({ tab: value === 'overview' ? undefined : value, draft: undefined, focus: undefined,
    ...(value === 'overview' ? { round: undefined, item: undefined, team: undefined } : {}) })
})
const detailTabs = useTemplateRef<InstanceType<typeof TabsList>>('detail-tabs')
watch([tab, detailTabs], ([, list]) => {
  if (!list) return
  const selected = list.$el.querySelector('[aria-selected=true]')
  selected?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
}, { flush: 'post' })
const resourceEdit = shallowRef(false)
const lifecycleToolsOpen = shallowRef(false)
const localArchiveOpen = shallowRef(false)
const personalLifecycleOpen = shallowRef(false)
const legacyLifecycleOpen = shallowRef(false)
const showEditor = computed(() =>
  tab.value === 'settings' ||
  (tab.value === 'resources' && resourceEdit.value)
)
const {
  spec,
  draft,
  dirty,
  error,
  notice,
  initializing,
  saving,
  save: saveSpec,
  reload,
  refreshIdle,
  confirmOpen,
  decide,
  allowLeave,
  drafts,
  recoverableDrafts,
  recoveryConflict,
  restoreDraft,
  cancelRecovery,
  clearConflict,
  conflict,
  resolveConflict
} = useSpecEditor(
  workbench,
  showEditor,
  computed(() => stageDirty.value || questionDirty.value || lifecycleDirty.value)
)
const { available: discussionAvailable, hasDraft } = useSpecDiscussion(() =>
  spec.value?.record.active ? spec.value.record.id : undefined
)
const discussionOpen = computed(() => route.query.draft === '1' && tab.value === 'overview')
function toggleDiscussion() {
  pushQuery({ tab: undefined, draft: discussionOpen.value ? undefined : '1', round: undefined, item: undefined,
    team: undefined, focus: undefined, adopted: undefined, locate: undefined, locateSection: undefined })
}
const { homes, selectedHomeId, selectHome } = useWorkbenchHomes()
const specHome = computed(() => {
  const projectId = spec.value?.record.projectId
  const matching = homes.value?.filter(home => home.projectIds?.includes(projectId ?? '') ||
    home.bindings?.some(binding => binding.projectId === projectId)) ?? []
  return matching.find(home => home.id === selectedHomeId.value) ?? (matching.length === 1 ? matching[0] : undefined)
})
const resourceTarget = computed({
  get: () =>
    typeof route.query.doc === 'string'
      ? {
          path: route.query.doc,
          fragment: typeof route.query.fragment === 'string' ? route.query.fragment : ''
        }
      : null,
  set: (value) => setQuery({ doc: value?.path, fragment: value?.fragment || undefined })
})
const selectedStage = computed(() =>
  typeof route.query.stage === 'string' && Object.hasOwn(stages, route.query.stage)
    ? (route.query.stage as Stage)
    : (Object.keys(stages) as Stage[]).find(key => stages[key] === route.query.stage)
)
const stageFocus = shallowRef<{ stage: Stage }>()
const sourceSection = computed(() =>
  typeof route.query.section === 'string' ? route.query.section : ''
)
const sourceClause = computed(() =>
  typeof route.query.locate === 'string' ? route.query.locate : ''
)
const sourceClauseSection = computed(() =>
  typeof route.query.locateSection === 'string' ? route.query.locateSection : ''
)
function locateClauseInSource(clauseId: string, sectionHeading: string) {
  pushQuery({
    tab: undefined, draft: undefined, team: undefined, round: undefined, item: undefined,
    locate: clauseId,
    locateSection: sectionHeading || undefined,
  })
}
const inspectionItems = shallowRef<string[]>()
function inspectClauses(items: string[]) {
  inspectionItems.value = items
  pushQuery({ tab: 'delivery', delivery: undefined, frozen: undefined, request: undefined, deliveryRound: undefined })
}
watch([tab, () => spec.value?.record.id], ([next, id], [, previous]) => {
  if (next !== 'delivery' || id !== previous) inspectionItems.value = undefined
})
function openClauseTarget(target: 'lifecycle' | 'delivery' | 'content' | 'overview') {
  if (target === 'overview') {
    pushQuery({ tab: undefined })
  } else if (target === 'content') {
    pushQuery({ tab: 'content', focus: 'materials' })
  } else {
    pushQuery({ tab: target })
  }
}
function openClauseEvidence(link: ClauseTargetLink) {
  if (link.kind === 'team') {
    pushQuery({
      tab: 'lifecycle',
      round: link.roundId || undefined, team: '1', stage: undefined,
      item: link.itemId || undefined,
    })
  } else if (link.kind === 'archive') {
    pushQuery({
      tab: 'lifecycle',
      stage: link.stage || 'verification',
    })
  } else if (link.kind === 'bot') {
    pushQuery({
      tab: 'delivery',
      delivery: link.deliveryId || undefined,
    })
  }
}
function locateClauseFromQuestion(clauseIds: string[]) {
  if (!clauseIds.length) return
  const first = clauseIds[0]!
  const isAc = first.startsWith('AC') || first.startsWith('AV-AC')
  pushQuery({
    tab: 'clauses',
    cView: isAc ? 'ac' : undefined,
    cScope: undefined,
    cQ: undefined,
    cBucket: undefined,
    cFilter: undefined,
    locate: undefined,
    locateSection: undefined,
    clause: clauseIds.join(','),
  })
}
const progress = computed(
  () => snapshot.value?.progress?.[spec.value?.record.id ?? ''] ?? spec.value?.progress
)
const localLifecycleProgress = computed(() =>
  progress.value?.sourceKind === 'team' ? undefined : progress.value
)
const teamRound = computed(() => (route.query.team === '1' || route.query.item || progress.value?.sourceKind === 'team') &&
  !route.query.issueSource && !route.query.issueNumber && typeof route.query.round === 'string' ? route.query.round : undefined)
const remoteRound = computed(() => !teamRound.value && typeof route.query.round === 'string' ? route.query.round : undefined)
const issueSource = computed(() => typeof route.query.issueSource === 'string' ? route.query.issueSource : undefined)
const issueNumber = computed(() => {
  const value = Number(route.query.issueNumber)
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
})
const adopted = computed(() => typeof route.query.adopted === 'string' ? route.query.adopted : undefined)
const adoptedDocument = shallowRef<SourceDocument>()
const adoptedProblem = shallowRef('')
const adoptedLoading = shallowRef(false)
const historicalRound = computed(() => !!remoteRound.value && progress.value?.remoteIssue?.round !== remoteRound.value)
const sharedRound = shallowRef<{ summary: RemoteRound; scope: RoundScope | null; outcome: RoundOutcome | null } | null>(null)
const issueManaged = computed(() => !!(sharedRound.value?.summary ?? progress.value?.remoteIssue))
watch(() => spec.value?.record.id, () => { sharedRound.value = null })
const remoteOnly = computed(() => !teamRound.value && !!sharedRound.value && sharedRound.value.summary.round !== progress.value?.remoteIssue?.round)
const remoteCanWrite = shallowRef(false)
const remoteOutcome = shallowRef<RoundOutcome | null>(null)

watch([() => spec.value?.record.id, adopted, remoteRound], async ([specId, digest, round], _, onCleanup) => {
  adoptedDocument.value = undefined
  adoptedProblem.value = ''
  adoptedLoading.value = !!specId && !!digest
  if (!specId || !digest) return
  const request = new AbortController()
  onCleanup(() => request.abort())
  try {
    const document = await readAdoptedSpec(specId, digest, round, request.signal)
    if (!request.signal.aborted) adoptedDocument.value = document
  } catch (cause) {
    if (!request.signal.aborted) adoptedProblem.value = errorMessage(cause)
  } finally {
    if (!request.signal.aborted) adoptedLoading.value = false
  }
}, { immediate: true })

watch(issueManaged, (active) => {
  if (active) waitingForSharedGoal.value = false
}, { immediate: true })
const sourceReadable = computed(() => spec.value?.sourceHealth === 'available')
const sourceUsable = computed(() => sourceReadable.value && !spec.value?.content.metadataError && !!(spec.value?.content.adoptedScope?.digest || spec.value?.content.artifactDigest))
const sourceRefreshKey = shallowRef(0)
watch(() => sourceState.value?.specVersions?.[String(route.params.specId)], () => { sourceRefreshKey.value++ })
async function refreshSource() {
  if (await refresh()) sourceRefreshKey.value += 1
}
const focusedResource = computed(() =>
  tab.value === 'resources' && typeof route.query.resource === 'string' ? route.query.resource : undefined
)
const sourceDiagnostic = useTemplateRef<HTMLElement>('source-diagnostic')
watch(
  [() => route.query.focus, tab, sourceDiagnostic],
  ([focus, panel, heading], _previous, onCleanup) => {
    if (focus !== 'source' || panel !== 'overview' || !heading) return
    const frame = requestAnimationFrame(() => {
      heading.focus({ preventScroll: true })
      heading.scrollIntoView({ block: 'start', behavior: 'instant' })
    })
    onCleanup(() => cancelAnimationFrame(frame))
  },
  { flush: 'post' }
)
const reminders = computed(() => contentReminders(spec.value?.content))
const activeReminders = computed(() => reminders.value.filter((item) => item.count > 0 && !['writeback', 'research'].includes(item.id)))
const contentReminderTotal = computed(() =>
  activeReminders.value.filter((item) => item.id !== 'ready').reduce((sum, item) => sum + item.count, 0)
)
const contentReminderReady = computed(() =>
  activeReminders.value.find((item) => item.id === 'ready')
)
const contentReminderTitle = computed(() =>
  activeReminders.value.map((item) => (item.id === 'ready' ? item.label : `${item.label} ${item.count}`)).join(' · ')
)
const lifecycleStatus = computed(() => {
  const current = spec.value
  const team = teamSummary.value
  if (team) return team.online ? team.label : '待核实 · 离线缓存'
  const tracked = snapshot.value?.progress
  const knownAbsent = !!current && !!tracked && Object.hasOwn(tracked, current.record.id) && !tracked[current.record.id] && !progress.value
  return lifecycleLabel({ progress: knownAbsent ? null : progress.value, contentStatus: current?.content.status, adoptedScope:current?.content.adoptedScope,
    status: current?.record.status, hasSourceProblem: current?.sourceHealth !== 'available' })
})
const nextAction = computed(() => {
  const question = spec.value?.content.questions.find(q => matchesContentReminder(q, 'decision') || matchesContentReminder(q, 'overdue'))
  if (question && (!teamSummary.value || teamSummary.value.canAdopt)) return { label: '核对待定范围', query: { tab: 'content', questionId: question.question.id, category: undefined } }
  if (teamSummary.value) {
    const next = nextTeamAction(teamSummary.value)
    return { label: next.label, query: { tab: 'lifecycle', team: teamRound.value ? '1' : undefined, item: next.item, task:next.task, stage: undefined } }
  }
  if (spec.value?.content.adoptedScope && !progress.value) return {label:'查看采用条款',query:{tab:'clauses',cView:'ac',cScope:'adopted'}}
  if (contentReminderReady.value) return { label: '核对采用范围', query: { tab: 'content', category: 'ready' } }
  const pending = progress.value?.acceptance?.items?.find(row => row.status !== 'passed')
  if (pending) return { label: '核对 ' + pending.reference, query: { tab: 'clauses', cView: 'ac', clause: pending.reference, cQ: undefined, cBucket: undefined, cFilter: undefined } }
  return { label: progress.value?.status === 'done' ? '查看本轮结案依据' : '查看本轮进展', query: { tab: 'lifecycle' } }
})
function followNext() {
  pushQuery({ ...nextAction.value.query, draft: undefined })
}
const verificationNotice = computed(() => {
  if (tab.value === 'analysis' || teamSummary.value || !progress.value) return ''
  if (sourceState.value?.verification !== 'pending' && sourceState.value?.verification !== 'stale') return ''
  return progress.value?.lastVerifiedAt
    ? `正在核对，暂显示上次核实结果（${dateLabel(progress.value.lastVerifiedAt)}）。`
    : '进度待核实。'
})
const project = computed(() =>
  snapshot.value?.projects.find((item) => item.record.id === spec.value?.record.projectId)
)
const canRequestDsh = computed(() => !!spec.value?.record.active
  && spec.value.sourceHealth === 'available' && !dirty.value && !stageDirty.value && !questionDirty.value && !lifecycleDirty.value)
const back = computed(() =>
  typeof route.query.return === 'string' &&
  /^\/(specs|projects|workbench)(\?|\/|$)/.test(route.query.return)
    ? route.query.return
    : '/specs'
)
const breadcrumb = computed(() => {
  const origin = router.resolve(back.value)
  if (origin.path === '/workbench') return { home: back.value, ancestors: [{ label: '规格管理', to: '/specs' }] }
  if (origin.name === 'home-wiki') {
    return { ancestors: [{ label: '产品工程', to: '/projects' }, { label: '知识库', to: back.value }] }
  }
  if (origin.params.projectId) {
    const name = snapshot.value?.projects.find(({ record }) => record.id === origin.params.projectId)?.record.name
    return {
      ancestors: [
        { label: '产品工程', to: '/projects' },
        { label: name ?? '工程详情', to: back.value }
      ]
    }
  }
  return { ancestors: [{ label: origin.path === '/projects' ? '产品工程' : '规格管理', to: back.value }] }
})
const copyNotice = shallowRef('')
const syncError = shallowRef('')
const savingSpec = shallowRef(false)
const syncingResources = shallowRef(false)
const editBusy = computed(() =>
  initializing.value || saving.value || savingSpec.value || syncingResources.value
)
watch(
  () => route.params.specId,
  () => {
    resourceEdit.value = false
    lifecycleToolsOpen.value = false
    localArchiveOpen.value = false
    personalLifecycleOpen.value = false
    legacyLifecycleOpen.value = false
    copyNotice.value = ''
    syncError.value = ''
    stageDirty.value = false
    lifecycleDirty.value = false
    teamSummary.value = undefined
    waitingForSharedGoal.value = false
    questionDirty.value = false
  },
  { flush: 'sync', immediate: true }
)
watch(stageDirty, (dirty) => {
  if (dirty) {
    lifecycleToolsOpen.value = true
    personalLifecycleOpen.value = true
  }
})
watch(lifecycleDirty, (dirty) => {
  if (dirty && teamSummary.value) {
    lifecycleToolsOpen.value = true
    localArchiveOpen.value = true
  }
})
function navigateLifecycleTab(target: 'overview' | 'clauses' | 'content' | 'resources' | 'delivery') {
  if (target === 'overview') setQuery({ tab: undefined })
  else setQuery({ tab: target })
}
watch(
  [() => route.params.specId, () => route.query.focus],
  ([specId, focus], [previousSpecId, previousFocus]) => {
    const stage = selectedStage.value
    stageFocus.value = tab.value === 'lifecycle' && stage && stage !== 'unmarked' &&
      (focus === 'diagnostic' || (!focus && !previousFocus && previousSpecId !== specId))
      ? { stage }
      : undefined
  },
  { immediate: true }
)
function openResource(path: string, fragment = '') {
  resourceTarget.value = { path, fragment }
}
async function save() {
  if (editBusy.value || !dirty.value) return
  savingSpec.value = true
  try {
    await saveSpec()
  } finally {
    savingSpec.value = false
  }
}
async function syncResources() {
  if (!spec.value || editBusy.value) return
  const specId = spec.value.record.id
  if (!(await allowLeave()) || spec.value?.record.id !== specId || editBusy.value) return
  syncingResources.value = true
  syncError.value = ''
  try {
    if (!await workbench.sync.refresh()) {
      syncError.value = workbench.sync.failure.value || '部分材料待核对，请查看同步详情。'
      return
    }
    if (spec.value?.record.id !== specId) return
    await refreshIdle()
    if (spec.value?.record.id === specId) copyNotice.value = '已同步主规格关联。'
  } catch (cause) {
    if (spec.value?.record.id === specId) syncError.value = errorMessage(cause)
  } finally {
    syncingResources.value = false
  }
}
async function copyPath(path: string) {
  try {
    await navigator.clipboard.writeText(`${project.value?.record.rootPath}/${path}`)
    copyNotice.value = '路径已复制'
  } catch {
    copyNotice.value = '复制失败，请手工选择路径复制'
  }
}

async function openContent(kind: 'questions' | 'confirm' | 'materials') {
  const specId = spec.value?.record.id
  if (!specId || (tab.value !== 'content' && !await allowLeave()) || spec.value?.record.id !== specId) return
  const query = {
    ...route.query, tab: 'content', category: kind === 'questions' ? undefined : 'ready',
    questionId: undefined, focus: kind === 'materials' ? 'materials' : undefined
  }
  const destination = router.resolve({ path: route.path, query }).fullPath
  await router.replace({ query })
  await nextTick()
  if (route.fullPath !== destination || spec.value?.record.id !== specId) return
  if (kind === 'questions') contentPanel.value?.focusQuestions()
  else if (kind === 'confirm') contentPanel.value?.prepareConfirmation()
  else contentPanel.value?.focusMaterialReview()
}

function nextSpecAction(current: NonNullable<typeof spec.value>, available: typeof dshActions.value) {
  const { content } = current
  if (contentReminderTotal.value > 0) {
    return { id: 'questions', label: '处理待办', primary: true, focusContent: true, run: () => openContent('questions') }
  }
  if (contentReminderReady.value && canPrepareContentConfirmation(content)) {
    return { id: 'confirm', label: '查看范围并确认', primary: true, disabled: saving.value,
      focusContent: true, run: () => openContent('confirm') }
  }
  if (content.needsReconfirmation || materialNeedsReview(content)) {
    return { id: 'review-materials', label: content.needsReconfirmation ? '核对新版' : '核对材料',
      primary: true, focusContent: true, run: () => openContent('materials') }
  }
  const digest = content.confirmedVersion?.artifactDigest
  if (canRequestDsh.value && project.value?.record.active && available && digest && digest === content.observedArtifactDigest) {
    return { id: 'continue-in-dsh', label: available.sending ? '正在核对会话…' : '在 DSH 中继续',
      primary: true, disabled: available.sending, checkout: { specId: current.record.id, digest }, run: () => available.handoff() }
  }
}

const pageActionsInToolbar = useDshPageActions(() => {
  const current = spec.value
  if (!current || current.record.id !== route.params.specId) return []
  const available = dshActions.value?.specId === current.record.id ? dshActions.value : null
  const primary = nextSpecAction(current, available)
  return [
    ...(primary ? [primary] : []),
    ...(tab.value === 'clauses' ? [{ id: 'refresh-clauses', label: '刷新条款', run: () => { void clausesPanel.value?.refresh() } }] : []),
    ...(available?.hasReceipts() ? [{ id: 'receipts', label: '执行回执', focusContent: true, run: () => available.readHistory() }] : []),
    ...(draft.value && (dirty.value || showEditor.value)
      ? [{ id: 'save-spec', label: savingSpec.value ? '正在保存…' : '保存修改', disabled: editBusy.value || !dirty.value, run: save }]
      : [])
  ]
})
</script>
<template>
  <LoadingRegion :loading="snapshotLoading && !spec" variant="spec-detail" :rows="5" label="正在读取 Spec 详情…">
    <template v-if="spec">
      <div class="page-heading spec-detail-heading">
        <div class="spec-heading-main">
          <div class="spec-heading-top">
            <WorkbenchBreadcrumb ref="detail-heading" :title="spec.record.title" v-bind="breadcrumb" />
            <div class="inline-meta">
              <SpecSyncStatus />
              <Badge variant="secondary" class="spec-status-badge">
                {{ lifecycleStatus }}
              </Badge>
              <Badge v-if="teamSummary?.review.length" variant="outline">证据待复核</Badge>
              <Badge v-if="spec.content.hasUnadoptedChanges" variant="outline">有未采用的材料变化</Badge>
              <Button v-if="specHome" type="button" variant="ghost" size="xs" class="spec-home-btn" @click="selectHome(specHome.id)">
                {{ homeName(specHome) }}<span v-if="selectedHomeId !== specHome.id"> · 进入 Home</span>
              </Button>
              <Badge v-if="!spec.record.active" variant="outline" class="spec-status-badge">已停用</Badge>
              <span v-if="dirty" class="warning-text">有未保存修改</span>
            </div>
          </div>
          <p v-if="spec.sourceTitle && spec.sourceTitle !== spec.record.title" class="spec-origin">
            文件标题 · {{ spec.sourceTitle }}
          </p>
          <p class="spec-origin">
            <RouterLink :to="`/projects/${spec.record.projectId}`">
              {{ project?.record.name ?? '未知工程' }}
            </RouterLink>
            <span class="spec-origin-sep" aria-hidden="true">·</span>
            <code>{{ spec.record.sourcePath }}</code>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="spec-copy-btn"
              title="复制主规格完整路径"
              @click="copyPath(spec.record.sourcePath)"
            >
              <Copy :size="12" aria-hidden="true" />
              复制路径
            </Button>
            <span v-if="copyNotice" role="status" class="copy-path-notice">{{ copyNotice }}</span>
          </p>
        </div>
        <div v-if="discussionAvailable || dshWorkbenchView || (!pageActionsInToolbar && draft && (dirty || showEditor))" class="inline-actions">
          <Button v-if="discussionAvailable" variant="outline" size="sm" @click="toggleDiscussion">
            <FilePenLine :size="15" aria-hidden="true" />{{ discussionOpen ? '返回规格' : hasDraft ? '有新草稿' : '新建草稿' }}
          </Button>
          <DshSpecActions v-if="dshWorkbenchView" ref="dsh-actions" :key="spec.record.id" :spec-id="spec.record.id"
            :can-continue="canRequestDsh" :actions-in-toolbar="pageActionsInToolbar" />
          <template v-if="!pageActionsInToolbar">
            <Button v-if="draft && (dirty || showEditor)" :disabled="editBusy || !dirty" @click="save">
              <LoadingIndicator :active="savingSpec" />
              {{ savingSpec ? '正在保存…' : '保存修改' }}
            </Button>
          </template>
        </div>
      </div>
      <RoundSummaryStrip :team="teamSummary" :progress="progress" :label="lifecycleStatus"
        :version="spec.content.adoptedScope?.digest || spec.content.confirmedVersion?.artifactDigest" :next="nextAction.label" @follow="followNext" />
      <Alert v-if="snapshotError" role="alert" class="notice error">
        {{ snapshotError }}
        <span v-if="progress?.lastVerifiedAt">上次核实 {{ dateLabel(progress.lastVerifiedAt) }}。</span>
        <Button variant="outline" :disabled="snapshotLoading" @click="refresh()">重试</Button>
      </Alert>
      <p v-else-if="verificationNotice" role="status" class="notice compact-notice">
        {{ verificationNotice }}
      </p>
      <Tabs :model-value="tab" activation-mode="manual" :unmount-on-hide="false" @update:model-value="tab = String($event)">
        <TabsList ref="detail-tabs" v-scroll-edges class="tabs spec-detail-tabs scroll-fade-x" aria-label="Spec 内容">
          <TabsTrigger
            v-for="item in tabs"
            :key="item.id"
            :value="item.id"
            :title="item.id === 'content' && contentReminderTitle ? contentReminderTitle : undefined"
          >
            {{ item.label }}
            <span v-if="item.id === 'lifecycle' && teamSummary?.pending" class="tab-badge tab-badge-ready">待签 {{ teamSummary.pending }}</span>
            <span
              v-if="item.id === 'content' && contentReminderTotal > 0"
              class="tab-badge tabular-nums"
              :aria-label="contentReminderTitle"
            >
              {{ contentReminderTotal }}
            </span>
            <span
              v-else-if="item.id === 'content' && contentReminderReady"
              class="tab-badge tab-badge-ready"
            >
              {{ contentReminderReady.label }}
            </span>
          </TabsTrigger>
        </TabsList>
        <DraftNotice
          v-if="draft && !initializing && !savingSpec"
          :status="drafts.status.value"
          :error="drafts.error.value"
          :drafts="recoverableDrafts"
          :conflict="recoveryConflict"
          @merge="drafts.mergeRecovered"
          @cancel-recovery="cancelRecovery"
          @restore="restoreDraft"
          @discard="drafts.discard"
        />
        <ConflictResolver
          v-if="conflict && draft"
          :base="conflict.base"
          :local="draft"
          :current="conflict.current"
          @resolve="resolveConflict"
          @close="clearConflict"
        />
        <Alert v-if="error" role="alert" class="notice error">
          {{ error }}
          <Button v-if="showEditor && !draft" variant="outline" @click="reload">重新读取</Button>
        </Alert>
        <p v-if="notice" role="status" class="notice">{{ notice }}</p>
        <TabsContent value="overview" as="section">
          <SpecAdoption v-if="tab === 'overview' && spec.record.active" :key="spec.record.id" :spec="spec"
            :snapshot="!!adopted" :read-only="teamSummary && !teamSummary.canAdopt" @adopted="refreshSource">
            <Button v-if="discussionAvailable && hasDraft" variant="link" size="sm" @click="toggleDiscussion">查看草稿</Button>
            <Button variant="link" size="sm" @click="tab = 'clauses'">规则与验收</Button>
            <span>文件修改 {{ dateLabel(spec.sourceModifiedAt) }}</span>
          </SpecAdoption>
          <template v-if="!spec.record.active || !discussionOpen || adopted">
          <Alert v-if="!spec.record.active || !sourceReadable || spec.content.metadataError || spec.sourceProblem" class="notice warning">
            <h2 ref="source-diagnostic" tabindex="-1">
              {{ !spec.record.active ? '登记已停用' : spec.sourceProblem?.resourcePath ? '关联资源待处理' : '来源待处理' }}
            </h2>
            <p v-if="!sourceReadable || spec.content.metadataError || spec.sourceProblem" class="break-all">
              {{ spec.sourceProblem?.resourcePath || spec.record.sourcePath }} · {{ spec.sourceProblem?.message || spec.sourceMessage || spec.content.metadataError ||
                healthLabels[spec.sourceHealth] }}
            </p>
            <p v-if="spec.content.metadataError" class="muted">修正规格元数据后重新读取。</p>
            <div class="inline-actions">
              <Button v-if="spec.sourceProblem?.resourcePath" type="button" variant="outline"
                @click="setQuery({ tab: 'resources', resource: spec.sourceProblem.resourcePath, focus: undefined })">
                查看关联资源
              </Button>
              <Button v-if="!spec.record.active || spec.sourceHealth !== 'available'" type="button" variant="outline" @click="tab = 'settings'">
                {{ spec.record.active ? '核对登记路径' : '打开设置以恢复登记' }}
              </Button>
              <Button type="button" variant="ghost" :disabled="snapshotLoading" @click="refreshSource">重新读取来源</Button>
            </div>
          </Alert>
          <div v-if="spec.resources.length" class="resource-shortcuts">
            <strong>一并阅读</strong>
            <template v-for="(resource, index) in spec.resources" :key="index">
              <a
                v-if="resource.record.targetType === 'web' && isWebLink(resource.record.target)"
                :href="resource.record.target"
                target="_blank"
                rel="noopener noreferrer"
              >
                {{ resource.record.label }} ↗
              </a>
              <Button v-else variant="outline" @click="openResource(resource.record.target)">
                {{ resource.record.label }}
              </Button>
            </template>
          </div>
          <div v-if="adopted" class="mb-3 flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
            <span>本轮采用版本 · {{ adopted.slice(0, 12) }}</span>
            <span v-if="adoptedLoading" role="status">正在读取采用正文</span>
            <span v-if="adoptedProblem" role="alert">{{ adoptedProblem }}。当前材料版本 {{ spec.content.artifactDigest?.slice(0, 12) ?? '待核对' }}。</span>
            <Button variant="link" size="sm" @click="setQuery({ tab: 'lifecycle', adopted: undefined })">返回对应轮次</Button>
          </div>
          <SourcePreview
            v-if="!adoptedLoading && (sourceReadable || adoptedDocument)"
            :spec-id="spec.record.id"
            :source-path="spec.record.sourcePath"
            :supplied="adoptedDocument"
            :refresh-key="sourceRefreshKey"
            :fragment="sourceSection"
            :clause="sourceClause"
            :fallback-section="sourceClauseSection"
            :active="tab === 'overview' && !resourceTarget"
            @navigate="openResource"
            @position="setQuery({ section: $event })"
            @clear-clause="setQuery({ locate: undefined, locateSection: undefined })"
          />
          </template>
        </TabsContent>
        <TabsContent value="clauses" as="section">
          <SpecClausesPanel
            v-if="tab === 'clauses'"
            ref="clauses-panel"
            :key="spec.record.id"
            :spec-id="spec.record.id"
            :include-inactive="!spec.record.active || project?.record.active === false"
            :hide-refresh-button="pageActionsInToolbar"
            @locate-source="locateClauseInSource"
            @open-question="setQuery({ tab: 'content', questionId: $event })"
            @open-evidence="openClauseEvidence"
            @open-raw-source="setQuery({ tab: undefined })"
            @inspect="inspectClauses"
            @open-target="openClauseTarget"
            @loaded="clausesData = $event"
          />
        </TabsContent>
        <TabsContent value="content" as="section">
          <ContentPanel
            v-if="tab === 'content' || questionDirty"
            ref="content-panel"
            :key="spec.record.id"
            :spec-id="spec.record.id"
            :source-path="spec.record.sourcePath"
            :project-root="project?.record.rootPath"
            :content="spec.content"
            :team="teamSummary"
            :can-discuss="discussionAvailable"
            :has-discussion="hasDraft"
            @discussion="toggleDiscussion"
            :focus-materials="tab === 'content' && route.query.focus === 'materials'"
            :known-fr-ids="knownFrIds"
            :known-ac-ids="knownAcIds"
            :confirm-leave="allowLeave"
            @dirty="questionDirty = $event"
            @locate-clause="locateClauseFromQuestion"
          />
        </TabsContent>
        <TabsContent value="lifecycle" as="section" class="lifecycle-tab-content">
          <TeamLifecyclePanel v-if="!remoteOnly" :key="spec.record.id" :local-id="spec.record.id" :team-round="teamRound" :team-expected="progress?.sourceKind === 'team'"
            @summary="teamSummary = $event" />

          <template v-if="historicalRound || remoteOnly">
            <LifecycleIssue
              v-if="tab === 'lifecycle'"
              :spec-id="spec.record.id"
              :project-id="spec.record.projectId"
              :progress="progress"
              :round="remoteRound"
              :issue-source="issueSource"
              :issue-number="issueNumber"
              :enabled="false"
              @refresh="refresh"
              @round="setQuery({ round: $event, issueSource: undefined, issueNumber: undefined, adopted: undefined })"
              @adopted="setQuery({ tab: undefined, adopted: $event })"
              @permission="remoteCanWrite = $event"
              @outcome="remoteOutcome = $event"
              @observed="sharedRound = $event"
            />
          </template>

          <LifecycleOverview
            v-else-if="(!teamRound && !teamSummary && progress?.sourceKind !== 'team' && tab === 'lifecycle') || lifecycleDirty"
            :key="spec.record.id"
            :active="tab === 'lifecycle'"
            :spec-id="spec.record.id"
            :project-id="spec.record.projectId"
            :spec-digest="spec.content.artifactDigest"
            :registration-active="spec.record.active && project?.record.active !== false"
            :source-usable="sourceUsable"
            :remote-can-write="remoteCanWrite"
            :remote-outcome="remoteOutcome"
            :shared-round="sharedRound"
            :progress="localLifecycleProgress"
            :spec="spec"
            :known-fr-ids="knownFrIds"
            :known-ac-ids="knownAcIds"
            :waiting-for-shared-goal="waitingForSharedGoal"
            :initial-stage="selectedStage"
            :stage-focus="stageFocus"
            :confirm-leave="allowLeave"
            @clear="setQuery({ stage: undefined, focus: undefined })"
            @select="setQuery({ stage: $event, focus: undefined })"
            @focused="stageFocus = undefined"
            @dirty="lifecycleDirty = $event"
            @saved="refresh()"
            @confirm-content="tab = 'content'"
            @navigate-tab="navigateLifecycleTab"
          >
            <template #issue>
              <LifecycleIssue
                v-if="tab === 'lifecycle'"
                rail
                :spec-id="spec.record.id"
                :project-id="spec.record.projectId"
                :progress="progress"
                :round="remoteRound"
                :issue-source="issueSource"
                :issue-number="issueNumber"
                :enabled="false"
                @refresh="refresh"
                @round="setQuery({ round: $event, issueSource: undefined, issueNumber: undefined, adopted: undefined })"
                @adopted="setQuery({ tab: undefined, adopted: $event })"
                @permission="remoteCanWrite = $event"
                @outcome="remoteOutcome = $event"
                @observed="sharedRound = $event"
              />
            </template>
          </LifecycleOverview>

          <Collapsible
            v-if="tab === 'lifecycle'"
            v-model:open="lifecycleToolsOpen"
            class="lifecycle-tools-drawer"
            :unmount-on-hide="false"
          >
            <CollapsibleTrigger class="lifecycle-tools-trigger">
              <span>高级与兼容工具</span>
              <span class="lifecycle-tools-hint">
                {{
                  teamSummary
                    ? '本机与历史工单记录 · 个人阶段备忘 · Git 同步历史'
                    : '个人阶段备忘 · Git 同步历史'
                }}
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent class="lifecycle-tools-body">
              <Collapsible
                v-if="teamSummary && !historicalRound && !remoteOnly"
                v-model:open="localArchiveOpen"
                class="tool-sub-panel"
              >
                <CollapsibleTrigger class="tool-sub-trigger">
                  <strong>本机与历史工单记录</strong>
                  <span>当前由团队轮次主导，此处可查阅本机历史或关联工单</span>
                </CollapsibleTrigger>
                <CollapsibleContent class="tool-sub-content">
                  <LifecycleOverview
                    v-if="localArchiveOpen || lifecycleDirty"
                    :key="spec.record.id + ':archive'"
                    :active="tab === 'lifecycle' && localArchiveOpen"
                    :spec-id="spec.record.id"
                    :project-id="spec.record.projectId"
                    :spec-digest="spec.content.artifactDigest"
                    :registration-active="spec.record.active && project?.record.active !== false"
                    :source-usable="sourceUsable"
                    :remote-can-write="remoteCanWrite"
                    :remote-outcome="remoteOutcome"
                    :shared-round="sharedRound"
                    :progress="localLifecycleProgress"
                    :spec="spec"
                    :known-fr-ids="knownFrIds"
                    :known-ac-ids="knownAcIds"
                    :waiting-for-shared-goal="waitingForSharedGoal"
                    :initial-stage="selectedStage"
                    :stage-focus="stageFocus"
                    :confirm-leave="allowLeave"
                    @clear="setQuery({ stage: undefined, focus: undefined })"
                    @select="setQuery({ stage: $event, focus: undefined })"
                    @focused="stageFocus = undefined"
                    @dirty="lifecycleDirty = $event"
                    @saved="refresh()"
                    @confirm-content="tab = 'content'"
                    @navigate-tab="navigateLifecycleTab"
                  >
                    <template #issue>
                      <LifecycleIssue
                        rail
                        :spec-id="spec.record.id"
                        :project-id="spec.record.projectId"
                        :progress="progress"
                        :round="remoteRound"
                        :issue-source="issueSource"
                        :issue-number="issueNumber"
                        :enabled="false"
                        @refresh="refresh"
                        @round="setQuery({ round: $event, issueSource: undefined, issueNumber: undefined, adopted: undefined })"
                        @adopted="setQuery({ tab: undefined, adopted: $event })"
                        @permission="remoteCanWrite = $event"
                        @outcome="remoteOutcome = $event"
                        @observed="sharedRound = $event"
                      />
                    </template>
                  </LifecycleOverview>
                </CollapsibleContent>
              </Collapsible>

              <Collapsible
                v-model:open="personalLifecycleOpen"
                class="tool-sub-panel"
                :unmount-on-hide="false"
              >
                <CollapsibleTrigger class="tool-sub-trigger">
                  <strong>个人阶段记录</strong>
                  <span>仅保存在本机的个人备忘表格，不影响团队或自动核实结果</span>
                </CollapsibleTrigger>
                <CollapsibleContent class="tool-sub-content">
                  <LifecyclePanel
                    v-if="(tab === 'lifecycle' && lifecycleToolsOpen && personalLifecycleOpen) || stageDirty"
                    :key="spec.record.id"
                    :spec-id="spec.record.id"
                    :initial-stage="selectedStage ?? progress?.primaryStage"
                    :confirm-leave="allowLeave"
                    @select="setQuery({ stage: $event })"
                    @dirty="stageDirty = $event"
                  />
                </CollapsibleContent>
              </Collapsible>

              <Collapsible
                v-model:open="legacyLifecycleOpen"
                class="tool-sub-panel"
              >
                <CollapsibleTrigger class="tool-sub-trigger">
                  <strong>{{ issueManaged || historicalRound ? '切换前的 Git 同步记录' : 'Git 同步历史' }}</strong>
                  <span>此处只读。当前协作请查看团队轮次。</span>
                </CollapsibleTrigger>
                <CollapsibleContent class="tool-sub-content">
                  <LifecycleSync
                    v-if="lifecycleToolsOpen && legacyLifecycleOpen"
                    :key="[spec.record.id, remoteRound].join(':')"
                    :spec-id="spec.record.id"
                    :round="remoteRound"
                    :refresh-key="[snapshot?.revision, progress?.evidenceDigest, progress?.status].join(':')"
                    :enabled="false"
                    :archived="true"
                    @refresh="refresh"
                    @waiting="waitingForSharedGoal = $event && !issueManaged"
                  />
                </CollapsibleContent>
              </Collapsible>
            </CollapsibleContent>
          </Collapsible>
        </TabsContent>
        <TabsContent v-if="tab === 'analysis'" value="analysis" as="section">
          <div class="team-card mb-3">
            <h2>下一步与依据</h2>
            <p>{{ teamSummary?.holds[0]?.reason || teamSummary?.blockers[0] || teamSummary?.scope || progress?.blocker || progress?.summary || spec.content.scope }}</p>
            <div class="inline-actions">
              <Button size="sm" @click="followNext">{{ nextAction.label }}</Button>
              <Button size="sm" variant="outline" @click="setQuery({ tab: 'lifecycle', stage: 'spec', item: undefined })">查看八阶段依据</Button>
            </div>
          </div>
          <ProgressSummary v-if="!teamSummary" strip :progress="progress" :target="progress?.goal?.target" :shared="sharedRound" :verification-note="verificationNotice" />
          <ProgressPilotPanel v-if="progressPilot"
            :key="spec.record.id"
            source="local"
            :spec-id="spec.record.id"
            @locate-source="locateClauseInSource"
            @open-question="setQuery({ tab: 'content', questionId: $event })"
          />
        </TabsContent>
        <TabsContent value="resources" as="section">
          <div class="platform-section">
            <div class="section-heading">
              <h2>关联资源</h2>
              <Button v-if="!dshWorkbenchView" variant="outline" :disabled="editBusy || workbench.sync.busy.value" @click="syncResources">
                <LoadingIndicator :active="syncingResources" />
                {{ syncingResources ? '正在同步…' : '同步主规格关联' }}
              </Button>
            </div>
            <Alert v-if="syncError" role="alert" class="notice error">{{ syncError }}</Alert>
            <ResourceList :resources="spec.resources" :focused-path="focusedResource" @open="openResource" @copy="copyPath" />
            <div class="resource-edit-toggle">
              <Button
                type="button"
                variant="outline"
                :aria-expanded="resourceEdit"
                @click="resourceEdit = !resourceEdit"
              >
                {{ resourceEdit ? '收起个人资源编辑' : '编辑个人资源' }}
              </Button>
              <span class="muted">个人补充与主规格关联一同展示。</span>
            </div>
          </div>
          <LoadingSkeleton v-if="tab === 'resources' && resourceEdit && initializing" variant="form" :rows="3" label="正在准备个人资源…" />
          <form
            v-else-if="resourceEdit && draft && !recoveryConflict"
            class="platform-section form-stack"
            aria-label="编辑个人资源"
            @submit.prevent="save"
          >
            <ResourceEditor v-model="draft.resources" />
            <div class="form-actions">
              <Button :disabled="editBusy || !dirty">
                <LoadingIndicator :active="savingSpec" />
                {{ savingSpec ? '正在保存…' : '保存个人资源' }}
              </Button>
            </div>
          </form>
        </TabsContent>
        <TabsContent value="development" as="section">
          <ExternalLinks v-if="tab === 'development'" :project-id="spec.record.projectId" :spec-id="spec.record.id" />
        </TabsContent>
        <TabsContent v-if="tab === 'delivery'" value="delivery" as="section">
          <section v-if="teamSummary" class="team-card mb-3" aria-label="本轮影响">
            <div class="team-card-header">
              <h3>本轮影响</h3>
              <Button variant="outline" size="sm" @click="tab = 'lifecycle'">本轮验收</Button>
            </div>
            <p v-if="!teamSummary.online">当前显示离线缓存，执行前须重新核对授权和依赖。</p>
            <p v-for="hold in teamSummary.holds" :key="hold.id">{{ hold.reason }} · {{ hold.source }}</p>
            <div v-for="step in teamSummary.steps" :key="step.id" class="flex flex-wrap items-center gap-2 border-t pt-2">
              <strong>{{ step.title }}</strong>
              <Badge variant="outline">{{ teamStatus[step.state] ?? step.state }}</Badge>
              <span v-if="!teamSummary.active">原轮任务只供查阅</span>
              <span v-else-if="['impactPending', 'ownershipPending'].includes(step.state)">暂停相关写入，先核对影响和归属</span>
              <span v-else-if="step.independentFrom?.length">已核实独立，保留原版本依据</span>
              <small v-if="step.next">{{ step.next }}</small>
            </div>
          </section>
          <DeliveryPanel :spec-id="spec.record.id" :inspection-items="inspectionItems" @draft-opened="inspectionItems = undefined" />
        </TabsContent>
        <TabsContent value="history" as="section">
          <div class="inline-actions mb-3">
            <Button variant="outline" size="sm" @click="setQuery({ tab: 'lifecycle', stage: 'spec', item: undefined })">
              <Layers :size="15" />查看八阶段依据
            </Button>
            <Button v-if="teamSummary" variant="outline" size="sm" @click="tab = 'lifecycle'">查看团队采用与验收记录</Button>
          </div>
          <PagedHistory
            v-if="tab === 'history'"
            :spec-id="spec.record.id"
            @open-question="setQuery({ tab: 'content', questionId: $event })"
            @open-confirmation="setQuery({ tab: 'content', focus: 'materials', questionId: undefined })"
            @open-lifecycle="setQuery({ tab: 'lifecycle', stage: $event ?? undefined })"
          />
        </TabsContent>
        <TabsContent value="settings" as="section">
          <LoadingSkeleton v-if="initializing && tab === 'settings'" variant="form" :rows="3" label="正在读取关联设置…" />
          <form
            v-else-if="draft && !recoveryConflict"
            class="platform-section form-stack"
            aria-label="Spec 关联设置"
            @submit.prevent="save"
          >
            <h2>关联设置</h2>
            <label>
              标题
              <Input v-model="draft.title" name="title" required />
            </label>
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <span v-if="spec.record.titleOrigin === 'document'" class="muted">跟随文档标题，手动修改后保留自定义名称</span>
              <template v-else>
                <span class="muted">{{ spec.record.titleOrigin === 'custom' ? '自定义名称' : '保留原登记名' }}</span>
                <Button type="button" size="sm" variant="outline" :disabled="editBusy || dirty || !spec.sourceTitle"
                  @click="saveSpec(true)">跟随文档标题</Button>
              </template>
            </div>
            <label>
              主规格相对路径
              <Input v-model="draft.sourcePath" name="sourcePath" required spellcheck="false" />
            </label>
            <Collapsible class="settings-help">
              <CollapsibleTrigger>主规格移动后如何处理</CollapsibleTrigger>
              <CollapsibleContent>
                <p class="muted">文件移动后在这里更新路径，保留当前 Spec 身份与历史。</p>
              </CollapsibleContent>
            </Collapsible>
            <label class="check-label">
              <Checkbox :model-value="draft.active" @update:model-value="draft.active = $event === true" name="active" />
              启用此 Spec
            </label>
            <div class="form-actions">
              <Button :disabled="editBusy || !dirty">
                <LoadingIndicator :active="savingSpec" />
                {{ savingSpec ? '正在保存…' : '保存设置' }}
              </Button>
            </div>
          </form>
        </TabsContent>
      </Tabs>
      <ResourceViewer
        v-model="resourceTarget"
        spec-layout
        :refresh-key="spec.content.artifactDigest"
        :spec-id="spec.record.id"
        :source-path="spec.record.sourcePath"
        :label="
          spec.resources.find((resource) => resource.record.target === resourceTarget?.path)?.record
            .label
        "
      />
      <ModalDialog v-model="confirmOpen" title="离开当前编辑？">
        <p>当前编辑包含未保存输入，继续操作将离开编辑。</p>
        <div class="form-actions">
          <Button variant="outline" @click="decide(false)">继续编辑</Button>
          <Button @click="decide(true)">离开并继续</Button>
        </div>
      </ModalDialog>
    </template>
    <Empty v-else-if="snapshotError">
      <EmptyHeader>
        <EmptyTitle><h2>读取 Spec 失败</h2></EmptyTitle>
        <EmptyDescription role="alert">{{ snapshotError }}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button ref="detail-retry" variant="outline" @click="retryDetail">重试</Button>
        <Button as-child variant="outline"><RouterLink :to="back">返回</RouterLink></Button>
      </EmptyContent>
    </Empty>
    <Empty v-else>
      <EmptyHeader>
        <EmptyTitle><h2>Spec 不存在</h2></EmptyTitle>
        <EmptyDescription>可返回列表查看当前已关联的 Spec。</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button as-child variant="outline"><RouterLink to="/specs">返回全部 Spec</RouterLink></Button>
      </EmptyContent>
    </Empty>
  </LoadingRegion>
</template>
<style scoped>
.spec-detail-heading {
  flex-wrap: wrap;
  align-items: flex-start;
  margin-bottom: 10px;
}
.spec-heading-main {
  flex: 1 1 28rem;
  min-width: 0;
}
.spec-heading-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
}
.spec-detail-heading .inline-meta {
  margin-top: 0;
  flex-wrap: wrap;
  gap: 4px 8px;
}
.spec-status-badge {
  height: 20px;
  padding: 0 7px;
  font-size: 11px;
  line-height: 1;
}
.spec-home-btn {
  height: 22px;
  min-height: 22px;
  padding: 0 6px;
  font-size: 11px;
}
.spec-origin {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 7px;
  margin-top: 4px;
  color: var(--brand-color-text-secondary);
  font-size: 11.5px;
  line-height: 1.4;
}
.spec-origin > a {
  color: var(--brand-color-text-secondary);
  font-weight: 500;
}
.spec-origin-sep {
  opacity: 0.45;
}
.spec-origin code {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 11px;
}
.spec-copy-btn {
  gap: 4px;
  height: 22px;
  min-height: 22px;
  padding: 0 6px;
  font-size: 11px;
  color: var(--brand-color-text-secondary);
}
.copy-path-notice {
  color: #278064;
  font-size: 11.5px;
}
.compact-notice {
  padding: 8px 12px;
  margin-bottom: 10px;
  font-size: 12px;
}
.tab-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 17px;
  margin-inline-start: 5px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, #c27803 14%, transparent);
  color: #8f5600;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
}
.tab-badge-ready {
  background: var(--yss-colors-primary-bg);
  color: var(--yss-color-primary-control);
}
.resource-edit-toggle {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding-top: 16px;
}
.resource-edit-toggle > span {
  font-size: 11px;
}
.settings-help [data-slot='collapsible-trigger'] {
  cursor: pointer;
  font-size: 12px;
  color: var(--brand-color-text-secondary);
}
.settings-help p {
  margin-top: 8px;
  font-size: 12px;
}
.resource-shortcuts {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin: 18px 0;
}
.resource-shortcuts strong {
  font-size: 12px;
}
.resource-shortcuts a {
  color: #315dcf;
}
.lifecycle-tab-content {
  display: grid;
  gap: 14px;
}
.lifecycle-tools-drawer {
  margin-top: 4px;
  border: 1px solid var(--yss-colors-border);
  border-radius: 12px;
  background: var(--workbench-glass-pane, #fafafb);
  padding: 0 16px;
}
.lifecycle-tools-trigger {
  width: 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  padding: 12px 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--brand-color-text-secondary);
  cursor: pointer;
}
.lifecycle-tools-hint {
  font-size: 11.5px;
  font-weight: 400;
  color: var(--brand-color-text-secondary);
}
.lifecycle-tools-body {
  display: grid;
  gap: 10px;
  padding-bottom: 14px;
}
.tool-sub-panel {
  border: 1px solid var(--yss-colors-border);
  border-radius: 10px;
  background: #fff;
  padding: 0 14px;
}
.tool-sub-trigger {
  width: 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 12px;
  padding: 11px 0;
  cursor: pointer;
  font-size: 12.5px;
  text-align: left;
}
.tool-sub-trigger strong {
  font-weight: 600;
  color: var(--yss-colors-text-title);
}
.tool-sub-trigger span {
  font-size: 11.5px;
  color: var(--brand-color-text-secondary);
}
.tool-sub-content {
  padding-bottom: 12px;
}
@media (width < 720px) {
  .spec-copy-btn {
    min-height: 36px;
  }
}
</style>
