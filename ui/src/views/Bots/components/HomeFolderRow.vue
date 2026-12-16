<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, Folder } from '@lucide/vue'
import type { BotWorkspaceChoice } from '@/services/workbench-bots'
import { workspaceStatus } from '../schemas/workspace-access'

const props = defineProps<{ name: string; choices: BotWorkspaceChoice[]; current?: boolean; fallback?: string }>()
const pending = computed(() => props.choices.some(choice => choice.pending && !choice.denied))
</script>

<template>
  <div v-if="choices.length < 2" class="project-row" :title="choices[0]?.root">
    <Folder :size="14" /><span class="truncate" :title="choices[0]?.root || name">{{ name }}</span>
    <span class="status">{{ current ? '本工程 · ' : '' }}{{ choices[0] ? workspaceStatus(choices[0]) : fallback || '已失效' }}</span>
  </div>
  <details v-else>
    <summary class="project-row">
      <Folder :size="14" /><span class="truncate" :title="name">{{ name }}</span>
      <span class="status">{{ current ? '本工程 · ' : '' }}{{ choices.length }} 个检出{{ pending ? ' · 待选择' : '' }}</span>
      <ChevronDown class="chevron" :size="14" aria-hidden="true" />
    </summary>
    <div v-for="choice in choices" :key="choice.root" class="checkout">
      <span class="break-all">{{ choice.root }}</span>
      <span class="status">{{ choice.source === 'project' ? '当前绑定 · ' : '' }}{{ workspaceStatus(choice, { showAccess: true }) }}</span>
    </div>
  </details>
</template>

<style scoped>
.project-row, .checkout { display: flex; align-items: center; gap: 6px; min-height: 26px; min-width: 0; }
.project-row > :first-child { flex-shrink: 0; }
.status { margin-left: auto; max-width: 58%; flex-shrink: 0; font-size: 12px; color: var(--muted-foreground); text-align: right; }
summary { cursor: pointer; border-radius: 4px; }
summary::-webkit-details-marker { display: none; }
summary:hover { background: var(--accent); }
.chevron { flex-shrink: 0; color: var(--muted-foreground); }
details[open] .chevron { transform: rotate(180deg); }
.checkout { margin: 2px 0 4px 7px; padding-left: 12px; border-left: 1px solid var(--border); font-size: 12px; }
</style>
