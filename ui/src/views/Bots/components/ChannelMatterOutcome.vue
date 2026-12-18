<script setup lang="ts">
import { computed } from 'vue'
import { currentTask, stepState } from '@yss/protocol/contracts/bot-channel-plan.js'
import { Button } from '@/components/ui/button'
import type { ChannelMatter } from '@/services/workbench-matters'
import { matterStatusLabel } from '../schemas/channel-matter'

const props = defineProps<{ item: ChannelMatter; name: (id: string) => string }>()
defineEmits<{ open: [id: string] }>()

// The host's last reply is historical. Derive the current result from the same
// receipts and proof as the matter view, including withdrawals and stale checks.
const rows = computed(() => {
  const { item } = props
  return item.plan?.steps.map(step => {
    const task = currentTask(item, step)
    const files = task?.candidate === 'written' ? task.changedFiles : []
    return { key: step.key, member: props.name(step.assistantId), state: stepState(item, step),
      file: files.length > 1 ? files[0] + ' 等 ' + files.length + ' 个文件' : files[0] }
  })
})
const passed = computed(() => props.item.checks.filter(check => check.status === 'passed').length)
</script>

<template>
  <section aria-label="协作事项最新进度" class="my-2 space-y-1 rounded-md bg-muted/50 px-3 py-2 text-sm">
    <div class="flex flex-wrap items-center gap-x-3">
      <strong class="font-medium">{{ matterStatusLabel(item) }}</strong>
      <span v-if="item.checks.length" class="text-xs text-muted-foreground">验收通过 {{ passed }}/{{ item.checks.length }}</span>
      <Button size="sm" variant="link" class="ml-auto h-6 px-0" @click="$emit('open', item.id)">查看事项</Button>
    </div>
    <div v-for="row in rows" :key="row.key" class="flex flex-wrap items-baseline gap-x-3 text-xs">
      <span class="max-w-full truncate" :title="row.member">{{ row.member }}</span>
      <span class="text-muted-foreground">{{ row.state }}</span>
      <span v-if="row.file" :title="row.file" class="truncate font-mono text-muted-foreground">{{ row.file }}</span>
    </div>
  </section>
</template>
