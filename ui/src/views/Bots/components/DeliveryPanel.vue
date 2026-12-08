<script setup lang="ts">
import { computed, nextTick, onUnmounted, reactive, ref, shallowRef, useId, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import SingleSelect from '@/components/SingleSelect.vue'
import { getBotCatalog, runMemoryDistill, type BotCatalog } from '@/services/workbench-bots'
import { ApiError, apiRequest, dateLabel, dshWorkbenchView, errorMessage } from '@/services/workbench'
import {
  createDelivery, deliveryCommand, deliveryRequestId, getDelivery, getDeliveryFrozen, getDeliveryFrozenPatch,
  getDeliveryPreview, getDeliveryRound, getDeliverySource, listDeliveries, prepareAcceptance, reconcileDelivery,
  sendDelivery, evidenceBasisLabels, getDeliveryEvidence, type DeliveryDraft, type DeliveryEvidenceDetail,
  type DeliveryFrozen, type DeliveryPreview, type DeliveryReceipt, type DeliveryRoundView, type DeliverySummary,
  type DeliveryView, type DeliveryAcceptanceRequest, type EvidenceBasisInput, type EvidenceInput,
} from '@/services/workbench-delivery'
import DeliveryDraftForm, { type ActiveTeamRoundOption } from './DeliveryDraftForm.vue'
import DeliveryEvidenceBasisFields from './DeliveryEvidenceBasisFields.vue'
import DeliveryAutonomyPanel from './DeliveryAutonomyPanel.vue'
import {
  localTeam, teamDetail, teamExitDeliveryReadOnly, teamPreviewDeliveryDraft, teamRebindDeliveryGoal,
  teamSubmitDeliveryDraft, type TeamReportDraftPreview,
} from '@/services/workbench-team'
import { overviewOrigin, returnToBotOverview } from '../overview-navigation'

const props = defineProps<{ specId?: string }>()
const route = useRoute()
const router = useRouter()
const selected = computed(() => props.specId ? String(route.query.delivery ?? '') : String(route.params.deliveryId ?? ''))
const view = shallowRef<DeliveryView>()
const list = shallowRef<DeliverySummary[]>([])
const preview = shallowRef<DeliveryPreview>()
const history = shallowRef<DeliveryFrozen>()
const round = shallowRef<DeliveryRoundView>()
const draftForm = shallowRef<{ data: Awaited<ReturnType<typeof getDeliverySource>>; bots: BotCatalog; requestId: string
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
const scopeCollapsed = shallowRef(false)
const emptyRound = { role: 'implement' as 'implement' | 'review', edit: false, includeSpec: false, note: '', materials: '' }
const emptyEvidence: EvidenceInput = { itemId: '', jobId: '', outcome: 'unverified', method: '', environment: '', observation: '' }
const roundInput = reactive({ ...emptyRound })
const manualBasis = shallowRef('')
const reviewBasis = shallowRef('')
const reviewClear = shallowRef(false)
const evidence = reactive<EvidenceInput>({ ...emptyEvidence })
const ciVerify = reactive({
  itemId: '',
  jobId: '',
  platform: 'auto' as 'auto' | 'gitlab' | 'github',
  ciRef: '',
  observation: '',
})
const ciPlatformOptions = [
  { value: 'auto', label: '自动识别（GitLab / GitHub Actions）' },
  { value: 'gitlab', label: 'GitLab CI Job' },
  { value: 'github', label: 'GitHub Actions Run / Job' },
]
const emptyBasis: EvidenceBasisInput = { kind: 'commandOutput', reference: '', text: '' }
const evidenceBasis = ref<EvidenceBasisInput>({ ...emptyBasis })
const backfillBasis = ref<EvidenceBasisInput>({ ...emptyBasis })
const backfillTarget = shallowRef<string>()
const basisDetail = shallowRef<DeliveryEvidenceDetail>()
const basisHeading = shallowRef<HTMLElement>()
const evidenceLabelId = useId()
const backfillLabelId = useId()
const evidenceDetailId = useId()
const decision = reactive({ passed: true, reason: '' })
const requestedFrozen = computed(() => typeof route.query.frozen === 'string' ? route.query.frozen : '')
const requestedRequest = computed(() => typeof route.query.request === 'string' ? route.query.request : '')
const requestedFrozenError = shallowRef('')
const confirmCancel = shallowRef(false)
const activeStates = ['running', 'admissionPending', 'stopPending', 'canceling']
const terminalStates = ['passed', 'returned', 'canceled', 'canceling']
const finishedJobs = ['completed', 'failed', 'canceled', 'interrupted', 'recoveryRequired']
const taskLabels: Record<string, string> = { draft: '待办理', review: '待核对或验收', running: '运行中', admissionPending: '受理待核对', stopPending: '停止待核对', canceling: '取消待核对', canceled: '已取消', passed: '已通过', returned: '已退回' }
const jobLabels: Record<string, string> = { preparing: '已受理，准备中', running: '运行中', stopping: '停止待核对', completed: '已结束', failed: '执行失败', canceled: '已停止', interrupted: '已中断', recoveryRequired: '结果待核对' }
const outcomeLabels: Record<EvidenceInput['outcome'], string> = { passed: '通过', failed: '失败', notRun: '未执行', unverified: '待核实' }
const current = computed(() => view.value?.id === selected.value && (!props.specId || view.value.source.specId === props.specId) ? view.value : undefined)
const isTeamBound = computed(() => current.value?.teamBinding?.mode === 'teamBound')
const isLocalOnly = computed(() => current.value?.teamBinding?.mode === 'localOnly')
const active = computed(() => current.value && activeStates.includes(current.value.status))
const isOpen = computed(() => !!current.value && !terminalStates.includes(current.value.status))
const available = computed(() => isOpen.value && !active.value && !current.value?.blocked && !viewingHistory.value)
const canRevise = computed(() => current.value?.canRevise && !active.value && !viewingHistory.value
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
      : props.specId || requestedFrozen.value ? 'delivery-acceptance-heading' : 'delivery-rounds-heading'
  const target = [...requestTargets, ...(round.value ? ['delivery-original-round-heading'] : []),
    ...(request ? ['delivery-original-request-' + request] : []), fallback]
    .map(id => document.getElementById(id)).find(Boolean)
  if (!target || lastFocus === target.id) return
  lastFocus = target.id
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
  return router.push(props.specId ? specLink(props.specId, id) : { name: 'bot-deliveries', params: { deliveryId: id } })
}
const listLink = computed(() => props.specId ? specLink(props.specId) : { name: 'bot-deliveries' })

async function reload(quiet = false) {
  const id = selected.value
  const specId = props.specId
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
      if (!quiet) failure.value = ''
      await nextTick()
      focusSource()
    } else {
      const items = await listDeliveries(specId, read.signal)
      if (read.signal.aborted || signal.aborted) return
      list.value = items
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
      if (!read.signal.aborted) focusSource()
    }
  } catch (cause) {
    if (!read.signal.aborted) failure.value = errorMessage(cause)
  } finally { if (roundRead === read) roundRead = undefined }
}

watch([selected, () => props.specId], () => {
  visit.abort()
  visit = new AbortController()
  view.value = undefined
  lastFocus = ''
  list.value = []
  roundRead?.abort()
  round.value = undefined
  preview.value = undefined
  history.value = undefined
  basisDetail.value = undefined
  backfillTarget.value = undefined
  backfillBasis.value = { ...emptyBasis }
  draftForm.value = undefined
  confirmCancel.value = false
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
watch(() => current.value?.scope?.revision, () => { Object.assign(roundInput, emptyRound); manualBasis.value = '' })
watch(() => frozen.value?.version.id, () => {
  if (!frozen.value) roundInput.role = 'implement'
  Object.assign(evidence, emptyEvidence)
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
watch(evidenceRounds, rows => {
  if (evidence.jobId && !rows.some(row => row.job?.id === evidence.jobId)) {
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
    if (active.value && current.value?.rounds.some(row => row.job && !finishedJobs.includes(row.job.status))) {
      if (!busy.value && !loading.value) void reload(true)
      if (!busy.value && !roundRead && currentRound.value) void loadRound()
    }
  },
)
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
      if (refresh) await reload(true)
    }
  } finally { if (!signal.aborted) busy.value = false }
}

function command(body: object) {
  const task = current.value
  if (!task) return Promise.resolve()
  return deliveryCommand(task.id, { version: task.version, ...body })
}

function openDraft(mode: 'create' | 'revise') {
  const specId = props.specId ?? current.value?.source.specId
  const task = current.value
  if (!specId || (mode === 'revise' && !canRevise.value)) return
  const revision = mode === 'revise' && task ? { version: task.version, draft: task.scope?.draft } : undefined
  void operate(async (signal) => {
    const [data, bots] = await Promise.all([getDeliverySource(specId, signal), getBotCatalog(signal)])
    if (signal.aborted) return
    if (!data.items.length) throw new Error('当前采用版本缺少带编号的验收项。')
    let teamRound: ActiveTeamRoundOption | null = null
    if (mode === 'create') {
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
                items: r.goal.value.items.filter(item => item.step === step.id).map(item => item.id),
              })),
            }
          }
        }
      } catch {
        teamRound = null
      }
    }
    if (signal.aborted) return
    draftForm.value = { data, bots, revision, teamRound, requestId: deliveryRequestId() }
  }, false)
}

function saveDraft(draft: DeliveryDraft, teamBinding?: Record<string, unknown>) {
  const form = draftForm.value, task = current.value
  if (!form) return
  void operate(async (signal) => {
    if (!form.revision) {
      const result = await createDelivery(
        form.requestId,
        form.data.source.specId,
        form.data.source.version,
        draft,
        teamBinding ? { teamBinding } : undefined,
      )
      if (!signal.aborted) {
        draftForm.value = undefined
        await openTask(result.id)
      }
    } else if (task) {
      await deliveryCommand(task.id, { action: 'revise', version: form.revision.version, draft })
      if (!signal.aborted) {
        draftForm.value = undefined
        status.value = '已保存新修订。原轮、差异和回执仍可查阅。'
      }
    }
  })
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

function dispatch() {
  const task = current.value, approved = preview.value
  if (!task || !approved) return
  void operate(async (signal) => {
    try {
      await sendDelivery(task.id, approved)
      if (!signal.aborted) status.value = 'YSS 已受理，后续可从原轮核对 ACP 接收和执行状态。'
    } catch (cause) {
      if (!signal.aborted && (!(cause instanceof ApiError) || cause.status === 0 || cause.status >= 500)) {
        status.value = '受理结果待核对。请使用原请求回查。'
      }
      throw cause
    } finally { if (!signal.aborted) preview.value = undefined }
  })
}

function reconcile(requestId: string, stop = false) {
  const task = current.value
  if (!task) return
  void operate(async (signal) => {
    const result = await reconcileDelivery(task.id, requestId, stop)
    if (signal.aborted) return
    preview.value = undefined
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
    evidence.observation = ''
    evidenceBasis.value = { ...emptyBasis }
    status.value = '已保存本版候选的逐项凭证。'
  })
}

function submitCiVerification() {
  const frozenId = frozen.value?.version.id
  const itemId = ciVerify.itemId || evidenceItemOptions.value[0]?.value || ''
  const jobId = ciVerify.jobId || evidenceRoundOptions.value[0]?.value || frozenId || ''
  if (!frozenId || !itemId || !jobId || !ciVerify.ciRef.trim()) return
  void operate(async (signal) => {
    await command({
      action: 'verifyCi',
      frozenId,
      itemId,
      jobId,
      platform: ciVerify.platform,
      ciRef: ciVerify.ciRef.trim(),
      ...(ciVerify.observation.trim() ? { observation: ciVerify.observation.trim() } : {}),
    })
    if (signal.aborted) return
    ciVerify.ciRef = ''
    ciVerify.observation = ''
    status.value = '已完成远端 CI 提交树核验并记入验收凭证（未核实项自动标为「待核实」）。'
  })
}

function exportFrozenPatch(mode: 'download' | 'copy' | 'cli') {
  const task = current.value
  const target = displayedFreeze.value
  if (!task || !target) return
  const hasPassed = (task.receipts ?? []).some(r => r.frozen.id === target.version.id && r.passed)
  if (mode === 'cli') {
    const cmd = `yss workbench delivery-frozen --delivery-id ${task.id} --version-id ${target.version.id}${hasPassed ? ' --require-passed' : ''} --patch`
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

function showEvidence(evidenceId: string) {
  const task = current.value
  if (!task) return
  if (basisDetail.value?.id === evidenceId) {
    basisDetail.value = undefined
    return
  }
  basisDetail.value = undefined
  void operate(async (signal) => {
    const result = await getDeliveryEvidence(task.id, evidenceId, signal)
    if (signal.aborted) return
    basisDetail.value = result
    await nextTick()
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

function cancelTask() {
  void operate(async (signal) => {
    await command({ action: 'cancel' })
    if (!signal.aborted) confirmCancel.value = false
  })
}

function openNativeDshSession(sessionId: string) {
  const specId = current.value?.source.specId
  if (!specId || !sessionId) return
  void operate(async (signal) => {
    await apiRequest('/api/dsh-view/handoff', { body: { specId, sessionId }, signal })
    if (!signal.aborted) status.value = '已请求在 DSH 中打开匹配的原生会话。'
  }, false)
}

function itemOutcome(itemId: string) {
  const row = current.value?.evidence?.findLast(row => row.input.itemId === itemId && row.frozenId === frozen.value?.version.id)
  return row?.effectiveOutcome ?? 'unverified'
}

function receiptEvidence(receipt: DeliveryReceipt) {
  return current.value?.evidence?.filter(row => row.frozenId === receipt.frozen.id && receipt.evidenceIds.includes(row.id)) ?? []
}

function focusOriginalRequest(requestId: string) {
  const target = document.getElementById('delivery-original-request-' + requestId)
  target?.scrollIntoView({ block: 'center' })
  target?.focus({ preventScroll: true })
}
function openRound(id: string) {
  return router.push({ query: { ...route.query, deliveryRound: id }, replace: fromOverview.value })
}
function showFrozen(id: string) {
  lastFocus = ''
  void router.replace({ path: route.path, query: { ...route.query, frozen: id, request: undefined } })
}

const distillBusy = ref(false)
async function distillDeliveryFacts() {
  if (!current.value || distillBusy.value || dshWorkbenchView.value) return
  distillBusy.value = true
  failure.value = ''
  try {
    const res = await runMemoryDistill('delivery', current.value.id)
    status.value = res.run.notice || `已提炼 ${res.run.generatedCount} 条项目事实候选，请到 Bot 总览或项目事实面板审阅确认。`
  } catch (err) {
    failure.value = errorMessage(err)
  } finally {
    distillBusy.value = false
  }
}
</script>

<template>
  <section class="delivery-panel" aria-label="Bot 工程任务">
    <header class="delivery-heading">
      <div>
        <a v-if="route.query.from === overviewOrigin" :href="router.resolve('/bots').href" class="release-link"
          @click.exact.prevent="returnToBotOverview(router)">返回总览</a>
        <RouterLink v-else-if="selected" :to="listLink" class="release-link">全部 Bot 工程任务</RouterLink>
        <RouterLink v-else-if="!specId" to="/bots" class="release-link">返回 Bot 工作区</RouterLink>
        <h2>{{ current?.scope?.draft.goal || 'Bot 工程任务' }}</h2>
      </div>
      <div class="inline-actions">
        <Button v-if="!selected && specId && !draftForm" type="button" :disabled="busy" @click="openDraft('create')">创建 Bot 任务</Button>
        <Button type="button" variant="outline" :disabled="loading || busy" @click="reload()">刷新记录</Button>
      </div>
    </header>
    <p v-if="failure" role="alert" class="notice error">{{ failure }}</p>
    <p role="status" class="delivery-feedback">{{ status || (loading && !current ? '正在读取记录…' : '') }}</p>
    <DeliveryDraftForm v-if="draftForm" :source-items="draftForm.data.items" :catalog="draftForm.bots"
      :initial="draftForm.revision?.draft" :team-round="draftForm.teamRound" :busy="busy" @save="saveDraft" @cancel="draftForm = undefined" />
    <ul v-if="!selected && list.length" v-scroll-edges class="delivery-list delivery-list-scroll workbench-scroll scroll-fade-y">
      <li v-for="item in list" :key="item.id">
        <RouterLink :to="specId ? specLink(specId, item.id) : { name: 'bot-deliveries', params: { deliveryId: item.id } }">
          {{ item.goal || item.title }}
        </RouterLink>
        <span>{{ item.title }}</span><Badge variant="secondary">{{ taskLabels[item.status] || item.status }}</Badge>
      </li>
    </ul>
    <p v-else-if="!selected && !draftForm && !loading && !failure" class="muted">{{ specId ? '该 Spec 暂无 Bot 任务。' : '从已采用的 Spec 创建 Bot 任务。' }}</p>
    <template v-if="current">
      <div class="delivery-meta">
        <RouterLink :to="originalSpecLink(current)" :replace="fromOverview">{{ current.source.title }} · 原 Spec 验收</RouterLink>
        <Badge variant="secondary">{{ taskLabels[current.status] || current.status }}</Badge>
        <Badge v-if="isLocalOnly" variant="outline">仅本机演练 · 不计入团队进度</Badge>
        <Badge v-if="isTeamBound && current.teamBinding" variant="outline">
          团队步骤 {{ current.teamBinding.stepId }} · {{ current.teamBinding.bindingState || 'bound' }}
        </Badge>
        <span v-if="current.scope">修订 {{ current.scope.revision }}</span>
        <span>采用版本 <code :title="current.source.version">{{ current.source.version.slice(0, 12) }}</code></span>
      </div>
      <div v-if="isTeamBound && current.teamBinding?.bindingState === 'drifted'" class="delivery-inset" role="status">
        <p><strong>团队目标已漂移：</strong>{{ current.teamBinding.driftReason || '请核对团队最新目标后再处置。' }}</p>
        <div class="inline-actions">
          <Button v-if="!current.teamBinding.driftSpecChanged" type="button" size="sm" :disabled="busy" @click="rebindTeamGoal">核对并重绑新版目标</Button>
          <Button type="button" size="sm" variant="outline" :disabled="busy" @click="exitTeamReadOnly">退出自驱保留本机只读</Button>
        </div>
      </div>
      <p v-if="current.blocked" role="status" class="notice">{{ current.blocked }}</p>
      <Button v-if="!current.scope && !draftForm && canRevise" type="button" variant="outline" size="sm" :disabled="busy" @click="openDraft('revise')">核对新修订</Button>
      <p v-if="current.candidate?.missing" role="status" class="notice">原候选工作区已不可访问。已冻结的差异与凭证可继续查阅。</p>
      <section v-if="current.scope && !draftForm" class="delivery-section">
        <div class="delivery-heading"><h3>工程范围</h3>
          <div class="inline-actions">
            <Button v-if="canRevise" type="button" variant="outline" size="sm" :disabled="busy" @click="openDraft('revise')">核对新修订</Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="query-collapse-toggle"
              :aria-expanded="!scopeCollapsed"
              @click="scopeCollapsed = !scopeCollapsed"
            >
              {{ scopeCollapsed ? '展开范围' : '收起范围' }}
            </Button>
          </div>
        </div>
        <template v-if="!scopeCollapsed">
          <p>{{ current.scope.draft.deliverable }}</p>
          <dl class="delivery-facts">
            <dt>实现工程</dt><dd>{{ current.scope.implement.checkout.name }} · <code>{{ current.scope.implement.checkout.path }}</code></dd>
            <dt>候选基线</dt><dd><code>{{ current.scope.implement.base }}</code></dd>
            <dt>读写路径</dt><dd>{{ current.scope.implement.paths.join('、') }}</dd>
            <template v-if="current.scope.review"><dt>只读核对</dt><dd>{{ current.scope.review.checkout.name }} · <code>{{ current.scope.review.checkout.path }}</code><br /><code>{{ current.scope.review.base }}</code></dd></template>
            <template v-if="current.candidate"><dt>候选工作区</dt><dd><code>{{ current.candidate.path }}</code><br /><code>{{ current.candidate.branch }}</code></dd></template>
          </dl>
          <Button v-if="available && current.candidate && !current.candidate.created" type="button" variant="outline" :disabled="busy" @click="createWorkspace">创建候选工作区</Button>
        </template>
      </section>

      <section class="delivery-section">
        <h3 id="delivery-rounds-heading" tabindex="-1">原轮与派发</h3>
        <ul v-if="current.rounds.length" class="delivery-list">
          <li v-for="item in [...current.rounds].reverse()" :id="'delivery-original-request-' + item.requestId" :key="item.id" tabindex="-1">
            <small v-if="item.requestId === requestedRequest">原请求 <code>{{ item.requestId }}</code></small>
            <span>{{ item.role === 'review' ? '只读核对' : item.edit ? '候选编辑' : '实现核对' }} · 修订 {{ item.revision }}<span v-if="item.job?.assistant"> · {{ item.job.assistant }}</span></span>
            <Badge variant="secondary">{{ item.withdrawn ? '原请求已关闭' : item.job ? jobLabels[item.job.status] || item.job.status : '未查到受理作业' }}</Badge>
            <small v-if="item.job?.startedAt">ACP 已确认接收</small>
            <small v-else-if="item.job?.dispatchUncertain">ACP 受理待核对</small>
            <small v-if="item.settledLocallyAt">本机工程访问已关闭</small>
            <Button v-if="item.job && item.readable" type="button" variant="ghost" size="sm" @click="openRound(item.id)">查看原轮</Button>
            <small v-if="!item.readable">原轮所关联的工程已不可访问</small>
            <template v-if="!viewingHistory && current.status !== 'canceling'">
              <Button v-if="item.readable && !item.job && !item.withdrawn && !preview" type="button" variant="outline" size="sm" :disabled="busy" @click="recoverPreview(item.requestId)">恢复预览</Button>
              <Button v-if="!item.withdrawn && (!item.job || (item.job.status === 'recoveryRequired' && !item.settledLocallyAt))" type="button" variant="outline" size="sm" :disabled="busy" @click="reconcile(item.requestId)">核对原请求并关闭未决授权</Button>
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
        <form v-if="available && current.scope && !draftForm" class="delivery-form" @submit.prevent="prepare">
          <label>本轮办理<SingleSelect v-model="roundInput.role" :options="roleOptions" /></label>
          <label v-if="roundInput.role === 'implement' && current.candidate?.created" class="delivery-check"><input v-model="roundInput.edit" type="checkbox" /> 本轮请求候选编辑</label>
          <label class="delivery-check"><input v-model="roundInput.includeSpec" type="checkbox" /> 选入采用的 Spec 全文</label>
          <label>本轮选入的工程文件<textarea v-model="roundInput.materials" rows="2" placeholder="每行一个获准的工程相对文件路径" /></label>
          <label>本轮补充指令<textarea v-model="roundInput.note" rows="2" maxlength="8000" /></label>
          <Button type="submit" variant="outline" :disabled="busy">预览本轮派发</Button>
        </form>
        <section v-if="preview" class="delivery-inset" aria-label="派发预览">
          <h4>核对后发送</h4>
          <p>
            {{ preview.plan.round.assistantName }} · {{ preview.plan.round.edit ? '编辑候选' : '只读' }}
            · {{ preview.plan.runtimeIdentity.startsWith('pi:') ? 'Pi 隔离运行' : 'DSH ACP' }} {{ preview.plan.actualModel?.id }}
          </p>
          <p><code>{{ preview.plan.candidatePath || preview.plan.project.path }}</code> · <code>{{ preview.plan.baseline }}</code></p>
          <p v-if="preview.plan.paths.length" class="muted">允许路径：<code>{{ preview.plan.paths.join('、') }}</code></p>
          <pre>{{ preview.plan.prompt }}</pre>
          <div class="inline-actions">
            <Button type="button" :disabled="busy" @click="dispatch">{{ preview.plan.round.edit ? '批准本轮候选编辑并发送' : '确认只读派发' }}</Button>
            <Button type="button" variant="outline" :disabled="busy" @click="reconcile(preview.requestId)">撤回本轮预览</Button>
          </div>
        </section>
      </section>

      <DeliveryAutonomyPanel v-if="current.scope && !viewingHistory" :delivery="current" @changed="reload(true)" />

      <section v-if="current.candidate?.created || current.freezes.length || requestedFrozen" class="delivery-section">
        <h3>候选差异</h3>
        <form v-if="available && !viewingHistory && current.candidate?.created && !current.candidate.missing" class="delivery-form" @submit.prevent="freezeCandidate">
          <label>人工核对与接收依据<textarea v-model="manualBasis" rows="2" placeholder="存在来源待核实的变化时填写" maxlength="8000" /></label>
          <Button type="submit" variant="outline" :disabled="busy">核对并冻结差异</Button>
        </form>
        <div v-if="current.freezes.some(item => item.id !== frozen?.version.id)" class="inline-actions">
          <Button v-for="item in current.freezes" :key="item.id" type="button" size="sm" variant="outline" :disabled="busy" @click="showFrozen(item.id)">查看 {{ item.digest.slice(0, 10) }}</Button>
        </div>
        <div v-if="viewingHistory" class="delivery-inset" role="status">
          <div class="delivery-heading">
            <h4 id="delivery-history-heading" tabindex="-1">候选版本已变化</h4>
            <Button v-if="frozen" type="button" variant="outline" size="sm" @click="switchToCurrentCandidate">查看当前候选</Button>
          </div>
          <p v-if="requestedFrozenError">
            卡片指向的历史候选 <code>{{ requestedFrozen }}</code> 当前不可访问（{{ requestedFrozenError }}）。请显式切换到当前生效候选办理。
          </p>
          <p v-else-if="history">
            当前查看修订 R{{ history.version.revision }} 的历史冻结候选。<template v-if="frozen">当前生效候选已更新为 <code>{{ frozen.version.digest.slice(0, 12) }}</code>。</template><template v-else>当前修订尚无生效冻结候选。</template>
          </p>
          <p v-else>正在核对卡片指向的历史候选。</p>
        </div>
        <div v-if="displayedFreeze" class="delivery-inset">
          <div class="delivery-heading">
            <h4>{{ viewingHistory ? '历史冻结差异' : '当前冻结差异' }}</h4>
            <div class="inline-actions">
              <Button type="button" size="sm" variant="outline" :disabled="busy" @click="exportFrozenPatch('download')">导出 .patch</Button>
              <Button type="button" size="sm" variant="outline" :disabled="busy" @click="exportFrozenPatch('copy')">复制无损差异</Button>
              <Button type="button" size="sm" variant="ghost" @click="exportFrozenPatch('cli')">复制 CLI 取件命令</Button>
            </div>
          </div>
          <p>
            冻结摘要 <code>{{ displayedFreeze.version.digest }}</code>
            <template v-if="displayedFreeze.losslessTreeOid"> · 无损树 <code>{{ displayedFreeze.losslessTreeOid.slice(0, 12) }}</code></template>
          </p>
          <p v-if="displayedFreeze.manualBasis">人工接收依据 {{ displayedFreeze.manualBasis }}</p>
          <details v-for="file in displayedFreeze.changes" :key="file.path">
            <summary>{{ file.before === null ? '新增' : file.after === null ? '删除' : '修改' }} · {{ file.path }}</summary>
            <p v-if="file.beforeDescriptor && file.afterDescriptor && file.beforeDescriptor.mode !== file.afterDescriptor.mode">
              文件权限 <code>{{ file.beforeDescriptor.mode.toString(8) }} → {{ file.afterDescriptor.mode.toString(8) }}</code>
            </p>
            <p v-if="file.jobId">写入轮次 <code>{{ file.jobId }}</code></p>
            <div class="delivery-diff"><div><h4>修改前</h4><pre>{{ file.before ?? '文件不存在' }}</pre></div><div><h4>修改后</h4><pre>{{ file.after ?? '文件不存在' }}</pre></div></div>
          </details>
        </div>
      </section>

      <section v-if="frozen || requestedFrozen || current.receipts?.length" class="delivery-section">
        <h3 id="delivery-acceptance-heading" tabindex="-1">逐项证据与验收</h3>
        <p v-if="requestedFrozenError" class="notice" role="status">所指候选的验收区不可访问。{{ requestedFrozenError }}</p>
        <ul v-else-if="!viewingHistory && current.acceptanceBasis?.missing.length" class="delivery-list" aria-label="缺少的验收依据">
          <li v-for="item in current.acceptanceBasis.missing" :key="item.id">{{ item.id }} · {{ item.reason }}</li>
        </ul>
        <p v-if="!viewingHistory && current.acceptanceBasis?.reviewRequired && !current.acceptanceBasis.reviewClear" class="notice">
          通过前须取得当前候选的独立只读核对回报并确认无未处理阻塞。
        </p>
        <details v-for="item in evidenceGroups" :key="item.id">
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
        <form v-if="available && frozen && !viewingHistory && evidenceRoundOptions.length" class="delivery-form"
          method="post" :aria-labelledby="evidenceLabelId" @submit.prevent="saveEvidence">
          <h4 :id="evidenceLabelId">添加验证凭证</h4>
          <label>验收项<SingleSelect v-model="evidence.itemId" :options="evidenceItemOptions" name="itemId" placeholder="选择验收项" required /></label>
          <label>来源轮次<SingleSelect v-model="evidence.jobId" :options="evidenceRoundOptions" name="jobId" placeholder="选择原轮或自驱轮" required /></label>
          <label>验证结果<SingleSelect v-model="evidence.outcome" :options="outcomeOptions" name="outcome" /></label>
          <label>实际命令、CI 作业或人工检查方式<input v-model="evidence.method" name="method" required maxlength="2200" /></label>
          <label>实际验证环境<input v-model="evidence.environment" name="environment" required maxlength="2200" /></label>
          <label>结果摘要<textarea v-model="evidence.observation" name="observation" required rows="3" maxlength="30000" /></label>
          <DeliveryEvidenceBasisFields v-if="evidence.outcome !== 'notRun'" v-model="evidenceBasis"
            :require-content="evidence.outcome !== 'unverified'" />
          <Button type="submit" variant="outline" :disabled="busy">保存验收凭证</Button>
        </form>
        <form v-if="available && frozen && !viewingHistory && evidenceRoundOptions.length" class="delivery-form"
          method="post" @submit.prevent="submitCiVerification">
          <h4>核验远端 CI 凭证（GitLab CI / GitHub Actions）</h4>
          <label>验收项<SingleSelect v-model="ciVerify.itemId" :options="evidenceItemOptions" placeholder="选择验收项" required /></label>
          <label>来源轮次<SingleSelect v-model="ciVerify.jobId" :options="evidenceRoundOptions" placeholder="选择原轮或自驱轮" required /></label>
          <label>托管平台<SingleSelect v-model="ciVerify.platform" :options="ciPlatformOptions" /></label>
          <label>CI 作业链接或编号<input v-model="ciVerify.ciRef" required maxlength="2048"
            placeholder="GitLab Job URL/ID 或 GitHub Actions Run/Job URL/ID" /></label>
          <label>补充核验备注（可选）<input v-model="ciVerify.observation" maxlength="2000" placeholder="说明本次 CI 覆盖的验证范围" /></label>
          <Button type="submit" variant="outline" :disabled="busy || !ciVerify.ciRef.trim()">核验提交树并记入凭证</Button>
        </form>
        <div v-for="entry in visibleReviews" :key="entry.jobId + entry.basis + (entry.createdAt ?? '')" class="delivery-inset">
          <p>{{ entry.clear ? '核对无未处理阻塞' : '待确认 / 仍有阻塞' }} · {{ entry.frozenId }}<template v-if="entry.operator"> · {{ entry.operator }}</template></p>
          <p>{{ entry.basis }}</p>
          <details v-if="entry.reportExcerpt">
            <summary>查看只读核对完整回报摘要</summary>
            <pre>{{ entry.reportExcerpt }}</pre>
          </details>
        </div>
        <p v-if="latestReview?.job?.status === 'completed' && !current.currentReport && !current.blocked" role="status" class="notice">当前只读核对轮没有可查回报。</p>
        <form v-if="available && reviewTargetJobId && !viewingHistory" class="delivery-form" @submit.prevent="recordReview">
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
        <div v-if="isTeamBound && frozen" class="delivery-inset space-y-2" aria-label="核对并上送团队轮次">
          <h4>核对并上送团队共享轮次</h4>
          <p v-if="dshWorkbenchView" class="muted">绑定团队轮次后，DSH 仅用于产出冻结候选与上送事实；逐条 AC 团队签收/退回请前往 Electron 桌面或浏览器办理。</p>
          <div class="inline-actions">
            <Button type="button" size="sm" variant="outline" :disabled="busy" @click="refreshTeamDraftPreview">生成/刷新未入队核对草稿</Button>
          </div>
          <template v-if="teamDraftPreview">
            <p v-if="teamDraftPreview.autoReviewWarning" class="notice error">{{ teamDraftPreview.autoReviewWarning }}</p>
            <ul v-if="teamDraftPreview.blockingReasons.length" class="notice error">
              <li v-for="reason in teamDraftPreview.blockingReasons" :key="reason">{{ reason }}</li>
            </ul>
            <label class="delivery-check">
              <input v-model="teamIncludePatch" type="checkbox" @change="refreshTeamDraftPreview" />
              随报附带受控无损 .patch（{{ teamDraftPreview.patch.byteLength }} B）
            </label>
            <div v-for="log in teamDraftPreview.logs" :key="log.id" class="text-sm">
              <label class="delivery-check">
                <input type="checkbox" :checked="!teamExcludedLogs.includes(log.id)"
                  @change="(e) => {
                    const checked = (e.target as HTMLInputElement).checked
                    teamExcludedLogs = checked ? teamExcludedLogs.filter(id => id !== log.id) : [...teamExcludedLogs, log.id]
                    refreshTeamDraftPreview()
                  }" />
                附带脱敏日志 {{ log.name }}（{{ log.byteLength }} B，路径相对化 {{ log.relativizedReplacements ?? 0 }} 处）
              </label>
              <p v-for="f in log.findings" :key="f.line + f.rule" class="notice error">
                敏感凭据命中：{{ f.artifactName }} 第 {{ f.line }} 行 [{{ f.rule }}] {{ f.preview }}
              </p>
            </div>
            <p v-for="item in teamDraftPreview.items.filter(i => i.missingOriginalWarning)" :key="'warn-' + item.itemId" class="notice">
              {{ item.itemId }} 缺少必查原件依据，需清理后重传受控原件或补齐获权外部 originalUrl 方可签收。
            </p>
            <label>团队报告摘要（可选）<input v-model="teamReportSummary" maxlength="2000" placeholder="说明本次步骤交付与验证结果" /></label>
            <div class="inline-actions">
              <Button type="button" :disabled="busy || !teamDraftPreview.canSubmitWithSelectedArtifacts" @click="submitTeamDraft(false)">提交至团队轮次</Button>
              <Button type="button" variant="outline" :disabled="busy || !teamDraftPreview.canSubmitWithSelectedArtifacts" @click="submitTeamDraft(true)">仅存离线队列</Button>
            </div>
          </template>
        </div>
        <form v-else-if="specId && available && frozen && !pendingDecision && !currentReceipt" class="delivery-form" @submit.prevent="decide()">
          <p>当前验收版本 <code>{{ frozen.version.digest }}</code></p>
          <label>人工验收决定<SingleSelect :model-value="decision.passed ? 'true' : 'false'" :options="decisionOptions" @update:model-value="decision.passed = $event === 'true'" /></label>
          <label>验收说明<textarea v-model="decision.reason" required rows="2" maxlength="8000" /></label>
          <Button type="submit" :disabled="busy || (decision.passed && !canPass)">记录验收决定</Button>
        </form>
        <Button v-else-if="!specId && !viewingHistory" as-child variant="outline"><RouterLink :to="originalSpecLink(current)" :replace="fromOverview">回原 Spec 验收</RouterLink></Button>
        <article v-for="receipt in visibleReceipts" :key="receipt.requestId" class="delivery-inset">
          <h4 :id="'delivery-receipt-' + receipt.requestId" tabindex="-1">验收回执 · {{ receipt.passed ? '通过' : '退回' }}</h4>
          <p>{{ receipt.operator }} · {{ dateLabel(receipt.createdAt) }}</p>
          <p>采用版本 <code>{{ receipt.source.version }}</code></p>
          <p>冻结摘要 <code>{{ receipt.frozen.digest }}</code></p>
          <p>验收项 {{ receipt.items.join('、') }}</p>
          <p v-if="receipt.reason">{{ receipt.reason }}</p>
          <Button type="button" variant="outline" size="sm" :disabled="busy" @click="showFrozen(receipt.frozen.id)">查看回执对应差异</Button>
          <Button
            v-if="!dshWorkbenchView && !viewingHistory"
            type="button"
            variant="ghost"
            size="sm"
            :disabled="busy || distillBusy"
            @click="distillDeliveryFacts"
          >
            {{ distillBusy ? '正在提炼经验…' : '提炼本次经验为项目事实候选' }}
          </Button>
          <ul v-if="receipt.evidenceIds.length" class="delivery-list">
            <li v-for="row in receiptEvidence(receipt)" :key="row.id">
              <span>{{ row.input.itemId }} · {{ row.input.method }}</span>
              <Button v-if="row.basisAvailable && row.basisKind" type="button" variant="outline" size="sm" :disabled="busy"
                :aria-expanded="basisDetail?.id === row.id" :aria-controls="evidenceDetailId" @click="showEvidence(row.id)">
                查看{{ evidenceBasisLabels[row.basisKind] }}
              </Button>
              <span v-else class="muted">依据待核实</span>
              <Button v-if="row.canAttachBasis && !viewingHistory" type="button" variant="outline" size="sm" :disabled="busy"
                :aria-expanded="backfillTarget === row.id" @click="toggleBackfill(row.id)">
                {{ backfillTarget === row.id ? '收起补录' : '补录验证依据' }}
              </Button>
            </li>
          </ul>
          <form v-if="receiptEvidence(receipt).some(row => row.id === backfillTarget)" class="delivery-form"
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
          </template>
        </section>
      </section>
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
      <div v-if="!viewingHistory && (isOpen || current.status === 'canceling')" class="inline-actions">
        <Button v-if="!confirmCancel" type="button" variant="ghost" :disabled="busy" @click="confirmCancel = true">取消父任务</Button>
        <template v-else>
          <p>关闭尚未受理的请求，并停止该任务在途轮次。</p>
          <Button type="button" variant="outline" :disabled="busy" @click="cancelTask">确认取消父任务</Button>
          <Button type="button" variant="ghost" :disabled="busy" @click="confirmCancel = false">继续办理</Button>
        </template>
      </div>
    </template>
  </section>
</template>

<style src="./delivery.css"></style>
