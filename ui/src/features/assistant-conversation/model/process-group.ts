import type { JobActivity } from '@/services/workbench-platform'
import { activityFailed, activityRunning } from './job'

export type ConversationProcessKind = 'reasoning' | 'tool' | 'command' | 'files' | 'progress'

export function isProcessActivity(row: JobActivity): boolean {
  return row.kind === 'reasoning'
    || row.kind === 'tool'
    || row.kind === 'command'
    || row.kind === 'files'
    || row.kind === 'progress'
}

export interface ProcessGroupMetrics {
  stepCount: number
  toolCount: number
  reasoningCount: number
  failedCount: number
  runningCount: number
  totalReasoningMs: number
  hasRunningReasoning: boolean
  activeLabel: string
}

export function summarizeProcessRows(rows: readonly JobActivity[], terminal: boolean): ProcessGroupMetrics {
  let toolCount = 0
  let reasoningCount = 0
  let failedCount = 0
  let runningCount = 0
  let totalReasoningMs = 0
  let hasRunningReasoning = false
  let activeLabel = ''

  for (const row of rows) {
    const isRunning = !terminal && (
      row.kind === 'reasoning'
        ? row.status === 'inProgress'
        : activityRunning(row) || row.status === 'pending'
    )
    if (isRunning) runningCount += 1

    if (row.kind === 'reasoning') {
      reasoningCount += 1
      if (isRunning) {
        hasRunningReasoning = true
        activeLabel = '思考中…'
      } else if (typeof row.durationMs === 'number' && Number.isFinite(row.durationMs) && row.durationMs > 0) {
        totalReasoningMs += row.durationMs
      }
    } else {
      toolCount += 1
      if (!isRunning && (row.error || activityFailed(row))) {
        failedCount += 1
      }
      if (isRunning) {
        activeLabel = row.displayPath || row.operation || row.text || '执行步骤中…'
      }
    }
  }

  return {
    stepCount: rows.length,
    toolCount,
    reasoningCount,
    failedCount,
    runningCount,
    totalReasoningMs,
    hasRunningReasoning,
    activeLabel,
  }
}

export type PartitionedConversationItem<T> =
  | {
    kind: 'process-group'
    key: string
    rows: JobActivity[]
    /** True when another assistant message or terminal boundary follows this group. */
    settledByFollowingContent: boolean
  }
  | {
    kind: 'entry'
    key: string
    entry: T
  }

/**
 * Group contiguous reasoning / tool / command / files / progress rows into
 * collapsible process groups. Grouping from the first step keeps the same
 * keyed component and its manual expansion state as more steps arrive.
 */
export function partitionConversationEntries<T>(
  entries: readonly T[],
  inspect: (entry: T) => { key: string; processRow?: JobActivity; settlesProcess?: boolean },
  options: { groupSingleSteps?: boolean } = {},
): PartitionedConversationItem<T>[] {
  const result: PartitionedConversationItem<T>[] = []
  let buffer: Array<{ key: string; entry: T; row: JobActivity }> = []

  const flush = (settledByFollowingContent: boolean) => {
    if (!buffer.length) return
    if (options.groupSingleSteps || buffer.length >= 2) {
      result.push({
        kind: 'process-group',
        key: `process:${buffer[0]!.row.id}`,
        rows: buffer.map(item => item.row),
        settledByFollowingContent,
      })
    } else {
      const single = buffer[0]!
      result.push({ kind: 'entry', key: single.key, entry: single.entry })
    }
    buffer = []
  }

  for (const entry of entries) {
    const info = inspect(entry)
    if (info.processRow && isProcessActivity(info.processRow)) {
      buffer.push({ key: info.key, entry, row: info.processRow })
    } else {
      flush(Boolean(info.settlesProcess))
      result.push({ kind: 'entry', key: info.key, entry })
    }
  }

  flush(false)
  return result
}
