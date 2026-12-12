<script setup lang="ts">
import { computed } from 'vue'
import { CircleCheck, CircleOff, CircleX, Clock3, TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { BotGuiApproval, BotWriteApproval } from '@/services/workbench-bots'
import type { useBotDecision } from '../hooks/useBotDecision'

const props = defineProps<{
  approval: BotWriteApproval | BotGuiApproval
  decision: ReturnType<typeof useBotDecision>
  terminal: boolean
  label: string
}>()
const { failure, conflict, uncertain, busy, verifying, check } = props.decision
const checking = computed(() => !props.terminal && (props.approval.status === 'checking' ||
  (props.approval.status === 'pending' && busy.value)))
const tone = computed(() => {
  if (conflict.value) return 'conflict'
  if (checking.value) return 'checking'
  if (props.approval.status === 'approved') return 'success'
  return failure.value && props.approval.status === 'pending' && !props.terminal ? 'failed' : 'neutral'
})
const icon = { success: CircleCheck, conflict: TriangleAlert, failed: CircleX, neutral: CircleOff, checking: Clock3 }
// A recorded answer alone is not proof that the action ran.
const recordedAnswer = computed(() => {
  const { answer, status } = props.approval
  if (!answer || (status !== 'checking' && status !== 'invalidated' && status !== 'timed_out')) return ''
  return answer === 'allow' ? '已记录批准决定' : '已记录拒绝决定'
})
const attribution = computed(() => {
  const { resolvedBy, resolvedAt } = props.approval
  return [resolvedBy, resolvedAt && Number.isFinite(Date.parse(resolvedAt))
    ? new Date(resolvedAt).toLocaleTimeString('zh-CN', { hour12: false }) : ''].filter(Boolean).join(' · ')
})
</script>

<template>
  <div v-if="approval.status !== 'pending' || terminal || busy || failure" class="decision-receipt"
    tabindex="-1" :data-tone="tone" :role="tone === 'conflict' || tone === 'failed' ? 'alert' : 'status'" aria-atomic="true">
    <component :is="icon[tone]" :size="17" aria-hidden="true" />
    <div>
      <strong>{{ tone === 'failed' ? '提交未生效' : checking && approval.status === 'pending' ? '正在核对原请求' : label }}</strong>
      <p v-if="recordedAnswer">{{ recordedAnswer }}</p>
      <p v-if="conflict">{{ conflict }}</p>
      <p v-if="uncertain">送达结果未知，请核对本次决定。</p>
      <p v-else-if="tone === 'failed'">{{ failure }}</p>
      <p v-if="approval.message">{{ approval.message }}</p>
      <Button v-if="uncertain || checking" type="button" size="sm" variant="ghost"
        :disabled="verifying" @click="check">重新核对</Button>
    </div>
    <small v-if="attribution">{{ attribution }}</small>
  </div>
  <p v-else-if="approval.message" class="bot-notice" role="status">{{ approval.message }}</p>
</template>
