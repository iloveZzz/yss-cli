import { z } from 'zod'

// Canvas reports admit only literal data and a tree of component references. Never
// pass model text, identifiers or actions directly to the OpenUI expression engine.
const text = (limit: number) => z.string().trim().min(1).max(limit).refine(s => !s.includes('\0'))
const title = text(120)
const tone = z.enum(['info', 'success', 'warning', 'danger']).optional()
const value = z.union([text(120), z.number()])
const summary = z.strictObject({ title, text: text(2000), tone })
const metric = z.strictObject({ label: title, value, detail: text(200).optional(), tone })
const card = z.strictObject({
  title, badge: text(60).optional(), tone, meta: text(240).optional(),
  progress: z.number().min(0).max(100).optional(),
  text: text(2000).optional(), items: z.array(text(600)).max(20).optional(),
})
const table = z.strictObject({
  title, columns: z.array(title).min(1).max(20),
  rows: z.array(z.array(z.union([z.string().max(2000), z.number()])).max(20)).min(1).max(500),
  filterable: z.boolean().optional(),
}).refine(t => t.rows.every(row => row.length === t.columns.length))
const chartText = (limit: number) => text(limit).refine(s => !/[\p{Cc}\u2028\u2029]/u.test(s))
const chart = z.strictObject({
  title: chartText(120), unit: chartText(20).optional(),
  data: z.array(z.strictObject({ label: chartText(48), value: z.number() })).min(1).max(60),
})
const list = z.array(summary).min(1).max(40)
export const reportBlocks = {
  Summary: summary, Callout: summary,
  MetricGrid: z.array(metric).min(1).max(32),
  Grid: z.array(card).min(1).max(48),
  DataTable: table, ComparisonTable: table,
  BarChart: chart, LineChart: chart.refine(c => c.data.length > 1),
  DonutChart: chart.refine(c => c.data.length <= 8 && c.data.every(p => p.value >= 0)
    && c.data.some(p => p.value > 0) && Number.isFinite(c.data.reduce((sum, p) => sum + p.value, 0))),
  Mermaid: text(12000),
  Steps: list, Timeline: list, Accordion: list,
  Action: z.strictObject({ label: text(80), text: text(600) }),
}
type BlockKind = keyof typeof reportBlocks
export type ReportBlock = {
  [K in BlockKind]: { kind: K; data: z.infer<typeof reportBlocks[K]> }
}[BlockKind]

// Action is a reserved language construct, never dispatch it through the SDK.
export function reportComponentName(kind: string): string {
  return kind === 'Action' ? 'DraftAction' : kind
}

export const reportContainers = ['Report', 'Section', 'Stack', 'Tabs', 'Segmented'] as const
type ContainerKind = typeof reportContainers[number]
interface Container {
  kind: ContainerKind
  labels: string[]
  children: string[]
}
type Node = ReportBlock | Container
export interface ReportPlan {
  program: string
  nodes: Node[]
}
export function isBotReport(source: string): boolean {
  // Treat a misplaced component assignment as a malformed report, even if
  // its literal strings contain markup that would pass the legacy HTML check.
  return /^\s*(?:root\s*=|[A-Za-z][A-Za-z0-9_]{0,47}\s*=\s*[A-Z][A-Za-z0-9]+\s*\()/u.test(source)
}
const identifier = /^[A-Za-z][A-Za-z0-9_]{0,47}$/u

function parseNode(name: string, args: string): Node | null {
  if (Object.hasOwn(reportBlocks, name)) {
    const kind = name as BlockKind
    const checked = reportBlocks[kind].safeParse(JSON.parse(args))
    return checked.success ? { kind, data: checked.data } as ReportBlock : null
  }
  if (!reportContainers.some(kind => kind === name) || !args.endsWith(']')) return null
  const kind = name as ContainerKind
  const start = args.lastIndexOf('[')
  if (start < 0) return null
  const children = args.slice(start + 1, -1).split(',').map(ref => ref.trim())
  if (children.length > 48 || children.some(ref => !identifier.test(ref))) return null
  const prefix = args.slice(0, start).trim()
  if (kind === 'Report' || kind === 'Stack') return prefix ? null : { kind, labels: [], children }
  if (!prefix.endsWith(',')) return null
  const data: unknown = JSON.parse(prefix.slice(0, -1))
  if (kind === 'Section') return { kind, labels: [title.parse(data)], children }
  const labels = z.array(text(60)).min(2).max(12).parse(data)
  return labels.length === children.length ? { kind, labels, children } : null
}

export function parseBotReport(source: string): { plan: ReportPlan; error: null } | { plan: null; error: string } {
  const invalid = (reason: string) => ({ plan: null, error: 'OpenUI 报告无效，' + reason })
  if (new TextEncoder().encode(source).length > 256 * 1024) return invalid('内容超过 256 KB。')
  // Permit pretty-printed JSON within a call. Literal strings cannot contain
  // unescaped newlines, so splitting at assignment boundaries stays unambiguous.
  const lines = source.trim().split(/\r?\n(?=[ \t]*[A-Za-z][A-Za-z0-9_]{0,47}[ \t]*=)/u)
  if (!/^\s*root\s*=/u.test(source) || lines.length > 120) return invalid('首行应为 root = Report([...])，最多 120 个组件。')
  const index = new Map<string, number>()
  const nodes: Node[] = []
  for (const line of lines) {
    const match = /^([A-Za-z][A-Za-z0-9_]{0,47})\s*=\s*([A-Z][A-Za-z0-9]+)\s*\((.*)\)$/su.exec(line.trim())
    if (!match) return invalid('第 ' + (nodes.length + 1) + ' 项应为独立的组件定义。')
    const [, id, name, args] = match
    if (index.has(id) || (id === 'root') !== (name === 'Report')) return invalid('请检查根组件和重复标识。')
    let node: Node | null
    try {
      node = parseNode(name, args.trim())
    } catch {
      node = null
    }
    if (!node) return invalid('请检查 ' + id + ' 的组件名、字段与参数。')
    index.set(id, nodes.length)
    nodes.push(node)
  }
  // A single parent per child bounds both render cost and the lifetime of local control state.
  const seen = new Set<number>()
  function visit(id: string, depth: number): boolean {
    const i = index.get(id)
    if (i === undefined || seen.has(i) || depth > 8) return false
    seen.add(i)
    const node = nodes[i]
    return !('children' in node) || node.children.every(child => visit(child, depth + 1))
  }
  if (!visit('root', 1) || seen.size !== nodes.length) return invalid('请检查缺失、重复或未使用的引用，最多嵌套 8 层。')
  const program = nodes.map((node, i) => {
    const refs = 'children' in node ? ', [' + node.children.map(id => 'n' + index.get(id)).join(', ') + ']' : ''
    return (i === 0 ? 'root' : 'n' + i) + ' = ' + reportComponentName(node.kind) + '(' + i + refs + ')'
  }).join('\n')
  return { plan: { program, nodes }, error: null }
}
