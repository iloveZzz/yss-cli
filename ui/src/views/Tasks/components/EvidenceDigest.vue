<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ label: string; value: string; record?: string; file?: boolean }>()
const slash = computed(() => props.label.lastIndexOf('/'))
</script>

<template>
  <details class="evidence-digest">
    <summary>
      <span v-if="file" class="file-name" :title="label">
        <strong>{{ label.slice(slash + 1) }}</strong>
        <span v-if="slash > 0">{{ label.slice(0, slash) }}</span>
      </span>
      <span v-else>{{ label }}</span>
      <code>{{ value.slice(0, 12) }}</code>
    </summary>
    <div :class="{ 'file-detail': file }">
      <template v-if="file">
        <span>完整路径</span><p>{{ label }}</p>
        <span>SHA-256</span>
      </template>
      <p v-if="record">{{ record }}</p>
      <code>{{ value }}</code>
    </div>
  </details>
</template>

<style scoped>
.evidence-digest > summary {
  min-height: 32px;
  gap: 8px;
  padding: 5px 2px;
  border: 0;
  font-size: 12px;
  scroll-margin-block-end: 100px;
}
.evidence-digest[open] > summary { margin-bottom: 0; }
.evidence-digest > summary span { min-width: 0; }
code { font-size: 12px; color: var(--acb-muted); white-space: normal; }
summary code { flex: none; margin-inline-start: auto; }
.evidence-digest[open] > summary code { visibility: hidden; }
.evidence-digest > div { padding: 2px 0 8px 17px; }
.evidence-digest > div code { display: block; user-select: all; }
.file-name { display: grid; line-height: 1.55; }
.file-name strong { font-weight: 500; font-size: 13px; }
.file-name span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--acb-muted); }
.evidence-digest > .file-detail {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 6px 12px;
  padding: 10px 12px;
  margin-bottom: 8px;
  border-radius: 6px;
  font-size: 12px;
  background: var(--acb-tint);
}
.file-detail span { color: var(--acb-muted); }
.file-detail p { user-select: all; }
.file-detail code { color: var(--acb-ink); }
@container review (width < 370px) {
  .evidence-digest > .file-detail { grid-template-columns: minmax(0, 1fr); gap: 3px; }
  .file-detail span:not(:first-child) { margin-top: 4px; }
}
@media (width < 820px), (pointer: coarse) {
  .evidence-digest > summary { min-height: 44px; }
}
</style>
