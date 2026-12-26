<script lang="ts">
// Only keep the current return trip in memory. A permission change discards it.
let previousView: { identity: string; restore: string } | undefined
</script>
<script setup lang="ts">
import { onBeforeRouteLeave } from 'vue-router'
import { computed, ref, reactive, watch, nextTick } from 'vue'
import {
  NotebookPen, Bot, ListChecks, CircleUserRound,
  List,
  Columns3,
  FolderTree,
  Search,
  ChevronRight,
  ChevronDown,
  Layers,
  FileText,
  UserRoundPlus,
  CheckCircle2, CircleStop, CircleX, TriangleAlert,
  CircleDot,
  Clock,
  CircleDashed,
  FileQuestion,
  Inbox,
  SlidersHorizontal,
} from '@lucide/vue'
import ClauseActions from './ClauseActions.vue'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { TabsContent } from '@/components/ui/tabs'
import SingleSelect from '@/components/SingleSelect.vue'
import { workStatus, type BoardSnapshot, type Work } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import InboxRow from './InboxRow.vue'
import { choices, person, executor, progress, coverage, stages, hierarchy, inbox, processed, agenda, nextGroups, match, type Todo } from '../schemas/board'
const props = defineProps<{ savedView?: {identity:string;restore:string}; board: BoardSnapshot; reader?: Reader; view: string; project: string; busy: boolean }>()
const emit = defineEmits<{ open: [id: string, target?: string]; clause: [id: string]; remind: [t: Work]; compose: [mode: string]; single: [mode: string, clause: string] }>()
const selected = defineModel<string[]>('selected', { required: true })
const spec = defineModel<string>('spec', { required: true })
const tab = computed(() => (props.view === 'scope' ? 'scope' : props.view === 'inbox' ? 'inbox' : 'team'))
const initial = (mode: string) => ({ mode, q: '', status: '', filter: '', more: false })
const sections = {
  inbox: ['按下一步', '待我处理', '个人计划', '已处理'],
  team: ['全部任务', '我负责的', '我发起的'],
  scope: [],
}
const section = reactive({ inbox: '按下一步', team: '全部任务', scope: '全部需求' })
const byAction = computed(() => section.inbox === '按下一步')
const inboxIcons = [ListChecks, Clock, Inbox, CircleStop]
const done = computed(() => section.inbox === '已处理')
const plans = computed(() => tab.value === 'inbox' && section.inbox === '个人计划')
function selectSection(name: string) {
  section[tab.value] = name

  if (tab.value === 'team' && source.value === '个人计划') source.value = ''
}
const taskList = computed(() => plans.value || tab.value === 'team')
const filters = reactive({ plans: initial('层级'), team: initial('层级'), scope: initial('列表'), inbox: initial('列表') })
const f = computed(() => filters[plans.value ? 'plans' : tab.value])
const onlySelected = ref(false)
const reviewing = computed(() => tab.value === 'scope' && onlySelected.value)
const canWrite = computed(() => props.board.members.some(m => m.id === props.board.actor && m.roles.includes('manage')))
const compact = ref(true)
const paths = computed(() => [
  { title: related.value ? '继续已有工作' : '我来处理', icon: NotebookPen, how:'本人处理', effect:'保留进度' },
  { title: '交给 Bot', icon: Bot, how: '核对范围', effect: '只读执行' },
])
let priorTop = 0
function reviewSelection() {
  const root = scroller()
  if (!onlySelected.value) priorTop = root?.scrollTop ?? 0
  onlySelected.value = !onlySelected.value
  void nextTick(() => root?.scrollTo(0, onlySelected.value ? 0 : priorTop))
}
const selectedIds = computed(() => new Set(selected.value))
function selectClauses(ids: string[], checked: boolean) {
  const next = new Set(selectedIds.value)
  for (const id of ids) {
    if (checked) next.add(id)
    else next.delete(id)
  }
  selected.value = [...next]
}
const toolbar = ref<HTMLElement>()
const scroller = () => toolbar.value?.closest<HTMLElement>('.workbench-scroll')
watch(
  () => props.reader?.version,
  () => {
    onlySelected.value = false
    filters.scope.filter = ''
  },
)
watch(selected, (items) => {
  if (!items.length) onlySelected.value = false
})
const source = ref('')
const group = ref('按交付任务')
const fold = reactive(new Set<string>())
const reviewFold = reactive(new Set<string>())
const clauseFold = computed(() => onlySelected.value ? reviewFold : fold)
watch(onlySelected, () => reviewFold.clear())
function accessKey() {
  const b = props.board
  return JSON.stringify([
    b.identity, b.actor,
    b.members.find((m) => m.id === b.actor)?.roles,
    b.tasks.map((t) => t.id),
    b.specs.map((s) => [s.id, !!s.versions]),
  ])
}
function rememberView() {
  return {
        identity: accessKey(),
        restore: JSON.stringify({
          top: scroller()?.scrollTop ?? 0, priorTop,
          tab: tab.value,
          filters, section,
          selected: selected.value,
          spec: spec.value,
          version: props.reader?.version,
          source: source.value,
          group: group.value,
          fold: [...fold], reviewFold: [...reviewFold], compact: compact.value,
          only: onlySelected.value,
        }),
      }
}
defineExpose({rememberView, outsideIds: () => outside.value})
onBeforeRouteLeave((to) => {
  previousView = ['/bots', '/specs/', '/repositories'].some((path) => to.path.startsWith(path))
    ? rememberView() : undefined
})
if (props.savedView) previousView = props.savedView
const restore = previousView?.identity === accessKey() ? JSON.parse(previousView.restore) : undefined
previousView = undefined
if (restore) {
  priorTop = restore.priorTop
  compact.value = restore.compact
  Object.assign(filters, restore.filters)
  Object.assign(section, restore.section)
  source.value = restore.source
  group.value = restore.group
  for (const id of restore.fold) fold.add(id)
  spec.value = restore.spec
  watch(
    () => props.reader,
    (reader) => {
      if (!reader || reader.specId !== restore.spec || reader.version !== restore.version) return
      selected.value = restore.selected.filter((id: string) => reader.acs.some((c) => c.id === id))
      void nextTick(() => {
        filters.scope.filter = restore.filters.scope.filter
        onlySelected.value = restore.only && selected.value.length > 0
        void nextTick(() => {
          if (onlySelected.value) for (const id of restore.reviewFold) reviewFold.add(id)
          if (tab.value === restore.tab) void nextTick(() => scroller()?.scrollTo(0, restore.top))
        })
      })
    },
    { once: true },
  )
}
function toggle(id: string, folded = fold) {
  if (folded.has(id)) folded.delete(id)
  else folded.add(id)
}
watch(source, value => {
  if (value === '个人计划') {
    section.team = '全部任务'
    filters.team.filter = ''
  }
})
// Team-board self starts remain private, even in the responsibility filters.
const privatePlan = (t: Work) => t.personal && t.responsibility !== '本人处理'
const teamTasks = computed(() => props.board.tasks.filter(t => {
  if (t.personal && t.owner !== props.board.actor) return false
  if (source.value === '个人计划') return privatePlan(t)
  if (privatePlan(t) || (source.value === '频道工作' && !t.channel) || (source.value === '工程维护' && t.scope)) return false
  return section.team === '我负责的' ? t.owner === props.board.actor :
    section.team === '我发起的' ? t.creator === props.board.actor : true
}))
const personalPlans = computed(() => props.board.tasks.filter(t => privatePlan(t) && t.owner === props.board.actor))
const tasks = computed(() => plans.value ? personalPlans.value : teamTasks.value)
function filterWork(list: Work[], filter: typeof filters.team, project: string) {
  return list.filter(t => (!project || t.projects.includes(project)) &&
    (!filter.filter || t.owner === filter.filter) && match(t, filter.q.trim(), props.board))
}
const matchingPlans = computed(() => filterWork(personalPlans.value, filters.plans, ''))
const filtered = computed(() => plans.value ? matchingPlans.value : filterWork(teamTasks.value, filters.team, props.project))
const acs = computed(() => (props.reader ? progress([...props.board.tasks,...(props.board.related ?? [])], props.reader) : []))
const filteredAcs = computed(() =>
  acs.value.filter(({ c }) =>
    onlySelected.value
      ? selectedIds.value.has(c.id)
      :
        (!filters.scope.filter || c.frRefs?.includes(filters.scope.filter)) &&
        [c.title, c.summary, c.id, ...(c.frRefs ?? [])].join(' ').toLowerCase().includes(filters.scope.q.trim().toLowerCase()),
  ),
)
const related = computed(
  () => new Set(acs.value.filter((x) => selectedIds.value.has(x.c.id)).flatMap((x) => x.work.map((t) => t.id))).size,
)
const todos = computed(() => inbox(props.board))
function matchesInbox(item: Todo) {
  const { q, filter } = filters.inbox
  const query = q.trim()
  return (!filter || filter === item.kind) &&
    (!query || match(item.task, query, props.board) || item.label.includes(query) || item.kind.includes(query))
}
const matchingTodos = computed(() => todos.value.filter(matchesInbox))
const grouped = computed(() => agenda(props.board, todos.value).map((items,i) => ({
  title: nextGroups[i], items: items.filter(matchesInbox),
})))
const inboxOptions = computed(() => {
  const kinds = new Set(todos.value.map(item => item.kind))
  const options = [{ value: '', label: '全部类型' }, ...choices([...kinds])]
  const active = filters.inbox.filter
  // A resumed task may have been the last match. Keep the active filter visible.
  if (active && !kinds.has(active)) options.push({ value: active, label: active + '（0）' })
  return options
})
const inboxFiltered = computed(() => tab.value === 'inbox' && !!(f.value.filter || f.value.q))
function clearInboxFilters() {
  f.value.q = ''
  f.value.filter = ''
  void nextTick(() => toolbar.value?.querySelector('input')?.focus())
}
const ongoingGroups = computed(() => grouped.value.slice(1, 3).filter(g => g.items.length))
async function showOngoing(title: string) {
  section.inbox = '按下一步'
  fold.delete('d' + title)
  await nextTick()
  const heading = toolbar.value?.parentElement?.querySelector<HTMLElement>(`[data-agenda="${title}"]`)
  heading?.focus({ preventScroll: true })
  heading?.scrollIntoView({ block: 'nearest' })
}
const historyRows = computed(() => processed(matchingTodos.value))
const pendingRows = computed(() => matchingTodos.value.filter(i => !i.done))
const filteredTodos = computed(() => byAction.value ? grouped.value.flatMap(g => g.items) :
  done.value ? historyRows.value : pendingRows.value)
const shownGroups = computed(() => byAction.value ? grouped.value.filter(g => g.items.length) :
  [{title:section.inbox, items:filteredTodos.value}])
const inboxCounts = computed(() => {
  return [grouped.value.reduce((n,g)=>n+g.items.length,0), pendingRows.value.length, matchingPlans.value.length, historyRows.value.length]
})
const emptyLabel = computed(() => {
  if (tab.value === 'scope' && !spec.value) return '尚无可读规格'
  if (tab.value === 'team' && !teamTasks.value.length && section.team === '全部任务' && !source.value) return '还没有交付任务'
  if (tab.value === 'inbox' && !f.value.q && !f.value.filter && !f.value.status)
    return plans.value ? '还没有个人计划' : byAction.value ? '暂无工作' : done.value ? '暂无已处理事项' : '暂无待处理事项'
  return '没有匹配项'
})
const statusOf = (done: boolean) => (done ? '已处理' : '待处理')
const counts = computed(() =>
  taskList.value
    ? filtered.value.map((t) => t.stage)
    : tab.value === 'scope'
      ? filteredAcs.value.map((i) => i.status)
      : filteredTodos.value.map((i) => statusOf(i.done)),
)
const states = computed(() => (taskList.value ? stages : tab.value === 'scope' ? coverage : ['待处理', '已处理']))
const icons = [CircleDashed, CircleDot, Clock, FileQuestion, CircleStop]
function workIcon(t: Work) {
  if (t.stage !== '已结束') return icons[stages.indexOf(t.stage)]
  return t.result === '成功' ? CheckCircle2 : t.result === '未达成' ? TriangleAlert : t.result === '取消' ? CircleX : CircleStop
}
const scopeStatus = computed(() => onlySelected.value ? '' : filters.scope.status)
const activeStatus = computed(() => tab.value === 'scope' ? scopeStatus.value : f.value.status)
const accept = (s: string) => !activeStatus.value || activeStatus.value === s
function filterStatus(status: string) {
  if (tab.value === 'scope') onlySelected.value = false
  f.value.status = f.value.status === status ? '' : status
}
// Each tab keeps its own filters. Inbox always counts all outstanding actions.
const visibleTasks = computed(() => filtered.value.filter((t) => accept(t.stage)))
const visibleAcs = computed(() => filteredAcs.value.filter((i) => !scopeStatus.value || i.status === scopeStatus.value))
const outside = computed(() => {
  const visible = new Set(visibleAcs.value.map(({ c }) => c.id))
  return selected.value.filter(id => !visible.has(id))
})
const totals = computed(() => ({
  team: filterWork(teamTasks.value, filters.team, props.project).filter(t => !filters.team.status || t.stage === filters.team.status).length,
  scope: spec.value && !props.reader ? undefined : visibleAcs.value.length,
  inbox: new Set(todos.value.filter(item => !item.done).map(item => item.task.id)).size,
}))
const kanban = computed(() => f.value.mode === '看板')
const planGroups = computed(() => {
  // A finished parent and its still-active descendants belong in the same tree.
  const all = hierarchy(personalPlans.value, personalPlans.value, new Set(), true)
  const active = new Set(all.filter(row => row.t.stage !== '已结束').map(row => row.group))
  const searching = !!filters.plans.q.trim()
  const rows = searching ? hierarchy(personalPlans.value, matchingPlans.value, new Set(), true) : all
  const groups = ['在办', '已结束'].map(title => ({ title, count: 0, items: [] as typeof rows }))
  let collapsed: number | undefined
  for (const row of rows) {
    const group = groups[active.has(row.group) ? 0 : 1]!
    if (!row.context) group.count++
    if (collapsed !== undefined && row.depth > collapsed) continue
    collapsed = !searching && fold.has(row.t.id) ? row.depth : undefined
    group.items.push(row)
  }
  return groups.filter(group => group.count)
})
const taskGroups = computed(() => {
  const grouping = group.value
  const tree = f.value.mode === '层级'
  const result = hierarchy(tasks.value, visibleTasks.value, f.value.q.trim() ? new Set() : fold, tree)
  const groups = new Map<string, typeof result>()
  for (const item of result) {
    const t = tree ? tasks.value.find((t) => t.id === item.group)! : item.t
    const title = kanban.value
      ? t.stage
      : grouping === '按状态'
        ? t.stage
        : grouping === '按负责人'
          ? person(t.owner)
          : grouping === '按工程'
            ? t.projects.map((i) => props.board.projects.find((p) => p.id === i)?.name).join(' · ')
            : grouping === '按规格与需求'
              ? t.scope?.primary || '待归属'
              : props.board.specs.find((s) => s.id === t.scope?.spec)?.title || (t.personal ? '个人计划' : '工程维护')
    if (!groups.has(title)) groups.set(title, [])
    groups.get(title)!.push(item)
  }
  return [...groups].sort(([a], [b]) => (kanban.value ? states.value.indexOf(a) - states.value.indexOf(b) : 0))
})
// Membership comes from the complete readable version. Render each AC once
// even when several requirements share it, and count it in each of them.
const byRequirement = computed(() => {
  const groups = new Map<string, typeof acs.value>()
  for (const row of acs.value) {
    if (!row.valid) continue
    for (const fr of new Set(row.c.frRefs)) {
      if (!groups.has(fr)) groups.set(fr, [])
      groups.get(fr)!.push(row)
    }
  }
  return groups
})
const acGroups = computed(() => {
  const groups = new Map<string, typeof acs.value>()
  for (const row of visibleAcs.value) {
    const search = filters.scope.q.trim().toLowerCase()
    const match = row.c.frRefs?.find(id => id.toLowerCase() === search)
    const key = kanban.value || !row.valid ? row.status :
      (!onlySelected.value && (filters.scope.filter || match)) || row.fr
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(row)
  }
  return [...groups].sort(([a, x], [b, y]) =>
    kanban.value
      ? coverage.indexOf(a) - coverage.indexOf(b)
      : Number(y.some((i) => i.status === '有在办')) - Number(x.some((i) => i.status === '有在办')),
  ).map(([fr, items]) => {
    const ids = items.filter(i => i.valid).map(({ c }) => c.id)
    const checked = ids.filter((id) => selectedIds.value.has(id)).length
    const all = !kanban.value && byRequirement.value.get(fr)
    return { fr, items, ids, checked, total: all ? all.length : 0, linked: all ? all.filter(x => x.work.length).length : 0 }
  })
})
const options = computed(() =>
  tab.value === 'team'
    ? [
        { value: '', label: '全部负责人' },
        ...[...new Set(tasks.value.map((t) => t.owner))].map((value) => ({ value, label: person(value) })),
      ]
    : tab.value === 'scope'
      ? [{ value: '', label: '全部需求' }, ...(props.reader?.frs.map((c) => ({ value: c.id, label: c.id + ' ' + c.title })) ?? [])]
      : inboxOptions.value,
)
function resultSummary(work: Work[]) {
  const results = new Map<string, number>()
  for (const task of work) {
    if (task.stage !== '已结束') continue
    const result = workStatus(task)
    results.set(result, (results.get(result) ?? 0) + 1)
  }
  return [...results].map(([result, count]) => work.length === 1 ? result : result + ' ' + count).join(' · ')
}
function coverageLabel(work: import('@/services/acceptance-board').Work[], clause:string) {
  const seen = new Set<string>()
  const passed = new Set<string>()
  const signed = new Set<string>()
  for (const t of work) {
    for (const p of t.proofs) {
      if (p.version !== t.scope?.version || !p.clauses.includes(clause) || !['联调','复验','实测'].includes(p.kind)) continue
      seen.add(p.id)
      if (p.result === 'passed') passed.add(p.id)
    }
    for (const d of t.decisions) {
      if (d.review && d.review.version === t.scope?.version && d.review.clauses.includes(clause) &&
          d.answer === '确认此分支' && !d.invalid) signed.add(d.id)
    }
  }
  return [seen.size && '实测记录 ' + seen.size + '（通过 ' + passed.size + '）',
    signed.size && '历史签收 ' + signed.size + ' 项'].filter(Boolean).join(' · ')
}
const hint = computed(() => plans.value ? '搜个人计划或编号' : ({ team: '搜任务、编号或技能', scope: '搜需求、验收或编号', inbox: '搜待办、任务或编号' })[tab.value])
const rowNumber = (id: string) => props.board.tasks.find((t) => t.id === id)?.number
</script>
<template>
  <slot :totals="totals" />
  <TabsContent :key="tab" :value="tab" class="acb-panel" :tabindex="-1">
  <div v-if="tab === 'team' && !reviewing" class="board-sections" role="group" aria-label="工作筛选">
    <button v-for="name in sections[tab]" :key="name" :aria-pressed="section[tab] === name"
      @click="selectSection(name)">{{ name }}</button>
    <small>{{ source === '个人计划' ? '仅自己可见的私人计划' : section.team === '我发起的' ? '由我创建，含本人处理的任务' : section.team === '我负责的' ? '当前负责人是我，私人计划另列' : '私人计划在「我的工作」中单独查看' }}</small>
  </div>
  <div ref="toolbar" class="acb-tools" :class="{ more: f.more }">
    <b v-if="reviewing">所选验收 · {{ selected.length }} 条</b>
    <div v-else class="acb-search">
      <Search /><Input v-model="f.q" :aria-label="hint" :placeholder="hint" @input="tab === 'scope' && (onlySelected = false)" />
    </div>
    <Button v-if="!plans && !reviewing" class="acb-filter" variant="outline" aria-label="筛选" :aria-expanded="f.more" @click="f.more = !f.more"
      ><SlidersHorizontal
    /></Button>
    <SingleSelect
      v-if="tab === 'team'"
      v-model="group"
      aria-label="分组"
      :options="choices(['按交付任务', '按规格与需求', '按工程', '按负责人', '按状态'])"
    />
    <SingleSelect v-if="!plans && !reviewing" v-model="f.filter" aria-label="筛选范围" :class="{ 'active-type': tab === 'inbox' && f.filter }"
      @update:model-value="tab === 'scope' && (onlySelected = false)" :options="options" />
    <Button v-if="inboxFiltered" variant="ghost" size="xs" @click="clearInboxFilters">清除筛选</Button>
    <SingleSelect
      v-if="tab === 'team'"
      v-model="source"
      aria-label="工作来源"
      :options="[{ value: '', label: '全部工作' }, ...choices(['频道工作', '工程维护', '个人计划'])]"
    />
    <span class="grow" />
    <template v-if="tab === 'scope' && !reviewing">
      <SingleSelect
        v-model="spec"
        aria-label="规格"
        placeholder="选择规格"
        :options="board.specs.map((s) => ({ value: s.id, label: s.title }))"
      />
      <code>{{ reader?.version?.slice(0, 12) }}</code>
    </template>
    <small v-if="tab === 'inbox'" class="inbox-identity"><CircleUserRound /> {{ person(board.actor) }} · {{ plans ? '仅自己可见' : '我的工作' }}</small>
    <div v-else class="acb-modes">
      <button
        v-for="mode in tab === 'team' ? ['层级', '看板', '列表'] : ['列表', '看板']"
        :key="mode"
        :aria-pressed="f.mode === mode"
        @click="f.mode = mode"
      >
        <component :is="mode === '层级' ? FolderTree : mode === '看板' ? Columns3 : List" />{{ mode }}
      </button>
    </div>
  </div>
  <div v-if="tab === 'inbox'" class="board-sections" role="group" aria-label="工作筛选">
    <button v-for="(name, index) in sections.inbox" :key="name" :aria-pressed="section.inbox === name"
      :aria-label="name" :aria-description="inboxCounts[index] + ' 项'" @click="selectSection(name)">
      <component :is="inboxIcons[index]" />{{ name }}<b>{{ inboxCounts[index] }}</b>
    </button>
  </div>
  <div v-else-if="!reviewing" class="acb-states">
    <button v-for="(s, i) in ['', ...states]" :key="s" :aria-pressed="activeStatus === s" @click="filterStatus(s)">
      <component
        :is="taskList ? icons[i - 1] : i === 1 ? CircleDot : i === 2 ? CircleDashed : CircleStop"
        v-if="i"
        :data-stage="s"
      />
      {{ s || '全部' }} <b>{{ counts.filter((v) => !s || s === v).length }}</b>
    </button>
    <small>{{ tab === 'scope' ? '统计本版可见工作' : tab === 'team' ? '匹配 ' + totals.team + ' 项' : '' }}</small>
  </div>
  <div v-if="!counts.filter(accept).length" class="acb-empty">
    <Inbox /><b>{{ emptyLabel }}</b>
    <div v-if="tab === 'inbox' && section.inbox === '待我处理' && !inboxFiltered && ongoingGroups.length" class="acb-line">
      <Button v-for="g in ongoingGroups" :key="g.title" variant="outline" size="sm" @click="showOngoing(g.title)">
        查看{{ g.title }}的 {{ g.items.length }} 项
      </Button>
    </div>
    <span v-if="plans && !tasks.length">从需求进展或规格阅读页选择「建个人计划」。</span>
    <span v-if="tab === 'team' && !board.tasks.length">从需求进展选择验收条款，或直接交办工程维护。</span>
  </div>
  <div v-else class="acb-table" :class="{ kanban }">
    <template v-if="plans">
      <section v-for="{ title, items, count } in planGroups" :key="title">
        <button class="acb-group" :aria-expanded="!fold.has('plans:' + title)" @click="toggle('plans:' + title)">
          <component :is="fold.has('plans:' + title) ? ChevronRight : ChevronDown" />{{ title }}
          <small>{{ count }}</small>
        </button>
        <template v-if="!fold.has('plans:' + title)">
          <div v-for="{ t, depth, context, direct, success } in items" :key="t.id"
            class="acb-plan-row" :class="{ context }" :style="{ '--nest': Math.min(depth, 6) }">
            <button v-if="direct.length && !f.q.trim()" class="plan-fold" :aria-expanded="!fold.has(t.id)"
              :aria-label="(fold.has(t.id) ? '展开' : '收起') + '子任务 #' + t.number" @click="toggle(t.id)">
              <component :is="fold.has(t.id) ? ChevronRight : ChevronDown" />
            </button><span v-else />
            <button class="plan-open" :data-work="t.id" @click="emit('open', t.id)">
              <component :is="workIcon(t)" :data-stage="workStatus(t)" />
              <small>#{{ t.number }}</small>
              <span>{{ t.title }}
                <small>{{ t.scope?.primary }}<template v-if="t.parent && rowNumber(t.parent)"> · 上级 #{{ rowNumber(t.parent) }}</template>
                  <template v-if="direct.length"> · 子任务 {{ success }}/{{ direct.length }}</template>
                </small>
              </span>
              <span class="acb-badge" :data-stage="workStatus(t)">{{ workStatus(t) }}</span><ChevronRight />
            </button>
          </div>
        </template>
      </section>
    </template>
    <template v-else-if="tab === 'team'">
      <div v-if="!kanban" class="acb-grid acb-head">
        <span><FolderTree /> 交付目标 / 子任务</span><span>当前进展 / 下一步</span><span>对应验收</span><span>负责人 / 执行者</span
        ><span>工作状态</span>
      </div>
      <section v-for="[title, items] in taskGroups" :key="title">
        <button class="acb-group" @click="toggle('t' + title)">
          <component :is="fold.has('t' + title) ? ChevronRight : ChevronDown" /><Layers class="accent" />{{ title
          }}<small>{{ items.filter((i) => !i.context).length }} 项工作</small>
        </button>
        <template v-if="!fold.has('t' + title)">
          <div
            v-for="{ t, depth, context, direct, success } in items"
            :key="t.id"
            class="acb-grid acb-row"
            :class="{ context }"
            :style="{ '--nest': Math.min(depth, 6) }"
          >
            <div class="acb-title">
              <button
                v-if="direct.length && f.mode === '层级'"
                :aria-label="(fold.has(t.id) ? '展开' : '收起') + '子任务'"
                @click="toggle(t.id)"
              >
                <component :is="fold.has(t.id) ? ChevronRight : ChevronDown" /></button
              ><span v-else />
              <component :is="workIcon(t)" :data-stage="workStatus(t)" />
              <button :data-work="t.id" @click="emit('open', t.id)">
                <small>#{{ t.number }}</small> {{ t.title }}
                <small v-if="t.personal">仅自己可见</small>
              </button>
              <small v-if="direct.length"
                ><progress :max="direct.length" :value="success" /> {{ success }}/{{ direct.length }} 子任务</small
              >
            </div>
            <span
              >{{ t.blocked || t.next }}<small v-if="t.parent && f.mode !== '层级'">上级 #{{ rowNumber(t.parent) }}</small></span
            >
            <button class="accent" @click="emit('open', t.id)">
              {{
                t.scope?.clauses.length === 1
                  ? t.scope.clauses[0]
                  : t.scope?.clauses.length
                    ? t.scope.clauses.length + ' 条验收'
                    : t.scope?.primary || '工程维护'
              }}
            </button>
            <span><UserRoundPlus v-if="!t.executor" /> {{ person(t.owner) }} · {{ executor(t, board) }}</span>
            <span
              ><b class="acb-badge" :data-stage="workStatus(t)">{{ workStatus(t) }}</b
              ><small v-if="t.unsynced">未同步</small></span
            >
            <ChevronRight />
          </div>
        </template>
      </section>
    </template>
    <template v-else-if="tab === 'scope'">
      <div v-if="!kanban" class="acb-grid acb-ac acb-head">
        <span>需求 / 验收条件</span><span>工作状态</span><span>关联工作</span><span>进展与验收依据</span>
      </div>
      <section
        v-for="{ fr, items, ids, checked, linked, total } in acGroups"
        :key="fr"
        :class="{ 'acb-scope-tree': !kanban }"
        role="group"
        :aria-label="fr"
      >
        <div class="acb-group acb-scope-group">
          <Checkbox
            v-if="!kanban && canWrite"
            :aria-label="'全选 ' + fr + ' 当前筛选的验收条款'"
            :disabled="!ids.length"
            :model-value="!checked ? false : checked === ids.length ? true : 'indeterminate'"
            @update:model-value="selectClauses(ids, $event === true)"
          />
          <button :aria-expanded="!clauseFold.has(fr)" @click="toggle(fr, clauseFold)">
            <span class="acb-scope-name">
              <component :is="clauseFold.has(fr) ? ChevronRight : ChevronDown" /><FileText class="accent" />
              <span>{{ fr }} {{ reader?.frs.find((c) => c.id === fr)?.title }}</span>
            </span>
            <small class="acb-scope-count">
              <template v-if="total">
                <progress aria-hidden="true" :value="linked" :max="total" />{{ linked }}/{{ total }} 已安排
              </template>
              <span v-if="total !== items.length">当前显示 {{ items.length }} 条</span>
            </small>
          </button>
        </div>
        <template v-if="!clauseFold.has(fr)">
          <div v-for="{ c, work, status, valid } in items" :key="c.id" class="acb-grid acb-ac acb-row" :class="{ 'is-selected': selectedIds.has(c.id) }">
            <div class="acb-line">
              <Checkbox
                v-if="canWrite" :aria-label="'选择 ' + c.id"
                :disabled="!valid"
                :model-value="selectedIds.has(c.id)"
                @update:model-value="selectClauses([c.id], $event === true)"
              />
              <button :data-clause="c.id" @click="emit('clause', c.id)">
                <small>{{ c.id }}</small>
                <span>
                  {{ c.title }}
                  <small v-if="(c.frRefs?.length ?? 0) > 1">{{ c.frRefs?.join(' · ') }}</small>
                </span>
              </button>
            </div>
            <span
              ><b class="acb-badge" :data-stage="status">{{ status }}</b></span
            >
            <span class="acb-linked">
              <button v-if="work.length === 1" class="accent" @click="emit('open',work[0].id)">查看 {{work[0].originLink?.title}} #{{work[0].number}}</button>
              <button v-else-if="work.length" class="accent" @click="emit('clause',c.id)">查看 {{ work.length }} 项</button>
              <button v-else-if="canWrite && valid" class="accent" :disabled="busy"
                :aria-label="'我来处理 ' + c.id" @click="emit('single','我来处理',c.id)">我来处理</button>
              <template v-else>—</template>
              <span v-if="work.some(t => t.stage === '已结束')" :data-stage="work.length === 1 ? workStatus(work[0]) : undefined">
                {{ resultSummary(work) }}
              </span>
            </span><span>{{
              work.find((t) => !t.result)?.next || work[0]?.next
            }}<small v-if="work.length">{{ coverageLabel(work,c.id) }}</small></span
            ><ClauseActions v-if="canWrite && valid" :label="c.id" @choose="emit('single', $event, c.id)" />
          </div>
        </template>
      </section>
    </template>
    <template v-else>
      <section v-for="g in shownGroups" :key="g.title">
        <button class="acb-group" :data-agenda="g.title" :aria-expanded="!fold.has('d'+g.title)" @click="toggle('d'+g.title)">
          {{ g.title }} <small>{{ g.items.length }}</small>
          <component :is="fold.has('d'+g.title) ? ChevronRight : ChevronDown" />
        </button>
        <template v-if="!fold.has('d'+g.title)">
          <InboxRow v-for="item in g.items" :key="JSON.stringify([item.task.id,item.kind,item.request?.id,item.request?.revision])"
            :item="item" :board="board" :can-write="canWrite" :busy="busy"
            @open="(id, target) => emit('open', id, target)" @remind="emit('remind', item.task)" />
        </template>
      </section>
    </template>
  </div>
  <div v-if="tab === 'scope' && canWrite && selected.length" class="acb-selected" :class="{ guided: !compact }" role="group" aria-label="批量操作">
    <div class="acb-selection-info">
      <span role="status">
        <b class="acb-line"><ListChecks v-if="!compact"/>已选 {{ selected.length }} 条</b>
        <span :title="selected.join('、')">{{ selected.slice(0, 3).join('、') }}{{ selected.length > 3 ? '…' : '' }}</span>
        <span v-if="outside.length" :title="outside.join('、')">筛选外 {{ outside.length }} 条</span>
        <span>关联工作 {{ related }} 项</span>
      </span>
      <Button variant="ghost" class="accent" @click="reviewSelection">{{ onlySelected ? '返回筛选' : '查看已选' }}</Button>
      <Button variant="ghost" @click="selected = []">清空</Button>
      <Button class="guide-toggle" variant="ghost" :aria-label="compact ? '展开引导' : '收起引导'" :aria-expanded="!compact" @click="compact = !compact">
        <span>{{ compact ? '展开引导' : '收起引导' }}</span><ChevronDown/>
      </Button>
    </div>
    <div class="acb-selection-actions">
      <Button v-for="path in paths" :key="path.title" :aria-label="path.title" :disabled="busy" :variant="path.icon === Bot ? 'outline' : 'default'" @click="emit('compose',path.icon === Bot ? '交办任务' : '我来处理')">
        <component :is="path.icon" v-if="!compact" class="accent" />
        <span>{{ path.title }}<small v-if="!compact"><span>{{path.how}} · </span>{{path.effect}}</small></span>
        <ChevronRight v-if="!compact" />
      </Button>
      <ClauseActions label="批量" extra @choose="emit('compose',$event)" />
    </div>
  </div>
  </TabsContent>
</template>
