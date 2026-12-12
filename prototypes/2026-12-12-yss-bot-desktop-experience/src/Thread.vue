<script lang="ts">
// 同一个等待状态只提示一次。
const seenRequests = new WeakSet<object>()
</script>
<script setup lang="ts">
import { ref, computed, nextTick, onBeforeUnmount, watch, onActivated, onDeactivated } from 'vue'
import {
  ArrowUp,
  ChevronRight,
  ArrowDown,
  Inbox,
  CornerUpLeft,
  CircleCheck,
  Plus,
  Square,
  Settings2,
  ListChecks,
  Sparkles,
  Copy,
  Workflow,
  ChevronDown,
  Users,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon } from '@/components/ui/input-group'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuContent,
} from '@/components/ui/dropdown-menu'
import { useResizeObserver } from '@vueuse/core'
import QueueShelf from './QueueShelf.vue'
import ApprovalCard from './ApprovalCard.vue'
import AnswerCard from './AnswerCard.vue'
import BotAvatar from '@/views/Bots/components/BotAvatar.vue'

import BotComposerInput from '@/views/Bots/components/BotComposerInput.vue'
import type { BotQuestion, BotComposerReference } from '@/services/workbench-bots'
import { assistants, members } from './catalog'
import { online } from './offline'

import { stopTask, beginRound, type Task } from './model'
const {
  task: t,
  archived,
  baseline,
  nextItem,
  focusOnOpen,
} = defineProps<{
  task: Task
  archived: boolean
  baseline: boolean
  focusOnOpen: boolean
  nextItem?: { id: string; title: string }
}>()
const feedback = ref<'waiting' | 'replied' | 'finished'>()
if (!seenRequests.has(t) && !archived && !baseline && (t.phase === 'review' || t.phase === 'handoff')) {
  seenRequests.add(t)
  feedback.value = 'waiting'
}
watch(
  () => [t.phase, t.receipt] as const,
  ([phase, receipt], [previous, oldReceipt]) => {
    if (archived || baseline || t.stopped) feedback.value = undefined
    else if (phase === 'finished' && previous !== 'finished') feedback.value = 'finished'
    else if (receipt && receipt !== oldReceipt) feedback.value = 'replied'
    else if (phase === 'review' && previous !== 'review') feedback.value = 'waiting'
  },
)
const emit = defineEmits<{ settings: []; unsupported: []; restore: []; next: [id: string]; overview: [] }>()
const bot = computed(() => assistants[t.author])
const channel = computed(() => t.agent === 3)
const recipient = computed(() =>
  channel.value ? members.find((m) => m === assistants[t.recipient ?? 0]) : assistants[t.agent],
)
const runtime = computed(() => (recipient.value ?? bot.value).settings.runtime)
const host = computed(() => (runtime.value.host === 'dsh' ? 'DeepSeek Harness' : 'Pi'))
const checking = computed(() => !!t.request)
const busy = computed(() => !t.stopped && ['review', 'running', 'handoff', 'unknown'].includes(t.phase))
const waiting = computed(() => t.phase === 'review' || t.phase === 'handoff')
const canSend = computed(
  () => online.value && !archived && !busy.value && !checking.value && !!recipient.value && !!t.draft.trim(),
)
const writable = computed(() => t.phase === 'running' && t.writeGranted)
const progress = computed(() =>
  checking.value
    ? '核对回执中'
    : t.stopped
      ? '已停止'
      : t.phase === 'review'
        ? t.type === 'question'
          ? '等你答复'
          : '等待确认'
        : t.phase === 'handoff'
          ? '等待接管'
          : t.phase === 'running'
            ? '运行中'
            : '已完成',
)
const draftHint = computed(() =>
  checking.value
    ? '下一轮草稿，核对回执后可发送'
    : waiting.value
      ? t.type === 'question'
        ? '下一轮草稿，当前问题请在上方答复'
        : '下一轮草稿，请先处理上方申请'
      : busy.value
        ? '下一轮草稿，本轮结束后可发送'
        : '向助手发送任务，可粘贴或拖入图片…',
)
const afterDecision = computed(
  () => t.receipt && !checking.value && ['question', 'write', 'window'].includes(t.type) && !archived,
)
const question = computed<BotQuestion>(() => ({
  id: 'discount',
  eventId: 1,
  prompt: '账单导出时，没有折扣的订单应当显示什么？',
  reason: '留空表示没有记录，显示 0 表示折扣金额为零。',
  options: ['留空', '显示 0', '显示短横线（—）'].map((label) => ({ label })),
  state: t.answer ? 'answered' : t.stopped ? 'closed' : 'open',
  answer: t.answer || null,
  closeReason: t.stopped ? 'stopped' : undefined,
}))
const refs = ref<BotComposerReference[]>([])
const deliveryOpen = ref(false)
const tip = ref('')
const traceOpen = ref(false)
const copied = ref(false)
const scroller = ref<HTMLElement>()
let copyTimer: number
const reading = ref(false)
let savedY: number | undefined
const queueOpen = ref(false)
watch(queueOpen, (v) => {
  if (v) deliveryOpen.value = false
})
watch(deliveryOpen, (v) => {
  if (v) queueOpen.value = false
})
let active = false
let messageTimer: number
function measureReading() {
  const e = scroller.value
  if (active && e?.isConnected && e.clientHeight) {
    savedY = e.scrollTop
    reading.value = e.scrollHeight - e.scrollTop - e.clientHeight > 70
  }
}
function latest() {
  const e = scroller.value
  if (e) e.scrollTop = e.scrollHeight
}
function locate() {
  const e = scroller.value
  if (!e?.isConnected) return
  const target = e.querySelector<HTMLElement>('.current-round [data-bot-question]')
  if (target && (waiting.value || checking.value)) {
    if (focusOnOpen) target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest' })
  } else if (t.phase === 'draft') document.getElementById('bot-draft')?.focus()
  else e.scrollTop = savedY ?? e.scrollHeight
  measureReading()
}
// 队列与设置区展开后，优先保留当前操作。用户主动向上阅读时不抢滚动位置。
useResizeObserver(scroller, () => {
  const e = scroller.value
  if (!active || !e?.isConnected || !waiting.value || t.history.length || !e.clientHeight) return
  const panel = e.querySelector<HTMLElement>('.current-round .decision-row,.current-round .bot-question')
  if (!panel) return
  const delta = panel.getBoundingClientRect().bottom - e.getBoundingClientRect().bottom + 12
  if (delta > 0) e.scrollTop += delta
})
onActivated(() => {
  active = true
  nextTick(locate)
})
onDeactivated(() => {
  active = false

  traceOpen.value = false
  tip.value = ''
})
watch(
  () => t.history.length,
  async () => {
    await nextTick()
    if (active) latest()
  },
)
watch(
  () => t.phase,
  () => {
    tip.value = ''
  },
)
function send() {
  if (!canSend.value || !recipient.value) {
    if ((busy.value || checking.value) && t.draft.trim()) {
      tip.value = checking.value
        ? '草稿已保留，原请求核对完成后可发送。'
        : waiting.value
          ? '草稿已保留，请先处理上方待办。'
          : '草稿已保留，本轮结束后可发送。'
      clearTimeout(messageTimer)
      messageTimer = window.setTimeout(() => (tip.value = ''), 4200)
    }
    return
  }
  const author = assistants.indexOf(recipient.value)
  if (author < 0 || !beginRound(t, t.draft.trim(), author)) return
  refs.value = []
  deliveryOpen.value = false
  nextTick(latest)
}
function changeReferences(text: string, entries: BotComposerReference[]) {
  t.draft = text
  refs.value = entries
}
function selectRecipient(text: string, id: string) {
  t.recipient = assistants.findIndex((m) => m.id === id && members.includes(m))
  t.draft = text
}
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
    clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => (copied.value = false), 1400)
  } catch {
    emit('unsupported')
  }
}
function quote(text: string) {
  t.draft = '> ' + text + '\n' + t.draft
  nextTick(() => document.getElementById('bot-draft')?.focus())
}
onBeforeUnmount(() => {
  clearTimeout(messageTimer)
  clearTimeout(copyTimer)
})
</script>
<template>
  <div class="bot-conversation-shell">
    <div
      ref="scroller"
      @scroll.passive="measureReading"
      v-scroll-edges
      class="bot-conversation scroll-fade-y"
      :aria-label="channel ? '频道消息' : '助手消息'"
    >
      <div class="bot-messages">
        <article
          v-for="(prior, i) in t.history"
          :key="i"
          class="bot-round prior-round"
          :aria-label="'历史轮次 ' + (i + 1)"
        >
          <div class="bot-user">
            <p>{{ prior.conversation[0]?.text }}</p>
          </div>
          <section class="bot-round-assistant">
            <header class="bot-round-meta">
              <BotAvatar :avatar="assistants[prior.author].settings.avatar" :size="24" />
              <strong>{{ assistants[prior.author].settings.name }}</strong>
              <span class="muted"
                >{{ prior.time }} · {{ prior.stopped ? '已停止' : '已完成' }} ·
                {{ prior.writeGranted ? '本轮曾获写入授权' : '只读' }}</span
              >
            </header>
            <p v-if="prior.conversation[1]?.who === '助手'">{{ prior.conversation[1].text }}</p>
            <ApprovalCard
              v-if="['write', 'window'].includes(prior.type)"
              :round="prior"
              :task="t"
              :baseline="baseline"
              archived
            />
            <p v-else-if="prior.type === 'question'">
              {{ question.prompt }}　{{ prior.answer ? '已收到答复 · ' + prior.answer : '未答复' }}
            </p>
            <p
              v-if="prior.summary !== prior.receipt?.detail && prior.summary !== prior.conversation[1]?.text"
              class="muted"
            >
              {{ prior.summary }}
            </p>
          </section>
        </article>
        <article v-if="t.conversation.length" class="bot-round current-round" tabindex="-1">
          <div class="bot-user">
            <div class="min-w-0">
              <p>{{ t.conversation[0].text }}</p>
            </div>
            <div class="bot-user-actions">
              <Button
                variant="ghost"
                size="icon-sm"
                :aria-label="copied ? '已复制' : '复制消息'"
                :title="copied ? '已复制' : '复制消息'"
                @click="copy(t.conversation[0].text)"
                ><CircleCheck v-if="copied" /><Copy v-else
              /></Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="引用消息"
                title="引用消息"
                @click="quote(t.conversation[0].text)"
                ><CornerUpLeft
              /></Button>
            </div>
          </div>
          <section class="bot-round-assistant">
            <header class="bot-round-meta">
              <span
                class="bot-avatar-live"
                :data-active="busy || undefined"
                :data-feedback="feedback"
                @animationend="feedback = undefined"
                ><BotAvatar :avatar="bot.settings.avatar" :size="24"
              /></span>
              <strong>{{ bot.settings.name }}</strong><span class="muted"
                >{{ bot.settings.runtime.host === 'dsh' ? 'DeepSeek Harness' : 'Pi' }} ·
                {{ writable ? '读写' : '只读' }}</span
              >
              <span
                class="bot-ui-pill tabular-nums"
                :data-tone="t.phase === 'review' ? 'brand' : 'neutral'"
                role="status"
                ><span class="bot-ui-dot" />{{ progress }}</span
              >
            </header>
            <div v-if="t.conversation[1]?.who === '助手'" class="bot-stream-message">
              <div class="conversation-message">
                <div class="conversation-message-body" data-slot="message-content">
                  <div class="source-markdown typeset">
                    <p>{{ t.conversation[1].text }}</p>
                  </div>
                </div>
              </div>
            </div>
            <AnswerCard
              v-if="t.type === 'question'"
              :question="question"
              :task-id="t.id"
              :disabled="!online || archived || t.phase !== 'review'"
            />
            <ApprovalCard
              v-else-if="t.type === 'write' || t.type === 'window'"
              :task="t"
              :round="t"
              :baseline="baseline"
              :archived="archived"
            />
            <p v-else-if="!t.stopped" class="preview-result">{{ t.summary }}</p>
            <p
              v-if="
                t.receipt?.tone === 'success' &&
                t.phase === 'running' &&
                t.type !== 'question' &&
                t.receipt.detail !== t.summary
              "
              class="muted"
            >
              {{ t.summary }}
            </p>
            <div class="bot-round-actions">
              <Button
                size="sm"
                variant="ghost"
                class="bot-round-action-btn"
                aria-haspopup="dialog"
                @click="traceOpen = true"
                ><Workflow />查看追踪</Button
              >
              <template v-if="afterDecision">
                <Button
                  v-if="nextItem"
                  size="sm"
                  variant="ghost"
                  class="next-task"
                  :title="'下一条待办 · ' + nextItem.title + '（Option / Alt + J）'"
                  aria-keyshortcuts="Alt+J"
                  @click="emit('next', nextItem.id)"
                >
                  <span>下一条待办</span><span class="truncate">{{ nextItem.title }}</span
                  ><ChevronRight />
                </Button>
                <Button v-else size="sm" variant="ghost" class="next-task" @click="emit('overview')"
                  ><Inbox />返回总览</Button
                >
              </template>
            </div>
          </section>
        </article>
        <template v-for="(entry, i) in t.conversation.slice(1)" :key="i">
          <div v-if="entry.who === '我'" class="bot-round">
            <div class="bot-user">
              <p>{{ entry.text }}</p>
            </div>
          </div>
          <p v-if="entry.who === '系统'" class="muted">{{ entry.text }}</p>
        </template>
      </div>
    </div>
    <Button v-if="reading && t.history.length" class="desk-latest" variant="outline" size="sm" @click="latest"
      ><ArrowDown />回到最新</Button
    >
  </div>
  <div class="bot-composer">
    <div v-if="archived" class="bot-notice">
      话题已归档。<Button variant="outline" @click="emit('restore')">恢复话题</Button>
    </div>
    <template v-else>
      <div v-if="deliveryOpen" class="bot-delivery-panel">
        <Label for="delivery">交付要求</Label
        ><Textarea
          id="delivery"
          v-model="t.requirements"
          :disabled="!online"
          rows="2"
          maxlength="4000"
          placeholder="例如：输出接口变更清单"
        />
      </div>
      <QueueShelf
        v-model:open="queueOpen"
        :task="t"
        :recipient="recipient"
        :assistant="bot"
        :host="host"
        :active="busy"
      />
      <p v-if="channel && !recipient" class="draft-tip" role="alert">
        接手助手不可用，请重新选择。草稿已保留。
      </p>
      <p v-else-if="tip" class="draft-tip" role="status">{{ tip }}</p>
      <InputGroup class="bot-input">
        <BotComposerInput
          :text="t.draft"
          :references="refs"
          :assistants="channel ? members : assistants"
          :skills="[]"
          :channel="channel"
          :disabled="!online"
          :skills-loading="false"
          skills-error=""
          :placeholder="draftHint"
          @text="t.draft = $event"
          @references="changeReferences"
          @recipient="selectRecipient"
          @send="send"
          @paste-files="emit('unsupported')"
        />
        <InputGroupAddon align="block-end" class="bot-composer-tools">
          <div class="bot-composer-options">
            <Button
              size="sm"
              variant="ghost"
              class="bot-tool-btn bot-image-add-btn"
              aria-label="添加图片"
              title="添加图片"
              @click="emit('unsupported')"
              ><Plus :size="15"
            /></Button>
            <Button
              size="sm"
              variant="ghost"
              class="bot-tool-btn"
              aria-label="运行设置"
              title="运行设置"
              @click="emit('settings')"
              ><Settings2 :size="14"
            /></Button>
            <Button
              size="sm"
              variant="ghost"
              class="bot-tool-btn"
              :data-active="deliveryOpen || undefined"
              :aria-expanded="deliveryOpen"
              @click="deliveryOpen = !deliveryOpen"
              ><ListChecks :size="13" /><span>交付要求</span></Button
            >
            <Button
              v-if="t.conversation.length"
              size="sm"
              variant="ghost"
              class="bot-tool-btn"
              @click="emit('unsupported')"
              ><Sparkles :size="13" /><span>提炼记忆/事实</span></Button
            >
            <Button variant="ghost" class="bot-scope-pill" title="查看运行范围与权限" @click="emit('settings')"
              ><span class="truncate">{{ t.project }} · {{ writable ? '读写' : '只读' }}</span></Button
            >
          </div>
          <div class="bot-composer-actions">
            <DropdownMenu v-if="channel"
              ><DropdownMenuTrigger as-child
                ><Button size="sm" variant="ghost" class="bot-tool-btn" aria-label="选择接手助手"
                  ><Users />{{ recipient?.settings.name || '选择助手'
                  }}<ChevronDown /></Button></DropdownMenuTrigger
              ><DropdownMenuContent
                ><DropdownMenuItem
                  v-for="m in members"
                  :key="m.id"
                  @select="t.recipient = assistants.indexOf(m)"
                  ><BotAvatar :avatar="m.settings.avatar" :size="19" />{{ m.settings.name }}</DropdownMenuItem
                ></DropdownMenuContent
              ></DropdownMenu
            >
            <Button
              v-if="busy"
              size="icon"
              variant="outline"
              class="bot-send-btn bot-stop-btn"
              aria-label="停止运行"
              title="停止运行"
              :disabled="!online"
              @click="stopTask(t)"
              ><Square :size="14"
            /></Button>
            <Button
              v-else
              size="icon"
              class="bot-send-btn"
              aria-label="发送任务"
              :disabled="!canSend"
              :title="checking ? '原请求核对中' : '发送任务'"
              @click="send"
              ><ArrowUp :size="16"
            /></Button>
          </div>
        </InputGroupAddon>
      </InputGroup>
      <div class="bot-composer-runtime">
        <span class="bot-runtime-status"
          ><span class="bot-runtime-dot" :data-state="online ? 'ready' : 'error'" aria-hidden="true" /><span
            class="bot-runtime-label"
            ><span>{{ host }} · {{ runtime.host === 'dsh' ? 'ACP' : '安全沙箱' }}</span
            ><span class="bot-runtime-sep">·</span
            ><Button variant="ghost" class="bot-runtime-model-btn" @click="emit('settings')">{{
              runtime.model?.id || '默认模型'
            }}</Button></span
          ></span
        >
      </div>
    </template>
  </div>
  <Dialog v-model:open="traceOpen"
    ><DialogContent
      ><DialogHeader
        ><DialogTitle>运行追踪</DialogTitle
        ><DialogDescription>{{ t.title }} · {{ t.project }}</DialogDescription></DialogHeader
      >
      <ol class="preview-trace">
        <li v-for="(prior, i) in t.history" :key="'round-' + i">
          <strong>{{ assistants[prior.author].settings.name }} · 历史轮次 {{ i + 1 }}</strong>
          <p>{{ prior.conversation[0]?.text }}</p>
          <p>{{ prior.receipt?.decision }} {{ prior.answer }} {{ prior.receipt?.clash }} {{ prior.summary }}</p>
        </li>
        <li v-for="(entry, i) in t.conversation" :key="i">
          <strong>{{ entry.who === '助手' ? bot.settings.name : entry.who }}</strong>
          <p>{{ entry.text }}</p>
        </li>
        <li v-if="t.receipt">
          <strong>{{ t.receipt.actor }} · {{ t.receipt.time }}</strong>
          <p>{{ t.receipt.decision }} {{ t.answer }} {{ t.receipt.clash }}</p>
        </li>
        <li>
          <strong>{{ progress }}</strong>
          <p>{{ t.summary }}</p>
        </li>
      </ol>
    </DialogContent></Dialog
  >
</template>
