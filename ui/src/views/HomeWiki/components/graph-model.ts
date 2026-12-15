export type Mode = 'network' | 'local' | 'hierarchy'
export const names = {
  home: 'Wiki 首页',
  page: 'Wiki 页面',
  directory: '主题目录',
  local: '仓内资料',
  bound: '跨仓资料',
  web: '外部链接',
  binding: '工程待绑定',
}
export type Doc = { id: string; title: string; path: string; kind: keyof typeof names; anchor?: boolean }
export type Link = { id: string; a: string; b: string; tree: boolean }
export type Pair = Link & { records: Link[] }
export type Step = { id: string; from: string; to: string }
export type Model = {
  docs: Doc[]
  links: Link[]
  trace: (a: string, b: string) => Step[]
  describe: (id: string) => { chapter: string; label: string; href: string }
  open: (id: string) => void
  follow: (id: string, source: boolean) => void
}
export const page = (n: Doc) => n.kind === 'page' || n.kind === 'home'
export const material = (n: Doc) => !page(n) && n.kind !== 'directory'
export const defaults = () => ({
  size: 100,
  density: '自动',
  strength: 20,
  arrows: '聚焦时',
  spacing: '标准',
  grid: false,
  motion: true,
  width: 300,
})
export type Settings = ReturnType<typeof defaults>
export function indexGraph(m: Model) {
  const docs = new Map(m.docs.map((n) => [n.id, n]))
  const links = new Map(m.links.map((e) => [e.id, e]))
  const parents = new Map<string, string>(),
    groups = new Map<string, Pair>()
  const near = new Map(m.docs.map((n) => [n.id, [] as Pair[]]))
  for (const e of m.links) {
    if (e.tree) parents.set(e.b, e.a)
    const key = JSON.stringify([e.tree, ...[e.a, e.b].sort()])
    let group = groups.get(key)
    if (!group) {
      group = { ...e, records: [] }
      groups.set(key, group)
      near.get(e.a)?.push(group)
      near.get(e.b)?.push(group)
    }
    group.records.push(e)
  }
  const radii = new Map<string, number>(),
    isolated = new Set<string>()
  for (const [id, edges] of near) {
    const count = edges.filter((g) => !g.tree && g.records.some((e) => e.b === id)).length
    if (!edges.some((e) => !e.tree)) isolated.add(id)
    const n = docs.get(id)!
    radii.set(
      id,
      Math.max(
        n.kind === 'home' ? 9 : 5,
        Math.min(material(n) ? (n.kind === 'web' ? 7 : 8) : 16, 5 + 2.2 * Math.sqrt(count)),
      ),
    )
  }
  return { docs, links, parents, pairs: [...groups.values()], near, radii, isolated }
}
export function filters() {
  return {
    pages: true,
    types: [] as string[],
    orphans: '全部',
    overlay: false,
    neighbors: false,
    depth: 1,
    direction: '全部',
    expanded: [] as string[],
    collapsed: [] as string[],
  }
}
export function project(
  g: ReturnType<typeof indexGraph>,
  mode: Mode,
  center: string,
  f: ReturnType<typeof filters>,
  extra: string[],
  trace: Step[],
) {
  const ids = new Set<string>(),
    levels = new Map<string, number>()
  const tree = mode === 'hierarchy'
  const admit = (id: string, from: string) => {
    const n = g.docs.get(id)
    if (!n) return false
    if (material(n)) return f.types.includes(n.kind) || f.expanded.includes(from) || extra.includes(id)
    return (
      n.kind !== 'directory' && f.pages && (f.orphans === '全部' || g.isolated.has(id) === (f.orphans === '仅孤立'))
    )
  }
  if (mode === 'local' && g.docs.has(center)) {
    ids.add(center)
    levels.set(center, 0)
    for (const id of ids) {
      const d = levels.get(id)!
      if (d >= f.depth) continue
      for (const e of g.near.get(id) ?? []) {
        if (e.tree) continue
        const next = e.a === id ? e.b : e.a
        if (ids.has(next) || !admit(next, id)) continue
        if (f.direction !== '全部' && !e.records.some((l) => (f.direction === '引用' ? l.a : l.b) === id)) continue
        ids.add(next)
        levels.set(next, d + 1)
      }
    }
  } else {
    for (const n of g.docs.values()) {
      if ((tree && n.kind === 'directory') || (page(n) && admit(n.id, ''))) ids.add(n.id)
    }
    if (tree)
      for (const id of ids) {
        let p = g.parents.get(id)
        while (p) {
          if (f.collapsed.includes(p)) {
            ids.delete(id)
            break
          }
          p = g.parents.get(p)
        }
      }
    for (const e of g.pairs)
      if (
        !e.tree &&
        (ids.has(e.a) || (!f.pages && page(g.docs.get(e.a)!))) &&
        material(g.docs.get(e.b)!) &&
        admit(e.b, e.a)
      )
        ids.add(e.b)
  }
  // Expand a boundary node's own attachments without increasing the hop limit.
  for (const source of f.expanded)
    if (ids.has(source)) {
      for (const link of g.near.get(source) ?? [])
        if (!link.tree && link.a === source && material(g.docs.get(link.b)!)) {
          ids.add(link.b)
          if (mode === 'local' && !levels.has(link.b)) levels.set(link.b, (levels.get(source) ?? 0) + 1)
        }
    }
  for (const id of extra) {
    if (!g.docs.has(id)) continue
    ids.add(id)
    if (material(g.docs.get(id)!) && !(g.near.get(id) ?? []).some((e) => ids.has(e.a))) {
      const origin = g.near.get(id)?.[0]?.a
      if (origin) ids.add(origin)
    }
    if (tree) {
      let p = g.parents.get(id)
      while (p) {
        ids.add(p)
        p = g.parents.get(p)
      }
    }
  }
  const path = new Set(trace.map((s) => s.id))
  const edges = g.pairs.filter((e) => {
    if (!ids.has(e.a) || !ids.has(e.b)) return false
    if (e.tree) return tree
    if (e.records.some((r) => path.has(r.id)) || extra.includes(e.a) || extra.includes(e.b)) return true
    if (tree) return f.overlay || material(g.docs.get(e.b)!)
    if (mode !== 'local' || (f.expanded.includes(e.a) && material(g.docs.get(e.b)!))) return true
    const a = levels.get(e.a),
      b = levels.get(e.b)
    if (a === b) return f.neighbors
    return (
      f.direction === '全部' ||
      e.records.some((r) => (f.direction === '引用' ? r.a : r.b) === (Number(a) < Number(b) ? e.a : e.b))
    )
  })
  return { nodes: [...ids].map((id) => g.docs.get(id)!), edges, levels }
}
export type Scene = ReturnType<typeof project>
