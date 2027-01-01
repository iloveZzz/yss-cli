<script setup lang="ts">
import { computed } from 'vue'
import type { Assistant } from '@/services/workbench-bots'
import type { overviewRoster } from '../schemas/overview-filter'
import RunSummary from '@/components/workflow/RunSummary.vue'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{
  bots: ReturnType<typeof overviewRoster>
  assistants: ReadonlyMap<string, Assistant>
  selected: string
  stale: boolean
}>()
defineEmits<{ select: [bot: string] }>()
const eligible = computed(() => props.bots.filter(b =>
  b.attention || b.running || b.recent || b.id === props.selected ||
  (!props.stale && props.assistants.get(b.id)?.archived === false)))
</script>

<template>
  <RunSummary :bots="eligible" :stale="stale" :selected="selected" @select="$emit('select',$event)">
    <template #avatar="{ bot }">
      <BotAvatar :identity="bot.id" :avatar="assistants.get(bot.id)?.settings.avatar ?? bot.avatar" :size="30" />
    </template>
  </RunSummary>
</template>
