<script setup lang="ts">
import { ChevronDown, ChevronUp, Search, X } from '@lucide/vue'
import { useEventListener } from '@vueuse/core'
import { computed, nextTick, onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { readerHits, readerText, revealReaderHit, visibleHitRects } from '@/lib/reader-find'

const scopeSelector = '[data-reader-find]'
const contentSelector = '[data-reader-find-content]'
const triggerSelector = '[data-reader-find-trigger]'
const dialogSelector = '[role="dialog"][data-state="open"],[aria-modal="true"],[data-reader-find-layer]'
const popupSelector = '[role="listbox"],[role="menu"],[data-slot="popover-content"]'
const hiddenSelector = '[aria-hidden="true"],[hidden],[inert]'
const matchHighlight = 'yss-reader-find-match'
const currentHighlight = 'yss-reader-find-current'
const hasHighlights = typeof Highlight !== 'undefined' && !!globalThis.CSS?.highlights
const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘F' : 'Ctrl+F'

const scope = shallowRef<HTMLElement>()
const layer = shallowRef<HTMLElement>()
const text = shallowRef<ReturnType<typeof readerText>>([])
const query = shallowRef('')
const hits = computed(() => readerHits(text.value, query.value))
const index = shallowRef(0)
const hit = computed(() => hits.value[index.value])
const fallback = shallowRef<{ rect: DOMRect; current: boolean }[]>([])
const input = useTemplateRef<HTMLInputElement>('input')
const status = computed(() => {
  if (!query.value.trim()) return ''
  if (!hits.value.length) return '无匹配'
  const count = `${index.value + 1} / ${hits.value.length}`
  return hit.value?.label ? `${count} · ${hit.value.label}` : count
})

let invoker: HTMLElement | undefined
let contentObserver: MutationObserver | undefined
let visibilityObserver: MutationObserver | undefined
let frame = 0

function visible(element: HTMLElement) {
  return element.isConnected && !element.closest(hiddenSelector) && element.getClientRects().length > 0
}

function currentScope(target: Element | null) {
  if (scope.value && target?.closest('.reader-find') && visible(scope.value)) return scope.value
  const dialog = Array.from(document.querySelectorAll<HTMLElement>(dialogSelector)).filter(visible).at(-1)
  const scopes = Array.from((dialog ?? document).querySelectorAll<HTMLElement>(scopeSelector))
    .filter((element) => visible(element) && element.querySelector(contentSelector))
  const id = target?.closest<HTMLElement>(triggerSelector)?.dataset.readerFindTrigger
  if (id) return scopes.find((element) => element.dataset.readerFind === id)
  return scopes.find((element) => target && element.contains(target))
    ?? scopes.find((element) => element.dataset.readerFindType === 'diff')
    ?? scopes[0]
}

function clearHighlights() {
  if (hasHighlights) {
    CSS.highlights.delete(matchHighlight)
    CSS.highlights.delete(currentHighlight)
  }
  fallback.value = []
  cancelAnimationFrame(frame)
}

function scheduleFallback() {
  if (hasHighlights || !scope.value) return
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => {
    fallback.value = hits.value.flatMap((match) => visibleHitRects(match.range)
      .map((rect) => ({ rect, current: match === hit.value })))
  })
}

function paintMatches() {
  clearHighlights()
  if (!hasHighlights || !hits.value.length) return
  const matches = new Highlight()
  for (const match of hits.value) matches.add(match.range)
  CSS.highlights.set(matchHighlight, matches)
}

function revealCurrent() {
  if (!hit.value) return
  if (hasHighlights) {
    const active = new Highlight(hit.value.range)
    active.priority = 1
    CSS.highlights.set(currentHighlight, active)
  }
  revealReaderHit(hit.value.range)
  scheduleFallback()
}

function step(direction: number) {
  if (!hits.value.length) return
  index.value = (index.value + direction + hits.value.length) % hits.value.length
  revealCurrent()
}

function onEnter(event: KeyboardEvent) {
  if (event.target !== input.value || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  step(event.shiftKey ? -1 : 1)
}

function close(restoreFocus = true) {
  const returnTo = invoker
  invoker = undefined
  contentObserver?.disconnect()
  visibilityObserver?.disconnect()
  clearHighlights()
  scope.value = undefined
  layer.value = undefined
  text.value = []
  query.value = ''
  if (restoreFocus && returnTo && visible(returnTo)) returnTo.focus({ preventScroll: true })
}

async function start(element: HTMLElement, trigger: Element | null) {
  if (scope.value !== element) {
    close(false)
    invoker = trigger instanceof HTMLElement && trigger !== document.body ? trigger : element
    layer.value = element.closest<HTMLElement>(dialogSelector) ?? document.body
    scope.value = element
    text.value = readerText(element)
    const key = element.dataset.readerFindKey
    contentObserver = new MutationObserver((records) => {
      if (key !== element.dataset.readerFindKey || !element.hasAttribute('data-reader-find')) {
        close(false)
        return
      }
      const contentChanged = records.some(({ target, addedNodes, removedNodes }) => {
        const targetElement = target instanceof Element ? target : target.parentElement
        return targetElement?.closest(contentSelector)
          || [...addedNodes, ...removedNodes].some((node) => node instanceof Element
            && (node.matches(contentSelector) || node.querySelector(contentSelector)))
      })
      if (contentChanged) text.value = readerText(element)
    })
    contentObserver.observe(element, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-reader-find', 'data-reader-find-key', 'hidden'],
    })
    visibilityObserver = new MutationObserver(() => {
      if (!visible(element)) close(false)
    })
    visibilityObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-hidden', 'hidden', 'inert'],
    })
  }
  await nextTick()
  input.value?.focus({ preventScroll: true })
  input.value?.select()
}

watch(hits, () => {
  index.value = 0
  paintMatches()
  revealCurrent()
}, { flush: 'post' })

useEventListener(window, 'keydown', (event: KeyboardEvent) => {
  if (event.isComposing || event.keyCode === 229) return
  const target = event.target instanceof Element ? event.target : null
  if (event.key === 'Escape' && scope.value && visible(scope.value)) {
    if (target?.closest(popupSelector)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    close(!!target?.closest('.reader-find'))
    return
  }
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return
  const element = currentScope(target)
  if (!element) return
  event.preventDefault()
  event.stopImmediatePropagation()
  void start(element, target)
}, { capture: true })

useEventListener(document, 'click', (event: MouseEvent) => {
  const trigger = event.target instanceof Element ? event.target.closest<HTMLElement>(triggerSelector) : null
  if (!trigger) return
  const element = currentScope(trigger)
  if (element) void start(element, trigger)
})

useEventListener(window, 'scroll', scheduleFallback, { capture: true, passive: true })
useEventListener(window, 'resize', scheduleFallback, { passive: true })
onBeforeUnmount(() => close(false))
</script>

<template>
  <Teleport v-if="scope && layer" :to="layer">
    <form
      role="search"
      :aria-label="scope.dataset.readerFindType === 'diff' ? '查找当前差分' : '查找当前文档'"
      class="reader-find"
      :class="{ 'in-dialog': layer.matches(dialogSelector) }"
      @submit.prevent
      @keydown.enter="onEnter"
    >
      <label class="reader-find-field">
        <Search :size="16" aria-hidden="true" />
        <input
          ref="input"
          v-model="query"
          type="text"
          autocomplete="off"
          spellcheck="false"
          aria-label="查找文字"
          :placeholder="scope.dataset.readerFindType === 'diff' ? '在当前差分中查找' : '在当前文档中查找'"
        />
      </label>
      <output class="reader-find-status" aria-live="polite" aria-atomic="true">{{ status }}</output>
      <div class="reader-find-actions">
        <Button type="button" variant="ghost" size="icon-xs" aria-label="上一处" title="上一处（Shift+Enter）"
          :disabled="!hits.length" @click="step(-1)">
          <ChevronUp :size="14" aria-hidden="true" />
        </Button>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="下一处" title="下一处（Enter）"
          :disabled="!hits.length" @click="step(1)">
          <ChevronDown :size="14" aria-hidden="true" />
        </Button>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="关闭查找" :title="`关闭查找（Esc） · ${shortcut}`" @click="close()">
          <X :size="14" aria-hidden="true" />
        </Button>
      </div>
    </form>
  </Teleport>
  <Teleport v-if="fallback.length" to="body">
    <div
      v-for="({ rect, current }, i) in fallback" :key="i" class="reader-find-fallback"
      :class="{ 'is-current': current }" aria-hidden="true"
      :style="{ left: rect.x + 'px', top: rect.y + 'px', width: rect.width + 'px', height: rect.height + 'px' }"
    />
  </Teleport>
</template>

<style>
::highlight(yss-reader-find-match) {
  background-color: #ffe49a;
  color: #302206;
  text-decoration: underline;
}
::highlight(yss-reader-find-current) {
  background-color: #ffa33d;
  color: #2a1702;
  text-decoration: underline 2px;
}
.reader-find-fallback {
  position: fixed;
  z-index: 99;
  pointer-events: none;
  border-block-end: 1px solid #8b6200;
  background: rgb(255 210 85 / 24%);
}
.reader-find-fallback.is-current {
  border-block-end: 2px solid #c46200;
  background: rgb(255 163 61 / 36%);
}
.reader-find {
  position: fixed;
  z-index: 100;
  inset-block-start: 14px;
  inset-inline-end: 20px;
  max-inline-size: calc(100% - 24px);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  padding: 6px;
  border: 1px solid var(--yss-colors-border);
  border-radius: 12px;
  background: var(--brand-color-bg-elevated);
  color: var(--brand-color-text);
  box-shadow: 0 8px 24px rgb(12 24 48 / 16%);
}
.reader-find.in-dialog {
  position: absolute;
  inset-block-start: 62px;
  inset-inline-end: 12px;
}
.reader-find-field {
  display: flex;
  align-items: center;
  gap: 6px;
  min-inline-size: 0;
  padding: 4px 8px;
  border: 1px solid var(--yss-colors-border);
  border-radius: 6px;
}
.reader-find-field:focus-within {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: 1px;
}
.reader-find-field input {
  inline-size: clamp(126px, 18vw, 230px);
  min-inline-size: 0;
  max-inline-size: 100%;
  background: transparent;
  outline: none;
  font: inherit;
}
.reader-find-status {
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.reader-find-actions {
  display: flex;
}
</style>
