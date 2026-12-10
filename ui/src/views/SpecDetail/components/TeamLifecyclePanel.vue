<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import { ApiError, dateLabel, dshWorkbenchView, errorMessage } from '@/services/workbench'
import {
  localTeam, saveTeamReport, submitTeamReport, teamAbandonPending, teamAction, teamArtifactText, teamConvertHistorical,
  teamDetail, teamId, teamLegacy, teamPending, teamProjects, teamReceipt, teamStageName, teamStatus, teamTargets,
  type LocalTeam, type OldRound, type PendingReport, type Report, type TeamDetail, type TeamGoal, type TeamProject,
} from '@/services/workbench-team'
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
  void refresh(true)
}
</script>

<template>
  <section v-if="configured" aria-label="团队生命周期" class="team-section space-y-4 rounded-lg border p-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="text-base font-semibold">团队生命周期</h3>
        <Badge v-if="round" variant="outline">{{ situation(round.progress.status) }}</Badge>
        <span v-if="readAt" class="text-sm text-muted-foreground">{{ online ? '最近读取' : '离线缓存' }} {{ dateLabel(readAt) }}</span>
      </div>
      <Button size="sm" variant="outline" @click="refresh(true)">刷新团队结果</Button>
    </div>
    <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <p v-if="notice" role="status" class="text-sm">{{ notice }}</p>
    <p v-if="readAt && !online" class="text-sm text-muted-foreground">共享结果尚未刷新。需要在线办理的决定暂不可用。</p>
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
    <p v-if="local?.projects?.length === 0" class="text-sm text-muted-foreground">该来源尚未匹配当前账号可见的团队项目。</p>
    <p v-if="localNeedsReview"
      class="text-sm text-muted-foreground">本机材料或检出待核对。团队进度仍以本轮采用的候选为准。</p>
    <h4 v-if="sharedId && detail" class="font-medium">{{ detail.spec.title }}</h4>
    <div v-if="match?.state === 'ambiguous'" class="space-y-2">
      <p>来源待核对。请核对以下已有登记。</p>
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
    <p v-if="match?.state === 'unopened'">未开团队轮次</p>

    <div v-if="displayOld.length" class="space-y-2">
      <h4 class="font-medium">原入口续办与覆盖核对</h4>
      <div v-for="old in displayOld" :key="old.kind + old.id" class="flex flex-wrap items-center gap-2 text-sm">
        <span>{{ oldLabel[old.kind] }} · {{ old.id }} · {{ old.reference }}</span>
        <a v-if="old.url" class="underline" :href="old.url" target="_blank" rel="noopener noreferrer">打开原入口</a>
        <Button v-if="canManage" size="sm" variant="ghost" @click="editOwnership('observe', old)">记录核对依据</Button>
      </div>
    </div>
    <div class="flex flex-wrap gap-2">
      <Button v-if="canManage && local?.local?.active && local.local.specDigest &&
        (match?.state === 'unopened' || (match?.state === 'ambiguous' && distinctSource.trim()))"
        size="sm" @click="editGoal(false)">发起团队轮次</Button>
      <Button v-if="canManage && !!projectId" size="sm" variant="outline" @click="editOwnership('observe')">核对旧轮归属</Button>
      <Button v-if="online && can('admin') && !dshWorkbenchView" size="sm" variant="outline" @click="grant = !grant">项目授权</Button>
    </div>

    <template v-if="round && detail">
      <dl class="grid gap-x-4 gap-y-1 text-sm md:grid-cols-[auto_1fr]">
        <dt>团队轮次</dt><dd class="break-all font-mono">{{ round.id }} · 修订 {{ round.revision }}</dd>
        <dt>采用版本</dt><dd class="break-all font-mono">{{ round.goal.version }} · {{ round.goal.value.specDigest }}</dd>
        <dt>候选</dt><dd class="break-all font-mono">{{ round.goal.value.candidate }}</dd>
        <dt>目标范围</dt><dd>{{ round.goal.value.scope }}</dd>
        <dt>约定终点</dt><dd>{{ teamTargets[round.goal.value.target.kind] }} {{ round.goal.value.target.reference }}</dd>
        <dt>必验通过</dt><dd>{{ round.progress.acceptance.passed }} / {{ round.progress.acceptance.total }}</dd>
        <dt>阶段进度</dt><dd>{{ round.progress.stages.map(row => teamStageName(row.stage) + ' ' + row.completed + '/' + row.total).join(' · ') }}</dd>
      </dl>
      <ul v-if="round.active && round.progress.blockers.length" class="list-disc pl-5 text-sm text-muted-foreground">
        <li v-for="item in round.progress.blockers" :key="item">{{ item }}</li>
      </ul>
      <div class="flex flex-wrap gap-2">
        <Button v-if="canReport" size="sm" @click="reportDraft = undefined; reportOpen = !reportOpen">{{ round.active ? '上报实际进度' : '记录原轮结果' }}</Button>
        <Button v-if="canManage && round.active" size="sm" variant="outline" @click="editGoal(true)">调整目标</Button>
        <Button v-if="canManage && !round.active && !historical" size="sm" @click="editGoal(false)">另开团队轮次</Button>
        <Button v-if="canManage && round.active" size="sm" variant="outline"
          @click="command = { kind: 'cancel', reason: '', source: '', reportId: '', item: '' }">取消轮次</Button>
        <Button v-if="canManage && round.active" size="sm" variant="outline" :disabled="!round.progress.canClose"
          @click="command = { kind: 'close', reason: '', source: '', reportId: '', item: '' }">结案</Button>
        <Button v-if="canManage && !round.active && !historical && round.outcomes.at(-1)?.kind === 'corrected'" size="sm" variant="outline"
          @click="command = { kind: 'restore', reason: '', source: '', reportId: '', item: '' }">恢复原轮</Button>
        <RouterLink v-if="dshWorkbenchView" class="self-center underline" :to="directLink(detail.spec.id)">
          {{ round.id }} · 工作台签收定位
        </RouterLink>
      </div>
      <TeamReportEditor v-if="reportOpen" :key="reportDraft?.operationId ?? 'new'" :draft="reportDraft" :round="round" :project-id="detail.spec.projectId" :account="account" :busy="busy" :online="online"
        @cancel="reportOpen = false" @save="saveReport" />
      <section v-if="pending.length" class="space-y-2" aria-label="本机报告回执">
        <h4 class="font-medium">本机报告与回执</h4>
        <div v-for="row in pending" :key="row.action.operationId" class="flex flex-wrap items-center gap-2 text-sm">
          <span>{{ pendingLabel[row.state] }} · {{ row.action.summary }} · {{ dateLabel(row.savedAt) }}</span>
          <details class="basis-full">
            <summary class="cursor-pointer">原报告依据</summary>
            <p class="break-all">操作 {{ row.action.operationId }} · 步骤 {{ row.action.step }}</p>
            <p class="break-all">版本 {{ row.action.goalVersion }} · 候选 {{ row.action.candidate }}</p>
            <p v-for="entry in row.action.evidence" :key="entry.item">{{ entry.item }} · {{ entry.check }} · {{ entry.observation }} · {{ entry.reference }}</p>
          </details>
          <span v-if="row.message">{{ row.message }}</span>
          <Button v-if="row.state === 'review' && canReport && online && round.active" size="sm" variant="outline"
            :disabled="busy" @click="reportDraft = row.action; reportOpen = true">按当前版本复核并另存</Button>
          <Button v-if="row.state !== 'accepted' && !round.active && !row.action.bindingId && canReport && online" size="sm" variant="outline"
            :disabled="busy" @click="convertHistorical(row)">转为历史观察</Button>
          <Button v-if="row.state !== 'accepted' && row.canSubmit && online" size="sm" variant="outline"
            :disabled="busy" @click="submitPending(row)">核对回执并提交</Button>
          <Button v-if="row.state !== 'accepted'" size="sm" variant="ghost"
            :disabled="busy" @click="abandonPendingRow(row)">放弃</Button>
        </div>
      </section>
      <section v-if="round.progress.items.length" class="space-y-2" aria-label="逐项验收">
        <h4 class="font-medium">逐项验收</h4>
        <div
          v-for="item in round.progress.items"
          :id="'team-acceptance-' + item.id"
          :key="item.id"
          tabindex="-1"
          :class="[
            'space-y-2 rounded border p-3 transition-colors',
            highlightedItemId === item.id ? 'border-primary ring-2 ring-primary/40 bg-primary/5 team-acceptance-focused' : '',
          ]"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <strong>{{ item.id }} · {{ situation(item.state) }}</strong>
              <Badge v-if="highlightedItemId === item.id" variant="default">已定位</Badge>
              <Badge v-if="item.returnedHasNewEvidence" variant="outline">已有新提交证据待复核</Badge>
            </div>
            <div v-if="canDecide && item.state !== 'ownershipPending' && (!detail.acceptanceScope || detail.acceptanceScope.includes(item.id))" class="flex gap-2">
              <Button size="sm" variant="outline" @click="decide(item, 'accept')">签收 {{ item.id }}</Button>
              <Button size="sm" variant="ghost" @click="decide(item, 'return')">退回 {{ item.id }}</Button>
            </div>
          </div>
          <p class="text-sm">{{ item.rule }}</p>
          <p v-if="item.decision" class="text-sm text-muted-foreground">
            {{ item.decision.actor }} · {{ item.decision.input.decision === 'accept' ? '签收' : '退回' }} ·
            {{ item.decision.input.reason }} · {{ item.decision.input.source }} · {{ item.decision.input.goalVersion }}
          </p>
          <div v-for="evidence in item.evidence" :key="evidence.reportId" class="space-y-1 text-sm">
            <p>{{ evidence.check }} · {{ evidence.observation }} · {{ evidence.reference }}</p>
            <div class="flex flex-wrap gap-2">
              <a v-if="evidenceLink(evidence)" :href="evidenceLink(evidence)" target="_blank" rel="noopener noreferrer" class="underline">凭证原件</a>
              <template v-if="evidence.managedArtifacts?.length && can('origin')">
                <Button v-for="digest in evidence.managedArtifacts" :key="digest" size="sm" variant="ghost"
                  @click="toggleManagedArtifact(digest)">
                  {{ expandedArtifacts[digest] ? '收起受控原件' : '展开受控原件' }} ({{ digest.slice(0, 8) }})
                </Button>
              </template>
              <span v-if="evidence.originalRestricted" class="text-muted-foreground">原件受限（需要项目原件查阅权限）</span>
            </div>
            <template v-for="digest in evidence.managedArtifacts ?? []" :key="'body-' + digest">
              <div v-if="expandedArtifacts[digest]" class="rounded border bg-muted/40 p-2 font-mono text-xs">
                <p v-if="expandedArtifacts[digest].loading">正在读取受控原件…</p>
                <p v-else-if="expandedArtifacts[digest].error" class="text-destructive">{{ expandedArtifacts[digest].error }}</p>
                <pre v-else class="max-h-80 overflow-auto whitespace-pre-wrap break-all">{{ expandedArtifacts[digest].text }}</pre>
              </div>
            </template>
          </div>
        </div>
      </section>
      <form v-if="decision" class="grid gap-2 rounded border p-3" @submit.prevent="perform({ kind: 'decision', ...decision }, () => { decision = undefined })">
        <h4 class="font-medium">{{ decision.decision === 'accept' ? '签收' : '退回' }} {{ decision.item }}</h4>
        <p class="text-sm text-muted-foreground">核对版本 {{ decision.goalVersion }}</p>
        <label class="grid gap-1">实际决定或退回原因（必填） <textarea v-model="decision.reason" required class="team-control" /></label>
        <label class="grid gap-1">决定出处（必填） <input v-model="decision.source" required class="team-control" /></label>
        <template v-if="decision.decision === 'accept' && round.progress.items.find(row => row.id === decision?.item)?.originalRequired">
          <label v-for="evidence in round.progress.items.find(row => row.id === decision?.item)?.evidence.filter(row => (row.originalUrl || (row.managedArtifacts && row.managedArtifacts.length > 0)) && row.result === 'pass')"
            :key="evidence.reportId" class="flex items-center gap-2">
            <input v-model="decision.checkedOriginals" type="checkbox" :value="evidence.reportId" />
            已核对原件 {{ evidence.reference }}
          </label>
        </template>
        <div class="flex flex-wrap gap-2">
          <Button type="submit" :disabled="busy || !canDecide">保存逐项决定</Button>
          <Button type="button" variant="outline" @click="reviewDecision">采用最新依据重新复核</Button>
          <Button type="button" variant="ghost" @click="decision = undefined">返回</Button>
        </div>
      </form>

      <div v-if="round.conflicts.length" class="space-y-2">
        <h4 class="font-medium">旧轮归属</h4>
        <div v-for="entry in round.conflicts" :key="entry.id" class="rounded border p-3 text-sm">
          <p><strong>{{ entry.state === 'pending' ? '归属待核对' : entry.state === 'redirected' ? '回原轮办理' : '已核对' }}</strong>
            · {{ oldLabel[entry.observed.kind] }} {{ entry.observed.id }} · {{ entry.observed.items.join('、') || entry.observed.steps.join('、') || '范围见核对依据' }}</p>
          <p>{{ entry.observed.reference }} · {{ entry.actor }} · {{ entry.reason }} {{ entry.source }}</p>
          <a v-if="entry.verified?.url || entry.observed.url" :href="entry.verified?.url || entry.observed.url" target="_blank" rel="noopener noreferrer" class="underline">打开原轮</a>
          <Button v-if="canManage && entry.state === 'pending'" size="sm" variant="outline" @click="editOwnership('resolve', entry.observed)">处理归属</Button>
        </div>
      </div>

      <details class="space-y-2 rounded border p-3">
        <summary class="cursor-pointer font-medium">工程步骤与本轮历史</summary>
        <ul class="space-y-1 text-sm">
          <li v-for="step in round.progress.steps" :key="step.id">{{ step.id }} · {{ step.title }} · {{ step.repository }} · {{ situation(step.state) }} {{ step.next }}</li>
          <li v-for="version in round.versions" :key="version.id">采用版本 {{ version.version }} · {{ version.actor }} · {{ version.reason }}</li>
          <li v-for="entry in round.outcomes" :key="entry.id">{{ entry.kind }} · {{ entry.actor }} · {{ entry.reason }} {{ entry.source }} {{ dateLabel(entry.at) }}</li>
          <li v-for="entry in round.reports" :key="entry.id" class="space-y-1 break-words rounded border p-2">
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
          <li v-for="entry in round.decisions" :key="entry.id">{{ entry.input.decision === 'accept' ? '签收' : '退回' }} · {{ entry.actor }} · {{ entry.input.reason }} · {{ entry.input.source }}</li>
          <li v-for="entry in round.bindings" :key="entry.id">在途作业 {{ entry.id }} · {{ entry.step }} · {{ entry.source }}</li>
          <li v-for="entry in round.invalidations" :key="entry.id">证据纠正 {{ entry.reportId }} · {{ entry.actor }} · {{ entry.reason }} {{ entry.source }}</li>
        </ul>
      </details>
      <div v-if="detail.history.length > 1" class="flex flex-wrap gap-1">
        <Button size="sm" variant="outline" @click="switchRound('')">当前团队轮次</Button>
        <Button v-for="entry in detail.history.filter(row => row.id !== round?.id)" :key="entry.id" size="sm" variant="ghost"
          @click="switchRound(entry.id)">查阅 {{ dateLabel(entry.openedAt) }} · {{ entry.id.slice(0, 8) }}</Button>
      </div>
    </template>

    <TeamGoalEditor v-if="goal" :initial="goal" :changing="goalMode === 'goal'" :repositories="repositories" :busy="busy || !online"
      @cancel="goal = undefined" @save="saveGoal" />
    <form v-if="command" class="grid gap-2 rounded border p-3" @submit.prevent="processRound">
      <h4 class="font-medium">{{ actionLabel[command.kind] }}</h4>
      <label class="grid gap-1">原因（必填） <textarea v-model="command.reason" required class="team-control" /></label>
      <label class="grid gap-1">实际出处（必填） <input v-model="command.source" required class="team-control" /></label>
      <label v-if="command.kind === 'invalidate'" class="grid gap-1">受影响条款 <input v-model="command.item" class="team-control" placeholder="留空时纠正整份报告" /></label>
      <div class="flex gap-2">
        <Button type="submit" :disabled="busy || !canManage">{{ actionLabel[command.kind] }}</Button>
        <Button type="button" variant="ghost" @click="command = undefined">返回</Button>
      </div>
    </form>
    <form v-if="ownership" class="grid gap-3 rounded border p-3 md:grid-cols-2" @submit.prevent="saveOwnership">
      <h4 class="font-medium md:col-span-2">{{ ownership.mode === 'resolve' ? '处理归属' : '保存旧轮核对' }}</h4>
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
      <label class="grid gap-1">原轮标识 <input v-model="ownership.old.id" required class="team-control" /></label>
      <label class="grid gap-1">原采用版本 <input v-model="ownership.old.targetVersion" required class="team-control" /></label>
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
      <label class="grid gap-1">覆盖条款编号 <input v-model="ownership.itemText" placeholder="用空格分隔" class="team-control" /></label>
      <label class="grid gap-1">覆盖步骤编号 <input v-model="ownership.stepText" placeholder="用空格分隔" class="team-control" /></label>
      <label class="grid gap-1">旧轮核对依据 <input v-model="ownership.old.reference" required class="team-control" /></label>
      <label class="grid gap-1">原件链接 <input v-model="ownership.old.url" type="url" class="team-control" /></label>
      <label class="grid gap-1">原件所属项目 <input v-model="ownership.old.originProjectId" class="team-control" /></label>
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
        <label class="grid gap-1">决定原因 <input v-model="ownership.reason" required class="team-control" /></label>
        <label class="grid gap-1">决定出处 <input v-model="ownership.source" required class="team-control" /></label>
      </template>
      <div class="flex gap-2 md:col-span-2">
        <Button type="submit" :disabled="busy || !canManage">保存核对结果</Button>
        <Button type="button" variant="ghost" @click="ownership = undefined">返回</Button>
      </div>
    </form>
    <form v-if="grant" class="grid gap-2 rounded border p-3" @submit.prevent="perform({
      kind: 'grant', grant: { accountId: grantAccount, roles: grantRoles, acceptance: grantScope.trim() ? grantScope.trim().split(/\s+/) : undefined },
    }, () => { grant = false })">
      <label class="grid gap-1">团队账号 ID <input v-model="grantAccount" required class="team-control" /></label>
      <fieldset class="flex flex-wrap gap-3">
        <legend>授权角色</legend>
        <label v-for="(label, role) in { view: '读项目', manage: '管理轮次', accept: '逐项验收', report: '上报', admin: '管理授权', origin: '读原件引用' }"
          :key="role" class="flex items-center gap-1">
          <input v-model="grantRoles" type="checkbox" :value="role" /> {{ label }}
        </label>
      </fieldset>
      <label class="grid gap-1">限定可验收的条款 <input v-model="grantScope" placeholder="用空格分隔，留空为有权验收条款" class="team-control" /></label>
      <div class="flex gap-2">
        <Button type="submit" :disabled="busy || !online">{{ grantRoles.length ? '保存权限' : '撤销项目权限' }}</Button>
        <Button type="button" variant="ghost" @click="grant = false">返回</Button>
      </div>
    </form>
    <p v-if="error && (goal || decision || ownership || command || reportOpen || grant)" role="status" class="text-sm text-destructive">{{ error }}</p>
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
</style>

