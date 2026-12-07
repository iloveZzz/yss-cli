import { z } from 'zod'
import { identifier } from './protocol.js'
import { lifecycleStages, workStatuses } from './spec-reads.js'
import type { ModelRow, WorkbenchStore } from './store.js'
import type { Workbench } from './workbench.js'

const limit = z.string().regex(/^\d{1,9}$/).transform(Number)
const historyRequest = z.object({
  projectId: identifier.optional(), specId: identifier.optional(), offset: limit.optional(), limit: limit.optional(),
}).strict()

export function localHistory(store: WorkbenchStore, input: unknown) {
  const { projectId, specId, offset = 0, limit: size = 50 } = historyRequest.parse(input)
  const history = store.rows('history').filter(event => (!projectId || event.projectId === projectId) &&
    (!specId || event.specId === specId))
  return { total: history.length, items: history.reverse().slice(offset, offset + Math.max(1, Math.min(size, 200))) }
}

export function recordedProgress(store: WorkbenchStore, specId: string) {
  const rows = (kind: string, key?: string) => store.extensionRows(kind).filter(record =>
    (key ? (record[key] as ModelRow | undefined)?.specId : record.specId) === specId)
  const goals = rows('lifecycleGoal', 'goal').sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
  return {
    goals, roundIds: Object.fromEntries(rows('lifecycleGoalRound').map(row => [row.goalVersion, row.roundId])),
    reports: rows('progressEvidence', 'report'), overrides: rows('progressOverride', 'value'),
    decisions: [...rows('progressDecision', 'confirmation'), ...rows('automaticProgressDecision', 'confirmation')],
    cancellations: rows('lifecycleGoalCancellation'), reopens: rows('lifecycleGoalReopen'),
    lateReports: rows('historicalProgressReport'),
  }
}

export function localLifecycle(workbench: Workbench, specId: string) {
  const snapshot = workbench.snapshot(specId)
  const tasks = snapshot.tasks.filter(({ record }) => record.specId === specId)
  const stages = lifecycleStages.map(stage => {
    const taskCounts = Object.fromEntries(['total', ...workStatuses].map(status => [status, 0]))
    for (const { record } of tasks) {
      const status = z.enum(workStatuses).safeParse(record.status)
      if (!record.active || record.stage !== stage || !status.success) continue
      taskCounts.total++
      taskCounts[status.data]++
    }
    return { stage, record: snapshot.stageRecords.find(record => record.specId === specId && record.stage === stage) ?? null, taskCounts }
  })
  return { revision: snapshot.revision, spec: snapshot.specs[0], stages, tasks,
    events: snapshot.history.filter(event => event.specId === specId),
    progressHistory: recordedProgress(workbench.store, specId) }
}
