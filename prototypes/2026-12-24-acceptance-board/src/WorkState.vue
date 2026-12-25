<script setup lang="ts">
import { computed } from 'vue'
import { CircleCheck, CircleDashed, Clock3, CircleDot, CircleAlert } from '@lucide/vue'
import { status, finish, type Task } from './model'
import { phase } from './team'
const props = defineProps<{ task: Task }>()
const mark = computed(() => {
  const t = props.task
  if (finish(t)) return [CircleCheck, 'good'] as const
  if (t.blocked || /失败|退回/.test(status(t))) return [CircleAlert, 'bad'] as const
  if (/^待|等待/.test(status(t))) return [Clock3, 'wait'] as const
  return phase(t) === 1 ? ([CircleDot, 'active'] as const) : ([CircleDashed, ''] as const)
})
</script>
<template>
  <span class="d21-state" :class="mark[1]"><component :is="mark[0]" />{{ status(task) }}</span>
</template>
