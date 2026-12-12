<script setup lang="ts">
import { computed, ref, watch, nextTick, onBeforeUnmount } from 'vue'
import {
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
import { useMobileHubStore } from '@/stores/mobile-hub'
import { clock, str, row, members, decisionOf, stateText, type Row } from '@/stores/mobile-data'
import { startHoldToTalkAsr, type SpeechSessionHandle } from '@/native/capacitor-bridge'
import { attachEdgeSpring } from '@/ui/edgeSpring'
import { glide, enter } from '@/ui/motion'
import type { Reaction } from '@/ui/portraits'
import fileArt from '@/ui/art/felt/review-files.webp'
import windowArt from '@/ui/art/felt/review-window.webp'
import DecisionReceipt from '@/ui/DecisionReceipt.vue'
import WriteScope from '@/ui/WriteScope.vue'
import Control from '@/ui/Control.vue'
import FeltFace from '@/ui/FeltFace.vue'
import QueueNotes from './QueueNotes.vue'
import Panel from '@/ui/Panel.vue'
const hub = useMobileHubStore(),
  c = hub.cockpit
const id = c.hostId,
  conv = c.conversationId,
  key = id + ':' + conv
const h = computed(() => hub.hosts[id])
const available = computed(() => hub.available(id))
const draft = computed({ get: () => hub.getDraft(id, conv), set: (t) => hub.setDraft(id, conv, t) })
const intent = computed(() => hub.outbox.records[key])
const target = computed(() => hub.targetRound)
const copiedTopic = ref('')
async function copyTopic() {
  const path = '/bots?conversation=' + encodeURIComponent(conv)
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
const mode = ref<'steer' | 'queue' | 'interrupt'>('steer')
const panel = ref<'' | 'tools' | 'guide'>('')
const page = ref<HTMLElement>(),
  card = ref<HTMLElement>(),
  far = ref(false)
const active = computed(() => c.rounds.find((r) => r.id === c.activeJobId))
const question = computed(() => hub.question)
const questionAnswer = ref('')
watch(
  () => question.value.id,
  () => {
    questionAnswer.value = ''
  },
)
const recipient = ref('')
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
  },
)
watch(page, (el, _, cleanup) => {
  if (el) {
    const release = attachEdgeSpring(el)
    if (release) cleanup(release)
    enter(el, 13, 0)
  }
})
function locate(animate = true) {
  const view = page.value
  if (!view) return
  const destination = card.value
    ? view.scrollTop + card.value.getBoundingClientRect().top - view.getBoundingClientRect().top - 8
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
    if (next.every((v, i) => v === old?.[i]) || c.loading) return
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
  reviewed.value = true
  nextTick(() => locate())
}
function answer(r: Row) {
  const result = row(r.result)
  return [
    row(r.error).message,
    r.replyExcerpt,
    result.reply,
    result.text,
    result.summary,
    result.message,
    r.result,
  ]
    .map((x) => str(x))
    .find(Boolean)
}
const stream = computed(() =>
  c.streamEvents.map((e) => str(e.payload.delta, str(e.payload.text, str(e.payload.message)))).join(''),
)
const resolved = computed(() => ['approved', 'denied', 'invalidated'].includes(str(a.value.status)))
const disabled = computed(
  () =>
    !available.value ||
    handoff.value ||
    (mode.value === 'steer' && waitingInput.value) ||
    (mode.value === 'queue' && queueFull.value) ||
    !!intent.value ||
    hub.outbox.busy.has(key) ||
    !draft.value.trim() ||
    !c.conversation ||
    (permission.value === 'fullAccess' && !h.value?.profile.highPrivilege),
)
const channel = computed(() => h.value?.botsCatalog?.channels.find((ch) => ch.id === assistant.value))
watch(
  () => channel.value?.id,
  () => {
    recipient.value = str(row(channel.value?.settings).defaultAssistantId)
  },
  { immediate: true },
)
const waitingInput = computed(() => active.value?.status === 'waitingInput')
const handoff = computed(() => {
  const d = decisionOf(active.value)
  return d.handoff && d.active
})
const queueFull = computed(() => c.queuedNotes.length >= 5 || draft.value.trim().length > 2000)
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
  void hub.submitDraft(c.activeJobId ? mode.value : undefined, undefined, abortConfirmed.value, recipient.value)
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
        <small
          >{{ h.profile.shortFingerprint }} ·
          {{ str(active?.agentHost, str(row(c.conversation?.runtime).host)).toUpperCase() }}
          {{ permissionLabel }}</small
        >
      </div>
      <Control
        v-if="c.activeJobId"
        class="stop"
        variant="destructive"
        :disabled="h.state !== 'online'"
        @click="hub.emergencyStopJob"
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
  </header>
  <div class="scroll-window">
    <main ref="page" class="content stack history-list" tabindex="-1" @scroll="distance">
      <small v-if="c.loading" role="status">正在定位原卡…</small>
      <p v-else-if="!available" class="hint">主机暂不可用，可以继续拟稿。重连后请手动发送。</p>
      <div v-else-if="hub.selected?.jobId && !target" class="box stack">
        <strong>原请求已变化或无法定位</strong>
        <p>请回到收件箱重新选择。</p>
        <Control variant="outline" @click="hub.leaveCockpit">返回收件箱</Control>
      </div>
      <div v-else-if="!c.rounds.length" class="box stack center-state">
        <FeltFace :members="members(h, assistant)" /><strong>{{ c.conversation?.title || '新会话' }}</strong>
        <p>{{ hub.hostDisplayLabel(id) }} · {{ permissionLabel }}</p>
      </div>
      <template v-for="r in c.rounds" :key="str(r.id)">
        <p class="bubble">{{ row(r.bot).prompt }}</p>
        <div class="reply">
          <FeltFace :members="members(h, row(r.bot).assistantId)" /><span class="message">{{
            answer(r) || (r.id === c.activeJobId ? stream : '') || stateText(r.status)
          }}</span>
        </div>
        <section v-if="r.skillSummary" class="box stack">
          <strong>{{ row(r.skillSummary).title }}</strong>
          <p>{{ row(r.skillSummary).summary }}</p>
          <p v-if="r.status === 'waitingInput'">联动问题请在桌面原话题处理。</p>
          <Control variant="outline" @click="copyTopic">复制桌面话题路径</Control>
          <small v-if="copiedTopic">{{ copiedTopic }}</small>
        </section>
        <article
          v-if="r === target"
          :ref="(el) => attach(el, r)"
          class="box stack"
          :class="
            resolved
              ? ['receipt', 'resolved', { declined: a.status === 'denied', warn: a.status === 'invalidated' }]
              : 'decision'
          "
          aria-live="polite"
        >
          <template v-if="question.id && current && r.status === 'waitingInput'">
            <strong>{{ question.text }}</strong>
            <Control v-if="hub.uncertain.has(id + ':' + question.id)" variant="outline" @click="hub.reload"
              >核对答复</Control
            >
            <template v-else>
              <Control
                v-for="label in question.options as string[]"
                :key="label"
                variant="outline"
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
          </template>
          <template v-else-if="resolved">
            <DecisionReceipt
              :source="str(a.resolvedBy, '主机记录')"
              :time="clock(a.resolvedAt)"
              :decision="
                a.status === 'approved'
                  ? decision.isGui
                    ? '已批准桌面控制'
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
            <p v-if="c.oppositeDecisionBanner">{{ c.oppositeDecisionBanner }}</p>
            <Control variant="outline" v-if="hub.nextItem" @click="hub.openItem(hub.nextItem)"
              >下一条 · {{ hub.hosts[hub.nextItem.hostId]?.profile.shortFingerprint }} {{ hub.nextItem.title
              }}<ChevronRight
            /></Control>
            <Control variant="ghost" @click="hub.leaveCockpit">返回来源</Control>
          </template>
          <template v-else-if="pending">
            <div class="row">
              <strong>{{
                decision.handoff ? '等待桌面接管' : decision.isGui ? '桌面控制申请' : '申请本轮写入'
              }}</strong><small>{{ h?.profile.shortFingerprint }} · {{ decision.isGui ? 'L3' : 'L2' }}</small>
            </div>
            <div v-if="!reviewed" class="row">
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
            <Control variant="outline" v-else-if="!waiting" @click="inspect"
              ><FileDiff />{{ decision.isGui ? '核对窗口与操作' : '查看改动与授权范围' }}</Control
            >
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
    </main>
  </div>
  <div class="dock stack" v-if="h">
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
              ? 'L3 · 逐笔核验'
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
          :disabled="busy"
          @click="hub.resolveJobInput(false)"
          >{{ decision.handoff ? '放弃接管' : decision.isGui ? '拒绝并中止' : '拒绝写入'
          }}<small v-if="!decision.isGui">继续只读分析</small></Control
        >
        <Control
          v-if="!decision.handoff"
          class="grow"
          :disabled="busy || (reviewed && (decision.isGui ? !h.profile.highPrivilege : !decision.scopeOK))"
          @click="reviewed ? hub.resolveJobInput(true) : inspect()"
        >
          <ScanFace v-if="reviewed" /><FileDiff v-else />{{
            busy
              ? '核对中…'
              : !reviewed
                ? '先核对范围'
                : !decision.isGui && hub.l2RemainingSeconds(id)
                  ? '批准本轮写入'
                  : '核验并批准'
          }}
        </Control>
      </div>
    </template>
    <template v-else>
      <small v-if="hub.offlineDraftNotice[key]">已重连，请核对草稿后手动发送。</small>
      <Control
        v-if="intent"
        variant="outline"
        :disabled="hub.outbox.busy.has(key) || !available"
        @click="hub.outbox.submit(id, conv, intent.state === 'retry' ? 'retry' : 'check')"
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
      <small v-if="recording">{{ cancel ? '松开取消' : speech || '松开转写，上滑取消' }}</small>
      <div class="row composer">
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
    <template v-if="c.delegations.length"
      ><strong>子委派</strong>
      <Control
        variant="outline"
        v-for="d in c.delegations"
        :key="str(d.id)"
        @click="hub.cancelDelegation(str(d.id))"
        >{{ d.title || d.assistantName }} · 中止</Control
      >
      <Control variant="destructive" @click="hub.cancelDelegation()">中止全部子委派</Control>
    </template>
    <Control variant="ghost" @click="hub.lockApp"><LockKeyhole />锁定应用</Control>
  </Panel>
  <Panel
    title="排队与改向"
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
      <small v-else-if="mode === 'steer' && row(row(active?.bot).runtime).host === 'dsh'"
        >本轮不支持补充，将转为排队。</small
      >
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
