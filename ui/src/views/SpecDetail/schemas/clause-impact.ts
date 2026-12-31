import { acceptanceMethod, removed } from '@yss/protocol/acceptance-criteria'
import type { Reader } from '@/services/spec-reader'

export type ClauseFilter = 'all' | 'impact' | 'shared' | 'review'

// A reading aid only. A changed FR can affect a shared AC, but that does
// not make every other AC of its co-owners a changed or failed condition.
export function clauseImpact(doc: Reader) {
  const scope = doc.adoption?.kind === 'partial' ? doc.adoption : undefined
  const changed = new Set(scope?.changed)
  const unknown = new Set(scope?.unavailable)
  const frs = new Set(doc.frs.map(row => row.id))
  const impact = new Map<string, string>()
  const review = new Set<string>()
  const shared = new Set<string>()
  const linked = new Set<string>()
  for (const id of changed) impact.set(id, '原采用条款已变化')
  for (const id of unknown) {
    impact.set(id, '原采用条款待核实')
    review.add(id)
  }
  for (const issue of doc.issues ?? []) if (issue.clauseId) review.add(issue.clauseId)
  for (const ac of doc.acs) {
    const refs = [...new Set(ac.frRefs?.filter(id => frs.has(id)))]
    for (const id of refs) linked.add(id)
    if (refs.length > 1) {
      shared.add(ac.id)
      for (const id of refs) shared.add(id)
    }
    if (!refs.length || (!removed(ac) && acceptanceMethod(ac).kind === 'unresolved')) review.add(ac.id)
    const affected = refs.filter(id => changed.has(id) || unknown.has(id))
    if (affected.length && !impact.has(ac.id)) impact.set(ac.id, '关联需求需复核 · ' + affected.join('、'))
    if (impact.has(ac.id)) for (const id of refs) {
      if (!impact.has(id)) impact.set(id, '关联验收条件需复核')
    }
  }
  for (const id of frs) if (!linked.has(id)) review.add(id)
  const flags = { impact, shared, review }
  const counts = (rows: Reader['acs']) => ({
    impact: rows.filter(row => impact.has(row.id)).length,
    shared: rows.filter(row => shared.has(row.id)).length,
    review: rows.filter(row => review.has(row.id)).length,
  })
  return { ...flags, frs: counts(doc.frs), acs: counts(doc.acs), omitted: scope?.omitted ?? 0 }
}
