<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useElementVisibility } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import type { DelegationTreeNodeView } from '@/services/workbench-delegation'
import { useTurnEvidence } from '../hooks/useTurnEvidence'
import { changesFor } from '../schemas/turnChanges'
import BotTurnChanges from './BotTurnChanges.vue'

const props = defineProps<{ task: DelegationTreeNodeView['task'] }>()
const nearby = useElementVisibility(useTemplateRef<HTMLElement>('source'), { rootMargin: '240px' })
const { evidence, evidenceError, reviewVisible, pause, refresh } = useTurnEvidence(() => ({
  conversation: props.task.calleeConversationId!, job: props.task.lastCalleeJobId!,
  details: true, active: nearby.value, running: false,
}))
const changes = computed(() => {
  const task = props.task
  const version = task.worktreeReviewVersion === undefined ? '' : ' v' + task.worktreeReviewVersion
  const origin = task.worktreeResult === 'written' ? '已写回工程' : task.worktreeResult === 'candidate'
    ? '隔离候选 · 未写回' : task.worktreeId ? '隔离工作区' : '成员原轮'
  return changesFor(evidence.value, origin + version)
})
const time = computed(() => new Date(evidence.value?.sourceTime || props.task.createdAt)
  .toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }))
</script>

<template>
  <div ref="source" data-row-control :data-preserve="reviewVisible || undefined" class="min-w-0 w-full" @click.stop>
    <BotTurnChanges v-if="changes.length || evidence?.visibleOnly || reviewVisible" member :latest="false"
      :files="changes" :time="time" :prompt="evidence?.sourcePrompt || '成员原轮'" :pause="pause"
      :visible-only="evidence?.visibleOnly" :refresh="refresh" @review="reviewVisible = $event" />
    <p v-if="evidenceError" class="text-xs text-muted-foreground" role="status">
      成员原轮不可读 <Button variant="ghost" size="sm" @click="refresh">重新读取</Button>
    </p>
  </div>
</template>
