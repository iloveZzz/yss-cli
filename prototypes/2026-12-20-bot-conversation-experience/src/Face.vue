<script setup lang="ts">
import BotAvatar from '@/views/Bots/components/BotAvatar.vue'
import { avatars } from './data'
defineProps<{ id: number; size?: number }>()
</script>
<template>
  <BotAvatar :identity="'person' + id" :avatar="avatars[id]" :size="size || 24" />
</template>
