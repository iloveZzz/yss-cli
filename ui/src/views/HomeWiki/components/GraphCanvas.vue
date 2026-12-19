<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Plus, Minus, Maximize, Fullscreen, Folder, BookOpen, FileText } from '@lucide/vue'
import { arrange, fallback, type Point, type Layout } from './graph-layout'
import WorkerLayout from './graph-worker?worker'
import { appearanceKey, reduced } from '@/features/appearance'
import { layoutZoom } from '@/lib/layout-geometry'
import { graphMotion } from './graph-motion'
import { paint, type Viewport } from './graph-paint'
import { material, type Mode, type Scene, type Settings } from './graph-model'
const props = defineProps<{
  scene: Scene
  mode: Mode
  settings: Settings
  selected: string
  edge: string
  route: Set<string>
  radii: Map<string, number>
  isolated: Set<string>
  storage: string
  complete: boolean
  summary: string
}>()
const emit = defineEmits<{
  step: [id: string]
  select: [id: string]
  edge: [id: string]
  open: [id: string]
  menu: [id: string, x: number, y: number]
  clear: []
  full: []
  reset: []
}>()
const canvas = ref<HTMLCanvasElement>(),
  host = ref<HTMLElement>()
const positions = shallowRef(new Map<string, Point>())
const view = ref<Viewport>({ x: 0, y: 0, scale: 1 })
const hover = ref(''),
  over = ref(''),
  keyboard = ref('')
const tip = computed(() => (hover.value ? props.scene.nodes.find((n) => n.id === hover.value) : null))
const motion = graphMotion()
let lastStep = ''
let follow: { ids: Set<string>; dx: number; dy: number; released: number } | undefined
// Apply a small elastic offset only to the painted neighbors, never the saved layout.
function followDrag(points: Map<string, Point>, now: number) {
  if (!follow) return points
  const t = follow.released ? (now - follow.released) / 320 : 0
  if (t >= 1) {
    follow = undefined
    return points
  }
  const factor = Math.exp(-5 * t) * Math.cos(5 * t)
  const result = new Map(points)
  for (const id of follow.ids) {
    const p = points.get(id)
    if (p) result.set(id, { x: p.x + factor * follow.dx, y: p.y + factor * follow.dy })
  }
  return result
}
function releaseNeighbors() {
  if (follow && !follow.released) {
    follow.released = performance.now()
    draw()
  }
}
const pointer = shallowRef<Point>({ x: 0, y: 0 })
const tipStyle = computed(() => ({
  left: Math.max(8, Math.min(w - 268, pointer.value.x + 28)) + 'px',
  top: (pointer.value.y > h - 142 ? Math.max(6, pointer.value.y - 102) : pointer.value.y + 36) + 'px',
}))
const tipCount = computed(() => props.scene.edges.filter((e) => e.a === hover.value || e.b === hover.value).length)
const display = shallowRef({ positions: positions.value, view: view.value })
function fitRoute() {
  const id = props.route.has(props.edge) ? props.edge : ''
  fit(
    new Set(
      props.scene.edges
        .filter((e) => e.records.some((r) => (id ? r.id === id : props.route.has(r.id))))
        .flatMap((e) => [e.a, e.b]),
    ),
  )
}
function replay() {
  motion.replay()
  draw()
}
function preferenceChanged() {
  draw()
}
const tree = computed(() => props.mode === 'hierarchy')
const caches = new Map<string, Map<string, Point>>()
const saved = new Map<Mode, Viewport>()
const pins = ref(new Map<string, Point>())
const busy = ref(false),
  failed = ref(false),
  slow = ref(false)
let worker: Worker | undefined,
  timer = 0,
  frame = 0,
  settle = 0,
  observer: ResizeObserver
let w = 0,
  h = 0,
  moving = false,
  dirty = true,
  lastKey = '',
  restore: Viewport | undefined,
  target = ''
let hit: ReturnType<typeof paint> | undefined
const pinKey = () => props.storage + ':' + props.mode
function loadPins() {
  try {
    const entries: [string, Point][] = JSON.parse(localStorage.getItem(pinKey()) || '[]')
    pins.value = new Map(
      entries.filter(([id, p]) => props.radii.has(id) && Number.isFinite(p.x) && Number.isFinite(p.y)),
    )
  } catch {
    pins.value = new Map()
  }
}
function savePins() {
  // Cache entries may contain pre-drag positions for this mode.
  caches.clear()
  try {
    localStorage.setItem(pinKey(), JSON.stringify([...pins.value]))
  } catch {
    /* Session-only on restricted storage. */
  }
  draw()
}
function pin(id: string) {
  const p = positions.value.get(id)
  if (!p || tree.value) return
  if (pins.value.has(id)) pins.value.delete(id)
  else pins.value.set(id, { x: p.x, y: p.y })
  savePins()
}
function draw(fast = false) {
  if (fast) {
    moving = true
    clearTimeout(settle)
    settle = window.setTimeout(() => {
      moving = false
      draw()
    }, 100)
  }
  if (frame || !w || !h || !host.value?.getClientRects().length) return
  frame = requestAnimationFrame(() => {
    frame = 0
    if (!canvas.value || !w || !h) return
    const now = performance.now()
    const enabled = props.settings.motion && !reduced.value
    const focus = hover.value || keyboard.value || props.selected
    const edge = over.value || props.edge
    const sample = motion.sample(props.scene, positions.value, view.value, enabled, moving || !!pointers.size, now)
    if (tree.value) display.value = sample
    const fx = motion.emphasis(edge || focus || (props.route.size ? 'route' : ''), props.selected, enabled, now)
    if (!enabled) follow = undefined
    const hop = Math.floor((fx.elapsed - 280) / Math.min(360, 2880 / Math.max(1, props.route.size)))
    const step = props.route.size ? ([...props.route][hop] ?? '') : ''
    if (step !== lastStep) {
      lastStep = step
      emit('step', step)
    }
    hit = paint(
      canvas.value,
      props.scene,
      followDrag(sample.positions, now),
      sample.view,
      props.settings,
      props.radii,
      props.isolated,
      focus,
      edge,
      props.route,
      tree.value,
      new Set(pins.value.keys()),
      moving && positions.value.size > 200,
      fx,
      props.selected,
      sample.progress,
    )
    if (
      follow?.released ||
      sample.progress < 1 ||
      fx.highlight < 1 ||
      fx.ring < 1 ||
      (props.route.size && fx.elapsed < 280 + Math.min(8, props.route.size) * 360)
    )
      draw()
  })
}
function fit(ids?: Set<string>) {
  const list = [...positions.value].filter(([id]) => !ids || ids.has(id)).map(([, p]) => p)
  if (!list.length) return
  const xs = list.map((p) => p.x),
    ys = list.map((p) => p.y)
  const l = Math.min(...xs),
    r = Math.max(...xs),
    t = Math.min(...ys),
    b = Math.max(...ys)
  const scale = Math.min(
    tree.value ? 1.15 : 3,
    Math.max(60, w - 84) / (r - l + (tree.value ? 188 : 1)),
    Math.max(60, h - 132) / (b - t + (tree.value ? 36 : 1)),
  )
  view.value = { x: (w - (r + l) * scale) / 2, y: (h - (t + b) * scale) / 2 - 12, scale }
  draw()
}
function zoom(mult: number, x = w / 2, y = h / 2, direct = false) {
  const v = view.value,
    s = Math.min(4, Math.max(Math.min(0.15, v.scale), v.scale * mult))
  view.value = { x: x - ((x - v.x) * s) / v.scale, y: y - ((y - v.y) * s) / v.scale, scale: s }
  draw(direct)
}
function reveal(id: string) {
  if (!w || busy.value || !positions.value.has(id)) {
    target = id
    return
  }
  const p = positions.value.get(id)!
  const scale = Math.max(tree.value ? 0.85 : 1, Math.min(1.5, view.value.scale))
  view.value = { scale, x: w / 2 - p.x * scale, y: h / 2 - p.y * scale }
  target = ''
  draw()
}
function stop() {
  worker?.terminate()
  worker = undefined
  clearTimeout(timer)
  busy.value = false
  slow.value = false
}
function layout(force = false) {
  if (!w || !h || !host.value?.getClientRects().length) {
    dirty = true
    return
  }
  dirty = false
  const { nodes, edges, levels } = props.scene
  const key = JSON.stringify([
    props.mode,
    props.mode === 'local' ? props.scene.nodes[0]?.id : null,
    props.settings.spacing,
    nodes.map((n) => [n.id, levels.get(n.id)]),
    edges.map((e) => e.id),
  ])
  if (lastKey === key && !force) {
    if (restore) {
      view.value = restore
      restore = undefined
    }
    draw()
    return
  }
  stop()
  follow = undefined
  hover.value = ''
  over.value = ''
  keyboard.value = ''
  failed.value = false
  const cache = caches.get(key)
  const previous = positions.value
  const mode = props.mode
  const previousKey = lastKey ? JSON.parse(lastKey) : []
  const previousMode = previousKey[0] as Mode | undefined
  if (previousMode && mode !== previousMode) saved.set(previousMode, { ...view.value })
  lastKey = key
  function finish(pos: Map<string, Point>) {
    stop()
    positions.value = pos
    if (caches.size >= 12) caches.delete(caches.keys().next().value!)
    caches.set(key, pos)
    if (restore) {
      view.value = restore
      restore = undefined
    } else if (props.route.size) fitRoute()
    else if (cache && !force && previousMode !== mode && saved.has(mode)) view.value = saved.get(mode)!
    else fit()
    if (target) reveal(target)
    draw()
  }
  if (cache && !force) {
    finish(cache)
    return
  }
  const origins = new Map<string, string>()
  for (const { a, b } of edges) if (!origins.has(b)) origins.set(b, a)
  const input: Layout = {
    mode,
    aspect: Math.max(0.75, Math.min(2.1, w / h)),
    gap: props.settings.spacing === '紧凑' ? 0.78 : props.settings.spacing === '宽松' ? 1.32 : 1,
    nodes: nodes.map((n) => {
      const old =
        previousMode === mode && !force && previousKey[2] === props.settings.spacing && mode === 'network'
          ? previous.get(n.id)
          : undefined
      const fixed = mode === 'local' && levels.get(n.id) === 0 ? undefined : (pins.value.get(n.id) ?? old)
      const parent = material(n) ? origins.get(n.id) : undefined
      const seed = parent ? previous.get(parent) : undefined
      return {
        id: n.id,
        r: props.radii.get(n.id) ?? 6,
        layer: levels.get(n.id) ?? 1,
        file: material(n),
        x: seed ? seed.x + 25 : NaN,
        y: seed ? seed.y + 25 : NaN,
        fx: fixed?.x,
        fy: fixed?.y,
      }
    }),
    edges: edges.map((e) => ({ source: e.a, target: e.b, tree: e.tree })),
  }
  function done(result: Layout['nodes']) {
    finish(new Map(result.map((n) => [n.id, { x: n.x, y: n.y }])))
  }
  function recover() {
    failed.value = true
    done(fallback(input))
  }
  try {
    if (mode === 'network' && (nodes.length > 200 || edges.length > 1000)) {
      worker = new WorkerLayout()
      busy.value = true
      timer = window.setTimeout(() => (slow.value = true), 2000)
      positions.value = new Map(fallback(input).map((n) => [n.id, { x: n.x, y: n.y }]))
      fit()
      worker.onmessage = (e) => done(e.data)
      worker.onerror = recover
      worker.postMessage(input)
    } else done(arrange(input))
  } catch {
    recover()
  }
}
function reset(release = false) {
  if (release) {
    pins.value.clear()
    savePins()
  }
  caches.clear()
  layout(true)
}
function restoreView(v: Viewport) {
  target = ''
  // The trace bar and inspector resize the canvas. Restore after that resize.
  if (busy.value) restore = v
  else
    requestAnimationFrame(() => {
      if (!host.value) return
      w = host.value.clientWidth || w
      h = host.value.clientHeight || h
      view.value = v
      draw()
    })
}
defineExpose({
  pin,
  replay,
  pinned: (id: string) => pins.value.has(id),
  reset,
  fit,
  reveal,
  restoreView,
  snapshot: () => ({ ...view.value }),
})
watch(
  () => props.edge,
  () => {
    if (props.route.size) fitRoute()
  },
  { flush: 'post' },
)
watch(
  () => props.route,
  (route) => {
    if (route.size) replay()
  },
)
watch([reduced, appearanceKey], preferenceChanged, { flush: 'post' })
watch(() => props.mode, loadPins, { immediate: true })
watch([() => props.scene, () => props.mode, () => props.settings.spacing], () => layout(), { flush: 'post' })
watch(
  [() => props.selected, () => props.edge, () => props.route, () => props.settings, hover, over, keyboard],
  () => draw(),
  { deep: true },
)
onMounted(() => {
  observer = new ResizeObserver(() => {
    const el = host.value!
    const width = el.clientWidth,
      height = el.clientHeight
    if (!el.getClientRects().length || !width || !height) {
      motion.reset()
      cancelAnimationFrame(frame)
      frame = 0
      if (busy.value) {
        stop()
        lastKey = ''
        dirty = true
      }
      return
    }
    const first = !w,
      oldWidth = w,
      oldHeight = h
    if (!first) {
      // Don't move a clicked node between the two clicks of a double-click.
      if (!props.selected || props.route.size) view.value.x += (width - w) / 2
      view.value.y += (height - h) / 2
    }
    w = width
    h = height
    if (dirty) layout()
    else if (props.route.size) {
      fitRoute()
    } else if (props.selected) {
      const p = positions.value.get(props.selected)
      if (p && p.x * view.value.scale + view.value.x > w - 24) view.value.x = w - 40 - p.x * view.value.scale
      draw()
    } else if (!props.selected && !props.edge && !props.route.size && (w !== oldWidth || h !== oldHeight)) fit()
    else draw()
  })
  observer.observe(host.value!)
})
onBeforeUnmount(() => {
  stop()
  observer.disconnect()
  cancelAnimationFrame(frame)
  clearTimeout(settle)
})
const pointers = new Map<number, Point>()
let start: Point = { x: 0, y: 0 },
  drag = '',
  moved = false,
  pick = '',
  edgeId = '',
  lastClick = 0,
  lastId = ''
const distance = () => {
  const [a, b] = [...pointers.values()]
  return Math.hypot(a.x - b.x, a.y - b.y)
}
function leave() {
  hover.value = ''
  over.value = ''
}
// Hit testing and the graph viewport use unscaled layout coordinates.
function canvasPoint(e: MouseEvent): Point {
  const el = canvas.value!
  const rect = el.getBoundingClientRect()
  const scale = layoutZoom(el)
  return { x: (e.clientX - rect.left) / scale, y: (e.clientY - rect.top) / scale }
}
function wheel(e: WheelEvent) {
  const graph = canvas.value?.closest<HTMLElement>('.wiki-graph')
  const viewport = graph?.closest<HTMLElement>('.workbench-scroll')
  // Leave the wheel available for reaching the toolbar when the graph does not fit.
  if (graph && viewport && graph.clientHeight > viewport.clientHeight &&
    !graph.classList.contains('wg-full') && !e.ctrlKey && !e.metaKey) return
  e.preventDefault()
  const { x, y } = canvasPoint(e)
  zoom(Math.exp(-e.deltaY * 0.002), x, y, true)
}
function down(e: PointerEvent) {
  if (e.button !== 0) return
  canvas.value!.focus({ preventScroll: true })
  canvas.value!.setPointerCapture(e.pointerId)
  start = canvasPoint(e)
  pointers.set(e.pointerId, start)
  const found = hit?.(start.x, start.y)
  follow = undefined
  moved = pointers.size > 1
  pick = found && !found.edge ? found.id : ''
  edgeId = found?.edge ? found.id : ''
  drag = tree.value || busy.value ? '' : pick
  keyboard.value = ''
  hover.value = ''
  over.value = ''
}
function move(e: PointerEvent) {
  const { x, y } = canvasPoint(e)
  const prev = pointers.get(e.pointerId)
  if (!prev) {
    if (e.pointerType === 'touch') return
    pointer.value = { x, y }
    const found = hit?.(x, y)
    if (canvas.value) canvas.value.style.cursor = found ? 'pointer' : 'grab'
    hover.value = found && !found.edge ? found.id : ''
    over.value = found?.edge ? found.id : ''
    return
  }
  const d = pointers.size === 2 ? distance() : 0
  pointers.set(e.pointerId, { x, y })
  if (d) {
    releaseNeighbors()
    const [a, b] = [...pointers.values()]
    zoom(distance() / d, (a.x + b.x) / 2, (a.y + b.y) / 2, true)
    drag = ''
    return
  }
  if (!moved && Math.hypot(x - start.x, y - start.y) < 4) return
  if (!moved && drag && props.settings.motion && !reduced.value && positions.value.size <= 220) {
    const ids = new Set<string>()
    for (const e of props.scene.edges) {
      const id = e.a === drag ? e.b : e.b === drag ? e.a : ''
      if (id && !pins.value.has(id) && props.scene.levels.get(id) !== 0) ids.add(id)
    }
    follow = { ids, dx: 0, dy: 0, released: 0 }
  }
  moved = true
  if (canvas.value) canvas.value.style.cursor = 'grabbing'
  const v = view.value
  if (drag) {
    const p = positions.value.get(drag)
    if (!p) return
    const limit = Math.min(0.14, 25 / Math.max(1, Math.hypot(x - start.x, y - start.y))) / v.scale
    if (follow) {
      follow.dx = (x - start.x) * limit
      follow.dy = (y - start.y) * limit
    }
    p.x += (x - prev.x) / v.scale
    p.y += (y - prev.y) / v.scale
    if (pins.value.has(drag)) pins.value.set(drag, { ...p })
  } else {
    v.x += x - prev.x
    v.y += y - prev.y
  }
  draw(true)
}
function up(e: PointerEvent) {
  releaseNeighbors()
  pointers.delete(e.pointerId)
  if (!pointers.size && canvas.value) canvas.value.style.cursor = pick ? 'pointer' : 'grab'
  if (moved || e.type !== 'pointerup') {
    if (drag && pins.value.has(drag)) savePins()
    return
  }
  if (edgeId) {
    emit('edge', edgeId)
    return
  }
  if (Date.now() - lastClick < 380 && lastId === pick) {
    if (pick) emit('open', pick)
    else fit()
    lastClick = 0
    return
  }
  lastClick = Date.now()
  lastId = pick
  if (pick) emit('select', pick)
  else emit('clear')
}
function menu(e: MouseEvent) {
  const { x, y } = canvasPoint(e)
  const item = hit?.(x, y)
  if (item && !item.edge) emit('menu', item.id, e.clientX, e.clientY)
}
function key(e: KeyboardEvent) {
  if (e.key === '+' || e.key === '=') zoom(1.2)
  else if (e.key === '-') zoom(1 / 1.2)
  else if (e.key === 'Enter') {
    const id = keyboard.value || props.selected || props.scene.nodes[0]?.id
    if (id) emit('select', id)
  } else if (e.key.startsWith('Arrow')) {
    const id = keyboard.value || props.selected
    const horizontal = e.key === 'ArrowRight' || e.key === 'ArrowLeft'
    const sign = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1
    if (id) {
      const p = positions.value.get(id)
      const candidates = props.scene.edges.filter((r) => r.a === id || r.b === id).map((r) => (r.a === id ? r.b : r.a))
      const score = (n: string) => {
        const q = positions.value.get(n)
        if (!p || !q) return Infinity
        const dx = q.x - p.x,
          dy = q.y - p.y
        return Math.hypot(dx, dy) - sign * (horizontal ? dx : dy) * 0.95
      }
      const next = candidates.sort((a, b) => score(a) - score(b))[0]
      if (next) {
        keyboard.value = next
        reveal(next)
      }
    } else {
      view.value[horizontal ? 'x' : 'y'] -= sign * 45
      draw()
    }
  } else return
  e.preventDefault()
}
</script>
<template>
  <div class="wg-stage" :class="{ gridlines: settings.grid }" ref="host">
    <canvas
      ref="canvas"
      tabindex="0"
      aria-label="文档关系图，方向键平移，回车选择，使用搜索定位页面"
      @keydown="key"
      @wheel="wheel"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="up"
      @lostpointercapture="pointers.has($event.pointerId) && up($event)"
      @pointerleave="leave"
      @contextmenu.prevent="menu"
    />
    <div
      v-if="tree"
      class="wg-tree"
      :style="{
        transform: 'translate(' + display.view.x + 'px,' + display.view.y + 'px) scale(' + display.view.scale + ')',
      }"
    >
      <template v-for="n in scene.nodes" :key="n.id">
        <button
          v-if="display.positions.has(n.id)"
          :style="{ left: display.positions.get(n.id)!.x + 'px', top: display.positions.get(n.id)!.y + 'px' }"
          :aria-pressed="selected === n.id"
          :title="n.title"
          @click="emit('select', n.id)"
          @dblclick="emit('open', n.id)"
          @contextmenu.prevent="emit('menu', n.id, $event.clientX, $event.clientY)"
        >
          <component :is="n.kind === 'directory' ? Folder : material(n) ? FileText : BookOpen" /><span>{{
            n.title
          }}</span>
        </button>
      </template>
    </div>
    <div v-else class="wg-sr">
      <button v-for="n in scene.nodes" :key="n.id" tabindex="-1" @click="emit('select', n.id)">{{ n.title }}</button>
    </div>
    <div v-if="tip" class="wg-tip wg-preview" :style="tipStyle">
      <strong>{{ tip.title }}</strong>
      <small>{{ tip.path }}</small>
      <span>{{ tipCount }} 个可见连接 · 单击查看 · 拖动调整位置</span>
    </div>
    <div class="wg-empty" v-if="!scene.nodes.length">
      没有符合条件的页面 <button @click="emit('reset')">清除筛选</button>
    </div>
    <div v-if="slow || failed" class="wg-tip" role="status">
      {{ failed ? '已使用简化布局' : '正在整理布局' }} <button v-if="slow" @click="stop">停止</button>
    </div>
    <div class="wg-count">{{ summary }}<b v-if="!complete"> · 仅展示已成功读取的页面和引用</b></div>
    <div class="wg-zoom">
      <button title="缩小" @click="zoom(0.83)"><Minus /></button><span>{{ Math.round(view.scale * 100) }}%</span
      ><button title="放大" @click="zoom(1.2)"><Plus /></button
      ><button title="适应画布" @click="fit()"><Maximize /></button
      ><button title="全屏" @click="emit('full')"><Fullscreen /></button>
    </div>
  </div>
</template>
