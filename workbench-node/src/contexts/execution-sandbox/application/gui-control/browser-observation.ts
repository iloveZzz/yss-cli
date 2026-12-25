import { createHash } from 'node:crypto'
import { relative, dirname, sep } from 'node:path'
import type { GuiRoundContext } from './gui-types.js'
import { formatCompactBrowserState } from './browser-state-format.js'

type Data = Record<string, unknown>
const key = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(value, (k, v) => (k === 'ref' ? undefined : v)))
    .digest('hex')
    .slice(0, 16)
export const observationVersion = (page: Data) =>
  key([page.url, page.refs, page.content_refs, page.dialog, page.busy, page.truncated])
export type Snapshot = { scope: string; revision: string; nodes: string[]; meta: string }
export interface PreviewReview {
  file: string
  files: Map<string, string>
  scenarios: Map<string, { covers: string[]; pending: boolean }>
}
export function recheckPlan(ctx: GuiRoundContext, file: string, files: Map<string, string>, changedInstance: boolean) {
  const prev = ctx.review
  if (!prev || prev.file !== file) {
    ctx.review = { file, files, scenarios: new Map() }
    return
  }
  const changed = new Set(
    [...files.keys(), ...prev.files.keys()]
      .filter((f) => prev.files.get(f) !== files.get(f))
      .map((f) => relative(dirname(file), f).split(sep).join('/')),
  )
  const scenarios = [...prev.scenarios.values()]
  const all =
    changedInstance ||
    scenarios.some((s) => !s.covers.length) ||
    [...changed].some((f) => !scenarios.some((s) => s.covers.includes(f)))
  prev.files = files
  for (const s of scenarios) {
    if (changedInstance || (changed.size && (all || s.covers.some((f) => changed.has(f))))) s.pending = true
  }
  const pending = [...prev.scenarios].filter(([, s]) => s.pending).map(([title]) => title)
  if (pending.length || changed.size)
    return {
      changedFiles: changed.size,
      scope: all ? 'all' : 'affected',
      pending,
      notice: '仅列待复验项，先核对初始条件，不自动重放。',
    }
}

// Compare only like-for-like reads. Never keep old refs or a second copy of the page text.
export function compactObservation(ctx: GuiRoundContext, page: Data, args: Data, tabId: string) {
  const revision = observationVersion(page)
  const scope = key([
    ctx.activeBrowserPartitionKey,
    tabId,
    page.url,
    args.query,
    args.scope_ref,
    args.continuation,
    ctx.handoffEpoch,
  ])
  const meta = key([page.dialog, page.title, page.busy, page.truncated, page.degraded])
  const prev: Snapshot | undefined = ctx.snapshot
  const refs = Array.isArray(page.refs) ? page.refs : []
  const contents = Array.isArray(page.content_refs) ? page.content_refs : []
  const nodes = [...refs, ...contents].map(key)
  const header = 'revision=' + revision + (page.truncated ? ' · 内容截断' : '') + (page.busy ? ' · 加载中' : '')
  ctx.snapshot =
    page.degraded || page.truncated || page.error || !nodes.length ? undefined : { scope, revision, nodes, meta }
  if (args.include_raw_json === true) return JSON.stringify({ ...page, revision }, null, 2)
  if (ctx.snapshot && prev && args.since_revision === prev.revision && scope === prev.scope && meta === prev.meta) {
    if (prev.revision === revision) return header + ' · 语义未变化，旧 ref 已失效。操作前请按目标查询。'
    const different = (i: number) => prev.nodes[i] !== nodes[i]
    const delta = nodes.filter((_, i) => different(i)).length
    if (delta <= 24 && prev.nodes.length === nodes.length && delta > 0)
      return (
        header +
        ' · ' +
        delta +
        ' 个位置变化，旧 ref 已失效\n' +
        formatCompactBrowserState({
          ...page,
          refs: refs.filter((_, i) => different(i)),
          content_refs: contents.filter((_, i) => different(refs.length + i)),
        })
      )
  }
  return header + (args.since_revision ? ' · 已重新读取当前范围' : '') + '\n' + formatCompactBrowserState(page)
}
