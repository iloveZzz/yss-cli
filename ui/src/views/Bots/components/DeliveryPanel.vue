<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, shallowRef, useId, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import SingleSelect from '@/components/SingleSelect.vue'
import {
  getBotCatalog, readPendingAcceptanceDecisions, removePendingAcceptanceDecision, savePendingAcceptanceDecision,
  type BotCatalog, type PendingAcceptanceDecision,
} from '@/services/workbench-bots'
import { ApiError, dateLabel, errorMessage } from '@/services/workbench'
import {
  createDelivery, deliveryCommand, deliveryRequestId, getDelivery, getDeliveryFrozen, getDeliveryPreview,
  getDeliveryRound, getDeliverySource, listDeliveries, reconcileDelivery, sendDelivery,
  evidenceBasisLabels, getDeliveryEvidence, type DeliveryDraft, type DeliveryEvidenceDetail, type DeliveryFrozen,
  type DeliveryPreview, type DeliveryReceipt, type DeliveryRoundView, type DeliverySummary, type DeliveryView,
  type EvidenceBasisInput, type EvidenceInput,
} from '@/services/workbench-delivery'
import DeliveryDraftForm from './DeliveryDraftForm.vue'
import DeliveryEvidenceBasisFields from './DeliveryEvidenceBasisFields.vue'
import DeliveryAutonomyPanel from './DeliveryAutonomyPanel.vue'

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
  revision?: { version: number; draft?: DeliveryDraft } }>()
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
const pendingDecisions = reactive(new Map<string, PendingAcceptanceDecision>(Object.entries(readPendingAcceptanceDecisions())))
const pendingDecision = computed(() => pendingDecisions.get(selected.value))
const requestedFrozen = computed(() => typeof route.query.frozen === 'string' && route.query.frozen ? route.query.frozen : '')
const requestedFrozenError = shallowRef('')
const requestedFrozenChanged = computed(() => Boolean(requestedFrozen.value && frozen.value && requestedFrozen.value !== frozen.value.version.id))
const confirmCancel = shallowRef(false)
const activeStates = ['running', 'admissionPending', 'stopPending', 'canceling']
const terminalStates = ['passed', 'returned', 'canceled', 'canceling']
const finishedJobs = ['completed', 'failed', 'canceled', 'interrupted', 'recoveryRequired']
const taskLabels: Record<string, string> = { draft: '待办理', review: '待核对或验收', running: '运行中', admissionPending: '受理待核对', stopPending: '停止待核对', canceling: '取消待核对', canceled: '已取消', passed: '已通过', returned: '已退回' }
const jobLabels: Record<string, string> = { preparing: '已受理，准备中', running: '运行中', stopping: '停止待核对', completed: '已结束', failed: '执行失败', canceled: '已停止', interrupted: '已中断', recoveryRequired: '结果待核对' }
const outcomeLabels: Record<EvidenceInput['outcome'], string> = { passed: '通过', failed: '失败', notRun: '未执行', unverified: '待核实' }
const current = computed(() => view.value?.id === selected.value && (!props.specId || view.value.source.specId === props.specId) ? view.value : undefined)
const active = computed(() => current.value && activeStates.includes(current.value.status))
const isOpen = computed(() => !!current.value && !terminalStates.includes(current.value.status))
const available = computed(() => isOpen.value && !active.value && !current.value?.blocked)
const canRevise = computed(() => current.value?.canRevise && !active.value && (isOpen.value || current.value.status === 'returned'))
const frozen = computed(() => current.value?.frozen)
const displayedFreeze = computed(() => history.value ?? frozen.value)
const viewingHistory = computed(() => Boolean(history.value && history.value.version.id !== frozen.value?.version.id))
const matchedRounds = computed(() => frozen.value ? current.value?.rounds.filter(row => row.readable && row.job
  && row.revision === frozen.value?.version.revision && (row.id === frozen.value?.version.anchor || row.frozenId === frozen.value?.version.id)) ?? [] : [])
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
const currentRound = computed(() => typeof route.query.deliveryRound === 'string' ? route.query.deliveryRound : undefined)
const roleOptions = computed(() => [
  { value: 'implement', label: '实现子任务' },
  ...(current.value?.scope?.review && frozen.value ? [{ value: 'review', label: '一层只读交接' }] : []),
])
const evidenceItemOptions = computed(() =>
  (current.value?.scope?.items ?? []).map((item) => ({ value: item.id, label: item.id })),
)
const evidenceRoundOptions = computed(() =>
  evidenceRounds.value
    .filter((item) => Boolean(item.job?.id))
    .map((item) => ({
      value: item.job!.id,
      label: `${item.role === 'review' ? '核对' : '实现'} · ${item.job!.id}`,
    })),
)
const outcomeOptions = Object.entries(outcomeLabels).map(([value, label]) => ({ value, label }))
const decisionOptions = [
  { value: 'true', label: '通过' },
  { value: 'false', label: '退回' },
]
let visit = new AbortController()
let viewRead: AbortController | undefined
let roundRead: AbortController | undefined

function specLink(specId: string, id?: string) {
  return { path: `/specs/${encodeURIComponent(specId)}`, query: { tab: 'delivery', delivery: id } }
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
      const pending = pendingDecisions.get(id)
      if (pending && next.receipts?.some(row => row.requestId === pending.requestId || row.frozen.id === pending.frozenId)) {
        pendingDecisions.delete(id)
        removePendingAcceptanceDecision(id, pending.requestId)
        failure.value = ''
        status.value = '已核对原验收回执。'
      }
      if (requestedFrozen.value && next.frozen && requestedFrozen.value !== next.frozen.version.id) {
        try {
          const oldFrozen = await getDeliveryFrozen(id, requestedFrozen.value)
          if (!read.signal.aborted && !signal.aborted) {
            history.value = oldFrozen
            requestedFrozenError.value = ''
          }
        } catch (cause) {
          if (!read.signal.aborted && !signal.aborted) {
            history.value = undefined
            requestedFrozenError.value = errorMessage(cause)
          }
        }
      } else {
        requestedFrozenError.value = ''
      }
    } else {
      const items = await listDeliveries(specId, read.signal)
      if (read.signal.aborted || signal.aborted) return
      list.value = items
    }
    if (!quiet) failure.value = ''
  } catch (cause) {
    if (!read.signal.aborted && !signal.aborted) failure.value = errorMessage(cause)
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
    if (!read.signal.aborted) round.value = result
  } catch (cause) {
    if (!read.signal.aborted) failure.value = errorMessage(cause)
  } finally { if (roundRead === read) roundRead = undefined }
}

watch([selected, () => props.specId], () => {
  visit.abort()
  visit = new AbortController()
  view.value = undefined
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
  history.value = undefined
})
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
let timer = 0
onMounted(() => { timer = window.setInterval(() => {
  if (active.value && current.value?.rounds.some(row => row.job && !finishedJobs.includes(row.job.status))) {
    if (!busy.value && !loading.value) void reload(true)
    if (!busy.value && !roundRead && currentRound.value) void loadRound()
  }
}, 2500) })
onUnmounted(() => {
  visit.abort()
  viewRead?.abort()
  roundRead?.abort()
  window.clearInterval(timer)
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
    draftForm.value = { data, bots, revision, requestId: deliveryRequestId() }
  }, false)
}

function saveDraft(draft: DeliveryDraft) {
  const form = draftForm.value, task = current.value
  if (!form) return
  void operate(async (signal) => {
    if (!form.revision) {
      const result = await createDelivery(form.requestId, form.data.source.specId, form.data.source.version, draft)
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

function recordReview() {
  if (!frozen.value || !reviewTargetJobId.value) return
  void operate(async (signal) => {
    await command({ action: 'review', frozenId: frozen.value?.version.id, jobId: reviewTargetJobId.value, clear: reviewClear.value, basis: reviewBasis.value })
    if (signal.aborted) return
    reviewBasis.value = ''
    status.value = '已记录本版候选的只读核对结论。'
  })
}

function decide() {
  const task = current.value, specId = props.specId, candidate = frozen.value
  if (!task || !specId || !candidate || viewingHistory.value) return
  const fields = { specId, frozenId: candidate.version.id, passed: decision.passed, reason: decision.reason }
  const key = JSON.stringify(fields)
  const pending = pendingDecision.value
  const requestId = pending?.key === key ? pending.requestId : deliveryRequestId()
  void operate(async (signal) => {
    const record: PendingAcceptanceDecision = {
      deliveryId: task.id,
      requestId,
      key,
      specId,
      frozenId: candidate.version.id,
      passed: decision.passed,
      reason: decision.reason,
      createdAt: new Date().toISOString(),
    }
    pendingDecisions.set(task.id, record)
    savePendingAcceptanceDecision(record)
    const settle = () => {
      if (pendingDecisions.get(task.id)?.requestId === requestId) {
        pendingDecisions.delete(task.id)
        removePendingAcceptanceDecision(task.id, requestId)
      }
    }
    try {
      await command({ action: 'decide', requestId, ...fields })
      settle()
      if (!signal.aborted) status.value = '验收回执已写入原 Spec 的任务记录。'
    } catch (cause) {
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) settle()
      else if (!signal.aborted) status.value = '验收结果待核对（本入口待核对）。请回查原验收回执。'
      throw cause
    }
  })
}

function switchToCurrentCandidate() {
  history.value = undefined
  requestedFrozenError.value = ''
  if (route.query.frozen) {
    const query = { ...route.query }
    delete query.frozen
    void router.replace({ path: route.path, query })
  }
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

function itemOutcome(itemId: string) {
  const row = current.value?.evidence?.findLast(row => row.input.itemId === itemId && row.frozenId === frozen.value?.version.id)
  return row?.effectiveOutcome ?? 'unverified'
}

function receiptEvidence(receipt: DeliveryReceipt) {
  return current.value?.evidence?.filter(row => row.frozenId === receipt.frozen.id && receipt.evidenceIds.includes(row.id)) ?? []
}

function openRound(id: string) { return router.push({ query: { ...route.query, deliveryRound: id } }) }
function showFrozen(id: string) {
  if (current.value) {
    const task = current.value.id
    void operate(async (signal) => {
      const result = await getDeliveryFrozen(task, id, signal)
      if (!signal.aborted) history.value = result
    }, false)
  }
}
</script>

<template>
  <section class="delivery-panel" aria-label="Bot 工程任务">
    <header class="delivery-heading">
      <div>
        <RouterLink v-if="selected" :to="listLink" class="release-link">全部 Bot 工程任务</RouterLink>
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
      :initial="draftForm.revision?.draft" :busy="busy" @save="saveDraft" @cancel="draftForm = undefined" />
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
        <RouterLink :to="specLink(current.source.specId, current.id)">{{ current.source.title }} · 原 Spec 验收</RouterLink>
        <Badge variant="secondary">{{ taskLabels[current.status] || current.status }}</Badge>
        <span v-if="current.scope">修订 {{ current.scope.revision }}</span>
        <span>采用版本 <code :title="current.source.version">{{ current.source.version.slice(0, 12) }}</code></span>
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
        <h3>原轮与派发</h3>
        <ul v-if="current.rounds.length" class="delivery-list">
          <li v-for="item in [...current.rounds].reverse()" :key="item.id">
            <span>{{ item.role === 'review' ? '只读核对' : item.edit ? '候选编辑' : '实现核对' }} · 修订 {{ item.revision }}<span v-if="item.job?.assistant"> · {{ item.job.assistant }}</span></span>
            <Badge variant="secondary">{{ item.withdrawn ? '原请求已关闭' : item.job ? jobLabels[item.job.status] || item.job.status : '未查到受理作业' }}</Badge>
            <small v-if="item.job?.startedAt">ACP 已确认接收</small>
            <small v-else-if="item.job?.dispatchUncertain">ACP 受理待核对</small>
            <small v-if="item.settledLocallyAt">本机工程访问已关闭</small>
            <Button v-if="item.job && item.readable" type="button" variant="ghost" size="sm" @click="openRound(item.id)">查看原轮</Button>
            <small v-if="!item.readable">原轮所关联的工程已不可访问</small>
            <Button v-if="item.readable && !item.job && !item.withdrawn && !preview" type="button" variant="outline" size="sm" :disabled="busy" @click="recoverPreview(item.requestId)">恢复预览</Button>
            <Button v-if="!item.withdrawn && (!item.job || (item.job.status === 'recoveryRequired' && !item.settledLocallyAt))" type="button" variant="outline" size="sm" :disabled="busy" @click="reconcile(item.requestId)">核对原请求并关闭未决授权</Button>
            <Button v-if="item.job && !finishedJobs.includes(item.job.status)" type="button" variant="outline" size="sm" :disabled="busy" @click="reconcile(item.requestId, true)">{{ item.stopRequested ? '核对并重试停止' : '停止原轮' }}</Button>
            <Button v-if="item.job?.status === 'recoveryRequired' && !item.settledLocallyAt" type="button" variant="outline" size="sm" :disabled="busy" @click="reconcile(item.requestId, true)">终止遗留 ACP 进程并核对</Button>
            <p v-if="item.job?.error" class="muted">{{ item.job.error.message }}</p>
          </li>
        </ul>
        <section v-if="round" class="delivery-inset" aria-label="原 Bot 轮次">
          <div class="delivery-heading"><h4>原 Bot 轮次</h4>
            <Button type="button" size="sm" variant="ghost" @click="router.replace({ query: { ...route.query, deliveryRound: undefined } })">收起原轮</Button>
          </div>
          <p><code>{{ round.job.id }}</code> · {{ jobLabels[round.job.status] || round.job.status }}</p>
          <p v-if="round.sessionAvailable">ACP 会话 <code>{{ round.sessionId }}</code></p>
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
          <p>{{ preview.plan.round.assistantName }} · {{ preview.plan.round.edit ? '编辑候选' : '只读' }} · DSH ACP {{ preview.plan.actualModel?.id }}</p>
          <p><code>{{ preview.plan.candidatePath || preview.plan.project.path }}</code> · <code>{{ preview.plan.baseline }}</code></p>
          <pre>{{ preview.plan.prompt }}</pre>
          <div class="inline-actions">
            <Button type="button" :disabled="busy" @click="dispatch">{{ preview.plan.round.edit ? '批准本轮候选编辑并发送' : '确认只读派发' }}</Button>
            <Button type="button" variant="outline" :disabled="busy" @click="reconcile(preview.requestId)">撤回本轮预览</Button>
          </div>
        </section>
      </section>

      <DeliveryAutonomyPanel v-if="current.scope" :delivery="current" @changed="reload(true)" />

      <section v-if="current.candidate?.created || current.freezes.length" class="delivery-section">
        <h3>候选差异</h3>
        <form v-if="available && current.candidate?.created && !current.candidate.missing" class="delivery-form" @submit.prevent="freezeCandidate">
          <label>人工核对与接收依据<textarea v-model="manualBasis" rows="2" placeholder="存在来源待核实的变化时填写" maxlength="8000" /></label>
          <Button type="submit" variant="outline" :disabled="busy">核对并冻结差异</Button>
        </form>
        <div v-if="current.freezes.some(item => item.id !== frozen?.version.id)" class="inline-actions">
          <Button v-for="item in current.freezes" :key="item.id" type="button" size="sm" variant="outline" :disabled="busy" @click="showFrozen(item.id)">查看 {{ item.digest.slice(0, 10) }}</Button>
        </div>
        <div v-if="requestedFrozenChanged || requestedFrozenError" class="delivery-inset" role="status">
          <div class="delivery-heading">
            <h4>候选版本已变化</h4>
            <Button v-if="frozen" type="button" variant="outline" size="sm" @click="switchToCurrentCandidate">查看当前候选</Button>
          </div>
          <p v-if="requestedFrozenError">
            卡片指向的历史候选 <code>{{ requestedFrozen }}</code> 当前不可访问（{{ requestedFrozenError }}）。请显式切换到当前生效候选办理。
          </p>
          <p v-else>
            卡片指向历史候选 <code>{{ requestedFrozen }}</code>，当前生效候选已更新为 <code>{{ frozen?.version.digest.slice(0, 12) }}</code>。当前仅只读回看旧版，如需办理请点击「查看当前候选」。
          </p>
        </div>
        <div v-if="displayedFreeze" class="delivery-inset">
          <div class="delivery-heading">
            <h4>{{ viewingHistory ? '历史冻结差异' : '当前冻结差异' }}</h4>
            <Button v-if="viewingHistory && frozen" type="button" variant="outline" size="sm" @click="switchToCurrentCandidate">查看当前候选</Button>
          </div>
          <p>冻结摘要 <code>{{ displayedFreeze.version.digest }}</code></p>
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

      <section v-if="(current.scope && frozen) || current.receipts?.length" class="delivery-section">
        <h3>逐项证据与验收</h3>
        <details v-for="item in current.scope?.items" :key="item.id">
          <summary>{{ item.id }}<span v-if="item.mandatory"> · 必验</span> · {{ outcomeLabels[itemOutcome(item.id)] }}</summary><p>{{ item.text }}</p>
          <ul class="delivery-list">
            <li v-for="row in current.evidence?.filter(row => row.input.itemId === item.id)" :key="row.id">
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
        <form v-if="available && frozen && !viewingHistory && evidenceRounds.length" class="delivery-form"
          method="post" :aria-labelledby="evidenceLabelId" @submit.prevent="saveEvidence">
          <h4 :id="evidenceLabelId">添加验证凭证</h4>
          <label>验收项<SingleSelect v-model="evidence.itemId" :options="evidenceItemOptions" name="itemId" placeholder="选择验收项" required /></label>
          <label>来源轮次<SingleSelect v-model="evidence.jobId" :options="evidenceRoundOptions" name="jobId" placeholder="选择原轮" required /></label>
          <label>验证结果<SingleSelect v-model="evidence.outcome" :options="outcomeOptions" name="outcome" /></label>
          <label>实际命令、CI 作业或人工检查方式<input v-model="evidence.method" name="method" required maxlength="2200" /></label>
          <label>实际验证环境<input v-model="evidence.environment" name="environment" required maxlength="2200" /></label>
          <label>结果摘要<textarea v-model="evidence.observation" name="observation" required rows="3" maxlength="30000" /></label>
          <DeliveryEvidenceBasisFields v-if="evidence.outcome !== 'notRun'" v-model="evidenceBasis"
            :require-content="evidence.outcome !== 'unverified'" />
          <Button type="submit" variant="outline" :disabled="busy">保存验收凭证</Button>
        </form>
        <div v-for="entry in current.reviews" :key="entry.jobId + entry.basis + (entry.createdAt ?? '')" class="delivery-inset">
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
        <form v-if="specId && isOpen && !active && frozen && !viewingHistory && !requestedFrozenError" class="delivery-form" @submit.prevent="decide">
          <p>当前验收版本 <code>{{ frozen.version.digest }}</code></p>
          <p v-if="pendingDecision" class="notice" role="status">
            本入口待核对 · 原验收请求 <code>{{ pendingDecision.requestId }}</code>（决定：{{ pendingDecision.passed ? '通过' : '退回' }}）结果尚待核对。请先核对验收回执，切勿盲目重复提交。
          </p>
          <label>人工验收决定<SingleSelect :model-value="decision.passed ? 'true' : 'false'" :options="decisionOptions" @update:model-value="decision.passed = $event === 'true'" /></label>
          <label>验收说明<textarea v-model="decision.reason" :required="!decision.passed" rows="2" maxlength="8000" /></label>
          <div class="inline-actions"><Button type="submit" :disabled="busy">记录验收决定</Button>
            <Button v-if="pendingDecision" type="button" variant="outline" :disabled="busy" @click="reload()">核对验收回执</Button></div>
        </form>
        <Button v-else-if="!specId" as-child variant="outline"><RouterLink :to="specLink(current.source.specId, current.id)">回原 Spec 验收</RouterLink></Button>
        <article v-for="receipt in current.receipts" :key="receipt.requestId" class="delivery-inset">
          <h4>验收回执 · {{ receipt.passed ? '通过' : '退回' }}</h4>
          <p>{{ receipt.operator }} · {{ dateLabel(receipt.createdAt) }}</p>
          <p>采用版本 <code>{{ receipt.source.version }}</code></p>
          <p>冻结摘要 <code>{{ receipt.frozen.digest }}</code></p>
          <p>验收项 {{ receipt.items.join('、') }}</p>
          <p v-if="receipt.reason">{{ receipt.reason }}</p>
          <Button type="button" variant="outline" size="sm" :disabled="busy" @click="showFrozen(receipt.frozen.id)">查看回执对应差异</Button>
          <ul v-if="receipt.evidenceIds.length" class="delivery-list">
            <li v-for="row in receiptEvidence(receipt)" :key="row.id">
              <span>{{ row.input.itemId }} · {{ row.input.method }}</span>
              <Button v-if="row.basisAvailable && row.basisKind" type="button" variant="outline" size="sm" :disabled="busy"
                :aria-expanded="basisDetail?.id === row.id" :aria-controls="evidenceDetailId" @click="showEvidence(row.id)">
                查看{{ evidenceBasisLabels[row.basisKind] }}
              </Button>
              <span v-else class="muted">依据待核实</span>
              <Button v-if="row.canAttachBasis" type="button" variant="outline" size="sm" :disabled="busy"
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
      <div v-if="isOpen || current.status === 'canceling'" class="inline-actions">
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
