<script setup lang="ts">
import { dateLabel } from '@/services/workbench'
import type { ChannelMatter } from '@/services/workbench-matters'
import { formatVersions, uncoveredNote } from '../schemas/channel-matter'

defineProps<{
  entry: ChannelMatter['evidence'][number]
  project: (id: string) => string
  name: (id: string) => string
}>()
</script>

<template>
  <div class="mt-1 space-y-1 select-text">
    <p v-if="entry.combination" class="break-all">受测组合 · {{ entry.combination.digest }}</p>
    <details>
      <summary class="cursor-pointer">采用 · {{ formatVersions(entry.versions, project) }}</summary>
      <p class="select-text">{{ formatVersions(entry.versions, project, false) }}</p>
    </details>
    <p v-if="entry.unavailable?.length && !entry.stale" class="text-amber-800">暂无法核对 · {{ entry.unavailable.join('、') }}</p>
    <p v-for="file in entry.files" :key="file.projectId + file.path">{{ project(file.projectId) }} · {{ file.path }}</p>
    <p>{{ entry.independent ? '独立验证' : '依赖版本 · ' + entry.dependsOn.map(project).join('、') }}</p>
    <p>来源 · {{ entry.source }} · {{ entry.assistantId ? name(entry.assistantId) : '历史记录' }} · {{ dateLabel(entry.at) }}</p>
    <details v-if="entry.toolEventIds?.length">
      <summary class="cursor-pointer">本轮工具记录 · {{ entry.toolEventIds.length }} 条</summary>
      <p>轮次 {{ entry.jobId }} · 事件 {{ entry.toolEventIds.join('、') }}</p>
    </details>
    <p>环境 · {{ entry.environment }}</p>
    <p class="whitespace-pre-wrap">步骤 · {{ entry.steps }}</p>
    <p class="whitespace-pre-wrap">实测 · {{ entry.actual }}</p>
    <p v-if="uncoveredNote(entry)">未覆盖范围 · {{ uncoveredNote(entry) }}</p>
  </div>
</template>
