import { mentionedClauseIds, type SpecReader } from '../../../protocol/spec-reader.js'
import { fingerprint } from './team-protocol.js'

// A narrower comparison is possible only for explicitly bounded FR sections.
// Keep the full legacy basis for dispatch, approvals and all old formats.
export function impactBasis(view: SpecReader, requirements: string[], clauses: string[]) {
  if (!view.text || !view.sourcePath || view.issues?.length || !view.frs.length) return
  const lines = view.text.split(/\r?\n/)
  const start = lines.findIndex(s => /^## 需求与验收\s*$/.test(s))
  if (start < 0) return
  const chosen = new Set([...requirements, ...clauses])
  const protectedIds = new Set(chosen)
  const numbered = new Map<number, string>()
  let unclear = false
  const blocks = new Map<string, { start: number, end: number, body: string }>()
  const explicit = new Map<string, string[]>()
  for (const fr of view.frs) {
    if (!fr.line || fr.line - 1 <= start || !lines[fr.line - 1]?.startsWith('### ' + fr.id + ' ')) return
    let end = fr.line
    while (end < lines.length && !/^#{1,3}\s|^#### 验收条件\s*$/.test(lines[end])) end++
    if (!/^#### 验收条件\s*$/.test(lines[end] ?? '')) return
    const body = lines.slice(fr.line, end).filter(s => !s.startsWith('**共享验收**')).join('\n')
    blocks.set(fr.id, { start: fr.line - 1, end, body })
    explicit.set(fr.id, mentionedClauseIds(fr.title + '\n' + body))
  }
  const links = new Map<string, string[]>()
  const membership: [string, string[]][] = []
  for (const ac of view.acs) {
    if (!ac.line || !ac.frRefs?.length || ac.headers?.[0] !== '验收编号' || ac.headers[1] !== '对应需求' ||
        ac.headers[2] !== '前提与操作' || ac.headers[3] !== '可观察结果及不变项' || ac.headers[4] !== '验收方式') return
    numbered.set(ac.line - 1, ac.id)
    const refs = mentionedClauseIds([ac.title, ...(ac.cells?.slice(2) ?? [])].join(' '))
    explicit.set(ac.id, refs)
    links.set(ac.id, [...new Set([...ac.frRefs, ...refs])])
    if (ac.frRefs.some(id => chosen.has(id))) {
      membership.push([ac.id, ac.frRefs])
      for (const id of ac.frRefs) protectedIds.add(id)
      // An FR-only task has no narrower list of conditions.
      if (!clauses.length) protectedIds.add(ac.id)
    }
  }
  // Follow dependencies in the direction that the text uses them. Turning
  // the graph into an undirected one would join unrelated siblings.
  for (const id of protectedIds) {
    const refs = links.get(id) ?? explicit.get(id)
    if (!refs) {
      // A legacy reference can refer to a different document. In that case
      // keep all prose, but a separate FR heading still has an exact owner.
      unclear = true
      continue
    }
    for (const ref of refs) protectedIds.add(ref)
  }
  // Also retain the exact text of other rules that qualify our selection,
  // without inheriting every dependency of the referring rule.
  const refersBack = (id: string) => explicit.get(id)?.some(ref => protectedIds.has(ref))
  const omit = new Set<number>()
  for (const [id, block] of blocks) {
    if (protectedIds.has(id)) continue
    if (/共同约束|公共规则|共用规则|全局|跨需求|所有需求|适用于全部/.test(lines[block.start]) ||
        mentionedClauseIds(lines[block.start]).some(ref => protectedIds.has(ref))) continue
    omit.add(block.start)
    // Keep cross-cutting text and unstructured markup conservatively.
    if (unclear || refersBack(id) || /共同约束|公共规则|共用规则|全局|跨需求|所有需求|适用于全部|<!--|^\s*(?:~~~|```)/m.test(block.body)) continue
    for (let i = block.start + 1; i < block.end; i++) omit.add(i)
  }
  const shared = lines.filter((_, i) => {
    const id = numbered.get(i)
    return !omit.has(i) && (!id || protectedIds.has(id) || refersBack(id))
  })
    .map(line => line.trim()).filter(Boolean)
  return fingerprint([view.specId, view.sourcePath, requirements, clauses, [...blocks.keys()], membership, shared])
}
