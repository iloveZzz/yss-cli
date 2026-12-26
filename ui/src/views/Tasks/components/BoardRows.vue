<script lang="ts">
// Only keep the current return trip in memory. A permission change discards it.
let previousView: { identity: string; restore: string } | undefined
</script>
<script setup lang="ts">
import { onBeforeRouteLeave } from 'vue-router'
import { computed, ref, reactive, watch, nextTick } from 'vue'
import {
  Bot, ListChecks, CircleUserRound,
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
import { isPrivatePlan, workStatus, type BoardSnapshot, type Work } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import InboxRow from './InboxRow.vue'
import type { ProgressView } from '@yss/protocol/board-progress'
import { blockerGroups, fullScope, isActive, latestRuns, needsDecision, outcomeRows, outcomes, phaseNames, projectName, recordLabel, requirementScope, runGroups, selectedScope, type ProgressIntent } from '../schemas/delivery'
import ProgressList from './ProgressList.vue'
import { choices, person, executor, progress, stages, hierarchy, inbox, processed, agenda, nextGroups, match, type Todo } from '../schemas/board'
const props = defineProps<{
  delivery?: ProgressView
  local: boolean
  savedView?: {identity:string;restore:string}; board: BoardSnapshot; reader?: Reader; view: string; project: string; busy: boolean }>()
const emit = defineEmits<{ progress: [intent: ProgressIntent]; open: [id: string, target?: string]; clause: [id: string]; remind: [t: Work]; compose: [mode: string]; single: [mode: string, clause: string] }>()
const selected = defineModel<string[]>('selected', { required: true })
const spec = defineModel<string>('spec', { required: true })
const tab = computed(() => (props.view === 'scope' ? 'scope' : props.view === 'inbox' ? 'inbox' : 'team'))
const initial = (mode: string) => ({ mode, q: '', status: '', filter: '', more: false })
const runs = computed(() => [...latestRuns(props.delivery?.runs ?? []).values()])
const scheduled = computed(() => runs.value.filter(isActive))
const exceptions = computed(() => runs.value.filter(needsDecision))
const specTitle = (id?: string) => props.board.specs.find(s => s.id===id)?.title || '原规格'
// Other specifications expose compact task receipts. Load their full evidence only when requested.
const otherExceptions = computed(() => {
  if (!props.local) return []
  const seen = new Set(runs.value.map(r => r.id))
  return props.board.tasks.flatMap(task => {
    if (task.hidden || task.unsynced || !task.scope || isPrivatePlan(task)) return []
    const title = specTitle(task.scope.spec)
    return (task.delivery ?? []).flatMap(item => {
      if (seen.has(item.run) || !['blocked','failed'].includes(item.status)) return []
      seen.add(item.run)
      return [{task,item,title}]
    })
  })
})
const sections = {
  inbox: ['待我决定', '全部工作', '个人计划', '已处理'],
  team: ['全部任务', '我负责的', '我发起的'],
  scope: [],
}
const section = reactive({ inbox: '待我决定', team: '全部任务', scope: '全部需求' })
const byAction = computed(() => section.inbox === '全部工作')
const decisions = computed(() => section.inbox === '待我决定')
const inboxIcons = [Clock, ListChecks, Inbox, CircleStop]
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
          fold: [...fold], reviewFold: [...reviewFold],
          only: onlySelected.value,
        }),
      }
}
defineExpose({rememberView, outsideIds: () => outside.value})
onBeforeRouteLeave((to) => {
  previousView = ['/bots', '/specs/', '/repositories', '/projects/'].some((path) => to.path.startsWith(path))
    ? rememberView() : undefined
})
if (props.savedView) previousView = props.savedView
const restore = previousView?.identity === accessKey() ? JSON.parse(previousView.restore) : undefined
previousView = undefined
if (restore) {
  priorTop = restore.priorTop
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
const teamTasks = computed(() => props.board.tasks.filter(t => {
  if (t.personal && t.owner !== props.board.actor) return false
  if (source.value === '个人计划') return isPrivatePlan(t)
  if (isPrivatePlan(t) || (source.value === '频道工作' && !t.channel) || (source.value === '工程维护' && t.scope)) return false
  return section.team === '我负责的' ? t.owner === props.board.actor :
    section.team === '我发起的' ? t.creator === props.board.actor : true
}))
const personalPlans = computed(() => props.board.tasks.filter(t => isPrivatePlan(t) && t.owner === props.board.actor))
const tasks = computed(() => plans.value ? personalPlans.value : teamTasks.value)
function filterWork(list: Work[], filter: typeof filters.team, project: string) {
  return list.filter(t => (!project || t.projects.includes(project)) &&
    (!filter.filter || t.owner === filter.filter) && match(t, filter.q.trim(), props.board))
}
const matchingPlans = computed(() => filterWork(personalPlans.value, filters.plans, ''))
const filtered = computed(() => plans.value ? matchingPlans.value : filterWork(teamTasks.value, filters.team, props.project))
const acs = computed(() => outcomeRows(props.reader ? progress([...props.board.tasks,...(props.board.related ?? [])], props.reader) : [], runs.value))
const validRows = computed(() => acs.value.filter(row => row.valid))
const allPassed = computed(() => validRows.value.filter(row => row.outcome === '已通过').length)
const pendingVerification = computed(() => validRows.value.filter(row => row.outcome === '未验证').length)
const selectedScopeIds = computed(() => selectedScope(selected.value))
const batchAction = computed(() => recordLabel(validRows.value.filter(row => selectedIds.value.has(row.c.id))))
const versionAction = computed(() => recordLabel(validRows.value))
const canStart = computed(() => canWrite.value && props.local)
const canAct = computed(() => !!props.delivery && !props.busy)
const authorizedProjects = computed(() => {
  const view = props.delivery
  return view?.config?.targets.map(t => projectName(view,t.project) + '（' + t.files.length + ' 个文件）').join('、')
})
const openFilters = computed(() => !!(filters.scope.q || filters.scope.filter || filters.scope.status || onlySelected.value))
function clearScopeFilters() {
  Object.assign(filters.scope, { q: '', status: '', filter: '' })
  onlySelected.value = false
}
function startSelected() {
  emit('progress', {action: outside.value.length ? 'inspect' : 'start', scope:selectedScopeIds.value, outside:outside.value})
}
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
const matchingExceptions = computed(() => {
  const { q, filter } = filters.inbox
  if (filter && filter !== '推进异常') return []
  const query = q.trim().toLowerCase()
  if (!query) return exceptions.value
  return exceptions.value.filter(r => {
    const title = props.reader?.acs.find(c => c.id === r.clause)?.title
    const task = props.board.tasks.find(t => t.id === r.task)
    return [r.clause,title,r.reason,phaseNames[r.phase],task?.number,task?.title].join(' ').toLowerCase().includes(query)
  })
})
const matchingOthers = computed(() => {
  const { q, filter } = filters.inbox
  if (filter && filter !== '推进异常') return []
  const query = q.trim().toLowerCase()
  return otherExceptions.value.filter(({ task,item,title }) =>
    [title,task.title,task.number,item.clause,item.reason,item.status==='blocked'?'受阻':'未通过']
      .join(' ').toLowerCase().includes(query))
})
function groupOthers(items:typeof otherExceptions.value) {
  return blockerGroups(items, ({task,item}) => item.status==='blocked' && item.reason?.trim()
    ? JSON.stringify([task.scope?.spec,item.version,item.reason.trim()]) : undefined)
}
const otherGroups = computed(() => groupOthers(matchingOthers.value).map(group => ({
  ...group[0], ids:group.map(row => row.item.run),
})))
const exceptionCount = computed(() => runGroups(matchingExceptions.value).length + otherGroups.value.length)
const grouped = computed(() => agenda(props.board, todos.value).map((items,i) => ({
  title: nextGroups[i], items: items.filter(matchesInbox),
})))
const inboxOptions = computed(() => {
  const kinds = new Set<string>(todos.value.map(item => item.kind))
  if (decisions.value && (exceptions.value.length || otherExceptions.value.length)) kinds.add('推进异常')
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
  section.inbox = '全部工作'
  fold.delete('d' + title)
  await nextTick()
  const heading = toolbar.value?.parentElement?.querySelector<HTMLElement>(`[data-agenda="${title}"]`)
  heading?.focus({ preventScroll: true })
  heading?.scrollIntoView({ block: 'nearest' })
}
const historyRows = computed(() => processed(matchingTodos.value))
const pendingRows = computed(() => matchingTodos.value.filter(i => !i.done && i.kind !== '个人提醒' && i.kind !== '人工处理'))
const decisionTotal = computed(() => todos.value.filter(i => !i.done && i.kind !== '个人提醒' && i.kind !== '人工处理').length +
  runGroups(exceptions.value).length + groupOthers(otherExceptions.value).length)
const filteredTodos = computed(() => byAction.value ? grouped.value.flatMap(g => g.items) :
  done.value ? historyRows.value : pendingRows.value)
const shownGroups = computed(() => byAction.value ? grouped.value.filter(g => g.items.length) :
  [{title:section.inbox, items:filteredTodos.value}])
const inboxCounts = computed(() => {
  return [pendingRows.value.length + exceptionCount.value, grouped.value.reduce((n,g)=>n+g.items.length,0), matchingPlans.value.length, historyRows.value.length]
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
      ? filteredAcs.value.map((i) => i.outcome)
      : filteredTodos.value.map((i) => statusOf(i.done)),
)
const states = computed(() => (taskList.value ? stages : tab.value === 'scope' ? outcomes.filter(s => !['本期移出','待核实归属'].includes(s) || counts.value.includes(s) || s === scopeStatus.value) : ['待处理', '已处理']))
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
const visibleAcs = computed(() => filteredAcs.value.filter((i) => !scopeStatus.value || i.outcome === scopeStatus.value))
const outside = computed(() => {
  const visible = new Set(visibleAcs.value.map(({ c }) => c.id))
  return selected.value.filter(id => !visible.has(id))
})
const totals = computed(() => ({
  team: props.board.tasks.filter(t => !t.hidden && !t.unsynced && !isPrivatePlan(t) && (!props.project || t.projects.includes(props.project))).length,
  scope: spec.value && !props.reader ? undefined : validRows.value.length,
  inbox: decisionTotal.value,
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
    const key = kanban.value || !row.valid ? row.outcome :
      (!onlySelected.value && (filters.scope.filter || match)) || row.fr
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(row)
  }
  return [...groups].sort(([a, x], [b, y]) =>
    kanban.value
      ? outcomes.indexOf(a) - outcomes.indexOf(b)
      : Number(y.some(i => i.outcome === '受阻')) - Number(x.some(i => i.outcome === '受阻')),
  ).map(([fr, items]) => {
    const ids = items.filter(i => i.valid).map(({ c }) => c.id)
    const checked = ids.filter((id) => selectedIds.value.has(id)).length
    const all = !kanban.value && byRequirement.value.get(fr)
    return { fr, items, ids, checked, total: all ? all.length : 0, action:all ? recordLabel(all) : '',
      passed: all ? all.filter(x => x.outcome === '已通过').length : 0 }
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
  <div v-if="tab==='team' && local && board.specs.length" class="acb-line delivery-ledger">
    <b>查看执行记录</b>
    <SingleSelect v-model="spec" aria-label="执行记录所属规格" :options="board.specs.map(s=>({value:s.id,label:s.title}))" />
    <small>{{ reader?.version?.slice(0,12) }} · {{ delivery ? '本版 ' + runs.length + ' 条' : '等待核对' }}</small>
  </div>
  <ProgressList v-if="delivery && tab === 'team' && runs.length" :view="delivery" :reader="reader" :board="board"
    :runs="runs" :busy="busy" :can-write="canWrite" @progress="emit('progress', $event)" @open="emit('open', $event)" />
  <small v-if="local && tab==='team'">下方为{{project ? '当前工程' : '全部工程'}}的跨规格任务。打开任务可查看原规格的执行与证据。</small>
  <div v-if="tab === 'team' && !reviewing"  class="board-sections" role="group" aria-label="工作筛选">
    <button v-for="name in sections[tab]" :key="name" :aria-pressed="section[tab] === name"
      @click="selectSection(name)">{{ name }}</button>
    <small>{{ source === '个人计划' ? '仅自己可见的私人计划' : section.team === '我发起的' ? '由我创建，含本人处理的任务' : section.team === '我负责的' ? '当前负责人是我，私人计划另列' : '包括本人处理的任务，个人计划单列' }}</small>
  </div>
  <div v-if="tab === 'scope' && reader?.version" class="delivery-overview">
    <div class="delivery-summary">
      <small class="compact-spec">{{reader.title}} · {{reader.version.slice(0,12)}}</small>
      <strong>{{ allPassed }} / {{ validRows.length }} 条验收通过</strong>
      <small>本版 · {{ pendingVerification }} 条未验证<template v-if="scheduled.length"> · {{ scheduled.length }} 条正在推进</template>
        <template v-if="exceptions.length"> · {{ runGroups(exceptions).length }} 项异常涉及 {{exceptions.length}} 条</template>
      </small>
    </div>
    <div class="grow" />
    <template v-if="canStart">
      <button v-if="!versionAction" class="accent" @click="emit('progress',{action:'inspect',scope:fullScope})">查看本版范围</button>
      <button v-if="delivery?.config" class="accent" @click="emit('progress',{action:'configure',scope:fullScope})">执行设置</button>
      <Button size="lg" :disabled="!canAct || !validRows.length" @click="emit('progress',{action:'start',scope:fullScope})">
        <Bot />{{ versionAction==='处理异常' ? '处理本版异常' : versionAction==='恢复推进' ? '恢复本版推进' : versionAction ? '查看本版记录' : '让 Bot 推进本版' }}
      </Button>
    </template>
    <small v-else-if="!local">团队范围仅支持普通交办。切换到本机工作可按授权自动推进。</small>
    <small v-if="canStart && delivery" class="delivery-hint">
      <template v-if="validRows.length && allPassed === validRows.length">本版有效条款均已通过。可在执行记录中查看验收依据。</template>
      <template v-else-if="delivery.authorized && delivery.config">按授权自动写回并复验 ·
        {{ authorizedProjects }}
      </template>
      <template v-else>{{ delivery.config ? '执行授权已失效，需重新授权。' : '首次推进先核对工程、Bot 和写入范围。' }}</template>
      <template v-if="openFilters">整版范围包含筛选外的有效条款。仅处理部分时请勾选。</template>
    </small>
  </div>
  <div ref="toolbar"  class="acb-tools" :class="{ more: f.more }">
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
    <small v-if="tab === 'inbox'" class="inbox-identity"><CircleUserRound /> {{ person(board.actor) }} · {{ plans ? '仅自己可见' : '需要我决定' }}</small>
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
    <small v-if="tab !== 'scope' || !openFilters">{{ tab === 'scope' ? '当前显示 ' + visibleAcs.length + ' 条' : tab === 'team' ? '匹配 ' + visibleTasks.length + ' 项' : '' }}</small>
  </div>
  <div v-if="tab==='scope' && openFilters" class="acb-line delivery-filter">
    当前显示 {{ visibleAcs.length }} 条 · 本版有效 {{ validRows.length }} 条
    <button class="accent" @click="clearScopeFilters">清除筛选</button>
  </div>
  <ProgressList v-if="delivery && tab === 'inbox' && decisions && matchingExceptions.length" :view="delivery" :reader="reader"
    :board="board" :runs="matchingExceptions" :busy="busy" :can-write="canWrite" decisions
    @progress="emit('progress',$event)" @open="emit('open',$event)" />
  <section v-if="tab==='inbox' && decisions && matchingOthers.length" class="acb-box delivery-elsewhere">
    <b>其他规格或版本的异常 · {{ matchingOthers.length }} 条</b>
    <div v-for="{item,task,title,ids} in otherGroups" :key="item.run" class="acb-line">
      <span class="acb-badge" :data-stage="item.status==='blocked'?'受阻':'未通过'">{{item.status==='blocked'?'受阻':'未通过'}}</span>
      <button class="grow" @click="emit('progress',{action:'original',task:task.id,run:item.run,group:ids.length>1 ? ids : undefined})">
        <b>{{ ids.length>1 ? ids.length + ' 条' : item.clause }}　{{title}}</b><small>{{item.reason || task.title}}</small>
      </button>
      <button v-if="ids.length>1" class="accent" @click="emit('progress',{action:'original',task:task.id,run:item.run,group:ids})">处理同类受阻 {{ids.length}} 条</button>
      <template v-else>
        <button class="accent" @click="emit('open',task.id)">原任务 #{{task.number}}</button>
        <button class="accent" @click="emit('progress',{action:'original',task:task.id,run:item.run})">查看执行与证据</button>
      </template>
    </div>
  </section>
  <div v-if="!counts.filter(accept).length && !(tab === 'inbox' && decisions && exceptionCount)" class="acb-empty">
    <Inbox /><b>{{ emptyLabel }}</b>
    <div v-if="tab === 'inbox' && decisions && !inboxFiltered && ongoingGroups.length" class="acb-line">
      <Button v-for="g in ongoingGroups" :key="g.title" variant="outline" size="sm" @click="showOngoing(g.title)">
        查看{{ g.title }}的 {{ g.items.length }} 项
      </Button>
    </div>
    <span v-if="plans && !tasks.length">从需求与验收或规格阅读页选择「建个人计划」。</span>
    <span v-if="tab === 'team' && !board.tasks.length">从需求与验收选择验收条款，或直接交办工程维护。</span>
  </div>
  <div v-else-if="counts.filter(accept).length" class="acb-table" :class="{ kanban }">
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
                <small v-if="t.scope && board.specs.length>1">{{specTitle(t.scope.spec)}}</small>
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
        <span>需求 / 验收条件</span><span>验收结果</span><span>当前进展</span><span>工作与证据</span><span>操作</span>
      </div>
      <section
        v-for="{ fr, items, ids, checked, passed, total, action } in acGroups"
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
                <progress aria-hidden="true" :value="passed" :max="total" />{{ passed }}/{{ total }} 已通过
              </template>
              <span v-if="total !== items.length">当前显示 {{ items.length }} 条</span>
            </small>
          </button>
          <div v-if="total && canStart" class="delivery-actions">
            <button v-if="!action" class="accent" :aria-label="'查看 ' + fr + ' 全部 ' + total + ' 条范围'" @click="emit('progress',{action:'inspect',scope:requirementScope(fr)})">查看全部 {{ total }} 条</button>
            <Button variant="outline" :aria-label="(action || '推进此需求') + ' ' + fr + ' 全部 ' + total + ' 条'" :disabled="!canAct"
              @click="emit('progress',{action:'start',scope:requirementScope(fr)})"><Bot />{{action || '推进此需求'}}</Button>
          </div>
        </div>
        <template v-if="!clauseFold.has(fr)">
          <div v-for="{ c, work, outcome, valid, step, reason, run } in items" :key="c.id" class="acb-grid acb-ac acb-row" :class="{ 'is-selected': selectedIds.has(c.id) }">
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
            <span><b class="acb-badge" :data-stage="outcome">{{ outcome }}</b></span>
            <span class="delivery-step">{{ step }}<small v-if="reason && reason !== step" :title="reason">{{ reason }}</small></span>
            <span class="acb-linked">
              <button v-if="run" class="accent" @click="emit('progress',{action:'history',runs:[run.id]})">执行记录 · {{ run.evidence.length }} 项证据</button>
              <button v-else-if="work.length === 1" class="accent" @click="emit('open',work[0].id)">查看 {{work[0].originLink?.title}} #{{work[0].number}}</button>
              <button v-else-if="work.length" class="accent" @click="emit('clause',c.id)">查看 {{ work.length }} 项</button>
              <template v-else>—</template>
              <small v-if="!run && work.length">{{ resultSummary(work) }} {{ coverageLabel(work,c.id) }}</small>
            </span>
            <div class="delivery-actions">
              <button v-if="canStart && valid && !run" class="accent" :disabled="!canAct"
                :aria-label="'让 Bot 推进 ' + c.id" @click="emit('progress',{action:'start',scope:selectedScope([c.id])})">
                {{ work.length ? '让 Bot 续办' : '让 Bot 推进' }}
              </button>
              <button v-else-if="run" class="accent" @click="emit('progress',{action:'history',runs:[run.id]})">{{needsDecision(run) ? '处理异常' : '查看详情'}}</button>
              <ClauseActions v-if="canWrite && valid" :label="c.id" @choose="emit('single', $event, c.id)" />
            </div>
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
  <div v-if="tab === 'scope' && canWrite && selected.length" class="acb-selected" role="group" aria-label="批量操作">
    <div class="acb-selection-info">
      <span role="status">
        <b class="acb-line"><ListChecks />已选 {{ selected.length }} 条</b>
        <span :title="selected.join('、')">{{ selected.slice(0, 3).join('、') }}{{ selected.length > 3 ? '…' : '' }}</span>
        <span v-if="outside.length" :title="outside.join('、')">筛选外 {{ outside.length }} 条</span>
        <span>关联工作 {{ related }} 项</span>
      </span>
      <Button variant="ghost" class="accent" @click="reviewSelection">{{ onlySelected ? '返回筛选' : '查看已选' }}</Button>
      <Button variant="ghost" @click="selected = []">清空</Button>
    </div>
    <div class="acb-selection-actions">
      <Button v-if="canStart" :disabled="!canAct" @click="startSelected"><Bot />{{batchAction || '推进所选'}} {{ selected.length }} 条</Button>
      <Button v-else :disabled="busy" @click="emit('compose','交办任务')">只读交办</Button>
      <ClauseActions label="批量" extra @choose="emit('compose',$event)" />
    </div>
  </div>
  </TabsContent>
</template>
