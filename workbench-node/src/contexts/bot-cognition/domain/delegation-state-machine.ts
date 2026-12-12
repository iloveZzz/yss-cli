import { WorkbenchError } from '../../../protocol.js'
import { limitBotPermission, type BotPermission } from '../../../protocol/contracts/bot-access.js'
import {
  DELEGATION_GUARDRAILS_BOUNDS,
  type DelegationFilterBucket,
  type DelegationStatus,
  type WorkbenchDelegationGuardrails,
} from '../../../protocol/contracts/bot-delegation.js'

/**
 * Pure 11-state machine & guardrail domain rules for Multi-Bot Delegation (Stage 1 Spec §4.1, FR-01–FR-09).
 * Zero I/O, zero fs/store/runtime imports (`DOMAIN_PURITY` R6).
 */

export const DELEGATION_NON_TERMINAL_STATUSES: ReadonlySet<DelegationStatus> = new Set([
  'queued',
  'running',
  'waiting_children',
  'waiting_human',
  'canceling',
])

export const DELEGATION_TERMINAL_STATUSES: ReadonlySet<DelegationStatus> = new Set([
  'completed',
  'failed',
  'timed_out',
  'interrupted',
  'canceled',
  'unverifiable',
])

export const DELEGATION_RETRYABLE_STATUSES: ReadonlySet<DelegationStatus> = new Set([
  'failed',
  'timed_out',
  'interrupted',
  'canceled',
])

export const DELEGATION_FOLLOWUP_ALLOWED_STATUSES: ReadonlySet<DelegationStatus> = new Set([
  'completed',
  'failed',
  'timed_out',
  'interrupted',
  'canceled',
])

export const DELEGATION_TRANSITIONS: Readonly<Record<DelegationStatus, readonly DelegationStatus[]>> = {
  queued: ['running', 'unverifiable', 'waiting_children', 'failed', 'canceled', 'timed_out', 'interrupted'],
  running: ['waiting_children', 'waiting_human', 'completed', 'failed', 'timed_out', 'unverifiable', 'canceling', 'canceled', 'interrupted'],
  waiting_children: ['queued', 'unverifiable', 'running', 'failed', 'canceling', 'canceled', 'timed_out', 'interrupted'],
  waiting_human: ['running', 'waiting_children', 'completed', 'failed', 'canceling', 'canceled', 'timed_out', 'interrupted', 'unverifiable'],
  canceling: ['canceled', 'timed_out', 'unverifiable', 'interrupted'],
  unverifiable: ['canceled', 'interrupted'],
  completed: ['queued', 'running'],
  failed: ['queued', 'running'],
  timed_out: ['queued', 'running'],
  interrupted: ['queued', 'running', 'waiting_children'],
  canceled: ['queued', 'running'],
}

export function isDelegationNonTerminal(status: DelegationStatus): boolean {
  return DELEGATION_NON_TERMINAL_STATUSES.has(status)
}

export function isDelegationTerminal(status: DelegationStatus): boolean {
  return DELEGATION_TERMINAL_STATUSES.has(status)
}

export function isDelegationRetryable(status: DelegationStatus): boolean {
  return DELEGATION_RETRYABLE_STATUSES.has(status)
}

export function isDelegationFollowUpAllowed(status: DelegationStatus): boolean {
  return DELEGATION_FOLLOWUP_ALLOWED_STATUSES.has(status)
}

/** Non-terminal OR un-reconciled `unverifiable` blocks archive/deletion (FR-07.3, FR-08.2, FR-08.3). */
export function isDelegationBlockingLifecycle(status: DelegationStatus): boolean {
  return DELEGATION_NON_TERMINAL_STATUSES.has(status) || status === 'unverifiable'
}

export function canTransitionDelegation(from: DelegationStatus, to: DelegationStatus): boolean {
  if (from === to) return true
  return DELEGATION_TRANSITIONS[from].includes(to)
}

export function assertDelegationTransition(from: DelegationStatus, to: DelegationStatus): void {
  if (canTransitionDelegation(from, to)) return
  throw new WorkbenchError(
    'CONFLICT',
    `跨 Bot 委派任务不允许从状态「${from}」流转至「${to}」。`,
    409,
    { from, to },
  )
}

/**
 * FR-01.2: Default full authorization — target Bot runs with its own full configured permission ceiling
 * (never downgraded by caller's own permission) unless caller explicitly requests a stricter cap.
 * Never elevates above `targetCeiling`.
 */
export function resolveDelegationPermission(
  targetCeiling: BotPermission,
  explicitCallerCap?: BotPermission | null,
): BotPermission {
  if (!explicitCallerCap) return targetCeiling
  return limitBotPermission(explicitCallerCap, targetCeiling)
}

/**
 * FR-06: Cycle detection across ancestor chain (`A -> A` and `A -> B -> A` forbidden).
 * Returns the full cycle assistant ID chain if detected, or `null` if acyclic.
 */
export function detectDelegationCycle(
  ancestorAssistantIds: readonly string[],
  callerAssistantId: string,
  targetAssistantId: string,
): string[] | null {
  if (callerAssistantId === targetAssistantId) {
    return [callerAssistantId, targetAssistantId]
  }
  const chain = ancestorAssistantIds.includes(callerAssistantId)
    ? [...ancestorAssistantIds]
    : [...ancestorAssistantIds, callerAssistantId]
  const idx = chain.indexOf(targetAssistantId)
  if (idx >= 0) {
    return [...chain.slice(idx), targetAssistantId]
  }
  return null
}

/**
 * FR-06 & FR-04.2: Validate timeout range [60..3600] and clamp nested child timeout
 * to parent's remaining budget so children never outlive parent deadlines.
 */
export function resolveDelegationTimeoutSec(params: {
  requestedSec?: number
  defaultSec: number
  parentRemainingMs?: number | null
}): number {
  const { min, max } = DELEGATION_GUARDRAILS_BOUNDS.defaultTimeoutSec
  if (params.requestedSec !== undefined) {
    if (!Number.isInteger(params.requestedSec) || params.requestedSec < min || params.requestedSec > max) {
      throw new WorkbenchError(
        'INVALID_INPUT',
        `子任务超时时间必须在 ${min} 秒（1 分钟）至 ${max} 秒（60 分钟）之间。`,
        400,
        { reason: 'DELEGATION_TIMEOUT_OUT_OF_RANGE', min: String(min), max: String(max) },
      )
    }
  }
  const base = params.requestedSec ?? params.defaultSec
  if (typeof params.parentRemainingMs === 'number' && Number.isFinite(params.parentRemainingMs)) {
    const parentRemainingSec = Math.floor(params.parentRemainingMs / 1000)
    if (parentRemainingSec < 5) {
      throw new WorkbenchError(
        'CONFLICT',
        '父级委派任务剩余超时预算不足，无法继续派发深层子任务。',
        409,
        { reason: 'DELEGATION_PARENT_BUDGET_EXHAUSTED' },
      )
    }
    return Math.min(base, parentRemainingSec)
  }
  return base
}

/** Validate workbench-level guardrails constraints (FR-06, §2.1). */
export function assertValidDelegationGuardrails(input: WorkbenchDelegationGuardrails): void {
  const b = DELEGATION_GUARDRAILS_BOUNDS
  if (input.maxDepth < b.maxDepth.min || input.maxDepth > b.maxDepth.max) {
    throw new WorkbenchError('INVALID_INPUT', `最大调用深度必须在 ${b.maxDepth.min}–${b.maxDepth.max} 之间。`, 400)
  }
  if (input.maxConcurrentFanOut < b.maxConcurrentFanOut.min || input.maxConcurrentFanOut > b.maxConcurrentFanOut.max) {
    throw new WorkbenchError('INVALID_INPUT', `单父轮并发扇出上限必须在 ${b.maxConcurrentFanOut.min}–${b.maxConcurrentFanOut.max} 之间。`, 400)
  }
  if (input.maxCumulativeFanOut < b.maxCumulativeFanOut.min || input.maxCumulativeFanOut > b.maxCumulativeFanOut.max) {
    throw new WorkbenchError('INVALID_INPUT', `单父轮累计发起上限必须在 ${b.maxCumulativeFanOut.min}–${b.maxCumulativeFanOut.max} 之间。`, 400)
  }
  if (input.maxCumulativeFanOut < input.maxConcurrentFanOut) {
    throw new WorkbenchError('INVALID_INPUT', '单父轮累计发起上限不能小于并发在途上限。', 400)
  }
  if (input.defaultTimeoutSec < b.defaultTimeoutSec.min || input.defaultTimeoutSec > b.defaultTimeoutSec.max) {
    throw new WorkbenchError('INVALID_INPUT', `默认超时必须在 ${b.defaultTimeoutSec.min}–${b.defaultTimeoutSec.max} 秒之间。`, 400)
  }
}

/** Map all 11 statuses to the 5 overview filter capsules (FR-09.3). */
export function computeDelegationFilterBucket(status: DelegationStatus): Exclude<DelegationFilterBucket, 'all'> {
  switch (status) {
    case 'queued':
    case 'running':
    case 'waiting_children':
    case 'canceling':
      return 'active'
    case 'waiting_human':
      return 'waiting_human'
    case 'completed':
      return 'completed'
    case 'failed':
    case 'timed_out':
    case 'interrupted':
    case 'canceled':
    case 'unverifiable':
      return 'failed_or_interrupted'
  }
}
