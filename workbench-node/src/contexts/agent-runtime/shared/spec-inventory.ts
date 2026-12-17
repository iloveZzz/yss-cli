import { repositoryApproval } from '../../spec-governance/index.js'
import { setImmediate } from 'node:timers/promises'
import { sha256 } from '../../../protocol.js'
import { workspaceSampler, type listAllowedFiles } from './workspace-files.js'

export type InventoryRow = {
  path: string
  digest?: string
  supplement?: boolean
  status: 'done' | 'todo' | 'gap' | 'waiting'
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
    else rows.push({ path, status: 'waiting', reason: result === null ? '无法读取同版原件' : '需缩小目录补查' })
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
  const lines = rows.map(r => JSON.stringify([r.path, r.digest, r.line, r.status, r.supplement ? '补查 · ' + r.reason : r.reason]))
  const header = '按可读的主规格、材料及仓库账本核对内容确认。执行进度和团队受理另查。路径、版本、行、状态、依据如下。'
  const limit = allocate(lines.reduce((n, line) => n + line.length + 1, header.length + 120))
  let text = header
  let shown = 0
  for (const line of lines) {
    if (text.length + line.length + 120 > limit) break
    text += '\n' + line
    shown++
  }
  text += '\n已列 ' + shown + '/' + rows.length + ' 份可见材料。'
  if (truncated || shown < rows.length) text += '清单未完整返回，仅报告可见范围。请缩小目录继续核对。'
  return { text, shown }
}
