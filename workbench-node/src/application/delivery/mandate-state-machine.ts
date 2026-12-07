import { WorkbenchError } from '../../protocol.js'

export const MANDATE_STATUSES = [
  'queued',
  'running',
  'suspended',
  'revoking',
  'revoking_paused',
  'paused',
  'manual_handoff',
  'frozen',
  'auto_review',
  'ready_accept',
  'superseded',
  'terminated',
] as const

export type MandateState = (typeof MANDATE_STATUSES)[number]

export const TERMINAL_MANDATE_STATUSES: ReadonlySet<MandateState> = new Set([
  'manual_handoff',
  'ready_accept',
  'superseded',
  'terminated',
])

export const ACTIVE_MANDATE_STATUSES: ReadonlySet<MandateState> = new Set([
  'queued',
  'running',
  'suspended',
  'revoking',
  'revoking_paused',
  'paused',
  'frozen',
  'auto_review',
])

/**
 * Pure state-transition table for immutable Bot Delivery Mandates.
 * Extracted from side-effecting executors so lifecycle invariants can be verified
 * deterministically without real Git worktrees, SQLite, or ACP subprocesses.
 */
export const MANDATE_TRANSITIONS: Readonly<Record<MandateState, readonly MandateState[]>> = {
  queued: ['running', 'paused', 'revoking', 'superseded', 'terminated'],
  running: ['suspended', 'paused', 'revoking', 'frozen', 'manual_handoff', 'terminated'],
  suspended: ['queued', 'running', 'revoking', 'manual_handoff', 'superseded', 'terminated'],
  paused: ['queued', 'running', 'revoking', 'manual_handoff', 'superseded', 'terminated'],
  revoking: ['revoking_paused', 'manual_handoff', 'terminated'],
  revoking_paused: ['revoking', 'manual_handoff', 'terminated'],
  frozen: ['auto_review', 'ready_accept', 'suspended', 'revoking', 'terminated'],
  auto_review: ['ready_accept', 'suspended', 'paused', 'revoking', 'manual_handoff', 'terminated'],
  manual_handoff: [],
  ready_accept: ['superseded'],
  superseded: [],
  terminated: [],
}

export function isTerminalMandateState(state: MandateState): boolean {
  return TERMINAL_MANDATE_STATUSES.has(state)
}

export function canTransitionMandate(from: MandateState, to: MandateState): boolean {
  if (from === to) return true
  return MANDATE_TRANSITIONS[from].includes(to)
}

export function assertMandateTransition(from: MandateState, to: MandateState): void {
  if (canTransitionMandate(from, to)) return
  throw new WorkbenchError(
    'CONFLICT',
    `Mandate 不允许从状态 "${from}" 直接流转到 "${to}"。`,
    409,
    { from, to },
  )
}

export interface MandateBudgetLimits {
  readonly maxRounds: number
  readonly maxActiveDurationMs: number
  readonly sameErrorThreshold: number
  readonly maxTokens?: number | null
}

export interface MandateBudgetUsage {
  readonly roundsUsed: number
  readonly activeDurationMs: number
  readonly consecutiveSameErrorCount: number
  readonly tokensUsed?: number
}

export type BudgetEvaluation =
  | { readonly exceeded: false }
  | { readonly exceeded: true, readonly reason: 'budget_exhausted' | 'same_error_circuit_breaker', readonly detail: string }

export function evaluateMandateBudget(
  usage: MandateBudgetUsage,
  limits: MandateBudgetLimits,
): BudgetEvaluation {
  if (usage.consecutiveSameErrorCount >= limits.sameErrorThreshold) {
    return {
      exceeded: true,
      reason: 'same_error_circuit_breaker',
      detail: `同类错误连续出现 ${usage.consecutiveSameErrorCount} 次，已触发熔断上限（${limits.sameErrorThreshold}）。`,
    }
  }
  if (usage.roundsUsed >= limits.maxRounds) {
    return {
      exceeded: true,
      reason: 'budget_exhausted',
      detail: `已达到 Mandate 最大轮次预算（${limits.maxRounds} 轮）。`,
    }
  }
  if (usage.activeDurationMs >= limits.maxActiveDurationMs) {
    return {
      exceeded: true,
      reason: 'budget_exhausted',
      detail: `已达到 Mandate 最大活跃时长预算（${limits.maxActiveDurationMs} ms）。`,
    }
  }
  if (
    typeof limits.maxTokens === 'number' &&
    limits.maxTokens > 0 &&
    typeof usage.tokensUsed === 'number' &&
    usage.tokensUsed >= limits.maxTokens
  ) {
    return {
      exceeded: true,
      reason: 'budget_exhausted',
      detail: `已达到 Mandate Token 预算上限（${limits.maxTokens}）。`,
    }
  }
  return { exceeded: false }
}
