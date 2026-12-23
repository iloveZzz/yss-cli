import { textCost } from './context-page.js'
import { repositoryApproval } from '../../spec-governance/index.js'
import { setImmediate } from 'node:timers/promises'
import { sha256 } from '../../../protocol.js'
import { workspaceSampler, type listAllowedFiles } from './workspace-files.js'

export type InventoryRow = {
  path: string
  digest?: string
  supplement?: boolean
  reason: string
  line?: number
}

export async function specInventory(root: string, listing: ReturnType<typeof listAllowedFiles>,
  allowRead: (path: string) => boolean, signal?: AbortSignal, previous?: ReadonlyMap<string, string>) {
  const sample = workspaceSampler(root, allowRead)
  const rows: InventoryRow[] = []
  const paths = listing.files.filter(path => /(?:^|\/)(?:[^/]*-spec|spec|scope)\.md$/i.test(path))
  const evidence = repositoryApproval(root,new Set(paths),allowRead)
  for (const [index, path] of paths.entries()) {
    if (index % 8 === 0) await setImmediate()
    signal?.throwIfAborted()
    const result = sample(path)
    if (result) rows.push({ path, digest: sha256(result.bytes), ...evidence(path,result.text,result.bytes) })
    else rows.push({ path, reason: result === null ? '无法读取同版原件' : '需缩小目录补查' })
  }
  if (previous && paths.some(path => previous.has(path))) {
    for (const row of rows) {
      if (row.digest && previous.get(row.path) !== row.digest) row.supplement = true
    }
  }
  return { rows, truncated: listing.truncated || listing.skipped > 0 }
}

// Bound by complete records. Never silently omit a path or slice JSON in the middle.
export function inventoryOutput(data: Awaited<ReturnType<typeof specInventory>>, allocate: (requested: number) => number) {
  const { rows, truncated } = data
  const lines = rows.map(r => JSON.stringify([r.path, r.digest, r.line, r.supplement ? '补查 · ' + r.reason : r.reason]))
  const header = '清单列出可读路径、正文版本、行和原决定依据。仅适用于记录中的范围，不推断进度或签收。'
  const limit = allocate(lines.reduce((n, line) => n + textCost(line) + 2, textCost(header) + 120))
  let text = header
  let shown = 0
  for (const line of lines) {
    if (textCost(text) + textCost(line) + 120 > limit) break
    text += '\n' + line
    shown++
  }
  text += '\n已列 ' + shown + '/' + rows.length + ' 份可见材料。'
  if (truncated || shown < rows.length) text += '清单未完整返回，仅报告可见范围。请缩小目录继续核对。'
  return { text, shown }
}
