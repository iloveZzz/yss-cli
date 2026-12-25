<script lang="ts">
const drafts = new Map<string, string>()
</script>

<script setup lang="ts">
import { boardQuestionKey } from '../hooks/boardQuestion'
import { computed, inject, nextTick, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { answerJob } from '@/services/workbench-platform'
import { useOnline } from '@vueuse/core'
import { pendingInput } from '../hooks/useBotDecision'
import { errorMessage, resolvePendingRequest } from '@/services/workbench'
import { getBotTrace, type BotQuestion } from '@/services/workbench-bots'
import { questionNodeId, type QuestionControls } from '../schemas/bot-round'

const props = defineProps<{
  conversationId: string; jobId: string; question: BotQuestion; controls?: QuestionControls; disabled: boolean;
  channelContinuation?: boolean; prepareContinuation?: (answer: string) => Promise<boolean>;
}>()
const emit = defineEmits<{ accepted: [] }>()
const destination = inject(boardQuestionKey, undefined)
const target = computed(() => {
  const slot = destination?.value
  if (slot && slot.conversation === props.conversationId && slot.job === props.jobId &&
      slot.input === props.question.id && props.question.state === 'open') return slot.target
  return undefined
})
const localId = useId()
const key = computed(() => props.jobId + ':' + props.question.id)
const heading = useTemplateRef<HTMLElement>('heading')
const draft = shallowRef(drafts.get(key.value) ?? '')
const notice = shallowRef('')
const online = useOnline()
const sending = shallowRef(false)
const pending = computed(() => pendingInput(props.jobId, props.question.id))
// Keep the draft editable offline, but lock an acknowledged answer until
// its own trace catches up. A slow trace must never enable a second POST.
const acknowledged = shallowRef(false)
const busy = computed(() => sending.value || !!pending.value || acknowledged.value)
const needsCheck = computed(() => pending.value?.status === 'uncertain' || acknowledged.value)
async function checkOriginal() {
  if (sending.value || !online.value) return
  sending.value = true
  try {
    const trace = await getBotTrace(props.conversationId, props.jobId)
    const question = trace.questions.find(item => item.id === props.question.id)
    if (question && question.state !== 'open') {
      acknowledged.value = true
      resolvePendingRequest(props.question.id)
      emit('accepted')
    } else notice.value = '尚未收到答复回执，请稍后核对。'
  } catch (cause) { notice.value = errorMessage(cause) }
  finally { sending.value = false }
}
watch([pending, () => props.question.state], ([intent, state]) => {
  if (state !== 'open') {
    acknowledged.value = false
    if (intent?.status === 'uncertain') resolvePendingRequest(intent.requestId)
  }
}, { immediate: true })
const replaced = shallowRef('')
const invalid = shallowRef(false)

function choose(value: string) {
  if (draft.value === value) return
  const keep = draft.value.trim() && !props.question.options.some(choice => choice.label === draft.value)
    ? draft.value : replaced.value
  update(value)
  replaced.value = keep
}

function focusAnswer() {
  void nextTick(() => document.getElementById(localId + '-answer')?.focus())
}
watch([() => props.question.state, () => props.question.closeReason], ([state, reason]) => {
  if (state !== 'open' && reason !== 'interrupted') drafts.delete(key.value)
})
watch(() => props.controls, (controls, _, cleanup) => {
  if (!controls) return
  controls.write(draft.value)
  cleanup(controls.listen(event => {
    if (props.disabled || props.question.state !== 'open' || busy.value) return
    const prefix = questionNodeId(props.question)
    if (event.name === 'choose' && event.sourceComponentId === prefix + '_choice_' + event.context.argument) {
      const option = props.question.options[Number(event.context.argument)]
      if (option) choose(option.label)
    } else if (event.name === 'submit' && event.sourceComponentId === prefix + '_submit' && event.context.draft === draft.value) void submit()
  }))
}, { immediate: true })

function update(value: string) {
  replaced.value = ''
  invalid.value = false
  draft.value = value
  drafts.set(key.value, value)
  props.controls?.write(value)
  notice.value = ''
}

async function submit() {
  if (busy.value || !online.value || props.disabled || (props.question.state !== 'open' && !props.prepareContinuation)) return
  const answer = draft.value.trim()
  if (!answer) {
    invalid.value = true
    notice.value = '请选择一个选项或填写答复。'
    focusAnswer()
    return
  }
  sending.value = true
  notice.value = ''
  try {
    if (props.prepareContinuation) {
      if (await props.prepareContinuation(answer)) {
        drafts.delete(key.value)
        draft.value = ''
        notice.value = props.channelContinuation ? '补充已保留，请在原任务核对后继续。' : '已准备只读续办草稿，请在底部核对后发送。'
      } else {
        notice.value = '续办草稿未准备好，答复仍保留在这里。'
      }
      return
    }
    try {
      await answerJob(props.jobId, props.question.id, answer, { retryUncertain: false })
    } catch (cause) {
      const trace = await getBotTrace(props.conversationId, props.jobId).catch(() => undefined)
      const receipt = trace?.questions.find(question => question.id === props.question.id)
      if (!receipt || receipt.state === 'open') throw cause
      acknowledged.value = true
      resolvePendingRequest(props.question.id)
      if (receipt.state !== 'answered' || receipt.answer !== answer) {
        emit('accepted')
        return
      }
    }
    acknowledged.value = props.question.state === 'open'
    notice.value = '答复已收到，正在核对原轮。'
    await nextTick()
    heading.value?.focus({ preventScroll: true })
    emit('accepted')
  } catch (cause) { notice.value = errorMessage(cause) }
  finally { sending.value = false }
}
</script>

<template>
  <Teleport :to="target || 'body'" :disabled="!target">
  <Card class="bot-question" :aria-labelledby="localId + '-question'">
    <h3 :id="localId + '-question'" ref="heading" tabindex="-1" :data-bot-question="question.id">{{ question.prompt }}</h3>
    <p v-if="question.reason" class="muted">{{ question.reason }}</p>
    <p v-if="question.state === 'answered'" role="status">已收到答复 · {{ question.answer }}</p>
    <p v-else-if="question.state === 'closed'" class="muted">
      <template v-if="prepareContinuation">{{ channelContinuation ? '原轮已中断。补充答复后请在原任务核对。' : '原轮已中断。补充答复后可准备只读续办草稿。' }}</template>
      <template v-else-if="question.closeReason === 'stopped'">原轮已停止，未收到答复。</template>
      <template v-else-if="question.closeReason === 'interrupted'">原轮中断时未收到答复。</template>
      <template v-else>原轮结束时未收到答复。</template>
    </p>
    <template v-if="question.state === 'open' || prepareContinuation">
      <div class="flex flex-wrap gap-2">
        <template v-if="controls">
          <Button v-for="(choice, index) in controls.choices" :key="index" variant="outline" type="button"
            :aria-pressed="draft === question.options[index]?.label" :disabled="disabled || busy" @click="choice.activate()">{{ choice.label }}</Button>
        </template>
        <template v-else>
          <Button v-for="(choice, index) in question.options" :key="index" variant="outline" type="button"
            :aria-pressed="draft === choice.label" :disabled="disabled || busy" @click="choose(choice.label)">{{ choice.label }}</Button>
        </template>
      </div>
      <div class="answer-label">
        <Label :for="localId + '-answer'">你的答复</Label>
        <Button v-if="replaced" type="button" variant="ghost" size="sm" :disabled="disabled || busy"
          @click="update(replaced); focusAnswer()">撤销替换</Button>
      </div>
      <Textarea :id="localId + '-answer'" :aria-invalid="invalid" :aria-describedby="invalid ? localId + '-error' : undefined" :model-value="draft" :rows="2" maxlength="2400"
        :disabled="disabled || busy" placeholder="选择上方的选项，也可以填写自己的答复" @update:model-value="update(String($event))" />
      <div class="flex flex-wrap items-center gap-2">
        <Button v-if="needsCheck" type="button" variant="outline" :disabled="sending || !online" @click="checkOriginal">
          重新核对答复
        </Button>
        <Button v-else type="button" :disabled="disabled || busy || !online" @click="controls ? controls.submit.activate() : submit()">
          {{ prepareContinuation ? (busy ? '正在准备…' : '准备续办') : (sending ? '正在提交…' : controls?.submit.label ?? '提交答复') }}
        </Button>
        <span v-if="notice" :id="localId + '-error'" :role="invalid ? 'alert' : 'status'" :class="invalid ? 'answer-error' : 'muted'">{{ notice }}</span>
      </div>
    </template>
  </Card>
  </Teleport>
</template>
