<script setup lang="ts">
import BotAvatar from '@/views/Bots/components/BotAvatar.vue'
import BotChannelAvatar from '@/views/Bots/components/BotChannelAvatar.vue'
import { members, faces } from './shell'
defineProps<{ person?: number; group?: number[]; size?: number }>()
</script>
<template>
  <BotChannelAvatar v-if="group" :members="group.map((i) => members[i])" :size="size || 32" />
  <BotAvatar v-else :avatar="faces[person ?? 0]" :size="size || 28" />
</template>
