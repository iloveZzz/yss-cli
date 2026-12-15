<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { acceptanceMode, goalFromAdoption, modeLabels } from './team-goal'
import { notifySpecAction } from '@/hooks/useWorkbenchHomeSummary'
import { notifyDiscussion } from '@/hooks/useSpecDiscussion'
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Flag,
  RefreshCw,
  ShieldCheck,
  ListChecks,
  MousePointerClick,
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
  canSignItem, waitingForSignoff, localTeam, saveTeamReport, submitTeamReport, teamAbandonPending, teamAction, teamArtifactText, teamConvertHistorical,
  teamDetail, teamId, teamLegacy, teamPending, teamProjects, teamReceipt, teamStageName, teamStatus, teamTargets,
  type TeamImpact, type TeamHold, type TeamItem, type TeamRoundSummary, type LocalTeam, type OldRound, type PendingReport, type Report, type TeamDetail, type TeamGoal, type TeamProject,
} from '@/services/workbench-team'
import TeamReviewDialog, { type ReviewRequest } from './TeamReviewDialog.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import LifecyclePipeline from './LifecyclePipeline.vue'
import type { LifecyclePipelineNode, PipelineNodeTone } from './lifecycle-stage-meta'
import TeamGoalEditor from './TeamGoalEditor.vue'
import TeamReportEditor from './TeamReportEditor.vue'

const props = defineProps<{ localId?: string; sharedId?: string; teamRound?: string; teamExpected?: boolean }>()
const emit = defineEmits<{ summary: [value?: TeamRoundSummary] }>()
const route = useRoute()
const router = useRouter()
const reading = ref(true)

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
const requestedRound = () => props.sharedId && typeof route.query.round === 'string' ? route.query.round : props.teamRound ?? ''
const historical = ref(requestedRound())
const readAt = ref('')
const online = ref(false)
const error = ref('')
const notice = ref('')
const busy = ref(false)
const pending = ref<PendingReport[]>([])
const goal = ref<TeamGoal>()
const goalMode = ref<'open' | 'goal' | 'declareChange'>('open')
const receiving = ref<TeamHold>()
const replacing = ref<TeamHold>()
const delegated = ref(false)
const actionResult = useTemplateRef<HTMLElement>('action-result')
const panel = useTemplateRef<HTMLElement>('panel')
const checkedGoal = ref<{ basis: ReturnType<typeof basis>; specDigest?: string }>()
const goalStale = computed(() => {
  const checked = checkedGoal.value
  if (!checked || !goal.value) return false
  const current = basis()
  return checked.basis.roundId !== current.roundId ||
    checked.basis.goalVersion !== current.goalVersion ||
    (!receiving.value && checked.specDigest !== local.value?.local?.specDigest)
})
const reportOpen = ref(false)
const reportDraft = ref<Report>()
const distinctSource = ref('')
const aliasRef = ref('')
const configured = ref(!!props.sharedId)
const decision = ref<ReviewRequest>()
const command = ref<{ basis: ReturnType<typeof basis>; kind: 'cancel' | 'close' | 'invalidate'; reason: string; source: string; reportId: string; item: string; wrongResult?: boolean }>()
const commandReason = useTemplateRef<HTMLTextAreaElement>('command-reason')
watch(command, next => {
  if (next) commandReason.value?.focus()
}, { flush: 'post' })
const ownership = ref<{ mode: 'observe' | 'resolve'; old: OldRound; outcome: 'redirect' | 'resume'; reason: string; source: string; itemText: string; stepText: string }>()
const grant = ref(false)
const grantAccount = ref('')
const grantRoles = ref<string[]>([])
const grantScope = ref('')
const expandedArtifacts = ref<Record<string, { loading: boolean; text?: string; error?: string }>>({})
const lastRequest = new Map<string, string>()
let lookup: AbortController | undefined
let refreshAfterRead = false
let foregroundTimer: ReturnType<typeof setInterval> | undefined
let focusedItem = ''

const round = computed(() => detail.value?.round)
const holds = computed(() => round.value?.holds?.filter(hold => !hold.resolution) ?? [])
const historicalOnly = computed(() => !!historical.value && !!detail.value?.history.length &&
  detail.value.history[0]?.id !== round.value?.id && !round.value?.active)
const groups = computed(() => [
  { title: '体验签收', icon: MousePointerClick, manual: true, modes: ['experience', 'mixed'] },
  { title: '客观实测', icon: ListChecks, manual: false, modes: ['objective'] },
  { title: '方式待核对', icon: AlertTriangle, manual: false, modes: ['unknown'] },
].map(group => {
  const items = (round.value?.progress.items ?? []).filter(item => group.modes.includes(acceptanceMode(item)))
  return { ...group, items, passed: items.filter(item => item.passed).length }
}).filter(group => group.items.length))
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
const canManage = computed(() => online.value && !delegated.value && !dshWorkbenchView.value && can('manage'))
const canDecide = computed(() => online.value && !delegated.value && !dshWorkbenchView.value && can('decide') && !!round.value?.active)
const canAccept = computed(() => online.value && !delegated.value && !dshWorkbenchView.value && can('accept') && !!round.value?.active)
const canOpen = computed(() => canManage.value && !!local.value?.local?.active &&
  !!local.value.local.specDigest && !!local.value.local.coverage && !local.value.local.sourceProblem)
const canReport = computed(() => can('report') && !dshWorkbenchView.value)
const match = computed(() => local.value?.value)
const situation = (value: string) => teamStatus[value] ?? value
const pendingLabel = { saved: '本机待提交', unknown: '结果待核对', review: '保留待复核', accepted: '已受理' }
const oldLabel = { local: '本机轮次', git: 'Git 同步轮次', issue: '主工单轮次' }
const actionLabel = { cancel: '取消团队轮次', close: '确认结案', invalidate: '纠正证据' }
const evidenceLink = (row: { originalUrl?: string }) => row.originalUrl ?? ''
const directLink = (id: string) => '/specs/team/' + encodeURIComponent(id)
const displayOld = computed(() => [...(local.value?.local?.oldCandidates ?? []), ...(match.value?.legacy ?? detail.value?.legacy ?? [])]
  .filter((row, index, all) => all.findLastIndex(candidate => candidate.kind === row.kind && candidate.id === row.id) === index))

const teamView = computed<TeamRoundSummary | undefined>(() => {
  const current = round.value
  const shared = detail.value
  if (!current || !shared) return
  const { items, acceptance, steps, status, blockers } = current.progress
  const toSign = canAccept.value ? items.filter(item => canSignItem(shared, item)).map(item => item.id) : []
  const index = shared.history.findIndex(entry => entry.id === current.id)
  return {
    number: index < 0 ? undefined : shared.history.length - index, title: shared.spec.title, specId: shared.spec.id, id: current.id, active: current.active,
    label: current.active ? '进行中' : current.outcomes.at(-1)?.kind === 'corrected' ? '原验收已纠正' : situation(status), revision: current.revision, readAt: readAt.value,
    version: current.goal.version, online: online.value, canAdopt: online.value && !delegated.value && can('decide') && !dshWorkbenchView.value, scope: current.goal.value.scope, exclusions: current.goal.value.exclusions,
    acceptance: { ...acceptance, pending: toSign.length, toSign }, steps, holds: holds.value, blockers,
    pending: toSign.length, canManage: canManage.value,
    tasks: online.value && !delegated.value && !dshWorkbenchView.value ? current.progress.tasks : [],
    waitingForOthers: current.active && items.some(item => waitingForSignoff(item) && !toSign.includes(item.id)),
    review: items.filter(item => item.state === 'review').map(item => item.id),
    returned: items.filter(item => item.state === 'returned' && !item.returnedHasNewEvidence).map(item => item.id),
    toSign,
  }
})
watch(teamView, value => emit('summary', value), { immediate: true })

function setAccount(value?: string) {
  if (account.value && value !== account.value) {
    notifyDiscussion()
    notifySpecAction()
    detail.value = undefined
    local.value = undefined
    projects.value = []
    online.value = false
    notice.value = ''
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
  const previous = expandedArtifacts.value[digest]
  try {
    const res = await teamArtifactText(detail.value.spec.projectId, digest)
    if (expandedArtifacts.value[digest] !== previous || !can('origin')) return
    expandedArtifacts.value = { ...expandedArtifacts.value, [digest]: { loading: false, text: res.text } }
  } catch (cause) {
    if (expandedArtifacts.value[digest] !== previous || !can('origin')) return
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
  if (lookup && !interactive) {
    // If the receipt arrived after an in-flight read began, read once more.
    refreshAfterRead = true
    return
  }
  refreshAfterRead = false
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
      delegated.value = !!result.delegatedBy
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
      if (props.teamRound || props.teamExpected) configured.value = true
      error.value = props.teamRound || props.teamExpected ? '当前账号未匹配到该团队轮次，请核对来源与权限。' : ''
      return
    }
    const value = await teamDetail(sharedId, historical.value || undefined, signal)
    if (signal.aborted) return
    if (historical.value && historical.value !== value.value.round?.id) {
      detail.value = undefined
      pending.value = []
      online.value = false
      error.value = '找不到该轮次，未更改任何记录。'
      return
    }
    const changedAccount = !!account.value && account.value !== value.accountId
    setAccount(value.accountId)
    if (changedAccount && props.localId) {
      error.value = '团队账号已切换，请刷新后核对。'
      return
    }
    delegated.value = !!value.delegatedBy
    detail.value = value.value
    if (!value.value.permissions.includes('origin')) expandedArtifacts.value = {}
    online.value = value.freshness === 'online'
    readAt.value = value.readAt
    error.value = ''
    if (props.sharedId && !projects.value.length) {
      const access = await teamProjects(signal)
      if (signal.aborted) return
      projects.value = access.value.items
      if (account.value && access.value.accountId !== account.value) {
        detail.value = undefined
        online.value = false
        error.value = '团队账号已切换，请刷新后核对。'
      }
      setAccount(access.value.accountId)
      if (!detail.value) return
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
    if (!configured.value && !props.teamRound && !props.teamExpected && cause instanceof ApiError && cause.status === 404) return
    online.value = false
    if (!(cause instanceof ApiError) || (cause.status > 0 && cause.status < 500)) {
      detail.value = undefined
      pending.value = []
      local.value = undefined
      expandedArtifacts.value = {}
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) setAccount(undefined)
    }
    configured.value = true
    error.value = errorMessage(cause)
  } finally {
    if (lookup === controller) {
      lookup = undefined
      reading.value = false
      if (refreshAfterRead && !signal.aborted) void refresh()
    }
  }
}

// Direct submissions from another device bypass the loopback workbench event stream.
async function refreshVisible() {
  if (document.hidden || !configured.value || busy.value || lookup) return
  const before = teamView.value
  await refresh()
  const after = teamView.value
  if (before?.id !== after?.id || before?.revision !== after?.revision || before?.online !== after?.online ||
      before?.pending !== after?.pending || before?.canManage !== after?.canManage || before?.canAdopt !== after?.canAdopt)
    notifySpecAction()
}

onMounted(() => {
  void refresh()
  document.addEventListener('visibilitychange', refreshVisible)
  foregroundTimer = setInterval(refreshVisible, 10_000)
})
useRealtimeTopic(
  () => {
    if (!configured.value) return null
    const topics = ['team']
    if (props.localId) topics.push(`spec:${props.localId}`)
    return topics
  },
  () => { if (!document.hidden) void refresh() },
  { includeResync: true },
)
onUnmounted(() => {
  clearInterval(foregroundTimer)
  document.removeEventListener('visibilitychange', refreshVisible)
  lookup?.abort()
})
watch(requestedRound, value => {
  if (historical.value === value) return
  historical.value = value
  reading.value = true
  detail.value = undefined
  online.value = false
  pending.value = []
  decision.value = undefined
  command.value = undefined
  ownership.value = undefined
  goal.value = undefined
  reportOpen.value = false
  reportDraft.value = undefined
  expandedArtifacts.value = {}
  focusedItem = ''
  void refresh(true)
})
const highlightedItemId = ref<string | null>(null)
watch(
  [round, () => route.query.item, () => route.query.tab, () => route.query.task],
  async ([value, item, activeTab, task], _prev, onCleanup) => {
    const isLifecycleVisible = activeTab === 'lifecycle' || (!activeTab && (!!props.sharedId || !!props.teamRound))
    const taskId = typeof task === 'string' && value?.progress.tasks?.some(entry => entry.id === task) &&
      (holds.value.some(entry => entry.id === task) || !item) ? task : undefined
    const itemId = typeof item === 'string' && value?.progress.items.some(entry => entry.id === item) ? item : undefined
    if (!isLifecycleVisible || !value || (!taskId && !itemId)) {
      focusedItem = ''
      highlightedItemId.value = null
      return
    }
    const targetId = taskId ? 'team-task-' + taskId : 'team-acceptance-' + itemId
    const key = `${value.id}:${targetId}:${String(activeTab ?? '')}`
    if (key === focusedItem) return
    let cancelled = false
    onCleanup(() => { cancelled = true })
    await nextTick()
    let target: HTMLElement | null = null
    for (let attempt = 0; attempt < 8; attempt++) {
      if (cancelled) return
      const candidate = document.getElementById(targetId)
      if (candidate && candidate.getClientRects().length > 0) {
        target = candidate
        break
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    }
    if (cancelled || !target || round.value?.id !== value.id || route.query.item !== item || route.query.task !== task) return
    focusedItem = key
    highlightedItemId.value = taskId ? null : itemId ?? null
    target.scrollIntoView({ block: 'center', behavior: 'instant' })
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

async function editGoal(mode: 'open' | 'goal' | 'declareChange', hold?: TeamHold) {
  if (busy.value || goal.value || (mode === 'declareChange' ? !canDecide.value : !canManage.value)) return
  error.value = ''
  const previous = basis()
  const actor = account.value
  await refresh(true)
  if (!online.value || actor !== account.value || previous.roundId !== basis().roundId ||
      (mode === 'declareChange' ? !canDecide.value : !canManage.value)) return
  const input = local.value?.local
  const liveHold = hold && holds.value.find(row => row.id === hold.id)
  if (hold && !liveHold) {
    error.value = '这项变化已处理，请核对最新范围。'
    return
  }
  receiving.value = mode === 'goal' && liveHold?.goal ? liveHold : undefined
  replacing.value = mode === 'declareChange' ? liveHold : undefined
  try {
    checkedGoal.value = { basis: basis(), specDigest: input?.specDigest }
    goalMode.value = mode
    goal.value = receiving.value?.goal ?? goalFromAdoption(input, round.value?.goal.value, mode !== 'open')
    await nextTick()
    panel.value?.querySelector<HTMLElement>('.team-goal')?.scrollIntoView({ block: 'nearest' })
    panel.value?.querySelector<HTMLElement>('.team-goal textarea:enabled, .team-goal input:enabled, .team-goal button:enabled')?.focus()
  } catch (cause) {
    error.value = errorMessage(cause)
  }
}

function declareChange(input: { reason: string; source: string; steps: string[]; items?: string[]; goal?: TeamGoal; supersedes?: string[] }) {
  if (!canDecide.value || goalStale.value || !checkedGoal.value) return
  void perform({ kind: 'declareChange', ...checkedGoal.value.basis, ...input }, () => { goal.value = undefined })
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
  const actor = account.value
  const context = () => actor === account.value && input.projectId === projectId.value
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
        const recovered = await teamReceipt(input.projectId, operationId).catch(() => null)
        if (!recovered) throw cause
        receipt = recovered
      } else throw cause
    }
    if (!context()) return
    lastRequest.delete(JSON.stringify(input))
    success()
    notifySpecAction()
    await refresh(true)
    if (!context()) return
    notice.value = '已受理 · 回执 ' + receipt.operationId + (receipt.revision ? ' · 修订 ' + receipt.revision : '') +
      (receipt.gaps?.length ? ' · 尚待补齐 ' + receipt.gaps.join('、') : '') +
      (!online.value || error.value ? ' · 最新结果待核实' : '')
    await nextTick()
    if (!context()) return
    const next = online.value && !error.value && 'item' in payload && 'decision' in payload ? teamView.value?.toSign[0] : undefined
    if (next && next !== route.query.item) {
      await router.replace({ query: { ...route.query, tab: 'lifecycle', item: next, task: undefined, stage: undefined } })
    } else {
      actionResult.value?.focus()
    }
  } catch (cause) {
    if (!context()) return
    // Preserve the input and surface the scope conflict beside it.
    if (cause instanceof ApiError && [401, 403, 404, 409].includes(cause.status)) await refresh(true)
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

function saveGoal(value: TeamGoal, reason: string, impact?: TeamImpact, resolveHolds?: string[]) {
  if (!canManage.value || goalStale.value || !checkedGoal.value) return
  if (goalMode.value === 'goal') {
    void perform({ kind: 'goal', ...checkedGoal.value.basis, goal: value, reason, impact, resolveHolds }, () => { goal.value = undefined })
    return
  }
  const source = local.value?.local?.source ?? detail.value?.spec.source
  const title = local.value?.local?.title ?? detail.value?.spec.title
  if (!source || !title) return
  void perform({ kind: 'open', source, title, goal: value, distinctSource: distinctSource.value || undefined },
    () => { goal.value = undefined; historical.value = '' }, !!props.localId)
}

function review(request: ReviewRequest) {
  error.value = ''
  decision.value = request
}

function sign(item: TeamItem) {
  const current = round.value
  const shared = detail.value
  if (!current || !shared || !canAccept.value || !canSignItem(shared, item)) return
  if (item.originalRequired) return review({ kind: 'accept', item: item.id })
  submitReview({
    kind: 'decision', decision: 'accept', roundId: current.id, goalVersion: current.goal.version,
    item: item.id, itemVersion: item.itemVersion, checkedOriginals: [], reason: '签收 ' + item.id,
    source: '工作台逐项验收 · ' + shared.spec.id + ' / ' + current.id + ' / ' + item.id,
  })
}
function submitReview(payload: object) {
  void perform(payload, () => { decision.value = undefined })
}

async function submitPending(row: PendingReport) {
  if (!detail.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const result = await submitTeamReport(detail.value.spec.id, row.action.projectId, row.action.operationId)
    if (result.state === 'accepted') notifySpecAction()
    notice.value = (result.message ?? (pendingLabel[result.state] + ' · ' + row.action.operationId)) +
      (result.receipt?.revision ? ' · 修订 ' + result.receipt.revision : '') +
      (result.receipt?.gaps?.length ? ' · 尚待补齐 ' + result.receipt.gaps.join('、') : '')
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
  const { kind, reportId, item, basis: reviewed, ...input } = command.value
  void perform({ kind, ...reviewed, ...input, ...(kind === 'invalidate' ? { reportId, item: item || undefined } : {}) },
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
  if (busy.value) return
  void router.replace({ query: {
    ...route.query, tab: 'lifecycle', round: id || undefined, item: undefined, task: undefined, stage: undefined,
    team: id && props.localId ? '1' : undefined,
  } })
}

const selectedStageFilter = computed(() => lifecycleStages.find(stage => stage === route.query.stage || stages[stage] === route.query.stage))
function selectTeamStage(stage?: Stage) {
  void router.replace({ query: { ...route.query, stage, item: undefined, task: undefined, focus: undefined,
    team: props.teamRound ? '1' : undefined, tab: 'lifecycle' } })
}
function sharedRoute(id: string) {
  return { path: directLink(id), query: {
    return: route.fullPath, tab: 'lifecycle', round: round.value?.id, item: route.query.item, task: route.query.task,
  } }
}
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
    const hasAttention = stageSteps.some((step) => step.state === 'awaitingAcceptance' || step.state === 'review' || step.state === 'ownershipPending' || step.state === 'impactPending' || step.state === 'partial')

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

</script>

<template>
  <section v-if="configured" ref="panel" aria-label="团队生命周期" class="team-section space-y-3.5">
    <LoadingSkeleton v-if="reading && !detail" variant="form" :rows="3" label="正在读取团队轮次…" />
    <template v-else-if="round && detail">
      <header class="flex flex-wrap items-center gap-2">
        <ShieldCheck :size="17" class="text-primary" aria-hidden="true" />
        <h2 class="text-sm font-semibold">
          {{ historicalOnly ? '历史 · ' : '' }}{{ teamView?.number ? '第 ' + teamView.number + ' 轮' : '团队轮次' }} · 逐项验收与签收
        </h2>
        <small class="text-muted-foreground">
          {{ !canAccept ? '仅获准验收人可签收' : detail.acceptanceScope ? '可签收 ' + detail.acceptanceScope.join('、') : '本轮验收人' }}
        </small>
        <span class="flex-1" />
        <Button v-if="localId" as-child size="sm" variant="outline"><RouterLink :to="sharedRoute(detail.spec.id)">打开团队轮次</RouterLink></Button>
        <Button size="sm" variant="outline" @click="router.replace({ query: { ...route.query, tab: 'clauses', cView: 'ac', clause: route.query.item } })">查阅条款</Button>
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
      </header>
      <div v-if="canReport || canManage || canDecide || (dshWorkbenchView && localId)" class="flex flex-wrap items-center gap-1.5">
          <Button
            v-if="canManage && round.active && !round.goal.value.autoClose && round.progress.canClose"
            :id="'team-task-' + round.id"
            size="sm"
            @click="command = { basis: basis(), kind: 'close', reason: '', source: '', reportId: '', item: '' }"
          >
            确认结案
          </Button>
          <Button
            v-if="canReport"
            size="sm"
            :variant="canManage && round.active && !round.goal.value.autoClose && round.progress.canClose ? 'outline' : 'default'"
            @click="reportDraft = undefined; reportOpen = !reportOpen"
          >
            {{ round.active ? '上报实际进度' : '记录原轮结果' }}
          </Button>
          <Button v-if="canManage && round.active" size="sm" variant="outline" :disabled="busy || !!goal" @click="editGoal('goal')">调整目标</Button>
          <Button v-if="canOpen && !round.active && !historicalOnly" size="sm" :disabled="busy || !!goal" @click="editGoal('open')">另开团队轮次</Button>
          <Button v-if="canDecide" size="sm" variant="outline" :disabled="busy || !!goal" @click="editGoal('declareChange')">声明本轮变化</Button>
          <Button v-if="canManage && !canDecide && round.active" size="sm" variant="outline" @click="review({ kind: 'hold' })">记录待定变更</Button>
          <Button
            v-if="canManage && round.active"
            size="sm"
            variant="ghost"
            @click="command = { basis: basis(), kind: 'cancel', reason: '', source: '', reportId: '', item: '' }"
          >
            取消轮次
          </Button>
          <RouterLink v-if="dshWorkbenchView && localId" class="self-center text-xs underline" :to="sharedRoute(detail.spec.id)">
            {{ round.id.slice(0, 8) }} · 工作台签收定位
          </RouterLink>
      </div>
      <p v-if="route.query.item && !round.progress.items.some(item => item.id === route.query.item)" role="alert" class="notice warning">
        本轮未找到对应验收项，未更改任何记录。
        <Button size="sm" variant="outline" @click="switchRound('')">回到当前轮次</Button>
      </p>
      <TeamReviewDialog v-if="decision" :request="decision" :round="round" :detail="detail" :busy="busy" :error="error"
        :decide="canDecide" :accept="canAccept" :manage="canManage" :report="canReport" @close="decision = undefined" @submit="submitReview" />

      <p v-if="error" role="alert" class="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">{{ error }}</p>
      <p v-if="notice" ref="action-result" tabindex="-1" role="status" class="rounded-lg border bg-muted/40 px-3 py-2 text-xs">{{ notice }}</p>
      <p v-if="readAt && !online" class="rounded-lg border border-amber-300/70 bg-amber-50/70 px-3 py-2 text-xs text-amber-800">
        离线缓存 · {{ dateLabel(readAt) }}。尚未核实最新结果，需要在线办理的决定暂不可用。
      </p>
      <p v-if="localNeedsReview" class="rounded-lg border border-amber-300/70 bg-amber-50/70 px-3 py-2 text-xs text-amber-800">
        {{ local?.local?.sourceProblem || '本机材料或检出有变化，未自动纳入。' }} 团队进度沿用本轮已受理的范围。
      </p>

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
            :holds="holds"
            :previous="round.goal.value"
            :clauses="local?.local?.clauses"
            :changing="goalMode !== 'open'"
            :declaring="goalMode === 'declareChange'"
            :receiving="receiving"
            :replacing="replacing"
            :stale="goalStale"
            :error="error"
            @declare="declareChange"
            :repositories="repositories"
            :busy="busy"
            :reused-goal="!local?.local?.specDigest || !!local.local.sourceProblem"
            :permission-lost="goalMode === 'declareChange' ? !canDecide : !canManage"
            @cancel="goal = undefined"
            @save="saveGoal"
          />

          <form v-if="command" class="grid gap-2.5 rounded-xl border bg-card p-4" @submit.prevent="processRound">
            <h4 class="text-sm font-semibold">{{ actionLabel[command.kind] }}</h4>
            <label class="grid gap-1 text-xs">原因（必填） <textarea ref="command-reason" v-model="command.reason" required class="team-control" /></label>
            <label class="grid gap-1 text-xs">实际出处（必填） <input v-model="command.source" required class="team-control" /></label>
            <label v-if="command.kind === 'invalidate'" class="grid gap-1 text-xs">受影响条款 <input v-model="command.item" class="team-control" placeholder="留空时纠正整份报告" /></label>
            <label v-if="command.kind === 'invalidate' && !round.active && round.outcomes.at(-1)?.method === 'automatic'" class="flex items-center gap-2">
              <input v-model="command.wrongResult" type="checkbox" />已核实原验收结果错误，保留纠正记录且不再补核
            </label>
            <div class="flex gap-2">
              <Button type="submit" size="sm" :disabled="busy || !canManage">{{ actionLabel[command.kind] }}</Button>
              <Button type="button" size="sm" variant="ghost" @click="command = undefined">返回</Button>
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
              <label v-for="(label, role) in { view: '读项目', decide: '业务决定', manage: '管理轮次', accept: '逐项验收', report: '上报', admin: '管理授权', origin: '读原件引用' }"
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

          <section v-if="holds.length" class="team-card" aria-label="本轮待定变更">
            <h3 class="font-semibold">待定变更 · 暂缓结案</h3>
            <div v-for="hold in holds" :id="'team-task-' + hold.id" :key="hold.id" tabindex="-1"
              class="grid gap-1 rounded-md bg-muted/40 p-2 text-xs">
              <b>{{ hold.goal ? '已决定 · 等待管理员纳入' : '待决定' }} · <MarkdownReading mode="summary" :source="hold.reason" /></b>
              <p>由 {{ hold.actor }} 提出 · {{ hold.source }}</p>
              <p v-if="hold.steps.length">暂停整步 · {{ hold.steps.join('、') }}</p>
              <p v-if="hold.items?.length">暂停条款 · {{ hold.items.join('、') }}</p>
              <p v-if="!hold.steps.length && !hold.items?.length">暂缓收尾，原有工作继续。</p>
              <details v-if="hold.goal">
                <summary class="cursor-pointer">查看拟纳入的完整范围</summary>
                <p>{{ hold.goal.scope }}</p>
                <p v-for="entry in hold.goal.items" :key="entry.id">{{ entry.id }} · <MarkdownReading mode="summary" :source="entry.rule" /></p>
                <p v-for="entry in hold.goal.exclusions" :key="entry.id">排除 {{ entry.id }} · <MarkdownReading mode="summary" :source="entry.reason" /> · {{ entry.source }}</p>
              </details>
              <div v-if="round.active" class="flex flex-wrap gap-2">
                <Button v-if="hold.declaration ? canDecide : canManage" size="sm" variant="outline"
                  @click="review({ kind: 'resolveHold', holdId: hold.id })">维持原要求</Button>
                <Button v-if="canDecide && hold.declaration" size="sm" variant="outline" :disabled="busy || !!goal"
                  @click="editGoal('declareChange', hold)">{{ hold.goal ? '更正决定' : '明确本轮变化' }}</Button>
                <Button v-if="canManage && (!hold.declaration || hold.goal)" size="sm" :disabled="busy || !!goal"
                  @click="editGoal('goal', hold)">{{ hold.goal ? '受理并纳入' : '调整目标并纳入' }}</Button>
              </div>
            </div>
          </section>
          <section v-for="group in groups" :key="group.title" class="team-card team-acceptance" :aria-label="group.title">
            <div class="team-card-header justify-start">
              <span class="team-symbol" :class="{ manual: group.manual }"><component :is="group.icon" :size="17" aria-hidden="true" /></span>
              <h3>{{ group.title }}</h3>
              <Badge variant="secondary" class="team-count" :class="{ manual: group.manual }">{{ group.passed }} / {{ group.items.length }}</Badge>
            </div>
            <div
              v-for="item in group.items"
              :id="'team-acceptance-' + item.id"
              :key="item.id"
              tabindex="-1"
              :class="[
                'team-item space-y-2 transition-colors',
                highlightedItemId === item.id ? 'ring-2 ring-inset ring-primary/40 bg-primary/5 team-acceptance-focused' : '',
              ]"
            >
              <div class="team-item-line">
                <template v-if="!item.manual">
                  <CheckCircle2 v-if="item.passed" :size="15" class="text-emerald-700 shrink-0" aria-hidden="true" />
                  <XCircle v-else-if="item.state === 'failed'" :size="15" class="text-destructive shrink-0" aria-hidden="true" />
                  <Clock v-else :size="15" class="text-amber-600 shrink-0" aria-hidden="true" />
                </template>
                <small>{{ item.id }} · {{ modeLabels[acceptanceMode(item)] }}</small>
                <MarkdownReading class="team-rule" mode="disclosure" :label="item.id" :class="{ 'font-semibold': item.manual }" :source="item.rule" />
                <span v-if="highlightedItemId === item.id" class="sr-only">已定位</span>
                <Badge v-if="!item.required" variant="outline">非必验</Badge>
                <small class="item-state" :class="{
                  'manual-state': item.manual, passed: item.passed,
                  failed: item.state === 'failed' || (item.state === 'returned' && !item.returnedHasNewEvidence),
                }">{{ item.passed && (item.manual || item.decision?.input.decision === 'accept') ? '已签收'
                  : item.state === 'returned' && item.returnedHasNewEvidence ? '待复签'
                  : item.mode === 'mixed' && item.state === 'awaitingAcceptance' ? '实测已过 · 待体验' : situation(item.state) }}</small>
                <Button v-if="canManage && canReport && !item.manual && !round.active && round.outcomes.at(-1)?.method === 'automatic' && item.state === 'review' && round.progress.status === 'done'"
                  size="sm" variant="outline" @click="review({ kind: 'reverify', item: item.id })">补核原候选凭证</Button>
              </div>
              <p v-for="gap in item.gaps" :key="gap" class="text-xs text-amber-700">{{ gap }}</p>
              <p v-if="item.independentFrom?.length" class="text-xs text-emerald-700">
                已核实独立 · 沿用 {{ item.independentFrom.map(id => id.slice(0, 10)).join('、') }} 的依据
              </p>
              <p v-if="item.dependsOn?.length || item.paths?.length" class="text-xs text-muted-foreground">
                <span v-if="item.dependsOn?.length">依赖 {{ item.dependsOn.join('、') }} </span>
                <span v-if="item.paths?.length">归属 {{ item.paths.join('、') }}</span>
              </p>
              <small v-if="item.environment || (item.manual && acceptanceMode(item) !== 'unknown')" class="block text-muted-foreground">
                {{ item.environment ? '适用环境 ' + item.environment + ' · ' : '' }}
                {{ item.manual ? '由该项获准验收人签收' : '核对实测环境' }}
              </small>
              <p v-if="item.decision" class="rounded bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground" :class="{ 'text-destructive': item.decision.input.decision === 'return' }">
                {{ item.decision.actor }} · {{ dateLabel(item.decision.at) }} · {{ item.decision.input.decision === 'accept' ? '签收' : '退回' }} ·
                <MarkdownReading mode="summary" :source="item.decision.input.reason" /> · {{ item.decision.input.source }} · {{ item.decision.input.goalVersion.slice(0, 10) }}
              </p>
              <details v-if="item.evidence.length" class="team-proof text-xs" :class="{ 'compact-proof': !item.manual && !item.environment && !item.decision }">
                <summary class="cursor-pointer text-muted-foreground">查看实测依据（{{ item.evidence.length }}）</summary>
              <div v-for="evidence in item.evidence" :key="evidence.reportId" class="space-y-1 rounded border bg-muted/20 p-2 text-xs">
                <p>{{ evidence.result === 'pass' ? '通过' : '失败' }} · {{ evidence.check }} · {{ evidence.observation }} · {{ evidence.environment }} {{ evidence.reference }}</p>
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
              </details>
              <div v-if="canAccept && canSignItem(detail, item)" class="flex flex-wrap gap-2">
                <Button size="sm" :disabled="busy" @click="sign(item)">{{ item.returnedHasNewEvidence ? '复签' : '签收' }} {{ item.id }}</Button>
                <Button size="sm" :disabled="busy" variant="outline" @click="review({ kind: 'return', item: item.id })">退回 {{ item.id }}</Button>
              </div>
              <p v-else-if="item.state === 'returned' && !item.returnedHasNewEvidence" class="text-xs text-destructive">请按原退回步骤补验，关联原退回决定后再复签。</p>
            </div>
          </section>
          <p v-if="!groups.length" class="team-card text-muted-foreground">本轮尚无适用的验收项。</p>
        </div>

        <!-- Right Rail Column: Goal Overview, Blockers, Pending Receipts, Legacy Ownership -->
        <aside class="team-workspace-rail" aria-label="团队轮次目标与状态">
          <section class="team-card" data-glass-surface="">
            <div class="team-card-header">
              <div class="flex items-center gap-2">
                <span class="team-symbol target"><Flag :size="17" aria-hidden="true" /></span>
                <h3>交付终点</h3>
              </div>
              <b v-if="round.progress.acceptance.total">{{ round.progress.acceptance.passed }} / {{ round.progress.acceptance.total }}</b>
              <b v-else>验收条件待核对</b>
            </div>

            <b>{{ round.active ? round.goal.value.autoClose ? '本轮达标后自动结案' : '沿用原人工结案约定'
              : round.progress.status === 'done' ? '已完成 · 保留结案记录' : teamView?.label }}</b>
            <p class="text-xs leading-relaxed">{{ round.goal.value.scope }}</p>
            <p v-if="teamView?.review.length" class="text-xs text-amber-700">{{ teamView.review.join('、') }} 证据待复核，暂不计入通过。</p>
            <p v-if="teamView?.pending" class="text-xs">待你签收 {{ teamView.pending }} 条</p>
            <p v-else-if="teamView?.waitingForOthers" class="text-xs">等待获准验收人签收。</p>
            <p v-for="entry in round.goal.value.exclusions" :key="entry.id" class="text-xs text-muted-foreground">
              已排除 {{ entry.id }} · <MarkdownReading mode="summary" :source="entry.reason" /> · {{ entry.source }}
            </p>

            <div class="flex items-center gap-1.5 rounded-lg border bg-muted/30 px-2.5 py-1.5 text-xs">
              <Flag :size="13" class="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span class="break-words">{{ round.progress.endpointReport ? '已核实' : '待核实' }} · {{ teamTargets[round.goal.value.target.kind] }} {{ round.goal.value.target.reference }}</span>
            </div>

            <ul v-if="round.progress.gaps?.length" :id="'team-task-' + round.goal.version" tabindex="-1"
              class="list-disc space-y-1 pl-4 text-xs text-amber-700" aria-label="待补齐的验收范围">
              <li v-for="gap in round.progress.gaps" :key="gap">{{ gap }}</li>
            </ul>

            <div v-if="round.progress.acceptance.total" class="grid gap-1.5 border-t pt-2.5">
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
              <summary class="cursor-pointer text-muted-foreground">版本指纹与候选信息 · r{{ round.revision }}</summary>
              <dl class="mt-2 grid gap-1 text-[11px]">
                <dt class="text-muted-foreground">团队轮次</dt>
                <dd class="break-all font-mono">{{ round.id }}</dd>
                <dt class="text-muted-foreground">采用版本</dt>
                <dd class="break-all font-mono">{{ round.goal.version }} · {{ round.goal.value.specDigest }}</dd>
                <dt class="text-muted-foreground">候选</dt>
                <dd class="break-all font-mono">{{ round.goal.value.candidate }}</dd>
              </dl>
            </details>

            <Button v-if="localId" variant="outline" size="sm" class="justify-self-start"
              @click="router.replace({ query: { ...route.query, tab: 'overview', draft: undefined } })">返回本轮范围</Button>
            <div v-if="detail.history.length > 1" class="flex flex-wrap gap-1 border-t pt-2.5">
              <Button size="sm" :variant="!historical ? 'secondary' : 'outline'" class="h-7 text-xs" @click="switchRound('')">当前轮次</Button>
              <Button v-for="entry in detail.history.filter(row => row.id !== round?.id)" :key="entry.id" size="sm" variant="ghost" class="h-7 text-xs"
                @click="switchRound(entry.id)">{{ dateLabel(entry.openedAt) }} · {{ entry.id.slice(0, 6) }}</Button>
            </div>
          </section>

          <section v-if="pending.length" class="team-card" data-glass-surface="" aria-label="本机报告回执">
            <h3 class="text-xs font-semibold">本机待提交报告与回执（{{ pending.length }}）</h3>
            <div v-for="row in pending" :key="row.action.operationId" class="space-y-1.5 rounded-lg border bg-background/70 p-2.5 text-xs">
              <p class="font-medium">{{ pendingLabel[row.state] }} · <MarkdownReading mode="summary" :source="row.action.summary" /></p>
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
              <p class="text-muted-foreground">{{ entry.observed.reference }} · {{ entry.actor }} · <MarkdownReading v-if="entry.reason" mode="summary" :source="entry.reason" /> {{ entry.source }}</p>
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

      <LifecyclePipeline
        :nodes="teamPipelineNodes"
        :selected-stage="selectedStageFilter"
        :completion="teamStepCompletion"
        aria-label="团队轮次 8 阶段流程"
        @select="selectTeamStage"
        @clear="selectTeamStage()"
      />

          <!-- Steps Card -->
          <section class="team-card" data-glass-surface="" aria-label="本轮工程步骤">
            <div class="team-card-header">
              <div class="flex flex-wrap items-center gap-2">
                <h3>{{ selectedStageFilter ? `${stages[selectedStageFilter]}阶段 · 工程步骤` : '本轮工程步骤' }}</h3>
                <Badge variant="secondary" class="text-[11px]">{{ filteredTeamSteps.length }}</Badge>
              </div>
              <Button v-if="selectedStageFilter" type="button" size="sm" variant="ghost" class="h-7 text-xs" @click="selectTeamStage()">
                显示全部阶段
              </Button>
            </div>
            <p v-if="!filteredTeamSteps.length" class="text-xs text-muted-foreground">
              {{ selectedStageFilter ? `当前「${stages[selectedStageFilter]}」阶段未配置执行步骤。` : '本轮尚未配置执行步骤。' }}
            </p>
            <ol v-else class="grid gap-2">
              <li v-for="step in filteredTeamSteps" :key="step.id" :id="'team-task-' + step.id" tabindex="-1" class="rounded-lg border bg-background/80 p-3 text-xs">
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
                <p v-if="step.dependsOn?.length" class="mt-1 text-muted-foreground">上游依赖 · {{ step.dependsOn.join('、') }}</p>
                <div v-if="step.state === 'partial'" class="mt-1 grid gap-1 text-xs">
                  <p v-for="entry in round.progress.items.filter(item => item.step === step.id)" :key="entry.id"
                    :class="['ownershipPending', 'impactPending'].includes(entry.state) ? 'text-amber-700' : 'text-muted-foreground'">
                    {{ entry.id }} · {{ situation(entry.state) }} · {{ entry.paths?.join('、') || step.repository }}
                  </p>
                </div>
                <p v-if="step.state === 'impactPending'" class="mt-1 text-amber-700">影响待核对，暂停相关写入。</p>
                <p v-else-if="step.independentFrom?.length" class="mt-1 text-emerald-700">已核实独立 · 可沿用 {{ step.independentFrom.map(id => id.slice(0, 10)).join('、') }} 的依据</p>
                <p v-if="step.next" class="mt-1 text-foreground">下一步：{{ step.next }}</p>
              </li>
            </ol>
          </section>

      <!-- Full Round History -->
      <details class="rounded-xl border bg-card px-4 py-3 text-xs" data-glass-surface="">
        <summary class="cursor-pointer font-medium">工程步骤与本轮完整记录（{{ round.reports.length }} 份报告 · {{ round.decisions.length }} 条决定）</summary>
        <ul class="mt-3 space-y-2 text-xs">
          <li v-for="version in round.versions" :key="version.id" class="rounded border bg-muted/20 p-2">
            <strong>采用版本 {{ version.version }}</strong> · {{ version.actor }} · {{ version.reason }}
          </li>
          <li v-for="entry in round.outcomes" :key="entry.id" class="rounded border bg-muted/20 p-2">
            <strong>{{ entry.kind }}</strong> · {{ entry.actor }} · <MarkdownReading mode="summary" :source="entry.reason" /> {{ entry.source }} · {{ dateLabel(entry.at) }}
          </li>
          <li v-for="entry in round.reports" :key="entry.id" class="space-y-1 break-words rounded border p-2.5">
            <div class="flex flex-wrap items-center gap-2">
              <span>{{ entry.id }} · {{ entry.actor }} · {{ entry.attribution === 'late' ? '原轮迟到结果 · ' : entry.attribution === 'observation' ? '待核对观察 · ' : '' }}
                {{ entry.input.summary }} · {{ entry.input.goalVersion }}</span>
              <Badge v-if="entry.invalidated" variant="destructive">已作废</Badge>
            </div>
            <p v-if="entry.input.items?.length">仅上报 {{ entry.input.items.join('、') }}</p>
            <div v-if="entry.input.basis">
              实测 {{ entry.input.basis.repository }} · {{ entry.input.basis.version }} {{ entry.input.basis.environment }}
              <p v-for="input in entry.input.basis.inputs" :key="input.repository">输入 {{ input.repository }} · {{ input.version }}</p>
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
            <Button v-if="canManage && !entry.invalidated && ['current', 'reverified'].includes(entry.attribution)" size="sm" variant="ghost"
              @click="command = { basis: basis(), kind: 'invalidate', reason: '', source: '', reportId: entry.id, item: '' }">纠正该报告</Button>
          </li>
          <li v-for="entry in round.holds" :key="entry.id" class="rounded border bg-muted/20 p-2">
            待定变更 · <MarkdownReading mode="summary" :source="entry.reason" /> · {{ entry.actor }} · {{ entry.source }}
            <p v-if="entry.resolution">已处理 · <MarkdownReading mode="summary" :source="entry.resolution.reason" /> · {{ entry.resolution.actor }} · {{ entry.resolution.source }}</p>
          </li>
          <li v-for="entry in round.decisions" :key="entry.id" class="rounded border bg-muted/20 p-2">{{ entry.input.item }} · {{ entry.input.decision === 'accept' ? '签收' : '退回' }} · {{ entry.actor }} · {{ dateLabel(entry.at) }} · {{ entry.input.reason }} · {{ entry.input.source }}</li>
          <li v-for="entry in round.bindings" :key="entry.id" class="rounded border bg-muted/20 p-2">在途作业 {{ entry.id }} · {{ entry.step }} · {{ entry.source }}</li>
          <li v-for="entry in round.invalidations" :key="entry.id" class="rounded border bg-muted/20 p-2">证据纠正 {{ entry.reportId }} · {{ entry.actor }} · <MarkdownReading mode="summary" :source="entry.reason" /> {{ entry.source }}</li>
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
            {{ error ? '无法读取' : match?.state === 'ambiguous' ? '来源待核对' : '未开团队轮次' }}
          </Badge>
          <span v-if="readAt" class="text-xs text-muted-foreground">{{ online ? '最近读取' : '离线缓存' }} {{ dateLabel(readAt) }}</span>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <Button
            v-if="canOpen &&
              (match?.state === 'unopened' || (match?.state === 'ambiguous' && distinctSource.trim()))"
            size="sm"
            :disabled="busy || !!goal"
            @click="editGoal('open')"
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

      <p v-if="error" role="alert" class="text-xs text-destructive">{{ error }}
        <Button v-if="historical" size="sm" variant="outline" @click="switchRound('')">回到当前轮次</Button>
      </p>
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

      <p v-if="local?.local?.sourceProblem" role="status" class="text-xs text-amber-700">{{ local.local.sourceProblem }}</p>
      <TeamGoalEditor v-if="goal" :initial="goal" :changing="false" :clauses="local?.local?.clauses" :stale="goalStale" :error="error" :repositories="repositories" :busy="busy" :permission-lost="!canManage"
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
          <label v-for="(label, role) in { view: '读项目', decide: '业务决定', manage: '管理轮次', accept: '逐项验收', report: '上报', admin: '管理授权', origin: '读原件引用' }"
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
  min-width: 0;
  width: 100%;
  min-height: var(--yss-control-min-height, 24px);
  border: 1px solid var(--yss-colors-border-control);
  border-radius: .375rem;
  background: var(--brand-color-bg-container);
  padding: 3px 8px;
  font-size: 12px;
  color: inherit;
}
.team-section .team-control:focus-visible {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: 1px;
}
.team-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(300px, 30%, 375px);
  gap: 16px;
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
.team-section { min-width: 0; overflow-wrap: anywhere; }
.team-card.team-acceptance { padding: 0; gap: 0; }
.team-acceptance .team-card-header { padding: 10px 16px; min-height: 48px; justify-content: flex-start; }
.team-symbol, .team-count {
  display: inline-grid; place-items: center;
  color: var(--yss-color-primary-control); background: var(--yss-colors-primary-bg);
}
.team-symbol { width: 29px; height: 29px; border-radius: 9px; }
.team-symbol.manual, .team-count.manual { color: #624399; background: #f2edff; }
.team-symbol.target { background: #e3f6f1; color: #156456; }
.team-item { padding: 11px 17px; border-top: 1px solid var(--yss-colors-border); min-width: 0; }
.team-item.team-acceptance-focused:focus { outline: none; }
.team-item-line { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.team-item-line small { font-size: 12px; color: var(--brand-color-text-secondary); }
.team-item-line .team-rule { min-width: 84px; flex: 1; font-size: 13px; }
.team-item-line .manual-state {
  font-size: 11px; color: #86500a; padding: 2px 7px; background: #fff3dc; border-radius: 99px;
}
.team-item-line .manual-state.passed { color: #156456; background: #e3f6f1; }
.team-item-line .item-state.failed { color: #a72d30; background: #fff2f0; }
.team-proof summary { font-size: 12px; }
@media (width >= 900px) {
  .team-item:has(.compact-proof) { position: relative; }
  .team-item:has(.compact-proof) .team-item-line { padding-right: 123px; margin-bottom: 0; }
  .team-proof.compact-proof summary { position: absolute; top: 11px; right: 17px; }
  .team-proof.compact-proof[open] { margin-top: 8px; }
}
@media (width < 720px), (pointer: coarse) {
  .team-section .team-control { min-height: 44px; font-size: 16px; }
}
@media (width < 900px) {
  .team-workspace {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>

