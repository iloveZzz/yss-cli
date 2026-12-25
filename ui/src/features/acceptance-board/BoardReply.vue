<script setup lang="ts">
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from '@/components/SingleSelect.vue'
import type { Decision, BoardAction } from '@/services/acceptance-board'

const props = defineProps<{ request: Decision; busy: boolean; secondary?: boolean }>()
const emit = defineEmits<{ submit: [action: Extract<BoardAction, { kind: 'answer' }>] }>()
const draft = defineModel<{ answer: string; reason: string }>()
const answer = computed(() => draft.value?.answer ?? '')
const reason = computed(() => draft.value?.reason ?? '')
const valid = computed(() => props.request.options.includes(answer.value) &&
  (!props.request.review || answer.value !== '退回补充' || !!reason.value.trim()))
function submit() {
  const d = props.request
  if (!valid.value || props.busy || d.answer || d.invalid || (d.expires && Date.parse(d.expires) <= Date.now())) return
  emit('submit', { kind: 'answer', id: d.id, decision: d.revision, answer: answer.value,
    reason: d.review ? reason.value.trim() || undefined : undefined })
}
</script>

<template>
  <div class="reply" :class="{ review: request.review }">
    <SingleSelect
      :model-value="answer" aria-label="答复选项" placeholder="请选择" :options="request.options.map(value => ({ value, label: value }))" :disabled="busy"
      @update:model-value="draft = { answer: $event, reason }"
    />
    <Textarea
      v-if="request.review" :model-value="reason" aria-label="验收意见" placeholder="验收意见，退回时必填" :disabled="busy"
      @update:model-value="draft = { answer, reason: String($event) }"
    />
    <Button :variant="secondary ? 'outline' : 'default'" :disabled="busy || !valid" @click="submit">{{ request.review ? '提交业务意见' : '提交答复' }}</Button>
  </div>
</template>

<style scoped>
.reply { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; }
.reply.review { grid-template-columns: minmax(0, 1fr); justify-items: start; }
.reply :deep([data-slot='select-trigger']) { width: 100%; min-width: 0; }
@media (width < 720px), (pointer: coarse) {
  .reply :deep(button) { min-height: 44px; }
}
</style>
