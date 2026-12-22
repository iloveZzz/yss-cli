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
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { ConversationMessage } from '@/features/assistant-conversation'
import type { JobActivity } from '@/services/workbench-platform'
import { botReplyLayout, compactReply } from './bot-reply-layout'

const props = defineProps<{
  row: JobActivity; historical: boolean; completed: boolean; eager?: boolean
  isFollowing?: () => boolean; showSource?: boolean
}>()
const ready = shallowRef(!props.historical || props.eager === true)
if (!ready.value) {
  const show = () => { ready.value = true }
  frame ??= requestAnimationFrame(drainReplies)
  waiting.add(show)
  onScopeDispose(() => waiting.delete(show))
}
const expanded = shallowRef(false)
const reading = shallowRef(false)
watch(() => props.completed, complete => {
  if (complete && (props.isFollowing?.() === false || window.getSelection()?.isCollapsed === false)) {
    expanded.value = true
    reading.value = true
  }
})
const canFold = computed(() => props.completed && !props.row.textTruncated && !props.row.citations?.length && !props.showSource)
const layout = computed(() => {
  const row = props.row
  const cut = row.text.indexOf('\n```bot-delivery')
  return botReplyLayout(cut < 0 ? row.text : row.text.slice(0, cut), row.toolBreaks, canFold.value && !reading.value)
})
const preview = computed(() => canFold.value ? compactReply(layout.value.text) : undefined)
const visibleRow = computed(() => {
  const text = !expanded.value && preview.value ? preview.value : layout.value.text
  return text === props.row.text ? props.row : { ...props.row, text }
})
</script>

<template>
  <template v-if="ready || !historical">
    <details v-if="layout.progress" class="bot-reply-progress">
      <summary><ChevronRight aria-hidden="true" />过程说明</summary>
      <ConversationMessage :text="layout.progress" bot-history />
    </details>
    <slot :row="visibleRow" />
    <button v-if="preview" type="button" class="bot-answer-toggle" :data-preserve="expanded || undefined"
      :aria-expanded="expanded" @click="expanded = !expanded">
      <ChevronRight :size="14" aria-hidden="true" />{{ expanded ? '收起完整说明' : '查看完整说明' }}
    </button>
  </template>
  <div v-else class="bot-reply-pending h-6" aria-busy="true" />
</template>
