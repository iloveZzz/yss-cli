<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { descriptionLink, renderReadingBody, renderReadingSummary, resolveDocumentLink } from '@/domains/markdown'

const props = withDefaults(defineProps<{
  source: string
  previewSource?: string
  mode?: 'summary' | 'full' | 'disclosure' | 'clause'
  label?: string
  headers?: string[]
  documentPath?: string
}>(), { mode: 'full', label: '' })
const emit = defineEmits<{ navigate: [path: string, fragment: string] }>()
function navigate(event: MouseEvent) {
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[data-document-link]') : null
  if (!props.documentPath || !link?.dataset.documentLink) return
  event.preventDefault()
  const target = resolveDocumentLink(props.documentPath, link.dataset.documentLink)
  emit('navigate', target.path, target.fragment)
}
const id = useId()
const opened = ref(false)
const raw = ref(false)
watch(() => props.source, () => { opened.value = raw.value = false })
const visible = computed(() => props.mode === 'full' || opened.value)
const summary = computed(() => renderReadingSummary(props.previewSource ?? props.source))
const html = computed(() => renderReadingBody(props.source,
  href => descriptionLink(href, typeof location === 'undefined' ? '' : location.hostname), props.headers, props.documentPath))
const expandable = computed(() => props.mode === 'clause' || props.source.length > 72 ||
  /[\r\n]|\]\(|\*\*|__|\x60|^#|^\|/.test(props.source))
function scroll(event: KeyboardEvent) {
  const target = event.target
  if (!(target instanceof HTMLElement) || !target.matches('.markdown-table-scroll, .markdown-code-scroll') ||
    (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || event.ctrlKey || event.altKey || event.shiftKey ||
    event.metaKey || target.scrollWidth <= target.clientWidth) return
  event.preventDefault()
  target.scrollBy({ left: event.key === 'ArrowLeft' ? -40 : 40 })
}
</script>

<template>
  <span v-if="mode === 'summary'" class="md-inline" v-html="summary" />
  <div v-else class="md-reading" :class="{ 'md-clause': mode === 'clause' }">
    <div v-if="mode !== 'full'" class="md-top">
      <slot>
        <span v-if="!opened" class="md-inline" :class="{ 'md-preview': expandable }" v-html="summary" />
      </slot>
      <Button
        v-if="expandable" type="button" variant="link" size="xs" class="md-toggle"
        :aria-expanded="opened" :aria-controls="visible ? id : undefined"
        :aria-label="(opened ? '收起' : '展开') + label" @click.stop="opened = !opened"
      >{{ opened ? '收起' : '展开' }}</Button>
    </div>
    <div v-if="visible" :id="id" class="md-reading-body">
      <pre v-if="raw" class="md-original" tabindex="0">{{ source }}</pre>
      <div v-else class="md-formatted" @click="navigate" @keydown="scroll" v-html="html" />
      <Button type="button" variant="link" size="xs" class="md-toggle" :aria-pressed="raw" @click.stop="raw = !raw">
        {{ raw ? '查看排版' : '查看原文' }}
      </Button>
    </div>
  </div>
</template>

<style scoped>
.md-reading, .md-reading-body, .md-inline, .md-formatted {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.md-top { display: flex; align-items: baseline; gap: 4px; }
.md-top > .md-inline { flex: 1; }
.md-preview { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.md-toggle { font-size: 12px; min-height: 24px; padding-inline: 4px; }
.md-clause .md-reading-body { margin: 3px 3px 6px 23px; border-inline-start: 2px solid var(--border); padding-inline-start: 10px; }
.md-original { white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/1.65 var(--font-mono); }
.md-formatted { line-height: 1.65; white-space: normal; }
.md-formatted :deep(:is(h4,h5,h6,p,ul,ol,blockquote,.markdown-table-scroll,.markdown-code-scroll) + *) { margin-block-start: 7px; }
.md-formatted :deep(:is(h4,h5,h6,strong)), .md-inline :deep(strong) { font-weight: 630; color: var(--yss-colors-text-title); }
.md-formatted :deep(h4) { font-size: 1.08em; }
.md-formatted :deep(blockquote) { border-inline-start: 3px solid var(--border); padding-inline-start: 10px; color: var(--muted-foreground); }
.md-formatted :deep(ul) { list-style: disc; padding-inline-start: 1.5em; }
.md-formatted :deep(ol) { list-style: decimal; padding-inline-start: 1.5em; }
.md-formatted :deep(a) { color: var(--yss-color-primary-control-active); text-decoration: underline; text-underline-offset: 2px; }
.md-inline :deep(code), .md-formatted :deep(:not(pre) > code) {
  font: .94em var(--font-mono); background: var(--muted); border-radius: 4px; padding: 1px 3px; white-space: pre-wrap;
}
.md-formatted :deep(:is(.markdown-table-scroll,.markdown-code-scroll)) {
  max-inline-size: 100%; overflow-x: auto; overscroll-behavior-inline: contain; border: 1px solid var(--border); border-radius: 6px;
}
.md-formatted :deep(pre) { width: max-content; min-width: 100%; padding: 8px 10px; white-space: pre; background: var(--muted); }
.md-formatted :deep(table) { width: 100%; border-collapse: collapse; }
.md-formatted :deep(:is(th,td)) { padding: 5px 8px; text-align: start; vertical-align: top; min-width: 5em; border-bottom: 1px solid var(--border); }
.md-formatted :deep(th) { font-weight: 600; background: var(--muted); white-space: nowrap; }
.md-formatted :deep(tr:last-child td) { border-bottom: none; }
</style>
