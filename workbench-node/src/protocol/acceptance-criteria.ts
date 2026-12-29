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

/** Split an actual sequence, not sentence punctuation, decimals, versions or a lone number. */
function listedResults(value: string) {
  const markers = [...value.matchAll(/(?:^|(?<=[；;。！!：:\s]))(?:([①-⑳])|[（(](\d{1,2})[)）]|(\d{1,2})(?:[)）、]|[.](?=\s)))/gu)]
  if (markers.length < 2 || markers[0].index !== 0) return [value]
  const ordinal = (m: RegExpMatchArray) => m[1] ? m[1].charCodeAt(0) - 0x245f : Number(m[2] ?? m[3])
  if (markers.some((m, i) => ordinal(m) !== i + 1)) return [value]
  const items = markers.map((m, i) => value.slice(m.index, markers[i + 1]?.index).trim())
  return items.every((item, i) => item.length > markers[i][0].length) ? items : [value]
}

export function resultChecks(ac: ReaderClause) {
  const text = expectedResult(ac) ?? ac.summary
  return [...new Set(text.split(/<br\s*\/?>|\n/i).map(s => s.trim()).filter(Boolean).flatMap(listedResults))]
}

export const checkLabel = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ')

export function declaredChecks(ac: ReaderClause) {
  const required = new Set<string>()
  for (const [index, label] of (ac.headers ?? []).entries()) {
    const header = column(label)
    if (!/^(?:(?:必验|必测|必要|必需)(?:场景|检查项|项)|(?:验收)?(?:场景|检查项)清单|场景编号|required(?:checks|scenarios))$/i.test(header)) continue
    const cell = ac.cells?.[index]?.trim()
    if (!cell || /^(?:(?:AC|FR)-|AV-AC\d)/i.test(cell) && header === '场景编号') continue
    for (const value of cell.split(/<br\s*\/?>|[、;；,，\n]/i)) {
      const name = checkLabel(value.replace(/[\x60*]/g, '').replace(/^\s*(?:[-+]|\d+[.)])\s+/, ''))
      if (name && name !== '-' && name !== '—') required.add(name)
    }
  }
  return [...required]
}

export function acceptanceChecks(ac: ReaderClause) {
  const names = declaredChecks(ac)
  const points = resultChecks(ac)
  // Legacy checklists can be the only structured result. In a paired row,
  // a single label must not swallow several explicitly listed observations.
  if (names.length && !expectedResult(ac)) return names
  return names.length >= points.length ? names : points
}

export const verificationScopes = ['本地交互', '真实服务', '跨端联调'] as const
export type VerificationScope = typeof verificationScopes[number]

// Old prose remains usable. Ignore narrow, explicit exclusions, never a separate
// affirmative requirement in the same row ("无需跨端，但需真实服务").
const boundaryTerm = /(?:进行|接入|使用|依赖)?(?:真实服务|真实联调|跨端联调|跨端|端到端|前后端联调|跨仓|数据库|服务端|实库|服务验证|联调|并发|持久化|回调)(?:验证|实测|联调)?/.source
const exclusions = new RegExp(
  '(?:不涉及|不要求|不需要|无需|不依赖|不使用|不含|无须|不做)\\s*' + boundaryTerm +
  '(?:\\s*(?:或|和|及|与|、)\\s*' + boundaryTerm + ')*', 'g',
)
const positive = (text: string) => text.replace(exclusions, '')
  .replace(/(?:本地|浏览器|本机)(?:缓存|存储)?(?:的)?持久化|(?:模拟|仿真)(?:服务端|数据库|回调)/g, '')

export function verificationNeeds(ac: ReaderClause) {
  const values = (name: string) => (ac.headers ?? []).flatMap((h, i) =>
    column(h) === name ? [ac.cells?.[i]?.trim().replace(/^[—-]$/, '') ?? ''] : [])
  const levels = values('验证范围')
  const environments = values('环境要求')
  const declared = verificationScopes.find(s => s === levels[0])
  const environment = environments[0] || undefined
  // A named test environment can itself contain words like “跨端”.
  // It identifies the target, not the kind of test to run.
  const cells = ac.cells?.filter((_, i) => column(ac.headers?.[i] ?? '') !== '环境要求')
  const summary = cells?.length && /^\s*\|/.test(ac.summary) ? ac.summary.split('\n').slice(1).join(' ') : ac.summary
  const prose = positive([ac.title, ...(cells ?? []), summary].join(' '))
  const browser = /跨端|端到端|跨仓|前后端联调/.test(prose)
  const boundary = ac.headers?.some((h, i) => /覆盖边界|验证边界|验证范围|验证方式|实测要求/.test(h) &&
    /实库|服务验证|真实[^。；\n]*(?:验证|联调|写入|接入|投递|实测)/.test(positive(ac.cells?.[i] ?? '')))
  const service = browser || !!boundary || /真实服务|真实联调|需联调|持久化|数据库|服务端|回调|撤权|越权|并发/.test(prose)
  const conflicts = (declared === '本地交互' && service) ||
    (declared === '真实服务' && browser)
  const invalid = !!conflicts || levels.length > 1 || environments.length > 1 ||
    (!!levels[0] && !declared && (ac.headers?.[0] === '验收编号' || /待核对|待确认/.test(levels[0]))) ||
    (!!environment && (environment.length > 160 || /待核对|待确认/.test(environment)))
  return {
    declared, environment, invalid,
    browser: declared ? declared === '跨端联调' : browser,
    service: declared ? declared !== '本地交互' : service,
  }
}
