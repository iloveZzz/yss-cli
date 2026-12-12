import { z } from 'zod'
import { archiveReportProjects, type SpecGovernanceRepository, type Workbench } from '../../contexts/spec-governance/index.js'
import { identifier } from '../../protocol.js'
import { lifecycleStages, workStatuses } from '../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../store.js'

const limit = z.string().regex(/^\d{1,9}$/).transform(Number)
const flag = z.enum(['0', '1', 'true', 'false']).transform(value => value === '1' || value === 'true')
const historyCategory = z.enum(['all', 'confirmation', 'question', 'lifecycle', 'spec', 'visit'])
export type HistoryCategory = Exclude<z.infer<typeof historyCategory>, 'all'>

const historyRequest = z.object({
  projectId: identifier.optional(),
  specId: identifier.optional(),
  offset: limit.optional(),
  limit: limit.optional(),
  category: historyCategory.optional(),
  includeVisits: flag.optional(),
  excludeTaskEvents: flag.optional(),
  q: z.string().max(200).optional(),
}).strict()

const LIFECYCLE_CHANGE_FIELDS = new Set(['stage', 'status', 'progress', 'blocker', 'nextAction'])
const STAGE_LABELS: Record<string, string> = {
  unmarked: '未标记', research: '调研', analysis: '分析', spec: '规格',
  prototype: '原型', handoff: '交接', implementation: '实施', verification: '验证', delivery: '交付',
}
const STATUS_LABELS: Record<string, string> = {
  unmarked: '未标记', todo: '待处理', doing: '进行中', blocked: '阻塞', done: '已完成', canceled: '已取消',
  skipped: '已跳过', draft: '草稿', ready: '可确认', confirmed: '已确认',
}

function eventChanges(event: ModelRow): Record<string, { before?: unknown, after?: unknown }> {
  const raw = event.changes
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw as Record<string, { before?: unknown, after?: unknown }>
}

function classifyHistoryEvent(event: ModelRow): HistoryCategory {
  const changes = eventChanges(event)
  const fields = Object.keys(changes)
  if (fields.includes('lastVisitedAt') && fields.every(field => field === 'lastVisitedAt' || field === 'updatedAt')) {
    return 'visit'
  }
  if (fields.includes('artifactDigest') && fields.includes('scope')) {
    return 'confirmation'
  }
  if (fields.includes('questionId')) {
    return 'question'
  }
  if (event.lifecycleStage) {
    return 'lifecycle'
  }
  const isInitialSpec = Boolean(event.specId) && fields.includes('sourcePath') && changes.sourcePath?.before == null
  const isInitialProject = !event.specId && fields.includes('rootPath') && changes.rootPath?.before == null
  if (isInitialSpec || isInitialProject) {
    return 'spec'
  }
  if (fields.some(field => LIFECYCLE_CHANGE_FIELDS.has(field))) {
    return 'lifecycle'
  }
  return 'spec'
}

function appendSearchText(parts: string[], value: unknown): void {
  if (value == null) return
  if (typeof value === 'string') {
    if (!value) return
    parts.push(value)
    if (STAGE_LABELS[value]) parts.push(STAGE_LABELS[value])
    if (STATUS_LABELS[value]) parts.push(STATUS_LABELS[value])
    if (value === 'defer') parts.push('延期')
    if (value === 'answer') parts.push('答复')
    return
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    parts.push(String(value))
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) appendSearchText(parts, item)
    return
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) appendSearchText(parts, item)
  }
}

function matchesHistoryQuery(event: ModelRow, category: HistoryCategory, needle: string): boolean {
  const parts: string[] = []
  if (typeof event.id === 'string') parts.push(event.id)
  if (typeof event.lifecycleStage === 'string') {
    parts.push(event.lifecycleStage)
    if (STAGE_LABELS[event.lifecycleStage]) parts.push(STAGE_LABELS[event.lifecycleStage])
  }
  if (category === 'confirmation') parts.push('确认内容版本与范围', '版本确认')
  else if (category === 'question') parts.push('问题答复', '问题延期')
  else if (category === 'lifecycle') parts.push('阶段进度', '生命周期', '状态')
  else if (category === 'visit') parts.push('访问规格', '访问记录')
  else parts.push('关联主规格', '规格设置', '关联资源')

  const changes = eventChanges(event)
  for (const [field, diff] of Object.entries(changes)) {
    parts.push(field)
    appendSearchText(parts, diff?.before)
    appendSearchText(parts, diff?.after)
  }
  return parts.join('\n').toLowerCase().includes(needle)
}

export function localHistory(store: WorkbenchStore, input: unknown) {
  const {
    projectId,
    specId,
    offset = 0,
    limit: size = 50,
    category = 'all',
    includeVisits = true,
    excludeTaskEvents = false,
    q = '',
  } = historyRequest.parse(input)
  const needle = q.trim().toLowerCase()
  const base: { event: ModelRow, category: HistoryCategory }[] = []
  const counts = { all: 0, confirmation: 0, question: 0, lifecycle: 0, spec: 0, visit: 0 }

  for (const event of store.rows('history')) {
    if (projectId && event.projectId !== projectId) continue
    if (specId && event.specId !== specId) continue
    if (excludeTaskEvents && event.taskId) continue
    const eventCategory = classifyHistoryEvent(event)
    if (needle && !matchesHistoryQuery(event, eventCategory, needle)) continue
    counts[eventCategory]++
    base.push({ event, category: eventCategory })
  }

  counts.all = includeVisits ? base.length : base.length - counts.visit

  const filtered = base
    .filter(entry => {
      if (category !== 'all') return entry.category === category
      return includeVisits || entry.category !== 'visit'
    })
    .map(entry => entry.event)
    .reverse()

  return {
    total: filtered.length,
    items: filtered.slice(offset, offset + Math.max(1, Math.min(size, 200))),
    counts,
  }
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

export function localLifecycle(workbench: Workbench, specGovernance: SpecGovernanceRepository, specId: string) {
  const snapshot = workbench.snapshot(specId)
  const spec = snapshot.specs[0]
  const { history } = specGovernance.readArchiveRecords(specId)
  const owner = String(spec?.record.projectId ?? '')
  const visibility = new Map<string, boolean>()
  const visible = (project: string) => {
    if (!visibility.has(project)) visibility.set(project, specGovernance.archiveProjectVisible(project))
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
