<script setup lang="ts">
import bean from '@/assets/project-icons/bean.png?inline'
import cloud from '@/assets/project-icons/cloud.png?inline'
import diamond from '@/assets/project-icons/diamond.png?inline'
import envelope from '@/assets/project-icons/envelope.png?inline'
import type { BotProfile } from '@/services/workbench-bots'

withDefaults(defineProps<{ profile?: BotProfile; size?: number }>(), { profile: 'custom', size: 32 })
const avatars = { custom: bean, spec: envelope, frontend: diamond, backend: cloud }
</script>

<template>
  <img class="pi-felt-avatar shrink-0 object-contain" :src="avatars[profile]" :width="size" :height="size" alt="" draggable="false" />
</template>
