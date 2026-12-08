<script lang="ts">
const drafts = new Map<string, string>()
</script>

<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { answerJob } from '@/services/workbench-platform'
import { errorMessage } from '@/services/workbench'
import { getBotTrace, type BotQuestion } from '@/services/workbench-bots'
import { questionNodeId, type QuestionControls } from '../schemas/bot-round'

const props = defineProps<{
  conversationId: string; jobId: string; question: BotQuestion; controls?: QuestionControls; disabled: boolean;
  prepareContinuation?: (answer: string) => Promise<boolean>;
}>()
const emit = defineEmits<{ accepted: [] }>()
const localId = useId()
const key = computed(() => props.jobId + ':' + props.question.id)
const heading = useTemplateRef<HTMLElement>('heading')
const draft = shallowRef(drafts.get(key.value) ?? '')
const notice = shallowRef('')
const busy = shallowRef(false)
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
      if (option) update(option.label)
    } else if (event.name === 'submit' && event.sourceComponentId === prefix + '_submit' && event.context.draft === draft.value) void submit()
  }))
}, { immediate: true })

function update(value: string) {
  draft.value = value
  drafts.set(key.value, value)
  props.controls?.write(value)
  notice.value = ''
}

async function submit() {
  if (busy.value || props.disabled || (props.question.state !== 'open' && !props.prepareContinuation)) return
  const answer = draft.value.trim()
  if (!answer) { notice.value = '请选择一个选项或填写答复。'; return }
  busy.value = true
  notice.value = ''
  try {
    if (props.prepareContinuation) {
      if (await props.prepareContinuation(answer)) {
        drafts.delete(key.value)
        draft.value = ''
        notice.value = '已准备只读续办草稿，请在底部核对后发送。'
      } else {
        notice.value = '续办草稿未准备好，答复仍保留在这里。'
      }
      return
    }
    try {
      await answerJob(props.jobId, props.question.id, answer)
    } catch (cause) {
      const trace = await getBotTrace(props.conversationId, props.jobId).catch(() => undefined)
      const receipt = trace?.questions.find(question => question.id === props.question.id)
      if (receipt?.state !== 'answered' || receipt.answer !== answer) throw cause
    }
    notice.value = '答复已收到，正在核对原轮。'
    await nextTick()
    heading.value?.focus({ preventScroll: true })
    emit('accepted')
  } catch (cause) { notice.value = errorMessage(cause) }
  finally { busy.value = false }
}
</script>

<template>
  <Card class="bot-question" :aria-labelledby="localId + '-question'">
    <h3 :id="localId + '-question'" ref="heading" tabindex="-1" :data-bot-question="question.id">{{ question.prompt }}</h3>
    <p v-if="question.reason" class="muted">{{ question.reason }}</p>
    <p v-if="question.state === 'answered'" role="status">已收到答复 · {{ question.answer }}</p>
    <p v-else-if="question.state === 'closed'" class="muted">
      <template v-if="prepareContinuation">原轮已中断。补充答复后可准备只读续办草稿。</template>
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
            :aria-pressed="draft === choice.label" :disabled="disabled || busy" @click="update(choice.label)">{{ choice.label }}</Button>
        </template>
      </div>
      <Label :for="localId + '-answer'">你的答复</Label>
      <Textarea :id="localId + '-answer'" :model-value="draft" :rows="2" maxlength="2400"
        :disabled="disabled || busy" placeholder="选择上方的选项，也可以填写自己的答复" @update:model-value="update(String($event))" />
      <div class="flex flex-wrap items-center gap-2">
        <Button type="button" :disabled="disabled || busy" @click="controls ? controls.submit.activate() : submit()">
          {{ prepareContinuation ? (busy ? '正在准备…' : '准备续办') : (busy ? '正在提交…' : controls?.submit.label ?? '提交答复') }}
        </Button>
        <span v-if="notice" role="status" class="muted">{{ notice }}</span>
      </div>
    </template>
  </Card>
</template>
