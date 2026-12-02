<script setup lang="ts">
import { computed } from 'vue'
import { Activity, Check, ChevronDown } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import type { TaskNode } from './taskSurface'

const props = defineProps<{
  node: TaskNode
  prefix: string
  selected: string
  planOpen: boolean
  evidenceOpen: boolean
  validationError: boolean
}>()
const shared = computed(() => ({
  prefix: props.prefix, selected: props.selected, planOpen: props.planOpen,
  evidenceOpen: props.evidenceOpen, validationError: props.validationError,
}))
const selectedChoice = computed(() => props.node.id.startsWith('choice_') && props.selected === props.node.id.slice(7))
const expanded = computed(() => props.node.id === 'plan_toggle' ? props.planOpen
  : props.node.id === 'evidence_toggle' ? props.evidenceOpen : undefined)
const label = computed(() => ({ plan_card: 'plan_title', question_card: 'question_title', result_card: 'result_title' })[props.node.id])
</script>

<template>
  <component v-if="node.kind === 'Card' || node.kind === 'Column' || node.kind === 'Row'"
    :is="node.kind === 'Card' ? Card : node.id === 'steps' ? 'ol' : /^step_\d+$/.test(node.id) ? 'li' : 'div'"
    :id="prefix + '-' + node.id" :data-task-node="node.id" :data-layout="node.kind"
    :role="label ? 'region' : undefined" :aria-labelledby="label ? prefix + '-' + label : undefined">
    <TaskSurfaceNode v-for="child in node.children" :key="child.id" :node="child" v-bind="shared" />
  </component>
  <component v-else-if="node.kind === 'Text'" :is="node.id.endsWith('_title') ? 'h3' : 'p'"
    :id="prefix + '-' + node.id" :data-task-node="node.id"
    :data-step-state="node.id.startsWith('step_status_') ? node.text : undefined"
    :tabindex="node.id === 'question_title' ? -1 : undefined"
    :role="node.id === 'question_feedback' || node.id === 'question_receipt' ? 'status' : undefined">
    {{ node.text }}
  </component>
  <Button v-else-if="node.kind === 'Button'" type="button" :variant="node.variant" :data-task-node="node.id"
    :aria-pressed="node.id.startsWith('choice_') ? selectedChoice : undefined" :aria-expanded="expanded"
    :aria-controls="expanded ? prefix + (node.id === 'plan_toggle' ? '-steps' : '-evidence') : undefined"
    :aria-haspopup="node.id === 'trace_open' ? 'dialog' : undefined"
    @click="node.activate()">
    <Check v-if="selectedChoice" aria-hidden="true" />
    <Activity v-if="node.id === 'trace_open'" :size="14" aria-hidden="true" />
    {{ node.label }}
    <ChevronDown v-if="expanded !== undefined" :class="{ 'task-chevron-open': expanded }" aria-hidden="true" />
  </Button>
  <div v-else-if="node.kind === 'TextField'" class="field" :data-task-node="node.id">
    <Label :for="prefix + '-' + node.id">{{ node.label }}</Label>
    <Textarea :id="prefix + '-' + node.id" :model-value="node.text" placeholder="填写范围或条件" :rows="2" :maxlength="600"
      :aria-invalid="validationError || undefined" :aria-describedby="validationError ? prefix + '-question_feedback' : undefined"
      @update:model-value="node.change(String($event))" />
  </div>
</template>
