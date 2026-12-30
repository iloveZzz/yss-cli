import MarkdownIt from 'markdown-it'
import { sha256 } from '../../../protocol.js'
import { mentionedClauseIds, type ReaderClause, type SpecReader } from '../../../protocol/spec-reader.js'
import type { DocumentLink } from './reader-resources.js'

type Declaration = { target: string; targetType: string; label: string; kind: string; usage?: string; clauses?: string[] }
type Part = { owners: string[]; title: string; version: string }
type Section = { title: string; slug: string; from: number; end: number; level: number; parent?: Section }
type Term = { label: string; start: number; end: number; row: number }
const parser = new MarkdownIt({ html: true })
const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, '').replace(/\s/g, '-')
const common = /(?:共同|公共|共用|通用|全局|统一|共享)(?:约束|规则|要求|条件|限制|原则|前提|适用|生效|必须)|适用于(?:全部|所有)|(?:全部|所有)需求|跨需求/
const commonTitle = /^(?:公共|共享|通用|全局|共同|适用范围|业务范围与约束|使用限制|前提条件|例外(?:情况|规则)?)$/
const fingerprint = (data: unknown) => sha256(JSON.stringify(data))

// Compare the named rule, its enclosing introductions and common constraints.
// Positions locate text only. Adding lines to an unrelated chapter is harmless.
function indexDocument(text: string, view: SpecReader) {
  const lines = text.split(/\r?\n/)
  const tokens = parser.parse(text, {})
  const headings: Section[] = [], stack: Section[] = [], terms: Term[] = []
  const clauses = new Set([...view.frs, ...view.acs].map(c => c.id))
  const shared: string[] = []
  let table: [number, number] | undefined
  for (const [i, token] of tokens.entries()) {
    if (token.type === 'heading_open' && token.map) {
      if (token.level !== 0 || headings.length >= 512) return
      const level = Number(token.tag.slice(1)), from = token.map[0]
      const title = tokens[i + 1]?.children?.map(c => c.content).join('') ?? ''
      while (stack.length && stack.at(-1)!.level >= level) stack.pop()!.end = from
      const section = { title, slug: slug(title), from, level, end: lines.length, parent: stack.at(-1) }
      headings.push(section)
      stack.push(section)
    }
    if (token.type === 'table_open' && token.map && tokens[i + 4]?.content === '术语') table = token.map
    if (token.type === 'table_close') table = undefined
    if (table && token.type === 'tr_open' && token.map && token.map[0] > table[0]) {
      const label = tokens[i + 2]?.content
      const row = token.map[0]
      if (!label || terms.length >= 2048 || !lines[row].trim().startsWith('|')) return
      terms.push({ label, start: table[0] + 2, end: table[1], row })
    }
  }
  const qualifies = (s: string) => common.test(s) || mentionedClauseIds(s).some(id => clauses.has(id))
  for (const [i, section] of headings.entries()) {
    const next = headings[i + 1]?.from ?? lines.length
    const block = lines.slice(section.from, next).join('\n')
    if (commonTitle.test(section.title) || qualifies(section.title)) shared.push(lines.slice(section.from, section.end).join('\n'))
    else if (qualifies(block)) shared.push(block)
  }
  const sharedVersion = fingerprint(shared)
  // A reference-style link definition outside the section can change its
  // meaning. Keep the whole document when these cannot be separated.
  if (/^ {0,3}\[[^\]]+\]:/m.test(text)) return
  function chapter(link: DocumentLink, label?: string) {
    let anchor: string | undefined
    if (link.fragment !== undefined) {
      try { anchor = decodeURIComponent(link.fragment) } catch { return }
      if (!anchor) return
    }
    const matches = headings.filter(s => anchor === undefined ? s.title === label : s.slug === anchor || s.title === anchor)
    if (matches.length !== 1) return
    const section = matches[0]
    if (!section.slug || headings.filter(s => s.slug === section.slug).length !== 1 ||
        headings.some(s => s.slug === section.slug.replace(/-\d+$/, '') && s.slug !== section.slug)) return
    if (anchor && label && label !== section.title && headings.some(s => s.title === label)) return
    const selected = lines.slice(section.from, section.end).join('\n')
    // A section that itself relies on another local section is not independent.
    if (/\]\(\s*#/.test(selected)) return
    const context = [lines.slice(0, headings[0].from).join('\n')]
    for (let p = section.parent; p; p = p.parent) {
      const start = p.from
      const child = headings.find(s => s.from > start)!
      context.push(lines.slice(start, child.from).join('\n'))
    }
    return { title: section.title, version: fingerprint(['heading', context, sharedVersion, selected]) }
  }
  function term(label: string) {
    const matches = terms.filter(t => t.label === label)
    if (matches.length !== 1) return
    const { start, end, row } = matches[0]
    if (/\]\(\s*#/.test(lines[row])) return
    const related = new Set(terms.filter(t => lines[row].includes(t.label)).map(t => t.row))
    const kept = lines.filter((s, i) => i < start || i >= end || related.has(i) || s.includes(label) || qualifies(s))
    return { title: label, version: fingerprint(['term', label, kept]) }
  }
  return { chapter, term }
}

// A transient comparison index. The reader, approvals, history and source links
// keep their original whole-document versions. Unknown ownership stays global.
export class ReviewReferences {
  readonly unavailable = new Set<string>()
  private readonly parts = new Map<string, Part[]>()
  private count = 0

  capture(view: SpecReader, path: string, text: string, links: DocumentLink[], resources: Declaration[]) {
    const refs = links.filter(link => link.path === path)
    const declarations = resources.filter(d => d.targetType === 'local' && d.target === path)
    if (declarations.some(d => d.kind !== 'supplement' || d.usage !== 'reference') ||
        declarations.length > 1 || refs.length > 32 || text.length > 1_000_000 || view.issues?.length) return
    const declaration = declarations[0]
    const declared = declaration?.clauses ?? []
    const ids = new Set([...view.frs, ...view.acs].map(c => c.id))
    if (declared.some(id => !ids.has(id))) return
    if (!declaration && !refs.length) return
    if (!refs.length) refs.push({ path })
    if (this.count + refs.length > 128) return
    try {
      const index = indexDocument(text, view)
      if (!index) return
      const parts: Part[] = []
      let whole: string | undefined
      for (const link of refs) {
        const row = view.acs.find(ac => ac.line && ac.line === link.line && ac.cells && ac.frRefs?.length)
        const owners = [...declared]
        if (row && (!declaration || declared.length) && !owners.includes(row.id)) owners.push(row.id)
        const part = link.fragment === undefined && /(?:^|\/)CONTEXT\.md$/i.test(path) && link.label &&
          (declaration?.label === link.label || declaration?.label.startsWith(link.label + '与'))
          ? index.term(link.label) : index.chapter(link, declaration?.label)
        if (part) parts.push({ ...part, owners })
        // Losing a target broadens the content comparison, not the ownership
        // of a direct AC link. Unscoped prose still applies to everybody.
        else if (owners.length) parts.push({ owners, title: '整份文档', version: whole ??= sha256(text) })
        else return
      }
      this.parts.set(path, parts)
      this.count += parts.length
    } catch { /* Invalid fragments or Markdown require the full document. */ }
  }

  select(view: SpecReader) {
    const sources = view.evidence.filter(f => f.kind === '引用文档')
    const versions = new Map<string, string[][]>()
    const labels = new Map<string, { source: string; title: string }[]>()
    if (this.parts.size) for (const ac of view.acs) {
      const links: { source: string; title: string }[] = []
      const selected = sources.flatMap(f => {
        const parts = this.parts.get(f.source)
        if (!parts) return [[f.source, f.version ?? '']]
        const matches = parts.filter(p => applies(p, ac))
        for (const title of new Set(matches.map(p => p.title))) links.push({ source: f.source, title })
        return [...new Set(matches.map(p => p.version))].map(version => [f.source, version])
      })
      versions.set(ac.id, selected)
      if (links.length) labels.set(ac.id, links)
    }
    return { versions, labels }
  }
}
function applies(part: Part, ac: ReaderClause) {
  return !part.owners.length || part.owners.includes(ac.id) || ac.frRefs?.some(id => part.owners.includes(id))
}
