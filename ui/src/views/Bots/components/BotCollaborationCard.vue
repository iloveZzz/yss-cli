<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, GitBranch } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import CollaborationPair from '@/components/workflow/CollaborationPair.vue'
import { DELEGATION_STATUS_LABELS, plainSummaryExcerpt } from '@/services/workbench-delegation'
import type { Assistant } from '@/services/workbench-bots'
import type { CollaborationRow } from '../schemas/overview-filter'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{
  row: CollaborationRow
  assistants: ReadonlyMap<string, Assistant>
  timestamp: string
  restricted?: boolean
}>()
const emit = defineEmits<{ trace: [id: string, focus: string]; conversation: [id: string]; history: [id: string] }>()
const card = computed(() => props.row.collaboration)
const tone = computed(() => card.value.section === 'recent'
  ? card.value.status === 'completed' ? 'success' : 'neutral' : card.value.section)
const badgeTone = computed(() => {
  if (tone.value !== 'attention') return tone.value
  return card.value.status === 'waiting_human' ? 'waiting' : 'failure'
})
const status = computed(() => card.value.paused ? '已暂停' : DELEGATION_STATUS_LABELS[card.value.status])
const trace = computed(() => !props.restricted && card.value.canViewTrace)
const action = computed(() => trace.value ? '协作详情' : '查看协作记录')
function open() {
  if (trace.value) emit('trace', card.value.traceId, card.value.id)
  else emit('history', card.value.id)
}
</script>

<template>
  <li class="bot-overview-row" :data-tone="tone" :data-flow-id="row.id" :data-flow-stage="row.section">
    <button :id="'bot-overview-row-' + row.id" class="bot-overview-row-content w-full text-start" type="button"
      :aria-label="[action, card.title, card.caller + ' 发起，' + card.callee + ' 接手', status].join(' · ')"
      aria-haspopup="dialog" @click="open">
      <span class="bot-overview-card-header">
        <CollaborationPair :caller="card.caller" :callee="card.callee" :moving="card.status === 'running' && !card.paused">
          <template #caller><BotAvatar :identity="card.callerId" :avatar="assistants.get(card.callerId)?.settings.avatar" :size="23" /></template>
          <template #callee><BotAvatar :identity="card.calleeId" :avatar="assistants.get(card.calleeId)?.settings.avatar" :size="23" /></template>
        </CollaborationPair>
        <span class="bot-overview-status" :data-tone="badgeTone">{{ status }}</span>
      </span>
      <strong class="text-[13px] font-semibold leading-relaxed">{{ card.title }}</strong>
      <span v-if="card.note" class="line-clamp-2 text-xs leading-relaxed" :class="tone === 'attention' && card.status !== 'waiting_human' ? 'text-destructive' : 'text-muted-foreground'">{{ plainSummaryExcerpt(card.note) }}</span>
      <span class="bot-overview-row-meta">
        <span>{{ card.projectName || '未关联工程' }}</span>
        <time :datetime="card.updatedAt">{{ timestamp }}</time>
      </span>
      <span class="bot-overview-row-action min-h-6"><GitBranch :size="13" />{{ action }}<ArrowUpRight :size="13" /></span>
    </button>
    <div v-if="!restricted && card.status === 'waiting_human' && card.conversationId" class="bot-overview-card-footer">
      <Button size="sm" class="h-7 text-xs" @click="emit('conversation', card.conversationId)">前往处理</Button>
    </div>
  </li>
</template>

<style scoped>
.bot-overview-status[data-tone="failure"] {
  color: var(--workbench-danger, #a12830);
  background: var(--workbench-danger-bg, #fff0f1);
}
.bot-overview-status[data-tone="waiting"] {
  color: var(--workbench-warning);
  background: var(--workbench-warning-bg);
}
</style>
