<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  ArrowDownLeft, ArrowDownRight, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUpRight,
  BookOpen, ChevronRight, Crosshair, GitFork, Layers3, Link2, Network, Route,
} from '@lucide/vue'
import GraphCanvas from './GraphCanvas.vue'
import { Badge } from './components/ui/badge'
import { Button } from './components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './components/ui/select'
import { kindLabels, repositoryName, wikiTopics } from './documents'
import {
  connections, graphDocuments, graphEdges, graphNodeById, neighborhoodLayout,
  otherEnd, overviewLayout, traceCitations,
} from './wiki-graph'
import type { GraphEdge, GraphNode } from './wiki-graph'

const props = defineProps<{
  focusId: string
  webBound: boolean
  readHref: (page: string, section?: string) => string
}>()

const startingNode = () => graphNodeById.get(props.focusId) ?? graphNodeById.get('index')!
const selected = ref(startingNode().id)
const center = ref(selected.value)
const scope = ref<'overview' | 'neighbors'>(startingNode().level === 'home' ? 'overview' : 'neighbors')
const showTree = ref(true)
const showCitations = ref(true)
const edgeId = ref<string>()
const displayTrace = ref(false)
const traceStart = ref(startingNode().document ? startingNode().id : 'index')
const traceTarget = ref<string>()
const viewport = ref<InstanceType<typeof GraphCanvas>>()
const details = ref<HTMLElement>()
const inspector = ref<HTMLElement>()

const fullLayout = overviewLayout()
const selectedNode = computed(() => graphNodeById.get(selected.value)!)
const layout = computed(() => scope.value === 'overview' ? fullLayout : neighborhoodLayout(graphNodeById.get(center.value)!))
const visibleNodes = computed(() => new Set(layout.value.placements.map(item => item.node.id)))
const edges = computed(() => graphEdges.filter(edge =>
  (edge.kind === 'hierarchy' ? showTree.value : showCitations.value) &&
  visibleNodes.value.has(edge.source.id) && visibleNodes.value.has(edge.target.id),
))
const edge = computed(() => edges.value.find(item => item.id === edgeId.value))
const nodeConnections = computed(() => connections(selected.value).filter(item =>
  item.kind === 'hierarchy' ? showTree.value : showCitations.value,
))
const groups = computed(() => [
  { label: '目录层级', icon: GitFork, items: nodeConnections.value.filter(item => item.kind === 'hierarchy') },
  { label: '引用的资料', icon: ArrowDownRight, items: nodeConnections.value.filter(item => item.kind === 'citation' && item.source.id === selected.value) },
  { label: '引用此页', icon: ArrowDownLeft, items: nodeConnections.value.filter(item => item.kind === 'citation' && item.target.id === selected.value) },
].filter(group => group.items.length))
const trace = computed(() => displayTrace.value && traceTarget.value
  ? traceCitations(traceStart.value, traceTarget.value)
  : undefined)
const pathEdges = computed(() => new Set(trace.value?.map(step => step.edge.id) ?? []))
const pathNodes = computed(() => new Set(trace.value?.flatMap(step => [step.from.id, step.to.id]) ?? []))
const traceName = computed(() => graphNodeById.get(traceStart.value)?.title)

watch(() => props.focusId, () => {
  const node = startingNode()
  selected.value = node.id
  center.value = node.id
  scope.value = node.level === 'home' ? 'overview' : 'neighbors'
  edgeId.value = undefined
  displayTrace.value = false
  traceTarget.value = undefined
  void viewport.value?.reveal(node.id)
})
watch(edges, items => {
  if (!items.some(item => item.id === edgeId.value)) edgeId.value = undefined
})

function chooseScope(value: 'overview' | 'neighbors') {
  scope.value = value
  if (value === 'neighbors') {
    displayTrace.value = false
    center.value = selected.value
  }
  edgeId.value = undefined
  void viewport.value?.reveal(selected.value)
}

async function selectNode(id: string, keyboard: boolean) {
  selected.value = id
  edgeId.value = undefined
  if (keyboard) {
    await nextTick()
    focusInspector()
  }
}

async function selectEdge(id: string, focus = false) {
  const connection = graphEdges.find(item => item.id === id)
  if (!connection) return
  if (connection.kind === 'hierarchy') showTree.value = true
  else showCitations.value = true
  if (!visibleNodes.value.has(connection.source.id) || !visibleNodes.value.has(connection.target.id)) {
    scope.value = 'overview'
  }
  edgeId.value = id
  if (!focus) return
  await nextTick()
  details.value?.focus()
}

async function closeEdge() {
  edgeId.value = undefined
  await nextTick()
  inspector.value?.focus({ preventScroll: true })
}

async function toggleTrace() {
  displayTrace.value = !displayTrace.value
  edgeId.value = undefined
  if (displayTrace.value) {
    scope.value = 'overview'
    showCitations.value = true
    const node = selectedNode.value
    traceStart.value = node.document ? node.id : 'index'
    if (traceStart.value === traceTarget.value) traceTarget.value = undefined
    await nextTick()
    document.getElementById('graph-trace-start')?.focus()
  }
}

function swapTrace() {
  if (!traceTarget.value) return
  const start = traceStart.value
  traceStart.value = traceTarget.value
  traceTarget.value = start
  edgeId.value = undefined
}

function nodeMeta(node: GraphNode) {
  const doc = node.document
  if (!doc) return '主题目录'
  if (doc.repository === 'web' && !props.webBound) return '工程待绑定'
  return kindLabels[doc.kind]
}

function nodeDetail(node: GraphNode) {
  const doc = node.document
  return doc
    ? repositoryName(doc.repository) + ' / ' + doc.path
    : wikiTopics.find(topic => topic.id === node.id)?.summary
}

function sectionLabel(node: GraphNode, id?: string) {
  return node.document?.sections?.find(section => section.id === id)?.title
}

function edgeSummary(item: GraphEdge) {
  if (item.kind === 'hierarchy') return item.source.id === selected.value ? '下级页面' : '上级目录'
  return sectionLabel(item.source, item.sourceSection) ?? item.label
}

function focusInspector() {
  const panel = inspector.value
  if (!panel) return
  const top = panel.getBoundingClientRect().top
  if (top < 0 || top + 80 > window.innerHeight) panel.scrollIntoView({ block: 'start' })
  panel.focus({ preventScroll: true })
}
</script>

<template>
  <section class="graph-view" aria-labelledby="graph-title">
    <header class="graph-overview-header">
      <div class="graph-heading">
        <div class="graph-heading-icon"><Network :size="22" aria-hidden="true" /></div>
        <div>
          <h2 id="graph-title" data-reader-title tabindex="-1">文档关系图</h2>
          <p>浏览主题层级，沿引用追溯 Spec、归档与工程资料。</p>
        </div>
      </div>
      <div class="graph-actions">
        <div class="graph-mode" role="group" aria-label="关系图范围">
          <Button variant="ghost" :aria-pressed="scope === 'overview'" @click="chooseScope('overview')"><Layers3 aria-hidden="true" />全库</Button>
          <Button variant="ghost" :aria-pressed="scope === 'neighbors'" @click="chooseScope('neighbors')"><Crosshair aria-hidden="true" />邻近</Button>
        </div>
        <Button variant="outline" class="graph-trace-toggle" :aria-expanded="displayTrace" aria-controls="graph-trace" @click="toggleTrace">
          <Route aria-hidden="true" />查找连接
        </Button>
      </div>
    </header>

    <section v-if="displayTrace" id="graph-trace" class="graph-trace" aria-label="两页之间的连接">
      <div class="graph-trace-fields">
        <div class="graph-field">
          <label for="graph-trace-start">起点</label>
          <Select v-model="traceStart">
            <SelectTrigger id="graph-trace-start" class="graph-select">
              <SelectValue placeholder="选择起点" />
            </SelectTrigger>
            <SelectContent class="graph-select-menu">
              <SelectItem v-for="node in graphDocuments" :key="node.id" :value="node.id">{{ node.title }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button variant="ghost" size="icon" aria-label="交换起点和终点" :disabled="!traceTarget" @click="swapTrace">
          <ArrowLeftRight aria-hidden="true" />
        </Button>
        <div class="graph-field">
          <label for="graph-trace-target">终点</label>
          <Select v-model="traceTarget">
            <SelectTrigger id="graph-trace-target" class="graph-select"><SelectValue placeholder="选择目标文档" /></SelectTrigger>
            <SelectContent class="graph-select-menu">
              <SelectItem v-for="node in graphDocuments" :key="node.id" :value="node.id">{{ node.title }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <div class="graph-trace-result">
        <div role="status" class="graph-trace-status">
          <template v-if="!traceTarget">选择终点后，在图上高亮引用路径。</template>
          <template v-else-if="traceStart === traceTarget">请选择不同的起点和终点。</template>
          <template v-else-if="!trace?.length">两份资料间没有可追溯的引用路径。</template>
          <template v-else>已找到 {{ trace.length }} 跳引用。箭头保留正文中的引用方向。</template>
        </div>
        <ol v-if="trace?.length" class="trace-steps" aria-label="引用路径">
          <li class="trace-first">{{ traceName }}</li>
          <li v-for="step in trace" :key="step.edge.id">
            <component :is="step.edge.source === step.from ? ArrowRight : ArrowLeft" :size="15"
              :aria-label="step.edge.source === step.from ? '正向引用' : '反向追溯'" role="img" />
            <Button variant="ghost" size="sm" :aria-label="'查看连接至' + step.to.title" @click="selectEdge(step.edge.id, true)">
              {{ step.to.title }}
            </Button>
          </li>
        </ol>
      </div>
    </section>

    <div class="graph-layout">
      <div class="graph-artifact">
        <div class="graph-layers">
          <div class="graph-layer-filters" role="group" aria-label="显示连接类型">
            <Button variant="ghost" :aria-pressed="showTree" @click="showTree = !showTree"><span class="legend-line hierarchy-line" aria-hidden="true"></span>目录层级</Button>
            <Button variant="ghost" :aria-pressed="showCitations" @click="showCitations = !showCitations"><span class="legend-line citation-line" aria-hidden="true"></span>正文引用</Button>
          </div>
          <Button variant="ghost" class="graph-details-jump" @click="focusInspector">查看详情<ChevronRight aria-hidden="true" /></Button>
        </div>
        <GraphCanvas ref="viewport" :layout="layout" :edges="edges" :selected="selected"
          :center="scope === 'neighbors' ? center : undefined" :active-edge="edgeId"
          :path-edges="pathEdges" :path-nodes="pathNodes" :trace-active="pathEdges.size > 0" :web-bound="webBound"
          @node="selectNode" @edge="selectEdge" />
      </div>

      <aside ref="inspector" class="graph-inspector" tabindex="-1" aria-label="关系图详情">
        <template v-if="edge">
          <div class="inspector-head">
            <Button variant="ghost" size="sm" @click="closeEdge"><ArrowLeft aria-hidden="true" />节点详情</Button>
            <Badge variant="secondary">{{ edge.kind === 'hierarchy' ? '目录层级' : '正文引用' }}</Badge>
          </div>
          <h3 ref="details" tabindex="-1" class="inspector-title">{{ edge.kind === 'citation' ? '引用详情' : '层级详情' }}</h3>
          <p v-if="edge.kind === 'citation'" class="inspector-quote">{{ edge.label }}</p>
          <div class="inspector-endpoints">
            <div>
              <span>{{ edge.kind === 'citation' ? '引用来源' : '上级目录' }}</span>
              <strong>{{ edge.source.title }}</strong>
              <small v-if="sectionLabel(edge.source, edge.sourceSection)">{{ sectionLabel(edge.source, edge.sourceSection) }}</small>
              <Button as="a" variant="ghost" size="sm" :href="readHref(edge.source.page, edge.sourceSection ?? edge.source.section)">
                {{ edge.kind === 'citation' ? '打开引用处' : '打开上级' }}<ArrowUpRight aria-hidden="true" />
              </Button>
            </div>
            <div>
              <span>{{ edge.kind === 'citation' ? '引用目标' : '下级页面' }}</span>
              <strong>{{ edge.target.title }}</strong>
              <small v-if="sectionLabel(edge.target, edge.targetSection)">{{ sectionLabel(edge.target, edge.targetSection) }}</small>
              <Button as="a" variant="ghost" size="sm" :href="readHref(edge.target.page, edge.targetSection ?? edge.target.section)">
                {{ edge.kind === 'citation' ? '打开目标' : '打开下级' }}<ArrowUpRight aria-hidden="true" />
              </Button>
            </div>
          </div>
        </template>

        <template v-else>
          <div class="inspector-head">
            <span><Link2 :size="16" aria-hidden="true" />节点详情</span>
            <Badge variant="secondary">{{ nodeMeta(selectedNode) }}</Badge>
          </div>
          <h3 class="inspector-title">{{ selectedNode.title }}</h3>
          <p class="inspector-meta" :class="{ path: selectedNode.document }">{{ nodeDetail(selectedNode) }}</p>
          <div class="inspector-actions">
            <Button as="a" size="sm" :href="readHref(selectedNode.page, selectedNode.section)"><BookOpen aria-hidden="true" />阅读此页</Button>
            <Button v-if="scope !== 'neighbors' || selected !== center" variant="outline" size="sm" @click="chooseScope('neighbors')">
              <Crosshair aria-hidden="true" />以此为中心
            </Button>
          </div>

          <div v-for="group in groups" :key="group.label" class="inspector-group">
            <h4><component :is="group.icon" :size="15" aria-hidden="true" />{{ group.label }}<span>{{ group.items.length }}</span></h4>
            <ul>
              <li v-for="item in group.items" :key="item.id">
                <Button variant="ghost" class="connection-item" @click="selectEdge(item.id, true)">
                  <span><strong>{{ otherEnd(item, selected).title }}</strong><small>{{ edgeSummary(item) }}</small></span>
                  <ChevronRight aria-hidden="true" />
                </Button>
              </li>
            </ul>
          </div>
          <p v-if="!groups.length" class="inspector-empty">当前筛选下没有可见连接。</p>
        </template>
      </aside>
    </div>
  </section>
</template>
