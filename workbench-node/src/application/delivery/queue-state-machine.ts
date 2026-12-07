import { WorkbenchError } from '../../protocol.js'

export const QUEUE_STATUSES = [
  'queued',
  'running',
  'paused',
  'suspended',
  'revoking',
  'revoking_paused',
  'manual_handoff',
  'completed',
  'terminated',
] as const

export type QueueState = (typeof QUEUE_STATUSES)[number]

export const TERMINAL_QUEUE_STATUSES: ReadonlySet<QueueState> = new Set([
  'manual_handoff',
  'completed',
  'terminated',
])

export const PROJECT_BLOCKING_QUEUE_STATUSES: ReadonlySet<QueueState> = new Set([
  'running',
  'paused',
  'suspended',
  'revoking',
  'revoking_paused',
])

export const QUEUE_TRANSITIONS: Readonly<Record<QueueState, readonly QueueState[]>> = {
  queued: ['running', 'paused', 'revoking', 'terminated'],
  running: ['paused', 'suspended', 'revoking', 'completed', 'manual_handoff', 'terminated'],
  paused: ['queued', 'running', 'revoking', 'manual_handoff', 'terminated'],
  suspended: ['queued', 'running', 'paused', 'revoking', 'manual_handoff', 'terminated'],
  revoking: ['revoking_paused', 'manual_handoff', 'terminated'],
  revoking_paused: ['terminated'],
  manual_handoff: [],
  completed: [],
  terminated: [],
}

export function canTransitionQueueState(from: QueueState, to: QueueState): boolean {
  if (from === to) return true
  return QUEUE_TRANSITIONS[from].includes(to)
}

export function assertQueueTransition(from: QueueState, to: QueueState): void {
  if (canTransitionQueueState(from, to)) return
  throw new WorkbenchError(
    'CONFLICT',
    `统一队列项不允许从状态 "${from}" 流转到 "${to}"。`,
    409,
    { from, to },
  )
}

/**
 * Determines whether a queue command action is an emergency cancellation/termination control
 * permitted while the service is in `stalled` runtime health (FR-04).
 */
export function isStalledAllowedQueueAction(action: unknown): boolean {
  return action === 'cancel' || action === 'terminate'
}

/**
 * Pure closure guard (Bot Bounded Autonomy FR-05.3 / FR-08.1):
 * A writing queue item paused due to crash/shutdown timeout cannot be resumed or skipped
 * until write closure is explicitly verified.
 */
export function requiresClosureVerification(item: {
  readonly writesProject: boolean
  readonly status: QueueState
  readonly closureVerified: boolean
}): boolean {
  if (!item.writesProject) return false
  if (item.closureVerified) return false
  return item.status === 'paused' || item.status === 'revoking_paused'
}
