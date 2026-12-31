import type { ProjectCheck } from '@yss/protocol/board-progress'

type Check = Pick<ProjectCheck, 'clause' | 'reusedFrom' | 'reviewedAt' | 'issue' | 'needsRetest' | 'otherChanges'
  | 'referenceChanged' | 'priorReview' | 'experience'>

// Count one AC once within this task. A shared operation, a visible old receipt
// or a selected checkbox alone is never a decision to reuse the result.
export function reviewSummary(checks: Check[], recheck?: Set<string>) {
  const rows = new Map<string, Check | null>()
  for (const item of checks) rows.set(item.clause, rows.has(item.clause) ? null : item)
  let eligible = 0, used = 0, experience = 0, excluded = 0
  for (const item of rows.values()) {
    if (!item || item.issue || item.needsRetest || recheck?.has(item.clause) || item.referenceChanged ||
        item.priorReview?.changed || (item.otherChanges && !item.reviewedAt)) {
      excluded++
      continue
    }
    if (item.reviewedAt && item.experience && !item.experience.notes?.length) experience++
    if (!item.reusedFrom) continue
    eligible++
    if (item.reviewedAt) used++
  }
  return { eligible, used, excluded, experience, percent: eligible ? Math.round(used * 100 / eligible) : null }
}
