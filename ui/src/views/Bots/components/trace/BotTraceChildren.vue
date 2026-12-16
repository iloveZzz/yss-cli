<script setup lang="ts">
import { computed } from 'vue'
import type { BotTrace } from '@/services/workbench-bots'
import { formatTraceTime } from './trace-model'

const props = defineProps<{ trace: BotTrace; cursor: number; full?: boolean }>()
const status = {
  running: '探索中', usage: '探索中', completed: '已完成并退出', stopped: '已确认停止',
  denied: '未启动', unverified: '退出待核对', extension: '仅有扩展调用记录，无法证实子进程状态',
}
const reason = { timeout: '超时', revoked: '权限撤回', canceled: '已请求取消', parent_closed: '父轮次结束', unauthorized: '未授权，已请求停止' }
const delegated = computed(() => props.trace.job.bot?.delegation?.delegationId)
const rows = computed(() => {
  const events = props.trace.nativeExplorations ?? []
  const children = new Map<string, { start: number; latest: (typeof events)[number] }>()
  for (const event of events) {
    if (!props.full && event.at > props.cursor) continue
    children.set(event.id, { start: children.get(event.id)?.start ?? event.at, latest: event })
  }
  return [...children.values()]
})
</script>
<template>
  <section v-if="!trace.viewerAccess?.restricted && (rows.length || delegated)" class="bt-card">
    <h4 class="bt-card-title">分工与执行关系</h4>
    <p v-if="delegated" class="text-xs">Bot 委派 · {{ String(delegated).slice(0, 8) }}</p>
    <p class="text-xs">当前轮次 · {{ trace.job.id.slice(0, 8) }}</p>
    <div v-if="rows.length" class="mt-2 grid gap-2 border-s ps-3 text-xs">
      <strong>原生子代理</strong>
      <div v-for="{ start, latest } in rows" :key="latest.id" class="grid gap-1 break-all">
        <p>{{ latest.id.slice(0, 8) }} · {{ formatTraceTime(start) }} ·
          {{ full && trace.terminal && ['running', 'usage'].includes(latest.state) ? status.unverified : status[latest.state] }}
          <span v-if="latest.reason">（{{ reason[latest.reason] }}）</span>
        </p>
        <p v-if="latest.parentChildId" class="text-muted-foreground">上级 {{ latest.parentChildId.slice(0, 8) }} · 第 {{ latest.depth }} 层</p>
        <p class="text-muted-foreground">{{ latest.model || '模型未报告' }} · {{ latest.tokens === null ? '用量未报告' : latest.tokens.toLocaleString() + ' tokens' }}</p>
      </div>
    </div>
    <p v-else class="text-xs text-muted-foreground">当前轮次未记录原生子代理。</p>
  </section>
</template>
