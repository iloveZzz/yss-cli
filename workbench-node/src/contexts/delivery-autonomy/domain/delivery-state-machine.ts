import { WorkbenchError } from '../../../protocol.js'

export const DELIVERY_STATUSES = [
  'draft',
  'review',
  'running',
  'admissionPending',
  'stopPending',
  'canceling',
  'canceled',
  'passed',
  'returned',
] as const

export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number]

export const TERMINAL_DELIVERY_STATUSES: ReadonlySet<DeliveryStatus> = new Set([
  'passed',
  'canceled',
])

export const DELIVERY_TRANSITIONS: Readonly<Record<DeliveryStatus, readonly DeliveryStatus[]>> = {
  draft: ['review', 'admissionPending', 'canceling', 'canceled'],
  review: ['draft', 'admissionPending', 'passed', 'returned', 'canceling', 'canceled'],
  admissionPending: ['running', 'review', 'draft', 'canceling', 'canceled'],
  running: ['review', 'draft', 'stopPending', 'canceling', 'canceled'],
  stopPending: ['review', 'draft', 'canceling', 'canceled'],
  canceling: ['canceled'],
  returned: ['draft', 'review', 'admissionPending', 'canceling', 'canceled'],
  passed: [],
  canceled: [],
}

export function isTerminalDeliveryStatus(status: DeliveryStatus): boolean {
  return TERMINAL_DELIVERY_STATUSES.has(status)
}

export function canTransitionDeliveryStatus(from: DeliveryStatus, to: DeliveryStatus): boolean {
  if (from === to) return true
  return DELIVERY_TRANSITIONS[from].includes(to)
}

export function assertDeliveryTransition(from: DeliveryStatus, to: DeliveryStatus): void {
  if (canTransitionDeliveryStatus(from, to)) return
  throw new WorkbenchError(
    'CONFLICT',
    `交付任务不允许从状态 "${from}" 直接流转到 "${to}"。`,
    409,
    { from, to },
  )
}
