<script setup lang="ts">
import { ref, nextTick, useId, watch } from 'vue'
import { Undo2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Card } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { answerJob } from '@/services/workbench-platform'
import type { BotQuestion } from '@/services/workbench-bots'
import BotQuestionCard from '@/views/Bots/components/BotQuestionCard.vue'
const props = defineProps<{ taskId: string; question: BotQuestion; disabled: boolean }>()
const draft = ref('')
const previous = ref('')
const error = ref('')
const busy = ref(false)
const root = ref<HTMLElement>()
const id = useId()
const editor = () => root.value?.querySelector('textarea')
function edit(value: string | number) {
  draft.value = String(value)
  previous.value = ''
  error.value = ''
}
function choose(value: string) {
  if (draft.value === value) return
  if (draft.value.trim() && !props.question.options.some((o) => o.label === draft.value))
    previous.value = draft.value
  draft.value = value
  error.value = ''
}
function undo() {
  edit(previous.value)
  editor()?.focus()
}
async function submit() {
  if (props.disabled || busy.value) return
  const value = draft.value.trim()
  if (!value) {
    error.value = '请选择一个选项或填写答复。'
    await nextTick()
    editor()?.focus()
    return
  }
  busy.value = true
  try {
    await answerJob(props.taskId, props.question.id, value)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '提交失败，答复已保留。请重试。'
  } finally {
    busy.value = false
  }
}
watch(
  () => props.question.state,
  async (state) => {
    if (state === 'answered') {
      draft.value = ''
      previous.value = ''
      await nextTick()
      if (root.value?.isConnected) root.value.querySelector('h3')?.focus({ preventScroll: true })
    }
  },
)
</script>
<template>
  <div ref="root" class="answer-surface">
    <BotQuestionCard
      v-if="question.state !== 'open'"
      :conversation-id="taskId"
      :job-id="taskId"
      :question="question"
      disabled
    />
    <Card v-else class="bot-question" :aria-labelledby="id + '-question'">
      <h3 tabindex="-1" :data-bot-question="question.id" :id="id + '-question'">{{ question.prompt }}</h3>
      <p class="muted">{{ question.reason }}</p>
      <div class="flex flex-wrap gap-2">
        <Button
          v-for="choice in question.options"
          :key="choice.label"
          variant="outline"
          type="button"
          :aria-pressed="draft === choice.label"
          :disabled="disabled || busy"
          @click="choose(choice.label)"
          >{{ choice.label }}</Button
        >
      </div>
      <div class="answer-label">
        <Label :for="id + '-answer'">你的答复</Label>
        <Button v-if="previous" variant="ghost" size="sm" :disabled="disabled || busy" @click="undo"
          ><Undo2 />撤销替换</Button
        >
      </div>
      <Textarea
        :id="id + '-answer'"
        :model-value="draft"
        :rows="2"
        maxlength="2400"
        :disabled="disabled || busy"
        placeholder="选择上方的选项，也可以填写自己的答复"
        :aria-invalid="!!error"
        :aria-describedby="error ? id + '-error' : undefined"
        @update:model-value="edit"
      />
      <div class="flex flex-wrap items-center gap-2">
        <Button type="button" :disabled="disabled || busy" @click="submit">{{
          busy ? '正在提交…' : '提交答复'
        }}</Button>
        <span v-if="error" :id="id + '-error'" role="alert" class="answer-error">{{ error }}</span>
      </div>
    </Card>
  </div>
</template>
