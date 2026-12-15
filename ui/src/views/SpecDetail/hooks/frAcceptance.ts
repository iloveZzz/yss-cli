import { AC_BUCKET_META, FR_SUMMARY_META, type ProjectedAcClause, type ProjectedFrClause } from '@/services/workbench-clauses'

const issues = ['failedOrReturned', 'ownershipPending', 'awaitingOrReview', 'missingEvidence'] as const
const otherStates = ['allPassed', 'noEvidenceSource', 'offlineUnverified', 'allExcluded', 'allUnadopted', 'optionalOnly', 'zeroApplicable'] as const
export const frStatuses = [
  ...issues.map(id => ({ ...AC_BUCKET_META[id], id, primary: true })),
  ...otherStates.map(id => ({ ...FR_SUMMARY_META[id], id, primary: false })),
]
export type FrStatus = typeof frStatuses[number]['id']

export function frAcceptance(fr: ProjectedFrClause, acs: ReadonlyMap<string, ProjectedAcClause>) {
  const states = new Set<FrStatus>()
  const linked = new Map<string, FrStatus>()
  const counts = new Map<string, number>()
  if (fr.applicableCount > 0) {
    for (const id of new Set(fr.acRefs)) {
      const ac = acs.get(id)
      if (!ac?.required || ac.excluded) continue
      const issue = issues.find(key => key === ac.bucket)
      if (issue) {
        counts.set(issue, (counts.get(issue) ?? 0) + 1)
        linked.set(id, issue)
      } else if (ac.bucket === 'passed' && fr.summaryState === 'allPassed') {
        linked.set(id, 'allPassed')
      }
    }
  }
  // 部分通过与全部缺证都可按「待补证」排查，主标签仍沿用服务端汇总。
  const main = fr.summaryState === 'partialOrMissing' ? 'missingEvidence' : fr.summaryState
  if (main !== 'uncovered') states.add(main)
  const extra = []
  for (const id of issues) {
    const count = counts.get(id)
    if (!count || id === main) continue
    states.add(id)
    extra.push({ ...AC_BUCKET_META[id], count })
  }
  return { states, extra, mainCount: counts.get(main), linked }
}
