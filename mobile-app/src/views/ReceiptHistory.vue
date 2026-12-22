<script setup lang="ts">
import { computed, watch, ref } from 'vue'
import { row, str, stateText, receiptTime } from '@/stores/mobile-data'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { enter } from '@/ui/motion'
import Control from '@/ui/Control.vue'
const props = defineProps<{ host?: string; conv?: string }>()
const hub = useMobileHubStore()
const labels: Record<string, string> = {
  pending: '已提交，待核实',
  rejected: '未受理，保留原稿',
  accepted: '已受理',
  unknown: '结果未知，仅可核对',
  changed: '原对象已变化',
  answered: '已答复',
  approved: '已批准，待核对执行',
  denied: '已拒绝',
  submitting: '已受理，待执行',
  deliveryFailed: '答复未送达',
  stopped: '已停止',
  ended: '已自然结束',
  requested: '已请求',
  stopping: '正在停止',
  failed: '失败',
}
const entries = computed(() => {
  const show = (host: string, conv: string) =>
    props.host
      ? host === props.host && conv === props.conv
      : hub.filteredHosts.some((h) => h.profile.hostId === host)
  const items = Object.values(hub.operations.entries)
    .filter((op) => show(op.host, op.conv))
    .map((op) => {
      const title = op.path.endsWith('/cancel')
        ? '原轮急停'
        : op.path.endsWith('/stop')
          ? op.body.kind === 'branch'
            ? '分支停止'
            : '整会话中止'
          : op.path.endsWith('/resolve')
            ? '挂起恢复'
            : ['allow', 'deny'].includes(str(op.body.value))
              ? '审批'
              : '答复'
      const state = op.outcome || op.state
      const text = op.items.length
        ? op.items.map((i) => str(i.name) + ' ' + (labels[str(i.state)] || '待核对')).join('、')
        : labels[state] || stateText(state)
      return {
        title,
        text,
        host: op.host,
        id: op.id,
        by: [title === '答复' && op.outcome && op.body.value
          ? '本机提交稿（以原卡实际答复为准） · ' + (typeof op.body.value === 'string' ? op.body.value : JSON.stringify(row(op.body.value).answers || op.body.value)) : '', op.by, receiptTime(op.at), op.missing && '暂查不到记录，不能重发'].filter(Boolean).join(' · '),
      }
    })
  for (const [key, v] of Object.entries(hub.outbox.records)) {
    const [host, conv] = key.split(':')
    if (show(host, conv))
      items.push({
        title: v.body.mode ? '运行引导' : '发送',
        text: v.state==='uploading' ? '上传 '+(v.upload?.received || 0)+' 段，未发单' : v.state === 'retry' ? '未受理，保留原稿' : '等待核实',
        host,
        id: v.id,
        by: '',
      })
  }
  for (const [host, trace] of Object.entries(hub.delivery.traces)) {
    if (show(host, trace.id))
      items.push({ title: '待核对请求', text: '工程任务已停止派发', host, id: trace.request || trace.id, by: '' })
  }
  return items.reverse().slice(0, 20)
})
const line = ref<HTMLElement>()
watch(
  () => entries.value[0]?.id + '/' + entries.value[0]?.text,
  () => {
    if (line.value) enter(line.value, 0, 4, 180)
  },
  { flush: 'post' },
)
</script>
<template>
  <details v-if="entries.length" class="box">
    <summary ref="line" aria-live="polite">
      操作回执 ·
      {{
        entries[0].text === '已答复' && entries[0].title === '答复'
          ? '已答复'
          : entries[0].title + ' ' + entries[0].text
      }}
    </summary>
    <div v-for="e in entries" :key="e.id" class="stack receipt-entry">
      <small>{{ hub.hostDisplayLabel(e.host) }} · {{ e.title }} · {{ e.id.slice(-8) }}</small>
      <p>{{ e.text }} {{ e.by }}</p>
      <template v-if="e.title === '待核对请求' && hub.delivery.traces[e.host]">
        <Control variant="outline" :disabled="!!hub.delivery.state.busy" @click="hub.delivery.checkTrace(e.host)">核对原请求</Control>
        <small v-if="hub.delivery.state.host === e.host">{{ hub.delivery.state.error || hub.delivery.state.progress }}</small>
      </template>
    </div>
    <Control
      variant="ghost"
      @click="host ? hub.reload() : hub.filteredHosts.forEach((h) => hub.refreshHostData(h.profile.hostId))"
      >刷新主机结果</Control
    >
  </details>
</template>
<style scoped>
.receipt-entry {
  gap: 4px;
}
.receipt-entry + .receipt-entry {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--hair);
}
</style>
