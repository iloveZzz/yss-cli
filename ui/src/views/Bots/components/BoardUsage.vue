<script setup lang="ts">
import { ChartNoAxesColumn, ChevronDown } from '@lucide/vue'
import { shallowRef, ref, watch } from 'vue'
import { readUsage } from '@/features/acceptance-board'
import type { Work } from '@/services/acceptance-board'
const props = defineProps<{ task: Work }>()
const opened = ref(false)
const value = shallowRef<Awaited<ReturnType<typeof readUsage>>>()
const failed = ref(false)
watch(
  [
    opened,
    () =>
      JSON.stringify([
        props.task.id,
        props.task.revision,
        props.task.remoteOrigin,
        props.task.attempts.map((a) => [a.job, a.conversation, a.status, a.cleared]),
      ]),
  ],
  async ([open], _, cleanup) => {
    value.value = undefined
    failed.value = false
    if (!open || props.task.remoteOrigin) return
    const c = new AbortController()
    cleanup(() => c.abort())
    try {
      const result = await readUsage(props.task.attempts, c.signal)
      if (!c.signal.aborted) value.value = result
    } catch {
      if (!c.signal.aborted) failed.value = true
    }
  },
)
</script>
<template>
  <details @toggle="opened = ($event.target as HTMLDetailsElement).open">
    <summary><ChartNoAxesColumn :size="16" />任务用量<small>已上报小计</small><ChevronDown :size="15" /></summary>
    <template v-if="value">
      <p>可查执行 {{ value.jobs }} 次 · 可查委派 {{ value.delegations }} 项</p>
      <p>Token　{{ value.tokens.total?.toLocaleString() ?? '未上报' }} · {{ value.tokens.count }}/{{ value.jobs }} 轮上报</p>
      <p>
        费用　{{ value.cost.total === null ? '未上报' : '$' + value.cost.total.toFixed(6) }} · {{ value.cost.count }}/{{
          value.jobs
        }}
        轮上报
      </p>
      <small>仅汇总可查轮次的运行记录，费用可能为估算。{{ value.incomplete ? '部分数据不完整。' : '' }}</small>
    </template>
    <p v-else>{{ failed ? '暂时无法读取' : '正在核对用量…' }}</p>
  </details>
</template>

<style scoped>
details { border-top: 1px solid var(--line); }
details[open] { padding-bottom: 10px; }
summary { display: flex; align-items: center; gap: 8px; min-height: 42px; font-weight: 550; cursor: pointer; }
summary::-webkit-details-marker { display: none; }
small, svg { color: var(--secondary); font-size: 12px; font-weight: 400; }
summary svg:last-child { margin-left: auto; }
details[open] summary svg:last-child { transform: rotate(180deg); }
@media (width < 720px), (pointer: coarse) { summary { min-height: 44px; } }
</style>
