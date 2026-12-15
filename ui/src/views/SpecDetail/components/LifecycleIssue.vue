<script setup lang="ts">
import { computed, ref, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { ExternalLink, Link2, RefreshCw } from '@lucide/vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import SingleSelect from '@/components/SingleSelect.vue'
import LifecycleHelpDialog from './LifecycleHelpDialog.vue'
import { ApiError, dateLabel, errorMessage, stages, type ProgressSummary } from '@/services/workbench'
import { targetKinds, type DeliveryTarget } from '@/services/workbench-progress'
import { getIssueSources, type IssueSource } from '@/services/workbench-issues'
import {
  changeIssueRound, decisionLabels, lookupIssueRound, platformNames, previewIssueBinding, previewIssueCreate, readIssueRound, roundLabels, roundStageLabel, roundStepLabel,
  type BindingPreview, type CreatePreview, type IssueRoundMatch, type IssueRoundView, type RemoteRound, type RoundOutcome, type RoundScope,
} from '@/services/workbench-issue-lifecycle'

const props = defineProps<{
  specId: string
  projectId: string
  progress?: ProgressSummary
  enabled: boolean
  round?: string
  issueSource?: string
  issueNumber?: number
  rail?: boolean
}>()
const emit = defineEmits<{ refresh: []; round: [value?: string]; adopted: [digest: string]; permission: [writable: boolean]; outcome: [value: RoundOutcome | null]; observed: [value: { summary: RemoteRound; scope: RoundScope | null; outcome: RoundOutcome | null } | null] }>()
const id = useId()
const heading = useTemplateRef<HTMLElement>('heading')
const state = shallowRef<IssueRoundView>()
const remoteMatch = shallowRef<IssueRoundMatch>()
const loading = ref(false)
const busy = ref(false)
const feedback = ref('')
const error = ref('')
const dialogError = ref('')
const mode = ref<'bind' | 'next' | 'create' | 'cancel' | 'restore' | 'target'>('bind')
const open = ref(false)
const candidates = shallowRef<IssueSource[]>([])
const candidateOptions = computed(() =>
  candidates.value.map((candidate) => ({
    value: candidate.id,
    label: `${platformNames[candidate.platform]} · ${candidate.slug}`,
  })),
)
const source = ref('')
const number = ref('')
const newTitle = ref('')
const issueAsRequirement = ref(false)
const reason = ref('')
const targetKind = ref<Exclude<DeliveryTarget['kind'], 'pending'>>('local')
const targetName = ref('')
const targetReference = ref('')
const targetOptions = ['local', 'merged', 'environment', 'handoff'] as const
const needsReference = computed(() => targetKind.value === 'merged' || targetKind.value === 'environment')
const preview = shallowRef<BindingPreview | CreatePreview>()
const requestId = ref('')
const decisionBasis = shallowRef<{ round?: string; version?: string; issueVersion?: string }>()
let controller: AbortController | undefined
let selection: AbortController | undefined
let inventoryRead: AbortController | undefined
let generation = 0

const selected = computed(() => state.value?.summary ?? remoteMatch.value?.summary ?? (!props.round ? props.progress?.remoteIssue : null))
const scope = computed(() => state.value?.scope ?? remoteMatch.value?.scope)
const outcome = computed(() => state.value?.outcome ?? remoteMatch.value?.outcome ?? null)
const prior = computed(() => !!props.round && selected.value?.round !== props.progress?.remoteIssue?.round)
const writable = computed(() => props.enabled && !loading.value && state.value?.adoptedLocally && state.value.canWrite && !!state.value.version)
const isRemoteOnly = computed(() => !!selected.value && !state.value?.adoptedLocally)
const stepFacts = computed(() => new Map(outcome.value?.steps?.map((step) => [step.id, step])))
const plannedSteps = computed(() => scope.value?.plan?.steps ?? [])
const stepNames = computed(() => new Map(plannedSteps.value.map((step) => [step.id, step.title])))
const ended = computed(() => selected.value?.state === 'done' || selected.value?.state === 'canceled')
const issueLabel = computed(() => selected.value && `${platformNames[selected.value.issue.platform]} #${selected.value.issue.number}`)
const candidate = computed(() => mode.value === 'bind' || mode.value === 'next' || mode.value === 'create')
const titles = { bind: '关联远程工单', next: '开启新一轮', create: '新建并关联工单', cancel: '取消本轮', restore: '恢复已核对状态', target: '明确完成终点' }
const title = computed(() => titles[mode.value])
const canSubmit = computed(() => !busy.value && !loading.value && (candidate.value
  ? !!source.value && (!preview.value || preview.value.canWrite || 'alreadyBound' in preview.value && preview.value.alreadyBound)
  : writable.value && decisionBasis.value?.round === selected.value?.round && decisionBasis.value?.version === state.value?.version &&
    (mode.value === 'restore' ? decisionBasis.value?.issueVersion === state.value?.issueVersion : !selected.value?.pending) &&
    (mode.value !== 'target' || !!targetName.value.trim() && (!needsReference.value || !!targetReference.value.trim()))))
watch(writable, (value) => emit('permission', Boolean(value)), { immediate: true })
watch(outcome, (value) => emit('outcome', value), { immediate: true })
watch([selected, scope, outcome, prior], ([summary, adoptedScope, result, historical]) => {
  emit('observed', summary && !historical ? { summary, scope: adoptedScope ?? null, outcome: result } : null)
}, { immediate: true })
watch([() => props.progress?.goalVersion, () => props.progress?.remoteIssue?.version, () => props.progress?.remoteIssue?.pending], () => {
  if (!busy.value && !loading.value) void refresh()
})


async function refresh() {
  controller?.abort()
  const read = new AbortController()
  controller = read
  loading.value = true
  error.value = ''
  try {
    const next = await readIssueRound(props.specId, props.round, read.signal)
    if (read.signal.aborted) return
    state.value = next
    if (!next.summary && props.issueSource && props.issueNumber) {
      const match = await lookupIssueRound(props.issueSource, props.issueNumber, read.signal)
      if (!read.signal.aborted && match.specId === props.specId && match.summary?.round === props.round) remoteMatch.value = match
    }
  } catch (cause) {
    if (!read.signal.aborted) {
      if (state.value) state.value = { ...state.value, canWrite: false }
      error.value = errorMessage(cause)
    }
  } finally {
    if (!read.signal.aborted) loading.value = false
  }
}

watch(() => [props.specId, props.round, props.issueSource, props.issueNumber] as const, (_, __, onCleanup) => {
  open.value = false
  decisionBasis.value = undefined
  preview.value = undefined
  requestId.value = ''
  feedback.value = ''
  dialogError.value = ''
  candidates.value = []
  source.value = ''
  number.value = ''
  newTitle.value = ''
  issueAsRequirement.value = false
  reason.value = ''
  state.value = undefined
  remoteMatch.value = undefined
  generation += 1
  void refresh()
  onCleanup(() => {
    controller?.abort()
    selection?.abort()
    inventoryRead?.abort()
    generation += 1
    busy.value = false
  })
}, { immediate: true })

watch([source, number, newTitle, issueAsRequirement, targetKind, targetName, targetReference], () => {
  selection?.abort()
  preview.value = undefined
  requestId.value = ''
})

async function start(value: typeof mode.value) {
  if (mode.value !== value) reason.value = ''
  if (value === 'target') {
    targetKind.value = 'local'
    targetName.value = ''
    targetReference.value = ''
  }
  mode.value = value
  dialogError.value = ''
  requestId.value = ''
  decisionBasis.value = {
    round: selected.value?.round,
    version: state.value?.version ?? undefined,
    issueVersion: state.value?.issueVersion ?? undefined,
  }
  open.value = true
  if (!candidate.value) return
  preview.value = undefined
  inventoryRead?.abort()
  const read = new AbortController()
  inventoryRead = read
  try {
    const inventory = await getIssueSources(read.signal)
    if (read.signal.aborted) return
    candidates.value = inventory.sources.filter((item) => item.projectId === props.projectId)
    source.value ||= candidates.value[0]?.id ?? ''
    if (props.issueSource) source.value = props.issueSource
    if (props.issueNumber) number.value = String(props.issueNumber)
    if (!candidates.value.length) {
      dialogError.value = inventory.warnings.find((warning) => warning.projectId === props.projectId)?.message ?? '该项目尚未找到可用的工单仓库'
    }
  } catch (cause) {
    if (!read.signal.aborted) dialogError.value = errorMessage(cause)
  }
}

function selectedNumber() {
  const value = number.value.trim()
  if (/^#?[1-9]\d*$/.test(value)) {
    const id = Number(value.replace(/^#/, ''))
    if (Number.isSafeInteger(id)) return id
  }
  const repo = candidates.value.find((item) => item.id === source.value)
  if (!repo) return
  try {
    const link = new URL(value)
    const prefix = new URL(repo.url)
    const tail = link.pathname.slice(prefix.pathname.length)
    const pattern = repo.platform === 'gitlab' ? /^\/-\/(?:issues|work_items)\/([1-9]\d*)$/ : /^\/issues\/([1-9]\d*)$/
    const match = tail.match(pattern)
    if (link.origin !== prefix.origin || link.username || link.password || !link.pathname.startsWith(prefix.pathname + '/') || !match) return
    const id = Number(match[1])
    if (Number.isSafeInteger(id)) return id
  } catch { /* Invalid text can be corrected in place. */ }
}

async function review() {
  const issue = mode.value === 'create' ? undefined : selectedNumber()
  if (!source.value || (mode.value === 'create' ? !newTitle.value.trim() : !issue)) {
    dialogError.value = '请选择当前项目工单仓库，输入编号或该仓库的原工单链接。'
    return
  }
  selection?.abort()
  const read = new AbortController()
  selection = read
  dialogError.value = ''
  busy.value = true
  try {
    const result = issue
      ? await previewIssueBinding(props.specId, source.value, issue, mode.value === 'next', issueAsRequirement.value, read.signal)
      : await previewIssueCreate(props.specId, source.value, newTitle.value, read.signal)
    if (!read.signal.aborted) {
      preview.value = result
      requestId.value = globalThis.crypto.randomUUID()
    }
  } catch (cause) {
    if (!read.signal.aborted) dialogError.value = errorMessage(cause)
  } finally {
    if (selection === read && !read.signal.aborted) busy.value = false
  }
}

async function modify(kind: typeof mode.value | 'verify' | 'retry') {
  if (busy.value || loading.value || open.value && !canSubmit.value) return
  const version = (open.value ? decisionBasis.value?.version : state.value?.version) ?? ''
  const issueVersion = decisionBasis.value?.issueVersion
  const basis = preview.value
  if ((kind === 'cancel' || kind === 'restore') && !reason.value.trim()) {
    dialogError.value = '请填写要记录到工单上的原因。'
    return
  }
  const currentRequest = (open.value && requestId.value) || globalThis.crypto.randomUUID()
  if (open.value) requestId.value = currentRequest
  const base = { sourceId: source.value, requestId: currentRequest, token: basis?.token ?? '' }
  let operation: Parameters<typeof changeIssueRound>[1]
  switch (kind) {
    case 'bind':
    case 'next':
      if (!basis || !('issue' in basis)) return
      operation = kind === 'next'
        ? { ...base, kind: 'openNext', number: basis.issue.key.number }
        : { ...base, kind: 'bind', number: basis.issue.key.number, issueAsRequirement: issueAsRequirement.value }
      break
    case 'create':
      if (!basis || !('title' in basis)) return
      operation = { ...base, kind, title: basis.title }
      break
    case 'cancel':
      operation = { kind, version, requestId: currentRequest, reason: reason.value, round: decisionBasis.value?.round }
      break
    case 'restore':
      operation = { kind, version, issueVersion: issueVersion ?? '', requestId: currentRequest, reason: reason.value, round: decisionBasis.value?.round }
      break
    case 'target':
      operation = {
        kind: 'setTarget', version, requestId: currentRequest, round: decisionBasis.value?.round,
        target: {
          kind: targetKind.value, label: targetName.value.trim(),
          reference: needsReference.value ? targetReference.value.trim() : undefined,
        },
      }
      break
    case 'verify':
      operation = { kind, version, requestId: currentRequest, round: selected.value?.round }
      break
    case 'retry':
      operation = { kind: 'resumePending', round: props.round }
  }
  busy.value = true
  feedback.value = ''
  error.value = ''
  dialogError.value = ''
  const submitting = generation
  try {
    const next = await changeIssueRound(props.specId, operation)
    if (generation !== submitting) return
    state.value = next
    feedback.value = '已读回工单结果。'
    open.value = false
    reason.value = ''
    requestId.value = ''
    preview.value = undefined
    if ((kind === 'bind' || kind === 'next' || kind === 'retry') && props.round && next.summary?.round !== props.round) emit('round', undefined)
    emit('refresh')
  } catch (cause) {
    if (generation !== submitting) return
    if (cause instanceof ApiError) {
      if (cause.context.issueLifecyclePending || cause.status === 409) await refresh()
      if (generation !== submitting) return
      if (cause.context.issueCreateRejected || cause.status === 409 && !cause.context.issueLifecyclePending) {
        requestId.value = ''
        if (cause.status === 409 && candidate.value) preview.value = undefined
      }
    }
    if (open.value) dialogError.value = errorMessage(cause)
    else error.value = errorMessage(cause)
  } finally {
    if (generation === submitting) busy.value = false
  }
}
</script>

<template>
  <Card
    v-if="enabled || !rail || selected || state?.history.length || state?.rounds.length || error || state?.problem"
    class="grid gap-3 shadow-none"
    :class="[
      rail ? 'rounded-xl p-4' : 'rounded-xl p-4 sm:p-5',
      !selected && !error && !state?.problem && !remoteMatch?.problem && !state?.canRetry && !state?.history.length
        ? 'border-dashed bg-muted/20'
        : 'bg-card',
    ]"
    data-glass-surface
  >
    <div class="flex flex-wrap items-start justify-between gap-2.5">
      <div class="flex min-w-0 items-start gap-2.5">
        <span
          class="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-lg border"
          :class="selected ? 'border-primary/25 bg-primary/10 text-primary' : 'border-border bg-background text-muted-foreground'"
          aria-hidden="true"
        >
          <Link2 :size="15" />
        </span>
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-1.5">
            <h2 ref="heading" tabindex="-1" class="text-sm font-semibold">远程工单共享</h2>
            <Badge v-if="selected?.state" variant="outline" class="text-[11px]">{{ roundLabels[selected.state] }}</Badge>
            <Badge v-else-if="selected" variant="outline" class="text-[11px]">待回读</Badge>
            <Badge v-else variant="secondary" class="text-[11px] font-normal">未共享</Badge>
          </div>
          <p v-if="selected" class="mt-0.5 break-words text-xs text-muted-foreground">{{ [issueLabel, state?.title].filter(Boolean).join(' · ') }}</p>
          <p v-else-if="enabled" class="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {{
              progress?.goalVersion
                ? '可选：将本轮进度同步到 GitHub / GitLab 工单，方便外部协作者查看。'
                : '设置本轮目标后，可按需关联 GitHub / GitLab 工单共享推进。'
            }}
          </p>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <LifecycleHelpDialog v-if="!rail" />
        <Button v-if="selected" size="sm" variant="outline" as-child>
          <a :href="selected.url" rel="noopener noreferrer" target="_blank"><ExternalLink aria-hidden="true" />原工单</a>
        </Button>
        <Button v-if="selected" type="button" variant="ghost" size="sm" :disabled="loading || busy" @click="refresh">
          <RefreshCw aria-hidden="true" />刷新
        </Button>
        <Button v-if="enabled && state?.canRetry && !open" type="button" size="sm" variant="outline" :disabled="busy || loading" @click="modify('retry')">核对上次提交</Button>
      </div>
    </div>
    <div
      v-if="enabled && state && !state.summary && progress?.goalVersion && !state.canRetry"
      class="flex flex-wrap items-center gap-2"
    >
      <Button size="sm" variant="outline" :disabled="loading || busy" @click="start('bind')">关联现有工单</Button>
      <Button v-if="!remoteMatch?.summary" size="sm" variant="outline" :disabled="loading || busy" @click="start('create')">新建并关联</Button>
    </div>
    <LoadingIndicator v-if="loading || (busy && !open)" active :label="loading ? '正在读取远程工单' : '正在核对工单结果'" />
    <p v-if="feedback" role="status" class="text-xs text-muted-foreground">{{ feedback }}</p>
    <Alert v-if="error || state?.problem || remoteMatch?.problem" role="alert">
      <AlertDescription>{{ error || state?.problem || remoteMatch?.problem }}</AlertDescription>
    </Alert>
    <template v-if="selected">
      <dl class="grid gap-2 rounded-lg border bg-muted/25 p-2.5 text-xs" :class="rail ? 'grid-cols-2' : 'sm:grid-cols-3'">
        <div>
          <dt class="text-muted-foreground">YSS 核对结果</dt>
          <dd class="mt-1 font-medium">{{ selected.state ? roundLabels[selected.state] : '待回读' }}</dd>
        </div>
        <div>
          <dt class="text-muted-foreground">平台开关</dt>
          <dd class="mt-1 font-medium">{{ state?.observed ? state.observed.open ? '开放' : '关闭' : '待读取' }}</dd>
          <dd v-if="state?.managedLabels.length" class="mt-0.5 break-words text-[11px] text-muted-foreground">{{ state.managedLabels.join('、') }}</dd>
        </div>
        <div :class="rail ? 'col-span-2' : ''">
          <dt class="text-muted-foreground">最近读取</dt>
          <dd class="mt-0.5">{{ selected.readAt ? dateLabel(selected.readAt) : '待读取' }}</dd>
        </div>
      </dl>
      <p v-if="scope" class="break-words text-xs text-muted-foreground">
        本轮终点 · {{ targetKinds[scope.target] }}{{ scope.targetReference ? ' · ' + scope.targetReference : '' }}
        <template v-if="scope.acceptance.length"> · {{ scope.acceptance.join('、') }}</template>
      </p>
      <p v-if="scope?.plan?.scope" class="break-words text-xs leading-relaxed">{{ scope.plan.scope }}</p>
      <p v-if="scope?.requirementVersion" class="break-words text-xs text-muted-foreground">
        原工单同时承载需求 · 采用版本 {{ scope.requirementVersion.slice(0, 12) }}
        <template v-if="state?.requirementChanged"> · 原站正文已更新</template>
      </p>
      <div class="flex flex-wrap items-center gap-1.5">
        <Button v-if="scope" type="button" variant="link" size="sm" class="h-auto px-1 text-xs" @click="emit('adopted', scope.adopted)">查看采用的 Spec</Button>
        <Button v-if="prior" type="button" variant="outline" size="sm" @click="emit('round', undefined)">返回当前轮</Button>
        <Button v-if="writable && !state?.canRetry && !state?.externalChange && (!prior || selected.state === 'done')" type="button" variant="outline" size="sm" :disabled="busy" @click="modify('verify')">重新核实</Button>
        <Button v-if="writable && !prior && !ended && !selected.pending && scope?.target === 'pending'"
          type="button" size="sm" variant="outline" :disabled="busy" @click="start('target')">明确完成终点</Button>
        <Button v-if="writable && !prior && !ended && !selected.pending" type="button" variant="outline" size="sm" :disabled="busy" @click="start('cancel')">取消本轮</Button>
        <Button v-if="writable && state?.externalChange && !error" type="button" variant="outline" size="sm" :disabled="busy" @click="start('restore')">核对平台差异</Button>
        <Button v-if="writable && !prior && ended && !selected.pending" type="button" size="sm" variant="outline" :disabled="busy" @click="start('next')">开启新一轮</Button>
      </div>
      <section v-if="plannedSteps.length && !rail" aria-label="本轮执行步骤" class="grid gap-2 border-t pt-3">
        <h3 class="text-sm font-semibold">本轮执行步骤</h3>
        <ol class="grid divide-y">
          <li v-for="step in plannedSteps" :key="step.id" class="grid gap-1 py-2.5 text-xs">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <strong class="min-w-0 break-words">{{ step.title }}</strong>
              <Badge variant="outline">{{ roundStepLabel(stepFacts.get(step.id)) }}</Badge>
            </div>
            <p class="break-words text-muted-foreground">{{ [stages[step.stage], step.projectId].filter(Boolean).join(' · ') }}</p>
            <p v-if="step.dependsOn?.length" class="break-words text-muted-foreground">前置步骤 · {{ step.dependsOn.map((id) => stepNames.get(id) ?? id).join('、') }}</p>
            <p v-if="step.acceptanceRefs?.length" class="break-words text-muted-foreground">验收项 · {{ step.acceptanceRefs.join('、') }}</p>
            <p v-if="stepFacts.get(step.id)?.blocker">{{ stepFacts.get(step.id)?.blocker }}</p>
            <p v-if="stepFacts.get(step.id)?.nextAction" class="text-muted-foreground">下一步 · {{ stepFacts.get(step.id)?.nextAction }}</p>
            <ul v-if="stepFacts.get(step.id)?.evidence?.length" class="flex flex-wrap gap-x-3 gap-y-1">
              <li v-for="proof in stepFacts.get(step.id)?.evidence" :key="proof.fingerprint">
                <a v-if="proof.reference?.startsWith('https://')" :href="proof.reference" target="_blank" rel="noopener noreferrer" class="underline underline-offset-4">查看核验凭据</a>
                <span v-else class="text-muted-foreground">凭据 · {{ proof.reference ?? proof.fingerprint.slice(0, 12) }}</span>
              </li>
            </ul>
          </li>
        </ol>
      </section>
      <details v-else-if="plannedSteps.length && rail" class="rounded-md border px-3 py-2">
        <summary class="cursor-pointer text-xs font-medium">全部执行步骤（{{ plannedSteps.length }}）</summary>
        <ol class="mt-2 grid divide-y">
          <li v-for="step in plannedSteps" :key="step.id" class="grid gap-1 py-2 text-xs">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <strong class="min-w-0 break-words">{{ step.title }}</strong>
              <Badge variant="outline">{{ roundStepLabel(stepFacts.get(step.id)) }}</Badge>
            </div>
            <p class="break-words text-muted-foreground">{{ [stages[step.stage], step.projectId].filter(Boolean).join(' · ') }}</p>
            <p v-if="stepFacts.get(step.id)?.blocker" class="text-destructive">{{ stepFacts.get(step.id)?.blocker }}</p>
          </li>
        </ol>
      </details>
      <ul v-if="(prior || isRemoteOnly) && outcome" class="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4" aria-label="工单阶段证据">
        <li v-for="stage in outcome.stages" :key="stage.stage" class="rounded-md border p-2">
          {{ stages[stage.stage] }} · {{ roundStageLabel(stage, outcome.rejected) }}
        </li>
      </ul>
    </template>
    <details v-if="state?.history.length || state?.rounds.some((item) => item.round !== selected?.round)" class="rounded-md border px-3 py-2">
      <summary class="cursor-pointer text-xs font-medium">工单轮次记录</summary>
      <ul class="mt-2.5 space-y-2 text-xs">
        <li v-for="item in state?.rounds.filter((item) => item.round !== selected?.round)" :key="item.round">
          <Button type="button" variant="link" size="sm" class="h-auto px-0 text-xs" @click="emit('round', item.round)">
            {{ platformNames[item.issue.platform] }} #{{ item.issue.number }} · {{ item.state ? roundLabels[item.state] : '待回读' }}
          </Button>
        </li>
        <li v-for="event in [...(state?.history ?? [])].reverse()" :key="event.id">
          <strong>{{ decisionLabels[event.proposal.decision] }}</strong>
          <span class="text-muted-foreground"> · {{ roundLabels[event.proposal.outcome.state] }} · {{ dateLabel(event.recordedAt) }}</span>
          <p v-if="event.proposal.reason" class="break-words text-muted-foreground">{{ event.proposal.reason }}</p>
          <p v-if="event.proposal.outcome.rejected.length">退回 {{ event.proposal.outcome.rejected.map((stage) => stages[stage]).join('、') }}</p>
        </li>
      </ul>
    </details>
  </Card>

  <ModalDialog v-model="open" :title="title" :busy="busy" :focus-fallback="() => heading">
    <form class="grid gap-4 p-4" @submit.prevent="candidate && !preview ? review() : modify(mode)">
      <template v-if="candidate">
        <div class="grid gap-2">
          <Label :for="`${id}-project`">工单仓库</Label>
          <SingleSelect :id="`${id}-project`" v-model="source" :options="candidateOptions" required :disabled="busy" />
          <template v-if="mode === 'create'">
            <Label :for="`${id}-new-title`">工单标题</Label>
            <Input :id="`${id}-new-title`" v-model="newTitle" autofocus maxlength="160" required :disabled="busy" />
            <p class="text-sm text-muted-foreground">已有范围一致的工单时，可以直接关联该工单。</p>
          </template>
          <template v-else>
            <Label :for="`${id}-number`">编号或原工单链接</Label>
            <Input :id="`${id}-number`" v-model="number" autofocus required :disabled="busy" placeholder="例如 184" />
            <p v-if="mode === 'next'" class="text-sm text-muted-foreground">沿用本轮目标，在另一条工单上开始新一轮。</p>
            <div v-else class="flex items-center gap-2">
              <Checkbox :id="`${id}-requirements`" :model-value="issueAsRequirement" :disabled="busy"
                @update:model-value="issueAsRequirement = $event === true" />
              <Label :for="`${id}-requirements`">这条工单还承载原始需求</Label>
            </div>
          </template>
        </div>
        <div v-if="preview" class="space-y-2 rounded-md border p-3 text-sm">
          <p class="break-words font-medium">{{ 'issue' in preview ? '#' + preview.issue.key.number + ' · ' + preview.issue.title : preview.title }}</p>
          <p class="break-all">{{ preview.scope.source.repository }} · {{ preview.scope.source.path }}</p>
          <p v-if="preview.scope.source.commit" class="break-all">采用提交 {{ preview.scope.source.commit }}</p>
          <p>采用版本 {{ preview.scope.adopted.slice(0, 12) }} · {{ targetKinds[preview.scope.target] }}{{ preview.scope.targetReference ? ' · ' + preview.scope.targetReference : '' }} · {{ roundLabels[preview.outcome.state] }}</p>
          <p v-if="preview.scope.acceptance.length">验收项 {{ preview.scope.acceptance.join('、') }}</p>
          <p v-if="preview.scope.labels && Object.keys(preview.scope.labels).length">受管阶段标签 {{ Object.values(preview.scope.labels).join('、') }}</p>
          <p v-if="preview.scope.requirementVersion">原工单需求版本 {{ preview.scope.requirementVersion.slice(0, 12) }}</p>
          <p v-if="!preview.canWrite && !('alreadyBound' in preview && preview.alreadyBound)" role="status">当前平台身份无权执行此操作。</p>
          <p class="text-muted-foreground">有权查看该工单的人可读取以上信息和已核对的阶段状态。</p>
        </div>
      </template>
      <template v-else-if="mode === 'target'">
        <p class="text-sm text-muted-foreground">{{ issueLabel }} · 保留本轮执行计划和已核实凭据。</p>
        <div class="grid gap-2">
          <Label :for="`${id}-target`">终点类型</Label>
          <SingleSelect :id="`${id}-target`" v-model="targetKind" :options="targetOptions.map((kind) => ({ value: kind, label: targetKinds[kind] }))" :disabled="busy" />
          <Label :for="`${id}-target-name`">实际终点</Label>
          <Input :id="`${id}-target-name`" v-model="targetName" maxlength="120" required :disabled="busy" />
          <template v-if="needsReference">
            <Label :for="`${id}-target-reference`">{{ targetKind === 'merged' ? '目标分支' : '环境标识' }}</Label>
            <Input :id="`${id}-target-reference`" v-model="targetReference" maxlength="160" required :disabled="busy" />
          </template>
        </div>
      </template>
      <template v-else>
        <p class="text-sm text-muted-foreground">{{ issueLabel }} · {{ mode === 'cancel' ? '现有进展保留在本轮历史。' : '按 YSS 已核对的结果恢复工单开关和阶段标签。' }}</p>
        <div class="grid gap-2">
          <Label :for="`${id}-reason`">工单共享原因</Label>
          <Textarea :id="`${id}-reason`" v-model="reason" :autofocus="mode === 'restore'" maxlength="400" required :disabled="busy" />
        </div>
      </template>
      <Alert v-if="dialogError" variant="destructive" role="alert"><AlertDescription>{{ dialogError }}</AlertDescription></Alert>
      <LoadingIndicator v-if="busy" active label="正在核对远程工单" />
      <div class="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" :autofocus="mode === 'cancel'" :disabled="busy" @click="open = false">返回</Button>
        <Button type="submit" :disabled="!canSubmit">
          {{ candidate && !preview ? '预览共享范围' : mode === 'bind' ? '确认关联' : title }}
        </Button>
      </div>
    </form>
  </ModalDialog>
</template>
