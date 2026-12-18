<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import { useDocumentVisibility, useIntervalFn, usePreferredReducedMotion, useWindowFocus } from '@vueuse/core'
import {
  ArrowDown, ArrowRight, ArrowUp, BookOpen, Bot, Check, CircleAlert, Clock3, LayoutDashboard,
  ListChecks, LoaderCircle, PanelLeft, RotateCw, SlidersHorizontal, Square, Wrench,
} from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import diamond from '@/assets/project-icons/diamond.png?inline'
import cloud from '@/assets/project-icons/cloud.png?inline'
import bean from '@/assets/project-icons/bean.png?inline'

type Page = 'home' | 'agent' | 'jobs' | 'wiki'
type Phase = 'ready' | 'submitting' | 'receipt' | 'queued' | 'first' | 'writing' | 'tool' | 'finalizing' |
  'input' | 'approval' | 'stopping' | 'verifying' | 'done' | 'failed' | 'stopped'
type Scope = '交付工作台' | '团队知识库'
type ReadKind = 'refresh' | 'first' | 'append'
type Motion = 'run' | 'navigate' | ReadKind | null
type Attention = 'question' | 'summary' | 'row' | null

const pages = {
  home: { title: '本机工作台', label: '工作台', icon: LayoutDashboard },
  agent: { title: '交付前核对', label: 'AI Agent', icon: Bot },
  jobs: { title: '执行记录', label: '执行记录', icon: ListChecks },
  wiki: { title: '交付说明', label: '知识库', icon: BookOpen },
}
const pageOrder: Page[] = ['home', 'agent', 'jobs', 'wiki']
const phases: Record<Phase, string> = {
  ready: '可发送新任务', submitting: '正在提交任务', receipt: '提交结果待核对', queued: '正在排队',
  first: '等待首段回复', writing: '正在生成回复', tool: '正在读取交付记录', finalizing: '正在整理成果',
  input: '等待答复', approval: '等待授权', stopping: '正在停止', verifying: '本轮已结束，正在核对结果',
  done: '已完成', failed: '执行失败', stopped: '已停止',
}
const running: Phase[] = ['first', 'writing', 'tool', 'finalizing']
const terminal: Phase[] = ['done', 'failed', 'stopped']
const previewEvents = [
  ['tool', '开始 45 秒工具阶段'], ['input', '出现待答复'], ['approval', '出现待授权'],
  ['finalizing', '进入成果整理'], ['queued', '进入排队'], ['parallel', '作业 B 开始运行'], ['drop', '断开执行记录'],
  ['restore', '重连补读待答复'], ['receipt', '提交回执待核对'],
  ['verifying', '收到本轮结束信号'], ['done', '收到完成终态'],
  ['failed', '收到失败终态'], ['stopped', '收到停止终态'], ['old', '投送迟到的工具事件'],
  ['fast', '快速刷新（100 毫秒）'], ['slow', '慢刷新（7 秒）'],
  ['read', '慢首读（7 秒）'], ['more', '慢追加（7 秒）'],
  ['failRead', '同范围读取失败'], ['switchScope', '切换工程并返回旧响应'],
  ['deny', '收回当前工程访问权限'], ['failAnswer', '答复已受理、保存失败'],
] as const

const page = ref<Page>('agent')
const phase = ref<Phase>('ready')
const scope = ref<Scope>('交付工作台')
const priorPhase = ref<Phase>('ready')
const connected = ref(true)
const event = ref('tool')
const motion = ref<Motion>(null)
const attention = ref<Attention>(null)
const compactMotion = ref(false)
const focus = useWindowFocus()
const documentVisibility = useDocumentVisibility()
const preferredMotion = usePreferredReducedMotion()
const motionAllowed = computed(() => focus.value && documentVisibility.value === 'visible' &&
  preferredMotion.value !== 'reduce' && !compactMotion.value)

const prompt = ref('核对本轮验收范围，整理尚未处理的事项。')
const submitted = ref('')
const hasReply = ref(false)
const historyVisible = ref(true)
const historySheet = ref(false)
const showReadSummary = ref(true)
const observingHistory = ref(false)
const answerValue = ref('继续核对')
const answerError = ref('')
const answerBusy = ref(false)
const answerResult = ref('')
const answerFailure = ref(false)
const read = ref<ReadKind>()
const readVisible = ref(false)
const readError = ref('')
const hasRows = ref(true)
const canRead = ref(true)
const extraRow = ref(false)
const oldActivity = ref(false)
const secondJobRunning = ref(false)
const navigationWaiting = ref(false)
const beganAt = ref<number>()
const elapsed = ref(0)

const historyHeading = ref<HTMLElement>()
const viewport = ref<HTMLElement>()
const question = ref<HTMLElement>()
const atEnd = ref(true)
const summary = ref<HTMLElement>()
const table = ref<HTMLElement>()
const status = computed(() => phases[phase.value])
const isRunning = computed(() => running.includes(phase.value))
const isTerminal = computed(() => terminal.includes(phase.value))
const needsAnswer = computed(() => phase.value === 'input' || phase.value === 'approval')
const canSend = computed(() => (phase.value === 'ready' || terminal.includes(phase.value)) && !!prompt.value.trim())
const canStop = computed(() => connected.value && (isRunning.value || phase.value === 'queued' || needsAnswer.value))
const waitingLabel = computed(() => read.value === 'first' ? '正在读取执行记录' :
  read.value === 'append' ? '正在加载更多' : '正在刷新执行记录')
const otherJobs = computed(() => scope.value === '交付工作台' ? [
  { title: '比对项目材料版本', status: secondJobRunning.value ? '运行中' : '正在排队', time: '21:34' },
  { title: '核对本机依赖', status: '已完成', time: '21:28' },
] : [
  { title: '检查构建手册引用', status: '待答复', time: '21:30' },
  { title: '同步知识库目录', status: '已完成', time: '21:18' },
])

const timers = new Set<number>()
let motionTimer = 0
let attentionTimer = 0
let runRevision = 0
let readRevision = 0
let routeRevision = 0
let answerRevision = 0

function after(ms: number, action: () => void) {
  const timer = window.setTimeout(() => {
    timers.delete(timer)
    action()
  }, ms)
  timers.add(timer)
  return timer
}
function cancel(timer: number) {
  window.clearTimeout(timer)
  timers.delete(timer)
}
function clearMotion() {
  cancel(motionTimer)
  motion.value = null
}
function clearAttention() {
  cancel(attentionTimer)
  attention.value = null
}
watch(showReadSummary, (visible) => {
  if (!visible && motion.value === 'run' && page.value === 'agent') clearMotion()
})
watch(motionAllowed, (allowed) => {
  if (!allowed) {
    clearMotion()
    clearAttention()
  }
})
useIntervalFn(() => {
  if (beganAt.value !== undefined && !terminal.includes(phase.value)) {
    elapsed.value = Math.floor((Date.now() - beganAt.value) / 1000)
  }
}, 1000)
onScopeDispose(() => timers.forEach((timer) => window.clearTimeout(timer)))

function startMotion(kind: Exclude<Motion, null>) {
  if (!motionAllowed.value || motion.value === 'run' || (motion.value !== null && kind !== 'run')) return
  clearMotion()
  motion.value = kind
  motionTimer = after(4400, clearMotion)
}
function inView(target: HTMLElement | undefined, scroller?: HTMLElement) {
  if (!target?.getClientRects().length) return false
  const rect = target.getBoundingClientRect()
  const region = scroller?.getBoundingClientRect()
  return rect.bottom > Math.max(region?.top ?? 0, 0) &&
    rect.top < Math.min(region?.bottom ?? window.innerHeight, window.innerHeight)
}
function markAttention(origin: Page) {
  const observedPhase = phase.value
  void nextTick(() => {
    if (!motionAllowed.value || origin !== page.value || phase.value !== observedPhase) return
    if (origin === 'agent') {
      attention.value = inView(question.value, viewport.value) ? 'question' :
        inView(summary.value) ? 'summary' : null
    } else if (origin !== 'wiki' && inView(table.value?.querySelector<HTMLElement>('[data-current-job]') ?? undefined)) {
      attention.value = 'row'
    }
    if (attention.value) {
      cancel(attentionTimer)
      attentionTimer = after(620, clearAttention)
    }
  })
}
function stage(next: Phase, live = true) {
  if (phase.value === next) return
  clearAttention()
  phase.value = next
  answerError.value = ''
  if (running.includes(next)) {
    beganAt.value ??= Date.now()
    if (live && connected.value && page.value !== 'wiki' && (page.value !== 'agent' || showReadSummary.value)) startMotion('run')
  } else if (motion.value === 'run') {
    clearMotion()
  }
  if (needsAnswer.value) {
    followLatest()
    if (live && connected.value) markAttention(page.value)
  }
}
function startRound() {
  if (!canSend.value) return
  const run = ++runRevision
  beganAt.value = undefined
  elapsed.value = 0
  hasReply.value = false
  submitted.value = prompt.value.trim()
  stage('submitting')
  after(260, () => {
    if (run !== runRevision) return
    prompt.value = ''
    stage('first')
  })
  after(1300, () => {
    if (run !== runRevision) return
    hasReply.value = true
    stage('writing')
    followLatest()
  })
  after(2200, () => {
    if (run !== runRevision) return
    playTool()
  })
}
function playTool() {
  const run = ++runRevision
  connected.value = true
  if (terminal.includes(phase.value) || phase.value === 'ready') {
    beganAt.value = undefined
    elapsed.value = 0
    answerResult.value = ''
  }
  submitted.value ||= '核对本轮验收范围，整理尚未处理的事项。'
  hasReply.value = true
  stage('tool')
  after(45000, () => {
    if (run === runRevision && connected.value && phase.value === 'tool') stage('finalizing')
  })
  followLatest()
}
function sendFromKeyboard(key: KeyboardEvent) {
  if (key.isComposing || key.repeat || key.keyCode === 229) return
  key.preventDefault()
  startRound()
}
function stopRound() {
  if (!canStop.value) return
  ++runRevision
  stage('stopping')
}
function changePage(target: Page, delay = 0) {
  const route = ++routeRevision
  navigationWaiting.value = false
  if (motion.value === 'navigate') clearMotion()
  if (target === page.value) return
  const move = () => {
    if (route !== routeRevision) return
    clearMotion()
    clearAttention()
    page.value = target
    navigationWaiting.value = false
    if (target === 'agent') followLatest()
  }
  if (!delay) move()
  else {
    after(160, () => {
      if (route !== routeRevision || page.value === target) return
      navigationWaiting.value = true
      startMotion('navigate')
    })
    after(delay, move)
  }
}
function load(kind: ReadKind, ms: number, fail = false, target = scope.value) {
  if (!canRead.value && target === scope.value) return
  const request = ++readRevision
  if (motion.value === read.value) clearMotion()
  if (target !== scope.value || kind === 'first') {
    scope.value = target
    hasRows.value = false
    extraRow.value = false
    canRead.value = true
  }
  read.value = kind
  readError.value = ''
  readVisible.value = false
  after(kind === 'first' ? 160 : 180, () => {
    if (request !== readRevision || read.value !== kind) return
    readVisible.value = true
    if (page.value !== 'wiki') startMotion(kind)
  })
  after(ms, () => {
    if (request !== readRevision) return
    read.value = undefined
    readVisible.value = false
    if (motion.value === kind) clearMotion()
    if (fail) readError.value = '刷新失败。可以重试读取当前工程。'
    else {
      hasRows.value = true
      if (kind === 'append') extraRow.value = true
    }
  })
}
function removeAccess() {
  ++readRevision
  if (motion.value === read.value) clearMotion()
  read.value = undefined
  readVisible.value = false
  canRead.value = false
  hasRows.value = false
  readError.value = '当前工程的访问权限已收回'
}
function watchScroll() {
  const area = viewport.value
  if (area) atEnd.value = area.scrollHeight - area.scrollTop - area.clientHeight < 28
}
function followLatest() {
  if (!atEnd.value) return
  void nextTick(() => {
    if (viewport.value) viewport.value.scrollTop = viewport.value.scrollHeight
  })
}
function readEarlier() {
  observingHistory.value = true
  void nextTick(() => {
    if (viewport.value) viewport.value.scrollTop = 0
    historyHeading.value?.focus({ preventScroll: true })
    watchScroll()
  })
}
function toLatest() {
  atEnd.value = true
  followLatest()
}
function locateQuestion() {
  if (page.value !== 'agent') changePage('agent')
  void nextTick(() => {
    question.value?.scrollIntoView({ block: 'nearest' })
    question.value?.focus({ preventScroll: true })
  })
}
function answer() {
  if (!needsAnswer.value || !connected.value || answerBusy.value) return
  const candidate = phase.value
  const attempt = ++answerRevision
  answerBusy.value = true
  answerError.value = ''
  after(520, () => {
    if (attempt !== answerRevision) return
    answerBusy.value = false
    if (candidate !== phase.value) return
    if (answerFailure.value) {
      answerFailure.value = false
      answerError.value = '答复已经受理，保存结果待核对。填写内容已保留。'
      return
    }
    answerResult.value = candidate === 'approval' ? '已确认本轮授权' : '已保存答复：' + answerValue.value
    stage('finalizing')
  })
}
function verifyAnswer() {
  if (!answerError.value || answerBusy.value || !connected.value) return
  const candidate = phase.value
  const attempt = ++answerRevision
  answerBusy.value = true
  after(380, () => {
    if (attempt !== answerRevision) return
    answerBusy.value = false
    if (candidate !== phase.value) return
    answerResult.value = candidate === 'approval' ? '已读回本轮授权' : '已读回答复：' + answerValue.value
    stage('finalizing', false)
  })
}
function replay() {
  const selected = event.value
  switch (selected) {
    case 'parallel': secondJobRunning.value = true; return
    case 'tool': playTool(); return
    case 'drop':
      if (!terminal.includes(phase.value)) {
        priorPhase.value = phase.value
        connected.value = false
        ++runRevision
        clearMotion()
        clearAttention()
      }
      return
    case 'restore':
      connected.value = true
      if (!terminal.includes(phase.value)) stage('input', false)
      return
    case 'old':
      oldActivity.value = true
      return
    case 'fast': load('refresh', 100); return
    case 'slow': load('refresh', 7000); return
    case 'read': changePage('jobs'); load('first', 7000); return
    case 'more': load('append', 7000); return
    case 'failRead': load('refresh', 800, true); return
    case 'switchScope':
      changePage('jobs')
      load('refresh', 900)
      load('first', 350, false, scope.value === '交付工作台' ? '团队知识库' : '交付工作台')
      return
    case 'deny': removeAccess(); return
    case 'failAnswer':
      answerFailure.value = true
      if (!needsAnswer.value) stage('input')
      return
  }
  ++runRevision
  if (!terminal.includes(phase.value)) stage(selected as Phase)
}
function reset() {
  timers.forEach((timer) => window.clearTimeout(timer))
  timers.clear()
  ++runRevision
  ++readRevision
  ++routeRevision
  ++answerRevision
  motion.value = null
  attention.value = null
  page.value = 'agent'
  phase.value = 'ready'
  scope.value = '交付工作台'
  priorPhase.value = 'ready'
  connected.value = true
  event.value = 'tool'
  compactMotion.value = false
  beganAt.value = undefined
  elapsed.value = 0
  submitted.value = ''
  hasReply.value = false
  historyVisible.value = true
  historySheet.value = false
  observingHistory.value = false
  showReadSummary.value = true
  prompt.value = '核对本轮验收范围，整理尚未处理的事项。'
  answerValue.value = '继续核对'
  answerError.value = ''
  answerResult.value = ''
  answerBusy.value = false
  answerFailure.value = false
  read.value = undefined
  readVisible.value = false
  readError.value = ''
  navigationWaiting.value = false
  canRead.value = true
  hasRows.value = true
  extraRow.value = false
  oldActivity.value = false
  secondJobRunning.value = false
  atEnd.value = true
  followLatest()
}
</script>

<template>
  <div class="review-shell" :data-static="compactMotion" :data-page="page">
    <div class="workbench-frame">
      <nav class="review-rail" aria-label="主导航">
        <div class="rail-brand"><img class="pi-felt-avatar" :src="bean" width="26" height="26" alt="" draggable="false" /></div>
        <Button v-for="key in pageOrder" :key="key" variant="ghost" class="rail-action"
          :aria-label="pages[key].label" :title="pages[key].label" :aria-current="page === key ? 'page' : undefined"
          @click="changePage(key)">
          <component :is="pages[key].icon" :size="18" aria-hidden="true" />
        </Button>
      </nav>

      <main v-if="page === 'agent'" class="agent-layout" :data-history="historyVisible">
        <aside v-if="historyVisible" class="session-rail" aria-label="会话列表">
          <div class="session-heading"><h2>会话</h2><Badge variant="secondary">交付工作台</Badge></div>
          <Button class="session-current" variant="secondary" aria-current="true" @click="toLatest">
            <img class="pi-felt-avatar" :src="cloud" width="23" height="23" alt="" draggable="false" />
            <span><strong>交付前核对</strong><small>Grok Build · {{ status }}</small></span>
          </Button>
          <Button class="session-current" variant="ghost" @click="readEarlier">
            <img class="pi-felt-avatar" :src="diamond" width="23" height="23" alt="" draggable="false" />
            <span><strong>上轮核对记录</strong><small>Pi · 已完成</small></span>
          </Button>
        </aside>

        <section class="agent-stage" aria-label="当前会话">
          <header class="agent-header">
            <Button variant="ghost" class="desktop-history" size="icon" :aria-expanded="historyVisible"
              aria-label="会话历史" title="会话历史" @click="historyVisible = !historyVisible">
              <PanelLeft :size="17" aria-hidden="true" />
            </Button>
            <Sheet v-model:open="historySheet">
              <SheetTrigger as-child>
                <Button variant="ghost" class="mobile-history" size="icon" aria-label="会话历史">
                  <PanelLeft :size="17" aria-hidden="true" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" class="history-drawer">
                <SheetHeader>
                  <SheetTitle>会话历史</SheetTitle>
                  <SheetDescription>查看当前会话或上轮核对记录。</SheetDescription>
                </SheetHeader>
                <Button variant="secondary" @click="historySheet = false; toLatest()">交付前核对</Button>
                <Button variant="outline" @click="historySheet = false; readEarlier()">上轮核对记录</Button>
              </SheetContent>
            </Sheet>
            <img class="pi-felt-avatar" :src="cloud" width="31" height="31" alt="" draggable="false" />
            <div class="agent-title"><h1>交付前核对</h1><p>Grok Build · 交付工作台</p></div>
            <Button variant="ghost" size="icon" aria-label="会话摘要" title="会话摘要"
              :aria-expanded="showReadSummary" @click="showReadSummary = !showReadSummary">
              <ListChecks :size="17" aria-hidden="true" />
            </Button>
          </header>

          <div v-if="showReadSummary" class="agent-summary">
            <div class="status-line" role="status">
              <span class="status-dot" :data-running="isRunning && connected" :data-playing="motion === 'run'" aria-hidden="true"></span>
              <span v-if="!connected && !isTerminal">正在重新连接执行记录</span>
              <span v-else>{{ status }}</span>
              <span v-if="!connected" class="quiet">{{ isTerminal ? '执行记录未连通' : '上次状态 · ' + phases[priorPhase] }}</span>
            </div>
            <time v-if="beganAt !== undefined" class="elapsed" :datetime="'PT' + elapsed + 'S'">{{ elapsed }} 秒</time>
            <div v-if="needsAnswer" ref="summary" class="attention-summary" :data-highlight="attention === 'summary'">
              <Button variant="outline" size="sm" @click="locateQuestion">{{ phase === 'approval' ? '查看授权' : '查看待答复' }}</Button>
            </div>
            <div v-if="readVisible" class="inline-wait" role="status" :data-playing="motion === read">
              <LoaderCircle :size="13" aria-hidden="true" />{{ waitingLabel }}
            </div>
          </div>

          <div ref="viewport" class="conversation" aria-label="会话正文" @scroll.passive="watchScroll">
            <div class="conversation-content">
              <section v-if="observingHistory" class="older" aria-labelledby="previous-round">
                <h2 id="previous-round" ref="historyHeading" tabindex="-1">上轮核对记录</h2>
                <p>已对照交付清单核实原始材料和记录。本轮继续核对来源与待处理结果。</p>
                <ul>
                  <li v-for="index in 10" :key="index">核对项 {{ index }} · 材料已读取，来源确认完成</li>
                </ul>
              </section>
              <div class="round-date"><Clock3 :size="14" aria-hidden="true" /> 本轮执行</div>
              <p class="user-message">{{ submitted || '请核对交付清单与本轮完成条件。' }}</p>
              <article class="assistant-reply">
                <img class="pi-felt-avatar" :src="cloud" width="27" height="27" alt="" draggable="false" />
                <div>
                  <strong>Grok Build</strong>
                  <p v-if="hasReply">我已读到交付说明，正在对照执行记录、成果来源和仍需核实的事项。</p>
                  <p v-else>发送本轮要求后，执行阶段和结果会显示在这里。</p>
                  <div v-if="isRunning && hasReply" class="tool-line">
                    <Wrench :size="15" aria-hidden="true" /><span>{{ status }}</span>
                    <Button size="sm" variant="ghost" @click="load('append', 7000)">加载更早活动</Button>
                  </div>
                  <p v-if="oldActivity" class="quiet">已补读历史活动 · 读取交付清单</p>
                  <p v-if="answerResult" class="completed"><Check :size="14" aria-hidden="true" />{{ answerResult }}</p>
                  <p v-if="phase === 'done'" class="completed"><Check :size="14" aria-hidden="true" />执行结束，成果待核对。</p>
                  <Alert v-if="phase === 'failed'" variant="destructive" class="round-alert">
                    <CircleAlert :size="16" aria-hidden="true" />
                    <AlertTitle>读取源材料失败</AlertTitle>
                    <AlertDescription>已收到的回复仍可查看。核对材料后可以继续。</AlertDescription>
                  </Alert>
                </div>
              </article>
              <section v-if="needsAnswer" ref="question" tabindex="-1" class="question-card"
                aria-labelledby="question-heading" :data-highlight="attention === 'question'">
                <h2 id="question-heading">{{ phase === 'approval' ? '核对本轮授权' : '你希望继续核对哪些材料？' }}</h2>
                <p>{{ phase === 'approval' ? '仅在这次原型中模拟授权确认。' : '已读取交付清单，可以继续检查历史成果或先保留当前结论。' }}</p>
                <Select v-if="phase === 'input'" v-model="answerValue">
                  <SelectTrigger aria-label="答复选项"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="继续核对">继续核对</SelectItem><SelectItem value="先保留">先保留</SelectItem></SelectContent>
                </Select>
                <div class="question-actions">
                  <Button size="sm" :disabled="answerBusy || !connected || !!answerError" @click="answer">
                    {{ answerBusy ? '正在保存' : phase === 'approval' ? '确认授权' : '保存答复' }}
                  </Button>
                  <Button v-if="answerError" size="sm" variant="outline" :disabled="answerBusy || !connected" @click="verifyAnswer">刷新核对</Button>
                </div>
                <p v-if="answerError" class="error-text" role="status">{{ answerError }}</p>
              </section>
            </div>
          </div>

          <div class="composer-area">
            <Button v-if="!atEnd" class="jump-latest" size="sm" variant="outline" @click="toLatest">
              <ArrowDown :size="14" aria-hidden="true" />返回最新
            </Button>
            <div class="composer">
              <Textarea v-model="prompt" aria-label="给 Agent 的任务要求" placeholder="输入本轮要求" rows="2" @keydown.enter.exact="sendFromKeyboard" />
              <div class="composer-actions">
                <Button variant="ghost" size="sm" @click="readEarlier"><Clock3 :size="14" aria-hidden="true" />阅读上轮</Button>
                <Button v-if="canStop" variant="outline" size="icon" aria-label="停止本轮" @click="stopRound">
                  <Square :size="15" aria-hidden="true" />
                </Button>
                <Button v-else size="icon" aria-label="发送任务" :disabled="!canSend" @click="startRound">
                  <ArrowUp :size="17" aria-hidden="true" />
                </Button>
              </div>
            </div>
          </div>
        </section>
      </main>

      <main v-else-if="page === 'wiki'" class="simple-page">
        <header class="page-heading"><div><p class="quiet">交付工作台 / 知识库</p><h1>交付说明</h1></div></header>
        <article class="doc-panel">
          <h2>验收时点</h2>
          <p>同一轮可回看已读证据、未核对材料与实际结果。离开工作台阅读时，后台结果会保留到原轮。</p>
          <h2>材料和结果</h2>
          <p>使用执行记录查看已保存的作业。需要面对面的核对由原待处理入口继续。</p>
          <Button variant="outline" @click="changePage('home')">返回工作台<ArrowRight :size="14" aria-hidden="true" /></Button>
        </article>
      </main>

      <main v-else class="simple-page">
        <header class="page-heading">
          <div><p class="quiet">{{ scope }}</p><h1>{{ pages[page].title }}</h1></div>
          <Button variant="outline" :disabled="!canRead || !!read" @click="load('refresh', 7000)">
            <RotateCw :size="14" aria-hidden="true" />刷新
          </Button>
        </header>
        <Alert v-if="readError" variant="destructive" class="read-error">
          <CircleAlert :size="16" aria-hidden="true" />
          <AlertTitle>{{ readError }}</AlertTitle>
          <AlertDescription v-if="hasRows">当前范围上次读回的结果仍可查看。</AlertDescription>
          <Button v-if="canRead" variant="outline" size="sm" @click="load('refresh', 650)">重试</Button>
        </Alert>
        <section v-if="canRead" ref="table" class="records-panel" aria-label="执行与待处理">
          <header class="records-header">
            <div><h2>{{ page === 'home' ? '执行与待处理' : '本机作业' }}</h2><p class="quiet">当前工程 · {{ scope }}</p></div>
            <div v-if="readVisible && read !== 'append'" class="inline-wait" role="status" :data-playing="motion === 'refresh'">
              <LoaderCircle :size="15" aria-hidden="true" />{{ waitingLabel }}
            </div>
            <Button v-if="page === 'home'" variant="outline" size="sm" @click="changePage('jobs', 850)">
              查看执行记录<ArrowRight :size="14" aria-hidden="true" />
            </Button>
          </header>
          <div v-if="!hasRows" class="skeleton-group" :data-playing="readVisible && motion === 'first'" :data-visible="readVisible"
            aria-hidden="true"><Skeleton v-for="index in 3" :key="index" class="skeleton-row" /></div>
          <Table v-else>
            <TableHeader><TableRow><TableHead>执行</TableHead><TableHead>状态</TableHead><TableHead>最近更新</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
            <TableBody>
              <TableRow v-if="scope === '交付工作台'" data-current-job :data-highlight="attention === 'row'">
                <TableCell>交付前核对</TableCell>
                <TableCell>
                  <Badge variant="secondary" class="record-badge">
                    <span class="status-dot" :data-running="isRunning && connected" :data-playing="motion === 'run'" aria-hidden="true"></span>
                    {{ connected || isTerminal ? status : '连接待核对' }}
                  </Badge>
                </TableCell>
                <TableCell>刚刚</TableCell>
                <TableCell><Button size="sm" variant="ghost" @click="needsAnswer ? locateQuestion() : changePage('agent')">
                  {{ needsAnswer ? '查看待处理' : '打开会话' }}<ArrowRight :size="14" aria-hidden="true" />
                </Button></TableCell>
              </TableRow>
              <TableRow v-for="job in otherJobs" :key="job.title">
                <TableCell>{{ job.title }}</TableCell><TableCell><Badge variant="secondary">{{ job.status }}</Badge></TableCell>
                <TableCell>{{ job.time }}</TableCell><TableCell></TableCell>
              </TableRow>
              <TableRow v-if="extraRow"><TableCell>重新读取原始材料</TableCell><TableCell>已完成</TableCell><TableCell>20:18</TableCell><TableCell></TableCell></TableRow>
            </TableBody>
          </Table>
          <footer v-if="hasRows" class="records-footer">
            <Button variant="ghost" size="sm" :disabled="!!read || extraRow" @click="load('append', 7000)">加载更多</Button>
            <span v-if="readVisible && read === 'append'" class="inline-wait" role="status" :data-playing="motion === 'append'">
              <LoaderCircle :size="13" aria-hidden="true" />{{ waitingLabel }}
            </span>
          </footer>
        </section>
      </main>
      <div v-if="navigationWaiting" class="navigation-wait" :data-playing="motion === 'navigate'" role="status">
        <span aria-hidden="true"></span>正在打开页面
      </div>
    </div>

    <footer class="review-controls" aria-label="原型回放控制">
      <div class="review-caption"><SlidersHorizontal :size="16" aria-hidden="true" /><span>模拟事件</span></div>
      <Select v-model="event">
        <SelectTrigger class="event-select" aria-label="选择模拟事件"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem v-for="[key, name] in previewEvents" :key="key" :value="key">{{ name }}</SelectItem></SelectContent>
      </Select>
      <Button size="sm" @click="replay">触发</Button>
      <Button size="sm" variant="outline" :aria-pressed="compactMotion" @click="compactMotion = !compactMotion">静态反馈</Button>
      <Button size="sm" variant="ghost" @click="reset">重置</Button>
    </footer>
  </div>
</template>
