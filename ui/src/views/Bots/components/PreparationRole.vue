<script setup lang="ts">
import { FileText, FolderGit2, PanelsTopLeft, Server } from '@lucide/vue'
import { roleLabel } from './preparation-project'

defineProps<{ role: string; channel?: boolean }>()
</script>

<template>
  <strong class="project-role" :data-role="role">
    <component :is="role === 'spec' ? FileText : role === 'backend' ? Server : role === 'frontend' ? PanelsTopLeft : FolderGit2"
      :size="17" aria-hidden="true" />
    {{ channel && role === 'spec' ? 'Spec / Home' : roleLabel[role] }}
  </strong>
</template>

<style scoped>
.project-role { display: inline-flex; align-items: center; gap: 7px; font-size: 13px; font-weight: 600; white-space: nowrap; }
.project-role svg { color: var(--yss-color-primary-control); }
.project-role[data-role="backend"] svg { color: #b45a1b; }
.project-role[data-role="frontend"] svg { color: #087960; }
</style>
