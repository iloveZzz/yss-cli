<script setup lang="ts">
import ConnectionNotice from './ConnectionNotice.vue'
import AnswerRecovery from './AnswerRecovery.vue'
import { receiptTime } from '@/stores/mobile-data'
import { computed, ref, watch, nextTick, onBeforeUnmount } from 'vue'
import {
  ImagePlus,
  ChevronLeft,
  Ellipsis,
  Square,
  ArrowUp,
  Layers,
  ScanFace,
  ShieldCheck,
  Mic,
  FileDiff,
  ChevronRight,
  RefreshCw,
  LockKeyhole,
} from '@lucide/vue'
import FollowControl from './FollowControl.vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { originalCardIssue, proofIssue } from '@/stores/action-proof'
import { clock, str, row, rows, name, members, decisionOf, stateText, type Row } from '@/stores/mobile-data'
import { startHoldToTalkAsr, type SpeechSessionHandle } from '@/native/capacitor-bridge'
import { attachEdgeSpring } from '@/ui/edgeSpring'
import { useReceiptFeedback } from '@/ui/useReceiptFeedback'
import { feedback } from '@/native/feedback'
import { glide, enter, measureStack } from '@/ui/motion'
import type { Reaction } from '@/ui/portraits'
import fileArt from '@/ui/art/felt/review-files.webp'
import windowArt from '@/ui/art/felt/review-window.webp'
import DecisionReceipt from '@/ui/DecisionReceipt.vue'
import WriteScope from '@/ui/WriteScope.vue'
import Control from '@/ui/Control.vue'
import FeltFace from '@/ui/FeltFace.vue'
import { encodeScreenshot } from '@/native/screenshots'
import ReceiptHistory from './ReceiptHistory.vue'
import ConversationSettings from './ConversationSettings.vue'
import ResultList from './ResultList.vue'
import ClarificationCard from './ClarificationCard.vue'
import QueueNotes from './QueueNotes.vue'
import Panel from '@/ui/Panel.vue'
const hub = useMobileHubStore(),
  c = hub.cockpit
const id = c.hostId,
  conv = c.conversationId,
  key = id + ':' + conv
useReceiptFeedback(id, conv)
const h = computed(() => hub.hosts[id])
const available = computed(() => hub.available(id))
const draft = computed({
  get: () => hub.getDraft(id, hub.composerKey),
  set: (t) => hub.setDraft(id, hub.composerKey, t),
})
const intent = computed(() => hub.outbox.records[id + ':' + hub.composerKey])
const target = computed(() => hub.targetRound)
const modes = ['对话', '分工', '成果']
const tab = ref(hub.selected?.resultVersion !== undefined ? 2 : hub.matterId && !hub.selected ? 1 : 0)
watch(() => hub.selected, (v) => { if(v?.resultVersion !== undefined) tab.value = 2; else if(v?.cardVersion) tab.value=0 })
const matter = computed(() => hub.activeMatter)
const branches = computed(() =>
  c.delegations
    .map((d) => ({ task: row(d.task), canStop: d.canCancel === true }))
    .filter(
      (d) =>
        !hub.matterId ||
        d.task.matterId === hub.matterId ||
        rows(matter.value?.tasks).some((t) => t.id === d.task.id),
    ),
)
function agent(who: unknown) {
  const bot = h.value?.botsCatalog?.assistants.find((b) => b.id === who)
  return bot ? name(bot) : str(who, '未标注助手')
}
function waitingItem(job: unknown) {
  return h.value?.overviewItems.find(
    (i) => i.jobId === job && i.conversationId === conv && i.section === 'pending',
  )
}
function jumpTo(job: unknown) {
  const item = waitingItem(job)
  if (item) {
    tab.value = 0
    void hub.openItem(item)
  }
}
const tabPositions = new Map<number, number>()
watch(tab, async (t, previous) => {
  if (page.value) tabPositions.set(previous, page.value.scrollTop)
  await nextTick()
  if (t !== tab.value || !page.value) return
  if (t === 0 && !tabPositions.has(t)) locate(false)
  else page.value.scrollTop = tabPositions.get(t) ?? 0
  enter(page.value.parentElement, Math.sign(t - previous) * 15, 0, 235)
})
const copiedTopic = ref('')
async function copyTopic(item?: unknown) {
  const original = hub.selected
  const r = row(item).id
    ? row(item)
    : (target.value ?? (original?.jobId || original?.inputId || original?.roundRequest
        ? { id: original.jobId } as Row
        : c.rounds.filter((r) => str(row(r.bot).matterId) === hub.matterId).at(-1)))
  const params = new URLSearchParams({ conversation: conv })
  if (hub.matterId) params.set('matter', hub.matterId)
  if (c.conversation?.projectId) params.set('project', str(c.conversation.projectId))
  if (r?.id) {
    params.set('round', str(r.id))
    const questionId = (original?.jobId === r.id && original?.inputId) ||
      str(row(r.cardIdentity).requestId, str(row(row(r.bot).guiApproval).id))
    if (questionId) params.set('question', questionId)
    if (r.updatedAt) params.set('resultVersion', str(r.updatedAt))
  }
  if (c.conversation?.archived) params.set('history', '1')
  const path = '/bots?' + params
  try {
    await navigator.clipboard.writeText(path)
    copiedTopic.value = '已复制原话题路径'
  } catch {
    copiedTopic.value = path
  }
}
const decision = computed(() => hub.decision)
const a = computed(() => decision.value.a)
const current = computed(() => !!target.value && target.value.id === c.activeJobId)
const pending = computed(() => current.value && decision.value.active)
const waiting = computed(() => a.value.status === 'checking' || hub.uncertain.has(id + ':' + a.value.id))
const busy = computed(() => hub.inFlight.has(id + ':' + a.value.id))
const reviewed = ref(false)
const emergency = ref('')
watch(
  () => hub.stopping?.confirmation,
  (token) => {
    if (token) feedback('warning')
  },
)
function previewEmergency() {
  feedback('warning')
  emergency.value = str(c.activeJobId)
}
const labels: Record<string, string> = {
  requested: '已请求',
  stopping: '正在停止',
  stopped: '已停止',
  ended: '已自然结束',
  failed: '停止失败',
  unknown: '结果未知',
}
const results = computed(() =>
  Object.values(hub.operations.entries)
    .filter((op) => op.host === id && op.conv === conv)
    .flatMap((op) =>
      op.items.map((i) => ({
        ...i,
        line: [
          str(i.name),
          '第' + Number(i.attempt ?? 1) + '次',
          labels[str(i.state)],
          str(i.reason),
          str(i.at),
          op.id.slice(-6),
        ]
          .filter(Boolean)
          .join(' · '),
      })),
    ),
)
const receipts = computed(() =>
  (hub.stopReceipts[key] ?? [])
    .filter((t) => !results.value.some((i) => row(i).id === t))
    .map((target) => {
      const t =
        c.delegations.map((d) => row(d.task)).find((t) => t.id === target) ??
        c.rounds.find((r) => r.id === target)
      return (
        str(t?.calleeAssistantNameSnapshot, target.slice(-8)) +
        ' · ' +
        (t ? stateText(t.status) : '结果待核实')
      )
    }),
)
const cardIssue = computed(() => originalCardIssue(h.value, target.value, str(a.value.id)))
const foreground = computed(() => decision.value.isGui && a.value.kind === 'single_foreground')
const operationName = computed(() => ({
  cua_click: '点击', cua_type_text: '输入文字', cua_set_value: '设置字段值',
  cua_press_key: '按键', cua_hotkey: '使用快捷键', cua_scroll: '滚动',
  cua_drag: '拖动', cua_invoke_menu: '调用菜单', cua_set_window_frame: '调整窗口',
} as Record<string, string>)[str(a.value.toolName)] || str(a.value.toolName, '待核实'))
const approvalIssue = computed(() => cardIssue.value || (decision.value.isGui
  ? proofIssue(h.value, a.value)
  : !decision.value.scopeOK || a.value.skillRevision || h.value?.capabilities?.collaboration !== 1
    ? '当前授权或写入证据不足，请回到桌面核对。' : ''))
const canApprove = computed(() => !approvalIssue.value)
const originalLocation = computed(() => [
  c.conversation?.title || conv, matter.value?.goal || hub.selected?.title,
  (target.value?.id || hub.selected?.jobId) && '原轮 ' + str(target.value?.id, hub.selected?.jobId).slice(-8),
  (a.value.id || hub.selected?.inputId) && '原卡 ' + str(a.value.id, hub.selected?.inputId).slice(-8),
].filter(Boolean).join(' → '))
const approvalPanel = ref<'' | 'position' | 'approve'>('')
function openApproval() {
  if (foreground.value) {
    approvalPanel.value = canApprove.value ? 'approve' : 'position'
    return
  }
  if (reviewed.value) void hub.resolveJobInput(true)
  else inspect()
}
function confirmForeground() {
  if (!available.value || !canApprove.value || busy.value || waiting.value) return
  approvalPanel.value = ''
  void hub.resolveJobInput(true)
}
const mode = ref<'steer' | 'queue' | 'interrupt'>('steer')
const panel = ref<'' | 'tools' | 'guide'>('')
const page = ref<HTMLElement>(),
  card = ref<HTMLElement>(),
  far = ref(false)
const active = computed(() => c.rounds.find((r) => r.id === c.activeJobId))
const question = computed(() => hub.question)
const answerKey = computed(() => id + ':' + str(question.value.id))
const priorAnswer = computed(() => {
  const op = hub.operations.latest(id, answerKey.value)
  return hub.uncertain.has(answerKey.value) || !!(op && !op.outcome && op.state !== 'changed')
})
function newAnswerDraft(receipt: Row) {
  const key = id + ':' + str(receipt.id)
  const draft = hub.getDraft(id, conv + ':answer:' + str(receipt.id))
  const op = hub.operations.latest(id, key)
  return op && draft && draft !== op.body.value ? draft : ''
}
const questionAnswer = computed({
  get: () => hub.getDraft(id, conv + ':answer:' + str(question.value.id)),
  set: (s: string) => hub.setDraft(id, conv + ':answer:' + str(question.value.id), s),
})
const recipient = ref('')
const picker = ref<HTMLInputElement>()
const encoding = ref(false),
  imageError = ref('')
const receiver = computed(() => recipient.value || str(c.conversation?.ownerId))
const features = ref<Row>({})
watch(
  () => [receiver.value, c.conversation?.version, c.activeJobId, h.value?.capabilities?.assistantFeatures],
  async (_, __, cleanup) => {
    let cancelled = false
    cleanup(() => (cancelled = true))
    features.value = {}
    const result = await hub.features(id, str(row(active.value?.bot).assistantId, receiver.value), conv)
    if (!cancelled) features.value = result
  },
  { immediate: true },
)
const media = computed<{ recipient: string; data: string[] }>(() => {
  const json = hub.getDraft(id, hub.composerKey + ':images')
  return json ? JSON.parse(json) : { recipient: '', data: [] }
})
function saveMedia(data: string[], recipient: string) {
  hub.setDraft(id, hub.composerKey + ':images', data.length ? JSON.stringify({ recipient, data }) : '')
}
async function addImages(files: File[]) {
  if (!files.length || encoding.value || intent.value) return
  if (features.value.vision !== true) {
    imageError.value = str(features.value.reason, '尚未核实看图能力，请刷新工作台。')
    return
  }
  const recipient = receiver.value
  const original = media.value
  imageError.value = ''
  if (!recipient || (original.data.length && original.recipient !== recipient)) {
    imageError.value = '接收助手已变化，请先核对原图。'
    return
  }
  if (files.length + original.data.length > 6) {
    imageError.value = '每轮最多发送 6 张图片。'
    return
  }
  encoding.value = true
  try {
    const data = original.data.slice()
    let budget = 896 * 1024 - data.reduce((s, x) => s + x.length, 0)
    for (const [i, f] of files.entries()) {
      const url = await encodeScreenshot(f, Math.floor(budget / (files.length - i)))
      data.push(url)
      budget -= url.length
    }
    if (
      hub.cockpit.hostId === id &&
      hub.cockpit.conversationId === conv &&
      hub.hosts[id] &&
      !hub.appLocked &&
      original === media.value
    )
      saveMedia(data, recipient)
  } catch (e) {
    imageError.value = e instanceof Error ? e.message : '未能读取图片，原稿已保留。'
  } finally {
    encoding.value = false
  }
}
function paste(e: ClipboardEvent) {
  const files = Array.from(e.clipboardData?.files ?? [])
  if (!files.length) return
  e.preventDefault()
  if (c.activeJobId || h.value?.capabilities?.screenshot !== 1) imageError.value = '当前轮不支持粘贴图片。'
  else void addImages(files)
}
const permission = computed(() =>
  str(
    row(active.value?.bot).accessMode,
    str(
      row(c.conversation?.mobilePermissions)[recipient.value || str(c.conversation?.ownerId)],
      str(c.conversation?.permission),
    ),
  ),
)
const permissionLabel = computed(
  () => ({ readOnly: '只读', requestEdit: '先询问', fullAccess: '直接执行' })[permission.value] ?? '待核对',
)
const runtimeHost = computed(() =>
  str(active.value?.agentHost, str(row(c.conversation?.runtime).host)).toUpperCase(),
)
const assistant = computed(() => c.conversation?.ownerId || hub.selected?.botId)
const reaction = ref<{ kind: Reaction; key: string }>()
const seen = new Set<string>()
function respond(kind: Reaction, r: Row) {
  const key = String(r.id) + ':' + kind
  if (
    seen.has(key) ||
    ['failed', 'canceled', 'interrupted'].includes(str(r.status)) ||
    ['denied', 'invalidated'].includes(str(decisionOf(r).a.status))
  )
    return
  seen.add(key)
  reaction.value = { kind, key }
}
watch(
  () => c.rounds,
  (next, previous) => {
    const r = next[next.length - 1],
      prev = previous[previous.length - 1]
    if (!r || !prev || (prev.status === r.status && r.id === prev.id)) return
    if (r.status === 'waitingInput') respond('waiting', r)
    if (['completed', 'succeeded'].includes(str(r.status))) respond('complete', r)
  },
)
watch(
  () => c.streamEvents.length,
  () => {
    const ev = c.streamEvents[c.streamEvents.length - 1]
    if (ev && active.value && str(ev.payload.delta, str(ev.payload.text))) respond('reply', active.value)
  },
)
watch(
  () => [h.value?.authority, permission.value, c.conversation?.permission, JSON.stringify(a.value)].join('|'),
  () => {
    reviewed.value = false
    approvalPanel.value = ''
  },
)
watch(page, (el, _, cleanup) => {
  if (el) {
    const release = attachEdgeSpring(el)
    if (release) cleanup(release)
  }
})
function locate(animate = true) {
  const view = page.value
  if (!view) return
  const bounds = view.getBoundingClientRect()
  // The card may arrive while the opening zoom is still scaling the root.
  const scale = bounds.height / view.offsetHeight || 1
  const destination = card.value
    ? view.scrollTop + (card.value.getBoundingClientRect().top - bounds.top) / scale - 8
    : view.scrollHeight
  if (animate) glide(view, destination)
  else view.scrollTop = destination
  distance()
}
function distance() {
  const view = page.value
  if (!view) return
  const top = view.getBoundingClientRect().top
  far.value = card.value
    ? Math.abs(card.value.getBoundingClientRect().top - top) > Math.max(125, view.clientHeight * 0.55)
    : view.scrollHeight - view.scrollTop - view.clientHeight > 150
}
watch(
  () => [target.value?.id, a.value.status, c.loading, hub.selected?.id],
  async (next, old) => {
    if (tab.value !== 0 || next.every((v, i) => v === old?.[i]) || c.loading) return
    await nextTick()
    locate(false)
  },
  { immediate: true },
)
function attach(el: unknown, r: Row) {
  if (r === target.value && el instanceof HTMLElement) card.value = el
  else if (!el && !card.value?.isConnected) card.value = undefined
}
function inspect() {
  const finish = measureStack(page.value?.querySelector<HTMLElement>('.decision') ?? undefined)
  feedback('light')
  reviewed.value = true
  nextTick(() => {
    finish?.()
    locate()
  })
}
function answer(r: Row) {
  const result = row(r.result)
  return [
    row(r.error).message,
    result.reply,
    result.text,
    r.replyExcerpt,
    result.summary,
    result.message,
    r.result,
  ]
    .map((x) => str(x))
    .find(Boolean)
}
// Batch text bursts into a single paint. Never animate individual characters.
const stream = ref('')
let count = 0,
  frame = 0
watch(
  () => [c.activeJobId, c.streamEvents.length] as const,
  ([job, length], old) => {
    if (job !== old?.[0] || length < count || !length) {
      stream.value = ''
      count = 0
    }
    if (!length || frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const view = page.value
      const follow =
        view &&
        !tab.value &&
        !pending.value &&
        active.value?.status !== 'waitingInput' &&
        view.scrollHeight - view.scrollTop - view.clientHeight < 32
      stream.value += c.streamEvents
        .slice(count)
        .map((e) => str(e.payload.delta, str(e.payload.text, str(e.payload.message))))
        .join('')
      count = c.streamEvents.length
      if (view && follow)
        nextTick(() => {
          if (view === page.value && !tab.value) view.scrollTop = view.scrollHeight
        })
    })
  },
  { immediate: true },
)
onBeforeUnmount(() => cancelAnimationFrame(frame))
const waitingForOutput = computed(
  () =>
    active.value &&
    !stream.value &&
    !answer(active.value) &&
    ['running', 'inProgress', 'preparing', 'starting'].includes(str(active.value.status)) &&
    !pending.value,
)
const dots = ref(false)
watch(
  () => (waitingForOutput.value ? c.activeJobId : null),
  (id, _, cleanup) => {
    dots.value = false
    if (!id) return
    const timer = setTimeout(() => {
      dots.value = true
    }, 420)
    cleanup(() => clearTimeout(timer))
  },
  { immediate: true },
)
watch(
  () => [c.rounds.at(-1)?.id, c.loading] as const,
  async ([latest, loading], [previous, wasLoading]) => {
    if (wasLoading || loading || !latest || latest === previous || tab.value) return
    if (previous && !c.rounds.some((r) => r.id === previous)) return
    await nextTick()
    if (page.value) enter(page.value.querySelector('.bubble[data-latest]'), 8, 6, 180)
  },
)
watch(
  () => row(target.value?.mobileCard).state,
  async (state, old) => {
    if (!old || state !== 'answered' || tab.value) return
    await nextTick()
    if (page.value) enter(page.value.querySelector('.clarification[data-current]'), 0, 7, 200)
  },
)
const resolved = computed(() => ['approved', 'denied', 'invalidated'].includes(str(a.value.status)))
const takeoverIssue = computed(() =>
  [permission.value, c.conversation?.permission].includes('fullAccess') ? proofIssue(h.value) : '')
const disabled = computed(
  () =>
    !available.value ||
    (!!hub.matterId && !matter.value) ||
    !!c.conversation?.archived ||
    handoff.value ||
    (mode.value === 'steer' && waitingInput.value) ||
    (mode.value === 'queue' && queueFull.value) ||
    !!intent.value ||
    hub.outbox.busy.has(id + ':' + hub.composerKey) ||
    encoding.value ||
    (!!media.value.data.length &&
      (media.value.recipient !== receiver.value ||
        !!c.activeJobId ||
        features.value.vision !== true ||
        h.value?.capabilities?.screenshot !== 1)) ||
    (!draft.value.trim() && !media.value.data.length) ||
    !c.conversation ||
    !!takeoverIssue.value,
)
const channel = computed(() => h.value?.botsCatalog?.channels.find((ch) => ch.id === assistant.value))
watch(
  () => channel.value?.id,
  () => {
    recipient.value = str(matter.value?.hostId, str(row(channel.value?.settings).defaultAssistantId))
  },
  { immediate: true },
)
const waitingInput = computed(() => active.value?.status === 'waitingInput')
const handoff = computed(() => {
  const d = decisionOf(active.value)
  return d.handoff && d.active
})
const queueFull = computed(
  () =>
    c.queuedNotes.filter((n) => !n.assistantId || n.assistantId === row(active.value?.bot).assistantId)
      .length >= 5 || draft.value.trim().length > 2000,
)
watch(
  () => c.activeJobId,
  () => {
    mode.value = 'steer'
    abortConfirmed.value = false
    if (panel.value === 'guide') panel.value = ''
  },
)
watch(
  () => panel.value,
  (v) => {
    if (v === 'guide' && waitingInput.value && mode.value === 'steer') mode.value = 'queue'
  },
)
const abortConfirmed = ref(false)
function send() {
  if (disabled.value) return
  if (c.activeJobId && mode.value === 'interrupt' && !abortConfirmed.value) {
    panel.value = 'guide'
    return
  }
  feedback('light')
  void hub.submitDraft(
    c.activeJobId ? mode.value : undefined,
    undefined,
    abortConfirmed.value,
    recipient.value,
  )
  panel.value = ''
  abortConfirmed.value = false
  mode.value = 'steer'
}
const speech = ref(''),
  recording = ref(false),
  cancel = ref(false)
let handle: SpeechSessionHandle | undefined,
  startY = 0
function talk(ev: PointerEvent) {
  if (recording.value) return
  ;(ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId)
  startY = ev.clientY
  cancel.value = false
  recording.value = true
  handle?.cancel()
  handle = startHoldToTalkAsr({
    onPartial: (t) => {
      speech.value = t
    },
    onFinal: (t) => {
      if (!cancel.value && hub.cockpit.conversationId === conv)
        draft.value = [draft.value, t].filter(Boolean).join(' ')
      speech.value = ''
      recording.value = false
    },
    onError: (_, m) => {
      hub.globalError = m
      recording.value = false
      speech.value = ''
    },
  })
}
function finish(discard: boolean) {
  if (!recording.value) return
  recording.value = false
  if (discard) {
    handle?.cancel()
    speech.value = ''
  } else handle?.stop()
}
onBeforeUnmount(() => handle?.cancel())
</script>
<template>
  <header v-if="h">
    <div class="row cockpit-bar">
      <Control variant="ghost" class="icon orb" aria-label="返回来源" @click="hub.leaveCockpit"
        ><ChevronLeft
      /></Control>
      <FeltFace :members="members(h, assistant)" :event="reaction" />
      <div class="grow">
        <h2 class="clip">{{ hub.selected?.title || c.conversation?.title || '会话' }}</h2>
        <small class="runtime">
          <span>{{ h.profile.shortFingerprint }}</span>
          <span v-if="runtimeHost" class="clip">{{ runtimeHost }}</span>
          <span>{{ permissionLabel }}</span>
        </small>
      </div>
      <Control
        v-if="c.activeJobId && current"
        class="stop"
        :aria-label="'急停原轮 ' + str(c.activeJobId).slice(-8)"
        variant="destructive"
        :disabled="h.state !== 'online'"
        @click="previewEmergency"
        ><Square />急停</Control
      >
      <Control class="icon orb" variant="ghost" aria-label="会话工具" @click="panel = 'tools'"
        ><Ellipsis
      /></Control>
    </div>
    <div class="clocks" v-if="hub.l2RemainingSeconds(id)">
      <Control class="amber" variant="ghost" @click="hub.lockHostL2Window(id)"
        ><LockKeyhole />L2 · {{ hub.l2Countdown(id) }} · 上锁</Control
      >
    </div>
    <div class="seg" :style="{ '--n': 3, '--at': tab }" role="group" aria-label="会话内容">
      <Control
        v-for="(label, i) in modes"
        :key="i"
        variant="ghost"
        :aria-pressed="tab === i"
        @click="tab = i"
        >{{ label }}</Control
      >
    </div>
  </header>
  <slot />
  <Panel v-if="approvalPanel && h" v-slot="{ dismiss }"
    :title="approvalPanel === 'position' ? '桌面原卡位置' : '仅批准本次切前台？'"
    @close="approvalPanel = ''"
  >
    <strong>{{ h.profile.hostAlias }}（{{ h.profile.shortFingerprint }}）</strong>
    <p>{{ originalLocation }}</p>
    <template v-if="approvalPanel === 'position'">
      <small>请在此主机打开原话题。定位不会批准操作。</small>
      <Control variant="outline" @click="copyTopic">复制桌面话题路径</Control>
      <small v-if="copiedTopic" role="status">{{ copiedTopic }}</small>
    </template>
    <template v-else>
      <p>{{ a.assistantName }} · {{ a.targetAppName }}（{{ a.targetAppId }}）</p>
      <p>已有授权仅允许「{{ a.targetWindowTitle }}」窗口本次切前台。本次动作是{{ operationName }}。</p>
      <small role="status">{{ approvalIssue || '本次需要单独生物识别，由主机核实后执行。' }}</small>
      <Control :disabled="!available || !canApprove || busy || waiting" @click="confirmForeground">
        <ScanFace />逐笔核验并批准
      </Control>
    </template>
    <Control variant="ghost" @click="dismiss">{{ approvalPanel === 'position' ? '返回' : '取消' }}</Control>
  </Panel>
  <Panel v-if="emergency" protected v-slot="{ dismiss }" title="急停原轮？" @close="emergency = ''">
    <p>{{ hub.hostDisplayLabel(id) }} · {{ c.conversation?.title }} · {{ emergency.slice(-8) }}</p>
    <p>只向以上原轮请求停止，已发生的改动不会回滚。</p>
    <Control
      variant="destructive"
      @click="
        () => {
          hub.emergencyStopJob(emergency)
          emergency = ''
        }
      "
      >确认急停</Control
    >
    <Control variant="outline" @click="dismiss">取消</Control>
  </Panel>
  <Panel
    v-if="hub.stopping"
    protected
    :busy="hub.inFlight.has(key)"
    v-slot="{ dismiss }"
    :title="hub.stopping.kind === 'conversation' ? '中止整会话？' : '停止分支？'"
    @close="hub.stopping = undefined"
  >
    <strong>{{ hub.hostDisplayLabel(id) }} · {{ c.conversation?.title }}</strong>
    <p v-if="hub.stopping.changed" role="alert">范围已变化，原确认已失效，请重新核对。</p>
    <div v-for="i in hub.stopping.items" :key="str(i.id)" class="box">
      <b>{{ i.included ? '将停止' : '仍继续' }} · {{ i.name }}</b>
      <p>{{ i.title }} · {{ i.project }} {{ stateText(i.status) }}</p>
      <p v-if="i.matter">事项 · {{ h?.matters?.find((m) => m.id === i.matter)?.goal || i.matter }}</p>
    </div>
    <p>已发生的改动不会回滚。已完成的文件仍保留。</p>
    <Control
      variant="destructive"
      :disabled="hub.inFlight.has(key)"
      @click="hub.stopScope(hub.stopping.kind, hub.stopping.target, true)"
      >确认停止 {{ hub.stopping.items.filter((i) => i.included).length }} 项</Control
    >
    <Control variant="outline" :disabled="hub.inFlight.has(key)" @click="dismiss">取消</Control>
  </Panel>
  <div class="scroll-window">
    <main ref="page" class="content stack history-list" tabindex="-1" @scroll="distance">
      <small v-if="c.loading" role="status">正在定位原卡…</small>
      <ConnectionNotice v-else-if="!available && h" :host="h" />
      <div v-else-if="hub.selected?.jobId && !target" class="box stack">
        <strong>原请求已变化或无法定位</strong>
        <p>请回到收件箱重新选择。仍无法核对时请升级工作台。</p>
        <Control variant="outline" @click="approvalPanel = 'position'">查看桌面位置<ChevronRight /></Control>
        <Control variant="outline" @click="hub.leaveCockpit">返回收件箱</Control>
      </div>
      <div v-else-if="!c.rounds.length && !tab" class="box stack center-state">
        <FeltFace :members="members(h, assistant)" /><strong>{{ c.conversation?.title || '新会话' }}</strong>
        <p>{{ hub.hostDisplayLabel(id) }} · {{ permissionLabel }}</p>
      </div>
      <ReceiptHistory :host="id" :conv="conv" />
      <ConversationSettings :features="features" />
      <details v-if="c.conversation?.archived" class="box">
        <summary>历史草稿 · 只读找回</summary>
        <p
          v-for="v in hub.historyDrafts(id, conv)"
          :key="v.key"
          style="user-select: text; white-space: pre-wrap"
        >
          {{ v.value }}
        </p>
      </details>
      <section v-if="results.length" class="box stack" role="status">
        <strong>逐项停止回执</strong>
        <p v-for="i in results" :key="i.line" class="stop-result">{{ i.line }}</p>
        <Control variant="ghost" @click="hub.reload()">核对原请求</Control>
      </section>
      <section v-if="receipts.length" class="box stack" role="status">
        <strong>停止请求 · 主机当前状态</strong>
        <p v-for="r in receipts" :key="r">{{ r }}</p>
        <Control variant="outline" @click="hub.reload">核对停止结果</Control>
      </section>
      <section v-if="tab && matter" class="box stack">
        <small
          >{{ hub.hostDisplayLabel(id) }} · {{ matter.projectId }} · {{ stateText(matter.status) }}</small
        >
        <strong>{{ matter.goal }}</strong>
        <p>{{ matter.nextStep }}</p>
        <small>主持 · {{ agent(matter.hostId) }} · 版本 {{ matter.version }}</small>
        <p v-for="(reason, i) in matter.blockers as unknown[]" :key="i" class="hint">{{ reason }}</p>
      </section>
      <p v-else-if="tab && hub.matterId" class="hint">原事项暂时无法定位，请刷新任务列表。</p>
      <FollowControl v-if="matter" :matter="hub.matterId" :presented="tab !== 0"/>
      <template v-if="tab === 1">
        <Control
          v-for="m in h?.matters?.filter((x) => x.conversationId === conv && !hub.matterId)"
          :key="str(m.id)"
          variant="outline"
          @click="hub.openConversation(id, conv, undefined, str(m.id))"
          >{{ m.goal }} · {{ stateText(m.status) }}</Control
        >
        <section v-for="r in rows(matter?.rounds)" :key="str(r.jobId)" class="box stack">
          <b>{{ agent(r.assistantId) }} · {{ stateText(r.status) }}</b>
          <p>{{ r.reason || r.summary }}</p>
          <Control v-if="waitingItem(r.jobId)" @click="jumpTo(r.jobId)">定位待办原卡</Control>
        </section>
        <div class="row section">
          <h3>
            委派分支 <span>{{ branches.length }}</span>
          </h3>
          <Control variant="ghost" @click="hub.reload"><RefreshCw />刷新</Control>
        </div>
        <p v-if="h?.capabilities?.stopResults !== 1" class="hint">
          此主机无法核实影响范围，请先升级。仍可在对话中急停已定位的原轮。
        </p>
        <p v-if="!branches.length" class="hint">暂无可核实的委派记录。</p>
        <section v-for="{ task: t, canStop } in branches" :key="str(t.id)" class="box stack">
          <small v-if="t.parentDelegationId"
            >来自
            {{
              branches.find((d) => d.task.id === t.parentDelegationId)?.task.calleeAssistantNameSnapshot ||
              '上级委派'
            }}</small
          >
          <strong :key="str(t.status)" class="branch-state"
            >{{ t.calleeAssistantNameSnapshot || agent(t.calleeAssistantId) }} ·
            {{ stateText(t.status) }}</strong
          >
          <p>{{ t.title }}</p>
          <small>{{ t.targetProjectName || t.projectId }} {{ t.resultSummary }}</small>
          <Control
            v-if="canStop"
            :aria-label="
              '查看停止 ' + str(t.calleeAssistantNameSnapshot, agent(t.calleeAssistantId)) + ' 分支的影响'
            "
            variant="outline"
            :disabled="!available || !t.id || h?.capabilities?.stopResults !== 1 || hub.inFlight.has(key)"
            @click="hub.stopScope('branch', str(t.id))"
            >停止此分支 · 查看影响</Control
          >
        </section>
      </template>
      <ResultList v-else-if="tab === 2" :answer="answer" :agent="agent" :copy-topic="copyTopic" />
      <template v-else>
        <template v-for="r in c.rounds" :key="str(r.id)">
          <p class="bubble" :data-latest="r === c.rounds.at(-1) || undefined">
            {{ row(r.bot).prompt || '图片消息' }}
          </p>
          <FollowControl v-if="!row(r.bot).matterId && !hub.matterId" :job="str(r.id)"/>
          <small v-if="row(r.bot).imageCount">本轮已附 {{ row(r.bot).imageCount }} 张图片</small>
          <div
            v-if="
              !r.mobileCard || r.status !== 'waitingInput' || answer(r) || (r.id === c.activeJobId && stream)
            "
            class="reply"
          >
            <FeltFace :members="members(h, row(r.bot).assistantId)" /><span class="message"
              >{{ answer(r) || (r.id === c.activeJobId ? stream : '') || stateText(r.status)
              }}<span
                v-if="dots && waitingForOutput && r.id === c.activeJobId"
                aria-hidden="true"
                class="typing-dots"
                ><i /><i /><i /></span
            ></span>
          </div>
          <div
            class="card-anchor"
            v-if="r.mobileCard || r.questionReceipt"
            :ref="(el) => attach(el, r)"
          ></div>
          <p v-if="r === target && r.status === 'waitingInput' && (r.mobileCard || question.id) && hub.originalCardReason"
            class="hint">{{ hub.originalCardReason }}</p>
          <ClarificationCard
            v-if="r.mobileCard"
            :data-current="r === target || undefined"
            :key="str(row(r.mobileCard).id) + str(row(r.mobileCard).updatedAt)"
            :card="row(r.mobileCard)"
            :active="
              current &&
              r === target &&
              r.status === 'waitingInput' &&
              available && !hub.originalCardReason &&
              (!hub.selected?.inputId || hub.selected.inputId === row(r.mobileCard).id)
            "
            @desktop="copyTopic"
          />
          <section v-if="r.questionReceipt" class="box stack">
            <strong>已采用的答复 · {{ row(r.questionReceipt).by || '主机' }}</strong>
            <p>{{ row(r.questionReceipt).answer }}</p>
            <p v-if="newAnswerDraft(row(r.questionReceipt))">独立新稿（未发送） · {{ newAnswerDraft(row(r.questionReceipt)) }}</p>
            <small>原轮 · {{ stateText(r.status) }} {{ receiptTime(row(r.questionReceipt).at) }}</small>
          </section>
          <section v-if="r.skillSummary" class="box stack">
            <strong>{{ row(r.skillSummary).title }}</strong>
            <p>{{ row(r.skillSummary).summary }}</p>
            <p v-if="r.status === 'waitingInput'">联动问题请在桌面原话题处理。</p>
            <Control variant="outline" @click="copyTopic">复制桌面话题路径</Control>
            <small v-if="copiedTopic">{{ copiedTopic }}</small>
          </section>
          <article
            v-if="r === target && (question.id || a.id || (!r.mobileCard && !r.questionReceipt))"
            :ref="(el) => attach(el, r)"
            class="box stack"
            :class="
              resolved
                ? [
                    'receipt',
                    'resolved',
                    { declined: a.status === 'denied', warn: a.status === 'invalidated' },
                  ]
                : 'decision'
            "
            aria-live="polite"
          >
            <template v-if="question.id && current && r.status === 'waitingInput'">
              <strong>{{ question.text }}</strong>
              <AnswerRecovery v-if="priorAnswer" :request-key="answerKey" />
              <template v-else-if="!hub.originalCardReason">
                <Control
                  v-for="label in question.options as string[]"
                  :key="label"
                  variant="outline"
                  :disabled="!available"
                  @click="hub.answerQuestion(label)"
                  >{{ label }}</Control
                >
                <label class="field">答复<textarea v-model="questionAnswer" rows="2" /></label>
                <Control
                  :disabled="!available || !questionAnswer.trim()"
                  @click="hub.answerQuestion(questionAnswer)"
                  >提交答复</Control
                >
              </template>
              <label v-if="priorAnswer" class="field">另写新稿（未发送）<textarea v-model="questionAnswer" rows="2" /></label>
            </template>
            <template v-else-if="resolved">
              <DecisionReceipt
                :source="str(a.resolvedBy, '主机记录')"
                :time="clock(a.resolvedAt)"
                :decision="
                  a.status === 'approved'
                    ? decision.isGui
                      ? foreground ? '主机已核实并批准本次切前台' : '已批准桌面控制'
                      : '已批准本轮写入'
                    : a.status === 'denied'
                      ? decision.isGui
                        ? '已拒绝桌面操作'
                        : '已拒绝写入'
                      : '原授权已失效'
                "
                :title="str(a.message, str(a.path, str(a.summary)))"
                :progress="'任务 · ' + stateText(r.status)"
                :declined="a.status === 'denied'"
                :warning="a.status === 'invalidated'"
              />
              <Control v-if="foreground && a.status === 'invalidated'" variant="outline"
                @click="approvalPanel = 'position'">查看桌面位置<ChevronRight /></Control>
              <p v-if="c.oppositeDecisionBanner">{{ c.oppositeDecisionBanner }}</p>
              <Control variant="outline" v-if="hub.nextItem" @click="hub.openItem(hub.nextItem)"
                >下一条 · {{ hub.hosts[hub.nextItem.hostId]?.profile.shortFingerprint }}
                {{ hub.nextItem.title }}<ChevronRight
              /></Control>
              <Control variant="ghost" @click="hub.leaveCockpit">返回来源</Control>
            </template>
            <template v-else-if="pending">
              <div class="row">
                <strong>{{
                  decision.handoff ? '等待桌面接管' : foreground ? '本次切前台' : decision.isGui ? '桌面控制申请' : '申请本轮写入'
                }}</strong><small
                  >{{ h?.profile.shortFingerprint }} · {{ decision.isGui ? 'L3' : 'L2' }}</small
                >
              </div>
              <template v-if="foreground">
                <strong>{{ a.targetAppName || '应用待核实' }} · {{ a.targetWindowTitle || '窗口待核实' }}</strong>
                <p>{{ a.assistantName || agent(a.assistantId) }} · 原卡 {{ str(a.id).slice(-8) }}</p>
                <p v-if="a.actionDigest">已有授权仅限本次切前台，本次动作是{{ operationName }}。</p>
              </template>
              <div v-else-if="!reviewed" class="row">
                <div class="grow">
                  <p>{{ a.project || a.targetWindowTitle || a.summary }}</p>
                  <small v-if="a.path">{{ a.path }}</small>
                </div>
                <img alt="" class="control-image" :src="decision.isGui ? windowArt : fileArt" />
              </div>
              <p v-else>{{ a.project || a.targetWindowTitle }}</p>
              <p v-if="decision.handoff">请在桌面完成接管，手机端已隐藏画面。</p>
              <template v-else-if="reviewed">
                <p v-if="decision.isGui">{{ a.summary || a.message }} · {{ a.kind }} · 仅限本次</p>
                <div v-else class="scope">
                  <WriteScope
                    :files="[{ name: str(a.path), diff: str(a.diff) }]"
                    :directories="decision.dirs"
                    :head="str(a.head)"
                    :branch="str(a.branch, '分离基线')"
                    :action="a.action === 'write' ? '写入' : '编辑'"
                  />
                  <small v-if="a.command">命令 {{ a.command }}</small>
                  <small>{{ h?.profile.hostAlias }} · {{ permissionLabel }} · 仅本轮有效</small>
                </div>
              </template>
              <Control variant="outline" v-else-if="!waiting && !foreground" @click="inspect"
                ><FileDiff />{{ decision.isGui ? '核对窗口与操作' : '查看改动与授权范围' }}</Control
              >
              <p v-if="!canApprove && !waiting" class="hint">{{ approvalIssue }}</p>
              <Control v-if="foreground || (!canApprove && !waiting)" variant="outline"
                @click="approvalPanel = 'position'">查看桌面位置<ChevronRight /></Control>
              <small v-if="waiting">决定待核对，尚未确认任务执行结果。</small>
            </template>
            <template v-else
              ><small>{{ stateText(r.status) }} · {{ clock(r.updatedAt) }}</small></template
            >
          </article>
          <small v-else-if="decisionOf(r).a.id"
            >{{ decisionOf(r).a.path }} · {{ stateText(decisionOf(r).a.status) }}</small
          >
        </template>
        <p
          class="hint"
          v-for="text in [c.unconsumedSteerBanner, c.partialInterruptBanner].filter(Boolean)"
          :key="String(text)"
        >
          {{ text }}
        </p>
        <Control
          v-if="c.degradedSteerHint && c.activeJobId"
          variant="outline"
          @click="
            () => {
              panel = 'guide'
              mode = 'interrupt'
            }
          "
          >引导已排队，改为中止后重发</Control
        >
      </template>
      <small role="status" v-if="copiedTopic">{{ copiedTopic }}</small>
    </main>
  </div>
  <div class="dock stack" :data-recording="recording || undefined" v-if="h && !tab">
    <Control v-if="far" variant="ghost" class="latest" @click="locate()"
      ><ArrowUp />{{
        pending
          ? reviewed && !decision.isGui
            ? '回看 1 个文件的差异'
            : '回到审批卡'
          : resolved
            ? '回到回执'
            : '回到最新'
      }}</Control
    >
    <template v-if="pending && available">
      <div class="row action-meta">
        <small
          ><ShieldCheck />{{
            decision.isGui
              ? canApprove ? 'L3 · 逐笔核验' : '仅可在桌面批准'
              : hub.l2RemainingSeconds(id)
                ? 'L2 · 剩余 ' + hub.l2Countdown(id)
                : 'L2 · 仅本轮写入'
          }}</small
        >
        <Control v-if="!handoff" variant="ghost" @click="panel = 'guide'"><Layers />排队与改向</Control>
      </div>
      <Control v-if="waiting" variant="outline" :disabled="busy" @click="hub.reload"
        ><RefreshCw />核对主机决定</Control
      >
      <div v-else class="row">
        <Control
          class="decline"
          :class="{ 'with-hint': !decision.isGui }"
          variant="outline"
          :disabled="busy || !!cardIssue"
          @click="hub.resolveJobInput(false)"
          >{{ decision.handoff ? '放弃接管' : foreground ? '拒绝切前台' : decision.isGui ? '拒绝' : '拒绝写入'
          }}<small v-if="!decision.isGui">继续只读分析</small></Control
        >
        <Control
          v-if="!decision.handoff && (!decision.isGui || canApprove)"
          class="grow"
          :disabled="busy || (reviewed && !canApprove)"
          @click="openApproval"
        >
          <ScanFace v-if="reviewed || foreground" /><FileDiff v-else />{{
            busy
              ? '核对中…'
              : foreground ? '逐笔核验' : !reviewed
                ? '先核对范围'
                : !decision.isGui && hub.l2RemainingSeconds(id)
                  ? '批准本轮写入'
                  : '核验并批准'
          }}
        </Control>
      </div>
    </template>
    <template v-else>
      <div v-if="takeoverIssue && available" class="row">
        <small class="grow">{{ takeoverIssue }}</small>
        <Control variant="outline" @click="approvalPanel = 'position'">查看桌面位置<ChevronRight /></Control>
      </div>
      <small v-if="matter && !c.activeJobId" class="clip"
        >续办 · {{ matter.goal }} · 版本 {{ matter.version }}</small
      >
      <small v-if="hub.offlineDraftNotice[key]">已重连，请核对草稿后手动发送。</small>
      <div v-if="intent?.state==='uploading' && intent.upload" class="stack" aria-live="polite">
        <strong>{{ intent.upload.total ? '图片已确认 '+intent.upload.received+' / '+intent.upload.total+' 段':'正在准备图片' }} · 尚未发单</strong>
        <progress v-if="intent.upload.total" :value="intent.upload.received" :max="intent.upload.total"/>
        <small v-if="intent.upload.problem">{{intent.upload.problem}}</small>
        <div class="row">
          <Control variant="outline" @click="hub.outbox.cancel(id+':'+hub.composerKey)">取消并保留原稿</Control>
          <Control v-if="!hub.outbox.busy.has(id+':'+hub.composerKey)" :disabled="!available" @click="hub.outbox.submit(id,conv,'resume',undefined,hub.composerKey)">核对并继续</Control>
        </div>
      </div>
      <details v-else-if="intent">
        <summary>原请求 {{ intent.id.slice(-8) }} · {{ intent.state === 'retry' ? '未受理' : '待核实' }}</summary>
        <p>{{ intent.draft }}</p>
        <Control v-if="intent.state === 'retry'" variant="outline" :disabled="hub.outbox.busy.has(id + ':' + hub.composerKey)"
          @click="hub.outbox.cancel(id + ':' + hub.composerKey)">撤回未受理请求并保留原稿</Control>
        <small v-if="intent.missing">暂查不到记录，请继续核对，不能据此重发。</small>
      </details>
      <Control
        v-if="intent && intent.state!=='uploading'"
        variant="outline"
        :disabled="hub.outbox.busy.has(id + ':' + hub.composerKey) || !available"
        @click="
          hub.outbox.submit(
            id,
            conv,
            intent.state === 'retry' ? 'retry' : 'check',
            undefined,
            hub.composerKey,
          )
        "
        >{{ intent.state === 'retry' ? '主机未受理，重发原稿' : '按原请求核对受理结果' }}</Control
      >
      <Control
        v-if="!handoff && (c.activeJobId || c.queuedNotes.length)"
        variant="ghost"
        @click="panel = 'guide'"
        ><Layers />{{ c.activeJobId ? '排队与改向' : '查看排队内容' }}</Control
      >
      <label v-if="channel && !c.activeJobId" class="field"
        >接收助手<select v-model="recipient">
          <option
            v-for="b in h.botsCatalog?.assistants.filter((b) =>
              (row(channel?.settings).memberIds as string[])?.includes(str(b.id)),
            )"
            :key="str(b.id)"
            :value="b.id"
          >
            {{ row(b.settings).name }}
          </option>
        </select></label
      >
      <small v-if="!c.activeJobId && !c.conversation?.archived">{{
        features.vision ? '可发送图片' : features.reason || '暂无法核实看图能力'
      }}</small>
      <small v-if="recording">{{ cancel ? '松开取消' : speech || '松开转写，上滑取消' }}</small>
      <small role="alert" v-if="imageError">{{ imageError }}</small>
      <div v-if="media.data.length" class="stack">
        <div class="attachments">
          <button
            type="button"
            v-for="(url, i) of media.data"
            :key="i"
            :aria-label="'移除图片 ' + (i + 1)"
            :disabled="encoding || !!intent"
            @click="
              saveMedia(
                media.data.filter((_, j) => i !== j),
                media.recipient,
              )
            "
          >
            <img :src="url" alt="待发截图" />×
          </button>
        </div>
        <small
          >{{ agent(media.recipient) }} · {{ media.data.length }} 张 ·
          {{
            receiver !== media.recipient
              ? '收件人已变化，请切回或移除'
              : c.activeJobId
                ? '等待原轮结束'
                : '发送时核对看图能力，不支持则整条保留'
          }}</small
        >
      </div>
      <small v-if="c.conversation?.archived">已归档 · 仅可回看</small>
      <div class="row composer">
        <template v-if="!c.activeJobId && h.capabilities?.screenshot === 1">
          <input
            hidden
            ref="picker"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            multiple
            @change="
              () => {
                addImages(Array.from(picker?.files ?? []))
                if (picker) picker.value = ''
              }
            "
          />
          <Control
            variant="ghost"
            class="icon"
            aria-label="选择图片"
            :disabled="!!intent || encoding || features.vision !== true"
            @click="picker?.click()"
            ><ImagePlus
          /></Control>
        </template>
        <Control
          variant="ghost"
          class="icon mic"
          aria-label="按住说话"
          @pointerdown="talk"
          @pointermove="cancel = recording && startY - $event.clientY > 48"
          @pointerup="finish(cancel)"
          @pointercancel="finish(true)"
          @contextmenu.prevent
          ><Mic
        /></Control>
        <textarea
          v-model="draft"
          @paste="paste"
          data-slot="textarea"
          class="grow"
          rows="1"
          aria-label="会话草稿"
          :placeholder="available ? '输入任务或补充…' : '离线草稿'"
        />
        <Control class="icon" aria-label="发送" :disabled="disabled" @click="send"><ArrowUp /></Control>
      </div>
    </template>
  </div>
  <Panel title="会话工具" v-if="panel === 'tools' && h" @close="panel = ''">
    <strong>{{ hub.hostDisplayLabel(id) }} · {{ permissionLabel }}</strong
    ><small>{{ c.conversation?.title }}</small>
    <Control
      variant="outline"
      @click="
        () => {
          panel = ''
          hub.reload()
        }
      "
      ><RefreshCw />刷新会话</Control
    >
    <Control
      variant="outline"
      v-if="hub.l2RemainingSeconds(id)"
      @click="
        () => {
          hub.lockHostL2Window(id)
          panel = ''
        }
      "
      ><LockKeyhole />关闭本机 L2</Control
    >
    <p v-if="c.projectionMaskedReason">{{ c.projectionMaskedReason }}</p>
    <p v-else-if="c.projection?.available">
      {{ c.projection.displayHostOnly || c.projection.title || '主机投影可用' }}
    </p>
    <Control
      v-if="h?.capabilities?.stopResults === 1"
      variant="destructive"
      @click="
        () => {
          panel = ''
          hub.stopScope('conversation', conv)
        }
      "
      >中止整会话 · 先看影响</Control
    >
    <small v-else>升级主机后才能核对分支与整会话停止范围。</small>
    <Control variant="ghost" @click="hub.lockApp"><LockKeyhole />锁定应用</Control>
  </Panel>
  <Panel
    title="排队与改向"
    :protected="abortConfirmed || mode === 'interrupt'"
    :busy="hub.outbox.busy.has(id + ':' + hub.composerKey)"
    v-if="panel === 'guide'"
    @close="
      () => {
        panel = ''
        abortConfirmed = false
        mode = 'steer'
      }
    "
  >
    <QueueNotes />
    <template v-if="c.activeJobId && !handoff">
      <div class="seg" :style="{ '--n': 3, '--at': ['steer', 'queue', 'interrupt'].indexOf(mode) }">
        <Control
          v-for="(item, i) in ['steer', 'queue', 'interrupt'] as const"
          :key="item"
          variant="ghost"
          :disabled="waitingInput && item === 'steer'"
          :aria-pressed="mode === item"
          @click="mode = item"
          >{{ ['补充', '排队', '中止改向'][i] }}</Control
        >
      </div>
      <small v-if="mode === 'queue' && queueFull" role="alert">最多排队 5 条，每条不超过 2000 字。</small>
      <small v-else-if="mode === 'steer' && features.steer === false">本轮不支持补充，将转为排队。</small>
      <label class="field">指令<textarea rows="3" v-model="draft" /></label>
      <label v-if="mode === 'interrupt'" class="check"
        ><input type="checkbox" v-model="abortConfirmed" />确认中止本轮和待处理请求</label
      >
      <Control
        v-if="mode === 'interrupt' && c.degradedSteerHint"
        variant="outline"
        :disabled="!abortConfirmed || !available || !!intent"
        @click="
          () => {
            if (!c.degradedSteerHint || !c.activeJobId || !abortConfirmed) return
            hub.submitDraft('interrupt', c.degradedSteerHint.queuedNoteId, true)
            panel = ''
            mode = 'steer'
            abortConfirmed = false
          }
        "
        >撤回排队并改向 · {{ c.degradedSteerHint.text }}</Control
      >
      <Control :disabled="disabled || (mode === 'interrupt' && !abortConfirmed)" @click="send"
        >发送指令</Control
      >
    </template>
  </Panel>
</template>
<style scoped>
.message,
.bubble {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  min-width: 0;
}
.mic {
  touch-action: none;
  user-select: none;
}
.scope {
  min-width: 0;
}
</style>

<style scoped>
.attachments {
  display: flex;
  gap: 6px;
  overflow-x: auto;
}
.attachments button {
  display: flex;
  align-items: flex-start;
  flex-shrink: 0;
  color: inherit;
  font-size: 20px;
  background: transparent;
  border: 0;
}
.attachments img {
  height: 58px;
  width: 58px;
  object-fit: contain;
  border-radius: 7px;
}
</style>
