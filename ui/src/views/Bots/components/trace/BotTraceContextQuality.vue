<script setup lang="ts">
import { computed } from 'vue'
import type { BotContextStatusSnapshot, BotTrace } from '@/services/workbench-bots'
import { contextPhase } from '../../schemas/bot-context'
import BotContextDetails from '../BotContextDetails.vue'
import { formatCount, formatTraceTime, formatUsd, type TraceRenderRow } from './trace-model'

const props = defineProps<{
  status: BotContextStatusSnapshot
  trace: BotTrace
  rows: readonly TraceRenderRow[]
  duration: number
}>()

const stats = computed(() => props.status.stats)
const legacy = computed(() => props.status.policyVersion === 'legacy')
const modelCalls = computed(() => props.status.capabilities.batch === 'model' && (!legacy.value || stats.value.calls > 0)
  ? formatCount(stats.value.calls) : '未上报')
const repeatRate = computed(() => {
  const { readChars, repeatChars } = stats.value
  if (legacy.value || !readChars || repeatChars > readChars) return '无可比读数'
  return `${(repeatChars / readChars * 100).toFixed(2)}%（${formatCount(repeatChars)} / ${formatCount(readChars)} 字符）`
})

// Model and tool intervals may overlap. The stacked bar assigns overlaps to one category;
// here each category retains its own union, so parallel tools count only once.
function interval(kind: 'model' | 'tool') {
  const rows = props.rows.filter(row => row.step.kind === kind).sort((a, b) => a.step.start - b.step.start)
  if (!rows.length || props.trace.terminal && rows.some(row => row.step.end == null)) return '未上报'
  let total = 0
  let through = 0
  for (const { step, end } of rows) {
    total += Math.max(0, end - Math.max(through, step.start))
    through = Math.max(through, end)
  }
  return formatTraceTime(total)
}

const time = (ms?: number | null) => ms == null ? '未上报' : formatTraceTime(ms)
const count = (value?: number) => value == null ? '未上报' : formatCount(value)
const metrics = computed(() => [
  ['模型请求', modelCalls.value],
  ['宿主重试', count(stats.value.retries)],
  ['工作台额外摘要请求', count(stats.value.summaryCalls)],
  ['发送前至生成开始', time(stats.value.requestWaitMs)],
  ['工作台投影耗时', time(stats.value.projectionMs)],
  ['工具请求', legacy.value ? '未上报' : count(stats.value.tools)],
  ['实际执行', count(stats.value.executed)],
  ['工具失败', count(stats.value.failed)],
  ['墙钟耗时', time(props.duration)],
  ['工作时长', time(props.trace.timing?.activeMs)],
  ['模型区间', interval('model')],
  ['工具并集', interval('tool')],
  ['人工等待', time(props.trace.timing?.waitedMs)],
  ['非缓存输入', count(props.trace.usage?.input)],
  ['缓存读取', count(props.trace.usage?.cacheRead)],
  ['模型输出', count(props.trace.usage?.output)],
  ['累计费用', props.trace.usage?.costUsd == null ? '未上报' : formatUsd(props.trace.usage.costUsd)],
  ['重复读取', repeatRate.value],
])
</script>

<template>
  <section class="bt-card bt-context-card">
    <h4 class="bt-card-title">上下文与请求统计</h4>
    <p class="bt-muted-note wrap-anywhere">
      {{ trace.runtime?.hostLabel || status.host }} · {{ status.model ? status.model.provider + ' / ' + status.model.id : '模型未知' }} ·
      {{ status.lastMeasuredUsage?.size ? formatCount(status.lastMeasuredUsage.size) + ' 窗口' : '窗口未知' }} ·
      {{ legacy ? '历史策略' : status.policyVersion ? '策略 ' + status.policyVersion : '策略未知' }}
    </p>
    <BotContextDetails :status="status" :phase="contextPhase(trace.job, status)" trace />
    <dl class="bt-context-quality">
      <div v-for="[label, value] of metrics" :key="label">
        <dt>{{ label }}</dt><dd>{{ value }}</dd>
      </div>
    </dl>
    <p class="bt-muted-note">
      {{ trace.partial ? '记录不完整。' : '' }}模型与工具区间可重叠，工作时长已扣除人工等待。
      只统计宿主上报的重试。发送前至生成开始按可观察的请求计算，插件内部耗时未知。
    </p>
  </section>
</template>

<style scoped>
.bt-context-card { display: grid; gap: 8px; }
.bt-context-card .bt-card-title { margin: 0; }
.bt-context-quality {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 165px), 1fr));
  gap: 5px 16px;
  padding-block-start: 8px;
  border-block-start: 1px solid var(--yss-colors-border);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.bt-context-quality > div { display: flex; justify-content: space-between; gap: 6px; }
.bt-context-quality > div:last-child { grid-column: 1 / -1; }
.bt-context-quality dt { color: var(--brand-color-text-secondary); flex-shrink: 0; }
.bt-context-quality dd { overflow-wrap: anywhere; text-align: end; }
</style>
