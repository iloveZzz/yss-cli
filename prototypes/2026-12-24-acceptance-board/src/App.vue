<script setup lang="ts">
import { onUnmounted, ref, computed, nextTick, watch } from 'vue'
import {
  Settings2,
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
import { chatId, clearedFor, cited, adopted, canRead, topicFor, type BotTab } from './trail'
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
import ScopeBoard from './ScopeBoard.vue'
import TaskTree from './TaskTree.vue'
import TaskRows from './TaskRows.vue'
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
const tabs = ['团队任务', '需求进展', '我的待办']
const grouping = ref('goal'),
  focusPhase = ref(-1)
const scopeActions = ref('all')
const identities: Actor[] = ['engineer', 'product', 'tester']

const statusIcons = [CircleDashed, CircleDot, Clock3, FileCheck2, CircleCheck]
const acList = ref(true)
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
const view = ref(location.hash === '#scope' ? 1 : location.hash === '#mine' ? 2 : 0),
  mode = ref(location.hash === '#board' ? 1 : 0),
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
const botMode = ref(['#bot', '#research'].includes(location.hash))
const botRef = ref<InstanceType<typeof BotSpace>>()
const botMessages = ref<Record<string, string[]>>({})
const botDrafts = ref<Record<string, string>>({})
const botEntry = ref({ id: 51, run: '', tab: '会话' as BotTab, seq: 0 })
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
  chosen.value = []
  clearWriting()
  historyViews.value = [view.value]
  cursor.value = 0
  clear()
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
  chosen = ref<string[]>([])
const frOpts = {
  all: '全部需求',
  ...Object.fromEntries(Object.entries(fr).map(([k, v]) => [k, k + '  ' + v])),
}
const originFilter = ref('team')
const team = computed(() => tasks.value.filter(sharedTask))
const own = computed(() => tasks.value.filter((t) => !sharedTask(t)))
const boardTasks = computed(() => (originFilter.value === 'team' ? team.value : own.value))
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
  { key: 'all', label: '全部待办', icon: Inbox },
  { key: 'open', label: '待处理', icon: Clock3 },
  { key: 'done', label: '已处理', icon: CircleCheck },
]
function inboxRows(key: string) {
  return matchedActions.value.filter((a) => key === 'all' || (key === 'done') === a.done)
}
const filteredActions = computed(() => inboxRows(scopeActions.value))
const selectedAction = (t: Task) => requests([t], pilot.value)
function resetSource() {
  project.value = 'all'
  owner.value = 'all'
  focusPhase.value = -1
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
  const key = draftKey(ids) + (draft ? '|brief' : '|direct')
  const entry = freshIntake(ids, draft)
  if (orderBook.value[key]?.draftSource !== entry.draftSource || !orderBook.value[key])
    orderBook.value[key] = entry
  show({ page: 'intake', ids: ids.slice(), key })
}
function clearWriting() {
  draftBook.value = {}
  orderBook.value = {}
}
function register(t: Task) {
  if (isProduct.value) return
  if (panel.value.page !== 'intake') return
  delete orderBook.value[panel.value.key]
  all.value.unshift(t)
  sync()
  chosen.value = []
  clearPage(0)
  originFilter.value = t.local ? 'personal' : 'team'
  mode.value = 0
  grouping.value = 'goal'
  switchView(0)
  go(t.id)
  stack.value = []
  marker.value = t.id
  notify('已登记 #' + t.id + ' · ' + (t.local ? '仅本机可见' : '已同步团队'))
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
  if (event === 'start' && item.owner !== '林舟' && !pilot.value.enabled) return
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
const pending = computed(() => actions.value.filter((a) => !a.done).length)
const contains = (s: string) => s.toLowerCase().includes(query.value.trim().toLowerCase())
function matches(a: AC) {
  return requirement.value === 'all' || a.fr.includes(requirement.value)
}
function text(a: AC) {
  return [a.id, a.title, ...a.fr, ...a.fr.map((k) => fr[k])].join(' ')
}
function linked(id: string) {
  return team.value.filter((t) => t.ids.includes(id))
}
function references(id: string) {
  return team.value.filter((t) => t.bot?.reference === id || t.bot?.archivedIds?.includes(id))
}
const targetParent = ref('root')
const moving = computed(() => (panel.value.page === 'move' ? panel.value.item : undefined))
const destinations = computed(() => {
  const item = moving.value
  if (!item) return {}
  const valid = tasks.value.filter(
    (x) =>
      !x.bot &&
      x !== item &&
      x.primary === item.primary &&
      item.ids.every((id) => x.ids.includes(id)) &&
      !lineage(x, tasks.value).includes(item),
  )
  return {
    root: '直接归入 ' + fr[item.primary],
    ...Object.fromEntries(valid.map((x) => ['p' + x.id, '#' + x.id + ' ' + x.title])),
  }
})
function beginMove(item: Task) {
  if (item.bot) return
  targetParent.value = item.parent ? 'p' + item.parent : 'root'
  show({ page: 'move', item })
}
function saveMove(item: Task) {
  if (item.bot) return
  if (!(targetParent.value in destinations.value)) return
  item.parent = targetParent.value === 'root' ? undefined : Number(targetParent.value.slice(1))
  locate(item)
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
const matchingAC = computed(() => acs.filter((a) => matches(a) && contains(text(a))))
const visibleAC = computed(() =>
  reviewSelection.value
    ? chosen.value.map(byId)
    : matchingAC.value.filter((a) => scope.value === 'all' || state(a) === scope.value),
)
const hiddenCount = computed(
  () => chosen.value.filter((id) => !visibleAC.value.some((a) => a.id === id)).length,
)
const teamOverlap = computed(
  () => team.value.filter((t) => t.ids.some((id) => chosen.value.includes(id))).length,
)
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
  switchView(0)
  if (originFilter.value !== 'team') clearPage(0)
  project.value = all ? 'all' : id
}
const matchingTasks = computed(() =>
  boardTasks.value.filter(
    (t) =>
      (project.value === 'all' || t.bot?.project === project.value || t.bot?.project === 'SCRM · 四仓') &&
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
const columns = computed(() =>
  phases.map((s, i) => ({ s, cards: visible.value.filter((t) => phase(t) === i) })),
)
const filtered = computed(
  () =>
    !!query.value.trim() ||
    (view.value === 0
      ? project.value !== 'all' ||
        focusPhase.value !== -1 ||
        owner.value !== 'all' ||
        originFilter.value !== 'team'
      : view.value === 1
        ? requirement.value !== 'all' || scope.value !== 'all'
        : scopeActions.value !== 'all' || todoType.value !== 'all'),
)
const hasResults = computed(
  () =>
    !!(view.value === 0 ? visible.value : view.value === 1 ? visibleAC.value : filteredActions.value).length,
)
const parentTask = ref<Task>()
const childIds = ref<string[]>([])
const primary = ref('')
const range = computed(() =>
  opened.value && panel.value.page === 'new' && parentTask.value ? childIds.value : chosen.value,
)
const selection = computed(() => range.value.map(byId))
const primaryOptions = computed(() =>
  Object.fromEntries([...new Set(selection.value.flatMap((a) => a.fr))].map((k) => [k, k + ' · ' + fr[k]])),
)
function addChild(item: Task) {
  if (item.bot) return
  parentTask.value = item
  if (!draft.value || draftRange.value !== 'child:' + item.id) childIds.value = [...item.ids]
  initDraft()
}
function selectChildId(id: string) {
  childIds.value = childIds.value.includes(id)
    ? childIds.value.filter((k) => k !== id)
    : [...childIds.value, id]
  error.value = duplicate.value = ''
}

const overlap = computed(() =>
  tasks.value.filter(
    (t) =>
      (!opened.value ||
        panel.value.page !== 'new' ||
        !parentTask.value ||
        t.parent === parentTask.value.id) &&
      t.ids.some((id) => range.value.includes(id)),
  ),
)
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
const historyViews = ref([view.value])
const cursor = ref(0)
function stepView(delta: number) {
  const to = cursor.value + delta
  if (to < 0 || to >= historyViews.value.length) return
  cursor.value = to
  switchView(historyViews.value[to])
}
const positions = [0, 0, 0]
function switchView(i: number) {
  if (historyViews.value[cursor.value] !== i) {
    historyViews.value.splice(cursor.value + 1, Infinity, i)
    cursor.value++
  }
  filtersOpen.value = false
  positions[view.value] = scroll.value?.scrollTop || 0
  view.value = i
  nextTick(() => scroll.value?.scrollTo(0, positions[i]))
}
function clearPage(i = view.value) {
  positions[i] = 0
  if (i === view.value) scroll.value?.scrollTo(0, 0)
  searches.value[i] = ''
  if (i === 0) {
    project.value = 'all'
    owner.value = 'all'
    originFilter.value = 'team'
    focusPhase.value = -1
  }
  if (i === 1) {
    requirement.value = 'all'
    scope.value = 'all'
    reviewSelection.value = false
    foldedFr.value = []
  }
  if (i === 2) {
    scopeActions.value = 'all'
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
    if (!n) reviewSelection.value = false
  },
)
watch([requirement, scope, reviewSelection, () => searches.value[1]], () => {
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
    reviewSelection,
    mode,
    acList,
  ],
  ([page], [previous]) => {
    if (page === previous) scroll.value?.scrollTo(0, 0)
  },
  { flush: 'post' },
)
type Panel =
  | { page: 'origin'; item: Task }
  | { page: 'brief'; ids: string[] }
  | { page: 'move'; item: Task }
  | { page: 'task'; t: Task }
  | { page: 'ac'; a: AC }
  | { page: 'proof'; version?: string }
  | { page: 'new' | 'reset' | 'help' | 'channel' | 'changes' }
  | { page: 'intake'; key: string; ids: string[] }
const panel = ref<Panel>({ page: 'help' }),
  stack = ref<Panel[]>([]),
  opened = ref(false)
const t = computed(() => (panel.value.page === 'task' ? panel.value.t : undefined))
const taskProject = computed(() => projects.find((item) => item.id === t.value?.bot?.project))
const ac = computed(() => (panel.value.page === 'ac' ? panel.value.a : undefined))
const record = computed(() => (ac.value ? observations[ac.value.id] : undefined))
const body = ref<HTMLElement>()
// Keep detail disclosures with their own navigation entry, never with a task shared across identities.
const views = new WeakMap<Panel, { offset: number; folds: Map<string, boolean> }>()
function rememberDetail() {
  if (!body.value?.querySelector('.d21')) return
  const folds = new Map<string, boolean>()
  for (const el of body.value.querySelectorAll<HTMLDetailsElement>('.d21 details')) {
    folds.set(el.querySelector('summary')?.textContent || '', el.open)
  }
  views.set(panel.value, { offset: body.value.scrollTop, folds })
}
function restoreDetail(p: Panel) {
  const view = views.get(p)
  if (!view || !body.value) return
  for (const el of body.value.querySelectorAll<HTMLDetailsElement>('.d21 details')) {
    el.open = view.folds.get(el.querySelector('summary')?.textContent || '') ?? el.open
  }
  body.value.scrollTo(0, view.offset)
}
let trigger: HTMLElement | null = null
function show(p: Panel, back = false) {
  if (!opened.value) {
    trigger = document.activeElement as HTMLElement
    stack.value = []
  } else if (!back) {
    rememberDetail()
    stack.value.push(panel.value)
  }
  panel.value =
    p.page === 'origin' && (isProduct.value || clearedFor(pilot.value, p.item))
      ? { page: 'task', t: p.item }
      : p
  opened.value = true
  nextTick(() => {
    body.value?.scrollTo(0, 0)
    if (back) restoreDetail(p)
    body.value?.focus({ preventScroll: true })
  })
}
const originBoard = ref<{ panel: Panel; stack: Panel[]; offset: number; trigger: HTMLElement | null } | null>(
  null,
)
let boardFocus: HTMLElement | null = null
function openBot(id = 51, tab: BotTab = '会话', run = '') {
  if (botMode.value && botRef.value && !botRef.value.mayLeave()) return
  if (!botMode.value) boardFocus = document.activeElement as HTMLElement | null
  if (!botMode.value && opened.value) {
    rememberDetail()
    originBoard.value = {
      panel: panel.value,
      stack: stack.value.slice(),
      offset: body.value?.scrollTop || 0,
      trigger,
    }
  }
  opened.value = false
  botEntry.value = { id, tab, run, seq: botEntry.value.seq + 1 }
  botMode.value = true
  nextTick(() => document.querySelector<HTMLElement>('.bt-content')?.focus({ preventScroll: true }))
}
function backToBoard() {
  botMode.value = false
  const from = originBoard.value
  originBoard.value = null
  if (!from) {
    nextTick(() => boardFocus?.focus({ preventScroll: true }))
    return
  }
  nextTick(() => {
    show(from.panel)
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
  if (item.bot) return
  item.handled = !item.handled
  notify(item.handled ? '已处理本次待办，任务状态保持不变' : '已恢复到我的待办')
}
function move(item: Task, n: number) {
  if (item.bot) return
  if (item.blocked) return notify('请先核对并解除阻塞')

  item.stage = n
  item.when = '刚刚'
  notify(n === 3 ? '工作已完成，实测与签收记录保持不变' : '任务 #' + item.id + ' 已移至' + stages[n])
}
const draftRange = ref('')
const duplicate = ref('')
const title = ref(''),
  action = ref(''),
  error = ref(''),
  draft = ref(false)
function suggest() {
  const names = selection.value.map((a) => a.title)
  const shared =
    range.value.length === 2 && ['AC-MUI-19', 'AC-MUI-33'].every((id) => range.value.includes(id))
  const single = range.value.length === 1 && range.value[0] === 'AC-MUI-63'
  title.value = shared
    ? '核对取消后补建的跨端回执'
    : single
      ? '复验登记失败后修改重试'
      : '复验' + names.slice(0, 2).join('与') + (names.length > 2 ? '等' + names.length + '项' : '')
  action.value = shared
    ? '在另一端重查旧 A9 与新计划，确认状态和数量分别正确'
    : single
      ? '模拟登记明确失败，修改后重试，核对只有一条新增记录'
      : '核对' +
        range.value.slice(0, 3).join('、') +
        (names.length > 3 ? '等条款' : '') +
        '的前提与预期，记录实际结果和未覆盖分支'
}
function prepare(ids: string[]) {
  if (isProduct.value || !ids.length || ids.some((id) => byId(id).excluded)) return
  const key = draftKey(ids)
  draftBook.value[key] ??= freshDraft()
  show({ page: 'brief', ids: ids.slice() })
}
function create() {
  parentTask.value = undefined
  initDraft()
}
function initDraft() {
  const key = parentTask.value ? 'child:' + parentTask.value.id : range.value.join()
  if (!draft.value || draftRange.value !== key) {
    primary.value =
      parentTask.value?.primary ||
      (view.value === 1 && requirement.value in primaryOptions.value
        ? requirement.value
        : Object.keys(primaryOptions.value).length === 1
          ? Object.keys(primaryOptions.value)[0]
          : '')
    title.value = ''
    action.value = ''
  }
  draftRange.value = key
  draft.value = true
  error.value = ''
  duplicate.value = ''
  show({ page: 'new' })
}
function save() {
  if (!range.value.length || !title.value.trim() || !action.value.trim()) {
    error.value = '请保留至少一条验收，填写任务标题和具体行动。'
    return
  }
  if (
    duplicate.value !== title.value.trim() &&
    overlap.value.some((x) => x.stage !== 3 && x.title === title.value.trim())
  ) {
    duplicate.value = title.value.trim()
    error.value = '已有同名在办工作，请核对目标。若属于不同分支，可继续创建。'
    return
  }
  if (!parentTask.value && !(primary.value in primaryOptions.value)) {
    error.value = '请选择主需求。其余需求仍可通过验收找到此任务。'
    return
  }
  const item: Task = {
    primary: parentTask.value?.primary || primary.value,
    parent: parentTask.value?.id,
    id: Math.max(...tasks.value.map((t) => t.id)) + 1,
    ids: [...range.value],
    owner: '我',
    stage: 0,
    title: title.value.trim(),
    next: action.value.trim(),
    todo: action.value.trim(),
    when: '刚刚',
    kind: '跟进',
  }
  all.value.unshift(item)
  draft.value = false
  if (!parentTask.value) chosen.value = []
  opened.value = false
  locate(tasks.value[0])
  notify('已创建 #' + item.id + '，已加入个人待办')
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
  chosen.value = []
  draft.value = false
  acList.value = true
  mode.value = 0
  marker.value = 0
  parentTask.value = undefined
  closed.value = ['FR-MUI-01', 'FR-MUI-06', 'FR-MUI-08']
  opened.value = false
  clear()
  switchView(0)
  historyViews.value = [0]
  cursor.value = 0
  notify('已还原示例数据')
}
function fromAC(a: AC) {
  if (!chosen.value.includes(a.id)) toggle(a.id)
  create()
}
function pickFR(k: string) {
  botMode.value = false
  originBoard.value = null
  clearPage(1)
  requirement.value = k
  opened.value = false
  switchView(1)
}
function setCatalogView(isList: boolean) {
  acList.value = isList
}
function unblock(item: Task) {
  item.blocked = undefined
  notify('已模拟收到账号，任务仍在进行中')
}
function removeSelected(id: string) {
  toggle(id)
  if (!(primary.value in primaryOptions.value)) primary.value = ''
  draftRange.value = chosen.value.join()
  duplicate.value = ''
  error.value = '选择已调整，请核对标题和行动范围。'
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
    <Button variant="ghost" class="module-btn" @click="openBot()"><Bot />Bot</Button>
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
  <div class="layout" :class="{ wide19: rail, 'app-shell': botMode }" :data-bot-workspace="botMode || undefined">
    <aside v-if="!botMode" aria-label="工作台导航" class="rails19">
      <nav class="workbench-rail" aria-label="主导航">
        <div
          v-for="(icon, i) in [PanelsTopLeft, FileCheck, BookOpen]"
          :key="i"
          class="rail-link"
          :title="['工作台', '规格', '知识库'][i] + ' · 原型示意'"
        >
          <component :is="icon" /><span>{{ ['工作台', '规格', '知识库'][i] }}</span>
        </div>
        <Button
          variant="ghost"
          class="rail-link"
          aria-current="page"
          aria-label="任务"
          title="任务"
          @click="switchView(0)"
          ><ListTodo /><span>任务</span></Button
        >
        <Button variant="ghost" class="rail-link" aria-label="Bot" title="Bot 工作区" @click="openBot()"
          ><Bot /><span>Bot 工作区</span></Button
        >
        <span class="grow" />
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
      <nav class="project-rail" aria-label="工程">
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
      :back-label="originBoard ? '返回原位置' : '返回任务看板'"
      :todos="actions.filter((a) => a.task.bot && !a.done)"
      @back="backToBoard"
      @identity="changeUser(false, $event)"
      @help="show({ page: 'help' })"
      @reset="show({ page: 'reset' })"
      @task="go"
      @ac="show({ page: 'ac', a: byId($event) })"
      @correct="correct"
      @clear="clearConversation"
      @publish="publish"
      @demo="demo"
    />
    <main v-show="!botMode" class="workspace" :data-page="view">
      <div class="heading">
        <h1>任务</h1>
        <div class="channel19" :title="pilot.shared ? '4 个工程 · 团队协作' : '自动同步已关闭'">
          <Users />SCRM 研发群
        </div>
        <div v-if="view === 0 && permitted" class="project19">
          <Choice label="按工程筛选" :options="projectOptions" v-model="project" />
        </div>
        <span class="local19" v-if="!pilot.shared">同步已关闭</span>
        <span class="grow" />
        <Button
          v-if="!isProduct"
          variant="ghost"
          class="settings"
          aria-label="频道设置"
          @click="show({ page: 'channel' })"
          ><Settings2 /><span>频道设置</span></Button
        >
        <Button v-if="!isProduct && view === 0" class="primary" @click="intake()"><Plus />交办任务</Button>
        <Button v-if="!isProduct && view === 1" variant="outline" @click="show({ page: 'changes' })"
          ><GitCompareArrows />版本对照</Button
        >
      </div>
      <div class="tabs">
        <Button
          v-for="(tab, i) in tabs"
          :key="tab"
          variant="ghost"
          :aria-pressed="view === i"
          @click="switchView(i)"
          ><component class="page-icon22" :is="[FolderTree, ListChecks, Inbox][i]" />{{ tab }}
          <span v-if="permitted && (view === i || (i === 2 && pending > 0))" aria-hidden="true">{{
            [visible.length, visibleAC.length, pending][i]
          }}</span></Button
        >
        <div class="grow" />
        <span class="sample">{{ isProduct ? '仅共享摘要' : 'P2.0' }}　/　模拟数据</span>
      </div>
      <template v-if="permitted">
        <div class="toolbar" :class="{ expanded: filtersOpen }">
          <span v-if="view === 1 && reviewSelection" class="review17">所选验收 · {{ chosen.length }} 条</span>
          <div v-else class="search">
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
            v-if="view !== 1 || !reviewSelection"
            class="filter-toggle"
            :class="{ dirty: filtered }"
            aria-label="筛选"
            :aria-expanded="filtersOpen"
            @click="filtersOpen = !filtersOpen"
            ><ListFilter /><span>筛选</span></Button
          >
          <div class="filters17">
            <div v-if="view === 0" class="compact-project">
              <Choice label="筛选执行工程" v-model="project" :options="projectOptions" />
            </div>
            <Choice v-if="view === 0 && mode === 0" label="分组方式" v-model="grouping" :options="groups" />
            <Choice
              v-if="view === 0"
              v-model="owner"
              label="选择负责人"
              :options="{ all: '全部负责人', ...names }"
            />
            <Choice
              v-if="view === 0 && !isProduct"
              v-model="originFilter"
              @update:model-value="resetSource"
              label="工作来源"
              :options="{ team: '团队工作', personal: '个人与本机' }"
            />
            <Choice
              v-if="view === 1 && !reviewSelection"
              v-model="requirement"
              label="选择需求"
              :options="frOpts"
            />
            <Choice v-if="view === 2" label="待办类型" v-model="todoType" :options="actionTypes" />
            <Button
              v-if="filtered && hasResults && !(view === 1 && reviewSelection)"
              variant="ghost"
              class="small clear17"
              @click="clearPage()"
              >清除筛选</Button
            >
          </div>
          <span class="grow" />
          <span v-if="view === 1" class="baseline17" :title="'基准 ' + digest"
            >移动端 MVP <small>{{ digest }}</small></span
          >
          <span class="count17" v-if="view === 2"
            ><CircleUserRound />{{
              filtered ? '匹配 ' + filteredActions.length + ' 项' : members[pilot.member] + ' · 我的工作'
            }}</span
          >
          <div v-else-if="view === 0" class="seg taskmode">
            <Button
              v-for="(ic, i) in [FolderTree, Columns3, Rows3]"
              :key="i"
              variant="ghost"
              :aria-label="['层级', '看板', '列表'][i]"
              :aria-pressed="mode === i"
              @click="mode = i"
              ><component :is="ic" /><span>{{ ['层级', '看板', '列表'][i] }}</span></Button
            >
          </div>
          <div v-else class="seg taskmode">
            <Button variant="ghost" :aria-pressed="acList" aria-label="验收列表" @click="setCatalogView(true)"
              ><Rows3 /><span>列表</span></Button
            >
            <Button
              variant="ghost"
              :aria-pressed="!acList"
              aria-label="验收看板"
              @click="setCatalogView(false)"
              ><Columns3 /><span>看板</span></Button
            >
          </div>
        </div>
        <div v-if="view === 2" class="stats17 inbox22" aria-label="待办状态">
          <Button
            v-for="v in inboxStates"
            :key="v.key"
            variant="ghost"
            :aria-pressed="scopeActions === v.key"
            @click="scopeActions = v.key"
            ><component :is="v.icon" />{{ v.label }} <b>{{ inboxRows(v.key).length }}</b></Button
          >
        </div>
        <div v-if="view === 0" class="stats17" :class="{ showConnection: filtersOpen || !pilot.online }">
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
          <span class="grow" />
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
        <div v-if="view === 1 && !reviewSelection" class="stats17 ac-stats">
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
              :is="[CircleDot, Unlink, History, FileText][i]"
            />{{ name }} <b>{{ totals[i] }}</b></Button
          >
          <span class="grow" /><small>仅统计团队工作 · 本期 {{ active.length }} 条</small>
        </div>
        <div v-if="view === 1 && !isProduct && chosen.length" class="select17">
          <div class="chosen17" aria-live="polite">
            <b>已选 {{ chosen.length }} 条</b>
            <span :title="chosen.join('、')">{{ chosen[0] }}<span v-if="chosen.length > 1"> 等</span></span>
            <small v-if="hiddenCount">筛选外 {{ hiddenCount }} 条</small>
            <Button variant="ghost" @click="reviewSelection = !reviewSelection">{{
              reviewSelection ? '返回筛选' : '查看已选'
            }}</Button>
            <Button variant="ghost" @click="chosen = []">清空选择</Button>
          </div>
          <span class="grow" />
          <div class="bulk17">
            <small>关联 {{ teamOverlap }} 项团队任务</small>
            <Button variant="ghost" @click="create">建个人计划</Button>
            <Button variant="outline" @click="prepare(chosen)">准备 Bot 草稿</Button>
            <Button @click="intake(chosen)">交办任务</Button>
          </div>
        </div>
      </template>
      <div
        class="active17"
        v-if="
          permitted &&
          !filtersOpen &&
          ((view === 0 &&
            (project !== 'all' ||
              originFilter === 'personal' ||
              owner !== 'all' ||
              (grouping !== 'goal' && mode === 0))) ||
            (view === 1 && !reviewSelection && requirement !== 'all') ||
            (view === 2 && (scopeActions !== 'all' || todoType !== 'all')))
        "
      >
        <span v-if="view === 0">{{
          [
            project === 'all' ? '' : project,
            mode === 0 && grouping !== 'goal' ? groups[grouping as keyof typeof groups] : '',
            owner === 'all' ? '' : owner,
            originFilter === 'personal' ? '个人与本机' : '',
          ]
            .filter(Boolean)
            .join(' · ')
        }}</span>
        <span v-if="view === 1">{{ requirement }} · {{ fr[requirement] }}</span>
        <span v-if="view === 2">{{
          [
            scopeActions === 'done' ? '已处理' : scopeActions === 'open' ? '待处理' : '',
            todoType === 'all' ? '' : todoType,
          ]
            .filter(Boolean)
            .join(' · ')
        }}</span>
        <Button variant="ghost" @click="filtersOpen = true">调整筛选</Button>
      </div>
      <div ref="scroll" class="scroll" tabindex="-1">
        <div v-if="isProduct && !pilot.shared" class="blank">
          <Users />
          <h3>暂无可见的频道工作</h3>
          <p>此演示身份未获团队共享授权。</p>
        </div>
        <InboxList
          v-else-if="view === 2"
          :items="filteredActions"
          :filtered="filtered"
          v-model:expanded="expandedDone"
          @open="go"
          @handle="handle"
          @clear="clearPage()"
        />
        <div v-else-if="!hasResults" class="blank">
          <Search />
          <h3>没有匹配的{{ view === 1 ? '验收' : '任务' }}</h3>
          <p>可清除筛选条件，或切换视图查看其他范围。</p>
          <Button variant="outline" @click="clearPage()">清除筛选</Button>
        </div>
        <TaskTree
          v-else-if="view === 0 && mode === 0"
          ref="tree"
          :product="isProduct"
          :tasks="boardTasks"
          :grouping="grouping"
          :shown="visible"
          :filtering="project !== 'all' || focusPhase !== -1 || !!query.trim() || owner !== 'all'"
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
        <div v-else-if="view === 0 && mode === 1" class="board taskboard">
          <section v-for="({ s, cards }, i) in columns" :key="s" :class="'lane lane' + i">
            <h2>
              <component :is="statusIcons[i]" :class="'s' + i" />{{ s }} <span>{{ cards.length }}</span>
            </h2>
            <Button
              v-for="item in cards"
              :key="item.id"
              variant="ghost"
              class="task"
              @click="show({ page: 'task', t: item })"
            >
              <span class="meta"
                ><span class="num">#{{ item.id }}</span
                ><WorkState :task="item" /><span class="grow" /><time>{{ item.when }}</time></span
              >
              <strong>{{ item.title }}</strong>
              <span v-if="item.blocked" class="blocked"><TriangleAlert />{{ item.blocked }}</span>
              <span v-else class="action">{{ progress(item) }}</span>
              <span
                class="refs"
                :title="[source(item), item.primary, ...item.ids].filter(Boolean).join(' · ')"
              >
                <span v-if="item.parent"><CornerDownRight />#{{ item.parent }}</span
                ><span v-else><Layers3 />{{ item.primary || '工程维护' }}</span>
                <span v-if="item.ids.length"
                  ><FileCheck2 />{{ item.ids.length === 1 ? item.ids[0] : item.ids.length + ' 条验收' }}</span
                >
                <span v-else-if="item.primary">{{ item.bot?.scope }}</span></span
              >
              <span class="person">
                <img
                  v-if="item.owner !== '未配置'"
                  :src="owners[item.owner] || owners['审查 Bot']"
                  alt=""
                /><UserRoundPlus v-else class="vacant22" />
                <span>{{ lead(item) }}{{ item.bot ? ' · ' + item.owner : '' }}</span
                ><span class="grow"></span>
                <span v-if="item.todo && !item.handled" class="mine"><CornerDownRight />待我处理</span></span
              >
            </Button>
            <p v-if="!cards.length" class="empty">暂无任务</p>
          </section>
        </div>
        <ScopeBoard
          v-else-if="view === 1 && !acList"
          :items="visibleAC"
          :pilot="pilot"
          :readonly="isProduct"
          :chosen="chosen"
          :state="state"
          :linked="linked"
          @toggle="toggle"
          @open="(a) => show({ page: 'ac', a })"
        />
        <RequirementList
          v-else-if="view === 1"
          v-model:folded="foldedFr"
          :items="visibleAC"
          :requirement="requirement"
          :pilot="pilot"
          :readonly="isProduct"
          :chosen="chosen"
          :state="state"
          :linked="linked"
          @toggle="toggle"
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
      class="drawer"
      :class="{
        detail21: !!ac || !!t || panel.page === 'channel' || panel.page === 'changes',
        composer18: panel.page === 'brief' || panel.page === 'intake',
      }"
      @close-auto-focus="restore"
    >
      <div class="drawerhead">
        <Button v-if="stack.length" variant="ghost" class="small" @click="show(stack.pop()!, true)"
          ><ArrowLeft />返回</Button
        >
        <SheetTitle>{{
          panel.page === 'intake'
            ? '交办任务'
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
                        ? '任务 #' + t.id
                        : ac
                          ? ac.id
                          : panel.page === 'new'
                            ? parentTask
                              ? '添加子任务'
                              : '新建个人计划'
                            : moving
                              ? '调整上级'
                              : panel.page === 'reset'
                                ? '重置演示'
                                : '原型说明'
        }}</SheetTitle>
        <SheetDescription>{{
          t?.bot?.archivedIds
            ? '移动端 MVP · 旧版 ' + prior.revision
            : (t ?? originItem)?.bot?.scope === '旧版'
              ? '旧版记录 · 不计入本版'
              : (t && !t.primary) || panel.page === 'intake' || panel.page === 'channel'
                ? 'SCRM 研发群 · 模拟数据'
                : '看板基准 · ' + digest
        }}</SheetDescription>
      </div>
      <div ref="body" class="drawerbody" tabindex="-1">
        <Intake
          v-if="panel.page === 'intake' && orderBook[panel.key]"
          v-model="orderBook[panel.key]"
          @close="opened = false"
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
          @close="opened = false"
          @convert="intake(panel.ids, draftBook[draftKey(panel.ids)])"
        />
        <WorkDetail
          v-else-if="t && inDelivery(t)"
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
            <Button v-if="!t.bot" class="small" variant="ghost" @click="beginMove(t)">调整上级</Button>
          </div>
          <div class="d21-meta">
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
              />{{ t.owner }}</template
            >
            <span v-if="t.bot"><UserRound />{{ lead(t) }}</span>
            <span v-if="t.bot"
              ><img v-if="taskProject && !t.local" :src="taskProject.icon" alt="" />{{
                t.local ? '本机记录' : t.bot.project
              }}</span
            >
            <span v-if="!t.work">{{ source(t) }}</span>
            <Button
              v-if="!children.length && !t.work && !isProduct && t.bot?.kind !== '待派发工作'"
              variant="ghost"
              @click="locate(t)"
              ><FolderTree />定位层级</Button
            >
          </div>
          <div v-if="t.bot && t.owner !== '未配置' && t.owner !== '林舟'" class="d21-tools">
            <Button variant="ghost" @click="openBot(t.id, '工作记录')"><Bot />Bot 工作记录</Button>
            <Button
              v-if="topicFor(t.id) && (!inDelivery(t) || canRead(pilot))"
              variant="ghost"
              @click="openBot(t.id, '调研与成果')"
              ><BookOpen />调研与成果</Button
            >
            <small v-if="clearedFor(pilot, t)">原会话已清空</small>
          </div>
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
              <span><ListChecks /> {{ phases[phase(t)] }}</span
              ><span>AC-MUI-62</span><span>原委派 · 2 次尝试</span>
            </div>
            <ol class="loglines">
              <li v-for="line in t.bot?.attempts" :key="line">{{ line }}</li>
            </ol>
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
          <div v-else class="steps">
            <span v-for="(stage, i) in stages" :key="i" :class="{ now: i === t.stage, past: i < t.stage }">{{
              stage
            }}</span>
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
            {{ t.blocked }}<Button variant="outline" size="sm" @click="unblock(t)">模拟账号到位</Button>
          </div>
          <div v-if="t.todo && !t.bot" class="callout">
            <b>{{ t.bot ? '原会话请求' : '个人提醒' }} · {{ t.handled ? '已处理' : '待处理' }}</b>
            <span v-if="t.bot">{{ t.todo }}</span>
            <Label v-else
              ><Checkbox :model-value="!!t.handled" @update:model-value="handle(t)" />{{ t.todo }}</Label
            >
            <small>{{
              t.bot ? '由原会话的实际回执更新。' : '勾选只更新个人提醒，任务和验收保持不变。'
            }}</small>
          </div>
          <TaskLinks v-if="children.length" children-only :items="children" @open="go" @locate="locate(t)" />
          <Button v-if="!t.bot" variant="outline" @click="addChild(t)"><Plus />添加子任务</Button>
          <p v-if="!t.bot && unfinished.length" class="s2">
            下级仍有 {{ unfinished.length }} 项未完成。{{
              t.stage === 3 ? '父任务已完成，请核对是否需要重新打开。' : '先核对下级，再单独完成本任务。'
            }}
          </p>
          <template v-if="t.bot?.archivedIds">
            <h3>旧版关联 · {{ t.bot.archivedIds.length }} 条验收</h3>
            <p>pd-spec · {{ prior.revision }} · {{ prior.digest }} · 不计入本版</p>
            <p v-for="row in prior.clauses.filter((r) => t?.bot?.archivedIds?.includes(r.id))" :key="row.id">
              <b>{{ row.id }} · {{ row.title }}</b
              ><br />
              <small>第 {{ row.line }} 行 · {{ row.fr.join('、') }}</small>
            </p>
          </template>
          <h3 v-else-if="t.primary && t.bot?.scope !== '旧版' && t.ids.length">
            <FileCheck2 />本版明确关联 · {{ t.ids.length }} 条验收
          </h3>
          <p v-else-if="t.bot?.scope === '本版明确' && t.primary">仅关联 {{ t.primary }}，未指定验收条款。</p>
          <Button
            v-for="id in t.ids"
            :key="id"
            class="clause22"
            variant="ghost"
            @click="show({ page: 'ac', a: byId(id) })"
            ><span
              ><small>{{ id }}</small
              >{{ byId(id).title }}</span
            ><ChevronRight
          /></Button>
          <details v-if="t.ids.length" class="d21-more">
            <summary><BookOpen />规格依据<ChevronRight /></summary>
            <p v-if="!t.ids.some((i) => observations[i])">样例未载入对应材料，实际测试情况未知。</p>
            <div
              v-for="line in new Set(t.ids.map((i) => observations[i]?.line).filter(Boolean))"
              :key="line"
              class="evidence"
            >
              原文线索 · {{ observations[t.ids.find((i) => observations[i]?.line === line)!]?.summary
              }}<small>交互说明第 {{ line }} 行 · 选择上方验收查看限制</small>
            </div>
            <p class="footnote">当前样例未接入环境实测或签收记录。原型观察不代表真实环境结果。</p>
          </details>
        </section>
        <template v-else-if="moving">
          <h2>#{{ moving.id }}　{{ moving.title }}</h2>
          <p>{{ moving.primary }} · {{ fr[moving.primary] }}</p>
          <Label>移至</Label><Choice label="新上级" v-model="targetParent" :options="destinations" />
          <p class="footnote">
            可以直接归入主需求，或选择同一主需求下覆盖本任务全部验收的上级。当前任务和它的下级已排除。
          </p>
          <div class="callout">
            将一起移动
            {{ tasks.filter((x) => lineage(x, tasks).includes(moving!)).length }}
            项下级任务。负责人、状态、待办与验收关联保持不变。
          </div>
        </template>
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
          <p v-else class="d21-goal">本版暂无明确关联的团队任务。</p>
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
          <details v-if="own.some((x) => x.ids.includes(ac!.id))" class="d21-more">
            <summary>
              <UserRound />我的计划与单聊 · {{ own.filter((x) => x.ids.includes(ac!.id)).length }} 项<small
                >仅自己可见</small
              ><ChevronRight />
            </summary>
            <Button
              v-for="item in own.filter((x) => x.ids.includes(ac!.id))"
              :key="item.id"
              variant="ghost"
              class="d21-link"
              @click="go(item.id)"
              ><small>#{{ item.id }}</small
              ><span>{{ item.title }}</span
              ><ChevronRight
            /></Button>
          </details>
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
        <template v-else-if="panel.page === 'new'">
          <template v-if="parentTask">
            <small>主需求　{{ parentTask.primary }} · {{ fr[parentTask.primary] }}</small>
            <h2 class="pt-2">上级 #{{ parentTask.id }}　{{ parentTask.title }}</h2>
            <h3>子任务覆盖哪些验收</h3>
            <Label class="childac" v-for="id in parentTask.ids" :key="id"
              ><Checkbox :model-value="childIds.includes(id)" @update:model-value="selectChildId(id)" />{{
                id
              }}　{{ byId(id).title }}</Label
            >
          </template>
          <template v-else>
            <h2>{{ selection.length > 1 ? '把选中的验收合为一项工作' : '从验收创建任务' }}</h2>
            <div v-for="a in selection" :key="a.id" class="selectedrow">
              <span>{{ a.id }}　{{ a.title }}</span
              ><Button
                v-if="selection.length > 1"
                variant="ghost"
                :aria-label="'移除 ' + a.id"
                @click="removeSelected(a.id)"
                ><X
              /></Button>
            </div>
            <Label>主需求</Label>
            <Choice v-model="primary" :options="primaryOptions" label="选择主需求" />
            <p class="footnote">主需求决定任务放在哪一组，其他关联需求仍可检索。</p></template
          >
          <h3>{{ parentTask ? '验收有交集的直接子任务' : '已有相关工作' }} · {{ overlap.length }}</h3>
          <p v-if="!overlap.length">当前演示范围未发现关联任务。</p>
          <Button
            v-for="item in overlap"
            :key="item.id"
            variant="outline"
            class="related"
            @click="show({ page: 'task', t: item })"
            ><span
              ><small>#{{ item.id }} · {{ source(item) }} · {{ status(item) }} · {{ item.owner }}</small
              >{{ item.title }}</span
            ><ChevronRight
          /></Button>
          <p v-if="overlap.length" class="s2">可打开已有任务继续办理。另建时请写清不同的操作分支。</p>
          <Button v-if="!title && !action && !parentTask" variant="outline" class="suggest" @click="suggest"
            ><FileText />根据所选验收起草</Button
          >
          <Label for="job">任务标题</Label
          ><Input
            @update:model-value="error = duplicate = ''"
            id="job"
            v-model="title"
            maxlength="70"
            placeholder="例如，复验登记失败后的重试"
          />
          <Label for="next">下一步行动</Label
          ><Input
            @update:model-value="error = duplicate = ''"
            id="next"
            v-model="action"
            maxlength="100"
            placeholder="写清要完成的操作或交付物"
          />

          <p class="footnote">
            这是本页的个人计划。下一步会加入个人提醒，不会调用 Bot。关闭面板后，同一选择仍可恢复草稿。
          </p>
          <p v-if="error" class="error" role="alert">{{ error }}</p>
        </template>
        <template v-else-if="panel.page === 'reset'"
          ><h2>还原初始示例？</h2>
          <p>清除本页新建任务、草稿、筛选与状态变更，不影响任何实际工程。</p></template
        >
        <template v-else>
          <h2>P2.0 · 从交办到查证</h2>
          <p>点击上方身份切换研发、产品、测试。演示按钮仅影响样例。</p>
          <h3>会话、工作记录与调研</h3>
          <p>
            点击 Bot 或任务中的「Bot 工作记录」。研发身份可在初始状态载入复测样例，核对 M1 至
            M3、更正采用关系并模拟清空会话或撤回共享。
          </p>
          <h3>草稿与交办</h3>
          <p>
            在需求进展勾选验收条款。准备 Bot
            草稿可编辑、预览和复制，转为交办后仍要核对范围并确认登记。关闭保留本页输入，切换身份、刷新或重置清空。
          </p>
          <h3>交办与接手</h3>
          <p>
            工程栏可切换团队任务的执行工程，再点当前工程可返回全部。用 ⌘K 或 Ctrl+K
            搜索当前身份可见的任务和验收。从「交办任务」试发一条频道消息，查看查阅、复用、登记的区别。#54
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
            需求进展按需求分组，同一验收只列一次。可筛选任一关联需求，或切换验收看板。勾选条款后从「查看已选」核对交办范围。个人计划与私聊可通过团队任务的工作来源筛选查看。
          </p>
          <div class="callout">
            本页为可重置的本地原型。任务和 Bot
            入口可互相切换，其他导航仅示意位置。刷新将恢复样例，不写入工作台、远端仓库或频道。
          </div>
        </template>
      </div>
      <div class="drawerfoot" v-if="panel.page !== 'brief' && panel.page !== 'intake'">
        <template v-if="panel.page === 'channel'"><small>模拟频道 · 不更改真实工作台</small></template>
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
          <Button v-if="t.stage > 0" variant="outline" @click="move(t, t.stage === 3 ? 1 : t.stage - 1)">{{
            t.stage === 3 ? '重新打开' : '退回' + stages[t.stage - 1]
          }}</Button>
          <Button v-if="t.stage < 3" @click="move(t, t.stage + 1)"
            >{{ ['开始任务', '提交核对', '完成任务'][t.stage] }}<ArrowRight
          /></Button>
          <Button v-else variant="outline" @click="opened = false">关闭</Button>
        </template>
        <template v-else-if="moving"
          ><Button variant="outline" @click="show(stack.pop()!, true)">取消</Button>
          <Button
            :disabled="targetParent === (moving.parent ? 'p' + moving.parent : 'root')"
            @click="saveMove(moving)"
            >确认移动</Button
          ></template
        >
        <template v-else-if="ac"
          ><span v-if="ac.excluded || isProduct" class="muted">{{
            isProduct ? '团队摘要 · 仅供查阅' : '本期已移出，仅供查阅'
          }}</span
          ><template v-else
            ><Button variant="outline" @click="prepare([ac.id])">准备 Bot 草稿</Button
            ><Button @click="fromAC(ac)"><Plus />建个人计划</Button></template
          ></template
        >
        <template v-else-if="panel.page === 'new'"
          ><Button variant="outline" @click="opened = false">暂存并关闭</Button
          ><Button @click="save"
            ><Check />{{ duplicate ? '仍要创建' : parentTask ? '创建子任务' : '创建个人计划' }}</Button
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
