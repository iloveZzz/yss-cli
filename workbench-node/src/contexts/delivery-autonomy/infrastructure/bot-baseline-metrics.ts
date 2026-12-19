import { COORDINATOR_MANDATE_KIND, type CoordinatorMandateRecord } from './bot-coordinator-mandate.js'
import { L1_DRAFT_KIND, type L1DraftRecord } from './bot-l1-draft.js'
import { BOT_MANDATE_CYCLE_KIND, BOT_MANDATE_KIND, type StoredMandate, type StoredMandateCycle } from '../application/bot-mandate-types.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'

export interface BaselineMetricsQuery {
  windowDays?: number | null
  projectId?: string
  allowedProjectIds?: ReadonlySet<string> | null
}

export interface BaselineMetricsSnapshot {
  generatedAt: string
  windowDays: number | null
  projectId: string | null
  mandates: {
    total: number
    completed: number
    runningOrQueued: number
    suspended: number
    revoked: number
    circuitBroken: number
    failureReasons: Array<{ reason: string, count: number }>
    avgHumanInterventions: number | null
    interventionBasis: string
    sampleStatus: 'ready' | 'empty'
    emptyNotice: string | null
  }
  l1Drafts: {
    total: number
    pendingReview: number
    converted: number
    dismissed: number
    stale: number
    adoptionRate: number | null
  }
  coordinatorMandates: {
    total: number
    active: number
    completed: number
    suspended: number
    revoked: number
  }
  cognitiveReviews: {
    total: number
    advisorCount: number
    committeeCount: number
    convergedCount: number
    splitVerdictCount: number
    partialFailedCount: number
    findingsTotal: number
  }
  l1ShadowGate: {
    readyForReview: boolean
    reason: string
  }
}

function asMandate(row: ModelRow): StoredMandate | null {
  return row && typeof row.id === 'string' && typeof row.status === 'string'
    ? row as unknown as StoredMandate
    : null
}

function asCycle(row: ModelRow): StoredMandateCycle | null {
  return row && typeof row.mandateId === 'string'
    ? row as unknown as StoredMandateCycle
    : null
}

function asL1Draft(row: ModelRow): L1DraftRecord | null {
  return row && typeof row.id === 'string' && typeof row.projectId === 'string'
    ? row as unknown as L1DraftRecord
    : null
}

function asCoordinator(row: ModelRow): CoordinatorMandateRecord | null {
  return row && typeof row.id === 'string' && Array.isArray(row.children)
    ? row as unknown as CoordinatorMandateRecord
    : null
}

function withinWindow(iso: unknown, cutoffMs: number | null): boolean {
  if (cutoffMs === null) return true
  if (typeof iso !== 'string' || !iso) return false
  const parsed = Date.parse(iso)
  return Number.isFinite(parsed) && parsed >= cutoffMs
}

/**
 * Local-only read-only productivity baseline metrics aggregator (FR-01.5 / AC-01).
 * Zero external telemetry; strictly filters by caller's project view permissions.
 */
export class BotBaselineMetricsService {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly listCognitiveReviews: () => readonly ModelRow[] = () => [],
  ) {}

  snapshot(query: BaselineMetricsQuery = {}): BaselineMetricsSnapshot {
    const generatedAt = new Date().toISOString()
    const windowDays = query.windowDays === null
      ? null
      : (typeof query.windowDays === 'number' && Number.isFinite(query.windowDays) && query.windowDays > 0
          ? Math.min(365, Math.floor(query.windowDays))
          : 30)
    const cutoffMs = windowDays === null ? null : Date.now() - windowDays * 24 * 60 * 60 * 1000
    const projectFilter = query.projectId || null
    const allowed = query.allowedProjectIds ?? null

    const projectAllowed = (projectId: string | null | undefined): boolean => {
      if (!projectId) return !projectFilter && !allowed
      if (projectFilter && projectId !== projectFilter) return false
      if (allowed && !allowed.has(projectId)) return false
      return true
    }

    const cyclesByMandate = new Map<string, StoredMandateCycle>()
    for (const row of this.store.extensionRows(BOT_MANDATE_CYCLE_KIND)) {
      const cycle = asCycle(row)
      if (cycle) cyclesByMandate.set(cycle.mandateId, cycle)
    }

    const mandates = this.store.extensionRows(BOT_MANDATE_KIND)
      .map(asMandate)
      .filter((m): m is StoredMandate => m !== null)
      .filter(m => projectAllowed(m.implement?.projectId))
      .filter(m => withinWindow(m.issuedAt ?? m.updatedAt, cutoffMs))

    let completed = 0
    let runningOrQueued = 0
    let suspended = 0
    let revoked = 0
    let circuitBroken = 0
    let totalInterventions = 0
    const reasonCounts = new Map<string, number>()

    for (const m of mandates) {
      const cycle = cyclesByMandate.get(m.id)
      if (m.status === 'ready_accept' || m.status === 'frozen' || m.status === 'auto_review') completed += 1
      else if (m.status === 'running' || m.status === 'queued') runningOrQueued += 1
      else if (m.status === 'revoking' || m.status === 'revoking_paused' || m.status === 'terminated') revoked += 1
      else if (m.status === 'suspended' || m.status === 'paused' || m.status === 'manual_handoff') suspended += 1

      const cat = cycle?.suspendedCategory
      if (cat === 'same_error_circuit_breaker') circuitBroken += 1
      if (cat) reasonCounts.set(cat, (reasonCounts.get(cat) ?? 0) + 1)
      else if (m.terminatedReason) reasonCounts.set(m.terminatedReason, (reasonCounts.get(m.terminatedReason) ?? 0) + 1)

      // Suggested baseline formula (FR-01.5): count mid-run suspensions, business Q&As, and v(n+1) revisions
      // (initial issuance and final acceptance tracked separately).
      let interventions = 0
      if (m.revisionNo > 1) interventions += 1
      if (cycle?.pendingQuestion) interventions += 1
      if (Array.isArray(cycle?.escalations)) interventions += cycle.escalations.length
      if (m.status === 'suspended' && interventions === 0) interventions += 1
      totalInterventions += interventions
    }

    const failureReasons = [...reasonCounts.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8)

    const drafts = this.store.extensionRows(L1_DRAFT_KIND)
      .map(asL1Draft)
      .filter((d): d is L1DraftRecord => d !== null && !d.accessHidden)
      .filter(d => projectAllowed(d.projectId))
      .filter(d => withinWindow(d.createdAt, cutoffMs))

    let pendingReview = 0
    let converted = 0
    let dismissed = 0
    let stale = 0
    for (const d of drafts) {
      if (d.status === 'pendingReview') pendingReview += 1
      else if (d.status === 'converted') converted += 1
      else if (d.status === 'dismissed') dismissed += 1
      else if (d.status === 'stale') stale += 1
    }
    const decidedDrafts = converted + dismissed
    const adoptionRate = decidedDrafts > 0 ? Number((converted / decidedDrafts).toFixed(4)) : null

    const coordinators = this.store.extensionRows(COORDINATOR_MANDATE_KIND)
      .map(asCoordinator)
      .filter((c): c is CoordinatorMandateRecord => c !== null && c.status !== 'superseded')
      // Mirror the cross-repository list: access covers every child, a query may match one.
      .filter(c => !allowed || c.children.every(ch => allowed.has(ch.projectId)))
      .filter(c => c.children.some(ch => projectAllowed(ch.projectId)))
      .filter(c => withinWindow(c.createdAt, cutoffMs))

    const reviews = this.listCognitiveReviews()
      .filter(r => r && typeof r.id === 'string' && r.accessHidden !== true)
      .filter(r => projectAllowed(typeof r.projectId === 'string' ? r.projectId : null))
      .filter(r => withinWindow(r.createdAt, cutoffMs))

    let advisorCount = 0
    let committeeCount = 0
    let convergedCount = 0
    let splitVerdictCount = 0
    let partialFailedCount = 0
    let findingsTotal = 0
    for (const r of reviews) {
      if (r.mode === 'advisor') advisorCount += 1
      else if (r.mode === 'committee') committeeCount += 1
      if (r.status === 'converged') convergedCount += 1
      else if (r.status === 'splitVerdict') splitVerdictCount += 1
      else if (r.status === 'partialFailed') partialFailedCount += 1
      const consensus = Array.isArray(r.consensus) ? r.consensus.length : 0
      const disagreements = Array.isArray(r.disagreements) ? r.disagreements.length : 0
      findingsTotal += consensus + disagreements
    }

    const sampleCount = mandates.length
    const readyForShadowReview = sampleCount >= 5 && decidedDrafts >= 3
    return {
      generatedAt,
      windowDays,
      projectId: projectFilter,
      mandates: {
        total: sampleCount,
        completed,
        runningOrQueued,
        suspended,
        revoked,
        circuitBroken,
        failureReasons,
        avgHumanInterventions: sampleCount > 0 ? Number((totalInterventions / sampleCount).toFixed(2)) : null,
        interventionBasis: '计入运行期挂起处置、业务待答与升版 v(n+1) 次数（单列初始签发与最终验收）',
        sampleStatus: sampleCount > 0 ? 'ready' : 'empty',
        emptyNotice: sampleCount > 0 ? null : '暂无样本',
      },
      l1Drafts: {
        total: drafts.length,
        pendingReview,
        converted,
        dismissed,
        stale,
        adoptionRate,
      },
      coordinatorMandates: {
        total: coordinators.length,
        active: coordinators.filter(c => c.status === 'active').length,
        completed: coordinators.filter(c => c.status === 'completed').length,
        suspended: coordinators.filter(c => c.status === 'suspended').length,
        revoked: coordinators.filter(c => c.status === 'revoked' || c.status === 'revoking').length,
      },
      cognitiveReviews: {
        total: reviews.length,
        advisorCount,
        committeeCount,
        convergedCount,
        splitVerdictCount,
        partialFailedCount,
        findingsTotal,
      },
      l1ShadowGate: {
        readyForReview: readyForShadowReview,
        reason: readyForShadowReview
          ? '本机已积累一定 Mandate 与 L1-Draft 样本，可供团队复核是否立项评估 L1-Shadow。'
          : '样本量尚不足（建议至少积累 5 次 Mandate 与 3 次 L1-Draft 决策样本），暂不启动 L1-Shadow 立项。',
      },
    }
  }
}
