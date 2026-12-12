<script setup lang="ts">
import { ChevronRight, Laptop, Server } from '@lucide/vue'
defineProps<{
  title: string
  time: string
  phase: string
  project?: string
  device: string
  fingerprint: string
  bot: string
  server?: boolean
  offline?: boolean
}>()
</script>
<template>
  <slot name="avatar" />
  <span class="row-detail">
    <span class="task-top headline"
      ><strong>{{ title }}</strong
      ><time>{{ time }}</time
      ><ChevronRight
    /></span>
    <span class="task-top summary"
      ><span class="kind" :data-kind="phase"><slot /></span
      ><span v-if="project" class="project">{{ project }}</span></span
    >
    <span class="meta"
      ><component :is="server ? Server : Laptop" />{{ device }} <b>{{ fingerprint }}</b><i />{{ bot
      }}<span v-if="offline"> · 离线缓存</span></span
    >
  </span>
</template>
