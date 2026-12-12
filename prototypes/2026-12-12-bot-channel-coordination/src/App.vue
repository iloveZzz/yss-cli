<script setup lang="ts">
import { computed, ref, nextTick, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import {
  AtSign,
  ArrowUp,
  Circle,
  CircleCheck,
  ChevronRight,
  Clock3,
  ClipboardCheck,
  FileCheck2,
  GitBranch,
  Hand,
  Hash,
  History,
  ListChecks,
  MessageSquarePlus,
  Monitor,
  PanelRight,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  Square,
  Users,
  UserPlus,
  X,
  CircleAlert,
  ArrowRight,
  Boxes,
  Layers,
  SlidersHorizontal,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  sample,
  makeMatter,
  members,
  duties,
  checks,
  checkState,
  contractChecks,
  returnedForReview,
  status,
  describe,
  work,
  tasks,
  record,
  proof,
  full,
  ended,
  needsScope,
  pendingWork,
  start,
  advance,
  grant,
  resume,
  finish,
} from './rehearsal'
import type { Member, Matter, Step } from './rehearsal'
import bot from './bot.svg'

const items = ref(sample()),
  channel = ref(makeMatter(0, '频道消息', '', 'read', [], ''))
const current = ref(21),
  role = ref('local'),
  local = computed(() => role.value === 'local')
// Retain closed conversations for read-only review until this rehearsal is reset.
const past = ref<{ channel: Matter; items: Matter[] }[]>([])
const historicalItem = computed(() => {
  if (!current.value) return
  for (const thread of past.value) {
    const item = thread.items.find((i) => i.id === current.value)
    if (item) return item
  }
})
const m = computed(() => items.value.find((i) => i.id === current.value) ?? historicalItem.value ?? channel.value)
const evidence = computed(() =>
  (m.value.repair ? checks : [m.value.test]).map((text, index) => ({
    text, state: checkState(m.value, index),
  })),
)
const hasDraft = (item: Matter) => Boolean(item.draft.trim() || item.recipients.length)
const openItems = computed(() => items.value.filter((i) => !ended(i)))
const emptyHash = ref(!location.hash)
window.addEventListener('hashchange', () => {
  emptyHash.value = !location.hash
})
function home() {
  location.hash = ''
  emptyHash.value = true
}
const open = ref(false),
  panel = ref(false),
  more = ref(false),
  picking = ref(false)
const narrow = useMediaQuery('(max-width: 1120px)')
watch(narrow, () => {
  panel.value = false
})
function details(visible: boolean) {
  panel.value = visible
  nextTick(() => document.getElementById(visible ? 'hide-details' : 'show-details')?.focus())
}
const viewport = ref<HTMLElement>(),
  sceneTitle = ref<HTMLElement>()
const titles = {
  scope: '确认工程和动作',
  approve: '批准本轮文件修改',
  invite: '邀请频道外专家',
  revoke: '撤销临时邀请',
  take: '接管此事项',
  resume: '恢复主持',
  stop: '终止整个事项',
  sign: '核对并签收',
  back: '退回复验',
  choose: '这条消息属于哪件事？',
  create: '在当前对话新建事项',
  conversation: '开始新对话',
  logs: '事项追踪',
  reset: '重置桌面演练',
  budget: '追加自动预算',
  version: '模拟契约换版',
  proof: '验收证据',
  policy: '报结方式',
  next: '核对下一步',
  about: '桌面演练说明',
  history: '历史对话',
  draft: '未发送的草稿',
}
type Modal = keyof typeof titles
const modal = ref<Modal>('about')
let focusFrom: HTMLElement | null = null
const allowBack = ref(false),
  allowFront = ref(false),
  auto = ref(false),
  shared = ref(false)
const note = ref(''),
  extra = ref('2'),
  problem = ref(''),
  fromDraft = ref(false)
const label = (id: number) => '协作 ' + id
const icons: Record<string, string> = { 后端助手: 'be', 前端助手: 'fe', 测试助手: 'qa', 林晓: 'lead' }
const doneLabel: Partial<Record<Step, string>> = {
  back: '模拟后端回报',
  front: '模拟前端回报',
  check: '模拟复验通过',
  read: '模拟核查回报',
  collect: '模拟汇总完成',
  stopping: '模拟确认退出',
}
const reviewChecks = ref<number[]>([])
function selectCheck(index: number, checked: boolean) {
  reviewChecks.value = checked ? [...reviewChecks.value, index] : reviewChecks.value.filter((i) => i !== index)
  problem.value = ''
}
function fail(text: string, id: string) {
  problem.value = text
  nextTick(() => document.getElementById(id)?.focus())
}
const phase = computed(() =>
  m.value.step === 'closed'
    ? 4
    : m.value.step === 'sign'
      ? 3
      : ['check', 'read', 'collect'].includes(m.value.step)
        ? 2
        : m.value.step === 'scope'
          ? 0
          : 1,
)
const closeLabel = computed(() => (m.value.auto ? '证据齐备后自动报结' : '人工签收'))
const candidateWork = computed(() =>
  needsScope(m.value)
    ? '等待确认工程范围'
    : m.value.active
      ? '继续当前轮次，不重复启动'
      : m.value.step === 'sign'
        ? m.value.auto
          ? '按证据重新判断报结'
          : '等待人工签收'
        : m.value.stale
          ? '确认采用新版本后复验'
          : m.value.recovered
            ? '等待用户恢复汇总'
            : m.value.approvalDenied
              ? '重新发起本轮审批，批准前不写入'
              : work[m.value.step],
)
const hasScope = computed(() => (!m.value.backAuth && allowBack.value) || (!m.value.frontAuth && allowFront.value))
const canSend = computed(() => !current.value || (!ended(m.value) && m.value.step !== 'stopping'))
const counter = computed(
  () => m.value.rounds + ' / ' + m.value.limit + ' 轮 · ' + m.value.minutes + ' / ' + m.value.timeLimit + ' 分钟',
)
const guide = computed(() =>
  m.value.step === 'closed'
    ? '已办结，原消息和证据仍可查看。'
    : m.value.step === 'stopped'
      ? '已终止，变更记录仍可查看。'
      : '正在核对退出，暂不能续办。',
)
function show(type: Modal, draft = false) {
  if (!open.value) focusFrom = document.activeElement as HTMLElement
  reviewChecks.value = []
  modal.value = type
  const item = m.value
  allowBack.value = allowFront.value = true
  auto.value = item.auto
  shared.value = false
  extra.value = '2'
  problem.value = ''
  note.value = draft ? item.draft : ''
  fromDraft.value = draft
  open.value = true
}
function restoreHost() {
  resume(m.value)
  close()
}
function sign() {
  if (!local.value) return
  finish(m.value, true)
  close()
}
function close() {
  open.value = false
  problem.value = ''
}
function restore(e: Event) {
  e.preventDefault()
  nextTick(() => {
    if (focusFrom?.isConnected && !focusFrom.matches(':disabled') && focusFrom.offsetWidth) focusFrom.focus()
    else sceneTitle.value?.focus()
  })
}
function select(id: number) {
  current.value = id
  panel.value = more.value = picking.value = false
  close()
  nextTick(() => {
    viewport.value?.scrollTo(0, 0)
    sceneTitle.value?.focus({ preventScroll: true })
  })
}
let nextId = 24
function reset() {
  nextId = 24
  past.value = []
  items.value = sample()
  channel.value = makeMatter(0, '频道消息', '', 'read', [], '')
  role.value = 'local'
  select(21)
}
function stop() {
  const item = m.value
  item.taken = item.invited = item.shared = false
  item.step = item.active ? 'stopping' : 'stopped'
  item.final = '事项已终止，保留实际变更与回报，未验收。'
  record(item, item.active ? '已请求中止，等待核对退出。' : item.final)
  close()
}
function decideScope(yes: boolean) {
  if (!local.value) return
  const item = m.value
  if (yes && hasScope.value) grant(item, allowBack.value, allowFront.value, auto.value)
  else if (!yes) {
    item.refused = true
    record(item, '拒绝本次增量，保留已确认范围。')
  }
  close()
}
function approve(yes: boolean) {
  const item = m.value
  if (!item.active || item.step !== 'approve') return
  if (yes) {
    item.step = 'back'
    record(item, '本轮文件审批同意，后端继续原轮。')
  } else {
    item.active = false
    item.approvalDenied = true
    record(item, '本轮文件审批已拒，零写入。再次发起须重新审批。')
  }
  close()
}
function recheck(version: boolean) {
  const item = m.value
  if (item.step !== 'sign') return
  if (version) {
    item.version++
    item.stale = true
    item.checked = false
    item.pendingChecks = [...contractChecks]
    item.step = 'check'
    record(item, '上游交付契约 v' + item.version + '，旧版三项关联证据失效，保留独立展示检查。')
  } else {
    if (!local.value) return
    if (!note.value.trim()) return fail('请说明需要重新核对的内容。', 'reason')
    if (item.repair && !reviewChecks.value.length) return fail('请勾选需要复验的检查项。', 'review-0')
    returnedForReview(item, note.value, reviewChecks.value)
  }
  close()
}
function oneStep() {
  const item = m.value
  const manual = item.taken
  if (!manual && full(item)) return
  if (item.stale) record(item, '前端确认页面 F1 兼容契约 v' + item.version + '，只复验三项关联检查。')
  item.approvalDenied = item.stale = item.recovered = false
  start(item, manual)
  close()
}
function extend() {
  if (!local.value) return
  const n = Number(extra.value),
    item = m.value
  if (
    !/^[0-9]+$/.test(extra.value.trim()) ||
    !Number.isSafeInteger(n) ||
    n <= 0 ||
    !Number.isSafeInteger(Math.max(item.limit, item.timeLimit) + n)
  ) {
    return fail('请填写可用的正整数。', 'extra')
  }
  if (item.rounds >= item.limit) item.limit += n
  if (item.minutes >= item.timeLimit) item.timeLimit += n
  record(item, '用户追加预算 · 更新后为 ' + counter.value + '。未改变授权和接管状态。')
  close()
}
function take() {
  m.value.taken = true
  record(m.value, '用户接管 · ' + (m.value.active ? '当前轮仍可继续。' : '后续启动暂停。'))
  close()
}
function expert(invite: boolean) {
  if (!local.value) return
  const item = m.value
  item.invited = invite
  item.shared = invite && shared.value
  record(
    item,
    invite
      ? '已邀请契约专家，只共享简报' + (shared.value ? '及脱敏复现记录。' : '。')
      : '已撤销邀请，禁止后续取阅与投递。',
  )
  close()
}
function setPolicy() {
  if (!local.value) return
  m.value.auto = auto.value
  record(m.value, '本机用户选择' + closeLabel.value)
  finish(m.value)
  close()
}
function togglePerson(who: Member) {
  const item = m.value
  item.recipients = item.recipients.includes(who)
    ? item.recipients.filter((p) => p !== who)
    : [...item.recipients, who]
}
function create(goal: string, people: Member[] = []) {
  if (!goal.trim()) {
    return fail('请填写事项目标。', 'title')
  }
  const id = nextId++
  const picked = people.length ? people : (['后端助手', '前端助手'] as Member[])
  const item = makeMatter(
    id,
    goal.trim().slice(0, 26),
    goal.trim(),
    'read',
    picked,
    '各指定成员按职责返回核对结果',
  )
  record(item, '林晓记录只读分工 · ' + picked.join('、') + '。本例只核对分工回报。')
  if (people.length === 1) {
    item.direct = true
    start(item, true)
    record(item, people[0] + '由用户直接点名，主持只跟踪。')
  } else {
    // When selected, the host does its share on the user's initial turn.
    if (picked.includes('林晓')) {
      item.reported.push('林晓')
      record(item, '林晓在用户发起的首轮整理结论，不向自己委派。')
    }
    start(item)
  }
  if (fromDraft.value && !historicalItem.value) {
    m.value.draft = ''
    m.value.recipients = []
  }
  items.value.unshift(item)
  select(id)
}
// Scripted examples ignore quotations, pasted code and names in plain text.
function unquotedText(text: string) {
  return text.replace(
    /```[\s\S]*?```|`[^`\n]*`|“[^”]*”|「[^」]*」|"[^"\n]*"|^\s*>.*$|@(?:前端助手|后端助手|测试助手|林晓|前后端)/gm,
    ' ',
  )
}
function sendKey(event: KeyboardEvent) {
  if (!event.isComposing && !event.repeat) send()
}
function simulate(event: MouseEvent) {
  // One physical double click must not acknowledge the next member as well.
  if (event.detail < 2) advance(m.value)
}
function send(assigned?: Matter) {
  const source = m.value
  const body = source.draft.trim(),
    people = [...source.recipients]
  if (!body || !canSend.value) return
  let dest = assigned ?? source
  if (!assigned && !current.value) {
    // Only these sample objects and exact user-created titles are recognized.
    const names: Record<number, string> = { 21: '分页', 22: '导出', 23: '权限提示' }
    const intent = unquotedText(body)
    const hits = openItems.value.filter((i) => intent.includes(names[i.id] ?? i.title))
    const continuation = /再验|复验一下|继续|进度|上次|补充/.test(intent)
    const options = hits.length ? hits : openItems.value
    if (hits.length || (continuation && options.length)) {
      if (options.length > 1) {
        show('choose')
        return
      }
      dest = options[0]
    } else if (people.length > 1 || /前后端|跨工程|持续跟踪|一起核对/.test(intent)) {
      fromDraft.value = true
      create(body, people)
      return
    }
  }
  if (dest.id && (ended(dest) || dest.step === 'stopping')) {
    problem.value = '本事项不能续办，原文已保留。请选择其他事项。'
    return
  }
  const multi = people.length > 1
  const autoCount = people.filter((who) => who !== '林晓').length
  if (multi && dest.id && (dest.taken || full(dest) || dest.rounds + autoCount > dest.limit)) {
    problem.value = '接管或预算限制了多人分工。草稿已保留，可改为单点跟进。'
    return
  }
  const answer = multi ? '林晓' : (people[0] ?? '林晓')
  const result = multi
    ? '已按职责分工。' +
      people.map((p) => p + '负责' + duties[p]).join('，') +
      '。仅演示分工，原验收进度保持不变。'
    : body.includes('字段')
      ? '筛选字段用于限定返回范围，翻页时需要保留同一条件。'
      : dest.id
        ? '已记录本次跟进。当前事项' + status(dest) + '，未重复派单。'
        : '已收到。这里演示消息路由，可试问“这个字段是什么意思”。'
  dest.messages.push(
    { author: '我', body: (people.length ? '@' + people.join(' @') + '　' : '') + body },
    { author: answer, body: result },
  )
  if (dest.id) {
    record(dest, multi ? result : answer + '直接回复一次，主持未重复派发。')
    if (multi) {
      dest.rounds += autoCount
      dest.minutes += autoCount
    }
  }
  source.draft = ''
  source.recipients = []
  if (dest !== source) select(dest.id)
  problem.value = ''
  nextTick(() => {
    viewport.value?.scrollTo(0, viewport.value.scrollHeight)
  })
}
function newConversation() {
  if (openItems.value.length) return
  if (items.value.length || channel.value.messages.length || hasDraft(channel.value)) {
    past.value.unshift({ channel: channel.value, items: items.value })
  }
  items.value = []
  channel.value = makeMatter(0, '频道消息', '', 'read', [], '')
  select(0)
}
watch(current, () => {
  problem.value = ''
})
watch(
  () => m.value.recipients,
  () => {
    if (!open.value) problem.value = ''
  },
)
watch(
  () => m.value.draft,
  () => {
    if (!open.value) problem.value = ''
  },
)
</script>

<template>
  <main v-if="!emptyHash" class="invalid">
    <h1>没有这个演练入口</h1>
    <p>本原型从研发协作频道进入。</p>
    <Button @click="home">回到频道</Button>
  </main>
  <div v-else class="desk" @keydown.esc="!open && panel && details(false)">
    <nav aria-label="频道与协作事项" class="rail">
      <div class="logo">
        <img :src="bot" alt="" />
        <b>YSS Bot</b>
        <span>桌面演练</span>
      </div>
      <div class="section-label">频道</div>
      <Button class="room" variant="ghost" :aria-current="!current ? 'page' : undefined" @click="select(0)">
        <Hash />
        研发协作频道
      </Button>
      <div class="section-label between">
        协作事项 · {{ openItems.length }} 未结
        <Button variant="ghost" size="icon" aria-label="新建事项" @click="show('create')"><Plus /></Button>
      </div>
      <div class="case-list">
        <Button
          v-for="item in items"
          :key="item.id"
          class="case"
          :title="item.goal"
          variant="ghost"
          :aria-current="current === item.id ? 'page' : undefined"
          @click="select(item.id)"
        >
          <i
            :class="[
              'dot',
              ended(item) ? 'neutral' : item.taken || full(item) ? 'orange' : needsScope(item) ? 'blue' : 'green',
            ]"
          ></i>
          <span>
            <b>{{ item.title }}</b>
            <small>{{ status(item) }} · #{{ item.id }}</small>
          </span>
        </Button>
        <p v-if="!items.length" class="fine">当前对话还没有事项。</p>
      </div>
      <div class="tools">
        <Button variant="ghost" @click="show('about')">
          <Monitor />
          演练说明
        </Button>
        <Button variant="ghost" @click="show('reset')">
          <RotateCcw />
          重置演练
        </Button>
        <Select v-model="role">
          <SelectTrigger aria-label="模拟办理身份"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="local">本机 · 所有者</SelectItem>
            <SelectItem value="dsh">DSH · 可办理</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </nav>
    <main class="workspace">
      <header class="top between">
        <div class="row">
          <span class="hash"><Hash /></span>
          <div>
            <h1 ref="sceneTitle" tabindex="-1">研发协作频道</h1>
            <div class="fine">林晓主持　·　4 位成员　·　运营台</div>
          </div>
        </div>
        <div class="row">
          <Button v-if="past.length" variant="ghost" @click="show('history')">
            <History />
            历史对话
          </Button>
          <Button variant="ghost" @click="show('conversation')">
            <MessageSquarePlus />
            开始新对话
          </Button>
          <Button
            v-if="current"
            variant="outline"
            class="toggle-panel"
            id="show-details"
            aria-controls="item-details"
            :aria-expanded="panel"
            @click="details(!panel)"
          >
            <PanelRight />
            详情
          </Button>
        </div>
      </header>
      <div :class="['body-grid', { single: !current }]">
        <div class="chat" :inert="panel && narrow">
          <div v-if="historicalItem" class="notice-line">历史对话 · 仅供回看，原事项已结束。</div>
          <div v-if="!local" class="notice-line">
            DSH 可跟进、接管及办理原有文件审批。邀请、授权、追加预算和签收请回本机。
          </div>
          <div ref="viewport" class="stream">
            <div class="measure">
              <template v-if="current">
                <div class="date-line">今天　10:24</div>
                <div class="mine">
                  <p>{{ m.goal }}</p>
                </div>
                <article class="answer">
                  <span class="avatar lead">晓</span>
                  <div class="answer-content">
                    <div class="byline">
                      <b>林晓</b>
                      <span>主持助手</span>
                      <time>10:25</time>
                    </div>
                    <p class="lead-text">
                      {{
                        m.direct
                          ? m.people[0] + '直接处理这条请求。由我跟踪，不重复派单。'
                          : m.repair
                            ? '测试已复现。翻页请求漏传筛选值，接口对缺省值的处理也需要明确。'
                            : m.id === 23
                              ? '两份核查结果已返回。只需处理回执，无需重跑。'
                              : '我会按约定收齐核查结果，这次只读，不改动工程。'
                      }}
                    </p>
                    <section class="matter" aria-label="当前协作事项">
                      <header class="between">
                        <h2>{{ m.title }}</h2>
                        <span
                          role="status"
                          :class="[
                            'state',
                            { warn: !ended(m) && (m.taken || m.refused || full(m)), success: m.step === 'closed' },
                          ]"
                        >
                          <CircleCheck v-if="m.step === 'closed'" />
                          <Hand v-else-if="m.taken" />
                          <Clock3 v-else />
                          {{ status(m) }}
                        </span>
                      </header>
                      <div
                        v-if="m.repair && !['stopped', 'stopping'].includes(m.step)"
                        class="phases"
                        aria-label="事项进度"
                      >
                        <span
                          v-for="(s, i) in ['确认范围', '跨工程修改', '复验', '报结']"
                          :key="s"
                          :class="{ now: i === phase, passed: i < phase }"
                        >
                          <CircleCheck v-if="i < phase" />
                          <i v-else>{{ i + 1 }}</i>
                          {{ s }}
                        </span>
                      </div>
                      <div class="tasks">
                        <div v-for="task in tasks(m)" :key="task.who" class="task">
                          <span :class="['avatar', icons[task.who]]">{{ task.who[0] }}</span>
                          <b>{{ task.who }}</b>
                          <span>{{ task.detail }}</span>
                          <small
                            :class="{
                              ok: task.state === '已回报',
                              ongoing: ['待写审批', '执行中'].includes(task.state),
                            }"
                          >
                            <CircleCheck v-if="task.state === '已回报'" />
                            <Circle v-else />
                            {{ task.state }}
                          </small>
                        </div>
                      </div>
                      <div v-if="m.taken" class="taken">
                        <Hand />
                        已暂停新分派、再派和自动汇总。已启动的轮次仍可回报。
                      </div>
                      <p v-if="m.returned && !ended(m)" class="returned">上次退回 · {{ m.returned }}</p>
                      <p class="explain" aria-live="polite">{{ describe(m) }}</p>
                      <div class="commands">
                        <template v-if="m.step === 'stopping'">
                          <Button variant="outline" @click="simulate">{{ doneLabel[m.step] }}</Button>
                        </template>
                        <template v-else-if="!ended(m)">
                          <Button v-if="needsScope(m)" :disabled="!local" @click="show('scope')">
                            <ShieldCheck />
                            {{ m.refused ? '重新申请' : '确认工程和动作' }}
                          </Button>
                          <Button v-else-if="m.step === 'approve' && m.active" @click="show('approve')">
                            <ShieldCheck />
                            办理本轮审批
                          </Button>
                          <Button v-else-if="m.active" @click="simulate">
                            <Play />
                            {{ doneLabel[m.step] }}
                          </Button>
                          <template v-else-if="m.step === 'sign'">
                            <Button :disabled="!local" @click="show('sign')">
                              <ClipboardCheck />
                              核对并签收
                            </Button>
                            <Button variant="outline" :disabled="!local" @click="show('back')">退回复验</Button>
                            <Button v-if="m.repair" variant="ghost" @click="show('version')">
                              <GitBranch />
                              模拟换版
                            </Button>
                          </template>
                          <template v-else-if="pendingWork(m)">
                            <Button v-if="full(m)" :disabled="!local" @click="show('budget')">追加预算</Button>
                            <Button
                              v-if="!full(m) || m.taken"
                              :variant="m.taken ? 'outline' : 'default'"
                              @click="show('next')"
                            >
                              {{
                                m.taken
                                  ? '手动办理一步'
                                  : m.stale
                                    ? '核对版本并复验'
                                    : m.recovered
                                      ? '只恢复汇总'
                                      : '继续' + work[m.step]
                              }}
                            </Button>
                          </template>
                          <Button v-if="!m.taken" variant="outline" @click="show('take')">
                            <Hand />
                            接管
                          </Button>
                          <Button v-else variant="outline" @click="show('resume')">
                            <Play />
                            恢复主持
                          </Button>
                        </template>
                        <Button v-else variant="outline" @click="show('proof')">
                          <FileCheck2 />
                          核对证据
                        </Button>
                        <Button variant="ghost" class="trace" @click="show('logs')">
                          <History />
                          追踪
                        </Button>
                      </div>
                    </section>
                  </div>
                </article>
              </template>
              <section v-else class="channel-view">
                <div class="date-line">当前对话</div>
                <h2>频道消息</h2>
                <p>未点名由林晓接手。这里可以问一个新问题，也可以跟进原事项。</p>
                <div class="examples">
                  <Button
                    v-for="s in ['这个字段是什么意思？', '按新版本再验一次', '请前后端一起核对']"
                    :key="s"
                    variant="outline"
                    @click="m.draft = s"
                  >
                    {{ s }}
                  </Button>
                </div>
                <div v-for="item in items" :key="item.id" class="summary-row">
                  <Button variant="ghost" @click="select(item.id)">
                    <Layers />
                    {{ item.title }}
                    <small>{{ status(item) }}</small>
                    <ChevronRight />
                  </Button>
                </div>
              </section>
              <template v-for="(message, index) in m.messages" :key="index">
                <div v-if="message.author === '我'" class="mine followup">
                  <p>{{ message.body }}</p>
                </div>
                <div v-else class="answer">
                  <span :class="['avatar', icons[message.author]]">{{ message.author[0] }}</span>
                  <div>
                    <b>{{ message.author }}</b>
                    <p>{{ message.body }}</p>
                  </div>
                </div>
              </template>
            </div>
          </div>
          <div class="write">
            <div class="measure">
              <p v-if="problem && !open" role="alert" class="bad">{{ problem }}</p>
              <section v-if="canSend" class="composer">
                <div v-if="current || m.recipients.length" class="destination">
                  <span v-if="current">
                    <Layers />
                    {{ label(m.id) }} · {{ m.title }}
                  </span>
                  <span v-if="m.recipients.length">
                    {{
                      m.recipients.length === 1
                        ? '直达 ' + m.recipients[0]
                        : '林晓分工给 ' + m.recipients.join('、')
                    }}
                  </span>
                </div>
                <Textarea
                  v-model="m.draft"
                  :placeholder="current ? '跟进当前事项…' : '发给频道，或点名成员…'"
                  aria-label="输入消息"
                  @keydown.meta.enter.prevent="sendKey"
                  @keydown.ctrl.enter.prevent="sendKey"
                />
                <div class="between">
                  <div class="row">
                    <Popover v-model:open="picking">
                      <PopoverTrigger as-child>
                        <Button variant="ghost">
                          <AtSign />
                          点名成员
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="start" class="picker">
                        <b>选择频道成员</b>
                        <p class="fine">一人直达，多人由林晓分工。</p>
                        <Label v-for="p in members" :key="p" class="choice">
                          <Checkbox
                            :model-value="m.recipients.includes(p)"
                            @update:model-value="togglePerson(p)"
                          />
                          {{ p }}
                          <small>{{ duties[p] }}</small>
                        </Label>
                        <Button variant="outline" @click="picking = false">完成选择</Button>
                      </PopoverContent>
                    </Popover>
                    <Button variant="ghost" @click="show('create', true)">
                      <Plus />
                      另建事项
                    </Button>
                  </div>
                  <Button size="icon" aria-label="发送" :disabled="!m.draft.trim()" @click="send()">
                    <ArrowUp />
                  </Button>
                </div>
              </section>
              <div v-else class="between fine closed-actions">
                {{ guide }}
                <Button v-if="hasDraft(m)" variant="outline" @click="show('draft')">查看未发草稿</Button>
                <Button variant="outline" @click="select(0)">
                  回频道发消息
                  <ArrowRight />
                </Button>
              </div>
            </div>
          </div>
        </div>
        <aside v-if="current" id="item-details" :class="{ shown: panel }" aria-label="事项详情">
          <header class="between">
            <h2>事项详情</h2>
            <span>#{{ m.id }}</span>
            <Button
              variant="ghost"
              class="toggle-panel"
              id="hide-details"
              aria-label="收起详情"
              @click="details(false)"
            >
              <X />
            </Button>
          </header>
          <section>
            <h3>
              <Users />
              协作范围
            </h3>
            <div class="between owner">
              <span class="row">
                <span class="avatar lead">晓</span>
                林晓
              </span>
              <small>{{ m.taken ? '已由你接管' : '默认主持' }}</small>
            </div>
            <template v-if="m.repair">
              <div
                v-for="s in [
                  ['订单服务', m.backAuth],
                  ['运营台', m.frontAuth],
                ]"
                :key="String(s[0])"
                class="between attr"
              >
                <span>
                  <Boxes />
                  {{ s[0] }}
                </span>
                <small>{{ ended(m) ? '授权已结束' : s[1] ? '限定修改' : '只读' }}</small>
              </div>
              <div v-if="m.invited" class="shared">契约专家 · 仅简报{{ m.shared ? '及复现记录' : '' }}</div>
              <Button
                v-if="canSend"
                variant="ghost"
                class="blue-link"
                :disabled="!local"
                @click="show(m.invited ? 'revoke' : 'invite')"
              >
                <UserPlus />
                {{ m.invited ? '撤销邀请' : '临时邀请专家' }}
              </Button>
            </template>
            <p v-else class="fine">
              只读核查 · {{ m.id === 22 ? '订单服务' : m.id === 23 ? '运营台、订单服务' : '按现有成员权限' }}
            </p>
          </section>
          <section>
            <h3>
              <ListChecks />
              验收条件
            </h3>
            <p v-if="m.repair && m.version > 1" class="shared">当前契约 v{{ m.version }} · 页面 F1</p>
            <div v-for="entry in evidence" :key="entry.text" class="check">
              <CircleCheck v-if="entry.state.endsWith('通过')" class="ok" />
              <Circle v-else-if="entry.state === '待检查'" />
              <CircleAlert v-else class="amber" />
              <span>
                {{ entry.text }}
                <small v-if="entry.state === '已过期'">· 旧版</small>
                <small v-else-if="entry.state === '待复验'">· 待复验</small>
              </span>
            </div>
            <Button variant="ghost" class="blue-link" @click="show('proof')">
              <FileCheck2 />
              查看证据
              <ChevronRight />
            </Button>
            <Button v-if="canSend" class="policy" variant="ghost" :disabled="!local" @click="show('policy')">
              <SlidersHorizontal />
              {{ closeLabel }}
              <ChevronRight />
            </Button>
          </section>
          <section>
            <h3>
              <Clock3 />
              自动预算
            </h3>
            <div
              v-for="b in [
                { label: '自动轮次', value: m.rounds, max: m.limit, unit: '轮' },
                { label: '累计活跃', value: m.minutes, max: m.timeLimit, unit: '分钟' },
              ]"
              :key="b.label"
              class="bar"
            >
              <div class="between">
                {{ b.label }}
                <span>{{ b.value }} / {{ b.max }} {{ b.unit }}</span>
              </div>
              <div>
                <i
                  :class="{ filled: b.value >= b.max }"
                  :style="{ width: Math.min(100, (b.value / b.max) * 100) + '%' }"
                ></i>
              </div>
            </div>
            <Collapsible v-model:open="more">
              <CollapsibleTrigger as-child>
                <Button variant="ghost" class="subtle">
                  如何计入预算？
                  <ChevronRight :class="{ turn: more }" />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent class="fine">
                各助手活跃时间相加，自动汇总也计一轮。手动首轮、排队和待批不计。连续两次相同阻塞且无新证据也会暂停。
              </CollapsibleContent>
            </Collapsible>
          </section>
          <Button v-if="canSend" class="stop" variant="ghost" @click="show('stop')">
            <Square />
            终止事项
          </Button>
        </aside>
      </div>
    </main>
  </div>

  <Dialog :open="open" @update:open="$event ? (open = true) : close()">
    <DialogContent class="sheet" @close-auto-focus="restore">
      <DialogHeader>
        <DialogTitle>{{ titles[modal] }}</DialogTitle>
        <DialogDescription>
          {{
            ['about', 'conversation', 'reset', 'choose', 'create', 'history'].includes(modal)
              ? '研发协作频道 · 本地模拟数据'
              : m.title + '　·　#' + m.id
          }}
        </DialogDescription>
      </DialogHeader>
      <template v-if="modal === 'scope'">
        <p>以下只包含本事项。未勾选的工程保持只读，原有专项审批继续有效。</p>
        <Label class="choice boxed">
          <Checkbox v-model="allowBack" :disabled="m.backAuth" />
          <span>
            <b>后端助手 · 订单服务 {{ m.backAuth ? '（已授权）' : '' }}</b>
            <small>检出 fix/order-page　·　修改分页参数约定和校验</small>
          </span>
        </Label>
        <Label class="choice boxed">
          <Checkbox v-model="allowFront" :disabled="m.frontAuth" />
          <span>
            <b>前端助手 · 运营台 {{ m.frontAuth ? '（已授权）' : '' }}</b>
            <small>检出 fix/page-filter　·　修改筛选状态和翻页请求</small>
          </span>
        </Label>
        <p class="fine">测试助手只读复验。允许修改本地文件，不提交、不发布。</p>
        <Label class="choice">
          <Checkbox v-model="auto" />
          即使发生以上写入，证据齐备也自动报结
        </Label>
        <p v-if="!hasScope" class="bad">请至少选择一个尚未授权的工程。</p>
        <footer>
          <Button variant="ghost" @click="decideScope(false)">拒绝本次申请</Button>
          <Button variant="outline" @click="close">取消</Button>
          <Button :disabled="!hasScope" @click="decideScope(true)">确认所选范围</Button>
        </footer>
      </template>
      <template v-else-if="modal === 'approve'">
        <p>后端助手已在订单服务开工，当前配置为“先询问”。本次只允许修改分页参数校验文件。</p>
        <div class="boxed">
          <b>订单服务 · fix/order-page</b>
          <p>OrderPageFilter.ts · 校验筛选值及缺省处理</p>
        </div>
        <p class="fine">
          {{
            m.taken
              ? '已接管。允许后仅继续当前轮，前端不会自动启动。'
              : '仅本轮有效。拒绝后保留事项授权与已收结果。'
          }}
        </p>
        <footer>
          <Button variant="outline" @click="approve(false)">拒绝本轮</Button>
          <Button @click="approve(true)">允许本轮修改</Button>
        </footer>
      </template>
      <template v-else-if="modal === 'invite' || modal === 'revoke'">
        <div class="boxed">
          <b>契约专家 · 频道外</b>
          <p>请核对分页参数缺省行为，仅给出建议。</p>
        </div>
        <Label v-if="modal === 'invite'" class="choice">
          <Checkbox v-model="shared" />
          同时共享脱敏复现记录
        </Label>
        <p v-if="modal === 'invite' ? shared : m.shared" class="fine">
          记录内容为“翻页请求缺少筛选值，接口返回全部订单”。
        </p>
        <p>
          {{
            modal === 'invite'
              ? '仅此事项有效。专家可回复或追问，不能写入、转派、再邀请或读取频道历史。'
              : '撤销后不能再取阅或投递。已共享资料无法收回，原回报仍留痕。'
          }}
        </p>
        <footer>
          <Button variant="outline" @click="close">取消</Button>
          <Button @click="expert(modal === 'invite')">{{ modal === 'invite' ? '确认邀请' : '确认撤销' }}</Button>
        </footer>
      </template>
      <template v-else-if="modal === 'take' || modal === 'resume' || modal === 'next'">
        <p v-if="modal === 'take'">
          暂停本事项的新分派、再派、自动续轮和汇总。已开工的本轮仍可按原审批继续并回报。独立交付不受影响。
        </p>
        <p v-else-if="modal === 'resume'">
          保留已用额度和回报，核对范围后只接续未完成工作。{{
            needsScope(m)
              ? '工程权限未齐，请先在本机补齐范围。'
              : full(m) && pendingWork(m)
                ? '预算不足，请先追加。'
                : ''
          }}
        </p>
        <p v-else>
          {{ m.taken ? '只手动办理这一步，接管保持生效。' : '已核对成员、预算和原权限，已完成部分不重跑。'
          }}{{ m.stale ? '前端确认 F1 兼容新契约，本次仅复验前三项。' : '' }}
        </p>
        <div class="boxed">
          <b>{{ modal === 'next' ? work[m.step] : candidateWork }}</b>
          <p>{{ counter }}</p>
          <p>{{ m.logs[0] }}</p>
          <p v-if="m.stale">需复验契约 v{{ m.version }} × 页面 F1</p>
        </div>
        <footer>
          <Button variant="outline" @click="close">取消</Button>
          <Button v-if="modal === 'take'" @click="take">确认接管</Button>
          <Button
            v-else-if="modal === 'resume'"
            :disabled="needsScope(m) || (full(m) && pendingWork(m))"
            @click="restoreHost"
          >
            确认恢复
          </Button>
          <Button v-else @click="oneStep">确认继续</Button>
        </footer>
      </template>
      <template v-else-if="modal === 'budget'">
        <p>已用 {{ counter }}。保留消耗，不扩大原有权利或解除接管。</p>
        <Label for="extra">
          为已耗尽的项目追加{{ m.rounds >= m.limit ? '轮次' : '' }}{{ m.minutes >= m.timeLimit ? '活跃分钟' : '' }}
        </Label>
        <Input
          id="extra"
          v-model="extra"
          inputmode="numeric"
          :aria-describedby="problem ? 'form-error' : undefined"
          :aria-invalid="!!problem"
          @input="problem = ''"
        />
        <footer>
          <Button variant="outline" @click="close">取消</Button>
          <Button @click="extend">确认追加</Button>
        </footer>
      </template>
      <template v-else-if="modal === 'policy'">
        <Label class="choice">
          <Checkbox v-model="auto" />
          满足证据和验收条件时自动报结{{ m.repair ? '，包括本次约定的写入' : '' }}
        </Label>
        <p>
          {{
            auto ? '已有必要回执均处理且无阻塞时，保存可能立即办结。' : '证据齐备后等待用户签收。'
          }}此设置只影响本事项，接管期间不自动报结。
        </p>
        <footer>
          <Button variant="outline" @click="close">取消</Button>
          <Button @click="setPolicy">保存方式</Button>
        </footer>
      </template>
      <template v-else-if="modal === 'proof' || modal === 'sign'">
        <div class="boxed">
          <b>{{ m.goal }}</b>
          <p v-if="m.repair">
            {{ m.back ? '订单服务已修改' : '订单服务未修改' }} · {{ m.front ? '运营台已修改' : '运营台未修改' }}
          </p>
          <p v-if="m.repair && m.back">后端助手 · 已补充订单服务筛选参数约定和校验，交付契约 v{{ m.version }}。</p>
          <p v-if="m.repair && m.front">
            前端助手 · 页面 F1 已修复翻页传参{{ m.stale ? '，待确认新版兼容性' : '，采用契约 v' + m.version }}。
          </p>
          <p v-if="m.repair">
            测试复现 · 页面 F0 × 订单服务 S0。选“已支付”时第一页正确，第二页请求遗漏筛选值，返回 3 条未支付订单。
          </p>
          <p v-if="m.verified">
            <b v-if="!m.checked" class="amber">
              {{
                m.verified !== m.version
                  ? '旧证据 · 当前契约 v' + m.version + '，需复验关联项'
                  : '退回前的记录 · 需复验所选范围'
              }}
              <br />
            </b>
            {{ proof(m) }}
          </p>
          <p v-else>尚未取得验收回报。</p>
        </div>
        <template v-if="m.repair">
          <div v-for="(check, i) in checks" :key="check" class="between">
            <span>{{ check }}</span>
            <b>
              {{ checkState(m, i) }}
              <small v-if="m.checkVersions[i]">· v{{ m.checkVersions[i] }}</small>
            </b>
          </div>
          <p v-if="m.verified" class="fine">
            测试助手 · {{ m.checked ? '本机样例' : '上次本机样例' }}，筛选“已支付”后翻到第二页，请求保留筛选，10
            行均已支付。清空后回第一页并移除参数，无匹配时显示空结果。未验证生产环境。
          </p>
        </template>
        <p v-else>{{ m.test }}</p>
        <p v-if="m.returned" class="preserved-text">退回记录 · {{ m.returned }}</p>
        <p v-if="modal === 'sign'">必要工作与回执已处理。签收仅办结本事项，不代表正式交付验收或发布许可。</p>
        <footer>
          <Button variant="outline" @click="close">返回</Button>
          <Button v-if="modal === 'sign'" :disabled="!local" @click="sign">确认签收</Button>
        </footer>
      </template>
      <template v-else-if="modal === 'version'">
        <p>
          模拟上游把契约 v{{ m.version }} 更新到 v{{
            m.version + 1
          }}，原三项关联证据将失效。空结果展示检查保持有效，事项原授权不变。
        </p>
        <footer>
          <Button variant="outline" @click="close">取消</Button>
          <Button @click="recheck(true)">应用新版本</Button>
        </footer>
      </template>
      <template v-else-if="modal === 'back'">
        <Label for="reason">需要补验什么？</Label>
        <Textarea
          id="reason"
          :aria-describedby="problem ? 'form-error' : undefined"
          v-model="note"
          :aria-invalid="!!problem && !note.trim()"
          placeholder="例如，核实第二页是否只包含筛选后的订单"
          @input="problem = ''"
        />
        <fieldset v-if="m.repair" class="review-options" :aria-describedby="problem ? 'form-error' : undefined">
          <legend>只重验勾选的项目</legend>
          <Label v-for="(check, index) in checks" :key="check" class="choice">
            <Checkbox
              :id="'review-' + index"
              :model-value="reviewChecks.includes(index)"
              @update:model-value="selectCheck(index, $event === true)"
            />
            {{ check }}
          </Label>
        </fieldset>
        <p class="fine">保留原结果和退回原因，无需重新修改工程。</p>
        <footer>
          <Button variant="outline" @click="close">取消</Button>
          <Button @click="recheck(false)">确认退回</Button>
        </footer>
      </template>
      <template v-else-if="modal === 'stop' || modal === 'reset'">
        <p>
          {{
            modal === 'stop'
              ? '结束本事项并请求中止在途工作。已发生的变更不会自动撤销，退出未核实时继续保护写入。独立交付保持原状态。'
              : '将清空本次模拟数据和未发送草稿，恢复三件示例事项和本机身份。'
          }}
        </p>
        <footer>
          <Button variant="outline" @click="close">取消</Button>
          <Button class="danger" @click="modal === 'stop' ? stop() : reset()">
            {{ modal === 'stop' ? '确认终止' : '确认重置' }}
          </Button>
        </footer>
      </template>
      <template v-else-if="modal === 'logs'">
        <p>最新记录在上 · {{ counter }}</p>
        <ol class="history-list">
          <li v-for="(entry, i) in m.logs" :key="i">{{ entry }}</li>
        </ol>
        <footer><Button variant="outline" @click="close">返回</Button></footer>
      </template>
      <template v-else-if="modal === 'draft'">
        <p>原事项已停止接收消息。可复制原文，或带上选人另建事项。不会继承原授权。</p>
        <p v-if="m.recipients.length">已选成员 · {{ m.recipients.join('、') }}</p>
        <p class="boxed preserved-text">{{ m.draft || '尚未填写正文' }}</p>
        <footer>
          <Button variant="outline" @click="close">返回</Button>
          <Button v-if="ended(m)" @click="show('create', true)">另建事项</Button>
        </footer>
      </template>
      <template v-else-if="modal === 'history'">
        <p>这里只读展示已结束的对话，当前对话和草稿保持原样。</p>
        <section v-for="(thread, i) in past" :key="past.length - i" class="archived">
          <h3>对话 {{ past.length - i }} · {{ thread.items.length }} 件事项</h3>
          <p v-for="(message, j) in thread.channel.messages" :key="j" class="preserved-text">
            <b>{{ message.author }}</b>
            　{{ message.body }}
          </p>
          <p v-if="hasDraft(thread.channel)" class="boxed preserved-text">
            未发草稿 · {{ thread.channel.recipients.join('、') }}　{{ thread.channel.draft }}
          </p>
          <Button
            v-for="item in thread.items"
            :key="item.id"
            variant="outline"
            class="route"
            @click="select(item.id)"
          >
            #{{ item.id }} {{ item.title }}
            <small>{{ status(item) }}{{ hasDraft(item) ? ' · 有草稿' : '' }}</small>
            <ChevronRight />
          </Button>
        </section>
        <footer><Button variant="outline" @click="close">返回</Button></footer>
      </template>
      <template v-else-if="modal === 'choose' || modal === 'conversation'">
        <p v-if="modal === 'choose'">有多件事可以续办。选择前不派发，取消会保留原文和选人。</p>
        <p v-else>
          {{
            openItems.length
              ? '仍有未结事项，旧对话暂不能转为只读。可回去办理，或在原对话另建事项。'
              : '全部事项已结束。原对话和草稿将转为只读，可从“历史对话”回看。新对话不会继承授权。'
          }}
        </p>
        <div v-if="modal === 'choose'" class="boxed">
          <p v-if="m.recipients.length">已选成员 · {{ m.recipients.join('、') }}</p>
          <p class="preserved-text">{{ m.draft }}</p>
        </div>
        <Button
          v-for="item in openItems"
          :key="item.id"
          variant="outline"
          class="route"
          :disabled="modal === 'choose' && item.step === 'stopping'"
          @click="modal === 'choose' ? send(item) : select(item.id)"
        >
          #{{ item.id }} {{ item.title }}
          <small>{{ status(item) }}</small>
          <ChevronRight />
        </Button>
        <footer>
          <Button variant="ghost" @click="close">取消</Button>
          <Button v-if="!openItems.length" @click="newConversation">确认新对话</Button>
          <Button v-else @click="show('create', modal === 'choose')">另建事项</Button>
        </footer>
      </template>
      <template v-else-if="modal === 'create'">
        <Label for="title">事项目标</Label>
        <Textarea
          id="title"
          :aria-describedby="problem ? 'form-error' : undefined"
          v-model="note"
          placeholder="例如，核对表单提示"
          :aria-invalid="!!problem"
          @input="problem = ''"
        />
        <p>
          本地示例 ·
          {{
            fromDraft && m.recipients.length === 1
              ? m.recipients[0] + '直接接收，林晓只跟踪'
              : '林晓主持，' +
                (fromDraft && m.recipients.length ? m.recipients.join('、') : '后端助手、前端助手') +
                '按职责核对'
          }}。只读核查，以成员反馈为验收条件，不操作真实工程。
        </p>
        <footer>
          <Button variant="outline" @click="close">取消</Button>
          <Button @click="create(note, fromDraft ? m.recipients : [])">建立并核对</Button>
        </footer>
      </template>
      <template v-else>
        <p>本原型不连接模型或工程。带“模拟”的按钮推进成员回报和版本变化，所有修改在刷新后清空。</p>
        <div class="boxed">
          <b>建议先演练分页修复</b>
          <p>
            确认两个工程 → 接管 → 办理本轮审批 → 模拟后端回报 → 恢复主持 → 模拟前端、测试和主持回报 → 核对签收。
          </p>
        </div>
        <p>
          点击频道名，试试普通问答、点名与“再验一次”。自由输入只演示路由和固定样例。其他两件事可演练只读报结、重启后追加预算并恢复汇总。
        </p>
        <footer><Button @click="close">继续演练</Button></footer>
      </template>
      <p v-if="problem" role="alert" id="form-error" class="bad">{{ problem }}</p>
    </DialogContent>
  </Dialog>
</template>
