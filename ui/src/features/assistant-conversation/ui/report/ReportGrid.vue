<script setup lang="ts" generic="T">
import { useResizeObserver } from '@vueuse/core'
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'

const props = defineProps<{ items: T[]; metrics?: boolean }>()
const grid = useTemplateRef('grid')
const width = ref(0)
let frame = 0
function measure() {
  width.value = grid.value?.clientWidth ?? 0
}
onMounted(measure)
useResizeObserver(grid, ([entry]) => {
  // Column changes affect the observed height. Skip height-only notifications.
  if (width.value === Math.round(entry.contentRect.width)) return
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(measure)
})
onBeforeUnmount(() => cancelAnimationFrame(frame))
const columns = computed(() => {
  const minimum = props.metrics ? 132 : 256
  const capacity = Math.max(1, Math.floor((width.value + 8) / (minimum + 8)))
  // Distribute the remainder across the first rows. E.g. seven at capacity
  // three is 3+2+2, and thirteen at capacity four is 4+3+3+3.
  const count = props.items.length
  const rows = Math.max(1, Math.ceil(count / capacity))
  const full = Math.ceil(count / rows)
  const cutoff = full * (count % rows || rows)
  return props.items.map((_, i) => i < cutoff ? full : full - 1)
})
</script>

<template>
  <div ref="grid" class="report-grid">
    <div v-for="(item, i) in items" :key="i" :style="{ '--columns': columns[i] }">
      <slot :item="item" />
    </div>
  </div>
</template>
