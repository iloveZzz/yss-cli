<script setup lang="ts">
import { computed } from 'vue'
import type { BotContextStatusSnapshot } from '@/services/workbench-bots'
import { lastOnly, occupancyOf } from '../schemas/bot-context'

const props = defineProps<{
  status: BotContextStatusSnapshot
  phase?: BotContextStatusSnapshot['phase']
  trace?: boolean
}>()

const stats = computed(() => props.status.stats)
const reading = computed(() => props.status.lastMeasuredUsage ?? props.status.currentUsage)
const occupancy = computed(() => occupancyOf(reading.value))
const showLast = computed(() => props.trace || !lastOnly(props.phase) &&
  (!props.status.currentUsage || props.phase === 'organizing' || props.phase === 'recovering'))
const missingCall = computed(() => lastOnly(props.phase) && stats.value.calls > (reading.value?.call ?? Infinity))
const owner = { yss: '工作台', host: '宿主', 'billion-context': 'Billion Context', unknown: '未知' }
const evidence = { unknown: '未核实', observed: '已观察', pending: '等待回读', verified: '已验证', ineffective: '未见收益' }
const pressure = computed(() => {
  const { state, before, after } = props.status.compression
  if (!['verified', 'ineffective'].includes(state) || before == null || after == null) return
  return `${before.toLocaleString('zh-CN')} → ${after.toLocaleString('zh-CN')} tokens`
})
</script>

<template>
  <div class="bot-context-details">
    <p v-if="reading" class="bot-context-sample">
      <strong>{{ reading.call != null ? `第 ${reading.call} 次调用` : '末次有效读数' }}</strong>
      <template v-if="showLast">
        · {{ occupancy?.tokens ?? reading.used.toLocaleString('zh-CN') }}
        {{ occupancy ? `（${occupancy.precise}%）` : ' tokens · 窗口未知' }}
      </template>
      <time v-if="Number.isFinite(Date.parse(reading.reportedAt))" :datetime="reading.reportedAt">
        {{ new Date(reading.reportedAt).toLocaleString('zh-CN', { hour12: false }) }}
      </time>
    </p>
    <p v-if="missingCall || status.reason" class="bot-context-cause">
      <template v-if="missingCall">第 {{ stats.calls }} 次调用未返回有效用量。</template>{{ status.reason }}
    </p>
    <p v-if="phase === 'recovering'">已记录 {{ stats.calls }} 次模型请求、{{ stats.tools }} 次工具请求。核对回执后从保留的进度继续，可随时停止任务。</p>
    <p v-if="status.policyVersion === 'legacy'" class="text-muted-foreground">历史记录未采集整理与恢复统计。</p>
    <dl v-else class="bot-context-facts">
      <div><dt>自动恢复</dt><dd>{{ status.recoveryCount }}/1</dd></div>
      <div><dt>复用</dt><dd>{{ stats.reused }} 次</dd></div>
      <div><dt>合并重复请求</dt><dd>{{ stats.deduplicated }} 次</dd></div>
      <div><dt>取回片段</dt><dd>{{ stats.restored }} 次</dd></div>
      <div><dt>有效整理</dt><dd>{{ stats.compactions }} 次</dd></div>
      <div><dt>收起内容</dt><dd>{{ stats.projections }} 项</dd></div>
      <div class="wide"><dt>压缩处理方</dt><dd>{{ owner[status.compression.owner] }} · {{ evidence[status.compression.state] }}</dd></div>
      <div v-if="status.capabilities.engine" class="wide">
        <dt>Billion Context</dt>
        <dd>{{ status.capabilities.compressionTools ? '压缩工具可见' : '压缩工具未核实' }} ·
          {{ status.capabilities.retrievalTool ? '取回工具可见' : '取回工具未核实' }}</dd>
      </div>
      <div v-if="pressure" class="wide"><dt>整理前后</dt><dd>{{ pressure }}</dd></div>
    </dl>
  </div>
</template>

<style scoped>
.bot-context-details {
  display: grid;
  gap: 8px;
  min-inline-size: 0;
  font-size: 12px;
  line-height: 1.55;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.bot-context-sample, .bot-context-facts dt { color: var(--brand-color-text-secondary); }
.bot-context-sample time { display: inline-block; margin-inline-start: 6px; }
.bot-context-cause { font-weight: 550; }
.bot-context-facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px 16px; }
.bot-context-facts > div { display: flex; justify-content: space-between; gap: 4px; }
.bot-context-facts dd { font-weight: 550; text-align: end; }
.bot-context-facts .wide { grid-column: 1 / -1; }
</style>
