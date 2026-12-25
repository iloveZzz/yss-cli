<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, ClipboardCheck, FileSearch, Inbox, MessageCircleQuestion, SlidersHorizontal, TriangleAlert } from '@lucide/vue'
import { Checkbox } from '@/components/ui/checkbox'
import { decisionKey } from '@/features/acceptance-board'
import type { BoardSnapshot } from '@/services/acceptance-board'
import { executor, type Todo } from '../schemas/board'

const props = defineProps<{ item: Todo; board: BoardSnapshot; canWrite: boolean; busy: boolean }>()
const emit = defineEmits<{ open: [id: string, target?: string]; remind: [] }>()
const task = computed(() => props.item.task)
const action = computed(() => {
  const { done, kind, request } = props.item
  if (task.value.personal) return { label: '查看计划', icon: Inbox }
  if (done) return { label: '查看任务', icon: ClipboardCheck }
  if (request) return request.review
    ? { label: '去验收', icon: ClipboardCheck }
    : { label: '去答复', icon: MessageCircleQuestion }
  switch (kind) {
    case '配置与派发': return { label: task.value.executor ? '去派发' : '去配置', icon: SlidersHorizontal, target: 'handoff' }
    case '核实交接':
    case '执行异常': return { label: '去核实', icon: TriangleAlert, target: 'handoff' }
    case '范围核实': return { label: '核对范围', icon: TriangleAlert }
    case '审阅': return { label: '去审阅', icon: FileSearch, target: 'delivery' }
    case '人工处理': return { label: '去处理', icon: ClipboardCheck, target: 'delivery' }
    case '补充': return { label: '去补充', icon: FileSearch, target: 'delivery' }
    default: return { label: '查看任务', icon: Inbox }
  }
})
function open() {
  const { request } = props.item
  emit('open', task.value.id, request ? decisionKey(request) : action.value.target)
}
</script>

<template>
  <div class="acb-grid acb-todo acb-row">
    <div class="acb-line">
      <span class="todo-icon" :class="{ alert: action.icon === TriangleAlert, personal: task.personal }">
        <Checkbox v-if="task.personal && canWrite" :model-value="item.done" aria-label="处理或恢复提醒"
          :aria-description="'#' + task.number + ' ' + task.title" :disabled="busy" @update:model-value="emit('remind')" />
        <component :is="action.icon" v-else />
      </span>
      <button class="todo-title" @click="open">
        {{ item.label }}<small>#{{ task.number }} · {{ task.personal ? task.stage : task.title }}</small>
      </button>
    </div>
    <span>{{ task.personal ? '' : executor(task, board) }}</span><span>{{ item.kind }}</span>
    <button class="accent todo-action" @click="open">{{ action.label }} <ChevronRight /></button>
  </div>
</template>

<style scoped>
.todo-icon, .todo-action { display: inline-flex; align-items: center; justify-content: center; }
.todo-icon { flex: none; width: 30px; height: 30px; border-radius: 7px; }
.todo-icon:not(.personal) { color: var(--acb-accent); background: color-mix(in srgb, currentColor 8%, transparent); }
.todo-icon.alert { color: var(--destructive); }
.todo-title { flex: 1; min-width: 0; font-weight: 550; }
.todo-title small { margin-top: 3px; font-weight: 400; }
.todo-action { justify-self: end; gap: 4px; font-weight: 550; min-height: 32px; }
@media (width < 820px) {
  .acb-todo > span:empty { display: none; }
  .todo-action { margin-inline-start: auto; min-height: 40px; }
}
</style>
