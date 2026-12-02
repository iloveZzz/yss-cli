<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useTemplateRef, watchEffect } from 'vue'
import { useResizeObserver } from '@vueuse/core'
import { BookOpen, FileText, Folder, House, Layers3, Maximize, Minus, Plus } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { vWorkbenchArrival } from '@/hooks/useWorkbenchMotion'
import { materialLabel, nodeKindLabel, type GraphEdge, type GraphLayout, type GraphNode, type Placement } from '../schemas/graph'

const props = defineProps<{
  layout: GraphLayout
  edges: GraphEdge[]
  selected: string
  selection: number
  activeEdge?: string
  pathEdges: Set<string>
  pathNodes: Set<string>
}>()
const emit = defineEmits<{ node: [id: string]; edge: [id: string] }>()
const viewport = useTemplateRef<HTMLElement>('viewport')
const plane = useTemplateRef<HTMLElement>('plane')
const canvas = useTemplateRef<HTMLCanvasElement>('canvas')
const frameWidth = ref(0)
const customZoom = ref<number>()
const hover = ref<string>()
const dragging = ref(false)
const fitZoom = computed(() => Math.max(.75, Math.min(1, (frameWidth.value || props.layout.width) / props.layout.width)))
const zoom = computed(() => customZoom.value ?? fitZoom.value)
const hasHorizontalOverflow = computed(() => frameWidth.value > 0 && props.layout.width * zoom.value > frameWidth.value + 1)
const size = (scale: number) => ({ width: props.layout.width * scale + 'px', height: props.layout.height * scale + 'px' })
const icons = { home: House, directory: Layers3, page: BookOpen, material: FileText }
const icon = (node: GraphNode) => node.kind === 'directory' && node.branch.kind === 'folder' ? Folder : icons[node.kind]

useResizeObserver(viewport, ([entry]) => {
  if (entry.contentRect.width <= 0) return
  const initial = frameWidth.value === 0
  frameWidth.value = entry.contentRect.width
  if (initial) void reveal(props.selected)
})

async function changeZoom(amount: number) {
  const el = viewport.value
  if (!el) return
  const x = (el.scrollLeft + el.clientWidth / 2) / zoom.value
  const y = (el.scrollTop + el.clientHeight / 2) / zoom.value
  customZoom.value = Math.min(1.65, Math.max(.75, Number((zoom.value + amount).toFixed(2))))
  await nextTick()
  el.scrollTo(x * zoom.value - el.clientWidth / 2, y * zoom.value - el.clientHeight / 2)
}

async function reveal(id: string, center = false) {
  await nextTick()
  const el = viewport.value
  const item = props.layout.placements.find(placement => placement.node.id === id)
  if (!el?.clientWidth || !item) return
  const { x, y, width, height } = item
  const scale = zoom.value
  if (center || x * scale < el.scrollLeft || (x + width) * scale > el.scrollLeft + el.clientWidth) {
    el.scrollLeft = (x + width / 2) * scale - el.clientWidth / 2
  }
  if (center || y * scale < el.scrollTop || (y + height) * scale > el.scrollTop + el.clientHeight) {
    el.scrollTop = (y + height / 2) * scale - el.clientHeight / 2
  }
}
defineExpose({ reveal })

async function resetView() {
  customZoom.value = undefined
  await reveal(props.selected, true)
}
type Curve = { edge: GraphEdge; path: Path2D; d: string; x: number; y: number; side: number; strength: number }
let curves: Curve[] = []
const related = shallowRef<Curve[]>([])

function drawPath(edge: GraphEdge, from: Placement, to: Placement, strength: number): Curve {
  const sameColumn = from.x === to.x
  const right = sameColumn || from.x < to.x
  const offset = edge.kind === 'hierarchy' ? -7 : right ? 6 : -2
  const fromX = from.x + (right ? from.width + 2 : -2)
  const fromY = from.y + from.height / 2 + offset
  const x = to.x + (sameColumn || !right ? to.width + 4 : -4)
  const y = to.y + to.height / 2 + (sameColumn ? -offset : offset)
  const side = sameColumn || !right ? 1 : -1
  const bend = sameColumn ? Math.min(76, 35 + Math.abs(y - fromY) * .08)
    : Math.max(23, Math.abs(x - fromX) * .42)
  const d = `M ${fromX} ${fromY} C ${fromX + (right ? bend : -bend)} ${fromY} ${x + side * bend} ${y} ${x} ${y}`
  return { edge, path: new Path2D(d), d, x, y, side, strength }
}

watchEffect(() => {
  const surface = canvas.value
  const context = surface?.getContext('2d')
  if (!surface || !context) return
  const { width, height, placements } = props.layout
  const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(10_000_000 / (width * height)))
  const pixels = { width: Math.ceil(width * ratio), height: Math.ceil(height * ratio) }
  if (surface.width !== pixels.width || surface.height !== pixels.height) {
    surface.width = pixels.width
    surface.height = pixels.height
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  context.clearRect(0, 0, width, height)
  const byId = new Map(placements.map(item => [item.node.id, item]))
  curves = props.edges.flatMap(edge => {
    const from = byId.get(edge.source.id)
    const to = byId.get(edge.target.id)
    if (!from || !to) return []
    const strong = edge.id === props.activeEdge || edge.id === hover.value
    const nearby = !props.pathEdges.size && (edge.source.id === props.selected || edge.target.id === props.selected)
    return [drawPath(edge, from, to, strong ? 3 : props.pathEdges.has(edge.id) ? 2 : nearby ? 1 : 0)]
  }).sort((a, b) => a.strength - b.strength)

  related.value = curves.filter(line => line.strength === 1)
  const color = getComputedStyle(surface).color
  for (const line of curves) {
    const hierarchy = line.edge.kind === 'hierarchy'
    context.strokeStyle = color
    context.globalAlpha = line.strength > 1 ? 1 : props.pathEdges.size ? .14 : .38
    context.lineWidth = [1.15, 1.15, 2.45, 3][line.strength]
    context.lineCap = 'round'
    context.setLineDash(hierarchy ? [5, 5] : [])
    context.stroke(line.path)
    if (!hierarchy) {
      const arrow = line.strength > 1 ? 7 : 5
      context.beginPath()
      context.moveTo(line.x, line.y)
      context.lineTo(line.x + line.side * arrow, line.y - arrow * .63)
      context.lineTo(line.x + line.side * arrow, line.y + arrow * .63)
      context.closePath()
      context.fillStyle = color
      context.fill()
    }
  }
  context.globalAlpha = 1
}, { flush: 'post' })

let drag: { id: number; x: number; y: number; left: number; top: number } | undefined
let moved = false
function startPan(event: PointerEvent) {
  moved = false
  const el = viewport.value
  if (!el || event.pointerType !== 'mouse' || event.button !== 0 || drag) return
  if (event.target instanceof Element && event.target.closest('button')) return
  if (el.clientWidth >= el.scrollWidth && el.clientHeight >= el.scrollHeight) return
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop }
}
function endPan(event: PointerEvent) {
  if (event.pointerId !== drag?.id) return
  drag = undefined
  dragging.value = false
  if (viewport.value?.hasPointerCapture(event.pointerId)) viewport.value.releasePointerCapture(event.pointerId)
}
function movePan(event: PointerEvent) {
  const el = viewport.value
  if (!el || drag?.id !== event.pointerId) return
  if (!event.buttons) {
    endPan(event)
    return
  }
  const dx = event.clientX - drag.x
  const dy = event.clientY - drag.y
  if (!moved && Math.hypot(dx, dy) < 5) return
  if (!moved) el.setPointerCapture(event.pointerId)
  moved = true
  dragging.value = true
  hover.value = undefined
  el.scrollTo(drag.left - dx, drag.top - dy)
}

function edgeAt(event: MouseEvent) {
  const bounds = plane.value?.getBoundingClientRect()
  const context = canvas.value?.getContext('2d')
  if (!bounds || !context) return
  const x = (event.clientX - bounds.left) / zoom.value
  const y = (event.clientY - bounds.top) / zoom.value
  context.save()
  context.setTransform(1, 0, 0, 1, 0, 0)
  context.setLineDash([])
  let found: Curve | undefined
  for (const tolerance of [4, 9, 14]) {
    context.lineWidth = tolerance / zoom.value
    found = curves.findLast(line => context.isPointInStroke(line.path, x, y))
    if (found) break
  }
  context.restore()
  return found?.edge.id
}
function hoverEdge(event: PointerEvent) {
  hover.value = event.pointerType === 'mouse' && !dragging.value
    && !(event.target instanceof Element && event.target.closest('button')) ? edgeAt(event) : undefined
}
function chooseEdge(event: MouseEvent) {
  if (moved) return
  const id = edgeAt(event)
  if (id) emit('edge', id)
}
</script>

<template>
  <figure class="graph-figure" aria-label="知识库关系图">
    <div class="graph-frame-header">
      <span>{{ layout.placements.length }} 个节点 · {{ edges.length }} 条连线</span>
      <div class="graph-zoom" role="group" aria-label="画布缩放">
        <Button variant="ghost" size="icon" aria-label="缩小" :disabled="zoom <= .75" @click="changeZoom(-.15)"><Minus /></Button>
        <output aria-label="缩放比例">{{ Math.round(zoom * 100) }}%</output>
        <Button variant="ghost" size="icon" aria-label="放大" :disabled="zoom >= 1.65" @click="changeZoom(.15)"><Plus /></Button>
        <Button variant="ghost" size="icon" aria-label="重置视图" title="重置视图" @click="resetView"><Maximize /></Button>
      </div>
    </div>
    <div ref="viewport" class="graph-viewport" :class="{ 'is-dragging': dragging, 'has-edge': hover }"
      tabindex="0" role="region" aria-label="可滚动关系图画布" aria-describedby="wiki-graph-caption"
      @pointerdown="startPan" @pointermove="movePan" @pointerup="endPan" @pointercancel="endPan" @lostpointercapture="endPan">
      <div class="graph-world" :style="size(zoom)">
        <div ref="plane" class="graph-plane" :style="{ ...size(1), transform: 'scale(' + zoom + ')' }"
          @click="chooseEdge" @pointermove="hoverEdge" @pointerleave="hover = undefined">
          <canvas ref="canvas" :style="size(1)" aria-hidden="true"></canvas>
          <svg class="graph-related-edges" :viewBox="`0 0 ${layout.width} ${layout.height}`"
            aria-hidden="true" focusable="false">
            <g v-workbench-arrival:fade="selection">
              <template v-for="line in related" :key="line.edge.id">
                <path :d="line.d" :stroke-dasharray="line.edge.kind === 'hierarchy' ? '5 5' : undefined" />
                <path v-if="line.edge.kind === 'citation'" class="graph-related-arrow"
                  :d="`M ${line.x} ${line.y} l ${line.side * 5} -3.15 v 6.3 z`" />
              </template>
            </g>
          </svg>
          <span v-for="column in layout.columns" :key="column.x" class="graph-column" :style="{ left: column.x + 'px' }" aria-hidden="true">
            {{ column.label }}
          </span>
          <Button v-for="{ node, x, y, width, height } in layout.placements" :key="node.id" variant="outline" class="graph-node"
            :data-kind="node.kind" :data-node="node.id" :aria-pressed="selected === node.id" :title="node.title"
            :class="{ 'path-node': pathNodes.has(node.id), 'dimmed-node': pathNodes.size && !pathNodes.has(node.id) && selected !== node.id }"
            :style="{ left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' }"
            @click.stop="emit('node', node.id)">
            <span class="graph-node-icon"><component :is="icon(node)" aria-hidden="true" /></span>
            <span class="graph-node-text"><strong>{{ node.title }}</strong>
              <small>{{ node.kind === 'material' ? materialLabel[node.material] : nodeKindLabel[node.kind] }}</small>
            </span>
          </Button>
        </div>
      </div>
    </div>
    <figcaption id="wiki-graph-caption" class="graph-caption">
      点节点或连线查看详情<span v-if="hasHorizontalOverflow"> · 可横向滚动</span>
    </figcaption>
  </figure>
</template>
