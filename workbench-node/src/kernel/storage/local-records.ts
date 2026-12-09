import { z } from 'zod'
import { archiveProjectVisible, archiveReportProjects, readArchiveRecords } from '../../contexts/spec-governance/index.js'
import { identifier } from '../../protocol.js'
import { lifecycleStages, workStatuses } from '../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../store.js'
import type { Workbench } from '../../contexts/spec-governance/index.js'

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

export function recordedDeliveryLifecycle(store: WorkbenchStore, specId: string, adopted: string) {
  const target = store.extensionById('currentLifecycleGoal', specId)?.goalVersion
  if (typeof target !== 'string') return
  const goals = [...store.extensionRows('lifecycleGoal', '$.specId', specId),
    ...store.extensionRows('lifecycleGoal', '$.goal.specId', specId)]
  const current = goals.find(goal => goal.goalVersion === target)
  if (!current || (current.specDigest ?? (current.goal as ModelRow | undefined)?.specDigest) !== adopted ||
      store.hasExtension('lifecycleGoalCancellation', specId + ':' + target)) return
  const round = store.extensionRows('lifecycleGoalRound', '$.specId', specId).find(row => row.goalVersion === target)
  // A target version is unique to its lifecycle round, including when old records lack a separate ID.
  return { source: 'local', specId, goalVersion: target, ...(typeof round?.roundId === 'string' && { roundId: round.roundId }) }
}

export function localLifecycle(workbench: Workbench, specId: string) {
  const snapshot = workbench.snapshot(specId)
  const spec = snapshot.specs[0]
  const { history } = readArchiveRecords(workbench.store, specId)
  const owner = String(spec?.record.projectId ?? '')
  const visibility = new Map<string, boolean>()
  const visible = (project: string) => {
    if (!visibility.has(project)) visibility.set(project, archiveProjectVisible(workbench, project))
    return visibility.get(project) === true
  }
  const reports = history.reports.filter(report => archiveReportProjects(report, owner).every(visible))
  const reportIds = new Set(reports.map(report => report.id))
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
  return { revision: snapshot.revision, spec, stages, tasks,
    events: snapshot.history.filter(event => event.specId === specId),
    progressHistory: { ...history, reports, lateReports: history.lateReports.filter(entry => reportIds.has(String(entry.reportId))) } }
}
