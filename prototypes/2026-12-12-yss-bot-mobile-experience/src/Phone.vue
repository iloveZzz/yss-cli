<script setup lang="ts">
import { ref, computed, reactive, nextTick, onUnmounted, watch } from 'vue'
import {
  LockKeyhole,
  ChevronRight,
  ChevronLeft,
  FileDiff,
  ShieldCheck,
  ScanFace,
  Square,
  OctagonAlert,
  CheckCircle2,
  ShieldMinus,
  Clock3,
  Files,
  AppWindow,
  Timer,
  WifiOff,
  ArrowRight,
  Layers,
  CircleAlert,
  Fingerprint,
  Ellipsis,
  RotateCcw,
  ArrowUp,
  Check,
  ListPlus,
  CornerUpRight,
  Moon,
  Sun,
} from '@lucide/vue'
import { cancelGlide, captureReview, enter, glide, move, openCard } from '@mobile/motion'
import { attachEdgeSpring } from '@mobile/edgeSpring'
import HostScope from './HostScope.vue'
import InboxList from './InboxList.vue'
import HostDirectory from './HostDirectory.vue'
import DecisionReceipt from '@mobile/DecisionReceipt.vue'
import ApprovalCard from './ApprovalCard.vue'
import ApprovalSteps from './ApprovalSteps.vue'
import ConversationHistory from './ConversationHistory.vue'
import NavigationBar from '@mobile/NavigationBar.vue'
import SheetHeading from './SheetHeading.vue'
import FeltAvatar from './FeltAvatar.vue'
import HostList from './HostList.vue'
import AppMark from '@mobile/AppMark.vue'
import MotionControl from './MotionControl.vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Dialog, DialogDescription, DialogContent } from '@/components/ui/dialog'
import { seed, type Host, type Task, type Phase } from './model'
const props = defineProps<{
  scene: string
  scenes: string[][]
  night: boolean
  system: boolean
  reduced: boolean
}>()
const emit = defineEmits<{ select: [id: string]; theme: []; motion: [] }>()
const { hosts, tasks } = reactive(seed(props.scene))
const live = computed(() => hosts.filter((h) => h.paired))
const host = (id: string) => hosts.find((h) => h.id === id)!
const label = (id: string) => host(id).name + ' · ' + id
const state = (h: Host) => (!h.online ? '离线' : h.stalled ? '停滞' : '在线')
const nav = ['收件箱', '助手与交付', '指挥舱', '主机与安全']
const scene = props.scene
const tab = ref(scene === 'inbox' ? 0 : scene === 'delivery' ? 1 : scene === 'hosts' ? 3 : 2)
const selected = ref(
  tab.value !== 2
    ? ''
    : scene === 'offline'
      ? 'linux'
      : ['unknown', 'stalled', 'handoff'].includes(scene)
        ? 'sync'
        : 'order',
)
const task = computed(() => tasks.find((t) => t.id === selected.value)!)
const h = computed(() => host(task.value.host))
const scope = ref('')
const cached = computed(() => live.value.filter((a) => !a.online && (!scope.value || a.id === scope.value)))
const inScope = (id: string) => host(id).paired && (!scope.value || scope.value === id)
const filtered = computed(() => tasks.filter((t) => inScope(t.host)))
const pending = (t: Task) => ['write', 'gui', 'handoff', 'unknown'].includes(t.phase)
const count = computed(() => tasks.filter((t) => host(t.host).paired && pending(t)).length)
const others = computed(() =>
  live.value
    .filter((h) => h.id !== scope.value && h.online && !h.stalled)
    .map((h) => ({ id: h.id, count: tasks.filter((t) => t.host === h.id && pending(t)).length }))
    .filter((h) => h.count),
)
const groups = computed(() => [
  filtered.value.filter(pending),
  filtered.value.filter((t) => t.phase === 'running'),
  filtered.value.filter((t) => ['idle', 'done'].includes(t.phase)),
])
const fromInbox = ref(scene === 'approval' || scene === 'conflict')
const next = computed(() =>
  fromInbox.value && task.value?.decision
    ? groups.value[0].find(
        (t) => t.id !== selected.value && t.phase !== 'unknown' && host(t.host).online && !host(t.host).stalled,
      )
    : undefined,
)
const approval = computed(() => ['write', 'gui'].includes(task.value.phase))
const decisionWarning = computed(
  () => task.value.decision?.includes('未生效') || task.value.decision?.includes('失效'),
)
const active = computed(() => approval.value || ['running', 'handoff'].includes(task.value.phase))
const captions: Record<Phase, string> = {
  write: '写入审批',
  gui: '前台操作',
  running: '运行中',
  idle: '空闲',
  unknown: '结果核对中',
  done: '已结束',
  handoff: '人工接管',
}
const now = ref(Date.now()),
  timer = setInterval(() => (now.value = Date.now()), 1000)
onUnmounted(() => clearInterval(timer))
function remaining(a: Host) {
  const sec = Math.max(0, Math.min(600, Math.ceil((a.until - now.value) / 1000)))
  return sec ? String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0') : ''
}
const clocks = computed(() => live.value.filter((x) => remaining(x)))
const page = ref<HTMLElement>(),
  previous = ref(0)
const scroll = [0, 0, 0, 0]
let anchor: { id: string; top: number } | undefined
function savePosition() {
  const el = page.value
  if (!el) return
  scroll[tab.value] = el.scrollTop
  if (tab.value === 0) {
    const y = el.getBoundingClientRect().top
    const card = [...el.querySelectorAll<HTMLElement>('[data-card]')].find(
      (c) => c.getBoundingClientRect().bottom > y,
    )
    anchor = card ? { id: card.dataset.card!, top: card.getBoundingClientRect().top - y } : undefined
  }
}
function restore(n: number) {
  nextTick(() => {
    const el = page.value
    if (!el || tab.value !== n) return
    el.scrollTop = n === 2 ? 0 : scroll[n]
    if (n === 0 && anchor && groups.value[0].some((t) => t.id === anchor!.id)) {
      const card = el.querySelector<HTMLElement>('[data-card="' + anchor.id + '"]')
      if (card) el.scrollTop += card.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.top
    }
  })
}
const query = ref(''),
  engineering = ref(scene === 'delivery'),
  modal = ref(''),
  leaving = ref(false),
  target = ref(''),
  message = ref('')
watch(
  [page, () => props.reduced, () => !!modal.value, tab, selected, scope],
  ([view, reduced, covered], _, cleanup) => {
    if (!view || reduced || covered) return
    const detach = attachEdgeSpring(view)
    if (detach) cleanup(detach)
  },
  { flush: 'post' },
)
const chosen = computed(() => hosts.find((x) => x.id === target.value))
const mode = ref('本轮补充'),
  queued = ref(''),
  edit = ref(-1),
  bad = ref(''),
  locked = ref(false)
const showLatest = ref(false)
const expandedHosts = computed(() => clocks.value.filter((x) => tab.value !== 2 || x.id === task.value?.host))
const availablePair = computed(() => hosts.find((x) => !x.paired))
function revealScope() {
  if (!approval.value) return
  cancelGlide(page.value)
  const finishMotion = captureReview(page.value)
  task.value.read = !task.value.read
  nextTick(() => {
    const view = page.value
    if (!view) return
    // 尽量完整显示原卡，小屏优先让差异进入视口。
    const review = view.querySelector('.review.reading')
    const top = review
      ? review.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop
      : 0
    const overflow = (review?.clientHeight ?? 0) - view.clientHeight
    finishMotion?.()
    glide(view, top + overflow <= 0 ? 0 : top + Math.max(0, overflow))
  })
}
function readHistory(opened: boolean) {
  nextTick(() => {
    const view = page.value
    const history = view?.querySelector('.history-fold')
    if (view && history) {
      const top = history.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop
      glide(view, opened ? top : 0, opened ? 285 : 205)
    }
  })
}
function returnToTop() {
  if (page.value) glide(page.value, 0)
}
const unconsumed = reactive<Record<string, string[]>>({})
function position(y = 0) {
  cancelGlide(page.value)
  nextTick(() => {
    if (page.value) page.value.scrollTop = y
  })
}
function go(n: number, action: 'tab' | 'open' | 'back' = 'tab') {
  if (tab.value === n) {
    returnToTop()
    return
  }
  const direction = n > tab.value ? 1 : -1
  cancelGlide(page.value)
  savePosition()
  if (n === 2 && tab.value !== 2) previous.value = tab.value
  tab.value = n
  message.value = ''
  mode.value = '本轮补充'
  showLatest.value = false
  restore(n)
  if (action !== 'open')
    nextTick(() => {
      const view = page.value
      if (!view || tab.value !== n) return
      enter(view, action === 'back' ? -28 : direction * 16)
      if (n !== 2) enter(view.closest('.phone')?.querySelector('.page-title h2') ?? null, direction * 8)
    })
}
function open(t: Task, source?: DOMRect) {
  if (!host(t.host).paired) return
  const viaNext = tab.value === 2 && !!task.value
  if (tab.value !== 2) fromInbox.value = tab.value === 0
  else if (!task.value) {
    previous.value = 2
    fromInbox.value = false
    savePosition()
  }
  selected.value = t.id
  if (tab.value === 2) {
    message.value = ''
    mode.value = '本轮补充'
    showLatest.value = false
    position()
  } else go(2, 'open')
  nextTick(() => {
    const view = page.value
    if (!view || task.value?.id !== t.id || tab.value !== 2) return
    if (viaNext) enter(view, 32, 0, 240)
    else openCard(view, source)
  })
}
function back() {
  if (previous.value !== 2) {
    go(previous.value, 'back')
    return
  }
  selected.value = ''
  message.value = ''
  showLatest.value = false
  position(scroll[2])
  nextTick(() => enter(page.value ?? null, -28))
}
function filter(id: string) {
  if (scope.value === id) return
  scope.value = id
  nextTick(() => enter(page.value ?? null, 0, 7, 185))
  scroll[0] = scroll[1] = 0
  anchor = undefined
  fromInbox.value = false
  message.value = ''
  position()
}
let trigger: HTMLElement | null = null
let focusRecord = 0
function pop(title: string, id = task.value?.host || '') {
  if (leaving.value) return
  if (!modal.value) trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  modal.value = title
  target.value = id
  bad.value = ''
}
function restoreFocus(event: Event) {
  event.preventDefault()
  if (leaving.value) close()
  const returnTo = trigger
  trigger = null
  nextTick(() => {
    if (modal.value) return
    const fallback =
      document.querySelector<HTMLElement>('.privacy button, .phone>.notice, .receipt') || page.value
    const record = focusRecord && document.getElementById('delivery-' + focusRecord)
    focusRecord = 0
    const el = record || (returnTo?.isConnected && !returnTo.matches(':disabled') ? returnTo : fallback)
    el?.focus({ preventScroll: true })
  })
}
function close() {
  leaving.value = false
  modal.value = ''
  bad.value = ''
  queued.value = ''
  edit.value = -1
}
function dismiss() {
  if (modal.value === '核对交付范围') {
    modal.value = '新建工程交付'
    return
  }
  // 只有取消时才保留退出中的面板。提交、锁定和解绑立即移除旧内容。
  leaving.value = true
}
function canWrite(a: Host) {
  return !locked.value && a.paired && a.online && !a.stalled
}
function recordDecision(t: Task, text: string) {
  t.reviewedAtDecision = t.read
  t.decision = text
  t.decisionTime = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  message.value = ''
}
function lock() {
  cancelGlide(page.value)
  hosts.forEach((a) => (a.until = 0))
  close()
  locked.value = true
  nextTick(() => document.querySelector<HTMLElement>('.privacy button')?.focus())
}
function onVisibility() {
  if (document.hidden) lock()
}
document.addEventListener('visibilitychange', onVisibility)
onUnmounted(() => document.removeEventListener('visibilitychange', onVisibility))
function answer(allow: boolean) {
  const t = task.value,
    gui = t.phase === 'gui'
  if (!approval.value || !canWrite(h.value)) return
  if (allow && (!t.read || (gui ? !h.value.trusted : !t.changes?.length))) return
  if (allow && (gui || h.value.until <= Date.now()) && modal.value !== '核验身份') {
    pop('核验身份')
    return
  }
  if (!gui && allow && modal.value === '核验身份') {
    now.value = Date.now()
    h.value.until = now.value + 600000
  }
  const conflict = scene === 'conflict' && t.id === 'order'
  recordDecision(
    t,
    conflict
      ? allow
        ? '桌面端已批准，本次决定相同'
        : '你的拒绝未生效，桌面端已先批准'
      : allow
        ? gui
          ? '本机已批准本次前台操作'
          : '本机已批准本轮写入'
        : '本机已拒绝本次申请',
  )
  t.phase = gui && !allow && !conflict ? 'done' : 'running'
  t.desc =
    t.phase === 'done' ? '本次操作已中止。' : allow || conflict ? '助手正在继续执行。' : '助手将继续只读分析。'
  if (t.phase === 'done') holdQueue(t)
  nextTick(() => {
    const view = page.value
    if (!view || task.value !== t || decisionWarning.value) return
    const receipt = view.querySelector('.resolved')
    enter(receipt, 0, 13, 245)
    if (allow && !conflict) {
      const stamp = receipt?.querySelector('.stamp')
      move(
        stamp ?? null,
        [
          { transform: 'scale(.76)', opacity: 0.25 },
          { transform: 'scale(1.06)', opacity: 1, offset: 0.63 },
          { transform: 'none', opacity: 1 },
        ],
        320,
        65,
      )
      const check = stamp?.querySelector('path')
      if (check) {
        const length = String(check.getTotalLength())
        move(
          check,
          [
            { strokeDasharray: length, strokeDashoffset: length },
            { strokeDasharray: length, strokeDashoffset: '0' },
          ],
          205,
          145,
        )
      }
    }
    enter(view.closest('.phone')?.querySelector('.composer') ?? null, 0, 8)
  })
  t.read = false
  close()
  position()
}
function holdQueue(t: Task) {
  t.queue.forEach((q) => (q.held = true))
}
function finish(text: string) {
  const t = task.value
  if (!active.value || !h.value.online || !h.value.paired || locked.value) return
  holdQueue(t)
  message.value = ''
  const pendingNotes = unconsumed[t.id] || []
  if (pendingNotes.length) {
    t.draft = [...pendingNotes, t.draft].filter(Boolean).join('\n')
    delete unconsumed[t.id]
    text += '，未消费的补充已退回草稿'
  }
  if (approval.value) recordDecision(t, '急停后原审批已失效')
  t.phase = 'done'
  t.receipt = text
  t.desc = '本轮已结束。'
  close()
  position()
}
function prepare(kind: string, i = -1) {
  edit.value = i
  queued.value = i >= 0 ? task.value.queue[i].text : kind === '中止改向' ? task.value.draft : ''
  pop(kind)
}
function enqueue() {
  const t = task.value
  if (!canWrite(h.value)) return
  if (!queued.value.trim() || queued.value.length > 2000) {
    bad.value = '请输入 1 至 2000 字'
    return
  }
  if (edit.value < 0 && t.queue.length >= 5) {
    bad.value = '队列已满，请先撤回一条。'
    return
  }
  if (edit.value >= 0) t.queue[edit.value].text = queued.value
  else t.queue.push({ text: queued.value, held: false })
  close()
  message.value = '已保存排队项'
  position()
}
function redirect(fail = false) {
  if (
    !queued.value.trim() ||
    queued.value.length > 2000 ||
    !canWrite(h.value) ||
    !active.value ||
    task.value.phase === 'handoff'
  )
    return
  const t = task.value
  const converting = edit.value >= 0
  if (converting) t.queue.splice(edit.value, 1)
  holdQueue(t)
  if (approval.value) recordDecision(t, '旧轮已停止，原审批已失效')
  message.value = ''
  const prior = unconsumed[t.id] || []
  delete unconsumed[t.id]
  t.phase = fail ? 'idle' : 'running'
  t.read = false
  t.receipt = fail ? '旧轮已停止，新轮因检出变更未启动，指令已保留。' : '已停止旧轮并开始新轮'
  if (fail) {
    if (converting && t.draft) t.savedDraft = t.draft
    t.draft = queued.value
  } else {
    t.log.push(queued.value)
    if (!converting) t.draft = ''
    if (t.handler) t.handler = mention(queued.value) || t.handler
  }
  if (prior.length) {
    t.draft = [...prior, t.draft].filter(Boolean).join('\n')
    t.receipt += ' · 未消费的补充已退回草稿'
  }
  t.desc = fail ? '请核对工程后再手动发送。' : '正在按新指令执行。'
  close()
  mode.value = '本轮补充'
  position()
}
function mention(text: string) {
  return text.match(/@([^\s@]+)/u)?.[1]
}
function startRound(t: Task, text: string) {
  t.log.push(text)
  t.receipt = '任务已受理'
  t.phase = 'running'
  t.desc = '正在处理本次指令。'
  if (t.handler) t.handler = mention(text) || '后端研发'
  message.value = ''
  position()
}
function confirmPending(index?: number) {
  const t = task.value
  if (!canWrite(h.value) || t.fullAccess || !['idle', 'done'].includes(t.phase)) return
  if (index === undefined && t.retry) {
    startRound(t, t.retry)
    t.retry = ''
  } else if (index !== undefined && t.queue[index]?.held) {
    startRound(t, t.queue.splice(index, 1)[0].text)
  }
}
function send() {
  const t = task.value,
    text = t.draft.trim()
  if (!text || !canWrite(h.value) || pending(t) || t.fullAccess || t.retry) return
  if (t.phase === 'running' && mode.value === '中止改向') {
    prepare('中止改向')
    return
  }
  if (t.phase === 'running' && (t.dsh || mode.value === '下轮排队')) {
    if (t.queue.length >= 5 || text.length > 2000) {
      message.value = '队列已满或超过 2000 字，原文保留。'
      return
    }
    t.queue.push({ text, held: false })
    message.value = t.dsh && mode.value === '本轮补充' ? '本轮不支持补充，已转入下轮队列。' : '已排到下轮。'
  } else if (t.phase === 'running') {
    if (t.handler && [...text.matchAll(/@([^\s@]+)/gu)].some((m) => m[1] !== t.handler)) {
      message.value = '轮中不能切换接手助手，请改用排队或中止改向。'
      return
    }
    if (text.length > 2000) {
      message.value = '本轮补充最多 2000 字，已保留原稿。'
      return
    }
    ;(unconsumed[t.id] ??= []).push(text)
    t.log.push(text)
    t.receipt = '已送达，等待助手读取'
    message.value = ''
  } else startRound(t, text)
  t.draft = t.savedDraft || ''
  t.savedDraft = ''
  t.recovery = false
  position()
}
function reconcile(ok: boolean) {
  const t = task.value
  if (t.phase !== 'unknown' || !canWrite(h.value)) return
  t.phase = ok ? 'running' : 'idle'
  t.receipt = ok ? '原请求已受理，未重复发送。' : '主机确认未受理，可核对后手动重试。'
  if (!ok) t.retry = t.desc
  else t.log.push(t.desc)
  t.desc = ok ? '助手正在处理原任务。' : '未启动新任务。'
  position()
}
function toggle(a: Host) {
  a.online = !a.online
  if (a.online) tasks.filter((t) => t.host === a.id && t.draft).forEach((t) => (t.recovery = true))
  message.value = label(a.id) + (a.online ? ' 已重新在线' : ' 已离线')
}
function remove() {
  const a = chosen.value!
  a.paired = false
  a.until = 0
  created.value = created.value.filter((x) => x.host !== a.id)
  queued.value = ''
  query.value = ''
  for (let i = tasks.length - 1; i >= 0; i--)
    if (tasks[i].host === a.id) {
      delete unconsumed[tasks[i].id]
      tasks.splice(i, 1)
    }
  if (scope.value === a.id) scope.value = ''
  if (!tasks.some((t) => t.id === selected.value)) selected.value = ''
  anchor = undefined
  scroll[0] = scroll[1] = 0
  fromInbox.value = false
  target.value = ''
  close()
  go(live.value.length ? 0 : 3)
  message.value = a.online ? '已解绑，主机已释放名额。' : '仅已清除本机数据，请回主机清理名额。'
}
function pair() {
  const a = hosts.find((x) => !x.paired)
  if (!a) return
  Object.assign(a, { paired: true, online: true, trusted: false, stalled: false })
  close()
  message.value = label(a.id) + ' 已配对，默认普通权限。'
}
const directory = computed(() => live.value.filter((a) => inScope(a.id)))
const assistants = ['后端研发', '前端验收', '订单协作频道']
let conversationNo = 0
function create(a: Host, bot: string) {
  const t: Task = {
    id: 'new' + String(++conversationNo),
    host: a.id,
    title: bot + ' · 新会话',
    project: '订单服务',
    bot,
    phase: 'idle',
    desc: a.trusted ? '会话已创建，等待输入。' : '默认直接执行已降为先询问，等待输入。',
    time: '刚刚',
    receipt: '',
    draft: '',
    queue: [],
    log: [],
    read: false,
    dsh: bot === '前端验收',
    recovery: false,
  }
  if (!canWrite(a)) return
  if (bot === '订单协作频道') t.handler = '后端研发'
  tasks.unshift(t)
  open(t)
}
const version = ref(3)
const delivery = reactive({ spec: false, ac: false, owner: false, edit: false, output: '防重实现与回归结果' })
const reaction = ref<{ kind: 'reply' | 'waiting' | 'complete'; key: string }>()
watch(
  () => [task.value?.id, task.value?.phase, task.value?.log.length] as const,
  ([id, state, count], [prev, phase, oldCount]) => {
    if (!task.value || locked.value || tab.value !== 2 || document.hidden) return
    const completed =
      prev === id && phase === 'running' && state === 'done' && task.value.receipt?.startsWith('任务执行完成')
    const kind = completed
      ? 'complete'
      : approval.value && (prev !== id || phase !== state)
        ? 'waiting'
        : prev === id && count > oldCount && count % 2 === 0
          ? 'reply'
          : undefined
    if (kind) reaction.value = { kind, key: [id, state, count].join('-') }
  },
)
const created = ref<
  { id: number; host: string; version: number; edit: boolean; status: string; output: string }[]
>([])
let deliveryNo = 0
const expandedDelivery = ref(0)
const activeDelivery = ref(0)
const record = computed(() => created.value.find((x) => x.id === activeDelivery.value))
function start(a: Host) {
  activeDelivery.value = 0
  Object.assign(delivery, { spec: false, ac: false, owner: false, edit: false, output: '防重实现与回归结果' })
  pop('新建工程交付', a.id)
}
function resume(id: number) {
  const x = created.value.find((r) => r.id === id)
  if (!x) return
  const machine = host(x.host)
  if (!canWrite(machine) || !machine.trusted) {
    message.value = '连接或权限已变化，请重新核对。'
    return
  }
  activeDelivery.value = id
  if (x.status === '已受理' || x.status === '执行中') {
    x.status = x.status === '已受理' ? '执行中' : '已完成'
    return
  }
  if (x.version !== version.value && x.status !== '派发待核对') {
    message.value = '采用版本已变化，请重新新建交付。'
    return
  }
  pop(x.status === '派发待核对' ? '核对派发结果' : '派发预览', x.host)
}
function issue() {
  const a = chosen.value
  if (
    !a ||
    !a.trusted ||
    !canWrite(a) ||
    a.id === '7B12' ||
    !delivery.spec ||
    !delivery.ac ||
    !delivery.owner ||
    !delivery.output.trim()
  )
    return
  activeDelivery.value = ++deliveryNo
  created.value.unshift({
    id: activeDelivery.value,
    host: a.id,
    version: version.value,
    status: '草稿已保存',
    edit: delivery.edit,
    output: delivery.output.trim(),
  })
  expandedDelivery.value = activeDelivery.value
  modal.value = '派发预览'
}
function advance(status: string, stay = false) {
  const r = record.value
  if (!r || !chosen.value || !canWrite(chosen.value) || !chosen.value.trusted || r.host !== chosen.value.id)
    return
  r.status = status
  if (stay) return
  focusRecord = r.id
  close()
  nextTick(() => document.getElementById('delivery-' + r.id)?.scrollIntoView({ block: 'nearest' }))
}
function openDirectory() {
  engineering.value = false
  go(1)
}
function revokeTrust() {
  h.value.trusted = false
  close()
  message.value = '主机已撤销 L3，本次未批准。普通连接保留。'
}
function declineUnpair() {
  message.value = '主机拒绝解绑，配对与草稿已保留。'
  close()
}
function resetChoices() {
  bad.value = ''
  delivery.ac = false
  delivery.owner = false
  delivery.edit = false
}
function updateVersion() {
  delivery.spec = false
  resetChoices()
  modal.value = '新建工程交付'
  bad.value = '规格已更新，请重新核对版本和范围。'
  version.value++
}
</script>
<template>
  <div class="phone" :class="{ cockpit: tab === 2 && task && !locked }">
    <div v-if="locked" class="privacy stack">
      <AppMark />
      <h2>应用已锁定</h2>
      <p>所有主机的审批授权窗口均已关闭。</p>
      <Button @click="locked = false"><ScanFace />模拟解锁</Button>
    </div>
    <template v-else>
      <header>
        <div class="row cockpit-bar" v-if="tab === 2 && task">
          <Button variant="ghost" class="icon orb" aria-label="返回来源" @click="back"><ChevronLeft /></Button>
          <FeltAvatar :event="reaction" :host="task.host" :bot="task.bot" />
          <div class="grow">
            <h2 class="clip" :title="task.title">{{ showLatest ? task.title : task.bot }}</h2>
            <small
              >{{ h.id }} · {{ task.dsh ? 'DSH' : 'Pi' }} · {{ task.fullAccess ? '直接执行' : '先询问' }}</small
            >
          </div>
          <Button v-if="active && h.online" variant="destructive" class="stop" @click="finish('主机已确认急停')"
            ><Square />急停</Button
          >
          <Button variant="ghost" class="icon orb" aria-label="会话工具" @click="pop('会话工具')"
            ><Ellipsis
          /></Button>
        </div>
        <div v-else class="row page-title">
          <h2 class="grow">{{ nav[tab] }}</h2>
          <Button variant="ghost" class="icon orb" aria-label="锁定应用" title="锁定应用" @click="lock"
            ><LockKeyhole
          /></Button>
          <Button
            variant="ghost"
            class="icon orb"
            aria-label="演练"
            title="场景演练与外观"
            @click="pop('场景演练', '')"
            ><Ellipsis
          /></Button>
        </div>
        <HostScope v-if="live.length && tab < 2" :hosts="live" :scope="scope" @filter="filter" />
        <div v-if="expandedHosts.length" class="clocks">
          <Button v-for="a in expandedHosts" :key="a.id" variant="ghost" class="amber" @click="a.until = 0"
            ><LockKeyhole />{{ a.id }} · L2 {{ remaining(a) }} · 上锁</Button
          >
        </div>
      </header>
      <div v-if="message" tabindex="-1" role="status" class="notice">{{ message }}</div>
      <div class="scroll-window">
        <div
          ref="page"
          tabindex="-1"
          class="content stack"
          @scroll="showLatest = !!page && page.scrollTop > 200"
        >
          <div v-if="!live.length" class="box stack center-state">
            <AppMark />
            <h3>连接第一台工作台</h3>
            <p>在主机设置中打开「移动设备」，生成一次性配对码。</p>
            <Button @click="pop('配对主机', hosts.find((a) => !a.paired)?.id)">配对主机</Button>
          </div>
          <InboxList
            v-else-if="tab === 0"
            :current="scope"
            :other="others"
            @select="filter"
            :groups="groups"
            :cached="cached"
            :hosts="live"
            :captions="captions"
            @open="open"
          />
          <HostDirectory
            v-else-if="tab === 1"
            v-model:query="query"
            v-model:engineering="engineering"
            v-model:expanded="expandedDelivery"
            :directory="directory"
            :tasks="tasks"
            :created="created"
            @resume="resume"
            :assistants="assistants"
            @open="open"
            @start="start"
            @create="create"
            @top="position()"
          />
          <template v-else-if="tab === 2 && task">
            <div v-if="!h.online" class="notice"><WifiOff /> 主机离线 · 上次在线 08:54</div>
            <div v-else-if="h.stalled" class="notice warn">
              <OctagonAlert /> 主机停滞，暂停派发与审批{{ active ? '，可急停' : '' }}。
            </div>
            <div v-if="task.recovery && h.online" class="notice">主机已恢复，请核对最新进展并手动发送。</div>
            <ApprovalSteps
              v-if="approval || (task.decision && !task.decision.includes('失效'))"
              :task="task"
              @help="pop('审批指引')"
            />
            <div
              v-if="task.decision || task.receipt"
              class="box receipt"
              tabindex="-1"
              role="status"
              :class="{
                resolved: !!task.decision,
                declined: task.decision?.includes('已拒绝'),
                warn: decisionWarning || task.receipt.includes('失败'),
              }"
            >
              <DecisionReceipt
                v-if="task.decision"
                :source="task.project + ' · ' + h.id"
                :time="task.decisionTime || ''"
                :decision="task.decision"
                :title="task.title"
                :progress="captions[task.phase] + ' · ' + task.desc"
                :warning="decisionWarning"
                :declined="task.decision.includes('已拒绝')"
              />
              <p v-if="task.receipt" class="receipt-text">{{ task.receipt }}</p>
              <small v-if="!task.decision">{{ h.id }} · {{ captions[task.phase] }}</small>
              <Button v-if="next" variant="ghost" class="item next-item" @click="open(next)">
                <FeltAvatar :host="next.host" :bot="next.bot" />
                <span class="grow"
                  ><small>下一条 · {{ next.host }}</small
                  >{{ next.title }}</span
                >
                <ArrowRight />
              </Button>
            </div>
            <div v-if="task.savedDraft" class="box stack">
              <strong>另存的新稿 · 未发送</strong>
              <p class="pre">{{ task.savedDraft }}</p>
              <small>改向稿发出后恢复此稿，也可先切换。</small>
              <Button variant="outline" @click="[task.draft, task.savedDraft] = [task.savedDraft!, task.draft]"
                >交换两份草稿</Button
              >
            </div>
            <div v-if="task.retry" class="box stack">
              <strong>原请求未受理 · {{ h.id }}</strong>
              <p class="pre">{{ task.retry }}</p>
              <Button :disabled="!canWrite(h)" @click="confirmPending()">仅重试原请求</Button>
              <Button variant="outline" @click="task.retry = ''">放弃重试，保留新稿</Button>
            </div>
            <ApprovalCard
              v-if="!task.decision"
              :key="task.id"
              :task="task"
              :caption="captions[task.phase]"
              :approval="approval"
              :online="h.online"
              @expand="revealScope"
              @reconcile="reconcile"
            />
            <div class="box stack" v-if="task.queue.length">
              <b>排队项 · {{ task.queue.length }} / 5</b>
              <div v-for="(q, i) in task.queue" :key="i">
                <small>{{ q.held ? '已留存 · 等待手动确认' : '下轮排队' }}</small>
                <p class="pre">{{ q.text }}</p>
                <div v-if="canWrite(h)" class="row actions">
                  <Button variant="ghost" @click="prepare('下轮排队', i)">编辑</Button>
                  <Button variant="ghost" @click="task.queue.splice(i, 1)">撤回</Button>
                  <Button v-if="q.held && !active" variant="outline" @click="confirmPending(i)"
                    >确认发送</Button
                  >
                  <Button v-if="task.dsh && active && !q.held" variant="ghost" @click="prepare('中止改向', i)"
                    >撤回并改向</Button
                  >
                </div>
              </div>
            </div>
            <p v-for="(line, i) in task.log" :key="i" class="bubble">{{ line }}</p>
            <ConversationHistory
              v-if="['order', 'sync'].includes(task.id) && task.phase !== 'handoff'"
              :key="task.id"
              :task="task"
              @toggle="readHistory"
            />
          </template>
          <section v-else-if="tab === 2" class="picker stack">
            <div class="section row">
              <h3>选择会话</h3>
              <small>{{ scope || '全部主机' }}</small>
            </div>
            <div v-if="filtered.length" class="group-list recent">
              <Button v-for="t in filtered" :key="t.id" variant="ghost" class="item" @click="open(t)">
                <FeltAvatar :host="t.host" :bot="t.bot" /><span class="grow"
                  >{{ t.title }}
                  <small
                    >{{ t.host }} · {{ t.bot }} ·
                    {{ host(t.host).online ? captions[t.phase] : '离线缓存' }}</small
                  > </span
                ><ChevronRight />
              </Button>
            </div>
            <p v-else class="empty">当前主机还没有会话。</p>
            <Button variant="outline" @click="openDirectory">前往助手与交付<ArrowRight /></Button>
          </section>
          <HostList
            v-else
            :hosts="live"
            :can-pair="!!availablePair"
            @toggle="toggle"
            @lock="lock"
            @remove="(id) => pop('解绑主机', id)"
            @pair="pop('配对主机', availablePair?.id)"
          />
        </div>
      </div>
      <div v-if="tab === 2 && task" class="dock stack">
        <Button v-if="showLatest" class="latest" variant="ghost" @click="returnToTop"
          ><ArrowUp />{{
            approval
              ? task.phase === 'gui'
                ? '回看窗口范围'
                : task.read
                  ? '回看 ' + (task.changes?.length || 0) + ' 个文件的差异'
                  : '回到审批卡'
              : '回到最新'
          }}</Button
        >
        <template v-if="h.stalled && h.online && task.phase !== 'handoff'">
          <small v-if="!active">暂时不能发送</small>
        </template>
        <p v-else-if="task.fullAccess">此会话为直接执行，普通设备仅可查看。请在主机上为此设备开启 L3。</p>
        <template v-else-if="approval && h.online">
          <div class="row action-meta">
            <small
              ><ShieldCheck />{{
                task.phase === 'gui'
                  ? h.trusted
                    ? 'L3 · 单次核验'
                    : '须在主机开启 L3'
                  : remaining(h)
                    ? 'L2 · 本机授权有效'
                    : 'L2 · 仅本轮写入'
              }}</small
            >
            <Button variant="ghost" @click="pop('其他操作')"><Layers />排队与改向</Button>
          </div>
          <div class="row">
            <Button
              variant="outline"
              class="decline"
              :class="{ 'with-hint': task.phase === 'write' }"
              @click="answer(false)"
              ><template v-if="task.phase === 'write'">拒绝写入<small>继续只读分析</small></template
              ><template v-else>拒绝并中止</template></Button
            >
            <Button
              class="grow"
              :disabled="task.phase === 'gui' ? !h.trusted : task.read && !task.changes?.length"
              @click="task.read ? answer(true) : revealScope()"
              ><AppWindow v-if="!task.read && task.phase === 'gui'" /><FileDiff
                v-else-if="!task.read"
              /><ScanFace v-else-if="task.phase === 'gui' || !remaining(h)" /><Check v-else />{{
                !task.read
                  ? '先核对范围'
                  : task.phase === 'write' && remaining(h)
                    ? '批准本轮写入'
                    : '核验并批准'
              }}</Button
            >
          </div>
        </template>
        <Button v-else-if="task.phase === 'handoff' && h.online" variant="outline" @click="pop('放弃接管')"
          >放弃接管</Button
        >
        <template v-else>
          <small v-if="task.retry">新稿单独保留，请先处理原请求。</small>
          <div
            class="seg"
            v-if="task.phase === 'running' && h.online"
            :style="{ '--n': 3, '--at': ['本轮补充', '下轮排队', '中止改向'].indexOf(mode) }"
          >
            <Button
              v-for="m in ['本轮补充', '下轮排队', '中止改向']"
              :key="m"
              variant="ghost"
              :aria-pressed="mode === m"
              @click="mode = m"
              >{{ m }}</Button
            >
          </div>
          <small v-if="task.dsh && mode === '本轮补充' && task.phase === 'running'"
            >DSH 暂不支持本轮补充，发送后将转入下轮。</small
          >
          <div class="row composer">
            <Textarea
              :key="task.id"
              v-model="task.draft"
              class="grow"
              aria-label="会话草稿"
              :placeholder="
                !h.online
                  ? '本机草稿，联网后手动发送'
                  : task.phase === 'unknown'
                    ? '写下一份草稿…'
                    : '输入任务或补充…'
              "
              rows="1"
            />
            <Button
              variant="default"
              class="icon"
              aria-label="发送"
              :disabled="!task.draft.trim() || !h.online || pending(task) || !!task.retry"
              @click="send"
              ><ArrowUp
            /></Button>
          </div>
        </template>
      </div>
      <NavigationBar :items="nav" :count="count" :tab="tab" :paired="!!live.length" @go="go" />
    </template>
    <Dialog
      v-if="!locked"
      :open="!!modal && !leaving"
      @update:open="
        (v) => {
          if (!v) dismiss()
        }
      "
    >
      <DialogContent
        @close-auto-focus="restoreFocus"
        :show-close-button="false"
        class="sheet"
        :inert="leaving"
        :data-kind="modal"
      >
        <SheetHeading :title="modal" @dismiss="dismiss" />
        <DialogDescription>{{ chosen ? label(target) + ' · ' : '' }}本地模拟</DialogDescription>
        <div :key="modal" class="stack sheetbody">
          <template v-if="modal === '场景演练'">
            <Button variant="outline" @click="emit('theme')"
              ><component :is="night ? Sun : Moon" />{{ night ? '切换浅色' : '切换深色' }}</Button
            >
            <MotionControl :system="system" :reduced="reduced" @toggle="emit('motion')" />
            <Button variant="outline" @click="emit('select', scene)"><RotateCcw />重置当前场景</Button>
            <Button v-for="s in scenes" :key="s[0]" variant="ghost" class="item" @click="emit('select', s[0])"
              ><span>{{ s[1] }}</span
              ><Check v-if="scene === s[0]" /><ChevronRight v-else
            /></Button>
          </template>
          <ApprovalSteps v-if="modal === '审批指引'" :task="task" detail />
          <template v-if="modal === '核验身份'">
            <strong>{{ task.title }}</strong>
            <div v-if="task.phase === 'gui'" class="verify-summary">
              <span><AppWindow />打印预览置前<b>仅一次</b></span>
              <span><ShieldCheck />L3 核验<b>仅限本次</b></span>
            </div>
            <div v-else class="verify-summary">
              <span><Files />{{ task.project }} · {{ task.changes?.length }} 个文件<b>仅本轮写入</b></span>
              <span><Timer />{{ h.id }} · L2 授权<b>10 分钟</b></span>
            </div>
            <Button @click="answer(true)"><Fingerprint />模拟核验通过</Button>
            <Button v-if="task.phase === 'gui'" variant="outline" @click="revokeTrust">模拟桌面撤销 L3</Button>
          </template>
          <template v-if="modal === '会话工具'">
            <Button
              v-if="task.phase === 'running' && h.online"
              variant="outline"
              @click="finish('任务执行完成')"
              >模拟任务完成</Button
            >
            <strong>{{ task.title }}</strong>
            <p>{{ task.bot }} · {{ task.project }} · {{ state(h) }}</p>
            <Button variant="outline" @click="lock">锁定应用</Button>
            <Button variant="outline" @click="pop('场景演练', '')">场景演练</Button>
          </template>
          <template v-if="modal === '其他操作'">
            <Button variant="outline" @click="prepare('下轮排队')"
              ><ListPlus />下轮排队（{{ task.queue.length }}/5）</Button
            >
            <Button variant="outline" @click="prepare('中止改向')"><CornerUpRight />中止改向</Button>
          </template>
          <template v-if="['下轮排队', '中止改向'].includes(modal)">
            <p v-if="modal === '中止改向'" class="notice warn">
              将停止当前轮次{{ approval ? '并作废当前审批' : ''
              }}{{ edit >= 0 ? '，同时撤回选中的排队项' : '' }}。其余排队项留存，不并入新任务。
            </p>
            <Label for="queued">补充指令 · {{ queued.length }} / 2000</Label>
            <Textarea
              id="queued"
              v-model="queued"
              @input="bad = ''"
              :aria-invalid="!!bad"
              :aria-describedby="bad ? 'err' : undefined"
            />
            <p v-if="bad" role="alert" id="err">{{ bad }}</p>
            <Button v-if="modal === '下轮排队'" @click="enqueue">保存排队项</Button>
            <template v-else>
              <Button
                variant="destructive"
                :disabled="!queued.trim() || queued.length > 2000"
                @click="redirect()"
                >确认中止并改向</Button
              >
              <Button
                variant="outline"
                :disabled="!queued.trim() || queued.length > 2000"
                @click="bad = '旧轮停止失败，原任务和队列保持不变，未发起新轮。'"
                >模拟停旧失败</Button
              >
              <Button
                variant="outline"
                :disabled="!queued.trim() || queued.length > 2000"
                @click="redirect(true)"
                >模拟停旧成功、开新失败</Button
              >
            </template>
          </template>
          <template v-if="modal === '放弃接管'"
            ><p>这将终止本次接管，不能代替电脑端确认继续。</p>
            <Button variant="destructive" @click="finish('已放弃接管')">确认放弃</Button></template
          >
          <template v-if="modal === '解绑主机'">
            <p>
              清除该主机的本机缓存、草稿和密钥，其他主机不受影响。{{
                chosen?.online ? '主机确认后释放配对名额。' : '当前离线，仅移除本机数据，名额请回主机处理。'
              }}
            </p>
            <Button variant="destructive" @click="remove">确认解绑</Button>
            <Button v-if="chosen?.online" variant="outline" @click="declineUnpair">模拟主机拒绝</Button>
          </template>
          <template v-if="modal === '配对主机'">
            <p>模拟使用由 {{ hosts.find((a) => !a.paired)?.name }} 生成的 120 秒一次性口令。</p>
            <p role="alert" v-if="bad">{{ bad }}</p>
            <Button @click="pair">使用有效模拟口令</Button>
            <Button variant="outline" @click="bad = '配对码已过期，请在主机重新生成。'">模拟过期</Button>
          </template>
          <template v-if="modal === '新建工程交付'">
            <p>请逐项核对当前可用的版本、验收项和目标。</p>
            <p v-if="bad" role="alert">{{ bad }}</p>
            <Label class="check"
              ><Checkbox v-model="delivery.spec" @update:model-value="resetChoices" />库存扣减防重 · 已采用版本
              {{ version }}</Label
            >
            <Label class="check"
              ><Checkbox v-model="delivery.ac" :disabled="!delivery.spec" />AC-01 · 重复提交只扣减一次</Label
            >
            <Label class="check"
              ><Checkbox v-model="delivery.owner" :disabled="!delivery.spec" />订单服务 · 后端研发助手</Label
            >
            <Label>预期交付物<Textarea v-model="delivery.output" rows="1" aria-label="预期交付物" /></Label>
            <Label class="check"><Checkbox v-model="delivery.edit" />允许本轮编辑</Label>
            <Button
              :disabled="!delivery.spec || !delivery.ac || !delivery.owner || !delivery.output.trim()"
              @click="modal = '核对交付范围'"
              >下一步</Button
            >
          </template>
          <template v-if="modal === '核对交付范围'">
            <strong>库存扣减防重 · 版本 {{ version }} · AC-01</strong>
            <p>订单服务 · 后端研发助手 · {{ delivery.edit ? '候选编辑，待单独授权' : '只读派发' }}</p>
            <p>{{ delivery.output }}</p>
            <Button @click="issue"><Fingerprint />模拟核验并保存草稿</Button>
            <Button variant="outline" @click="updateVersion">模拟版本更新</Button>
          </template>
          <template v-if="modal === '派发预览' && record">
            <strong>{{ record.status }} · {{ record.host }} · 版本 {{ record.version }}</strong>
            <p>订单服务 · 后端研发助手 · AC-01</p>
            <p>{{ record.output }}</p>
            <p v-if="record.edit">
              隔离工作区 · main @ c4a7e083<br />分支 delivery/{{ record.id }} · 可写 src/main/、src/test/
            </p>
            <p v-else>仅提供已选规格和工程上下文。本轮只读。</p>
            <Button v-if="record.edit && record.status === '草稿已保存'" @click="advance('准备工作区', true)"
              >模拟核验并准备隔离工作区</Button
            >
            <Button v-else-if="record.status !== '等待确认'" @click="advance('等待确认', true)"
              >核对派发内容</Button
            >
            <template v-else>
              <Button @click="advance('已受理')">{{
                record.edit ? '模拟授权本轮编辑并派发' : '模拟核验并只读派发'
              }}</Button>
              <Button variant="outline" @click="advance('派发待核对')">模拟派发超时</Button>
            </template>
          </template>
          <template v-if="modal === '核对派发结果' && record">
            <p>仅查询原请求，不重复派发。</p>
            <Button @click="advance('已受理')">模拟已受理</Button
            ><Button variant="outline" @click="advance('等待确认')">模拟未受理</Button>
          </template>
        </div>
        <Button class="cancel" variant="ghost" @click="dismiss">{{
          modal === '核对交付范围' ? '取消核验，返回表单' : modal === '审批指引' ? '知道了' : '取消'
        }}</Button>
      </DialogContent>
    </Dialog>
  </div>
</template>
