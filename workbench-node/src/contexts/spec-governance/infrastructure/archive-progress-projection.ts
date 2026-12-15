import { lifecycleStages, sha256 } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import {
  compareArchiveRecords,
  readArchiveRecords,
  type ArchiveDecision,
  type ArchiveGoal,
  type ArchiveProgress,
  type ArchiveRecords,
  type ArchiveStage,
  type ArchiveValidity,
} from './progress-archive-records.js'

export interface ProjectedProgressSummary {
  sourceKind: 'team' | 'archive'
  goalVersion: string
  primaryStage: ArchiveStage | 'unmarked'
  status: 'unmarked' | 'todo' | 'doing' | 'blocked' | 'done' | 'canceled'
  validity: ArchiveValidity
  attention: string[]
  summary: string
  blocker: string
  nextAction: string
  lastVerifiedAt?: string | null
  evidenceDigest: string
  hasOverride: boolean
  materialReview: boolean
  activeStages: ArchiveStage[]
  lastDelivery?: { recordedAt: string, origin?: 'manual' | 'automatic' }
  stages: Array<{ stage: ArchiveStage, progress: ArchiveProgress }>
  acceptance?: { total: number | null, passed: number, items: unknown[] }
  teamFreshness?: 'online' | 'cached'
  teamReadAt?: string
  roundId?: string
  toSign?: string[]
  pending?: number
}

export type LocalArchiveProjectionResult =
  | { kind: 'missing' }
  | { kind: 'corrupt', reason: string }
  | { kind: 'projected', progress: ProjectedProgressSummary }

const statusLabels: Record<ProjectedProgressSummary['status'], string> = {
  unmarked: '未标记',
  todo: '待办',
  doing: '进行中',
  blocked: '已阻塞',
  done: '已完成',
  canceled: '已取消',
}

const completeProgress = (value: ArchiveProgress) => value === 'done' || value === 'skipped'

function hasRawLifecycleGoal(store: WorkbenchStore, specId: string): boolean {
  if (store.extensionById('currentLifecycleGoal', specId) !== null) return true
  return store.extensionRows('lifecycleGoal').some(row =>
    row.specId === specId || (row.goal as ModelRow | undefined)?.specId === specId)
}

function inRound(records: ArchiveRecords, goal: ArchiveGoal, version: string): boolean {
  if (version === goal.goalVersion) return true
  const currentRound = records.roundIds[goal.goalVersion]
  return Boolean(currentRound && records.roundIds[version] === currentRound)
}

function latestManualDelivery(records: ArchiveRecords, goal: ArchiveGoal): ArchiveDecision | undefined {
  return records.decisions.findLast(item =>
    item.origin === 'manual' && item.stage === 'delivery' &&
    item.goalVersion === goal.goalVersion && item.scope === goal.scope)
}

function latestAutomaticDelivery(records: ArchiveRecords, goal: ArchiveGoal): ArchiveDecision | undefined {
  return records.decisions.findLast(item =>
    item.origin === 'automatic' && item.stage === 'delivery' &&
    item.decision === 'confirm' && inRound(records, goal, item.goalVersion))
}

function stageProgressFor(records: ArchiveRecords, goal: ArchiveGoal, stage: ArchiveStage): {
  progress: ArchiveProgress
  validity: ArchiveValidity
  blocker: string
  nextAction: string
  hasOverride: boolean
} {
  const scope = goal.stages.find(item => item.stage === stage)
  if (scope?.applicable !== true && (stage !== 'delivery' || goal.target.kind === 'local')) {
    return { progress: 'skipped', validity: scope ? 'current' : 'unverified', blocker: '', nextAction: '', hasOverride: false }
  }
  const stageReports = records.reports
    .filter(item => item.stage === stage && item.targetedReview == null &&
      !item.id.startsWith('activity:') && !records.late.has(item.id) && inRound(records, goal, item.goalVersion))
    .sort((a, b) => Number(a.goalVersion === goal.goalVersion) - Number(b.goalVersion === goal.goalVersion) || compareArchiveRecords(a, b))
  const latest = stageReports.at(-1)
  let progress: ArchiveProgress = latest?.progress ?? 'unmarked'
  let validity: ArchiveValidity = latest?.validity ?? 'unverified'
  let blocker = latest?.blocker ?? ''
  let nextAction = latest?.nextAction ?? ''
  let hasOverride = false

  const override = records.overrides.findLast(item =>
    item.goalVersion === goal.goalVersion && item.stage === stage && item.clearedAt == null)
  if (override) {
    hasOverride = true
    progress = override.progress
    if (override.progress === 'skipped' && validity === 'unverified') validity = 'current'
  }

  const reject = records.decisions.findLast(item =>
    item.stage === stage && item.origin === 'manual' && item.decision === 'reject' &&
    !item.acceptanceRefs.length && inRound(records, goal, item.goalVersion))
  if (reject && stage !== 'delivery') {
    progress = 'blocked'
    validity = 'needsReview'
    blocker = blocker || '该阶段存在人工退回决定'
  }

  return { progress, validity, blocker, nextAction, hasOverride }
}

/**
 * Synchronous, revision-cacheable local archive summary for overview/list/detail projection (FR-03).
 * Preserves the FR-04 invariant: manually accepted completed archives remain `done` + `current`
 * even after later unrelated repository commits.
 */
export function projectLocalArchiveSummary(store: WorkbenchStore, specId: string): LocalArchiveProjectionResult {
  let records: ArchiveRecords
  try {
    records = readArchiveRecords(store, specId)
  } catch {
    return { kind: 'corrupt', reason: '本地历史归档记录损坏，待核实。' }
  }
  const goal = records.current
  if (!goal) {
    if (hasRawLifecycleGoal(store, specId)) {
      return { kind: 'corrupt', reason: '本地历史归档目标格式无法解析，待核实。' }
    }
    return { kind: 'missing' }
  }

  const canceled = records.canceled.has(goal.goalVersion)
  const manualDelivery = latestManualDelivery(records, goal)
  const autoDelivery = latestAutomaticDelivery(records, goal)
  const pendingTarget = goal.target.kind === 'pending'

  const syncProjection = store.extensionRows('lifecycleSyncProjection', '$.specId', specId)[0]
  const syncConflicts = (Array.isArray(syncProjection?.conflicts) ? syncProjection.conflicts : []) as Array<{
    goalVersion?: string, scope?: string, stage?: ArchiveStage
  }>
  const hasSyncConflict = syncConflicts.some(item => item.goalVersion === goal.goalVersion && item.scope === goal.scope)

  const stages = lifecycleStages.map(stage => {
    const info = stageProgressFor(records, goal, stage)
    return { stage, ...info }
  })

  const scoped = stages.filter(item => {
    const def = goal.stages.find(s => s.stage === item.stage)
    return def?.applicable === true || item.stage === 'delivery'
  })

  const hasOverride = stages.some(item => item.hasOverride)
  const hasIncompleteOverride = records.overrides.some(item =>
    item.goalVersion === goal.goalVersion && item.clearedAt == null && !completeProgress(item.progress))

  let status: ProjectedProgressSummary['status']
  let validity: ArchiveValidity = 'current'
  let blocker = scoped.find(item => item.progress === 'blocked')?.blocker ?? ''
  let nextAction = ''
  let lastDelivery: ProjectedProgressSummary['lastDelivery']

  if (canceled) {
    status = 'canceled'
    validity = 'current'
  } else if (hasSyncConflict) {
    status = 'blocked'
    validity = 'needsReview'
    blocker = blocker || '生命周期同步决定待处理'
  } else if (manualDelivery?.decision === 'confirm' && !hasIncompleteOverride && !pendingTarget) {
    // FR-03 & 《Spec 生命周期管理》FR-04 invariant: manual delivery acceptance stays done/current.
    status = 'done'
    validity = 'current'
    lastDelivery = { recordedAt: manualDelivery.recordedAt, origin: 'manual' }
  } else if (manualDelivery?.decision === 'reject') {
    status = 'blocked'
    validity = 'needsReview'
    blocker = blocker || '历史交付阶段存在人工退回决定'
  } else if (autoDelivery && !hasIncompleteOverride && !pendingTarget && scoped.every(item => completeProgress(item.progress))) {
    status = 'done'
    validity = scoped.some(item => item.validity !== 'current') ? 'unverified' : 'current'
    lastDelivery = { recordedAt: autoDelivery.recordedAt, origin: 'automatic' }
  } else if (scoped.some(item => item.progress === 'doing')) {
    // Match progress-archive.ts priority: doing before blocked
    status = 'doing'
    validity = scoped.some(item => item.validity === 'needsReview')
      ? 'needsReview'
      : scoped.some(item => item.progress !== 'unmarked' && item.validity === 'unverified') ? 'unverified' : 'current'
  } else if (scoped.some(item => item.progress === 'blocked')) {
    status = 'blocked'
    validity = scoped.some(item => item.validity === 'needsReview') ? 'needsReview' : 'current'
  } else if (scoped.some(item => item.progress === 'done')) {
    // Only count 'done' (not 'skipped') as partially started 'doing'
    status = 'doing'
    validity = scoped.some(item => item.validity === 'needsReview') ? 'needsReview' : 'current'
  } else {
    status = 'todo'
    validity = 'current'
  }

  const primary = status === 'done' || status === 'canceled'
    ? 'delivery'
    : (scoped.find(item => !completeProgress(item.progress))?.stage ?? 'delivery')
  const activeStages = scoped
    .filter(item => item.progress === 'doing' || item.progress === 'blocked')
    .map(item => item.stage)
  if (!activeStages.length && primary) activeStages.push(primary)

  nextAction = status === 'done' || status === 'canceled'
    ? ''
    : (pendingTarget ? '明确本轮完成终点，已授权步骤可以继续' : (scoped.find(item => item.stage === primary)?.nextAction ?? ''))

  const summary = `历史归档 · ${statusLabels[status]}`
  const attention: string[] = []
  if (validity === 'needsReview') attention.push('needsReview')
  else if (validity === 'unverified' && status !== 'done' && status !== 'canceled' && status !== 'todo') attention.push('unverified')
  if (pendingTarget && status !== 'canceled' && !attention.includes('unverified')) attention.push('unverified')

  const core = {
    sourceKind: 'archive' as const,
    goalVersion: goal.goalVersion,
    primaryStage: primary,
    status,
    validity,
    attention,
    summary,
    blocker,
    nextAction,
    lastVerifiedAt: lastDelivery?.recordedAt ?? records.reports.at(-1)?.recordedAt ?? goal.createdAt,
    hasOverride,
    materialReview: false,
    activeStages,
    ...(lastDelivery ? { lastDelivery } : {}),
    stages: stages.map(({ stage, progress }) => ({ stage, progress })),
  }

  return {
    kind: 'projected',
    progress: {
      ...core,
      evidenceDigest: sha256(JSON.stringify(core)),
    },
  }
}
