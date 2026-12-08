import { WorkbenchError } from '../../../protocol.js'

export const WATCHER_STATUSES = [
  'active',
  'alerted',
  'paused',
  'expired',
  'closed',
] as const

export type WatcherStatus = (typeof WATCHER_STATUSES)[number]

export const TERMINAL_WATCHER_STATUSES: ReadonlySet<WatcherStatus> = new Set([
  'expired',
  'closed',
])

export const WATCHER_TRANSITIONS: Readonly<Record<WatcherStatus, readonly WatcherStatus[]>> = {
  active: ['alerted', 'paused', 'expired', 'closed'],
  alerted: ['active', 'paused', 'expired', 'closed'],
  paused: ['active', 'expired', 'closed'],
  expired: [],
  closed: [],
}

export function isTerminalWatcherStatus(status: WatcherStatus): boolean {
  return TERMINAL_WATCHER_STATUSES.has(status)
}

export function canTransitionWatcherStatus(from: WatcherStatus, to: WatcherStatus): boolean {
  if (from === to) return true
  return WATCHER_TRANSITIONS[from].includes(to)
}

export function assertWatcherTransition(from: WatcherStatus, to: WatcherStatus): void {
  if (canTransitionWatcherStatus(from, to)) return
  throw new WorkbenchError(
    'CONFLICT',
    `盯盘或会话跟进记录不允许从状态 "${from}" 流转到 "${to}"。`,
    409,
    { from, to },
  )
}
