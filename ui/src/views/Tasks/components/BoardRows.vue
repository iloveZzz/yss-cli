<script lang="ts">
// Only keep the current return trip in memory. A permission change discards it.
let previousView: { identity: string; restore: string } | undefined
</script>
<script setup lang="ts">
import ExecutionLink from './ExecutionLink.vue'
import { projectWiki } from '@/router/project-navigation'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { computed, ref, reactive, watch, nextTick } from 'vue'
import {
  Bot, ListChecks, CircleUserRound, Plus, X,
  List,
  Columns3,
  FolderTree,
  Search,
  ChevronRight,
  ChevronDown,
  Layers,
  ListFilter,
  UserRoundPlus,
  CheckCircle2, CircleStop, CircleX, TriangleAlert,
  CircleDot,
  Clock,
  CircleDashed,
  FileQuestion, FileText,
  Inbox,
  SlidersHorizontal,
} from '@lucide/vue'
import { editionActions, editionState, precheckLabels, supplements } from '../schemas/acceptance'
import AcceptanceResults from './AcceptanceResults.vue'
import { currentRequirements } from '../schemas/requirements'
import EditionContext from './EditionContext.vue'
import ProgressAction from './ProgressAction.vue'
import RequirementWorkspace from './RequirementWorkspace.vue'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { TabsContent } from '@/components/ui/tabs'
import SingleSelect from '@/components/SingleSelect.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { isPrivatePlan, workStatus, type BoardSnapshot, type Work } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { activeManualWork, precheckWindow } from '@yss/protocol/acceptance-board'
import InboxRow from './InboxRow.vue'
import type { ProgressView } from '@yss/protocol/board-progress'
import { blockerGroups, canAdvance, currentReceipt, takeover, isActive, latestRuns, needsDecision, outcomeRows, phaseName, runGroups, selectedScope, type ProgressIntent } from '../schemas/delivery'
import ProgressList from './ProgressList.vue'
import { choices, person, executor, progress, stages, hierarchy, inbox, processed, agenda, nextGroups, match, type Todo } from '../schemas/board'
const props = defineProps<{
  delivery?: ProgressView
  loadingProgress?: boolean
  local: boolean
  savedView?: {identity:string;restore:string}; board: BoardSnapshot; reader?: Reader; view: string; project: string; busy: boolean }>()
const emit = defineEmits<{ projectChange:[project:string]; progress: [intent: ProgressIntent]; open: [id: string, target?: string]; clause: [id: string]; source:[id:string,clause:string,fact?:string,section?:string]; remind: [t: Work]; compose: [mode: string]; single: [mode: string, clause: string] }>()
const selected = defineModel<string[]>('selected', { required: true })
const spec = defineModel<string>('spec', { required: true })
const tab = computed(() => (props.view === 'scope' ? 'scope' : props.view === 'inbox' ? 'inbox' : 'team'))
const initial = (mode: string) => ({ mode, q: '', status: '', filter: '', more: false })
const runs = computed(() => [...latestRuns(props.delivery?.runs ?? []).values()])
const first = computed(() => precheckWindow(props.board.prechecks?.slice(-20) ?? []))
const latest = computed(() => props.board.prechecks?.at(-1))
const scheduled = computed(() => runs.value.filter(r => isActive(r) && r.phase !== 'queued'))
const canWrite = computed(() => props.board.members.some(m => m.id === props.board.actor && m.roles.includes('manage')))
const canStart = computed(() => props.local && canWrite.value && !!props.delivery)
const preparation = computed(() => props.delivery?.preparation)
const retained = computed(() => preparation.value?.awaitingReceiver?.map(i => i.clause) ?? [])
const legacy = computed(() => preparation.value?.clauses.filter(id => !retained.value.includes(id)) ?? [])
const readerMissing = computed(() => !!spec.value && !props.reader)
const progressMissing = computed(() => readerMissing.value || (!!props.reader?.version && props.local && !props.delivery))
const router = useRouter()
const route = useRoute()
const workspace = ref<InstanceType<typeof RequirementWorkspace>>()
const resultList = ref<InstanceType<typeof AcceptanceResults>>()
const browsing = ref(true)
const resultGroup = ref('')
const resultClause = ref('')
function forwardProgress(intent:ProgressIntent) {
  // Keep the current requirement mounted when its first run enables the edition overview.
  if (workspace.value && (intent.action==='auto' || intent.action==='recheck')) browsing.value=true
  emit('progress',intent)
}
async function showRequirements(id?:string) {
  const anchor = resultList.value?.currentClause()
  browsing.value=true
  await nextTick()
  if (id) workspace.value?.locate(id)
  else workspace.value?.openList(anchor)
}
function showOverview() {
  browsing.value=false
  void nextTick(()=> {
    const row=root.value?.querySelector<HTMLElement>('[data-result-id][aria-expanded=true]')
    ;(row ?? root.value?.querySelector<HTMLElement>('.results [aria-pressed=true]'))?.focus()
  })
}
async function switchTab(view: 'team' | 'scope', id?:string) {
  await router.push({ query: { ...route.query, view, work: undefined, request: undefined } })
  await nextTick()
  if (id) await showRequirements(id)
  else root.value?.closest('.task-page')?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.focus()
}
const exceptions = computed(() => canStart.value ? runs.value.filter(needsDecision) : [])
const specTitle = (id?: string) => props.board.specs.find(s => s.id===id)?.title || '原规格'
const otherPreparations = computed(() => canStart.value ? props.delivery?.otherPreparations ?? [] : [])
const availableSpecs = computed(() => props.local && tab.value === 'scope' && props.project
  ? props.board.specs.filter(s => s.project === props.project) : props.board.specs)
const specOptions = computed(() => availableSpecs.value.map(s => {
  const count = s.id===spec.value ? retained.value.length : otherPreparations.value.find(p=>p.spec===s.id)?.retained
  return { value:s.id, label:s.title, description:count ? '已保留 '+count+' 条 · 未派发' : undefined }
}))
// Other specifications expose compact task receipts. Load their full evidence only when requested.
const otherExceptions = computed(() => {
  if (!props.local || !canWrite.value) return []
  const seen = new Set(runs.value.map(r => r.id))
  return props.board.tasks.flatMap(task => {
    if (task.hidden || task.unsynced || task.deliveryHistory || !task.scope || isPrivatePlan(task)) return []
    if (task.scope.spec === props.reader?.specId) return []
    const title = specTitle(task.scope.spec)
    return (task.delivery ?? []).flatMap(item => {
      if (!currentReceipt(task,item.version,props.reader) || seen.has(item.run) || !('needsDecision' in item && item.needsDecision) || !['blocked','failed'].includes(item.status)) return []
      seen.add(item.run)
      return [{task,item,title}]
    })
  })
})
const sections = {
  inbox: ['待我决定', '我的工作', '个人计划', '已处理'],
  team: ['全部任务', '我负责的', '我发起的'],
  scope: [],
}
const section = reactive({ inbox: '待我决定', team: '全部任务', scope: '全部需求' })
const byAction = computed(() => section.inbox === '我的工作')
const decisions = computed(() => section.inbox === '待我决定')
const inboxIcons = [Clock, ListChecks, Inbox, CircleStop]
const done = computed(() => section.inbox === '已处理')
const plans = computed(() => tab.value === 'inbox' && section.inbox === '个人计划')
async function selectDecisions() {
  section.inbox='待我决定'
  Object.assign(filters.inbox,initial('列表'))
  await router.push({query:{...route.query,view:'inbox',work:undefined,request:undefined}})
}
function selectSection(name: string) {
  if (section[tab.value] === name) return
  section[tab.value] = name
  inboxSearch.value = false
  if (tab.value === 'team') {
    if (source.value === '个人计划') source.value = ''
    filters.team.filter = ''
  } else {
    Object.assign(filters.inbox,initial('列表'))
  }
}
watch(tab, value => {
  if (value === 'inbox') {
    section.inbox = '待我决定'
    inboxSearch.value = false
    Object.assign(filters.inbox,initial('列表'))
  }
})
const taskList = computed(() => plans.value || tab.value === 'team')
const filters = reactive({ plans: initial('层级'), team: initial('层级'), scope: initial('列表'), inbox: initial('列表') })
const f = computed(() => filters[plans.value ? 'plans' : tab.value])
const root = ref<HTMLElement>()
const toolbar = ref<HTMLElement>()
const scroller = () => root.value?.closest<HTMLElement>('.workbench-scroll')
const expanded = ref<string[]>([])
const showWork = ref(!!route.query.work || !!route.query.request)
watch(() => props.project, (id) => {
  if (tab.value==='team' && id) showWork.value = true
})
const hasEdition = computed(() => props.local && !!spec.value)
const editionView = computed(() => tab.value === 'team' && hasEdition.value && !showWork.value)
const projectOptions = computed(() => [{value:'',label:'全部工程'}, ...props.board.projects.map(p=>({value:p.id,label:p.name}))])
const source = ref('')
const group = ref('按交付任务')
const fold = reactive(new Set<string>())
watch(() => [props.reader?.specId,props.reader?.version] as const, (next,prev) => {
  if (next[0] === prev[0] && next[1] === prev[1]) return
  expanded.value = []
  browsing.value=true
  resultGroup.value=''
  resultClause.value=''
  Object.assign(filters.scope,initial('列表'))
})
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
          top: scroller()?.scrollTop ?? 0, expanded:expanded.value,
          tab: tab.value, browsing:browsing.value, resultGroup:resultGroup.value, resultClause:resultClause.value,
          filters, section,
          selected: selected.value,
          spec: spec.value,
          version: props.reader?.version,
          source: source.value,
          group: group.value, showWork:showWork.value,
          fold: [...fold],
        }),
      }
}
onBeforeRouteLeave((to) => {
  previousView = ['/bots', '/specs/', '/repositories', '/projects/'].some((path) => to.path.startsWith(path))
    ? rememberView() : undefined
})
if (props.savedView) previousView = props.savedView
const restore = previousView?.identity === accessKey() ? JSON.parse(previousView.restore) : undefined
previousView = undefined
if (restore) {
  Object.assign(filters, restore.filters)
  Object.assign(section, restore.section)
  showWork.value = !!restore.showWork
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
        Object.assign(filters.scope, restore.filters.scope)
        browsing.value=restore.browsing!==false
        resultGroup.value=restore.resultGroup ?? ''
        resultClause.value=restore.resultClause ?? ''
        expanded.value = restore.expanded ?? []
        if (tab.value === restore.tab) void nextTick(() => scroller()?.scrollTo(0, restore.top))
      })
    },
    { immediate: !!props.reader, once: true },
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
const acs = computed(() => outcomeRows(props.reader ? progress([...props.board.tasks,...(props.board.related ?? [])], props.reader,props.board.actor) : [], runs.value, props.delivery?.inspection))
const requirementCount = computed(() => props.reader ? currentRequirements(props.reader).length : 0)
const validRows = computed(() => acs.value.filter(row => row.valid))
const labels = computed(() => precheckLabels(validRows.value,props.delivery))
const planOptions = computed(() => validRows.value.map(({c})=>({value:c.id,label:c.id+' '+c.title,description:c.frRefs?.join(' · ')})))
const results = computed(() => new Map(validRows.value.map(row=>[row.c.id,row.outcome])))
const allPassed = computed(() => validRows.value.filter(row => row.outcome === '已通过').length)
const manual = computed(() => {
  const rows = validRows.value
  return teamTasksForVersion.value.flatMap(task => {
    const assigned = rows.filter(row => row.work.some(w => w.id === task.id) &&
      !(row.run?.task === task.id || task.delivery?.some(d => d.clause === row.c.id)))
    if (!assigned.length) return []
    return [{ task, assigned, ids: assigned.filter(r => canAdvance(r.run)).map(r => r.c.id) }]
  })
})
const teamTasksForVersion = computed(() => props.board.tasks.filter(task =>
  !task.hidden && !task.unsynced && !task.deliveryHistory && task.scope && task.scope.spec === props.reader?.specId &&
  task.scope.version === props.reader.version && !isPrivatePlan(task) && activeManualWork(task)))
function takeOver(ids:string[]) {
  emit('progress',takeover(ids,selected.value))
}
const edition = computed(() => props.delivery ? editionActions(validRows.value, props.delivery) : undefined)
const hasOverview = computed(() => !!(props.local && props.delivery && props.reader && validRows.value.length &&
  (edition.value?.runs.length || (!props.delivery.rechecks?.length && !props.delivery.reviews?.length && supplements(props.reader,validRows.value).size))))
const overview = computed(() => hasOverview.value && !browsing.value && !selected.value.length)
const focused = computed(() => tab.value==='scope' && !overview.value)
const visibleRetained = computed(() => {
  if (!focused.value) return retained.value
  const visible = new Set(workspace.value?.focusRows.map(row=>row.c.id))
  return retained.value.filter(id=>visible.has(id))
})
const primary = computed(() => {
  if (focused.value) return
  const general = edition.value?.primary
  // The visible group owns its preview. Never promote another group's action here.
  if (tab.value==='scope' && overview.value && general?.intent.action==='renew') return
  return general
})
const decisionCount = computed(()=>runGroups(exceptions.value).length)
const statusMessage = computed(()=> {
  if (!runs.value.length && retained.value.length) return ''
  const reviewed = validRows.value.filter(r => r.reviewed).length
  const pending = props.delivery?.inspection?.filter(i => i.reviewAvailable).length
  if (!runs.value.length && pending) return '工程实测待复核 '+pending+' 条'
  const experience = validRows.value.filter(r => r.experience)
  if (!runs.value.length && experience.length) {
    const open = experience.filter(r => !r.experience?.recorded).length
    return open ? '实测已采信 · 待体验 '+open+' 条' : '已记体验反馈 · 尚未签收'
  }
  return editionState(edition.value?.runs ?? [],validRows.value.length,reviewed)
})
const todos = computed(() => inbox(props.board))
const inboxNumber = computed(() => {
  const term = filters.inbox.q.trim()
  return /^#?\d+$/.test(term) ? Number(term.replace('#', '')) : undefined
})
function matchesInbox(item: Todo) {
  const { q, filter } = filters.inbox
  if (filter && filter !== item.kind) return false
  if (inboxNumber.value !== undefined) return item.task.number === inboxNumber.value
  const query = q.trim()
  return !query || match(item.task, query, props.board) || item.label.includes(query) || item.kind.includes(query)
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
    if (inboxNumber.value !== undefined) return task?.number === inboxNumber.value
    return [r.clause,title,r.reason,phaseName(r),task?.number,task?.title].join(' ').toLowerCase().includes(query)
  })
})
const matchingOthers = computed(() => {
  const { q, filter } = filters.inbox
  if (filter && filter !== '推进异常') return []
  if (inboxNumber.value !== undefined) return otherExceptions.value.filter(({ task }) => task.number === inboxNumber.value)
  const query = q.trim().toLowerCase()
  return otherExceptions.value.filter(({ task,item,title }) =>
    [title,task.title,task.number,item.clause,item.reason,item.status==='blocked'?'受阻':'未通过']
      .join(' ').toLowerCase().includes(query))
})
const exceptionCount = computed(() => runGroups(matchingExceptions.value).length + matchingOthers.value.length)
const agendaItems = computed(() => agenda(props.board, todos.value))
const isDecision = (i:Todo) => !i.done && (!!i.request || i.kind === '核实交接' || i.kind === '范围核实')
const grouped = computed(() => agendaItems.value.map((items,i) => ({
  title: nextGroups[i], items: items.filter(matchesInbox),
})))
const inboxOptions = computed(() => {
  const items = decisions.value ? todos.value.filter(isDecision) : done.value ? todos.value.filter(item=>item.done) : agendaItems.value.flat()
  const kinds = new Set<string>(items.map(item => item.kind))
  if (decisions.value && (exceptions.value.length || otherExceptions.value.length)) kinds.add('推进异常')
  const options = [{ value: '', label: '全部类型' }, ...choices([...kinds])]
  const active = filters.inbox.filter
  // A resumed task may have been the last match. Keep the active filter visible.
  if (active && !kinds.has(active)) options.push({ value: active, label: active + '（0）' })
  return options
})
const inboxSearch = ref(false)
const inboxSize = computed(() => Number(inboxCounts.value[sections.inbox.indexOf(section.inbox)]))
const hasInboxSearch = computed(() => inboxSearch.value || !!f.value.q || !!f.value.filter || inboxSize.value > 4)
function toggleSearch() {
  inboxSearch.value = !inboxSearch.value
  if (inboxSearch.value) void nextTick(() => toolbar.value?.querySelector('input')?.focus())
}
const inboxFiltered = computed(() => tab.value === 'inbox' && !!(f.value.filter || f.value.q))
watch(() => [f.value.q, f.value.status, f.value.filter, source.value, props.project, section.team], () => {
  // A previously folded result group must not hide fresh matches.
  for (const id of fold) if (/^(tasks:|agenda:|plans:)/.test(id)) fold.delete(id)
})
const teamFiltered = computed(() => tab.value === 'team' && !!(f.value.q || f.value.filter || f.value.status ||
  source.value || props.project || section.team !== '全部任务'))
function clearWorkFilters() {
  f.value.q = f.value.filter = f.value.status = ''
  if (tab.value === 'team') {
    section.team = '全部任务'
    source.value = ''
    if (props.project) emit('projectChange','')
  }
  void nextTick(() => toolbar.value?.querySelector('input')?.focus())
}
const ongoingGroups = computed(() => grouped.value.slice(1, 3).filter(g => g.items.length))
async function showOngoing(title: string) {
  selectSection('我的工作')
  fold.delete('agenda:' + title)
  await nextTick()
  const heading = root.value?.querySelector<HTMLElement>(`[data-agenda="${title}"]`)
  heading?.focus({ preventScroll: true })
  heading?.scrollIntoView({ block: 'nearest' })
}
const historyRows = computed(() => processed(matchingTodos.value))
const pendingRows = computed(() => matchingTodos.value.filter(isDecision))
const decisionTotal = computed(() => todos.value.filter(isDecision).length +
  runGroups(exceptions.value).length + otherExceptions.value.length)
const filteredTodos = computed(() => byAction.value ? grouped.value.flatMap(g => g.items) :
  done.value ? historyRows.value : pendingRows.value)
const shownGroups = computed(() => {
  const groups = byAction.value ? grouped.value.filter(g=>g.items.length) : [{title:section.inbox,items:filteredTodos.value}]
  // Fold only visible, non-actionable waits from one original assignment.
  // Searching, decisions and personal tasks always keep their own rows.
  const waiting = new Map(runs.value.filter(r=>r.batch && r.config?.verificationOnly && !r.precheckHold &&
    !needsDecision(r) && !r.evidence.at(-1)?.experience &&
    (r.blocker==='evidence' || r.testUpdate==='unknown' && r.gap) && !r.gapUpdate).map(r=>[r.task,r]))
  return groups.map(g=>({...g, rows:blockerGroups(g.items,({task,request})=>{
    if (!byAction.value || g.title!==nextGroups[2] || filters.inbox.q.trim() || request ||
        task.personal || task.blocked || task.delivery?.length!==1) return
    const r=waiting.get(task.id)
    if (r && task.delivery[0].run===r.id && task.delivery[0].status==='blocked')
      return JSON.stringify([r.batch,r.gap,task.scope?.primary,task.executor,task.channel])
  })}))
})
const inboxCounts = computed(() => [
  progressMissing.value ? '—' : decisionTotal.value, agendaItems.value.flat().length, personalPlans.value.length, processed(todos.value).length,
])
const emptyLabel = computed(() => {
  if (tab.value === 'scope' && !spec.value) return '尚无可读规格'
  if (tab.value === 'team' && !teamTasks.value.length && section.team === '全部任务' && !source.value) return '还没有交付任务'
  if (tab.value === 'inbox' && !f.value.q && !f.value.filter && !f.value.status)
    return plans.value ? '还没有个人计划' : byAction.value ? '暂无工作' : done.value ? '暂无已处理事项' : progressMissing.value ? '待核实本版执行记录' : '暂无待决定事项'
  return '没有匹配项'
})
const statusOf = (done: boolean) => (done ? '已处理' : '待处理')
const counts = computed(() => taskList.value ? filtered.value.map(t => t.stage) : filteredTodos.value.map(i => statusOf(i.done)))
const states = computed(() => taskList.value ? stages : ['待处理', '已处理'])
const icons = [CircleDashed, CircleDot, Clock, FileQuestion, CircleStop]
function workIcon(t: Work) {
  if (t.stage !== '已结束') return icons[stages.indexOf(t.stage)]
  return t.result === '成功' ? CheckCircle2 : t.result === '未达成' ? TriangleAlert : t.result === '取消' ? CircleX : CircleStop
}
const activeStatus = computed(() => f.value.status)
const accept = (s: string) => !activeStatus.value || activeStatus.value === s
function filterStatus(status: string) {
  f.value.status = f.value.status === status ? '' : status
}
const visibleTasks = computed(() => filtered.value.filter((t) => accept(t.stage)))
const totals = computed(() => ({
  team: progressMissing.value ? undefined : scheduled.value.length,
  scope: props.reader ? requirementCount.value : undefined,
  inbox: progressMissing.value ? undefined : decisionTotal.value,
}))
defineExpose({totals,rememberView, activeRequirement:computed(()=>workspace.value?.activeRequirement), outsideIds: () => workspace.value?.outsideIds() ?? [],
  showFinding: (run:string, counter:boolean) => resultList.value?.showFinding(run,counter),
  locate: (id:string) => showRequirements(id), showClause: (id:string) => switchTab('scope',id)})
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
  const result = hierarchy(tasks.value, visibleTasks.value, teamFiltered.value ? new Set() : fold, tree)
  const groups = new Map<string, {key:string;title:string;items:typeof result}>()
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
              ? t.scope ? [specTitle(t.scope.spec), t.scope.primary || '待归属', t.scope.version.slice(0,8)].join(' · ') : '待归属'
              : props.board.specs.find((s) => s.id === t.scope?.spec)?.title || (t.personal ? '个人计划' : '工程维护')
    const key = JSON.stringify(kanban.value ? ['kanban',title] :
      grouping==='按交付任务' || grouping==='按规格与需求' ? [grouping,t.scope?.spec,t.scope?.version,title] : [grouping,title])
    if (!groups.has(key)) groups.set(key, {key,title,items:[]})
    groups.get(key)!.items.push(item)
  }
  return [...groups.values()].sort((a,b) => (kanban.value ? states.value.indexOf(a.title) - states.value.indexOf(b.title) : 0))
})
const options = computed(() =>
  tab.value === 'team'
    ? [
        { value: '', label: '全部负责人' },
        ...[...new Set(tasks.value.map((t) => t.owner))].map((value) => ({ value, label: person(value) })),
      ]
    : inboxOptions.value,
)
const hint = computed(() => plans.value ? '搜个人计划或编号' : ({ team: '搜任务、编号或技能', scope: '搜需求、验收或编号', inbox: '搜待办、任务或编号' })[tab.value])
const rowNumber = (id: string) => props.board.tasks.find((t) => t.id === id)?.number
</script>
<template>
  <TabsContent :key="tab" :value="tab" class="acb-panel" :tabindex="-1">
  <div ref="root" class="board-body">
  <div v-if="tab==='team' && hasEdition" class="board-sections" role="group" aria-label="记录范围">
    <button :aria-pressed="!showWork" @click="showWork=false"><Bot />本版进展</button>
    <button :aria-pressed="showWork" @click="showWork=true"><List />全部工作</button>
  </div>
  <details v-if="tab==='team' && local && board.prechecks" class="first-checks">
    <summary v-if="first.size">本机最近 {{ first.size }} 批预验收 · <span>首轮有结论 {{ first.complete }}/{{ first.size }}（{{ Math.round(100*first.complete/first.size) }}%）</span> · <span>60 秒内 {{ first.within }} 批</span></summary>
    <summary v-else>本机预验收 · 等待首批任务</summary>
    <div v-if="latest">最近一批 {{ latest.clauses }} 条 · <span>{{ latest.elapsedMs===undefined ? '首轮结论未齐' : '首轮用时 '+latest.elapsedMs/1000+' 秒' }}</span> · <span>{{ latest.assistants===undefined ? '助手启动记录待核实' : '助手启动 '+latest.assistants+' 次' }}</span> · <span>追加补验 {{ latest.extra }} 次</span></div>
    <div v-if="first.size>1">助手启动超过一次 {{ first.multiple }} 批 · 累计补验 {{ first.extra }} 次<span v-if="first.unknown"> · {{ first.unknown }} 批启动记录待核实</span></div>
    <div v-if="first.size>=20">P90 {{ first.p90===undefined ? '暂无足够有效结论' : (first.p90/1000).toFixed(2)+' 秒' }}</div>
    <div v-else>满 20 批后显示 P90 耗时。</div>
    <div>同次交办只计一批，含排队时间。实测齐备待指定体验计入完成，缺证和中断留在总数中。续办沿用原记录。</div>
  </details>
  <div v-if="tab === 'inbox'" class="board-sections inbox-sections" role="group" aria-label="我的事项">
    <button v-for="(name, index) in sections.inbox" :key="name" :aria-pressed="section.inbox === name"
      :aria-label="name" :aria-description="inboxCounts[index] + ' 项'" @click="selectSection(name)">
      <component :is="inboxIcons[index]" />{{ name }}<b>{{ inboxCounts[index] }}</b>
    </button>
    <button v-if="inboxSize>0 && inboxSize<=4 && !inboxFiltered"
      class="toggle-search" aria-label="搜索与筛选" title="搜索与筛选" :aria-expanded="inboxSearch" @click="toggleSearch"><Search /></button>
  </div>
  <header v-if="availableSpecs.length && (tab==='scope' || editionView)" class="edition">
    <div class="edition-source">
      <div class="acb-line edition-title">
        <div class="spec-heading">
          <FileText aria-hidden="true" />
          <SingleSelect v-if="availableSpecs.length>1 || !spec" v-model="spec" aria-label="规格" placeholder="选择规格"
            :title="spec ? specTitle(spec) : '选择规格'" :options="specOptions" content-class="task-spec-options" />
          <h2 v-else>{{ reader?.title || availableSpecs[0].title }}</h2>
        </div>
      </div>
      <EditionContext v-if="reader?.version" :version="reader.version" :project="reader.projectId" :count="requirementCount" :view="local ? delivery : undefined" />
    </div>
    <ProgressAction v-if="canStart && primary && validRows.length && !selected.length"
      :action="primary" :busy="busy" @progress="forwardProgress" />
    <div v-if="reader?.version && (!focused || loadingProgress || !delivery || visibleRetained.length)" class="acb-line summaryline" role="status">
      <LoadingIndicator v-if="loadingProgress" active label="正在核对本版进度…" />
      <template v-else-if="local && delivery && validRows.length">
        <b v-if="!focused && statusMessage">{{statusMessage}}</b>
        <ProgressAction v-if="!focused && canStart && edition?.pause" :action="edition.pause" :busy="busy" @progress="emit('progress',$event)" />
        <button v-if="visibleRetained.length && canWrite" class="accent" title="查看范围或撤回"
          @click="emit('progress',{action:'prepare',scope:selectedScope(visibleRetained)})">已保留 {{visibleRetained.length}} 条 · 未派发<ChevronRight /></button>
        <span v-else-if="!focused && retained.length">本版已保留 {{retained.length}} 条 · 未派发</span>
        <template v-if="!focused">
        <span v-if="manual.length">人工任务 {{manual.length}} 项</span>
        <span v-if="decisionCount && overview && tab==='scope'">{{decisionCount}} 组 · 涉及 {{exceptions.length}} 条</span>
        <button v-else-if="decisionCount" class="accent" @click="selectDecisions">{{decisionCount}} 组待决定 · {{exceptions.length}} 条<ChevronRight /></button>
        <span v-if="validRows.length!==acs.length">另有 {{acs.length-validRows.length}} 条移出或待核实</span>
        <strong><progress aria-label="已通过的有效验收条件" :value="allPassed" :max="validRows.length" /> {{allPassed}} / {{validRows.length}} 条条件通过</strong>
        </template>
      </template>
      <span v-else-if="!validRows.length">本版暂无有效验收条件</span>
      <span v-else>{{validRows.length}} 条有效验收条件{{local ? ' · 执行进度待核实' : ' · 团队或历史版本'}}</span>
    </div>
  </header>
  <template v-if="tab==='scope' && !loadingProgress">
    <AcceptanceResults v-if="reader && overview" ref="resultList" v-model="resultGroup" v-model:clause="resultClause"
      :reader="reader" :entries="validRows" :labels="labels" :can-write="canWrite" :busy="busy"
      @source="(id,clause,fact)=>emit('source',id,clause,fact)"
      @progress="emit('progress',$event)" @show-requirements="showRequirements" />
    <template v-else-if="reader">
    <button v-if="hasOverview" class="back-overview" :disabled="!!selected.length" @click="showOverview"><ListFilter />按原因查看</button>
    <RequirementWorkspace ref="workspace" :board="board" :reader="reader" :entries="acs" :delivery="delivery" :busy="busy" :labels="labels"
      :can-write="canWrite" :local="local" v-model:query="filters.scope.q" v-model:status="filters.scope.status"
      v-model:current="filters.scope.filter" v-model:selected="selected" v-model:expanded="expanded"
      @open="(id, target) => emit('open',id,target)" @progress="forwardProgress" @clause="emit('clause',$event)"
      @source="(id,clause,fact,section)=>emit('source',id,clause,fact,section)"
      @records="showWork=false; switchTab('team')" @compose="emit('compose',$event)" @single="(mode,id)=>emit('single',mode,id)" />
    </template>
    <div v-else class="acb-empty">
      <ListChecks /><b>{{ spec ? '正在核实规格与版本' : availableSpecs.length ? '请选择一份规格' : '尚无可读规格' }}</b>
      <Button v-if="local && !spec && !availableSpecs.length" variant="outline"
        @click="router.push(project ? projectWiki(project) : '/wiki')">从知识库查找变更依据</Button>
      <Button variant="outline" @click="switchTab('team')">已有工作与交办</Button>
    </div>
  </template>
  <template v-else-if="tab!=='scope'">
  <template v-if="editionView && reader && delivery">
    <Collapsible v-if="legacy.length || otherPreparations.length" class="prior">
      <CollapsibleTrigger>其他规格与历史准备 · 只读<ChevronDown /></CollapsibleTrigger>
      <CollapsibleContent>
        <p v-if="legacy.length">{{specTitle(spec)}} · {{legacy.join('、')}}</p>
        <p v-for="item in otherPreparations" :key="item.spec">{{specTitle(item.spec)}} · {{item.count}} 条<template v-if="item.retained">，其中 {{item.retained}} 条保留待验</template></p>
      </CollapsibleContent>
    </Collapsible>
    <ProgressList v-if="runs.length"  :results="results" :view="delivery" :reader="reader" :board="board" :runs="runs" :busy="busy" :can-write="canWrite"
      @progress="emit('progress', $event)" @open="emit('open', $event)" @locate="switchTab('scope',$event)" />
    <div v-else class="edition-empty">
      <Bot /><b>本版暂无 Bot 记录</b>
      <Button variant="outline" @click="switchTab('scope')">选择需求<ChevronRight /></Button>
    </div>
    <section v-if="manual.length" class="manual">
      <h3><CircleUserRound /> 人工跟进 <small>本版 {{ manual.length }} 项</small></h3>
      <div v-for="{task,assigned,ids} in manual" :key="task.id" class="manual-row acb-line">
        <div class="grow">
          <button :data-work="task.id" @click="emit('open', task.id)"><b>#{{ task.number }}　{{ task.title }}</b></button>
          <small>{{ person(task.owner) }} · {{ assigned.map(row=>row.c.id).join('、') }}</small>
        </div>
        <Button v-if="canWrite && ids.length && task.owner===board.actor" variant="outline" :disabled="busy"
          @click="delivery.receiver===null ? emit('progress',{action:'channel'}) : takeOver(ids)">{{delivery.receiver===null ? '配置验收频道' : '交给助手验收'}}</Button>
        <Button v-else variant="ghost" @click="emit('open',task.id)">查看原任务</Button>
      </div>
    </section>
  </template>
  <div v-else-if="editionView" class="edition-empty" role="status">本版执行进度待核实</div>
  <template v-else>
  <div v-if="tab === 'team'"  class="board-sections" role="group" aria-label="工作筛选">
    <button v-for="name in sections[tab]" :key="name" :aria-pressed="section[tab] === name"
      @click="selectSection(name)">{{ name }}</button>
    <small v-if="source === '个人计划'">仅自己可见</small>
    <small v-else class="work-range">跨规格</small>
  </div>
  <div v-if="tab==='team' || hasInboxSearch || plans" ref="toolbar" class="acb-tools" :class="{ more: f.more, 'inbox-tools':tab==='inbox' }">
    <div v-if="tab==='team' || hasInboxSearch" class="acb-search">
      <Search /><Input v-model="f.q" type="search" :aria-label="hint" :placeholder="hint" />
    </div>
    <Button v-if="!plans && (tab==='team' || inboxOptions.length>1)" class="acb-filter" variant="outline" aria-label="筛选" :aria-expanded="f.more" @click="f.more = !f.more"
      ><SlidersHorizontal
    /></Button>
    <SingleSelect v-if="tab==='team' && (board.projects.length || project)" :model-value="project" aria-label="工作所属工程"
      :class="{'active-type': project}" :options="projectOptions" @update:model-value="emit('projectChange',$event)" />
    <SingleSelect
      v-if="tab === 'team' && !kanban"
      v-model="group"
      aria-label="分组"
      :options="choices(['按交付任务', '按规格与需求', '按工程', '按负责人', '按状态'])"
    />
    <SingleSelect v-if="!plans && options.length>1" v-model="f.filter" :aria-label="tab==='team' ? '负责人' : '事项类型'" :class="{ 'active-type': f.filter }"
      :options="options" />
    <SingleSelect
      v-if="tab === 'team'"
      v-model="source" :class="{'active-type':source}"
      aria-label="工作来源"
      :options="[{ value: '', label: '全部来源' }, ...choices(['频道工作', '工程维护', '个人计划'])]"
    />
    <span class="grow" />
    <Button v-if="teamFiltered || inboxFiltered" variant="ghost" size="sm" @click="clearWorkFilters"><X />清除筛选</Button>
    <Button v-if="plans && canWrite && selected.length" variant="outline" @click="emit('compose','建个人计划')"><Plus />用已选 {{selected.length}} 条建计划</Button>
    <template v-else-if="plans && canWrite && board.specs.length">
      <SingleSelect v-if="board.specs.length>1 || !spec" v-model="spec" aria-label="计划所属规格" class="active-type"
        :options="specOptions" content-class="task-spec-options" />
      <SingleSelect v-if="planOptions.length" aria-label="选择验收条件建计划" placeholder="选择验收条件建计划"
        class="active-type" :options="planOptions" search-placeholder="搜验收条件或需求编号" @update:model-value="emit('single','建个人计划',$event)" />
      <small v-else-if="reader">此版本暂无有效验收条件</small>
    </template>
    <small v-if="plans" class="inbox-identity"><CircleUserRound /> 仅自己可见</small>
    <div v-if="tab==='team'" class="acb-modes">
      <button
        v-for="mode in ['层级', '看板', '列表']"
        :key="mode"
        :aria-pressed="f.mode === mode"
        @click="f.mode = mode"
      >
        <component :is="mode === '层级' ? FolderTree : mode === '看板' ? Columns3 : List" />{{ mode }}
      </button>
    </div>
  </div>
  <div v-if="tab === 'team'" class="acb-states">
    <button v-for="(s, i) in ['', ...states]" v-show="!s || activeStatus === s || counts.some(value=>value===s)" :key="s" :aria-pressed="activeStatus === s" @click="filterStatus(s)">
      <component
        :is="taskList ? icons[i - 1] : i === 1 ? CircleDot : i === 2 ? CircleDashed : CircleStop"
        v-if="i"
        :data-stage="s"
      />
      {{ s || '全部' }} <b>{{ counts.filter((v) => !s || s === v).length }}</b>
    </button>
    <small v-if="teamFiltered">匹配 {{ visibleTasks.length }} 项</small>
  </div>
  <small v-if="delivery && tab==='inbox' && decisions && matchingExceptions.length">{{reader?.title}} · {{reader?.version?.slice(0,12)}}</small>
  <ProgressList v-if="delivery && tab === 'inbox' && decisions && matchingExceptions.length" :results="results" :view="delivery" :reader="reader"
    :board="board" :runs="matchingExceptions" :busy="busy" :can-write="canWrite" decisions
    @progress="emit('progress',$event)" @open="emit('open',$event)" />
  <section v-if="tab==='inbox' && decisions && matchingOthers.length" class="acb-box delivery-elsewhere">
    <b>其他规格或版本的异常 · {{ matchingOthers.length }} 条</b>
    <div v-for="{item,task,title} in matchingOthers" :key="item.run" class="acb-line">
      <span class="acb-badge" :data-stage="item.status==='blocked'?'受阻':'未通过'">{{item.status==='blocked'?'受阻':'未通过'}}</span>
      <button class="grow" @click="emit('progress',{action:'original',task:task.id,run:item.run})">
        <b>{{item.clause}}　{{title}}</b><small>{{item.reason || task.title}}</small>
      </button>
      <button class="accent" @click="emit('open',task.id)">原任务 #{{task.number}}</button>
      <button class="accent" @click="emit('progress',{action:'original',task:task.id,run:item.run})">查看执行与证据</button>
    </div>
  </section>
  <div v-if="!counts.filter(accept).length && !(tab === 'inbox' && decisions && exceptionCount)" class="acb-empty">
    <Inbox /><b>{{ emptyLabel }}</b>
    <template v-if="tab==='inbox' && decisions && !inboxFiltered && !progressMissing && local">
      <div class="acb-line">
        <Button v-if="runs.length" variant="outline" @click="showWork=false; switchTab('team')">查看执行记录</Button>
        <Button variant="outline" @click="switchTab('scope')">返回需求与验收</Button>
      </div>
    </template>
    <div v-if="tab === 'inbox' && decisions && !inboxFiltered && ongoingGroups.length" class="acb-line">
      <Button v-for="g in ongoingGroups" :key="g.title" variant="outline" size="sm" @click="showOngoing(g.title)">
        {{ g.title }} · {{ g.items.length }} 项
      </Button>
    </div>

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
      <section v-for="{key, title, items} in taskGroups" :key="key">
        <button class="acb-group" :aria-expanded="!fold.has('tasks:' + key)" @click="toggle('tasks:' + key)">
          <component :is="fold.has('tasks:' + key) ? ChevronRight : ChevronDown" /><Layers class="accent" />{{ title
          }}<small>{{ items.filter((i) => !i.context).length }} 项工作</small>
        </button>
        <template v-if="!fold.has('tasks:' + key)">
          <div
            v-for="{ t, depth, context, direct, success } in items"
            :key="t.id"
            class="acb-grid acb-row"
            :class="{ context }"
            :style="{ '--nest': Math.min(depth, 6) }"
          >
            <div class="acb-title">
              <button
                v-if="direct.length && f.mode === '层级' && !teamFiltered"
                :aria-label="(fold.has(t.id) ? '展开' : '收起') + '子任务'"
                @click="toggle(t.id)"
              >
                <component :is="fold.has(t.id) ? ChevronRight : ChevronDown" /></button
              ><span v-else />
              <component :is="workIcon(t)" :data-stage="workStatus(t)" />
              <button :data-work="t.id" @click="emit('open', t.id)">
                <small>#{{ t.number }}</small> {{ t.title }}
                <small v-if="t.scope && board.specs.length>1 && (kanban || !['按规格与需求','按交付任务'].includes(group))">{{specTitle(t.scope.spec)}}</small>
                <small v-if="context">上级任务 · 筛选外</small>
                <small v-if="t.personal">仅自己可见</small>
              </button>
              <small v-if="direct.length"
                ><progress :max="direct.length" :value="success" /> {{ success }}/{{ direct.length }} 子任务</small
              >
            </div>
            <span
              >{{ t.blocked || t.next }}<small v-if="t.parent && f.mode !== '层级'">上级 #{{ rowNumber(t.parent) }}</small>
              <ExecutionLink :task="t" />
            </span>
            <button class="accent" @click="emit('open', t.id, t.scope?.clauses.length ? 'clauses' : undefined)">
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
    <template v-else>
      <section v-for="g in shownGroups" :key="g.title">
        <button v-if="byAction" class="acb-group" :data-agenda="g.title" :aria-expanded="!fold.has('agenda:'+g.title)" @click="toggle('agenda:'+g.title)">
          {{ g.title }} <small>{{ g.items.length }}</small>
          <component :is="fold.has('agenda:'+g.title) ? ChevronRight : ChevronDown" />
        </button>
        <template v-if="!byAction || !fold.has('agenda:'+g.title)">
          <template v-for="items in g.rows" :key="JSON.stringify([items[0].task.id,items[0].kind,items[0].request?.id,items[0].request?.revision])">
            <details v-if="items.length>1" class="waiting-batch">
              <summary>{{items[0].task.scope?.primary}} · 仅验收 {{items.length}} 条　<small>等待新证据，无需重复交办</small></summary>
              <InboxRow v-for="item in items" :key="item.task.id" :item="item" :board="board" :can-write="canWrite" :busy="busy"
                @open="(id,target)=>emit('open',id,target)" @remind="emit('remind',item.task)" />
            </details>
            <InboxRow v-else :item="items[0]" :board="board" :can-write="canWrite" :busy="busy"
              @open="(id,target)=>emit('open',id,target)" @remind="emit('remind',items[0].task)" />
          </template>
        </template>
      </section>
    </template>
  </div>
  </template>
  </template>
  </div>
  </TabsContent>
</template>
<style scoped>
.waiting-batch summary { cursor:pointer; padding:12px; font-weight:500; }
.waiting-batch summary:hover { background:var(--acb-tint); }
.waiting-batch small { font-weight:400; color:var(--acb-muted); }
.toggle-search { margin-inline-start:auto; }
.toggle-search svg { display:inline; }
.toggle-search[aria-expanded=true] { background:var(--acb-tint); }
.inbox-tools { background:none; padding:0; border:none; }
.board-body .board-sections { margin:0; }
.board-sections .work-range { margin-inline-start:auto; color:var(--acb-muted); font-size:12px; }
.board-sections button[aria-pressed=true] { background:var(--yss-colors-primary-bg); color:var(--acb-accent); }
.board-sections button { min-height:32px; }
.acb-tools :deep(.active-type) { color:var(--acb-accent); border-color:var(--acb-accent); }
@container (width < 470px) {
  .inbox-sections { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); }
  .inbox-sections:has(.toggle-search) { grid-template-columns:repeat(2,minmax(0,1fr)) 34px; }
  .inbox-sections .toggle-search { grid-column:3; grid-row:1 / 3; padding:0; justify-content:center; }
  .inbox-sections .toggle-search svg { display:inline; }
  .inbox-sections button { padding-inline:3px; }
  .acb-tools .acb-modes { flex:1 1 100%; }
  .acb-tools .acb-modes button { flex:1; justify-content:center; padding-inline:3px; gap:3px; }
  .inbox-sections button { justify-content:space-between; min-height:40px; }
  .work-range { display:none; }
  .acb-tools .acb-search { max-width:none; }
  .board-sections:not(.inbox-sections) button { flex:1 0 auto; justify-content:center; min-height:40px; padding-inline:3px; }
}
.board-body { container-type:inline-size; display:flex; flex-direction:column; min-width:0; gap:12px; }
.edition { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:6px 14px; padding:3px 0; overflow-wrap:anywhere; }
.edition-source { min-width:0; max-width:100%; }
.edition-title { gap:3px 10px; min-width:0; }
@container (width >= 820px) {
  .edition-source { display:flex; align-items:center; justify-content:space-between; gap:8px 16px; flex-wrap:wrap; }
  .edition-title { flex:1 1 360px; }
  .edition-source :deep(.context[data-state=open]) { flex:1 1 100%; }
}
.back-overview, .prior button { display:inline-flex; align-items:center; gap:6px; font-size:13px; min-height:30px; width:fit-content; cursor:pointer; color:var(--acb-accent); }
.back-overview svg,.prior svg { width:15px; height:15px; }
.prior { color:var(--acb-muted); font-size:12px; overflow-wrap:anywhere; }
@media (width < 720px), (pointer:coarse) {
  .back-overview, .prior button, .summaryline button { min-height:44px; }
  .spec-heading :deep([data-slot=select-trigger]) { min-height:44px; }
}
.spec-heading { position:relative; min-width:0; max-width:100%; }
.spec-heading > svg { position:absolute; inset-inline-start:7px; top:50%; transform:translateY(-50%); color:var(--acb-accent); width:17px; height:17px; pointer-events:none; z-index:1; }
.spec-heading h2 { padding:5px 0 5px 32px; font-size:18px; line-height:22px; font-weight:600; }
.spec-heading :deep(.single-select-trigger[data-slot=select-trigger]) {
  /* Keep the anchor stable while the previous menu is closing. */
  width:clamp(28rem,46vw,44rem);
  justify-content:flex-start;
  max-width:100%;
  height:32px;
  gap:9px;
  padding:0 7px 0 32px;
  border:0;
  border-radius:7px;
  background:transparent;
  color:var(--acb-ink);
  font-size:17px;
  font-weight:600;
  line-height:1.45;
  user-select:none;
}
.spec-heading :deep(.single-select-trigger > svg) { width:15px; height:15px; color:var(--acb-muted); }
.spec-heading :deep(.single-select-trigger[data-slot=select-trigger]:hover) { background:var(--acb-tint); }
.spec-heading :deep(.single-select-trigger[data-slot=select-trigger][data-state=open]) { background:var(--yss-colors-primary-bg); color:var(--acb-accent); }
.spec-heading :deep(.single-select-trigger:focus-visible) { outline:2px solid var(--acb-accent); outline-offset:-2px; }
.spec-heading :deep(.single-select-trigger[data-state=open] > svg) { color:currentColor; }
@media (forced-colors:active) {
  .spec-heading :deep(.single-select-trigger:focus-visible) { outline-color:Highlight; }
}
.edition small, .summaryline, .manual small { color:var(--acb-muted); font-size:12px; font-weight:400; }
.summaryline { grid-column:1/-1; gap:6px 10px; padding-inline:7px; font-size:13px; font-variant-numeric:tabular-nums; }
.summaryline b,.summaryline strong { color:var(--acb-ink); font-weight:600; }
.summaryline strong { margin-left:auto; }
.manual, .edition-empty { padding:15px 18px; border:1px solid var(--acb-line); background:var(--acb-paper); border-radius:10px; overflow-wrap:anywhere; }
.edition-empty { display:flex; align-items:center; justify-content:center; flex-wrap:wrap; gap:10px; padding-block:14px; }
.edition-empty svg { color:var(--acb-accent); width:24px; height:24px; }
.edition-empty b { font-size:15px; }
.manual h3 svg { width:16px; height:16px; vertical-align:middle; display:inline-block; }
.manual h3 svg { align-self:center; }
.summaryline strong { display:flex; align-items:center; gap:7px; white-space:nowrap; }
.summaryline progress { appearance:none; width:96px; height:6px; border:0; border-radius:6px; overflow:hidden; background:var(--acb-line); }
.summaryline progress::-webkit-progress-bar { background:var(--acb-line); }
.summaryline progress::-webkit-progress-value { background:var(--acb-accent); }
.summaryline progress::-moz-progress-bar { background:var(--acb-accent); }
.summaryline svg { width:14px; height:14px; }
.summaryline strong svg { color:var(--acb-accent); }
@container (width < 640px) {
  .edition { grid-template-columns:minmax(0,1fr); gap:6px; padding:0; }
  .edition .progress-action { grid-row:3; width:100%; }
  .edition-source { width:100%; }
  .summaryline { gap:4px 9px; font-size:12px; padding:0; }
  .summaryline span { order:3; }
  .edition-empty { padding:10px; gap:6px; }
  .edition-empty b { font-size:14px; }
  .manual-row .grow { flex-basis:130px; }
  .manual-row > button { margin-left:auto; }
}
@container (width < 325px) {
  .summaryline svg { display:none; }
  .spec-heading :deep(.single-select-trigger[data-slot=select-trigger]) { font-size:14px; gap:5px; }
  .edition .summaryline { font-size:12px; gap:3px 8px; padding-inline-start:0; }
  .edition .summaryline b { font-size:12px; }
  .manual h3 { gap:6px; }
  .manual-row .grow { flex-basis:100%; }
}
.manual h3 { font-size:15px; font-weight:600; display:flex; align-items:baseline; flex-wrap:wrap; gap:5px 12px; }
.manual-row { border-top:1px solid var(--acb-line); padding:10px 0; }
.manual-row:first-of-type { margin-top:10px; }
.manual-row:last-child { padding-bottom:0; }
.manual-row small { display:block; margin-top:3px; }
.manual-row .grow { flex:1 1 180px; }
.manual-row button { text-align:left; }
.manual-row button:hover { color:var(--acb-accent); }
@media (width < 720px) {
  .edition h2 { font-size:16px; }
  .edition :deep(button), .manual-row button { min-height:44px; }
  .summaryline progress { display:none; }
  .manual { padding:12px; }
}
</style>
