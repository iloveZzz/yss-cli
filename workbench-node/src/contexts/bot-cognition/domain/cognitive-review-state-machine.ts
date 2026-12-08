import { WorkbenchError } from '../../../protocol.js'

export const COGNITIVE_REVIEW_STATUSES = [
  'blindReview',
  'debateR1',
  'debateR2',
  'converged',
  'splitVerdict',
  'partialFailed',
] as const

export type CognitiveReviewStatus = (typeof COGNITIVE_REVIEW_STATUSES)[number]

export const TERMINAL_COGNITIVE_REVIEW_STATUSES: ReadonlySet<CognitiveReviewStatus> = new Set([
  'converged',
  'splitVerdict',
  'partialFailed',
])

export const COGNITIVE_REVIEW_TRANSITIONS: Readonly<Record<CognitiveReviewStatus, readonly CognitiveReviewStatus[]>> = {
  blindReview: ['debateR1', 'converged', 'splitVerdict', 'partialFailed'],
  debateR1: ['debateR2', 'converged', 'splitVerdict', 'partialFailed'],
  debateR2: ['converged', 'splitVerdict', 'partialFailed'],
  converged: [],
  splitVerdict: [],
  partialFailed: [],
}

export function isTerminalCognitiveReviewStatus(status: CognitiveReviewStatus): boolean {
  return TERMINAL_COGNITIVE_REVIEW_STATUSES.has(status)
}

export function canTransitionCognitiveReviewStatus(from: CognitiveReviewStatus, to: CognitiveReviewStatus): boolean {
  if (from === to) return true
  return COGNITIVE_REVIEW_TRANSITIONS[from].includes(to)
}

export function assertCognitiveReviewTransition(from: CognitiveReviewStatus, to: CognitiveReviewStatus): void {
  if (canTransitionCognitiveReviewStatus(from, to)) return
  throw new WorkbenchError(
    'CONFLICT',
    `认知评审会不允许从状态 "${from}" 流转到 "${to}"。`,
    409,
    { from, to },
  )
}
