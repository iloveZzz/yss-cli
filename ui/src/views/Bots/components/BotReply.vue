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
import type { JobActivity } from '@/services/workbench-platform'

const props = defineProps<{ row: JobActivity; historical: boolean; eager?: boolean }>()
const ready = shallowRef(!props.historical || props.eager === true)
if (!ready.value) {
  const show = () => { ready.value = true }
  frame ??= requestAnimationFrame(drainReplies)
  waiting.add(show)
  onScopeDispose(() => waiting.delete(show))
}
const visibleRow = computed(() => {
  const row = props.row
  const cut = row.text.indexOf('\n```bot-delivery')
  return cut < 0 ? row : { ...row, text: row.text.slice(0, cut) }
})
</script>

<template>
  <slot v-if="ready || !historical" :row="visibleRow" />
  <div v-else class="bot-reply-pending h-6" aria-busy="true" />
</template>
