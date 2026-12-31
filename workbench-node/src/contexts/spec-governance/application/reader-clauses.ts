import { stripFencesAndComments } from '../../../protocol/spec-markdown-lines.js'
import { isMethodColumn } from '../../../protocol/acceptance-criteria.js'
import { excludedClauses, type ClauseIssue, type SpecReader } from '../../../protocol/spec-reader.js'
import { leadingRuleReferences, type TableRows } from '../domain/spec-clauses-parser.js'
import { fragments } from './spec-scope.js'

// Mixed columns can list explicit rules followed by prose or links to other
// documents. Only the initial list belongs to this AC. Keep this projection
// independent of the persisted adoption scope and its historical digests.
const mixedColumn = /^(?:对应|覆盖|关联)?(?:规则|需求|FR)(?:编号)?[、，,/／与及和](?:交互|入口|覆盖|说明|边界|依据|来源|场景|备注|限制)/i

function columnRules(row: { headers: string[]; cells: string[] } | undefined, known: string[]) {
  if (!row || !known.length || row.headers.length !== row.cells.length) return []
  const index = row.headers.findIndex(h => mixedColumn.test(h.replace(/\s/g, '')))
  return index < 0 ? [] : leadingRuleReferences(row.cells[index]!, known)
}

// The Markdown document is the only definition. Never infer links from order or matching suffixes.
export function readClauses(text: string): Pick<SpecReader, 'frs' | 'acs' | 'issues'> {
  const tables: TableRows = new Map()
  // Keep persisted approval fragments unchanged. Mask teaching sections and reference
  // tables only in the reader, retaining the source line numbers for navigation.
  const lines = stripFencesAndComments(text)
  const source = new Map<number, string>()
  const input = text.split(/\r?\n/)
  let example = 0
  let reference = false
  for (const { trimmed, lineNumber } of lines) {
    const heading = /^(#{2,6})\s+(.+)/.exec(trimmed)
    if (heading) {
      if (heading[1]!.length <= example) example = 0
      if (!example && /^(?:填写示例|教学示例|格式示例|示例|Examples?)(?:$|[ ：:（(])/i.test(heading[2]!)) example = heading[1]!.length
    }
    if (!trimmed.includes('|')) reference = false
    if (/^\|?\s*(?:对应验收|关联验收|引用验收|引用条款|对应条款|对应规则\s*[/／]\s*AC)(?:编号)?\s*\|/.test(trimmed)
        || /^\|?\s*(?:条件|验收项|AC)\s*\|.*(?:实测与限制|观察与边界|本次结果)/.test(trimmed)) reference = true
    if (example || reference) input[lineNumber - 1] = ''
    else source.set(lineNumber, trimmed)
  }
  const { parsed, parts } = fragments(input.join('\n'), tables)
  // Some AC tables label two separate cells with one “操作与预期” header.
  // Only expand it for a consistent table, and only in the reader projection.
  const unsplit = new Set<number>()
  for (const row of tables.values()) {
    if (row.cells.length !== row.headers.length + 1) unsplit.add(row.line)
  }
  // A detached row needs its original column labels. Keep the raw summary
  // unchanged so a search for a label doesn't match every row of the table.
  function headers(line: number, body: string, acceptance = false) {
    const row = tables.get(line)
    if (!row) return {}
    const { headers, cells } = row
    // A supplemental paragraph must not hide the original requirement for
    // human review. Never shift an ambiguous column into the measured path.
    if (acceptance && headers.some(isMethodColumn)) {
      if (headers.length !== cells.length) return { headers }
      const tail = body.split('\n').slice(1).join('\n').trim()
      if (tail) return { headers: [...headers, '补充对照'], cells: [...cells, tail] }
    }
    if (body.includes('\n')) return {}
    if (headers.length === cells.length) return { headers, cells }
    if (!acceptance || unsplit.has(row.line)) return {}
    const labels = headers.map(header => header.replace(/[\s*`]/g, ''))
    const index = labels.indexOf('操作与预期')
    if (index < 0 || index !== labels.lastIndexOf('操作与预期')) return {}
    return { headers: [...headers.slice(0, index), '操作步骤', '预期结果', ...headers.slice(index + 1)], cells }
  }
  const order = parsed.frs.map(fr => fr.id)
  const known = new Set(order)
  const issues: ClauseIssue[] = []
  function issue(kind: string, line: number, message: string, clauseId?: string, dimension: 'fr' | 'ac' = 'ac') {
    issues.push({ kind, line, message, clauseId, dimension, excerpt: source.get(line) ?? '' })
  }
  for (const warning of parsed.warnings) {
    if (!warning.line || warning.kind === 'nonTableAc') continue
    const message = warning.kind === 'duplicateAc' ? warning.clauseId + ' 同号场景，保留首条定义。' : warning.message
    const demand = warning.kind === 'duplicateFr' || warning.kind === 'malformedFr'
    issue(warning.kind, warning.line, message, warning.clauseId, demand ? 'fr' : 'ac')
  }
  const aliases = new Map<string, string>()
  for (const { id, line } of [...parsed.frs, ...parsed.acs]) {
    const dimension = known.has(id) ? 'fr' : 'ac'
    const key = id.replace(/-0+(?=\d+$)/, '-')
    const prior = aliases.get(key)
    if (prior) issue('zeroPadding', line, id + ' 与 ' + prior + ' 仅补零位数不同。', id, dimension)
    if (/-0+$/.test(id)) issue('zeroId', line, id + ' 使用全零序号，保留历史原号。', id, dimension)
    aliases.set(key, id)
  }
  for (const [line, value] of source) {
    const label = /^#{2,6}\s+([A-Z][A-Z0-9]*-\d+)(?:\s|[：:])/.exec(value)?.[1]
    if (label && !/^(?:AC|FR)-/.test(label) && (!known.size || /-0+$/.test(label)))
      issue('legacyHeading', line, label + ' 是原章节编号，未定义 FR。', undefined, 'fr')
  }
  if (!known.size && !issues.some(row => row.dimension === 'fr'))
    issue('missingFr', source.keys().next().value ?? 1, '正文中未识别到需求定义。', undefined, 'fr')
  if (!parsed.acs.length) {
    for (const [line, value] of source) {
      if (/^#{2,6}\s+.*验收(?:条件|标准|范围|场景|要求)/.test(value))
        issue('missingAc', line, '该章节未识别到验收编号，请核对原文。')
    }
  }
  const acs = parsed.acs.map(({ id, title, summary, rawRowText, line, frRefs, rawFrRefText, unlinkedToFr }) => {
    // Limit the correction to the reading projection. Approval digests use the original parser.
    const excluded = excludedClauses(rawFrRefText)
    const refs = [...new Set([...frRefs, ...columnRules(tables.get(line), order)]
      .filter(ref => known.has(ref) && !excluded.has(ref)))]
    if (!refs.length && (unlinkedToFr || excluded.size)) issue('unlinked', line, id + ' 未明确关联本稿需求。', id)
    // For untitled legacy rows keep the complete operation in the detail, without
    // using the route/query string as the scene name.
    const caption = title.replace(/^\/(?:#|\?)[^\s]*\s+/, '').replace(/(?:。|\s)另用\s+\/\?[^\s]*$/, '')
    return { id, title: caption || title, summary: rawRowText || summary, line, ...headers(line, rawRowText || summary, true), frRefs: refs }
  })
  return {
    issues: issues.sort((a, b) => a.line - b.line),
    acs,
    frs: parsed.frs.map(({ id, title, summary, line }) => ({
      id, title, summary: parts.get(id)?.text || summary, line, ...headers(line, parts.get(id)?.text || summary),
    })),
  }
}
