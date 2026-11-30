<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, ref, watch, watchEffect } from 'vue'
import { useResizeObserver } from '@vueuse/core'
import {
  BookOpen, FileSpreadsheet, FileText, Folder, GitBranch, History, House,
  Maximize, Minus, MoveHorizontal, PanelTop, Plus,
} from '@lucide/vue'
import { Button } from './components/ui/button'
import { kindLabels } from './documents'
import type { GraphEdge, GraphNode, Layout, Placement } from './wiki-graph'

const props = defineProps<{
  layout: Layout
  edges: GraphEdge[]
  selected: string
  center?: string
  activeEdge?: string
  pathEdges: Set<string>
  pathNodes: Set<string>
  traceActive: boolean
  webBound: boolean
}>()
const emit = defineEmits<{ node: [id: string, keyboard: boolean]; edge: [id: string] }>()

const viewport = ref<HTMLElement>()
const plane = ref<HTMLElement>()
const canvas = ref<HTMLCanvasElement>()
const width = ref(0)
const customZoom = ref<number>()
const hoveredLine = ref<string>()
const fitZoom = computed(() => Math.max(0.8, Math.min(1, (width.value || props.layout.width) / props.layout.width)))
const zoom = computed(() => customZoom.value ?? fitZoom.value)
const horizontalOverflow = computed(() => width.value > 0 && props.layout.width * zoom.value > width.value + 1)
let lastViewport: { left: number; top: number } | undefined

useResizeObserver(viewport, entries => {
  const measured = entries[0].target.clientWidth
  if (measured === 0) return
  const initial = width.value === 0
  width.value = measured
  if (initial) void reveal(props.center ?? props.selected)
})

function rememberViewport() {
  const el = viewport.value
  if (el?.clientWidth) lastViewport = { left: el.scrollLeft, top: el.scrollTop }
}

onActivated(async () => {
  await nextTick()
  if (lastViewport) viewport.value?.scrollTo(lastViewport)
})
onDeactivated(() => { hoveredLine.value = undefined })

const documentIcons = {
  wiki: BookOpen, spec: FileText, archive: History, engineering: GitBranch, attachment: FileSpreadsheet, prototype: PanelTop,
}

function icon(node: GraphNode) {
  if (node.level === 'topic') return Folder
  if (node.level === 'home') return House
  return node.document ? documentIcons[node.document.kind] : FileText
}

function caption(node: GraphNode) {
  if (node.level === 'topic') return '主题目录'
  if (node.level === 'home') return 'Wiki 首页'
  if (node.document?.repository === 'web' && !props.webBound) return '工程待绑定'
  return node.document ? kindLabels[node.document.kind] : ''
}

function size(layout: Layout, scale: number) {
  return { width: layout.width * scale + 'px', height: layout.height * scale + 'px' }
}

async function changeZoom(by: number) {
  const el = viewport.value
  if (!el) return
  const prior = zoom.value
  const centerX = (el.scrollLeft + el.clientWidth / 2) / prior
  const centerY = (el.scrollTop + el.clientHeight / 2) / prior
  customZoom.value = Math.min(1.65, Math.max(0.8, Math.round((prior + by) * 100) / 100))
  await nextTick()
  el.scrollLeft = centerX * zoom.value - el.clientWidth / 2
  el.scrollTop = centerY * zoom.value - el.clientHeight / 2
  rememberViewport()
}

async function fit() {
  customZoom.value = undefined
  if (props.center) {
    await reveal(props.center, true)
    return
  }
  await nextTick()
  viewport.value?.scrollTo({ left: 0, top: 0 })
  rememberViewport()
}

async function reveal(id: string, centered = false) {
  await nextTick()
  const item = props.layout.placements.find(placement => placement.node.id === id)
  const el = viewport.value
  if (!item || !el) return
  const left = item.x * zoom.value
  const top = item.y * zoom.value
  const right = left + item.width * zoom.value
  const bottom = top + item.height * zoom.value
  if (centered || left < el.scrollLeft + 8 || right > el.scrollLeft + el.clientWidth - 8) {
    el.scrollLeft = (item.x + item.width / 2) * zoom.value - el.clientWidth / 2
  }
  if (centered || top < el.scrollTop + 8 || bottom > el.scrollTop + el.clientHeight - 8) {
    el.scrollTop = (item.y + item.height / 2) * zoom.value - el.clientHeight / 2
  }
  rememberViewport()
}
defineExpose({ reveal })

watch(() => props.layout, () => {
  customZoom.value = undefined
  void reveal(props.center ?? props.selected)
})

type Curve = { path: Path2D; head: [number, number]; tailSide: number; edge: GraphEdge }
let drawnCurves: Curve[] = []

function curve(edge: GraphEdge, from: Placement, to: Placement): Curve {
  const path = new Path2D()
  const sameColumn = from.x === to.x
  const right = sameColumn || from.x < to.x
  const offset = edge.kind === 'hierarchy' ? -5 : right ? 6 : -8
  const fromY = from.y + from.height / 2 + offset
  const toY = to.y + to.height / 2 + (sameColumn ? -offset : offset)
  const fromX = right ? from.x + from.width + 2 : from.x - 2
  const toX = sameColumn || !right ? to.x + to.width + 5 : to.x - 5
  const bend = sameColumn
    ? Math.min(110, 26 + Math.abs(toY - fromY) * 0.23)
    : Math.max(21, Math.abs(toX - fromX) * 0.49)
  const finishSide = sameColumn || !right ? 1 : -1
  path.moveTo(fromX, fromY)
  path.bezierCurveTo(fromX + (right ? bend : -bend), fromY, toX + finishSide * bend, toY, toX, toY)
  return { path, head: [toX, toY], tailSide: finishSide, edge }
}

watchEffect(() => {
  const element = canvas.value
  const context = element?.getContext('2d')
  if (!element || !context) return
  const { width, height, placements } = props.layout
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2)
  if (element.width !== width * pixelRatio || element.height !== height * pixelRatio) {
    element.width = Math.round(width * pixelRatio)
    element.height = Math.round(height * pixelRatio)
  }
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  context.clearRect(0, 0, width, height)

  const byId = new Map(placements.map(item => [item.node.id, item]))
  const drawing = props.edges.flatMap(edge => {
    const from = byId.get(edge.source.id)
    const to = byId.get(edge.target.id)
    if (!from || !to) return []
    const selected = props.activeEdge === edge.id || hoveredLine.value === edge.id
    const onPath = props.pathEdges.has(edge.id)
    const adjacent = !props.traceActive && (edge.source.id === props.selected || edge.target.id === props.selected)
    return [{ line: curve(edge, from, to), intensity: selected ? 3 : onPath ? 2 : adjacent ? 1 : 0 }]
  }).sort((left, right) => left.intensity - right.intensity)

  drawnCurves = drawing.map(({ line }) => line)
  for (const { line, intensity } of drawing) {
    const structural = line.edge.kind === 'hierarchy'
    context.strokeStyle = structural
      ? intensity > 0 ? '#6380ae' : '#9aaecb'
      : intensity > 0 ? '#3e6ae1' : '#a0b7e8'
    context.globalAlpha = intensity > 0 ? 1 : props.traceActive ? 0.18 : structural ? 0.75 : 0.55
    context.lineWidth = [1.25, 1.9, 2.45, 3.2][intensity]
    context.lineCap = 'round'
    context.setLineDash(structural ? [4, 4] : [])
    context.stroke(line.path)

    if (!structural) {
      const [x, y] = line.head
      const size = intensity > 1 ? 7 : 5
      context.beginPath()
      context.moveTo(x, y)
      context.lineTo(x + line.tailSide * size, y - size * 0.57)
      context.lineTo(x + line.tailSide * size, y + size * 0.57)
      context.closePath()
      context.fillStyle = context.strokeStyle
      context.fill()
    }
  }
  context.globalAlpha = 1
  context.setLineDash([])
}, { flush: 'post' })

const dragging = ref(false)
let drag: { pointer: number; x: number; y: number; left: number; top: number } | undefined
let gestureMoved = false

function startPan(event: PointerEvent) {
  gestureMoved = false
  const el = viewport.value
  if (!el || event.pointerType !== 'mouse' || event.button !== 0 || (event.target as HTMLElement).closest('button')) return
  if (el.clientWidth >= el.scrollWidth && el.clientHeight >= el.scrollHeight) return
  drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop }
}

function movePan(event: PointerEvent) {
  const el = viewport.value
  if (!el || !drag || drag.pointer !== event.pointerId) return
  if (event.buttons === 0) {
    endPan(event)
    return
  }
  const dx = event.clientX - drag.x
  const dy = event.clientY - drag.y
  if (!gestureMoved && Math.hypot(dx, dy) < 5) return
  if (!gestureMoved) el.setPointerCapture(event.pointerId)
  gestureMoved = true
  dragging.value = true
  el.scrollLeft = drag.left - dx
  el.scrollTop = drag.top - dy
}

function endPan(event: PointerEvent) {
  if (event.pointerId !== drag?.pointer) return
  drag = undefined
  dragging.value = false
  if (viewport.value?.hasPointerCapture(event.pointerId)) viewport.value.releasePointerCapture(event.pointerId)
}

function lineAt(event: MouseEvent) {
  if (!plane.value) return
  const context = canvas.value?.getContext('2d')
  if (!context) return
  const bounds = plane.value.getBoundingClientRect()
  const x = (event.clientX - bounds.left) / zoom.value
  const y = (event.clientY - bounds.top) / zoom.value
  context.save()
  context.setTransform(1, 0, 0, 1, 0, 0)
  const topFirst = drawnCurves.slice().reverse()
  let match: Curve | undefined
  for (const tolerance of [3, 7, 12, 17]) {
    context.lineWidth = tolerance / zoom.value
    match = topFirst.find(line => context.isPointInStroke(line.path, x, y))
    if (match) break
  }
  context.restore()
  return match?.edge.id
}

function selectLine(event: MouseEvent) {
  if (gestureMoved) return
  const id = lineAt(event)
  if (id) emit('edge', id)
}

function hoverLine(event: PointerEvent) {
  const hitNode = (event.target as HTMLElement).closest('button')
  hoveredLine.value = event.pointerType === 'mouse' && !dragging.value && !hitNode ? lineAt(event) : undefined
}
</script>

<template>
  <figure class="graph-figure" aria-label="知识库关系图">
    <div class="graph-frame-header">
      <div>
        <p>{{ layout.placements.length }} 个节点 <span aria-hidden="true">·</span> {{ edges.length }} 条连接</p>
        <p v-if="horizontalOverflow" id="graph-horizontal-hint" class="graph-scroll-hint">
          <MoveHorizontal :size="13" aria-hidden="true" />横向滚动查看更多节点
        </p>
      </div>
      <div class="graph-zoom" role="group" aria-label="画布缩放">
        <Button variant="ghost" size="icon" aria-label="缩小" :disabled="zoom <= 0.8" @click="changeZoom(-0.15)"><Minus aria-hidden="true" /></Button>
        <output aria-label="缩放比例">{{ Math.round(zoom * 100) }}%</output>
        <Button variant="ghost" size="icon" aria-label="放大" :disabled="zoom >= 1.65" @click="changeZoom(0.15)"><Plus aria-hidden="true" /></Button>
        <Button variant="ghost" size="icon" aria-label="重置视图" title="重置视图" @click="fit"><Maximize aria-hidden="true" /></Button>
      </div>
    </div>

    <div ref="viewport" class="graph-viewport" :class="{ 'is-dragging': dragging, 'over-line': hoveredLine }"
      tabindex="0" role="region" aria-label="可滚动关系图画布" :aria-describedby="horizontalOverflow ? 'graph-horizontal-hint' : undefined"
      @scroll="rememberViewport" @pointerdown="startPan" @pointermove="movePan" @pointerup="endPan"
      @pointercancel="endPan" @lostpointercapture="endPan">
      <div class="graph-world" :style="size(layout, zoom)">
        <div ref="plane" class="graph-plane" :style="{ ...size(layout, 1), transform: 'scale(' + zoom + ')' }"
          @click="selectLine" @pointermove="hoverLine" @pointerleave="hoveredLine = undefined">
          <canvas ref="canvas" :style="size(layout, 1)" aria-hidden="true"></canvas>
          <span v-for="column in layout.columns" :key="column.x" class="graph-column" :style="{ left: column.x + 'px' }" aria-hidden="true">
            {{ column.label }}
          </span>
          <Button v-for="item in layout.placements" :key="item.node.id" variant="outline" class="graph-node"
            :class="{
              'path-node': pathNodes.has(item.node.id),
              'dimmed-node': traceActive && !pathNodes.has(item.node.id) && selected !== item.node.id,
            }"
            :data-node="item.node.id" :data-kind="item.node.level === 'topic' ? 'topic' : item.node.level === 'home' ? 'home' : item.node.document?.kind"
            :style="{ left: item.x + 'px', top: item.y + 'px', width: item.width + 'px', height: item.height + 'px' }"
            :aria-pressed="selected === item.node.id" @click.stop="emit('node', item.node.id, $event.detail === 0)">
            <span class="graph-node-icon"><component :is="icon(item.node)" :size="16" aria-hidden="true" /></span>
            <span class="graph-node-text"><strong>{{ item.node.title }}</strong><small>{{ caption(item.node) }}</small></span>
          </Button>
        </div>
      </div>
    </div>
    <figcaption class="graph-caption">点节点或连线查看详情</figcaption>
  </figure>
</template>
