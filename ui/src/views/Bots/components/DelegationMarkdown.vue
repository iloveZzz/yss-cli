<script setup lang="ts">
import { computed } from 'vue'
import { descriptionLink, renderMarkdown } from '@/domains/markdown'

const props = defineProps<{ source: string }>()
const html = computed(() => renderMarkdown(props.source, {
  hideSpecMetadata: false,
  staticExternalLink: href => descriptionLink(href, window.location.hostname),
}))
</script>

<template>
  <div class="delegation-markdown" v-html="html" />
</template>

<style scoped>
.delegation-markdown { min-width: 0; overflow-wrap: anywhere; font-size: 13px; line-height: 1.65; }
.delegation-markdown :deep(* + :is(p, ul, ol, blockquote, hr, .markdown-table-scroll, .markdown-code-scroll)) { margin-top: 8px; }
.delegation-markdown :deep(:is(h4, h5, h6)) { font-weight: 650; line-height: 1.45; color: var(--workbench-text); }
.delegation-markdown :deep(* + :is(h4, h5, h6)) { margin-top: 16px; }
.delegation-markdown :deep(h4) { font-size: 16px; }
.delegation-markdown :deep(h5) { font-size: 15px; }
.delegation-markdown :deep(h6) { font-size: 14px; }
.delegation-markdown :deep(ul) { list-style: disc; padding-inline-start: 1.5em; }
.delegation-markdown :deep(ol) { list-style: decimal; padding-inline-start: 1.5em; }
.delegation-markdown :deep(li + li) { margin-top: 4px; }
.delegation-markdown :deep(blockquote) { border-inline-start: 3px solid var(--workbench-border); padding-inline-start: 10px; color: var(--workbench-secondary); }
.delegation-markdown :deep(a) { color: var(--workbench-action); text-decoration: underline; }
.delegation-markdown :deep(code) { font: 0.93em var(--font-mono, monospace); }
.delegation-markdown :deep(:not(pre) > code) { background: var(--workbench-report-bg); border-radius: 4px; padding: 1px 4px; }
.delegation-markdown :deep(:is(.markdown-table-scroll, .markdown-code-scroll)) {
  max-width: 100%;
  overflow-x: auto;
  border: 1px solid var(--workbench-border);
  border-radius: 8px;
}
.delegation-markdown :deep(pre) { min-width: max-content; padding: 10px 12px; background: var(--workbench-report-bg); }
.delegation-markdown :deep(table) { width: 100%; font-size: inherit; border-collapse: collapse; }
.delegation-markdown :deep(:is(th, td)) { padding: 6px 10px; text-align: start; vertical-align: top; overflow-wrap: normal; }
.delegation-markdown :deep(th) { background: var(--workbench-report-bg); white-space: nowrap; font-weight: 600; }
.delegation-markdown :deep(td) { border-top: 1px solid var(--workbench-border); }
</style>
