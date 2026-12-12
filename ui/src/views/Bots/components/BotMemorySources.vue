<script setup lang="ts">
import type { BotMemorySource } from '@/services/workbench-bots'
defineProps<{ sources?: BotMemorySource[]; linkSources?: boolean }>()
const emit = defineEmits<{ source: [conversationId: string, roundId?: string] }>()
const kinds: Record<string, string> = {
  manual: '人工确认', round: '对话轮次', conversation: '话题', delivery: '交付', mandate: 'Mandate', cognitive_review: '协同复核',
}
</script>

<template>
  <details v-if="sources?.length" class="text-xs text-muted-foreground">
    <summary class="cursor-pointer">来源 · {{ sources.length }} 条</summary>
    <ol class="mt-1 space-y-1">
      <li v-for="(source, i) in sources" :key="source.kind + source.id + i" class="break-all">
        <button v-if="linkSources && source.conversationId" type="button" class="text-primary hover:underline"
          @click="emit('source', source.conversationId, source.roundId)">查看来源 {{ i + 1 }}</button>
        <span v-else>{{ kinds[source.kind] ?? source.kind }} · {{ source.id }}</span>
        <p v-if="source.excerpt" class="whitespace-pre-wrap">{{ source.excerpt }}</p>
      </li>
    </ol>
  </details>
</template>
