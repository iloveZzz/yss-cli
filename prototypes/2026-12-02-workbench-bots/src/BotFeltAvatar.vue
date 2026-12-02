<script setup lang="ts">
import { computed } from 'vue'
import bean from '@/assets/project-icons/bean.png?inline'
import cloud from '@/assets/project-icons/cloud.png?inline'
import diamond from '@/assets/project-icons/diamond.png?inline'
import envelope from '@/assets/project-icons/envelope.png?inline'
import type { Profile } from './model'

const artwork: Record<Profile, string> = {
  none: bean,
  frontend: diamond,
  spec: envelope,
  backend: cloud,
}

const props = withDefaults(defineProps<{ profile?: Profile; size?: number }>(), { profile: 'none', size: 30 })
const source = computed(() => artwork[props.profile])
</script>

<template>
  <img class="pi-felt-avatar" :src="source" :width="size" :height="size" alt="" draggable="false" />
</template>
