import { acceptanceMethod, removed } from '../../../protocol/acceptance-criteria.js'
import { clauseIndex, comparisonLines } from '../../../protocol/clause-history.js'
import { mentionedClauseIds, type SpecReader } from '../../../protocol/spec-reader.js'
import { fingerprint } from './team-protocol.js'

const guide = '> 同一操作可核对多条条件，按结果分别记录。旧记录请按[原验收编号对照](#原验收编号对照)查阅。'
const sharedRule = /(?:共同|公共|共用|全局)(?:约束|规则|条件|要求|生效|适用|限制|必须|均须)|跨需求|(?:所有|全部|各项)需求|适用于全部|<!--|^\s*(?:~~~|```)/m
const sharedLink = /^\*\*共享验收\*\*\s+\[[A-Z0-9a-z、-]+\]\(#fr-[^)]+\)(?:，\[[A-Z0-9a-z、-]+\]\(#fr-[^)]+\))*。$/
const anchor = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-')
const detailTitle = '### 业务规则细则'
const clean = (lines: string[]) => lines.map(s => s.trim()).filter(Boolean)

// A named upstream Spec can use the same short IDs. Exclude the qualified
// token from local edges only when the sources table points to exactly one
// other Spec. Its full citation, version and wording are still compared.
function localReferences(lines: string[]) {
  const sources = new Map<string, string | false>()
  const add = (name: string, path: string) => {
    if (name && name.length <= 128) sources.set(name, sources.has(name) && sources.get(name) !== path ? false : path)
  }
  let upstream = false
  for (const line of lines) {
    if (/^#{1,3} /.test(line)) upstream = /^### .*来源/.test(line)
    if (!upstream || !line.startsWith('| ')) continue
    const paths = [...line.matchAll(/\]\((\.\.\/[^()\s]+\/[^()\s]+-spec\.md)\)/g)]
    if (paths.length !== 1) continue
    const title = line.split('|')[1].trim().replace(/^\[([^\]]+)\]\([^)]+\)$/, '$1')
    const parts = /^(.+?)（([^（）]+)）$/.exec(title)
    add('《' + title + '》', paths[0][1])
    if (parts) {
      add('《' + parts[1] + '》', paths[0][1])
      if (/^[A-Z][a-zA-Z]+ \d+$/.test(parts[2])) add(parts[2], paths[0][1])
    }
  }
  return (body: string) => mentionedClauseIds(body.replace(
    /(《[^《》\n]{1,128}》|\b[A-Z][a-zA-Z]+ \d+)\s*(?:FR|AC)-[A-Z0-9-]+(?:\/(?:FR|AC)-[A-Z0-9-]+)*/g,
    (match, name) => sources.get(name) ? '' : match))
}

// An appendix belongs to a single FR only with matching heading, backlink
// and link from that requirement. Other prose remains part of the common basis.
function details(lines: string[], blocks: Map<string, string>, omit: Set<number>) {
  const start = lines.indexOf(detailTitle)
  if (start < 0 || lines.lastIndexOf(detailTitle) !== start ||
      lines.slice(0, start).findLast(l => /^## /.test(l)) !== '## 业务范围与约束') return
  const found = new Map<string, string[]>()
  let i = start + 1
  while (i < lines.length && !/^#{1,3} /.test(lines[i])) {
    if (!lines[i].trim()) { i++; continue }
    if (!lines[i].startsWith('#### 细则 · ')) return
    const first = i++
    while (i < lines.length && !/^#{1,4} /.test(lines[i])) i++
    const text = clean(lines.slice(first + 1, i))
    const title = lines[first].slice('#### 细则 · '.length)
    const id = /^对应 \[(FR-[A-Z0-9-]+)\]\(#fr-[^)]+\)。$/.exec(text[0])?.[1]
    const block = id && blocks.get(id)
    if (!id || !block || found.has(id) || text.length < 2 ||
        text[0] !== '对应 [' + id + '](#' + anchor(id + ' ' + title) + ')。' ||
        !block.split('\n').includes('[查看完整规则与例外](#' + anchor('细则 · ' + title) + ')。')) return
    found.set(id, text.slice(1))
  }
  if (!found.size) return
  for (let n = start; n < i; n++) omit.add(n)
  return found
}

// A newly supplied crosswalk may quote an earlier title, not introduce
// prose under the guise of navigation. A previous split keeps its first title.
export function consistentTitles(before: SpecReader, after: SpecReader) {
  if (!before.text || !after.text?.includes('### 原验收编号对照')) return true
  const current = clauseIndex(after, comparisonLines(after.text))
  if (!current) return true // An unrecognised block is compared as ordinary text.
  const previous = clauseIndex(before, comparisonLines(before.text))
  const titles = new Map(before.acs.map(ac => [ac.id, ac.title]))
  for (const [id, title] of current.titles)
    if ((previous?.titles.get(id) ?? titles.get(id)) !== title) return false
  return true
}

// Only fully parsed paired FR sections can narrow a comparison. Dispatch,
// acceptance and access checks still use the original version and full basis.
export function impactBasis(view: SpecReader, requirements: string[], clauses: string[]) {
  if (!view.text || !view.sourcePath || view.issues?.length || !view.frs.length) return
  const lines = comparisonLines(view.text)
  const start = lines.findIndex(s => /^## 需求与验收\s*$/.test(s))
  if (start < 0) return
  const omit = new Set<number>()
  const index = clauseIndex(view, lines)
  if (index) {
    for (let i = index.start; i < index.end; i++) omit.add(i)
    if (lines[start + 2] === guide) omit.add(start + 2)
  }
  const refsIn = localReferences(lines)
  const blocks = new Map<string, string>()
  const conditions = new Map(view.acs.map(c => [c.id, c]))
  const explicit = new Map<string, string[]>()
  const protectedIds = new Set([...requirements, ...clauses])
  const numbered = new Map<number, string>()
  for (const ac of view.acs) {
    if (!ac.line || !ac.frRefs?.length || !ac.cells || ac.headers?.[0] !== '验收编号' || ac.headers[1] !== '对应需求' ||
        ac.headers[2] !== '前提与操作' || ac.headers[3] !== '可观察结果及不变项' || ac.headers[4] !== '验收方式') return
    numbered.set(ac.line - 1, ac.id)
    explicit.set(ac.id, refsIn([ac.title, ...ac.cells.slice(2)].join(' ')))
    // Membership, owners and all sibling results qualify the chosen FR.
    if (ac.frRefs.some(id => requirements.includes(id))) protectedIds.add(ac.id)
  }
  for (const fr of view.frs) {
    if (!fr.line || fr.line - 1 <= start || !lines[fr.line - 1]?.startsWith('### ' + fr.id + ' ')) return
    let end = fr.line
    while (end < lines.length && !/^#{1,3}\s|^#### 验收条件\s*$/.test(lines[end])) end++
    if (!/^#### 验收条件\s*$/.test(lines[end] ?? '')) return
    const block: string[] = []
    for (let i = fr.line - 1; i < end; i++) {
      omit.add(i)
      const line = lines[i]
      if (sharedLink.test(line)) {
        const ids = mentionedClauseIds(line.replace(/\]\(#[^)]+\)/g, ']'))
        if (ids.length && ids.every(id => conditions.get(id)?.frRefs?.includes(fr.id))) continue
      }
      block.push(line)
    }
    blocks.set(fr.id, clean(block).join('\n'))
    // Keep each row's own parsed header with it. A new optional column in
    // another table has no bearing on the selected condition.
    let header = end + 1
    while (header < lines.length && !lines[header].trim()) header++
    if (numbered.has(header + 2) && lines[header].startsWith('| 验收编号 |') &&
        /^\|(?: --- \|){5,}$/.test(lines[header + 1])) {
      omit.add(header)
      omit.add(header + 1)
    }
  }
  const appendix = details(lines, blocks, omit)
  for (const [id, block] of blocks)
    explicit.set(id, refsIn([block, ...(appendix?.get(id) ?? [])].join('\n')))
  // Follow explicit dependencies, not arbitrary siblings of a linked FR.
  let unresolved = false
  for (const id of protectedIds) {
    const refs = explicit.get(id)
    if (!refs) { unresolved = true; continue }
    for (const ref of [...refs, ...(conditions.get(id)?.frRefs ?? [])]) protectedIds.add(ref)
  }
  const relevant = (id: string) => protectedIds.has(id) || explicit.get(id)?.some(ref => protectedIds.has(ref))
  const qualifies = (s: string) => s.includes('\0') || sharedRule.test(s) || refsIn(s).some(ref => protectedIds.has(ref))
  const rules = [...blocks].map(([id, block]) => {
    const extra = appendix?.get(id)?.join('\n')
    if (protectedIds.has(id)) return [id, block, extra]
    // A relocated qualifying rule must still compare byte-for-byte after
    // whitespace normalization. Its new unrelated synopsis is not a rule.
    if (!unresolved && extra && !qualifies(block)) return qualifies(extra) ? [id, extra] : [id]
    if (!unresolved && !qualifies(block)) return [id]
    const heading = block.split('\n', 1)[0]
    const body = qualifies(heading) ? block : block.slice(heading.length + 1)
    return extra ? [id, body, extra] : [id, body]
  })
  // Unknown references keep all requirement prose in the comparison.
  // An AC outside that scope participates if it declares a common rule or explicitly references it.
  const results = view.acs.filter(ac => relevant(ac.id) || sharedRule.test([ac.title, ...ac.cells!.slice(2)].join(' ')))
    .map(ac => [ac.id, ac.frRefs, ac.headers, lines[ac.line! - 1].trim()])
  const shared = clean(lines.filter((_, i) => !omit.has(i) && !numbered.has(i)))
  return fingerprint([view.specId, view.sourcePath, requirements, clauses, rules, results, shared])
}

// Only for re-presenting an original measurement. Never narrows a task,
// grant, signature or dispatch. Keep the common text, rule links, table
// layout and owners exact. Mask only independent, single-line AC bodies.
export function measurementComparisons(view: SpecReader, scoped?: ReadonlyMap<string, string[][]>) {
  const result = new Map<string, string>()
  if (!view.text || view.notices.length || view.mentionCoverage !== 'complete' ||
      !impactBasis(view, [], [])) return result
  const lines = view.text.split(/\r?\n/)
  const rows = new Map<string, string>()
  for (const ac of view.acs) {
    const line = ac.line! - 1
    const value = lines[line]
    if (!value?.trim().startsWith('|') || !ac.cells || !ac.frRefs?.length ||
        ac.cells.length !== ac.headers?.length || ac.frRefs.some(id => !view.frs.some(fr => fr.id === id))) return result
    const body = [ac.title, ...ac.cells.slice(2)].join(' ')
    // Keep qualifications, shared rules and cross-references in the common basis.
    if (removed(ac) || sharedRule.test(body) || mentionedClauseIds(body).length) continue
    if (acceptanceMethod(ac).kind === 'measured') rows.set(ac.id, value)
    lines[line] = JSON.stringify([ac.id, ac.frRefs, ac.cells[1]])
  }
  const related = view.evidence.filter(f => f.kind !== '规格正文')
  if (related.some(f => f.kind !== '引用文档' || !f.version)) return result
  const references = related.map(f => [f.source, f.version])
  // Hash the potentially large shared text once. Keep the previous whole-
  // document calculation byte-for-byte for receipts issued before scoping.
  const base = [view.specId, view.sourcePath, lines]
  const common = scoped?.size ? fingerprint(base) : fingerprint([...base, references])
  for (const [id, row] of rows) {
    const basis = scoped?.size ? fingerprint([common, scoped.get(id) ?? references]) : common
    result.set(id, fingerprint([basis, id, row]))
  }
  return result
}
