<script setup lang="ts">
import { ChevronRight, FileText } from '@lucide/vue'
import TaskClauseLink from '../../../ui/src/components/workflow/TaskClauseLink.vue'
import { byId, digest, observations, type Task } from './model'

defineProps<{ task: Task; proof?: string }>()
defineEmits<{ ac: [id: string] }>()
</script>

<template>
  <details class="task-basis">
    <summary><ChevronRight />验收依据<small>{{ task.ids.length }} 条验收<template v-if="proof"> · {{ proof }}</template></small></summary>
    <TaskClauseLink v-for="id in task.ids" :key="id" class="clause" :code="id" :label="byId(id).title" @click="$emit('ac', id)" />
    <slot />
    <details class="version">
      <summary><ChevronRight />原文与版本<small>pd-spec · {{ digest }}</small></summary>
      <p v-for="id in task.ids" :key="id"><FileText />{{ id }} · 第 {{ byId(id).line }} 行</p>
      <p v-if="!task.ids.some(id => observations[id])">样例未载入对应材料，实际测试情况未知。</p>
      <p v-for="line in new Set(task.ids.map(id => observations[id]?.line).filter(Boolean))" :key="line">
        交互说明第 {{ line }} 行 · {{ observations[task.ids.find(id => observations[id]?.line === line)!]?.summary }}
      </p>
      <small>原型观察仅供查证，未接入真实环境或签收记录。</small>
    </details>
  </details>
</template>

<style scoped>
.task-basis { font-size:13px; }
summary { display:flex; align-items:center; gap:8px; padding:6px 3px; min-height:40px; width:100%; text-align:start; cursor:pointer; }
summary { border-bottom:1px solid var(--border); font-size:14px; font-weight:550; list-style:none; }
summary::-webkit-details-marker { display:none; }
summary > small { margin-left:auto; }
summary > svg { width:14px; height:14px; color:var(--muted-foreground); }
details[open] > summary > svg { transform:rotate(90deg); }
summary:hover { color:var(--primary); }
.version { margin-inline-start:12px; }
.version summary { font-size:13px; font-weight:500; }
.version p { margin:6px 0; overflow-wrap:anywhere; display:flex; gap:6px; }
@media (width < 820px), (pointer:coarse) { summary { min-height:44px; } }
</style>
