<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { Alert } from '@/components/ui/alert'
import { Textarea } from '@/components/ui/textarea'
import { computed, nextTick, onBeforeUnmount, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import ModalDialog from '@/components/ModalDialog.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import DraftNotice from '@/components/DraftNotice.vue'
import ConflictResolver from '@/components/ConflictResolver.vue'
import { useWorkbench } from '@/hooks/useWorkbench'
import { dateLabel, type QuestionResponse, type QuestionView } from '@/services/workbench'
import { currentQuestionResponse, questionHistory, responseText, reviewDateLabel } from '@/services/workbench-content'
import { useQuestionResponseEditor } from '../hooks/useQuestionResponseEditor'
import { QuestionHistory } from '@/features/document-viewer'

const props = defineProps<{
  specId: string
  item: QuestionView | null
  adoptedScope?: string
  confirmLeave: (required: boolean) => boolean | Promise<boolean>
}>()
const emit = defineEmits<{ close: []; saved: [id?: string | null]; dirty: [value: boolean] }>()
const { saving } = useWorkbench()
const id = useId()
const dialog = useTemplateRef<InstanceType<typeof ModalDialog>>('dialog')
const answerField = useTemplateRef<InstanceType<typeof Textarea>>('answerField')
const {
  form, basis, question, busy, dirty, error, notice, review, collision, pending, drafts,
  recoverable, initialize, acceptReview, merge, save
} = useQuestionResponseEditor(props, (responseId) => emit('saved', responseId), () => emit('close'))
const reading = computed(() => busy.value && !basis.value)
const submitting = computed(() => busy.value && !!basis.value && !review.value)
const history = computed(() => question.value ? questionHistory(question.value) : [])
const current = computed(() => question.value && currentQuestionResponse(question.value))
const oldAnswer = computed(() => !current.value && history.value.find((entry) => entry.response.kind === 'answer')?.response)
const open = computed({
  get: () => !!props.item,
  set: (value) => { if (!value) emit('close') }
})
watch(dirty, (value) => emit('dirty', value), { immediate: true })
onBeforeUnmount(() => emit('dirty', false))

async function canClose() {
  await drafts.flush()
  return props.confirmLeave(dirty.value)
}
function cancel() {
  void dialog.value?.close()
}
async function reuseAnswer() {
  const response = oldAnswer.value
  if (!response) return
  form.answer = response.answer
  error.value = ''
  notice.value = `已填入 ${response.id} 的原答复，可修改后保存。`
  await nextTick()
  answerField.value?.focus()
}
async function adoptConflictEntry(entry: QuestionResponse) {
  form.responseKind = entry.kind
  if (entry.kind === 'answer') {
    form.answer = entry.answer
  } else {
    form.reason = entry.reason
    form.impact = entry.impact
    form.excludedScope = entry.excludedScope
    form.reviewAt = entry.reviewAt
    form.reviewWhen = entry.reviewWhen
  }
  error.value = ''
  notice.value = `已填入候选决定 ${entry.id}（${entry.actor || '未知提交者'}），确认或微调后点击保存即可完成裁决。`
  await nextTick()
  if (entry.kind === 'answer') answerField.value?.focus()
}
const validation = shallowRef<Awaited<ReturnType<typeof save>>>()
watch(form, () => {
  if (validation.value?.message === error.value) error.value = ''
  validation.value = undefined
})
function fieldState(field: string, hint?: string) {
  const issue = validation.value
  const invalid = issue?.field === field && issue.message === error.value
  return {
    'aria-invalid': invalid || undefined,
    'aria-describedby': [hint, invalid && `${id}-error`].filter(Boolean).join(' ') || undefined
  }
}
async function submitForm() {
  validation.value = undefined
  const issue = await save()
  if (!issue || !open.value) return
  validation.value = issue
  await nextTick()
  document.getElementById(`${id}-${issue.field}`)?.focus()
}
</script>
<template>
  <ModalDialog ref="dialog" v-model="open" :title="item?.question.kind === 'decision' ? '核对影响并决定' : '答复与延期'" :busy="(busy && !reading) || saving" :before-close="canClose">
    <form v-if="question" class="form-stack" aria-label="答复与延期" novalidate @submit.prevent="submitForm">
      <header class="question-heading">
        <p class="muted">{{ question.question.id }} · 当前问题摘要 {{ question.digest || '未知' }}</p>
        <h3 class="preserve-lines"><MarkdownReading mode="summary" :source="question.question.title" /></h3>
        <p v-if="adoptedScope && question.question.kind === 'decision'" class="preserve-lines">当前采用范围 · {{ adoptedScope }}</p>
        <p class="preserve-lines">涉及范围 · {{ question.question.affectedScope || '未说明' }}</p>
        <div v-if="question.question.impact" class="muted">影响<MarkdownReading :source="question.question.impact" /></div>
      </header>
      <section v-if="question.conflict && question.conflictEntries?.length" class="conflict-candidates" aria-label="并发冲突候选决定">
        <header>
          <strong>并发冲突裁决（{{ question.conflictEntries.length }} 条并行决定）</strong>
          <span>选择一条采纳或在下方录入新的最终裁决</span>
        </header>
        <article v-for="entry in question.conflictEntries" :key="entry.id" class="conflict-candidate">
          <div class="conflict-candidate-head">
            <span class="muted">
              {{ entry.kind === 'defer' ? '延期' : '答复' }} · {{ entry.id }}
              <template v-if="entry.actor"> · {{ entry.actor }}</template>
              <template v-if="entry.createdAt"> · {{ dateLabel(entry.createdAt) }}</template>
            </span>
            <Button type="button" variant="outline" size="sm" :disabled="busy || saving || !basis" @click="adoptConflictEntry(entry)">
              采纳此方案
            </Button>
          </div>
          <p class="preserve-lines">{{ responseText(entry) }}</p>
        </article>
      </section>
      <QuestionHistory :entries="history" />
      <LoadingSkeleton v-if="reading" variant="form" :rows="3" label="正在核对当前问题…" />
      <template v-if="basis">
        <DraftNotice
          :status="drafts.status.value"
          :error="drafts.error.value"
          :drafts="recoverable"
          :conflict="drafts.recoveryConflict.value"
          @merge="drafts.mergeRecovered"
          @cancel-recovery="drafts.cancelRecovery"
          @restore="drafts.restore"
          @discard="drafts.discard"
        />
        <ConflictResolver
          v-if="collision"
          :base="{ ...basis.values }"
          :local="{ ...form }"
          :current="{ ...collision.values }"
          @resolve="merge"
          @close="collision = undefined"
        />
        <RadioGroup
          :model-value="form.responseKind"
          aria-label="处理方式"
          class="response-mode"
          @update:model-value="form.responseKind = $event === 'defer' ? 'defer' : 'answer'"
        >
          <label :for="`${id}-answer-mode`" :class="{ selected: form.responseKind === 'answer' }">
            <RadioGroupItem :id="`${id}-answer-mode`" value="answer" />
            <span>{{ question.question.kind === 'research' ? '补充依据' : '答复问题' }}</span>
          </label>
          <label :for="`${id}-defer-mode`" :class="{ selected: form.responseKind === 'defer' }">
            <RadioGroupItem :id="`${id}-defer-mode`" value="defer" />
            <span>延期处理</span>
          </label>
        </RadioGroup>
        <template v-if="form.responseKind === 'answer'">
          <div class="answer-field">
            <div class="answer-label">
              <label :for="`${id}-answer`">{{ question.question.kind === 'research' ? '补充依据与来源' : '本次答复' }}</label>
              <Button v-if="oldAnswer && !review" type="button" variant="outline" :title="`沿用 ${oldAnswer.id}`" @click="reuseAnswer">沿用原答复</Button>
            </div>
            <Textarea :id="`${id}-answer`" ref="answerField" v-model="form.answer" name="answer" rows="3"
              placeholder="填写适用于当前问题的答复" required v-bind="fieldState('answer', `${id}-hint`)" />
          </div>
          <div v-if="question.question.recommendation" class="muted">建议<MarkdownReading :source="question.question.recommendation" /></div>
          <Button v-if="question.question.recommendation" type="button" variant="outline" class="recommendation"
            @click="form.answer = question.question.recommendation">填入建议，核对后保存</Button>
        </template>
        <template v-else>
          <label :for="`${id}-reason`">
            延期原因
            <Textarea :id="`${id}-reason`" v-model="form.reason" name="reason" rows="2" required v-bind="fieldState('reason')" />
          </label>
          <label :for="`${id}-impact`">
            影响范围
            <Textarea :id="`${id}-impact`" v-model="form.impact" name="impact" rows="2" required v-bind="fieldState('impact')" />
          </label>
          <label :for="`${id}-excluded`">
            从本次确认中排除的范围
            <Textarea :id="`${id}-excluded`" v-model="form.excludedScope" name="excludedScope" rows="2" required v-bind="fieldState('excluded')" />
          </label>
          <div class="form-grid">
            <label :for="`${id}-date`">复查日期
              <Input :id="`${id}-date`" v-model="form.reviewAt" name="reviewAt" type="date" v-bind="fieldState('date', `${id}-review-hint`)" />
            </label>
            <label :for="`${id}-condition`">或复查触发条件
              <Input :id="`${id}-condition`" v-model="form.reviewWhen" name="reviewWhen" :aria-describedby="`${id}-review-hint`" />
            </label>
          </div>
          <p :id="`${id}-review-hint`" class="muted">
            日期与条件至少填写一项。新选日期按本地时区保存，条件是否触发须另行核对。
            <template v-if="current?.kind === 'defer' && current.reviewAt">保留 {{ reviewDateLabel(current) }} 时沿用其时区。</template>
          </p>
        </template>
        <p :id="`${id}-hint`" class="muted">保存后进入待回写，落实到相关规格与产物后更新结果。</p>
      </template>
      <Alert v-if="error" :id="`${id}-error`" role="alert" class="notice error">{{ error }}</Alert>
      <p v-if="notice" role="status">{{ notice }}</p>
      <div v-if="review">
        <Button type="button" variant="outline" :disabled="busy" @click="acceptReview">
          <LoadingIndicator :active="busy" />
          {{ busy ? '正在核对…' : '核对新版并保留输入' }}
        </Button>
      </div>
      <div class="form-actions">
        <Button type="button" variant="outline" :disabled="(busy && !reading) || saving" @click="cancel">取消</Button>
        <Button v-if="!basis && !busy" type="button" @click="initialize">重新读取问题</Button>
        <Button v-else type="submit" :disabled="busy || saving || !basis || !!review || !!collision">
          <LoadingIndicator :active="submitting" />
          {{ reading ? '正在读取…' : submitting ? '处理中…' : pending ? (pending.requestId ? '核对并重试原请求' : '重读保存结果') : '保存答复' }}
        </Button>
      </div>
    </form>
  </ModalDialog>
</template>
<style scoped>
.question-heading { overflow-wrap: anywhere; }
.question-heading h3 { margin: 4px 0; font-size: 15px; }
.question-heading .muted { font-size: 12px; }
.conflict-candidates {
  min-width: 0;
  padding: 12px 14px;
  border: 1px solid #e7c6a0;
  border-radius: 8px;
  background: #fff7eb;
  overflow-wrap: anywhere;
}
.conflict-candidates header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 8px;
}
.conflict-candidates header span { font-size: 12px; color: #8c5310; }
.conflict-candidate + .conflict-candidate {
  border-top: 1px solid #ecd6ba;
  margin-top: 10px;
  padding-top: 10px;
}
.conflict-candidate-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}
.conflict-candidate-head .muted { font-size: 12px; }
.answer-field { display: grid; gap: 6px; }
.answer-field textarea { min-height: 76px; }
.answer-label { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.answer-label label { font-weight: 550; }
.recommendation { align-self: flex-start; }
.response-mode {
  display: flex;
  flex-wrap: wrap;
  align-self: flex-start;
  gap: 4px;
  padding: 3px;
  border-radius: 8px;
  background: var(--yss-colors-surface-muted, #f0f2f5);
}
.response-mode label {
  flex-direction: row;
  align-items: center;
  min-height: var(--yss-control-min-height);
  padding: 3px 10px;
  border-radius: 6px;
  font-size: 13px;
  cursor: pointer;
}
.response-mode label.selected {
  color: var(--brand-color-text);
  background: #fff;
}
@media (width < 720px) {
  .response-mode label { min-height: 44px; }
}
@media (width < 560px) { .form-grid { grid-template-columns: minmax(0, 1fr); } }
</style>
