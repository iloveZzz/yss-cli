<script setup lang="ts">
import { layoutRect } from '@/lib/layout-geometry'
import { ChevronDown, ChevronRight, ListTree } from '@lucide/vue'
import { computed, ref, useId, useTemplateRef, watch } from 'vue'
import { useResizeObserver } from '@vueuse/core'
import ControlTooltip from '@/components/ControlTooltip.vue'

type Heading = { id: string; title: string; level: number }
const props = defineProps<{ headings: Heading[]; current: string; wiki?: boolean }>()
const emit = defineEmits<{ select: [id: string] }>()
const listId = useId()
const list = useTemplateRef<HTMLUListElement>('list')
const open = ref(false)
const pinned = ref(new Set<string>())
const folded = ref(new Set<string>())

// Attach skipped heading levels to the nearest preceding shallower heading.
const rows = computed(() => {
  const path: Heading[] = []
  return props.headings.map((heading, index) => {
    while (path.length && path[path.length - 1].level >= heading.level) path.pop()
    const parents = path.map(item => item.id)
    path.push(heading)
    const hasChildren = props.headings[index + 1]?.level > heading.level
    return { id: heading.id, title: heading.title, parents, hasChildren }
  })
})
const currentPath = computed(() => {
  const active = rows.value.find(row => row.id === props.current)
  return new Set(active ? [...active.parents, active.id] : [])
})
watch(currentPath, path => {
  for (const id of path) folded.value.delete(id)
})
function expanded(id: string) {
  return !folded.value.has(id) && (pinned.value.has(id) || currentPath.value.has(id))
}
const visible = computed(() => rows.value.filter(row =>
  row.parents.every((id, index) => index === 0 || expanded(id))
))
function toggle(id: string, parents: string[]) {
  if (expanded(id)) {
    pinned.value.delete(id)
    folded.value.add(id)
  } else {
    folded.value.delete(id)
    // A manually opened nested branch must stay reachable as the reader moves on.
    for (const parent of parents) pinned.value.add(parent)
    pinned.value.add(id)
  }
}
function select(id: string) {
  open.value = false
  folded.value.delete(id)
  emit('select', id)
}
function revealCurrent() {
  const viewport = list.value
  if (!viewport?.clientHeight) return
  const active = viewport.querySelector<HTMLElement>('[aria-current="location"]')
  if (!active) return
  const bounds = layoutRect(viewport)
  const item = layoutRect(active)
  if (item.bottom > bounds.bottom - 14) viewport.scrollTop += item.bottom - bounds.bottom + 14
  else if (item.top < bounds.top + 14) viewport.scrollTop += item.top - bounds.top - 14
}
useResizeObserver(list, revealCurrent)
watch(() => props.current, revealCurrent, { flush: 'post' })
</script>

<template>
  <nav class="page-outline" :class="{ 'wiki-outline': wiki, 'is-open': open }" aria-label="本页目录">
    <template v-if="!wiki">
      <button class="outline-toggle" type="button" :aria-expanded="open" :aria-controls="listId" @click="open = !open">
        <ListTree :size="16" aria-hidden="true" />本页目录
        <ChevronDown :size="14" aria-hidden="true" />
      </button>
      <p class="outline-title" aria-hidden="true"><ListTree :size="16" />本页目录</p>
    </template>
    <ul :id="listId" ref="list" v-scroll-edges class="outline-list scroll-fade-y">
      <li v-for="row in visible" :key="row.id" :aria-level="row.parents.length + 1"
        :style="{ '--depth': row.parents.length }">
        <button v-if="row.hasChildren && row.parents.length" type="button" class="branch-toggle"
          :aria-label="(expanded(row.id) ? '收起' : '展开') + row.title" :aria-expanded="expanded(row.id)"
          @click="toggle(row.id, row.parents)">
          <ChevronRight :size="13" aria-hidden="true" />
        </button>
        <button v-if="wiki" type="button" class="outline-link wiki-outline-link"
          :aria-current="row.id === current ? 'location' : undefined" @click="select(row.id)">
          {{ row.title }}
        </button>
        <ControlTooltip v-else :label="row.title" side="left">
          <button type="button" class="outline-link"
            :aria-current="row.id === current ? 'location' : undefined" @click="select(row.id)">
            <span>{{ row.title }}</span>
          </button>
        </ControlTooltip>
      </li>
    </ul>
  </nav>
</template>

<style scoped>
.page-outline {
  min-inline-size: 0;
  color: var(--brand-color-text);
  background: var(--workbench-glass-pane);
  border: 1px solid var(--workbench-glass-edge);
  border-radius: 14px;
}
.wiki-outline { border: 0; background: none; block-size: 100%; }
.outline-title, .outline-toggle {
  align-items: center;
  gap: 7px;
  margin: 0;
  font-weight: 650;
  font-size: 13px;
  line-height: 20px;
}
.outline-title { display: none; }
.outline-toggle { display: flex; padding: 8px 12px; inline-size: 100%; }
.outline-toggle > :last-child { margin-inline-start: auto; }
.outline-toggle[aria-expanded=true] > :last-child { rotate: 180deg; }
.outline-list {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow: auto;
  overscroll-behavior: contain;
}
.wiki-outline .outline-list { block-size: 100%; }
.outline-list li {
  --step: 18px;
  --indent: calc(10px + var(--depth) * var(--step));
  position: relative;
  padding-block: 1px;
}
.outline-list li::before {
  content: '';
  position: absolute;
  inset-block: 0;
  inset-inline-start: 10px;
  inline-size: calc(var(--depth) * var(--step));
  background: repeating-linear-gradient(to right, var(--yss-colors-border) 0 1px, transparent 1px var(--step));
  pointer-events: none;
}
.outline-link {
  position: relative;
  display: flex;
  align-items: center;
  inline-size: 100%;
  padding: 5px 3px 5px calc(var(--indent) - 5px);
  min-block-size: 30px;
  font-size: 12px;
  line-height: 18px;
  text-align: start;
  color: var(--brand-color-text-secondary);
}
li[aria-level="1"] .outline-link { font-size: 12.5px; font-weight: 650; color: var(--brand-color-text); }
li[aria-level="2"] .outline-link { font-weight: 520; color: var(--brand-color-text); }
.outline-link:not(.wiki-outline-link) { --press-fill: transparent; }
.outline-link span {
  transition: background-color var(--workbench-press-release) ease-out;
  padding: 1px 5px;
  border-radius: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.wiki-outline-link {
  padding: 6px 8px 6px var(--indent);
  overflow-wrap: anywhere;
  border-radius: 6px;
}
.outline-link:hover span, .wiki-outline-link:hover { background: var(--brand-color-fill-secondary); }
.outline-link[aria-current] span, .outline-list .wiki-outline-link[aria-current] {
  background: var(--yss-colors-primary-bg);
  color: var(--yss-color-primary-control-active);
}
.outline-list .outline-link:is([data-touch-pressed], :active:not(:where([data-touch-input] *))) span {
  transition-duration: 0s;
  background-color: var(--workbench-press-surface);
}
.branch-toggle {
  position: absolute;
  z-index: 1;
  inset-inline-start: calc(var(--indent) - var(--step));
  inset-block-start: 1px;
  display: grid;
  place-items: center;
  inline-size: var(--step);
  block-size: 30px;
  color: var(--brand-color-text-secondary);
}
.branch-toggle[aria-expanded=true] svg { rotate: 90deg; }
.branch-toggle:hover { color: var(--yss-color-primary-control-active); }
button:focus-visible { outline: 2px solid var(--workbench-nav-focus, currentColor); outline-offset: -2px; }
@container spec-reader (width < 900px) {
  .page-outline:not(.is-open) .outline-list { display: none; }
  .outline-list { max-block-size: min(22rem, 50dvh); margin: 0 10px 10px; }
}
@container spec-reader (width >= 900px) {
  .page-outline {
    grid-area: outline;
    position: sticky;
    inset-block-start: 16px;
    align-self: start;
    padding: 14px 12px 12px;
    background-image: linear-gradient(125deg, #ffffff9e, #e8effd57 75%);
    box-shadow: var(--workbench-glass-panel-shadow);
  }
  .outline-toggle { display: none; }
  .outline-title { display: flex; margin-bottom: 10px; }
  .outline-list { max-block-size: min(42rem, 70dvh); }
}
@media (width < 720px), (pointer: coarse) {
  .outline-toggle, .outline-link, .branch-toggle { min-block-size: 44px; }
  .outline-list li { --step: 24px; }
}
@media (forced-colors: active) {
  .outline-link[aria-current] span, .wiki-outline-link[aria-current] { outline: 1px solid Highlight; outline-offset: -1px; }
  button:focus-visible { outline-color: Highlight; }
}
</style>
