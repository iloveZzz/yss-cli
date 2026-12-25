<script setup lang="ts">
import { computed, nextTick, reactive, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { RefreshCw, Plus, SlidersHorizontal, Users, ArrowLeft } from '@lucide/vue'
import SingleSelect from '@/components/SingleSelect.vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { boardCombinations, type BoardAction, type Work, type Attempt, type ChannelSettings } from '@/services/acceptance-board'
import { useProjectScope } from '@/hooks/useProjectScope'
import { useBoard } from '@/features/acceptance-board'
import { choices, names, progress, removed } from '../schemas/board'
import ClauseActions from './ClauseActions.vue'
import BoardRows from './BoardRows.vue'
import type { IntakeSession } from '../hooks/useIntake'
import BoardIntake from './BoardIntake.vue'
import BoardWork from './BoardWork.vue'
import PlanDestination from './PlanDestination.vue'
import { readSpec, type Reader } from '@/services/spec-reader'
import { ApiError, apiRequest } from '@/services/workbench'
import './board.css'
import './guidance.css'

const props = defineProps<{
  view: string
  active: boolean
  reading?: { doc: Reader; clause: string; requirement: boolean; team: string }
}>()
const route = useRoute()
const router = useRouter()
const team = computed(() => props.reading?.team ?? (typeof route.query.team === 'string' ? route.query.team : ''))
const { projectId } = useProjectScope()
const { data, reader, spec, version, busy, writing, error, readError, epoch, draftEpoch, refresh, run, uncertain, retry, configure, replies, carryReplies } = useBoard(
  () => team.value,
  () => props.active,
  !!props.reading,
)
const selected = ref<string[]>([])
const readingIds = computed(() => {
  const entry = props.reading
  if (!entry) return []
  return entry.doc.acs.filter(c => !removed(c) && c.frRefs?.length &&
    (entry.requirement ? c.frRefs.includes(entry.clause) : c.id === entry.clause)).map(c => c.id)
})
const readable = computed(() => props.reading?.doc.version && !readError.value &&
  data.value?.specs.some(s => s.id === props.reading?.doc.specId))
function startReading(next: string) {
  if (!props.reading || !readable.value || !readingIds.value.length || !canWrite.value || mode.value) return
  selected.value = [...readingIds.value]
  compose(next)
}
watch(() => props.reading?.clause, () => {
  if (mode.value) close()
})
const single = ref<string>()
// An ambiguous response can be resolved after the original sheet was closed.
let batchCreation: string | undefined
function startSingle(next: string, id: string) {
  if (mode.value || props.view !== 'scope' || !canWrite.value || !reader.value?.acs.some(c => c.id === id && !removed(c))) return
  single.value = id
  compose(next)
}
const channel = ref('')
const project = ref('')
const settings = reactive<ChannelSettings>({ channel: '', projects: [], team: '', defaultBot: '', sync: false })
const drafts = reactive(new Map<string, IntakeSession>())
const intake = ref<InstanceType<typeof BoardIntake>>()
const preparing = computed(() => mode.value === '准备 Bot 草稿' && intake.value?.brief !== false)
function forgetRegistration(key: string) {
  for (const [id, session] of drafts) {
    for (const [purpose, copy] of session.transfers)
      if (copy.draft.key === key) session.transfers.delete(purpose)
    if ([...session.drafts.values()].some(d => d.key === key)) drafts.delete(id)
  }
}
async function checkRequest() {
  const cmd = uncertain.value
  const id = await retry()
  if (id && cmd?.action.kind === 'create') finishCreate(id, cmd.action, cmd.key)
  else if (id && cmd?.action.kind === 'move' && mode.value === '调整上级') back()
}
const mode = ref('')
const nonce = ref(0)
const taskId = ref('')
const target = ref('')
const clauseId = ref('')
const reason = ref('')
const focus = ref<HTMLElement>()
const work = ref<InstanceType<typeof BoardWork>>()
const canWrite = computed(() => data.value?.members.some(m => m.id === data.value?.actor && m.roles.includes('manage')))
type Editor = {brief:boolean;review:boolean;expanded:boolean}
const resume = ref<Editor>()
const pane = () => document.querySelector<HTMLElement>('.acb-sheet .acb-scroll')
const controlName = (el: Element) =>
  el.getAttribute('data-child') || el.getAttribute('aria-label') || el.textContent?.trim()
const summary = (el: HTMLDetailsElement) => el.querySelector('summary')?.textContent?.trim() ?? ''
function remember() {
  const body = pane()
  const w = work.value
  const editor = intake.value
  return {
    task: taskId.value, clause: clauseId.value, mode: mode.value, target: target.value,
    top: body?.scrollTop || 0, focus: document.activeElement && controlName(document.activeElement),
    details: new Map(Array.from(body?.querySelectorAll('details') ?? [], d => [summary(d), d.open])),
    inputs: w?.rememberInputs(),
    editor: editor && { brief: editor.brief, review:editor.review, expanded:editor.expanded },
  }
}
const stack = ref<ReturnType<typeof remember>[]>([])
const backLabel = computed(() => {
  if (intake.value?.review) return '返回填写'
  if (intake.value?.transferred) return '返回 Bot 草稿'
  const prior = stack.value.at(-1)
  if (!prior) return ''
  if (prior.mode === 'task') {
    const t = data.value?.tasks.find(item => item.id === prior.task)
    return t ? (t.personal ? '返回计划 #' : '返回任务 #') + t.number : '返回上一页'
  }
  if (prior.mode === 'clause') return '返回 ' + prior.clause
  if (prior.mode === '建个人计划') return '返回计划编辑'
  return prior.editor?.brief ? '返回 Bot 草稿' : '返回交办任务'
})
const task = computed(() => data.value?.tasks.find((t) => t.id === taskId.value))
// Opening another task's original version must not change the outer list's source or selection.
const original = shallowRef<Reader>()
const sourceError = ref('')
const requested = computed(() => ['clause','建个人计划','准备 Bot 草稿','交办任务'].includes(mode.value) ? task.value?.scope : undefined)
const detailReader = computed(() => {
  const scope = requested.value
  if (!scope) return props.reading?.doc ?? reader.value
  return [reader.value,original.value].find(r => r?.specId === scope.spec && r?.version === scope.version)
})
watch([requested,reader,data], async ([scope],_,onCleanup) => {
  if (!scope || scope.spec !== original.value?.specId || scope.version !== original.value.version)
    original.value = undefined
  sourceError.value = ''
  if (!scope || (reader.value?.specId === scope.spec && reader.value.version === scope.version)) return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const {signal} = controller
  try {
    const current = await readSpec(scope.spec,!!team.value,signal)
    const result = current.version === scope.version ? current : await apiRequest<Reader>(
      '/api/acceptance-board/archive?' + new URLSearchParams({ team:team.value, spec:scope.spec,version:scope.version }), { signal })
    if (!signal.aborted) {
      original.value = result
      if (!detailReader.value) sourceError.value = '原版范围已变化，请返回核对'
    }
  } catch (e) {
    if (!signal.aborted) {
      if (e instanceof ApiError && [401, 403, 404].includes(e.status)) {
        drafts.clear()
        close()
        error.value = '原版范围已失效或不再可见，请重新核对'
        return
      }
      original.value = undefined
      sourceError.value = '原版范围不可读取，请返回核对权限'
    }
  }
})
const ac = computed(() =>
  data.value && detailReader.value ? progress(data.value.tasks, detailReader.value).find((r) => r.c.id === clauseId.value) : undefined,
)
const evidence = computed(() => {
  const facts =
    ac.value?.work.flatMap((w) => w.proofs.filter((p) => p.version === detailReader.value?.version && p.clauses.includes(clauseId.value))) ??
    []
  return [...new Map(facts.map((p) => [p.id, p])).values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
})
function observationAuthor(actor: string, job?: string) {
  if (!job) return actor
  const matches = ac.value?.work.flatMap((w) => w.attempts.filter((a) => a.job === job && a.bot === actor))
  return matches?.length === 1 ? matches[0].actor : actor
}
const combination = ref('')
const combinations = computed(() => boardCombinations(evidence.value))
const currentCombination = computed(() => combination.value.trim() || combinations.value[0])
const observed = computed(() => evidence.value.filter((p) => p.combination === currentCombination.value))
const opinions = computed(
  () =>
    ac.value?.work.flatMap((w) =>
      w.decisions.filter(
        (d) =>
          d.review?.version === detailReader.value?.version &&
          d.review?.combination === currentCombination.value &&
          d.review.clauses.includes(clauseId.value) &&
          d.answer,
      ),
    ) ?? [],
)
const dateLabel = (stamp?: string) =>
  stamp && !Number.isNaN(Date.parse(stamp)) ? new Date(stamp).toLocaleString('zh-CN', { hour12: false }) : stamp
watch([clauseId, () => reader.value?.version], () => {
  combination.value = ''
})
const currentChannel = computed(() => data.value?.channels.find((c) => c.id === channel.value))
const teams = computed(() => [
  { value: '', label: '本机工作' },
  ...(data.value?.teams.map((t) => ({ value: t.id, label: t.title })) ?? []),
])
const allProjects = computed(() => [{ value: '', label: '全部工程' }, ...names(data.value?.projects ?? [])])
const list = computed(() => data.value?.channels.map((c) => ({ value: c.id, label: c.name })) ?? [])
const sheetTitle = computed(() =>
  mode.value === '建个人计划' && task.value ? '添加子任务' :
  mode.value === 'task' ? (task.value?.personal ? '个人计划 #' : '任务 #') + (task.value?.number ?? '不可用') : mode.value === 'clause' ? clauseId.value :
    mode.value === '准备 Bot 草稿' && !preparing.value ? '交办任务' : mode.value,
)
watch(
  data,
  (b) => {
    if (!b) return
    if (!currentChannel.value) channel.value = b.channels.find((c) => c.sync && c.team === team.value)?.id ?? b.channels[0]?.id ?? ''
  },
  { immediate: true },
)
watch(
  [() => data.value?.identity, () => route.query.work, () => route.query.request, () => props.active],
  () => {
    if (props.reading) return
    const work = route.query.work
    if (!work && mode.value==='task' && taskId.value && !stack.value.length && !task.value) close()
    if (typeof work === 'string' && props.active && data.value) open(work, typeof route.query.request === 'string' ? route.query.request : '')
  },
  { immediate: true },
)
// Hide the selection while disconnected. Never restore across accounts, permissions or revisions.
let suspended: { spec: string; version: string; ids: string[] } | undefined
watch([reader, draftEpoch], ([current, access], [previous, priorAccess]) => {
  if (access !== priorAccess) suspended = undefined
  if (previous?.specId === current?.specId && previous?.version === current?.version) return
  if (previous && (intake.value || stack.value.some(s => s.editor))) close()
  if (!current && !data.value && previous?.version && access === priorAccess && selected.value.length)
    suspended = { spec: previous.specId, version: previous.version, ids: selected.value }
  selected.value = current && suspended && current.specId === suspended.spec && current.version === suspended.version
    ? suspended.ids.filter(id => current.acs.some(c => c.id === id))
    : []
  if (current) suspended = undefined
})
watch(draftEpoch, () => {
  selected.value = []
  drafts.clear()
  if (mode.value && mode.value !== '频道设置') close()
})
watch([epoch, team], ([, current], [, prior]) => {
  close(current !== prior)
  channel.value = ''
  project.value = ''
  selected.value = []
})
watch(
  () => props.active,
  (v) => {
    if (!v) close()
  },
)
function correctScope() {
  if (props.reading && task.value?.scope) spec.value = task.value.scope.spec
  show('更正范围', taskId.value)
}
function close(keepTarget = false) {
  single.value = undefined
  resume.value = undefined
  reason.value = ''
  mode.value = ''
  target.value = ''
  taskId.value = ''
  clauseId.value = ''
  stack.value = []
  if (!keepTarget && route.path === '/tasks' && route.query.work) void router.replace({ query: { ...route.query, view: props.view, work: undefined, request: undefined } })
}
function returnFocus() {
  const dest = focus.value
  const fallback = document.querySelector<HTMLElement>('.acb-heading button:not(:disabled)')
  ;(dest?.isConnected && dest.getClientRects().length ? dest : fallback)?.focus({ preventScroll:true })
}
function show(next: string, id = '', clause = '') {
  if (mode.value) stack.value.push(remember())
  else focus.value = document.activeElement as HTMLElement
  if (!uncertain.value) error.value = ''
  target.value = ''
  resume.value = undefined
  mode.value = next
  if (stack.value.length) void nextTick(() => {
    pane()?.scrollTo(0,0)
    document.querySelector<HTMLElement>('.acb-back')?.focus({preventScroll:true})
  })
  taskId.value = id
  clauseId.value = clause
}
function recordReturn() {
  const path = window.history.state?.recordReturn
  if (typeof path !== 'string' || !path.startsWith('/bots?')) return
  const dest = router.resolve(path)
  if (dest.path === '/bots' && dest.query.board === taskId.value && dest.query.team === route.query.team &&
      dest.query.inspect === 'record' && dest.query.conversation) return dest.fullPath
}
function back() {
  if (writing.value) return
  if (work.value?.adding) return work.value.closeChild()
  if (intake.value?.review || intake.value?.transferred) return intake.value.back()
  const prior = stack.value.pop()
  if (!prior) {
    const path = recordReturn()
    if (path && task.value) {
      const { query } = router.resolve(path)
      void router.replace({ path: '/bots', query, state: { boardTransfer: carryReplies(task.value), recordFocus: target.value } })
      return
    }
    return close()
  }
  if (prior.task && !data.value?.tasks.some(t => t.id === prior.task)) {
    close()
    error.value = '原任务已失效或不可见'
    return
  }
  resume.value = prior.editor
  mode.value = prior.mode
  target.value = prior.target
  taskId.value = prior.task
  clauseId.value = prior.clause
  if (!uncertain.value) error.value = ''
  void nextTick(async () => {
    if (work.value && prior.inputs) work.value.restoreInputs(prior.inputs)
    await nextTick()
    const body = pane()
    if (!body || mode.value !== prior.mode || taskId.value !== prior.task) return
    for (const d of body.querySelectorAll('details')) d.open = prior.details.get(summary(d)) ?? d.open
    const trigger = Array.from(body.querySelectorAll<HTMLElement>('button,summary,a')).find(
      c => controlName(c) === prior.focus && c.getClientRects().length,
    )
    body.scrollTop = prior.top
    ;(trigger ?? body)?.focus({preventScroll:true})
  })
}
function open(id: string, request = '') {
  show('task', id)
  target.value = request
}
function finishCreate(id:string,a:Extract<BoardAction,{kind:'create'}>, key:string) {
  if (key === batchCreation && a.personal && !a.parent && reader.value?.specId === a.spec && reader.value.version === a.version)
    selected.value = selected.value.filter(i => !a.clauses.includes(i))
  const inline = mode.value === 'task' && taskId.value === a.parent
  if (a.personal && a.parent && (inline || (stack.value.at(-1)?.task === a.parent && mode.value === '建个人计划'))) {
    if (!inline) {
      if (intake.value?.review) intake.value.back()
      back()
    }
    void nextTick(async () => {
      await nextTick()
      if (taskId.value !== a.parent) return
      work.value?.closeChild()
      await nextTick()
      const child = Array.from(pane()?.querySelectorAll<HTMLElement>('[data-child]') ?? []).find(el=>el.dataset.child === id)
      child?.classList.add('acb-created')
      child?.focus({preventScroll:true})
      child?.scrollIntoView({block:'nearest'})
    })
  } else {
    stack.value = []
    mode.value = 'task'
    taskId.value = id
    target.value = ''
    void nextTick(() => pane()?.focus({preventScroll:true}))
  }
  void nextTick(() => forgetRegistration(key))
}
async function action(a: BoardAction, t = task.value, key?: string) {
  if (a.kind === 'create' && !uncertain.value && !writing.value)
    batchCreation = !single.value && !props.reading && props.view === 'scope' ? key : undefined
  const id = await run(a, a.kind === 'create' ? undefined : t, key)
  if (id && mode.value && data.value?.tasks.some((w) => w.id === id)) {
    if (a.kind === 'create' && key) return finishCreate(id,a,key)
    if (a.kind === 'move') return back()
    if (a.kind === 'answer') target.value = a.id + '/' + a.decision
    nonce.value++
    if (mode.value !== 'task') stack.value = []
    mode.value = 'task'
    taskId.value = id

  }
}
function compose(next: string, parent?: Work) {
  if (!canWrite.value) return
  show(next, parent?.id)
}
function clause(id: string) {
  show('clause', task.value?.id, id)
}
function source(id: string, c?: string, fact?: string) {
  void router.push({
    path: '/specs/' + (team.value ? 'team/' : '') + encodeURIComponent(id),
    query: {
      tab: fact ? 'playbook' : 'clauses',
      clause: c,
      fact,
      return: router.resolve({ path: '/tasks', query: { ...route.query, work: task.value?.id } }).fullPath,
    },
  })
}
function bot(next: string, a?: Attempt) {
  const t = task.value
  if (!t) return
  const conversation = a ? a.conversation : data.value?.channels.find((c) => c.id === t.channel)?.conversation
  if (!conversation || a?.cleared) {
    error.value = '原话题不可用，仅保留可查的工作记录。'
    return
  }
  void router.push({
    path: '/bots',
    query: { conversation, round: a?.job, board: t.id, team: team.value || undefined, inspect: next },
  })
}
function showSettings() {
  editChannel(channel.value)
  show('频道设置')
}
function editChannel(id: string) {
  channel.value = id
  const c = currentChannel.value
  Object.assign(settings, {
    channel: id,
    team: c?.team || team.value,
    sync: !!c?.sync,
    projects: [...(c?.projects ?? [])],
    defaultBot: c?.defaultBot || '',
  })
}
async function saveChannel() {
  if (await configure(settings)) close()
}
const descendants = computed(() => {
  const root = task.value
  if (mode.value !== '更正范围' || !root?.scope || root.scope.spec !== spec.value ||
      !reader.value || root.scope.version === reader.value.version) return []
  const ids = new Set([root.id])
  const children: Work[] = []
  for (const id of ids) {
    for (const child of data.value?.tasks ?? []) {
      if (child.parent !== id || ids.has(child.id)) continue
      ids.add(child.id)
      children.push(child)
    }
  }
  return children
})
const preview = computed(() => JSON.stringify([spec.value,reader.value?.version,task.value?.revision,
  descendants.value.map(c=>[c.id,c.revision]),reason.value]))
const acceptedPreview = ref('')
watch([preview,mode], () => { acceptedPreview.value = '' })
function bind() {
  if (!reader.value?.version) return
  if (descendants.value.length && acceptedPreview.value !== preview.value) {
    acceptedPreview.value = preview.value
    return
  }
  const clauses = reason.value.match(/AC(?:-[A-Z0-9]+)+/g) ?? []
  void action({
    kind: 'bind',
    descendants: descendants.value.length ? descendants.value.map(({id,revision})=>({id,revision})) : undefined,
    spec: spec.value,
    version: reader.value.version,
    clauses: [...new Set(clauses)],
    primary: reason.value.match(/FR(?:-[A-Z0-9]+)+/)?.[0] ?? '',
    reason: reason.value,
  })
}
</script>
<template>
  <template v-if="reading">
    <ClauseActions v-if="canWrite && readable && readingIds.length" :label="reading.clause" full @choose="startReading" />
    <small v-else-if="canWrite && readable">无有效验收条件</small>
    <small v-else-if="readError || (canWrite && !readable)">请核对来源和访问权限</small>
    <button v-if="uncertain && !mode" class="accent" @click="checkRequest">核对原请求</button>
  </template>
  <template v-else>
  <header class="acb-line acb-heading">
    <h2>任务</h2>
    <Users v-if="currentChannel" /><small v-if="currentChannel">{{ currentChannel.name }}</small>
    <SingleSelect
      v-if="teams.length > 1 || team"
      aria-label="团队范围"
      :options="teams"
      :model-value="team"
      @update:model-value="router.push({ query: { ...route.query, team: $event || undefined, work: undefined, request: undefined } })"
    />
    <SingleSelect
      v-if="view === 'team'"
      aria-label="工程"
      :options="allProjects"
      :model-value="team ? project : (projectId ?? '')"
      @update:model-value="team ? (project = $event) : router.push({ query: { ...route.query, project: $event || undefined } })"
    />
    <div class="grow" />
    <SingleSelect
      v-if="view === 'scope' && data?.specs.find((s) => s.id === spec)?.versions?.length"
      v-model="version"
      aria-label="阅读版本"
      :options="[{ value: '', label: '当前版本' }, ...choices(data.specs.find((s) => s.id === spec)?.versions ?? [])]"
    />
    <Button variant="ghost" aria-label="刷新看板" :disabled="busy || writing" @click="refresh"><RefreshCw /></Button>
    <Button variant="outline" :disabled="!data" @click="showSettings"><SlidersHorizontal />频道设置</Button>
    <Button v-if="view === 'team' && canWrite" :disabled="!data" @click="compose('交办任务')"><Plus />交办任务</Button>
  </header>
  <slot v-if="!data" :totals="undefined" :placeholder="busy ? '…' : '—'" />
  <div v-if="!data && busy" role="status">正在读取可见工作…</div>
  <div v-if="readError || data?.notice" role="alert">
    {{ readError || data?.notice }} <Button variant="outline" @click="refresh">重试</Button>
    <Button v-if="team" variant="ghost" @click="router.push('/tasks')">回本机工作</Button>
  </div>
  <div v-if="!mode && error" role="alert">{{ error }}<Button v-if="uncertain" @click="checkRequest">核对原请求</Button></div>
  <BoardRows
    v-if="data"
    :key="epoch"
    v-slot="{ totals }"
    v-model:selected="selected"
    v-model:spec="spec"
    :board="data"
    :reader="reader"
    :view="view"
    :busy="writing"
    :project="team ? project : (projectId ?? '')"
    @open="open"
    @clause="clause"
    @compose="compose"
    @single="startSingle"
    @remind="(t) => action({ kind: 'remind', done: !t.reminderDone }, t)"
  >
    <slot :totals="totals" :placeholder="readError ? '—' : '…'" />
  </BoardRows>
  </template>
  <Sheet
    :open="!!mode && !!data && (!reading || !!readable)"
    @update:open="
      (v) => {
        if (!v && !writing) close()
      }
    "
  >
    <SheetContent v-if="data" class="acb-sheet" @escape-key-down.prevent="back" @close-auto-focus.prevent="returnFocus">
      <SheetHeader>
        <Button v-if="backLabel" class="acb-back accent" variant="ghost" :disabled="writing" @click="back"><ArrowLeft />{{backLabel}}</Button>
        <Button v-else-if="recordReturn()" variant="ghost" @click="back"><ArrowLeft />返回工作记录</Button>
        <SheetTitle>{{ sheetTitle }}</SheetTitle>
        <SheetDescription>{{
          preparing ? '仅本页暂存' : team && !task?.personal && mode !== '建个人计划' ? '团队共享摘要 · ' + data.actor : '本机可见'
        }}</SheetDescription></SheetHeader
      >
      <div v-if="error" role="alert">{{ error }} <Button v-if="uncertain" @click="checkRequest">核对原请求</Button></div>
      <template v-if="mode === '频道设置'">
        <div class="acb-scroll">
          <label>频道<SingleSelect :model-value="channel" :options="list" @update:model-value="editChannel" /></label>
          <template v-if="currentChannel">
            <label class="acb-line"><Checkbox v-model="settings.sync" />自动同步明确交办的工作摘要</label>
            <label>团队范围<SingleSelect v-model="settings.team" :options="teams" /></label>
            <label v-for="p in data.localProjects" :key="p.id" class="acb-line"
              ><Checkbox
                :model-value="settings.projects.includes(p.id)"
                @update:model-value="
                  (v) => (settings.projects = v ? [...settings.projects, p.id] : settings.projects.filter((i) => i !== p.id))
                "
              />{{ p.name }}</label
            >
            <label
              >新任务默认助手<SingleSelect
                v-model="settings.defaultBot"
                :options="[{ value: '', label: '暂不配置' }, ...names(currentChannel.members)]"
            /></label>
            <p v-for="m in currentChannel.members" :key="m.id">
              {{ m.name }} · {{ m.duty }} · {{ m.runtime }}
              <small>{{ m.available ? '可选' : '运行时或委派能力待核实' }} · {{ m.skills.join('、') }}</small>
            </p>
            <small
              >仅同步所选工程内的频道工作。私聊、个人计划和关闭期间的工作不补发。工程维护可在原频道分两行填写「交办：目标」「成果：交接对象与成果」。</small
            >
            <Button :disabled="writing" @click="saveChannel">保存设置</Button>
          </template>
          <RouterLink class="accent" to="/bots">前往 Bot 管理频道与助手</RouterLink>
        </div>
      </template>
      <PlanDestination v-else-if="mode === '调整上级' && task && canWrite" :board="data" :task="task" :busy="writing || !!uncertain" @move="action" @cancel="back" />
      <template v-else-if="mode === 'task'">
        <BoardWork ref="work"
          v-if="task"
          :key="task.id + ':' + nonce"
          :drafts="drafts"
          @create="(a,k) => action(a, undefined, k)"
          :target-request="target"
          :replies="replies"
          @reload="nonce++"
          @draft="(key, value) => replies[key] = value"
          :board="data"
          :task="task"
          :team="team"
          :busy="writing || !!uncertain"
          @refresh="refresh"
          @run="action"
          @open="open"
          @move="show('调整上级',task.id)"
          @brief="compose('准备 Bot 草稿',task)"
          @child="compose(task.personal ? '建个人计划' : '交办任务', task)"
          @source="source"
          @clause="clause"
          @bot="bot"
          @rebind="correctScope"
        />
        <p v-else role="alert">原任务不可用，请核对访问权限。</p>
      </template>
      <div v-else-if="mode === '更正范围'" class="acb-scroll">
        <SingleSelect v-model="spec" :options="data.specs.map((s) => ({ value: s.id, label: s.title }))" />
        <small>新范围 · {{ reader?.version }}</small
        ><Input v-model="reason" placeholder="主需求、完整 AC 编号及更正理由" />
        <section v-if="descendants.length" class="acb-box">
          <b>同时更新 {{ descendants.length }} 项下级任务</b>
          <small>保留下级条款编号。更正后需重新核实执行者，原版的意见和证据不迁移。任一冲突均不更正。</small>
          <p v-for="child in descendants" :key="child.id">#{{ child.number }} {{ child.title }} · {{ child.scope?.clauses.join('、') }} · {{ child.stage }}</p>
        </section>
        <Button :disabled="!reader?.version || !reason.trim() || writing" @click="bind">{{ descendants.length ? acceptedPreview === preview ? '确认整组更正' : '核对父子任务范围' : '重新核实并更正' }}</Button>
      </div>
      <div v-else-if="mode === 'clause'" class="acb-scroll">
        <template v-if="ac && detailReader && (!task || task.scope?.version === detailReader.version)">
          <h3>{{ ac.c.title }}</h3>
          <b>{{ ac.status }} · {{ ac.work.length }} 项可见团队工作</b>
          <p>{{ ac.c.frRefs?.join(' · ') }}</p>
          <p v-if="ac.c.cells?.length">
            {{ ac.c.cells[ac.c.headers?.findIndex((h) => h.includes('可观察结果')) ?? -1] || ac.c.cells[2] }}
          </p>
          <p v-else>{{ ac.c.summary }}</p>
          <details>
            <summary>验收要求与主稿原文</summary>
            <p v-for="(cell, i) in ac.c.cells" :key="i">
              <b>{{ ac.c.headers?.[i] }}</b> {{ cell }}
            </p>
          </details>
          <button v-for="w in ac.work" :key="w.id" class="acb-jump" @click="open(w.id)">
            #{{ w.number }} {{ w.title }} · {{ w.next }}
          </button>
          <template v-if="evidence.length">
            <label>受测组合<Input v-model="combination" :placeholder="combinations[0]" /></label>
            <div class="acb-line">
              <button
                v-for="value in combinations"
                :key="value"
                class="accent"
                @click="combination = value"
              >
                {{ value }}
              </button>
            </div>
            <p v-if="!observed.length">本组合待验证，历史观察和业务意见仅适用于原组合。</p>
            <div v-for="p in observed" :key="p.id" class="acb-box">
              <b>{{ p.scenario }} · {{ p.combination }}</b>
              <small>{{ p.kind }} · {{ observationAuthor(p.actor, p.job) }} · {{ dateLabel(p.at) }}</small>
              <p>{{ p.action }} · {{ p.observation }}</p>
              <small>范围限制 · {{ p.limits || '仅限本次观察' }} · {{ p.version.slice(0, 12) }}</small>
              <button v-if="!version && reader?.version === detailReader.version" class="accent" @click="source(detailReader.specId, clauseId, p.id)">在 Playbook 查证</button>
            </div>
            <div v-for="d in opinions" :key="d.id" class="acb-box">
              <b>{{ d.answer }} · {{ d.review?.branch }}</b>
              <small
                >{{ d.to }} · {{ dateLabel(d.answeredAt) }} · {{ d.review?.combination }} · {{ d.review?.version.slice(0, 12) }}</small
              >
              <p v-if="d.reason">{{ d.reason }}</p>
              <p>未覆盖 · {{ d.review?.uncovered }}</p>
            </div>
          </template>
          <Button v-if="!version && reader?.version === detailReader.version" variant="outline" @click="source(detailReader.specId, clauseId)">查看原版条款</Button>
        </template>
        <p v-else>所选原版条款暂不可读</p>
      </div>
      <p v-else-if="taskId && !task || !canWrite" class="acb-scroll">原任务不可用，请核对访问权限。</p>
      <p v-else-if="task?.scope && !detailReader" class="acb-scroll">{{sourceError || '正在核实原版范围…'}}</p>
      <BoardIntake
        v-else-if="mode"
        ref="intake"
        :board="data"
        :mode="mode"
        :team="team"
        :resume="resume"
        :show-scope="!!reading?.requirement && !task"
        :origin="taskId || (reading ? 'reader:' + reading.clause : single ? 'single:' + single : undefined)"
        :parent="mode === '准备 Bot 草稿' ? undefined : task"
        :selected="task?.scope?.clauses ?? (single ? [single] : view === 'scope' ? selected : [])"
        :reader="detailReader"
        :drafts="drafts"
        :busy="writing || !!uncertain"
        @open="open"
        @cancel="back"
        @create="(a, k) => action(a, undefined, k)"
      />
    </SheetContent>
  </Sheet>
</template>
