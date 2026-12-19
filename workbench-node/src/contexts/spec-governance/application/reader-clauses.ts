import type { SpecReader } from '../../../protocol/spec-reader.js'
import type { TableRows } from '../domain/spec-clauses-parser.js'
import { fragments } from './spec-scope.js'

// The Markdown document is the only definition. Never infer links from order or matching suffixes.
export function readClauses(text: string): Pick<SpecReader, 'frs' | 'acs'> {
  const tables: TableRows = new Map()
  const { parsed, parts } = fragments(text, tables)
  // A detached row needs its original column labels. Keep the raw summary
  // unchanged so a search for a label doesn't match every row of the table.
  function headers(line: number, body: string) {
    const row = tables.get(line)
    if (!row || row.headers.length !== row.cells.length || body.includes('\n')) return {}
    return { headers: row.headers }
  }
  const known = new Set(parsed.frs.map(fr => fr.id))
  return {
    frs: parsed.frs.map(({ id, title, summary, line }) => ({
      id, title, summary: parts.get(id)?.text || summary, line, ...headers(line, parts.get(id)?.text || summary),
    })),
    acs: parsed.acs.map(({ id, title, summary, rawRowText, line, frRefs }) => ({
      id, title, summary: rawRowText || summary, line, ...headers(line, rawRowText || summary),
      frRefs: [...new Set(frRefs.filter(ref => known.has(ref)))],
    })),
  }
}
