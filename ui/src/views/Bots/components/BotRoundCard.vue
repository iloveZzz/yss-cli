<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onScopeDispose, shallowRef, useTemplateRef, watch } from 'vue'
import { CalendarClock, Workflow } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { useWorkbenchFeedback, useWorkbenchMotion, type WorkbenchFeedbackReceipt } from '@/hooks/useWorkbenchMotion'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import ConversationMessage from '@/views/Jobs/components/ConversationMessage.vue'
import PiPlan from '@/views/PiWorkspace/components/PiPlan.vue'
import { errorMessage } from '@/services/workbench'
import { jobStatusLabels, objectValue, streamJob, terminalJob, type JobActivity } from '@/services/workbench-platform'
import { getBotEvidence, getBotMessages, getBotTrace, type BotEvidence, type BotRound, type BotTrace } from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'
import BotQuestionCard from './BotQuestionCard.vue'
import { roundSurface, type RoundContent } from '../schemas/bot-round'
const BotTraceDialog = defineAsyncComponent(() => import('./BotTraceDialog.vue'))

const props = defineProps<{ job: BotRound; archived: boolean }>()
const emit = defineEmits<{ updated: [job: BotRound] }>()
const page = shallowRef<Awaited<ReturnType<typeof getBotMessages>>>()
const rows = shallowRef<JobActivity[]>([])
const olderAvailable = shallowRef<boolean>()
const loadingOlder = shallowRef(false)
const olderError = shallowRef('')
const historyRequest = new AbortController()
const trace = shallowRef<BotTrace>()
const traceOpen = shallowRef(false)
const traceRequested = shallowRef(false)
const error = shallowRef('')
const retry = shallowRef(0)
const evidenceVisible = shallowRef(false)
const evidence = shallowRef<BotEvidence>()
const evidenceError = shallowRef('')
const evidenceRetry = shallowRef(0)
const card = useTemplateRef<HTMLElement>('card')
const statusTarget = useTemplateRef<HTMLElement>('round-status')
const feedback = useWorkbenchFeedback()
const motion = useWorkbenchMotion(() => statusTarget.value)
const playing = motion.playing
const connected = shallowRef(false)
const checkingConnection = shallowRef(false)
const checkingResult = shallowRef(false)
const liveUpdate = shallowRef<{
  plan?: WorkbenchFeedbackReceipt
  questions: ReadonlyMap<number, WorkbenchFeedbackReceipt>
  result?: WorkbenchFeedbackReceipt
}>()
const current = computed(() => {
  const snapshot = trace.value?.job
  if (!snapshot || terminalJob(props.job.status) && !terminalJob(snapshot.status)) return props.job
  if (props.job.status === 'stopping' && !terminalJob(snapshot.status)) return props.job
  return snapshot
})
const terminal = computed(() => terminalJob(current.value.status))
const messages = computed(() => rows.value.filter(row => row.text.trim()))
const hasOlder = computed(() => olderAvailable.value ?? page.value?.hasOlder ?? false)
const final = computed(() => terminal.value ? messages.value.at(-1) : undefined)
const published = computed(() => [
  ...messages.value.filter(row => row.id !== final.value?.id).map(row => ({ kind: 'message' as const, order: row.id, row })),
  ...(trace.value?.questions ?? []).map(question => ({ kind: 'question' as const, order: question.eventId, question })),
].sort((a, b) => a.order - b.order))
const status = computed(() => current.value.status === 'waitingInput' ? '待你答复' : jobStatusLabels[current.value.status] ?? current.value.status)
const runningStep = computed(() => {
  if (terminal.value || checkingResult.value || props.archived || current.value.status !== 'running') return undefined
  const index = trace.value?.plan.findIndex(step => step.status === 'inProgress') ?? -1
  const step = trace.value?.plan[index]
  if (!step) return undefined
  return { key: index + ':' + step.title, title: step.title }
})
watch([runningStep, connected, liveUpdate], ([step, live, update], [previous]) => {
  if (!step || !live) motion.stop()
  else if (step.key !== previous?.key && update?.plan?.()) motion.play('execution')
}, { flush: 'post' })
watch([trace, liveUpdate], ([next, update], [previous]) => {
  if (!next || !previous || !update || props.archived) return
  const open = new Set(previous.questions.filter(question => question.state === 'open').map(question => question.id))
  const question = next.questions.find(item => item.state === 'open' && !open.has(item.id) && update.questions.has(item.eventId))
  if (question && !terminal.value) {
    const target = card.value?.querySelector(`[data-bot-question="${CSS.escape(question.id)}"]`)
    feedback.highlight(update.questions.get(question.eventId), target, statusTarget.value)
  } else if (terminalJob(next.job.status) && !terminalJob(previous.job.status)) {
    feedback.highlight(update.result, statusTarget.value)
  }
}, { flush: 'post' })
const incomplete = computed(() => trace.value?.plan.filter(step => step.status !== 'completed').map(step => step.title) ?? [])
const raw = computed<RoundContent>(() => ({
  running: !terminal.value,
  plan: trace.value?.plan ?? [],
  published: published.value,
  result: terminal.value ? { label: '结论总结', final: final.value,
    fallback: page.value?.terminal || error.value ? `本轮${status.value}，没有收到完整结论。` : '', incomplete: incomplete.value } : undefined,
}))
const surface = shallowRef<ReturnType<typeof roundSurface>>()
const invalidSurface = shallowRef(false)
const display = computed(() => !invalidSurface.value && surface.value ? surface.value.content : raw.value)
let jumpTarget = ''

function updateSurface() {
  try {
    const next = roundSurface(props.job.bot.conversationId, props.job.id, raw.value, showTrace)
    surface.value?.dispose()
    surface.value = next
    invalidSurface.value = false
  } catch { invalidSurface.value = true }
}
watch(raw, updateSurface, { immediate: true })
onScopeDispose(() => { surface.value?.dispose(); historyRequest.abort() })

function mergeMessages(incoming: JobActivity[]) {
  const updates = new Map(rows.value.map(row => [row.id, row] as const))
  for (const row of incoming) {
    if (row.updatedEventId >= (updates.get(row.id)?.updatedEventId ?? 0)) updates.set(row.id, row)
  }
  rows.value = [...updates.values()].sort((a, b) => a.id - b.id)
}

function planKey(steps: unknown[]) {
  return JSON.stringify(steps.map(step => {
    const { title, status } = objectValue(step)
    return [title, status]
  }))
}

async function readOlder() {
  const before = rows.value[0]?.id
  if (!hasOlder.value || loadingOlder.value || before === undefined) return
  loadingOlder.value = true
  olderError.value = ''
  const { signal } = historyRequest
  try {
    const history = await getBotMessages(props.job.bot.conversationId, props.job.id, before, signal)
    if (signal.aborted) return
    mergeMessages(history.items)
    olderAvailable.value = history.hasOlder
  } catch (cause) {
    if (!signal.aborted) olderError.value = errorMessage(cause)
  } finally {
    if (!signal.aborted) loadingOlder.value = false
  }
}

watch([() => props.job.id, retry], ([jobId], _, cleanup) => {
  const owner = props.job.bot.conversationId
  const controller = new AbortController()
  const { signal } = controller
  let timer: ReturnType<typeof setTimeout> | undefined
  let request: Promise<void> | undefined
  let newest = 0
  const questions = new Map<number, WorkbenchFeedbackReceipt>()
  let plan: { key: string; receipt: WorkbenchFeedbackReceipt } | undefined
  let result: WorkbenchFeedbackReceipt | undefined
  connected.value = false
  checkingConnection.value = !!trace.value
  liveUpdate.value = undefined
  cleanup(() => { controller.abort(); clearTimeout(timer) })
  function refresh() {
    request ??= (async () => {
      const results = await Promise.allSettled([getBotMessages(owner, jobId, undefined, signal), getBotTrace(owner, jobId, signal)])
      if (signal.aborted) return
      if (results[0].status === 'fulfilled' && results[0].value.cursor >= (page.value?.cursor ?? 0)) {
        page.value = results[0].value
        mergeMessages(page.value.items)
      }
      if (results[1].status === 'fulfilled') {
        const next = results[1].value
        const received = new Map<number, WorkbenchFeedbackReceipt>()
        for (const question of next.questions) {
          const receipt = questions.get(question.eventId)
          if (receipt) received.set(question.eventId, receipt)
          questions.delete(question.eventId)
        }
        const planReceipt = plan && plan.key === planKey(next.plan) ? plan.receipt : undefined
        if (planReceipt) plan = undefined
        liveUpdate.value = trace.value?.job.id === jobId ? { plan: planReceipt, questions: received, result } : undefined
        trace.value = next
        emit('updated', next.job)
      }
      const rejected = results.find(result => result.status === 'rejected')
      error.value = rejected?.status === 'rejected' ? errorMessage(rejected.reason) : ''
    })().finally(() => { request = undefined })
    return request
  }
  function schedule() {
    if (timer || signal.aborted) return
    timer = setTimeout(() => {
      timer = undefined
      const expected = newest
      void refresh().then(() => { if (expected < newest) schedule() })
    }, 320)
  }
  function disconnect() {
    connected.value = false
    checkingConnection.value = !checkingResult.value
    if (checkingConnection.value) {
      plan = undefined
      questions.clear()
    }
  }
  void (async () => {
    await refresh()
    if (signal.aborted || terminal.value) return
    try {
      newest = page.value?.cursor ?? 0
      connected.value = true
      checkingConnection.value = false
      await streamJob(jobId, newest, signal, event => {
        if (event.id <= newest) return
        newest = event.id
        const payload = objectValue(event.payload)
        if (event.kind === 'piPlan' && Array.isArray(payload.steps)) {
          const receipt = feedback.capture()
          plan = receipt ? { key: planKey(payload.steps), receipt } : undefined
        } else if (event.kind === 'inputRequested' && objectValue(payload.request).protocolMethod === 'bot/askQuestion') {
          const receipt = feedback.capture()
          if (receipt) questions.set(event.id, receipt)
        } else if (event.kind === 'finished') {
          checkingResult.value = true
          result = feedback.capture()
        }
        schedule()
      })
      if (!signal.aborted) {
        disconnect()
        await refresh()
        if (!terminal.value) error.value = '实时更新已中断。可以补读原轮。'
      }
    } catch (cause) {
      if (!signal.aborted) {
        disconnect()
        error.value = errorMessage(cause)
      }
    }
  })()
}, { immediate: true })

watch([evidenceVisible, evidenceRetry], ([visible], _, cleanup) => {
  if (!visible) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  evidenceError.value = ''
  void getBotEvidence(props.job.bot.conversationId, props.job.id, controller.signal).then(value => {
    if (!controller.signal.aborted) evidence.value = value
  }).catch(cause => { if (!controller.signal.aborted) evidenceError.value = errorMessage(cause) })
})

function showTrace() { traceRequested.value = true; traceOpen.value = true }
function openTrace() { if (invalidSurface.value || !surface.value) showTrace(); else void surface.value.openTrace() }
function jump(id: string) { jumpTarget = id; traceOpen.value = false }
function restore(event: Event) {
  event.preventDefault()
  const id = jumpTarget
  jumpTarget = ''
  void nextTick(() => {
    const question = [...(card.value?.querySelectorAll<HTMLElement>('[data-bot-question]') ?? [])]
      .find(node => node.dataset.botQuestion === id)
    if (question) question.scrollIntoView({ block: 'nearest' })
    ;(question ?? card.value?.querySelector<HTMLElement>('[data-bot-trace-open]'))?.focus({ preventScroll: !!question })
  })
}
</script>

<template>
  <article ref="card" class="bot-round" :aria-label="'任务 ' + job.id.slice(0, 8)">
    <div class="bot-user"><span class="muted text-xs">你</span><p>{{ job.bot.prompt }}</p></div>
    <div class="bot-round-assistant">
      <BotAvatar :profile="job.bot.assistantProfile" :size="32" />
      <section class="min-w-0 flex-1">
        <div class="bot-round-meta">
          <strong>{{ job.bot.assistantName }}</strong>
          <span ref="round-status" class="muted" role="status">
            <span v-if="runningStep" class="workbench-run-dot text-emerald-700" :data-workbench-run-motion="playing || undefined" aria-hidden="true" />
            <template v-if="checkingResult && !terminal">本轮已结束，正在核对结果</template>
            <template v-else>
              <template v-if="checkingConnection && !terminal">实时连接待核对 · 最近已知：</template>
              {{ status }}<template v-if="runningStep"> · {{ runningStep.title }}</template>
            </template>
          </span>
        </div>
        <div v-if="error" class="bot-notice" role="status">{{ error }} <Button type="button" size="sm" variant="ghost" @click="retry++">补读原轮</Button></div>
        <p v-if="invalidSurface" class="bot-notice" role="status">卡片更新暂不可用，可以继续阅读和答复。
          <Button size="sm" variant="ghost" type="button" @click="updateSurface">重试显示</Button>
        </p>
        <div v-if="display.plan.length || display.running" class="bot-round-plan">
          <PiPlan v-if="display.plan.length" :steps="display.plan" :terminal="terminal" :waiting="current.status === 'waitingInput'" />
          <p v-else class="muted inline-flex items-center gap-1 text-xs"><CalendarClock :size="14" />已受理任务</p>
          <Button v-if="display.running" type="button" size="sm" variant="ghost" data-bot-trace-open aria-haspopup="dialog" @click="openTrace"><Workflow />查看追踪</Button>
        </div>
        <LoadingSkeleton v-if="!page && !error" variant="text" :rows="2" label="正在读取本轮会话" />
        <div v-if="hasOlder" class="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" :aria-disabled="loadingOlder" @click="readOlder">
            <LoadingIndicator :active="loadingOlder" />
            {{ loadingOlder ? '正在读取早期消息' : '查看本轮早期消息' }}
          </Button>
          <span v-if="olderError" class="muted text-xs" role="status">{{ olderError }}</span>
        </div>
        <template v-for="item in display.published" :key="item.kind === 'message' ? item.row.id : item.question.id">
          <ConversationMessage v-if="item.kind === 'message'" :row="item.row" :assistant-label="job.bot.assistantName"
            :streaming="!terminal && !item.row.status" :assistant-ui="true" :round-prompt="job.bot.prompt" />
          <BotQuestionCard v-else :job-id="job.id" :question="item.question" :controls="invalidSurface ? undefined : surface?.questions.get(item.question.id)"
            :disabled="archived || current.status === 'stopping' || terminal" @accepted="retry++" />
        </template>
        <div v-if="display.result" class="bot-result">
          <h3>{{ display.result.label }}</h3>
          <ConversationMessage v-if="display.result.final" :row="display.result.final" :assistant-label="job.bot.assistantName" :assistant-ui="true" :round-prompt="job.bot.prompt" />
          <p v-else-if="display.result.fallback" class="muted">{{ display.result.fallback }}</p>
          <p v-if="objectValue(current.error).message" class="bot-notice">{{ objectValue(current.error).message }}</p>
          <p v-if="display.result.incomplete.length" class="muted">未完成 · {{ display.result.incomplete.join('、') }}</p>
          <div class="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="ghost" data-bot-trace-open aria-haspopup="dialog" @click="openTrace"><Workflow />查看追踪</Button>
          </div>
          <Collapsible v-model:open="evidenceVisible">
            <CollapsibleTrigger as-child><Button type="button" size="sm" variant="outline">{{ evidenceVisible ? '收起依据与差异' : '展开依据与差异' }}</Button></CollapsibleTrigger>
            <CollapsibleContent class="bot-evidence">
              <p>Pi<span v-if="trace?.model"> · {{ trace.model.provider }} / {{ trace.model.id }}</span> · {{ job.bot.checkout ? (job.bot.edit ? '本轮编辑' : '只读') + ' · ' + job.bot.checkout.name : '独立范围' }}</p>
              <p v-if="job.bot.checkout" class="muted break-all">{{ job.bot.checkout.path }} · {{ job.bot.checkout.branch ?? '分离 HEAD' }} · {{ job.bot.checkout.head }}</p>
              <p v-if="evidenceError" role="status">{{ evidenceError }} <Button size="sm" variant="ghost" @click="evidenceRetry++">重新读取</Button></p>
              <p v-else-if="!evidence" class="muted" role="status">正在读取原轮证据…</p>
              <template v-else>
                <p v-if="job.bot.checkout" class="muted">{{ evidence.captured ? ('已观察 ' + (evidence.changeCount ?? 0) + ' 项工程差异') : '本轮工程快照未完整留存' }}</p>
                <p v-if="evidence.reads.length" class="muted break-all">已读取 · {{ evidence.reads.join('、') }}</p>
                <p v-for="(failure, index) in evidence.writeFailures" :key="'failure-' + index" class="bot-notice">写入未成功 · {{ failure.reason }}</p>
                <p v-if="evidence.writes.length" class="muted">工具写入记录 · {{ evidence.writes.join('、') }}</p>
                <details v-for="file in evidence.files" :key="file.path">
                  <summary>{{ file.path }} · {{ file.confirmed ? '已确认写入' : '来源待核对' }}</summary>
                  <div class="bot-file-diff">
                    <div><strong>运行前</strong><pre>{{ file.before ?? (file.beforeDigest ? '无可显示的文本' : '文件不存在') }}</pre></div>
                    <div><strong>运行后</strong><pre>{{ file.after ?? (file.afterDigest ? '无可显示的文本' : '文件不存在') }}</pre></div>
                  </div>
                  <small v-if="file.truncated" class="muted">文本预览已节选。</small>
                </details>
              </template>
              <RouterLink :to="'/jobs/' + job.id" class="underline">打开工作台执行记录</RouterLink>
            </CollapsibleContent>
          </Collapsible>
        </div>
      </section>
    </div>
    <BotTraceDialog v-if="traceRequested" v-model="traceOpen" :trace="trace" :assistant="job.bot.assistantName"
      :conversation-id="job.bot.conversationId" :job-id="job.id" :error="error" @question="jump" @retry="retry++" @closed="restore" />
  </article>
</template>
