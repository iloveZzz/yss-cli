<script setup lang="ts">
import { computed, inject, nextTick, ref, useTemplateRef, watch } from 'vue'
import { ArrowUpRight, MessageCircleQuestion } from '@lucide/vue'
import { boardQuestionKey } from '../hooks/boardQuestion'
import { Button } from '@/components/ui/button'
import type { BoardAction, BoardSnapshot, Work } from '@/services/acceptance-board'
import type { BotRound } from '@/services/workbench-bots'
import { BoardReply, BoardStatus, actionable, assigned, canManage, executionIssue, hasPendingRequest, decisionKey, draftKey, receipt, sourceLabel } from '@/features/acceptance-board'

const props = defineProps<{
  task: Work; board: BoardSnapshot; round?: BotRound; busy: boolean; archived: boolean
  replies: Record<string, { answer: string; reason: string }>
}>()
const emit = defineEmits<{
  draft: [key: string, value: { answer: string; reason: string }]
  answer: [action: Extract<BoardAction, { kind: 'answer' }>]
  detail: [target: string]
  locate: [input: string]
}>()
const pending = computed(() => {
  const seen = new Set<string>()
  const priority = (job?: string) => Number(!!job && job === props.round?.id)
  return props.task.decisions.filter(d => {
    if (!assigned(d, props.board) || d.answer || d.receivedAt || seen.has(decisionKey(d))) return false
    seen.add(decisionKey(d))
    return true
  }).sort((a, b) => priority(b.job) - priority(a.job))
})
const otherAnswers = computed(() => props.task.decisions.filter(d => !d.review && !d.invalid && d.answer &&
  (!d.job || d.job !== props.round?.id) && d.to === props.board.actor))
const holder = useTemplateRef('holder')
const destination = inject(boardQuestionKey, undefined)
const original = computed(() => {
  const q = props.task.question
  if (!props.archived && !props.task.blocked && !props.task.unsynced && q && q.job === props.round?.id &&
      props.round.status === 'waitingInput' && props.task.creator === props.board.actor &&
      !props.task.decisions.some(d => d.job === q.job && d.input === q.input && !d.invalid)) return q
  return undefined
})
watch([holder, original], ([target, q], _, cleanup) => {
  if (!destination || !target || !q || !props.round) return
  destination.value = { conversation: props.round.bot.conversationId, job: q.job, input: q.input, target }
  cleanup(() => { if (destination.value?.target === target) destination.value = undefined })
}, { flush: 'post' })
const approval = computed(() => {
  const bot = props.round?.bot
  return [bot?.writeApproval, bot?.guiApproval].find(a => a?.status === 'pending')
})
const nextAction = computed(() => {
  const t = props.task
  if (props.archived || t.blocked || t.hidden || t.stage === '已结束' ||
      !canManage(t, props.board) || t.owner !== props.board.actor) return undefined
  if (!t.personal && executionIssue(t)) return { label: '核实执行情况', target: 'handoff' }
  if (hasPendingRequest(t)) return undefined
  if (!t.personal && t.stage === '待确认' && t.attempts.at(-1)?.status === 'verifiedExit')
    return { label: '安排接手', target: 'handoff' }
  if (t.stage === '待确认') return { label: t.needsAcceptance ? '核对签收' : '审阅成果', target: 'delivery' }
  if (t.stage === '待开始' && !t.personal) {
    if (t.executor === 'human') return { label: '人工处理', target: 'delivery' }
    const unavailable = t.executor && (t.remoteOrigin || t.creator !== props.board.actor || t.canDispatch === false)
    return { label: unavailable ? '核实交接' : '配置与派发', target: 'handoff' }
  }
  return undefined
})
const title = useTemplateRef('title')
const submitted = ref('')
function answer(action: Extract<BoardAction, { kind: 'answer' }>) {
  submitted.value = action.id + '/' + action.decision
  emit('answer', action)
  void nextTick(() => title.value?.focus({ preventScroll: true }))
}
const saved = computed(() => props.task.decisions.find(d => decisionKey(d) === submitted.value && d.answer && !d.invalid))
</script>
<template>
  <section class="personal-actions">
    <BoardStatus :task="task">
      <div v-if="!archived && approval">
        <Button :disabled="busy" @click="emit('locate', approval.id)">查看授权请求 <ArrowUpRight /></Button>
      </div>
      <div v-else-if="nextAction">
        <Button variant="outline" :data-detail="nextAction.target" :disabled="busy" @click="emit('detail', nextAction.target)">{{ nextAction.label }} <ArrowUpRight /></Button>
      </div>
    </BoardStatus>
    <div ref="title" tabindex="-1" aria-live="polite" class="pending-label">
      <h3 v-if="pending.length || original"><MessageCircleQuestion :size="16" />待我处理 <span>{{ pending.length + Number(!!original) }}</span></h3>
      <small v-if="saved" :class="{ 'sr-only': saved.job && saved.job === round?.id }">已答复「{{ saved.question }}」 · {{ receipt(saved) }}</small>
    </div>
    <div v-if="original" class="native-question">
      <div ref="holder" />
      <Button variant="outline" @click="emit('locate', original.input)">查看原问题 <ArrowUpRight /></Button>
    </div>
    <section v-for="(d, index) in pending" :key="decisionKey(d)" class="pending-question" :aria-label="d.question">
      <small>{{ d.review ? '业务验收' : sourceLabel(task, d, round?.id) }}</small>
      <strong>{{ d.question }}</strong>
      <template v-if="!archived && actionable(task, d, board)">
        <Button v-if="d.review" :data-detail="decisionKey(d)" variant="outline" :disabled="busy" @click="emit('detail', decisionKey(d))">查看送验材料 <ArrowUpRight /></Button>
        <BoardReply v-else :secondary="index > 0 || !!approval || !!original" :request="d" :model-value="replies[draftKey(task, d)]" :busy="busy"
          @update:model-value="value => value && emit('draft', draftKey(task, d), value)" @submit="answer" />
      </template>
      <small v-else>当前不可提交，请核对任务状态。</small>
    </section>
    <details v-if="otherAnswers.length">
      <summary>其他已答复问题 · {{ otherAnswers.length }}</summary>
      <p v-for="d in otherAnswers" :key="decisionKey(d)">{{ d.question }} · {{ d.answer }} · {{ receipt(d) }}</p>
    </details>
  </section>
</template>
<style scoped>
.personal-actions { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.pending-label:empty { display: none; }
.pending-label h3 { display: flex; align-items: center; gap: 6px; font-size: 14px; font-weight: 600; }
.pending-label span, .pending-label svg { color: var(--yss-color-primary-control-active); }
.pending-question { display: grid; gap: 6px; grid-template-columns: minmax(0, 1fr); padding: 10px 12px; border: 1px solid var(--yss-colors-border); border-radius: 9px; }
.pending-question strong { font-weight: 550; }
small, details { font-size: 12px; color: var(--brand-color-text-secondary); }
.native-question > div:not(:empty) + button { display: none; }
.native-question :deep(.bot-question) { display: grid; gap: 8px; padding: 12px; }
summary { cursor: pointer; padding: 5px 0; }
details p { margin-top: 6px; }
</style>
