<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Flag,
  RefreshCw,
  ShieldCheck,
  Target,
  Users,
  XCircle,
} from '@lucide/vue'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import { ApiError, dateLabel, dshWorkbenchView, errorMessage, lifecycleStages, stages, type Stage } from '@/services/workbench'
import {
  localTeam, saveTeamReport, submitTeamReport, teamAbandonPending, teamAction, teamArtifactText, teamConvertHistorical,
  teamDetail, teamId, teamLegacy, teamPending, teamProjects, teamReceipt, teamStageName, teamStatus, teamTargets,
  type LocalTeam, type OldRound, type PendingReport, type Report, type TeamDetail, type TeamGoal, type TeamProject,
} from '@/services/workbench-team'
import LifecycleHeroCard, { type HeroMetaItem, type HeroTone } from './LifecycleHeroCard.vue'
import LifecyclePipeline from './LifecyclePipeline.vue'
import type { LifecyclePipelineNode, PipelineNodeTone } from './lifecycle-stage-meta'
import TeamGoalEditor from './TeamGoalEditor.vue'
import TeamReportEditor from './TeamReportEditor.vue'

const props = defineProps<{ localId?: string; sharedId?: string }>()
const emit = defineEmits<{ summary: [value?: { label: string; revision: number; passed: number; total: number; online: boolean }] }>()
const route = useRoute()

const local = ref<LocalTeam>()
const detail = ref<TeamDetail>()
const projects = ref<TeamProject[]>([])
const projectSelectOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '请选择已获授权的项目' },
  ...projects.value.map(entry => ({ value: entry.id, label: entry.title })),
])
const oldKindSelectOptions = computed<SingleSelectOption[]>(() =>
  Object.entries(oldLabel).map(([key, label]) => ({ value: key, label })),
)
const oldStateSelectOptions: SingleSelectOption[] = [
  { value: 'active', label: '在办' },
  { value: 'ended', label: '已结束' },
  { value: 'unknown', label: '待核对' },
]
const oldCoverageSelectOptions: SingleSelectOption[] = [
  { value: 'selected', label: '指定条款或步骤' },
  { value: 'all', label: '整个范围' },
  { value: 'unknown', label: '待核对' },
]
const ownershipOutcomeOptions: SingleSelectOption[] = [
  { value: 'resume', label: '无重叠，恢复团队办理' },
  { value: 'redirect', label: '仍由旧轮继续办理' },
]
const account = ref<string>()
const project = ref('')
const requestedRound = () => props.sharedId && typeof route.query.round === 'string' ? route.query.round : ''
const historical = ref(requestedRound())
const readAt = ref('')
const online = ref(false)
const error = ref('')
const notice = ref('')
const busy = ref(false)
const pending = ref<PendingReport[]>([])
const goal = ref<TeamGoal>()
const goalMode = ref<'open' | 'goal'>('open')
const reportOpen = ref(false)
const reportDraft = ref<Report>()
const distinctSource = ref('')
const aliasRef = ref('')
const configured = ref(!!props.sharedId)
const decision = ref<{ item: string; itemVersion: string; goalVersion: string; roundId: string;
  decision: 'accept' | 'return'; reason: string; source: string; checkedOriginals: string[] }>()
const command = ref<{ kind: 'cancel' | 'close' | 'restore' | 'invalidate'; reason: string; source: string; reportId: string; item: string }>()
const ownership = ref<{ mode: 'observe' | 'resolve'; old: OldRound; outcome: 'redirect' | 'resume'; reason: string; source: string; itemText: string; stepText: string }>()
const grant = ref(false)
const grantAccount = ref('')
const grantRoles = ref<string[]>([])
const grantScope = ref('')
const expandedArtifacts = ref<Record<string, { loading: boolean; text?: string; error?: string }>>({})
const lastRequest = new Map<string, string>()
let checkedGoalBasis: ReturnType<typeof basis> | undefined
let lookup: AbortController | undefined
let focusedItem = ''

const round = computed(() => detail.value?.round)
const localNeedsReview = computed(() => {
  const checkout = local.value?.local
  const goal = round.value?.goal.value
  if (checkout?.sourceProblem) return true
  if (!checkout || !goal) return false
  return checkout.dirty || checkout.candidate !== goal.candidate ||
    (checkout.specDigest !== goal.specDigest && !checkout.equivalentSpecDigests?.includes(goal.specDigest))
})
const projectId = computed(() => detail.value?.spec.projectId ?? local.value?.projectId ?? project.value)
const repositories = computed(() => projects.value.find(item => item.id === projectId.value)?.repositories ?? [])
const can = (role: string) => (detail.value?.permissions ?? local.value?.value?.permissions ?? []).some(value => value === role)
const canManage = computed(() => online.value && !dshWorkbenchView.value && can('manage'))
const canDecide = computed(() => online.value && !dshWorkbenchView.value && can('accept') && round.value?.active)
const canReport = computed(() => can('report'))
const match = computed(() => local.value?.value)
const situation = (value: string) => teamStatus[value] ?? value
const pendingLabel = { saved: '本机待提交', unknown: '结果待核对', review: '保留待复核', accepted: '已受理' }
const oldLabel = { local: '本机轮次', git: 'Git 同步轮次', issue: '主工单轮次' }
const actionLabel = { cancel: '取消团队轮次', close: '确认结案', restore: '恢复原轮', invalidate: '纠正证据' }
const evidenceLink = (row: { originalUrl?: string }) => row.originalUrl ?? ''
const directLink = (id: string) => '/specs/team/' + encodeURIComponent(id)
const displayOld = computed(() => [...(local.value?.local?.oldCandidates ?? []), ...(match.value?.legacy ?? detail.value?.legacy ?? [])]
  .filter((row, index, all) => all.findLastIndex(candidate => candidate.kind === row.kind && candidate.id === row.id) === index))

watch([round, online], ([value, refreshed]) => emit('summary', value ? {
  label: situation(value.progress.status), revision: value.revision, passed: value.progress.acceptance.passed,
  total: value.progress.acceptance.total, online: refreshed,
} : undefined), { immediate: true })

function setAccount(value?: string) {
  if (account.value && value !== account.value) {
    reportOpen.value = false
    reportDraft.value = undefined
    decision.value = undefined
    command.value = undefined
    ownership.value = undefined
    goal.value = undefined
    grant.value = false
    grantAccount.value = ''
    grantRoles.value = []
    grantScope.value = ''
    aliasRef.value = ''
    pending.value = []
    expandedArtifacts.value = {}
    lastRequest.clear()
  }
  account.value = value
}

async function toggleManagedArtifact(digest: string) {
  if (!detail.value || !can('origin')) return
  if (expandedArtifacts.value[digest]) {
    const next = { ...expandedArtifacts.value }
    delete next[digest]
    expandedArtifacts.value = next
    return
  }
  expandedArtifacts.value = { ...expandedArtifacts.value, [digest]: { loading: true } }
  try {
    const res = await teamArtifactText(detail.value.spec.projectId, digest)
    expandedArtifacts.value = { ...expandedArtifacts.value, [digest]: { loading: false, text: res.text } }
  } catch (cause) {
    expandedArtifacts.value = { ...expandedArtifacts.value, [digest]: { loading: false, error: errorMessage(cause) } }
  }
}

async function convertHistorical(row: PendingReport) {
  if (!detail.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const res = await teamConvertHistorical(detail.value.spec.id, row.action.projectId, row.action.operationId)
    notice.value = '已按新操作编号 ' + res.historicalOperationId + ' 记录历史观察'
    await refresh(true)
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function abandonPendingRow(row: PendingReport) {
  if (!detail.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await teamAbandonPending(detail.value.spec.id, row.action.projectId, row.action.operationId)
    notice.value = '已放弃待提交报告 ' + row.action.operationId
    await refresh(true)
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

function basis() {
  return { roundId: round.value?.id ?? '', goalVersion: round.value?.goal.version ?? '', revision: round.value?.revision ?? 0 }
}

async function refresh(interactive = false) {
  if (lookup && !interactive) return
  lookup?.abort()
  const controller = new AbortController()
  lookup = controller
  const signal = controller.signal
  try {
    let sharedId = props.sharedId
    if (props.localId) {
      const result = await localTeam(props.localId, project.value || undefined, signal)
      if (signal.aborted) return
      setAccount(result.accountId)
      local.value = result
      configured.value = result.configured
      projects.value = result.projects ?? []
      online.value = result.freshness === 'online'
      readAt.value = result.readAt ?? ''
      sharedId = result.value?.spec?.id
    }
    if (!sharedId) {
      detail.value = undefined
      pending.value = []
      error.value = ''
      return
    }
    const value = await teamDetail(sharedId, historical.value || undefined, signal)
    if (signal.aborted) return
    detail.value = value.value
    if (!value.value.permissions.includes('origin')) expandedArtifacts.value = {}
    online.value = value.freshness === 'online'
    readAt.value = value.readAt
    setAccount(value.accountId)
    error.value = ''
    if (props.sharedId && !projects.value.length) {
      const access = await teamProjects(signal)
      if (signal.aborted) return
      projects.value = access.value.items
      setAccount(access.value.accountId)
    }
    {
      try {
        const saved = await teamPending(sharedId, value.value.spec.projectId, signal)
        if (!signal.aborted) pending.value = saved
      } catch {
        if (!signal.aborted) pending.value = []
      }
    }
  } catch (cause) {
    if (signal.aborted) return
    if (!configured.value && cause instanceof ApiError && cause.status === 404) return
    online.value = false
    // A failed refresh cannot expand the last known permission or relabel stale data as current.
    detail.value = undefined
    pending.value = []
    local.value = undefined
    if (cause instanceof ApiError && cause.status === 401) setAccount(undefined)
    configured.value = true
    error.value = errorMessage(cause)
  } finally {
    if (lookup === controller) lookup = undefined
  }
}

onMounted(() => {
  void refresh()
})
useRealtimeTopic(
  () => {
    if (!configured.value) return null
    const topics = ['team']
    if (props.localId) topics.push(`spec:${props.localId}`)
    return topics
  },
  () => { if (!document.hidden) void refresh() },
)
onUnmounted(() => { lookup?.abort() })
watch(requestedRound, value => {
  if (historical.value === value) return
  historical.value = value
  void refresh(true)
})
const highlightedItemId = ref<string | null>(null)
watch(
  [round, () => route.query.item, () => route.query.tab],
  async ([value, item, activeTab], _prev, onCleanup) => {
    const isLifecycleVisible = Boolean(props.sharedId) || activeTab === 'lifecycle'
    if (!isLifecycleVisible || !value || typeof item !== 'string' || !value.progress.items.some(entry => entry.id === item)) {
      if (typeof item !== 'string') highlightedItemId.value = null
      return
    }
    const key = `${value.id}:${item}:${String(activeTab ?? '')}`
    if (key === focusedItem && highlightedItemId.value === item) return
    let cancelled = false
    onCleanup(() => { cancelled = true })
    await nextTick()
    let target: HTMLElement | null = null
    for (let attempt = 0; attempt < 8; attempt++) {
      if (cancelled) return
      const candidate = document.getElementById('team-acceptance-' + item)
      if (candidate && candidate.getClientRects().length > 0) {
        target = candidate
        break
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    }
    if (cancelled || !target || round.value?.id !== value.id || route.query.item !== item) return
    focusedItem = key
    highlightedItemId.value = item
    target.scrollIntoView({ block: 'center', behavior: 'smooth' })
    target.focus({ preventScroll: true })
  },
  { immediate: true, flush: 'post' },
)

function reselect() {
  historical.value = ''
  detail.value = undefined
  local.value = undefined
  online.value = false
  goal.value = undefined
  reportOpen.value = false
  reportDraft.value = undefined
  decision.value = undefined
  command.value = undefined
  ownership.value = undefined
  void refresh(true)
}

function editGoal(changing: boolean) {
  const current = round.value?.goal.value
  const input = local.value?.local
  const repository = input?.source.repository ?? detail.value?.spec.source.repository
  if (!changing && (!repository || !input?.specDigest && !current)) return
  const start: TeamGoal = {
    scope: current?.scope ?? '', specDigest: input?.specDigest ?? current?.specDigest ?? '',
    candidate: input?.candidate ?? current?.candidate ?? '', target: { kind: 'pending' }, autoClose: false,
    steps: [{ id: 'implementation', title: '实现与验收', stage: 'implementation', repository: repository!, required: true }],
    items: (input?.clauses ?? []).map(row => ({ ...row, step: 'implementation', required: true, manual: true,
      originalRequired: false, evidenceKind: 'actual' })),
    exclusions: [],
  }
  checkedGoalBasis = basis()
  goal.value = current ? JSON.parse(JSON.stringify(current)) as TeamGoal : start
  if (!changing && input?.specDigest) goal.value.specDigest = input.specDigest
  goalMode.value = changing ? 'goal' : 'open'
}

function keyFor(payload: object) {
  const encoded = JSON.stringify(payload)
  const operation = lastRequest.get(encoded) ?? teamId()
  lastRequest.set(encoded, operation)
  return operation
}

async function perform(payload: object, success: () => void, localOpen = false, legacy = false) {
  if (busy.value || !online.value) return
  const input = { projectId: projectId.value, ...payload }
  const operationId = keyFor(input)
  busy.value = true
  notice.value = ''
  error.value = ''
  try {
    let receipt
    try {
      const action = { ...input, operationId }
      receipt = legacy ? await teamLegacy(action) : await teamAction(action, localOpen ? props.localId : undefined)
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 0 || cause.status >= 500)) {
        const recovered = await teamReceipt(projectId.value, operationId).catch(() => null)
        if (!recovered) throw cause
        receipt = recovered
      } else throw cause
    }
    success()
    await refresh(true)
    notice.value = '已受理 · 回执 ' + receipt.operationId + (receipt.revision ? ' · 修订 ' + receipt.revision : '')
  } catch (cause) {
    // Preserve the input and surface the scope conflict beside it.
    if (cause instanceof ApiError && [401, 403, 404, 409].includes(cause.status)) await refresh(true)
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

function saveGoal(value: TeamGoal, reason: string) {
  if (goalMode.value === 'goal') {
    void perform({ kind: 'goal', ...checkedGoalBasis, goal: value, reason }, () => { goal.value = undefined })
    return
  }
  const source = local.value?.local?.source ?? detail.value?.spec.source
  const title = local.value?.local?.title ?? detail.value?.spec.title
  if (!source || !title) return
  void perform({ kind: 'open', source, title, goal: value, distinctSource: distinctSource.value || undefined },
    () => { goal.value = undefined; historical.value = '' }, !!props.localId)
}

function decide(item: NonNullable<typeof round.value>['progress']['items'][number], mode: 'accept' | 'return') {
  if (!round.value) return
  decision.value = { item: item.id, itemVersion: item.itemVersion, goalVersion: round.value.goal.version, roundId: round.value.id,
    decision: mode, reason: '', source: '', checkedOriginals: [] }
}

function reviewDecision() {
  const draft = decision.value
  const item = round.value?.progress.items.find(row => row.id === draft?.item)
  if (item && draft && round.value?.id === draft.roundId) {
    draft.itemVersion = item.itemVersion
    draft.goalVersion = round.value.goal.version
    draft.checkedOriginals = []
  }
}

async function submitPending(row: PendingReport) {
  if (!detail.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const result = await submitTeamReport(detail.value.spec.id, row.action.projectId, row.action.operationId)
    notice.value = result.message ?? (pendingLabel[result.state] + ' · ' + row.action.operationId)
    await refresh(true)
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function saveReport(action: Report, submit: boolean) {
  if (!detail.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const spec = detail.value.spec.id
    const row = await saveTeamReport(spec, action)
    notice.value = pendingLabel[row.state] + ' · ' + action.operationId
    reportOpen.value = false
    busy.value = false
    if (submit) await submitPending(row)
    else await refresh(true)
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

function processRound() {
  if (!command.value) return
  const { kind, reportId, item, ...input } = command.value
  void perform({ kind, ...basis(), ...input, ...(kind === 'invalidate' ? { reportId, item: item || undefined } : {}) },
    () => { command.value = undefined })
}

function editOwnership(mode: 'observe' | 'resolve', old?: OldRound) {
  const value: OldRound = {
    kind: 'issue', id: '', targetVersion: '', state: 'unknown', coverage: 'unknown', items: [], steps: [], reference: '',
  }
  ownership.value = { mode, old: old ? JSON.parse(JSON.stringify(old)) as OldRound : value,
    outcome: 'resume', reason: '', source: '', itemText: old?.items.join(' ') ?? '', stepText: old?.steps.join(' ') ?? '' }
}

function saveOwnership() {
  const form = ownership.value
  if (!form) return
  const { kind, id, targetVersion, state, coverage, reference, url, originProjectId } = form.old
  const legacy = { kind, id, targetVersion, state, coverage, reference, url: url || undefined,
    originProjectId: originProjectId || undefined, items: form.itemText.trim().split(/\s+/).filter(Boolean),
    steps: form.stepText.trim().split(/\s+/).filter(Boolean) }
  const saved = () => { ownership.value = undefined }
  if (form.mode === 'resolve') {
    void perform({ kind: 'resolveLegacy', ...basis(), legacy, reason: form.reason, source: form.source, resolution: form.outcome }, saved)
  } else {
    const source = local.value?.local?.source ?? detail.value?.spec.source
    if (source) void perform({ source, legacy }, saved, false, true)
  }
}

function switchRound(id: string) {
  historical.value = id
  reportOpen.value = false
  reportDraft.value = undefined
  decision.value = undefined
  goal.value = undefined
  selectedStageFilter.value = undefined
  void refresh(true)
}

const selectedStageFilter = ref<Stage | undefined>(undefined)

watch(highlightedItemId, (itemId) => {
  if (itemId) selectedStageFilter.value = undefined
})

const teamPipelineNodes = computed<LifecyclePipelineNode[]>(() => {
  const current = round.value
  if (!current) return []
  const byStage = new Map(current.progress.stages.map((entry) => [entry.stage, entry]))
  return lifecycleStages.map((stageKey) => {
    const summary = byStage.get(stageKey)
    const stageSteps = current.progress.steps.filter((step) => step.stage === stageKey)
    const total = summary?.total ?? stageSteps.length
    const completed = summary?.completed ?? stageSteps.filter((step) => step.state === 'done' || step.state === 'passed').length
    const hasBlocked = stageSteps.some((step) => step.state === 'blocked' || step.state === 'failed' || step.state === 'returned')
    const hasDoing = stageSteps.some((step) => step.state === 'doing')
    const hasAttention = stageSteps.some((step) => step.state === 'awaitingAcceptance' || step.state === 'review' || step.state === 'ownershipPending')

    let tone: PipelineNodeTone = 'pending'
    let stateLabel = '未设步骤'
    if (total === 0) {
      tone = 'skipped'
      stateLabel = '未设步骤'
    } else if (hasBlocked) {
      tone = 'blocked'
      stateLabel = `受阻 (${completed}/${total})`
    } else if (hasAttention) {
      tone = 'attention'
      stateLabel = `待核对 (${completed}/${total})`
    } else if (completed >= total) {
      tone = 'done'
      stateLabel = `已完成 (${completed}/${total})`
    } else if (hasDoing || completed > 0) {
      tone = 'doing'
      stateLabel = `进行中 (${completed}/${total})`
    } else {
      tone = 'pending'
      stateLabel = `待开始 (0/${total})`
    }

    return {
      stage: stageKey,
      label: stages[stageKey],
      stateLabel,
      tone,
      applicable: total > 0,
      badge: total > 0 ? `${completed}/${total}` : undefined,
      hint: stageSteps.map((s) => `${s.title}：${situation(s.state)}`).join('；') || '本轮未在此阶段配置步骤',
    }
  })
})

const teamStepCompletion = computed(() => {
  const current = round.value
  if (!current) return null
  const totals = current.progress.stages.reduce(
    (acc, row) => ({ completed: acc.completed + row.completed, total: acc.total + row.total }),
    { completed: 0, total: 0 },
  )
  return totals.total > 0 ? totals : null
})

const teamAcceptancePercent = computed(() => {
  const current = round.value
  if (!current || current.progress.acceptance.total <= 0) return null
  return Math.round((current.progress.acceptance.passed / current.progress.acceptance.total) * 100)
})

const filteredTeamSteps = computed(() => {
  const steps = round.value?.progress.steps ?? []
  if (!selectedStageFilter.value) return steps
  return steps.filter((step) => step.stage === selectedStageFilter.value)
})

const filteredTeamItems = computed(() => {
  const current = round.value
  if (!current) return []
  if (!selectedStageFilter.value) return current.progress.items
  const stepIds = new Set(filteredTeamSteps.value.map((step) => step.id))
  return current.progress.items.filter((item) => stepIds.has(item.step))
})

const teamHeroState = computed<{
  tone: HeroTone
  badge: string
  title: string
  description: string
  meta: HeroMetaItem[]
}>(() => {
  const current = round.value
  if (!current) {
    return {
      tone: 'info',
      badge: '团队模式',
      title: '团队生命周期',
      description: '',
      meta: [],
    }
  }
  const meta: HeroMetaItem[] = [
    { label: '轮次', value: current.id.slice(0, 10), mono: true },
    { label: '修订', value: `r${current.revision}`, mono: true },
    { label: '必验通过', value: `${current.progress.acceptance.passed} / ${current.progress.acceptance.total}` },
  ]
  if (readAt.value) {
    meta.push({ label: online.value ? '最近同步' : '离线缓存', value: dateLabel(readAt.value) })
  }

  const statusKey = current.progress.status
  let tone: HeroTone = 'active'
  let title = `团队轮次 · ${situation(statusKey)}`
  let description = current.goal.value.scope || '按步骤上报工程进展，由授权验收人逐项签收并结案。'

  if (!current.active && (statusKey === 'done' || statusKey === 'passed')) {
    tone = 'success'
    title = `团队轮次已结案 · 必验 ${current.progress.acceptance.passed}/${current.progress.acceptance.total}`
  } else if (!current.active && statusKey === 'cancelled') {
    tone = 'neutral'
    title = '团队轮次已取消'
  } else if (current.progress.blockers.length > 0 || statusKey === 'blocked') {
    tone = 'danger'
    title = `团队轮次存在 ${current.progress.blockers.length || 1} 项阻塞，待处理`
    description = current.progress.blockers[0] || description
  } else if (current.progress.canClose) {
    tone = 'success'
    title = '本轮必验条件已全部满足，可办理结案'
    description = '全部必验项已通过且无未处理阻塞，具备管理权限的成员可直接执行结案。'
  } else if (!online.value) {
    tone = 'warning'
    description = '当前显示离线缓存结果，需要在线办理的审批与管理决定暂不可用。'
  }

  return {
    tone,
    badge: `团队轮次 · ${situation(statusKey)}`,
    title,
    description,
    meta,
  }
})

function selectTeamStage(stage: Stage) {
  selectedStageFilter.value = selectedStageFilter.value === stage ? undefined : stage
}
</script>

<template>
  <section v-if="configured" aria-label="团队生命周期" class="team-section space-y-3.5">
    <!-- Active or Historical Team Round View: Unified Hero + 8-Stage Pipeline + 2-Column Workspace -->
    <template v-if="round && detail">
      <LifecycleHeroCard
        :tone="teamHeroState.tone"
        :badge="teamHeroState.badge"
        :title="sharedId ? `${detail.spec.title} · ${teamHeroState.title}` : teamHeroState.title"
        :description="teamHeroState.description"
        :meta="teamHeroState.meta"
        aria-label="团队生命周期当前引导"
      >
        <template #utility>
          <div v-if="projects.length > 1 && localId" class="min-w-44">
            <SingleSelect
              :model-value="project"
              :options="projectSelectOptions"
              size="sm"
              aria-label="当前团队项目"
              class="w-full"
              @update:model-value="value => { project = value; reselect() }"
            />
          </div>
          <Button size="sm" variant="ghost" @click="refresh(true)">
            <RefreshCw :size="14" aria-hidden="true" />
            刷新团队结果
          </Button>
          <Button v-if="online && can('admin') && !dshWorkbenchView" size="sm" variant="ghost" @click="grant = !grant">
            项目授权
          </Button>
        </template>

        <template #actions>
          <Button
            v-if="canManage && round.active && round.progress.canClose"
            size="sm"
            @click="command = { kind: 'close', reason: '', source: '', reportId: '', item: '' }"
          >
            确认结案
          </Button>
          <Button
            v-if="canReport"
            size="sm"
            :variant="canManage && round.active && round.progress.canClose ? 'outline' : 'default'"
            @click="reportDraft = undefined; reportOpen = !reportOpen"
          >
            {{ round.active ? '上报实际进度' : '记录原轮结果' }}
          </Button>
          <Button v-if="canManage && round.active" size="sm" variant="outline" @click="editGoal(true)">调整目标</Button>
          <Button v-if="canManage && !round.active && !historical" size="sm" @click="editGoal(false)">另开团队轮次</Button>
          <Button
            v-if="canManage && round.active && !round.progress.canClose"
            size="sm"
            variant="outline"
            :disabled="!round.progress.canClose"
            @click="command = { kind: 'close', reason: '', source: '', reportId: '', item: '' }"
          >
            结案
          </Button>
          <Button
            v-if="canManage && round.active"
            size="sm"
            variant="ghost"
            @click="command = { kind: 'cancel', reason: '', source: '', reportId: '', item: '' }"
          >
            取消轮次
          </Button>
          <Button
            v-if="canManage && !round.active && !historical && round.outcomes.at(-1)?.kind === 'corrected'"
            size="sm"
            variant="outline"
            @click="command = { kind: 'restore', reason: '', source: '', reportId: '', item: '' }"
          >
            恢复原轮
          </Button>
          <RouterLink v-if="dshWorkbenchView" class="self-center text-xs underline" :to="directLink(detail.spec.id)">
            {{ round.id.slice(0, 8) }} · 工作台签收定位
          </RouterLink>
        </template>
      </LifecycleHeroCard>

      <p v-if="error" role="alert" class="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">{{ error }}</p>
      <p v-if="notice" role="status" class="rounded-lg border bg-muted/40 px-3 py-2 text-xs">{{ notice }}</p>
      <p v-if="readAt && !online" class="rounded-lg border border-amber-300/70 bg-amber-50/70 px-3 py-2 text-xs text-amber-800">
        共享结果尚未刷新。需要在线办理的决定暂不可用。
      </p>
      <p v-if="localNeedsReview" class="rounded-lg border border-amber-300/70 bg-amber-50/70 px-3 py-2 text-xs text-amber-800">
        本机材料或检出待核对。团队进度仍以本轮采用的候选为准。
      </p>

      <LifecyclePipeline
        :nodes="teamPipelineNodes"
        :selected-stage="selectedStageFilter"
        :completion="teamStepCompletion"
        :allow-clear-selection="true"
        aria-label="团队轮次 8 阶段流程"
        @select="selectTeamStage"
        @clear="selectedStageFilter = undefined"
      />

      <div class="team-workspace">
        <!-- Left Main Column: Inline Editors + Steps + Item Acceptance -->
        <div class="team-workspace-main">
          <TeamReportEditor
            v-if="reportOpen"
            :key="reportDraft?.operationId ?? 'new'"
            :draft="reportDraft"
            :round="round"
            :project-id="detail.spec.projectId"
            :account="account"
            :busy="busy"
            :online="online"
            @cancel="reportOpen = false"
            @save="saveReport"
          />

          <TeamGoalEditor
            v-if="goal"
            :initial="goal"
            :changing="goalMode === 'goal'"
            :repositories="repositories"
            :busy="busy || !online"
            @cancel="goal = undefined"
            @save="saveGoal"
          />

          <form v-if="command" class="grid gap-2.5 rounded-xl border bg-card p-4" @submit.prevent="processRound">
            <h4 class="text-sm font-semibold">{{ actionLabel[command.kind] }}</h4>
            <label class="grid gap-1 text-xs">原因（必填） <textarea v-model="command.reason" required class="team-control" /></label>
            <label class="grid gap-1 text-xs">实际出处（必填） <input v-model="command.source" required class="team-control" /></label>
            <label v-if="command.kind === 'invalidate'" class="grid gap-1 text-xs">受影响条款 <input v-model="command.item" class="team-control" placeholder="留空时纠正整份报告" /></label>
            <div class="flex gap-2">
              <Button type="submit" size="sm" :disabled="busy || !canManage">{{ actionLabel[command.kind] }}</Button>
              <Button type="button" size="sm" variant="ghost" @click="command = undefined">返回</Button>
            </div>
          </form>

          <form v-if="decision" class="grid gap-2.5 rounded-xl border border-primary/30 bg-card p-4" @submit.prevent="perform({ kind: 'decision', ...decision }, () => { decision = undefined })">
            <h4 class="text-sm font-semibold">{{ decision.decision === 'accept' ? '签收' : '退回' }} {{ decision.item }}</h4>
            <p class="text-xs text-muted-foreground">核对版本 {{ decision.goalVersion }}</p>
            <label class="grid gap-1 text-xs">实际决定或退回原因（必填） <textarea v-model="decision.reason" required class="team-control" /></label>
            <label class="grid gap-1 text-xs">决定出处（必填） <input v-model="decision.source" required class="team-control" /></label>
            <template v-if="decision.decision === 'accept' && round.progress.items.find(row => row.id === decision?.item)?.originalRequired">
              <label v-for="evidence in round.progress.items.find(row => row.id === decision?.item)?.evidence.filter(row => (row.originalUrl || (row.managedArtifacts && row.managedArtifacts.length > 0)) && row.result === 'pass')"
                :key="evidence.reportId" class="flex items-center gap-2 text-xs">
                <input v-model="decision.checkedOriginals" type="checkbox" :value="evidence.reportId" />
                已核对原件 {{ evidence.reference }}
              </label>
            </template>
            <div class="flex flex-wrap gap-2">
              <Button type="submit" size="sm" :disabled="busy || !canDecide">保存逐项决定</Button>
              <Button type="button" size="sm" variant="outline" @click="reviewDecision">采用最新依据重新复核</Button>
              <Button type="button" size="sm" variant="ghost" @click="decision = undefined">返回</Button>
            </div>
          </form>

          <form v-if="ownership" class="grid gap-3 rounded-xl border bg-card p-4 md:grid-cols-2" @submit.prevent="saveOwnership">
            <h4 class="text-sm font-semibold md:col-span-2">{{ ownership.mode === 'resolve' ? '处理归属' : '保存旧轮核对' }}</h4>
            <div class="grid gap-1">
              <span class="text-xs text-muted-foreground">原入口</span>
              <SingleSelect
                :model-value="ownership.old.kind"
                :options="oldKindSelectOptions"
                size="sm"
                aria-label="原入口"
                class="w-full"
                @update:model-value="value => { if (ownership) ownership.old.kind = value as typeof ownership.old.kind }"
              />
            </div>
            <label class="grid gap-1 text-xs">原轮标识 <input v-model="ownership.old.id" required class="team-control" /></label>
            <label class="grid gap-1 text-xs">原采用版本 <input v-model="ownership.old.targetVersion" required class="team-control" /></label>
            <div class="grid gap-1">
              <span class="text-xs text-muted-foreground">实际旧轮状态</span>
              <SingleSelect
                :model-value="ownership.old.state"
                :options="oldStateSelectOptions"
                size="sm"
                aria-label="实际旧轮状态"
                class="w-full"
                @update:model-value="value => { if (ownership) ownership.old.state = value as typeof ownership.old.state }"
              />
            </div>
            <div class="grid gap-1">
              <span class="text-xs text-muted-foreground">实际覆盖</span>
              <SingleSelect
                :model-value="ownership.old.coverage"
                :options="oldCoverageSelectOptions"
                size="sm"
                aria-label="实际覆盖"
                class="w-full"
                @update:model-value="value => { if (ownership) ownership.old.coverage = value as typeof ownership.old.coverage }"
              />
            </div>
            <label class="grid gap-1 text-xs">覆盖条款编号 <input v-model="ownership.itemText" placeholder="用空格分隔" class="team-control" /></label>
            <label class="grid gap-1 text-xs">覆盖步骤编号 <input v-model="ownership.stepText" placeholder="用空格分隔" class="team-control" /></label>
            <label class="grid gap-1 text-xs">旧轮核对依据 <input v-model="ownership.old.reference" required class="team-control" /></label>
            <label class="grid gap-1 text-xs">原件链接 <input v-model="ownership.old.url" type="url" class="team-control" /></label>
            <label class="grid gap-1 text-xs">原件所属项目 <input v-model="ownership.old.originProjectId" class="team-control" /></label>
            <template v-if="ownership.mode === 'resolve'">
              <div class="grid gap-1">
                <span class="text-xs text-muted-foreground">处置</span>
                <SingleSelect
                  :model-value="ownership.outcome"
                  :options="ownershipOutcomeOptions"
                  size="sm"
                  aria-label="处置"
                  class="w-full"
                  @update:model-value="value => { if (ownership) ownership.outcome = (value === 'redirect' ? 'redirect' : 'resume') }"
                />
              </div>
              <label class="grid gap-1 text-xs">决定原因 <input v-model="ownership.reason" required class="team-control" /></label>
              <label class="grid gap-1 text-xs">决定出处 <input v-model="ownership.source" required class="team-control" /></label>
            </template>
            <div class="flex gap-2 md:col-span-2">
              <Button type="submit" size="sm" :disabled="busy || !canManage">保存核对结果</Button>
              <Button type="button" size="sm" variant="ghost" @click="ownership = undefined">返回</Button>
            </div>
          </form>

          <form v-if="grant" class="grid gap-2.5 rounded-xl border bg-card p-4" @submit.prevent="perform({
            kind: 'grant', grant: { accountId: grantAccount, roles: grantRoles, acceptance: grantScope.trim() ? grantScope.trim().split(/\s+/) : undefined },
          }, () => { grant = false })">
            <h4 class="text-sm font-semibold">项目授权</h4>
            <label class="grid gap-1 text-xs">团队账号 ID <input v-model="grantAccount" required class="team-control" /></label>
            <fieldset class="flex flex-wrap gap-3 text-xs">
              <legend class="mb-1 text-muted-foreground">授权角色</legend>
              <label v-for="(label, role) in { view: '读项目', manage: '管理轮次', accept: '逐项验收', report: '上报', admin: '管理授权', origin: '读原件引用' }"
                :key="role" class="flex items-center gap-1">
                <input v-model="grantRoles" type="checkbox" :value="role" /> {{ label }}
              </label>
            </fieldset>
            <label class="grid gap-1 text-xs">限定可验收的条款 <input v-model="grantScope" placeholder="用空格分隔，留空为有权验收条款" class="team-control" /></label>
            <div class="flex gap-2">
              <Button type="submit" size="sm" :disabled="busy || !online">{{ grantRoles.length ? '保存权限' : '撤销项目权限' }}</Button>
              <Button type="button" size="sm" variant="ghost" @click="grant = false">返回</Button>
            </div>
          </form>

          <!-- Steps Card -->
          <section class="team-card" data-glass-surface="" aria-label="本轮工程步骤">
            <div class="team-card-header">
              <div class="flex flex-wrap items-center gap-2">
                <h3>{{ selectedStageFilter ? `${stages[selectedStageFilter]}阶段 · 工程步骤` : '本轮工程步骤' }}</h3>
                <Badge variant="secondary" class="text-[11px]">{{ filteredTeamSteps.length }}</Badge>
              </div>
              <Button v-if="selectedStageFilter" type="button" size="sm" variant="ghost" class="h-7 text-xs" @click="selectedStageFilter = undefined">
                显示全部阶段
              </Button>
            </div>
            <p v-if="!filteredTeamSteps.length" class="text-xs text-muted-foreground">
              {{ selectedStageFilter ? `当前「${stages[selectedStageFilter]}」阶段未配置执行步骤。` : '本轮尚未配置执行步骤。' }}
            </p>
            <ol v-else class="grid gap-2">
              <li v-for="step in filteredTeamSteps" :key="step.id" class="rounded-lg border bg-background/80 p-3 text-xs">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex flex-wrap items-center gap-2">
                    <strong class="text-[13px]">{{ step.title }}</strong>
                    <Badge variant="outline" class="text-[11px]">{{ teamStageName(step.stage) }}</Badge>
                  </div>
                  <Badge variant="outline" class="text-[11px]">{{ situation(step.state) }}</Badge>
                </div>
                <p class="mt-1 break-all text-muted-foreground">
                  仓库 {{ step.repository }}<template v-if="step.assignee"> · 负责人 {{ step.assignee }}</template>
                </p>
                <p v-if="step.next" class="mt-1 text-foreground">下一步：{{ step.next }}</p>
              </li>
            </ol>
          </section>

          <!-- Acceptance Items Card -->
          <section v-if="round.progress.items.length" class="team-card" data-glass-surface="" aria-label="逐项验收">
            <div class="team-card-header">
              <div class="flex flex-wrap items-center gap-2">
                <ShieldCheck :size="15" class="text-primary" aria-hidden="true" />
                <h3>{{ selectedStageFilter ? `${stages[selectedStageFilter]}阶段 · 逐项验收` : '逐项验收与签收' }}</h3>
                <Badge variant="secondary" class="text-[11px]">
                  {{ filteredTeamItems.filter(i => i.passed).length }} / {{ filteredTeamItems.length }}
                </Badge>
              </div>
            </div>
            <p v-if="!filteredTeamItems.length" class="text-xs text-muted-foreground">
              该阶段下暂无关联的逐项验收条目，可点击上方「显示全部阶段」查看全部必验项。
            </p>
            <div
              v-for="item in filteredTeamItems"
              :id="'team-acceptance-' + item.id"
              :key="item.id"
              tabindex="-1"
              :class="[
                'space-y-2 rounded-lg border p-3 transition-colors',
                highlightedItemId === item.id ? 'border-primary ring-2 ring-primary/40 bg-primary/5 team-acceptance-focused' : 'bg-background/80',
              ]"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-2">
                  <CheckCircle2 v-if="item.passed" :size="15" class="text-emerald-600 shrink-0" aria-hidden="true" />
                  <XCircle v-else-if="item.state === 'failed' || item.state === 'returned'" :size="15" class="text-destructive shrink-0" aria-hidden="true" />
                  <Clock v-else :size="15" class="text-amber-600 shrink-0" aria-hidden="true" />
                  <strong class="text-xs">{{ item.id }}</strong>
                  <Badge variant="outline" class="text-[11px]">{{ situation(item.state) }}</Badge>
                  <Badge v-if="highlightedItemId === item.id" variant="default" class="text-[11px]">已定位</Badge>
                  <Badge v-if="item.returnedHasNewEvidence" variant="outline" class="text-[11px]">已有新提交证据待复核</Badge>
                </div>
                <div v-if="canDecide && item.state !== 'ownershipPending' && (!detail.acceptanceScope || detail.acceptanceScope.includes(item.id))" class="flex gap-1.5">
                  <Button size="sm" variant="outline" class="h-7 text-xs" @click="decide(item, 'accept')">签收 {{ item.id }}</Button>
                  <Button size="sm" variant="ghost" class="h-7 text-xs" @click="decide(item, 'return')">退回 {{ item.id }}</Button>
                </div>
              </div>
              <p class="text-xs leading-relaxed text-foreground">{{ item.rule }}</p>
              <p v-if="item.decision" class="rounded bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
                {{ item.decision.actor }} · {{ item.decision.input.decision === 'accept' ? '签收' : '退回' }} ·
                {{ item.decision.input.reason }} · {{ item.decision.input.source }} · {{ item.decision.input.goalVersion.slice(0, 10) }}
              </p>
              <div v-for="evidence in item.evidence" :key="evidence.reportId" class="space-y-1 rounded border bg-muted/20 p-2 text-xs">
                <p>{{ evidence.check }} · {{ evidence.observation }} · {{ evidence.reference }}</p>
                <div class="flex flex-wrap gap-2">
                  <a v-if="evidenceLink(evidence)" :href="evidenceLink(evidence)" target="_blank" rel="noopener noreferrer" class="text-primary underline">凭证原件</a>
                  <template v-if="evidence.managedArtifacts?.length && can('origin')">
                    <Button v-for="digest in evidence.managedArtifacts" :key="digest" size="sm" variant="ghost" class="h-6 px-2 text-xs"
                      @click="toggleManagedArtifact(digest)">
                      {{ expandedArtifacts[digest] ? '收起受控原件' : '展开受控原件' }} ({{ digest.slice(0, 8) }})
                    </Button>
                  </template>
                  <span v-if="evidence.originalRestricted" class="text-muted-foreground">原件受限（需要项目原件查阅权限）</span>
                </div>
                <template v-for="digest in evidence.managedArtifacts ?? []" :key="'body-' + digest">
                  <div v-if="expandedArtifacts[digest]" class="rounded border bg-background p-2 font-mono text-xs">
                    <p v-if="expandedArtifacts[digest].loading">正在读取受控原件…</p>
                    <p v-else-if="expandedArtifacts[digest].error" class="text-destructive">{{ expandedArtifacts[digest].error }}</p>
                    <pre v-else class="max-h-80 overflow-auto whitespace-pre-wrap break-all">{{ expandedArtifacts[digest].text }}</pre>
                  </div>
                </template>
              </div>
            </div>
          </section>
        </div>

        <!-- Right Rail Column: Goal Overview, Blockers, Pending Receipts, Legacy Ownership -->
        <aside class="team-workspace-rail" aria-label="团队轮次目标与状态">
          <section class="team-card" data-glass-surface="">
            <div class="team-card-header">
              <div class="flex items-center gap-2">
                <Target :size="15" class="text-primary" aria-hidden="true" />
                <h3>本轮目标与必验</h3>
              </div>
              <Badge variant="outline" class="text-[11px]">r{{ round.revision }}</Badge>
            </div>

            <p class="text-xs leading-relaxed">{{ round.goal.value.scope }}</p>

            <div class="flex items-center gap-1.5 rounded-lg border bg-muted/30 px-2.5 py-1.5 text-xs">
              <Flag :size="13" class="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span class="break-words">{{ teamTargets[round.goal.value.target.kind] }} {{ round.goal.value.target.reference }}</span>
            </div>

            <div class="grid gap-1.5 border-t pt-2.5">
              <div class="flex items-center justify-between text-xs">
                <span class="text-muted-foreground">必验项通过率</span>
                <strong class="tabular-nums">{{ round.progress.acceptance.passed }} / {{ round.progress.acceptance.total }}</strong>
              </div>
              <Progress
                v-if="teamAcceptancePercent !== null"
                :model-value="teamAcceptancePercent"
                :get-value-label="() => '必验项通过率'"
                :get-value-text="() => round ? `${round.progress.acceptance.passed} / ${round.progress.acceptance.total}` : ''"
                class="h-1.5"
              />
            </div>

            <div v-if="round.active && round.progress.blockers.length" class="space-y-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-2.5 text-xs text-destructive">
              <div class="flex items-center gap-1.5 font-medium">
                <AlertTriangle :size="13" aria-hidden="true" />
                <span>当前阻塞（{{ round.progress.blockers.length }}）</span>
              </div>
              <ul class="list-disc space-y-1 pl-4">
                <li v-for="item in round.progress.blockers" :key="item">{{ item }}</li>
              </ul>
            </div>

            <details class="border-t pt-2 text-xs">
              <summary class="cursor-pointer text-muted-foreground">版本指纹与候选信息</summary>
              <dl class="mt-2 grid gap-1 text-[11px]">
                <dt class="text-muted-foreground">团队轮次</dt>
                <dd class="break-all font-mono">{{ round.id }}</dd>
                <dt class="text-muted-foreground">采用版本</dt>
                <dd class="break-all font-mono">{{ round.goal.version }} · {{ round.goal.value.specDigest }}</dd>
                <dt class="text-muted-foreground">候选</dt>
                <dd class="break-all font-mono">{{ round.goal.value.candidate }}</dd>
              </dl>
            </details>

            <div v-if="detail.history.length > 1" class="flex flex-wrap gap-1 border-t pt-2.5">
              <Button size="sm" :variant="!historical ? 'secondary' : 'outline'" class="h-7 text-xs" @click="switchRound('')">当前轮次</Button>
              <Button v-for="entry in detail.history.filter(row => row.id !== round?.id)" :key="entry.id" size="sm" variant="ghost" class="h-7 text-xs"
                @click="switchRound(entry.id)">{{ dateLabel(entry.openedAt) }} · {{ entry.id.slice(0, 6) }}</Button>
            </div>
          </section>

          <section v-if="pending.length" class="team-card" data-glass-surface="" aria-label="本机报告回执">
            <h3 class="text-xs font-semibold">本机待提交报告与回执（{{ pending.length }}）</h3>
            <div v-for="row in pending" :key="row.action.operationId" class="space-y-1.5 rounded-lg border bg-background/70 p-2.5 text-xs">
              <p class="font-medium">{{ pendingLabel[row.state] }} · {{ row.action.summary }}</p>
              <p class="text-[11px] text-muted-foreground">{{ dateLabel(row.savedAt) }}</p>
              <p v-if="row.message" class="text-amber-700">{{ row.message }}</p>
              <details>
                <summary class="cursor-pointer text-[11px] text-muted-foreground">原报告依据</summary>
                <p class="mt-1 break-all font-mono text-[11px]">操作 {{ row.action.operationId }} · 步骤 {{ row.action.step }}</p>
                <p class="break-all font-mono text-[11px]">版本 {{ row.action.goalVersion }} · 候选 {{ row.action.candidate }}</p>
                <p v-for="entry in row.action.evidence" :key="entry.item" class="text-[11px]">{{ entry.item }} · {{ entry.check }} · {{ entry.observation }} · {{ entry.reference }}</p>
              </details>
              <div class="flex flex-wrap gap-1.5 pt-1">
                <Button v-if="row.state === 'review' && canReport && online && round.active" size="sm" variant="outline" class="h-7 text-xs"
                  :disabled="busy" @click="reportDraft = row.action; reportOpen = true">复核并另存</Button>
                <Button v-if="row.state !== 'accepted' && !round.active && !row.action.bindingId && canReport && online" size="sm" variant="outline" class="h-7 text-xs"
                  :disabled="busy" @click="convertHistorical(row)">转为历史观察</Button>
                <Button v-if="row.state !== 'accepted' && row.canSubmit && online" size="sm" variant="outline" class="h-7 text-xs"
                  :disabled="busy" @click="submitPending(row)">核对回执并提交</Button>
                <Button v-if="row.state !== 'accepted'" size="sm" variant="ghost" class="h-7 text-xs"
                  :disabled="busy" @click="abandonPendingRow(row)">放弃</Button>
              </div>
            </div>
          </section>

          <section v-if="round.conflicts.length || displayOld.length" class="team-card" data-glass-surface="">
            <div class="team-card-header">
              <h3>旧轮归属与续办核对</h3>
              <Button v-if="canManage && !!projectId" size="sm" variant="ghost" class="h-7 text-xs" @click="editOwnership('observe')">新增核对</Button>
            </div>
            <div v-for="entry in round.conflicts" :key="entry.id" class="space-y-1 rounded-lg border p-2.5 text-xs">
              <p>
                <strong>{{ entry.state === 'pending' ? '归属待核对' : entry.state === 'redirected' ? '回原轮办理' : '已核对' }}</strong>
                · {{ oldLabel[entry.observed.kind] }} {{ entry.observed.id }}
              </p>
              <p class="text-muted-foreground">{{ entry.observed.reference }} · {{ entry.actor }} · {{ entry.reason }} {{ entry.source }}</p>
              <div class="flex flex-wrap gap-2 pt-1">
                <a v-if="entry.verified?.url || entry.observed.url" :href="entry.verified?.url || entry.observed.url" target="_blank" rel="noopener noreferrer" class="text-primary underline">打开原轮</a>
                <Button v-if="canManage && entry.state === 'pending'" size="sm" variant="outline" class="h-7 text-xs" @click="editOwnership('resolve', entry.observed)">处理归属</Button>
              </div>
            </div>
            <div v-for="old in displayOld" :key="old.kind + old.id" class="flex flex-wrap items-center gap-2 text-xs">
              <span>{{ oldLabel[old.kind] }} · {{ old.id }} · {{ old.reference }}</span>
              <a v-if="old.url" class="text-primary underline" :href="old.url" target="_blank" rel="noopener noreferrer">打开原入口</a>
              <Button v-if="canManage" size="sm" variant="ghost" class="h-6 px-2 text-xs" @click="editOwnership('observe', old)">记录核对依据</Button>
            </div>
          </section>
        </aside>
      </div>

      <!-- Full Round History -->
      <details class="rounded-xl border bg-card px-4 py-3 text-xs" data-glass-surface="">
        <summary class="cursor-pointer font-medium">工程步骤与本轮完整记录（{{ round.reports.length }} 份报告 · {{ round.decisions.length }} 条决定）</summary>
        <ul class="mt-3 space-y-2 text-xs">
          <li v-for="version in round.versions" :key="version.id" class="rounded border bg-muted/20 p-2">
            <strong>采用版本 {{ version.version }}</strong> · {{ version.actor }} · {{ version.reason }}
          </li>
          <li v-for="entry in round.outcomes" :key="entry.id" class="rounded border bg-muted/20 p-2">
            <strong>{{ entry.kind }}</strong> · {{ entry.actor }} · {{ entry.reason }} {{ entry.source }} · {{ dateLabel(entry.at) }}
          </li>
          <li v-for="entry in round.reports" :key="entry.id" class="space-y-1 break-words rounded border p-2.5">
            <div class="flex flex-wrap items-center gap-2">
              <span>{{ entry.id }} · {{ entry.actor }} · {{ entry.attribution === 'late' ? '原轮迟到结果 · ' : entry.attribution === 'observation' ? '待核对观察 · ' : '' }}
                {{ entry.input.summary }} · {{ entry.input.goalVersion }}</span>
              <Badge v-if="entry.invalidated" variant="destructive">已作废</Badge>
            </div>
            <div v-if="entry.input.deliveryArtifact" class="space-y-1 rounded bg-muted/30 p-2 text-xs">
              <p class="font-mono">
                步骤产物 · 仓库 {{ entry.input.deliveryArtifact.repository }} · 基线 {{ entry.input.deliveryArtifact.baselineHead.slice(0, 12) }}
                · 树 OID {{ entry.input.deliveryArtifact.losslessTreeOid.slice(0, 12) }} · {{ entry.input.deliveryArtifact.files.length }} 文件
              </p>
              <div class="flex flex-wrap gap-2">
                <template v-if="entry.input.deliveryArtifact.patchArtifact">
                  <Button v-if="entry.input.deliveryArtifact.patchArtifact.digest && can('origin')" size="sm" variant="outline"
                    @click="toggleManagedArtifact(entry.input.deliveryArtifact.patchArtifact.digest)">
                    {{ expandedArtifacts[entry.input.deliveryArtifact.patchArtifact.digest] ? '收起受控 .patch' : '查看受控 .patch' }}
                  </Button>
                  <span v-else class="text-muted-foreground">受控 .patch 原件受限（需要项目原件查阅权限）</span>
                </template>
                <template v-for="log in entry.input.deliveryArtifact.logArtifacts" :key="log.name + (log.digest ?? '')">
                  <Button v-if="log.digest && can('origin')" size="sm" variant="outline"
                    @click="toggleManagedArtifact(log.digest)">
                    {{ expandedArtifacts[log.digest] ? '收起' : '查看' }} {{ log.name }}
                  </Button>
                  <span v-else class="text-muted-foreground">{{ log.name }} 原件受限</span>
                </template>
              </div>
              <template v-for="artDigest in [entry.input.deliveryArtifact.patchArtifact?.digest, ...entry.input.deliveryArtifact.logArtifacts.map(l => l.digest)].filter((d): d is string => Boolean(d))" :key="'art-' + artDigest">
                <div v-if="expandedArtifacts[artDigest]" class="rounded border bg-background p-2 font-mono text-xs">
                  <p v-if="expandedArtifacts[artDigest].loading">正在读取受控原件…</p>
                  <p v-else-if="expandedArtifacts[artDigest].error" class="text-destructive">{{ expandedArtifacts[artDigest].error }}</p>
                  <pre v-else class="max-h-80 overflow-auto whitespace-pre-wrap break-all">{{ expandedArtifacts[artDigest].text }}</pre>
                </div>
              </template>
            </div>
            <div v-if="entry.input.endpoint">
              <p>终点凭证 {{ entry.input.endpoint.reference }} · {{ entry.input.endpoint.observation }} · {{ entry.input.endpoint.source }}</p>
              <p>凭证绑定候选 <span class="break-all font-mono">{{ entry.input.candidate }}</span></p>
              <a v-if="entry.input.endpoint.originalUrl" :href="entry.input.endpoint.originalUrl" target="_blank"
                rel="noopener noreferrer" class="underline">打开终点原件<span class="sr-only">（{{ entry.input.endpoint.source }}，新标签页）</span></a>
              <span v-else-if="entry.input.endpoint.originalRestricted" class="text-muted-foreground">终点原件访问受限</span>
            </div>
            <Button v-if="canManage && entry.attribution === 'current'" size="sm" variant="ghost"
              @click="command = { kind: 'invalidate', reason: '', source: '', reportId: entry.id, item: '' }">纠正该报告</Button>
          </li>
          <li v-for="entry in round.decisions" :key="entry.id" class="rounded border bg-muted/20 p-2">{{ entry.input.decision === 'accept' ? '签收' : '退回' }} · {{ entry.actor }} · {{ entry.input.reason }} · {{ entry.input.source }}</li>
          <li v-for="entry in round.bindings" :key="entry.id" class="rounded border bg-muted/20 p-2">在途作业 {{ entry.id }} · {{ entry.step }} · {{ entry.source }}</li>
          <li v-for="entry in round.invalidations" :key="entry.id" class="rounded border bg-muted/20 p-2">证据纠正 {{ entry.reportId }} · {{ entry.actor }} · {{ entry.reason }} {{ entry.source }}</li>
        </ul>
      </details>

      <p v-if="error && (goal || decision || ownership || command || reportOpen || grant)" role="status" class="text-xs text-destructive">{{ error }}</p>
    </template>

    <!-- Configured Team Service but No Active Round Yet: Compact Non-Intrusive Bar -->
    <div v-else class="space-y-3 rounded-xl border border-dashed bg-card/70 p-4" data-glass-surface="">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <Users :size="15" class="text-primary" aria-hidden="true" />
          <h3 class="text-sm font-semibold">团队生命周期</h3>
          <Badge variant="secondary" class="text-[11px] font-normal">
            {{ match?.state === 'ambiguous' ? '来源待核对' : '未开团队轮次' }}
          </Badge>
          <span v-if="readAt" class="text-xs text-muted-foreground">{{ online ? '最近读取' : '离线缓存' }} {{ dateLabel(readAt) }}</span>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <Button
            v-if="canManage && local?.local?.active && local.local.specDigest &&
              (match?.state === 'unopened' || (match?.state === 'ambiguous' && distinctSource.trim()))"
            size="sm"
            @click="editGoal(false)"
          >
            发起团队轮次
          </Button>
          <Button v-if="canManage && !!projectId" size="sm" variant="outline" @click="editOwnership('observe')">核对旧轮归属</Button>
          <Button v-if="online && can('admin') && !dshWorkbenchView" size="sm" variant="outline" @click="grant = !grant">项目授权</Button>
          <Button size="sm" variant="ghost" @click="refresh(true)">
            <RefreshCw :size="13" aria-hidden="true" />
            刷新
          </Button>
        </div>
      </div>

      <p v-if="error" role="alert" class="text-xs text-destructive">{{ error }}</p>
      <p v-if="notice" role="status" class="text-xs">{{ notice }}</p>
      <div v-if="projects.length > 1 && localId" class="grid max-w-sm gap-1">
        <span class="text-xs text-muted-foreground">当前团队项目</span>
        <SingleSelect
          :model-value="project"
          :options="projectSelectOptions"
          size="sm"
          aria-label="当前团队项目"
          class="w-full"
          @update:model-value="value => { project = value; reselect() }"
        />
      </div>
      <p v-if="local?.projects?.length === 0" class="text-xs text-muted-foreground">该来源尚未匹配当前账号可见的团队项目。</p>

      <div v-if="match?.state === 'ambiguous'" class="space-y-2 text-xs">
        <p>来源待核对。请核对以下已有登记：</p>
        <ul class="list-disc pl-5">
          <li v-for="entry in match.candidates" :key="entry.id">
            <RouterLink class="underline" :to="directLink(entry.id)">{{ entry.title }} · {{ entry.source.kind === 'file' ? entry.source.path : entry.source.number }}</RouterLink>
          </li>
        </ul>
        <form v-if="canManage && match.candidates?.length === 1 && local?.local?.specDigest && local.local.active"
          class="flex flex-wrap items-end gap-2" @submit.prevent="async () => {
            const chosen = match?.candidates?.[0]
            if (!chosen || !local?.local) return
            try {
              const value = (await teamDetail(chosen.id)).value.round
              if (!value) return
              await perform({ kind: 'alias', roundId: value.id, goalVersion: value.goal.version, revision: value.revision,
                source: local.local.source, specDigest: local.local.specDigest, sourceDigest: local.local.sourceDigest, reference: aliasRef }, () => { aliasRef = '' })
            } catch (cause) { error = errorMessage(cause) }
          }">
          <label class="grid gap-1">同一来源的改名依据 <input v-model="aliasRef" required class="team-control" /></label>
          <Button type="submit" size="sm" :disabled="busy">核对并沿用原轮</Button>
        </form>
        <label v-if="canManage" class="grid max-w-lg gap-1">独立来源的核对依据
          <input v-model="distinctSource" class="team-control" />
        </label>
      </div>

      <div v-if="displayOld.length" class="space-y-1.5 text-xs">
        <h4 class="font-medium">原入口续办与覆盖核对</h4>
        <div v-for="old in displayOld" :key="old.kind + old.id" class="flex flex-wrap items-center gap-2">
          <span>{{ oldLabel[old.kind] }} · {{ old.id }} · {{ old.reference }}</span>
          <a v-if="old.url" class="text-primary underline" :href="old.url" target="_blank" rel="noopener noreferrer">打开原入口</a>
          <Button v-if="canManage" size="sm" variant="ghost" @click="editOwnership('observe', old)">记录核对依据</Button>
        </div>
      </div>

      <TeamGoalEditor v-if="goal" :initial="goal" :changing="goalMode === 'goal'" :repositories="repositories" :busy="busy || !online"
        @cancel="goal = undefined" @save="saveGoal" />
      <form v-if="ownership" class="grid gap-3 rounded-lg border bg-background p-3 md:grid-cols-2" @submit.prevent="saveOwnership">
        <h4 class="text-sm font-medium md:col-span-2">{{ ownership.mode === 'resolve' ? '处理归属' : '保存旧轮核对' }}</h4>
        <div class="grid gap-1">
          <span class="text-xs text-muted-foreground">原入口</span>
          <SingleSelect
            :model-value="ownership.old.kind"
            :options="oldKindSelectOptions"
            size="sm"
            aria-label="原入口"
            class="w-full"
            @update:model-value="value => { if (ownership) ownership.old.kind = value as typeof ownership.old.kind }"
          />
        </div>
        <label class="grid gap-1 text-xs">原轮标识 <input v-model="ownership.old.id" required class="team-control" /></label>
        <label class="grid gap-1 text-xs">原采用版本 <input v-model="ownership.old.targetVersion" required class="team-control" /></label>
        <div class="grid gap-1">
          <span class="text-xs text-muted-foreground">实际旧轮状态</span>
          <SingleSelect
            :model-value="ownership.old.state"
            :options="oldStateSelectOptions"
            size="sm"
            aria-label="实际旧轮状态"
            class="w-full"
            @update:model-value="value => { if (ownership) ownership.old.state = value as typeof ownership.old.state }"
          />
        </div>
        <div class="grid gap-1">
          <span class="text-xs text-muted-foreground">实际覆盖</span>
          <SingleSelect
            :model-value="ownership.old.coverage"
            :options="oldCoverageSelectOptions"
            size="sm"
            aria-label="实际覆盖"
            class="w-full"
            @update:model-value="value => { if (ownership) ownership.old.coverage = value as typeof ownership.old.coverage }"
          />
        </div>
        <label class="grid gap-1 text-xs">覆盖条款编号 <input v-model="ownership.itemText" placeholder="用空格分隔" class="team-control" /></label>
        <label class="grid gap-1 text-xs">覆盖步骤编号 <input v-model="ownership.stepText" placeholder="用空格分隔" class="team-control" /></label>
        <label class="grid gap-1 text-xs">旧轮核对依据 <input v-model="ownership.old.reference" required class="team-control" /></label>
        <label class="grid gap-1 text-xs">原件链接 <input v-model="ownership.old.url" type="url" class="team-control" /></label>
        <label class="grid gap-1 text-xs">原件所属项目 <input v-model="ownership.old.originProjectId" class="team-control" /></label>
        <div class="flex gap-2 md:col-span-2">
          <Button type="submit" size="sm" :disabled="busy || !canManage">保存核对结果</Button>
          <Button type="button" size="sm" variant="ghost" @click="ownership = undefined">返回</Button>
        </div>
      </form>
      <form v-if="grant" class="grid gap-2 rounded-lg border bg-background p-3" @submit.prevent="perform({
        kind: 'grant', grant: { accountId: grantAccount, roles: grantRoles, acceptance: grantScope.trim() ? grantScope.trim().split(/\s+/) : undefined },
      }, () => { grant = false })">
        <label class="grid gap-1 text-xs">团队账号 ID <input v-model="grantAccount" required class="team-control" /></label>
        <fieldset class="flex flex-wrap gap-3 text-xs">
          <legend class="mb-1 text-muted-foreground">授权角色</legend>
          <label v-for="(label, role) in { view: '读项目', manage: '管理轮次', accept: '逐项验收', report: '上报', admin: '管理授权', origin: '读原件引用' }"
            :key="role" class="flex items-center gap-1">
            <input v-model="grantRoles" type="checkbox" :value="role" /> {{ label }}
          </label>
        </fieldset>
        <label class="grid gap-1 text-xs">限定可验收的条款 <input v-model="grantScope" placeholder="用空格分隔，留空为有权验收条款" class="team-control" /></label>
        <div class="flex gap-2">
          <Button type="submit" size="sm" :disabled="busy || !online">{{ grantRoles.length ? '保存权限' : '撤销项目权限' }}</Button>
          <Button type="button" size="sm" variant="ghost" @click="grant = false">返回</Button>
        </div>
      </form>
    </div>
  </section>
</template>

<style>
.team-section .team-control {
  width: 100%;
  min-height: 2.25rem;
  border: 1px solid var(--border);
  border-radius: .375rem;
  background: var(--background);
  padding: .375rem .625rem;
  color: inherit;
}
.team-section .team-control:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}
.team-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1.65fr) minmax(290px, 1fr);
  gap: 14px;
  align-items: start;
}
.team-workspace-main,
.team-workspace-rail {
  display: grid;
  gap: 12px;
  min-width: 0;
}
.team-card {
  border: 1px solid var(--yss-colors-border);
  border-radius: 12px;
  background: var(--workbench-glass-card, #fff);
  padding: 15px 16px;
  display: grid;
  gap: 10px;
  min-width: 0;
}
.team-card-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.team-card-header h3 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
}
@media (width < 1024px) {
  .team-workspace {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>

