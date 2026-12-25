<script setup lang="ts">
import {
  BookOpen, Bot, Brain, CircleDot, CircleUserRound, FileCheck, Folders, GitBranch, GitPullRequest, ListTodo,
  MonitorCog, PanelLeftClose, PanelLeftOpen, PanelsTopLeft, Settings, Terminal,
} from '@lucide/vue'

const symbols = {
  workbench: PanelsTopLeft,
  projects: Folders,
  tasks: ListTodo,
  repositories: GitBranch,
  specs: FileCheck,
  wiki: BookOpen,
  changes: GitPullRequest,
  issues: CircleDot,
  bot: Bot,
  memory: Brain,
  settings: Settings,
  profile: CircleUserRound,
  open: PanelLeftOpen,
  terminal: Terminal,
  desktop: MonitorCog,
  close: PanelLeftClose,
} as const

defineProps<{ name: keyof typeof symbols }>()
</script>

<template>
  <span class="rail-icon" :data-icon="name" aria-hidden="true">
    <component :is="symbols[name]" class="size-rail-symbol" />
  </span>
</template>

<style scoped>
.rail-icon {
  display: inline-grid;
  flex: none;
  place-items: center;
  inline-size: var(--workbench-rail-icon-size);
  block-size: var(--workbench-rail-icon-size);
  pointer-events: none;
}
.size-rail-symbol {
  inline-size: var(--rail-symbol-size);
  block-size: var(--rail-symbol-size);
  stroke-width: var(--rail-stroke, 1.6px);
}
.size-rail-symbol :deep(*) { vector-effect: non-scaling-stroke; }
@media (prefers-reduced-motion: no-preference) {
  .size-rail-symbol {
    transition: inline-size var(--workbench-motion-switch) ease-out,
      block-size var(--workbench-motion-switch) ease-out;
  }
}
</style>
