import { stripFencesAndComments } from './spec-markdown-lines.js'
import type { Scope } from './acceptance-board.js'
import { removed } from './acceptance-criteria.js'
import { AC_ID_BODY, type SpecReader } from './spec-reader.js'

// This is a reading aid. A split never changes the frozen task, evidence or permissions.
const entry = new RegExp('^- 原 (' + AC_ID_BODY + ') ([\\p{L}\\p{N} _-]{1,128})，另见 (.+)。$', 'u')
const sequence = /^(AC(?:-[A-Z][A-Z0-9]*)*-)(\d+)$/
const note = '旧版决定与实测只说明当时的范围。查阅原场景时，需一并查看保留原号的条件和从中拆出的结果。相同编号不自动沿用旧结论。'

function targets(label: string, limit: number) {
  if (!label.includes(' 至 ')) return label.split('、')
  const [a, b, ...extra] = label.split(' 至 ').map(x => sequence.exec(x))
  if (extra.length || !a || !b || a[1] !== b[1]) return []
  const count = Number(b[2]) - Number(a[2]) + 1
  if (count < 2 || count > limit || !Number.isSafeInteger(Number(b[2]))) return []
  const ids = Array.from({ length: count }, (_, i) => a[1] + String(Number(a[2]) + i).padStart(a[2].length, '0'))
  return ids.at(-1) === b[0] ? ids : []
}

// Retain example text in comparisons, without treating its headings or rows
// as a source of links. Line numbers match the original Spec reader.
export function comparisonLines(text: string) {
  const lines = text.split(/\r?\n/)
  const visible = new Set(stripFencesAndComments(text).filter(l => l.raw === lines[l.lineNumber - 1]).map(l => l.lineNumber))
  return lines.map((line, i) => visible.has(i + 1) ? line : '\0' + line)
}

// Only the bounded index of known, unique IDs is navigation metadata. An
// incomplete range, free prose or ambiguous ownership stays in the comparison.
export function clauseIndex(view: SpecReader, lines: string[]) {
  const start = lines.indexOf('### 原验收编号对照')
  if (start < 0 || lines.lastIndexOf(lines[start]) !== start || view.issues?.length ||
      lines.slice(0, start).findLast(l => /^## /.test(l)) !== '## 业务范围与约束') return
  const known = new Set(view.acs.map(c => c.id))
  const split = new Map<string, string[]>()
  const titles = new Map<string, string>()
  const used = new Set<string>()
  let end = start + 1
  for (; end < lines.length && !/^#{1,3} /.test(lines[end]); end++) {
    const line = lines[end]
    if (!line.trim() || line === note) continue
    const parsed = entry.exec(line)
    if (!parsed || !known.has(parsed[1]) || split.has(parsed[1])) return
    const ids = targets(parsed[3], known.size)
    if (!ids.length) return
    for (const id of ids) {
      if (!known.has(id) || used.has(id)) return
      used.add(id)
    }
    titles.set(parsed[1], parsed[2])
    split.set(parsed[1], ids)
  }
  if (split.size && ![...split.keys()].some(id => used.has(id))) return { start, end, split, titles }
}

export function historicalClauses(view?: SpecReader, scope?: Scope) {
  if (!scope || !view?.text || view.specId !== scope.spec || view.sourcePath !== scope.path ||
      !view.version || view.version === scope.version || view.issues?.length) return []
  const index = clauseIndex(view, comparisonLines(view.text))
  if (!index) return []
  const current = new Map(view.acs.map(row => [row.id, row]))
  return scope.clauses.flatMap(original => {
    const more = index.split.get(original)
    if (!more) return []
    const refs = scope.lines.find(row => row.id === original)?.frRefs ?? []
    return refs.flatMap(fr => {
      if (!scope.requirements.includes(fr) || !view.frs.some(row => row.id === fr)) return []
      const clauses = [original, ...more].flatMap(id => {
        const row = current.get(id)
        return row?.frRefs?.includes(fr) && !removed(row) ? [{ id, title: row.title }] : []
      })
      return clauses.length && (clauses.length > 1 || clauses[0].id !== original) ? [{ original, fr, clauses }] : []
    })
  })
}
