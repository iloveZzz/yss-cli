<script setup lang="ts">
import { vFlowChange } from '../../../ui/src/components/workflow/flowChange'
import BotRunPreview from './BotRunPreview.vue'
import AssistantControlLinks from '../../../ui/src/views/Bots/components/AssistantControlLinks.vue'
import AssistantSettingsPreview, { controls, initialSnapshots, isControlPage, policy, type ControlPage, type PreviewDraft, type Snapshot } from './AssistantSettingsPreview.vue'
import CollaborationArchive from './CollaborationArchive.vue'
import CollaborationPair from '../../../ui/src/components/workflow/CollaborationPair.vue'
import { DropdownMenuRoot, DropdownMenuTrigger, DropdownMenuPortal, DropdownMenuContent, DropdownMenuItem } from 'reka-ui'
import { useClauseMenu } from '../../../ui/src/components/workflow/useClauseMenu'
import RunSummary from '../../../ui/src/components/workflow/RunSummary.vue'
import RunPlayback from './RunPlayback.vue'
import { computed, nextTick, onMounted, onUnmounted, ref, toRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Input } from '@/components/ui/input'
import {
  ArrowLeft,
  BookMarked,
  X,
  Hash,
  ArrowUp,
  WandSparkles,
  LayoutPanelTop,
  PanelLeftClose,
  LayoutDashboard,
  Plus,
  ListChecks,
  List,
  Rows2,
  Keyboard,
  ShieldCheck,
  Settings2,
  Check,
  CircleUserRound,
  Info,
  RotateCcw,
  SlidersHorizontal,
  MessageSquare,
  Ellipsis,
  FolderOpen,
  FolderGit2,
  FilePenLine,
  PanelLeft,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Search,
  LockKeyhole,
  ListTree,
  BookOpenCheck,
  ArrowUpRight,
  Eraser,
  FileText,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  History,
  Users,
  FlaskConical,
  CornerDownRight,
} from '@lucide/vue'
import BotSplitter from './BotSplitter.vue'
import { phase, lead, progress, type Action } from './team'
import { type Task, digest, lineage, owners, status } from './model'
import { type Pilot, order } from './pilot'
import { prior } from './intakeScope'
import {
  type Run,
  chatId,
  canRead,
  delivery,
  topicFor,
  useParticipants,
  type BotTab,
  type Candidate,
} from './trail'
import ResearchTopic from './ResearchTopic.vue'
import Proof from './Proof.vue'
import { Textarea } from '@/components/ui/textarea'
import { useMediaQuery, useWindowSize } from '@vueuse/core'

const props = defineProps<{
  p: Pilot
  tasks: Task[]
  todos: Action[]
  entry: { id: number; tab: BotTab; seq: number; run: string }
  backLabel: string
  covered: boolean
}>()
const emit = defineEmits<{
  back: []
  board: [actor: string]
  identity: [member: Pilot['member']]
  help: []
  reset: []
  task: [id: number, source?: HTMLElement]
  ac: [id: string]
  correct: [reason: string]
  clear: [id: number, who: string]
  publish: []
  demo: []
}>()
const rows = useParticipants(toRef(props, 'tasks'), toRef(props, 'p'))
const engineer = computed(() => props.p.member === 'engineer')
const stage = computed(() => order.indexOf(props.p.step))
type Pane =
  | ControlPage
  | ''
  | '工作记录'
  | '调研与成果'
  | '联调证据'
  | '委派'
  | '画布'
  | '技能'
  | '助手设置'
  | '频道设置'
  | '运行设置'
  | '交付要求'
  | '输入快捷键'
  | '阅读设置'
type Position = { id: number; who: string; round: string; version: Candidate; history: boolean; pane: Pane }
type Visit = { point: Position; scroll: number; offset: number; focus: HTMLElement | null }
const blank = (): Position => ({ id: 0, who: '', round: '', version: 'M1', history: false, pane: '' })
const pos = ref(blank())
const stack = ref<Visit[]>([])
const who = computed(() => pos.value.who),
  taskId = computed(() => pos.value.id)
const query = ref(''),
  menu = ref(false),
  compact = ref(false),
  manualCollapse = ref<boolean>(),
  unread = ref(false),
  folded = ref(false)
const popup = ref<'topics' | 'demo' | ''>('')
const reading = ref<'标准' | '舒适' | '紧凑'>('标准')
const identities = { engineer: '林舟 · 研发', product: '苏晴 · 产品', tester: '顾言 · 测试' } as const
function dismissPopup(event: Event) {
  if (!(event.target as HTMLElement)?.closest('.bot-popup-zone')) popup.value = ''
}
onMounted(() => window.addEventListener('pointerdown', dismissPopup))
onUnmounted(() => window.removeEventListener('pointerdown', dismissPopup))
function togglePopup(value: typeof popup.value) {
  popup.value = popup.value === value ? '' : value
}
function changeIdentity(id: Pilot['member']) {
  popup.value = ''
  if (id !== props.p.member && mayLeave()) emit('identity', id)
}
function toggleNav() {
  if (phone.value) menu.value = !menu.value
  else manualCollapse.value = !collapsed.value
}

const confirm = ref<'clear' | 'publish' | 'demo' | ''>('')
const drafts = defineModel<Record<string, string>>('drafts', { required: true })
const chatKey = computed(() => chatId(taskId.value, who.value))
const chat = ref<HTMLElement>(),
  detail = ref<HTMLElement>(),
  dialog = ref<HTMLDialogElement>()
const research = ref<InstanceType<typeof ResearchTopic>>()
const narrow = useMediaQuery('(max-width: 1279px)')
const phone = useMediaQuery('(max-width: 959px)')
watch(phone, () => {
  menu.value = false
})
const catalog = ref<HTMLElement>()
watch(
  catalog,
  (el) => {
    if (el instanceof HTMLDialogElement && !el.open) el.showModal()
  },
  { flush: 'post' },
)
watch(menu, (open, wasOpen) => {
  if (wasOpen && !open && phone.value)
    nextTick(() => {
      if (document.activeElement === document.body)
        document.querySelector<HTMLElement>('#workbench-topbar [aria-label="助手与话题"]')?.focus()
    })
})
function closeBackdrop(e: MouseEvent) {
  if (phone.value && catalog.value && e.clientX >= catalog.value.getBoundingClientRect().right)
    menu.value = false
}
const storedSkill = ref(''),
  skill = ref(''),
  canvas = ref('概览')
const skillKey = computed(() => 'skill:' + chatKey.value)
const messages = defineModel<Record<string, string[]>>('messages', { required: true })
const channelRow = (t: Task) => !t.local && t.bot?.kind !== '单聊'
const matches = computed(() =>
  rows.value.filter(
    (r) =>
      !unread.value &&
      (r.search + (channelRow(r.task) ? ' SCRM 研发群' : ''))
        .toLowerCase()
        .includes(query.value.trim().toLowerCase()),
  ),
)
const people = computed(() => [
  ...new Set(matches.value.filter((r) => !channelTopic(r.task)).map((r) => r.who)),
])
const sideWidths = ref<{ nav?: number; settings?: number; canvas?: number }>({})
// Match the workbench's adaptive widths without reading or writing its layout preferences.
const { width } = useWindowSize()
const navWidth = computed(
  () => sideWidths.value.nav ?? Math.min(420, Math.max(310, Math.round(320 + (width.value - 1280) / 8))),
)
const collapseBelow = ref<number>()
const collapsed = computed(
  () => manualCollapse.value ?? width.value < (collapseBelow.value ?? navWidth.value + 781),
)
watch(
  () => sideWidths.value.nav,
  (value) => {
    collapseBelow.value = value == null ? undefined : Math.min(width.value, value + 781)
  },
)
const rightSide = computed(() => (pos.value.pane === '画布' ? 'canvas' : 'settings'))
const panelWidth = computed(
  () =>
    sideWidths.value[rightSide.value] ??
    (rightSide.value === 'canvas'
      ? 560
      : Math.min(520, Math.max(380, Math.round(380 + ((width.value - 1280) * 3) / 16)))),
)
const navigation = ref<{ who: string; id: number }[]>([])
const cursor = ref(-1)
watch(chatKey, () => {
  if (!row.value) return
  const active = navigation.value[cursor.value]
  if (active?.id === taskId.value && active.who === who.value) return
  navigation.value.splice(cursor.value + 1, Infinity, { id: taskId.value, who: who.value })
  cursor.value = navigation.value.length - 1
})
function travel(delta: number) {
  const hit = navigation.value[cursor.value + delta]
  if (!hit || !mayLeave()) return
  cursor.value += delta
  select(hit.id, '会话', hit.who)
}
const overview = ref(false)
const fromChat = ref(false)
let overviewOffset = 0
watch(overview, (visible) => {
  if (visible) overviewOffset = detail.value?.scrollTop ?? 0
  else if (pos.value.pane) nextTick(() => detail.value?.scrollTo(0, overviewOffset))
})
const archive = ref<'' | 'history' | 'trees' | 'notes'>('')
const pastNotes = ref(false)
const scopeTask = ref(0)
let fromWork = false
const { trigger: moreButton, open: moreOpen, choose: chooseMore, closeAutoFocus } = useClauseMenu(mode => {
  scopeTask.value = 0
  pastNotes.value = false
  archive.value = mode === 'trees' || mode === 'notes' ? mode : 'history'
})
function caller(t: Task) {
  if (t.bot?.kind !== '成员委派') return ''
  return props.tasks.find(parent => parent.id===t.parent && parent.bot)?.owner ?? ''
}
const collaborations = computed(() => rows.value.flatMap(r => {
  const name = caller(r.task)
  const run = r.runs.at(-1)
  return name && run ? [{ caller: name, run }] : []
}))
function closeArchive() {
  archive.value = ''
  const restoreTask = fromWork
  fromWork = false
  scopeTask.value = 0
  if (restoreTask) leave()
  else void nextTick(() => overviewPanel.value?.querySelector<HTMLElement>('[aria-label="运行看板更多操作"]')?.focus({ preventScroll: true }))
}
const filters = ref({ owner: '', project: '', kind: location.hash==='#collaborations' ? '多 Bot 协作' : '' })
const overviewKind = (t: Task) =>
  caller(t) ? '多 Bot 协作' : t.bot?.kind === '单聊' ? '助手会话' : channelTopic(t) ? '频道' : '工程交付'
const filtered = computed(() => Object.values(filters.value).some(Boolean))
const overviewTasks = computed(() => props.tasks.filter((t) => t.bot && t.owner !== '林舟'))
const overviewOptions = computed(
  () =>
    [
      {
        key: 'owner',
        title: '全部 Bot',
        label: '按 Bot 筛选',
        values: [...new Set(overviewTasks.value.map((t) => t.owner))],
      },
      {
        key: 'project',
        title: '全部工程',
        label: '按工程筛选',
        values: [...new Set(overviewTasks.value.map((t) => t.bot!.project))],
      },
      {
        key: 'kind',
        title: '全部类型',
        label: '按记录类型筛选',
        values: [...new Set(overviewTasks.value.map(overviewKind))],
      },
    ] as const,
)
function matchOverview(t: Task, anyOwner = false) {
  const { owner, project, kind } = filters.value
  return (
    (anyOwner || !owner || owner === t.owner || owner === caller(t)) &&
    (!project || project === t.bot?.project) &&
    (!kind || kind === overviewKind(t))
  )
}
const agents = computed(() => {
  const available = overviewTasks.value.filter(t=>matchOverview(t,true) && t.owner!=='未配置')
  return [...new Set(available.flatMap(t=>[t.owner,caller(t)]).filter(Boolean))].map(owner=>{
    const work=available.filter(t=>t.owner===owner || caller(t)===owner)
    const requests=props.todos.filter(t=>work.some(w=>w.id===t.task.id))
    const other=work.filter(t=>!requests.some(a=>a.task.id===t.id))
    return { id: owner, label: owner, attention: requests.length, running: other.filter(t=>phase(t)!==4).length, recent: other.filter(t=>phase(t)===4).length }
  })
})
const sections = computed(() => {
  const current = overviewTasks.value.filter(t=>matchOverview(t)&&!props.todos.some(a=>a.task.id===t.id))
  return [
    {
      id: 'attention',
      label: '待你处理',
      icon: ListChecks,
      items: props.todos.filter((a) => matchOverview(a.task)).map((a) => ({ task: a.task, title: a.label, state: a.kind, description: status(a.task)+' · '+a.task.title })),
    },
    {
      id: 'running',
      label: '进行中',
      icon: History,
      items: current.filter(t=>phase(t)!==4).map(task => ({ task, title:task.title, state:status(task), description:progress(task) })),
    },
    {
      id: 'recent',
      label: '近期结果',
      icon: CircleCheck,
      items: current.filter(t=>phase(t)===4).map(task => ({ task, title:task.title, state:status(task), description:progress(task) })),
    },
  ]
})
const boardItems = computed(() => sections.value.flatMap(section => section.items.map(item => item.task)))
const transitionKey = computed(() => JSON.stringify(sections.value.map(g => g.items.map(item => item.task.id))))
const recordKey = ref('')
const recentRuns = computed(() => boardItems.value.flatMap(t =>
  rows.value.filter(r => t.id===r.task.id && r.who===t.owner).flatMap(row=>row.runs)))
const currentRun = computed(() => {
  if (!recordKey.value) return
  if (!archive.value) return recentRuns.value.find(run => run.ref === recordKey.value)
  return rows.value.find(row => caller(row.task) && row.runs.some(run => run.ref === recordKey.value))
    ?.runs.find(run => run.ref === recordKey.value)
})
const attempts = computed(() => {
  const run = currentRun.value
  if (!run || !engineer.value || !caller(run.task)) return []
  // Use the recorded executor, including past handovers. Never mix two people's attempts.
  return rows.value.find(row => row.task.id === run.task.id && row.who === run.who)?.runs ?? []
})
const nearbyRuns = computed(() => archive.value ? [] : recentRuns.value.filter(r =>
  r.who === currentRun.value?.who && r.ref !== recordKey.value && !attempts.value.includes(r)).slice(-4))
const recordOf = (t: Task) => recentRuns.value.findLast(r => r.task.id === t.id)
watch(currentRun, current=>{ if (!current) recordKey.value='' })
function showRecord(run: Run, chat = false) {
  if (!mayLeave()) return
  recordKey.value = ''
  archive.value = ''
  select(run.task.id, chat?'会话':'工作记录', run.who, engineer.value && !chat ? run.ref : '')
}
function showAssistantBoard() {
  if (!mayLeave()) return
  fromChat.value = true
  filters.value = { owner: who.value, project: '', kind: '' }
  archive.value = ''
  popup.value = ''
  menu.value = false
  overview.value = true
  void nextTick(() => {
    overviewPanel.value?.querySelector<HTMLButtonElement>('[data-return-chat]')?.focus({preventScroll: true})
  })
}
function returnToConversation() {
  if (!mayLeave()) return
  pos.value = { ...pos.value, pane: '' }
  overview.value = false
  nextTick(() => chat.value?.focus({preventScroll: true}))
}
function toggleOverview() {
  if (!mayLeave()) return
  menu.value = false
  popup.value = ''
  fromChat.value = !overview.value && !!task.value
  overview.value = !overview.value
}
function clearFilter() {
  query.value = ''
  unread.value = false
}
function demoAction(action: 'reset' | 'help' | 'clear') {
  popup.value = ''
  if (action === 'clear') confirm.value = 'clear'
  else if (action === 'help') emit('help')
  else emit('reset')
}
function focusSearch() {
  if (phone.value) menu.value = true
  else if (collapsed.value) manualCollapse.value = false
  nextTick(() => document.querySelector<HTMLInputElement>('.bot-nav-search input')?.focus())
}
function channelTopic(t: Task) { return t.bot?.kind === '频道话题' && !t.local }
const mine = computed(() => rows.value.filter((r) => r.who === who.value))
const channelTopics = computed(() =>
  rows.value.filter(
    (r) => channelTopic(r.task) && (r.task.id === taskId.value ? r.who === who.value : r.current),
  ),
)
const channel = computed(() => !!task.value && channelTopic(task.value))
const topics = computed(() =>
  channel.value ? channelTopics.value : mine.value.filter((r) => !channelTopic(r.task)),
)
const roster = computed(() => [...new Set(rows.value.filter((r) => channelRow(r.task)).map((r) => r.who))])
// Keep channel-only work under its source, including exact task and round searches.
const channelHit = computed(() => {
  const hits = matches.value.filter((r) => channelTopic(r.task))
  // An exact historical run still belongs to its original participant after a handover.
  return hits.find((r) => r.current) ?? hits[0]
})
const entryFor = (name: string) => matches.value.find((r) => r.who === name && !channelTopic(r.task))!
function preview(entry: (typeof rows.value)[number]) {
  const key = chatId(entry.task.id, entry.who)
  if (props.p.trail.cleared.includes(key)) return '原会话已清空'
  if (engineer.value && messages.value[key]?.length) return messages.value[key].at(-1)
  const run = entry.runs.at(-1)
  return run ? sharedProgress(run) : entry.state
}
function openChannel() {
  if (channelHit.value) chooseEntry(channelHit.value)
}
function openPane(value: Pane) {
  popup.value = ''
  if (pos.value.pane === value) close()
  else pane(value)
}
function keySend(e: KeyboardEvent) {
  if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
  if ((e.key === '$' || (e.key === '@' && !channel.value)) && !drafts.value[chatKey.value]?.trim()) {
    e.preventDefault()
    pane(e.key === '$' ? '技能' : '工作记录')
    return
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    send()
  }
}

const row = computed(() => mine.value.find((r) => r.task.id === taskId.value))
const task = computed(() => row.value?.task)
const chain = computed(() => (task.value ? [...lineage(task.value, props.tasks), task.value] : []))
const work = computed(() =>
  delivery(taskId.value)
    ? props.tasks.filter((t) => delivery(t.id))
    : props.tasks.filter((t) => t.parent === taskId.value),
)
const selected = computed(() => row.value?.runs.find((r) => r.ref === pos.value.round))
const cleared = computed(() => props.p.trail.cleared.includes(chatKey.value))
const raw = computed(() => engineer.value && !cleared.value && !!row.value?.runs.length)
const canCompose = computed(() => raw.value && row.value?.current)
const hasCanvas = computed(() => raw.value && delivery(taskId.value))
const settings = computed(() => pos.value.pane === '助手设置' || pos.value.pane === '频道设置')
const previewDrafts = ref<Record<string, PreviewDraft | undefined>>({})
const draftFor = (page: string) => JSON.stringify([who.value, page])
const profiles = ref<Record<string, Snapshot[]>>({})
const defaults = initialSnapshots()
const versions = computed(() => profiles.value[who.value] ?? defaults)
const profile = computed(() => versions.value[0])
function savePreview(snapshot: Snapshot) {
  if (engineer.value) profiles.value[who.value] = [snapshot, ...versions.value.slice(0, 20)]
}
const hasTopic = computed(() => topicFor(taskId.value) && (!delivery(taskId.value) || canRead(props.p)))
const avatar = (s: string) => owners[s] || owners['审查 Bot']
const area = computed(() =>
  task.value?.bot?.kind === '单聊' ? '个人单聊' : task.value?.local ? '本机工作' : 'SCRM 研发群',
)
const related = computed(() => rows.value.find((x) => x.task.id === 53 && x.current))
function evidence(version: Candidate) {
  const ref = version === 'M1' ? 'R53-1' : version === 'M2' ? 'R53-2' : null
  const matches = related.value?.runs.filter((r) => r.ref === ref && r.version === version)
  return matches?.length === 1 ? matches[0] : undefined
}
const sourceRun = computed(() => evidence(pos.value.version))
const previous = computed(() => stack.value.at(-1)?.point)
const original = computed(() =>
  stack.value.findLastIndex(
    (x) =>
      x.point.id === taskId.value &&
      x.point.who === who.value &&
      ['技能', '画布', '助手设置', '频道设置', '运行设置', '交付要求', '阅读设置'].includes(x.point.pane),
  ),
)
const returnLabel = computed(() =>
  previous.value && (previous.value.id !== taskId.value || previous.value.who !== who.value)
    ? '返回 #' + previous.value.id
    : '',
)
const question = computed(() =>
  taskId.value === 51
    ? '请实现跨日补建，保留旧计划的取消状态，并核对次日查询结果。'
    : taskId.value === 53
      ? '请核对取消后补建的日期归属，保留跨日查询证据。'
      : taskId.value === 52
        ? row.value?.runs[0]?.version === 'M1'
          ? '请独立审查 M1 的日期归属，按只读范围反馈发现。'
          : '请独立复审 M2 的补建逻辑，核对日期来源。'
        : task.value?.work?.prompt || task.value?.next,
)
function mayLeave() {
  if (skill.value !== storedSkill.value) {
    if (!window.confirm('技能参数尚未保存。放弃修改并继续？取消可留在原处保存。')) return false
    skill.value = storedSkill.value
  }
  return research.value?.mayLeave() ?? true
}
function leave() {
  if (mayLeave()) emit('back')
}
const overviewPanel = ref<HTMLElement>()
function overviewPosition() {
  return { filters: { ...filters.value }, top: overviewPanel.value?.scrollTop ?? 0, fromChat: fromChat.value, point: { ...pos.value } }
}
function restoreOverview(saved: ReturnType<typeof overviewPosition>) {
  if (saved.fromChat) place(saved.point)
  fromChat.value = saved.fromChat
  filters.value = { ...saved.filters }
  overview.value = true
  menu.value = false
  void nextTick(() => {
    overviewPanel.value?.scrollTo(0, saved.top)
    overviewPanel.value?.querySelector<HTMLButtonElement>('[data-board-link]')?.focus({ preventScroll: true })
  })
}
const sourceLabel = computed(() => overview.value
  ? archive.value ? '协作记录' : 'Bot 总览'
  : pos.value.pane || (channel.value ? '频道会话' : 'Bot 会话'))
function openRunWork(id: number) {
  if (fromWork && id === props.entry.id) {
    recordKey.value = ''
    closeArchive()
    return
  }
  const row = overviewPanel.value?.querySelector<HTMLElement>(`[data-flow-id="${id}"] [data-open-run]`)
  recordKey.value = ''
  archive.value = ''
  emit('task', id, row ?? overviewPanel.value?.querySelector<HTMLElement>('[data-board-link]') ?? undefined)
}
defineExpose({ leave, mayLeave, overviewPosition, restoreOverview, sourceLabel })
function remember() {
  stack.value.push({
    point: { ...pos.value },
    scroll: chat.value?.scrollTop || 0,
    offset: detail.value?.scrollTop || 0,
    focus: document.activeElement as HTMLElement | null,
  })
}
function focusRound() {
  const target = Array.from(chat.value?.querySelectorAll<HTMLElement>('[data-round]') || []).find(
    (a) => a.dataset.round === pos.value.round,
  )
  target?.scrollIntoView({ block: 'nearest' })
  detail.value?.querySelector('.bt-runs.active')?.scrollIntoView({ block: 'nearest' })
}
function place(point: Position, saved?: Visit) {
  const changed = chatId(point.id, point.who) !== chatKey.value
  popup.value = ''
  overview.value = false
  pos.value = point
  menu.value = false
  confirm.value = ''
  if (changed) {
    skill.value = storedSkill.value = drafts.value[skillKey.value] || ''
    canvas.value = drafts.value['canvas:' + chatKey.value] || '概览'
  }
  nextTick(() => {
    document
      .querySelector<HTMLElement>('.bot-topic-tab[data-active=true]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (saved) {
      chat.value?.scrollTo(0, saved.scroll)
      detail.value?.scrollTo(0, saved.offset)
    } else {
      if (changed) chat.value?.scrollTo(0, 0)
      detail.value?.scrollTo(0, 0)
      if (point.pane === '工作记录') focusRound()
    }
    const setting = saved?.focus?.dataset.setting
    const button = point.pane === '助手设置' && setting
      ? Array.from(detail.value?.querySelectorAll<HTMLElement>('[data-setting]') ?? []).find(el => el.dataset.setting === setting)
      : undefined
    if (button) {
      const group = button.closest('details')
      if (group) group.open = true
      button.focus({ preventScroll: true })
      return
    }
    const node =
      saved?.focus?.isConnected && (!point.pane || !narrow.value || dialog.value?.contains(saved.focus))
        ? saved.focus
        : point.pane
          ? detail.value
          : chat.value
    node?.focus({ preventScroll: true })
  })
}
function select(id: number, view: BotTab = '会话', person?: string, run = '', linked = false) {
  const candidates = rows.value.filter(
    (x) =>
      x.task.id === id && (person ? x.who === person : run ? x.runs.some((r) => r.ref === run) : x.current),
  )
  const target = candidates.length === 1 ? candidates[0] : undefined
  const exact = target?.runs.filter((r) => r.ref === run)
  const hit = run ? (exact?.length === 1 ? exact[0] : undefined) : target?.runs.at(-1)
  if (linked) remember()
  else stack.value = []
  if (!target || (run && (!hit || !engineer.value))) {
    place(blank())
    return
  }
  place({
    id,
    who: target.who,
    round: hit?.ref || '',
    version: hit?.version || (stage.value >= 4 ? 'M2' : 'M1'),
    history: false,
    pane: view === '会话' || view === '协作记录' ? '' : view,
  })
}
watch(
  () => props.entry.seq,
  () => {
    fromWork = props.entry.tab === '协作记录' && !!props.entry.id
    if (fromWork && overview.value) {
      scopeTask.value = props.entry.id
      archive.value = 'history'
      return
    }
    query.value = ''
    popup.value = ''
    fromChat.value = false
    select(props.entry.id || 51, props.entry.tab, undefined, props.entry.run)
    if (props.entry.seq === 0 && location.hash === '#assistant-settings' && task.value && !channel.value) pane('助手设置')
    archive.value = ''
    if (props.entry.tab === '协作记录') {
      overview.value = true
      scopeTask.value = props.entry.id
      archive.value = 'history'
    } else if (!props.entry.id) overview.value = true
  },
  { immediate: true },
)
function switchTopic(id: number, person?: string, run = '') {
  popup.value = ''
  if (!run && id === taskId.value && person === who.value) {
    menu.value = false
    overview.value = false
    nextTick(() => chat.value?.focus({ preventScroll: true }))
    return
  }
  if (mayLeave()) select(id, run ? '工作记录' : '会话', person, run)
}
function chooseEntry(hit: (typeof rows.value)[number]) {
  const run = engineer.value
    ? hit.runs.find((r) => r.ref.toLowerCase() === query.value.trim().toLowerCase())?.ref
    : undefined
  switchTopic(hit.task.id, hit.who, run)
}
function pane(name: Pane, run?: Run, v?: Candidate) {
  if (name === pos.value.pane && !run && !v) return
  const priorPane = stack.value.findLastIndex(
    ({ point }) => point.id === taskId.value && point.who === who.value && point.pane === name,
  )
  if (!run && !v && priorPane >= 0) {
    back(priorPane)
    return
  }
  if (!mayLeave()) return
  if (pos.value.pane !== name) remember()
  place({
    ...pos.value,
    pane: name,
    round: run?.ref || pos.value.round,
    version: v || run?.version || pos.value.version,
  })
}
function proof(v: Candidate) {
  if (evidence(v)) pane('联调证据', undefined, v)
}
function jump(ref: string) {
  if (!engineer.value || !mayLeave()) return
  const matching = rows.value.filter((x) => x.runs.some((r) => r.ref === ref))
  const hit = matching.length === 1 ? matching[0] : undefined
  select(hit?.task.id || 0, '工作记录', hit?.who, ref, true)
}
function back(index = stack.value.length - 1) {
  if (!mayLeave()) return
  const saved = index >= 0 ? stack.value.splice(index)[0] : undefined
  place(saved?.point || { ...pos.value, pane: '' }, saved)
}
function close() {
  const prev = stack.value.findLastIndex((x) => x.point.id !== taskId.value || x.point.who !== who.value)
  if (prev < 0 && original.value < 0 && stack.value[0]?.point.pane) {
    if (mayLeave()) {
      stack.value = []
      place({ ...pos.value, pane: '' })
    }
    return
  }
  back(original.value > prev ? original.value : Math.max(prev, 0))
}
function saveSkill() {
  drafts.value[skillKey.value] = storedSkill.value = skill.value
}
function switchCanvas(value: string) {
  drafts.value['canvas:' + chatKey.value] = canvas.value = value
}
function send() {
  const key = chatKey.value
  if (!canCompose.value || !drafts.value[key]?.trim()) return
  ;(messages.value[key] ??= []).push(drafts.value[key].trim())
  drafts.value[key] = ''
  nextTick(() => chat.value?.scrollTo(0, chat.value.scrollHeight))
}
watch(
  [dialog, narrow, () => props.covered],
  ([d, small, covered], [, , wasCovered], cleanup) => {
    if (!d) return
    if (d.open) d.close()
    if (!small || covered) {
      d.show()
      return
    }
    // Finish the sheet's Escape event before restoring the native modal.
    if (wasCovered) {
      const frame = requestAnimationFrame(() => {
        if (d.isConnected && !d.open) d.showModal()
      })
      cleanup(() => cancelAnimationFrame(frame))
    } else d.showModal()
  },
  { flush: 'post' },
)
function escape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented) return
  if (props.covered || recordKey.value || archive.value || moreOpen.value) return
  if (popup.value) popup.value = ''
  else if (confirm.value) confirm.value = ''
  else if (menu.value) menu.value = false
  else if (overview.value) overview.value = false
  else if (pos.value.pane) back()
  else return
  e.preventDefault()
}
onMounted(() => window.addEventListener('keydown', escape))
onUnmounted(() => window.removeEventListener('keydown', escape))
function sharedProgress(r: Run) {
  if (r.task.id === 52)
    return r.version === 'M1'
      ? stage.value === 2
        ? '已派发，等待回执'
        : '首审发现问题，已交回实现方'
      : '独立复审通过'
  if (r.task.id === 51 || r.task.id === 53) return r.result
  return r.task.bot?.result || status(r.task)
}
function perform() {
  if (!engineer.value) return
  if (!mayLeave()) {
    confirm.value = ''
    return
  }
  if (confirm.value === 'clear') {
    skill.value = storedSkill.value = ''
    delete messages.value[chatKey.value]
    delete drafts.value[chatKey.value]
    delete drafts.value[skillKey.value]
    stack.value = []
    place({ ...pos.value, pane: '' })
    emit('clear', taskId.value, who.value)
  }
  if (confirm.value === 'publish') emit('publish')
  if (confirm.value === 'demo') emit('demo')
  confirm.value = ''
}
function showConfirmation(el: unknown) {
  if (el instanceof HTMLDialogElement && !el.open) el.showModal()
}
const ask = computed(
  () =>
    ({
      clear:
        '仅清空 ' +
        who.value +
        ' 的 #' +
        taskId.value +
        ' 原会话。已授权共享的摘要、成果和受控执行追踪仍可查。',
      publish: props.p.trail.published
        ? '撤回此主题的团队摘要和采用关系。其他成员仍可查独立授权的任务进度与联调结果。'
        : '恢复本频道对该主题摘要的授权，原会话权限保持不变。',
      demo: '将 #50 这一组本地示例推进至 M2 复测，包含审查、返修和换人复审。不会调用真实 Bot 或改动工程。',
      '': '',
    })[confirm.value],
)
</script>
<template>
  <div
    class="bt-space pi-workspace bot-workbench"
    :class="{ 'b20-menu': menu }"
    :data-reading="reading === '舒适' ? 'orca' : 'default'"
    :data-size="reading"
  >
    <Teleport to="#workbench-topbar">
      <div class="bot-topbar-right-wrap bar-leading">
        <Button
          variant="ghost"
          class="bot-topbar-icon-btn"
          :aria-label="backLabel"
          :title="backLabel"
          @click="leave"
          ><ArrowLeft
        /></Button>
        <Button
          variant="ghost"
          class="bot-topbar-icon-btn wide23"
          aria-label="后退"
          title="后退"
          :disabled="cursor <= 0"
          @click="travel(-1)"
          ><ChevronLeft
        /></Button>
        <Button
          variant="ghost"
          class="bot-topbar-icon-btn wide23"
          aria-label="前进"
          title="前进"
          :disabled="cursor >= navigation.length - 1"
          @click="travel(1)"
          ><ChevronRight
        /></Button>
        <Button
          variant="ghost"
          class="bot-topbar-icon-btn"
          :aria-label="phone ? '助手与话题' : collapsed ? '展开助手与频道' : '收起助手与频道'"
          :aria-expanded="phone ? menu : !collapsed"
          :data-active="(phone ? menu : !collapsed) || undefined"
          @click="toggleNav"
          ><component :is="phone || collapsed ? PanelLeft : PanelLeftClose"
        /></Button>
        <Button
          variant="ghost"
          class="bot-topbar-icon-btn overview23"
          aria-label="总览"
          title="总览"
          :data-active="overview || undefined"
          @click="toggleOverview"
          ><LayoutDashboard
        /></Button>
      </div>
      <div v-if="overview" class="bot-topbar-center-wrap">
        <div class="bot-topbar-identity">
          <img :src="avatar('移动端 Bot')" alt="" width="28" height="28" />
          <b class="bot-topbar-identity-title truncate">Bot 总览</b>
          <span class="bot-topbar-identity-sub truncate">总览待办 {{ todos.length }} 项</span>
        </div>
      </div>
      <div v-else class="bot-topbar-center-wrap bot-popup-zone">
        <div class="bot-topic-bar bot-topic-bar-inline bot-topic-bar-topbar" aria-label="话题切换栏">
          <div class="bot-topic-track" v-if="task">
            <div
              v-for="item in topics"
              :key="item.task.id"
              class="bot-topic-tab"
              :data-active="item.task.id === taskId || undefined"
            >
              <button
                data-slot="bot-control"
                type="button"
                class="bot-topic-tab-main"
                :title="item.task.title"
                :aria-pressed="item.task.id === taskId"
                @click="switchTopic(item.task.id, item.who)"
              >
                <span class="bot-topic-tab-avatar"
                  ><Hash v-if="channel" /><img v-else :src="avatar(item.who)" alt="" /></span
                ><span class="bot-topic-tab-title">#{{ item.task.id }} {{ item.task.title }}</span>
              </button>
            </div>
          </div>
          <div class="bot-topic-controls" v-if="task">
            <Button
              class="bot-topic-ctrl-btn wide23"
              variant="ghost"
              disabled
              aria-label="新建话题"
              title="原型仅展示已有话题"
              ><Plus
            /></Button>
            <Button
              class="bot-topic-ctrl-btn"
              variant="ghost"
              aria-label="全部话题"
              title="全部话题"
              :aria-expanded="popup === 'topics'"
              @click="togglePopup('topics')"
              ><ChevronDown
            /></Button>
          </div>
        </div>
        <div v-if="popup === 'topics'" class="pop23 topic-list23">
          <strong>全部话题</strong>
          <Button
            v-for="item in topics"
            :key="item.task.id"
            variant="ghost"
            @click="switchTopic(item.task.id, item.who)"
            ><MessageSquare />#{{ item.task.id }} {{ item.task.title }}<Check v-if="item.task.id === taskId"
          /></Button>
          <Button v-if="raw" variant="ghost" @click="demoAction('clear')"><Eraser />清空会话</Button>
        </div>
      </div>
      <div class="bot-topbar-right-wrap">
        <Button
          variant="ghost"
          class="bot-topbar-icon-btn wide23"
          title="搜索助手或频道"
          aria-label="搜索工作区"
          @click="focusSearch"
          ><Search
        /></Button>
        <template v-if="task && !overview">
          <Button
            variant="ghost"
            class="bot-topbar-icon-btn wide23"
            title="阅读设置"
            aria-label="阅读设置"
            @click="openPane('阅读设置')"
            ><SlidersHorizontal
          /></Button>
          <Button
            variant="ghost"
            class="bot-topbar-icon-btn wide23"
            title="运行设置"
            aria-label="查看工程范围"
            @click="openPane('运行设置')"
            ><FolderOpen
          /></Button>
          <Button
            variant="ghost"
            title="工作记录"
            aria-label="工作记录"
            :data-active="pos.pane === '工作记录'"
            class="bot-topbar-icon-btn"
            @click="openPane('工作记录')"
            ><History
          /></Button>
          <div v-if="hasCanvas" class="bot-topbar-pane-segment" aria-label="右侧面板切换">
            <button
              data-slot="bot-control"
              type="button"
              class="bot-topbar-seg-btn"
              title="画布"
              aria-label="画布"
              :data-active="pos.pane === '画布'"
              @click="openPane('画布')"
            >
              <LayoutPanelTop /><span class="bot-topbar-seg-label">画布</span
              ><span class="bot-topbar-seg-count">1</span>
            </button>
            <button
              data-slot="bot-control"
              type="button"
              class="bot-topbar-seg-btn"
              :title="channel ? '频道设置' : '助手设置'"
              :aria-label="channel ? '频道设置' : '助手设置'"
              :data-active="pos.pane === '频道设置' || pos.pane === '助手设置'"
              @click="openPane(channel ? '频道设置' : '助手设置')"
            >
              <Settings2 /><span class="bot-topbar-seg-label">设置</span>
            </button>
          </div>
          <Button
            v-else-if="raw"
            variant="ghost"
            class="bot-topbar-icon-btn"
            :aria-label="channel ? '频道设置' : '助手设置'"
            :title="channel ? '频道设置' : '助手设置'"
            :data-active="settings || undefined"
            @click="openPane(channel ? '频道设置' : '助手设置')"
            ><Settings2
          /></Button>
          <Button
            v-else
            variant="ghost"
            class="bot-topbar-icon-btn"
            aria-label="查看委派范围"
            @click="openPane('委派')"
            ><ListTree
          /></Button>
        </template>
        <div class="bot-popup-zone">
          <Button
            variant="ghost"
            class="bot-topbar-icon-btn"
            title="演示身份与操作"
            aria-label="演示身份与操作"
            :aria-expanded="popup === 'demo'"
            @click="togglePopup('demo')"
            ><CircleUserRound
          /></Button>
          <div class="pop23" v-if="popup === 'demo'">
            <strong>演示身份</strong>
            <Button v-for="(name, id) in identities" :key="id" variant="ghost" @click="changeIdentity(id)"
              >{{ name }} <Check v-if="p.member === id"
            /></Button>
            <Button variant="ghost" @click="demoAction('help')"><Info />演示说明</Button>
            <Button variant="ghost" @click="demoAction('reset')"><RotateCcw />重置</Button>
          </div>
        </div>
      </div>
    </Teleport>
    <component
      :is="phone ? 'dialog' : 'nav'"
      ref="catalog"
      @cancel.prevent="menu = false"
      @click.self="closeBackdrop"
      v-if="phone ? menu : !collapsed"
      class="bot-navigation bot-catalog"
      :style="!phone ? { width: navWidth + 'px' } : undefined"
      :data-compact="compact"
      aria-label="助手与频道导航"
    >
      <div class="bot-nav-head">
        <div class="bot-nav-search relative">
          <Search /><Input
            v-model="query"
            type="search"
            placeholder="搜索助手或频道"
            aria-label="搜索助手或频道"
          />
        </div>
        <Button
          v-if="phone"
          variant="ghost"
          class="bot-header-action"
          aria-label="收起助手"
          @click="menu = false"
          ><X
        /></Button>
        <Button
          v-else
          class="bot-header-action"
          variant="ghost"
          disabled
          aria-label="新建"
          title="原型仅展示已有助手与频道"
          ><Plus
        /></Button>
      </div>
      <div class="catalog-filters">
        <Button variant="ghost" :aria-pressed="!unread" @click="unread = false">全部</Button>
        <Button variant="ghost" :aria-pressed="unread" @click="unread = true">未读</Button>
        <span class="grow" />
        <button
          data-slot="bot-control"
          class="bot-select-start"
          type="button"
          aria-label="多选助手"
          disabled
          title="原型不删除真实助手"
        >
          <ListChecks />多选
        </button>
        <Button
          variant="ghost"
          class="catalog-density"
          :title="compact ? '显示消息预览' : '切换紧凑列表'"
          :aria-label="compact ? '显示消息预览' : '切换紧凑列表'"
          :aria-pressed="compact"
          @click="compact = !compact"
          ><component :is="compact ? Rows2 : List"
        /></Button>
      </div>
      <div class="bot-entries">
        <section class="bot-folder" v-if="people.length || channelHit">
          <header class="bot-folder-heading">
            <Button
              variant="ghost"
              class="bot-folder-toggle"
              :aria-expanded="!folded || !!query"
              @click="folded = !folded"
              >SCRM <ChevronRight v-if="folded && !query" /><ChevronDown v-else class="bot-folder-chevron"
            /></Button>
          </header>
          <div v-if="!folded || query" class="bot-folder-children bt-people23">
            <div class="bot-entry" v-if="channelHit" :data-active="!overview && channel">
              <Button class="bot-entry-main" aria-label="SCRM 研发群" variant="ghost" @click="openChannel">
                <span class="catalog-portrait channel-faces23"
                  ><img v-for="member in roster.slice(0, 4)" :key="member" :src="avatar(member)" alt=""
                /></span>
                <span class="catalog-copy"
                  ><span class="catalog-line"
                    ><strong class="truncate">SCRM 研发群</strong
                    ><span class="catalog-members"><Users /> {{ roster.length }}</span
                    ><time>{{ channelHit.task.when }}</time></span
                  ><small v-if="!compact" class="block truncate">{{ preview(channelHit) }}</small></span
                >
              </Button>
            </div>
            <div
              class="bot-entry"
              v-for="person in people"
              :key="person"
              :data-active="!overview && !channel && person === who"
            >
              <Button
                variant="ghost"
                class="bot-entry-main"
                :aria-label="person"
                :aria-pressed="!overview && !channel && person === who"
                @click="chooseEntry(entryFor(person))"
              >
                <span class="catalog-portrait"><img :src="avatar(person)" alt="" /></span>
                <span class="catalog-copy"
                  ><span class="catalog-line"
                    ><strong class="truncate">{{ person }}</strong
                    ><time>{{ entryFor(person).task.when }}</time></span
                  >
                  <small v-if="!compact" class="block truncate">{{ preview(entryFor(person)) }}</small></span
                >
              </Button>
            </div>
          </div>
        </section>
        <div v-else class="catalog-empty">
          <p>{{ unread ? '没有未读消息' : '没有匹配的结果' }}</p>
          <Button variant="ghost" @click="clearFilter">清除筛选</Button>
        </div>
      </div>
    </component>
    <BotSplitter v-if="!phone && !collapsed" side="nav" v-model="sideWidths.nav" />
    <div v-if="overview" class="b20-main bot-pane bot-pane-main" :inert="phone && menu">
      <div ref="overviewPanel" class="bot-overview-scroll">
        <div class="bot-overview-page">
          <header class="bot-overview-heading">
            <div>
              <h2>运行看板</h2>
            </div>
            <Button v-if="fromChat" data-return-chat size="sm" variant="ghost" @click="returnToConversation">返回原会话</Button>
            <Button data-board-link style="margin-inline-start:auto" variant="ghost" size="sm" @click="mayLeave() && emit('board',filters.owner==='未配置'?'':filters.owner)">{{filters.owner && filters.owner!=='未配置'?'看此助手的任务':'查看任务看板'}}<ArrowUpRight/></Button>
            <DropdownMenuRoot v-model:open="moreOpen" :modal="false">
              <DropdownMenuTrigger ref="moreButton" data-slot="dropdown-menu-trigger" class="clause-actions is-icon"
                aria-label="运行看板更多操作" title="更多"><Ellipsis /></DropdownMenuTrigger>
              <DropdownMenuPortal>
                <DropdownMenuContent class="clause-action-menu" data-slot="dropdown-menu-content"
                  align="end" :collision-padding="8" :side-offset="5" hide-when-detached @close-auto-focus="closeAutoFocus">
                  <DropdownMenuItem data-slot="dropdown-menu-item" @select="chooseMore('history')"><History />协作记录</DropdownMenuItem>
                  <DropdownMenuItem v-if="engineer" data-slot="dropdown-menu-item" @select="chooseMore('notes')"><FilePenLine />会话补充</DropdownMenuItem>
                  <DropdownMenuItem v-if="engineer" data-slot="dropdown-menu-item" @select="chooseMore('trees')"><FolderGit2 />工作树管理</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenuPortal>
            </DropdownMenuRoot>
          </header>
          <RunSummary class="p4-people" :bots="agents" :selected="filters.owner || 'all'"
            @select="value=>filters.owner=value==='all'?'':value">
            <template #avatar="{bot}"><img :src="avatar(bot.id)" alt="" width="30" height="30" /></template>
          </RunSummary>
          <div class="bot-overview-filters">
            <div class="bot-overview-filter-title"><SlidersHorizontal />筛选</div>
            <div class="bot-overview-filter-grid">
              <select
                v-for="opt in overviewOptions"
                :key="opt.key"
                v-model="filters[opt.key]"
                data-slot="select-trigger"
                :aria-label="opt.label"
              >
                <option value="">{{ opt.title }}</option>
                <option v-for="value in opt.values" :key="value" :value="value">{{ value }}</option>
              </select>
            </div>
            <div v-if="filtered" class="bot-overview-filter-result">
              <span aria-live="polite"
                >匹配 {{ sections.reduce((count, s) => count + s.items.length, 0) }} 项（待办
                {{ sections[0].items.length }}）</span
              >
              <Button v-if="filters.kind==='多 Bot 协作'" variant="ghost" @click="chooseMore('history')"><History />全部协作记录</Button>
              <Button variant="ghost" @click="filters = { owner: '', project: '', kind: '' }"
                >清除筛选</Button
              >
            </div>
          </div>
          <Sheet v-if="archive==='notes'" :open="true" @update:open="!$event && closeArchive()">
            <SheetContent class="collab-archive">
              <SheetHeader>
                <SheetTitle><FilePenLine />会话补充</SheetTitle>
                <SheetDescription>在原话题追加说明。这里可以查阅和处理已保留的补充。</SheetDescription>
              </SheetHeader>
              <div class="px-4 text-sm">
                <Button size="sm" variant="ghost" :aria-pressed="pastNotes" @click="pastNotes=!pastNotes">{{pastNotes?'返回待处理':'查看已采用和已撤回'}}</Button>
                <p class="mt-3 text-muted-foreground" role="status">{{pastNotes?'暂无已采用或已撤回的补充。':'暂无补充记录。'}}</p>
              </div>
            </SheetContent>
          </Sheet>
          <CollaborationArchive v-else-if="archive" :trees="archive==='trees'" :history="collaborations" :shared="!engineer"
            :focus="scopeTask" @clear="scopeTask=0" @close="closeArchive" @select="recordKey=$event.ref" />
          <BotRunPreview :caller="currentRun ? caller(currentRun.task) : ''" :current="currentRun" :nearby="nearbyRuns" :attempts="attempts" :pilot="p" :result="currentRun ? engineer && !p.trail.cleared.includes(chatId(currentRun.task.id,currentRun.who)) ? currentRun.result : sharedProgress(currentRun) : ''"
            @select="recordKey=$event" @close="recordKey=''" @work="openRunWork"
            @chat="showRecord($event,true)" @record="showRecord($event)" />
          <div class="bot-overview-board" v-flow-change="transitionKey" data-flow-contained>
            <section v-for="group in sections" :key="group.id" class="bot-overview-section">
              <h3 class="bot-overview-section-heading">
                <span class="bot-overview-section-icon" :data-section="group.id"
                  ><component :is="group.icon" /></span
                >{{ group.label }}<span class="bot-overview-section-count">{{ group.items.length }}</span>
              </h3>
              <ul class="bot-overview-list">
                <li v-for="item in group.items" :key="item.task.id + item.title" class="bot-overview-row" :data-flow-id="item.task.id" :data-flow-stage="group.id">
                  <button
                    data-slot="bot-control"
                    type="button"
                    class="bot-overview-row-content"
                    @click="
                      caller(item.task) && recordOf(item.task)
                        ? recordKey=recordOf(item.task)!.ref
                        : group.id === 'attention'
                        ? emit('task', item.task.id)
                        : switchTopic(item.task.id, item.task.owner)
                    "
                  >
                    <header class="bot-overview-card-header">
                      <CollaborationPair v-if="caller(item.task)" :caller="caller(item.task)" :callee="item.task.owner"
                        :moving="group.id==='running' && phase(item.task)===1">
                        <template #caller><img :src="avatar(caller(item.task))" alt="" width="23" height="23" /></template>
                        <template #callee><img :src="avatar(item.task.owner)" alt="" width="23" height="23" /></template>
                      </CollaborationPair>
                      <img v-else-if="item.task.owner!=='未配置'" :src="avatar(item.task.owner)" alt="" width="28" height="28" />
                      <div v-if="!caller(item.task)"><strong>{{item.task.owner}}</strong><span class="muted">{{overviewKind(item.task)}}</span></div>
                      <span class="bot-overview-status" :data-tone="/失败|超时|中断/.test(status(item.task))?'failure':group.id==='attention'?'attention':group.id==='running'?'running':'neutral'">{{item.state}}</span>
                    </header>
                    <div class="bot-overview-row-copy">
                      <h4>{{ item.title }}</h4>
                      <p v-if="item.description && item.description!==item.title">{{ item.description }}</p>
                    </div>
                    <div class="bot-overview-row-meta"><span>#{{item.task.id}}</span><span>{{item.task.bot?.project}}</span><time>{{item.task.when}}</time></div>
                    <span v-if="caller(item.task) && recordOf(item.task)" class="bot-overview-row-action" data-open-run>协作详情 <ArrowUpRight /></span>
                  </button>
                  <div class="p4-summary">
                    <small>{{lead(item.task)}}负责</small>
                    <Button v-if="!caller(item.task) && recordOf(item.task)" variant="ghost" data-open-run @click="recordKey=recordOf(item.task)?.ref || ''">本轮详情</Button>
                    <Button v-if="group.id!=='attention' || caller(item.task)" variant="ghost" @click="emit('task',item.task.id)">原任务</Button>
                  </div>
                </li>
              </ul>
              <p class="bt-note" v-if="!group.items.length">暂无事项</p>
            </section>
          </div>
        </div>
      </div>
    </div>
    <div v-show="!overview" class="b20-main bot-pane bot-pane-main bot-stage" :inert="phone && menu">
      <header v-if="channel && task" class="matter-channel-bar">
        <Button
          variant="ghost"
          class="bot-header-action"
          aria-label="查看频道信息"
          @click="openPane('频道设置')"
          ><Hash />SCRM 研发群</Button
        >
        <div class="channel-identity">
          <span class="channel-project truncate">{{ task.bot?.project }}</span>
          <button
            type="button"
            data-slot="bot-control"
            class="channel-roster"
            aria-label="频道成员与设置"
            @click="openPane('频道设置')"
          >
            <img v-for="member in roster.slice(0, 3)" :key="member" :src="avatar(member)" alt="" /><small
              v-if="roster.length > 3"
              >+{{ roster.length - 3 }}</small
            >
          </button>
        </div>
        <span class="grow" /><Button variant="ghost" aria-label="查看频道委派" @click="pane('委派')"
          ><Ellipsis
        /></Button>
      </header>
      <header
        v-else-if="task?.bot?.kind === '单聊' && raw"
        class="matter-channel-bar direct23"
        aria-label="单聊操作栏"
      >
        <Button
          variant="ghost"
          class="bot-header-action"
          :aria-label="who + '的信息'"
          @click="openPane('助手设置')"
          ><img :src="avatar(who)" alt="" /><b>{{ who }}</b></Button
        >
        <small class="truncate">{{ task.bot.project }}</small><span class="grow" />
        <small class="direct-state">{{ row?.state }}</small>
        <Button
          variant="ghost"
          class="bot-header-action"
          aria-label="单聊运行设置"
          @click="openPane('运行设置')"
          ><SlidersHorizontal />运行设置</Button
        >
        <Button
          variant="ghost"
          class="bot-header-action"
          aria-label="单聊工作记录"
          @click="openPane('工作记录')"
          ><History
        /></Button>
      </header>
      <div ref="chat" tabindex="-1" class="bt-content">
        <div v-if="!row || !task" class="bt-muted">
          <LockKeyhole />该话题或轮次不可用，请从可见助手中选择。<Button
            v-if="previous"
            variant="ghost"
            @click="back()"
            >返回原话题</Button
          >
        </div>
        <div v-else class="b20-chat bot-messages">
          <div v-if="!raw" class="bt-muted">
            <LockKeyhole /><b>{{
              !engineer ? '仅显示获准共享的进展' : cleared ? '原会话已清空' : '暂无本轮回执'
            }}</b>
            <p>
              {{
                !engineer
                  ? '原会话和工具记录需要独立授权。'
                  : cleared
                    ? '保留授权成果和执行追踪。'
                    : '此助手还没有可定位的原会话。'
              }}
            </p>
          </div>
          <template v-else>
            <div class="bot-user">
              <p>{{ question }}</p>
            </div>
            <div
              v-for="r in row.runs"
              :key="r.ref"
              class="b20-msg bot-round bot-round-assistant"
              :data-round="r.ref"
              :class="{ target: pos.pane === '工作记录' && r === selected }"
            >
              <header class="bot-round-heading bot-assistant-heading">
                <div class="bot-round-meta">
                  <img :src="avatar(r.who)" alt="" /><strong>{{ r.who }}</strong
                  ><small>{{ r.ref }}</small>
                </div>
                <Button
                  class="bot-live-trace"
                  variant="ghost"
                  :aria-label="r.title"
                  :title="r.title"
                  @click="pane('工作记录', r)"
                  ><History />执行记录<ChevronRight
                /></Button>
              </header>
              <p>{{ r.result }}</p>
            </div>
          </template>
          <div class="b20-summary">
            <div class="b20-trail">
              <Button v-if="returnLabel && !pos.pane" variant="ghost" @click="back()"
                ><ArrowLeft />{{ returnLabel }}</Button
              ><Button v-for="t in chain" :key="t.id" variant="ghost" @click="emit('task', t.id)"
                >#{{ t.id }} {{ t.title }}<ArrowUpRight
              /></Button>
            </div>

            <div class="bt-line bt-split">
              <b>#{{ task.id }} · {{ row.current ? '执行摘要' : '历史分工' }}</b
              ><small>{{ row.state }}</small>
            </div>
            <p v-if="raw && task.ids.length">{{ [task.primary, ...task.ids].filter(Boolean).join(' · ') }}</p>
            <p v-else-if="!raw">
              {{ row.runs.length ? sharedProgress(row.runs[row.runs.length - 1]) : '暂无此助手的执行结果' }}
            </p>
            <template v-if="delivery(taskId) && related && related.runs.length">
              <div class="b20-related">
                <img :src="avatar(related.runs[0].who)" alt="" /><span
                  >#53 {{ related.runs[0].who }} · 联调结果</span
                >
              </div>
              <div class="b20-related run22" v-for="r in related.runs" :key="r.ref">
                <strong :class="r.version === 'M1' ? 'red' : 'green'"
                  ><component :is="r.version === 'M1' ? CircleAlert : CircleCheck" />{{ r.version }} × B7 ·
                  {{ r.version === 'M1' ? '首测失败' : '复测通过' }}</strong
                ><small>次日 {{ r.version === 'M1' ? 0 : 1 }} 条</small>
                <Button variant="ghost" @click="proof(r.version!)"
                  >{{ r.version === 'M1' ? 'E53-1' : 'E53-2' }}<ArrowUpRight
                /></Button></div
            ></template>
            <div class="b20-actions">
              <Button variant="ghost" @click="pane('委派')"
                ><ListTree />{{ task.bot?.kind === '单聊' ? '关联范围' : '委派' }}</Button
              >
              <Button variant="ghost" @click="pane('工作记录')"><History />查看执行</Button>
              <Button
                v-if="hasTopic"
                variant="ghost"
                @click="pane('调研与成果', undefined, stage >= 4 ? 'M2' : 'M1')"
                ><BookOpenCheck />调研与成果</Button
              >
              <Button variant="ghost" @click="emit('task', taskId)">任务详情<ArrowUpRight /></Button>
            </div>
          </div>
          <div v-for="(msg, i) in messages[chatKey]" :key="i" class="b20-ask">
            <small>林舟 · 仅本地模拟</small>
            <p>{{ msg }}</p>
          </div>
        </div>
      </div>
      <section v-if="task" class="bot-composer bot-live-composer">
        <div v-if="canCompose" class="bot-input" data-slot="input-group">
          <textarea
            id="bot-draft"
            data-slot="input-group-control"
            aria-label="会话草稿"
            v-model="drafts[chatKey]"
            rows="1"
            @keydown="keySend"
            :placeholder="channel ? '发送消息，$ 选择技能…' : '发送任务，@ 查看历史，$ 选择技能…'"
          ></textarea>
          <div class="bot-composer-tools">
            <div class="bot-composer-options">
              <Button
                variant="ghost"
                class="bot-tool-btn bot-image-add-btn"
                aria-label="添加图片"
                disabled
                title="离线样例不上传图片"
                ><Plus
              /></Button>
              <Button
                variant="ghost"
                class="bot-tool-btn"
                title="交付要求"
                aria-label="交付要求"
                @click="openPane('交付要求')"
                ><ListChecks
              /></Button>
              <Button
                variant="ghost"
                class="bot-tool-btn"
                title="输入快捷键与更多操作"
                aria-label="输入快捷键与更多操作"
                @click="openPane('输入快捷键')"
                ><Keyboard
              /></Button>
              <button
                data-slot="bot-control"
                type="button"
                class="bot-scope-pill"
                aria-label="运行设置"
                :title="task.bot?.project"
                @click="openPane('运行设置')"
              >
                <ShieldCheck /><span>{{ task.bot?.project }} · 仅模拟</span><ChevronDown />
              </button>
            </div>
            <div class="bot-composer-actions">
              <Button
                class="bot-send-btn"
                title="模拟发送"
                aria-label="模拟发送"
                :disabled="!drafts[chatKey]?.trim()"
                @click="send"
                ><ArrowUp
              /></Button>
            </div>
          </div>
        </div>
        <div class="bot-composer-runtime">
          <span class="bot-runtime-status"
            ><i class="bot-runtime-dot" />{{ canCompose ? '本地模拟 · 未连接模型' : '只读 · 模拟数据' }}</span
          >
          <Button
            v-if="engineer && p.step === 'vacant' && p.online && p.enabled"
            class="demo23"
            variant="ghost"
            @click="confirm = 'demo'"
            ><FlaskConical />载入复测样例</Button
          >
          <Button v-if="canCompose" class="bot-send-key" variant="ghost" @click="openPane('输入快捷键')"
            >Enter 发送</Button
          >
        </div>
      </section>
    </div>
    <BotSplitter
      v-if="!narrow && !overview && pos.pane && row && task"
      :key="rightSide"
      :side="rightSide"
      v-model="sideWidths[rightSide]"
    />
    <dialog
      v-if="!overview && pos.pane && row && task"
      class="b20-panel"
      :data-canvas="pos.pane === '画布'"
      :style="
        !narrow
          ? {
              width: panelWidth + 'px',
              maxWidth: Math.max(380, width - (collapsed ? 0 : navWidth + 1) - 421) + 'px',
            }
          : undefined
      "
      ref="dialog"
      :aria-label="pos.pane"
      @cancel.prevent="back()"
    >
      <div class="b20-panelhead">
        <Button
          v-if="previous?.pane && !returnLabel && !isControlPage(pos.pane)"
          variant="ghost"
          :aria-label="returnLabel || '上一步'"
          @click="back()"
          ><ArrowLeft
        /></Button>
        <template v-if="settings">
          <Hash v-if="channel" /><img v-else :src="avatar(who)" alt="" />
          <div class="settings-title23">
            <small>{{ pos.pane }}</small
            ><b class="truncate">{{ channel ? 'SCRM 研发群' : who }}</b>
          </div>
        </template>
        <b v-else>{{ pos.pane }}</b><span class="grow" />
        <Button v-if="returnLabel" variant="ghost" @click="back()">{{ returnLabel }}</Button>
        <Button v-else-if="original >= 0" variant="ghost" @click="back(original)"
          >返回{{ stack[original].point.pane }}</Button
        >
        <Button variant="ghost" aria-label="关闭详情" @click="close"><X /></Button>
      </div>
      <div class="b20-body" ref="detail" tabindex="-1">
        <div class="b20-owner" v-if="!settings && !isControlPage(pos.pane) && !['委派', '阅读设置', '输入快捷键'].includes(pos.pane)">
          <template v-if="pos.pane === '联调证据'"
            ><img :src="avatar('测试 Bot')" alt="" />#53 · 测试 Bot
            <small>来自 #{{ taskId }} 的引用</small></template
          >
          <template v-else-if="pos.pane === '调研与成果' && delivery(taskId)"
            ><BookOpenCheck />#50 · 交付调研 <small>从 #{{ taskId }} 查看</small></template
          >
          <template v-else
            ><img :src="avatar(who)" alt="" />#{{ taskId }} · {{ who }}
            <small>{{ row.state }}</small></template
          >
        </div>
        <Button
          v-if="narrow && (pos.pane === '画布' || pos.pane === '技能')"
          variant="ghost"
          @click="pane('工作记录')"
          ><History />打开工作记录</Button
        >
        <AssistantSettingsPreview v-if="isControlPage(pos.pane)" :key="draftFor(pos.pane)" v-model:pending="previewDrafts[draftFor(pos.pane)]"
          :page="pos.pane" :who="who" :project="task.bot?.project || '当前工程'" :versions="versions"
          :assistants="overviewOptions[0].values" :editable="engineer" @save="savePreview" />
        <section v-else-if="settings && !channel" class="bot-assistant-options">
          <Button variant="ghost" class="bot-setting-entry" data-setting="basic" @click="pane('基础与模型')">
            <span class="bot-setting-icon"><SlidersHorizontal /></span>基础与模型<span class="muted ms-auto">本地模拟</span><ChevronRight />
          </Button>
          <Button v-if="overviewOptions[0].values.includes(who)" variant="ghost" class="bot-setting-entry" data-setting="activity" @click="showAssistantBoard">
            <span class="bot-setting-icon"><LayoutDashboard /></span>运行看板<span class="muted ms-auto">{{ who }}</span><ArrowUpRight />
          </Button>
          <details class="bot-setting-group">
            <summary class="bot-setting-entry flex items-center list-none cursor-pointer">
              <span class="bot-setting-icon"><FileText /></span>职责与技能<span class="muted ms-auto">{{ raw ? '任务与技能' : '任务范围' }}</span><ChevronRight />
            </summary>
            <Button variant="ghost" class="bot-setting-entry" data-setting="duty" @click="pane('交付要求')">
              <FileText />交付要求<ChevronRight class="ms-auto" />
            </Button>
            <Button v-if="raw" variant="ghost" class="bot-setting-entry" data-setting="skills" @click="pane('技能')">
              <WandSparkles />技能<ChevronRight class="ms-auto" />
            </Button>
          </details>
          <details class="bot-setting-group">
            <summary class="bot-setting-entry flex items-center list-none cursor-pointer">
              <span class="bot-setting-icon"><FolderOpen /></span>工作范围<span class="muted ms-auto">{{ task.bot?.project }}</span><ChevronRight />
            </summary>
            <Button variant="ghost" class="bot-setting-entry" data-setting="runtime" @click="pane('运行设置')">
              <ShieldCheck />运行设置<ChevronRight class="ms-auto" />
            </Button>
          </details>
          <Button variant="ghost" class="bot-setting-entry" data-setting="memory" @click="pane('记忆与偏好')">
            <span class="bot-setting-icon"><BookMarked /></span>记忆与偏好<span class="muted ms-auto">{{ profile.memory ? '已启用' : '已暂停' }}</span><ChevronRight />
          </Button>
          <AssistantControlLinks :delegation="policy(profile)" :desktop="profile.desktop" :revision="'修订 ' + profile.revision"
            :delegation-draft="!!previewDrafts[draftFor(controls.delegation)]" :desktop-draft="!!previewDrafts[draftFor(controls.guiControl)]"
            @open="pane(controls[$event])" />
          <details class="bot-setting-group">
            <summary class="bot-setting-entry flex items-center list-none cursor-pointer">
              <span class="bot-setting-icon"><MessageSquare /></span>会话操作<ChevronRight class="ms-auto" />
            </summary>
            <Button variant="ghost" class="bot-setting-entry" data-setting="records" @click="pane('工作记录')">
              <History />打开工作记录<ChevronRight class="ms-auto" />
            </Button>
            <Button variant="ghost" class="bot-setting-entry" data-setting="handoff" @click="pane('委派')">
              <ListTree />本轮委派<ChevronRight class="ms-auto" />
            </Button>
            <Button v-if="raw" variant="ghost" class="bot-setting-entry" @click="confirm='clear'"><Eraser />清空会话</Button>
          </details>
        </section>
        <section class="options23 settings-list23" v-else-if="settings">
          <Button variant="ghost" @click="pane('运行设置')"
            ><ShieldCheck />运行设置<small class="truncate">{{ task.bot?.project }}</small
            ><ChevronRight
          /></Button>
          <Button v-if="raw" variant="ghost" @click="pane('技能')"
            ><WandSparkles />技能<ChevronRight
          /></Button>
          <Button variant="ghost" aria-label="打开工作记录" @click="pane('工作记录')"
            ><History />打开工作记录<small>#{{ taskId }}</small
            ><ChevronRight
          /></Button>
          <Button variant="ghost" @click="pane('委派')"><ListTree />委派<ChevronRight /></Button>
          <Button v-if="raw" variant="ghost" @click="confirm = 'clear'"
            ><Eraser />清空会话<ChevronRight
          /></Button>
          <template v-if="channel"
            ><h3>频道成员</h3>
            <div v-for="person in roster" :key="person" class="bt-line">
              <img :src="avatar(person)" alt="" />{{ person }}
            </div></template
          >
        </section>
        <section v-else-if="pos.pane === '运行设置' || pos.pane === '交付要求'" class="options23">
          <h2>{{ pos.pane === '运行设置' ? task.bot?.project : task.title }}</h2>
          <p v-if="pos.pane === '运行设置'" class="bt-note">
            {{ area }} · 本地模拟。不会写入工程或修改实际授权。
          </p>
          <p v-else>{{ task.next }}</p>
          <p v-if="task.primary">{{ task.primary }}</p>
          <Button v-for="id in task.ids" :key="id" variant="ghost" @click="emit('ac', id)"
            ><FileText />{{ id }}<ChevronRight
          /></Button>
          <Button v-if="raw" variant="ghost" @click="pane('技能')"
            ><WandSparkles />技能<ChevronRight
          /></Button>
        </section>
        <section v-else-if="pos.pane === '输入快捷键'" class="options23">
          <div class="bt-line bt-split">发送 <kbd>Enter</kbd></div>
          <div class="bt-line bt-split">换行 <kbd>Shift + Enter</kbd></div>
          <Button variant="ghost" aria-label="技能" @click="pane('技能')"
            ><WandSparkles />技能<kbd>$</kbd></Button
          >
          <Button v-if="!channel" variant="ghost" @click="pane('工作记录')"
            ><History />引用历史<kbd>@</kbd></Button
          >
        </section>
        <section v-else-if="pos.pane === '阅读设置'" class="options23">
          <Button
            v-for="n in ['紧凑', '标准', '舒适'] as const"
            :key="n"
            variant="ghost"
            :aria-pressed="reading === n"
            @click="reading = n"
            >{{ n }}<Check v-if="reading === n"
          /></Button>
        </section>
        <template v-else-if="pos.pane === '画布'">
          <h2>{{ task.title }}</h2>
          <p class="bt-note">交付画布 · 本地预览</p>
          <div class="bt-line bt-versions">
            <Button
              v-for="v in ['概览', '验收范围']"
              :key="v"
              variant="ghost"
              :aria-pressed="canvas === v"
              @click="switchCanvas(v)"
              >{{ v }}</Button
            >
          </div>
          <div class="bt-fact" v-if="canvas === '概览'">
            <b>{{ row.state }}</b>
            <p>{{ question }}</p>
          </div>
          <template v-else
            ><p>{{ task.primary || task.bot?.scope }}</p>
            <Button v-for="id in task.ids" :key="id" variant="outline" @click="emit('ac', id)">{{
              id
            }}</Button></template
          >
        </template>
        <template v-else-if="pos.pane === '技能'"
          ><h2>{{ selected?.skill || '工程核对' }}</h2>
          <p class="bt-note">技能参数 · 仅保存在本页，不执行</p>
          <Textarea v-model="skill" rows="4" aria-label="技能参数" placeholder="补充本轮核对范围" /><Button
            :disabled="storedSkill === skill"
            @click="saveSkill"
            >{{ storedSkill === skill && skill ? '已保存' : '保存参数' }}</Button
          >
        </template>
        <template v-else-if="pos.pane === '联调证据'">
          <Proof v-if="sourceRun" :p="p" :version="pos.version" locate @run="jump" />
          <p v-else>对应证据不可用</p>
        </template>
        <template v-else-if="pos.pane === '工作记录'">
          <div class="bt-line bt-split">
            <h2>执行记录</h2>
            <span class="bt-soft">{{ row.runs.length }} 个轮次 · 当前助手</span>
          </div>
          <p class="bt-note">
            {{ row.current ? '当前分工' : '已交接给 ' + task.owner }} · {{ task.bot?.project }}
          </p>
          <div v-if="!engineer" class="bt-muted">
            <LockKeyhole /><b>仅显示获准共享的进展</b>
            <p>执行原文与工具记录需要独立授权。</p>
          </div>
          <div v-else-if="cleared" class="bt-muted">原会话已清空 · 以下为保留的执行追踪</div>
          <p v-if="!row.runs.length" class="bt-note">尚未派发或启动，暂无执行记录。</p>
          <div class="bt-runs" v-for="r in row.runs" :key="r.ref" :class="{ active: selected === r }">
            <Button
              v-if="engineer"
              variant="ghost"
              :aria-expanded="selected === r"
              @click="selected === r ? (pos.round = '') : pane('工作记录', r)"
              ><History />{{ r.title }}<small>{{ r.ref }}</small
              ><span class="grow" /><component :is="selected === r ? ChevronDown : ChevronRight"
            /></Button>
            <b v-else>{{ r.title }}</b>
            <p>{{ engineer ? r.result : sharedProgress(r) }}</p>
            <template v-if="engineer && selected === r"
              ><small>{{ r.skill || '工程核对' }} · {{ r.who }} · 模拟追踪</small>
              <RunPlayback :p="p" :items="[r.task]" :run="r" />
              <ol class="bt-log">
                <li v-for="(line, i) in r.detail" :key="i">{{ line }}</li>
              </ol>
            </template>
          </div>
          <Button
            v-if="topicFor(taskId) && (!delivery(taskId) || canRead(p))"
            variant="outline"
            class="bt-topic"
            @click="pane('调研与成果')"
            ><BookOpenCheck />{{ topicFor(taskId) }}<ChevronRight
          /></Button>
        </template>
        <template v-else-if="pos.pane === '调研与成果'">
          <div v-if="!canRead(p) && delivery(taskId)" class="bt-muted">
            <LockKeyhole /><b>没有可查看的调研摘要</b>
            <p>仍可从工作记录核对授权范围内的进展。</p>
          </div>
          <ResearchTopic
            v-else-if="delivery(taskId)"
            :key="taskId"
            :p="p"
            v-model="pos.version"
            v-model:history="pos.history"
            ref="research"
            @run="jump"
            @correct="emit('correct', $event)"
            @proof="proof"
            @ac="emit('ac', $event)"
          />
          <template v-else-if="taskId === 27"
            ><h2>{{ topicFor(27) }}</h2>
            <div class="bt-fact">
              <b>待补依据 · 仅有原型观察</b>
              <p>取消刷新后仍能核对原登记。失去读权后的恢复路径没有实测结论。</p>
              <Button variant="ghost" @click="emit('ac', 'AC-MUI-63')"
                >AC-MUI-63 · 查看依据 <ArrowUpRight
              /></Button>
            </div>
            <p class="bt-note">依据 · 交互说明第 418 行。采用情况待核实。</p></template
          >
          <div v-else class="bt-muted">
            <CircleDashed /><b>暂无可核实的独立调研结论</b>
            <p>保留本项工作和已有记录，不从执行状态推断结论。</p>
          </div>
        </template>
        <section v-else class="bt-info">
          <h3><ListTree />{{ delivery(taskId) ? '交付路径' : '任务关系' }}</h3>
          <div class="bt-route">
            <Button
              v-for="link in delivery(taskId) ? work : [...chain, ...work]"
              :key="link.id"
              variant="ghost"
              :aria-pressed="taskId === link.id"
              @click="
                !link.bot || link.owner === '未配置' || link.owner === '林舟'
                  ? emit('task', link.id)
                  : select(link.id, '会话', undefined, '', true)
              "
            >
              <CornerDownRight v-if="link.parent" /><CircleDashed
                v-if="link.owner === '未配置'"
                aria-label="待配置" /><img v-else :src="avatar(link.owner)" alt="" /><span
                ><b>#{{ link.id }} · {{ link.owner }}</b
                ><small>{{ status(link) }}</small></span
              ><ChevronRight
            /></Button>
          </div>
          <Button class="bt-open" variant="outline" @click="emit('task', taskId)"
            >打开任务 #{{ taskId }} <ArrowUpRight
          /></Button>
          <h3><FileText />关联范围</h3>
          <p class="bt-note">
            {{
              task.bot?.scope === '旧版'
                ? '旧版 · ' + (task.bot.archivedIds ? prior.revision : '仅供参考')
                : task.primary
                  ? '移动端 MVP · ' + digest
                  : '工程维护 · 无规格'
            }}
          </p>
          <p v-if="task.primary">{{ task.primary }}</p>
          <div class="bt-line">
            <Button v-for="id in task.ids" :key="id" variant="outline" @click="emit('ac', id)">{{
              id
            }}</Button>
          </div>
          <small>{{ task.bot?.archivedIds?.join('、') || task.bot?.reference }}</small>
          <template v-if="delivery(taskId)">
            <h3><Users />团队协作</h3>
            <p v-if="canRead(p)" class="bt-note">
              {{ p.trail.published && p.shared ? '频道共享摘要' : '仅本机可见' }} ·
              {{ engineer ? '原件按权限查看' : '仅共享内容' }}
            </p>
            <Button v-if="engineer && p.shared" variant="ghost" @click="confirm = 'publish'">{{
              p.trail.published ? '撤回调研共享' : '恢复调研共享'
            }}</Button>
          </template>
        </section>
      </div>
    </dialog>
    <Teleport to="body">
      <dialog v-if="confirm" class="b20-confirm" :ref="showConfirmation" @cancel.prevent="confirm = ''">
        <b>{{
          confirm === 'clear' ? '清空会话' : confirm === 'publish' ? '调整共享范围' : '载入复测样例'
        }}</b>
        <p>{{ ask }}</p>
        <div class="bt-line">
          <span class="grow" /><Button variant="outline" @click="confirm = ''">取消</Button
          ><Button @click="perform">{{
            confirm === 'demo'
              ? '确认载入'
              : confirm === 'clear'
                ? '确认清空'
                : p.trail.published
                  ? '确认撤回'
                  : '确认共享'
          }}</Button>
        </div>
      </dialog>
    </Teleport>
  </div>
</template>
