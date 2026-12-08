<script setup lang="ts">
import { RouterLink, useRoute } from 'vue-router'
import { computed, nextTick, onUnmounted, reactive, ref, shallowRef, watch } from 'vue'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import SingleSelect from '@/components/SingleSelect.vue'
import BotQueuedNotesBar from './BotQueuedNotesBar.vue'
import { dateLabel, dshReadOnlyView, errorMessage } from '@/services/workbench'
import {
  generateMandateHandoff,
  runMemoryDistill,
  stopConversationHandoff,
  stopMemoryDistill,
  type BotDistillRunItem,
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
  type MandateStatus,
  type StoredMandate,
  type StoredTriageDraft,
  type StoredTriageItem,
  type StoredVerifierCredential,
  type StoredVerifierSpec,
  type VerifierCapabilityResult,
} from '@/services/workbench-autonomy'
import type { DeliveryView } from '@/services/workbench-delivery'

const route = useRoute()
let focusedTriage = false
const props = defineProps<{
  delivery: DeliveryView
}>()

const emit = defineEmits<{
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
const distillBusy = shallowRef(false)
const distillRun = shallowRef<BotDistillRunItem | null>(null)

const handoffFieldDefs: Array<{ key: keyof BotHandoffSections; label: string; hint: string }> = [
  { key: 'goalAndStage', label: '任务目标与当前阶段', hint: '明确交接终点与当前进展' },
  { key: 'confirmedDecisions', label: '已确认的业务决策与口径', hint: '新修订须直接沿用的共识' },
  { key: 'filesAndState', label: '涉及文件路径与当前状态', hint: '候选工作树、修改与验证现状' },
  { key: 'excludedAttempts', label: '已尝试并排除的方案及原因', hint: '避免新修订重复踩坑' },
  { key: 'pendingConstraints', label: '必须保留的未决约束与红线', hint: '路径白名单与验证境界' },
  { key: 'nextSteps', label: '推荐的下一步动作', hint: '干净续跑首轮即可执行' },
]

function clearCleanHandoff() {
  mandateHandoffDraft.value = null
  for (const field of handoffFieldDefs) cleanHandoffSections[field.key] = ''
}

function renderCleanHandoffMarkdown(): string | null {
  const parts = handoffFieldDefs
    .map(def => {
      const value = cleanHandoffSections[def.key].trim()
      return value ? `# ${def.label}\n${value}` : ''
    })
    .filter(Boolean)
  return parts.length > 0 ? parts.join('\n\n') : null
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

const bindForm = reactive({
  platform: 'github' as 'github' | 'gitlab',
  origin: 'https://github.com',
  slug: '',
  mrNumber: 1,
})
const contextModeOptions = [
  { value: 'continue', label: '延续已有会话' },
  { value: 'clean', label: '干净上下文重开' },
]
const bindPlatformOptions = [
  { value: 'github', label: 'GitHub' },
  { value: 'gitlab', label: 'GitLab' },
]

const ignoreReasonMap = ref<Record<string, string>>({})

const statusLabels: Record<MandateStatus, string> = {
  queued: '排队等待',
  running: '有界自驱中',
  suspended: '挂起待处置',
  paused: '重启已暂停',
  revoking: '撤权封闭中',
  revoking_paused: '撤权中断待核实',
  frozen: '已冻结',
  auto_review: '自动只读核对中',
  ready_accept: '待人工验收',
  superseded: '已被新修订替代',
  manual_handoff: '已回归手工',
  terminated: '已终结',
}

const verdictLabels: Record<StoredTriageItem['verdict'], string> = {
  in_spec: 'Spec 内缺陷（可导草稿）',
  out_of_spec: '超范围 / 需修 Spec',
  insufficient_info: '信息不足待核实',
}

const enabledVerifiers = computed(() => projectVerifiers.value.filter(v => v.enabled))
const selectedRequiredVerifiers = computed(() =>
  enabledVerifiers.value.filter(v => mandateForm.requiredVerifierIds.includes(v.id)),
)
const selectedOptionalVerifiers = computed(() =>
  enabledVerifiers.value.filter(v => mandateForm.optionalVerifierIds.includes(v.id)),
)
const implementProjectId = computed(() => props.delivery.scope?.implement.checkout.projectId ?? '')
const latestMandate = computed(() => mandates.value[mandates.value.length - 1] ?? null)
const canIssueMandate = computed(() =>
  Boolean(props.delivery.candidate?.created && !props.delivery.candidate.missing && capability.value?.ready && enabledVerifiers.value.length > 0),
)
const hasRunningMandate = computed(() =>
  mandates.value.some(m => ['queued', 'running', 'frozen', 'auto_review', 'revoking'].includes(m.status)),
)

function splitLines(text: string): string[] {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

function toggleList(list: string[], id: string) {
  const idx = list.indexOf(id)
  if (idx >= 0) list.splice(idx, 1)
  else list.push(id)
}

async function computeRepoDigest(platform: string, origin: string, slug: string): Promise<string> {
  const key = `${platform}:${origin.replace(/\/+$/, '')}:${platform === 'github' ? slug.toLowerCase() : slug}`
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}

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
      bindForm.platform = tri.binding.platform
      bindForm.origin = tri.binding.origin
      bindForm.slug = tri.binding.slug
      bindForm.mrNumber = tri.binding.mrNumber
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
  distillRun.value = null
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
  distillBusy.value = true
  error.value = ''
  notice.value = ''
  try {
    const res = await runMemoryDistill('mandate', detail.mandate.id)
    distillRun.value = res.run
    notice.value = res.run.notice || `已完成 Mandate 项目事实蒸馏：生成 ${res.run.generatedCount} 条待确认候选（跳重 ${res.run.skippedDuplicateCount} / 过滤活体态 ${res.run.skippedLiveStateCount} / 拦截密钥 ${res.run.blockedSecretCount}）。`
    emit('changed')
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    distillBusy.value = false
  }
}

async function handleStopDistillMandate() {
  if (!distillRun.value || !distillBusy.value) return
  try {
    const res = await stopMemoryDistill(distillRun.value.id)
    distillRun.value = res.run
    notice.value = res.stalledNotice || '已停止本次 Mandate 经验蒸馏任务。'
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    distillBusy.value = false
  }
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
    const slug = bindForm.slug.trim()
    const origin = bindForm.origin.trim().replace(/\/+$/, '')
    const repositoryId = await computeRepoDigest(bindForm.platform, origin, slug)
    await bindDeliveryTriage(props.delivery.id, {
      repositoryId,
      mrNumber: bindForm.mrNumber,
      platform: bindForm.platform,
      origin,
      slug,
    })
    notice.value = `已显式绑定 ${bindForm.platform} ${slug} #${bindForm.mrNumber}。`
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
        <h3 id="delivery-mandate-heading" tabindex="-1">有界自驱（Mandate）与 L0 只读分诊</h3>
        <small>所有写入受不可变 Mandate 路径白名单与受控验证器约束，最终仍须人工验收。</small>
      </div>
      <Button type="button" variant="outline" size="sm" :disabled="busy" @click="loadAll()">刷新自驱状态</Button>
    </div>

    <p v-if="error" role="alert" class="notice error">{{ error }}</p>
    <p v-if="notice" role="status" class="notice">{{ notice }}</p>

    <div v-if="capability && !capability.ready" class="delivery-inset">
      <strong>Fail-Closed 阻断：</strong>
      <span>{{ capability.reason || capability.missingCapabilities.join(', ') }}</span>
    </div>

    <!-- Mandate Version Chain -->
    <div v-if="mandates.length" class="delivery-inset">
      <h4>Mandate 版本链</h4>
      <div class="inline-actions">
        <Button
          v-for="m in mandates"
          :key="m.id"
          type="button"
          size="sm"
          :variant="selectedMandateId === m.id ? 'default' : 'outline'"
          @click="selectMandate(m.id)"
        >
          v{{ m.revisionNo }} · {{ statusLabels[m.status] }}
        </Button>
      </div>

      <template v-if="mandateDetail">
        <dl class="delivery-facts">
          <dt>当前修订</dt>
          <dd>
            v{{ mandateDetail.mandate.revisionNo }} ·
            <Badge variant="secondary">{{ statusLabels[mandateDetail.mandate.status] }}</Badge>
            · 宿主 {{ mandateDetail.mandate.implement.runtimeHost ?? 'dsh' }}
          </dd>
          <dt>写入白名单</dt>
          <dd><code>{{ mandateDetail.mandate.implement.writePaths.join(', ') }}</code></dd>
          <dt>已用轮次 / 活跃耗时</dt>
          <dd>
            {{ mandateDetail.cycle.roundsUsed }} / {{ mandateDetail.mandate.budget.maxRounds }} 轮 ·
            {{ Math.round(mandateDetail.cycle.activeElapsedMs / 1000) }}s /
            {{ Math.round(mandateDetail.mandate.budget.maxActiveDurationMs / 1000) }}s
            <template v-if="typeof mandateDetail.mandate.budget.maxTokens === 'number'">
              · Token {{ mandateDetail.cycle.tokensReported ?? 0 }} / {{ mandateDetail.mandate.budget.maxTokens }}
            </template>
          </dd>
          <dt v-if="mandateDetail.mandate.autoReview.enabled">链式只读核对</dt>
          <dd v-if="mandateDetail.mandate.autoReview.enabled">
            {{ mandateDetail.mandate.autoReviewStatus }}
            <span v-if="mandateDetail.mandate.autoReviewDetail"> · {{ mandateDetail.mandate.autoReviewDetail }}</span>
          </dd>
          <dt v-if="mandateDetail.mandate.triageSource">来源分诊条目</dt>
          <dd v-if="mandateDetail.mandate.triageSource">
            <code>{{ mandateDetail.mandate.triageSource.mrId }}</code> @
            <code>{{ mandateDetail.mandate.triageSource.headSha.slice(0, 10) }}</code>
          </dd>
        </dl>

        <div
          v-if="['paused', 'revoking_paused'].includes(mandateDetail.mandate.status)"
          role="status"
          class="notice error"
        >
          <strong v-if="mandateDetail.mandate.status === 'revoking_paused'">撤权中断待核实：</strong>
          <strong v-else>服务重启已暂停：</strong>
          <span>
            {{ mandateDetail.queueItem?.pauseReason || '请前往「后台任务 → 统一崩溃安全队列」先核实或强制结束关联进程组以确认写入通道封闭，再执行恢复排队、转人工接管或确认终结撤销。' }}
          </span>
        </div>

        <div
          v-if="['queued', 'running', 'auto_review'].includes(mandateDetail.mandate.status)"
          class="inline-actions"
        >
          <Button
            type="button"
            variant="destructive"
            size="sm"
            :disabled="busy"
            @click="revokeCurrentMandate(mandateDetail.mandate)"
          >
            紧急停止并撤销 Mandate
          </Button>
        </div>

        <div
          v-else-if="!dshReadOnlyView"
          class="inline-actions"
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            :disabled="busy || distillBusy"
            @click="handleDistillMandate"
          >
            {{ distillBusy ? '正在提炼经验…' : '提炼本次 Mandate 为项目事实候选 (/learn)' }}
          </Button>
          <Button
            v-if="distillBusy && distillRun"
            type="button"
            variant="destructive"
            size="sm"
            @click="handleStopDistillMandate"
          >
            停止蒸馏
          </Button>
        </div>

        <div
          v-if="mandateDetail.cycle.subTurns.some(st => st.topicHitReasons?.length || st.readOnlyToolCalls?.length) || mandateDetail.cycle.autoReviewToolCalls?.length"
          class="delivery-inset space-y-1 text-xs"
        >
          <h4>受控上下文召回与只读检索追踪</h4>
          <template v-for="st in mandateDetail.cycle.subTurns" :key="'trace-' + st.roundNo">
            <p v-if="st.topicHitReasons?.length" class="muted">
              第 {{ st.roundNo }} 轮专题命中：{{ st.topicHitReasons.join('；') }}
            </p>
            <ul v-if="st.readOnlyToolCalls?.length" class="delivery-list">
              <li v-for="(call, idx) in st.readOnlyToolCalls" :key="'tc-' + st.roundNo + '-' + idx">
                第 {{ st.roundNo }} 轮 · <code>{{ call.tool }}</code>（{{ call.scope }}）· {{ call.query || call.target || '-' }} ·
                {{ call.denied ? `已拒访：${call.reason || '403'}` : `命中 ${call.hitCount}` }}
              </li>
            </ul>
          </template>
          <ul v-if="mandateDetail.cycle.autoReviewToolCalls?.length" class="delivery-list">
            <li v-for="(call, idx) in mandateDetail.cycle.autoReviewToolCalls" :key="'ar-tc-' + idx">
              链式核对 · <code>{{ call.tool }}</code>（{{ call.scope }}）· {{ call.query || call.target || '-' }} ·
              {{ call.denied ? `已拒访：${call.reason || '403'}` : `命中 ${call.hitCount}` }}
            </li>
          </ul>
        </div>

        <BotQueuedNotesBar
          target-kind="mandate"
          :target-id="mandateDetail.mandate.id"
          :active="['queued', 'running', 'auto_review'].includes(mandateDetail.mandate.status)"
          :read-only="dshReadOnlyView"
          @changed="emit('changed')"
        />

        <!-- Verifier Credentials -->
        <div v-if="mandateDetail.cycle.credentials.length">
          <h4>受控验证原生凭据</h4>
          <ul class="delivery-list">
            <li v-for="cred in mandateDetail.cycle.credentials" :key="cred.id">
              <Badge :variant="cred.status === 'passed' ? 'secondary' : 'destructive'">{{ cred.status }}</Badge>
              <span>{{ cred.verifierId }} · {{ cred.durationMs }}ms</span>
              <small>{{ dateLabel(cred.createdAt) }}</small>
              <Button type="button" variant="outline" size="sm" :disabled="busy" @click="inspectCredential(cred.id)">
                查看原生输出
              </Button>
            </li>
          </ul>
        </div>

        <div v-if="credentialDetail" class="delivery-inset">
          <h4>验证凭据详情 · {{ credentialDetail.credential.verifierName }}</h4>
          <p>
            状态：{{ credentialDetail.credential.status }} · 退出码：{{ credentialDetail.credential.exitCode ?? 'null' }} ·
            副作用回滚：{{ credentialDetail.credential.sideEffect.rollbackStatus }}
          </p>
          <p class="muted">
            执行命令：<code>{{ credentialDetail.credential.argv.join(' ') }}</code>
            <template v-if="credentialDetail.credential.filterTarget"> · 筛选目标：<code>{{ credentialDetail.credential.filterTarget }}</code></template>
          </p>
          <p class="muted">
            验证后工作树摘要：<code>{{ credentialDetail.credential.worktreeDigestAfter.slice(0, 16) }}</code>
          </p>
          <ul v-if="credentialDetail.credential.sideEffect.violations.length" class="delivery-list">
            <li v-for="v in credentialDetail.credential.sideEffect.violations" :key="v.path + v.kind">
              源码副作用违规：<code>{{ v.path }}</code>（{{ v.kind }}）
            </li>
          </ul>
          <pre>{{ credentialDetail.logText || credentialDetail.credential.logExcerpt || '（无输出）' }}</pre>
        </div>

        <!-- Suspended Escalation Resolution Card -->
        <form
          v-if="mandateDetail.mandate.status === 'suspended'"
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
            <div class="grid gap-3 md:grid-cols-2">
              <label>
                新增允许读取路径（可选，每行一个相对路径）
                <textarea v-model="suspendForm.addReadPathsText" rows="2" />
              </label>
              <label>
                增量追加写入路径（可选，每行一个相对路径，签发 v{{ mandateDetail.mandate.revisionNo + 1 }}）
                <textarea v-model="suspendForm.addWritePathsText" rows="2" />
              </label>
            </div>
            <div class="grid gap-3 md:grid-cols-4">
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
              <div class="grid gap-2 md:grid-cols-2">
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
    </div>

    <!-- Isolated Draft Dual-Column Preview (Always visible when exported) -->
    <div v-if="activeDraft" class="delivery-inset">
      <div class="delivery-heading">
        <div>
          <h4>隔离待审 Mandate 草稿（MR #{{ activeDraft.mrNumber }} · <code>{{ activeDraft.headSha.slice(0, 10) }}</code>）</h4>
          <small>已严格剔除同 MR 下超范围与信息不足项；以下分栏区隔已采用 Spec 条款与不可信外部摘录。</small>
        </div>
        <Button type="button" variant="ghost" size="sm" @click="dismissDraft">清除草稿引用</Button>
      </div>
      <div class="grid gap-3 md:grid-cols-2">
        <div class="rounded border p-2 text-xs space-y-1">
          <strong>已采用 Spec 条款（可信依据）</strong>
          <p class="muted">Spec 摘要：<code>{{ activeDraft.adoptedSpecSection.specDigest.slice(0, 12) }}</code></p>
          <p v-if="activeDraft.adoptedSpecSection.affectedAcs.length">
            受影响 AC：{{ activeDraft.adoptedSpecSection.affectedAcs.join('、') }}
          </p>
          <pre>{{ activeDraft.adoptedSpecSection.specExcerpt }}</pre>
        </div>
        <div class="rounded border p-2 text-xs space-y-1">
          <strong>不可信外部上下文（仅作参考，不可扩权）</strong>
          <div v-for="ext in activeDraft.untrustedExternalSection" :key="ext.triageItemId" class="space-y-1">
            <p>
              <Badge variant="outline">不可信外部输入</Badge>
              · {{ ext.author ?? '未知作者' }}
              <a v-if="ext.url" :href="ext.url" target="_blank" rel="noreferrer">查看原文</a>
            </p>
            <pre>{{ ext.untrustedExcerpt }}</pre>
          </div>
        </div>
      </div>
    </div>

    <!-- Issue New Mandate v1 Form -->
    <form v-if="!latestMandate || ['manual_handoff', 'terminated'].includes(latestMandate.status)" class="delivery-form" @submit.prevent="issueMandate">
      <h4>签发不可变 Mandate</h4>
      <p v-if="enabledVerifiers.length === 0" class="muted">
        当前实现工程尚无启用的预登记受控验证项，请先在
        <RouterLink v-if="implementProjectId" :to="'/projects/' + encodeURIComponent(implementProjectId) + '?section=verifiers'" class="release-link">
          工程详情 → 受控验证器
        </RouterLink>
        <span v-else>「工程详情 → 受控验证器」</span>
        登记至少 1 项验证命令。
      </p>
      <div v-if="delivery.scope" class="delivery-inset">
        <h5>签发前锁定边界预览（FR-01.3）</h5>
        <p class="muted">
          来源 Spec：<code>{{ delivery.source.version }}</code>
          <template v-if="delivery.source.artifactDigest"> · 摘要 <code>{{ delivery.source.artifactDigest.slice(0, 12) }}</code></template>
          · 必验项 {{ delivery.scope.items.filter(i => i.mandatory).length }} / {{ delivery.scope.items.length }}
        </p>
        <p class="muted">
          实现工程：{{ delivery.scope.implement.checkout.name }} · 基线 <code>{{ (delivery.scope.implement.checkout.head ?? '').slice(0, 10) }}</code>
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
      <div class="grid gap-3 md:grid-cols-2">
        <label>
          允许写入白名单（每行一个相对路径）
          <textarea v-model="mandateForm.writePathsText" rows="2" required />
        </label>
        <label>
          允许读取范围（可选，每行一个相对路径，留空默认为非禁读路径）
          <textarea v-model="mandateForm.readPathsText" rows="2" placeholder="例如 src/&#10;tests/" />
        </label>
      </div>
      <label>
        明确禁止读取/写入目录（可选，每行一个相对路径）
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
      <div class="grid gap-3 md:grid-cols-5">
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
      <Button type="submit" :disabled="busy || !canIssueMandate || mandateForm.requiredVerifierIds.length === 0">
        签发并入队 Mandate
      </Button>
    </form>

    <!-- L0 Read-Only MR Triage Section -->
    <div class="delivery-inset">
      <div class="delivery-heading">
        <div>
          <h4 id="delivery-triage-heading" tabindex="-1">L0 只读 MR / CI 分诊</h4>
          <small>仅监测显式绑定的单个 MR，不自动修改代码、不自动签发 Mandate、不回写远端评论。</small>
        </div>
        <div v-if="triage?.binding && triage.binding.status !== 'unbound'" class="inline-actions">
          <Button type="button" variant="outline" size="sm" :disabled="busy" @click="refreshTriage(false)">立即刷新</Button>
          <Button type="button" variant="outline" size="sm" :disabled="busy" @click="refreshTriage(true)">只读 LLM 深度分诊</Button>
          <Button type="button" variant="ghost" size="sm" :disabled="busy" @click="unbindMr">解绑 MR</Button>
        </div>
      </div>

      <div v-if="triage?.binding && triage.binding.status !== 'unbound'">
        <p>
          <Badge :variant="triage.binding.status === 'active' ? 'secondary' : 'destructive'">{{ triage.binding.status }}</Badge>
          · <a :href="triage.binding.mrUrl" target="_blank" rel="noreferrer">{{ triage.binding.slug }} #{{ triage.binding.mrNumber }}</a>
          · MR 状态：{{ triage.binding.lastMrStatus }}
          <span v-if="triage.binding.lastHeadSha"> · HEAD <code>{{ triage.binding.lastHeadSha.slice(0, 10) }}</code></span>
          <span v-if="triage.binding.lastSuccessAt"> · 上次成功拉取：{{ dateLabel(triage.binding.lastSuccessAt) }}</span>
        </p>
        <p v-if="triage.binding.lastPollError" class="notice error">
          最近拉取告警（{{ triage.binding.lastPollError.code }}）：{{ triage.binding.lastPollError.message }}
        </p>
      </div>

      <form v-else class="delivery-form" @submit.prevent="bindMr">
        <div class="grid gap-3 md:grid-cols-4">
          <label>
            平台
            <SingleSelect v-model="bindForm.platform" :options="bindPlatformOptions" />
          </label>
          <label>实例 Origin<input v-model="bindForm.origin" type="url" required placeholder="https://github.com" /></label>
          <label>仓库路径（owner/repo）<input v-model="bindForm.slug" required placeholder="owner/repo" /></label>
          <label>PR / MR 编号<input v-model.number="bindForm.mrNumber" type="number" min="1" required /></label>
        </div>
        <Button type="submit" variant="outline" size="sm" :disabled="busy">显式绑定 MR</Button>
      </form>

      <ul v-if="triage?.items.length" class="delivery-list">
        <li v-for="item in triage.items" :key="item.id">
          <Badge :variant="item.verdict === 'in_spec' ? 'secondary' : 'destructive'">
            {{ verdictLabels[item.verdict] }}
          </Badge>
          <Badge variant="outline">不可信外部上下文</Badge>
          <Badge v-if="item.injectionDetected" variant="destructive">已拦截疑似注入</Badge>
          <Badge variant="outline">{{ item.lifecycle }}</Badge>
          <span>{{ item.summary }}</span>
          <small>
            {{ item.sourceKind }} · {{ item.untrustedPayload.author ?? '未知' }}
            <template v-if="item.untrustedPayload.createdAt"> · {{ dateLabel(item.untrustedPayload.createdAt) }}</template>
            <template v-if="item.untrustedPayload.filePath">
              · <code>{{ item.untrustedPayload.filePath }}<template v-if="item.untrustedPayload.line">:{{ item.untrustedPayload.line }}</template></code>
            </template>
            <template v-if="item.untrustedPayload.url">
              · <a :href="item.untrustedPayload.url" target="_blank" rel="noreferrer">查看原文</a>
            </template>
          </small>
          <p v-if="item.affectedAcs.length" class="muted">受影响 AC：{{ item.affectedAcs.join('、') }}</p>
          <p v-if="item.verdict === 'out_of_spec'" class="muted">
            治理红线：疑似超出当前已采用 Spec，禁止直接生成写入草稿，请先返回原 Spec 修订并采用新版后再开任务。
            <RouterLink :to="'/specs/' + encodeURIComponent(delivery.source.specId)" class="release-link">
              定位原 Spec 发起修订
            </RouterLink>
          </p>
          <p v-if="item.untrustedPayload.redactedReason" class="muted">{{ item.untrustedPayload.redactedReason }}</p>
          <pre v-else-if="item.untrustedPayload.rawExcerpt">{{ item.untrustedPayload.rawExcerpt }}</pre>
          <div v-if="item.lifecycle === 'active'" class="inline-actions">
            <Button
              v-if="item.verdict === 'in_spec'"
              type="button"
              size="sm"
              variant="outline"
              :disabled="busy"
              @click="exportDraft(item)"
            >
              导出隔离 Mandate 草稿
            </Button>
            <input
              v-model="ignoreReasonMap[item.id]"
              placeholder="忽略理由（可选）"
              class="rounded border bg-background px-2 py-1 text-xs"
            />
            <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="ignoreItem(item)">忽略</Button>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>
