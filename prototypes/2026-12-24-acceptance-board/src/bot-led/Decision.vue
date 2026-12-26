<script setup lang="ts">
import { CircleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { usePilot } from './usePilot'
import type { Clause } from './sample'

defineProps<{
  clause: Clause
  task: number
  request: ReturnType<typeof usePilot>['alert']['value']
  inline?: boolean
}>()
defineEmits<{ allow: []; defer: []; stop: []; proof: [] }>()
</script>
<template>
  <article class="decision" :class="{embedded:inline}" :aria-label="clause.id+' 的决定'">
    <div class="eyebrow"><CircleAlert/>仅限 {{clause.id}} {{clause.title}} · 任务 #{{task}}</div>
    <h3 tabindex="-1">{{request.title}}</h3>
    <p>{{request.summary}}</p>
    <p class="permit">{{request.detail}}</p>
    <div class="inline-actions">
      <Button variant="default" @click="$emit('allow')">{{request.yes}}</Button>
      <Button variant="outline" @click="$emit('defer')">稍后决定</Button>
      <Button variant="ghost" @click="$emit('proof')">查看依据</Button>
      <Button variant="ghost" @click="$emit('stop')">停止本条</Button>
    </div>
    <small>稍后决定会保留待办。停止本条会撤下待办，保留已有结果。</small>
  </article>
</template>
