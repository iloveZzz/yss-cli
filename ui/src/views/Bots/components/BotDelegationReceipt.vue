<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { RotateCcw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { ApiError, dateLabel, dshReadOnlyView, errorMessage, expired } from '@/services/workbench'
import { delegationReceiptLabels, recoverDelegationSummary, type DelegationTreeNodeView } from '@/services/workbench-delegation'

const props = defineProps<{ node: DelegationTreeNodeView; readOnly?: boolean; stalled?: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const busy = shallowRef(false)
const error = shallowRef('')
const notice = shallowRef('')
const confirmBatch = shallowRef('')
const receipt = computed(() => props.node.receipt)
const receiver = computed(() => props.node.task.callerAssistantId === receipt.value?.recipientId
  ? props.node.task.callerAssistantNameSnapshot : receipt.value?.recipientId)
const allowed = computed(() => !props.readOnly && !props.stalled && !expired.value && !dshReadOnlyView.value
  && !props.node.task.matterId && !props.node.maskedUnauthorized && receipt.value?.canRecover)

async function recover() {
  const batchId = confirmBatch.value
  if (!batchId || !allowed.value || busy.value || batchId !== receipt.value?.batchId) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const { task } = props.node
    const result = await recoverDelegationSummary(task.rootConversationId, null, batchId)
    notice.value = [result.resumedIds.length ? '已接续汇总，请核对处理进度。' : '未启动新的汇总。',
      ...result.skipped.map(item => item.id + ' · ' + item.reason)].join(' ')
  } catch (cause) {
    error.value = cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408
      ? errorMessage(cause) : '恢复结果待核对，请刷新回执后再办理。'
  } finally {
    confirmBatch.value = ''
    busy.value = false
    emit('changed')
  }
}
</script>

<template>
  <div v-if="receipt && !node.maskedUnauthorized" class="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" @click.stop>
    <span :class="receipt.canRecover && 'font-medium text-primary'">{{ delegationReceiptLabels[receipt.status] }} · {{ receiver }}</span>
    <span v-if="receipt.coldRecoveryAt">重启后保留 · {{ dateLabel(receipt.coldRecoveryAt) }}</span>
    <span v-if="receipt.reason" class="break-words">{{ receipt.reason }}</span>
    <Dialog v-if="allowed" :open="!!confirmBatch" @update:open="open => { if (!busy) confirmBatch = open ? receipt?.batchId ?? '' : '' }">
      <DialogTrigger as-child>
        <Button type="button" variant="outline" size="sm" class="h-7 px-2 text-xs" :disabled="busy">
          <RotateCcw :size="12" aria-hidden="true" />只恢复汇总
        </Button>
      </DialogTrigger>
      <DialogContent class="max-h-[calc(100dvh-24px)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>只恢复汇总</DialogTitle>
          <DialogDescription>核对 {{ receiver }} 在「{{ node.task.title }}」所在批次的处理进度。保留成员结果，仅重新汇总已有回执。</DialogDescription>
        </DialogHeader>
        <p v-if="confirmBatch !== receipt.batchId" role="alert">回执已变更，请关闭后重新核对。</p>
        <DialogFooter>
          <Button type="button" variant="outline" :disabled="busy" @click="confirmBatch = ''">取消</Button>
          <Button type="button" :disabled="busy || confirmBatch !== receipt.batchId" @click="recover">{{ busy ? '正在核对…' : '确认恢复' }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <span v-if="notice" role="status">{{ notice }}</span>
    <span v-if="error" role="alert" class="text-destructive">{{ error }}</span>
  </div>
</template>
