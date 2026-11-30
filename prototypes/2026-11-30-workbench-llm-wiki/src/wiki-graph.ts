import { directory, documents, wikiTopics } from './documents'
import type { WikiDocument } from './documents'

export interface GraphNode {
  id: string
  title: string
  level: 'home' | 'topic' | 'page' | 'source'
  page: string
  section?: string
  document?: WikiDocument
}

export interface GraphEdge {
  id: string
  kind: 'hierarchy' | 'citation'
  source: GraphNode
  target: GraphNode
  label: string
  sourceSection?: string
  targetSection?: string
}

export interface Placement {
  node: GraphNode
  x: number
  y: number
  width: number
  height: number
}

export interface Layout {
  width: number
  height: number
  columns: { x: number; label: string }[]
  placements: Placement[]
}

export const graphDocuments: GraphNode[] = documents.filter(doc => !doc.failure).map(doc => ({
  id: doc.id, title: doc.title, page: doc.id, document: doc,
  level: doc.id === 'index' ? 'home' : directory.includes(doc.id) ? 'page' : 'source',
}))
const topicNodes: GraphNode[] = wikiTopics.map(topic => ({
  id: topic.id, title: topic.title, level: 'topic', page: 'index', section: topic.id,
}))
export const graphNodes = [...graphDocuments, ...topicNodes]
export const graphNodeById = new Map(graphNodes.map(node => [node.id, node]))
const home = graphNodeById.get('index')!

function hierarchyEdge(source: GraphNode, target: GraphNode): GraphEdge {
  return { id: 'tree/' + target.id, kind: 'hierarchy', source, target, label: target.title }
}

const hierarchy = wikiTopics.flatMap((topic, index) => {
  const parent = topicNodes[index]
  return [hierarchyEdge(home, parent), ...topic.pages.map(ref => hierarchyEdge(parent, graphNodeById.get(ref.page)!))]
})

const citations: GraphEdge[] = graphDocuments.flatMap(source =>
  (source.document?.sections ?? []).flatMap(section =>
    (section.links ?? []).flatMap((link, order) => {
      const target = graphNodeById.get(link.page)
      if (!target || source === target) return []
      if (link.section && !target.document?.sections?.some(item => item.id === link.section)) return []
      return [{
        id: [source.id, section.id, order, link.page].join('/'), kind: 'citation', source, target,
        label: link.label, sourceSection: section.id, targetSection: link.section,
      }]
    }),
  ),
)

export const graphEdges: GraphEdge[] = [...hierarchy, ...citations]

export function connections(id: string) {
  return graphEdges.filter(edge => edge.source.id === id || edge.target.id === id)
}

export function otherEnd(edge: GraphEdge, id: string) {
  return edge.source.id === id ? edge.target : edge.source
}

export interface TraceStep {
  edge: GraphEdge
  from: GraphNode
  to: GraphNode
}

export function traceCitations(start: string, target: string): TraceStep[] | undefined {
  if (start === target) return []
  const startNode = graphNodeById.get(start)
  if (!startNode) return
  const queue = [{ node: startNode, steps: [] as TraceStep[] }]
  const visited = new Set([start])
  for (const entry of queue) {
    const candidates = citations
      .filter(edge => edge.source === entry.node || edge.target === entry.node)
      .sort((left, right) => Number(right.source === entry.node) - Number(left.source === entry.node))
    for (const edge of candidates) {
      const to = otherEnd(edge, entry.node.id)
      if (visited.has(to.id)) continue
      const steps = [...entry.steps, { edge, from: entry.node, to }]
      if (to.id === target) return steps
      visited.add(to.id)
      queue.push({ node: to, steps })
    }
  }
}

const graphWidth = 1000
const rowHeight = 68
const placementHeight = 56

function placement(node: GraphNode, x: number, y: number, width: number): Placement {
  return { node, x, y, width, height: placementHeight }
}

export function overviewLayout(): Layout {
  const primary = directory.slice(1).map(id => graphNodeById.get(id)!)
  const sources = graphDocuments.filter(node => node.level === 'source')
  const height = Math.max(primary.length, sources.length) * rowHeight + 99
  const pages = primary.map((node, index) => placement(node, 415, 69 + index * rowHeight, 178))
  const topics = topicNodes.map((node, index) => {
    const topicPages = wikiTopics[index].pages
    const positions = pages.filter(page => topicPages.some(ref => ref.page === page.node.id))
    const average = positions.reduce((sum, page) => sum + page.y, 0) / positions.length
    return placement(node, 214, average, 137)
  })
  const rankSource = (node: GraphNode) => Math.min(...citations.filter(edge => edge.target === node).map(edge => {
    const index = primary.indexOf(edge.source)
    return index === -1 ? primary.length : index
  }))
  sources.sort((left, right) => rankSource(left) - rankSource(right))
  return {
    width: graphWidth, height,
    columns: [{ x: 28, label: '知识库首页' }, { x: 214, label: '主题目录' }, { x: 415, label: 'Wiki 页面' }, { x: 760, label: '关联资料' }],
    placements: [
      placement(home, 28, (height - placementHeight) / 2, 157),
      ...topics,
      ...pages,
      ...sources.map((node, index) => placement(node, 760, 69 + index * rowHeight, 204)),
    ],
  }
}

export function neighborhoodLayout(center: GraphNode): Layout {
  const related = connections(center.id)
  const incoming = new Set(related.filter(edge => edge.target === center).map(edge => edge.source))
  const outgoing = new Set(related.filter(edge => edge.source === center).map(edge => edge.target))
  for (const node of outgoing) incoming.delete(node)
  const height = Math.max(6, incoming.size, outgoing.size) * rowHeight + 89
  function stack(nodes: Set<GraphNode>, x: number) {
    const firstY = (height - nodes.size * rowHeight) / 2
    return [...nodes].map((node, index) => placement(node, x, firstY + index * rowHeight, 220))
  }
  return {
    width: graphWidth, height,
    columns: [
      { x: 46, label: '引用此页或其上级' },
      { x: 383, label: '当前中心' },
      { x: 733, label: '此页引用或其下级' },
    ],
    placements: [
      ...stack(incoming, 46),
      placement(center, 383, (height - placementHeight) / 2, 235),
      ...stack(outgoing, 733),
    ],
  }
}
