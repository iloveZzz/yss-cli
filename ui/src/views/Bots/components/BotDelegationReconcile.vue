<script setup lang="ts">
import { shallowRef } from 'vue'
import { ShieldAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import type { DelegationTreeNodeView } from '@/services/workbench-delegation'

const props = defineProps<{ node: DelegationTreeNodeView; busy: boolean }>()
const emit = defineEmits<{ confirm: [] }>()
const attempt = shallowRef<number>()
function confirm() {
  if (props.busy || !props.node.canReconcileUnverifiable || props.node.maskedUnauthorized || attempt.value !== props.node.task.attemptCount) return
  attempt.value = undefined
  emit('confirm')
}
</script>

<template>
  <Dialog v-if="node.canReconcileUnverifiable && !node.maskedUnauthorized" :open="attempt !== undefined"
    @update:open="open => attempt = open ? node.task.attemptCount : undefined">
    <DialogTrigger as-child>
      <Button type="button" size="sm" variant="destructive" class="h-7 px-2 text-xs" :disabled="busy">
        <ShieldAlert :size="11" aria-hidden="true" />核查核销
      </Button>
    </DialogTrigger>
    <DialogContent class="max-h-[calc(100dvh-24px)] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>核销已退出的委派</DialogTitle>
        <DialogDescription>仅在已核对实际执行进程退出时，确认核销「{{ node.task.title }}」第 {{ attempt }} 次执行。已发生的改动会保留。</DialogDescription>
      </DialogHeader>
      <p v-if="attempt !== node.task.attemptCount" role="alert">执行记录已变化，请关闭后重新核对。</p>
      <DialogFooter>
        <Button type="button" variant="outline" @click="attempt = undefined">取消</Button>
        <Button type="button" variant="destructive" :disabled="busy || attempt !== node.task.attemptCount" @click="confirm">已核实退出，确认核销</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
