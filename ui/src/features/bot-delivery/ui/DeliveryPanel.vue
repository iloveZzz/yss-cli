<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, shallowRef, useId, watch } from 'vue'
import { ArrowLeft, ChevronRight, Plus, RefreshCw } from '@lucide/vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import SingleSelect from '@/components/SingleSelect.vue'
import { useMemoryDistill } from '@/hooks/useMemoryDistill'
import { getBotCatalog, type BotCatalog } from '@/services/workbench-bots'
import { ApiError, apiRequest, dateLabel, dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import { ensureNodeSession, formatCliDataDirFlag, nodeSession } from '@/services/workbench-session-info'
import {
  createDelivery, deliveryCommand, deliveryPurposes, deliveryRequestId, getDelivery, getDeliveryFrozen, getDeliveryFrozenPatch,
  getDeliveryPreview, getDeliveryRound, getDeliverySource, listDeliveries, prepareAcceptance, reconcileDelivery,
  sendDelivery, evidenceBasisLabels, getDeliveryEvidence, type DeliveryDraft, type DeliveryPurpose, type DeliveryEvidenceDetail,
  type DeliveryFrozen, type DeliveryPreview, type DeliveryReceipt, type DeliveryRoundView, type DeliverySummary,
  type DeliveryView, type DeliveryAcceptanceRequest, type EvidenceBasisInput, type EvidenceInput,
} from '@/services/workbench-delivery'
import DeliveryDraftForm, { type ActiveTeamRoundOption } from './DeliveryDraftForm.vue'
import DeliveryManagementActions, { type ManageAction } from './DeliveryManagementActions.vue'
import DeliveryChecklist from './DeliveryChecklist.vue'
import { acceptanceRow, suggestedRepair, type RepairItem } from './delivery-acceptance'
import DeliveryEvidenceBasisFields from './DeliveryEvidenceBasisFields.vue'
import DeliveryAutonomyPanel from './DeliveryAutonomyPanel.vue'
import CandidateWorktreeCard from './CandidateWorktreeCard.vue'
import FreezeSnapshotActions from './FreezeSnapshotActions.vue'
import CiVerificationSection, { type CiVerifyFormState } from './CiVerificationSection.vue'
import TeamDeliveryUploadCard from './TeamDeliveryUploadCard.vue'
import { deliveryStatusLabel, useDeliveryActions } from '../hooks/useDeliveryActions'
import {
  localTeam, teamDetail, teamExitDeliveryReadOnly, teamPreviewDeliveryDraft, teamRebindDeliveryGoal,
  teamSubmitDeliveryDraft, type TeamReportDraftPreview,
} from '@/services/workbench-team'
import { overviewOrigin, returnToBotOverview } from '@/domains/bot'

const props = defineProps<{ specId?: string; embedded?: boolean; inspectionItems?: string[] }>()
const emit = defineEmits<{ draftOpened: [] }>()
onMounted(() => {
  void ensureNodeSession()
})
const route = useRoute()
const router = useRouter()
const localSelected = shallowRef('')
const selected = computed(() => props.embedded
  ? localSelected.value
  : props.specId ? String(route.query.delivery ?? '') : String(route.params.deliveryId ?? ''))
const view = shallowRef<DeliveryView>()
const rows = shallowRef<DeliverySummary[]>([])
const pendingEdit = shallowRef<{ id: string; version: number; action: 'copy' | 'revise' }>()
const bin = ref(false)
const projectFilter = ref('')
const specFilter = ref('')
watch(() => props.specId, () => { bin.value = false; projectFilter.value = ''; specFilter.value = '' })
const deleted = computed(() => rows.value.filter(item => item.trash))
const projects = computed(() => [...new Map(deleted.value.map(item => [item.projectId, item.projectName]))])
const specs = computed(() => [...new Map(deleted.value.map(item => [item.specId, item.title]))])
const list = computed(() => bin.value ? deleted.value.filter(item =>
  (!projectFilter.value || item.projectId === projectFilter.value) && (!specFilter.value || item.specId === specFilter.value))
  : rows.value.filter(item => !item.trash))
const preview = shallowRef<DeliveryPreview>()
const history = shallowRef<DeliveryFrozen>()
const round = shallowRef<DeliveryRoundView>()
const draftPurpose = shallowRef<DeliveryPurpose>('implement')
const draftForm = shallowRef<{ data: Awaited<ReturnType<typeof getDeliverySource>>; bots: BotCatalog; requestId: string
  inspectionItems?: string[]; repair?: RepairItem[]; lockedItems?: string[]
  copy?: { id: string; version: number; draft?: DeliveryDraft; team: boolean }
  revision?: { version: number; draft?: DeliveryDraft }; teamRound?: ActiveTeamRoundOption | null }>()
const teamDraftPreview = shallowRef<TeamReportDraftPreview>()
const teamIncludePatch = shallowRef(true)
const teamExcludedLogs = ref<string[]>([])
const teamReportSummary = shallowRef('')
const teamReportState = shallowRef<'doing' | 'done' | 'blocked'>('done')
const busy = shallowRef(false)
const failure = shallowRef('')
const status = shallowRef('')
const loading = shallowRef(false)
const scopeCollapsed = shallowRef(true)
const mandateOccupied = shallowRef(false)
const unresolvedSend = shallowRef('')
const heading = shallowRef<HTMLElement>()
const alert = shallowRef<HTMLElement>()
const approval = shallowRef<HTMLElement>()
const panelTitle = computed(() => {
  const form = draftForm.value
  if (!form) return current.value?.scope?.draft.goal || (bin.value ? '任务回收站' : 'Bot 工程任务')
  if (form.repair && draftPurpose.value === 'fix') return '修复验收问题'
  if (form.inspectionItems && draftPurpose.value === 'verify') return '发起验收'
  return form.revision ? '修改任务' : form.copy ? '复制为关联任务' : '创建 Bot 任务'
})
const records = shallowRef<HTMLDetailsElement>()
const acceptance = shallowRef<HTMLDetailsElement>()
const editLocked = computed(() => ['verify', 'analyze'].includes(current.value?.scope?.draft.purpose ?? ''))
const emptyRound = { role: 'implement' as 'implement' | 'review', edit: false, includeSpec: false, note: '', materials: '' }
const emptyEvidence: EvidenceInput = { itemId: '', jobId: '', outcome: 'unverified', method: '', environment: '', observation: '' }
const roundInput = reactive({ ...emptyRound })
const manualBasis = shallowRef('')
const reviewBasis = shallowRef('')
const reviewClear = shallowRef(false)
const evidence = reactive<EvidenceInput>({ ...emptyEvidence })
const emptyCi: CiVerifyFormState = {
  itemId: '',
  jobId: '',
  platform: 'auto',
  ciRef: '',
  observation: '',
}
const ciVerify = ref<CiVerifyFormState>({ ...emptyCi })
const emptyBasis: EvidenceBasisInput = { kind: 'commandOutput', reference: '', text: '' }
const evidenceBasis = ref<EvidenceBasisInput>({ ...emptyBasis })
const backfillBasis = ref<EvidenceBasisInput>({ ...emptyBasis })
const backfillTarget = shallowRef<string>()
const basisDetail = shallowRef<DeliveryEvidenceDetail>()
const basisHeading = shallowRef<HTMLElement>()
const evidenceConflict = shallowRef('')
const evidenceLabelId = useId()
const backfillLabelId = useId()
const evidenceDetailId = useId()
const decision = reactive({ passed: true, reason: '' })
const requestedFrozen = computed(() => typeof route.query.frozen === 'string' ? route.query.frozen : '')
const requestedRequest = computed(() => typeof route.query.request === 'string' ? route.query.request : '')
const requestedFrozenError = shallowRef('')
const activeStates = ['running', 'admissionPending', 'stopPending', 'canceling']
const terminalStates = ['passed', 'returned', 'canceled', 'canceling']
const finishedJobs = ['completed', 'failed', 'canceled', 'interrupted', 'recoveryRequired']
const jobLabels: Record<string, string> = { preparing: '已受理，准备中', running: '运行中', stopping: '停止待核对', completed: '已结束', failed: '执行失败', canceled: '已停止', interrupted: '已中断', recoveryRequired: '结果待核对' }
const outcomeLabels: Record<EvidenceInput['outcome'], string> = { passed: '通过', failed: '失败', notRun: '未执行', unverified: '待核实' }
const current = computed(() => view.value?.id === selected.value && (!props.specId || view.value.source.specId === props.specId) ? view.value : undefined)
const currentStatus = computed(() => current.value?.status)
const deliveryActions = useDeliveryActions(currentStatus)
const isTeamBound = computed(() => current.value?.teamBinding?.mode === 'teamBound')
const isLocalOnly = computed(() => current.value?.teamBinding?.mode === 'localOnly')
const active = computed(() => current.value && activeStates.includes(current.value.status))
const isOpen = computed(() => !!current.value && !current.value.trash && !dshReadOnlyView.value && !terminalStates.includes(current.value.status))
const outdatedSource = computed(() => !!current.value?.diskDelta ||
  (!!current.value?.delta && current.value.delta.kind !== 'same'))
const available = computed(() => !outdatedSource.value && isOpen.value && !active.value && !current.value?.blocked && !viewingHistory.value)
const canRevise = computed(() => !dshReadOnlyView.value && current.value?.canRevise && !current.value.editReason && !active.value && !viewingHistory.value
  && (isOpen.value || current.value.status === 'returned'))
const frozen = computed(() => current.value?.frozen)
const viewingHistory = computed(() => Boolean(requestedFrozen.value && requestedFrozen.value !== frozen.value?.version.id))
const displayedFreeze = computed(() => viewingHistory.value
  ? history.value?.version.id === requestedFrozen.value ? history.value : undefined
  : frozen.value)
const canReadCandidate = computed(() => !viewingHistory.value || Boolean(displayedFreeze.value))
const acceptanceRequest = computed(() => {
  if (!canReadCandidate.value) return undefined
  const freezeId = requestedFrozen.value || displayedFreeze.value?.version.id
  const rows = current.value?.acceptanceRequests ?? []
  if (requestedRequest.value) return rows.find(row => row.frozenId === freezeId && row.requestId === requestedRequest.value)
  return rows.find(row => row.frozenId === freezeId)
})
const pendingDecision = computed(() => (current.value?.acceptanceRequests ?? []).find(row =>
  row.frozenId === frozen.value?.version.id && row.state !== 'failed'))
const currentReceipt = computed(() => current.value?.receipts?.findLast(row => row.frozen.id === frozen.value?.version.id))
const canPass = computed(() => {
  const basis = current.value?.acceptanceBasis
  return !!basis && !basis.missing.length && (!basis.reviewRequired || basis.reviewClear)
})
const visibleReceipts = computed(() => {
  if (!canReadCandidate.value) return []
  return (current.value?.receipts ?? []).filter(row => !requestedFrozen.value || row.frozen.id === requestedFrozen.value)
})
const evidenceGroups = computed(() => {
  if (!canReadCandidate.value) return []
  if (!viewingHistory.value) return current.value?.scope?.items ?? []
  const ids = new Set(visibleReceipts.value.flatMap(row => row.items))
  for (const row of current.value?.evidence ?? []) {
    if (row.frozenId === displayedFreeze.value?.version.id) ids.add(row.input.itemId)
  }
  return [...ids].map(id => ({ id, text: '', mandatory: false, independentReview: false }))
})
const visibleEvidence = computed(() => (current.value?.evidence ?? []).filter(row =>
  !viewingHistory.value || row.frozenId === displayedFreeze.value?.version.id))
const visibleReviews = computed(() => (current.value?.reviews ?? []).filter(row =>
  !viewingHistory.value || row.frozenId === displayedFreeze.value?.version.id))
const matchedRounds = computed(() => frozen.value ? current.value?.rounds.filter(row => row.readable && row.job
  && row.revision === frozen.value?.version.revision
  && (row.id === frozen.value?.version.anchor || row.frozenId === frozen.value?.version.id
    || (row.role === 'implement' && row.frozenId === null))) ?? [] : [])
const latestReview = computed(() => matchedRounds.value.findLast(row => row.role === 'review'))
const latestReadOnlyImplement = computed(() => matchedRounds.value.findLast(row => row.role === 'implement' && !row.edit))
const evidenceRounds = computed(() => matchedRounds.value.filter(row => row.job && finishedJobs.includes(row.job.status)
  && (row.edit || row.id === latestReview.value?.id || row.id === latestReadOnlyImplement.value?.id)))
const reviewRound = computed(() => current.value?.currentReport ? latestReview.value : undefined)
const latestAutoReviewEntry = computed(() =>
  frozen.value ? current.value?.reviews?.findLast(row => row.frozenId === frozen.value?.version.id) : undefined,
)
const reviewTargetJobId = computed(() =>
  reviewRound.value?.job?.id ?? (current.value?.currentReport ? latestAutoReviewEntry.value?.jobId : undefined),
)
const currentRound = computed(() => typeof route.query.deliveryRound === 'string' ? route.query.deliveryRound
  : route.query.deliveryRound === null ? undefined
    : current.value?.rounds.find(row => row.requestId === requestedRequest.value && row.job)?.id)
const unresolvedCancel = computed(() => current.value?.status === 'canceling'
  ? current.value.rounds.filter(row => !row.settledLocallyAt && !row.withdrawn) : [])

const roleOptions = computed(() => [
  { value: 'implement', label: '实现子任务' },
  ...(current.value?.scope?.review && frozen.value ? [{ value: 'review', label: '一层只读交接' }] : []),
])
const evidenceItemOptions = computed(() =>
  (current.value?.scope?.items ?? []).map((item) => ({ value: item.id, label: item.id })),
)
const evidenceItem = computed(() => {
  const item = current.value?.scope?.items.find(item => item.id === evidence.itemId)
  return item && acceptanceRow(item)
})
const evidenceRoundOptions = computed(() => {
  const options = evidenceRounds.value
    .filter((item) => Boolean(item.job?.id))
    .map((item) => ({
      value: item.job!.id,
      label: `${item.role === 'review' ? '核对' : '实现'} · ${item.job!.id}`,
    }))
  const seen = new Set(options.map(item => item.value))
  const freeze = frozen.value
  if (freeze) {
    for (const change of freeze.changes) {
      if (change.jobId && !seen.has(change.jobId)) {
        seen.add(change.jobId)
        options.push({ value: change.jobId, label: `自驱 / 写入轮 · ${change.jobId}` })
      }
    }
    if (!options.length) {
      options.push({ value: freeze.version.id, label: `当前冻结版本 · ${freeze.version.id}` })
    }
  }
  return options
})
const outcomeOptions = Object.entries(outcomeLabels).map(([value, label]) => ({ value, label }))
const decisionOptions = [
  { value: 'true', label: '通过' },
  { value: 'false', label: '退回' },
]
let visit = new AbortController()
let viewRead: AbortController | undefined
let roundRead: AbortController | undefined
let lastFocus = ''
let focusRound = ''

function reveal(element?: HTMLElement | null, block: ScrollLogicalPosition = 'nearest') {
  if (!element) return
  element.scrollIntoView({ block })
  element.focus({ preventScroll: true })
}

function revealRound() {
  const target = records.value?.querySelector<HTMLElement>('#delivery-original-round-heading')
  if (!target) return
  focusRound = ''
  reveal(target, 'start')
}

function expandParents(target: HTMLElement) {
  for (let el = target.parentElement; el; el = el.parentElement) {
    if (el instanceof HTMLDetailsElement) el.open = true
  }
}

function focusSource() {
  if (![overviewOrigin, 'progress-pilot'].includes(String(route.query.from)) || route.query.section === 'triage' || !current.value) return
  const request = requestedRequest.value
  const requestTargets = request ? [
    'delivery-receipt-' + request, 'delivery-acceptance-request-' + request,
  ] : []
  const fallback = viewingHistory.value ? 'delivery-history-heading'
    : route.query.record === 'cancel' ? 'delivery-cancel-heading'
    : route.query.record === 'mandate' ? 'delivery-mandate-heading'
      : currentRound.value ? 'delivery-rounds-heading'
      : !request && !requestedFrozen.value && current.value.scope ? 'delivery-progress-heading'
      : props.specId || requestedFrozen.value ? 'delivery-acceptance-heading' : 'delivery-rounds-heading'
  const target = [...requestTargets, ...(round.value ? ['delivery-original-round-heading'] : []),
    ...(request ? ['delivery-original-request-' + request] : []), fallback]
    .map(id => document.getElementById(id)).find(Boolean)
  if (!target || lastFocus === target.id) return
  lastFocus = target.id
  expandParents(target)
  target.scrollIntoView({ block: 'start' })
  target.focus({ preventScroll: true })
}

function specLink(specId: string, id?: string) {
  return { path: `/specs/${encodeURIComponent(specId)}`, query: { tab: 'delivery', delivery: id } }
}
const fromOverview = computed(() => route.query.from === overviewOrigin)
function originalSpecLink(task: DeliveryView) {
  const location = specLink(task.source.specId, task.id)
  return { ...location, query: {
    ...location.query, from: fromOverview.value ? overviewOrigin : undefined,
    frozen: requestedFrozen.value || undefined, request: requestedRequest.value || undefined,
  } }
}
function openTask(id: string) {
  if (props.embedded) {
    localSelected.value = id
    return
  }
  return router.push(props.specId ? specLink(props.specId, id) : { name: 'bot-deliveries', params: { deliveryId: id } })
}
const listLink = computed(() => props.specId ? specLink(props.specId) : { name: 'bot-deliveries' })

async function reload(quiet = false) {
  const id = selected.value
  const specId = props.specId
  if (dshReadOnlyView.value) return
  const signal = visit.signal
  viewRead?.abort()
  const read = new AbortController()
  viewRead = read
  loading.value = true
  try {
    if (id) {
      const next = await getDelivery(id, specId, read.signal)
      if (read.signal.aborted || signal.aborted) return
      view.value = next
      if (status.value === '任务已提交。' && !activeStates.includes(next.status)) status.value = ''
      if (unresolvedSend.value && next.rounds.some(row => row.requestId === unresolvedSend.value && row.job)) {
        unresolvedSend.value = ''
        status.value = '已找到原请求的执行记录。'
        failure.value = ''
      }
      if (!quiet) failure.value = ''
      await nextTick()
      focusSource()
    } else {
      const items = await listDeliveries(specId, read.signal, 'all')
      if (read.signal.aborted || signal.aborted) return
      rows.value = items
    }
    if (!quiet) failure.value = ''
    return true
  } catch (cause) {
    if (!read.signal.aborted && !signal.aborted) {
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) view.value = undefined
      failure.value = errorMessage(cause)
    }
    return false
  } finally {
    if (viewRead === read) {
      viewRead = undefined
      loading.value = false
    }
  }
}

async function loadRound() {
  roundRead?.abort()
  const id = current.value?.id, attempt = currentRound.value
  if (!id || !attempt || !current.value?.rounds.some(row => row.id === attempt && row.readable && row.job)) return
  const read = new AbortController()
  roundRead = read
  try {
    const result = await getDeliveryRound(id, attempt, read.signal)
    if (!read.signal.aborted) {
      round.value = result
      await nextTick()
      if (!read.signal.aborted) {
        if (focusRound === attempt) revealRound()
        else focusSource()
      }
    }
  } catch (cause) {
    if (!read.signal.aborted) failure.value = errorMessage(cause)
  } finally { if (roundRead === read) roundRead = undefined }
}

watch([selected, () => props.specId], () => {
  visit.abort()
  visit = new AbortController()
  view.value = undefined
  scopeCollapsed.value = true
  mandateOccupied.value = false
  unresolvedSend.value = ''
  lastFocus = ''
  focusRound = ''
  rows.value = []
  roundRead?.abort()
  round.value = undefined
  preview.value = undefined
  history.value = undefined
  basisDetail.value = undefined
  backfillTarget.value = undefined
  backfillBasis.value = { ...emptyBasis }
  draftForm.value = undefined
  busy.value = false
  failure.value = ''
  status.value = ''
  manualBasis.value = ''
  Object.assign(roundInput, emptyRound)
  void reload()
}, { immediate: true })
watch([() => current.value?.id, currentRound, () => current.value?.rounds.find(row => row.id === currentRound.value)?.readable], () => {
  round.value = undefined
  void loadRound()
}, { immediate: true })
watch(() => current.value?.scope?.revision, (next, previous) => {
  Object.assign(roundInput, emptyRound)
  manualBasis.value = ''
  if (next && previous && next !== previous) preview.value = undefined
})
watch(() => props.inspectionItems, items => {
  if (items && props.specId && !selected.value) openDraft('create', items)
}, { immediate: true })
watch([selected, () => !!draftForm.value], () => reveal(heading.value), { flush: 'post' })
watch(preview, value => {
  if (value) reveal(approval.value)
}, { flush: 'post' })
watch(() => frozen.value?.version.id, () => {
  teamIncludePatch.value = !frozen.value?.baselineOnly
  teamDraftPreview.value = undefined
  teamExcludedLogs.value = []
  if (!frozen.value) roundInput.role = 'implement'
  Object.assign(evidence, emptyEvidence)
  ciVerify.value = { ...emptyCi }
  evidenceBasis.value = { ...emptyBasis }
  Object.assign(decision, { passed: true, reason: '' })
  if (!requestedFrozen.value) history.value = undefined
})
watch([current, requestedFrozen], async ([task, requested], [previous, previousRequested], cleanup) => {
  if (!task || !viewingHistory.value || task.id !== previous?.id || requested !== previousRequested) {
    requestedFrozenError.value = ''
    history.value = undefined
  }
  if (!task || !viewingHistory.value) return
  const reader = new AbortController()
  cleanup(() => reader.abort())
  try {
    const original = await getDeliveryFrozen(task.id, requested, reader.signal)
    if (reader.signal.aborted) return
    history.value = original
    requestedFrozenError.value = ''
  } catch (cause) {
    if (reader.signal.aborted) return
    history.value = undefined
    basisDetail.value = undefined
    requestedFrozenError.value = errorMessage(cause)
  }
  await nextTick()
  if (!reader.signal.aborted) focusSource()
}, { immediate: true })
watch(requestedFrozen, () => { basisDetail.value = undefined })
watch(() => acceptanceRequest.value?.state, () => {
  const request = acceptanceRequest.value
  if (request?.state === 'failed' && request.frozenId === frozen.value?.version.id) {
    Object.assign(decision, { passed: request.passed, reason: request.reason })
  }
}, { flush: 'post' })
watch(() => latestReview.value?.id, () => { reviewClear.value = false; reviewBasis.value = '' })
watch(() => evidence.itemId, () => { evidenceConflict.value = '' })
watch(evidenceRoundOptions, rows => {
  if (evidence.jobId && !rows.some(row => row.value === evidence.jobId)) {
    Object.assign(evidence, emptyEvidence)
    evidenceBasis.value = { ...emptyBasis }
  }
})
watch(() => current.value?.evidence, rows => {
  if (!rows?.some(row => row.id === basisDetail.value?.id && row.basisAvailable)) basisDetail.value = undefined
  if (!rows?.some(row => row.id === backfillTarget.value && row.canAttachBasis)) {
    backfillTarget.value = undefined
    backfillBasis.value = { ...emptyBasis }
  }
})
useRealtimeTopic(
  () => {
    const id = current.value?.id
    return id && /^[0-9a-f]{32}$/.test(id) ? [`delivery:${id}`, 'queue'] : ['bots:overview', 'queue']
  },
  () => {
    if (!busy.value && !loading.value) void reload(true)
    if (active.value || unresolvedSend.value) {
      if (!busy.value && !roundRead && currentRound.value) void loadRound()
    }
  },
)
// An update may arrive while the original send is still being acknowledged.
watch([active, unresolvedSend], ([running, uncertain], _, cleanup) => {
  if (!running && !uncertain) return
  const timer = window.setInterval(() => {
    if (!busy.value && !loading.value && !document.hidden) void reload(true)
  }, 5000)
  cleanup(() => window.clearInterval(timer))
})
onUnmounted(() => {
  visit.abort()
  viewRead?.abort()
  roundRead?.abort()
})

async function operate(action: (signal: AbortSignal) => Promise<void>, refresh = true) {
  if (busy.value) return
  const signal = visit.signal
  busy.value = true
  failure.value = ''
  status.value = ''
  try {
    await action(signal)
    if (refresh && !signal.aborted) await reload(true)
  } catch (cause) {
    if (!signal.aborted) {
      failure.value = errorMessage(cause)
      await nextTick()
      if (!signal.aborted) alert.value?.scrollIntoView({ block: 'nearest' })
      if (!unresolvedSend.value) status.value = ''
      if (refresh) await reload(true)
    }
  } finally { if (!signal.aborted) busy.value = false }
}

function command(body: object) {
  const task = current.value
  if (!task) return Promise.resolve()
  return deliveryCommand(task.id, { version: task.version, ...body })
}

function refreshDraftOptions() {
  const form = draftForm.value
  if (!form) return
  void operate(async signal => {
    const bots = await getBotCatalog(signal)
    if (!signal.aborted && draftForm.value === form) {
      draftForm.value = { ...form, bots }
      status.value = '已刷新 Bot 和工程列表。'
    }
  }, false)
}

function openDraft(mode: 'create' | 'revise' | 'copy', inspectionItems?: string[], repair?: RepairItem[]) {
  const specId = props.specId ?? current.value?.source.specId
  const task = current.value
  if (!specId || dshReadOnlyView.value || (mode === 'revise' && !canRevise.value) ||
      (mode === 'copy' && (!task || task.trash || task.copyReason))) return
  const copy = mode === 'copy' && task ? { id: task.id, version: task.version, draft: task.scope?.draft, team: task.team } : undefined
  const revision = mode === 'revise' && task ? { version: task.version, draft: task.scope?.draft } : undefined
  void operate(async (signal) => {
    const [data, bots] = await Promise.all([getDeliverySource(specId, signal), getBotCatalog(signal)])
    if (signal.aborted) return
    if (repair && task?.source.version !== data.source.version) throw new Error('采用的 Spec 已变化，请重新验收后再处理问题。')
    if (!data.items.length) throw new Error('当前采用版本缺少带编号的验收项。')
    let teamRound: ActiveTeamRoundOption | null = null
    if (mode !== 'revise') {
      try {
        const lt = await localTeam(specId, undefined, signal)
        if (lt.configured && lt.value?.state === 'found' && lt.value.spec?.id && lt.projectId) {
          const td = await teamDetail(lt.value.spec.id, undefined, signal)
          const r = td.value.round
          if (r?.active && td.value.permissions.includes('report')) {
            teamRound = {
              projectId: lt.projectId,
              teamSpecId: lt.value.spec.id,
              roundId: r.id,
              goalVersion: r.goal.version,
              accountId: td.accountId ?? lt.accountId,
              steps: r.goal.value.steps.map(step => ({
                id: step.id,
                title: step.title,
                repository: step.repository,
                assignee: step.assignee,
                items: r.goal.value.items.filter(item => item.step === step.id && !r.goal.value.exclusions.some(x => x.id === item.id)).map(item => item.id),
              })),
            }
          }
        }
      } catch {
        teamRound = null
      }
    }
    if (signal.aborted) return
    if (copy?.team && !teamRound) throw new Error('请连接团队服务，核对可接续的当前轮次和步骤。')
    const lockedItems = revision && task?.teamBinding?.mode === 'teamBound'
      ? task.teamBinding.lockedItemIds ?? task.scope?.items.map(item => item.id) : undefined
    if (repair && revision?.draft && task?.frozen?.baselineOnly) {
      revision.draft = { ...revision.draft, implement: { ...revision.draft.implement, base: task.frozen.baseline } }
    }
    draftPurpose.value = repair ? 'fix' : inspectionItems ? 'verify' : revision?.draft?.purpose ?? copy?.draft?.purpose ?? 'implement'
    draftForm.value = { data, bots, revision, copy, teamRound, inspectionItems, repair, lockedItems, requestId: deliveryRequestId() }
    if (inspectionItems) emit('draftOpened')
  }, false)
}

function saveDraft(draft: DeliveryDraft, teamBinding?: Record<string, unknown>, start = false) {
  const form = draftForm.value, task = current.value
  if (!form || (form.revision && !task)) return
  void operate(async signal => {
    const saved = form.revision
      ? await deliveryCommand<DeliveryView>(task!.id, { action: 'revise', version: form.revision.version, specVersion: form.data.source.version, draft })
      : await createDelivery(form.requestId, form.data.source.specId, form.data.source.version, draft, {
          teamBinding, copiedFrom: form.copy && { id: form.copy.id, version: form.copy.version },
        })
    if (signal.aborted) return
    draftForm.value = undefined
    if (!form.revision) {
      await openTask(saved.id)
      await nextTick()
      if (selected.value !== saved.id || visit.signal.aborted) return
      // The route change starts a new visit. Only the original click may start this exact saved version.
      if (start) quickStart(saved)
    } else {
      view.value = saved
      preview.value = undefined
      if (start) await launch(saved, signal)
      else status.value = '已保存新修订，原记录和回执仍可查阅。'
    }
  })
}

async function launch(task: DeliveryView, signal: AbortSignal, ids?: string[], repairNote?: string) {
  const scope = task.scope
  if (!scope || signal.aborted || task.id !== selected.value) return
  const purpose = scope.draft.purpose
  const edit = !!repairNote || (!ids && (purpose === 'implement' || purpose === 'fix' || !purpose))
  const inspect = purpose === 'analyze' ? undefined : ids ?? scope.items.map(item => item.id)
  let latest = task
  if ((edit || purpose === 'verify') && !latest.candidate?.created) {
    status.value = '正在准备隔离工作区…'
    latest = await deliveryCommand<DeliveryView>(task.id, { action: 'workspace', version: latest.version })
    if (signal.aborted) return
  }
  if (purpose === 'verify' && !latest.frozen) {
    status.value = '正在锁定验收版本…'
    latest = await deliveryCommand<DeliveryView>(task.id, { action: 'freeze', version: latest.version })
    if (signal.aborted) return
  }
  status.value = '正在核对任务范围…'
  const prepared = await deliveryCommand<DeliveryPreview>(task.id, {
    action: 'prepare', version: latest.version, requestId: deliveryRequestId(),
    input: { role: 'implement', edit, inspect, note: repairNote ?? scope.draft.note ?? '', includeSpec: false, materials: [] },
  })
  if (signal.aborted) return
  if (edit || prepared.plan.round.edit) {
    preview.value = prepared
    status.value = ''
    return
  }
  await submitRound(task.id, prepared, signal)
}

function quickStart(task: DeliveryView, ids?: string[], repairNote?: string) {
  if (preview.value || active.value || mandateOccupied.value || unresolvedSend.value || (ids && !ids.length)) return
  void operate(signal => launch(task, signal, ids, repairNote))
}

function repairItems(items: RepairItem[]) {
  const task = current.value
  if (!task?.scope || !items.length) return
  if (task.scope.draft.purpose === 'verify' || task.status === 'returned') openDraft('revise', undefined, items)
  else quickStart(task, items.map(item => item.id), suggestedRepair(items))
}

function saveObservation(itemId: string, environment: string, observation: string, passed: boolean) {
  const task = current.value, frozenId = frozen.value?.version.id
  if (!task || !frozenId || !available.value || !environment || !observation) return
  const input: EvidenceInput = {
    itemId, jobId: frozenId, environment, observation, outcome: passed ? 'passed' : 'failed',
    method: '人工体验 · ' + itemId,
  }
  void operate(async signal => {
    await deliveryCommand(task.id, { version: task.version, action: 'evidence', frozenId, input,
      basis: { kind: 'manualObservation', text: observation } })
    if (!signal.aborted) status.value = '已记录 ' + itemId + ' 的体验结果。'
  })
}

async function showAcceptance(itemId?: string) {
  const section = acceptance.value
  if (!section) return
  section.open = true
  evidenceConflict.value = ''
  if (itemId && evidence.itemId !== itemId) {
    if (evidence.observation || evidenceBasis.value.text || evidenceBasis.value.reference
      || evidence.method || evidence.environment || evidence.outcome !== emptyEvidence.outcome) {
      evidenceConflict.value = evidence.itemId ? '请先处理正在填写的 ' + evidence.itemId + ' 凭证。' : '请先处理正在填写的凭证。'
    } else {
      evidence.itemId = itemId
      const match = evidenceRounds.value.findLast(r => r.inspect?.includes(itemId))
      evidence.jobId = match?.job?.id ?? evidenceRoundOptions.value.at(-1)?.value ?? ''
      evidenceBasis.value.kind = 'commandOutput'
      if (!ciVerify.value.ciRef && !ciVerify.value.observation) {
        ciVerify.value.itemId = itemId
        ciVerify.value.jobId = evidence.jobId
      }
    }
  }
  await nextTick()
  if (section !== acceptance.value) return
  const selector = itemId ? '[name="method"]' : reviewTargetJobId.value && !canPass.value ? '#delivery-review-form'
    : isTeamBound.value ? '#delivery-team-upload' : '#delivery-decision'
  const target = section.querySelector<HTMLElement>(selector) ?? section.querySelector<HTMLElement>('#delivery-acceptance-heading') ?? section
  expandParents(target)
  const form = itemId && target.closest('form')
  if (form) {
    form.scrollIntoView({ block: 'start' })
    target.focus({ preventScroll: true })
  } else reveal(target, 'center')
}

function refreshTeamDraftPreview() {
  const task = current.value, freeze = frozen.value
  if (!task || !freeze || !isTeamBound.value) return
  void operate(async () => {
    teamDraftPreview.value = await teamPreviewDeliveryDraft(task.id, freeze.version.id, {
      includePatch: teamIncludePatch.value,
      excludedLogIds: teamExcludedLogs.value,
    })
  }, false)
}

function submitTeamDraft(saveOnly = false) {
  const task = current.value, freeze = frozen.value
  if (!task || !freeze || !isTeamBound.value) return
  void operate(async () => {
    const res = await teamSubmitDeliveryDraft(task.id, freeze.version.id, {
      summary: teamReportSummary.value.trim() || undefined,
      state: teamReportState.value,
      includePatch: teamIncludePatch.value,
      excludedLogIds: teamExcludedLogs.value,
      saveOnly,
    })
    teamDraftPreview.value = res.preview
    status.value = `团队报告已${res.pending.state === 'accepted' ? '受理' : '入队（' + res.pending.state + '）'} · 操作 ${res.operationId}`
  })
}

function rebindTeamGoal() {
  const task = current.value
  if (!task) return
  void operate(async () => {
    await teamRebindDeliveryGoal(task.id)
    status.value = '已重绑至团队最新目标版本并重建团队 bindingId。'
  })
}

function exitTeamReadOnly() {
  const task = current.value
  if (!task) return
  void operate(async () => {
    await teamExitDeliveryReadOnly(task.id)
    status.value = '已退出团队自驱并保留本机只读参考（不转为单机验收）。'
  })
}

function prepare() {
  const task = current.value
  if (!task) return
  void operate(async (signal) => {
    const result = await deliveryCommand<DeliveryPreview>(task.id, {
      action: 'prepare', version: task.version, requestId: deliveryRequestId(),
      input: { ...roundInput, edit: roundInput.role === 'implement' && roundInput.edit,
        materials: roundInput.materials.split('\n').map(path => path.trim()).filter(Boolean) },
    })
    if (!signal.aborted) preview.value = result
  })
}

async function submitRound(id: string, approved: DeliveryPreview, signal: AbortSignal) {
  try {
    await sendDelivery(id, approved)
    if (!signal.aborted) status.value = '任务已提交。'
  } catch (cause) {
    if (!signal.aborted && (!(cause instanceof ApiError) || cause.status === 0 || cause.status >= 500)) {
      unresolvedSend.value = approved.requestId
      status.value = '正在核对原请求，请勿重复发送。'
    }
    throw cause
  } finally { if (!signal.aborted) preview.value = undefined }
}

function dispatch() {
  const task = current.value, approved = preview.value
  if (!task || !approved) return
  void operate(signal => submitRound(task.id, approved, signal))
}

function reconcile(requestId: string, stop = false) {
  const task = current.value
  if (!task) return
  void operate(async (signal) => {
    const result = await reconcileDelivery(task.id, requestId, stop)
    if (signal.aborted) return
    preview.value = undefined
    if (unresolvedSend.value === requestId) unresolvedSend.value = ''
    status.value = result.state === 'notAccepted' ? '原请求未落入 YSS 作业，授权已关闭。'
      : result.state === 'stopPending' ? '已提交停止，请按原轮核对结果。' : '已回查原作业。'
  })
}

function recoverPreview(requestId: string) {
  const task = current.value
  if (task) void operate(async (signal) => {
    const result = await getDeliveryPreview(task.id, requestId, signal)
    if (!signal.aborted) preview.value = result
  }, false)
}

function saveEvidence() {
  const frozenId = frozen.value?.version.id
  if (!frozenId) return
  const basis = evidence.outcome !== 'notRun' && evidenceBasis.value.text.trim() ? { ...evidenceBasis.value } : null
  void operate(async (signal) => {
    await command({ action: 'evidence', frozenId, input: { ...evidence }, basis })
    if (signal.aborted) return
    Object.assign(evidence, emptyEvidence)
    evidenceBasis.value = { ...emptyBasis }
    status.value = '已保存本版候选的逐项凭证。'
    reveal(heading.value)
  })
}

function submitCiVerification() {
  const frozenId = frozen.value?.version.id
  const form = ciVerify.value
  const itemId = form.itemId || evidenceItemOptions.value[0]?.value || ''
  const jobId = form.jobId || evidenceRoundOptions.value[0]?.value || frozenId || ''
  if (!frozenId || !itemId || !jobId || !form.ciRef.trim()) return
  void operate(async (signal) => {
    await command({
      action: 'verifyCi',
      frozenId,
      itemId,
      jobId,
      platform: form.platform,
      ciRef: form.ciRef.trim(),
      ...(form.observation.trim() ? { observation: form.observation.trim() } : {}),
    })
    if (signal.aborted) return
    ciVerify.value = { ...form, ciRef: '', observation: '' }
    status.value = '已完成远端 CI 提交树核验并记入验收凭证（未核实项自动标为「待核实」）。'
    reveal(heading.value)
  })
}

function exportFrozenPatch(mode: 'download' | 'copy' | 'cli') {
  const task = current.value
  const target = displayedFreeze.value
  if (!task || !target) return
  const hasPassed = (task.receipts ?? []).some(r => r.frozen.id === target.version.id && r.passed)
  if (mode === 'cli') {
    const dataDirFlag =
      !dshReadOnlyView.value && nodeSession.value?.dataDir && nodeSession.value.isDefaultDataDir === false
        ? ` ${formatCliDataDirFlag(nodeSession.value.dataDir)}`
        : ''
    const cmd = `yss workbench${dataDirFlag} delivery-frozen --delivery-id ${task.id} --version-id ${target.version.id}${hasPassed ? ' --require-passed' : ''} --patch`
    void navigator.clipboard?.writeText(cmd).then(() => {
      status.value = '已复制 CLI 无损补丁取件命令（可直接管道给 git apply）。'
    }).catch(() => {
      status.value = cmd
    })
    return
  }
  void operate(async (signal) => {
    const result = await getDeliveryFrozenPatch(task.id, target.version.id, false, signal)
    if (signal.aborted) return
    if (mode === 'copy') {
      await navigator.clipboard?.writeText(result.patch)
      status.value = result.lossless
        ? `已复制无损补丁（${result.byteLength} 字节，tree ${result.losslessTreeOid?.slice(0, 10) ?? '-'}）。`
        : '已复制历史冻结差异文本（旧版本未保存无损补丁）。'
      return
    }
    const blob = new Blob([result.patch], { type: 'text/x-diff;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `delivery-${task.id.slice(0, 8)}-${target.version.digest.slice(0, 10)}.patch`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
    status.value = result.lossless
      ? `已导出无损 .patch 补丁文件（${result.byteLength} 字节）。`
      : '已导出历史冻结差异 .patch 文件（旧版本未保存无损补丁）。'
  }, false)
}

function toggleBackfill(evidenceId: string) {
  backfillTarget.value = backfillTarget.value === evidenceId ? undefined : evidenceId
  backfillBasis.value = { ...emptyBasis }
}

function attachEvidence() {
  const evidenceId = backfillTarget.value
  if (!evidenceId) return
  void operate(async (signal) => {
    await command({ action: 'attachEvidence', evidenceId, basis: { ...backfillBasis.value } })
    if (signal.aborted) return
    backfillTarget.value = undefined
    backfillBasis.value = { ...emptyBasis }
    status.value = '已为原回执补录凭证。'
  })
}

function showEvidence(evidenceId: string, fromReport = false) {
  const task = current.value
  if (!task) return
  if (basisDetail.value?.id === evidenceId) {
    if (fromReport && basisHeading.value) {
      expandParents(basisHeading.value)
      reveal(basisHeading.value, 'center')
      return
    }
    basisDetail.value = undefined
    return
  }
  basisDetail.value = undefined
  void operate(async (signal) => {
    const result = await getDeliveryEvidence(task.id, evidenceId, signal)
    if (signal.aborted) return
    basisDetail.value = result
    await nextTick()
    if (basisHeading.value) expandParents(basisHeading.value)
    basisHeading.value?.focus()
  }, false)
}

let focusedEvidence = ''
watch([() => route.query.evidence, () => current.value?.id, () => frozen.value?.version.id], ([id, task, version]) => {
  if (route.query.from !== 'progress-pilot' || typeof id !== 'string' || !task || !version) return
  const key = [task, version, id].join(':')
  if (key === focusedEvidence || !current.value?.evidence?.some(proof => proof.id === id && proof.frozenId === version)) return
  focusedEvidence = key
  showEvidence(id)
}, { flush: 'post' })

function recordReview() {
  if (!frozen.value || !reviewTargetJobId.value) return
  void operate(async (signal) => {
    await command({ action: 'review', frozenId: frozen.value?.version.id, jobId: reviewTargetJobId.value, clear: reviewClear.value, basis: reviewBasis.value })
    if (signal.aborted) return
    reviewBasis.value = ''
    status.value = '已记录本版候选的只读核对结论。'
  })
}

function decide(saved?: DeliveryAcceptanceRequest) {
  const task = current.value, specId = props.specId, candidate = frozen.value
  if (!task || !specId || !candidate || !available.value || viewingHistory.value || currentReceipt.value
    || (pendingDecision.value && pendingDecision.value.requestId !== saved?.requestId)
    || (saved && (saved.state !== 'prepared' || saved.frozenId !== candidate.version.id))) return
  const fields = {
    requestId: saved?.requestId ?? deliveryRequestId(), specId, frozenId: candidate.version.id,
    passed: saved?.passed ?? decision.passed, reason: (saved?.reason ?? decision.reason).trim(),
  }
  if (!fields.reason || (fields.passed && !canPass.value)) return
  void operate(async signal => {
    if (!saved) await prepareAcceptance(task.id, fields)
    if (signal.aborted) return
    try {
      await deliveryCommand(task.id, { action: 'decide', version: task.version, ...fields })
      if (!signal.aborted) status.value = '验收回执已写入原 Spec 的任务记录。'
    } catch (cause) {
      if (!signal.aborted) status.value = '请核对原验收请求与回执。'
      throw cause
    }
  })
}

async function switchToCurrentCandidate() {
  const id = current.value?.id
  if (!id || !await reload(true) || current.value?.id !== id || !frozen.value) return
  history.value = undefined
  requestedFrozenError.value = ''
  if (route.query.frozen) {
    const query = { ...route.query }
    delete query.frozen
    delete query.request
    lastFocus = ''
    await router.replace({ path: route.path, query })
  }
  await nextTick()
  focusSource()
}

function createWorkspace() {
  void operate(async (signal) => {
    await command({ action: 'workspace' })
    if (!signal.aborted) status.value = '已从所选提交创建本机候选分支和独立工作区。'
  })
}

function freezeCandidate() {
  void operate(async (signal) => {
    await command({ action: 'freeze', manualBasis: manualBasis.value })
    if (signal.aborted) return
    history.value = undefined
    status.value = '差异已冻结。'
  })
}

function manage(item: DeliverySummary | DeliveryView, action: ManageAction) {
  if (dshReadOnlyView.value || busy.value) return
  if (action === 'revise' || action === 'copy') {
    if (current.value?.id === item.id) return openDraft(action)
    pendingEdit.value = { id: item.id, version: item.version, action }
    void openTask(item.id)
    return
  }
  void operate(async signal => {
    await deliveryCommand(item.id, { action, version: item.version, ...(action === 'trash' && { end: item.needsEnd }) })
    if (signal.aborted) return
    status.value = action === 'restore' ? '已恢复任务。' : action === 'trash' ? '任务已移入回收站。' : '已提交取消请求。'
    if (action === 'trash' && selected.value) {
      if (props.embedded) localSelected.value = ''
      else await router.replace(listLink.value)
    }
  })
}

watch(current, task => {
  if (!task) return
  if (task.trash) {
    preview.value = undefined
    backfillTarget.value = undefined
    bin.value = true
  }
  const queued = pendingEdit.value
  pendingEdit.value = undefined
  if (queued && queued.id === task.id) {
    if (queued.version !== task.version) failure.value = '任务已变化，请核对当前修订。'
    else openDraft(queued.action)
  } else if (!props.embedded && props.specId && ['revise', 'copy'].includes(String(route.query.manage))) {
    const action = route.query.manage
    void router.replace({ query: { ...route.query, manage: undefined } })
    if (action === 'copy' || action === 'revise') openDraft(action)
  }
})

function openNativeDshSession(sessionId: string) {
  const specId = current.value?.source.specId
  if (!specId || !sessionId) return
  void operate(async (signal) => {
    await apiRequest('/api/dsh-view/handoff', { body: { specId, sessionId }, signal })
    if (!signal.aborted) status.value = '已请求在 DSH 中打开匹配的原生会话。'
  }, false)
}

function itemOutcome(itemId: string) {
  const rows = current.value?.evidence?.filter(row => row.input.itemId === itemId && row.frozenId === frozen.value?.version.id)
  if (rows?.some(row => row.effectiveOutcome === 'failed')) return 'failed'
  if (current.value?.acceptanceBasis && !current.value.acceptanceBasis.missing.some(item => item.id === itemId)) return 'passed'
  const outcome = rows?.at(-1)?.effectiveOutcome
  return outcome === 'notRun' ? outcome : 'unverified'
}

function receiptEvidence(receipt: DeliveryReceipt) {
  return current.value?.evidence?.filter(row => row.frozenId === receipt.frozen.id && receipt.evidenceIds.includes(row.id)) ?? []
}

function focusOriginalRequest(requestId: string) {
  const target = document.getElementById('delivery-original-request-' + requestId)
  if (target) expandParents(target)
  target?.scrollIntoView({ block: 'center' })
  target?.focus({ preventScroll: true })
}
function openRound(id: string) {
  if (records.value) records.value.open = true
  focusRound = id
  if (currentRound.value === id) {
    if (round.value) revealRound()
    else if (!roundRead) void loadRound()
    return
  }
  return router.push({ query: { ...route.query, deliveryRound: id }, replace: fromOverview.value })
}
function showFrozen(id: string) {
  lastFocus = ''
  void router.replace({ path: route.path, query: { ...route.query, frozen: id, request: undefined } })
}

const { distillBusy, distillRun, distillNotice, distillError, startDistill, stopDistill } =
  useMemoryDistill('delivery', () => current.value?.id)
</script>

<template>
  <section class="delivery-panel" aria-label="Bot 工程任务">
    <header class="delivery-top">
      <div>
        <template v-if="!draftForm">
          <button v-if="embedded && selected" type="button" class="delivery-back" @click="localSelected = ''">
            <ArrowLeft />全部 Bot 工程任务
          </button>
          <a v-else-if="!embedded && route.query.from === overviewOrigin" :href="router.resolve('/bots').href" class="delivery-back"
            @click.exact.prevent="returnToBotOverview(router)"><ArrowLeft />返回总览</a>
          <RouterLink v-else-if="!embedded && selected" :to="listLink" class="delivery-back"><ArrowLeft />全部 Bot 工程任务</RouterLink>
          <RouterLink v-else-if="!embedded && !specId" to="/bots" class="delivery-back"><ArrowLeft />返回 Bot 工作区</RouterLink>
        </template>
        <h2 ref="heading" tabindex="-1">{{ panelTitle }}</h2>
      </div>
      <div v-if="!draftForm && !dshReadOnlyView" class="inline-actions">
        <Button v-if="!selected" variant="outline" size="sm" :disabled="busy" @click="bin = !bin">
          {{ bin ? '返回任务' : '回收站 ' + deleted.length }}
        </Button>
        <Button type="button" variant="outline" size="sm" :disabled="loading || busy" aria-label="刷新记录" title="刷新记录" @click="reload()">
          <RefreshCw aria-hidden="true" /><span class="refresh-caption">刷新记录</span>
        </Button>
        <Button v-if="!selected && specId && !bin && !dshReadOnlyView" type="button" size="sm" :disabled="busy" @click="openDraft('create')">
          <Plus aria-hidden="true" />创建 Bot 任务
        </Button>
      </div>
    </header>
    <p v-if="dshReadOnlyView" class="notice">当前为只读视图。可在「规则与验收」查阅条款与版本差异，请从桌面工作台打开工程任务。</p>
    <p v-if="failure" ref="alert" role="alert" class="notice error">{{ failure }}</p>
    <p v-if="status || (loading && !current)" role="status" class="delivery-feedback">{{ status || (loading && !current ? '正在读取记录…' : '') }}</p>
    <DeliveryDraftForm v-if="draftForm" v-model:purpose="draftPurpose" :title="draftForm.data.source.title"
      :inspection-items="draftForm.inspectionItems" :locked-items="draftForm.lockedItems" :repair="draftForm.repair"
      :source-items="draftForm.data.items" :catalog="draftForm.bots"
      :initial="draftForm.revision?.draft || draftForm.copy?.draft" :copy="!!draftForm.copy" :require-team="draftForm.copy?.team"
      :previous-version="current?.source.version" :target-version="draftForm.data.source.version" :team-round="draftForm.teamRound" :busy="busy" @refresh-options="refreshDraftOptions" @save="saveDraft" @cancel="draftForm = undefined; status = ''; failure = ''" />
    <div v-if="bin && !selected && !draftForm" class="inline-actions">
      <select v-model="projectFilter" aria-label="筛选工程"><option value="">全部工程</option><option v-for="[id, name] in projects" :key="id" :value="id">{{ name }}</option></select>
      <select v-if="!specId" v-model="specFilter" aria-label="筛选规格"><option value="">全部规格</option><option v-for="[id, name] in specs" :key="id" :value="id">{{ name }}</option></select>
      <small>恢复任务不会重新派发。历史记录和候选代码保留。</small>
    </div>
    <ul v-if="!selected && !draftForm && list.length" v-scroll-edges class="delivery-list delivery-tasks delivery-list-scroll workbench-scroll scroll-fade-y">
      <li v-for="item in list" :key="item.id">
        <component :is="embedded ? 'button' : RouterLink" class="delivery-task"
          v-bind="embedded ? { type: 'button' } : { to: specId ? specLink(specId, item.id) : { name: 'bot-deliveries', params: { deliveryId: item.id } } }"
          @click="embedded && (localSelected = item.id)">
          <span class="task-copy">
            <strong>{{ item.goal || item.title }}</strong>
            <small>{{ item.projectName }} · 修订 {{ item.revision }} · {{ item.itemsCount }} 项验收
              <template v-if="item.diskDelta"> · 磁盘材料待核对</template>
              <template v-if="item.delta && item.delta.kind !== 'same'"> · {{ item.delta.kind === 'unknown' ? '版本待核实' : '旧版规格' }} · {{ item.delta.from.slice(0,10) }} → {{ item.delta.to.slice(0,10) }}</template>
              <template v-if="item.trash"> · 已移入回收站 {{ dateLabel(item.trash.at) }}</template>
            </small>
            <small>
              {{ item.purpose ? deliveryPurposes[item.purpose] : '工程任务' }}
              <template v-if="!specId && item.title !== item.goal && item.goal"> · {{ item.title }}</template>
              <template v-if="item.createdAt"> · {{ dateLabel(item.createdAt) }}</template>
            </small>
          </span>
          <Badge variant="secondary">{{ deliveryStatusLabel(item.status) }}</Badge>
          <ChevronRight class="delivery-chevron" />
        </component>
        <DeliveryManagementActions :key="item.version" :item="item" :goal="item.goal || item.title" :busy="busy" @action="manage(item, $event)" />
      </li>
    </ul>
    <p v-else-if="!selected && !draftForm && !loading && !failure && !dshReadOnlyView" class="muted">{{ bin ? '没有符合条件的已删除任务。' : specId ? '该 Spec 暂无 Bot 任务。' : '从已采用的 Spec 创建 Bot 任务。' }}</p>
    <template v-if="current && !draftForm">
      <div class="delivery-meta delivery-source">
        <span v-if="specId">{{ current.source.title }}</span>
        <RouterLink v-else :to="originalSpecLink(current)" :replace="fromOverview">{{ current.source.title }} · 原 Spec 验收</RouterLink>
        <Badge variant="secondary">{{ preview ? '待确认' : deliveryActions.label.value }}</Badge>
        <Badge v-if="isLocalOnly" variant="outline">仅本机演练 · 不计入团队进度</Badge>
        <Badge v-if="isTeamBound && current.teamBinding" variant="outline">
          团队步骤 {{ current.teamBinding.stepId }} · {{ current.teamBinding.bindingState || 'bound' }}
        </Badge>
        <span v-if="current.scope">修订 {{ current.scope.revision }}</span>
        <span>任务来源 <code :title="current.source.version">{{ current.source.version.slice(0, 12) }}</code></span>
        <span v-if="current.delta?.to && current.delta.to !== current.source.version">→ 已采用 <code :title="current.delta.to">{{ current.delta.to.slice(0, 12) }}</code></span>
        <span v-if="current.diskDelta">磁盘材料待核对</span>
      </div>
      <p v-if="current.trash" class="notice">任务已移入回收站 · {{ dateLabel(current.trash.at) }} · 仅可查阅和恢复</p>
      <DeliveryManagementActions v-if="!viewingHistory" :key="current.id + current.version" :item="current"
        :goal="current.scope?.draft.goal || current.source.title" :busy="busy || !!unresolvedSend" @action="manage(current, $event)" />
      <details v-if="current.revisions?.length || current.related?.length" class="delivery-fold">
        <summary>修订历史与关联任务</summary>
        <p v-for="rev in current.revisions" :key="rev.revision">修订 {{ rev.revision }} · {{ rev.projectName }} · {{ rev.goal }} · {{ rev.sourceVersion?.slice(0, 12) || '历史依据不足' }}
          {{ rev.changes?.join('、') }} {{ rev.candidateMissing ? '候选工作区已缺失，仍可查阅冻结凭证。' : '' }}</p>
        <Button v-for="link in current.related" :key="link.id" variant="link" @click="openTask(link.id)">{{ link.original ? '来源' : '接续' }} · {{ link.goal }} {{ link.trashed ? '（已移入回收站）' : '' }}</Button>
      </details>
      <div v-if="!current.trash && !dshReadOnlyView && isTeamBound && current.teamBinding?.bindingState === 'drifted'" class="delivery-inset" role="status">
        <p><strong>团队目标已漂移：</strong>{{ current.teamBinding.driftReason || '请核对团队最新目标后再处置。' }}</p>
        <div class="inline-actions">
          <Button v-if="!current.teamBinding.driftSpecChanged" type="button" size="sm" :disabled="busy" @click="rebindTeamGoal">核对并重绑新版目标</Button>
          <Button type="button" size="sm" variant="outline" :disabled="busy" @click="exitTeamReadOnly">退出自驱保留本机只读</Button>
        </div>
      </div>
      <p v-if="current.blocked" role="status" class="notice">{{ current.blocked }}</p>
      <p v-if="current.candidate?.missing" role="status" class="notice">原候选工作区已不可访问。已冻结的差异与凭证可继续查阅。</p>
      <DeliveryChecklist v-if="current.scope && !viewingHistory && !current.trash && !dshReadOnlyView" v-show="!preview" :key="current.id + '-' + current.scope.revision"
        :task="current" :busy="busy" :active="!!active" :can-pass="canPass"
        :available="available && !mandateOccupied && !unresolvedSend && !pendingDecision && !currentReceipt"
        :previewing="!!preview" :can-revise="!!canRevise"
        @start="quickStart(current, $event)" @repair="repairItems" @stop="reconcile($event, true)" @round="openRound"
        @recover="recoverPreview" @record="showAcceptance" @evidence="showEvidence($event, true)" @observe="saveObservation" @revise="openDraft('revise')" @verify-existing="openDraft('revise', current.scope.items.map(item => item.id))"
        @review="Object.assign(roundInput, emptyRound, { role: 'review' }); prepare()" />
      <section v-if="preview" class="delivery-section delivery-preview" ref="approval" aria-label="派发预览" tabindex="-1">
        <div>
          <h3>{{ preview.plan.round.edit ? '确认本次编辑' : '确认只读核对' }} · {{ preview.plan.project.name }}</h3>
          <p class="muted">{{ preview.plan.round.edit ? '批准后，Bot 可以修改隔离工作区内的候选代码。' : '本轮仅允许读取，不修改源码。' }}</p>
        </div>
        <dl class="delivery-facts">
          <dt>执行 Bot</dt><dd>{{ preview.plan.round.assistantName }}</dd>
          <dt>基线提交</dt><dd><code :title="preview.plan.baseline">{{ preview.plan.baseline.slice(0, 12) }}</code></dd>
          <dt>{{ preview.plan.round.edit ? '允许修改' : '允许读取' }}</dt>
          <dd>{{ preview.plan.paths.length ? preview.plan.paths.join('、') : '全部允许路径，仅限 Bot 获准的工程范围，受保护文件除外' }}</dd>
          <template v-if="preview.plan.inspect?.length">
            <dt>本轮验收</dt><dd>{{ preview.plan.inspect.join('、') }}</dd>
          </template>
          <template v-if="preview.plan.checks?.length">
            <dt>工程验证</dt><dd>{{ preview.plan.checks.join('、') }}</dd>
          </template>
        </dl>
        <details class="delivery-fold">
          <summary>执行环境与完整指令</summary>
          <p>{{ preview.plan.runtimeIdentity.startsWith('pi:') ? 'Pi 候选 worktree 直跑' : 'DSH ACP' }} {{ preview.plan.actualModel?.id }}</p>
          <p v-if="preview.plan.runtimeIdentity.startsWith('pi:')" class="muted">
            交付与 Mandate 轮次自动跳过全部潜在写盘扩展与外部 MCP，且工作目录隔离于独立候选 worktree（若实现助手开启默认安全沙箱则同步按安全沙箱执行）。
          </p>
          <p><code>{{ preview.plan.candidatePath || preview.plan.project.path }}</code> · <code>{{ preview.plan.baseline }}</code></p>
          <pre>{{ preview.plan.prompt }}</pre>
        </details>
        <div class="inline-actions">
          <Button type="button" size="sm" variant="outline" :disabled="busy" @click="reconcile(preview.requestId)">撤回本轮预览</Button>
          <Button type="button" size="sm" :disabled="busy" @click="dispatch">{{ preview.plan.round.edit ? '批准本轮候选编辑并发送' : '确认只读派发' }}</Button>
        </div>
      </section>
      <CandidateWorktreeCard
        v-if="current.scope"
        v-model:collapsed="scopeCollapsed"
        :current="current"
        :available="available"
        :busy="busy"
        @create-workspace="createWorkspace"
      />

      <details ref="records" class="delivery-fold"
        :open="!!currentRound || !!unresolvedSend || current.status === 'admissionPending' || current.rounds.some(r => r.job?.status === 'recoveryRequired' && !r.settledLocallyAt)">
        <summary id="delivery-rounds-heading">执行记录与手动派发 · {{ current.rounds.length }}</summary>
        <div class="delivery-section">
        <ul v-if="current.rounds.length" class="delivery-list">
          <li v-for="item in [...current.rounds].reverse()" :id="'delivery-original-request-' + item.requestId" :key="item.id" tabindex="-1">
            <small v-if="item.requestId === requestedRequest">原请求 <code>{{ item.requestId }}</code></small>
            <span>{{ item.role === 'review' ? '独立核对' : item.edit ? '候选编辑' : item.inspect ? '验收检查' : '实现核对' }} · 修订 {{ item.revision }}<span v-if="item.job?.assistant"> · {{ item.job.assistant }}</span></span>
            <Badge variant="secondary">{{ item.withdrawn ? '原请求已关闭' : item.job ? jobLabels[item.job.status] || item.job.status : unresolvedSend === item.requestId || current.status === 'admissionPending' ? '受理待核对' : '待发送预览' }}</Badge>
            <small v-if="item.job?.startedAt">ACP 已确认接收</small>
            <small v-else-if="item.job?.dispatchUncertain">ACP 受理待核对</small>
            <small v-if="item.settledLocallyAt">本机工程访问已关闭</small>
            <Button v-if="item.job && item.readable" type="button" variant="ghost" size="sm" @click="openRound(item.id)">查看原轮</Button>
            <small v-if="!item.readable">原轮所关联的工程已不可访问</small>
            <template v-if="!current.trash && !dshReadOnlyView && !viewingHistory && current.status !== 'canceling'">
              <Button v-if="available && item.revision === current.scope?.revision && item.readable && !item.job && !item.withdrawn && !preview && !unresolvedSend" type="button" variant="outline" size="sm" :disabled="busy" @click="recoverPreview(item.requestId)">恢复预览</Button>
              <Button v-if="!item.withdrawn && !preview && ((!item.job && (current.status !== 'running' || item.requestId === unresolvedSend))
                || (item.job?.status === 'recoveryRequired' && !item.settledLocallyAt))" type="button" variant="outline" size="sm" :disabled="busy" @click="reconcile(item.requestId)">核对原请求并关闭未决授权</Button>
              <Button v-if="item.job && !finishedJobs.includes(item.job.status)" type="button" variant="outline" size="sm" :disabled="busy" @click="reconcile(item.requestId, true)">{{ item.stopRequested ? '核对并重试停止' : '停止原轮' }}</Button>
              <Button v-if="item.job?.status === 'recoveryRequired' && !item.settledLocallyAt" type="button" variant="outline" size="sm" :disabled="busy" @click="reconcile(item.requestId, true)">终止遗留 ACP 进程并核对</Button>
            </template>
            <p v-if="item.job?.error" class="muted">{{ item.job.error.message }}</p>
          </li>
        </ul>
        <p v-if="requestedRequest && !current.rounds.some(item => item.requestId === requestedRequest)
          && !current.acceptanceRequests?.some(item => item.requestId === requestedRequest)
          && !current.receipts?.some(item => item.requestId === requestedRequest)" class="muted" role="status">原请求已结束或不可读取，可核对当前任务记录。</p>
        <section v-if="round" class="delivery-inset" aria-label="原 Bot 轮次">
          <div class="delivery-heading"><h4 id="delivery-original-round-heading" tabindex="-1">原 Bot 轮次</h4>
            <Button type="button" size="sm" variant="ghost" @click="router.replace({ query: { ...route.query, deliveryRound: null } })">收起原轮</Button>
          </div>
          <p><code>{{ round.job.id }}</code> · {{ jobLabels[round.job.status] || round.job.status }}</p>
          <p v-if="round.sessionAvailable">
            会话 <code>{{ round.sessionId }}</code>
            <Button v-if="dshWorkbenchView && round.sessionId" type="button" size="sm" variant="outline" :disabled="busy"
              @click="openNativeDshSession(round.sessionId)">在 DSH 中打开原生会话</Button>
          </p>
          <p v-else class="muted">原 ACP 会话当前不可访问。下方保留已记录的回报。</p>
          <p v-if="round.job.error" class="notice">{{ round.job.error.message }}</p>
          <pre v-if="round.messages.items.length">{{ round.messages.items.map(item => item.text).join('') }}</pre>
          <p v-else class="muted">当前没有已记录的 Bot 回报。</p>
          <ul v-if="round.trace.steps?.length"><li v-for="step in round.trace.steps" :key="step.id">{{ step.title }} · {{ step.status }}</li></ul>
        </section>
        <form v-if="available && current.scope && !preview && !unresolvedSend" class="delivery-form" @submit.prevent="prepare">
          <label>本轮办理<SingleSelect v-model="roundInput.role" :options="roleOptions" /></label>
          <label v-if="!editLocked && roundInput.role === 'implement' && current.candidate?.created" class="delivery-check"><input v-model="roundInput.edit" type="checkbox" /> 本轮请求候选编辑</label>
          <label class="delivery-check"><input v-model="roundInput.includeSpec" type="checkbox" /> 选入采用的 Spec 全文</label>
          <label>本轮选入的工程文件<textarea v-model="roundInput.materials" rows="2" placeholder="每行一个获准的工程相对文件路径" /></label>
          <label>本轮补充指令<textarea v-model="roundInput.note" rows="2" maxlength="8000" /></label>
          <Button type="submit" variant="outline" :disabled="busy">预览本轮派发</Button>
        </form>
        </div>
      </details>

      <details v-if="current.scope && !current.trash && !dshReadOnlyView && !viewingHistory && (!editLocked || route.query.section === 'triage' || route.query.record === 'mandate')" class="delivery-fold"
        :open="mandateOccupied || route.query.record === 'mandate' || route.query.section === 'triage'">
        <summary>{{ mandateOccupied ? '自动执行中 · 查看或撤权' : '高级设置 · 自动修复与只读排查' }}</summary>
        <DeliveryAutonomyPanel :key="current.id + '-' + current.scope.revision" :delivery="current"
          @occupied="mandateOccupied = $event" @changed="reload(true)" />
      </details>

      <details v-if="current.candidate?.created || current.freezes.length || requestedFrozen" class="delivery-fold" :open="viewingHistory">
        <summary>版本与改动{{ frozen?.baselineOnly ? ' · 原提交' : '' }}</summary>
      <FreezeSnapshotActions
        v-model:manual-basis="manualBasis"
        :current="current"
        :available="available"
        :busy="busy"
        :viewing-history="viewingHistory"
        :frozen="frozen"
        :history="history"
        :displayed-freeze="displayedFreeze"
        :requested-frozen="requestedFrozen"
        :requested-frozen-error="requestedFrozenError"
        @freeze-candidate="freezeCandidate"
        @show-frozen="showFrozen"
        @switch-to-current="switchToCurrentCandidate"
        @export-patch="exportFrozenPatch"
      />

      </details>
      <details v-if="frozen || requestedFrozen || current.receipts?.length" ref="acceptance" class="delivery-fold"
        :open="viewingHistory || !!requestedRequest || !!pendingDecision || !!currentReceipt">
        <summary id="delivery-acceptance-heading">实测凭证与人工验收</summary>
        <div class="delivery-section">
        <p v-if="requestedFrozenError" class="notice" role="status">所指候选的验收区不可访问。{{ requestedFrozenError }}</p>
        <details v-if="evidenceGroups.length" class="delivery-fold" :open="viewingHistory">
          <summary>逐项凭证与缺项 · {{ evidenceGroups.length }} 项</summary>
          <ul v-if="!viewingHistory && current.acceptanceBasis?.missing.length" class="delivery-list" aria-label="缺少的验收依据">
            <li v-for="item in current.acceptanceBasis.missing" :key="item.id">{{ item.id }} · {{ item.reason }}</li>
          </ul>
          <p v-if="!viewingHistory && current.acceptanceBasis?.reviewRequired && !current.acceptanceBasis.reviewClear" class="notice">
            通过前须取得当前候选的独立只读核对回报并确认无未处理阻塞。
          </p>
          <details class="delivery-fold" v-for="item in evidenceGroups" :key="item.id">
            <summary>{{ item.id }}<span v-if="item.mandatory"> · 必验</span><template v-if="!viewingHistory"> · {{ outcomeLabels[itemOutcome(item.id)] }}</template></summary>
            <p v-if="item.text">{{ item.text }}</p>
            <ul class="delivery-list">
              <li v-for="row in visibleEvidence.filter(row => row.input.itemId === item.id)" :key="row.id">
                <span>{{ outcomeLabels[row.current ? row.effectiveOutcome : row.input.outcome] }} · {{ row.input.method }}<template v-if="!row.current"> · 历史凭证</template></span>
                <small>{{ row.checkout.name }} · {{ row.operator }} · {{ dateLabel(row.createdAt) }}</small>
                <small>轮次 {{ row.input.jobId }} · 冻结版本 {{ row.frozenId }}</small>
                <p>{{ row.input.environment }}</p><pre>{{ row.input.observation }}</pre>
                <Button v-if="row.basisAvailable && row.basisKind" type="button" variant="outline" size="sm" :disabled="busy"
                  :aria-expanded="basisDetail?.id === row.id" :aria-controls="evidenceDetailId" @click="showEvidence(row.id)">
                  查看{{ evidenceBasisLabels[row.basisKind] }}
                </Button>
              </li>
            </ul>
          </details>
        </details>
        <template v-if="available && frozen && !viewingHistory && evidenceRoundOptions.length">
          <details class="delivery-fold">
            <summary>添加验证凭证</summary>
            <form class="delivery-form evidence-form" method="post" :aria-labelledby="evidenceLabelId" @submit.prevent="saveEvidence">
              <h4 :id="evidenceLabelId">{{ evidenceItem ? evidenceItem.id + ' · ' + evidenceItem.title : '选择验收项并填写验证结果' }}</h4>
              <p v-if="evidenceConflict" class="notice" role="status">{{ evidenceConflict }}</p>
              <div class="delivery-fields evidence-target">
                <label>验收项<SingleSelect v-model="evidence.itemId" :options="evidenceItemOptions" name="itemId" aria-label="验收项" placeholder="选择验收项" required /></label>
                <label>来源轮次<SingleSelect v-model="evidence.jobId" :options="evidenceRoundOptions" name="jobId" aria-label="来源轮次" placeholder="选择原轮或自驱轮" required /></label>
                <label>验证结果<SingleSelect v-model="evidence.outcome" :options="outcomeOptions" aria-label="验证结果" name="outcome" /></label>
              </div>
              <div class="delivery-fields">
                <label>实际命令、CI 作业或人工检查方式<input v-model="evidence.method" name="method" required maxlength="2048" /></label>
                <label>实际验证环境<input v-model="evidence.environment" name="environment" required maxlength="2048" /></label>
              </div>
              <label>结果摘要<textarea v-model="evidence.observation" name="observation" required rows="2" maxlength="8192" /></label>
              <DeliveryEvidenceBasisFields v-if="evidence.outcome !== 'notRun'" v-model="evidenceBasis"
                :require-content="evidence.outcome !== 'unverified'" />
              <div class="inline-actions">
                <Button type="submit" size="sm" :disabled="busy">保存验收凭证</Button>
                <Button type="button" variant="ghost" size="sm" @click="reveal(heading)">返回验收报告</Button>
              </div>
            </form>
          </details>
          <details class="delivery-fold">
            <summary>核验远端 CI 凭证</summary>
            <CiVerificationSection
              v-model="ciVerify"
              :item-options="evidenceItemOptions"
              :round-options="evidenceRoundOptions"
              :busy="busy"
              @submit="submitCiVerification"
            />
          </details>
        </template>
        <div v-for="entry in visibleReviews" :key="entry.jobId + entry.basis + (entry.createdAt ?? '')" class="delivery-inset">
          <p>{{ entry.clear ? '核对无未处理阻塞' : '待确认 / 仍有阻塞' }} · {{ entry.frozenId }}<template v-if="entry.operator"> · {{ entry.operator }}</template></p>
          <p>{{ entry.basis }}</p>
          <details v-if="entry.reportExcerpt">
            <summary>查看只读核对完整回报摘要</summary>
            <pre>{{ entry.reportExcerpt }}</pre>
          </details>
        </div>
        <p v-if="latestReview?.job?.status === 'completed' && !current.currentReport && !current.blocked" role="status" class="notice">当前只读核对轮没有可查回报。</p>
        <form v-if="available && reviewTargetJobId && !viewingHistory" id="delivery-review-form" tabindex="-1" class="delivery-form" @submit.prevent="recordReview">
          <label>核对回报的人工结论<textarea v-model="reviewBasis" required rows="2" maxlength="8000" /></label>
          <label class="delivery-check"><input v-model="reviewClear" type="checkbox" /> 已确认无未处理阻塞意见</label>
          <Button type="submit" variant="outline" :disabled="busy">记录只读核对结论</Button>
        </form>
        <div v-if="acceptanceRequest && !requestedFrozenError" class="delivery-inset" role="status"
          :id="'delivery-acceptance-request-' + acceptanceRequest.requestId" tabindex="-1">
          <p>原验收请求 <code>{{ acceptanceRequest.requestId }}</code> · 修订 R{{ acceptanceRequest.revision }}</p>
          <p>原决定：{{ acceptanceRequest.passed ? '通过' : '退回' }} · {{ acceptanceRequest.reason }}</p>
          <p v-if="acceptanceRequest.state === 'failed'">{{ acceptanceRequest.failure || '原决定未写回。' }}</p>
          <p v-else>本入口待核对 · {{ acceptanceRequest.state === 'prepared' ? '已保存原决定，服务尚未开始写回。' : '验收结果待核对。' }}</p>
          <div class="inline-actions">
            <Button type="button" variant="outline" :disabled="busy || loading" @click="reload()">核对验收回执</Button>
            <Button v-if="specId && available && !viewingHistory && acceptanceRequest.state === 'prepared'"
              type="button" :disabled="busy || (acceptanceRequest.passed && !canPass)" @click="decide(acceptanceRequest)">提交原决定</Button>
          </div>
        </div>
        <TeamDeliveryUploadCard
          v-if="!current.trash && !dshReadOnlyView && isTeamBound && frozen"
          id="delivery-team-upload" tabindex="-1"
          :baseline-only="frozen.baselineOnly"
          v-model:include-patch="teamIncludePatch"
          v-model:excluded-logs="teamExcludedLogs"
          v-model:summary="teamReportSummary"
          :dsh-workbench-view="dshWorkbenchView"
          :busy="busy"
          :preview="teamDraftPreview"
          @refresh="refreshTeamDraftPreview"
          @submit="submitTeamDraft"
        />
        <form v-else-if="specId && available && frozen && !pendingDecision && !currentReceipt" id="delivery-decision" tabindex="-1" class="delivery-form" @submit.prevent="decide()">
          <h4>人工验收</h4>
          <p class="muted">当前版本 <code>{{ frozen.version.digest }}</code></p>
          <p v-if="decision.passed && !canPass" role="status" class="muted">
            {{ current.acceptanceBasis?.missing.length ? '还有 ' + current.acceptanceBasis.missing.length + ' 项缺少通过凭证，请先补充或退回。' : '当前版本尚未满足验收条件，请先核对审查意见。' }}
          </p>
          <label>人工验收决定<SingleSelect :model-value="decision.passed ? 'true' : 'false'" :options="decisionOptions" @update:model-value="decision.passed = $event === 'true'" /></label>
          <label>验收说明<textarea v-model="decision.reason" required rows="2" maxlength="8000" /></label>
          <Button type="submit" :disabled="busy || (decision.passed && !canPass)">记录验收决定</Button>
        </form>
        <Button v-else-if="!specId && !viewingHistory" as-child variant="outline" id="delivery-decision"><RouterLink :to="originalSpecLink(current)" :replace="fromOverview">回原 Spec 验收</RouterLink></Button>
        <article v-for="receipt in visibleReceipts" :key="receipt.requestId" class="delivery-inset">
          <h4 :id="'delivery-receipt-' + receipt.requestId" tabindex="-1">验收回执 · {{ receipt.passed ? '通过' : '退回' }}</h4>
          <p>{{ receipt.operator }} · {{ dateLabel(receipt.createdAt) }}</p>
          <p>采用版本 <code>{{ receipt.source.version }}</code></p>
          <p>冻结摘要 <code>{{ receipt.frozen.digest }}</code></p>
          <p>验收项 {{ receipt.items.join('、') }}</p>
          <p v-if="receipt.reason">{{ receipt.reason }}</p>
          <Button type="button" variant="outline" size="sm" :disabled="busy" @click="showFrozen(receipt.frozen.id)">查看回执对应差异</Button>
          <Button
            v-if="!current.trash && !dshWorkbenchView && !viewingHistory"
            type="button"
            variant="ghost"
            size="sm"
            :disabled="busy || distillBusy"
            @click="startDistill"
          >
            {{ distillBusy ? '正在提炼经验…' : '提炼本次经验为项目事实候选' }}
          </Button>
          <Button v-if="!dshWorkbenchView && !viewingHistory && distillBusy && distillRun" type="button" size="sm" variant="destructive" @click="stopDistill">停止提炼</Button>
          <p v-if="distillError || distillNotice" class="text-xs" :class="{ 'text-destructive': distillError }" role="status">{{ distillError || distillNotice }}</p>
          <ul v-if="receipt.evidenceIds.length" class="delivery-list">
            <li v-for="row in receiptEvidence(receipt)" :key="row.id">
              <span>{{ row.input.itemId }} · {{ row.input.method }}</span>
              <Button v-if="row.basisAvailable && row.basisKind" type="button" variant="outline" size="sm" :disabled="busy"
                :aria-expanded="basisDetail?.id === row.id" :aria-controls="evidenceDetailId" @click="showEvidence(row.id)">
                查看{{ evidenceBasisLabels[row.basisKind] }}
              </Button>
              <span v-else class="muted">依据待核实</span>
              <Button v-if="row.canAttachBasis && !current.trash && !dshReadOnlyView && !viewingHistory" type="button" variant="outline" size="sm" :disabled="busy"
                :aria-expanded="backfillTarget === row.id" @click="toggleBackfill(row.id)">
                {{ backfillTarget === row.id ? '收起补录' : '补录验证依据' }}
              </Button>
            </li>
          </ul>
          <form v-if="!current.trash && receiptEvidence(receipt).some(row => row.id === backfillTarget)" class="delivery-form"
            method="post" :aria-labelledby="backfillLabelId" @submit.prevent="attachEvidence">
            <h4 :id="backfillLabelId">补录回执的验证依据</h4>
            <DeliveryEvidenceBasisFields v-model="backfillBasis" require-content />
            <Button type="submit" variant="outline" :disabled="busy">保存原回执依据</Button>
          </form>
        </article>
        <section v-show="basisDetail" :id="evidenceDetailId" class="delivery-inset" :aria-labelledby="evidenceDetailId + '-heading'">
          <template v-if="basisDetail">
            <h4 :id="evidenceDetailId + '-heading'" ref="basisHeading" tabindex="-1">
              {{ basisDetail.itemId }} · {{ evidenceBasisLabels[basisDetail.basis.kind] }}
            </h4>
            <p>原轮 <code>{{ basisDetail.jobId }}</code></p>
            <p>冻结摘要 <code>{{ basisDetail.basis.frozenDigest }}</code></p>
            <p v-if="basisDetail.basis.reference">CI 作业 {{ basisDetail.basis.reference }}</p>
            <p>{{ basisDetail.basis.operator }} · {{ dateLabel(basisDetail.basis.createdAt) }}</p>
            <pre tabindex="0" aria-label="验证依据原文">{{ basisDetail.text }}</pre>
            <Button v-if="!viewingHistory" type="button" variant="outline" size="sm" @click="reveal(heading)">返回验收报告</Button>
          </template>
        </section>
        </div>
      </details>
      <section v-if="current.status === 'canceling'" class="delivery-section">
        <h3 id="delivery-cancel-heading" tabindex="-1">取消待核对</h3>
        <ul v-if="unresolvedCancel.length" class="delivery-list">
          <li v-for="item in unresolvedCancel" :key="item.requestId">
            <Button type="button" variant="link" size="sm" @click="focusOriginalRequest(item.requestId)">核对原子请求 {{ item.requestId }}</Button>
            <small>{{ item.job ? jobLabels[item.job.status] || item.job.status : '原受理结果待核对' }}</small>
          </li>
        </ul>
        <p v-else class="muted">子请求封闭已核对，等待父任务取消落定。</p>
      </section>
    </template>
  </section>
</template>

<style src="./delivery.css"></style>
