<script setup lang="ts">
import { layoutZoom } from '@/lib/layout-geometry'
import { reduced } from '@/features/appearance'
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import {
  Network,
  Crosshair,
  FolderTree,
  SlidersHorizontal,
  Route,
  Settings2,
  X,
  ArrowLeft,
  ArrowRight,
  Search,
  ArrowUpRight,
  ChevronsUpDown,
  RotateCcw,
  MoreHorizontal,
} from '@lucide/vue'
import GraphCanvas from './GraphCanvas.vue'
import {
  defaults,
  filters,
  indexGraph,
  names,
  page,
  material,
  project,
  type Doc,
  type Model,
  type Mode,
  type Link,
} from './graph-model'
import type { Viewport } from './graph-paint'
import './graph.css'
const props = defineProps<{ model: Model; focus: string; storage: string; complete: boolean }>()
const graph = computed(() => indexGraph(props.model))
const doc = (id: string) => graph.value.docs.get(id)
const initial = doc(props.focus)
const modes = [
  { id: 'network', name: '知识网络', icon: Network },
  { id: 'local', name: '局部关系', icon: Crosshair },
  { id: 'hierarchy', name: '目录结构', icon: FolderTree },
] as const
const mode = ref<Mode>(initial?.kind === 'page' ? 'local' : 'network')
const home = () => props.model.docs.find((n) => n.kind === 'home')?.id ?? props.model.docs.find(page)?.id ?? ''
const center = ref(mode.value === 'local' ? props.focus : home()),
  history = ref<string[]>([])
const selected = ref(''),
  active = ref(''),
  temporary = ref(''),
  pane = ref(false)
const root = ref<HTMLElement>(),
  aside = ref<HTMLElement>(),
  canvas = ref<InstanceType<typeof GraphCanvas>>()
const popup = ref(''),
  query = ref(''),
  cursor = ref(0),
  menu = ref({ id: '', x: 0, y: 0 })
const filter = ref(filters()),
  settings = ref(defaults())
const full = ref(false),
  tracing = ref(false),
  start = ref(''),
  end = ref('')
const storageKey = 'yss:wiki:appearance:1'
try {
  Object.assign(settings.value, JSON.parse(localStorage.getItem(storageKey) ?? '{}'))
} catch {
  /* unavailable */
}
watch(
  settings,
  (v) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(v))
    } catch {
      /* unavailable */
    }
  },
  { deep: true },
)
const current = computed(() => doc(selected.value))
const edge = computed(() => graph.value.links.get(active.value))
const trace = computed(() =>
  tracing.value && start.value && end.value ? props.model.trace(start.value, end.value) : [],
)
const playing = ref('')
const route = computed(() => new Set(trace.value.map((s) => s.id)))
const extra = computed(() => [temporary.value, ...trace.value.flatMap((s) => [s.from, s.to])].filter(Boolean))
const scene = computed(() =>
  project(
    graph.value,
    mode.value,
    center.value,
    props.complete ? filter.value : { ...filter.value, orphans: '全部' },
    extra.value,
    trace.value,
  ),
)
const summary = computed(() => {
  const pages = scene.value.nodes.filter(page).length,
    files = scene.value.nodes.filter(material).length
  const dirs = scene.value.edges.filter((e) => e.tree).length
  return (
    pages +
    ' 页 · ' +
    files +
    ' 份资料 · ' +
    (scene.value.edges.length - dirs) +
    ' 对引用' +
    (dirs ? ' · ' + dirs + ' 条层级' : '')
  )
})
const options = computed(() => props.model.docs.filter((n) => n.kind !== 'directory' && n.kind !== 'binding'))
const results = computed(() =>
  props.model.docs.filter(
    (n) => n.kind !== 'directory' && (n.title + ' ' + n.path).toLowerCase().includes(query.value.trim().toLowerCase()),
  ),
)
const related = computed(() => graph.value.near.get(selected.value) ?? [])
const other = (e: Link) => doc(e.a === selected.value ? e.b : e.a)!
const groups = computed(() => {
  const groups = ['引用文档', '反向引用', '关联资料', '目录位置'].map((title) => ({
    title,
    items: [] as { n: Doc; links: Link[] }[],
  }))
  for (const pair of related.value) {
    const n = other(pair)
    if (pair.tree) groups[3].items.push({ n, links: pair.records })
    else
      for (const out of [true, false]) {
        const links = pair.records.filter((l) => (l.a === selected.value) === out)
        if (links.length) groups[material(n) ? 2 : out ? 0 : 1].items.push({ n, links })
      }
  }
  return groups.filter((g) => g.items.length)
})
const pair = computed(() => related.value.find((p) => p.records.some((e) => e.id === active.value)))
const counts = computed(() => {
  const links = related.value.flatMap((g) => g.records).filter((l) => !l.tree)
  return new Set(links.map((l) => JSON.stringify([l.a, l.b]))).size + ' 条有向引用 · ' + links.length + ' 处引用'
})
const details = computed(() => (edge.value && !edge.value.tree ? props.model.describe(edge.value.id) : undefined))
const directoryIds = computed(() => [...new Set(props.model.links.filter((e) => e.tree).map((e) => e.a))])
function toggle(list: string[], id: string) {
  const i = list.indexOf(id)
  if (i < 0) list.push(id)
  else list.splice(i, 1)
}
function close() {
  popup.value = ''
}
function show(name: string) {
  popup.value = popup.value === name ? '' : name
  if (name === 'search') nextTick(() => root.value?.querySelector<HTMLInputElement>('.wg-results input')?.focus())
}
function clear() {
  selected.value = ''
  active.value = ''
  pane.value = false
  temporary.value = ''
  close()
}
function select(id: string) {
  if (temporary.value !== id) temporary.value = ''
  selected.value = id
  active.value = ''
  pane.value = true
  close()
  if (aside.value) aside.value.scrollTop = 0
}
function pickNode(id: string) {
  if (tracing.value && !end.value && id !== start.value && doc(id)?.kind !== 'binding') {
    end.value = id
    return
  }
  select(id)
}
function replayTrace() {
  active.value = ''
  nextTick(() => {
    canvas.value?.fit(new Set(extra.value))
    canvas.value?.replay()
  })
}
function chooseEdge(id: string) {
  const e = graph.value.links.get(id)
  if (!e) return
  if (selected.value !== e.a && selected.value !== e.b) select(e.a)
  active.value = id
  pane.value = true
  close()
  nextTick(() => {
    if (aside.value) aside.value.scrollTop = 0
  })
}
function change(m: Mode, id?: string) {
  if (tracing.value) exitTrace(false)
  const seed = id || selected.value || props.focus
  if (m === 'local') {
    const next = doc(seed) && doc(seed)?.kind !== 'directory' ? seed : home()
    if (mode.value === 'local' && center.value !== next) history.value.push(center.value)
    center.value = next
  }
  if (mode.value !== m) {
    filter.value = filters()
    history.value = []
  }
  query.value = ''
  cursor.value = 0
  mode.value = m
  clear()
}
function enterFromReader(id: string) {
  if (tracing.value) exitTrace(false)
  change(doc(id)?.kind === 'page' ? 'local' : 'network', id)
}
defineExpose({ enterFromReader })
function previous() {
  const id = history.value.pop()
  if (id) {
    center.value = id
    clear()
  }
}
function locate(n: Doc) {
  if (tracing.value) exitTrace(false)
  if (n.kind === 'directory' && mode.value !== 'hierarchy') change('hierarchy')
  if (mode.value === 'local' && !scene.value.nodes.some((item) => item.id === n.id) && page(n)) change('local', n.id)
  select(n.id)
  if (!scene.value.nodes.some((item) => item.id === n.id)) temporary.value = n.id
  nextTick(() => canvas.value?.reveal(n.id))
}
function onSearch() {
  cursor.value = 0
  popup.value = 'search'
}
function releasePins() {
  canvas.value?.reset(true)
  close()
}
function searchKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    cursor.value = Math.max(0, Math.min(results.value.length - 1, cursor.value + (e.key === 'ArrowDown' ? 1 : -1)))
    nextTick(() => root.value?.querySelector('.wg-results [aria-selected=true]')?.scrollIntoView({ block: 'nearest' }))
  }
  if (e.key === 'Enter' && results.value[cursor.value]) locate(results.value[cursor.value])
}
function open(id: string) {
  const n = doc(id)
  if (!n) return
  if (n.kind === 'directory') {
    toggle(filter.value.collapsed, id)
    close()
    return
  }
  if (material(n)) {
    const e = graph.value.near.get(id)?.[0]
    if (e) props.model.follow(e.id, false)
  } else props.model.open(id)
  close()
}
let snapshot:
  | {
      selected: string
      active: string
      temp: string
      pane: boolean
      mode: Mode
      filter: ReturnType<typeof filters>
      view?: Viewport
    }
  | undefined
function begin(id = selected.value || (mode.value === 'local' ? center.value : '')) {
  if (tracing.value) {
    exitTrace()
    close()
    return
  }
  close()
  snapshot = {
    selected: selected.value,
    active: active.value,
    temp: temporary.value,
    pane: pane.value,
    mode: mode.value,
    filter: filter.value,
    view: canvas.value?.snapshot(),
  }
  clear()
  start.value = options.value.some((n) => n.id === id) ? id : home()
  end.value = ''
  tracing.value = true
  mode.value = 'network'
  filter.value = filters()
}
function exitTrace(restoreViewport = true) {
  const s = snapshot
  tracing.value = false
  if (!s) return
  filter.value = s.filter
  mode.value = s.mode
  selected.value = s.selected
  temporary.value = s.temp
  active.value = s.active
  pane.value = s.pane
  nextTick(() => {
    if (restoreViewport && s.view) canvas.value?.restoreView(s.view)
  })
}
watch([start, end], () => {
  if (tracing.value) {
    clear()
    nextTick(() => {
      if (trace.value.length) canvas.value?.fit(new Set(extra.value))
    })
  }
})
function esc() {
  if (popup.value) close()
  else if (tracing.value) exitTrace()
  else if (selected.value) clear()
  else full.value = false
}
function context(id: string, x: number, y: number) {
  const b = root.value!.getBoundingClientRect()
  const zoom = layoutZoom(root.value!)
  menu.value = {
    id,
    x: Math.max(0, Math.min((x - b.left) / zoom, b.width / zoom - 175)),
    y: Math.max(0, Math.min((y - b.top) / zoom, b.height / zoom - 210)),
  }
  popup.value = 'menu'
}
function outside(e: Event) {
  if (!(e.target as Element).closest('.wg-popup,.wg-search,.wg-action')) close()
}
onMounted(() => document.addEventListener('pointerdown', outside))
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside))
function resize(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement
  el.setPointerCapture(e.pointerId)
  const width = settings.value.width
  el.onpointermove = (m) => (settings.value.width = Math.max(260, Math.min(420, width + (e.clientX - m.clientX) / layoutZoom(el))))
  el.onlostpointercapture = () => (el.onpointermove = null)
}
watch(graph, (g) => {
  if (selected.value && !g.docs.has(selected.value)) clear()
  if (!g.docs.has(center.value)) center.value = home()
  if (!g.links.has(active.value)) active.value = ''
})
watch(
  filter,
  (value, previous) => {
    if (value !== previous) return
    if (!tracing.value) {
      temporary.value = ''
      if (!scene.value.nodes.some((n) => n.id === selected.value)) {
        selected.value = ''
        pane.value = false
      }
    }
  },
  { deep: true },
)
function setFilter() {
  clear()
  filter.value = filters()
}

function pinned(id: string) {
  return canvas.value?.pinned(id)
}
function pin(id: string) {
  canvas.value?.pin(id)
  close()
}
</script>
<template>
  <section
    class="wiki-graph wg"
    ref="root"
    :class="{ 'wg-full': full, 'wg-motion': settings.motion && !reduced }"
    aria-label="文档关系图"
    @keydown.esc.stop="esc"
  >
    <header class="wg-bar">
      <div class="wg-tabs">
        <button v-for="m in modes" :key="m.id" :aria-pressed="mode === m.id" @click="change(m.id)">
          <component :is="m.icon" />{{ m.name }}
        </button>
      </div>
      <div class="wg-search">
        <Search /><input
          v-model="query"
          placeholder="搜索文档或路径"
          aria-label="搜索文档或路径"
          @focus="popup = 'search'"
          @click="popup = 'search'"
          @input="onSearch"
          @keydown="searchKey"
        />
      </div>
      <button class="wg-action wg-wide" @click="show('filter')" :aria-pressed="popup === 'filter'">
        <SlidersHorizontal />筛选
      </button>
      <button class="wg-wide" @click="begin()" :aria-pressed="tracing"><Route />查找连接</button>
      <button class="wg-action wg-wide" @click="show('settings')" title="显示设置"><Settings2 /></button>
      <button class="wg-action wg-small" title="更多" @click="show('more')"><MoreHorizontal /></button>
    </header>
    <div v-if="popup === 'more'" class="wg-popup">
      <button @click="show('search')">搜索</button><button @click="show('filter')">筛选</button
      ><button @click="begin()">查找连接</button><button @click="show('settings')">显示设置</button>
    </div>
    <div v-if="popup === 'search'" class="wg-popup wg-results">
      <input class="wg-small" v-model="query" placeholder="搜索文档或路径" aria-label="搜索文档或路径"
        @input="cursor = 0" @keydown="searchKey" />
      <button v-for="(n, i) in results" :key="n.id" :aria-selected="i === cursor" @click="locate(n)">
        {{ n.title }}<small>{{ n.path }}</small>
      </button>
      <p v-if="!results.length">未找到文档</p>
    </div>
    <div v-if="popup === 'filter'" class="wg-popup">
      <strong>可见内容</strong>
      <label><input type="checkbox" v-model="filter.pages" />Wiki 页面</label>
      <label v-for="k in ['local', 'bound', 'web', 'binding'] as const" :key="k"
        ><input type="checkbox" v-model="filter.types" :value="k" />{{ names[k] }}</label
      >
      <label v-if="mode === 'hierarchy'"><input type="checkbox" v-model="filter.overlay" />叠加正文引用</label>
      <label v-if="complete"
        >孤立页面<select v-model="filter.orphans">
          <option>全部</option>
          <option>隐藏孤立</option>
          <option>仅孤立</option>
        </select></label
      >
      <button @click="setFilter">清除筛选</button>
    </div>
    <div v-if="popup === 'settings'" class="wg-popup">
      <strong>显示设置</strong>
      <label
        >节点大小 {{ settings.size }}%<input type="range" min="65" max="150" v-model.number="settings.size"
      /></label>
      <label
        >连线强度 {{ settings.strength }}%<input type="range" min="5" max="90" v-model.number="settings.strength"
      /></label>
      <label
        >标签密度<select v-model="settings.density">
          <option>自动</option>
          <option>更多</option>
          <option>仅聚焦</option>
        </select></label
      >
      <label
        >显示箭头<select v-model="settings.arrows">
          <option>聚焦时</option>
          <option>始终</option>
        </select></label
      >
      <label
        >节点间距<select v-model="settings.spacing">
          <option>紧凑</option>
          <option>标准</option>
          <option>宽松</option>
        </select></label
      >
      <label><input type="checkbox" v-model="settings.grid" />背景网格</label>
      <label><input type="checkbox" v-model="settings.motion" />过渡动画</label>
      <button @click="canvas?.reset()">重新布局</button><button @click="releasePins">释放全部固定位置</button
      ><button @click="settings = defaults()">恢复默认设置</button>
    </div>
    <div
      v-if="popup === 'menu'"
      class="wg-popup"
      :style="{ left: menu.x + 'px', top: menu.y + 'px', right: 'auto', width: '165px' }"
    >
      <button @click="open(menu.id)">
        {{ doc(menu.id)?.kind === 'directory' ? '展开或折叠' : '打开正文' }}</button><button
        @click="change('local', menu.id)"
      >
        局部关系
      </button>
      <button v-if="mode !== 'hierarchy'" @click="pin(menu.id)">{{ pinned(menu.id) ? '释放位置' : '固定位置' }}</button>
      <button v-if="doc(menu.id)?.kind !== 'binding'" @click="begin(menu.id)">查找连接</button>
    </div>
    <div class="wg-sub" v-if="mode === 'local'">
      <button title="上一个中心" :disabled="!history.length" @click="previous"><ArrowLeft /></button>
      <strong>{{ doc(center)?.title }}</strong>
      <select aria-label="关联深度" v-model.number="filter.depth">
        <option v-for="i in 3" :key="i" :value="i">{{ i }} 跳</option>
      </select>
      <select aria-label="引用方向" v-model="filter.direction">
        <option>全部</option>
        <option>引用</option>
        <option>被引用</option>
      </select>
      <label><input type="checkbox" v-model="filter.neighbors" />邻居连线</label>
      <button :aria-pressed="filter.expanded.includes(center)" @click="toggle(filter.expanded, center)">
        关联资料
      </button>
    </div>
    <div class="wg-sub" v-if="mode === 'hierarchy'">
      <button @click="filter.collapsed = []">全部展开</button
      ><button @click="filter.collapsed = [...directoryIds]">全部折叠</button>
      <label><input type="checkbox" v-model="filter.overlay" />正文引用</label><small>双击目录展开或折叠</small>
    </div>
    <div class="wg-sub" v-if="tracing">
      <select aria-label="起点" v-model="start">
        <option v-for="n in options" :key="n.id" :value="n.id">{{ n.title }} · {{ n.path }}</option>
      </select>
      <button title="交换起点和终点" :disabled="!end" @click="[start, end] = [end, start]"><ChevronsUpDown /></button>
      <select aria-label="终点" v-model="end">
        <option value="">选择目标文档</option>
        <option v-for="n in options" :key="n.id" :value="n.id">{{ n.title }} · {{ n.path }}</option>
      </select>
      <small role="status">{{
        !end
          ? '在图中点选终点，或从列表选择'
          : end === start
            ? '起点与终点相同'
            : trace.length
              ? trace.length + ' 跳引用'
              : '已读取的资料间没有可追溯的引用路径'
      }}</small>
      <button v-if="trace.length && settings.motion && !reduced" class="wg-replay" @click="replayTrace">
        <RotateCcw />重播路径
      </button>
      <button title="退出查找" @click="exitTrace()"><X /></button>
      <div class="wg-steps" v-if="trace.length">
        {{ doc(start)?.title
        }}<button
          v-for="s in trace"
          :key="s.id"
          :aria-pressed="active === s.id"
          :class="{ 'wg-playing': playing === s.id }"
          @click="chooseEdge(s.id)"
        >
          <component :is="graph.links.get(s.id)?.a === s.from ? ArrowRight : ArrowLeft" />{{ doc(s.to)?.title }}
        </button>
      </div>
    </div>
    <div v-if="current" class="wg-small wg-sub">
      <button @click="pane = false">画布</button><button @click="pane = true">连接详情</button>
    </div>
    <div class="wg-body" :class="{ 'wg-detail': pane && current }" :style="{ '--wg-width': settings.width + 'px' }">
      <GraphCanvas
        ref="canvas"
        :scene="scene"
        :settings="settings"
        :mode="mode"
        :storage="storage"
        :radii="graph.radii"
        :isolated="complete ? graph.isolated : new Set<string>()"
        :selected="selected"
        :edge="active"
        :route="route"
        @step="playing = $event"
        :complete="complete"
        :summary="summary"
        @select="pickNode"
        @edge="chooseEdge"
        @clear="clear"
        @open="open"
        @full="full = !full"
        @menu="context"
        @reset="setFilter"
      />
      <aside ref="aside" v-if="current && pane">
        <div class="wg-resize" @pointerdown="resize" />
        <div class="wg-row">
          <small>{{ names[current.kind] }}</small><button title="关闭详情" @click="clear"><X /></button>
        </div>
        <h3 :key="current.id">{{ current.title }}</h3>
        <small>{{ current.path }}</small>
        <div class="wg-row">
          <button v-if="current.anchor" @click="model.open(selected)">打开目录位置</button>
          <button v-if="current.kind === 'directory'" @click="open(selected)">
            {{ filter.collapsed.includes(selected) ? '展开' : '折叠' }}目录
          </button>
          <template v-else>
            <button @click="open(selected)">
              {{ current.kind === 'binding' ? '检查工程绑定' : '打开正文' }}<ArrowUpRight />
            </button>
            <button @click="change('local', selected)">{{ mode === 'local' ? '以此为中心' : '查看局部关系' }}</button>
            <button v-if="groups.some((g) => g.title === '关联资料')" @click="toggle(filter.expanded, selected)">
              {{ filter.expanded.includes(selected) ? '收起资料' : '展开资料' }}
            </button>
            <button v-if="current.kind !== 'binding' && !tracing" @click="begin(selected)">查找连接</button>
            <button v-if="mode !== 'hierarchy'" @click="pin(selected)">
              {{ pinned(selected) ? '释放位置' : '固定位置' }}
            </button>
          </template>
        </div>
        <small>{{ counts }}</small>
        <section v-if="edge" :key="edge.id" class="wg-edge">
          <div class="wg-row">
            <b>{{ edge.tree ? '目录层级' : '正文引用' }}</b><button @click="active = ''">收起</button>
          </div>
          <p>{{ doc(edge.a)?.title }} → {{ doc(edge.b)?.title }}</p>
          <template v-if="details">
            <p>{{ details.chapter }} · {{ details.label }}</p>
            <small>{{ details.href }}</small>
            <div class="wg-row">
              <button @click="model.follow(active, true)">打开引用处</button
              ><button @click="model.follow(active, false)">
                {{ doc(edge.b)?.kind === 'binding' ? '检查工程绑定' : '打开目标' }}
              </button>
            </div>
            <template v-if="pair && pair.records.length > 1"
              ><button
                class="wg-item"
                v-for="r in pair.records"
                :key="r.id"
                :aria-pressed="active === r.id"
                @click="chooseEdge(r.id)"
              >
                {{ doc(r.a)?.title }} → {{ doc(r.b)?.title
                }}<small>{{ model.describe(r.id).chapter }} · {{ model.describe(r.id).label }}</small>
              </button></template
            >
          </template>
          <button @click="locate(other(edge))">查看相邻节点 · {{ other(edge).title }}</button>
        </section>
        <section v-for="g in groups" :key="g.title">
          <h4>{{ g.title }} · {{ g.items.length }}</h4>
          <button
            v-for="item in g.items"
            :key="item.n.id"
            class="wg-item"
            :aria-pressed="item.links.some((e) => e.id === active)"
            @click="chooseEdge(item.links[0].id)"
          >
            {{ item.n.title }}<small>{{ item.links.length }} 处 · {{ item.n.path }}</small>
          </button>
        </section>
        <p v-if="!groups.length">暂无可追溯的连接</p>
      </aside>
    </div>
  </section>
</template>
