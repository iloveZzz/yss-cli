<script setup lang="ts">
import { computed } from 'vue'
import { AlertTriangle, CircleCheck, Clock3 } from '@lucide/vue'
import { workStatus, type Work } from '@/services/acceptance-board'
const props = defineProps<{ task: Work; ownerInSidebar?: boolean; nextShownBelow?: boolean; nextText?: string }>()
const next = computed(() => {
  const task = props.task
  if (task.stage === '已结束') return task.next
  return props.nextText ?? task.next.replace(/^local · (待答复|业务验收)$/, '我 · $1')
})
const issue = computed(() => {
  const t = props.task
  if (t.blocked) return t.blocked
  if (t.stage === '已结束') return ''
  const status = t.attempts.at(-1)?.status
  if (status === 'recoveryRequired') return '请在原工作台处理待恢复作业，收到退出回执后再安排接手。'
  if (t.stage !== '待确认' || t.next.startsWith('返修次数已用尽')) return ''
  if (status === 'stopped' || status === 'canceled') return '本次执行已停止，请核实已有修改，再决定是否接管。'
  if (status === 'interrupted') return '执行中断，先核实退出和已发生的修改，再决定是否接管。'
  if (status === 'failed') return '本次执行失败，请核对已有变更和失败原因。'
  return ''
})
</script>

<template>
  <section class="board-status" :class="{ attention: issue || task.result === '未达成' || task.stage === '待确认' || task.stage === '等待中' }" aria-label="当前任务">
    <div>
      <AlertTriangle v-if="issue || task.result === '未达成'" :size="16" />
      <CircleCheck v-else-if="task.stage === '已结束' && task.result === '成功'" :size="16" />
      <Clock3 v-else :size="16" />
      <strong>任务{{ task.stage }}{{ task.stage === '已结束' ? ' · ' + workStatus(task) : '' }}</strong>
      <small v-if="!ownerInSidebar">负责人 · {{ task.owner === 'local' ? '我' : task.owner }}</small>
    </div>
    <p v-if="!nextShownBelow || issue || task.stage === '已结束'">{{ task.stage === '已结束' ? next : issue || next }}</p>
    <small v-if="task.stage === '已结束' && issue">{{ issue }}</small>
    <small v-if="task.unsynced">尚未同步，恢复连接后核对原请求</small>
    <slot />
  </section>
</template>

<style scoped>
.board-status { --ink: var(--yss-color-primary-control-active); background: color-mix(in srgb, var(--ink) 6%, var(--brand-color-bg-container)); border-radius: 10px; padding: 12px 14px; display: grid; gap: 6px; overflow-wrap: anywhere; }
.attention { --ink: var(--workbench-warning); }
.board-status div { display: flex; align-items: center; color: var(--ink); flex-wrap: wrap; gap: 5px; }
.board-status strong { font-size: 14px; }
.board-status small { font-size: 12px; color: var(--brand-color-text-secondary); margin-left: auto; }
.board-status p { font-size: 13px; line-height: 1.6; }
</style>
