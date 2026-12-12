<script setup lang="ts">
import BotMemorySources from './BotMemorySources.vue'
import type { BotMemory } from '@/services/workbench-bots'
import { categories, scopeLabel, type MemoryProject } from '../schemas/memory'

defineProps<{ row: BotMemory; projects: MemoryProject[]; linkSources?: boolean }>()
const emit = defineEmits<{ source: [conversationId: string, roundId?: string] }>()
</script>

<template>
  <div class="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
    <span class="bot-ui-pill" data-tone="neutral">{{ scopeLabel(row, projects) }}</span>
    <span v-if="row.category">{{ categories[row.category] }}</span>
    <span v-if="row.revision">v{{ row.revision }}</span>
    <span v-if="row.reviewStatus === 'recheck'" class="bot-ui-pill" data-tone="warn">冲突待核对</span>
    <span v-if="row.legacy && row.state === 'candidate'">旧记忆待确认</span>
    <span v-if="row.intent === 'forget' && row.state === 'candidate'" class="bot-ui-pill" data-tone="danger">建议遗忘</span>
    <span v-else-if="row.intent === 'replace' && row.state === 'candidate'">建议替代</span>
    <span v-if="row.lifecycleStatus === 'superseded'">已被替代</span>
    <span v-else-if="row.lifecycleStatus === 'forgotten'">已遗忘</span>
    <span v-if="row.supersedes && row.state === 'saved'" :title="row.supersedes">替代了 #{{ row.supersedes.slice(0, 8) }}</span>
  </div>
  <BotMemorySources :sources="row.sourceRefs" :link-sources="linkSources" @source="(conversation, round) => emit('source', conversation, round)" />
</template>
