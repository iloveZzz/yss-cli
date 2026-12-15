import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationNodeDatum,
} from 'd3-force'
import type { Mode } from './graph-model'
export type Point = { x: number; y: number }
export type Vertex = Point & SimulationNodeDatum & { id: string; r: number; layer: number; file: boolean }
export type Layout = {
  mode: Mode
  nodes: Vertex[]
  edges: { source: string; target: string; tree: boolean }[]
  aspect: number
  gap: number
}
export function fallback({ nodes, aspect }: Layout) {
  const cols = Math.ceil(Math.sqrt(nodes.length * aspect))
  return nodes.map((n, i) => ({ ...n, x: n.fx ?? (i % cols) * 200, y: n.fy ?? Math.floor(i / cols) * 110 }))
}
export function arrange(input: Layout) {
  const { nodes, edges, mode, aspect, gap } = input
  if (mode === 'hierarchy') {
    const children = new Map(nodes.map((n) => [n.id, [] as Vertex[]]))
    const placed = new Set<string>(),
      byId = new Map(nodes.map((n) => [n.id, n]))
    for (const e of edges)
      if ((e.tree || byId.get(e.target)?.file) && !placed.has(e.target)) {
        children.get(e.source)!.push(byId.get(e.target)!)
        placed.add(e.target)
      }
    let row = 0
    function visit(n: Vertex, depth: number) {
      const list = children.get(n.id)!
      for (const child of list) visit(child, depth + 1)
      n.x = depth * 244
      n.y = list.length ? (list[0].y + list[list.length - 1].y) / 2 : row++ * 48
    }
    nodes.filter((n) => !placed.has(n.id)).forEach((n) => visit(n, 0))
    return nodes
  }
  if (mode === 'local') {
    let radius = 0
    for (const level of [...new Set(nodes.map((n) => n.layer))].sort((a, b) => a - b)) {
      const ring = nodes.filter((n) => n.layer === level)
      if (level) radius = Math.max(radius + 160 * gap, (ring.length * 94) / 6.28)
      ring.forEach((n, i) => {
        const angle = (i * 2 * Math.PI) / ring.length - Math.PI / 2 + level * 0.32
        n.x = n.fx ?? radius * Math.cos(angle) * aspect
        n.y = n.fy ?? radius * Math.sin(angle)
      })
    }
    return nodes
  }
  const degree = new Map<string, number>()
  for (const e of edges) for (const id of [e.source, e.target]) degree.set(id, (degree.get(id) ?? 0) + 1)
  const main = nodes.filter((n) => degree.has(n.id)),
    outer = nodes.filter((n) => !degree.has(n.id))
  if (!main.length) return fallback(input)
  main.sort((a, b) => a.id.localeCompare(b.id))
  const files = new Set(main.filter((n) => n.file).map((n) => n.id))
  const springs = edges.map((e) => ({ ...e, length: (files.has(e.target) ? 90 : 115) * gap }))
  const sim = forceSimulation(main)
    .stop()
    .velocityDecay(0.4)
    .force('charge', forceManyBody().strength(-220 * gap))
    .force(
      'links',
      forceLink<Vertex, (typeof springs)[number]>(springs)
        .id((n) => n.id)
        .distance((e) => e.length)
        .strength(Math.min(0.18, (0.45 * main.length) / edges.length)),
    )
    .force('avoid', forceCollide<Vertex>((n) => n.r + 14).iterations(2))
    .force('x', forceX().strength(0.024 / aspect ** 2))
    .force('y', forceY().strength(0.03 * aspect ** 2))
  sim.tick(nodes.length > 200 ? 130 : 240)
  // Adapt the stable simulation to the viewport without moving fixed landmarks.
  if (!nodes.some((n) => n.fx != null)) {
    const width = Math.max(...main.map((n) => n.x)) - Math.min(...main.map((n) => n.x))
    const height = Math.max(...main.map((n) => n.y)) - Math.min(...main.map((n) => n.y))
    const scale = Math.max(0.65, Math.min(3, (aspect * height) / (width || 1)))
    for (const n of main) {
      n.x *= Math.max(1, scale)
      n.y /= Math.min(1, scale)
    }
  }
  const radius = Math.max(...main.map((n) => Math.hypot(n.x / aspect, n.y)), 60) + 35
  outer.forEach((n, i) => {
    const angle = (i * 2 * Math.PI) / outer.length + 0.75
    n.x = n.fx ?? Math.cos(angle) * radius * aspect
    n.y = n.fy ?? Math.sin(angle) * radius
  })
  return nodes
}
