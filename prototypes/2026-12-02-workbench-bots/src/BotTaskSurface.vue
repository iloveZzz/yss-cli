<script setup lang="ts">
import type { ActionPayload } from '@a2ui/web_core'
import { computed, nextTick, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { AlertCircle, RotateCcw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import ExecutionTraceDialog from './ExecutionTraceDialog.vue'
import RoundDetails from './RoundDetails.vue'
import TaskSurfaceNode from './TaskSurfaceNode.vue'
import { taskFrames } from './taskMessages'
import { useTaskSurface } from './taskSurface'
import { roundIsActive, type Round } from './model'

const props = defineProps<{
  round: Round
  conversationId: string
  assistantName?: string
  allowReply: boolean
  stopping: boolean
  showFailureDemo: boolean
}>()
const emit = defineEmits<{
  choose: [conversationId: string, roundId: string, questionId: string, choice: string]
  draft: [conversationId: string, roundId: string, questionId: string, value: string]
  submit: [conversationId: string, roundId: string, questionId: string, choice: string, draft: string]
}>()

const prefix = useId()
const surfaceId = 'task_' + props.round.id.replace(/[^a-zA-Z0-9_]/g, '_')
const container = useTemplateRef<HTMLElement>('container')
const planOpen = shallowRef(true)
const evidenceOpen = shallowRef(false)
const traceMounted = shallowRef(false)
const traceOpen = shallowRef(false)
const traceQuestion = shallowRef('')
const respondable = computed(() => props.allowReply && props.round.status === 'waiting' && !props.stopping)
const surface = useTaskSurface(surfaceId, dispatch, value => {
  if (respondable.value && props.round.question) emit('draft', props.conversationId, props.round.id, props.round.question.id, value)
})
const frames = computed(() => taskFrames(surfaceId, props.conversationId, props.round, {
  planOpen: planOpen.value, evidenceOpen: evidenceOpen.value, respondable: respondable.value, stopping: props.stopping,
}))
watch(frames, messages => surface.show(messages), { immediate: true })

function dispatch(action: ActionPayload) {
  const { conversation, round, question, argument, choice, draft } = action.context
  if (conversation !== props.conversationId || round !== props.round.id) return
  if (action.name === 'openTrace' && action.sourceComponentId === 'trace_open') {
    traceMounted.value = true
    traceOpen.value = true
    return
  }
  if (action.name === 'togglePlan' && action.sourceComponentId === 'plan_toggle') {
    planOpen.value = !planOpen.value
    return
  }
  if (action.name === 'toggleEvidence' && action.sourceComponentId === 'evidence_toggle' && !roundIsActive(props.round)) {
    evidenceOpen.value = !evidenceOpen.value
    return
  }
  if (!respondable.value || question !== props.round.question?.id || typeof question !== 'string') return
  if (action.name === 'chooseAnswer' && typeof argument === 'string' && action.sourceComponentId === 'choice_' + argument) {
    emit('choose', conversation, round, question, argument)
    if (argument === 'custom') nextTick(() => container.value?.querySelector<HTMLElement>('[data-task-node="answer_field"] textarea')?.focus())
  }
  if (action.name === 'submitAnswer' && action.sourceComponentId === 'submit_answer' && typeof choice === 'string' && typeof draft === 'string') {
    emit('submit', conversation, round, question, choice, draft)
    nextTick(() => {
      if (props.round.question?.state === 'saving') container.value?.querySelector<HTMLElement>('[data-task-node="question_title"]')?.focus({ preventScroll: true })
    })
  }
}

function openTraceQuestion(questionId: string) {
  if (props.round.question?.id !== questionId) return
  traceQuestion.value = questionId
  traceOpen.value = false
}

function restoreTraceFocus(event: Event) {
  event.preventDefault()
  const jump = traceQuestion.value && traceQuestion.value === props.round.question?.id
  traceQuestion.value = ''
  nextTick(() => {
    const question = jump ? container.value?.querySelector<HTMLElement>('[data-task-node="question_title"]') : undefined
    if (question) {
      question.scrollIntoView({ block: 'nearest' })
      question.focus({ preventScroll: true })
    } else {
      container.value?.querySelector<HTMLElement>('[data-task-node="trace_open"]')?.focus()
    }
  })
}

function testInvalidUpdate() {
  surface.show([...frames.value, {
    version: '1.0',
    updateComponents: { surfaceId, components: [{ id: 'blocked_component', component: 'Image', url: 'invalid' }] },
  }])
}
</script>

<template>
  <div ref="container" class="bot-task-surface">
    <TaskSurfaceNode v-if="surface.root.value" :node="surface.root.value" :prefix="prefix"
      :selected="round.question?.selection || ''" :plan-open="planOpen" :evidence-open="evidenceOpen"
      :validation-error="!!round.question?.feedback.startsWith('请选择')" />
    <p v-else class="conversation-message-body">{{ round.answer || round.question?.prompt || '正在处理任务' }}</p>
    <div v-if="surface.error.value" class="task-render-error" role="status">
      <AlertCircle :size="15" aria-hidden="true" />
      <span>卡片更新失败。已显示的内容与答复仍可使用。</span>
      <Button type="button" size="sm" variant="ghost" @click="surface.show(frames)">重试显示</Button>
    </div>
    <div v-if="evidenceOpen && !roundIsActive(round)" :id="prefix + '-evidence'" class="task-evidence">
      <RoundDetails :round="round" :assistant-name="assistantName" />
    </div>
    <Button v-if="showFailureDemo && respondable && round.question?.state === 'open'" type="button"
      size="sm" variant="ghost" class="task-rehearsal" @click="testInvalidUpdate">
      <RotateCcw />模拟卡片更新失败
    </Button>
  </div>
  <ExecutionTraceDialog v-if="traceMounted" :open="traceOpen" :round="round" :assistant-name="assistantName" :stopping="stopping"
    @close="traceOpen = false" @restore-focus="restoreTraceFocus" @show-question="openTraceQuestion" />
</template>
