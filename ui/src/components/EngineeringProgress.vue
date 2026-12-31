<script setup lang="ts">
import { computed } from 'vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { terminalJob, type JobRecord } from '@/services/workbench-platform'

const props = defineProps<{ job: JobRecord }>()
const labels: Record<string, string> = {
  prepare: '准备', write: '写入', verify: '核对', cleanup: '清理', rollback: '回滚',
}
const steps = computed(() => props.job.engineeringProgress ?? [])
const active = computed(() => terminalJob(props.job.status) ? undefined : steps.value.at(-1))
const elapsed = computed(() => {
  const finish = terminalJob(props.job.status) ? Date.parse(props.job.updatedAt) : Date.now()
  return Math.max(0, finish - Date.parse(props.job.createdAt))
})
const seconds = (ms: number) => ms > 0 && ms < 100 ? '不足 0.1 秒' : (ms / 1000).toFixed(1) + ' 秒'
function counter(step: {phase: string; done: number; total: number}) {
  if (!step.total) return ''
  return step.done + ' / ' + step.total + (step.phase === 'prepare' ? ' 个对象' : ' 个路径')
}
</script>

<template>
  <div class="grid gap-1 text-xs tabular-nums">
    <div class="flex flex-wrap items-center gap-2">
      <span v-if="active">{{ labels[active.phase] }}</span>
      <progress v-if="active?.total" class="max-w-full accent-primary" :value="active.done" :max="active.total"
        :aria-label="labels[active.phase] + '进度'" />
      <span v-if="active?.total">{{ counter(active) }}</span>
      <span v-if="Number.isFinite(elapsed)">{{ terminalJob(job.status) ? '耗时' : '已用' }} {{ seconds(elapsed) }}</span>
    </div>
    <Collapsible v-if="steps.length">
      <CollapsibleTrigger class="underline underline-offset-2">查看各阶段耗时</CollapsibleTrigger>
      <CollapsibleContent>
        <p v-for="step in steps" :key="step.phase">
          {{ labels[step.phase] }} · {{ seconds(step.elapsedMs) }} {{ counter(step) }}
        </p>
        <p class="muted">计数含目录与收据。写入后仍需核对，最终状态以作业结果为准。</p>
        <p class="muted break-all">作业编号 {{ job.id }}</p>
      </CollapsibleContent>
    </Collapsible>
  </div>
</template>
