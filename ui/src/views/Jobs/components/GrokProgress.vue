<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ListChecks } from '@lucide/vue'
import type { JobActivity } from '@/services/workbench-platform'

const props = defineProps<{ row: JobActivity; terminal: boolean }>()
const open = shallowRef(!props.terminal)
const entries = computed(() => props.row.text.split('\n'))
</script>

<template>
  <details class="grok-progress" :open="open" @toggle="open = ($event.currentTarget as HTMLDetailsElement).open">
    <summary><ListChecks :size="14" aria-hidden="true" /> Grok 执行进度</summary>
    <ul>
      <li v-for="(entry, index) in entries" :key="index">{{ entry }}</li>
    </ul>
  </details>
</template>

<style scoped>
.grok-progress { color: var(--brand-color-text-secondary); font-size: 12px; }
.grok-progress summary { padding-block: 4px; width: fit-content; cursor: pointer; }
.grok-progress summary svg { display: inline; margin-inline: 3px; vertical-align: text-bottom; }
.grok-progress ul { display: grid; gap: 3px; margin: 2px 0 5px; padding-inline-start: 28px; overflow-wrap: anywhere; }
</style>
