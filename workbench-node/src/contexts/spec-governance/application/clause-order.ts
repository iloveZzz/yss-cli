import { createHash } from 'node:crypto'
import type { AcStatusBucket, FrSummaryState } from '../domain/spec-clauses-model.js'

type ClauseRow = { id: string; key: string } & (
  | { kind: 'fr'; summaryState: FrSummaryState }
  | { kind: 'ac'; bucket: AcStatusBucket }
)

// Display order only. The domain projection still determines each state.
const riskPriority: Record<AcStatusBucket | FrSummaryState, number> = {
  uncovered: -1, failedOrReturned: 0, ownershipPending: 1, awaitingOrReview: 2,
  missingEvidence: 3, partialOrMissing: 3, offlineUnverified: 4,
  unadoptedAdded: 5, allUnadopted: 5, noEvidenceSource: 6,
  excluded: 7, allExcluded: 7, optionalOnly: 7, zeroApplicable: 7, passed: 8, allPassed: 8,
}
const clauseNumbers = new Intl.Collator('en', { numeric: true })
function riskOf(row: ClauseRow) {
  return riskPriority[row.kind === 'fr' ? row.summaryState : row.bucket]
}

export function orderClauses(rows: ClauseRow[], sort: 'risk' | 'number') {
  rows.sort((a, b) => {
    const priority = sort === 'risk' ? riskOf(a) - riskOf(b) : 0
    return priority || clauseNumbers.compare(a.id, b.id) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  })
}

// Include projected data as well as order so an older page cannot retain stale evidence.
export function clauseSnapshot(rows: readonly ClauseRow[]) {
  const hash = createHash('sha256')
  for (const row of rows) hash.update(JSON.stringify(row)).update('\n')
  return hash.digest('hex')
}
