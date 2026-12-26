<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, ClipboardCheck, FileSearch, Inbox, MessageCircleQuestion, SlidersHorizontal, TriangleAlert } from '@lucide/vue'
import { Checkbox } from '@/components/ui/checkbox'
import { decisionKey } from '@/features/acceptance-board'
import { workStatus, type BoardSnapshot } from '@/services/acceptance-board'
import { executor, type Todo } from '../schemas/board'

const props = defineProps<{ item: Todo; board: BoardSnapshot; canWrite: boolean; busy: boolean }>()
const emit = defineEmits<{ open: [id: string, target?: string]; remind: [] }>()
const task = computed(() => props.item.task)
const context = computed(() => {
  const t = task.value
  if (props.item.label !== t.title) return t.title
  if (t.blocked) return t.blocked
  if (!t.scope) return t.next
  return [t.scope.primary, t.scope.clauses.length ? t.scope.clauses.length + ' 条验收' : ''].filter(Boolean).join(' · ')
})
const action = computed(() => {
  const { done, kind, request } = props.item
  if (kind === '进行中' && (task.value.personal || task.value.executor === 'human'))
    return { label: '继续处理', icon: ClipboardCheck }
  if (task.value.stage === '已结束' && task.value.result !== '成功')
    return { label: '查看原因', icon: TriangleAlert }
  if (task.value.personal && task.value.responsibility !== '本人处理') return { label: '查看计划', icon: Inbox }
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
  emit('open', task.value.id, request && task.value.stage !== '已结束' ? decisionKey(request) : action.value.target)
}
</script>

<template>
  <div class="acb-grid acb-todo acb-row">
    <div class="acb-line">
      <span class="todo-icon" :class="{ alert: action.icon === TriangleAlert, personal: task.personal }">
        <Checkbox v-if="item.kind === '个人提醒' && task.stage !== '已结束' && canWrite" :model-value="item.done" aria-label="处理或恢复提醒"
          :aria-description="'#' + task.number + ' ' + task.title" :disabled="busy" @update:model-value="emit('remind')" />
        <component :is="action.icon" v-else />
      </span>
      <button :data-work="task.id" class="todo-title" @click="open">
        {{ item.label }}<small>#{{ task.number }}<template v-if="context"> · {{ context }}</template>
          <template v-if="item.done && (task.hasReminder || task.personal) && task.reminderDone"> · 提醒已处理</template>
          <template v-if="item.done && task.decisions.some(d => d.answer)"> · 答复与验收 {{ task.decisions.filter(d => d.answer).length }} 条</template>
        </small>
      </button>
    </div>
    <span>{{ task.personal ? '' : executor(task, board) }}</span>
    <span :data-stage="workStatus(task)">
      {{ task.stage === '已结束' ? workStatus(task) : item.kind }}
      <small v-if="item.kind === '个人提醒' && task.stage !== '已结束'">任务{{ workStatus(task) }}</small>
    </span>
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
