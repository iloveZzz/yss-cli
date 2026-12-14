<script setup lang="ts">
import { computed } from 'vue'
import MarkdownIt from 'markdown-it'
const props = defineProps<{ content: string }>()
// The renderer emits escaped text and a restricted set of Markdown elements.
// Disable embedded media, raw markup and all non-web URL schemes.
const markdown = new MarkdownIt({ html: false, linkify: false, breaks: true }).disable(['image'])
markdown.validateLink = (url: string) => /^https?:\/\//i.test(url)
markdown.renderer.rules.link_open = (tokens, idx, options, _, self) => {
  tokens[idx].attrSet('rel', 'noopener noreferrer nofollow')
  tokens[idx].attrSet('target', '_blank')
  return self.renderToken(tokens, idx, options)
}
const safe = computed(() =>
  markdown.render(
    props.content.replace(/\x60{3}chart\s*([\s\S]*?)\x60{3}/g, (s, raw) => {
      try {
        const chart = JSON.parse(raw)
        return chart?.series || chart?.data || chart?.values ? '' : s
      } catch {
        return s
      }
    }),
  ),
)
</script>
<template><article class="result-body" v-html="safe"></article></template>
<style scoped>
.result-body {
  overflow-wrap: anywhere;
  max-width: 100%;
  line-height: 1.65;
  min-width: 0;
}
.result-body :deep(:is(h1, h2, h3)) {
  font-size: 1.1em;
  margin: 1em 0 0.3em;
}
.result-body :deep(:is(ol, ul)) {
  padding-left: 1.5em;
  list-style: revert;
}
.result-body :deep(:is(table, pre)) {
  display: block;
  overflow: auto;
  max-width: 100%;
  background: var(--subtle);
  padding: 0.5rem;
  border-radius: 10px;
}
.result-body :deep(:is(td, th)) {
  border: 1px solid currentColor;
  padding: 0.3em 0.6em;
  white-space: nowrap;
}
.result-body :deep(a) {
  text-decoration: underline;
}
</style>
