<script setup lang="ts">
import { computed } from 'vue'
import { resolveBotPortrait } from '@/components/bot-portrait/portrait'
import type { Assistant } from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'

const props = withDefaults(defineProps<{ members: Assistant[]; size?: number }>(), { size: 32 })
const extra = computed(() => props.members.length > 4 ? props.members.length - 3 : 0)
const icons = computed(() => props.members.slice(0, extra.value ? 3 : 4).map(member => ({
  id: member.id,
  avatar: resolveBotPortrait(member.settings.avatar, member.id),
})))
</script>

<template>
  <BotAvatar v-if="members.length < 2" :avatar="icons[0]?.avatar" :size="size" />
  <span v-else class="bot-stacked-avatars" :style="{ '--avatar-size': size + 'px' }" aria-hidden="true">
    <BotAvatar v-for="member in icons" :key="member.id" :avatar="member.avatar" :size="Math.round(size / 2)" />
    <small v-if="extra">+{{ extra }}</small>
  </span>
</template>
