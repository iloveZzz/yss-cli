<script setup lang="ts" generic="T">
import { layoutRect } from '@/lib/layout-geometry'
import { computed, inject, onMounted, onScopeDispose, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { botHistoryKey } from '../hooks/botHistory'

const props = defineProps<{
  items: readonly T[]
  identity: (item: T) => string
  version: (item: T) => string | number
  estimate: (item: T, width: number) => number
  keep: (item: T) => boolean
  scope: string
  target?: string
  gap: number
}>()

const preserveSelector = [
  '[data-scroll-anchor]', '[data-preserve]', '.process-group[data-open]', '.assistant-a2ui',
  'details[open]', '[aria-expanded="true"][data-card-toggle]', '.assistant-chart-toggle[data-state="open"]',
].join(', ')
const root = useTemplateRef<HTMLElement>('root')
const heights = inject(botHistoryKey, () => undefined)()?.heights ?? new Map<string, number>()
const width = ref(720)
const revision = ref(0)
const range = shallowRef<[number, number]>()
const retained = shallowRef(new Set<string>())
const nodes = new Map<string, HTMLElement>()
let viewport: HTMLElement | null = null
let frame: number | undefined
let dirty = false

function heightKey(item: T, pixels: number) {
  return JSON.stringify([props.scope, props.identity(item), props.version(item), pixels])
}
const metrics = computed(() => {
  const indices = new Map<string, number>()
  const pinned: number[] = []
  const rows = props.items.map((item, i) => {
    const id = props.identity(item)
    indices.set(id, i)
    if (props.keep(item)) pinned.push(i)
    const key = heightKey(item, width.value)
    return { id, key, estimate: props.estimate(item, width.value) }
  })
  return { indices, rows, pinned }
})
const layout = computed(() => {
  void revision.value
  const { rows, indices } = metrics.value
  const offsets = [0]
  for (const row of rows) {
    const height = heights.get(row.key) ?? row.estimate
    offsets.push(offsets[offsets.length - 1]! + height + props.gap)
  }
  return { offsets, indices }
})

function at(y: number) {
  const { offsets } = layout.value
  let lo = 0
  let hi = props.items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (offsets[mid + 1]! <= y) lo = mid + 1
    else hi = mid
  }
  return lo
}
function topFor(id: string) {
  const index = layout.value.indices.get(id)
  if (index === undefined || !root.value) return undefined
  return layoutRect(root.value).top + layout.value.offsets[index]!
}
defineExpose({ topFor })

// The visible range uses pixel coordinates so changes in measured height and
// prepending history don't depend on indices remaining stable.
const slices = computed(() => {
  const { offsets } = layout.value
  const length = props.items.length
  const [start, end] = range.value ?? [Math.max(0, offsets[length]! - 1500), offsets[length]!]
  const first = length <= 4 ? 0 : at(start)
  const last = length <= 4 ? length : Math.min(length, at(end) + 1)
  let cursor = 0
  const shown = []
  const indices = new Set(metrics.value.pinned)
  for (let i = first; i < last; i++) indices.add(i)
  for (const id of [...retained.value, props.target]) {
    const i = id === undefined ? undefined : layout.value.indices.get(id)
    if (i !== undefined) indices.add(i)
  }
  for (const i of [...indices].sort((a, b) => a - b)) {
    const item = props.items[i]!
    const id = metrics.value.rows[i]!.id
    const height = offsets[i + 1]! - offsets[i]! - props.gap
    const buffer = (end - start) * 0.375
    const eager = offsets[i]! < end - buffer && offsets[i + 1]! > start + buffer
    shown.push({ item, id, height, eager, before: offsets[i]! - cursor })
    cursor = offsets[i + 1]!
  }
  return { shown, after: offsets[length]! - cursor }
})

function rememberHeight(el: HTMLElement, key: string, height: number) {
  if (!height || heights.get(key) === height || el.querySelector('.bot-reply-pending, .bot-round-loading')) return
  heights.set(key, height)
  if (heights.size > 16000) heights.delete(heights.keys().next().value!)
  dirty = true
}

function update() {
  frame = undefined
  if (!viewport || !root.value) return
  const rect = layoutRect(root.value)
  width.value = Math.max(1, Math.round(rect.width))
  const h = viewport.clientHeight
  const top = layoutRect(viewport).top
  const y = top - rect.top
  const from = y - h * 1.5
  const to = y + h * 2.5
  const keep = new Set<string>()
  const selection = window.getSelection()
  const { indices, rows } = metrics.value
  for (const [id, el] of nodes) {
    const i = indices.get(id)
    if (i === undefined) continue
    // A version change can invalidate the height without triggering ResizeObserver.
    // Keep mounted rows by their actual bounds, even while other rows are estimates.
    const bounds = layoutRect(el)
    const key = rows[i]!.key
    if (!heights.has(key) && Math.round(bounds.width) === width.value) rememberHeight(el, key, bounds.height)
    if (bounds.top <= top + 4 * h && bounds.bottom + props.gap >= top - 3 * h) {
      keep.add(id)
    } else if (el.contains(document.activeElement) || (selection && !selection.isCollapsed && selection.containsNode(el, true)) ||
        el.querySelector(preserveSelector)) {
      keep.add(id)
    }
  }
  if (dirty) {
    dirty = false
    revision.value++
  }
  if (keep.size !== retained.value.size || [...keep].some(id => !retained.value.has(id))) retained.value = keep
  const old = range.value
  if (!old || at(old[0]) !== at(from) || at(old[1]) !== at(to)) range.value = [from, to]
}
function schedule() {
  frame ??= requestAnimationFrame(update)
}

const observer = new ResizeObserver(entries => {
  for (const entry of entries) {
    if (entry.target === root.value || entry.target === viewport) continue
    const el = entry.target as HTMLElement
    const id = el.dataset.windowId
    if (!id || nodes.get(id) !== el || !el.isConnected) continue
    const index = metrics.value.indices.get(id)
    if (index === undefined) continue
    // A splitter resize can deliver row measurements before the next frame
    // updates the window width. Store each observation at its actual width.
    const pixels = Math.round(entry.contentRect.width)
    if (!pixels) continue
    const key = heightKey(props.items[index]!, pixels)
    rememberHeight(el, key, entry.borderBoxSize[0]?.blockSize ?? el.offsetHeight)
  }
  schedule()
})
function bind(id: string, node: unknown) {
  const old = nodes.get(id)
  if (old === node) return
  if (old) observer.unobserve(old)
  if (node instanceof HTMLElement) {
    nodes.set(id, node)
    observer.observe(node)
  } else nodes.delete(id)
}
onMounted(() => {
  viewport = root.value!.closest('.bot-conversation')
  viewport?.addEventListener('scroll', schedule, { passive: true })
  if (viewport) observer.observe(viewport)
  observer.observe(root.value!)
  // The parent restores the reading position after mount. Sampling scrollTop
  // here would mount and request the head of the timeline before the tail.
  width.value = Math.max(1, Math.round(layoutRect(root.value!).width))
  schedule()
})
watch(() => props.items, schedule, { flush: 'post' })
onScopeDispose(() => {
  observer.disconnect()
  viewport?.removeEventListener('scroll', schedule)
  if (frame !== undefined) cancelAnimationFrame(frame)
})
</script>

<template>
  <div ref="root" class="bot-window" :style="{ '--row-gap': gap + 'px' }">
    <div v-for="entry in slices.shown" :key="entry.id" :ref="el => bind(entry.id, el)"
      :data-window-id="entry.id" class="bot-window-item" :style="{ marginTop: entry.before + 'px', '--estimated': entry.height + 'px' }">
      <slot :item="entry.item" :eager="entry.eager" />
    </div>
    <div v-if="slices.after" :style="{ height: slices.after + 'px' }" />
  </div>
</template>

<style scoped>
.bot-window { display: flex; flex-direction: column; min-width: 0; }
.bot-window-item { display: grid; min-width: 0; grid-template-columns: minmax(0,1fr); gap: var(--row-gap); margin-bottom: var(--row-gap); }
.bot-window-item:has(.bot-reply-pending, .bot-round-loading) { min-height: var(--estimated); }
.bot-window-item:last-child { margin-bottom: 0; }
</style>
