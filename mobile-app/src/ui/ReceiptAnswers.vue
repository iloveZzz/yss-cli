<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ summary: string; structured?: boolean }>()
// Only unpack the complete, line-oriented format produced by skillSummary.
// Keep unstructured replies and multiline free text intact.
const pairs = computed(() => {
  if (!props.structured) return []
  const result: { label: string; value: string }[] = []
  for (const line of props.summary.split(/\r?\n/)) {
    const match = /^[a-zA-Z0-9_.-]+ (.+?) → (.+)$/.exec(line)
    if (!match) return []
    result.push({ label: match[1], value: match[2] })
  }
  return result
})
</script>
<template>
  <dl v-if="pairs.length" class="answer-lines">
    <div v-for="(pair, i) in pairs" :key="i">
      <dt>{{ pair.label }}</dt>
      <dd>{{ pair.value }}</dd>
    </div>
  </dl>
  <p v-else class="raw-answer">{{ summary }}</p>
</template>
<style scoped>
.answer-lines > div {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 18px;
  padding: 13px 0;
}
.answer-lines > div + div {
  border-top: 1px solid var(--hair);
}
.answer-lines dt {
  flex: 1 1 auto;
  color: var(--muted);
}
.answer-lines dd {
  font-weight: 600;
  color: var(--ink);
}
.answer-lines :is(dt, dd),
.raw-answer {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.answer-lines > div:last-child {
  padding-bottom: 0;
}
</style>
