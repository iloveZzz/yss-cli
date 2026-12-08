import { WorkbenchError } from '../../../protocol.js'

export const L1_DRAFT_STATUSES = [
  'pendingReview',
  'converted',
  'dismissed',
  'stale',
] as const

export type L1DraftStatus = (typeof L1_DRAFT_STATUSES)[number]

export const TERMINAL_L1_DRAFT_STATUSES: ReadonlySet<L1DraftStatus> = new Set([
  'converted',
  'dismissed',
  'stale',
])

export const L1_DRAFT_TRANSITIONS: Readonly<Record<L1DraftStatus, readonly L1DraftStatus[]>> = {
  pendingReview: ['converted', 'dismissed', 'stale'],
  converted: [],
  dismissed: [],
  stale: [],
}

export function isTerminalL1DraftStatus(status: L1DraftStatus): boolean {
  return TERMINAL_L1_DRAFT_STATUSES.has(status)
}

export function canTransitionL1DraftStatus(from: L1DraftStatus, to: L1DraftStatus): boolean {
  if (from === to) return true
  return L1_DRAFT_TRANSITIONS[from].includes(to)
}

export function assertL1DraftTransition(from: L1DraftStatus, to: L1DraftStatus): void {
  if (canTransitionL1DraftStatus(from, to)) return
  throw new WorkbenchError(
    'CONFLICT',
    `L1 治理草稿不允许从状态 "${from}" 流转到 "${to}"。`,
    409,
    { from, to },
  )
}
