import type { ReaderClause } from './spec-reader.js'

export type AcceptanceMethod =
  | { kind: 'measured' | 'unresolved' }
  | { kind: 'both' | 'human'; role: string }

const column = (value: string) => value.replace(/[\s*`_]/g, '')

/** Only explicit scope markers exclude an AC. Narrative text can describe a postponed action. */
export function removed(c: ReaderClause) {
  const title = c.title.trim()
  return /^(?:本期)?(?:已?(?:移出|裁剪|延后|延期)|不纳入本期)(?:[\s·：:，、（]|$)/.test(title) ||
    /^【(?:已?(?:移出|裁剪|延期|延后|裁剪[/／]延后)|不纳入本期)】/.test(title) ||
    c.cells?.some((value, i) => /^(本期范围|状态|适用性)$/.test(column(c.headers?.[i] ?? '')) &&
      /^(?:已?(?:移出|裁剪|延后|延期)|不适用|不纳入本期)$/.test(column(value))) === true
}

export const isMethodColumn = (value: string) =>
  /^(?:证明方式|验证方式|核对方式|验收方式|方式)$/.test(column(value))

/** Only the declared method can request a person's judgement. Never infer a role from the task owner. */
export function acceptanceMethod(ac: ReaderClause): AcceptanceMethod {
  const methods = ac.headers?.flatMap((name, index) =>
    isMethodColumn(name)
      ? [ac.cells?.[index]?.replace(/[*`]/g, '').trim() ?? ''] : []) ?? []
  // Existing specifications without a method column keep their original verification path.
  if (!methods.length) return { kind: 'measured' }
  if (methods.length !== 1) return { kind: 'unresolved' }
  const value = methods[0]
  if (value === '实测') return { kind: 'measured' }
  const match = /^(实测\s*[+＋]\s*体验|双验|体验)(?:\s*[·•]\s*([^·•\n]{1,40}))?$/.exec(value)
  if (!match || value.includes('待核对') || value.includes('待确认')) return { kind: 'unresolved' }
  return { kind: match[1] === '体验' ? 'human' : 'both', role: match[2]?.trim() || '体验人' }
}

export function experienceInstruction(role: string) {
  return role === '体验人' ? '请先核对体验人，再由本人按预期体验并记录结果。' : '请由' + role + '按本条预期体验并记录实际结果。'
}

export function expectedResult(ac: ReaderClause): string | undefined {
  const index = ac.headers?.findIndex(h => /可观察|预期|期望|应有结果|expected/i.test(h)) ?? -1
  return index < 0 ? undefined : ac.cells?.[index]?.trim() ?? ''
}

/** Hide the next table's scaffolding only in the display. The original fragment and its digest stay intact. */
export function requirementBody(fr: Pick<ReaderClause, 'summary'>) {
  const lines = fr.summary.split(/\r?\n/)
  if (/^#{1,6}\s+/.test(lines[0])) lines.shift()
  const end = lines.length - 1
  if (end >= 1 && /^\s*\|?\s*验收编号[^|]*\|\s*对应需求\s*\|/.test(lines[end - 1]) &&
      /^[\s|:-]+$/.test(lines[end]) && lines[end].includes('--')) {
    lines.length -= 2
    while (lines.length && !lines.at(-1)?.trim()) lines.pop()
    if (/^#{2,6}\s+验收条件\s*$/.test(lines.at(-1) ?? '')) lines.pop()
  }
  return lines.join('\n').trim()
}
