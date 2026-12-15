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
