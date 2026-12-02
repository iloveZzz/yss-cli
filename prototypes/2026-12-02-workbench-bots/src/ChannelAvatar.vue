<script setup lang="ts">
import { Hash } from '@lucide/vue'
import BotFeltAvatar from './BotFeltAvatar.vue'
import type { Bot } from './model'

withDefaults(defineProps<{ members: Bot[]; size?: number }>(), { size: 34 })
</script>

<template>
  <span class="channel-avatar" :style="{ '--avatar-size': size + 'px' }" :data-member-total="members.length" aria-hidden="true">
    <BotFeltAvatar v-for="member in members.slice(0, members.length > 4 ? 3 : 4)" :key="member.id"
      :profile="member.profile" :size="members.length === 1 ? size : Math.ceil(size / 2)" />
    <span v-if="members.length > 4" class="channel-avatar-remainder">+{{ members.length - 3 }}</span>
    <Hash v-if="!members.length" :size="Math.round(size * .55)" />
  </span>
</template>
