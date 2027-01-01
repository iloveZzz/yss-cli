<script setup lang="ts">
import { computed } from 'vue'
import FlowPlayback from '../../../ui/src/components/workflow/FlowPlayback.vue'
import type { Task } from './model'
import type { Pilot } from './pilot'
import { runsFor, chatId, type Run } from './trail'

const props = withDefaults(defineProps<{ p: Pilot; items: Task[]; visible?: boolean; run?: Run }>(), { visible: true })
const example = computed(() => {
  if (props.p.member !== 'engineer') return
  const visible = (r: Run) => !props.p.trail.cleared.includes(chatId(r.task.id, r.who)) &&
    r.detail.filter(Boolean).length > 1
  if (props.run) return visible(props.run) ? props.run : undefined
  const candidates = props.items.flatMap(t => runsFor(t, props.p).filter(r => r.who === t.owner && visible(r)))
  return candidates.find(r => r.detail.length >= 3) ?? candidates[0]
})
const events = computed(() => {
  const run = example.value
  if (!run) return []
  return run.detail.filter(Boolean).map((line, i) => ({
    key: run.ref + '-' + i + '-' + line,
    label: line.split(/[，·]/).map(part => part.trim()).find(part => /[\u4e00-\u9fa5]/.test(part)) || line,
    detail: run.who + ' · ' + line,
  }))
})
</script>
<template>
  <FlowPlayback v-if="example" :key="example.ref" :visible="visible" :events="events"
    :label="items.length > 1 ? '回放 #' + example.task.id : '回放流程'"
    :title="'#' + example.task.id + ' · ' + example.title" />
</template>
