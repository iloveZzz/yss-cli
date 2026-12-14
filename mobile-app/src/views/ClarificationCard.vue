<script setup lang="ts">
import AnswerRecovery from './AnswerRecovery.vue'
import { computed, ref, watch, nextTick } from 'vue'
import { receiptTime, row, rows, str, type Row } from '@/stores/mobile-data'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { Circle, CircleCheck, LoaderCircle } from '@lucide/vue'
import { measureStack } from '@/ui/motion'
import { feedback } from '@/native/feedback'
import Control from '@/ui/Control.vue'
import ReceiptAnswers from '@/ui/ReceiptAnswers.vue'

const props = defineProps<{ card: Row; active: boolean }>()
defineEmits<{ desktop: [] }>()
const hub = useMobileHubStore()
const { hostId, conversationId } = hub.cockpit
const id = str(props.card.id),
  key = hostId + ':' + id
const storage = conversationId + ':card:' + id
const changed = ref(false)
function signatures() {
  return Object.fromEntries(
    [...rows(props.card.questions), ...rows(props.card.fields)].map((q) => [str(q.id), JSON.stringify(q)]),
  )
}
const stateLabel = computed(
  () =>
    (
      ({
        pending: '待处理',
        submitting: '已受理，等待执行',
        answered: '已答复',
        cancelled: '已取消',
        deliveryFailed: '答复未送达，请到桌面核对',
        expired: '已失效',
      }) as Record<string, string>
    )[str(props.card.state)] || '状态待核对',
)
const review = ref(false),
  pruned = ref(false)
const checking = computed(() => {
  const op = hub.operations.latest(hostId, key)
  return hub.uncertain.has(key) || hub.inFlight.has(key) || !!(op && !op.outcome && op.state !== 'changed')
})
const answers = ref<Record<string, string>>({})
const editing = ref<Record<string, boolean>>({})
function customAnswer(q: Row) {
  const value = answers.value[str(q.id)]
  return value && !rows(q.choices).some((choice) => choice.label === value) ? value : ''
}
function chooseAnswer(q: Row, label: string) {
  const id = str(q.id)
  if (answers.value[id] !== label) feedback('selection')
  answers.value[id] = label
  delete editing.value[id]
}
const selected = ref<string[]>([])
const text = ref(str(props.card.draftContent))
try {
  const raw = JSON.parse(hub.getDraft(hostId, storage) || '{}')
  changed.value = !!raw.version && raw.version !== props.card.updatedAt && props.card.state === 'pending'
  const keys = signatures()
  answers.value = changed.value
    ? (Object.fromEntries(
        Object.entries(raw.answers ?? {}).filter(([k]) => keys[k] && keys[k] === raw.signatures?.[k]),
      ) as Record<string, string>)
    : (raw.answers ?? {})
  if (!changed.value || props.card.state !== 'pending') {
    selected.value = raw.selected ?? []
    text.value = raw.text ?? text.value
  }
} catch {
  /* Ignore an unreadable local copy. */
}
const questions = computed(() => {
  if (props.card.type !== 'clarify') return rows(props.card.fields)
  const reached = new Set<string>()
  return rows(props.card.questions).filter((q) => {
    const parent = str(row(q.when).id)
    if (parent && (!reached.has(parent) || answers.value[parent]?.trim() !== row(q.when).equals)) return false
    reached.add(str(q.id))
    return true
  })
})
watch(
  [answers, selected, text],
  () => {
    review.value = false
    const ids = new Set(questions.value.map((q) => q.id))
    for (const k of Object.keys(answers.value)) {
      if (!ids.has(k)) {
        delete answers.value[k]
        delete editing.value[k]
        pruned.value = true
      }
    }
    hub.setDraft(
      hostId,
      storage,
      JSON.stringify({
        version: props.card.updatedAt,
        signatures: signatures(),
        answers: answers.value,
        selected: selected.value,
        text: text.value,
      }),
    )
  },
  { deep: true },
)
const accepted = computed(() =>
  Object.fromEntries(
    questions.value.map((q) => [str(q.id), answers.value[str(q.id)]?.trim() || '']).filter(([, v]) => v),
  ),
)
const missing = computed(() =>
  questions.value.find((q) => (props.card.type === 'clarify' || q.required) && !accepted.value[str(q.id)]),
)
const payload = computed(() => {
  switch (props.card.type) {
    case 'clarify':
      return { cardId: id, source: 'selection', answers: accepted.value }
    case 'draft':
      return text.value.trim()
    case 'choice':
      return props.card.multiSelect ? selected.value : selected.value[0]
    case 'confirm':
      return selected.value[0]
    case 'form':
      return accepted.value
  }
})
const options = computed(() =>
  props.card.type === 'confirm'
    ? (props.card.confirmActions as string[])
    : rows(props.card.options).map((o) => str(o.label)),
)
function choose(option: string) {
  if (props.card.multiSelect || selected.value[0] !== option) feedback('selection')
  if (props.card.type !== 'choice' || !props.card.multiSelect) selected.value = [option]
  else
    selected.value = selected.value.includes(option)
      ? selected.value.filter((o) => o !== option)
      : [...selected.value, option]
}
const summary = computed(() =>
  questions.value.length
    ? questions.value
        .filter((q) => accepted.value[str(q.id)])
        .map((q) => str(q.prompt, str(q.label)) + ' · ' + accepted.value[str(q.id)])
        .join('\n')
    : props.card.type === 'draft'
      ? text.value.trim()
      : selected.value.join('、'),
)
const form = ref<HTMLElement>()
// Text changes alone must not start a new layout animation for each keystroke.
watch(
  () =>
    JSON.stringify([
      review.value,
      checking.value,
      !!missing.value,
      pruned.value,
      questions.value.map((q) => [q.id, !!editing.value[str(q.id)], !!customAnswer(q)]),
    ]),
  async () => {
    const finish = measureStack(form.value)
    await nextTick()
    finish?.()
  },
)
function editAnswer(q: Row, event: MouseEvent) {
  const id = str(q.id)
  const target = (event.currentTarget as HTMLElement).closest('.question')
  editing.value[id] = !editing.value[id]
  if (editing.value[id]) nextTick(() => target?.querySelector('textarea')?.focus({ preventScroll: true }))
  else nextTick(() => target?.querySelector<HTMLElement>('.custom-toggle')?.focus({ preventScroll: true }))
}
function showReview(value: boolean) {
  feedback('light')
  review.value = value
  nextTick(() => {
    const target = form.value?.querySelector<HTMLElement>(value ? '.review-heading' : '.review-answer')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  })
}
</script>

<template>
  <section ref="form" class="box stack clarification">
    <div class="card-heading">
      <h3>{{ card.title }}</h3>
      <small class="card-state" :class="{ answered: card.state === 'answered' }">
        <CircleCheck v-if="card.state === 'answered'" />{{ stateLabel }}
      </small>
    </div>
    <small v-if="card.resolvedBy">{{
      [card.resolvedBy, receiptTime(card.updatedAt)].filter(Boolean).join(' · ')
    }}</small>
    <p v-if="card.reason" class="card-reason">{{ card.reason }}</p>
    <ReceiptAnswers v-if="card.summary" :summary="str(card.summary)" :structured="card.type === 'clarify'" />
    <Control v-if="card.type === 'desktop'" variant="outline" @click="$emit('desktop')"
      >回桌面评审 · 复制话题路径</Control
    >
    <template v-else-if="card.state === 'pending' && active">
      <p v-if="card.confirmPreview">{{ card.confirmPreview }}</p>
      <AnswerRecovery v-if="checking" :request-key="key" />
      <template v-else-if="review">
        <small class="review-heading" tabindex="-1">核对本轮答复</small>
        <p>{{ summary }}</p>
        <div v-if="hub.inFlight.has(key)" class="row" role="status">
          <LoaderCircle class="spin" />正在提交答复…
        </div>
        <div v-else class="row">
          <Control variant="outline" @click="showReview(false)">修改</Control>
          <Control class="grow" :disabled="!!missing || !summary" @click="hub.answerQuestion(payload, card)"
            >确认答复</Control
          >
        </div>
      </template>
      <template v-else>
        <p v-if="changed" class="hint">原题已更新，仅保留题目、选项和条件一致的答案。请重新核对。</p>
        <p v-if="pruned" class="hint">已移除不再适用的答案，其余选择已保留。</p>
        <div v-for="(q, index) in questions" :key="str(q.id)" class="stack question">
          <div class="row">
            <b>{{ index + 1 }}. {{ q.prompt || q.label }}{{ q.required ? ' *' : '' }}</b>
            <Control
              v-if="rows(q.choices).length"
              class="custom-toggle"
              variant="ghost"
              :aria-label="(editing[str(q.id)] ? '收起' : '自定义') + str(q.prompt, str(q.label))"
              :aria-expanded="!!editing[str(q.id)]"
              @click="editAnswer(q, $event)"
              >{{ editing[str(q.id)] ? '收起' : '自定义' }}</Control
            >
          </div>
          <div
            v-if="rows(q.choices).length"
            class="choice-list"
            :class="{
              wide: rows(q.choices).some((o) => str(o.label).length > 8 || str(o.impact).length > 18),
            }"
          >
            <Control
              v-for="o in rows(q.choices)"
              :key="str(o.label)"
              variant="outline"
              :aria-pressed="answers[str(q.id)] === o.label"
              @click="chooseAnswer(q, str(o.label))"
            >
              <CircleCheck v-if="answers[str(q.id)] === o.label" aria-hidden="true" />
              <Circle v-else aria-hidden="true" />
              <span
                >{{ o.label }}{{ q.recommend === o.label ? ' · 推荐' : ''
                }}<small v-if="o.impact">{{ o.impact }}</small></span
              >
            </Control>
          </div>
          <small v-if="q.reason">推荐理由 · {{ q.reason }}</small>
          <select v-if="q.type === 'select'" v-model="answers[str(q.id)]">
            <option v-for="o in q.options as string[]" :key="o">{{ o }}</option>
          </select>
          <input v-else-if="q.type === 'date'" type="date" v-model="answers[str(q.id)]" />
          <textarea
            v-else-if="!rows(q.choices).length || editing[str(q.id)]"
            v-model="answers[str(q.id)]"
            data-slot="textarea"
            rows="2"
            maxlength="2000"
            :aria-label="str(q.prompt, str(q.label))"
            placeholder="填写或修改答案"
          />
          <Control
            v-else-if="customAnswer(q)"
            class="custom-value"
            variant="outline"
            @click="editAnswer(q, $event)"
            >{{ customAnswer(q) }}</Control
          >
        </div>
        <Control
          v-for="option in options"
          :key="option"
          variant="outline"
          :aria-pressed="selected.includes(option)"
          @click="choose(option)"
          >{{ option }}</Control
        >
        <textarea
          v-if="card.type === 'draft'"
          v-model="text"
          data-slot="textarea"
          rows="6"
          maxlength="16384"
          aria-label="回传草稿"
        />
        <small v-if="missing">请回答「{{ missing.prompt || missing.label }}」</small>
        <Control class="review-answer" :disabled="!!missing || !summary" @click="showReview(true)"
          >核对答复</Control
        >
      </template>
    </template>
    <details v-else-if="summary">
      <summary>查看本机留稿</summary>
      <p>{{ summary }}</p>
    </details>
  </section>
</template>
<style scoped>
.clarification p {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.clarification {
  padding: 16px;
  gap: 12px;
  border-radius: 20px;
}
.card-heading {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  align-items: center;
  justify-content: space-between;
}
.question {
  gap: 9px;
}
.question + .question {
  padding-top: 3px;
}
.question b {
  font-size: 0.9375rem;
}
.custom-toggle[data-slot] {
  flex: none;
  margin-block: -9px;
  padding: 0 2px;
  font-size: 0.875rem;
}
.custom-value[data-slot] {
  justify-content: flex-start;
  text-align: left;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.review-answer[data-slot] {
  min-height: 46px;
  margin-top: 3px;
  border-radius: 14px;
}
.card-state {
  display: flex;
  align-items: center;
  gap: 5px;
}
.card-state.answered {
  color: var(--success);
}
.clarification h3 {
  font-size: 1.125rem;
}
.card-reason {
  margin-top: -6px;
  color: var(--muted);
  font-size: 0.875rem;
}
.choice-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 8rem), 1fr));
  gap: 9px;
}
.choice-list.wide {
  grid-template-columns: minmax(0, 1fr);
}
.clarification button[aria-pressed] {
  text-align: left;
  justify-content: flex-start;
  white-space: normal;
  padding: 8px 11px;
  font-size: 0.9375rem;
  border-radius: 13px;
  gap: 8px;
  color: var(--ink);
  background: var(--panel);
  box-shadow: inset 0 0 0 1px var(--hair);
}
.clarification button[aria-pressed='true'] {
  color: var(--accent);
  background: var(--wash);
  box-shadow: inset 0 0 0 1.5px currentColor;
}
.choice-list button svg.lucide {
  color: var(--muted);
  width: 18px;
  height: 18px;
  flex: none;
}
.choice-list button[aria-pressed='true'] svg.lucide {
  animation: select-check 240ms var(--settle);
  fill: var(--accent);
  color: var(--panel);
}
.choice-list small {
  margin-top: 1px;
}
@keyframes select-check {
  from {
    transform: scale(0.67);
    opacity: 0.55;
  }
  65% {
    transform: scale(1.12);
  }
  to {
    transform: none;
    opacity: 1;
  }
}
</style>
