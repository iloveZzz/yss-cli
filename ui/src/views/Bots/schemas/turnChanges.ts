import { diffArrays, diffWordsWithSpace } from 'diff'
import type { BotEvidence } from '@/services/workbench-bots'

type Kind = '修改' | '新增' | '删除' | '改名'
export type Source = {
  receipt: string
  repo: string
  path: string
  before: string | null
  after: string | null
  from?: string
  unavailable?: string
  later?: boolean
  candidate?: string
}
export type Line = { n: number; value: string; ending?: string; parts?: { value: string; changed: boolean }[] }
export type Row = { left?: Line; right?: Line; same?: boolean; gap?: Row[] }
function lines(text: string | null) {
  if (!text) return []
  // Preserve line terminators for comparison, including a missing final newline.
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}
function line(n: number, raw: string, other?: string): Line {
  const value = raw.replace(/\r?\n$/, '')
  if (!raw.endsWith('\n')) return { n, value, ending: '无末尾换行' }
  const crlf = raw.endsWith('\r\n')
  return other !== undefined && (crlf !== other.endsWith('\r\n') || !other.endsWith('\n'))
    ? { n, value, ending: crlf ? 'CRLF' : 'LF' } : { n, value }
}
function compare(file: Source, kind: Kind) {
  const leftLines = lines(file.before)
  const rightLines = lines(file.after)
  const parts = file.unavailable ? [] : leftLines.length + rightLines.length > 50000 ? undefined
    : diffArrays(leftLines, rightLines, { maxEditLength: leftLines.length && rightLines.length ? 4096 : 50000 })
  if (!parts) return describe({ ...file, unavailable: '差异过大，无法完整展示' }, kind, [], 0, 0)
  const rows: Row[] = []
  let a = 1,
    b = 1,
    add = 0,
    del = 0
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (!part.removed && !part.added) {
      const same = part.value.map((value) => ({ left: line(a++, value), right: line(b++, value), same: true }))
      const front = i === 0 ? 0 : 3,
        end = i === parts.length - 1 ? 0 : 3
      if (same.length > front + end + 1)
        rows.push(
          ...same.slice(0, front),
          { gap: same.slice(front, same.length - end) },
          ...same.slice(same.length - end),
        )
      else rows.push(...same)
      continue
    }
    const old = part.removed ? part.value : []
    const next = part.added ? part.value : parts[i + 1]?.added ? parts[++i].value : []
    add += next.length
    del += old.length
    for (let j = 0; j < Math.max(old.length, next.length); j++) {
      const left = j < old.length ? line(a++, old[j], next[j]) : undefined
      const right = j < next.length ? line(b++, next[j], old[j]) : undefined
      if (left && right && left.value.length + right.value.length < 2000) {
        const tokens = diffWordsWithSpace(left.value, right.value, { maxEditLength: 256 }) ?? []
        if (tokens.length) left.parts = tokens.filter((t) => !t.added).map((t) => ({ value: t.value, changed: !!t.removed }))
        if (tokens.length) right.parts = tokens.filter((t) => !t.removed).map((t) => ({ value: t.value, changed: !!t.added }))
      }
      rows.push({ left, right })
    }
  }
  return describe(file, kind, rows, add, del)
}
function describe(file: Source, kind: Kind, rows: Row[], add: number, del: number) {
  const name = file.path.split('/').at(-1)!
  const group = file.repo + (file.candidate ? ' · ' + file.candidate : '')
  return {
    ...file,
    kind,
    rows,
    add,
    del,
    name,
    group,
    id: group + '/' + file.path,
    dir: file.path.slice(0, -name.length).replace(/\/$/, ''),
  }
}
export type Change = ReturnType<typeof compare>
export function totals(files: Change[]) {
  const available = files.filter((f) => !f.unavailable)
  return {
    count: available.length,
    add: available.reduce((n, f) => n + f.add, 0),
    del: available.reduce((n, f) => n + f.del, 0),
  }
}

export function changesFor(report?: BotEvidence, candidate?: string): Change[] {
  if (!report) return []
  const unresolved = new Set(report.uncertainPaths)
  const files = report.files.filter(f => f.confirmed && !f.mixed && !unresolved.has(f.path) &&
    (f.changeKind === 'deleted' ? !!f.beforeDigest : !!f.afterDigest &&
      (f.beforeDigest !== f.afterDigest || (f.changeKind === 'renamed' && f.from))))
  const areas = new Map<string, Set<string>>()
  for (const file of files) {
    const repo = file.repo || '本轮工程'
    if (!areas.has(repo)) areas.set(repo, new Set())
    areas.get(repo)!.add(file.area || '')
  }
  return files.map(f => {
    const repo = f.repo || '本轮工程'
    const checkouts = areas.get(repo)!
    let suffix = ''
    if (checkouts.size > 1) {
      const short = (area: string) => area.split('@').at(-1)?.slice(0, 8) || '原工程'
      const area = f.area || ''
      const duplicate = [...checkouts].some(other => other !== area && short(other) === short(area))
      suffix = ' · ' + (duplicate ? area : short(area))
    }
    const kind = f.changeKind === 'renamed' && f.from ? '改名' : f.changeKind === 'deleted' ? '删除'
      : f.changeKind === 'added' ? '新增' : '修改'
    const missing = f.truncated || (f.beforeDigest && f.before === null) || (f.afterDigest && f.after === null)
    return compare({ receipt: f.path, repo: repo + suffix, path: f.relative || f.path, before: f.before, after: f.after,
      candidate, later: f.later, from: f.from,
      unavailable: f.unavailable || (missing ? '原轮未保留完整文本' : undefined) }, kind)
  })
}
