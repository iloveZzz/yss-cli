import type { WikiCatalog, WikiLink, WikiPage } from '@/services/workbench-wiki'
import { documentHeadings, isWebLink } from '@/views/SpecDetail/schemas/markdown'
import { addressKey, type WikiBranch, type WikiTreeNode } from './tree'

type PageNode = { id: string; title: string; kind: 'home' | 'page'; page: WikiPage }
type DirectoryNode = { id: string; title: string; kind: 'directory'; branch: WikiBranch }
type MaterialNode = { id: string; title: string; kind: 'material'; location: string; material: 'local' | 'bound' | 'web' | 'binding' }
export type GraphNode = PageNode | DirectoryNode | MaterialNode
export type GraphEdge =
  | { id: string; kind: 'hierarchy'; source: GraphNode; target: GraphNode }
  | { id: string; kind: 'citation'; source: PageNode; target: GraphNode; link: WikiLink }
export type Citation = Extract<GraphEdge, { kind: 'citation' }>

export function makeWikiGraph(catalog: WikiCatalog, tree: WikiTreeNode[]) {
  const nodes = new Map<string, GraphNode>()
  const connections = new Map<string, GraphEdge[]>()
  const edges = new Map<string, GraphEdge>()
  const indexId = catalog.index && addressKey(catalog.index)
  const pages = catalog.pages.map((page): PageNode => {
    const id = addressKey(page.address)
    const node: PageNode = { id, title: page.title, kind: id === indexId ? 'home' : 'page', page }
    nodes.set(id, node)
    return node
  })
  const home = pages.find(node => node.kind === 'home')
  const orderedPages = home ? [home] : []
  const parents = new Map<string, GraphNode>()
  const outlines = new Map<string, ReturnType<typeof documentHeadings>>()

  function add(edge: GraphEdge) {
    edges.set(edge.id, edge)
    for (const node of [edge.source, edge.target]) {
      const list = connections.get(node.id)
      if (list) list.push(edge)
      else connections.set(node.id, [edge])
    }
  }

  function walk(items: WikiTreeNode[], parent?: GraphNode) {
    for (const item of items) {
      let node: GraphNode
      if (item.kind === 'page') {
        const page = nodes.get(addressKey(item.page.address))
        if (!page || (page.kind !== 'page' && page.kind !== 'home')) continue
        node = page
        orderedPages.push(page)
      } else {
        node = { id: 'directory:' + item.path, title: item.name, kind: 'directory', branch: item }
        nodes.set(node.id, node)
        walk(item.children, node)
      }
      if (parent) {
        parents.set(node.id, parent)
        add({ id: 'hierarchy:' + node.id, kind: 'hierarchy', source: parent, target: node })
      }
    }
  }
  walk(tree, home)

  for (const source of pages) {
    source.page.links.forEach((link, index) => {
      const target = resolveNode(source, link)
      if (!target || target.id === source.id) return
      add({ id: JSON.stringify([source.id, index, link.href]), kind: 'citation', source, target, link })
    })
  }

  function resolveNode(source: PageNode, link: WikiLink): GraphNode | undefined {
    const title = link.label || link.href
    let node: MaterialNode
    if (link.target) {
      const id = addressKey(link.target)
      const known = nodes.get(id)
      if (known) return known
      node = { id, title, kind: 'material', location: [link.target.repo, link.target.path].filter(Boolean).join(' / '),
        material: link.target.repo === source.page.address.repo ? 'local' : 'bound' }
    } else if (isWebLink(link.href)) {
      const url = new URL(link.href)
      url.hash = ''
      node = { id: 'web:' + url.href, title, kind: 'material', location: url.href, material: 'web' }
    } else if (link.bindingNeeded) {
      node = { id: JSON.stringify(['binding', source.id, link.href]), title, kind: 'material',
        location: link.href, material: 'binding' }
    } else return
    const known = nodes.get(node.id)
    if (known) return known
    nodes.set(node.id, node)
    return node
  }

  function sourceChapter(edge: Citation) {
    if (edge.link.chapter === null) return undefined
    if (!outlines.has(edge.source.id)) outlines.set(edge.source.id, documentHeadings(edge.source.page.text))
    return outlines.get(edge.source.id)?.[edge.link.chapter]
  }

  return { nodes, edges, connections, pages: orderedPages, home, parents, sourceChapter }
}

export type WikiGraph = ReturnType<typeof makeWikiGraph>

export function otherNode(edge: GraphEdge, id: string) {
  return edge.source.id === id ? edge.target : edge.source
}

export function traceCitations(graph: WikiGraph, from: string, to: string) {
  const previous = new Map<string, { from: string; edge: Citation }>()
  const visited = new Set([from])
  const queue = [from]
  for (let i = 0; i < queue.length && !visited.has(to); i++) {
    const id = queue[i]
    for (const edge of graph.connections.get(id) ?? []) {
      if (edge.kind !== 'citation') continue
      const next = otherNode(edge, id)
      if (visited.has(next.id) || (next.kind === 'material' && next.material === 'binding')) continue
      visited.add(next.id)
      previous.set(next.id, { from: id, edge })
      queue.push(next.id)
    }
  }
  const path: { from: string; to: string; edge: Citation }[] = []
  for (let id = to; previous.has(id);) {
    const step = previous.get(id)!
    path.push({ ...step, to: id })
    id = step.from
  }
  return path.reverse()
}

export const nodeKindLabel: Record<GraphNode['kind'], string> = {
  home: 'Wiki 首页', directory: '主题目录', page: 'Wiki 页面', material: '关联资料'
}
export const materialLabel: Record<MaterialNode['material'], string> = {
  local: '仓内资料', bound: '跨仓资料', web: '外部链接', binding: '工程待绑定'
}

export type Placement = { node: GraphNode; x: number; y: number; width: number; height: number }
export function layoutGraph(nodes: GraphNode[]) {
  const groups = (['home', 'directory', 'page', 'material'] as const)
    .map(kind => ({ label: nodeKindLabel[kind], nodes: nodes.filter(node => node.kind === kind) }))
    .filter(group => group.nodes.length)
  const row = 67
  const width = 164
  const height = 49
  const rows = Math.max(1, ...groups.map(group => group.nodes.length))
  const columns = groups.map((group, index) => ({
    ...group, x: 24 + index * (width + 56)
  }))
  const placements = columns.flatMap(column => column.nodes.map((node, index): Placement => ({
    node, x: column.x, y: 45 + (index + Math.min(2, (rows - column.nodes.length) / 2)) * row, width, height
  })))
  return { columns, placements, width: Math.max(220, columns.length * (width + 56) + 18), height: 57 + rows * row }
}

export type GraphLayout = ReturnType<typeof layoutGraph>
