<script setup lang="ts">
import { layoutRect, layoutZoom } from '@/lib/layout-geometry'
import { preferredMotion } from '@/features/appearance'
import { useWorkbenchFeedback } from '@/hooks/useWorkbenchMotion'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Alert } from '@/components/ui/alert'
import { Card } from '@/components/ui/card'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingRegion from '@/components/LoadingRegion.vue'
import { BookOpen, CodeXml, FileText, Search } from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import {
  loadSource,
  loadDocument,
  errorMessage,
  dateLabel,
  type SourceDocument
} from '@/services/workbench'
import { useWorkbench } from '@/hooks/useWorkbench'
import { renderDocumentParts, renderMarkdown, resolveDocumentLink } from '@/domains/markdown'
import { loadAgentSource, loadAgentDocument } from '@/services/workbench-agent'
import { useMermaid } from '../hooks/useMermaid'
import DocumentOutline from './DocumentOutline.vue'
import PageOutline from './PageOutline.vue'

const { reveal } = useWorkbenchFeedback()
const props = withDefaults(defineProps<{
  specId: string
  sourcePath: string
  documentPath?: string
  fragment?: string
  clause?: string
  sourceLine?: number
  fallbackSection?: string
  embedded?: boolean
  runId?: string
  jobId?: string
  refreshKey?: string | number | null
  active?: boolean
  supplied?: SourceDocument
  specReader?: boolean
  documentKey?: string
  scrollContainer?: HTMLElement | null
  toolbarTarget?: HTMLElement | null
  showOutline?: boolean
  homeNavigation?: boolean
}>(), { active: true, showOutline: true })
const emit = defineEmits<{
  navigate: [path: string, fragment: string]
  position: [fragment: string]
  follow: [href: string]
  clearClause: []
}>()
const { snapshot, sourceVersions } = useWorkbench()
const source = shallowRef<SourceDocument>()
const error = shallowRef('')
const linkError = shallowRef('')
const clauseNotice = shallowRef<{ id: string; fallback?: boolean } | null>(null)
const highlightedClauseEl = shallowRef<HTMLElement | null>(null)
const loading = shallowRef(false)
const retry = shallowRef(0)
const mode = shallowRef<'preview' | 'source'>('preview')
const findId = useId()
const article = useTemplateRef<HTMLElement>('article')
const toolbar = useTemplateRef<HTMLElement>('toolbar')
const linkNotice = useTemplateRef<HTMLElement>('linkNotice')
const currentPath = computed(() => props.documentPath ?? props.sourcePath)
const parts = computed(() => props.homeNavigation ? renderDocumentParts(source.value?.text ?? '') : undefined)
const html = computed(() => parts.value ? parts.value.intro + parts.value.body
  : renderMarkdown(source.value?.text ?? '', { documentPreview: true }))
useMermaid(article, html)
const documentKey = computed(() =>
  props.documentKey ?? JSON.stringify([props.specId, currentPath.value, props.runId, props.jobId])
)
const readVersion = computed(() => props.supplied
  ? JSON.stringify([documentKey.value, props.supplied.digest, props.refreshKey])
  : JSON.stringify([
    documentKey.value,
    props.refreshKey,
    props.runId ? undefined : sourceVersions.value[props.specId],
    props.runId ? undefined : snapshot.value?.specs.find((spec) => spec.record.id === props.specId)?.content?.artifactDigest,
    retry.value
  ])
)
let displayedDocument: string | undefined
let displayedVersion: string | undefined
const currentHeading = shallowRef('')
const headings = shallowRef<{ id: string; title: string; level: number; element: HTMLElement }[]>([])
const activeOutlineHeading = computed(() => currentHeading.value || headings.value[0]?.id || '')
const scrollport = computed(() =>
  props.scrollContainer ??
  article.value?.closest<HTMLElement>(
    props.embedded ? '.resource-body, .loading-region-scroll' : '.loading-region-scroll'
  ) ??
  null
)
const scrollTarget = computed(() => scrollport.value ?? window)
const tables = shallowRef<HTMLElement[]>([])
const tableResizeTargets = computed(() => tables.value.flatMap((region) => [region, region.querySelector('table')]))

function updateTableOverflow() {
  for (const table of tables.value) {
    const wide = table.scrollWidth > table.clientWidth + 1
    const scrollable = wide || table.scrollHeight > table.clientHeight + 1
    table.toggleAttribute('data-overflow-x', wide)
    if (scrollable) table.setAttribute('tabindex', '0')
    else table.removeAttribute('tabindex')
  }
}
useResizeObserver(tableResizeTargets, updateTableOverflow)
watch([article, html], ([root]) => {
  headings.value = Array.from(root?.querySelectorAll<HTMLElement>('h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]') ?? [])
    .map((element) => ({
      id: element.id,
      title: element.textContent?.trim() ?? '',
      level: Number(element.tagName.slice(1)),
      element
    }))
    .filter((heading) => heading.title)
  tables.value = Array.from(root?.querySelectorAll<HTMLElement>('.document-table-scroll') ?? [])
  updateTableOverflow()
}, { flush: 'post' })

let scrollTimer: ReturnType<typeof setTimeout> | undefined
let jumpedToScrollTop: number | undefined
let headingJump: AbortController | undefined
function getScrollTop() {
  return scrollport.value?.scrollTop ?? window.scrollY
}
function toolbarInset() {
  return toolbar.value && props.scrollContainer?.contains(toolbar.value) ? toolbar.value.offsetHeight : 0
}
function updateReadingPosition() {
  if (!props.active || !article.value?.getClientRects().length || headingJump) return
  if (getScrollTop() === jumpedToScrollTop) return
  jumpedToScrollTop = undefined
  const readingLine = (scrollport.value ? layoutRect(scrollport.value).top : 0)
    + (props.scrollContainer ? toolbarInset() + 30 : 80)
  if (layoutRect(article.value).top > readingLine && !currentHeading.value) return
  const current = headings.value.findLast(({ element }) => layoutRect(element).top <= readingLine)
    ?? headings.value[0]
  if (current && current.id !== currentHeading.value) {
    currentHeading.value = current.id
    // An inner table can still be scrolling after the outer reader stops. A passive heading
    // update must not replace the clause locator while that row is becoming visible.
    if (!props.clause) emit('position', current.id)
  }
}
useEventListener(
  scrollTarget,
  'scroll',
  () => {
    clearTimeout(scrollTimer)
    if (!props.active || !article.value || !headings.value.length || headingJump) return
    scrollTimer = setTimeout(updateReadingPosition, 220)
  },
  { passive: true }
)
function cancelHeadingJump() {
  headingJump?.abort()
  headingJump = undefined
}
watch([documentKey, () => props.active, mode, html], cancelHeadingJump, { flush: 'sync' })
onBeforeUnmount(() => {
  clearTimeout(scrollTimer)
  cancelHeadingJump()
})

function waitForScrollEnd(events: EventTarget, arrived: () => boolean, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    let idle: ReturnType<typeof setTimeout>
    function finish() {
      clearTimeout(idle)
      events.removeEventListener('scrollend', onEnd)
      events.removeEventListener('scroll', waitForIdle)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    function onEnd() {
      if (arrived()) finish()
    }
    function waitForIdle() {
      clearTimeout(idle)
      idle = setTimeout(finish, 120)
    }
    events.addEventListener('scrollend', onEnd)
    events.addEventListener('scroll', waitForIdle, { passive: true })
    signal.addEventListener('abort', finish, { once: true })
    waitForIdle()
  })
}

async function smoothlyRevealHeading(element: HTMLElement, signal: AbortSignal) {
  const pane = scrollport.value
  const scroller = pane ?? document.scrollingElement ?? document.documentElement
  const inset = props.scrollContainer ? toolbarInset() + 12
    : (Number.parseFloat(getComputedStyle(element).scrollMarginBlockStart) || 0)
      + (Number.parseFloat(getComputedStyle(scroller).scrollPaddingBlockStart) || 0)
  const paneStart = pane ? layoutRect(pane).top + pane.clientTop : 0
  // The document scrolls in viewport pixels, nested panes in local pixels.
  const offset = (layoutRect(element).top - paneStart - inset) * (pane ? 1 : layoutZoom(element))
  const top = Math.max(0, Math.min(scroller.scrollTop + offset, scroller.scrollHeight - scroller.clientHeight))
  const arrived = () => Math.abs(scroller.scrollTop - top) <= 1
  if (arrived()) return true

  const stop = () => scroller.scrollTo({ top: scroller.scrollTop, behavior: 'instant' })
  const unwatch = watch(preferredMotion, (preference) => {
    if (preference === 'reduce') scroller.scrollTo({ top, behavior: 'instant' })
  }, { flush: 'sync' })
  signal.addEventListener('abort', stop, { once: true })
  try {
    const completion: unknown = scroller.scrollTo({ top, behavior: 'smooth' })
    if (completion instanceof Promise) await completion
    if (!arrived() && !signal.aborted) await waitForScrollEnd(pane ?? document, arrived, signal)
    return arrived()
  } finally {
    unwatch()
    signal.removeEventListener('abort', stop)
  }
}

function revealInReader(element: HTMLElement, block: ScrollLogicalPosition) {
  const pane = props.scrollContainer
  if (pane) {
    const inset = toolbarInset() + 12
    pane.scrollTop += layoutRect(element).top - layoutRect(pane).top - inset
  } else {
    element.scrollIntoView({ block, inline: 'nearest', behavior: 'instant' })
  }
}
async function scrollFragment(fragment?: string, { signal, animate = false }: {
  signal?: AbortSignal
  animate?: boolean
} = {}) {
  const key = documentKey.value
  const canScroll = () => !signal?.aborted && props.active && mode.value === 'preview' && documentKey.value === key
  if (!fragment || !canScroll()) return false
  linkError.value = ''
  await nextTick()
  if (!canScroll() || !article.value?.getClientRects().length) return false
  cancelHeadingJump()
  const target = headings.value.find((heading) => heading.id === fragment)?.element
    ?? headings.value.find((heading) => heading.element.dataset.headingAlias === fragment)?.element
  if (!target) {
    linkError.value = `已打开文档，但没有找到章节“${fragment}”。`
    await nextTick()
    if (canScroll() && linkNotice.value) {
      linkNotice.value.focus({ preventScroll: true })
      revealInReader(linkNotice.value, 'nearest')
    }
    return false
  }
  clearTimeout(scrollTimer)
  const previousFocus = document.activeElement
  if (animate && preferredMotion.value === 'no-preference') {
    const jump = new AbortController()
    headingJump = jump
    const arrived = await smoothlyRevealHeading(target, jump.signal)
    if (headingJump !== jump) return false
    headingJump = undefined
    if (!canScroll() || !target.isConnected) return false
    if (!arrived) {
      updateReadingPosition()
      return false
    }
  } else {
    revealInReader(target, 'start')
  }
  currentHeading.value = target.id
  jumpedToScrollTop = getScrollTop()
  if (document.activeElement === previousFocus || document.activeElement === document.body) {
    target.tabIndex = -1
    target.focus({ preventScroll: true })
  }
  reveal(target)
  return true
}
async function jumpToHeading(fragment: string) {
  if (mode.value === 'source') {
    mode.value = 'preview'
    await nextTick()
  }
  if (await scrollFragment(fragment, { animate: true })) emit('position', fragment)
}
function clearClauseHighlight() {
  if (highlightedClauseEl.value) {
    highlightedClauseEl.value.classList.remove('clause-focus-highlight')
    highlightedClauseEl.value = null
  }
  clauseNotice.value = null
}
function dismissClauseBanner() {
  clearClauseHighlight()
  emit('clearClause')
}
async function waitForVisibleArticle(canScroll: () => boolean): Promise<boolean> {
  await nextTick()
  for (let attempt = 0; attempt < 8; attempt++) {
    if (!canScroll()) return false
    if (article.value?.getClientRects().length) return true
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  }
  return Boolean(canScroll() && article.value?.getClientRects().length)
}
async function scrollClause(clauseId?: string, { signal, animate = true }: {
  signal?: AbortSignal
  animate?: boolean
} = {}) {
  clearClauseHighlight()
  const key = documentKey.value
  const canScroll = () => !signal?.aborted && props.active && documentKey.value === key
  if (!clauseId || !canScroll()) return false
  if (mode.value === 'source') {
    mode.value = 'preview'
    await nextTick()
  }
  if (!(await waitForVisibleArticle(canScroll)) || !article.value) return false
  const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(clauseId)
    : clauseId.replace(/["\\]/g, '\\$&')
  const target = props.sourceLine
    ? article.value.querySelector<HTMLElement>(`[data-source-line="${props.sourceLine}"]`)
    : article.value.querySelector<HTMLElement>(`[data-clause-id="${escaped}"], [data-clause-alt-id="${escaped}"]`)
  if (!target) {
    // Graceful fallback to nearest section heading when external edit removed the clause node (FR-07 #1 / AC-10)
    const fallbackTitle = props.fallbackSection?.trim().toLowerCase()
    const fallbackHeading = fallbackTitle
      ? headings.value.find(h => h.title.trim().toLowerCase() === fallbackTitle || h.title.trim().toLowerCase().includes(fallbackTitle))
      : headings.value[0]
    clauseNotice.value = { id: clauseId, fallback: true }
    if (fallbackHeading) {
      await scrollFragment(fallbackHeading.id, { signal, animate })
    }
    return false
  }
  // Ensure horizontal scroll inside wide tables brings sticky first-column identifier into full view
  const tableScroll = target.closest<HTMLElement>('.document-table-scroll')
  if (tableScroll) {
    tableScroll.scrollLeft = 0
  }
  // Apply non-color-only focus highlight & notice before scrolling so it is never lost on scroll interruption
  target.classList.add('clause-focus-highlight')
  highlightedClauseEl.value = target
  clauseNotice.value = { id: clauseId, fallback: false }

  const header = tableScroll?.querySelector<HTMLElement>('thead')
  const stickyHeaderHeight = header ? layoutRect(header).height : 0
  cancelHeadingJump()
  if (props.scrollContainer) {
    revealInReader(target, 'center')
  } else {
    target.scrollIntoView({
      block: 'center',
      inline: 'nearest',
      behavior: animate && preferredMotion.value === 'no-preference' ? 'smooth' : 'instant',
    })
  }
  if (stickyHeaderHeight > 0 && tableScroll) {
    const rowTop = layoutRect(target).top
    const scrollTop = layoutRect(tableScroll).top + stickyHeaderHeight + 8
    if (rowTop < scrollTop) {
      tableScroll.scrollTop = Math.max(0, tableScroll.scrollTop - (scrollTop - rowTop))
    }
  }
  target.tabIndex = -1
  target.focus({ preventScroll: true })
  reveal(target)
  return true
}
defineExpose({ jumpToHeading, jumpToClause: (clauseId: string) => scrollClause(clauseId, { animate: true }) })
watch(
  [readVersion, () => props.active],
  async ([version, active], _previous, cleanup) => {
    const document = documentKey.value
    const changedDocument = document !== displayedDocument
    if (changedDocument) {
      source.value = undefined
      currentHeading.value = ''
      linkError.value = ''
      jumpedToScrollTop = undefined
      clearTimeout(scrollTimer)
    }
    if (!active || (source.value && displayedVersion === version)) {
      loading.value = false
      return
    }
    const controller = new AbortController()
    cleanup(() => controller.abort())
    loading.value = true
    error.value = ''
    try {
      const next = props.supplied ?? (props.runId
        ? props.documentPath
          ? await loadAgentDocument(
              props.runId,
              props.specId,
              props.documentPath,
              controller.signal,
              props.jobId
            )
          : await loadAgentSource(props.runId, props.specId, controller.signal, props.jobId)
        : props.documentPath
          ? await loadDocument(props.specId, props.documentPath, controller.signal)
          : await loadSource(props.specId, controller.signal))
      if (!controller.signal.aborted) {
        displayedDocument = document
        displayedVersion = version
        source.value = next
        if (props.clause) {
          await scrollClause(props.clause, { signal: controller.signal, animate: false })
        } else if (changedDocument || props.fragment !== currentHeading.value) {
          await scrollFragment(props.fragment, { signal: controller.signal })
        }
      }
    } catch (e) {
      if (!controller.signal.aborted) error.value = errorMessage(e)
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  },
  { immediate: true }
)
watch([() => props.fragment, () => props.active, mode], ([fragment]) => {
  if (!fragment) linkError.value = ''
  if (!props.clause && source.value && !loading.value && fragment !== currentHeading.value) void scrollFragment(fragment)
})
watch(
  [() => props.clause, () => props.active, () => source.value],
  ([clause, active, loaded], _prev, onCleanup) => {
    if (!clause) {
      clearClauseHighlight()
      return
    }
    if (active && loaded && !loading.value) {
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      void scrollClause(clause, { signal: controller.signal, animate: true })
    }
  },
  { flush: 'post', immediate: true },
)
onBeforeUnmount(() => clearClauseHighlight())
function retrySource(event: MouseEvent) {
  (event.currentTarget as HTMLElement).closest<HTMLElement>('.preview')?.focus({ preventScroll: true })
  retry.value++
}
function followLink(event: MouseEvent) {
  const link =
    event.target instanceof Element
      ? event.target.closest<HTMLAnchorElement>('a[data-document-link]')
      : null
  if (!link) return
  event.preventDefault()
  if (props.supplied && !props.specReader) {
    emit('follow', link.dataset.documentLink ?? '')
    return
  }
  try {
    const target = resolveDocumentLink(currentPath.value, link.dataset.documentLink ?? '')
    if (target.path === currentPath.value) {
      const fragment = target.fragment || headings.value[0]?.id
      if (fragment) void jumpToHeading(fragment)
    } else emit('navigate', target.path, target.fragment)
  } catch (e) {
    linkError.value = errorMessage(e)
  }
}
</script>
<template>
  <Card
    class="panel preview block shadow-none"
    :class="{ 'preview-embedded': embedded, 'preview-wiki': supplied && !specReader }"
    role="region"
    :aria-label="supplied && !specReader ? '知识库正文' : documentPath ? '关联文档' : '主规格正文'"
    :data-reader-find="active ? findId : undefined"
    :data-reader-find-key="documentKey"
    tabindex="-1"
  >
    <Teleport :to="toolbarTarget ?? 'body'" :disabled="!toolbarTarget">
      <header ref="toolbar" class="reader-toolbar" :class="{ 'reader-toolbar-mounted': toolbarTarget }">
        <h2 v-if="!embedded && (!supplied || specReader)" class="reader-label">
          <FileText :size="16" aria-hidden="true" />
          {{ documentPath ? '关联文档' : '主规格' }}
        </h2>
        <slot name="references" />
        <div class="reader-tools">
          <Button v-if="source && active" type="button" variant="ghost" size="icon-xs" aria-label="在正文中查找"
            title="在正文中查找（Ctrl+F / ⌘F）" aria-keyshortcuts="Control+F Meta+F" :data-reader-find-trigger="findId">
            <Search :size="13" aria-hidden="true" />
          </Button>
          <div class="segmented" role="group" aria-label="正文显示方式">
            <Button type="button" variant="ghost" size="xs" :aria-pressed="mode === 'preview'" @click="mode = 'preview'">
              <BookOpen :size="12" aria-hidden="true" />
              预览
            </Button>
            <Button type="button" variant="ghost" size="xs" :aria-pressed="mode === 'source'" @click="mode = 'source'">
              <CodeXml :size="12" aria-hidden="true" />
              Markdown 原文
            </Button>
          </div>
        </div>
      </header>
    </Teleport>
    <p v-if="loading && source" class="muted" role="status">正在更新来源…</p>
    <Alert v-if="error" class="notice warning" role="alert">
      {{ error }}
      <p v-if="source">保留已读取内容：{{ dateLabel(source.readAt) }}</p>
      <Button variant="outline" :disabled="loading" @click="retrySource">重新读取</Button>
    </Alert>
    <div v-if="linkError" ref="linkNotice" class="notice warning" role="alert" tabindex="-1">
      <p>{{ linkError }}</p>
      <slot name="link-recovery" />
    </div>
    <div
      v-if="clauseNotice"
      class="clause-locate-banner"
      :class="{ 'is-fallback': clauseNotice.fallback }"
      role="status"
    >
      <span>
        <template v-if="documentPath && supplied && sourceLine">
          {{ clauseNotice.fallback ? '未找到对应位置，请核对现文。' : '已定位原文 · ' + clauseNotice.id }}
        </template>
        <template v-else-if="clauseNotice.fallback">
          原条款 <strong>{{ clauseNotice.id }}</strong> 位置已变化，已定位至邻近章节并建议刷新。
        </template>
        <template v-else>
          已定位条款 <strong>{{ clauseNotice.id }}</strong>（非纯色轮廓高亮）
        </template>
      </span>
      <div class="clause-locate-actions">
        <Button v-if="clauseNotice.fallback" type="button" variant="outline" size="sm" @click="retry++">刷新正文</Button>
        <Button type="button" variant="ghost" size="sm" @click="dismissClauseBanner">关闭提示</Button>
      </div>
    </div>
    <LoadingRegion :loading="loading && !source" variant="text" :rows="5" label="正在读取正文…" class="source-read">
      <div v-if="source && mode === 'preview'" class="reader-layout" :class="{ 'spec-layout': !embedded, 'with-outline': showOutline && headings.length > 1 }">
        <component
          :is="embedded ? DocumentOutline : PageOutline"
          :key="documentKey"
          v-if="showOutline && headings.length > 1"
          :headings="headings"
          :current="activeOutlineHeading"
          @select="jumpToHeading"
        />
        <!-- Only markdown-it output with raw HTML, images and unsafe links disabled. -->
        <article v-if="parts" ref="article" class="markdown document-markdown" @click="followLink">
          <div class="document-part" data-reader-find-content v-html="parts.intro" />
          <slot name="home-navigation" />
          <div class="document-part" data-reader-find-content v-html="parts.body" />
        </article>
        <article v-else ref="article" class="markdown document-markdown" data-reader-find-content @click="followLink" v-html="html" />
      </div>
      <pre v-else-if="source" class="source-text" data-reader-find-content>{{ source.text }}</pre>
      <Empty v-else-if="!error"><EmptyDescription>暂无正文</EmptyDescription></Empty>
      <LoadingIndicator :active="loading && !!source" placement="overlay" />
    </LoadingRegion>
    <Collapsible v-if="!embedded && (!supplied || specReader)" class="preview-note">
      <CollapsibleTrigger>阅读说明</CollapsibleTrigger>
      <CollapsibleContent>
        <p>相对链接在工作台内打开，外部链接在新窗口打开。图片不会自动加载。</p>
      </CollapsibleContent>
    </Collapsible>
  </Card>
</template>
<style scoped>
.preview {
  --document-width: 1280px;
  container: spec-reader / inline-size;
  min-inline-size: 0;
  padding: clamp(16px, 2.3vw, 32px);
  overflow: visible;
}
.preview-embedded {
  max-inline-size: var(--document-width);
  margin: 0 auto;
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
.reader-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding-block-end: 14px;
  margin-block-end: 20px;
  border-block-end: 1px solid var(--yss-colors-border);
}
.reader-label {
  display: flex;
  align-items: center;
  gap: 8px;
}
.reader-label svg {
  color: var(--brand-color-text-secondary);
}
.reader-tools {
  display: flex;
  align-items: center;
  gap: 6px;
}
.reader-toolbar-mounted { margin: 0; padding: 0; border: 0; }
.preview-embedded .reader-toolbar {
  justify-content: flex-end;
}
.segmented [aria-pressed='false'] {
  color: var(--brand-color-text-secondary);
}
.source-read :deep([data-loading-skeleton]) {
  min-height: 200px;
  padding-block: 20px;
}
.preview-note [data-slot='collapsible-trigger'] {
  width: fit-content;
  cursor: pointer;
}
.preview-note p {
  margin-top: 8px;
}
.reader-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  max-inline-size: var(--document-width);
  margin-inline: auto;
}
.document-markdown {
  min-inline-size: 0;
  color: var(--brand-color-text);
  font-size: 15px;
  line-height: 1.8;
}
.document-markdown > :deep(:is(h1, h2, h3, h4, h5, h6, p, ul, ol, blockquote, hr)),
.document-markdown :deep(.document-part > :is(h1, h2, h3, h4, h5, h6, p, ul, ol, blockquote, hr)) {
  max-inline-size: 720px;
}
.document-part { display: contents; }
.document-markdown :deep(:is(h1, h2, h3, h4, h5, h6)) {
  margin-block: 1.6em .55em;
  color: var(--yss-colors-text-title);
  font-weight: 650;
  line-height: 1.38;
  scroll-margin-block-start: 24px;
}
.document-markdown :deep(:first-child:is(h1, h2, h3, h4, h5, h6)) {
  margin-block-start: 0;
}
.document-markdown :deep(h1) {
  font-size: clamp(24px, 3.2cqi, 32px);
}
.document-markdown :deep(h2) {
  padding-block-end: 7px;
  border-block-end: 1px solid var(--yss-colors-border);
  font-size: clamp(19px, 2.45cqi, 23px);
}
.document-markdown :deep(h3) { font-size: 17px; }
.document-markdown :deep(:is(h4, h5, h6)) { font-size: 15px; }
.document-markdown :deep(a) {
  color: var(--yss-color-primary-control-active);
  text-underline-offset: .18em;
}
.document-markdown :deep(li + li) { margin-block-start: .3em; }
.document-markdown :deep(:not(pre) > code) {
  padding: .1em .3em;
  border-radius: 4px;
  background: var(--brand-color-fill-secondary);
  font-size: .87em;
}
.document-markdown :deep(.document-table) {
  margin-block: 16px 24px;
}
.document-markdown :deep(.document-table-hint) {
  display: none;
  margin: 0 0 6px;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  line-height: 1.4;
  text-align: end;
}
.document-markdown :deep(.document-table-hint:has(+ [data-overflow-x])) { display: block; }
.document-markdown :deep(.document-table-scroll) {
  max-inline-size: 100%;
  max-block-size: min(480px, 65dvh);
  overflow: auto;
  overscroll-behavior-inline: contain;
  border: 1px solid var(--yss-colors-border);
  border-radius: var(--brand-border-radius);
  background: var(--brand-color-bg-container);
}
.document-markdown :deep(:is(h1,h2,h3,h4,h5,h6)[tabindex="-1"]:focus) {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: 2px;
}
.document-markdown :deep(.clause-focus-highlight) {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: 3px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--yss-colors-primary-bg) 85%, transparent);
  scroll-margin-block-start: 72px;
}
.document-markdown :deep(tr.clause-focus-highlight td) {
  background: color-mix(in srgb, var(--yss-colors-primary-bg) 92%, transparent) !important;
  box-shadow: inset 0 2px 0 var(--yss-color-primary-control), inset 0 -2px 0 var(--yss-color-primary-control);
}
.document-markdown :deep(tr.clause-focus-highlight td:first-child) {
  box-shadow:
    inset 4px 0 0 var(--yss-color-primary-control),
    inset 0 2px 0 var(--yss-color-primary-control),
    inset 0 -2px 0 var(--yss-color-primary-control);
}
.clause-locate-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  margin-block-end: 12px;
  padding: 8px 12px;
  border: 1px solid var(--yss-color-primary-control);
  border-radius: 8px;
  background: var(--yss-colors-primary-bg);
  font-size: 13px;
}
.clause-locate-banner.is-fallback {
  border-color: var(--yss-colors-warning-border, #d99b26);
  background: var(--yss-colors-warning-bg, #fff9ec);
}
.clause-locate-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
@media (forced-colors: active) {
  .document-markdown :deep(.clause-focus-highlight) {
    outline: 3px solid Highlight;
  }
}
.document-markdown :deep(.document-table-scroll:focus-visible) {
  outline-offset: 2px;
}
.document-markdown :deep(.document-table table) {
  display: table;
  inline-size: 100%;
  border-collapse: separate;
  border-spacing: 0;
  overflow: visible;
  font-size: 13px;
  line-height: 1.65;
}
.document-markdown :deep(.document-table :is(th, td)) {
  min-inline-size: 9rem;
  max-inline-size: 31rem;
  border: 0;
  border-block-end: 1px solid var(--yss-colors-border);
  padding: 9px 13px;
  overflow-wrap: break-word;
  vertical-align: top;
}
.document-markdown :deep(.document-table thead th) {
  position: sticky;
  inset-block-start: 0;
  z-index: 2;
  background: var(--brand-color-fill-secondary);
  font-weight: 650;
  text-align: start;
}
.document-markdown :deep(.document-table tbody tr:last-child td) { border-block-end: 0; }
.document-markdown :deep(.document-table tbody tr:nth-child(even) td) { background: var(--brand-color-bg-layout); }
.document-markdown :deep(.document-table tbody tr:is(:hover, :focus-within) td) {
  background: var(--yss-colors-primary-bg);
}
.document-markdown :deep(.document-table-identifiers :is(th, td):first-child) {
  inline-size: 7.6rem;
  min-inline-size: 7.6rem;
  max-inline-size: 7.6rem;
  overflow-wrap: anywhere;
}
.document-markdown :deep(.document-table-identifiers td:first-child) {
  background: var(--brand-color-bg-container);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
.document-markdown :deep(.mermaid-diagram) {
  margin: 16px 0;
  padding: 16px;
  overflow: auto;
  border: 1px solid #dfe3ea;
  border-radius: 8px;
  background: #fff;
}
.document-markdown :deep(.mermaid-diagram svg) {
  display: block;
  height: auto;
  margin: 0 auto;
}
.document-markdown :deep(.mermaid-diagram p) {
  margin: 0;
}
@container spec-reader (width >= 900px) {
  .reader-layout.with-outline {
    grid-template-columns: minmax(0, 1fr) 190px;
    grid-template-areas: 'body outline';
    gap: clamp(24px, 3cqi, 40px);
  }
  .reader-layout.spec-layout.with-outline {
    grid-template-columns: minmax(0, 1fr) clamp(216px, 23cqi, 260px);
  }
  .with-outline .document-markdown { grid-area: body; }
}
@container spec-reader (width >= 390px) {
  .document-markdown :deep([data-overflow-x] .document-table-identifiers :is(th, td):first-child) {
    position: sticky;
    inset-inline-start: 0;
    box-shadow: 1px 0 var(--yss-colors-border);
  }
  .document-markdown :deep([data-overflow-x] .document-table-identifiers td:first-child) { z-index: 1; }
  .document-markdown :deep([data-overflow-x] .document-table-identifiers th:first-child) { z-index: 3; }
}
@container spec-reader (width < 620px) {
  .document-markdown :deep(.document-table-scroll) {
    max-block-size: none;
  }
}
</style>
