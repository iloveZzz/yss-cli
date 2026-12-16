import {
  ArrowLeftRight,
  CheckCircle2,
  CircleDashed,
  CircleMinus,
  CircleX,
  Clock3,
  CloudOff,
  FilePlus2,
  FileQuestion,
  ShieldAlert,
} from '@lucide/vue'
import {
  AC_BUCKET_META,
  FR_SUMMARY_META,
  type AcStatusBucket,
  type FrSummaryState,
  type GlobalAcRow,
  type GlobalFrRow,
} from '@/services/workbench-clauses'

export type GlobalClause = GlobalAcRow | GlobalFrRow
export const tones = {
  failedOrReturned: ['#e35156', CircleX],
  ownershipPending: ['#d77928', ArrowLeftRight],
  awaitingOrReview: ['#d49a16', Clock3],
  missingEvidence: ['#5379e9', FileQuestion],
  passed: ['#1da881', CheckCircle2],
  offlineUnverified: ['#9171d6', CloudOff],
  unadoptedAdded: ['#459fc5', FilePlus2],
  excluded: ['#8492aa', CircleMinus],
  noEvidenceSource: ['#adb8cb', CircleDashed],
} as const
const equivalents: Partial<Record<FrSummaryState, AcStatusBucket>> = {
  allPassed: 'passed',
  allExcluded: 'excluded',
  allUnadopted: 'unadoptedAdded',
  partialOrMissing: 'missingEvidence',
  optionalOnly: 'excluded',
  zeroApplicable: 'excluded',
}
export function status(row: { bucket: AcStatusBucket } | { summaryState: FrSummaryState }) {
  if ('bucket' in row) return { label: AC_BUCKET_META[row.bucket].shortLabel, tone: tones[row.bucket] }
  const key = row.summaryState
  return {
    label: FR_SUMMARY_META[key].label,
    tone:
      key === 'uncovered'
        ? (['#db5056', ShieldAlert] as const)
        : tones[equivalents[key] ?? (key as AcStatusBucket)],
  }
}
