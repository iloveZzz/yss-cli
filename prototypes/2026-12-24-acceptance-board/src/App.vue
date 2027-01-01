<script setup lang="ts">
import { onMounted, onUnmounted, ref, computed, nextTick, watch } from 'vue'
import { TabsRoot, TabsList, TabsTrigger, TabsIndicator, DropdownMenuRoot, DropdownMenuTrigger, DropdownMenuPortal, DropdownMenuContent, DropdownMenuItem } from 'reka-ui'
import { useElementSize, useMediaQuery } from '@vueuse/core'
import { useClauseMenu } from '../../../ui/src/components/workflow/useClauseMenu'
import {
  Maximize2,
  Minimize2,
  SlidersHorizontal,
  RefreshCw,
  Brain,
  GitBranch,
  List,
  GitCompareArrows,
  ListChecks,
  UserRoundPlus,
  Inbox,
  Unlink,
  ListFilter,
  Users,
  Monitor,
  WifiOff,
  PanelsTopLeft,
  FolderTree,
  BookOpen,
  FileCheck,
  ListTodo,
  Settings,
  CircleUserRound,
  PanelLeftOpen,
  PanelLeftClose,
  Bell,
  ChevronLeft,
  Bot,
  ChevronRight,
  RotateCcw,
  Plus,
  Ellipsis,
  Search,
  Columns3,
  Rows3,
  FileCheck2,
  CircleDashed,
  CircleDot,
  Clock3,
  CircleCheck,
  ArrowLeft,
  ArrowRight,
  Layers3,
  ClipboardList,
  History,
  BookOpenText,
  UserRound,
  FlaskConical,
  CalendarX2,
  CalendarCheck2,
  CalendarSearch,
  BadgeCheck,
  Paperclip,
  TriangleAlert,
  Check,
  X,
  FileText,
  PanelLeft,
  Info,
  CornerDownRight,
} from '@lucide/vue'
import cloudImage from '../../../ui/src/assets/project-icons/cloud.png?inline'
import archImage from '../../../ui/src/assets/project-icons/arch.png?inline'
import peakImage from '../../../ui/src/assets/project-icons/peak.png?inline'
import beanImage from '../../../ui/src/assets/project-icons/bean.png?inline'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Sheet, SheetContent, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { prior } from './intakeScope'
import { preserveOutsideFocus } from './appearance/focus'
import {
  type Task,
  lineage,
  type AC,
  stages,
  status,
  source,
  digest,
  owners,
  fr,
  acs,
  active,
  byId,
  examples,
  observations,
  notes,
} from './model'
import WorkState from './WorkState.vue'
import TaskLinks from './TaskLinks.vue'
import WorkDetail from './WorkDetail.vue'
import BotSpace from './BotSpace.vue'
import { chatId, clearedFor, cited, adopted, canRead, topicFor, taskRecords, visibleRuns, type BotTab } from './trail'
import CaseQuestion from './CaseQuestion.vue'
import ChannelSettings from './ChannelSettings.vue'
import Proof from './Proof.vue'
import { usePilot, initialPilot, teamSeed, skills, type Pilot } from './pilot'

import SourcePreview from './SourcePreview.vue'
import extracts from './extracts.json'
const texts: Record<string, string[]> = extracts
import Choice from './Choice.vue'
import { category, scopeStates } from './progress'
import RequirementList from './RequirementList.vue'
import InboxList from './InboxList.vue'
import ExecutionOverview from './ExecutionOverview.vue'
import RequirementOverview from './RequirementOverview.vue'
import ScopeBoard from './ScopeBoard.vue'
import TaskTree from './TaskTree.vue'
import TaskRows from './TaskRows.vue'
import { Textarea } from '@/components/ui/textarea'
import ActionGuide from './ActionGuide.vue'
import PlanEditor from './PlanEditor.vue'
import ParentPicker from './ParentPicker.vue'
import { candidates, origins, parentKey, planForm, type PlanForm } from './planning'
import Intake from './Intake.vue'
import BotBrief from './BotBrief.vue'
import { freshDraft, freshIntake, draftKey, type Draft, type IntakeForm } from './compose'
import HandoffWork from './HandoffWork.vue'
import Acceptance from './Acceptance.vue'
import {
  lead,
  phase,
  phases,
  groups,
  requests,
  sharedTask,
  maintenance,
  moveWork,
  progress,
  members,
} from './team'
import type { Actor } from './handoff'
import RunPlayback from './RunPlayback.vue'
import TaskProcess from './TaskProcess.vue'
import TaskBasis from './TaskBasis.vue'
import TaskColumns from '../../../ui/src/components/workflow/TaskColumns.vue'
import TaskSampleCard from './TaskSampleCard.vue'
import LinkedReader from './LinkedReader.vue'
const tabs = ['执行记录', '需求与验收', '我的事项']
const specOpen = ref(location.hash === '#spec')
const boardClause = ref('')
const activeBot = ref('')
const editionOnly = ref(location.hash === '#board')
const showEnded = ref(false)
const foldedStages = ref<string[]>([])
const principal = (item: Task) => item.bot ? phase(item) === 0 || item.owner === '未配置' ? '' : item.owner : '人工'
const grouping = ref('goal'),
  focusPhase = ref(-1)
const scopeActions = ref(location.hash === '#mine' ? 'all' : 'open')
const identities: Actor[] = ['engineer', 'product', 'tester']

const statusIcons = [CircleDashed, CircleDot, Clock3, FileCheck2, CircleCheck]
const acList = ref(location.hash !== '#acceptance')
const grouped = ref(location.hash !== '#requirements')
const inRequirements = computed(() => view.value===1 && acList.value && !grouped.value && !reviewSelection.value)
const selectedRequirement = ref('FR-MUI-09')
const expandedRules = ref<string[]>([])
const readingClause = ref('AC-MUI-19')
function readFromTask() {
  const anchor = chosen.value.length===1 ? chosen.value[0] : master.value?.position().active
  readEvidence(anchor || visibleAC.value[0]?.id || readingClause.value)
}
function readEvidence(id:string) {
  reader.value?.resetIndex()
  readingClause.value = id
  specOpen.value = true
}
const expandedDone = ref(false),
  todoType = ref('all'),
  filtersOpen = ref(false),
  reviewSelection = ref(false)
const foldedFr = ref<string[]>([])
const actionTypes = {
  all: '全部类型',
  ...Object.fromEntries(
    ['配置与派发', '审阅', '决策与答复', '业务验收', '执行异常', '个人提醒'].map((t) => [t, t]),
  ),
}
const view = ref(['#mine','#inbox'].includes(location.hash) ? 2 : ['#board','#tree','#list','#activity'].includes(location.hash) ? 0 : 1),
  mode = ref(location.hash === '#board' ? 1 : location.hash === '#list' ? 2 : location.hash === '#activity' ? 3 : 0),
  tree = ref<InstanceType<typeof TaskTree>>(),
  closed = ref<string[]>(['FR-MUI-01', 'FR-MUI-06', 'FR-MUI-08']),
  marker = ref(0),
  rail = ref(false)
const seeds = [
  ...teamSeed,
  ...examples.filter((t) => t.bot?.kind !== '单聊' && t.bot),
  maintenance,
  ...examples.filter((t) => !t.bot || t.bot.kind === '单聊'),
]
const all = ref(structuredClone(seeds))
const {
  pilot,
  tasks,
  isProduct,
  permitted,
  assign,
  sync,
  answer,
  deliver,
  connect,
  configure,
  replaceReviewer,
  advance,
} = usePilot(all, notify)
const botMode = ref(['#bot', '#bots', '#assistant-settings', '#research', '#delegations', '#collaborations'].includes(location.hash))
const botRef = ref<InstanceType<typeof BotSpace>>()
const botMessages = ref<Record<string, string[]>>({})
const botDrafts = ref<Record<string, string>>({})
const botEntry = ref({
  id: ['#bots', '#collaborations', '#delegations'].includes(location.hash) ? 0 : location.hash === '#assistant-settings' ? 21 : 51,
  run: '', tab: (location.hash === '#delegations' ? '协作记录' : '会话') as BotTab, seq: 0,
})
const inDelivery = (item: Task) => !!item.bot && item.id >= 50 && item.id <= 53
function go(id: number) {
  const entry = tasks.value.find((x) => x.id === id)
  if (entry) show({ page: 'task', t: entry })
}
function changeUser(stay = false, actor?: Actor) {
  botMessages.value = {}
  botDrafts.value = {}
  if (!stay) opened.value = false
  originBoard.value = null
  stack.value = []
  reviewSelection.value = false
  chosen.value = []
  clearWriting()
  clear()
  historyViews.value = [{ page: locationState() }]
  cursor.value = 0
  pilot.value.member = actor || (isProduct.value ? 'engineer' : pilot.value.request.assignee)
  message.value = ''
  if (stay) {
    go(32)
    stack.value = []
  }
}
function restart() {
  const snapshot = JSON.parse(JSON.stringify(pilot.value)) as Pilot
  snapshot.online = true
  if (!snapshot.applied && !snapshot.recovery) snapshot.recovery = 'interrupted'
  snapshot.checkpoints.push('原端重启 · 重新核对请求')
  pilot.value = snapshot
  deliver()
}
function recover() {
  const p = pilot.value
  if (isProduct.value || !p.request.open || !p.request.permitted || !p.online || !p.recovery || p.applied)
    return
  if (p.recovery === 'unknown') {
    p.recovery = 'interrupted'
    p.checkpoints.push('已核实原进程退出 · 等待确认续办')
    return
  }
  if (
    !p.request.open ||
    !p.request.permitted ||
    !p.request.receipt ||
    !p.enabled ||
    ['affected', 'missing'].includes(p.request.change)
  )
    return
  p.recovery = ''
  p.checkpoints.push('林舟核对原记录并确认续办 · 仅接收测试顺序')
  deliver()
}
function settings(shared: boolean, enabled: boolean, defaultOps: string) {
  pilot.value.defaultOps = defaultOps
  pilot.value.shared = shared
  pilot.value.enabled = enabled
  opened.value = false
  notify('频道配置已保存 · 仅限当前演示')
}

const searches = ref(['', '', ''])
const query = computed({
    get: () => searches.value[view.value],
    set: (v: string) => {
      searches.value[view.value] = v
    },
  }),
  requirement = ref('all'),
  owner = ref('all'),
  scope = ref('all')
const scroll = ref<HTMLElement>(),
  message = ref(''),
  chosen = ref<string[]>(location.hash === '#guide' ? ['AC-MUI-19', 'AC-MUI-33'] : [])
const compactGuide = ref(true)
onMounted(() => {
  if (location.hash !== '#guide' || !scroll.value) return
  const group = scroll.value.querySelector('.acb-row.is-selected')?.closest('.acb-scope-tree')
  if (!group) return
  // Start at the sample group without scrolling the whole page on short screens.
  const head = scroll.value.querySelector('.acb-head')?.getBoundingClientRect().height ?? 0
  scroll.value.scrollTop = group.getBoundingClientRect().top - scroll.value.getBoundingClientRect().top - head
})
const notes23 = ref<Record<number, string>>({})
const states23 = ref<Record<number, string>>({})
const recentChild = ref(0)
const planBook = ref<Record<string, PlanForm>>({})
const frOpts = {
  all: '全部需求',
  ...Object.fromEntries(Object.entries(fr).map(([k, v]) => [k, k + '  ' + v])),
}
const assignment = ref('全部任务')
const waitsForMe = ref(false)
const inboxSearch = ref(false)

const originFilter = ref('team')
const defaultSource = computed(() => boardClause.value && !isProduct.value ? 'all' : 'team')
const team = computed(() => tasks.value.filter(sharedTask))
const own = computed(() => tasks.value.filter((t) => !sharedTask(t)))
const boardTasks = computed(() => originFilter.value === 'all' ? tasks.value : originFilter.value === 'team'
  ? tasks.value.filter(t => sharedTask(t) || t.kind === '本人处理')
  : own.value.filter(t => t.kind !== '本人处理'))
const actions = computed(() =>
  requests(tasks.value, pilot.value).filter((a) => a.who === members[pilot.value.member] || a.who === '我'),
)
const matchedActions = computed(() =>
  actions.value.filter(
    (a) =>
      (todoType.value === 'all' || category(a) === todoType.value) &&
      (/^#\d+$/.test(query.value.trim())
        ? query.value.trim() === '#' + a.task.id
        : contains(
            [a.label, a.task.title, '#' + a.task.id, a.kind, category(a), a.task.owner, ...a.task.ids].join(
              ' ',
            ),
          )),
  ),
)
const inboxStates = [
  { key: 'open', label: '待我决定', icon: Clock3 },
  { key: 'all', label: '我的工作', icon: ListChecks },
  { key: 'plans', label: '个人计划', icon: Inbox },
  { key: 'done', label: '已处理', icon: CircleCheck },
]
function inboxRows(key: string) {
  const rows = matchedActions.value.filter(a => key === 'all' ||
    ((key === 'done') === a.done && (key!=='open' || a.kind!=='个人提醒')))
  return key === 'done' ? [...new Map(rows.map(a => [a.task.id, a])).values()] : rows
}
const personalPlans = computed(() => own.value.filter(t => !t.bot && t.kind !== '本人处理' && contains('#' + t.id + ' ' + t.title)))
const filteredActions = computed(() => inboxRows(scopeActions.value))
const agenda = computed(() => {
  const open = matchedActions.value.filter(a => !a.done)
  const ids = new Set(open.map(a => a.task.id))
  const rows = open.filter((a,i) => open.findIndex(x=>x.task.id===a.task.id)===i)
    .map(a => ({...a, group:0}))
  if(todoType.value==='all') for(const item of tasks.value){
    if (ids.has(item.id) || (item.bot && lead(item)!==members[pilot.value.member] &&
        item.assignedBy!==members[pilot.value.member])) continue
    if (!contains(['#'+item.id,item.title,item.next,...item.ids].join(' '))) continue
    const group = phase(item)===4 ? 3 : item.blocked || item.bot && item.owner!=='林舟' ? 2 : 1
    rows.push({task:item,group,label:progress(item),who:lead(item),done:group===3,kind:group===3 ? (status(item)==='已完成' ? '成功' : status(item)) : phases[phase(item)]})
  }
  return rows
})
const responsible = ref('')
function changeLead(item:Task){
  if(!permitted.value || isProduct.value || !sharedTask(item) || !pilot.value.online ||
     !pilot.value.shared || !['林舟','顾言'].includes(responsible.value) || item.stage===3) return
  item.lead = responsible.value
  responsible.value=''
  sync()
  notify('已更新交付负责人，执行人和进度保持不变')
}
const assigned = (ids:string[])=>tasks.value.filter(t=>(!t.bot || t.bot.scope==='本版明确') && t.ids.some(id=>ids.includes(id)))
function startHere(ids:string[],batch=false){
  if(!ids.length || isProduct.value || ids.some(id=>byId(id).excluded))return
  const related=assigned(ids)
  const live=related.filter(t=>t.stage!==3)
  if ((batch && hiddenCount.value) || origins(ids).length !== 1)
    return show({page:'reuse',ids:[...ids],batch,primary:''})
  if(live.length===1 && ids.every(id=>live[0].ids.includes(id)) &&
    (!live[0].bot || lead(live[0])===members[pilot.value.member])) return go(live[0].id)
  if(related.length) return show({page:'reuse',ids:[...ids],batch,primary:''})
  beginHere(ids,batch)
}
function visibleOnly(ids: string[]) {
  return ids.filter(id => visibleAC.value.some(a => a.id === id))
}
function beginHere(ids:string[],batch=false,selected='') {
  if(isProduct.value || !ids.length || ids.some(id=>byId(id).excluded)) return
  const id=Math.max(...all.value.map(t=>t.id))+1
  const primary=origins(ids).length===1 ? origins(ids)[0] : selected
  if (!origins(ids).includes(primary)) return
  all.value.unshift({id,primary,projects:['pd-spec'],ids:[...ids],title:'复验'+byId(ids[0]).title+(ids.length>1?'等 '+ids.length+' 条':''),
    owner:'我',assignedBy:members[pilot.value.member],stage:1,when:'刚刚',kind:'本人处理',next:'核对选定条款并记录复验结果'})
  if(batch)chosen.value=chosen.value.filter(key=>!ids.includes(key))
  show({page:'task',t:all.value[0]},opened.value && panel.value.page==='reuse')
  notify('已开始处理 #'+id+' · 仅本机可见')
}
function quick(id:string,kind:string){
 if(kind==='start')return startHere([id])
 if(kind==='plan')return startPlan([id],undefined,true)
 if(kind==='brief')return prepare([id])
 intake([id])
}
const selectedAction = (t: Task) => requests([t], pilot.value)
function resetSource(source: string) {
  if (source !== 'personal') return
  activeBot.value = ''
  assignment.value = '全部任务'
  waitsForMe.value = false
  owner.value = 'all'
}
function queryMine() {
  opened.value = false
  clearPage(2)
  switchView(2)
}
function unknownExit() {
  pilot.value.recovery = 'unknown'
  pilot.value.online = true
  pilot.value.checkpoints.push('未确认进程是否退出')
}
function recheckScope() {
  const p = pilot.value,
    q = p.request
  if (isProduct.value || !p.shared || !q.open || !q.permitted || p.applied || !q.receipt) return
  p.checkpoints.push('原答复保留为历史 · 已核实适用条件，重新确认复测顺序')
  q.change = 'none'
  assign(q.assignee === 'tester' ? 'tester' : 'product')
}
const phaseCounts = computed(() =>
  phases.map((name, i) => ({ name, count: matchingTasks.value.filter((t) => phase(t) === i).length })),
)
const draftBook = ref<Record<string, Draft>>({})
const orderBook = ref<Record<string, IntakeForm>>({})
function intake(ids: string[] = [], draft?: Draft) {
  if (isProduct.value) return
  const entry = freshIntake(ids, draft)
  const key =
    draftKey(ids) +
    (pilot.value.shared ? '|team' : '|local') +
    (draft ? '|brief|' + entry.draftSource : '|direct')
  if (orderBook.value[key]?.draftSource !== entry.draftSource || !orderBook.value[key])
    orderBook.value[key] = entry
  orderBook.value[key].review = ids.length>0 && !draft
  orderBook.value[key].direct = orderBook.value[key].review
  show({ page: 'intake', ids: ids.slice(), key })
}
function clearWriting() {
  draftBook.value = {}
  orderBook.value = {}
  planBook.value = {}
  inlineParent.value = undefined
  notes23.value = {}
  states23.value = {}
  recentChild.value = 0
}
function register(t: Task) {
  if (isProduct.value) return
  if (panel.value.page !== 'intake') return
  delete orderBook.value[panel.value.key]
  t.assignedBy = members[pilot.value.member]
  all.value.unshift(t)
  sync()
  const submitted=panel.value.ids
  if(submitted.length)chosen.value=chosen.value.filter(id=>!submitted.includes(id))
  const run=!!t.work && t.owner!=='未配置' && pilot.value.online && pilot.value.enabled
  if(run)moveWork(all.value[0],'start',t.owner)
  show({page:'task',t:all.value[0]},true)
  marker.value=t.id
  notify(run?'已确认并启动 #'+t.id+' · 模拟执行':'已登记 #'+t.id+' · 尚未启动')
}
function sign(value: Pilot['sign'], reason: string) {
  const p = pilot.value
  if (!p.shared || p.step !== 'done') return
  const submit =
    value === 'pending' &&
    p.member === 'engineer' &&
    (p.sign === 'none' || (p.sign === 'returned' && !!reason))
  const decide =
    p.sign === 'pending' &&
    p.member === 'product' &&
    (value === 'accepted' || (value === 'returned' && !!reason))
  if (!submit && !decide) return
  p.sign = value
  p.feedback.push(
    new Date().toLocaleTimeString('zh-CN', { hour12: false }) +
      ' · ' +
      members[p.member] +
      ' · ' +
      (submit ? '已送审' : value === 'accepted' ? '通过此分支' : '退回补充') +
      (reason ? ' · ' + reason : ''),
  )
}
function handleFailure() {
  const p = pilot.value
  if (t.value?.id !== 21 || isProduct.value || !p.online) return
  if (p.incident === 'review') p.incident = 'waiting'
  else if (p.incident === 'waiting') p.incident = 'ready'
  else if (p.incident === 'ready' && p.enabled) p.incident = 'repair'
  else return
  t.value.when = '刚刚'
}
function operate(event: Parameters<typeof moveWork>[1], who: string) {
  const item = t.value
  if (!item?.work || isProduct.value || (event !== 'switch' && !pilot.value.online)) return
  if (event === 'start' && item.owner === '未配置') return
  if (event === 'start' && item.owner !== '林舟' && !pilot.value.enabled) return
  if (event === 'end' && who === 'missing' && item.bot && item.work.mode === 'running') {
    item.bot.result = '尚未收到本次执行的核验回执，等待补齐。任务保持进行中。'
    return
  }
  moveWork(item, event, who)
  sync()
}

const originItem = computed(() => (panel.value.page === 'origin' ? panel.value.item : undefined))
function preview(item: Task) {
  if (clearedFor(pilot.value, item)) {
    openBot(item.id, '工作记录')
    return
  }
  if (isProduct.value || item.bot?.kind === '待派发工作') return
  show({ page: 'origin', item })
}
const names = computed(() => Object.fromEntries([...new Set(boardTasks.value.map(lead))].map((k) => [k, k])))
const pending = computed(() => actions.value.filter(a=>!a.done && a.kind!=='个人提醒').length)
const contains = (s: string) => s.toLowerCase().includes(query.value.trim().toLowerCase())
function matches(a: AC) {
  return requirement.value === 'all' || a.fr.includes(requirement.value)
}
function text(a: AC) {
  return [a.id, a.title, ...a.fr, ...a.fr.map((k) => fr[k])].join(' ')
}
function linked(id: string) {
  return assigned([id])
}
function references(id: string) {
  return team.value.filter((t) => t.bot?.reference === id || t.bot?.archivedIds?.includes(id))
}
const targetParent = ref('root')
const moving = computed(() => (panel.value.page === 'move' ? panel.value.item : undefined))
function beginMove(item: Task) {
  if (item.bot || isProduct.value) return
  targetParent.value = parentKey(item)
  show({ page: 'move', item })
}
function saveMove(item: Task) {
  if (isProduct.value || item.bot || targetParent.value === parentKey(item)) return
  const dest = candidates(item, tasks.value).find((r) => r.key === targetParent.value)
  if (!tasks.value.includes(item) || (targetParent.value !== 'root' && (!dest || dest.reason)))
    return notify('上级已变化，请重新选择。')
  item.parent = dest?.task.id
  if (stack.value.length) back()
  else show({ page: 'task', t: item }, true)
  notify('已调整 #' + item.id + ' 的层级，子任务随行，状态和待办不变')
}
const parents = computed(() => (t.value ? lineage(t.value, tasks.value) : []))
const children = computed(() => tasks.value.filter((c) => c.parent === t.value?.id))
const unfinished = computed(() =>
  tasks.value.filter((c) => c.stage !== 3 && t.value && lineage(c, tasks.value).includes(t.value)),
)
function locate(item: Task) {
  botMode.value = false
  originBoard.value = null
  opened.value = false
  clearPage(0)
  originFilter.value = sharedTask(item) ? 'team' : 'personal'
  grouping.value = 'goal'
  mode.value = 0
  switchView(0)
  nextTick(() => tree.value?.reveal(item))
}
function state(a: AC) {
  if (a.excluded) return '本期移出'
  const cards = linked(a.id)
  return cards.some((t) => t.stage !== 3) ? '有在办' : cards.length ? '工作已结束' : '本版未关联'
}
const matchingAC = computed(() => acs.filter(a => matches(a) && (/^#\d+$/.test(query.value.trim())
  ? linked(a.id).some(t => '#' + t.id === query.value.trim()) : contains(text(a)))))
const visibleAC = computed(() =>
  reviewSelection.value
    ? chosen.value.map(byId)
    : matchingAC.value.filter((a) => scope.value === 'all' || state(a) === scope.value),
)
const hiddenCount = computed(
  () => chosen.value.filter((id) => !visibleAC.value.some((a) => a.id === id)).length,
)
const teamOverlap = computed(
  () => assigned(chosen.value).length,
)
const currentClauseCount = active.length
const totals = computed(() =>
  scopeStates.map((label) => matchingAC.value.filter((a) => state(a) === label).length),
)
const project = ref('all')
const projects = [
  {
    id: 'pd-spec',
    name: '规格',
    icon: cloudImage,
  },
  {
    id: 'scrm-frontend',
    name: '前端',
    icon: archImage,
  },
  {
    id: 'scrm-backend',
    name: '后端',
    icon: peakImage,
  },
  {
    id: 'scrm-frontend-mobile',
    name: '移动端',
    icon: beanImage,
  },
]
const projectOptions = { all: '全部工程', ...Object.fromEntries(projects.map((p) => [p.id, p.id])) }
function pickProject(id: string) {
  const all = view.value === 0 && project.value === id
  switchView(0,mode.value===3?0:mode.value)
  if (originFilter.value !== 'team') clearPage(0)
  project.value = all ? 'all' : id
}
const actors = computed(() => [...new Set(boardTasks.value.map(principal).filter(Boolean))])
const needs = (item: Task) => actions.value.filter(a => a.task.id === item.id && !a.done && a.kind !== '个人提醒')
function inProject(t: Task) {
  return project.value === 'all' || t.projects?.includes(project.value) ||
    (!t.bot && !t.projects && project.value === 'pd-spec') ||
    t.bot?.project === project.value || t.bot?.project === 'SCRM · 四仓'
}
const progressTasks = computed(() => tasks.value.filter(inProject))
const matchingTasks = computed(() =>
  boardTasks.value.filter(
    (t) =>
      (!activeBot.value || principal(t) === activeBot.value) &&
      (!editionOnly.value || (t.ids.length > 0 && (!t.bot || t.bot.scope === '本版明确'))) &&
      (!boardClause.value || t.ids.includes(boardClause.value) || t.ids.some(id => byId(id)?.fr.includes(boardClause.value))) &&
      (assignment.value === '全部任务' || (assignment.value === '我负责的'
        ? lead(t) === members[pilot.value.member] || lead(t) === '我' : t.assignedBy === members[pilot.value.member])) &&
      inProject(t) && (!waitsForMe.value || needs(t).length>0) &&
      (owner.value === 'all' || lead(t) === owner.value) &&
      (/^#\d+$/.test(query.value.trim())
        ? query.value.trim() === '#' + t.id
        : contains(
            [
              '#' + t.id,
              t.primary,
              fr[t.primary],
              t.title,
              t.bot && skills[t.id],
              source(t),
              status(t),
              t.bot?.project,
              t.bot?.reference,
              t.bot?.archivedIds?.join(' '),
              t.owner,
              lead(t),
              progress(t),
              t.todo,
              t.next,
              t.blocked,
              ...t.ids.map((id) => text(byId(id))),
            ].join(' '),
          )),
  ),
)
const visible = computed(() =>
  matchingTasks.value.filter((t) => focusPhase.value === -1 || phase(t) === focusPhase.value),
)
const visibleDecisions = computed(() => visible.value.reduce((count, item) => count + needs(item).length, 0))
const columns = computed(() =>
  phases.map((stage, i) => ({ stage, items: visible.value.filter(t => phase(t) === i) }))
    .filter((_, i) => focusPhase.value < 0 || i === focusPhase.value),
)
const filtered = computed(
  () =>
    !!query.value.trim() ||
    (view.value === 0
      ? project.value !== 'all' || waitsForMe.value || !!activeBot.value || assignment.value !== '全部任务' ||
        focusPhase.value !== -1 ||
        owner.value !== 'all' ||
        originFilter.value !== defaultSource.value
      : view.value === 1
        ? requirement.value !== 'all' || scope.value !== 'all'
        : todoType.value !== 'all' && scopeActions.value !== 'plans'),
)
const hasResults = computed(
  () =>
    !!(view.value === 0 ? visible.value : view.value === 1 ? visibleAC.value : filteredActions.value).length,
)
const inlineParent = ref<number>()
function beginChild(item: Task) {
  const key = draftKey(item.ids) + '|' + item.id
  const page = { page: 'new' as const, ids: item.ids, projects: item.projects || ['pd-spec'], parent: item, key }
  if (!planBook.value[key]) planBook.value[key] = { ...planForm(page.ids, page.projects, item), title: '' }
  inlineParent.value = item.id
  nextTick(() => body.value?.querySelector<HTMLInputElement>('#inline-title')?.focus())
}
function addChild(item: Task) {
  if (item.bot) return
  if (!opened.value) {
    go(item.id)
    nextTick(() => beginChild(item))
  } else beginChild(item)
}
const taskPage = ref<HTMLElement>()
const { width: pageWidth } = useElementSize(taskPage)
const canAssign = computed(() => !isProduct.value && permitted.value && view.value === 0)
const extraFilters = computed(() => Number(project.value !== 'all') + Number(owner.value !== 'all') + Number(originFilter.value !== defaultSource.value))
const { trigger: moreButton, open: moreOpen, choose: chooseMore, closeAutoFocus } = useClauseMenu(action => {
  if (action === 'inbox') switchView(2)
  if (action === 'assign') intake()
  if (action === 'refresh') refreshBoard()
  if (action === 'channel') show({ page: 'channel' })
})
function refreshBoard() {
  sync()
  notify('已刷新本页模拟数据，已选范围和输入保留')
}
function toggle(id: string) {
  if (byId(id).excluded) return
  chosen.value = chosen.value.includes(id) ? chosen.value.filter((x) => x !== id) : [...chosen.value, id]
}
let timer: number
function notify(s: string) {
  message.value = s
  window.clearTimeout(timer)
  timer = window.setTimeout(() => (message.value = ''), 3400)
}
const master = ref<InstanceType<typeof RequirementOverview>>()
const reader = ref<InstanceType<typeof LinkedReader>>()
type ReaderLink = { position: ReturnType<InstanceType<typeof LinkedReader>['position']>; target: string }
const readingFrom = ref<ReaderLink>()
let resumeReader: ReaderLink | undefined
function fromReader(target: string | number) {
  const state = reader.value?.position()
  const work = typeof target === 'number'
  specOpen.value = false
  if (work) go(target)
  else show({ page: 'ac', a: byId(target) })
  if (state && opened.value) readingFrom.value = { position: state, target: (work ? 'work-' : 'clause-') + target }
}
function fromBotTask(id: number, source?: HTMLElement) {
  go(id)
  if (source && opened.value) trigger = source
}
const positions = [0, 0, 0]
function locationState() {
  return {
    tab: view.value, layout: mode.value, offset: scroll.value?.scrollTop ?? 0, left: scroll.value?.scrollLeft ?? 0,
    query: query.value, more: filtersOpen.value, mine: waitsForMe.value, inbox: scopeActions.value, kind:todoType.value, searchInbox:inboxSearch.value,
    list: acList.value, grouped: grouped.value, fr: selectedRequirement.value,
    selection: master.value?.position(), requirement: requirement.value, scope: scope.value,
    clause: boardClause.value, actor: activeBot.value, edition: editionOnly.value, source: originFilter.value,
    project: project.value, owner: owner.value, assignment: assignment.value, phase: focusPhase.value,
  }
}
function origin(trigger: string) {
  return {
    trigger, reader: specOpen.value ? reader.value?.position() : undefined,
    bot: botMode.value ? botRef.value?.overviewPosition() : undefined,
  }
}
type Visit = { page: ReturnType<typeof locationState>; via?: ReturnType<typeof origin> }
const historyViews = ref<Visit[]>([{ page: locationState() }])
const cursor = ref(0)
const previous = computed(() => historyViews.value[cursor.value]?.via)
function rememberView() {
  const current = locationState()
  historyViews.value[cursor.value].page = current
  positions[current.tab] = current.offset
}
function stepView(delta: number) {
  const to = cursor.value + delta
  const next = historyViews.value[to]
  if (!next) return
  const via = delta < 0 ? previous.value : undefined
  rememberView()
  cursor.value = to
  const p = next.page
  view.value = p.tab
  mode.value = p.layout
  filtersOpen.value = p.more
  query.value = p.query
  if (p.tab === 0) {
    boardClause.value = p.clause
    activeBot.value = p.actor
    editionOnly.value = p.edition
    originFilter.value = p.source
    project.value = p.project
    owner.value = p.owner
    assignment.value = p.assignment
    waitsForMe.value = p.mine
    focusPhase.value = p.phase
  } else if (p.tab === 1) {
    acList.value = p.list
    grouped.value = p.grouped
    selectedRequirement.value = p.fr
    requirement.value = p.requirement
    scope.value = p.scope
  } else {
    scopeActions.value = p.inbox
    todoType.value = p.kind
    inboxSearch.value = p.searchInbox
  }
  void nextTick(() => {
    scroll.value?.scrollTo(p.left, p.offset)
    if (p.selection) master.value?.restore(p.selection, via?.trigger)
    if (via?.reader) reader.value?.restore(via.reader, via.trigger)
    if (via?.bot) {
      const saved = via.bot
      openBot(0)
      void nextTick(() => botRef.value?.restoreOverview(saved))
    }
  })
}
const activeTab = computed(() => view.value === 1 ? 'scope' : view.value === 2 ? 'inbox' : mode.value === 1 ? 'board' : 'team')
function selectTab(value: string | number) {
  if (value === 'scope' || value === 'inbox') switchView(value === 'scope' ? 1 : 2)
  else switchWork(value === 'board')
}
function switchWork(board: boolean) {
  if (!board && activeTab.value==='team') return
  const layout = board ? 1 : activeTab.value==='board' ? 0 : 3
  switchView(0, layout)
}
function linkedBoard(clause = '', actor = '') {
  const from = origin(clause)
  switchView(0, 1, from)
  specOpen.value = botMode.value = opened.value = false
  originBoard.value = null
  clearPage(0)
  if (!isProduct.value && (from.bot || clause)) originFilter.value = 'all'
  activeBot.value = actor
  boardClause.value = clause
  editionOnly.value = !!clause
  void nextTick(() => document.querySelector<HTMLButtonElement>('.p4-return')?.focus({ preventScroll: true }))
}
function switchView(i: number, layout = mode.value, via?: ReturnType<typeof origin>) {
  if (!via && i === view.value && layout === mode.value) return
  rememberView()
  filtersOpen.value = false
  if (!via && i === 0 && layout === 1 && mode.value !== 1 && !activeBot.value && !boardClause.value) editionOnly.value = true
  view.value = i
  mode.value = layout
  historyViews.value.splice(++cursor.value, Infinity, { page: locationState(), via })
  void nextTick(() => scroll.value?.scrollTo(0, positions[i]))
}
function clearPage(i = view.value, keepRange = false) {
  positions[i] = 0
  if (i === view.value) scroll.value?.scrollTo(0, 0)
  searches.value[i] = ''
  if (i === 0) {
    activeBot.value = ''
    if (!keepRange) {
      boardClause.value = ''
      editionOnly.value = false
    }
    project.value = 'all'
    owner.value = 'all'
    originFilter.value = defaultSource.value
    assignment.value = '全部任务'
    waitsForMe.value = false
    focusPhase.value = -1
  }
  if (i === 1) {
    requirement.value = 'all'

    scope.value = 'all'
    reviewSelection.value = false
    foldedFr.value = []
  }
  if (i === 2) {
    scopeActions.value = 'open'
    inboxSearch.value = false
    todoType.value = 'all'
  }
}
function clear() {
  for (let i = 0; i < 3; i++) clearPage(i)
  expandedDone.value = false
  filtersOpen.value = false
}
watch(
  () => chosen.value.length,
  (n) => {
    if (!n && reviewSelection.value) reviewChosen()
  },
)
let originalScope: { folds: string[]; offset: number } | undefined
function reviewChosen() {
  if (!reviewSelection.value) {
    originalScope = { folds: [...foldedFr.value], offset: scroll.value?.scrollTop || 0 }
    foldedFr.value = []
    reviewSelection.value = true
    nextTick(() => scroll.value?.scrollTo(0, 0))
  } else {
    reviewSelection.value = false
    foldedFr.value = originalScope?.folds || []
    nextTick(() => scroll.value?.scrollTo(0, originalScope?.offset || 0))
  }
}
watch([requirement, scope, () => searches.value[1]], () => {
  foldedFr.value = []
})
watch(
  [
    view,
    query,
    owner,
    originFilter,
    project,
    scope,
    scopeActions,
    todoType,
    focusPhase,
    requirement,
    mode,
    acList,
  ],
  ([page], [previous]) => {
    if (page === previous) scroll.value?.scrollTo(0, 0)
  },
  { flush: 'post' },
)
type Panel =
  | { page:'reuse'; ids:string[]; batch:boolean; primary:string }
  | { page: 'origin'; item: Task }
  | { page: 'brief'; ids: string[] }
  | { page: 'move'; item: Task }
  | { page: 'task'; t: Task; expanded?: boolean }
  | { page: 'ac'; a: AC }
  | { page: 'proof'; version?: string }
  | { page: 'new'; key: string; ids: string[]; parent?: Task; projects: string[] }
  | { page: 'reset' | 'help' | 'channel' | 'changes' }
  | { page: 'intake'; key: string; ids: string[] }
const panel = ref<Panel>({ page: 'help' }),
  stack = ref<Panel[]>([]),
  opened = ref(false)
const parentTask = computed(() => (panel.value.page === 'new' ? panel.value.parent : undefined))
const t = computed(() => (panel.value.page === 'task' ? panel.value.t : undefined))
const canExpand = useMediaQuery('(min-width: 1000px)')
const contextShown = computed(() => canExpand.value && panel.value.page === 'task' && !!panel.value.expanded)
const recent = computed(() => {
  const task = t.value
  if (!task || !contextShown.value) return []
  const log = taskRecords(task, pilot.value)
  if (log.length) return log.slice(-3).reverse()
  return visibleRuns(task, pilot.value).slice(-3).reverse().map(run => ({
    detail: run.title, state: run.ref === 'R21-1' || run.ref === 'R21-2' ? 'failed' : undefined,
  }))
})
function revealBasis() {
  const section = body.value?.querySelector<HTMLDetailsElement>('.task-basis')
  if (!section) return
  section.open = true
  section.querySelector('summary')?.focus({ preventScroll: true })
  section.scrollIntoView({ block: 'nearest' })
}
const taskProject = computed(() => projects.find((item) => item.id === t.value?.bot?.project))
const ac = computed(() => (panel.value.page === 'ac' ? panel.value.a : undefined))
const record = computed(() => (ac.value ? observations[ac.value.id] : undefined))
const body = ref<HTMLElement>()
// Keep detail disclosures with their own navigation entry, never with a task shared across identities.
const views = new WeakMap<Panel, { offset: number; folds: boolean[]; focus: string }>()
function focusKey(el: Element | null) {
  return el?.id || el?.getAttribute('aria-label') || el?.textContent?.trim() || ''
}
function canvas() {
  return body.value?.querySelector<HTMLElement>('.compose-body') ?? body.value
}
function rememberDetail() {
  const root = canvas()
  if (!root) return
  const folds = Array.from(root.querySelectorAll('details'), (el) => el.open)
  const entry = document.activeElement?.closest('.process-dialog') ? root.querySelector('.task-process-entry') : document.activeElement
  views.set(panel.value, { offset: root.scrollTop, folds, focus: focusKey(entry) })
}
function restoreDetail(p: Panel) {
  const view = views.get(p),
    root = canvas()
  if (!view || !root) return
  root.querySelectorAll('details').forEach((el, i) => (el.open = view.folds[i] ?? el.open))
  if (view.focus)
    Array.from((root.closest('.expanded-task') ?? root).querySelectorAll<HTMLElement>('button, input, textarea, summary'))
      .find((el) => focusKey(el) === view.focus)
      ?.focus({ preventScroll: true })
  root.scrollTop = view.offset
}
const reviewingOrder = computed(
  () => panel.value.page === 'intake' && orderBook.value[panel.value.key]?.review,
)
const directReview = computed(()=>panel.value.page==='intake' && orderBook.value[panel.value.key]?.direct)
const workspaceLabel = computed(() => view.value===0 && mode.value===1 ? '任务看板' :
  view.value===2 && pending.value ? '需要我决定' : tabs[view.value])
const backLabel = computed(() => {
  if (reviewingOrder.value && !directReview.value) return '返回填写'
  const prev = stack.value.at(-1)
  if (!prev && readingFrom.value) return '返回规格'
  if (!prev && botMode.value) return '返回 ' + (botRef.value?.sourceLabel || 'Bot 工作区')
  if (!prev) return '返回' + workspaceLabel.value
  if (prev.page === 'task') return '返回' + (prev.t.bot || prev.t.kind==='本人处理' ? '任务' : '计划') + ' #' + prev.t.id
  if (prev.page === 'ac') return '返回 ' + prev.a.id
  return (
    '返回' +
    {
      reuse: '相关工作',
      new: '计划编辑',
      move: '调整上级',
      brief: ' Bot 草稿',
      intake: '交办任务',
      proof: '联调证据',
      channel: '频道设置',
      changes: '版本对照',
      help: '原型说明',
      reset: '重置演示',
      origin: '会话预览',
    }[prev.page]
  )
})
function back() {
  if (panel.value.page === 'intake' && reviewingOrder.value && !directReview.value) {
    orderBook.value[panel.value.key].review = false
    nextTick(() => {
      canvas()?.scrollTo(0, 0)
      body.value?.querySelector<HTMLElement>('#intent')?.focus()
    })
    return
  }
  const prev = stack.value.pop()
  if (prev) show(prev, true)
  else {
    resumeReader = readingFrom.value
    opened.value = false
  }
}
let trigger: HTMLElement | null = null
function show(p: Panel, back = false) {
  if (!opened.value) {
    readingFrom.value = resumeReader = undefined
    recentChild.value = 0
    trigger = document.activeElement as HTMLElement
    stack.value = []
  } else if (!back) {
    rememberDetail()
    stack.value.push(panel.value)
  }
  responsible.value=''
  panel.value =
    p.page === 'origin' && (isProduct.value || clearedFor(pilot.value, p.item))
      ? { page: 'task', t: p.item }
      : p
  opened.value = true
  nextTick(() => {
    const exit = body.value?.parentElement?.querySelector<HTMLButtonElement>('button.absolute')
    if (exit) {
      exit.setAttribute('aria-label', '关闭整个详情')
      exit.title = '关闭整个详情'
    }
    body.value?.scrollTo(0, 0)
    body.value?.focus({ preventScroll: true })
    if (back) restoreDetail(p)
  })
}
const originBoard = ref<{ panel: Panel; stack: Panel[]; offset: number; trigger: HTMLElement | null; reader?: ReaderLink } | null>(
  null,
)
// A task opened over Bot can itself open this round’s collaboration history.
let taskUnderHistory: typeof originBoard.value = null
let boardFocus: HTMLElement | null = null
function openBot(id = 51, tab: BotTab = '会话', run = '') {
  if (botMode.value && botRef.value && !botRef.value.mayLeave()) return
  if (!botMode.value) {
    boardFocus = document.activeElement?.closest('.process-dialog') && !opened.value
      ? taskPage.value?.querySelector<HTMLElement>('[data-flow-id="' + id + '"] [data-flow-action="process"]') ?? null
      : document.activeElement as HTMLElement | null
  }
  if (opened.value && (!botMode.value || tab === '协作记录')) {
    rememberDetail()
    const source = {
      panel: panel.value,
      reader: readingFrom.value,
      stack: stack.value.slice(),
      offset: body.value?.scrollTop || 0,
      trigger,
    }
    if (botMode.value) taskUnderHistory = source
    else originBoard.value = source
  }
  opened.value = false
  botEntry.value = { id, tab, run, seq: botEntry.value.seq + 1 }
  botMode.value = true
  nextTick(() => document.querySelector<HTMLElement>('.bt-content')?.focus({ preventScroll: true }))
}
function backToBoard() {
  const from = taskUnderHistory || originBoard.value
  if (taskUnderHistory) taskUnderHistory = null
  else {
    botMode.value = false
    originBoard.value = null
  }
  if (!from) {
    nextTick(() => boardFocus?.focus({ preventScroll: true }))
    return
  }
  nextTick(() => {
    show(from.panel)
    readingFrom.value = from.reader
    trigger = from.trigger
    stack.value = from.stack
    nextTick(() => {
      restoreDetail(from.panel)
      body.value?.scrollTo(0, from.offset)
    })
  })
}
function demo() {
  const p = pilot.value
  if (isProduct.value || p.step !== 'vacant' || !p.online || !p.enabled) return
  configure('审查 Bot', false)
  advance()
  advance()
  advance()
  replaceReviewer('质量审查 Bot')
  advance()
  advance()
  openBot(51, '调研与成果')
}
function correct(reason: string) {
  const p = pilot.value
  if (isProduct.value || !reason.trim() || !cited(p)) return
  p.trail.corrections.push({
    adopted: !adopted(p),
    reason,
    at: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
  })
  notify('已更正采用关系 · 原始执行记录保持不变')
}
function clearConversation(id: number, who: string) {
  const key = chatId(id, who)
  if (isProduct.value || pilot.value.trail.cleared.includes(key)) return
  pilot.value.trail.cleared.push(key)
  notify('示例会话已清空，授权成果和执行追踪保留')
}
function publish() {
  const p = pilot.value
  if (isProduct.value || !p.shared) return
  p.trail.published = !p.trail.published
  notify(p.trail.published ? '已恢复调研摘要共享' : '已撤回调研摘要共享')
}
if (location.hash === '#research') demo()
function restore(e: Event) {
  const saved = resumeReader
  resumeReader = undefined
  if (saved && !botMode.value && !opened.value) {
    e.preventDefault()
    reader.value?.restore(saved.position, saved.target)
    return
  }
  if (botMode.value) {
    e.preventDefault()
    if (trigger?.isConnected && trigger.closest('.bt-space')) trigger.focus({ preventScroll: true })
    return
  }
  if (preserveOutsideFocus(e)) return
  e.preventDefault()
  ;(trigger?.isConnected ? trigger : scroll.value)?.focus({ preventScroll: true })
}
function handle(item: Task) {
  if (item.bot || item.stage === 3) return
  item.handled = !item.handled
  notify(item.handled ? '已处理本次待办，任务状态保持不变' : '已恢复到我的工作')
}
function move(item: Task, n: number) {
  if (item.bot) return
  if (item.blocked) return notify('请先核对并解除阻塞')

  item.stage = n
  if (n === 3) item.handled = true
  item.when = '刚刚'
  notify(n === 3 ? '工作已完成，实测与签收记录保持不变' : '任务 #' + item.id + ' 已移至' + stages[n])
}
function prepare(ids: string[]) {
  if (isProduct.value || !ids.length || ids.some((id) => byId(id).excluded)) return
  const key = draftKey(ids)
  draftBook.value[key] ??= freshDraft()
  show({ page: 'brief', ids: ids.slice() })
}
function startPlan(ids: string[], parent?: Task, single = false) {
  if (isProduct.value || !ids.length || ids.some((id) => byId(id).excluded)) return
  const key = draftKey(ids) + '|' + (single ? 'single' : parent?.id || 'root')
  const available = parent ? parent.projects || ['pd-spec'] : projects.map((p) => p.id)
  planBook.value[key] ??= planForm(ids, parent ? available : ['pd-spec'], parent)
  show({ page: 'new', ids: [...ids], key, parent, projects: available })
}
function savePlan(primary: string, inline?: Task) {
  const page = inline ? {
    page: 'new' as const, ids: inline.ids, projects: inline.projects || ['pd-spec'], parent: inline,
    key: draftKey(inline.ids) + '|' + inline.id
  } : panel.value
  if (isProduct.value || page.page !== 'new') return
  const form = planBook.value[page.key]
  const parent = page.parent
  if (
    !form ||
    !form.title.trim() ||
    !form.next.trim() ||
    !form.projects.length ||
    !form.ids.length ||
    !form.projects.every((n) => page.projects.includes(n)) ||
    !form.ids.every((id) => page.ids.includes(id) && !byId(id).excluded) ||
    (parent
      ? !tasks.value.includes(parent) ||
        parent.bot ||
        primary !== parent.primary ||
        !form.ids.every((id) => parent.ids.includes(id))
      : !origins(form.ids).includes(primary))
  )
    return notify('范围已变化，请重新核对。')
  const id = Math.max(...all.value.map((t) => t.id)) + 1
  all.value.unshift({
    id,
    primary,
    parent: parent?.id,
    projects: [...form.projects],
    ids: [...form.ids],
    owner: '我',
    stage: 0,
    title: form.title.trim(),
    next: form.next.trim(),
    todo: form.next.trim(),
    when: '刚刚',
    kind: '跟进',
  })
  delete planBook.value[page.key]
  if (parent) {
    recentChild.value = id
    inlineParent.value = undefined
    if (!inline) back()
    nextTick(() => {
      const row = body.value?.querySelector<HTMLElement>('[data-task="' + id + '"]')
      row?.focus({ preventScroll: true })
      row?.scrollIntoView({ block: 'nearest' })
    })
  } else {
    if (!stack.value.length && !page.key.endsWith('|single')) chosen.value = chosen.value.filter((id) => !form.ids.includes(id))
    show({ page: 'task', t: all.value[0] }, true)
  }
  notify('已创建 #' + id + '，已加入个人待办')
}
function editProgress(item: Task) {
  states23.value[item.id] = item.stage === 2 ? '已完成' : '进行中'
  const note = body.value?.querySelector<HTMLDetailsElement>('.note23')
  if (!note) return
  note.open = true
  note.querySelector('textarea')?.focus()
}
function saveNote(item: Task) {
  const note = notes23.value[item.id]?.trim()
  if (!note || item.bot || isProduct.value) return
  const target = states23.value[item.id]
  if (target && target !== '不变') {
    if (item.blocked && target !== '等待中') return notify('请先核对并解除等待')
    item.blocked = target === '等待中' ? note : undefined
    item.stage = target === '已完成' ? 3 : target === '待核对' ? 2 : 1
    if (item.stage === 3) item.handled = true
    item.when = '刚刚'
  }
  item.next = note
  delete notes23.value[item.id]
  delete states23.value[item.id]
  notify('已更新个人计划，提醒与验收结论保持不变')
}
function reset() {
  botMessages.value = {}
  botDrafts.value = {}
  botMode.value = false
  originBoard.value = null
  clearWriting()
  grouping.value = 'goal'
  rail.value = false
  all.value = structuredClone(seeds)
  pilot.value = initialPilot()
  sync()
  reviewSelection.value = false
  chosen.value = []
  compactGuide.value = true
  acList.value = true
  grouped.value = true
  selectedRequirement.value = 'FR-MUI-09'
  expandedRules.value = []
  readingClause.value = 'AC-MUI-19'
  mode.value = 0
  marker.value = 0
  closed.value = ['FR-MUI-01', 'FR-MUI-06', 'FR-MUI-08']
  opened.value = false
  clear()
  switchView(1)
  historyViews.value = [{ page: locationState() }]
  cursor.value = 0
  notify('已还原示例数据')
}
function fromAC(a: AC) {
  startPlan([a.id])
}
function pickFR(k: string) {
  botMode.value = false
  originBoard.value = null
  clearPage(1)
  requirement.value = k
  opened.value = false
  switchView(1)
}
function setCatalogView(isList: boolean, table = false) {
  acList.value = isList
  grouped.value = table
  void nextTick(() => scroll.value?.scrollTo(0,0))
}
function unblock(item: Task) {
  item.blocked = undefined
  delete states23.value[item.id]
  notify('已解除等待，任务仍在进行中')
}
// This fixture has one ambiguous reference. Its parent still constrains the allowed set.
function confirmReference(item: Task) {
  const refId = item.bot?.reference
  const parent = tasks.value.find((x) => x.id === item.parent)
  const clause = active.find((x) => x.id === refId)
  if (
    isProduct.value ||
    item.id !== 36 ||
    !item.bot ||
    item.bot.scope !== '仅提及' ||
    !clause ||
    !parent?.ids.includes(clause.id) ||
    !clause.fr.includes(item.primary)
  )
    return
  item.ids = [clause.id]
  item.bot.scope = '本版明确'
  delete item.bot.reference
  sync()
  notify('已确认 #36 的分步恢复范围，执行和验收状态不变')
}
function cancelRequest() {
  pilot.value.request.open = false
  pilot.value.checkpoints.push('原任务已取消')
}
const finder = ref<HTMLDialogElement>()
const term = ref('')
const results = computed(() => {
  if (!permitted.value) return []
  const needle = term.value.trim().toLowerCase()
  const items = [
    ...tasks.value.map((t) => ({
      id: '#' + t.id,
      title: t.title,
      match: [t.bot?.project, t.owner, t.ids.join(' ')].join(' '),
      open: () => go(t.id),
    })),
    ...acs.map((a) => ({ id: a.id, title: a.title, match: text(a), open: () => show({ page: 'ac', a }) })),
  ]
  return items
    .filter((x) => (x.id + ' ' + x.title + ' ' + x.match).toLowerCase().includes(needle))
    .slice(0, 24)
})
function openResult(result: { open: () => void }) {
  finder.value?.close()
  result.open()
}
function firstResult(event: KeyboardEvent) {
  if (!event.isComposing && results.value.length) openResult(results.value[0])
}
function find() {
  if (opened.value || botMode.value) return
  term.value = ''
  finder.value?.showModal()
  finder.value?.querySelector('input')?.focus()
}
function shortcuts(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !opened.value && !botMode.value) {
    e.preventDefault()
    find()
  }
}
window.addEventListener('keydown', shortcuts)
onUnmounted(() => window.removeEventListener('keydown', shortcuts))
</script>
<template>
  <LinkedReader ref="reader" :key="pilot.member" v-model="specOpen" v-model:clause="readingClause" :tasks="tasks" :available="permitted"
    @clause="fromReader" @task="fromReader" @board="linkedBoard" />
  <dialog class="finder" ref="finder" aria-label="搜索看板" @click.self="finder?.close()">
    <div class="findbar">
      <Search /><Input
        type="search"
        aria-label="搜索当前看板"
        placeholder="搜工程、任务、Bot 或验收条款"
        v-model="term"
        @keydown.enter.prevent="firstResult"
      />
      <Button variant="ghost" aria-label="关闭搜索" @click="finder?.close()"><X /></Button>
    </div>
    <div class="found">
      <small>当前身份可见 · 任务与验收</small>
      <Button variant="ghost" v-for="r in results" :key="r.id" @click="openResult(r)"
        ><span>{{ r.id }}</span
        >{{ r.title }}</Button
      >
      <p v-if="!results.length">没有匹配的内容</p>
    </div>
  </dialog>
  <header
    v-if="botMode"
    id="workbench-topbar"
    class="workbench-topbar bot-shell-bar"
    data-conversation="true"
    aria-label="工作台顶栏"
  ></header>
  <header v-else class="chrome workbench-topbar">
    <span class="window-controls" aria-hidden="true"><i/><i/><i/></span>
    <Button
      variant="ghost"
      class="railbutton"
      aria-label="切换侧栏"
      :aria-expanded="rail"
      @click="rail = !rail"
      ><PanelLeft
    /></Button>
    <div class="nav-history">
      <Button variant="ghost" aria-label="后退" :disabled="!cursor" @click="stepView(-1)"
        ><ChevronLeft
      /></Button>
      <Button
        variant="ghost"
        aria-label="前进"
        :disabled="cursor === historyViews.length - 1"
        @click="stepView(1)"
        ><ChevronRight
      /></Button>
    </div>
    <strong class="pagepath">任务</strong>
    <a class="sample" href="./linked.html#bots" target="_blank" rel="noopener" title="两题回执专项">P4 模拟 · 两题回执 ↗</a>
    <Button variant="ghost" class="module-btn p4-spec" @click="specOpen = true"><FileCheck />规格</Button>
    <Button variant="ghost" class="module-btn" @click="openBot(0)"><Bot />Bot</Button>
    <div class="grow"></div>
    <Button variant="outline" class="topbar-search-pill" aria-label="搜索看板" @click="find"
      ><Search /><span>搜索工程、任务、验收…</span><kbd>⌘ K</kbd></Button
    >
    <div class="viewas">
      <small>演示身份</small>
      <div class="seg">
        <Button
          v-for="(name, i) in ['林舟 · 研发', '苏晴 · 产品', '顾言 · 测试']"
          :key="name"
          variant="ghost"
          :aria-pressed="identities[i] === pilot.member"
          @click="identities[i] !== pilot.member && changeUser(false, identities[i])"
          >{{ name }}</Button
        >
      </div>
    </div>
    <Button
      v-if="!botMode"
      variant="ghost"
      class="bell19"
      aria-label="查看待处理事项"
      title="查看待处理事项"
      @click="queryMine"
      ><Bell /><i v-if="pending"
    /></Button>
    <Button
      variant="ghost"
      class="small"
      title="演示说明"
      aria-label="演示说明"
      @click="show({ page: 'help' })"
      ><Info
    /></Button>
    <Button variant="ghost" class="small" title="重置演示" aria-label="重置" @click="show({ page: 'reset' })"
      ><RotateCcw
    /></Button>
  </header>
  <div
    class="layout"
    :class="{ wide19: rail, 'app-shell': botMode }"
    :data-bot-workspace="botMode || undefined"
  >
    <aside v-if="!botMode" aria-label="工作台导航" class="rails19">
      <nav class="workbench-rail" aria-label="主导航">
        <div class="rail-link" title="工作台 · 原型示意"><PanelsTopLeft /><span>工作台</span></div>
        <Button variant="ghost" class="rail-link" aria-label="规格" title="规格" @click="specOpen = true"><FileCheck /><span>规格</span></Button>
        <div class="rail-link" title="知识库 · 原型示意"><BookOpen /><span>知识库</span></div>
        <Button
          variant="ghost"
          class="rail-link"
          aria-current="page"
          aria-label="任务"
          title="任务"
          @click="switchView(1)"
          ><ListTodo /><span>任务</span></Button
        >
        <Button variant="ghost" class="rail-link" aria-label="Bot" title="Bot 工作区" @click="openBot(0)"
          ><Bot /><span>Bot 工作区</span></Button
        >
        <span class="grow" />
        <div class="rail-link" title="记忆 · 原型示意"><Brain /><span>记忆</span></div>
        <div class="rail-link" title="研发关联 · 原型示意"><GitBranch /><span>研发关联</span></div>
        <div class="rail-link" title="本机设置 · 原型示意"><Settings /><span>本机设置</span></div>
        <hr />
        <Button
          variant="ghost"
          class="rail-link"
          title="切换演示身份"
          aria-label="切换演示身份"
          @click="changeUser(false, identities[(identities.indexOf(pilot.member) + 1) % 3])"
          ><CircleUserRound /><span>{{ members[pilot.member] }}</span></Button
        >
        <Button
          variant="ghost"
          class="rail-link"
          :aria-label="rail ? '收起侧栏' : '展开侧栏'"
          @click="rail = !rail"
          ><component :is="rail ? PanelLeftClose : PanelLeftOpen" /><span>收起侧栏</span></Button
        >
      </nav>
      <nav v-show="rail" class="project-rail" aria-label="工程">
        <small>工程</small>
        <Button
          variant="ghost"
          class="project-shortcut"
          v-for="pr in projects"
          :key="pr.id"
          :aria-label="pr.id"
          :title="pr.id"
          :aria-current="view === 0 && project === pr.id ? 'page' : undefined"
          @click="pickProject(pr.id)"
          ><img :src="pr.icon" alt="" />{{ pr.name }}</Button
        >
      </nav>
    </aside>
    <BotSpace
      v-if="botMode"
      :key="pilot.member"
      :p="pilot"
      ref="botRef"
      v-model:drafts="botDrafts"
      v-model:messages="botMessages"
      :covered="opened"
      :entry="botEntry"
      :tasks="tasks"
      :back-label="originBoard ? '返回原位置' : '返回' + workspaceLabel"
      :todos="actions.filter((a) => a.task.bot && !a.done)"
      @back="backToBoard"
      @board="actor => linkedBoard('', actor)"
      @identity="changeUser(false, $event)"
      @help="show({ page: 'help' })"
      @reset="show({ page: 'reset' })"
      @task="fromBotTask"
      @ac="show({ page: 'ac', a: byId($event) })"
      @correct="correct"
      @clear="clearConversation"
      @publish="publish"
      @demo="demo"
    />
    <main ref="taskPage" v-show="!botMode" class="workspace task-page" :data-page="view">
      <TabsRoot class="acb-navigation" activation-mode="manual" :model-value="activeTab" @update:model-value="selectTab">
        <TabsList class="task-tabs" aria-label="任务视图">
          <TabsTrigger as-child value="scope">
            <Button variant="ghost" :aria-pressed="view===1"><ListChecks/><span class="p4-full">需求与验收</span><span class="p4-short">需求</span> <span v-if="permitted" class="total">{{Object.keys(fr).length}}</span></Button>
          </TabsTrigger>
          <TabsTrigger as-child value="board">
            <Button variant="ghost" :aria-pressed="view===0 && mode===1"><Columns3/><span class="p4-full">任务看板</span><span class="p4-short">看板</span></Button>
          </TabsTrigger>
          <TabsTrigger as-child value="team">
            <Button variant="ghost" :aria-pressed="view===0 && mode!==1"><History/><span class="p4-full">执行记录</span><span class="p4-short">执行</span></Button>
          </TabsTrigger>
          <TabsTrigger v-if="view===2 || pending" as-child value="inbox">
            <Button variant="ghost" :aria-pressed="view===2"><Inbox/><span class="p4-full">{{pending?'需要我决定':'我的事项'}}</span><span class="p4-short">{{pending?'待决定':'事项'}}</span> <span v-if="permitted && pending" class="total">{{pending}}</span></Button>
          </TabsTrigger>
          <TabsIndicator class="p4-indicator" aria-hidden="true" />
        </TabsList>
        <div class="acb-heading acb-line">
        <div class="acb-line channel-label" :title="pilot.shared ? '4 个工程 · 团队协作' : '自动同步已关闭'">
          <Users />SCRM 研发群
        </div>
        <span class="local19" v-if="!pilot.shared">同步已关闭</span>
        <Button v-if="canAssign && pageWidth >= 760" class="primary" @click="intake()"><Plus />普通交办</Button>
        <DropdownMenuRoot v-model:open="moreOpen" :modal="false">
          <DropdownMenuTrigger ref="moreButton" data-slot="dropdown-menu-trigger" class="clause-actions is-icon"
            aria-label="更多任务操作" title="更多"><Ellipsis /></DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent class="clause-action-menu" data-slot="dropdown-menu-content"
              align="end" :collision-padding="8" :side-offset="5" hide-when-detached @close-auto-focus="closeAutoFocus">
              <DropdownMenuItem v-if="!pending && view!==2" data-slot="dropdown-menu-item" @select="chooseMore('inbox')"><Inbox />我的事项</DropdownMenuItem>
              <DropdownMenuItem v-if="canAssign && pageWidth < 760" data-slot="dropdown-menu-item" @select="chooseMore('assign')"><Plus />普通交办</DropdownMenuItem>
              <DropdownMenuItem data-slot="dropdown-menu-item" @select="chooseMore('refresh')"><RefreshCw />刷新看板</DropdownMenuItem>
              <DropdownMenuItem v-if="!isProduct" data-slot="dropdown-menu-item" @select="chooseMore('channel')"><SlidersHorizontal />频道设置</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenuRoot>
        </div>
      </TabsRoot>
      <template v-if="permitted">
        <div v-if="view===0 && mode!==1" class="acb-states p4-exec-modes" role="group" aria-label="执行记录范围">
          <Button variant="ghost" :aria-pressed="mode===3" @click="switchView(0,3)"><Bot/>本版进展</Button>
          <Button variant="ghost" :aria-pressed="mode!==3" @click="mode===3 && switchView(0,0)"><List/>工作明细</Button>
        </div>
        <div v-if="view === 0 && mode!==3" class="acb-states p4-filter" :class="{ more: filtersOpen, 'has-bot': activeBot }">
          <Button v-if="previous" variant="ghost" class="p4-return" @click="stepView(-1)"><ArrowLeft/>
            {{ previous.bot ? '返回 Bot 总览' : previous.reader ? '返回规格' : '返回需求与验收' }}
          </Button>
          <Button variant="ghost" :aria-pressed="editionOnly" @click="editionOnly=true">本版</Button>
          <Button variant="ghost" :aria-pressed="!editionOnly" @click="editionOnly=false;boardClause=''">{{ mode===1 ? '全部工作' : '跨版本' }}</Button>
          <Button v-if="boardClause" variant="outline" @click="boardClause=''">{{boardClause}} <X/></Button>
          <template v-if="originFilter!=='personal'">
          <Button v-for="name in ['全部任务','我负责的','我发起的']" class="p4-assignment" :key="name" variant="ghost" :aria-pressed="assignment === name" @click="assignment = name">{{ name }}</Button>
          <Button class="p4-assignment" variant="ghost" :aria-pressed="waitsForMe" @click="waitsForMe=!waitsForMe" title="只显示有待我决定事项的任务，每项任务计一次">仅看待决定</Button>
          <small v-if="waitsForMe" role="status" class="decision-count" title="当前范围内待我决定的事项">{{visible.length}} 项任务 · {{visibleDecisions}} 条待办</small>
          </template>
        </div>
        <div v-if="view===1" class="p4-edition">
          <Button variant="ghost" class="p4-source" aria-label="查看当前规格" @click="readFromTask"><FileText/>移动端 MVP</Button>
          <div class="p4-source-hint">
            <code>{{ digest }}</code>
            <span>{{Object.keys(fr).length}} 项需求 · {{acs.length}} 条验收</span>
            <Button variant="ghost" class="p4-read-source" @click="readFromTask"><FileText/>查看原版条款</Button>
            <Button variant="ghost" aria-label="版本对照" @click="show({ page:'changes' })"><GitCompareArrows/>版本对照</Button>
          </div>
          <div class="acb-modes" role="group" aria-label="需求与验收视图">
            <Button variant="ghost" :aria-pressed="acList && !grouped" aria-label="验收列表" @click="setCatalogView(true)"><List/>列表</Button>
            <Button variant="ghost" :aria-pressed="acList && grouped" aria-label="分组表" @click="setCatalogView(true,true)"><FolderTree/>分组</Button>
            <Button variant="ghost" :aria-pressed="!acList" aria-label="验收看板" @click="setCatalogView(false)"><Columns3/>看板</Button>
          </div>
        </div>
        <div v-if="!inRequirements && (view!==0 || mode!==3) && (view!==2 || inboxSearch)" class="acb-tools" :class="{ more: filtersOpen }">
          <span v-if="view === 1 && reviewSelection" class="review17">所选验收 · {{ chosen.length }} 条</span>
          <div v-else class="acb-search">
            <Search /><Input
              v-model="query"
              type="search"
              aria-label="搜索"
              :placeholder="
                view === 2 ? '搜索待办、任务或编号' : view === 1 ? '搜需求、验收或编号' : '搜任务、编号或技能'
              "
            />
          </div>
          <Button
            variant="outline"
            v-if="view !== 0 && (view !== 1 || !reviewSelection)"
            class="acb-filter"
            :class="{ dirty: filtered }"
            aria-label="筛选"
            :aria-expanded="filtersOpen"
            @click="filtersOpen = !filtersOpen"
            ><SlidersHorizontal
          /></Button>
          <div class="board-filters">
            <template v-if="view === 0">
              <Choice v-if="mode === 0" :class="{ 'active-type': grouping !== 'goal' }" label="分组方式" v-model="grouping" :options="groups" />
              <Choice v-if="originFilter!=='personal'" :class="{ 'active-type': !!activeBot }" label="实际执行者" :options="{all:'全部执行者',...Object.fromEntries(actors.map(a=>[a,a]))}" :model-value="activeBot || 'all'" @update:model-value="activeBot = $event==='all'?'':$event" />
              <Button variant="outline" size="sm" class="work-filter-toggle" :aria-expanded="filtersOpen"
                :aria-label="filtersOpen ? '收起筛选' : '更多筛选'" @click="filtersOpen=!filtersOpen">
                <SlidersHorizontal />{{filtersOpen ? '收起筛选' : '更多筛选'}}<b v-if="extraFilters">{{extraFilters}}</b>
              </Button>
              <Choice v-if="filtersOpen || project!=='all'" label="筛选执行工程" v-model="project" :options="projectOptions" />
            </template>
            <Choice
              v-if="view === 0 && (filtersOpen || owner!=='all')"
              v-model="owner"
              label="选择负责人"
              :options="{ all: '全部负责人', ...names }"
            />
            <Choice
              v-if="view === 0 && !isProduct && (filtersOpen || originFilter!==defaultSource)"
              v-model="originFilter"
              @update:model-value="resetSource"
              label="工作来源"
              :options="{ all: '全部来源', team: '团队工作', personal: '个人与本机' }"
            />
            <Choice
              v-if="view === 1 && !reviewSelection"
              v-model="requirement"
              label="选择需求"
              :options="frOpts"
            />
            <Choice v-if="view === 2 && scopeActions !== 'plans'" label="待办类型" v-model="todoType" :options="actionTypes" />
            <Button
              v-if="filtered && hasResults && !(view === 1 && reviewSelection)"
              variant="ghost"
              class="small clear17"
              @click="clearPage(view, true)"
              >清除筛选</Button
            >
          </div>
          <span class="grow" />
          <span class="count17" v-if="view === 2"
            ><CircleUserRound />{{
              scopeActions === 'plans' ? '仅自己可见' : filtered ? '匹配 ' + (scopeActions==='all'?agenda:filteredActions).length + ' 项' : members[pilot.member] + ' · 我的工作'
            }}</span
          >
          <div v-else-if="view === 0" class="acb-modes">
            <Button
              v-for="(ic, i) in [FolderTree, Columns3, List]"
              :key="i"
              variant="ghost"
              :aria-label="['层级', '看板', '列表'][i]"
              :aria-pressed="mode === i"
              @click="switchView(0, i)"
              ><component :is="ic" /><span>{{ ['层级', '看板', '列表'][i] }}</span></Button
            >
          </div>
        </div>
        <div v-if="view === 2" class="acb-states p4-inbox-states" aria-label="待办状态">
          <Button
            v-for="v in inboxStates.filter(row => !isProduct || row.key !== 'plans')"
            :key="v.key"
            variant="ghost"
            :aria-pressed="scopeActions === v.key"
            @click="scopeActions = v.key; expandedDone = v.key === 'done'"
            ><component :is="v.icon" />{{ v.label }} <b>{{ v.key==='all' ? agenda.length : v.key === 'plans' ? personalPlans.length : inboxRows(v.key).length }}</b></Button
          >
          <Button variant="ghost" aria-label="搜索与筛选" class="p4-inbox-search" :aria-expanded="inboxSearch"
            @click="inboxSearch=!inboxSearch"><Search/><span v-if="!inboxSearch && (query || todoType!=='all')">已筛选</span></Button>
        </div>
        <div v-if="view === 0 && mode!==3" class="p4-status" :class="{ showConnection: filtersOpen || !pilot.online }">
          <Choice label="按任务阶段筛选" :model-value="'stage'+focusPhase"
            :options="Object.fromEntries([['stage-1', '全部阶段 · ' + matchingTasks.length], ...phaseCounts.map((s,i)=>['stage'+i, s.name + ' · ' + s.count])])"
            @update:model-value="focusPhase=Number($event.slice(5))" />
         <div class="acb-states">
          <Button variant="ghost" :aria-pressed="focusPhase === -1" @click="focusPhase = -1"
            >{{ project !== 'all' || owner !== 'all' || query.trim() ? '匹配' : '全部' }}
            <b>{{ matchingTasks.length }}</b></Button
          >
          <Button
            v-for="(stat, i) in phaseCounts"
            :key="i"
            variant="ghost"
            :aria-pressed="focusPhase === i"
            @click="focusPhase = focusPhase === i ? -1 : i"
            ><component class="stat-icon22" :class="'phase22-' + i" :is="statusIcons[i]" />{{ stat.name }}
            <b>{{ stat.count }}</b></Button
          >
         </div>
          <RunPlayback v-if="mode===1 && !isProduct" class="p4-board-replay flow-inline" :p="pilot" :items="visible"
            :visible="!botMode && !opened && !specOpen" />
          <Button
            v-if="!isProduct"
            variant="ghost"
            class="connection"
            :class="{ offline: !pilot.online }"
            @click="connect"
            ><component :is="pilot.online ? Monitor : WifiOff" />研发端{{ pilot.online ? '在线' : '离线' }} ·
            {{ pilot.online ? '模拟断开' : '重连' }}</Button
          >
        </div>
        <div v-if="view === 1 && !reviewSelection && !inRequirements" class="acb-states">
          <Button variant="ghost" :aria-pressed="scope === 'all'" @click="scope = 'all'"
            >全部 <b>{{ matchingAC.length }}</b></Button
          >
          <Button
            v-for="(name, i) in scopeStates"
            :key="name"
            variant="ghost"
            :aria-pressed="scope === name"
            @click="scope = scope === name ? 'all' : name"
            ><component
              class="stat-icon22"
              :class="'phase22-' + [1, 0, 4, 0][i]"
              :is="[CircleDot, CircleDashed, CircleCheck, CircleCheck][i]"
            />{{ name }} <b>{{ totals[i] }}</b></Button
          >
          <small>统计本版可见工作 · 本期 {{ currentClauseCount }} 条</small>
        </div>
        <ActionGuide
          v-if="view === 1 && !isProduct && chosen.length"
          v-model="compactGuide"
          :count="chosen.length"
          :ids="chosen"
          :outside="hiddenCount"
           :related="teamOverlap"
          :ongoing="assigned(chosen).some(t=>t.stage!==3)"
          @start="startHere(chosen,true)"
          :reviewing="reviewSelection"
          :shared="pilot.shared"
          @review="reviewChosen"
          @clear="chosen = []"
          @plan="startPlan(chosen)"
          @brief="prepare(chosen)"
          @assign="intake(chosen)"
        />
      </template>
      <div
        class="active17"
        v-if="
          permitted &&
          !filtersOpen &&
          ((view === 1 && !inRequirements && !reviewSelection && requirement !== 'all') ||
            (view === 2 && (scopeActions !== 'open' || todoType !== 'all')))
        "
      >
        <span v-if="view === 1">{{ requirement }} · {{ fr[requirement] }}</span>
        <span v-if="view === 2">{{
          [
            scopeActions === 'done' ? '已处理' : scopeActions === 'open' ? '待处理' : '',
            todoType === 'all' ? '' : todoType,
          ]
            .filter(Boolean)
            .join(' · ')
        }}</span>
        <Button variant="ghost" @click="filtersOpen = true; if(view===2) inboxSearch=true">调整筛选</Button>
      </div>
      <div ref="scroll" class="scroll" tabindex="-1">
        <div v-if="isProduct && !pilot.shared" class="blank">
          <Users />
          <h3>暂无可见的频道工作</h3>
          <p>此演示身份未获团队共享授权。</p>
        </div>
        <ExecutionOverview v-else-if="view===0 && mode===3" :items="progressTasks" :pilot="pilot"
          :visible="!botMode && !opened && !specOpen" @open="go" @record="run=>openBot(run.task.id,'工作记录',run.ref)"
          @requirements="switchView(1)" />
        <TaskRows v-else-if="view === 2 && scopeActions === 'plans' && !isProduct"
          :items="personalPlans" :mine="false" @open="go($event.id)" @handle="handle" />
        <InboxList
          v-else-if="view === 2"
          :items="scopeActions==='all'?agenda:filteredActions"
          :by-action="scopeActions==='all'"
          :filtered="filtered"
          v-model:expanded="expandedDone"
          @open="go"
          @handle="handle"
          @clear="clearPage()"
        />
        <RequirementOverview v-else-if="inRequirements" ref="master" :key="pilot.member"
          :items="visibleAC" :pilot="pilot" :readonly="isProduct" :chosen="chosen" :state="state" :linked="linked"
          v-model:current="selectedRequirement" v-model:query="query" v-model:scope="requirement"
          v-model:status="scope" v-model:expanded="expandedRules"
          @toggle="toggle" @quick="quick" @open="a=>show({ page:'ac', a })" @clear="clearPage(1)"
          @board="linkedBoard" @work="go" @source="readEvidence" />
        <div v-else-if="!hasResults" class="blank">
          <Search />
          <h3>没有匹配的{{ view === 1 ? '验收' : '任务' }}</h3>
          <p v-if="filtered">可清除筛选条件，或切换视图查看其他范围。</p>
          <Button v-if="filtered" variant="outline" @click="clearPage(view, true)">清除筛选</Button>
          <Button v-else-if="view === 0 && (boardClause || editionOnly)" variant="outline" @click="boardClause='';editionOnly=false">查看全部工作</Button>
        </div>
        <TaskTree
          v-else-if="view === 0 && mode === 0"
          ref="tree"
          :product="isProduct"
          :tasks="boardTasks"
          :grouping="grouping"
          :shown="visible"
          :filtering="filtered"
          v-model:closed="closed"
          v-model:marker="marker"
          @open="(item) => show({ page: 'task', t: item })"
          @ac="(id) => show({ page: 'ac', a: byId(id) })"
          @add="addChild"
          @handle="handle"
          @scope="pickFR"
          @bot="openBot"
          @origin="preview"
        />
        <TaskColumns v-else-if="view === 0 && mode === 1" class="taskboard" :lanes="columns"
          v-model:folded="foldedStages" v-model:reveal="showEnded" :status="phases[focusPhase] || ''"
          @status="stage => focusPhase = phases[focusPhase] === stage ? -1 : phases.indexOf(stage)"
          v-slot="{ item,stage }">
          <TaskSampleCard :task="item" :pilot="pilot" :needs="needs(item)" :stage="stage" :cross="!editionOnly"
            @open="show({ page:'task', t:item })"
            @clause="id => show({ page:'ac', a:byId(id) })"
            @record="run => openBot(item.id,'工作记录',run)" />
        </TaskColumns>
        <ScopeBoard
          v-else-if="view === 1 && !acList"
          :items="visibleAC"
          :pilot="pilot"
          :readonly="isProduct"
          :chosen="chosen"
          :state="state"
          :linked="linked"
          @toggle="toggle"
          @quick="quick"
          @open="(a) => show({ page: 'ac', a })"
        />
        <RequirementList
          v-else-if="view === 1"
          v-model:folded="foldedFr"
          :query="query"
          :items="visibleAC"
          :requirement="requirement"
          :pilot="pilot"
          :readonly="isProduct"
          :chosen="chosen"
          :state="state"
          :linked="linked"
          @toggle="toggle"
          @quick="quick"
          @open="(a) => show({ page: 'ac', a })"
        />
        <TaskRows
          v-else
          :items="visible"
          :mine="view === 2"
          @open="(item) => show({ page: 'task', t: item })"
          @handle="handle"
        />
      </div>
    </main>
  </div>
  <Sheet v-model:open="opened">
    <SheetContent
      class="drawer acb-sheet"
      :class="{
        'expanded-task': contextShown,
        detail21: !!ac || !!t || panel.page === 'channel' || panel.page === 'changes',
        composer18: ['new', 'brief', 'intake'].includes(panel.page),
      }"
      @escape-key-down.prevent="back"
      @close-auto-focus="restore"
    >
      <div class="drawerhead" data-slot="sheet-header">
        <Button v-if="stack.length || reviewingOrder || t || ac" class="back23" variant="ghost" @click="back"
          ><ArrowLeft />{{ backLabel }}</Button
        >
        <SheetTitle>{{
          panel.page==='reuse'?'相关工作':panel.page === 'intake'
            ? panel.ids.length ? '交给 Bot' : '交办任务'
            : panel.page === 'changes'
              ? '版本对照'
              : panel.page === 'channel'
                ? '频道设置'
                : panel.page === 'proof'
                  ? '联调证据'
                  : originItem
                    ? 'Bot 原会话预览'
                    : panel.page === 'brief'
                      ? '准备 Bot 草稿'
                      : t
                        ? (t.bot || t.kind==='本人处理' ? '任务 #' : '个人计划 #') + t.id
                        : ac
                          ? ac.id
                          : panel.page === 'new'
                            ? parentTask
                              ? '添加子任务'
                              : '建个人计划'
                            : moving
                              ? '调整上级'
                              : panel.page === 'reset'
                                ? '重置演示'
                                : '原型说明'
        }}</SheetTitle>
        <Button v-if="canExpand && panel.page === 'task'" class="task-expand" variant="ghost" :aria-expanded="contextShown"
          @click="panel.expanded = !panel.expanded">
          <Minimize2 v-if="contextShown" /><Maximize2 v-else />{{ contextShown ? '收起两侧' : '展开详情' }}
        </Button>
        <SheetDescription>{{
          panel.page === 'new' || moving || (t && !t.bot)
            ? '本机可见'
            : panel.page === 'brief'
              ? '仅本页暂存'
              : panel.page === 'intake' && !pilot.shared
                ? '仅本机 · 模拟数据'
                : t?.bot?.archivedIds
                  ? '移动端 MVP · 旧版 ' + prior.revision
                  : (t ?? originItem)?.bot?.scope === '旧版'
                    ? '旧版记录 · 不计入本版'
                    : (t && !t.primary) || panel.page === 'intake' || panel.page === 'channel'
                      ? 'SCRM 研发群 · 模拟数据'
                      : '看板基准 · ' + digest
        }}</SheetDescription>
      </div>
      <section v-if="contextShown && t" class="task-side assignment" aria-label="任务来源与分工">
        <h3><UserRound />分工</h3>
        <dl>
          <dt>负责人</dt><dd>{{ lead(t) }}</dd>
          <template v-if="t.assignedBy"><dt>发起人</dt><dd>{{ t.assignedBy }}</dd></template>
          <dt>执行</dt>
          <dd>
            <button v-if="t.bot && t.owner !== '未配置' && t.owner !== '林舟'" type="button"
              :aria-label="'打开' + t.owner + '会话'" @click="openBot(t.id)">{{ t.owner }}<ChevronRight /></button>
            <template v-else>{{ t.bot ? t.owner : '由我跟进' }}</template>
          </dd>
        </dl>
        <template v-if="t.ids.length && !t.bot?.archivedIds && t.bot?.scope !== '旧版'">
          <h3><Layers3 />关联规格</h3>
          <p>移动端 MVP</p>
          <button v-if="t.ids.length === 1" type="button" @click="show({ page: 'ac', a: byId(t.ids[0]) })">
            {{ t.ids[0] }}<ChevronRight />
          </button>
          <button v-else type="button" @click="revealBasis">查看 {{ t.ids.length }} 条验收<ChevronRight /></button>
        </template>
      </section>
      <div ref="body" class="drawerbody" tabindex="-1">
        <section v-if="panel.page==='reuse'" class="d21">
          <h3>{{ assigned(panel.ids).length ? '优先继续已有工作' : '确认处理范围' }}</h3>
          <p v-for="id in panel.ids" :key="id">
            <b>{{ id }}{{ panel.batch && !visibleOnly([id]).length ? ' · 筛选外' : '' }}</b>
            {{ byId(id).title }} · {{ byId(id).fr.join('、') }}
          </p>
          <Button v-if="panel.batch && visibleOnly(panel.ids).length && visibleOnly(panel.ids).length < panel.ids.length"
            variant="outline" @click="panel.ids=visibleOnly(panel.ids); panel.primary=''">只处理当前可见</Button>
          <Choice v-if="origins(panel.ids).length > 1" v-model="panel.primary" label="主需求"
            :options="Object.fromEntries(origins(panel.ids).map(k => [k, k+' '+fr[k]]))" />
          <TaskLinks v-if="assigned(panel.ids).length" :items="assigned(panel.ids)" @open="go" />
        </section>
        <Intake
          v-else-if="panel.page === 'intake' && orderBook[panel.key]"
          v-model="orderBook[panel.key]"
          @close="back"
          :p="pilot"
          :tasks="tasks"
          :selected="panel.ids"
          :next-id="Math.max(...all.map((x) => x.id)) + 1"
          @create="register"
          @open="go"
          @mine="queryMine"
        />
        <section v-else-if="panel.page === 'changes'" class="d21 compare22">
          <div class="d21-title"><h2>移动端 MVP · 版本对照</h2></div>
          <div class="diff22"><GitCompareArrows />63 条验收<span>62 行相同</span><b>1 行有变化</b></div>
          <small>仅对照采样时的验收行。其他正文也有改动。</small>
          <div class="factlist">
            <small>看板基准</small><span>a9fce00 · {{ digest }}</span
            ><small>工作区快照</small><span>未提交 · 718d4a33e272</span>
          </div>
          <h3><FileText />条款有变化</h3>
          <div class="callout warn">
            <b>AC-MUI-11 · 触控与无障碍反馈</b>从第 473 行移至 477
            行。增加标题栏下拉关闭、二级详情返回焦点和减少动效时的检查。
          </div>
          <p>
            {{
              linked('AC-MUI-11').length
                ? '以下工作需要核对触控变化，暂不迁移旧证据。'
                : '当前没有明确关联 11 的团队工作，不自动建卡。'
            }}
          </p>
          <Button
            v-for="item in linked('AC-MUI-11')"
            :key="item.id"
            variant="outline"
            class="related"
            @click="go(item.id)"
            >#{{ item.id }} {{ item.title }}<ChevronRight
          /></Button>
          <h3><Search />条文相同，需核对上下文</h3>
          <p>19、33 需核对 #53 的实际候选。63 仅移动行号，失权分支仍需验证。</p>
          <Button
            v-for="id in ['AC-MUI-11', 'AC-MUI-19', 'AC-MUI-33', 'AC-MUI-63']"
            :key="id"
            variant="outline"
            class="related"
            @click="show({ page: 'ac', a: byId(id) })"
          >
            <span
              ><small
                >{{ id }} · 基准行 {{ byId(id).line }} → {{ byId(id).line + 4 }} ·
                {{ linked(id).length }} 项明确关联</small
              >{{ byId(id).title }}</span
            ><ChevronRight />
          </Button>
          <div class="setupbox">
            <b>模拟变更 · 失权规则调整</b>
            <p>
              若 63 的失权条件改动，#32 需重新核对，#27 的取消刷新记录留在原版。提醒补建 #50
              不受此项变更影响。
            </p>
            <Button variant="outline" @click="go(32)">查看 #32 接续与版本核对</Button>
          </div>
          <p class="footnote">
            打开条款查看基准工作。未切换版本，旧证据仍留在原版。#32 的规格变化选项为独立模拟。
          </p>
        </section>
        <ChannelSettings
          v-else-if="panel.page === 'channel'"
          :projects="projects"
          :p="pilot"
          @save="settings"
          @close="opened = false"
        />
        <template v-else-if="panel.page === 'proof'"
          ><h2>取消提醒后的计划补建</h2>
          <Proof :p="pilot" :version="panel.version" locate @run="openBot(53, '工作记录', $event)" /><Button
            variant="outline"
            class="routebtn"
            @click="go(53)"
            >查看 #53 联调记录</Button
          ></template
        >
        <SourcePreview
          v-else-if="originItem"
          :item="originItem"
          :assigned="members[pilot.request.assignee]"
          :tasks="tasks"
          @open="preview"
          @ac="(id) => show({ page: 'ac', a: byId(id) })"
          @request="go(32)"
        />
        <BotBrief
          v-else-if="panel.page === 'brief' && draftBook[draftKey(panel.ids)]"
          v-model="draftBook[draftKey(panel.ids)]"
          :ids="panel.ids"
          :tasks="team"
          @open="go"
          @close="back"
          @convert="intake(panel.ids, draftBook[draftKey(panel.ids)])"
        />
        <WorkDetail
          v-else-if="t && inDelivery(t)"
          :context-shown="contextShown"
          :key="t.id"
          :t="t"
          :p="pilot"
          :children="children"
          :project-icon="projects.find((pr) => pr.id === t?.bot?.project)?.icon"
          @configure="configure"
          @replace="replaceReviewer"
          @advance="advance"
          @open="go"
          @proof="show({ page: 'proof' })"
          @bot="openBot(t.id, $event)"
          @record="openBot(t.id, '工作记录', $event)"
          @locate="locate(t)"
          @fr="pickFR"
          @ac="show({ page: 'ac', a: byId($event) })"
        >
          <Acceptance v-if="t.id === 50 && pilot.step === 'done'" :t="t" :p="pilot" @sign="sign" />
        </WorkDetail>
        <section v-else-if="t" class="d21 rest-task" :key="t.id">
          <div class="d21-path" v-if="t.primary">
            <Layers3 /><Button variant="ghost" @click="pickFR(t.primary)"
              >{{ t.primary }} · {{ fr[t.primary] }}</Button
            >
            <template v-for="a in parents" :key="a.id"
              ><ChevronRight /><Button variant="ghost" :title="a.title" @click="show({ page: 'task', t: a })"
                >#{{ a.id }} <span class="parent-label22">{{ a.title }}</span></Button
              ></template
            >
          </div>
          <div class="d21-title">
            <h2>{{ t.title }}</h2>
            <WorkState :task="t" />
          </div>
          <div class="d21-meta">
            <template v-if="!contextShown">
            <Button
              v-if="t.bot && t.owner !== '未配置' && t.owner !== '林舟'"
              class="task-bot-link"
              variant="ghost"
              :aria-label="'打开' + t.owner + '会话'"
              @click="openBot(t.id)"
              ><img :src="owners[t.owner] || owners['审查 Bot']" alt="" />{{ t.owner
              }}<ChevronRight /></Button
            ><template v-else
              ><UserRoundPlus class="vacant22" v-if="t.owner === '未配置'" /><img
                v-else
                :src="owners[t.owner] || owners['审查 Bot']"
                alt=""
              />{{ t.bot ? t.owner : '由我跟进' }}</template
            >
            <span v-if="t.bot"><UserRound />{{ lead(t) }}</span>
            </template>
            <span v-if="t.bot"
              ><img v-if="taskProject && !t.local" :src="taskProject.icon" alt="" />{{
                t.local ? '本机记录' : t.bot.project
              }}</span
            >
            <span v-if="!t.bot" class="projects23">{{ (t.projects || ['pd-spec']).join('、') }}</span>
            <span v-else-if="!t.work">{{ source(t) }}</span>
            <Button
              v-if="!children.length && !t.work && !isProduct && t.bot?.kind !== '待派发工作'"
              variant="ghost"
              @click="locate(t)"
              ><FolderTree />定位层级</Button
            >
          </div>
          <div v-if="t.bot && t.owner !== '未配置' && t.owner !== '林舟' && (topicFor(t.id) || clearedFor(pilot,t))" class="d21-tools">
            <Button
              v-if="topicFor(t.id) && (!inDelivery(t) || canRead(pilot))"
              variant="ghost"
              @click="openBot(t.id, '调研与成果')"
              ><BookOpen />调研与成果</Button
            >
            <small v-if="clearedFor(pilot, t)">原会话已清空</small>
          </div>
          <details class="d21-more" v-if="!isProduct && pilot.shared && pilot.online && sharedTask(t) && t.stage!==3">
            <summary>更多设置<ChevronRight/></summary>
            <div class="d21-info">
              <Label>指定负责人 · 当前 {{lead(t)}}</Label>
              <Choice label="指定负责人" v-model="responsible" :options="lead(t)==='林舟'?{'顾言':'顾言 · 测试'}:{'林舟':'林舟 · 研发'}"/>
              <small>只改变责任归属，不启动 Bot 或变更执行人。</small>
              <Button :disabled="!responsible" variant="outline" @click="changeLead(t)">确认指定</Button>
            </div>
          </details>
          <HandoffWork v-if="t.work" :key="t.id" :p="pilot" :t="t" @act="operate" />
          <CaseQuestion
            v-else-if="t.id === 32"
            :p="pilot"
            @answer="answer"
            @connect="connect"
            @deliver="deliver"
            @switch="changeUser(true)"
            @update="pilot.request.change = $event"
            @lose="pilot.receiptLost = !pilot.receiptLost"
            @cancel="cancelRequest"
            @restart="restart"
            @recheck="recheckScope"
            @recover="recover"
            @unknown="unknownExit"
            @assign="assign"
          />
          <section v-else-if="t.id === 21" class="workdetail">
            <div class="pilotfacts">
              <span><ListChecks /> {{ phases[phase(t)] }}</span>
            </div>
            <div class="setupbox">
              <b>{{ t.bot?.result }}</b>
              <small>林舟负责核实 · 不自动重试或写入工程</small>
              <small v-if="pilot.incident !== 'review'">林舟已核对原记录 · 两次执行均已退出，无写入</small>
              <template v-if="!isProduct && pilot.incident !== 'repair'">
                <Button
                  :disabled="!pilot.online || (pilot.incident === 'ready' && !pilot.enabled)"
                  @click="handleFailure"
                  >{{
                    pilot.incident === 'review'
                      ? '核实退出并等待环境'
                      : pilot.incident === 'waiting'
                        ? '模拟测试环境恢复'
                        : '确认开始修复'
                  }}</Button
                >
                <small
                  v-if="!pilot.online || (pilot.incident === 'ready' && !pilot.enabled)"
                  class="treeblocked"
                  >请核对原端连接与派发权限。</small
                >
              </template>
            </div>
          </section>
          <div v-else-if="t.bot" class="callout">
            <b>{{ t.bot.scope }}</b>{{ t.bot.result }}
            <small v-if="t.bot.reference">{{ t.bot.reference }} 仅供回查，不计入本版关联。</small>
            <small>按原话题和委派记录展示，层级与执行状态只读。</small>
          </div>
          <div v-if="t.id === 36 && !isProduct && t.bot?.reference" class="setupbox">
            <b>需要确认本轮范围</b>
            <p>简报中提到了 AC-MUI-63。该条属于 #40 分配的 FR-MUI-07 范围，#36 本轮是否也负责分步恢复？</p>
            <small>确认后只更新 #36 的关联。关闭后保留为线索。</small>
            <Button variant="outline" @click="confirmReference(t)">确认关联 AC-MUI-63</Button>
          </div>
          <div v-if="t.bot && selectedAction(t).length" class="actionlist">
            <h3><ListTodo />协作待办</h3>
            <p v-for="a in selectedAction(t)" :key="a.kind">
              <span :class="a.done ? 's3' : 's2'">{{ a.done ? '已处理' : '待处理' }}</span> · {{ a.who }} ·
              {{ a.label }}
            </p>
          </div>
          <Button
            v-if="t.id === 28 && !isProduct && !pilot.reviewed"
            variant="outline"
            @click="pilot.reviewed = true"
            >已审阅候选，保留隔离</Button
          >
          <h3><ClipboardList />{{ t.bot ? '本轮目标' : t.stage === 3 ? '本次产出' : '行动范围' }}</h3>
          <p>{{ t.next }}</p>
          <div v-if="t.blocked" class="callout warn">
            {{ t.blocked
            }}<Button variant="outline" size="sm" @click="unblock(t)">{{
              t.blocked.includes('测试账号') ? '模拟账号到位' : '解除等待'
            }}</Button>
          </div>
          <div v-if="t.todo && !t.bot && t.stage !== 3" class="callout">
            <b>{{ t.bot ? '原会话请求' : '个人提醒' }} · {{ t.handled ? '已处理' : '待处理' }}</b>
            <span v-if="t.bot">{{ t.todo }}</span>
            <Label v-else
              ><Checkbox :model-value="!!t.handled" @update:model-value="handle(t)" />{{ t.todo }}</Label
            >
            <small>{{
              t.bot ? '由原会话的实际回执更新。' : '勾选只更新个人提醒，任务和验收保持不变。'
            }}</small>
          </div>
          <Button v-if="!t.bot && !t.todo && t.stage!==3" variant="outline" @click="t.todo='稍后跟进 '+t.title;t.handled=false">提醒我</Button>
          <details v-if="!t.bot && t.stage !== 3" class="d21-more note23" :open="!!notes23[t.id]">
            <summary>更新状态与下一步<ChevronRight /></summary>
            <Label>目标状态</Label>
            <Choice
              label="目标状态"
              :model-value="states23[t.id] || '不变'"
              @update:model-value="states23[t!.id] = $event"
              :options="{
                不变: '仅补充说明',
                进行中: '进行中',
                等待中: '等待中',
                待核对: '待核对',
                已完成: '已完成',
              }"
            />
            <Textarea
              v-model="notes23[t.id]"
              rows="2"
              aria-label="下一步说明"
              placeholder="填写下一步、等待原因或交接成果"
            />
            <div class="save23">
              <small>{{
                notes23[t.id]?.trim() ? '本页暂存 · 返回后可继续编辑' : '填写说明后可更新'
              }}</small><Button v-if="notes23[t.id]" variant="ghost" @click="delete notes23[t.id]; delete states23[t.id]">放弃进度草稿</Button><Button :disabled="!notes23[t.id]?.trim()" @click="saveNote(t)">确认更新</Button>
            </div>
          </details>
          <div v-if="!t.bot" class="current23">
            <span>当前上级</span
            ><Button v-if="parents.length" variant="ghost" @click="go(parents[parents.length - 1].id)"
              >#{{ parents[parents.length - 1].id }} {{ parents[parents.length - 1].title }}</Button
            ><b v-else>顶层</b><Button class="small" variant="ghost" @click="beginMove(t)">调整上级</Button>
          </div>
          <TaskLinks
            v-if="children.length"
            :highlight="recentChild"
            children-only
            :items="children"
            @open="go"
            @locate="locate(t)"
          />
          <p v-if="!t.bot && !children.length" class="footnote">
            需要分开跟进时，可选择部分验收条件添加子任务。
          </p>
          <PlanEditor v-if="!t.bot && inlineParent === t.id && planBook[draftKey(t.ids) + '|' + t.id]"
            v-model="planBook[draftKey(t.ids) + '|' + t.id]" inline :ids="t.ids" :tasks="tasks" :parent="t"
            :projects="t.projects || ['pd-spec']" @close="inlineParent = undefined" @save="savePlan($event, t)"
            @adjust="startPlan(t.ids, t)" @open="go" />
          <Button v-else-if="!t.bot && t.stage !== 3" variant="outline" @click="addChild(t)"><Plus />添加子任务</Button>
          <p v-if="!t.bot && unfinished.length" class="s2">
            下级仍有 {{ unfinished.length }} 项未完成。{{
              t.stage === 3 ? '父任务已完成，请核对是否需要重新打开。' : '先核对下级，再单独完成本任务。'
            }}
          </p>
          <TaskProcess :p="pilot" :task="t" @record="openBot(t.id, '工作记录', $event)">
            <span v-if="t.id === 32">转问与接续<template v-if="!isProduct"> · 实际接续 {{ pilot.runs }} 次</template></span>
          </TaskProcess>
          <template v-if="t.bot?.archivedIds">
            <h3>旧版关联 · {{ t.bot.archivedIds.length }} 条验收</h3>
            <p>pd-spec · {{ prior.revision }} · {{ prior.digest }} · 不计入本版</p>
            <p v-for="row in prior.clauses.filter((r) => t?.bot?.archivedIds?.includes(r.id))" :key="row.id">
              <b>{{ row.id }} · {{ row.title }}</b
              ><br />
              <small>第 {{ row.line }} 行 · {{ row.fr.join('、') }}</small>
            </p>
          </template>
          <TaskBasis v-else-if="t.ids.length && t.bot?.scope !== '旧版'" :task="t" @ac="show({ page: 'ac', a: byId($event) })">
            <small v-if="!t.bot">暂无关联证据，未发起 Bot 执行。</small>
          </TaskBasis>
          <p v-else-if="t.bot?.scope === '本版明确' && t.primary">仅关联 {{ t.primary }}，未指定验收条款。</p>
        </section>
        <ParentPicker v-else-if="moving" :tasks="tasks" :item="moving" v-model="targetParent" />
        <section v-else-if="ac" :key="ac.id" class="d21">
          <div class="d21-title">
            <h2>{{ ac.title }}</h2>
            <span class="d21-state"><CircleDot />{{ state(ac) }}</span>
          </div>
          <div class="d21-meta">
            <span><img :src="cloudImage" alt="" />pd-spec · 第 {{ ac.line }} 行</span>
          </div>
          <template v-if="['AC-MUI-19', 'AC-MUI-33'].includes(ac.id)">
            <p class="d21-brief">
              {{
                ac.id === 'AC-MUI-19'
                  ? '只有接收权限时，不能改期或完成。冲突时不执行，回执丢失先核对。'
                  : '保留已取消的旧提醒，次日只生成一条新计划。'
              }}
            </p>
            <div class="d21-finding">
              <div class="d21-section">
                <h3><FlaskConical />取消后补建 <small>· #53</small></h3>
                <span :class="pilot.step === 'done' ? 'good' : 'bad'"
                  ><component :is="pilot.step === 'done' ? CircleCheck : TriangleAlert" />{{
                    pilot.step === 'done' ? 'M2 × B7 复测通过' : 'M1 × B7 首测失败'
                  }}</span
                >
              </div>
              <div class="d21-compare">
                <div>
                  <CalendarX2 /><span>原提醒 A9<strong>已取消</strong></span>
                </div>
                <ArrowRight />
                <div>
                  <component :is="pilot.step === 'done' ? CalendarCheck2 : CalendarSearch" /><span
                    >次日应有 1 条<strong :class="pilot.step === 'done' ? 'good' : 'bad'"
                      >查到 {{ pilot.step === 'done' ? 1 : 0 }} 条</strong
                    ></span
                  >
                </div>
              </div>
              <div class="d21-sign">
                <BadgeCheck />业务验收<span>{{
                  {
                    none: '未申请验收',
                    pending: '待苏晴确认',
                    accepted: '苏晴已确认补建分支',
                    returned: '退回补充材料',
                  }[pilot.sign]
                }}</span>
              </div>
              <div class="d21-sign" v-if="pilot.deliveredAt">
                <Check />已交付至本地 · {{ pilot.deliveredAt }}
              </div>
              <div class="d21-tools">
                <Button variant="ghost" @click="show({ page: 'proof' })"><Paperclip />联调证据</Button>
                <Button
                  v-for="round in isProduct ? [] : pilot.step === 'done' ? [1, 2] : [1]"
                  :key="round"
                  variant="ghost"
                  :aria-label="'定位原轮次 · R53-' + round"
                  @click="openBot(53, '工作记录', 'R53-' + round)"
                  ><History />{{ round === 1 ? '首测' : '复测' }}</Button
                >
                <Button
                  v-if="canRead(pilot)"
                  variant="ghost"
                  aria-label="查看补建调研与成果"
                  @click="openBot(51, '调研与成果')"
                  ><BookOpen />调研与成果</Button
                >
              </div>
            </div>
          </template>
          <details
            v-if="texts[ac.id] || notes[ac.id]"
            class="d21-more d21-terms"
            :open="!['AC-MUI-19', 'AC-MUI-33'].includes(ac.id)"
          >
            <summary><ClipboardList />验收要求与原文<ChevronRight /></summary>
            <div class="d21-info">
              <p v-if="notes[ac.id]">{{ notes[ac.id] }}</p>
              <details v-if="texts[ac.id]" class="excerpt">
                <summary>查看主稿原文</summary>
                <p><b>操作与前提</b>　{{ texts[ac.id][0] }}</p>
                <p><b>预期结果</b>　{{ texts[ac.id][1] }}</p>
              </details>
            </div>
          </details>
          <TaskLinks v-if="linked(ac.id).length" :items="linked(ac.id)" @open="go" />
          <p v-else class="d21-goal">本版尚未安排工作。</p>
          <section class="d21-scope">
            <div class="d21-section">
              <h3><Layers3 />对应需求</h3>
              <span>{{ ac.fr.length }} 项</span>
            </div>
            <Button variant="ghost" v-for="k in ac.fr" :key="k" class="d21-link" @click="pickFR(k)"
              ><small>{{ k }}</small
              ><span>{{ fr[k] }}</span
              ><ChevronRight
            /></Button>
          </section>
          <details
            v-if="!isProduct && references(ac.id).length"
            class="d21-more"
            :open="references(ac.id).some((item) => item.work)"
          >
            <summary><History />其他线索 · 未计入本版关联<ChevronRight /></summary>
            <Button
              v-for="x in references(ac.id)"
              :key="x.id"
              variant="ghost"
              class="d21-link"
              @click="x.work ? go(x.id) : preview(x)"
              ><small>{{ x.bot?.scope }} · {{ x.work ? '查看原任务' : '查看原会话' }}</small
              ><span>#{{ x.id }} {{ x.title }}</span
              ><ChevronRight
            /></Button>
          </details>
          <details class="d21-more">
            <summary><BookOpenText />原型查证<small>Playbook</small><ChevronRight /></summary>
            <div class="d21-info">
              <template v-if="record">
                <b>{{ record.summary }}</b><small> · 交互说明第 {{ record.line }} 行</small>
                <p>修正前　{{ record.before }}</p>
                <p>修正后　{{ record.after }}</p>
                <p>限制　{{ record.limit }}</p>
              </template>
              <p v-else>此样例未载入该条的原型材料。</p>
              <small>原型观察仅供查证，未接入真实环境或签收记录。</small>
            </div>
          </details>
        </section>
        <PlanEditor
          v-else-if="panel.page === 'new' && planBook[panel.key]"
          :ids="panel.ids"
          :parent="panel.parent"
          :projects="panel.projects"
          :tasks="tasks"
          v-model="planBook[panel.key]"
          @open="go"
          @save="savePlan"
          @close="back"
        />
        <template v-else-if="panel.page === 'reset'"
          ><h2>还原初始示例？</h2>
          <p>清除本页新建任务、草稿、筛选与状态变更，不影响任何实际工程。</p></template
        >
        <template v-else>
          <h2>P2.1 · 从交办到查证</h2>
          <p>点击上方身份切换研发、产品、测试。演示按钮仅影响样例。</p>
          <h3>会话、工作记录与调研</h3>
          <p>
            点击 Bot，或在任务的「执行过程」中切换到「任务记录」并定位原轮次。研发身份可在初始状态载入复测样例，核对 M1 至
            M3、更正采用关系并模拟清空会话或撤回共享。
          </p>
          <h3>从验收开始</h3>
          <p>
            选择验收后，可直接建个人计划、准备 Bot 草稿或交办。打开个人计划
            #41，试试添加子任务和调整上级。返回和 Esc 逐层退出，右上角关闭整个详情。
          </p>
          <h3>草稿与交办</h3>
          <p>
            在需求进展勾选验收条款。准备 Bot
            草稿可编辑、预览和复制，转为交办后仍要核对范围并确认登记。关闭保留本页输入，切换身份、刷新或重置清空。
          </p>
          <h3>交办与接手</h3>
          <p>
            工程栏可切换团队任务的执行工程，再点当前工程可返回全部。用 ⌘K 或 Ctrl+K
            搜索当前身份可见的任务和验收。从「交给 Bot」试发一条频道消息，查看查阅、复用、登记的区别。#54
            可重试、换 Bot 或由林舟接管。
          </p>
          <h3>团队交付</h3>
          <p>
            点 #51 的移动端 Bot 打开话题，查看 E53-1 可保留输入。点「定位原轮次」才切到测试
            Bot。工作记录可临时替换画布或技能。
          </p>
          <p>从 #52 配置和派发只读审查。沿 #51 修复 → #52 复审 M2 → #53 复测，回 #50 邀请苏晴确认此分支。</p>
          <h3>跨成员接续</h3>
          <p>在 #32 模拟离线并切换成员答复。重连、重启和退出未知有不同处理。修改失权条件只暂停本分支。</p>
          <h3>需求与个人工作</h3>
          <p>
            需求进展按需求分组，同一验收只列一次。可筛选任一关联需求，或切换验收看板。勾选条款后从「查看已选」核对交办范围。个人计划可从「我的工作」直接查看。
          </p>
          <div class="callout">
            本页为可重置的本地原型。任务和 Bot
            入口可互相切换，其他导航仅示意位置。刷新将恢复样例，不写入工作台、远端仓库或频道。
          </div>
        </template>
      </div>
      <section v-if="contextShown && t" class="task-side activity" aria-label="近期动态">
        <h3><Clock3 />近期动态</h3>
        <ol v-if="recent.length">
          <li v-for="(line, index) in recent" :key="index" :data-state="line.state">
            <template v-if="line.state === 'failed' && t.id === 21">执行失败 · </template>{{ line.detail }}
          </li>
        </ol>
        <small v-else>暂无工作记录</small>
      </section>
      <div class="drawerfoot" v-if="!['new', 'brief', 'intake'].includes(panel.page)">
        <template v-if="panel.page==='reuse'">
          <Button variant="ghost" @click="back">返回</Button>
          <Button variant="outline" :disabled="origins(panel.ids).length !== 1 && !panel.primary"
            @click="beginHere(panel.ids,panel.batch,panel.primary)">{{ assigned(panel.ids).length ? '另建独立复验' : '开始处理' }}</Button>
        </template>
        <template v-else-if="panel.page === 'channel'"><small>模拟频道 · 不更改真实工作台</small></template>
        <template v-else-if="originItem"
          ><Button variant="outline" @click="locate(originItem)">定位层级</Button
          ><Button @click="opened = false">关闭预览</Button></template
        >
        <template v-else-if="t && inDelivery(t)">
          <Button v-if="!children.length" variant="ghost" @click="locate(t)"><FolderTree />定位层级</Button>
          <Button v-if="!isProduct && t.ids.length" variant="outline" @click="prepare(t.ids)"
            ><FileText />准备引用草稿</Button
          >
          <Button
            v-if="!isProduct && t.owner !== '未配置' && t.bot?.kind !== '待派发工作'"
            variant="outline"
            @click="clearedFor(pilot, t) ? openBot(t.id, '工作记录') : openBot(t.id)"
            ><Bot />{{ clearedFor(pilot, t) ? '查看保留追踪' : '查看原会话' }}</Button
          >
          <Button v-else variant="outline" @click="opened = false">关闭</Button>
        </template>
        <template v-else-if="t?.bot && (t.work || isProduct || t.bot.kind === '待派发工作')"
          ><Button variant="outline" @click="locate(t)">定位层级</Button
          ><Button @click="opened = false">关闭</Button></template
        >
        <template v-else-if="t?.bot"
          ><Button v-if="t.ids.length" variant="outline" @click="prepare(t.ids)">准备引用草稿</Button
          ><Button
            v-if="t.owner !== '未配置'"
            @click="clearedFor(pilot, t) ? openBot(t.id, '工作记录') : openBot(t.id)"
            >{{ clearedFor(pilot, t) ? '查看保留追踪' : '查看原会话' }}</Button
          ></template
        >
        <template v-else-if="t">
          <Button v-if="t.stage===1 && t.kind==='本人处理' && !t.blocked" variant="outline" @click="t.handled=true;move(t,3)">完成</Button>
          <Button
            v-else-if="t.stage > 0"
            :disabled="!!t.blocked"
            variant="outline"
            @click="move(t, t.stage === 3 ? 1 : t.stage - 1)"
            >{{ t.stage === 3 ? t.kind === '本人处理' ? '由我继续' : '重新打开' : '退回' + stages[t.stage - 1] }}</Button
          >
          <Button v-if="t.stage < 3" :disabled="!!t.blocked" @click="t.stage===0 ? move(t,1) : editProgress(t)"
            >{{ ['开始跟进', '更新进度', '完成任务'][t.stage] }}<ArrowRight
          /></Button>
          <Button v-else variant="outline" @click="opened = false">关闭</Button>
        </template>
        <template v-else-if="moving"
          ><Button variant="outline" @click="back">取消</Button>
          <Button
            class="confirm-move23"
            :disabled="targetParent === parentKey(moving)"
            @click="saveMove(moving)"
            >确认移动</Button
          ></template
        >
        <template v-else-if="ac"
          ><span v-if="ac.excluded || isProduct" class="muted">{{
            isProduct ? '团队摘要 · 仅供查阅' : '本期已移出，仅供查阅'
          }}</span
          ><template v-else
            ><Button variant="ghost" @click="prepare([ac.id])">准备草稿</Button
            ><Button variant="outline" @click="intake([ac.id])">交给 Bot</Button
            ><Button @click="startHere([ac.id])">{{linked(ac.id).length?'查看已有工作':'我来处理'}}</Button></template
          ></template
        >
        <template v-else-if="panel.page === 'reset'"
          ><Button variant="outline" @click="opened = false">取消</Button
          ><Button @click="reset">确认重置</Button></template
        >
        <Button v-else @click="opened = false">{{ panel.page === 'help' ? '开始体验' : '关闭' }}</Button>
      </div>
    </SheetContent>
  </Sheet>
  <Teleport to="body"
    ><div v-if="message" class="toast" role="status">{{ message }}</div></Teleport
  >
</template>
