<script setup lang="ts">
import DisclosurePanel from '@/components/DisclosurePanel.vue'
import QueryCollapseToggle from '@/components/QueryCollapseToggle.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import WorkbenchBreadcrumb from '@/components/WorkbenchBreadcrumb.vue'
import { computed, onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { errorMessage, dateLabel, ApiError } from '@/services/workbench'
import {
  agentHostLabels,
  agentPhaseLabel,
  isWorkspaceAgent,
  roundPermission,
  getJobs,
  getJob,
  cancelJob,
  answerJob,
  terminalJob,
  objectValue,
  piCommandExecutionLabels,
  piThinkingLabels,
  readableValue,
  type JobRecord
} from '@/services/workbench-platform'
import { getAgentRun, type AgentRun } from '@/services/workbench-agent'
import { useWorkbench } from '@/hooks/useWorkbench'
import { useWorkbenchFeedback, type WorkbenchFeedbackReceipt } from '@/hooks/useWorkbenchMotion'
import { readJobListChanges, type JobListChanges } from '@/features/job-monitor'
import { registerWorkbenchRouteReads } from '@/hooks/useWorkbenchReads'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { useJobEvents } from './hooks/useJobEvents'
import { isPiQuestion } from '@/features/assistant-conversation'
import { jobTitle, resultFacts } from '@/features/assistant-conversation'
import JobInputForm from './components/JobInputForm.vue'
import AgentDiffPanel from './components/AgentDiffPanel.vue'
import JobActivity from './components/JobActivity.vue'
import JobConversation from './components/JobConversation.vue'
import JobList from './components/JobList.vue'
import JobDisclosure from './components/JobDisclosure.vue'
import JobStatus from './components/JobStatus.vue'
import PiRoundPermissions from './components/PiRoundPermissions.vue'
import { PiRoundFileChanges } from '@/features/pi-runtime'
import RunArtifacts from './components/RunArtifacts.vue'
import UnifiedQueuePanel from './components/UnifiedQueuePanel.vue'

const route = useRoute()
const router = useRouter()
const jobList = useTemplateRef<InstanceType<typeof JobList>>('job-list')
const { snapshot, sourceState, refresh: refreshWorkbench } = useWorkbench()
const feedback = useWorkbenchFeedback()
const listChanges = shallowRef<JobListChanges>()
let liveListUpdate: WorkbenchFeedbackReceipt | undefined
const jobs = shallowRef<JobRecord[]>([])
const job = shallowRef<JobRecord>()
const run = shallowRef<AgentRun>()
const error = shallowRef('')
type JobOperation = { kind: 'stop' } | { kind: 'answer'; requestId: string }
const operation = shallowRef<JobOperation>()
const busy = computed(() => !!operation.value)
const answeringRequest = computed(() => operation.value?.kind === 'answer' ? operation.value.requestId : undefined)
const loading = shallowRef(false)
const readAt = shallowRef<string>()
const jobsLoaded = shallowRef(false)
const selectedTab = shallowRef<string>()
const tab = computed({
  get: () => selectedTab.value ?? (workspaceAgent.value ? 'conversation' : 'log'),
  set: (value: string | number) => { selectedTab.value = String(value) }
})
const filesVisited = shallowRef(false)
const stopRequestedFor = shallowRef('')
const jobId = computed(() => String(route.params.jobId ?? ''))
const activityTarget = computed(() => {
  const value = route.query.activity
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 && String(id) === value ? id : null
})
watch(
  [jobId, () => route.query.tab, () => route.query.activity],
  ([id, requestedTab, activity], [previousJobId, previousTab]) => {
    if (activity !== undefined || requestedTab === 'log') selectedTab.value = 'log'
    else if (id !== previousJobId || requestedTab !== previousTab) selectedTab.value = undefined
  },
  { immediate: true }
)
function clearActivityTarget() {
  if (route.query.activity === undefined) return
  const query = { ...route.query }
  delete query.activity
  void router.replace({ query: { ...query, detail: '1', tab: 'log' } })
}
const hasPiBinding = computed(() => job.value?.kind === 'agent' && !!job.value.agentRunId && !!job.value.agentSpecId)
const eventStream = useJobEvents(jobId, scheduleRefresh, { knownPiJob: hasPiBinding })
const conversation = eventStream.conversation
const conversationPanel = useTemplateRef<InstanceType<typeof JobConversation>>('conversationPanel')
const jobHost = computed(() => job.value?.agentHost ?? eventStream.latest.value?.host ?? run.value?.host ??
  (hasPiBinding.value ? 'pi' : undefined))
const workspaceAgent = computed(() => isWorkspaceAgent(jobHost.value))
const isPi = computed(() => jobHost.value === 'pi')
const hostLabel = computed(() => jobHost.value ? agentHostLabels[jobHost.value] : 'Agent')
watch(tab, (value) => {
  if (value === 'files') filesVisited.value = true
})
const finished = computed(() => eventStream.liveFinished.value || !!eventStream.latest.value?.terminal || terminalJob(job.value?.status ?? ''))
const resultStatus = computed(() => eventStream.statusOf(job.value))
const historicalAgent = computed(() => job.value?.kind === 'agent')
const legacyInputs = computed(() =>
  historicalAgent.value ? [] : eventStream.pendingInputs.value.filter((event) => !isPi.value || !isPiQuestion(event))
)
const pendingQuestionLink = useTemplateRef<InstanceType<typeof Button>>('pendingQuestionLink')
let lastAttentionEvent = 0
watch(jobId, () => { lastAttentionEvent = 0 }, { flush: 'sync' })
watch([conversation.pending, eventStream.liveInput, legacyInputs], ([question, incoming, forms]) => {
  if (!job.value || historicalAgent.value || finished.value || eventStream.statusLabel.value !== '实时连接') return
  if (incoming && incoming.event.id > lastAttentionEvent && forms.some(event => event.id === incoming.event.id)) {
    lastAttentionEvent = incoming.event.id
    feedback.highlight(incoming.receipt, document.getElementById('job-input-' + incoming.event.id))
  } else if (question) {
    const start = conversation.liveStarts.get(question.id)
    if (!start || start.eventId <= lastAttentionEvent) return
    lastAttentionEvent = start.eventId
    feedback.highlight(start.receipt, document.getElementById('pi-question-' + question.id), pendingQuestionLink.value?.$el)
  }
}, { flush: 'post' })
function focusInput(id: number) {
  const node = document.getElementById('job-input-' + id)
  if (!node) return false
  node.focus({ preventScroll: true })
  node.scrollIntoView({ block: 'nearest' })
  return true
}
let focusedInputHash = ''
watch([() => route.hash, legacyInputs, job], ([hash, forms, current]) => {
  if (!current || hash === focusedInputHash) return
  if (!hash) {
    focusedInputHash = ''
    return
  }
  const target = forms.find(event => hash === '#job-input-' + event.id)
  if (target && focusInput(target.id)) focusedInputHash = hash
}, { flush: 'post' })
const runId = computed(
  () => job.value?.agentRunId || eventStream.latest.value?.runId || String(objectValue(job.value?.result).runId ?? '')
)
watch([jobsLoaded, jobs, jobId, () => route.query.run, () => route.query.spec], ([loaded, items, id, session, spec]) => {
  if (!loaded || id || typeof session !== 'string') return
  const previous = items.find(item => item.kind === 'agent' &&
    (item.agentRunId === session || objectValue(item.result).runId === session) &&
    (!spec || !item.agentSpecId || item.agentSpecId === spec))
  if (previous) void router.replace({ path: '/jobs/' + previous.id, query: { detail: '1' } })
  else if (typeof spec === 'string') void router.replace('/specs/' + encodeURIComponent(spec))
})
const currentRun = computed(() => (run.value?.jobId === jobId.value ? run.value : undefined))
const grokConfiguration = computed(() => eventStream.latest.value?.grokConfiguration ?? conversation.page.value?.grokConfiguration)
const grokRoundTitle = computed(() => {
  const selection = grokConfiguration.value ?? job.value?.agentSelection
  if (!selection?.model) return ''
  const { provider, model, thinkingLevel } = selection
  return [[provider, model].filter(Boolean).join(' / '),
    thinkingLevel ? piThinkingLabels[thinkingLevel] ?? thinkingLevel : '',
    grokConfiguration.value ? '' : '模型待核对'].filter(Boolean).join(' · ')
})
const handoffSourceLink = computed(() => {
  const reference = job.value?.agentHandoffSource ?? currentRun.value?.handoff?.source
  return reference ? { path: '/jobs/' + encodeURIComponent(reference.jobId), query: { run: reference.runId, detail: '1' } } : undefined
})
const relatedSpec = computed(() => job.value?.agentSpecId ?? run.value?.specId)
const commandExecution = computed(() => eventStream.latest.value?.piSettings?.commandExecution ??
  eventStream.latest.value?.commandExecution ?? job.value?.commandExecution ?? currentRun.value?.commandExecution)
const permissions = computed(() => eventStream.latest.value?.projectAccess ?? currentRun.value?.projectAccess ?? [])
const effectivePermission = computed(() => job.value ? roundPermission(job.value, jobHost.value,
  eventStream.latest.value?.projectAccess, eventStream.latest.value?.grokConfiguration?.readOnly ??
    eventStream.latest.value?.piSettings?.readOnly ?? (jobHost.value === 'pi' ? currentRun.value?.readOnly : undefined),
  run.value?.workspaceMode !== 'isolated') : '')
const permissionNames = computed(() => Object.fromEntries(
  (snapshot.value?.projects ?? []).map(({ record }) => [record.id, record.name])
))
const piPhase = computed(() => eventStream.piPhase.value?.phase ?? job.value?.piPhase)
const phaseLabel = computed(() => {
  if (finished.value || stopping.value || eventStream.pendingInputs.value.length ||
    ['waitingInput', 'waitingApproval'].includes(resultStatus.value)) return ''
  const phase = piPhase.value
  if (phase === 'promptAccepted' && eventStream.latest.value?.items.some((item) => item.kind === 'command' && item.status === 'inProgress'))
    return '正在执行命令'
  return phase && (phase !== 'promptAccepted' || !eventStream.latest.value?.latestMessage) ? agentPhaseLabel(phase, isWorkspaceAgent(jobHost.value) ? jobHost.value : 'pi') : ''
})
const artifactRun = computed(() => run.value)
const stopping = computed(
  () => !!job.value && !terminalJob(job.value.status) &&
    (job.value.status === 'stopping' || stopRequestedFor.value === jobId.value)
)
const operationBusy = computed(() => busy.value || stopping.value)
const overviewCollapsed = shallowRef(false)
function projectNames(item: JobRecord) {
  return item.roots
    .map(
      (root) =>
        snapshot.value?.projects.find((project) => project.record.rootPath === root)?.record.name ??
        root.split(/[\\/]/).filter(Boolean).at(-1) ??
        root
    )
    .join('、')
}
let active = true
let refreshGeneration = 0
let pendingRefresh: ReturnType<typeof setTimeout> | undefined
let pendingRead: { target: string; controller: AbortController; promise: Promise<void> } | undefined
function refresh(showLoading = true) {
  const target = jobId.value
  if (showLoading) loading.value = true
  if (pendingRead?.target === target) return pendingRead.promise
  pendingRead?.controller.abort()
  const controller = new AbortController()
  const promise = loadJobResults(target, ++refreshGeneration, controller.signal)
  pendingRead = { target, controller, promise }
  return promise
}
registerWorkbenchRouteReads({ busy: loading, readAt, refresh })

async function loadJobResults(target: string, own: number, signal: AbortSignal) {
  try {
    if (target) {
      const value = await getJob(target, signal)
      if (!active || target !== jobId.value || own !== refreshGeneration) return
      job.value = value
      const session = runId.value
      if (run.value?.id !== session) run.value = undefined
      if (session) {
        try {
          const current = await getAgentRun(session, signal)
          if (!active || own !== refreshGeneration) return
          if (current.id !== session || (value.agentSpecId && current.specId !== value.agentSpecId)) {
            run.value = undefined
            throw new Error('此会话与当前执行记录不匹配')
          }
          run.value = current
        } catch (cause) {
          if (!active || own !== refreshGeneration) return
          run.value = undefined
          if (!(cause instanceof ApiError && cause.status === 404)) throw cause
        }
      }
    } else {
      const currentJobs = await getJobs(signal)
      if (active && own === refreshGeneration) {
        listChanges.value = jobsLoaded.value ? readJobListChanges(jobs.value, currentJobs, liveListUpdate) : undefined
        liveListUpdate = undefined
        jobs.value = currentJobs
        jobsLoaded.value = true
      }
    }
    if (active && own === refreshGeneration) {
      error.value = ''
      readAt.value = new Date().toISOString()
    }
  } catch (cause) {
    if (active && own === refreshGeneration) {
      liveListUpdate = undefined
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
        if (target) {
          job.value = undefined
          run.value = undefined
        } else {
          listChanges.value = undefined
          jobs.value = []
          jobsLoaded.value = false
        }
      }
      error.value = errorMessage(cause)
    }
  } finally {
    if (own === refreshGeneration) {
      pendingRead = undefined
      loading.value = false
    }
  }
}
function scheduleRefresh() {
  if (!active || pendingRefresh) return
  pendingRefresh = setTimeout(() => {
    pendingRefresh = undefined
    void refresh(false)
  }, 150)
}
const outcome = computed(() => (job.value ? resultFacts(job.value) : []))
const latestMessage = computed(
  () => eventStream.latest.value?.latestMessage?.trim().split(/\n\s*\n/, 1)[0]
)
watch(artifactRun, (value) => {
  if (!value) {
    if (selectedTab.value === 'artifacts' || selectedTab.value === 'files')
      selectedTab.value = undefined
    filesVisited.value = false
  }
})
watch(
  jobId,
  () => {
    refreshGeneration++
    pendingRead?.controller.abort()
    pendingRead = undefined
    readAt.value = undefined
    job.value = undefined
    run.value = undefined
    listChanges.value = undefined
    liveListUpdate = undefined
    jobsLoaded.value = false
    jobs.value = []
    filesVisited.value = false
    operation.value = undefined
    stopRequestedFor.value = ''
    error.value = ''
    void refresh()
  },
  { immediate: true }
)
watch(() => sourceState.value?.jobsVersion, (version, previous) => {
  if (jobId.value || !previous || !version) return
  liveListUpdate = jobsLoaded.value ? feedback.captureLive() : undefined
  void refresh(false)
})
useRealtimeTopic(
  () => {
    const id = jobId.value
    return id && /^[0-9a-f]{32}$/.test(id) ? [`job:${id}`, 'queue'] : 'queue'
  },
  () => {
    if (!document.hidden) void refresh(false)
  },
)
onBeforeUnmount(() => {
  active = false
  refreshGeneration++
  pendingRead?.controller.abort()
  clearTimeout(pendingRefresh)
})
function currentOperation(owner: JobOperation) {
  return active && operation.value === owner
}
async function stop() {
  const current = job.value
  if (!current || operationBusy.value) return
  const owner: JobOperation = { kind: 'stop' }
  operation.value = owner
  try {
    const value = await cancelJob(current.id)
    if (!currentOperation(owner)) return
    job.value = value
    stopRequestedFor.value = current.id
    error.value = ''
  } catch (cause) {
    if (currentOperation(owner)) error.value = errorMessage(cause)
  } finally {
    if (currentOperation(owner)) operation.value = undefined
  }
}
async function answer(requestId: string, value: unknown, reportToPage = false) {
  const target = jobId.value
  if (historicalAgent.value || operationBusy.value) return
  const owner: JobOperation = { kind: 'answer', requestId }
  operation.value = owner
  error.value = ''
  try {
    await answerJob(target, requestId, value)
    if (!currentOperation(owner)) return
    eventStream.resolved(requestId)
    await refresh(false)
  } catch (cause) {
    if (!currentOperation(owner)) return
    const message = errorMessage(cause)
    if (reportToPage) error.value = message
    else return message
  } finally {
    if (currentOperation(owner)) operation.value = undefined
  }
}
async function answerLegacy(requestId: string, value: unknown) {
  await answer(requestId, value, true)
}
function openPendingQuestion() {
  const pending = conversation.pending.value
  if (!pending || finished.value) return
  tab.value = 'conversation'
  void conversationPanel.value?.focusQuestion(pending.id)
}
const pageActionsInToolbar = useDshPageActions(() => [
    { id: 'refresh', label: loading.value ? '刷新中…' : jobId.value ? '刷新状态' : '刷新', disabled: loading.value, run: () => refresh() },
    ...(!jobId.value && jobList.value
      ? [{ id: 'request-history', label: '请求历史', focusContent: true, run: () => jobList.value?.openHistory() }] : [])
])
</script>

<template>
  <div class="page-heading jobs-heading">
    <div>
      <WorkbenchBreadcrumb
        :title="jobId ? (job ? jobTitle(job) : '执行详情') : '执行记录'"
        :ancestors="jobId ? [{ label: '执行记录', to: '/jobs' }] : []"
      />
    </div>
    <Button v-if="!pageActionsInToolbar" type="button" variant="outline" :aria-disabled="loading" @click="!loading && refresh()">
      <LoadingIndicator v-if="job" :active="loading" />
      {{ loading ? '刷新中…' : '刷新' }}
    </Button>
  </div>
  <Alert v-if="error" variant="destructive" class="notice error">
    <AlertDescription class="text-current">{{ error }}</AlertDescription>
  </Alert>
  <UnifiedQueuePanel v-if="!jobId" />
  <JobList
    v-if="!jobId"
    ref="job-list"
    :actions-in-toolbar="pageActionsInToolbar"
    :jobs="jobs"
    :changes="listChanges"
    :loaded="jobsLoaded"
    :loading="loading"
    :failed="!!error"
    :project-names="projectNames"
  />
  <template v-else-if="job">
    <section class="platform-section job-overview" :aria-busy="loading">
      <div class="section-heading">
        <div class="job-overview-title">
          <h2>{{ terminalJob(job.status) ? '执行结果' : '当前进展' }}</h2>
          <JobStatus :status="resultStatus" :stopping="stopping" role="status" />
          <span class="muted">{{ projectNames(job) || '本机工作台' }}<template v-if="run?.workspaceMode === 'direct'"> · 原工程运行</template></span>
          <span v-if="effectivePermission" class="muted">{{ effectivePermission }}</span>
          <span v-if="commandExecution" class="muted">{{ piCommandExecutionLabels[commandExecution] }}</span>
        </div>
        <div class="inline-actions">
          <Button
            v-if="!terminalJob(job.status)"
            type="button"
            variant="outline"
            :disabled="operationBusy"
            @click="stop"
          >
            <LoadingIndicator :active="operation?.kind === 'stop' || stopping" />
            {{ operation?.kind === 'stop' || stopping ? '正在停止…' : '停止运行' }}
          </Button>
          <QueryCollapseToggle v-model:collapsed="overviewCollapsed" aria-controls="job-overview" label="摘要" />
        </div>
      </div>
      <DisclosurePanel id="job-overview" :collapsed="overviewCollapsed">
        <Alert v-if="job.error" variant="destructive" class="notice error">
          <AlertDescription class="text-current">{{ job.error.message }}</AlertDescription>
        </Alert>
        <p v-if="phaseLabel" class="muted" role="status">{{ phaseLabel }}</p>
        <p v-if="!finished && piPhase && eventStream.statusLabel.value === '正在重连'" class="muted">
          记录连接中断，正在重连。
        </p>
        <PiRoundPermissions v-if="effectivePermission !== '编辑授权未生效' && permissions.length" :access="permissions" :names="permissionNames" :execution="commandExecution" />
        <p v-if="stopping && !finished" class="muted" role="status">停止请求已提交，正在等待进程退出并保存本次记录。</p>
        <p v-if="finished && !terminalJob(job.status)" class="muted" role="status">本轮已结束，正在核对结果。</p>
        <p v-if="run?.workspaceMode === 'direct' && (eventStream.latest.value?.piSettings?.readOnly ?? currentRun?.readOnly) === false &&
          (stopping || (terminalJob(job.status) && !['completed', 'succeeded'].includes(job.status)))" class="muted">
          已写入的内容会保留在原工程。
        </p>
        <Alert v-if="currentRun?.workspaceMode === 'direct' && currentRun.snapshotError" class="notice warning" role="status">
          <AlertDescription class="text-current">本轮差异待核实。{{ currentRun.snapshotError }}</AlertDescription>
        </Alert>
        <PiRoundFileChanges v-if="workspaceAgent && artifactRun && terminalJob(job.status)" :key="job.id"
          :run-id="artifactRun.id" :job-id="job.id" :ready="true" :direct="artifactRun.workspaceMode === 'direct'" :refresh-key="currentRun?.updatedAt"
          :project-names="permissionNames" @review="selectedTab = 'files'" />
        <p v-if="latestMessage && terminalJob(job.status) && tab === 'log'" class="job-final-message">
          {{ latestMessage }}
        </p>
        <p v-else-if="!workspaceAgent && terminalJob(job.status) && job.kind === 'agent' && !job.error" class="muted">
          本轮执行已结束。
        </p>
        <dl v-if="outcome.length" class="outcome-facts">
          <div v-for="fact in outcome" :key="fact.label + fact.value">
            <dt>{{ fact.label }}</dt>
            <dd>{{ fact.value }}</dd>
          </div>
        </dl>
        <RouterLink v-if="relatedSpec" :to="'/specs/' + encodeURIComponent(relatedSpec)" class="text-link">
          返回关联 Spec
        </RouterLink>
        <Separator class="execution-separator" />
        <JobDisclosure>
          <template #label>工程位置与执行信息</template>
          <div class="execution-facts">
            <p v-for="root in job.roots" :key="root" class="path-text">{{ root }}</p>
            <p class="muted">
              开始于 {{ dateLabel(job.createdAt) }} · 最近更新 {{ dateLabel(job.updatedAt) }}
            </p>
            <p class="path-text">执行编号 {{ job.id }}</p>
          </div>
          <p v-if="(jobHost === 'grok' || jobHost === 'dsh') && grokRoundTitle">{{ hostLabel }} · {{ grokRoundTitle }}</p>
          <JobDisclosure v-if="job.handoffSubmitted || handoffSourceLink">
            <template #label>{{ job.handoffSubmitted ? '本轮已提交的交接正文' : '本轮交接来源' }}</template>
            <RouterLink v-if="handoffSourceLink" :to="handoffSourceLink" class="underline underline-offset-4">查看来源轮次</RouterLink>
            <pre v-if="job.handoffSubmitted" class="whitespace-pre-wrap break-words">{{ job.handoffSubmitted }}</pre>
          </JobDisclosure>
          <JobDisclosure v-if="currentRun?.hostSettings && jobHost !== 'grok' && jobHost !== 'dsh'">
            <template #label>本次 {{ agentHostLabels[currentRun.host] }} 模型与权限</template>
            <pre>{{ readableValue(currentRun.hostSettings) }}</pre>
          </JobDisclosure>
          <JobDisclosure v-if="job.result || job.error">
            <template #label>完整结果与错误详情</template>
            <pre>{{ readableValue(job.error ?? job.result) }}</pre>
          </JobDisclosure>
        </JobDisclosure>
      </DisclosurePanel>
    </section>
    <nav v-if="conversation.page.value?.previousJobId || (run && run.jobId !== job.id)" class="job-related" aria-label="相关执行">
      <RouterLink
        v-if="conversation.page.value?.previousJobId"
        :to="{ path: `/jobs/${conversation.page.value.previousJobId}`, query: { run: runId } }"
      >上一轮</RouterLink>
      <RouterLink
        v-if="run && run.jobId !== job.id"
        :to="{ path: `/jobs/${run.jobId}`, query: { run: run.id } }"
      >查看最新执行与成果</RouterLink>
    </nav>
    <Button
      v-if="workspaceAgent && !historicalAgent && tab !== 'conversation' && !finished && conversation.pending.value"
      type="button"
      variant="outline"
      ref="pendingQuestionLink"
      class="job-pending"
      @click="openPendingQuestion"
    >待答复</Button>
    <JobInputForm
      v-for="event in legacyInputs"
      :key="event.id"
      :id="'job-input-' + event.id"
      tabindex="-1"
      :event="event"
      :busy="operationBusy"
      :answering-request="answeringRequest"
      @answer="answerLegacy"
    />
    <Tabs v-model="tab" activation-mode="manual" class="job-tabs min-w-0 gap-0">
      <TabsList v-scroll-edges.tabs class="tabs job-tablist scroll-fade-x w-full justify-start rounded-none bg-transparent p-0"
        aria-label="执行详情内容" moving-indicator>
        <TabsTrigger v-if="workspaceAgent" value="conversation">会话</TabsTrigger>
        <TabsTrigger value="log">执行日志</TabsTrigger>
        <template v-if="artifactRun">
          <TabsTrigger value="artifacts">本次产物</TabsTrigger>
          <TabsTrigger value="files">文件变更</TabsTrigger>
        </template>
      </TabsList>
      <TabsContent v-if="workspaceAgent" value="conversation" force-mount v-show="tab === 'conversation'" class="job-tab-fill">
        <JobConversation
          ref="conversationPanel"
          :key="jobId"
          :job-id="jobId"
          :conversation-id="(job as { bot?: { conversationId?: string } } | undefined)?.bot?.conversationId"
          :page="conversation.page.value"
          :items="conversation.items.value"
          :terminal="finished"
          :read-only="historicalAgent"
          :status="eventStream.statusLabel.value"
          :assistant-label="hostLabel"
          :error="eventStream.error.value"
          :has-older="conversation.hasOlder.value"
          :loading-history="conversation.loadingHistory.value"
          :history-error="conversation.historyError.value"
          :busy="operationBusy"
          :answering-request="answeringRequest"
          :submit="answer"
          @retry="eventStream.retry"
          @older="conversation.older(jobId)"
        />
      </TabsContent>
      <TabsContent value="log" force-mount v-show="tab === 'log'" class="job-tab-fill">
        <JobActivity
          :key="jobId"
          :job-id="jobId"
          :latest="eventStream.latest.value"
          :status="eventStream.statusLabel.value"
          :error="eventStream.error.value"
          :visible="tab === 'log'"
          :activity-target="activityTarget"
          @retry="eventStream.retry"
          @clear-activity-target="clearActivityTarget"
        />
      </TabsContent>
      <template v-if="artifactRun">
        <TabsContent value="artifacts">
          <PiRoundFileChanges v-if="tab === 'artifacts' && workspaceAgent && terminalJob(job.status)" :key="job.id"
            :run-id="artifactRun.id" :job-id="job.id" :ready="true" :direct="artifactRun.workspaceMode === 'direct'" :refresh-key="currentRun?.updatedAt"
            :project-names="permissionNames" summary-only />
          <RunArtifacts
            v-if="tab === 'artifacts'"
            :run-id="artifactRun.id"
            :spec-id="artifactRun.specId"
            :job-id="job.id"
            :direct="artifactRun.workspaceMode === 'direct'"
            :running="!terminalJob(job.status)"
          />
        </TabsContent>
        <TabsContent value="files" force-mount v-show="tab === 'files'">
          <AgentDiffPanel
            v-if="filesVisited"
            :key="job.id"
            :run-id="artifactRun.id"
            :job-id="job.id"
            :job-title="jobTitle(job)"
            :direct="artifactRun.workspaceMode === 'direct'"
            :archived="artifactRun.jobId !== job.id"
            :running="!terminalJob(job.status)"
            :visible="tab === 'files'"
            @accepted="refreshWorkbench"
          />
        </TabsContent>
      </template>
    </Tabs>
  </template>
  <LoadingSkeleton v-else-if="loading" variant="detail" label="正在读取执行详情" />
</template>

<style scoped>
.job-related {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  margin-bottom: 12px;
  color: var(--brand-color-primary);
}
.job-related a {
  text-decoration: underline;
  text-underline-offset: 0.18em;
}
.job-pending {
  margin-bottom: 12px;
}
.jobs-heading button[aria-disabled='true'] {
  opacity: 0.65;
}
.job-overview-title {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.job-final-message {
  margin: 10px 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.8;
  max-height: 6em;
  overflow: auto;
}
.execution-separator {
  margin-block: 16px 8px;
}
.execution-facts {
  display: grid;
  gap: 6px;
  padding: 4px 12px 8px;
}
.job-tabs {
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  min-block-size: 260px;
}
.job-tab-fill[data-slot='tabs-content'] {
  flex: 1 1 0%;
  min-block-size: 0;
  flex-direction: column;
}
.job-tab-fill[data-slot='tabs-content']:not([style*='display: none']) {
  display: flex;
}
.job-overview {
  flex: none;
}
.job-overview > .section-heading {
  margin-block-end: 0;
}
.job-overview :deep(.disclosure-body > :first-child) {
  margin-block-start: 12px;
}
.job-tablist {
  flex: none;
}
.job-tablist > [role='tab'] {
  flex: none;
  height: 100%;
  border-radius: 0;
  box-shadow: none;
}
.job-tablist > [role='tab']:focus-visible {
  outline-offset: -3px;
}
.outcome-facts {
  margin: 14px 0;
}
.outcome-facts > div {
  display: grid;
  grid-template-columns: 90px minmax(0, 1fr);
  gap: 12px;
  padding: 5px 0;
}
.outcome-facts dt {
  color: var(--brand-color-text-secondary);
}
.outcome-facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
@media (width < 720px) {
  .job-tablist {
    min-height: 44px;
    gap: 18px;
  }
}
</style>
