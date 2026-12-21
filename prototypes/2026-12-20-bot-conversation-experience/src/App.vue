<script setup lang="ts">
import { watch, computed, nextTick, ref, reactive, onMounted, onUnmounted } from 'vue'
import { Button as B } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon } from '@/components/ui/input-group'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import BotDirectBar from '@/views/Bots/components/BotDirectBar.vue'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { preserveOutsideFocus } from './appearance/focus'
import {
  PanelLeft,
  Search,
  Plus,
  RotateCcw,
  ChevronDown,
  ChevronRight,
  Settings2,
  Hash,
  Ellipsis,
  ArrowUp,
  ArrowDown,
  ShieldCheck,
  Copy,
  FileText,
  X,
  Check,
  LockKeyhole,
  CircleCheck,
  Keyboard,
  SlidersHorizontal,
  SquarePen,
  Square,
  Paperclip,
  Layers,
  AlertCircle,
  BookOpen,
  FilePlus2,
  FileSearch,
  CornerUpLeft,
} from '@lucide/vue'
import {
  people,
  channels as initialChannels,
  scenarios,
  initial,
  write,
  wiki,
  written,
  preview,
  path,
  report,
  long,
  team,
  cases,
  type Entry,
} from './data'
import { inspectRequest, wikiPath } from './request'
import type {
  Assistant,
  BotCatalog,
  BotConversationView,
  BotContextUsageSnapshot,
  BotRound,
  BotRuntime,
} from '@/services/workbench-bots'
import Face from './Face.vue'
import Document from './Document.vue'
import TurnChanges from './TurnChanges.vue'
import { describePreviousTurn, visibleProjects } from './turnChanges'
import { TooltipProvider } from '@/components/ui/tooltip'
import WorkbenchTopBar from '@/components/WorkbenchTopBar.vue'
import BotTopicTabs from '@/views/Bots/components/BotTopicTabs.vue'
import BotSidebar from '@/views/Bots/components/BotSidebar.vue'
import BotHistoryRail from '@/views/Bots/components/BotHistoryRail.vue'
import BotComposerInput from '@/views/Bots/components/BotComposerInput.vue'
import BotRunStatus from '@/views/Bots/components/BotRunStatus.vue'
import { ConversationMessage } from '@/features/assistant-conversation'
import { Textarea } from '@/components/ui/textarea'
import BotContextStatus from '@/views/Bots/components/BotContextStatus.vue'
import {
  LayoutGrid,
  PanelLeftClose,
  FolderOpen,
  ListChecks,
  ListTodo,
  Bell,
  Gauge,
  Pin,
  Globe,
  Quote,
  Workflow,
  CornerDownRight,
} from '@lucide/vue'
import { avatars, docText, answerText, priorAnswer } from './data'
// Page state mirrors the Bot workspace. No live session, filesystem, or model is connected.
const channels = reactive([...initialChannels])
const scene = ref(''),
  current = ref('main')
const readingModes = [
  { id: 'orca', name: 'Orca 默认', size: 13, line: 20 },
  { id: 'balanced', name: '均衡', size: 14, line: 23 },
  { id: 'comfortable', name: '舒适', size: 15, line: 25 },
] as const
const reading = ref<(typeof readingModes)[number]['id']>('orca')
const readingStyle = computed(() => {
  const preset = readingModes.find((mode) => mode.id === reading.value)!
  return { '--reading-size': preset.size + 'px', '--reading-line': preset.line + 'px' }
})
const layout = ref(innerWidth),
  narrow = computed(() => layout.value < 960),
  collapsed = ref<boolean>(),
  drawer = ref(false)
const changedSize = () => {
  layout.value = innerWidth
  if (!narrow.value) drawer.value = false
  nextTick(restorePosition)
}
const navShown = computed(() =>
  narrow.value ? drawer.value : !(collapsed.value ?? layout.value < navWidth.value + 781),
)
const tab = computed(() => channels.find((a) => a.id === current.value)!)
const newReviewScene = computed(() => ['changes', 'limits', 'versions', 'stoppedFiles'].includes(scene.value))
const activeScene = computed(() => scenarios.find((s) => s.id === scene.value))
const pop = ref(''),
  modal = ref(''),
  visible = ref(false),
  selected = ref<Entry>(preview),
  details = ref(0),
  origin = ref<HTMLElement | null>(null)
const announce = ref(''),
  stream = ref<HTMLElement>(),
  nearEnd = ref(true),
  highlight = ref(0)
const draftText = () => document.getElementById('bot-draft') as HTMLTextAreaElement
let toasts: number, observer: ResizeObserver
const baseRooms = channels.length
function toast(text: string) {
  announce.value = text
  clearTimeout(toasts)
  toasts = window.setTimeout(() => (announce.value = ''), 2400)
}
const userDraft = () => ({
  text: '',
  quote: '',
  mention: -1,
  attachment: '',
  onlyPreview: false,
  asNew: false,
  delivery: '',
  source: '',
  references: [] as import('@/services/workbench-bots').BotComposerReference[],
  optIn: false,
})
// Sibling topics share simulated project state but keep separate drafts and history.
function makeRoom(
  id: string,
  entries: Entry[],
  scope = { limit: '完全访问', wrote: false, wikiDone: false, locked: false },
) {
  return {
    id,
    belongsTo: id,
    model: models[0],
    usageModel: entries.length && !['clarify', 'empty'].includes(scene.value) ? models[0] : '',
    entries,
    draft: userDraft(),
    saved: null as ReadingPosition | null,
    scope,
    unread: false,
    busy: false,
    multiple: false,
    timer: 0,
  }
}
const rooms = reactive<Record<string, ReturnType<typeof makeRoom>>>({})
const room = computed(() => rooms[current.value])
const messages = computed(() => room.value?.entries || [])
const draft = computed(() => room.value.draft)
const latest = computed(() => messages.value.at(-1))
const pending = computed(() => latest.value?.kind === 'permission')
const processing = computed(() => latest.value?.who ?? 0)
const receiver = computed(() => (draft.value.mention >= 0 ? draft.value.mention : tab.value.group[0]))
const person = computed(() => people[receiver.value])
const project = computed(() =>
  draft.value.source === 'no_project' ? '仅本次材料' : draft.value.source || person.value.project,
)
const homeProject = computed(() => (ownerId.value === 'team' ? 'demosdk' : people[tab.value.group[0]].project))
const typed = computed(() => draft.value.text.trim())
const confirmation = computed(() =>
  /^(是的|确认|好的|按推荐继续|继续|同意|授权给你[，, ]*写入[，, ]*确认)[。！! ]*$/.test(typed.value),
)
const remaining = computed(
  () =>
    scene.value === 'multiple' &&
    current.value === 'main' &&
    room.value.scope.wrote !== room.value.scope.wikiDone &&
    !room.value.busy &&
    !pending.value,
)
const request = computed(() => inspectRequest(typed.value, draft.value.delivery))
const isWiki = computed(() => request.value.wiki)
const pendingTarget = computed(() => {
  const e = latest.value
  if (!e || pending.value || room.value.busy || room.value.scope.limit === '只读') return ''
  const state = room.value.scope
  const target = remaining.value ? (state.wrote ? wiki : write) : e.file === wikiPath ? wiki : write
  if (target === wiki ? state.wikiDone : state.wrote || state.locked) return ''
  if (e.requestedEdit && ['denied', 'stopped'].includes(e.kind || '') && (e.file === wikiPath) === (target === wiki))
    return e.q
  if (remaining.value) return target
  return ['draft', 'answer'].includes(e.kind || '') && e.title !== '仅预览' ? write : ''
})
const parent = computed(
  () => !draft.value.asNew && confirmation.value && !override.value && !!(pendingTarget.value || room.value.multiple),
)
const intent = computed(() => {
  if (!typed.value) return 'idle'
  if (draft.value.onlyPreview || request.value.preview) return 'preview'
  if (request.value.ask) return 'ask'
  if (parent.value) return room.value.multiple ? 'choose' : 'prepare'
  if (confirmation.value) return 'ask'
  return request.value.editing ? 'edit' : 'ask'
})
const unresolved = computed(() => room.value.scope.locked && !isWiki.value)
const concurrent = computed(() =>
  Object.values(rooms).some((other) => {
    if (other === room.value || other.scope !== room.value.scope) return false
    const e = other.entries.at(-1)
    return e?.requestedEdit && e.file === request.value.file && (e.kind === 'running' || e.kind === 'permission')
  }),
)
const reason = computed(() => {
  if (request.value.problem) return request.value.problem
  if (override.value) return '临时工程或仅本次材料只读'
  if (unresolved.value) return '原写入结果待核对'
  if (concurrent.value) return '同一目标正在其他话题处理，请先查看原轮进度'
  if (room.value.scope.limit === '只读') return '工程上限为只读'
  if (receiver.value !== 0) return '此样例的文件由 Spec 负责'
  return ''
})
const blocked = computed(() => intent.value === 'edit' && !!reason.value)
const route = computed(() =>
  blocked.value
    ? '不能写入 · ' + reason.value
    : intent.value === 'choose'
      ? '两项待办 · 先选择'
      : intent.value === 'prepare'
        ? '接续上次草稿 · 仅准备，不写入'
        : intent.value === 'edit'
          ? (room.value.scope.limit === '先询问' ? '写入前需确认' : '本次可编辑') +
            ' · ' +
            (isWiki.value ? 'wiki/scope.md' : '模拟登录业务规格')
          : intent.value === 'preview'
            ? request.value.problem
              ? '请核对预览目标 · 不写入'
              : '仅预览 · 不写入'
            : draft.value.asNew
              ? '新问题 · 本次只读答复'
              : '本次只读答复',
)
function brief(id: string) {
  const e = rooms[id].entries.at(-1)
  if (!e) return '暂无消息'
  if (e.kind === 'answer') return rooms[id].scope.wrote ? '已核对上轮权限' : '上一轮只读，规格尚未写入'
  if (e.kind === 'team') return '两份候选改动等待联调'
  if (e.kind === 'long') return '已整理登录规格的 5 项验收条件'
  if (e.kind === 'written') return '已写入 · ' + (e.file === 'wiki/scope.md' ? 'Wiki 范围' : '模拟登录业务规格')
  if (!e.q) return channels.find((c) => c.id === id)!.note
  return (e.title + ' · ' + e.text).replace(/[*_`#]/g, '')
}
function reset() {
  resetSidebar.value++
  folderClosed.value = false
  delivered.value = false
  navManual.value = undefined
  Object.keys(lastUsed).forEach((id) => delete lastUsed[id])
  for (const r of Object.values(rooms)) clearTimeout(r.timer)
  channels.splice(baseRooms)
  for (const k of Object.keys(rooms)) if (k.startsWith('new')) delete rooms[k]
  clearTimeout(toasts)
  announce.value = ''
  pop.value = ''
  queued.value = ''
  visible.value = false
  drawer.value = false
  collapsed.value = undefined
  scene.value = location.hash.slice(1) || 'changes'
  if (newReviewScene.value) reference.value = false
  for (const c of channels) {
    const i = c.group[0]
    rooms[c.id] = makeRoom(
      c.id,
      c.id === 'main'
        ? initial(['reading', 'team'].includes(scene.value) ? 'clarify' : scene.value).map((e) => ({ ...e }))
        : c.id === 'team'
          ? [{ ...team }]
          : i === 0
            ? [{ ...long }]
            : [],
    )
  }
  const m = rooms.main
  if (['approval', 'readonly', 'revoked'].includes(scene.value)) m.draft.text = write
  if (scene.value === 'stoppedFiles') m.busy = true
  if (scene.value === 'approval') m.scope.limit = '先询问'
  if (scene.value === 'readonly') m.scope.limit = '只读'
  m.multiple = scene.value === 'multiple'
  m.scope.locked = scene.value === 'unknown'
  m.scope.wrote = ['partial', 'unchanged'].includes(scene.value)
  rooms.team.scope.wrote = true
  current.value = scene.value === 'reading' ? 'person0' : scene.value === 'team' ? 'team' : 'main'
  room.value.unread = false
  if (scene.value === 'reading')
    rooms.person0.entries = initial('reading').map((e, i) => ({ ...e, time: ['19:28', '19:35', '19:36'][i] }))
  nextTick(() => {
    if (stream.value) {
      stream.value.scrollTop = stream.value.scrollHeight
      position()
    }
  })
}
function resetDemo() {
  reading.value = 'orca'
  reset()
}
function selectScene(id: string) {
  if (location.hash.slice(1) === id) reset()
  else location.hash = id
}
function switchRoom(id: string) {
  const fromDrawer = drawer.value
  drawer.value = false
  pop.value = ''
  if (id === current.value || !rooms[id]) {
    if (fromDrawer) focus()
    return
  }
  draft.value.optIn = false
  lastUsed[owner(id)] = id
  delivered.value = false
  position()
  current.value = id
  if (fromDrawer) focus()
  room.value.unread = false
  nextTick(restorePosition)
}

// Track a block within its turn. Pixel offsets alone drift when Markdown wraps differently.
type ReadingPosition = { turn: number; block: number; offset: number; fallback: number }
const readingBlocks =
  '.bot-user, .bot-round-heading, .source-markdown :is(p,h1,h2,h3,tr,pre), .artifact, .permit, .bot-round-actions'

function position() {
  const el = stream.value
  if (!el || !room.value) return
  nearEnd.value = el.scrollHeight - el.scrollTop - el.clientHeight < 24
  if (nearEnd.value) {
    room.value.saved = null
    highlight.value = messages.value.length - 1
    return
  }
  const top = el.getBoundingClientRect().top
  const turns = Array.from(el.querySelectorAll<HTMLElement>('.turn'))
  const turn = turns.findIndex((node) => node.getBoundingClientRect().bottom > top)
  if (turn < 0) return
  highlight.value = turn
  const blocks = Array.from(turns[turn].querySelectorAll<HTMLElement>(readingBlocks))
  const block = blocks.findIndex((node) => node.getBoundingClientRect().bottom > top)
  const offset = (blocks[block] || turns[turn]).getBoundingClientRect().top - top
  room.value.saved = { turn, block, offset, fallback: el.scrollTop }
}
function restorePosition() {
  const el = stream.value
  if (!el || !room.value) return
  const saved = room.value.saved
  if (!saved) el.scrollTop = el.scrollHeight
  else {
    const turn = el.querySelectorAll('.turn')[saved.turn]
    const block = saved.block < 0 ? turn : turn?.querySelectorAll(readingBlocks)[saved.block]
    if (block) {
      const rect = block.getBoundingClientRect()
      const offset = Math.max(saved.offset, 1 - rect.height)
      el.scrollTop += rect.top - el.getBoundingClientRect().top - offset
    } else el.scrollTop = saved.fallback
  }
  position()
}
function toLatest(event: MouseEvent) {
  bottom()
  if (event.detail === 0) focus()
}
function bottom() {
  nextTick(() => {
    if (stream.value) {
      stream.value.scrollTop = stream.value.scrollHeight
      position()
    }
  })
}
function jump(i: number) {
  const node = stream.value?.querySelectorAll<HTMLElement>('.turn')[i]
  node?.scrollIntoView({ block: 'start' })
  node?.focus({ preventScroll: true })
  highlight.value = i
}
function open(key: string, e?: Entry) {
  origin.value =
    pop.value === 'more' ? document.getElementById('channel-more') : (document.activeElement as HTMLElement)
  pop.value = ''
  modal.value = key
  selected.value = e || latest.value || preview
  if (key !== 'manual') manualCopy.value = ''
  visible.value = true
}
function focusFirst(e: Event) {
  if (!['manual', 'search', 'settings'].includes(modal.value)) return
  e.preventDefault()
  nextTick(() => {
    if (modal.value === 'settings') document.getElementById('reading-' + reading.value)?.focus()
    else if (modal.value === 'search') document.getElementById('find-in-topic')?.focus()
    else document.querySelector<HTMLTextAreaElement>('#manual-copy')?.select()
  })
}
function focusBack(e: Event) {
  if (visible.value || preserveOutsideFocus(e)) return
  e.preventDefault()
  ;(origin.value?.isConnected ? origin.value : draftText())?.focus({ preventScroll: true })
}
function setPop(k: string, show: boolean) {
  if (show) pop.value = k
  else if (pop.value === k) pop.value = ''
}
function focus() {
  nextTick(() => draftText()?.focus({ preventScroll: true }))
}
function revealRoute() {
  const pane = document.querySelector<HTMLElement>('.composer-context')
  if (pane) pane.scrollTop = pane.scrollHeight
}
function toggleDelivery() {
  delivered.value = !delivered.value
  if (delivered.value) nextTick(() => document.getElementById('requirements')?.focus())
  else focus()
}
function insert(text: string) {
  if (!draft.value.text.includes(text)) draft.value.text = [draft.value.text, text].filter(Boolean).join('\n')
  draft.value.asNew = false
  pop.value = ''
  visible.value = false
  focus()
}
function prepare(target = write) {
  if (target === write && room.value.scope.locked) {
    open(
      'evidence',
      messages.value.find((e) => e.kind === 'unknown'),
    )
    return
  }
  const d = draft.value
  const alreadyComposed = d.text.trim() && d.text !== target && !(confirmation.value && !d.asNew)
  if (d.mention > 0 || alreadyComposed || d.quote || d.attachment || d.references.length || d.delivery.trim()) {
    queued.value = target
    open('merge')
    return
  }
  applyDraft(target)
}
const queued = ref('')
function applyDraft(txt: string) {
  if (confirmation.value && !draft.value.asNew) draft.value.text = ''
  draft.value.mention = -1
  const previous = latest.value
  const original = previous?.q === txt && ['denied', 'stopped'].includes(previous.kind || '') ? previous.retry : null
  if (original) {
    const d = draft.value
    if (!d.quote) d.quote = original.quote
    if (!d.attachment) d.attachment = original.attachment
    if (!d.references.length) d.references = [...original.references]
    if (!d.source) d.source = original.source
    if (original.delivery && !d.delivery.includes(original.delivery))
      d.delivery = [d.delivery, original.delivery].filter(Boolean).join('\n')
    d.optIn = false
  }
  insert(txt)
  bottom()
}
function cite(text: string) {
  draft.value.quote = text
  pop.value = ''
  focus()
}
const manualCopy = ref('')
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast('已复制')
  } catch {
    manualCopy.value = text
    if (visible.value) nextTick(() => document.querySelector<HTMLTextAreaElement>('#manual-copy')?.select())
    else open('manual')
  }
}
function projectAt(e: Entry) {
  if (e.kind !== 'limits') return e.project ?? people[e.who ?? 0].project
  const projects = visibleProjects(e)
  if (!projects) return '工程查看权限已收回'
  return e.restricted === 2 ? '可见工程 ' + projects : projects
}
function proof(e: Entry) {
  return e.proof || ['接手助手为 ' + people[e.who ?? 0].name + '。', e.text]
}
function content(e: Entry) {
  return bodyOf(e).replaceAll('**', '')
}
// All send/authorization outcomes below are local scenario fixtures.
function guardRepeatedEnter(event: KeyboardEvent) {
  if (!event.repeat || event.shiftKey || event.isComposing) return
  event.preventDefault()
  event.stopPropagation()
}
function send() {
  if (visible.value || pending.value || room.value.busy || !typed.value) return
  if (blocked.value) {
    open('limit')
    return
  }
  if (intent.value === 'choose') {
    open('choose')
    return
  }
  if (intent.value === 'prepare') {
    prepare(pendingTarget.value)
    if (!visible.value) toast('已接续到草稿，请核对后发送')
    return
  }
  const r = room.value
  const edit = intent.value === 'edit',
    who = receiver.value
  if (edit && scene.value === 'revoked' && r.scope === rooms.main.scope && r.scope.limit !== '只读') {
    r.scope.limit = '只读'
    open('revoked')
    return
  }
  const preauthorized = consent.value && draft.value.optIn
  const target = request.value
  const overrideAtSend = override.value
  const effectiveLimit = overrideAtSend ? '只读' : r.scope.limit
  const topic = typed.value,
    q = {
      q: topic,
      project: project.value,
      requestedEdit: edit,
      model: model.value,
      access: edit ? (preauthorized ? '仅本次授权' : r.scope.limit) : '只读',
      who,
      quote: draft.value.quote,
      time: stamp(),
      attachment: [
        draft.value.attachment,
        ...draft.value.references.map((r) => r.name),
        draft.value.delivery.trim() ? '交付要求 · ' + draft.value.delivery.trim() : '',
      ]
        .filter(Boolean)
        .join(' · '),
    }
  const entry: Entry = {
    ...q,
    retry: edit
      ? {
          delivery: draft.value.delivery,
          attachment: draft.value.attachment,
          quote: draft.value.quote,
          source: draft.value.source,
          references: [...draft.value.references],
        }
      : undefined,
    kind: 'running',
    title: '执行中',
    tone: 'info',
    text: edit ? '正在核对目标文件与权限…' : '正在核对问题…',
    file: edit || (intent.value === 'preview' && !target.problem) ? target.file : undefined,
  }
  const only = intent.value === 'preview',
    unmatched = confirmation.value && !draft.value.asNew,
    onlyQuery = intent.value === 'ask'
  delivered.value = false
  r.draft = userDraft()
  r.entries.push(entry)
  r.busy = true
  bottom()
  window.clearTimeout(r.timer)
  r.timer = window.setTimeout(() => {
    if (rooms[r.id] !== r || !r.busy || r.entries.at(-1)?.kind !== 'running') return
    r.busy = false
    if (edit) {
      if (r.scope.limit !== (preauthorized ? '先询问' : q.access) || r.scope.limit === '只读')
        Object.assign(entry, {
          kind: 'denied',
          access: '未获授权',
          title: '未执行',
          tone: 'warn',
          text: '处理范围已变，未写入。请重新核对原请求。',
        })
      else if (r.scope.limit === '先询问' && !preauthorized)
        Object.assign(entry, {
          kind: 'permission',
          tone: 'warn',
          title: '等待确认',
          text: '请核对本次写入。只允许所列文件，不包含提交或推送。',
        })
      else finish(entry, r)
    } else if (only && target.problem)
      Object.assign(entry, {
        kind: 'reply',
        title: '需要澄清',
        tone: 'warn',
        text: target.problem + '。未生成预览，也未修改文件。',
      })
    else if (only)
      Object.assign(entry, {
        proof: ['本次按只读预览处理。', '未调用写入工具。'],
        kind: 'draft',
        title: '仅预览',
        tone: '',
        text: '已生成只读预览，未修改工程文件。',
      })
    else if (!unmatched && onlyQuery && /^(确认|是的|继续|按推荐继续)[！!。 ]*$/.test(topic))
      Object.assign(entry, {
        kind: 'reply',
        title: '已答复',
        text: '已作为新问题接收，没有接续旧任务。请补充想了解的内容。',
      })
    else if (unmatched && onlyQuery)
      Object.assign(entry, {
        kind: 'reply',
        title: '需要澄清',
        tone: 'warn',
        text: r.scope.locked
          ? '原写入的回执仍待核对，请先核对原操作。'
          : '没有可直接接续的目标。请说明要确认哪一份内容，本次未写入。',
      })
    else if (onlyQuery && target.changeQuery)
      Object.assign(entry, {
        kind: 'reply',
        title: '已答复',
        tone: '',
        text: overrideAtSend || who !== 0
          ? '本次仅处理当前材料，请返回原话题核对变更。'
          : describePreviousTurn(r.entries.at(-2)),
      })
    else if (onlyQuery && target.editing && target.ask && !unmatched) {
      const file = target.wiki ? 'Wiki 范围' : '登录规格'
      const known = target.wiki ? r.scope.wikiDone : r.scope.wrote
      let text = '本次只读，未修改工程文件。'
      if (!target.declined && !target.problem) {
        if (/流程|步骤|如何|怎么/.test(topic))
          text += '如需写入' + file + '，先核对接手助手和目标文件，再发送明确的写入指令。需要许可时，请在原轮确认。'
        else if (r.scope.locked && !target.wiki) text += '原操作的回执仍待核对。'
        else if (!overrideAtSend && who === 0)
          text += known ? file + '已有回读记录。' : '当前没有可核实的' + file + '写入记录。'
      }
      Object.assign(entry, { kind: 'reply', title: '已答复', tone: '', text })
    } else if (/进展|协作|联调/.test(topic) && who === 0 && r.scope !== rooms.team.scope)
      Object.assign(entry, {
        kind: 'reply',
        title: '已答复',
        text: '当前话题还没有可核实的联调回执。可以在「版本交付」频道查看成员进度。',
      })
    else if (/进展|协作|联调/.test(topic) && who === 0 && r.scope === rooms.team.scope && r.scope.wrote)
      Object.assign(entry, { ...team, ...q })
    else
      Object.assign(entry, {
        kind: 'reply',
        title: '已答复',
        tone: '',
        text:
          who !== 0
            ? people[who].note + '。'
            : r.scope.locked
              ? '原写入的回执仍待核对。'
              : /为什么|权限/.test(topic)
                ? '当前权限上限为' + effectiveLimit + '。查询和澄清只读，不会改变工程文件。'
                : r.scope.wrote
                  ? '模拟登录规格已核对，文件位于 ' + path + '。'
                  : '模拟登录需要覆盖成功、空值、凭据错误、会话保持和退出。此次答复未修改工程。',
      })
    r.entries[r.entries.length - 1] = { ...entry }
    if (q.model === models[0] && r.model === q.model) r.usageModel = q.model
    if (room.value.id !== r.id) r.unread = true
    else if (nearEnd.value) bottom()
  }, 1100)
}
function stamp() {
  const [hour, minute] = (latest.value?.time ?? '19:35').split(':').map(Number)
  const next = hour * 60 + minute + 1
  return [Math.floor(next / 60) % 24, next % 60].map((n) => String(n).padStart(2, '0')).join(':')
}
function finish(e: Entry, r = room.value) {
  const isScope = e.file === 'wiki/scope.md'
  const same = isScope ? r.scope.wikiDone : r.scope.wrote
  Object.assign(e, {
    title: same ? '无需修改' : '已写入',
    tone: 'ok',
    text: same
      ? '已回读核对，目标内容一致，没有新增变更。'
      : isScope
        ? '已同步 Wiki 范围，规格文件未改动。'
        : written.text,
    kind: same ? 'same' : 'written',
    proof: same ? ['已回读，内容一致。'] : isScope ? ['仅更新 wiki/scope.md，已回读核对。', '未重复写入规格文件。'] : written.proof,
  })
  if (isScope) r.scope.wikiDone = true
  else r.scope.wrote = true
  for (const thread of Object.values(rooms)) if (thread.scope === r.scope) thread.multiple = false
}
function approve(e: Entry, ok: boolean) {
  if (!pending.value || e !== latest.value || !e.requestedEdit) return
  if (
    ok &&
    room.value.scope.limit === '先询问' &&
    e.access === '先询问' &&
    e.who === 0 &&
    e.project === people[0].project &&
    e.file &&
    [path, wikiPath].includes(e.file)
  ) {
    e.access = '仅本次授权'
    finish(e)
  } else
    Object.assign(e, {
      title: '未执行',
      kind: 'denied',
      access: '未获授权',
      tone: 'warn',
      text: '没有获得本次写入许可，文件未改动。原请求可查看，可重新准备。',
    })
  bottom()
}
function stop() {
  if (!room.value.busy || latest.value?.kind !== 'running') return
  clearTimeout(room.value.timer)
  room.value.busy = false
  if (latest.value.hasConfigWrite) {
    Object.assign(latest.value, {
      kind: 'stoppedFiles',
      title: '已停止',
      tone: 'warn',
      text: '停止前已更新后端配置。前端提示有其他人同时编辑，无法确认归属。',
    })
    bottom()
    return
  }
  Object.assign(latest.value!, { kind: 'stopped', title: '已停止', tone: 'warn', text: '已停止核对，本次未写入。' })
  bottom()
}
function verify() {
  if (!room.value.scope.locked || room.value.busy) return
  const source = Object.values(rooms).find(
    (item) => item.scope === room.value.scope && item.entries.some((e) => e.kind === 'unknown'),
  )
  if (!source) return
  const original = source.entries.find((e) => e.kind === 'unknown')!
  room.value.scope.locked = false
  room.value.scope.wrote = true
  Object.assign(original, {
    ...written,
    time: original.time,
    q: original.q,
    text: '已查到原操作的成功回执，文件内容一致，未再次发送。',
    proof: ['原操作的回执一度中断。', '核对后确认已写入 ' + path + '，回读一致。', '未再次发送。'],
  })
  if (source !== room.value) switchRoom(source.id)
  nextTick(() => jump(source.entries.indexOf(original)))
}
function pickMember(id: number) {
  draft.value.mention = id
  draft.value.text = draft.value.text.replace(/@$/, '')
  visible.value = false
  pop.value = ''
  focus()
}
function updateText(v: string | number) {
  draft.value.text = String(v)
  if (!confirmation.value) draft.value.asNew = false
  if (!typed.value) draft.value.onlyPreview = false
}
function accessAt(e: Entry) {
  if (e.access) return e.access
  if (e.kind === 'permission') return '先询问'
  if (['written', 'same', 'partial', 'unknown'].includes(e.kind || '')) return '未取得当轮权限记录'
  return '只读'
}
function canPrepare(i: number) {
  return (
    whoCanResume.value &&
    i === messages.value.length - 1 &&
    !!pendingTarget.value &&
    !room.value.multiple &&
    !remaining.value &&
    !override.value &&
    !typed.value.includes(pendingTarget.value)
  )
}

// Reuse the active UI catalog, topic tabs and channel roles with synthetic view data.
const reference = ref(new URLSearchParams(location.search).get('view') === 'current')
const conversationList = ref<HTMLElement>()
const delivered = ref(false)
const folderClosed = ref(false)
const navManual = ref<number>()
const navWidth = computed(
  () => navManual.value ?? Math.round(Math.max(310, Math.min(420, 320 + (layout.value - 1280) / 8))),
)
const labels = [
  '需求调研 · 业务分析 · 规格成稿',
  'DDD / MVC · 接口契约 · 后端验证',
  'Vue 3 · shadcn-vue · 加载与交互还原',
  '跨仓用例 · 真实终态核实 · 缺陷交接',
]
const models = ['opendesign/deepseek-v4.1-flash-1214', '本地演示模型 B']
const model = computed(() => room.value.model)
function demoRuntime(id = models[0]): BotRuntime {
  return { host: 'pi', model: { provider: 'magpie', id } }
}
const assistants: Assistant[] = people.slice(0, 4).map((a, i) => ({
  id: 'person' + i,
  folderId: 'demo',
  version: 1,
  archived: false,
  settings: {
    name: a.long,
    title: labels[i],
    avatar: avatars[i],
    profile: (['spec', 'backend', 'frontend', 'test'] as const)[i],
    instruction: '',
    runtime: demoRuntime(),
  },
}))
const memberIds = assistants.map((a) => a.id)
const whoCanResume = computed(() => tab.value.group[0] === 0)
const isChannel = computed(() => tab.value.group.length > 1)
const owner = (id: string) => (id.startsWith('new') ? rooms[id]?.belongsTo : id)
const ownerId = computed(() => owner(current.value))
const visibleChannel = computed(() => (scene.value === 'team' ? 'team' : 'main'))
const date = (time: string) => {
  const now = new Date()
  let [h, m] = time.split(':').map(Number)
  now.setHours(h || 0, m || 0, 0, 0)
  return now.toISOString()
}
const topics = computed(() =>
  channels.map((r, i) => ({
    id: r.id,
    ownerId: owner(r.id),
    title: r.topic,
    version: 1,
    createdAt: date('18:' + String(20 + i)),
    archived: false,
  })),
)
const sessions = computed(() => topics.value.filter((s) => s.ownerId === ownerId.value))
const lastUsed = reactive<Record<string, string>>({})
const stampOf = (id: string) => date(rooms[id].entries.at(-1)?.time || '19:35')
const catalog = computed<BotCatalog>(() => {
  const id = visibleChannel.value
  const label = channels.find((c) => c.id === id)!.title
  const replies = topics.value.flatMap((s, i) => {
    const e = rooms[s.id].entries.at(-1)
    if (!e) return []
    const preview =
      reference.value && e.kind === 'answer'
        ? '## 为什么本轮没有写权限 本轮没有写权限，是由会话环境决定的。'
        : brief(s.id)
    return [
      {
        eventId: i + 1,
        conversationId: s.id,
        jobId: 'q' + (rooms[s.id].entries.length - 1),
        preview,
        at: stampOf(s.id),
      },
    ]
  })
  return {
    projects: [],
    catalog: {
      version: 1,
      folders: [{ id: 'demo', name: label, collapsed: folderClosed.value }],
      assistants,
      channels: [
        {
          id,
          currentId: lastUsed[id] || id,
          folderId: 'demo',
          archived: false,
          settings: {
            name: label,
            title: '需求规格 · 前端 · 后端 · 测试端到端协作',
            memberIds,
            instruction: '',
            defaultAssistantId: memberIds[0],
            purpose: '模拟登录需求协作',
            expectedDelivery: '',
            memberDuties: {},
          },
        },
      ],
    },
    conversations: topics.value,
    replies,
    capabilities: { deleteAssistants: true },
  }
})
const readReplies = computed(() => Object.fromEntries(topics.value.map((s) => [s.id, rooms[s.id].unread ? 0 : 9999])))
const tasks = computed<BotRound[]>(() =>
  messages.value.map((entry, i) => {
    const assistant = assistants[entry.who ?? 0]
    const createdAt = date(entry.time)
    return {
      id: 'q' + i,
      kind: 'bot',
      title: entry.title,
      status: entry.kind || 'reply',
      requestId: current.value + '-' + i,
      createdAt,
      updatedAt: createdAt,
      roots: [],
      result: null,
      error: null,
      bot: {
        prompt: entry.q,
        conversationId: current.value,
        assistantId: assistant.id,
        assistantName: assistant.settings.name,
        assistantProfile: assistant.settings.profile,
        draftVersion: 1,
        grantId: null,
        runtime: demoRuntime(entry.model),
        checkout: null,
        edit: entry.access === '仅本次授权' || entry.access === '完全访问',
      },
    }
  }),
)
const contextView = computed<BotConversationView>(() => ({
  conversation: {
    ...topics.value.find((t) => t.id === current.value)!,
    draft: { version: 1, text: draft.value.text, assistantId: assistants[receiver.value].id, needsRecipient: false },
    runtime: demoRuntime(model.value),
    checkout: null,
    grant: null,
  },
  rounds: tasks.value,
}))
const getTop = (id: string) =>
  conversationList.value?.querySelectorAll('.turn')[Number(id.slice(1))]?.getBoundingClientRect().top
const inputSkills = ['yss-build-spec', 'yss-research'].map((name, i) => ({
  name,
  id: name,
  source: '工程技能',
  description: i ? '研究与建议' : '业务规格与原型',
  fingerprint: name,
  available: true,
  enabled: true,
  reason: null,
}))
const mentions = (s: string, id: string) => {
  draft.value.text = s
  pickMember(Number(id.slice(6)))
}
const chooseSource = (id: string) => {
  draft.value.source = id
  pop.value = ''
  focus()
}
const projects = [
  { id: '', name: '按频道和助手设置' },
  { id: 'no_project', name: '本次仅用材料' },
  ...people.slice(0, 3).map((a) => ({ id: a.project, name: a.project })),
]
const override = computed(() => !!draft.value.source && draft.value.source !== person.value.project)
const consent = computed(
  () =>
    !room.value.scope.wrote &&
    isChannel.value &&
    room.value.scope.limit === '先询问' &&
    intent.value === 'edit' &&
    !blocked.value &&
    !isWiki.value &&
    !draft.value.source &&
    !pending.value &&
    !room.value.busy,
)

const sourceName = computed(() => projects.find((item) => item.id === draft.value.source)?.name || projects[0].name)
const actualPreview = computed(() => !room.value.busy && !pending.value)
const shownAssistant = computed(() => (actualPreview.value ? receiver.value : processing.value))
const hasUsage = computed(() => room.value.usageModel === room.value.model)
const context = computed<BotContextUsageSnapshot>(() => ({
  reportedAt: stampOf(current.value),
  model: demoRuntime(model.value).model,
  ...(hasUsage.value
    ? { ratio: 32152 / 1048000, size: 1048000, used: 32152, warningLevel: 'none' as const }
    : { ratio: null, size: null, used: null, warningLevel: 'unknown' as const }),
}))
function bodyOf(e: Entry) {
  if (e.kind === 'answer') return reference.value ? priorAnswer : answerText
  if (e.kind === 'long') return e.text + '\n\n' + docText
  if (e.kind === 'draft' && reference.value)
    return e.text + '\n\n' + (e.file === wikiPath ? '模拟登录，包括会话保持和退出。' : docText)
  return e.text
}
function toggleMode() {
  if (newReviewScene.value) return
  const follow = nearEnd.value
  reference.value = !reference.value
  pop.value = ''
  if (follow) bottom()
}
const unmodeled = () => toast('原型仅演示对话操作，此入口未连接工作台服务')
const resetSidebar = ref(0)
const sidebarProps = computed(() => ({
  source: catalog.value,
  seen: readReplies.value,
  owner: ownerId.value,
  lastSeen: lastUsed,
  activity: new Map(),
  blocked: new Set<string>(),
  pending: false,
}))
const sidebarEvents = {
  pick: switchRoom,
  fold: () => (folderClosed.value = !folderClosed.value),
  session: newChat,
  create: unmodeled,
  openSetupGuide: unmodeled,
  move: unmodeled,
  moveDirect: unmodeled,
  rename: unmodeled,
  archive: unmodeled,
  copy: unmodeled,
  remove: unmodeled,
  deleteAssistant: unmodeled,
  deleteChannel: unmodeled,
  cleanup: unmodeled,
}
const none = () => {}
function changeModel(value: string) {
  if (isBusy.value) return
  if (room.value.model !== value) {
    room.value.model = value
    room.value.usageModel = ''
    draft.value.optIn = false
  }
  visible.value = false
}
const isBusy = computed(() => pending.value || room.value.busy)
function memberHistory(id: string) {
  if (!id) return
  switchRoom(id)
}
function closeNav() {
  drawer.value = false
  nextTick(() => document.getElementById('nav-toggle')?.focus({ preventScroll: true }))
}
function locate(i: number) {
  drawer.value = false
  visible.value = false
  nextTick(() => jump(i))
}
function showFind() {
  search.value = ''
  open('search')
}
function newChat(forOwner?: string) {
  const origin = typeof forOwner === 'string' ? forOwner : ownerId.value
  const source = channels.find((c) => c.id === origin)!
  const id = 'new' + channels.length
  const count = topics.value.filter((t) => t.ownerId === origin).length
  rooms[id] = { ...makeRoom(id, [], rooms[origin].scope), belongsTo: origin }
  channels.push({ ...source, id, topic: '话题 ' + (count + (origin === 'main' ? 2 : 1)) })
  switchRoom(id)
  focus()
}
function keyGlobal(e: KeyboardEvent) {
  if (visible.value || e.defaultPrevented || e.isComposing || document.querySelector('.tc-workspace')) return
  if (e.key === 'Escape' && !pop.value) {
    if (drawer.value) closeNav()
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
    e.preventDefault()
    showFind()
  }
  if (e.altKey && e.code === 'KeyV') {
    e.preventDefault()
    toggleMode()
  }
}
function resizeFrom(e: PointerEvent) {
  const start = navWidth.value,
    x = e.clientX
  const move = (event: PointerEvent) => (navManual.value = Math.min(420, Math.max(200, start + event.clientX - x)))
  const end = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
}

reset()
watch(reading, () => {
  if (!reference.value) nextTick(restorePosition)
})
watch(
  [
    consent,
    receiver,
    () => draft.value.source,
    () => draft.value.text,
    current,
    () => draft.value.delivery,
    () => draft.value.attachment,
    () => draft.value.quote,
    () => JSON.stringify(draft.value.references),
  ],
  () => {
    draft.value.optIn = false
  },
)
onMounted(() => {
  observer = new ResizeObserver(restorePosition)
  observer.observe(document.querySelector('.desktop')!)
  if (stream.value) observer.observe(stream.value)
  window.addEventListener('hashchange', reset)
  window.addEventListener('resize', changedSize)
  window.addEventListener('keydown', keyGlobal)
})
onUnmounted(() => {
  observer?.disconnect()
  window.removeEventListener('hashchange', reset)
  window.removeEventListener('resize', changedSize)
  window.removeEventListener('keydown', keyGlobal)
})
const titles: Record<string, string> = {
  overview: '频道与成员',
  file: '文档预览',
  evidence: '执行依据',
  members: '选择接手助手',
  settings: '对话设置',
  choose: '请选择接续目标',
  merge: '保留已有草稿',
  limit: '本次无法写入',
  revoked: '发送前权限已变更',
  files: '添加图片',
  model: '本会话模型',
  manual: '手动复制',
  usage: '上下文用量',
  shortcuts: '键盘快捷键',
  activity: '成员执行结果',
  scope: '运行设置',
  search: '在话题中查找',
}
const search = ref('')
const lookup = (m: Entry) => [m.q, content(m), m.title, m.file || ''].join(' ')
const isFile = computed(() => selected.value.file === 'wiki/scope.md')
const shrink = () => {
  if (narrow.value) {
    if (drawer.value) closeNav()
    else {
      drawer.value = true
      nextTick(() => document.querySelector<HTMLInputElement>('#bot-nav-pane input')?.focus())
    }
  } else collapsed.value = navShown.value
}
</script>
<template>
  <TooltipProvider :delay-duration="220">
    <div
      class="app-shell desktop"
      data-conversation-workspace="true"
      data-bot-workspace="true"
      data-project-rail-visible="false"
      :class="{ v2: !reference, 'no-nav': !navShown }"
      :data-reading="reference ? undefined : reading"
      :style="readingStyle"
    >
      <WorkbenchTopBar
        conversation-workspace
        :rail-collapsed="false"
        :can-toggle-rail="false"
        :show-refresh="false"
        :refresh-busy="false"
        :refresh-disabled="false"
        :breadcrumbs="[]"
        current-title="话题"
        :is-custom-data-dir="false"
        :refresh-reminders="none"
        :retry-drafts="none"
        @open-command-palette="showFind"
        @click.capture="($event.target as Element).closest('a') && ($event.preventDefault(), unmodeled())"
      />
      <div class="traffic" aria-hidden="true"><i /><i /><i /></div>
      <Teleport defer to="#workbench-topbar-left-extra">
        <B
          variant="ghost"
          size="icon-sm"
          class="bot-topbar-icon-btn topbar-no-drag"
          id="nav-toggle"
          :aria-expanded="navShown"
          :aria-label="navShown ? '收起左侧菜单' : '展开左侧菜单'"
          :data-active="navShown || undefined"
          @click="shrink"
          ><PanelLeftClose v-if="navShown" /><PanelLeft v-else
        /></B>
        <B
          variant="ghost"
          size="icon-sm"
          class="bot-topbar-icon-btn topbar-no-drag"
          aria-label="总览"
          title="总览"
          @click="open('overview')"
          ><LayoutGrid
        /></B>
        <B
          variant="ghost"
          size="icon-sm"
          class="bot-topbar-icon-btn topbar-no-drag"
          aria-label="工程任务"
          title="工程任务"
          @click="open('overview')"
          ><ListTodo
        /></B>
      </Teleport>
      <Teleport defer to="#workbench-topbar-center">
        <div class="bot-topbar-center-wrap">
          <BotTopicTabs
            class="bot-topic-bar-inline bot-topic-bar-topbar"
            :sessions="sessions"
            :owner-id="ownerId"
            :current-id="current"
            :is-channel="isChannel"
            :channel-members="assistants"
            :avatar="avatars[tab.group[0]]"
            :pending="false"
            :session-blocked="() => false"
            @pick="memberHistory"
            @create="newChat()"
            @rename="unmodeled"
            @archive="unmodeled"
            @pin="unmodeled"
            @remove="unmodeled"
          />
        </div>
      </Teleport>
      <Teleport defer to="#workbench-topbar-right">
        <div class="bot-topbar-right-wrap">
          <B
            variant="ghost"
            size="icon-sm"
            class="bot-topbar-icon-btn topbar-no-drag aux"
            :title="'打开工程 ' + homeProject"
            aria-label="打开工程"
            @click="open('scope')"
            ><FolderOpen
          /></B>
          <div class="bot-topbar-status" aria-label="状态与提醒">
            <BotContextStatus
              v-if="reference || hasUsage"
              :view="contextView"
              :read-only="true"
              :has-active-round="room.busy"
              :handoff-busy="false"
              :live-context-usage="context"
            />
            <B v-else variant="ghost" size="sm" class="bot-context-trigger" @click="open('usage')"
              ><Gauge />暂无用量<ChevronDown
            /></B>
            <B
              variant="ghost"
              size="icon-sm"
              class="bot-topbar-icon-btn topbar-no-drag aux"
              title="通知"
              aria-label="通知"
              @click="toast('暂无系统消息')"
              ><Bell
            /></B>
          </div>
          <B
            variant="ghost"
            size="sm"
            class="bot-topbar-action-pill topbar-no-drag aux"
            aria-label="内置受控浏览器"
            @click="unmodeled"
            ><Globe /><span class="bot-browser-label">浏览器</span></B
          >
          <B
            variant="ghost"
            size="icon-sm"
            class="bot-topbar-icon-btn topbar-no-drag reading-settings-trigger"
            aria-label="对话设置"
            title="对话设置"
            @click="open('settings')"
            ><Settings2
          /></B>
          <B
            variant="ghost"
            size="icon-sm"
            class="bot-topbar-icon-btn topbar-no-drag pin-demo aux"
            title="窗口置顶"
            aria-label="窗口置顶"
            @click="unmodeled"
            ><Pin
          /></B>
        </div>
      </Teleport>
      <main id="main" class="pi-main">
        <div class="workbench-view">
          <div class="pi-workspace bot-workbench" :data-history="!narrow && navShown" data-settings="false">
            <div class="bot-splitter-group preview-split">
              <div v-if="narrow && drawer" class="demo-scrim" @click="closeNav" />
              <aside
                v-if="navShown"
                id="bot-nav-pane"
                class="bot-pane bot-pane-nav"
                :class="{ 'float-nav': narrow }"
                :style="{ width: navWidth + 'px' }"
              >
                <BotSidebar :key="resetSidebar" v-bind="sidebarProps" v-on="sidebarEvents" />
              </aside>
              <div
                v-if="navShown && !narrow"
                role="separator"
                aria-label="调整话题管理区宽度"
                aria-orientation="vertical"
                aria-valuemin="200"
                aria-valuemax="420"
                :aria-valuenow="navWidth"
                tabindex="0"
                class="bot-splitter"
                data-orientation="horizontal"
                title="拖动调整宽度，双击恢复默认"
                @pointerdown.prevent="resizeFrom"
                @dblclick="navManual = undefined"
                @keydown.left.prevent="navManual = Math.max(200, navWidth - 10)"
                @keydown.right.prevent="navManual = Math.min(420, navWidth + 10)"
              />
              <div id="bot-main-pane" class="bot-pane bot-pane-main relative" :inert="narrow && drawer">
                <section class="pi-stage bot-stage" tabindex="-1">
                  <BotDirectBar
                    v-if="!isChannel"
                    :key="current"
                    :assistant="assistants[receiver]"
                    :scope="project + ' · ' + (reference ? '' : '上限 ') + room.scope.limit + ' · 跟随助手'"
                    :service="'Pi · ' + model + ' · 已就绪'"
                    :offline="false"
                    :unavailable="false"
                    readiness="已就绪"
                    :stopping="false"
                    :stopped="false"
                    :busy="false"
                    :active="room.busy ? tasks.at(-1) : undefined"
                    @scope="open('scope')"
                    @check="toast('演示服务已就绪')"
                    @stop="stop"
                  />
                  <header v-else class="matter-channel-bar">
                    <B id="matter-channel" size="sm" variant="ghost" @click="open('members')"
                      ><Hash /><span class="truncate font-semibold">{{ tab.title }}</span></B
                    >
                    <div class="channel-identity">
                      <span class="channel-project truncate" :title="homeProject">{{ homeProject }}</span>
                      <B
                        variant="ghost"
                        class="channel-roster"
                        aria-label="频道成员与设置"
                        title="4 位成员"
                        @click="open('members')"
                      >
                        <Face v-for="id in tab.group.slice(0, 3)" :key="id" :id="id" :size="22" /><small>+1</small>
                      </B>
                    </div>
                    <div class="spring" />
                    <Popover :open="pop === 'more'" @update:open="setPop('more', $event)">
                      <PopoverTrigger as-child
                        ><B variant="ghost" size="sm" id="channel-more" aria-label="更多频道操作"><Ellipsis /></B
                      ></PopoverTrigger>
                      <PopoverContent align="end" class="review-menu small" @close-auto-focus="preserveOutsideFocus">
                        <B variant="ghost" @click="showFind"><Search />查找消息</B>
                        <B variant="ghost" @click="open('settings')"><SlidersHorizontal />对话设置</B>
                        <B variant="ghost" @click="open('scope')"><ShieldCheck />核对运行设置</B>
                        <B variant="ghost" @click="open('shortcuts')"><Keyboard />键盘快捷键</B>
                      </PopoverContent>
                    </Popover>
                  </header>
                  <div class="bot-conversation-shell">
                    <div
                      ref="stream"
                      v-scroll-edges
                      class="bot-conversation scroll-fade-y"
                      @scroll="position"
                      :aria-label="isChannel ? '频道消息' : '助手消息'"
                    >
                      <div v-if="!activeScene" class="bot-start error">
                        <AlertCircle />无法识别此演示场景。<B @click="selectScene('clarify')">返回默认对话</B>
                      </div>
                      <div v-else-if="!messages.length" class="bot-start" :class="{ 'channel-start': isChannel }">
                        <Face v-if="!isChannel" :id="receiver" :size="60" />
                        <h2>{{ isChannel ? tab.title : person.long }}</h2>
                        <p>{{ isChannel ? '发送消息，或用 @ 点名频道成员。' : '发送第一条消息，开始新话题。' }}</p>
                        <B v-if="isChannel" variant="ghost" size="sm" @click="open('members')"
                          >成员与职责<ChevronRight
                        /></B>
                        <div class="preview-actions">
                          <B variant="outline" @click="insert('模拟登录联调进展怎么样了？')">查看联调进度</B
                          ><B variant="outline" @click="insert(write)">写入登录规格</B>
                        </div>
                      </div>
                      <div v-else ref="conversationList" class="bot-messages" :key="scene + current">
                        <article
                          v-for="(e, i) in messages"
                          :key="i"
                          class="bot-round turn"
                          tabindex="-1"
                          :aria-label="'第 ' + (i + 1) + ' 轮'"
                        >
                          <div class="bot-user" v-if="e.q">
                            <div class="min-w-0">
                              <p>
                                <span class="quote-text" v-if="e.quote">{{ e.quote }}</span>{{ e.q }}
                              </p>
                              <small v-if="e.attachment">{{ e.attachment }}</small>
                            </div>
                            <div class="bot-user-actions">
                              <B
                                variant="ghost"
                                size="icon-sm"
                                title="复制消息"
                                aria-label="复制消息"
                                @click="copy(e.q)"
                                ><Copy
                              /></B>
                              <B
                                variant="ghost"
                                size="icon-sm"
                                title="引用消息"
                                aria-label="引用消息"
                                @click="cite(e.q)"
                                ><CornerUpLeft
                              /></B>
                            </div>
                          </div>
                          <section class="bot-round-assistant">
                            <header class="bot-round-heading">
                              <div class="bot-round-meta">
                                <span class="bot-avatar-live" :data-active="e.kind === 'running' || undefined"
                                  ><Face :id="e.who ?? 0"
                                /></span>
                                <strong>{{ people[e.who ?? 0].long }}</strong>
                                <template v-if="reference">
                                  <span v-if="isChannel" class="muted text-xs"
                                    >{{
                                      e.kind === 'answer'
                                        ? '仅核对现状'
                                        : e.kind === 'draft'
                                          ? '由默认成员澄清'
                                          : '由成员接手'
                                    }}
                                    · {{ projectAt(e) }}</span
                                  >
                                  <span class="muted">Pi · {{ accessAt(e) }}</span>
                                  <span class="muted text-xs" v-if="accessAt(e) === '只读'">本次只读或预览</span>
                                  <span class="muted" role="status" data-bot-round-result>{{
                                    ['running', 'permission', 'stopped','changes','versions','previous','limits','stoppedFiles','partial','team','unknown','written'].includes(e.kind || '') ? e.title : '已完成'
                                  }}</span>
                                </template>
                                <template v-else>
                                  <time class="muted">{{ e.time }}</time>
                                  <span role="status" data-bot-round-result :class="['outcome', e.tone]">
                                    <BotRunStatus v-if="e.kind === 'running'" :thinking="false" />
                                    <template v-else>
                                      <LockKeyhole v-if="e.kind === 'draft' && e.tone" /><AlertCircle
                                        v-else-if="e.tone === 'warn'"
                                      /><CircleCheck v-else />
                                      {{ e.title }}
                                    </template>
                                  </span>
                                </template>
                              </div>
                            </header>
                            <B
                              v-if="reference && ['draft', 'answer'].includes(e.kind || '')"
                              class="process-group-trigger old-process"
                              variant="ghost"
                              @click="open('evidence', e)"
                              ><CircleCheck />{{
                                e.kind === 'answer' ? '已思考 5 秒' : '已完成 6 项工具调用 · 共思考 9 秒'
                              }}<ChevronRight
                            /></B>
                            <ConversationMessage :text="bodyOf(e)" bot-history />
                            <B v-if="e.kind === 'long'" variant="ghost" size="sm" class="copy-path" @click="copy(path)"
                              ><Copy />复制路径</B
                            >
                            <div
                              v-if="
                                ['draft', 'same'].includes(e.kind || '') &&
                                (!reference || e.kind !== 'draft')
                              "
                              class="artifact"
                            >
                              <FileText class="document-type" />
                              <div>
                                <strong>{{ e.file === 'wiki/scope.md' ? 'Wiki 范围说明' : '模拟登录业务规格' }}</strong>
                                <small
                                  >{{ e.file === 'wiki/scope.md' ? 'scope.md' : 'v0.2 · 5 项验收条件' }} ·
                                  {{ e.kind === 'draft' ? '草稿预览' : '已回读' }}</small
                                >
                              </div>
                              <B variant="ghost" size="sm" @click="open('file', e)">查看正文<ChevronRight /></B>
                            </div>
                            <TurnChanges
                              v-if="e.hasConfigWrite || ['written','partial','team','changes','versions','previous','limits','stoppedFiles'].includes(e.kind || '')"
                              :key="resetSidebar + '-' + i"
                              :entry="e"
                              :latest="i === messages.length - 1"
                              :width="layout"
                              :reading="reading"
                              :typography="readingStyle"
                              @restrict="e.restricted = $event"
                            />
                            <div v-if="e.kind === 'team'" class="report">
                              <B
                                v-for="(part, j) in report"
                                :key="j"
                                variant="ghost"
                                @click="
                                  () => {
                                    details = j
                                    open('activity', e)
                                  }
                                "
                              >
                                <Face :id="j" /><strong>{{ part.name }}</strong>
                                <span class="member-project">{{ people[j].project }}</span>
                                <span class="spring" /><span :class="j === 0 ? 'ok' : j === 3 ? 'warn' : ''">{{
                                  part.status
                                }}</span
                                ><ChevronRight />
                              </B>
                            </div>
                            <div v-if="e.kind === 'permission'" class="permit">
                              <b>{{ people[e.who ?? 0].name }} · {{ e.project }}</b>
                              <span
                                >{{ e.file === wikiPath ? '修改' : '写入' }} <code>{{ e.file }}</code></span
                              >
                              <div class="preview-actions">
                                <B @click="approve(e, true)">允许本次写入</B
                                ><B variant="outline" @click="approve(e, false)">拒绝</B>
                              </div>
                            </div>
                            <div
                              v-if="
                                e.kind === 'choose' &&
                                !isBusy &&
                                !room.scope.locked &&
                                (room.multiple || room.scope.wrote !== room.scope.wikiDone)
                              "
                              class="preview-actions"
                            >
                              <B v-if="!room.scope.wrote" variant="outline" @click="prepare()"
                                ><FilePlus2 />写入登录规格</B
                              >
                              <B v-if="!room.scope.wikiDone" variant="outline" @click="prepare(wiki)"
                                ><BookOpen />同步 Wiki 范围</B
                              >
                            </div>
                            <div v-if="!['running', 'permission'].includes(e.kind || '')" class="bot-round-footer">
                              <div class="bot-round-actions">
                                <template v-if="reference">
                                  <B size="sm" class="bot-round-action-btn" variant="ghost" @click="open('evidence', e)"
                                    ><Workflow />查看追踪</B
                                  >
                                  <B size="sm" class="bot-round-action-btn" variant="ghost" @click="cite(content(e))"
                                    ><Quote />引用结论</B
                                  >
                                  <B
                                    size="sm"
                                    class="bot-round-action-btn bot-round-action-primary"
                                    variant="outline"
                                    @click="open('evidence', e)"
                                    ><CornerDownRight />查看结果</B
                                  >
                                  <B
                                    size="sm"
                                    class="bot-round-action-btn bot-round-action-muted"
                                    variant="ghost"
                                    @click="open('evidence', e)"
                                    ><ChevronDown />展开执行依据</B
                                  >
                                </template>
                                <template v-else>
                                  <B
                                    v-if="canPrepare(i)"
                                    size="sm"
                                    class="bot-round-action-btn advance"
                                    @click="prepare(pendingTarget)"
                                    ><SquarePen />准备写入</B
                                  >
                                  <B
                                    v-if="e.kind === 'unknown' && room.scope.locked"
                                    :disabled="room.busy"
                                    size="sm"
                                    class="bot-round-action-btn advance"
                                    @click="verify"
                                    ><FileSearch />核对原操作</B
                                  >
                                  <B
                                    v-if="
                                      e.kind === 'partial' && !room.scope.wikiDone && !isBusy && !typed.includes(wiki)
                                    "
                                    size="sm"
                                    class="bot-round-action-btn advance"
                                    @click="prepare(wiki)"
                                    >重试未完成部分</B
                                  >
                                  <B variant="ghost" size="sm" class="bot-round-action-btn" @click="open('evidence', e)"
                                    ><Workflow />{{ e.kind === 'answer' ? '查看权限依据' : '执行依据' }}</B
                                  >
                                  <B variant="ghost" size="sm" class="bot-round-action-btn" @click="cite(content(e))"
                                    ><Quote />引用结论</B
                                  >
                                  <B
                                    variant="ghost"
                                    size="icon-sm"
                                    class="bot-round-action-btn"
                                    title="复制答复"
                                    aria-label="复制答复"
                                    @click="copy(content(e))"
                                    ><Copy
                                  /></B>
                                </template>
                              </div>
                            </div>
                          </section>
                        </article>
                      </div>
                    </div>
                    <BotHistoryRail
                      v-if="stream && conversationList && messages.length > 1"
                      :key="current + scene"
                      :viewport="stream"
                      :list="conversationList"
                      :rounds="tasks"
                      :top-for="getTop"
                      :dsh-read-only="false"
                      @jump="(id) => jump(Number(id.slice(1)))"
                    />
                    <B
                      v-if="!nearEnd"
                      class="bot-latest-pill"
                      variant="outline"
                      size="icon"
                      aria-label="回到最新"
                      title="回到最新"
                      @click="toLatest"
                      ><ArrowDown
                    /></B>
                  </div>
                  <div class="bot-composer" v-if="activeScene" @keydown.enter.capture="guardRepeatedEnter">
                    <div class="composer-context">
                      <div v-if="delivered" class="bot-delivery-panel">
                        <div class="bot-delivery-panel-head">
                          <Label for="requirements" class="bot-delivery-panel-title">交付要求</Label>
                          <B size="icon-sm" variant="ghost" @click="toggleDelivery" aria-label="收起交付要求"><X /></B>
                        </div>
                        <Textarea
                          id="requirements"
                          v-model="draft.delivery"
                          rows="2"
                          placeholder="每行一项，例如回读文件并说明变更"
                        />
                      </div>
                      <div v-if="isChannel || typed || isBusy" class="preview-route">
                        <Popover v-if="isChannel" :open="pop === 'mention'" @update:open="setPop('mention', $event)">
                          <PopoverTrigger as-child><B variant="ghost" size="xs">@ 点名</B></PopoverTrigger>
                          <PopoverContent
                            align="start"
                            side="top"
                            class="review-menu small"
                            @close-auto-focus="preserveOutsideFocus"
                          >
                            <B v-for="id in tab.group" variant="ghost" :key="id" @click="pickMember(id)"
                              ><Face :id="id" :size="20" />{{ people[id].long }}</B
                            >
                          </PopoverContent>
                        </Popover>
                        <B
                          v-if="draft.mention >= 0"
                          :aria-label="'取消点名 ' + person.name"
                          size="xs"
                          variant="outline"
                          @click="draft.mention = -1"
                          >{{ isBusy ? '下轮 · ' : '' }}{{ person.name }}<X
                        /></B>
                        <span
                          v-if="typed || isBusy || draft.mention >= 0 || draft.source"
                          class="route"
                          role="status"
                          :class="{ warn: blocked || pending }"
                        >
                          <strong>{{ isBusy ? '本轮 · ' : '' }}{{ people[shownAssistant].name }}</strong> ·
                          {{ isBusy ? (latest?.project ?? people[shownAssistant].project) : project }} ·
                          {{
                            pending
                              ? '请在上方处理写入确认'
                              : room.busy
                                ? '执行中 · 下条消息保留为草稿'
                                : consent && draft.optIn
                                  ? '已选本次新建规格 · 发送时复核'
                                  : route
                          }}
                        </span>
                        <B
                          v-if="(blocked && !isBusy) || pending"
                          size="xs"
                          variant="link"
                          @click="pending ? bottom() : open('limit')"
                          >{{ pending ? '定位' : '查看限制' }}</B
                        >
                        <B
                          v-if="draft.onlyPreview && !isBusy"
                          variant="link"
                          size="xs"
                          @click="
                            () => {
                              draft.onlyPreview = false
                              focus()
                            }
                          "
                          >退出只读预览</B
                        >
                        <B
                          v-else-if="parent && !isBusy"
                          variant="link"
                          size="xs"
                          @click="
                            () => {
                              draft.asNew = true
                              focus()
                            }
                          "
                          >改为新问题</B
                        >
                        <B
                          v-else-if="draft.asNew && !isBusy"
                          variant="link"
                          size="xs"
                          @click="
                            () => {
                              draft.asNew = false
                              focus()
                            }
                          "
                          >恢复关联</B
                        >
                        <Popover
                          v-if="typed && isChannel && !isBusy"
                          :open="pop === 'project'"
                          @update:open="setPop('project', $event)"
                        >
                          <PopoverTrigger as-child
                            ><B variant="outline" size="xs" class="target-project" aria-label="本次接手工程"
                              >{{ sourceName }}<ChevronDown /></B
                          ></PopoverTrigger>
                          <PopoverContent
                            side="top"
                            align="end"
                            class="review-menu small"
                            @close-auto-focus="preserveOutsideFocus"
                          >
                            <B variant="ghost" v-for="item in projects" :key="item.id" @click="chooseSource(item.id)"
                              >{{ item.name }}<Check v-if="draft.source === item.id"
                            /></B>
                          </PopoverContent>
                        </Popover>
                        <Label class="consent" v-if="consent"
                          ><Checkbox aria-label="本次允许写入" v-model="draft.optIn" /><span
                            >允许本次写入 · Spec（demosdk-spec）仅新建 <code>{{ path }}</code></span
                          ></Label
                        >
                      </div>
                    </div>
                    <InputGroup
                      class="bot-input"
                      :data-has-reference="draft.quote ? true : undefined"
                      @focusin="revealRoute"
                    >
                      <div v-if="draft.quote || draft.attachment" class="ref-items" data-slot="input-group-addon">
                        <B
                          class="quote-chip"
                          v-if="draft.quote"
                          size="sm"
                          variant="ghost"
                          aria-label="移除引用"
                          title="移除引用"
                          @click="draft.quote = ''"
                          ><Quote /><span>{{ draft.quote }}</span
                          ><X
                        /></B>
                        <B
                          v-if="draft.attachment"
                          :aria-label="'移除附件 ' + draft.attachment"
                          size="sm"
                          variant="ghost"
                          @click="draft.attachment = ''"
                          ><Paperclip /><span>{{ draft.attachment }}</span
                          ><X
                        /></B>
                      </div>
                      <BotComposerInput
                        :key="current + scene"
                        :next-round="isBusy"
                        :text="draft.text"
                        :disabled="false"
                        :references="draft.references"
                        :assistants="isChannel ? assistants : []"
                        :channel="isChannel"
                        :skills="inputSkills"
                        :skills-loading="false"
                        skills-error=""
                        :placeholder="
                          isBusy
                            ? '准备下一轮任务，当前答复请在上方提交…'
                            : isChannel
                              ? '发送消息，@ 点名成员，$ 选择技能…'
                              : '向助手发送任务，可粘贴或拖入图片…'
                        "
                        @text="updateText"
                        @references="
                          (t, r) => {
                            draft.text = t
                            draft.references = r
                          }
                        "
                        @recipient="mentions"
                        @send="send"
                        @paste-files="open('files')"
                      />
                      <InputGroupAddon align="block-end" class="bot-composer-tools">
                        <div class="bot-composer-options">
                          <B
                            size="sm"
                            variant="ghost"
                            class="bot-tool-btn bot-image-add-btn"
                            aria-label="添加图片"
                            title="添加图片"
                            @click="open('files')"
                            ><Plus :size="15"
                          /></B>
                          <B
                            size="sm"
                            variant="ghost"
                            class="bot-tool-btn"
                            aria-label="交付要求"
                            title="交付要求"
                            :data-active="delivered || undefined"
                            @click="toggleDelivery"
                            ><ListChecks :size="13" /><span v-if="draft.delivery.trim()">{{
                              draft.delivery.trim().split('\n').length
                            }}</span></B
                          >
                          <B
                            size="sm"
                            variant="ghost"
                            class="bot-tool-btn"
                            aria-label="输入快捷键与更多操作"
                            title="输入快捷键与更多操作"
                            @click="open('shortcuts')"
                            ><Keyboard :size="13"
                          /></B>
                          <B
                            v-if="isChannel"
                            variant="ghost"
                            id="bot-run-settings-trigger"
                            class="bot-scope-pill"
                            title="运行设置"
                            @click="open('scope')"
                          >
                            <ShieldCheck :size="14" /><span class="full-scope"
                              >{{ project }} · {{ reference ? '' : '上限 '
                              }}{{ override ? '只读' : room.scope.limit }} ·
                              {{ override ? '本次指定' : '跟随助手' }}</span
                            ><span class="mini-scope">上限 {{ override ? '只读' : room.scope.limit }}</span
                            ><ChevronDown :size="12" />
                          </B>
                        </div>
                        <div class="bot-composer-actions">
                          <B
                            v-if="room.busy && isChannel"
                            size="icon"
                            variant="outline"
                            class="bot-send-btn bot-stop-btn"
                            aria-label="停止运行"
                            @click="$event.detail < 2 && stop()"
                            ><Square
                          /></B>
                          <B
                            v-else-if="!room.busy"
                            size="icon"
                            class="bot-send-btn"
                            :disabled="!typed || pending"
                            :aria-label="
                              blocked
                                ? '查看写入限制'
                                : intent === 'choose'
                                  ? '选择接续目标'
                                  : intent === 'prepare'
                                    ? '接续到草稿'
                                    : '发送任务'
                            "
                            @click="$event.detail < 2 && send()"
                            ><LockKeyhole v-if="blocked" /><ArrowUp v-else
                          /></B>
                        </div>
                      </InputGroupAddon>
                    </InputGroup>
                    <div class="bot-composer-runtime">
                      <span class="bot-runtime-status"
                        ><span class="bot-runtime-dot" data-state="ready" role="img" aria-label="已就绪" />
                        <span class="bot-runtime-label"
                          ><span>Pi · 直跑</span><span class="bot-runtime-sep">·</span>
                          <B
                            variant="ghost"
                            class="bot-runtime-model-btn"
                            @click="open('model')"
                            aria-label="本会话模型"
                            :title="model"
                            ><span class="min-w-0 truncate">{{ model }}</span
                            ><ChevronDown :size="12"
                          /></B>
                          <span class="bot-vision-pill">支持视觉</span><span class="bot-runtime-sep">·</span
                          ><span>G2 隔离浏览器</span>
                        </span>
                      </span>
                    </div>
                  </div>
                </section>
              </div>
            </div>
          </div>
        </div>
      </main>

      <div class="review-tools" aria-label="原型对照">
        <template v-if="!newReviewScene">
        <B
          size="xs"
          variant="ghost"
          title="当前 UI 组件与示例消息 · Alt + V 切换"
          :aria-pressed="reference"
          @click="!reference && toggleMode()"
          >现状</B
        >
        <B
          size="xs"
          variant="ghost"
          title="对话优化提案 · Alt + V 切换"
          :aria-pressed="!reference"
          @click="reference && toggleMode()"
          >优化</B
        >
        </template>
        <Popover :open="pop === 'scenario'" @update:open="setPop('scenario', $event)">
          <PopoverTrigger as-child
            ><B size="xs" variant="ghost" title="原型场景 · 本地模拟" aria-label="原型场景"
              ><Layers /><span>原型场景</span><ChevronDown /></B
          ></PopoverTrigger>
          <PopoverContent class="review-menu" side="top" align="start" @close-auto-focus="preserveOutsideFocus">
            <h3>原型场景</h3>
            <p>本地模拟 · 切换场景将重置草稿</p>
            <B
              v-for="s in scenarios"
              :key="s.id"
              variant="ghost"
              :class="{ chosen: s.id === scene }"
              @click="selectScene(s.id)"
            >
              <span
                >{{ s.label }}<small>{{ s.hint }}</small></span
              ><Check v-if="scene === s.id" />
            </B>
          </PopoverContent>
        </Popover>
        <B variant="ghost" size="icon-xs" aria-label="重置演示" title="重置演示" @click="resetDemo"><RotateCcw /></B>
      </div>
      <Dialog v-model:open="visible">
        <DialogContent
          class="panel preview-panel"
          :class="{ reader: modal === 'file' }"
          :data-reading="!reference || modal === 'settings' ? reading : undefined"
          :style="readingStyle"
          :show-close-button="false"
          @open-auto-focus="focusFirst"
          @close-auto-focus="focusBack"
        >
          <div class="panelhead">
            <DialogTitle>{{ titles[modal] }}</DialogTitle>
            <div class="spring" />
            <B class="icon" variant="ghost" aria-label="关闭" @click="visible = false"><X /></B>
          </div>
          <DialogDescription class="sr-only">本机交互演示，所有执行、用量和文件结果均为模拟。</DialogDescription>
          <div class="panelbody">
            <div v-if="manualCopy" class="manual-copy">
              <Label for="manual-copy">浏览器未允许自动复制。请按 ⌘C 或 Ctrl+C 复制选中内容。</Label>
              <Textarea
                id="manual-copy"
                readonly
                :model-value="manualCopy"
                rows="3"
                @focus="($event.target as HTMLTextAreaElement).select()"
              />
            </div>
            <template v-if="modal === 'overview'">
              <p>本地演示 · 仅展示本话题关联的成员与记录。</p>
              <B
                v-for="member in assistants"
                :key="member.id"
                variant="ghost"
                class="pick"
                @click="
                  () => {
                    visible = false
                    switchRoom(member.id)
                  }
                "
                ><Face :id="Number(member.id.slice(6))" /><span
                  >{{ member.settings.name }}<small>{{ brief(member.id) }}</small></span
                ></B
              >
            </template>
            <template v-else-if="modal === 'file'">
              <p class="notice">
                  {{ selected.kind === 'draft' ? '生成时为预览草稿 · 当轮未写入' : '本轮文件回读快照' }}
                </p>
                <Document v-if="!isFile" @copy="copy" />
                <article v-else class="prose">
                  <h2>范围说明</h2>
                  <p>模拟登录，包括会话保持和退出。</p>
                  <code>{{ wikiPath }}</code>
                  <B variant="ghost" size="sm" @click="copy(wikiPath)"><Copy />复制路径</B>
                </article>
            </template>
            <template v-else-if="modal === 'evidence'">
              <strong>{{ selected.title }} · {{ selected.time }}</strong>
              <p class="evidence-summary">
                {{ people[selected.who ?? 0].long }} · {{ projectAt(selected) }} · Pi
                ·
                {{ selected.kind === 'limits' ? '当轮权限 ' : '' }}{{ accessAt(selected) }}
              </p>
              <p v-if="selected.model">模型 · {{ selected.model }}</p>
              <div class="details">
                <p v-for="(step, i) in proof(selected)" :key="step">
                  <span>{{ i + 1 }}</span>{{ step }}
                </p>
              </div>
              <p>这里展示当轮记录。当前设置的改变不会改写历史结果。</p>
            </template>
            <template v-else-if="modal === 'model'">
              <p>
                {{
                  isBusy
                    ? '本轮结束后可切换模型。'
                    : '只切换当前话题的演示模型。已输入的草稿会保留，写入许可需重新核对。'
                }}
              </p>
              <B
                v-for="item in models"
                :key="item"
                variant="ghost"
                class="pick"
                :disabled="isBusy"
                :aria-pressed="model === item"
                @click="changeModel(item)"
              >
                <span>{{ item }}</span><Check v-if="model === item" />
              </B>
              <p class="model-note">仅在本页模拟，未连接模型服务。</p>
            </template>
            <template v-else-if="modal === 'scope'">
              <div class="infohead">
                <Face :id="receiver" /><strong>{{ person.long }}</strong>
              </div>
              <dl>
                <dt>所属工程</dt>
                <dd>{{ project }}</dd>
                <dt>权限上限</dt>
                <dd>{{ override ? '只读' : room.scope.limit }}</dd>
                <dt>本次处理</dt>
                <dd>{{ typed ? route : '输入后预览' }}</dd>
                <dt>模型</dt>
                <dd>{{ model }}</dd>
                <dt>运行方式</dt>
                <dd>Pi · 直跑</dd>
                <dt>浏览器</dt>
                <dd>G2 隔离浏览器</dd>
              </dl>
              <p>工程权限与浏览器权限分别核对。澄清、查询和只读补充不会修改文件。</p>
            </template>
            <template v-else-if="modal === 'members'">
              <p>选择本条消息的接手助手。提及某位成员不会立即发送任务。</p>
              <B v-for="id in tab.group" :key="id" variant="ghost" class="pick" @click="pickMember(id)"
                ><Face :id="id" /><span
                  >{{ people[id].long }}<small>{{ people[id].project }}</small></span
                ><Check v-if="receiver === id"
              /></B>
            </template>
            <template v-else-if="modal === 'revoked' || modal === 'limit'">
              <p class="notice warn">
                {{ modal === 'revoked' ? '发送时权限已收紧为只读。请求未发出，原草稿已保留。' : reason }}
              </p>
              <p v-if="request.problem || concurrent || unresolved">请求未发出，草稿已保留。请先核对目标和状态。</p>
              <p v-else>没有文件变更。可以取消并继续编辑，或准备只读预览。预览仍需手动发送。</p>
            </template>
            <template v-else-if="modal === 'merge' || modal === 'choose'">
              <template v-if="modal === 'merge'"
                ><p>
                  {{
                    receiver === 0 ? '由 Spec 接手。' : '接手人将从' + person.name + '改为 Spec。'
                  }}保留当前引用、附件和交付要求。取消可保留原选择。
                </p>
                <blockquote>{{ queued }}</blockquote>
                <p v-if="latest?.retry && latest.q === queued">
                  重新准备时会补回原请求中缺少的资料和交付要求。写入许可需重新确认。
                </p></template
              >
              <template v-else
                ><p>两项工作都在等待确认。选择仅准备对应的草稿。</p>
                <B
                  class="pick"
                  variant="ghost"
                  v-for="(action, j) in [write, wiki]"
                  :key="action"
                  @click="prepare(action)"
                  >{{ j ? '同步 Wiki 范围' : '写入登录规格' }}<ChevronRight /></B
              ></template>
            </template>
            <template v-else-if="modal === 'activity'">
              <div class="infohead">
                <Face :id="details" /><b>{{ report[details].name }} · {{ report[details].status }}</b>
              </div>
              <p>{{ people[details].project }}</p>
              <p>{{ report[details].desc }}</p>
            </template>
            <template v-else-if="modal === 'settings'">
              <section class="reading-settings" aria-labelledby="reading-heading">
                <div class="reading-head">
                  <h3 id="reading-heading">对话排版</h3>
                  <span>字号 / 行高（px）</span>
                </div>
                <RadioGroup
                  v-model="reading"
                  class="reading-options"
                  orientation="horizontal"
                  aria-labelledby="reading-heading"
                >
                  <Label
                    v-for="mode in readingModes"
                    :key="mode.id"
                    :for="'reading-' + mode.id"
                    class="reading-choice"
                    :data-checked="reading === mode.id"
                  >
                    <RadioGroupItem
                      :id="'reading-' + mode.id"
                      :value="mode.id"
                      :aria-label="mode.name"
                      @focus="
                        (event: FocusEvent) => {
                          if ((event.currentTarget as HTMLElement).matches(':focus-visible')) reading = mode.id
                        }
                      "
                    />
                    <span>{{ mode.name }}</span>
                    <small>{{ mode.size }} / {{ mode.line }}</small>
                  </Label>
                </RadioGroup>
                <div class="reading-sample" aria-label="排版预览">
                  <div class="sample-who">
                    <Face :id="0" :size="22" /><strong>Spec 需求与规格助手</strong><span>19:35</span>
                  </div>
                  <p>
                    上一条「确认」按<strong>只读澄清</strong>处理，未写入文件。核对
                    <code>wiki/scope.md</code> 后可以继续。
                  </p>
                </div>
                <p class="reading-note">
                  {{
                    reference
                      ? '当前在「现状」对照中，切回「优化」即可查看所选排版。'
                      : '单聊、频道和文档预览同步生效。左栏列表密度单独设置。'
                  }}
                </p>
              </section>
            </template>
            <template v-else-if="modal === 'usage'"
              ><p>
                {{
                  !hasUsage ? '当前模型暂无有效用量。' : '本次模型调用使用了 32,152 / 1,048,000 个上下文单位，约 3%。'
                }}
              </p>
              <p>切换模型后等待新用量，不复用其他模型的历史数字。</p></template
            >
            <template v-else-if="modal === 'shortcuts'"
              ><dl>
                <dt>发送</dt>
                <dd>Enter</dd>
                <dt>换行</dt>
                <dd>Shift + Enter</dd>
                <dt>查找消息</dt>
                <dd>⌘ K / Ctrl K</dd>
                <dt>点名助手</dt>
                <dd>@</dd>
                <dt>选择技能</dt>
                <dd>$</dd>
                <dt>关闭浮层</dt>
                <dd>Esc</dd>
              </dl></template
            >
            <template v-else-if="modal === 'files'"
              ><p>选择演示图片，仅在本页模拟引用</p>
              <B
                class="pick"
                variant="ghost"
                v-for="v in ['登录页截图.png', '验收流程图.png']"
                :key="v"
                @click="
                  () => {
                    draft.text = draft.text.replace(/\$$/, '')
                    draft.attachment = v
                    visible = false
                    focus()
                  }
                "
                ><FileText />{{ v }}</B
              >
            </template>
            <template v-else-if="modal === 'search'">
              <Input id="find-in-topic" aria-label="查找内容" placeholder="输入关键词" v-model="search" />
              <template v-for="(m, i) in messages" :key="i"
                ><B class="pick" v-if="lookup(m).includes(search)" variant="ghost" @click="locate(i)">{{
                  m.q || m.text
                }}</B></template
              >
              <p v-if="!messages.some((m) => lookup(m).includes(search))">没有匹配的消息</p>
            </template>
          </div>
          <div class="panelend" v-if="['merge', 'revoked', 'limit'].includes(modal)">
            <B variant="outline" @click="visible = false">取消</B>
            <B v-if="modal === 'merge'" @click="applyDraft(queued)">追加到草稿</B>
            <B
              v-else-if="!unresolved && !request.problem && !concurrent"
              @click="
                () => {
                  draft.onlyPreview = true
                  visible = false
                  focus()
                }
              "
              >改为只读预览</B
            >
            <B
              v-else-if="unresolved && !request.problem"
              @click="
                () => {
                  visible = false
                  verify()
                }
              "
              >核对原操作</B
            >
          </div>
        </DialogContent>
      </Dialog>
      <div v-if="announce" role="status" class="demo-toast">{{ announce }}</div>
    </div>
  </TooltipProvider>
</template>
