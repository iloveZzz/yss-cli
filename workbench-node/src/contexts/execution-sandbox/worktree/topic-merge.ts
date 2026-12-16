import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sha256, WorkbenchError } from '../../../protocol.js'

export type Bytes = Buffer | null
export type TopicWrite = {
  path: string
  edits: { id: string; before: string | null; after: string | null }[]
  resolve: (digest: string, known: Map<string, Buffer>) => Buffer | undefined
  pair?: string
}
export type GitRun = (args: string[], index?: string, input?: Buffer | string) => Buffer
export const hash = (data: Bytes) => (data === null ? null : sha256(data))
export function conflict(message: string): never {
  throw new WorkbenchError('CONFLICT', message, 409)
}

// Apply only base -> after. Never fall back to copying a mixed working file.
export function merge(run: GitRun, dir: string, into: Bytes, base: Bytes, after: Bytes): Bytes {
  if (hash(base) === hash(after) || hash(into) === hash(after)) return into
  if (hash(into) === hash(base)) return after
  if (!into || !base || !after || [into, base, after].some((b) => b.includes(0)))
    return conflict('新增、删除或二进制内容与其他来源重叠。')
  const files = [into, base, after].map((bytes, i) => {
    const file = join(dir, 'merge-' + i)
    writeFileSync(file, bytes, { mode: 0o600 })
    return file
  })
  try {
    run(['merge-file', '--quiet', ...files])
    return readFileSync(files[0]!)
  } catch {
    return conflict('同一位置存在其他修改，无法独立提取。')
  }
}

export function isolate(run: GitRun, dir: string, write: TopicWrite, head: Bytes, staged: Bytes, disk: Bytes) {
  const known = new Map<string, Buffer>()
  for (const b of [head, staged, disk]) if (b) known.set(sha256(b), b)
  const get = (key: string | null) => {
    if (key === null) return null
    const data = known.get(key) ?? write.resolve(key, known)
    if (!data || sha256(data) !== key) return conflict('缺少可还原的写入证据，已保留原文件。')
    known.set(key, data)
    return data
  }
  // Collapse only consecutive writes. A gap may contain a human edit.
  const spans: { before: string | null; after: string | null; ids: string[] }[] = []
  for (const edit of write.edits) {
    const last = spans.at(-1)
    if (last && last.after === edit.before) {
      last.after = edit.after
      last.ids.push(edit.id)
    } else spans.push({ ...edit, ids: [edit.id] })
  }
  // A later edit based exactly on HEAD is independent of missing pre-HEAD history.
  // Keep earlier unprovable spans pending instead of silently claiming their contents.
  const restart = spans.findLastIndex((span) => span.before === hash(head))
  const active = restart > 0 ? spans.slice(restart) : spans
  let candidate = head,
    index = staged
  for (const span of active) {
    const after = get(span.after)
    if (hash(candidate) === span.after) continue
    const before = get(span.before)
    const result = merge(run, dir, candidate, before, after)
    if (hash(result) !== hash(candidate)) index = merge(run, dir, index, before, after)
    candidate = result
  }
  // Replaying the net change onto disk must be a no-op (no resurrection of undone edits).
  if (hash(merge(run, dir, disk, head, candidate)) !== hash(disk)) conflict('工作区已撤销或覆盖本话题修改。')
  return { candidate, index, consumed: active.flatMap((s) => s.ids), unresolved: restart > 0 }
}

export function blob(run: GitRun, rev: string | null, path: string) {
  const entry = run(rev ? ['ls-tree', '-z', rev, '--', path] : ['ls-files', '--stage', '-z', '--', path]).toString()
  if (!entry) return { mode: '100644', data: null }
  const [meta, name] = entry.split('\t')
  if (
    !/^100(644|755) (?:blob [a-f0-9]+|[a-f0-9]+ 0)$/.test(meta!) ||
    name !== path + '\0' ||
    entry.split('\0').length !== 2
  )
    conflict('目标不是普通工程文件，或索引有冲突。')
  const parts = meta!.split(' ')
  return { mode: parts[0]!, data: run(['cat-file', 'blob', parts[rev ? 2 : 1]!]) }
}
export function indexEntry(run: GitRun, path: string, mode: string, data: Bytes, oidLength: number) {
  if (data === null) return '0 ' + '0'.repeat(oidLength) + '\t' + path + '\0'
  const oid = run(['hash-object', '-w', '--stdin'], undefined, data).toString().trim()
  return mode + ' ' + oid + '\t' + path + '\0'
}
