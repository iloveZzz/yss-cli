<script lang="ts">
// Share the frame budget across rounds whose history requests finish together.
const waiting = new Set<() => void>()
let frame: number | undefined
function drainReplies() {
  let count = 0
  for (const show of waiting) {
    waiting.delete(show)
    show()
    if (++count === 4) break
  }
  frame = waiting.size ? requestAnimationFrame(drainReplies) : undefined
}
</script>

<script setup lang="ts">
import { computed, onScopeDispose, shallowRef } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { ConversationMessage } from '@/features/assistant-conversation'
import type { JobActivity } from '@/services/workbench-platform'
import { botReplyLayout } from './bot-reply-layout'

const props = defineProps<{ row: JobActivity; historical: boolean; completed: boolean; eager?: boolean }>()
const ready = shallowRef(!props.historical || props.eager === true)
if (!ready.value) {
  const show = () => { ready.value = true }
  frame ??= requestAnimationFrame(drainReplies)
  waiting.add(show)
  onScopeDispose(() => waiting.delete(show))
}
const layout = computed(() => {
  const row = props.row
  const cut = row.text.indexOf('\n```bot-delivery')
  return botReplyLayout(cut < 0 ? row.text : row.text.slice(0, cut), row.toolBreaks, props.completed && !row.citations?.length)
})
const visibleRow = computed(() => layout.value.text === props.row.text ? props.row : { ...props.row, text: layout.value.text })
</script>

<template>
  <template v-if="ready || !historical">
    <details v-if="layout.progress" class="bot-reply-progress">
      <summary><ChevronRight aria-hidden="true" />过程说明</summary>
      <ConversationMessage :text="layout.progress" bot-history />
    </details>
    <slot :row="visibleRow" />
  </template>
  <div v-else class="bot-reply-pending h-6" aria-busy="true" />
</template>
