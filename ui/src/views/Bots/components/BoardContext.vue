<script lang="ts">
export type BoardTrip = {
  identity: string
  id: string
  conversation: string
  proof: string
  combination: string
  target: string
  round: string
  returning?: boolean
}
</script>
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter, onBeforeRouteUpdate, onBeforeRouteLeave } from 'vue-router'
import { boardReviewDisplay } from '@yss/protocol/contracts/board-review-display'
import { jobStatusLabels } from '@/services/workbench-platform'
import { useBoard, useBoardRound, verifiedDelivery, taskBoardLocation, localTime } from '@/features/acceptance-board'
import BoardPending from './BoardPending.vue'
import { ArrowLeft, ArrowUpRight, BookOpen, ChevronDown, FolderTree, ClipboardList, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import SingleSelect from '@/components/SingleSelect.vue'
import BoardCandidate from './BoardCandidate.vue'
import BoardAttempt from './BoardAttempt.vue'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { repairCount, repairPrompt, boardCombinations, boardPrompt, type Attempt, type Work } from '@/services/acceptance-board'
import { readSpec, type Reader } from '@/services/spec-reader'
import { apiRequest } from '@/services/workbench'
import type { BotRound } from '@/services/workbench-bots'
const props = defineProps<{
  mobileTools?: HTMLElement | null
  conversation: string
  owner: string
  rounds: BotRound[]
  draft: string
  pane: string
  unsaved: boolean
  busy: boolean
  archived: boolean
}>()
const emit = defineEmits<{ draft: [ids: string[], text: string]; save: [callback: () => void] }>()
const route = useRoute(),
  router = useRouter()
const team = computed(() => (typeof route.query.team === 'string' ? route.query.team : ''))
const { data: board, refresh, clear, run, writing, replies, carryReplies, uncertain, retry, error, readError } =
  useBoard(() => team.value, () => !!props.conversation, true)
const reference = computed(() => (typeof route.query.board === 'string' ? route.query.board : ''))
const belongs = (w: Work) =>
  w.attempts.some(
    (r) => r.conversation === props.conversation && !r.cleared && props.rounds.some((j) => j.id === r.job && j.bot.assistantId === r.bot),
  )
const repairAC = ref('')
const dispatch = computed(
  () =>
    !props.archived &&
    route.query.inspect === 'dispatch' &&
    route.query.conversation === props.conversation &&
    board.value?.channels.some((c) => c.id === props.owner && c.conversation === props.conversation),
)
// A conversation can hold many tasks. For links to a particular round,
// wait for its exact source instead of momentarily showing the last task.
const targetJob = computed(() => route.query.conversation === props.conversation && !dispatch.value &&
  typeof route.query.round === 'string' ? route.query.round : '')
const targetRound = computed(() => targetJob.value ? props.rounds.find(j => j.id === targetJob.value) : undefined)
const targeted = (t: Work) => t.channel === props.owner && !!targetRound.value &&
  t.attempts.some(a => a.job === targetJob.value && a.conversation === props.conversation &&
    !a.cleared && a.bot === targetRound.value?.bot.assistantId)
const source = computed(() => {
  const bot = targetRound.value?.bot.assistantId
  const b = board.value
  if (team.value || !bot || !b || b.tasks.some(targeted) ||
      !b.tasks.some(t => (!reference.value || t.id === reference.value) && t.channel === props.owner &&
        t.executor === bot && !t.hidden && !t.unsynced && !t.remoteOrigin && !t.originLink &&
        t.delivery?.some(d => !d.partial && d.channel === props.owner && d.bot === bot))) return
  return { conversation: props.conversation, bot, job: targetJob.value, channel: props.owner }
})
const { round: linked, loading: linking, failed: linkFailed, reload: retrySource } = useBoardRound(source,
  () => source.value && JSON.stringify([board.value?.identity, reference.value, targetRound.value?.updatedAt]))
const inspection = computed(() => {
  const row = linked.value
  if (!row || !source.value || (reference.value && row.task.id !== reference.value)) return
  const work = board.value?.tasks.find(t => t.id === row.task.id && t.channel === props.owner)
  return verifiedDelivery(board.value, work, row) ? row : undefined
})
const tasks = computed(
  () =>
    board.value?.tasks.filter(
      (t) => t.channel === props.owner && (belongs(t) || t.id === inspection.value?.task.id || (t.id === reference.value && dispatch.value && !t.remoteOrigin)),
    ) ?? [],
)
const choice = ref('')
const task = computed(() => {
  if (choice.value) return tasks.value.find(t => t.id === choice.value)
  if (targetJob.value) {
    const matches = tasks.value.filter(t => targeted(t) || t.id === inspection.value?.task.id)
    const only = matches.length === 1 ? matches[0] : undefined
    return !reference.value || only?.id === reference.value ? only : undefined
  }
  return reference.value ? tasks.value.find(t => t.id === reference.value) : tasks.value.at(-1)
})
const receipt = computed(() => inspection.value?.task.id === task.value?.id ? inspection.value : undefined)
const receiptNote = computed(() => receipt.value && targetRound.value ? boardReviewDisplay(targetRound.value)?.note : undefined)
const destination = computed(() => {
  if (receipt.value) return { ...taskBoardLocation(receipt.value), state: { fromChannel: true, boardOwner: receipt.value.identity } }
  return { path: '/tasks', query: { team: team.value || undefined, work: task.value?.id } }
})
// Remember only the address of the link on this history entry. Resolve it
// against the current board and readable rounds, never a cached task object.
const taskLink = ref<HTMLElement>()
const restoreLink = ref('')
let restoreRecord = false
watch([taskLink, restoreLink], ([el, id]) => {
  if (!el || !id) return
  const active = document.activeElement
  if (id === task.value?.id && (active === document.body || active?.tagName === 'MAIN' ||
      active?.id === 'bot-round-' + targetJob.value)) {
    el.querySelector('a')?.focus({ preventScroll: true })
    if (restoreRecord && receipt.value) {
      returnFocus = 'inspection-origin'
      show('record')
    }
  }
  restoreRecord = false
  restoreLink.value = ''
}, { flush: 'post' })
function rememberTask(event: MouseEvent) {
  const b = board.value
  if (!b || !task.value || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  const channelTask = { path: route.fullPath, identity: b.identity, actor: b.actor,
    conversation: props.conversation, owner: props.owner, id: task.value.id, explicit: !!choice.value, record: !!receipt.value && panel.value === 'record' }
  window.history.replaceState({ ...window.history.state, channelTask }, '')
}
function restoreTask(b: NonNullable<typeof board.value>) {
  const saved = window.history.state?.channelTask
  if (!saved || saved.path !== route.fullPath || saved.conversation !== props.conversation || saved.owner !== props.owner) return false
  window.history.replaceState({ ...window.history.state, channelTask: undefined }, '')
  if (saved.identity !== b.identity || saved.actor !== b.actor || typeof saved.id !== 'string') return false
  if (saved.explicit || !targetJob.value) choice.value = saved.id
  restoreRecord = saved.record === true
  restoreLink.value = saved.id
  return true
}
const execution = computed(() =>
  board.value?.channels.find((c) => c.id === props.owner)?.members.find((m) => m.id === task.value?.executor),
)
const scopeLabel = computed(() => task.value?.projects.map((id) => board.value?.projects.find((p) => p.id === id)?.name ?? id).join('、'))
const family = computed(() => {
  const t = task.value
  if (!t) return []
  const root = t.parent || t.id
  return (
    board.value?.tasks.filter(
      (w) => (w.id === root || w.parent === root) && w.scope?.spec === t.scope?.spec && w.scope?.version === t.scope?.version,
    ) ?? []
  )
})
const attempts = computed(
  () =>
    task.value?.attempts.filter(
      (a) => a.conversation === props.conversation && !a.cleared && props.rounds.some((j) => j.id === a.job && j.bot.assistantId === a.bot),
    ) ?? [],
)
const panel = ref('')
const job = ref('')
const selected = computed(() => {
  const key = job.value || (!choice.value && targetJob.value)
  if (receipt.value) return undefined
  return key ? attempts.value.find(a => a.job === key) : attempts.value.at(-1)
})
const round = computed(() => props.rounds.find(r => r.id === selected.value?.job && r.bot.assistantId === selected.value?.bot))
const records = computed(() => {
  const rows = family.value.flatMap(w => w.proofs.map(p => ({ p, w })))
  const scope = task.value?.scope
  const linked = new Set(task.value?.links.filter(l => l.active).map(l => l.finding))
  for (const { p } of rows) linked.delete(p.id)
  // Follow only explicit, visible references. Never import another task's entire history.
  if (scope && linked.size) {
    const external = new Map<string, (typeof rows)[number] | null>()
    for (const w of board.value?.tasks ?? []) {
      if (w.scope?.spec !== scope.spec || w.scope.version !== scope.version || w.hidden) continue
      for (const p of w.proofs) {
        if (p.version !== scope.version || !linked.has(p.id)) continue
        external.set(p.id, external.has(p.id) ? null : { p, w })
      }
    }
    for (const row of external.values()) if (row) rows.push(row)
  }
  return rows.sort((a, b) => Date.parse(b.p.at) - Date.parse(a.p.at))
})
const combination = ref('')
const combinations = computed(() => boardCombinations(records.value.map(({ p }) => p)))
const current = computed(() => combination.value.trim() || combinations.value[0])
const preview = ref('')
const detail = computed(() => records.value.find(({ p }) => p.id === preview.value))
function origin(w: Work, id?: string) {
  const found = w.attempts.filter((a) => a.job === id && !!a.conversation && !a.cleared)
  return found.length === 1 ? found[0] : undefined
}
const clause = ref('')
const clauseText = ref('')
let sourceRead = 0
async function readClause(id: string) {
  const scope = task.value?.scope
  if (!scope || !scope.clauses.includes(id)) return
  const seq = ++sourceRead
  clause.value = id
  clauseText.value = '正在读取原版条款…'
  try {
    const ctrl = new AbortController()
    let reader = await readSpec(scope.spec, !!team.value, ctrl.signal)
    if (reader.version !== scope.version && team.value)
      reader = await apiRequest<Reader>(
        '/api/acceptance-board/archive?' + new URLSearchParams({ team: team.value, spec: scope.spec, version: scope.version }),
        { signal: ctrl.signal },
      )
    if (seq !== sourceRead) return
    const rows = reader.acs.filter((c) => c.id === id)
    clauseText.value = rows.length === 1 && reader.version === scope.version ? rows[0].summary : '原版条款无法核实'
  } catch {
    if (seq === sourceRead) clauseText.value = '原版条款不可读'
  }
}
function clearClause() {
  sourceRead++
  clause.value = clauseText.value = ''
}
const themes = computed(() => {
  const groups = new Map<string, typeof records.value>()
  for (const row of records.value) {
    const p = row.p
    const key = JSON.stringify([row.w.id, p.target || '', p.scenario || p.id, [...p.clauses].sort()])
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  const matches = (rows: typeof records.value) => rows.some(({ p }) => p.combination === current.value)
  return [...groups.values()].sort((a, b) => Number(matches(b)) - Number(matches(a)))
})
const backTo = computed(
  () =>
    (({ canvas: '画布', skill: '技能', browser: '浏览器', diagram: '图表', settings: '设置' }) as Record<string, string>)[props.pane] ||
    '会话',
)
const message = ref('')
const reasons = ref<Record<string, string>>({})
const trip = defineModel<BoardTrip>('trip')
const from = computed(() =>
  trip.value && !trip.value.returning && trip.value.target === task.value?.id && trip.value.round === job.value ? trip.value : undefined,
)
const leave = () => !Object.values(reasons.value).some((v) => v.trim()) || window.confirm('离开会丢失尚未提交的更正原因。继续离开？')
onBeforeRouteLeave(leave)
onBeforeRouteUpdate(
  (to, prior) => ['conversation', 'team', 'board', 'inspect', 'round'].every((key) => to.query[key] === prior.query[key]) || leave(),
)
function close(force = false) {
  if (!force && !leave()) return
  clearClause()
  reasons.value = {}
  panel.value = preview.value = job.value = ''
}
function show(mode: string) {
  if (props.unsaved) {
    message.value = '请先保存或取消当前设置。'
    return
  }
  if (!leave()) return
  clearClause()
  reasons.value = {}
  preview.value = message.value = ''
  panel.value = mode
}
let initial = true
// A verified round can resolve after the board. Open a deep-linked record
// once its exact task is available, even when the board itself did not change.
watch([board, () => task.value?.id], ([b], [before]) => {
  if (!b || (before && before.identity !== b.identity)) {
    close(true)
    // A route change clears the old snapshot before the new one arrives. Retain
    // only the expected return address until the next access check.
    const saved = trip.value
    const navigating = initial && !b && saved && (saved.returning
      ? reference.value === saved.id && route.query.inspect === 'research'
      : reference.value === saved.target && route.query.round === saved.round && route.query.inspect === 'record')
    if (!navigating || readError.value) trip.value = undefined
    choice.value = ''
    if (!b) return
  }
  if (initial && restoreTask(b)) initial = false
  const oldMembers = before?.members
  const previous = before?.tasks.find(w => w.id === task.value?.id)
  if (
    previous &&
    (previous.scope?.version !== task.value?.scope?.version ||
      previous.proofs.some((p) => !task.value?.proofs.some((n) => n.id === p.id)) ||
      previous.links.some((l) => !task.value?.links.some((n) => n.product === l.product && n.finding === l.finding)) ||
      JSON.stringify(oldMembers) !== JSON.stringify(b.members))
  ) {
    close(true)
    trip.value = undefined
  }
  if (!task.value) {
    close(true)
    trip.value = undefined
    return
  }
  if (initial) {
    initial = false
    job.value = typeof route.query.round === 'string' ? route.query.round : ''
    if (route.query.inspect === 'record' || route.query.inspect === 'research') show(route.query.inspect)
  }
  const saved = trip.value
  if (!saved) return
  const source = b.tasks.find((t) => t.id === saved.id)
  if (
    saved.identity !== b.identity ||
    !source?.attempts.some((a) => a.conversation === saved.conversation && !a.cleared) ||
    !records.value.some((r) => r.p.id === saved.proof && r.p.job === saved.round && r.w.id === saved.target)
  ) {
    trip.value = undefined
  } else if (saved.returning && task.value.id === saved.id && props.conversation === saved.conversation) {
    combination.value = saved.combination
    preview.value = saved.proof
    trip.value = undefined
  } else if (!from.value) trip.value = undefined
})
watch(() => task.value?.completion && task.value.scope?.clauses[0], clause => {
  if (clause) repairAC.value = clause
}, { immediate: true })
watch(
  [() => props.conversation, team, reference, () => route.query.inspect, () => route.query.round],
  () => {
    restoreRecord = false
    restoreLink.value = choice.value = combination.value = message.value = ''
    close(true)
    initial = true
    repairAC.value = ''
    if (board.value) clear()
    void refresh()
  },
  { immediate: true },
)
watch(
  () => props.rounds.at(-1)?.status,
  () => void refresh(),
)
function openDetail(request: string) {
  const t = task.value
  if (props.unsaved) { message.value = '请先保存或取消当前设置。'; return }
  if (!t || !leave()) return
  emit('save', () => {
    if (task.value?.id !== t.id) return
    const query = { ...route.query, team: team.value || undefined, conversation: props.conversation,
      board: t.id, round: selected.value?.job, inspect: 'record' }
    const dest = router.resolve({ path: '/bots', query })
    void router.push({ path: '/tasks', query: { team: team.value || undefined, work: t.id, request },
      state: { recordReturn: dest.fullPath, boardTransfer: carryReplies(t) } })
  })
}
let returnFocus: unknown = window.history.state?.recordFocus
function focusDetail(event: Event) {
  if (typeof returnFocus !== 'string') {
    const title = document.querySelector<HTMLElement>('.work-inspect .record-title')
    if (panel.value === 'record' && title) {
      event.preventDefault()
      title.focus({ preventScroll: true })
    }
    return
  }
  const element = document.querySelector<HTMLElement>('.work-inspect [data-detail="' + CSS.escape(returnFocus) + '"]')
  returnFocus = undefined
  if (!element) return
  event.preventDefault()
  element.focus({ preventScroll: true })
  element.scrollIntoView({ block: 'nearest' })
}
let restoreQuestion: { job: string; input: string } | undefined
function focusOriginal(event: Event) {
  const target = restoreQuestion
  restoreQuestion = undefined
  if (!target) return
  event.preventDefault()
  const node = document.getElementById('bot-round-' + target.job)
    ?.querySelector<HTMLElement>('[data-bot-question="' + CSS.escape(target.input) + '"]')
  if (node) {
    node.scrollIntoView({ block: 'center' })
    node.focus({ preventScroll: true })
  } else {
    void router.replace({ query: { ...route.query, conversation: props.conversation, inspect: undefined,
      round: target.job, question: target.input } })
  }
}
function locateInput(input: string) {
  const current = round.value
  if (!current || !leave()) return
  restoreQuestion = { job: current.id, input }
  close(true)
}
function choose(id: string) {
  if (!leave()) return
  close(true)
  initial = false
  choice.value = id
  trip.value = undefined
  combination.value = message.value = ''
}
function fill() {
  const t = task.value
  if (!t || props.busy || props.draft.trim() || t.blocked || t.stage !== '待开始' || !t.executor || t.executor === 'human') return
  emit('draft', [t.executor], boardPrompt(team.value, t))
}
async function locate(w: Work, a?: Attempt) {
  if (!a?.conversation || a.cleared || !task.value || !leave()) return
  if (props.unsaved) {
    message.value = '请先保存或取消当前设置。'
    return
  }
  if (props.pane === 'skill' && a.conversation !== props.conversation && !window.confirm('切换话题会重置当前技能参数，继续定位？')) return
  if (!board.value || detail.value?.w.id !== w.id || detail.value.p.job !== a.job) return
  const prior = {
    identity: board.value.identity,
    id: task.value.id,
    conversation: props.conversation,
    proof: preview.value,
    combination: current.value,
    target: w.id,
    round: a.job,
  }
  emit('save', () => {
    reasons.value = {}
    trip.value = prior
    void router.push({
      path: '/bots',
      query: { conversation: a.conversation, round: a.job, board: w.id, team: team.value || undefined, inspect: 'record' },
    })
  })
}
function goBack() {
  const saved = from.value
  if (!saved || !leave()) return
  reasons.value = {}
  emit('save', async () => {
    trip.value = { ...saved, returning: true }
    await router.push({
      path: '/bots',
      query: { conversation: saved.conversation, board: saved.id, team: team.value || undefined, inspect: 'research' },
    })
  })
}
async function correct(finding: string, job: string, product: string, active: boolean) {
  const reason = reasons.value[product + finding]?.trim()
  const t = task.value,
    b = board.value
  if (!t || !b || !reason || writing.value || uncertain.value) return
  const id = await run({ kind: 'correct', finding, job, product, active, reason }, t)
  if (id) delete reasons.value[product + finding]
}
</script>
<template>
  <div v-if="task" class="work-summary">
    <div class="summary-bar">
      <div class="summary-info">
        <div ref="taskLink" class="summary-task">
          <RouterLink :to="destination"
            @click.capture="rememberTask" title="打开任务" :aria-label="'打开任务 #' + task.number + ' ' + task.title">
            <FolderTree />
            <span v-if="tasks.length === 1" class="truncate">#{{ task.number }} {{ task.title }}</span>
          </RouterLink>
          <SingleSelect
            v-if="tasks.length > 1"
            aria-label="切换任务"
            content-class="[&_.single-select-option]:line-clamp-2"
            :model-value="task.id"
            :options="tasks.map((w) => ({ value: w.id, label: '#' + w.number + ' ' + w.title }))"
            @update:model-value="choose"
          />
        </div>
        <Popover :key="task.id">
          <PopoverTrigger as-child>
            <button type="button" class="summary-status" :aria-label="task.stage + '，查看任务摘要'" title="查看任务摘要">
              <span>{{ task.stage }}</span>
              <span v-if="task.next" class="summary-next truncate">· {{ task.next }}</span>
              <ChevronDown />
            </button>
          </PopoverTrigger>
          <PopoverContent aria-label="任务摘要" class="w-[32rem] p-0" align="start" :collision-padding="12">
            <div class="summary-detail" tabindex="0">
              <p class="font-medium">#{{ task.number }} {{ task.title }}</p>
              <p class="mt-2">{{ task.stage }}<template v-if="task.next"> · {{ task.next }}</template></p>
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <Teleport :disabled="!mobileTools" :to="mobileTools || 'body'">
        <div class="actions" :class="{ 'work-tools': mobileTools }">
          <button @click="show('record')"><ClipboardList /> 工作记录</button>
          <button @click="show('research')"><BookOpen /> 调研与成果</button>
        </div>
      </Teleport>
    </div>
    <template v-if="dispatch && task.id === reference && !task.remoteOrigin && task.stage === '待开始'">
      <span
        >{{ execution?.name || '待核对助手' }} · {{ scopeLabel }} · {{ task.scope?.version.slice(0, 12) || '工程维护' }} ·
        {{ execution?.skills.join('、') || '未指定技能' }} · {{ task.completion ? '仅限隔离研发，需核对授权' : '默认只读，交付后停止' }}</span
      >
      <Button v-if="!task.completion && !task.dispatchRequest" variant="outline" :disabled="!!draft.trim() || busy || !!task.blocked || !execution?.available" @click="fill">{{
        draft.trim() ? '请先处理原草稿' : '准备只读交办，发送前核对'
      }}</Button>
      <details :open="!!task.completion" v-if="!task.dispatchRequest && task.canDispatch && task.responsibility === '实现' && task.scope?.clauses.length">
        <summary>委托持续研发</summary>
        <p v-if="task.completion">完成条件 · {{ task.completion==='candidate' ? '候选核验通过' : '核验通过并取得写回回执' }}</p>
        <p v-else>选择验收条件后，可选择隔离研发或单轮逐次审批。</p>
        <SingleSelect v-model="repairAC" aria-label="本次研发范围" placeholder="选择验收条件"
          :options="task.scope.clauses.map(id => ({value:id,label:id + ' · 已用 ' + repairCount(task!,id) + '/3 轮'}))" />
        <small v-if="repairCount(task,repairAC) >= 3">返修次数已用尽，请转人工核实。</small>
        <BoardCandidate v-else :task="task" :team="team" :clause="repairAC"
          :channel="board?.channels.find(c => c.id === owner)" :disabled="!!draft.trim() || busy || !!task.blocked || !execution?.available"
          @draft="(ids, text) => emit('draft', ids, text)" />
        <Button v-if="!task.completion && repairAC && repairCount(task,repairAC) < 3" variant="outline"
          :disabled="!!draft.trim() || busy || !!task.blocked || !execution?.available || !repairPrompt(team,task,repairAC)"
          @click="emit('draft',[task.executor],repairPrompt(team,task,repairAC))">单轮研发 · 逐次审批</Button>
      </details>
    </template>
    <small v-if="message">{{ message }}</small>
    <Sheet
      :open="!!panel"
      @update:open="
        (v) => {
          if (!v) close()
        }
      "
    >
      <SheetContent class="work-inspect" @open-auto-focus="focusDetail" @close-auto-focus="focusOriginal" :show-close-button="false" :layer-z-index="mobileTools ? 51 : undefined" @escape-key-down.prevent="clause ? clearClause() : preview ? (preview = '') : close()">
        <SheetHeader class="record-header">
          <div class="record-bar">
            <SheetTitle class="record-title" tabindex="-1">
              <ClipboardList v-if="panel === 'record'" :size="18" /><BookOpen v-else :size="18" />
              {{ panel === 'record' ? '工作记录' : '调研与成果' }} <span>#{{ task.number }}</span>
            </SheetTitle>
            <Button variant="ghost" class="record-back" @click="close()"><ArrowLeft />返回{{ backTo }}</Button>
            <Button variant="ghost" size="icon-lg" class="record-close" aria-label="关闭" @click="close()"><X /></Button>
          </div>
          <SheetDescription class="sr-only">
            {{ panel === 'record' ? '查看执行轮次、交付要求与操作回执' : '查看工程组合与成果来源' }}
          </SheetDescription>
          <div class="record-links">
            <span>{{ task.scope ? '版本 ' + task.scope.version.slice(0, 12) : '工程维护' }}</span>
            <Button v-if="from" variant="outline" @click="goBack">返回来源话题</Button>
            <Button variant="ghost" @click="show(panel === 'record' ? 'research' : 'record')">
              {{ panel === 'record' ? '调研与成果' : '工作记录' }}<ArrowUpRight />
            </Button>
          </div>
        </SheetHeader>
        <p v-if="panel !== 'record' || !selected">{{ task.title }}</p>
        <p v-if="message" role="alert">{{ message }}</p>
        <div v-if="error" role="alert">{{ error }} <Button v-if="uncertain" @click="retry">核对原请求</Button></div>
        <BoardPending
          v-if="board && panel === 'record' && !clause && !detail"
          :key="JSON.stringify([board.identity, task.id])" :board="board" :task="task" :round="round" :archived="archived"
          :busy="writing || !!uncertain" :replies="replies" @draft="(key, value) => replies[key] = value"
          @answer="action => run(action, task)" @detail="openDetail" @locate="locateInput"
        />
        <div v-if="task.scope" class="actions" :class="{ 'record-clauses': panel === 'record' }">
          <span v-if="panel === 'record'">验收条件</span>
          <button v-for="id in task.scope.clauses" :key="id" @click="readClause(id)">{{ id }}</button>
        </div>
        <template v-if="clause">
          <button @click="clearClause">← 返回查证</button>
          <p role="status">{{ clauseText }}</p>
        </template>
        <template v-else-if="detail">
          <button @click="preview = ''">← 返回主题</button>
          <h3>
            #{{ detail.w.number }} ·
            {{ origin(detail.w, detail.p.job)?.actor || detail.w.attempts.find((a) => a.job === detail?.p.job)?.actor || detail.p.actor }} ·
            {{ detail.p.scenario }}
          </h3>
          <p>{{ detail.p.combination }} · {{ detail.p.kind }} · {{ detail.p.at }}</p>
          <p>{{ detail.p.action }}</p>
          <b>{{ detail.p.observation }}</b><small>{{ detail.p.limits || '仅限本场景' }}</small>
          <Button v-if="detail.p.job && origin(detail.w, detail.p.job)" @click="locate(detail.w, origin(detail.w, detail.p.job))"
            >定位原轮次 · {{ detail.p.job.slice(0, 10) }}</Button
          >
          <span v-else>原轮次不可定位，保留可见成果。</span>
        </template>
        <template v-else-if="panel === 'record'">
          <section v-if="receipt?.verification && targetRound" class="inspection">
            <h3>{{ receipt.verification.structured ? '本机规则核对' : receipt.verification.stage }} · {{ receipt.verification.clause }}</h3>
            <p>{{ localTime(receipt.attempt.at) }} · {{ jobStatusLabels[targetRound.status] || targetRound.status }}</p>
            <p v-if="receiptNote">{{ receiptNote }}</p>
            <RouterLink :to="destination" data-detail="inspection-origin" @click.capture="rememberTask">查看原任务与验收依据<ArrowUpRight /></RouterLink>
          </section>
          <p v-else-if="!selected">指定轮次不可见、已清空或尚未执行。</p>
          <BoardAttempt
            v-else
            :key="[board?.identity, task.id].join('/')"
            :attempt="selected"
            :files="round?.bot.fileOutcome"
            :excerpt="round?.replyExcerpt"
            :attempts="attempts"
            :task="task"
            @select="job = $event"
          />
        </template>
        <template v-else>
          <label>工程组合<Input v-model="combination" :placeholder="combinations[0] || '输入组合查看已有观察'" /></label>
          <div class="actions">
            <button v-for="c in combinations" :key="c" @click="combination = c">{{ c }}</button>
          </div>
          <p v-if="!records.some((r) => r.p.combination === current)">本组合待验证 · 暂无可查依据</p>
          <p v-if="!records.length">待补依据 · 仅展示当前有权查阅的记录</p>
          <article v-for="items in themes" :key="items[0].p.id">
            <h3>#{{ items[0].w.number }} · {{ items[0].p.scenario }}{{ items[0].p.target ? ' · ' + items[0].p.target : '' }}</h3>
            <button v-for="{ p } in items.filter((r) => r.p.combination === current)" :key="p.id" @click="preview = p.id">
              {{ items[0].w.attempts.find((a) => a.job === p.job)?.actor || p.actor }} · {{ p.kind }} · {{ p.observation }}
              <small>{{ p.limits }}</small>
            </button>
            <details>
              <summary>比较历史观察</summary>
              <button v-for="{ p } in items" :key="p.id" @click="preview = p.id">
                {{ p.combination }} · {{ p.action }} · {{ p.observation }}
              </button>
            </details>
          </article>
          <div v-for="l in task.links" :key="l.product + l.finding">
            <b>{{ l.active ? '已采用' : '已解除' }} · {{ l.finding.slice(0, 12) }} → {{ l.product.slice(0, 12) }}</b>
            <p v-for="c in l.changes" :key="c.at">{{ c.by }} · {{ c.at }} · {{ c.reason }}</p>
            <template v-if="!archived && task.owner === board?.actor">
              <Input v-model="reasons[l.product + l.finding]" aria-label="更正理由" placeholder="更正理由" />
              <Button
                :disabled="!reasons[l.product + l.finding]?.trim() || writing"
                @click="correct(l.finding, l.job, l.product, !l.active)"
                >{{ l.active ? '解除关联' : '恢复关联' }}</Button
              >
            </template>
          </div>
        </template>
      </SheetContent>
    </Sheet>
  </div>
  <small v-else-if="readError && (reference || choice || targetJob)" role="alert">{{ readError }} <Button variant="outline" @click="refresh">重试</Button></small>
  <small v-else-if="linking" role="status">正在核对原任务…</small>
  <small v-else-if="linkFailed" role="alert">原任务暂不可查。<Button size="sm" variant="outline" @click="retrySource">重试</Button></small>
  <div v-else-if="board && (reference || choice || (targetJob && tasks.length))" class="summary-bar">
    <small role="status">未找到可查的原任务或轮次</small>
    <SingleSelect v-if="tasks.length" aria-label="切换任务" placeholder="选择其他任务" model-value=""
      :options="tasks.map(w => ({ value: w.id, label: '#' + w.number + ' ' + w.title }))" @update:model-value="choose" />
  </div>
</template>
<style scoped>
.inspection { display: grid; gap: 8px; overflow-wrap: anywhere; }
.inspection a { display: inline-flex; align-items: center; gap: 5px; color: var(--brand-color-primary); min-height: 32px; }
.inspection svg { width: 15px; height: 15px; }
.work-summary,
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 12px;
}
.work-summary {
  container: work-summary / inline-size;
  flex: none;
  max-height: 35dvh;
  overflow: auto;
  padding: 4px 14px;
  border-bottom: 1px solid var(--yss-colors-border);
  overflow-wrap: anywhere;
}
.work-summary > * { min-width: 0; max-width: 100%; }
.summary-bar, .summary-info, .summary-task, .summary-task a, .summary-status {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 5px;
}
.summary-bar { width: 100%; gap: 14px; }
.summary-info { flex: 1; gap: 12px; }
.summary-task { flex: none; max-width: 55%; }
.summary-task a { flex: none; max-width: 100%; min-width: 28px; justify-content: center; }
.summary-task a, .summary-status, .summary-bar .actions button { min-height: 28px; }
.summary-task svg, .summary-status svg, .summary-status > :first-child, .summary-bar .actions { flex: none; }
.summary-status[data-state="open"] svg { transform: rotate(180deg); }
.summary-next { color: var(--brand-color-text-secondary); }
.summary-detail {
  padding: 14px;
  max-height: min(40dvh, var(--reka-popover-content-available-height, 40dvh));
  overflow: auto;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  font-size: 13px;
  line-height: 1.6;
}
@container work-summary (width < 480px) {
  .summary-bar { flex-direction: column; align-items: stretch; gap: 0; }
  .summary-task { flex: 1; max-width: none; }
  .summary-task :deep(.single-select-trigger) { min-height: 34px; }
  .summary-status { flex: none; }
  .summary-next { display: none; }
  .summary-bar .actions { gap: 16px; }
  .summary-task a, .summary-status, .summary-bar .actions button { min-height: 34px; }
}
.work-tools button {
  min-height: 32px;
}
.work-tools svg,
.work-summary svg {
  width: 14px;
  height: 14px;
  display: inline;
}
.work-summary a,
.work-tools button,
.work-summary button,
.work-inspect button:not([data-slot]) {
  color: var(--yss-color-primary-control-active);
  text-align: left;
}
:global(.work-inspect[data-slot='sheet-content']) {
  width: min(100vw, 510px);
  max-width: 100vw;
  --record-inset: 20px;
  padding: 0 var(--record-inset) 20px;
  gap: 14px;
  font-size: 13px;
  overflow: auto;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
}
.record-clauses { gap: 5px 7px; color: var(--brand-color-text-secondary); }
.record-clauses button {
  min-height: 26px;
  padding: 2px 8px;
  background: var(--yss-colors-primary-bg);
  border-radius: 5px;
  font-size: 12px;
}
.record-clauses button:hover { text-decoration: underline; }
.record-header {
  position: sticky;
  top: 0;
  z-index: 1;
  margin-inline: calc(-1 * var(--record-inset));
  padding: 0 var(--record-inset) 6px;
  gap: 0;
  background: var(--brand-color-bg-container);
  border-bottom: 1px solid var(--yss-colors-border);
}
.record-bar, .record-title, .record-links {
  display: flex;
  align-items: center;
  gap: 6px;
}
.record-bar { min-height: 46px; margin-right: -6px; gap: 2px; }
.record-title { outline: none; margin-right: auto; font-size: 16px; font-weight: 650; }
.record-title svg { color: var(--yss-color-primary-control-active); }
.record-title span, .record-links { color: var(--brand-color-text-secondary); font-size: 12px; font-weight: 450; }
.record-title span { font-size: 14px; font-variant-numeric: tabular-nums; }
.record-links { flex-wrap: wrap; }
.record-links > span { margin-right: auto; }
.record-links [data-slot='button']:last-child { color: var(--yss-color-primary-control-active); }
.record-back, .record-links [data-slot='button'] { gap: 4px; }
.record-bar :deep(svg), .record-links :deep(svg) { flex: none; }
@media (width < 720px) {
  :global(.work-inspect[data-slot='sheet-content']) { --record-inset: 15px; }
  .record-bar { min-height: 54px; }
  .record-clauses button { min-height: 34px; }
  .record-close { min-width: 44px; min-height: 44px; }
  .record-links { margin-top: -5px; }
}
.work-inspect > * {
  flex: none;
}
.work-inspect article {
  border-top: 1px solid var(--yss-colors-border);
  padding: 10px 0;
}
.work-inspect article button,
.work-inspect summary {
  display: block;
  padding: 8px 0;
  cursor: pointer;
}
.work-inspect h3 {
  font-weight: 600;
}
</style>
