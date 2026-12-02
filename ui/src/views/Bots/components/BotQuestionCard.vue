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
import type { BotQuestion } from '@/services/workbench-bots'
import { questionNodeId, type QuestionControls } from '../schemas/bot-round'

const props = defineProps<{ jobId: string; question: BotQuestion; controls?: QuestionControls; disabled: boolean }>()
const emit = defineEmits<{ accepted: [] }>()
const localId = useId()
const key = computed(() => props.jobId + ':' + props.question.id)
const heading = useTemplateRef<HTMLElement>('heading')
const draft = shallowRef(drafts.get(key.value) ?? '')
const notice = shallowRef('')
const busy = shallowRef(false)
watch(() => props.question.state, state => { if (state !== 'open') drafts.delete(key.value) })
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
  if (busy.value || props.disabled || props.question.state !== 'open') return
  if (!draft.value.trim()) { notice.value = '请选择一个选项或填写答复。'; return }
  busy.value = true
  notice.value = ''
  try {
    await answerJob(props.jobId, props.question.id, draft.value.trim())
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
    <p v-else-if="question.state === 'closed'" class="muted">此问题已关闭。</p>
    <template v-else>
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
          {{ busy ? '正在提交…' : controls?.submit.label ?? '提交答复' }}
        </Button>
        <span v-if="notice" role="status" class="muted">{{ notice }}</span>
      </div>
    </template>
  </Card>
</template>
