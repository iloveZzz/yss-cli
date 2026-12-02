<script setup lang="ts">
import { computed } from 'vue'
import pi from '@/assets/project-icons/diamond.png?inline'
import grok from '@/assets/project-icons/cloud.png?inline'
import welcome from '@/assets/project-icons/bean.png?inline'
import type { AgentHost } from '@/services/workbench-platform'

const props = defineProps<{ host?: AgentHost | 'codex'; size?: number }>()
const artwork = computed(() => props.host === 'pi' ? pi : props.host === 'grok' ? grok : welcome)
</script>

<template>
  <img class="pi-felt-avatar" :src="artwork" :width="size ?? 30" :height="size ?? 30" alt="" draggable="false" />
</template>
