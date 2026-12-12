<script setup lang="ts">
import { computed } from 'vue'
import { ScanSearch, Fingerprint, ReceiptText, CircleHelp, CircleCheck } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { Task } from './model'

const props = defineProps<{ task: Task; detail?: boolean }>()
defineEmits<{ help: [] }>()

const steps = [
  { icon: ScanSearch, title: '核对' },
  { icon: Fingerprint, title: '决定' },
  { icon: ReceiptText, title: '回执' },
]
const current = computed(() => (props.task.decision ? 2 : props.task.read ? 1 : 0))
function completed(step: number) {
  if (step === 0 && props.task.decision) return props.task.reviewedAtDecision
  return current.value > step
}
const tips = computed(() => {
  const gui = props.task.id === 'print'
  return [
    gui ? '查看哪个窗口会切到前台。' : '打开文件差异，逐一核对。',
    gui ? '只授权这一次，或拒绝并中止。' : '批准本轮写入，或拒绝写入并继续只读。',
    '查看实际结果，再决定是否继续。',
  ]
})
</script>
<template>
  <ol v-if="detail" class="step-tips">
    <li v-for="(step, i) in steps" :key="step.title" :aria-current="current === i ? 'step' : undefined">
      <span><component :is="step.icon" /></span>
      <div>
        <strong>{{ step.title }}</strong>
        <p>{{ tips[i] }}</p>
      </div>
    </li>
  </ol>
  <Button
    v-else
    variant="ghost"
    class="step-rail"
    :aria-label="'审批指引，当前步骤：' + steps[current].title"
    aria-haspopup="dialog"
    title="查看审批指引"
    @click="$emit('help')"
  >
    <template v-for="(step, i) in steps" :key="step.title">
      <i v-if="i" :class="{ passed: completed(i - 1) }" />
      <span :class="{ passed: completed(i), here: current === i }">
        <component :is="completed(i) ? CircleCheck : step.icon" />{{ step.title }}
      </span>
    </template>
    <CircleHelp aria-hidden="true" />
  </Button>
</template>
