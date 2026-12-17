<script setup lang="ts">
import { RouterLink, useRoute } from 'vue-router'
import { computed, nextTick, onUnmounted, reactive, ref, shallowRef, watch } from 'vue'
import { useMemoryDistill } from '@/hooks/useMemoryDistill'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { Button } from '@/components/ui/button'
import SingleSelect from '@/components/SingleSelect.vue'
import { dshReadOnlyView, errorMessage } from '@/services/workbench'
import {
  generateMandateHandoff,
  stopConversationHandoff,
  type BotHandoffDraft,
  type BotHandoffSections,
} from '@/services/workbench-bots'
import {
  autonomyRequestId,
  bindDeliveryTriage,
  createTriageDraft,
  getDeliveryTriage,
  getMandateDetail,
  getProjectVerifiers,
  getVerifierCapability,
  getVerifierCredential,
  ignoreTriageItem,
  issueDeliveryMandate,
  listDeliveryMandates,
  refreshDeliveryTriage,
  resolveMandateSuspension,
  revokeMandate,
  unbindDeliveryTriage,
  type DeliveryTriageView,
  type MandateDetailView,
  type StoredMandate,
  type StoredTriageDraft,
  type StoredTriageItem,
  type StoredVerifierCredential,
  type StoredVerifierSpec,
  type VerifierCapabilityResult,
} from '@/services/workbench-autonomy'
import type { DeliveryView } from '@/services/workbench-delivery'
import { useAutonomyActions } from '../hooks/useAutonomyActions'
import MandateChainCard from './MandateChainCard.vue'
import MrTriageSection, { type MrBindFormState } from './MrTriageSection.vue'

const route = useRoute()
let focusedTriage = false
const props = defineProps<{
  delivery: DeliveryView
}>()

const emit = defineEmits<{
  occupied: [value: boolean]
  changed: []
}>()

const capability = shallowRef<VerifierCapabilityResult>()
const projectVerifiers = shallowRef<StoredVerifierSpec[]>([])
const mandates = shallowRef<StoredMandate[]>([])
const selectedMandateId = shallowRef('')
const mandateDetail = shallowRef<MandateDetailView>()
const credentialDetail = shallowRef<{ credential: StoredVerifierCredential; logText: string }>()
const triage = shallowRef<DeliveryTriageView>()
const activeDraft = shallowRef<StoredTriageDraft>()
const draftDismissed = shallowRef(false)
const seededSuspendForId = shallowRef('')
const mandateHandoffDraft = shallowRef<BotHandoffDraft | null>(null)
const handoffBusy = shallowRef(false)
const cleanHandoffSections = reactive<BotHandoffSections>({
  goalAndStage: '',
  confirmedDecisions: '',
  filesAndState: '',
  excludedAttempts: '',
  pendingConstraints: '',
  nextSteps: '',
})
const { distillBusy, distillRun, distillNotice, distillError, startDistill, stopDistill } =
  useMemoryDistill('mandate', () => mandateDetail.value?.mandate.id, () => emit('changed'))

const {
  statusLabels,
  handoffFieldDefs,
  splitLines,
  toggleList,
  computeRepoDigest,
  renderHandoffMarkdown,
} = useAutonomyActions()

function clearCleanHandoff() {
  mandateHandoffDraft.value = null
  for (const field of handoffFieldDefs) cleanHandoffSections[field.key] = ''
}

function renderCleanHandoffMarkdown(): string | null {
  return renderHandoffMarkdown(cleanHandoffSections)
}

const busy = shallowRef(false)
const error = shallowRef('')
const notice = shallowRef('')
let abortCtrl: AbortController | undefined

const mandateForm = reactive({
  readPathsText: '',
  forbiddenDirsText: '',
  writePathsText: '',
  requiredVerifierIds: [] as string[],
  optionalVerifierIds: [] as string[],
  maxRounds: 4,
  verifierTimeoutSeconds: 120,
  maxActiveMinutes: 30,
  sameErrorThreshold: 3,
  maxTokens: '' as string | number,
  autoReviewEnabled: false,
  autoReviewMaterialsText: '',
  autoReviewQuestion: '',
  acknowledgeExistingChanges: false,
})

const suspendForm = reactive({
  answer: '',
  addReadPathsText: '',
  addWritePathsText: '',
  additionalRounds: 2,
  additionalActiveMinutes: 15,
  sameErrorThreshold: 3,
  maxTokens: '' as string | number,
  requiredVerifierIds: [] as string[],
  optionalVerifierIds: [] as string[],
  contextMode: 'continue' as 'continue' | 'clean',
  acknowledgeExternalModification: false,
})

const bindForm = ref<MrBindFormState>({
  platform: 'github',
  origin: 'https://github.com',
  slug: '',
  mrNumber: 1,
})
const contextModeOptions = [
  { value: 'continue', label: '延续已有会话' },
  { value: 'clean', label: '干净上下文重开' },
]

const ignoreReasonMap = ref<Record<string, string>>({})

const enabledVerifiers = computed(() => projectVerifiers.value.filter(v => v.enabled))
const selectedRequiredVerifiers = computed(() =>
  enabledVerifiers.value.filter(v => mandateForm.requiredVerifierIds.includes(v.id)),
)
const selectedOptionalVerifiers = computed(() =>
  enabledVerifiers.value.filter(v => mandateForm.optionalVerifierIds.includes(v.id)),
)
const implementProjectId = computed(() => props.delivery.scope?.implement.checkout.projectId ?? '')
const latestMandate = computed(() => mandates.value[mandates.value.length - 1] ?? null)
const mandatePathError = computed(() => {
  const paths = splitLines(mandateForm.writePathsText)
  if (!paths.length) return '请填写允许写入的文件或目录。'
  if (paths.some(path => ['*', '**', '.'].includes(path))) return '自动修复需要具体文件或目录，不支持通配符或工程根目录。'
  return ''
})
const mandateHint = computed(() => {
  const { candidate, status } = props.delivery
  if (['passed', 'returned', 'canceled', 'canceling'].includes(status)) return '当前任务已结束或正在取消。'
  if (['running', 'stopPending', 'admissionPending'].includes(status)) return '请先等待当前执行结束或核对未决请求。'
  if (!candidate?.created || candidate.missing) return '请先在工程范围中检查候选工作区。'
  if (!capability.value?.ready) return '请先检查当前设备的验证能力。'
  if (!selectedRequiredVerifiers.value.length) return '至少选择一项必跑的验证命令。'
  return mandatePathError.value
})
const hasRunningMandate = computed(() =>
  mandates.value.some(m => ['queued', 'running', 'frozen', 'auto_review', 'revoking'].includes(m.status)),
)

watch(hasRunningMandate, value => emit('occupied', value), { immediate: true })

function syncSuspendDefaults(detail: MandateDetailView | undefined) {
  if (!detail || detail.mandate.status !== 'suspended' || seededSuspendForId.value === detail.mandate.id) return
  seededSuspendForId.value = detail.mandate.id
  suspendForm.sameErrorThreshold = detail.mandate.budget.sameErrorThreshold
  suspendForm.maxTokens = detail.mandate.budget.maxTokens ?? ''
  suspendForm.requiredVerifierIds = detail.mandate.verifiers.required.map(v => v.id)
  suspendForm.optionalVerifierIds = detail.mandate.verifiers.optional.map(v => v.id)
}

function dismissDraft() {
  draftDismissed.value = true
  activeDraft.value = undefined
}

async function loadAll(quiet = false) {
  abortCtrl?.abort()
  const ctrl = new AbortController()
  abortCtrl = ctrl
  if (!quiet) error.value = ''
  try {
    const projectId =
      (props.delivery.scope?.draft as { implement?: { projectId?: string } } | undefined)?.implement?.projectId
      ?? props.delivery.scope?.implement?.checkout?.projectId
    const [cap, list, tri, projVer] = await Promise.all([
      getVerifierCapability(false, ctrl.signal),
      listDeliveryMandates(props.delivery.id, ctrl.signal),
      getDeliveryTriage(props.delivery.id, ctrl.signal),
      projectId ? getProjectVerifiers(projectId, ctrl.signal) : Promise.resolve(null),
    ])
    if (ctrl.signal.aborted) return
    capability.value = cap
    mandates.value = list
    triage.value = tri
    projectVerifiers.value = projVer?.items ?? []

    if (!mandateForm.writePathsText && props.delivery.scope?.implement.paths.length) {
      mandateForm.writePathsText = props.delivery.scope.implement.paths.join('\n')
    }
    if (mandateForm.requiredVerifierIds.length === 0 && enabledVerifiers.value.length > 0) {
      mandateForm.requiredVerifierIds = [enabledVerifiers.value[0]!.id]
    }
    if (!activeDraft.value && !draftDismissed.value && tri.drafts.length > 0 && tri.binding?.status === 'active') {
      const validDraft = [...tri.drafts]
        .reverse()
        .find(d => d.sourceItemIds.every(id => tri.items.some(i => i.id === id && i.lifecycle === 'active' && i.verdict === 'in_spec')))
      if (validDraft) {
        activeDraft.value = validDraft
      }
    }
    if (tri.binding) {
      bindForm.value = {
        platform: tri.binding.platform,
        origin: tri.binding.origin,
        slug: tri.binding.slug,
        mrNumber: tri.binding.mrNumber,
      }
    }

    const requested = typeof route.query.mandate === 'string' ? route.query.mandate : ''
    const targetId = [selectedMandateId.value, requested].find(id => id && list.some(mandate => mandate.id === id))
      ?? list.at(-1)?.id ?? ''
    selectedMandateId.value = targetId
    if (targetId) {
      const detail = await getMandateDetail(targetId, ctrl.signal)
      if (!ctrl.signal.aborted) {
        mandateDetail.value = detail
        syncSuspendDefaults(detail)
      }
    } else {
      mandateDetail.value = undefined
    }
    if (route.query.section === 'triage' && !focusedTriage && !ctrl.signal.aborted) {
      await nextTick()
      const heading = document.getElementById('delivery-triage-heading')
      if (heading && !ctrl.signal.aborted) {
        focusedTriage = true
        heading.scrollIntoView({ block: 'start' })
        heading.focus({ preventScroll: true })
      }
    }
  } catch (cause) {
    if (!ctrl.signal.aborted && !quiet) error.value = errorMessage(cause)
  }
}

async function selectMandate(id: string) {
  selectedMandateId.value = id
  credentialDetail.value = undefined
  clearCleanHandoff()
  try {
    mandateDetail.value = await getMandateDetail(id)
    syncSuspendDefaults(mandateDetail.value)
  } catch (cause) {
    error.value = errorMessage(cause)
  }
}

async function handleGenerateMandateHandoff() {
  const detail = mandateDetail.value
  if (!detail || handoffBusy.value || dshReadOnlyView.value) return
  handoffBusy.value = true
  error.value = ''
  notice.value = ''
  try {
    const res = await generateMandateHandoff(detail.mandate.id)
    mandateHandoffDraft.value = res.draft
    for (const field of handoffFieldDefs) {
      cleanHandoffSections[field.key] = res.draft.sections[field.key] ?? ''
    }
    notice.value = '已生成 6 栏干净续跑交接摘要，可按需核对微调后签发续跑。'
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    handoffBusy.value = false
  }
}

async function handleStopMandateHandoff() {
  if (!mandateHandoffDraft.value || !handoffBusy.value) return
  try {
    const res = await stopConversationHandoff(mandateHandoffDraft.value.id)
    mandateHandoffDraft.value = res.draft
    notice.value = res.stalledNotice || '已停止本次 Mandate 交接摘要生成。'
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    handoffBusy.value = false
  }
}

async function handleDistillMandate() {
  const detail = mandateDetail.value
  if (!detail || distillBusy.value || dshReadOnlyView.value) return
  await startDistill()
}

async function inspectCredential(credentialId: string) {
  busy.value = true
  error.value = ''
  try {
    credentialDetail.value = await getVerifierCredential(credentialId)
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function issueMandate() {
  if (busy.value || mandateHint.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const parsedMaxTokens = String(mandateForm.maxTokens).trim() ? Number(mandateForm.maxTokens) : null
    const body: Record<string, unknown> = {
      requestId: autonomyRequestId(),
      readPaths: splitLines(mandateForm.readPathsText),
      forbiddenDirs: splitLines(mandateForm.forbiddenDirsText),
      writePaths: splitLines(mandateForm.writePathsText),
      requiredVerifierIds: mandateForm.requiredVerifierIds,
      optionalVerifierIds: mandateForm.optionalVerifierIds.filter(id => !mandateForm.requiredVerifierIds.includes(id)),
      acknowledgeExistingChanges: mandateForm.acknowledgeExistingChanges,
      budget: {
        maxRounds: mandateForm.maxRounds,
        verifierTimeoutMs: mandateForm.verifierTimeoutSeconds * 1000,
        maxActiveDurationMs: mandateForm.maxActiveMinutes * 60 * 1000,
        sameErrorThreshold: mandateForm.sameErrorThreshold,
        ...(parsedMaxTokens && Number.isFinite(parsedMaxTokens) && parsedMaxTokens > 0
          ? { maxTokens: Math.round(parsedMaxTokens) }
          : {}),
      },
      autoReview: mandateForm.autoReviewEnabled
        ? {
            enabled: true,
            materials: splitLines(mandateForm.autoReviewMaterialsText),
            question: mandateForm.autoReviewQuestion.trim() || null,
          }
        : { enabled: false },
    }
    if (activeDraft.value) {
      body.triageSource = activeDraft.value.triageSource
    }
    const created = await issueDeliveryMandate(props.delivery.id, body)
    selectedMandateId.value = created.mandate.id
    mandateDetail.value = created
    activeDraft.value = undefined
    draftDismissed.value = true
    mandateForm.acknowledgeExistingChanges = false
    notice.value = `已签发 Mandate v${created.mandate.revisionNo} 并入队执行。`
    await loadAll(true)
    emit('changed')
  } catch (cause) {
    error.value = errorMessage(cause)
    await loadAll(true)
  } finally {
    busy.value = false
  }
}

async function revokeCurrentMandate(mandate: StoredMandate) {
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await revokeMandate(mandate.id, mandate.version)
    notice.value = `已触发 Mandate v${mandate.revisionNo} 紧急撤权。`
    await loadAll(true)
    emit('changed')
  } catch (cause) {
    error.value = errorMessage(cause)
    await loadAll(true)
  } finally {
    busy.value = false
  }
}

async function resolveSuspended(action: 'answer_question' | 'revise_and_resume' | 'manual_handoff' | 'cancel') {
  const detail = mandateDetail.value
  if (!detail) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    let body: Record<string, unknown>
    if (action === 'answer_question') {
      body = {
        action,
        version: detail.mandate.version,
        requestId: autonomyRequestId(),
        answer: suspendForm.answer.trim(),
        acknowledgeExternalModification: suspendForm.acknowledgeExternalModification,
      }
    } else if (action === 'revise_and_resume') {
      const parsedSuspendTokens = String(suspendForm.maxTokens).trim() ? Number(suspendForm.maxTokens) : null
      body = {
        action,
        version: detail.mandate.version,
        requestId: autonomyRequestId(),
        contextMode: suspendForm.contextMode,
        addReadPaths: splitLines(suspendForm.addReadPathsText),
        addWritePaths: splitLines(suspendForm.addWritePathsText),
        ...(suspendForm.requiredVerifierIds.length ? { requiredVerifierIds: suspendForm.requiredVerifierIds } : {}),
        optionalVerifierIds: suspendForm.optionalVerifierIds.filter(id => !suspendForm.requiredVerifierIds.includes(id)),
        additionalRounds: suspendForm.additionalRounds,
        additionalActiveDurationMs: Math.max(0, Math.round(suspendForm.additionalActiveMinutes * 60 * 1000)),
        sameErrorThreshold: suspendForm.sameErrorThreshold,
        ...(parsedSuspendTokens && Number.isFinite(parsedSuspendTokens) && parsedSuspendTokens > 0
          ? { maxTokens: Math.round(parsedSuspendTokens) }
          : {}),
        ...(suspendForm.contextMode === 'clean' && renderCleanHandoffMarkdown()
          ? { cleanHandoffSummary: renderCleanHandoffMarkdown() }
          : {}),
        acknowledgeExternalModification: suspendForm.acknowledgeExternalModification,
      }
    } else {
      body = { action, version: detail.mandate.version }
    }
    const res = await resolveMandateSuspension(detail.mandate.id, body)
    selectedMandateId.value = res.mandate.id
    mandateDetail.value = res
    seededSuspendForId.value = ''
    clearCleanHandoff()
    suspendForm.answer = ''
    suspendForm.addReadPathsText = ''
    suspendForm.addWritePathsText = ''
    suspendForm.acknowledgeExternalModification = false
    notice.value = `已处置挂起 Mandate（当前状态：${statusLabels[res.mandate.status]}）。`
    await loadAll(true)
    emit('changed')
  } catch (cause) {
    error.value = errorMessage(cause)
    await loadAll(true)
  } finally {
    busy.value = false
  }
}

async function bindMr() {
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const form = bindForm.value
    const slug = form.slug.trim()
    const origin = form.origin.trim().replace(/\/+$/, '')
    const repositoryId = await computeRepoDigest(form.platform, origin, slug)
    await bindDeliveryTriage(props.delivery.id, {
      repositoryId,
      mrNumber: form.mrNumber,
      platform: form.platform,
      origin,
      slug,
    })
    notice.value = `已显式绑定 ${form.platform} ${slug} #${form.mrNumber}。`
    await loadAll(true)
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function unbindMr() {
  if (!triage.value?.binding) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await unbindDeliveryTriage(props.delivery.id, triage.value.binding.version)
    notice.value = '已解绑 MR，停止后台轮询并收起受限远端正文。'
    await loadAll(true)
  } catch (cause) {
    error.value = errorMessage(cause)
    await loadAll(true)
  } finally {
    busy.value = false
  }
}

async function refreshTriage(useLlm = false) {
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const res = await refreshDeliveryTriage(props.delivery.id, useLlm)
    if (res.error) error.value = `${res.error.code}：${res.error.message}`
    else notice.value = useLlm ? '已完成隔离只读 LLM 深度分诊刷新。' : '已完成 L0 只读分诊刷新。'
    await loadAll(true)
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function exportDraft(item: StoredTriageItem) {
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const draft = await createTriageDraft(item.id)
    draftDismissed.value = false
    activeDraft.value = draft
    if (draft.suggestedWritePaths.length) {
      mandateForm.writePathsText = draft.suggestedWritePaths.join('\n')
    }
    notice.value = `已基于分诊项生成隔离待审 Mandate 草稿（不会自动签发，请核对上方白名单与预算后手工签发）。`
    await loadAll(true)
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function ignoreItem(item: StoredTriageItem) {
  const reason = (ignoreReasonMap.value[item.id] ?? '').trim() || '人工确认暂不处理'
  busy.value = true
  error.value = ''
  try {
    await ignoreTriageItem(item.id, item.version, reason)
    notice.value = '已忽略该分诊条目。'
    await loadAll(true)
  } catch (cause) {
    error.value = errorMessage(cause)
    await loadAll(true)
  } finally {
    busy.value = false
  }
}

watch(
  () => props.delivery.id,
  () => {
    selectedMandateId.value = ''
    focusedTriage = false
    seededSuspendForId.value = ''
    mandateDetail.value = undefined
    credentialDetail.value = undefined
    activeDraft.value = undefined
    draftDismissed.value = false
    void loadAll()
  },
  { immediate: true },
)

useRealtimeTopic(
  () => {
    const id = props.delivery.id
    return id && /^[0-9a-f]{32}$/.test(id) ? [`delivery:${id}`, 'queue'] : 'queue'
  },
  () => {
    void loadAll(true).then(() => {
      if (!hasRunningMandate.value) emit('changed')
    })
  },
)

onUnmounted(() => {
  abortCtrl?.abort()
})
</script>

<template>
  <section class="delivery-section" aria-label="有界自驱 Mandate 与 L0 分诊">
    <div class="delivery-heading">
      <div>
        <h3 id="delivery-mandate-heading" tabindex="-1">自动修复与只读排查</h3>
        <small>所有写入受不可变 Mandate 路径白名单与受控验证器约束，最终仍须人工验收。</small>
      </div>
      <Button type="button" variant="outline" size="sm" :disabled="busy" @click="loadAll()">刷新自驱状态</Button>
    </div>

    <p v-if="error" role="alert" class="notice error">{{ error }}</p>
    <p v-if="notice" role="status" class="notice">{{ notice }}</p>

    <div v-if="capability && !capability.ready" class="delivery-inset">
      <strong>当前设备无法安全执行自动修复</strong>
      <span>{{ capability.reason || capability.missingCapabilities.join(', ') }}</span>
    </div>

    <p v-if="distillError || distillNotice" class="text-xs" :class="{ 'text-destructive': distillError }" role="status">{{ distillError || distillNotice }}</p>
    <MandateChainCard
      :mandates="mandates"
      :selected-mandate-id="selectedMandateId"
      :mandate-detail="mandateDetail"
      :credential-detail="credentialDetail"
      :busy="busy"
      :read-only="dshReadOnlyView"
      :distill-busy="distillBusy"
      :distill-run="distillRun"
      @select-mandate="selectMandate"
      @revoke-mandate="revokeCurrentMandate"
      @distill-mandate="handleDistillMandate"
      @stop-distill-mandate="stopDistill"
      @inspect-credential="inspectCredential"
      @changed="emit('changed')"
    >
      <template #suspended>
        <!-- Suspended Escalation Resolution Card -->
        <form
          v-if="mandateDetail && mandateDetail.mandate.status === 'suspended'"
          class="delivery-form"
          @submit.prevent="resolveSuspended(mandateDetail.cycle.suspendedCategory === 'business_question' && mandateDetail.cycle.pendingQuestion ? 'answer_question' : 'revise_and_resume')"
        >
          <h4>挂起升级单（{{ mandateDetail.cycle.suspendedCategory }}）</h4>
          <p>{{ mandateDetail.cycle.suspendedMessage }}</p>
          <p v-if="mandateDetail.cycle.externalModificationDetected" class="notice error">
            检测到候选工作区在挂起期间被外部改动，请核对后显式勾选确认再续跑。
          </p>
          <label v-if="mandateDetail.cycle.externalModificationDetected" class="delivery-check">
            <input v-model="suspendForm.acknowledgeExternalModification" type="checkbox" /> 我已核对并确认接收外部改动
          </label>

          <template v-if="mandateDetail.cycle.suspendedCategory === 'business_question' && mandateDetail.cycle.pendingQuestion">
            <p><strong>待答业务问题：</strong>{{ mandateDetail.cycle.pendingQuestion.prompt }}</p>
            <p v-if="mandateDetail.cycle.pendingQuestion.reason" class="muted">
              提问背景：{{ mandateDetail.cycle.pendingQuestion.reason }}
            </p>
            <div v-if="mandateDetail.cycle.pendingQuestion.options.length" class="inline-actions">
              <Button
                v-for="opt in mandateDetail.cycle.pendingQuestion.options"
                :key="opt"
                type="button"
                size="sm"
                :variant="suspendForm.answer === opt ? 'default' : 'outline'"
                @click="suspendForm.answer = opt"
              >
                {{ opt }}
              </Button>
            </div>
            <label>
              业务拍板答复（沿用原 Mandate v{{ mandateDetail.mandate.revisionNo }} 续跑）
              <textarea v-model="suspendForm.answer" rows="2" required />
            </label>
            <div class="inline-actions">
              <Button type="submit" :disabled="busy">提交答复并续跑</Button>
              <Button type="button" variant="outline" :disabled="busy" @click="resolveSuspended('manual_handoff')">回归手工</Button>
              <Button type="button" variant="ghost" :disabled="busy" @click="resolveSuspended('cancel')">取消终结</Button>
            </div>
          </template>

          <template v-else>
            <div class="delivery-fields">
              <label>
                新增允许读取路径（可选，每行一个相对路径）
                <textarea v-model="suspendForm.addReadPathsText" rows="2" />
              </label>
              <label>
                增量追加写入路径（可选，每行一个相对路径，签发 v{{ mandateDetail.mandate.revisionNo + 1 }}）
                <textarea v-model="suspendForm.addWritePathsText" rows="2" />
              </label>
            </div>
            <div class="delivery-budget">
              <label>
                追加轮次预算
                <input v-model.number="suspendForm.additionalRounds" type="number" min="0" max="24" />
              </label>
              <label>
                追加活跃时长(分)
                <input v-model.number="suspendForm.additionalActiveMinutes" type="number" min="0" max="240" />
              </label>
              <label>
                同错熔断阈值
                <input v-model.number="suspendForm.sameErrorThreshold" type="number" min="1" max="10" />
              </label>
              <label>
                Token 上限(可选)
                <input v-model="suspendForm.maxTokens" type="number" min="1" placeholder="不限" />
              </label>
            </div>
            <fieldset v-if="enabledVerifiers.length">
              <legend>续跑锁定必跑验证项（至少保留 1 项）</legend>
              <label v-for="v in enabledVerifiers" :key="'sus-req-' + v.id" class="delivery-check">
                <input
                  type="checkbox"
                  :checked="suspendForm.requiredVerifierIds.includes(v.id)"
                  @change="toggleList(suspendForm.requiredVerifierIds, v.id)"
                />
                <span>{{ v.name }}（<code>{{ v.id }}</code>）</span>
              </label>
            </fieldset>
            <fieldset v-if="enabledVerifiers.length > 1">
              <legend>续跑可选受控验证项（按需筛选/辅助验证）</legend>
              <label v-for="v in enabledVerifiers" :key="'sus-opt-' + v.id" class="delivery-check">
                <input
                  type="checkbox"
                  :checked="suspendForm.optionalVerifierIds.includes(v.id)"
                  :disabled="suspendForm.requiredVerifierIds.includes(v.id)"
                  @change="toggleList(suspendForm.optionalVerifierIds, v.id)"
                />
                <span>{{ v.name }}（<code>{{ v.id }}</code>）</span>
              </label>
            </fieldset>
            <label>
              续跑上下文模式
              <SingleSelect v-model="suspendForm.contextMode" :options="contextModeOptions" />
            </label>
            <div v-if="suspendForm.contextMode === 'clean'" class="delivery-inset space-y-2 text-xs">
              <div class="delivery-heading">
                <div>
                  <h5>6 栏干净续跑交接摘要（FR-03.3 · 可选）</h5>
                  <small>仅读取安全摘要与验证状态（不触碰受控原生大日志），人工核对并过密钥扫描后注入 v{{ mandateDetail.mandate.revisionNo + 1 }} 首轮。</small>
                </div>
                <div class="inline-actions">
                  <Button type="button" size="sm" variant="outline" :disabled="busy || handoffBusy || dshReadOnlyView" @click="handleGenerateMandateHandoff">
                    {{ handoffBusy ? '正在生成摘要…' : '生成 6 栏交接摘要' }}
                  </Button>
                  <Button v-if="handoffBusy && mandateHandoffDraft" type="button" size="sm" variant="destructive" @click="handleStopMandateHandoff">
                    停止生成
                  </Button>
                  <Button v-if="mandateHandoffDraft || renderCleanHandoffMarkdown()" type="button" size="sm" variant="ghost" @click="clearCleanHandoff">
                    清空交接摘要
                  </Button>
                </div>
              </div>
              <div class="delivery-fields">
                <label v-for="def in handoffFieldDefs" :key="def.key" class="space-y-1">
                  <span>{{ def.label }}</span>
                  <textarea
                    v-model="cleanHandoffSections[def.key]"
                    rows="2"
                    :placeholder="def.hint"
                    class="w-full rounded border bg-background px-2 py-1 text-xs"
                  />
                </label>
              </div>
            </div>
            <div class="inline-actions">
              <Button type="submit" :disabled="busy">签发新修订 v{{ mandateDetail.mandate.revisionNo + 1 }} 续跑</Button>
              <Button type="button" variant="outline" :disabled="busy" @click="resolveSuspended('manual_handoff')">回归手工</Button>
              <Button type="button" variant="ghost" :disabled="busy" @click="resolveSuspended('cancel')">取消终结</Button>
            </div>
          </template>
        </form>
      </template>
    </MandateChainCard>

    <!-- Issue New Mandate v1 Form -->
    <form v-if="!['verify', 'analyze'].includes(delivery.scope?.draft.purpose ?? '') && (!latestMandate || ['manual_handoff', 'terminated'].includes(latestMandate.status))" class="delivery-form mandate-form" @submit.prevent="issueMandate">
      <h4>设置自动修复范围与预算</h4>
      <p v-if="enabledVerifiers.length === 0" class="muted">
        自动修复需要验证命令。请先到
        <RouterLink v-if="implementProjectId" :to="'/projects/' + encodeURIComponent(implementProjectId) + '?section=verifiers'" class="release-link">
          工程详情 → 受控验证器
        </RouterLink>
        <span v-else>「工程详情 → 受控验证器」</span>
        登记并启用至少一项。
      </p>
      <div v-if="delivery.scope" class="mandate-context">
        <h5>确认执行范围</h5>
        <p class="muted">
          来源 Spec <code :title="delivery.source.version">{{ delivery.source.version.slice(0, 12) }}</code>
          <template v-if="delivery.source.artifactDigest"> · 摘要 <code>{{ delivery.source.artifactDigest.slice(0, 12) }}</code></template>
          · 本次选定 {{ delivery.scope.items.length }} 项，其中原规格必验 {{ delivery.scope.items.filter(i => i.mandatory).length }} 项
        </p>
        <p class="muted">
          实现工程 {{ delivery.scope.implement.checkout.name }} · 基线 <code>{{ (delivery.scope.implement.checkout.head ?? '').slice(0, 10) }}</code>
          · 候选分支 <code>{{ delivery.candidate?.branch ?? '尚未创建' }}</code>
        </p>
        <ul v-if="selectedRequiredVerifiers.length || selectedOptionalVerifiers.length" class="delivery-list">
          <li v-for="v in selectedRequiredVerifiers" :key="'prev-req-' + v.id">
            <span><strong>[必跑]</strong> {{ v.name }}：<code>{{ v.command.join(' ') }}</code></span>
            <small>
              筛选策略：{{ v.filter.mode }}
              <template v-if="v.readOnlyCacheDirs.length"> · 只读缓存：{{ v.readOnlyCacheDirs.join('、') }}</template>
            </small>
          </li>
          <li v-for="v in selectedOptionalVerifiers" :key="'prev-opt-' + v.id">
            <span>[可选] {{ v.name }}：<code>{{ v.command.join(' ') }}</code></span>
            <small>筛选策略：{{ v.filter.mode }}</small>
          </li>
        </ul>
      </div>
      <div>
        <h5>自动修复权限</h5>
        <small>每行填写一个工程相对路径。自动修复需要单独指定写入范围。</small>
      </div>
      <div class="delivery-fields">
        <label>允许写入路径
          <textarea v-model="mandateForm.writePathsText" :aria-invalid="!!mandatePathError && !!mandateForm.writePathsText" rows="2" placeholder="例如 src/components/" required />
        </label>
        <label>允许读取路径（选填）
          <textarea v-model="mandateForm.readPathsText" rows="2" placeholder="留空可读未被禁止的路径" />
        </label>
      </div>
      <label>禁止读取和写入的目录（选填）
        <textarea v-model="mandateForm.forbiddenDirsText" rows="2" placeholder="例如 secrets/&#10;deploy/" />
      </label>
      <fieldset v-if="enabledVerifiers.length">
        <legend>必跑受控验证项（至少勾选 1 项）</legend>
        <label v-for="v in enabledVerifiers" :key="v.id" class="delivery-check">
          <input
            type="checkbox"
            :checked="mandateForm.requiredVerifierIds.includes(v.id)"
            @change="toggleList(mandateForm.requiredVerifierIds, v.id)"
          />
          <span>{{ v.name }}（<code>{{ v.id }}</code>）</span>
        </label>
      </fieldset>
      <fieldset v-if="enabledVerifiers.length > 1">
        <legend>可选受控验证项（按需筛选运行）</legend>
        <label v-for="v in enabledVerifiers" :key="'opt-' + v.id" class="delivery-check">
          <input
            type="checkbox"
            :checked="mandateForm.optionalVerifierIds.includes(v.id)"
            :disabled="mandateForm.requiredVerifierIds.includes(v.id)"
            @change="toggleList(mandateForm.optionalVerifierIds, v.id)"
          />
          <span>{{ v.name }}（<code>{{ v.id }}</code>）</span>
        </label>
      </fieldset>
      <h5>执行上限</h5>
      <div class="delivery-budget">
        <label>最大轮次<input v-model.number="mandateForm.maxRounds" type="number" min="1" max="24" required /></label>
        <label>单次验证超时(秒)<input v-model.number="mandateForm.verifierTimeoutSeconds" type="number" min="1" max="1800" required /></label>
        <label>活跃总时长(分)<input v-model.number="mandateForm.maxActiveMinutes" type="number" min="1" max="240" required /></label>
        <label>同错熔断阈值<input v-model.number="mandateForm.sameErrorThreshold" type="number" min="1" max="10" required /></label>
        <label>Token 上限(可选)<input v-model="mandateForm.maxTokens" type="number" min="1" placeholder="不限" /></label>
      </div>
      <label v-if="delivery.scope?.review" class="delivery-check">
        <input v-model="mandateForm.autoReviewEnabled" type="checkbox" /> 冻结后自动触发预批准只读跨仓核对
      </label>
      <label v-if="mandateForm.autoReviewEnabled && delivery.scope?.review">
        指定预锁定核对仓资料文件（可选，每行一个相对路径，将锁定内容摘要防漂移）
        <textarea v-model="mandateForm.autoReviewMaterialsText" rows="2" placeholder="例如 docs/arch.md" />
      </label>
      <label v-if="mandateForm.autoReviewEnabled && delivery.scope?.review">
        链式核对重点问题（可选）
        <input v-model="mandateForm.autoReviewQuestion" maxlength="2000" />
      </label>
      <label class="delivery-check">
        <input v-model="mandateForm.acknowledgeExistingChanges" type="checkbox" /> 候选工作区若含前序未冻结合法改动，我已核对并确认承接为起点
      </label>
      <div class="inline-actions">
        <Button type="submit" :disabled="busy || !!mandateHint">
          签发并入队 Mandate
        </Button>
        <small v-if="mandateHint" role="status">{{ mandateHint }}</small>
      </div>
    </form>

    <MrTriageSection
      v-model:bind-form="bindForm"
      :spec-id="delivery.source.specId"
      :triage="triage"
      :active-draft="activeDraft"
      :ignore-reason-map="ignoreReasonMap"
      :busy="busy"
      @update:ignore-reason="(id, val) => { ignoreReasonMap[id] = val }"
      @dismiss-draft="dismissDraft"
      @bind-mr="bindMr"
      @unbind-mr="unbindMr"
      @refresh-triage="refreshTriage"
      @export-draft="exportDraft"
      @ignore-item="ignoreItem"
    />
  </section>
</template>

<style scoped>
.delivery-budget { display: grid; align-items: end; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(min(128px, 100%), 1fr)); }
.mandate-form h5 { font-weight: 600; font-size: 13px; }
.mandate-context { display: grid; gap: 6px; min-width: 0; padding-block: 10px; border-block: 1px solid var(--yss-colors-border); }
.mandate-context li:last-child { border: 0; }
</style>
