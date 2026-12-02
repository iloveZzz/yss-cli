<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import {
  ArrowLeftRight, ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, Crosshair, Layers3, Link2, Network, Route
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import type { WikiAddress } from '@/services/workbench-wiki'
import { isWebLink } from '@/views/SpecDetail/schemas/markdown'
import { addressKey } from '../schemas/tree'
import {
  layoutGraph, materialLabel, nodeKindLabel, otherNode, traceCitations, type GraphEdge, type GraphNode, type WikiGraph
} from '../schemas/graph'
import GraphCanvas from './GraphCanvas.vue'
import './graph.css'

const props = defineProps<{ graph: WikiGraph; focus?: WikiAddress; complete: boolean }>()
const emit = defineEmits<{
  read: [address: WikiAddress, anchor?: string]
  follow: [address: WikiAddress, href: string]
}>()
const defaultNode = () => props.graph.home ?? props.graph.pages[0]
const initialFocus = props.focus && props.graph.nodes.get(addressKey(props.focus))
const startingNode = initialFocus ?? defaultNode()
const selected = ref(startingNode?.id ?? '')
const selection = ref(0)
const nearby = ref(initialFocus?.kind === 'page' || initialFocus?.kind === 'material')
const center = ref(selected.value)
const pageLimit = 24
const materialLimit = 10
const pageOffset = ref(Math.max(0, Math.floor(props.graph.pages.findIndex(page => page.id === selected.value) / pageLimit) * pageLimit))
const showHierarchy = ref(true)
const showCitations = ref(true)
const allLines = ref(false)
const showTrace = ref(false)
const traceStart = ref(startingNode?.kind === 'material' && startingNode.material === 'binding'
  ? defaultNode()?.id ?? '' : selected.value)
const traceTarget = ref('')
const activeEdge = ref<string>()
const detailsVisible = ref(false)
const listLimit = ref(16)
const canvas = useTemplateRef<InstanceType<typeof GraphCanvas>>('canvas')
const detail = useTemplateRef<HTMLElement>('detail')
const inspector = useTemplateRef<HTMLElement>('inspector')
const traceInput = useTemplateRef<HTMLSelectElement>('traceInput')

const selectedNode = computed(() => props.graph.nodes.get(selected.value))
const edge = computed(() => activeEdge.value ? props.graph.edges.get(activeEdge.value) : undefined)
const trace = computed(() => showTrace.value && traceStart.value && traceTarget.value
  ? traceCitations(props.graph, traceStart.value, traceTarget.value) : [])
const pathEdges = computed(() => new Set(trace.value.map(step => step.edge.id)))
const pathNodes = computed(() => new Set(trace.value.flatMap(step => [step.from, step.to])))
const materialOptions = computed(() => Array.from(props.graph.nodes.values()).filter((node): node is Extract<GraphNode, { kind: 'material' }> =>
  node.kind === 'material' && node.material !== 'binding'))
const related = computed(() => props.graph.connections.get(selected.value) ?? [])
const groups = computed(() => [
  { title: '目录层级', edges: related.value.filter(item => item.kind === 'hierarchy') },
  { title: '引用的资料', edges: related.value.filter(item => item.kind === 'citation' && item.source.id === selected.value) },
  { title: '反向引用', edges: related.value.filter(item => item.kind === 'citation' && item.target.id === selected.value) }
].filter(group => group.edges.length))
const relatedMaterials = computed(() => new Set(related.value.map(item => otherNode(item, selected.value))
  .filter(node => node.kind === 'material')).size)
const parallelCitations = computed(() => {
  const current = edge.value
  if (!current || current.kind !== 'citation') return []
  return (props.graph.connections.get(current.source.id) ?? []).filter(item =>
    item.kind === 'citation' && item.target.id === current.target.id)
})
const visible = computed(() => {
  const graph = props.graph
  const nodes = new Map<string, GraphNode>()
  function include(node?: GraphNode) {
    for (let current = node; current && !nodes.has(current.id); current = graph.parents.get(current.id)) {
      nodes.set(current.id, current)
    }
  }
  for (const id of [...pathNodes.value].slice(0, pageLimit)) include(graph.nodes.get(id))
  if (nearby.value) {
    const direct = graph.connections.get(center.value) ?? []
    for (const node of new Set(direct.map(item => otherNode(item, center.value)).filter(node => node.kind !== 'material'))) {
      if (nodes.size >= pageLimit) break
      include(node)
    }
    include(graph.nodes.get(center.value))
  } else {
    include(graph.home)
    for (const node of graph.pages.slice(pageOffset.value, pageOffset.value + pageLimit)) include(node)
  }
  // Keep the actual link endpoints visible when inspecting references that exceed the overview's density.
  include(selectedNode.value)
  include(edge.value?.source)
  include(edge.value?.target)
  const focus = nearby.value ? center.value : selected.value
  const attachments = new Set((graph.connections.get(focus) ?? []).map(item => otherNode(item, focus))
    .filter(node => node.kind === 'material'))
  for (const node of [...attachments].slice(0, materialLimit)) include(node)
  return nodes
})
const layout = computed(() => layoutGraph([...visible.value.values()]))
const availableLines = computed(() => {
  const links = new Map<string, GraphEdge>()
  for (const id of visible.value.keys()) {
    for (const item of props.graph.connections.get(id) ?? []) {
      if (!(item.kind === 'hierarchy' ? showHierarchy.value : showCitations.value)) continue
      if (!visible.value.has(item.source.id) || !visible.value.has(item.target.id)) continue
      const key = JSON.stringify([item.kind, item.source.id, item.target.id])
      const previous = links.get(key)
      if (!previous || item.id === activeEdge.value || (previous.id !== activeEdge.value && pathEdges.value.has(item.id))) {
        links.set(key, item)
      }
    }
  }
  return [...links.values()]
})
const focusedLines = computed(() => availableLines.value.filter(item =>
  item.kind === 'hierarchy' || item.id === activeEdge.value || pathEdges.value.has(item.id)
  || item.source.id === selected.value || item.target.id === selected.value
  || (nearby.value && (item.source.id === center.value || item.target.id === center.value))
))
const crowded = computed(() => availableLines.value.length > 65 && focusedLines.value.length < availableLines.value.length)
const lines = computed(() => crowded.value && !allLines.value ? focusedLines.value : availableLines.value)

watch(() => props.graph, graph => {
  if (!graph.nodes.has(selected.value)) selected.value = defaultNode()?.id ?? ''
  if (!graph.nodes.has(center.value)) center.value = selected.value
  if (!graph.edges.has(activeEdge.value ?? '')) activeEdge.value = undefined
  if (!graph.nodes.has(traceStart.value)) traceStart.value = defaultNode()?.id ?? ''
  if (!graph.nodes.has(traceTarget.value)) traceTarget.value = ''
  pageOffset.value = Math.min(pageOffset.value, Math.floor(Math.max(0, graph.pages.length - 1) / pageLimit) * pageLimit)
})
watch([traceStart, traceTarget], () => {
  activeEdge.value = undefined
  if (traceTarget.value) void canvas.value?.reveal(traceStart.value, true)
})

function selectNode(id: string) {
  if (id !== selected.value) selection.value++
  selected.value = id
  activeEdge.value = undefined
  listLimit.value = 16
  detailsVisible.value = true
  if (inspector.value) inspector.value.scrollTop = 0
}

async function selectEdge(id: string) {
  const item = props.graph.edges.get(id)
  if (!item) return
  activeEdge.value = id
  if (item.kind === 'citation') showCitations.value = true
  else showHierarchy.value = true
  detailsVisible.value = true
  await nextTick()
  const port = inspector.value
  if (port && detail.value) {
    port.scrollTop += detail.value.getBoundingClientRect().top - port.getBoundingClientRect().top - 8
  }
  detail.value?.focus({ preventScroll: true })
}

function setScope(value: boolean) {
  nearby.value = value
  if (value) {
    center.value = selected.value
    showTrace.value = false
  }
  activeEdge.value = undefined
  detailsVisible.value = false
  void canvas.value?.reveal(selected.value, true)
}

async function toggleTrace() {
  showTrace.value = !showTrace.value
  if (!showTrace.value) return
  nearby.value = false
  showCitations.value = true
  const node = selectedNode.value
  if (node && node.kind !== 'directory' && !(node.kind === 'material' && node.material === 'binding')) traceStart.value = node.id
  await nextTick()
  traceInput.value?.focus()
}

function swapTrace() {
  if (traceTarget.value) [traceStart.value, traceTarget.value] = [traceTarget.value, traceStart.value]
}
function readNode(node: GraphNode) {
  if (node.kind === 'page' || node.kind === 'home') emit('read', node.page.address)
  if (node.kind === 'directory' && node.branch.anchor && props.graph.home) {
    emit('read', props.graph.home.page.address, node.branch.anchor)
  }
}
function edgeDescription(item: GraphEdge) {
  return item.kind === 'citation' ? props.graph.sourceChapter(item)?.title || item.link.label
    : item.source.id === selected.value ? '下级' : '上级'
}
function changePage(offset: number) {
  pageOffset.value += offset
  const page = props.graph.pages[pageOffset.value]
  if (page) {
    selectNode(page.id)
    detailsVisible.value = false
    void canvas.value?.reveal(page.id)
  }
}
</script>

<template>
  <Card class="wiki-graph shadow-none" aria-labelledby="wiki-graph-title">
    <header class="graph-header wiki-frosted">
      <div class="graph-heading">
        <span class="graph-heading-icon"><Network aria-hidden="true" /></span>
        <div>
          <h2 id="wiki-graph-title">文档关系图</h2>
          <p>{{ graph.pages.length }} 个 Wiki 页面<span v-if="!complete"> · 仅含已读取页面</span></p>
        </div>
      </div>
      <div class="graph-actions">
        <div class="wiki-segmented" role="group" aria-label="图谱范围">
          <Button variant="ghost" :aria-pressed="!nearby" @click="setScope(false)"><Layers3 aria-hidden="true" />全库</Button>
          <Button variant="ghost" :aria-pressed="nearby" @click="setScope(true)"><Crosshair aria-hidden="true" />邻近</Button>
        </div>
        <Button variant="outline" :aria-expanded="showTrace" aria-controls="wiki-graph-trace" @click="toggleTrace">
          <Route aria-hidden="true" />查找连接
        </Button>
      </div>
    </header>

    <section v-if="showTrace" id="wiki-graph-trace" class="graph-trace" aria-label="查找引用路径">
      <div class="graph-trace-pickers">
        <div class="graph-picker">
          <label for="wiki-graph-trace-start">起点</label>
          <select id="wiki-graph-trace-start" ref="traceInput" v-model="traceStart">
            <optgroup label="Wiki 页面">
              <option v-for="node in graph.pages" :key="node.id" :value="node.id">{{ node.title }} · {{ node.page.address.path }}</option>
            </optgroup>
            <optgroup v-if="materialOptions.length" label="关联资料">
              <option v-for="node in materialOptions" :key="node.id" :value="node.id">{{ node.title }} · {{ node.location }}</option>
            </optgroup>
          </select>
        </div>
        <Button variant="ghost" size="icon" aria-label="交换起点和终点" :disabled="!traceTarget" @click="swapTrace"><ArrowLeftRight /></Button>
        <div class="graph-picker">
          <label for="wiki-graph-trace-target">终点</label>
          <select id="wiki-graph-trace-target" v-model="traceTarget">
            <option value="">选择目标文档</option>
            <optgroup label="Wiki 页面">
              <option v-for="node in graph.pages" :key="node.id" :value="node.id">{{ node.title }} · {{ node.page.address.path }}</option>
            </optgroup>
            <optgroup v-if="materialOptions.length" label="关联资料">
              <option v-for="node in materialOptions" :key="node.id" :value="node.id">{{ node.title }} · {{ node.location }}</option>
            </optgroup>
          </select>
        </div>
      </div>
      <p role="status">
        <template v-if="!traceTarget">选择终点后高亮引用路径。</template>
        <template v-else-if="traceStart === traceTarget">请选择两个不同的文档。</template>
        <template v-else-if="!trace.length">已读取的资料间没有可追溯的引用路径。</template>
        <template v-else>找到 {{ trace.length }} 跳引用。箭头表示实际引用方向。</template>
      </p>
      <ol v-if="trace.length" class="graph-trace-steps" aria-label="引用路径">
        <li>{{ graph.nodes.get(traceStart)?.title }}</li>
        <li v-for="step in trace" :key="step.edge.id">
          <ArrowRight :class="{ 'rotate-180': step.edge.source.id !== step.from }" role="img"
            :aria-label="step.edge.source.id === step.from ? '正向引用' : '反向追溯'" />
          <Button variant="ghost" size="sm" @click="selectEdge(step.edge.id)">{{ graph.nodes.get(step.to)?.title }}</Button>
        </li>
      </ol>
    </section>

    <div class="graph-mobile-navigation wiki-segmented" role="group" aria-label="关系图区域">
      <Button variant="ghost" :aria-pressed="!detailsVisible" @click="detailsVisible = false">画布</Button>
      <Button variant="ghost" :aria-pressed="detailsVisible" @click="detailsVisible = true">连接详情</Button>
    </div>
    <div class="graph-body" :data-details="detailsVisible">
      <div class="graph-artifact">
        <div class="graph-controls">
          <div class="graph-layer-filters" role="group" aria-label="显示连接类型">
            <Button variant="ghost" :aria-pressed="showHierarchy" @click="showHierarchy = !showHierarchy">
              <span class="graph-key hierarchy" aria-hidden="true"></span>目录层级
            </Button>
            <Button variant="ghost" :aria-pressed="showCitations" @click="showCitations = !showCitations">
              <span class="graph-key" aria-hidden="true"></span>正文引用
            </Button>
            <Button v-if="crowded" variant="outline" :aria-pressed="allLines" title="显示当前画布内的全部连接" @click="allLines = !allLines">
              全部连线 <span>{{ availableLines.length }}</span>
            </Button>
          </div>
          <div v-if="!nearby && graph.pages.length > pageLimit" class="graph-page-controls">
            <Button size="icon" variant="ghost" aria-label="前一组页面" :disabled="pageOffset === 0" @click="changePage(-pageLimit)"><ChevronLeft /></Button>
            <span>{{ pageOffset + 1 }}–{{ Math.min(pageOffset + pageLimit, graph.pages.length) }} / {{ graph.pages.length }} 页</span>
            <Button size="icon" variant="ghost" aria-label="后一组页面" :disabled="pageOffset + pageLimit >= graph.pages.length" @click="changePage(pageLimit)"><ChevronRight /></Button>
          </div>
        </div>
        <GraphCanvas ref="canvas" :layout="layout" :edges="lines" :selected="selected" :selection="selection" :active-edge="activeEdge"
          :path-edges="pathEdges" :path-nodes="pathNodes" @node="selectNode" @edge="selectEdge" />
      </div>

      <aside ref="inspector" class="graph-inspector wiki-scroll wiki-frosted" aria-label="连接详情">
        <div v-if="selectedNode" class="graph-inspector-node">
          <p class="graph-inspector-label">{{ selectedNode.kind === 'material' ? materialLabel[selectedNode.material] : nodeKindLabel[selectedNode.kind] }}</p>
          <h3>{{ selectedNode.title }}</h3>
          <p v-if="selectedNode.kind === 'material'" class="path-text">{{ selectedNode.location }}</p>
          <p v-else-if="selectedNode.kind !== 'directory'" class="path-text">{{ selectedNode.page.address.path }}</p>
          <p v-else-if="selectedNode.branch.kind === 'folder'" class="path-text">{{ selectedNode.branch.path }}</p>
          <div class="graph-actions">
            <Button v-if="selectedNode.kind !== 'material' && (selectedNode.kind !== 'directory' || selectedNode.branch.anchor)"
              variant="outline" size="sm" @click="readNode(selectedNode)">打开正文<ArrowUpRight aria-hidden="true" /></Button>
            <Button v-if="!nearby || center !== selected" variant="ghost" size="sm" @click="setScope(true)">查看邻近连接</Button>
          </div>
        </div>

        <section v-if="edge" ref="detail" class="graph-edge-detail" tabindex="-1" aria-label="所选连线">
          <div class="graph-edge-title"><Link2 aria-hidden="true" /><strong>{{ edge.kind === 'citation' ? '正文引用' : '目录层级' }}</strong>
            <Button variant="ghost" size="sm" @click="activeEdge = undefined">收起</Button>
          </div>
          <p class="graph-edge-direction">{{ edge.source.title }} <ArrowRight aria-hidden="true" /> {{ edge.target.title }}</p>
          <template v-if="edge.kind === 'citation'">
            <p v-if="graph.sourceChapter(edge)" class="muted">{{ graph.sourceChapter(edge)?.title }}</p>
            <p class="path-text">{{ edge.link.href }}</p>
            <div class="graph-actions">
              <Button variant="outline" size="sm" @click="emit('read', edge.source.page.address, graph.sourceChapter(edge)?.id)">打开引用处</Button>
              <Button v-if="isWebLink(edge.link.href)" variant="ghost" size="sm" as-child>
                <a :href="edge.link.href" rel="noopener noreferrer" target="_blank">打开目标<ArrowUpRight aria-hidden="true" /></a>
              </Button>
              <Button v-else variant="ghost" size="sm" @click="emit('follow', edge.source.page.address, edge.link.href)">
                {{ edge.link.bindingNeeded ? '检查工程绑定' : '打开目标' }}
              </Button>
            </div>
            <div v-if="parallelCitations.length > 1" class="graph-other-citations">
              <label for="wiki-graph-citation-position">同一对文档的引用位置</label>
              <select id="wiki-graph-citation-position" :value="edge.id" @change="selectEdge(($event.target as HTMLSelectElement).value)">
                <option v-for="(item, index) in parallelCitations" :key="item.id" :value="item.id">{{ index + 1 }}. {{ edgeDescription(item) }}</option>
              </select>
            </div>
          </template>
          <Button v-else variant="ghost" size="sm" @click="selectNode(otherNode(edge, selected).id)">查看相邻节点</Button>
        </section>

        <p v-if="relatedMaterials > materialLimit" class="graph-limit muted">画布最多展开 {{ materialLimit }} 份相关资料，其他引用见下方列表。</p>
        <section v-for="group in groups" :key="group.title" class="graph-connection-group">
          <h4>{{ group.title }} <span>{{ group.edges.length }}</span></h4>
          <ul>
            <li v-for="item in group.edges.slice(0, listLimit)" :key="item.id">
              <Button variant="ghost" class="graph-connection" :aria-pressed="activeEdge === item.id" @click="selectEdge(item.id)">
                <strong>{{ otherNode(item, selected).title }}</strong><small>{{ edgeDescription(item) }}</small>
              </Button>
            </li>
          </ul>
        </section>
        <p v-if="!groups.length" class="muted">暂无可追溯的连接。</p>
        <Button v-if="groups.some(group => group.edges.length > listLimit)" variant="ghost" @click="listLimit += 16">显示更多连接</Button>
      </aside>
    </div>
  </Card>
</template>
