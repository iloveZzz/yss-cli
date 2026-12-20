import type { SpecReader } from '../../../protocol/spec-reader.js'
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
export function readClauses(text: string): Pick<SpecReader, 'frs' | 'acs'> {
  const tables: TableRows = new Map()
  const { parsed, parts } = fragments(text, tables)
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
    if (!row || body.includes('\n')) return {}
    const { headers, cells } = row
    if (headers.length === cells.length) return { headers, cells }
    if (!acceptance || unsplit.has(row.line)) return {}
    const labels = headers.map(header => header.replace(/[\s*`]/g, ''))
    const index = labels.indexOf('操作与预期')
    if (index < 0 || index !== labels.lastIndexOf('操作与预期')) return {}
    return { headers: [...headers.slice(0, index), '操作步骤', '预期结果', ...headers.slice(index + 1)], cells }
  }
  const order = parsed.frs.map(fr => fr.id)
  const known = new Set(order)
  return {
    frs: parsed.frs.map(({ id, title, summary, line }) => ({
      id, title, summary: parts.get(id)?.text || summary, line, ...headers(line, parts.get(id)?.text || summary),
    })),
    acs: parsed.acs.map(({ id, title, summary, rawRowText, line, frRefs }) => ({
      id, title, summary: rawRowText || summary, line, ...headers(line, rawRowText || summary, true),
      frRefs: [...new Set([...frRefs, ...columnRules(tables.get(line), order)].filter(ref => known.has(ref)))],
    })),
  }
}
