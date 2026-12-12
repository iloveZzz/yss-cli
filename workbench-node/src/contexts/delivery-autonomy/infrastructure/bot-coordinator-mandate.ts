import { z } from 'zod'
import {
  applyCrashRecoveryToNodes,
  computeUnlockableProjects,
  isUpstreamSatisfied,
  transitiveDescendants,
  validateCoordinatorDag,
  type CoordinatorChildStatus,
  type CoordinatorDagNode,
} from '../domain/coordinator-state-machine.js'
import { DELIVERY_FROZEN_KIND, type StoredFrozenSnapshot } from '../application/bot-delivery-types.js'
import type { CoordinatorUpstreamFreezeSummary, StoredMandate, StoredMandateCycle } from '../application/bot-mandate-types.js'
import { identifier, opaqueId, WorkbenchError } from '../../../protocol.js'
import { assertMandatorySecurityConstraints, parseSecurityConstraintObject } from '../../../protocol/wire.js'
import type { ScopedVerifierService } from '../../execution-sandbox/index.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'
import type { ImmediateWriteClaim, UnifiedQueueService } from './unified-queue.js'
import { getRoot } from '../../../kernel/app-paths.js'
import type { Workbench } from '../../spec-governance/index.js'

export const COORDINATOR_MANDATE_KIND = 'botCoordinatorMandate'

export interface CoordinatorChildRecord extends CoordinatorDagNode {
  deliveryId: string | null
  activeMandateId?: string | null
  childMandateVersion: number
  allowedPaths: string[]
  requiredVerifiers: string[]
  budget: { maxRounds: number, maxActiveDurationMs: number }
  usedRounds: number
  usedActiveDurationMs: number
  frozenVersionId: string | null
  teamBinding: {
    mode: 'teamBound' | 'localOnly'
    roundId: string | null
    stepId: string | null
    bindingId: string | null
    hasReportPermission: boolean
    hasOriginPermission: boolean
    delegatedBy: string | null
  } | null
  mixedModeNotice: string | null
  waiver: {
    waivedAt: string
    operator: string
    reason: string
    upstreamOids: Record<string, string>
  } | null
  teamReportedUpstreamOids: Record<string, string> | null
  teamUpstreamStaleWarning: string | null
}

export interface CoordinatorMandateRecord {
  id: string
  familyId: string
  version: number
  supersededBy: string | null
  specId: string
  specDigest: string
  status: 'active' | 'completed' | 'suspended' | 'revoking' | 'revoked' | 'superseded'
  suspendedReason: string | null
  globalBudget: {
    maxTotalRounds: number
    maxTotalActiveDurationMs: number
  }
  usedTotalRounds: number
  usedTotalActiveDurationMs: number
  children: CoordinatorChildRecord[]
  createdAt: string
  updatedAt: string
}

const childBudgetShape = {
  maxRounds: z.number().int().min(1).max(20),
  maxActiveDurationMs: z.number().int().min(1000).max(24 * 60 * 60 * 1000),
}

const childTeamBindingShape = {
  mode: z.enum(['teamBound', 'localOnly']),
  roundId: z.string().nullable().optional().default(null),
  stepId: z.string().nullable().optional().default(null),
  bindingId: z.string().nullable().optional().default(null),
  hasReportPermission: z.boolean().default(true),
  hasOriginPermission: z.boolean().default(true),
  delegatedBy: z.string().nullable().optional().default(null),
}

const childSpecShape = {
  projectId: identifier,
  dependsOn: z.array(identifier).default([]),
  deliveryId: opaqueId.nullable().optional().default(null),
  allowedPaths: z.array(z.string().min(1)).min(1),
  requiredVerifiers: z.array(z.string().min(1)).min(1),
  budget: z.object(childBudgetShape),
  teamBinding: z.object(childTeamBindingShape).nullable().optional().default(null),
}

const globalBudgetShape = {
  maxTotalRounds: z.number().int().min(1).max(100),
  maxTotalActiveDurationMs: z.number().int().min(1000).max(72 * 60 * 60 * 1000),
}

const issueCoordinatorShape = {
  specId: identifier,
  specDigest: z.string().min(1).max(128),
  globalBudget: z.object(globalBudgetShape),
  verifierIsolationAvailable: z.boolean().optional().default(true),
  children: z.array(z.object(childSpecShape)),
}

const revisionShape = {
  globalBudget: z.object(globalBudgetShape),
  childBudgetOverrides: z.record(z.string(), z.object(childBudgetShape)).optional().default({}),
}

const freezeSchema = z.object({
  projectId: identifier,
  losslessTreeOid: z.string().min(1).max(128),
  frozenVersionId: z.string().min(1).max(128),
  deliveryId: opaqueId.nullable().optional(),
  activeDurationMs: z.number().int().nonnegative().default(0),
})

const failSchema = z.object({
  projectId: identifier,
  reason: z.string().min(1).max(500),
  activeDurationMs: z.number().int().nonnegative().default(0),
})

const resolveUpstreamShape = {
  projectId: identifier,
  action: z.enum(['rerun', 'waive']),
  reason: z.string().trim().min(1).max(500).optional(),
  operator: z.string().trim().min(1).max(120).optional().default('local-owner'),
}

const teamDriftSchema = z.object({
  kind: z.enum(['spec_digest_changed', 'single_project_drift']),
  projectId: identifier.optional(),
  reason: z.string().min(1).max(300).default('team_goal_drifted'),
})

const revokeShape = {
  projectId: identifier.optional(),
  reason: z.string().max(300).optional(),
}

function parseIssueCoordinatorInput(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkbenchError('INVALID_INPUT', '跨仓 Coordinator Mandate 签发格式无效。', 400)
  }
  const raw = body as Record<string, unknown>
  assertMandatorySecurityConstraints(raw, ['specId', 'specDigest', 'globalBudget', 'children'], '跨仓 Coordinator Mandate 签发')
  if (raw.globalBudget && typeof raw.globalBudget === 'object' && !Array.isArray(raw.globalBudget)) {
    assertMandatorySecurityConstraints(raw.globalBudget as Record<string, unknown>, ['maxTotalRounds', 'maxTotalActiveDurationMs'], '跨仓全局预算约束')
    parseSecurityConstraintObject(globalBudgetShape, raw.globalBudget, '跨仓全局预算约束')
  }
  if (Array.isArray(raw.children)) {
    for (const child of raw.children) {
      if (!child || typeof child !== 'object' || Array.isArray(child)) {
        throw new WorkbenchError('INVALID_INPUT', '跨仓子仓节点格式无效。', 400)
      }
      const c = child as Record<string, unknown>
      assertMandatorySecurityConstraints(c, ['projectId', 'allowedPaths', 'requiredVerifiers', 'budget'], '跨仓子仓授权约束')
      if (c.budget && typeof c.budget === 'object' && !Array.isArray(c.budget)) {
        assertMandatorySecurityConstraints(c.budget as Record<string, unknown>, ['maxRounds', 'maxActiveDurationMs'], '跨仓子仓预算约束')
        parseSecurityConstraintObject(childBudgetShape, c.budget, '跨仓子仓预算约束')
      }
      if (c.teamBinding !== undefined && c.teamBinding !== null) {
        parseSecurityConstraintObject(childTeamBindingShape, c.teamBinding, '跨仓子仓团队绑定约束')
      }
      parseSecurityConstraintObject(childSpecShape, child, '跨仓子仓授权约束')
    }
  }
  return parseSecurityConstraintObject(issueCoordinatorShape, body, '跨仓 Coordinator Mandate 签发')
}

function asCoordinator(row: ModelRow | null): CoordinatorMandateRecord | null {
  if (!row || typeof row.id !== 'string') return null
  return row as unknown as CoordinatorMandateRecord
}

function summarizeParentStatus(record: CoordinatorMandateRecord): CoordinatorMandateRecord['status'] {
  if (record.supersededBy) return 'superseded'
  const statuses = record.children.map(c => c.status)
  if (statuses.some(s => s === 'revoking' || s === 'revoking_paused')) return 'revoking'
  if (statuses.every(s => s === 'revoked' || s === 'frozen' || s === 'frozenWaived') && statuses.some(s => s === 'revoked')) {
    return 'revoked'
  }
  if (statuses.every(isUpstreamSatisfied)) return 'completed'
  if (statuses.some(s => s === 'paused' || s === 'failedOrSuspended' || s === 'upstreamChanged' || s === 'blockedByDependency')) {
    return 'suspended'
  }
  return 'active'
}

export type CoordinatorChildMandateDispatcher = (params: {
  coordinator: CoordinatorMandateRecord
  child: CoordinatorChildRecord
  upstreamFreezeSummaries: CoordinatorUpstreamFreezeSummary[]
}) => Promise<{ mandateId: string }>

export class BotCoordinatorMandateService {
  private readonly activeWriteLocks = new Map<string, string>() // projectId -> coordinatorId
  private readonly activeQueueClaims = new Map<string, ImmediateWriteClaim>() // projectId -> UnifiedQueue exclusive claim
  private queue?: UnifiedQueueService
  private verifiers?: ScopedVerifierService
  private childDispatcher?: CoordinatorChildMandateDispatcher

  constructor(
    private readonly store: WorkbenchStore,
    private readonly workbench: Workbench,
    private readonly onDownstreamTeamQueueInvalidate?: (deliveryId: string, reason: string) => void,
    deps?: {
      queue?: UnifiedQueueService
      verifiers?: ScopedVerifierService
      childDispatcher?: CoordinatorChildMandateDispatcher
    },
  ) {
    this.queue = deps?.queue
    this.verifiers = deps?.verifiers
    this.childDispatcher = deps?.childDispatcher
    this.reconcileAfterRestart()
  }

  setRuntimeIntegrations(deps: {
    queue?: UnifiedQueueService
    verifiers?: ScopedVerifierService
    childDispatcher?: CoordinatorChildMandateDispatcher
  }): void {
    if (deps.queue) this.queue = deps.queue
    if (deps.verifiers) this.verifiers = deps.verifiers
    if (deps.childDispatcher) this.childDispatcher = deps.childDispatcher
  }

  private releaseProjectWriteLock(projectId: string): void {
    this.activeWriteLocks.delete(projectId)
    const claim = this.activeQueueClaims.get(projectId)
    if (claim) {
      this.activeQueueClaims.delete(projectId)
      try { claim.release() } catch {}
    }
  }

  close(): void {
    for (const projectId of [...this.activeQueueClaims.keys()]) {
      this.releaseProjectWriteLock(projectId)
    }
  }

  private allRecords(): CoordinatorMandateRecord[] {
    return this.store.extensionRows(COORDINATOR_MANDATE_KIND)
      .map(asCoordinator)
      .filter((r): r is CoordinatorMandateRecord => r !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  /**
   * FR-03.4 & DDD FR-03.3: Crash recovery forces all non-terminal write nodes to paused
   * and revoking to revoking_paused, while safely backfilling persisted `frozenOid` for
   * child mandates that already settled prior to restart (read-only convergence, zero auto-dispatch).
   */
  reconcileAfterRestart(): void {
    const now = new Date().toISOString()
    for (const rec of this.allRecords()) {
      if (rec.status === 'completed' || rec.status === 'revoked' || rec.status === 'superseded') continue
      let changed = applyCrashRecoveryToNodes(rec.children)
      for (const child of rec.children) {
        if (!child.activeMandateId || child.frozenOid) continue
        const childMandate = this.store.extensionById('botDeliveryMandate', child.activeMandateId)
        if (!childMandate) continue
        const mStatus = typeof childMandate.status === 'string' ? childMandate.status : ''
        if (mStatus !== 'frozen' && mStatus !== 'ready_accept' && mStatus !== 'auto_review') continue
        const directOid = typeof childMandate.frozenOid === 'string' ? childMandate.frozenOid : null
        const latestCycleId = typeof childMandate.latestCycleId === 'string' ? childMandate.latestCycleId : null
        const cycle = latestCycleId ? this.store.extensionById('botDeliveryCycle', latestCycleId) : null
        const cycleOid = typeof cycle?.frozenOid === 'string' ? cycle.frozenOid : null
        const frozenId = typeof cycle?.frozenId === 'string' ? cycle.frozenId : typeof childMandate.frozenId === 'string' ? childMandate.frozenId : null
        const frozenRec = frozenId ? this.store.extensionById('botDeliveryFrozen', frozenId) : null
        const snapOid = typeof frozenRec?.losslessTreeOid === 'string' ? frozenRec.losslessTreeOid : null
        const resolvedOid = directOid ?? cycleOid ?? snapOid
        if (resolvedOid) {
          child.frozenOid = resolvedOid
          if (frozenId) child.frozenVersionId = frozenId
          if (child.status !== 'frozen' && child.status !== 'frozenWaived' && child.status !== 'upstreamChanged') {
            child.status = 'frozen'
          }
          changed = true
        }
      }
      if (changed) {
        rec.status = summarizeParentStatus(rec)
        if (rec.status !== 'completed') {
          rec.suspendedReason = 'restart_paused'
        }
        rec.updatedAt = now
        this.store.saveExtension(COORDINATOR_MANDATE_KIND, rec.id, rec as unknown as ModelRow)
      }
    }
  }

  startupReconcile(): void {
    this.reconcileAfterRestart()
  }

  list(filter?: { specId?: string, includeSuperseded?: boolean }): CoordinatorMandateRecord[] {
    return this.allRecords().filter(rec => {
      if (filter?.specId && rec.specId !== filter.specId) return false
      if (!filter?.includeSuperseded && rec.status === 'superseded') return false
      return true
    })
  }

  get(id: string): CoordinatorMandateRecord {
    const rec = asCoordinator(this.store.extensionById(COORDINATOR_MANDATE_KIND, opaqueId.parse(id)))
    if (!rec) throw new WorkbenchError('NOT_FOUND', '未找到跨仓 Coordinator Mandate。', 404)
    return rec
  }

  /** FR-03.1 & FR-05.1: Validate DAG, project availability, Wave 1 child red lines, and Wave 2 team permissions. */
  async issue(body: unknown): Promise<CoordinatorMandateRecord> {
    const rawObj = body && typeof body === 'object' ? body as Record<string, unknown> : {}
    const input = parseIssueCoordinatorInput(body)
    if (!input.verifierIsolationAvailable) {
      throw new WorkbenchError('NOT_READY', '本机受控验证沙箱能力不可用，按四时点 Fail-Closed 红线拒绝签发。', 409)
    }
    if (this.verifiers && rawObj.verifierIsolationAvailable === undefined) {
      const cap = await this.verifiers.capability()
      if (!cap.ready) {
        throw new WorkbenchError('NOT_READY', cap.reason || '本机受控验证沙箱能力不可用，按四时点 Fail-Closed 红线拒绝签发。', 409)
      }
    }
    const dagError = validateCoordinatorDag(input.children)
    if (dagError) throw new WorkbenchError('INVALID_INPUT', dagError, 400)

    const spec = this.workbench.spec(input.specId)
    if (spec.active !== true) {
      throw new WorkbenchError('CONFLICT', '目标 Spec 已归档或不可用，无法签发跨仓 Mandate。', 409)
    }

    const modeByProject = new Map<string, 'teamBound' | 'localOnly' | null>()
    for (const child of input.children) {
      const project = this.store.find('projects', child.projectId)
      if (!project || project.active !== true) {
        throw new WorkbenchError('CONFLICT', `参与工程 ${child.projectId} 不存在或已归档，拒绝签发。`, 409)
      }
      if (!this.workbench.projectDirectoryStatus(child.projectId).available) {
        throw new WorkbenchError('CONFLICT', `参与工程 ${child.projectId} 本地目录不可用，拒绝签发。`, 409)
      }
      if (child.teamBinding?.mode === 'teamBound') {
        if (!child.teamBinding.hasReportPermission) {
          throw new WorkbenchError('FORBIDDEN', `当前成员缺少工程 ${child.projectId} 的团队 report 权限，禁止借跨仓 Mandate 越权绑定。`, 403)
        }
        if (!child.teamBinding.bindingId) {
          throw new WorkbenchError('CONFLICT', `工程 ${child.projectId} 尚未取得在线团队步骤 bindingId，断线状态下禁止启动团队绑定写入。`, 409)
        }
      }
      modeByProject.set(child.projectId, child.teamBinding?.mode ?? null)
    }

    const now = new Date().toISOString()
    const id = newId()
    const children: CoordinatorChildRecord[] = input.children.map(child => {
      const hasLocalOnlyUpstream = child.teamBinding?.mode === 'teamBound' &&
        child.dependsOn.some(dep => modeByProject.get(dep) === 'localOnly')
      return {
        projectId: child.projectId,
        dependsOn: [...new Set(child.dependsOn)],
        deliveryId: child.deliveryId,
        childMandateVersion: 1,
        status: 'waitingStage',
        wasFrozen: false,
        frozenOid: null,
        frozenVersionId: null,
        waivedUpstreamOids: {},
        suspendedReason: null,
        allowedPaths: child.allowedPaths,
        requiredVerifiers: child.requiredVerifiers,
        budget: child.budget,
        usedRounds: 0,
        usedActiveDurationMs: 0,
        teamBinding: child.teamBinding,
        mixedModeNotice: hasLocalOnlyUpstream ? '上游依赖仓为仅本机演练，未关联团队轮次' : null,
        waiver: null,
        teamReportedUpstreamOids: null,
        teamUpstreamStaleWarning: null,
      }
    })

    const record: CoordinatorMandateRecord = {
      id,
      familyId: id,
      version: 1,
      supersededBy: null,
      specId: input.specId,
      specDigest: input.specDigest,
      status: 'active',
      suspendedReason: null,
      globalBudget: input.globalBudget,
      usedTotalRounds: 0,
      usedTotalActiveDurationMs: 0,
      children,
      createdAt: now,
      updatedAt: now,
    }
    this.store.saveExtension(COORDINATOR_MANDATE_KIND, record.id, record as unknown as ModelRow)
    return record
  }

  /** FR-03.3: Immutable parent revision chain (v1 -> v2) to expand budget while preserving frozen children. */
  issueRevision(parentId: string, body: unknown): CoordinatorMandateRecord {
    const prev = this.get(parentId)
    if (prev.status === 'superseded' || prev.status === 'revoked') {
      throw new WorkbenchError('CONFLICT', `父 Mandate 已处于 ${prev.status}，不可升版。`, 409)
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new WorkbenchError('INVALID_INPUT', '跨仓 Coordinator Mandate 升版格式无效。', 400)
    }
    const rawRev = body as Record<string, unknown>
    assertMandatorySecurityConstraints(rawRev, ['globalBudget'], '跨仓 Coordinator Mandate 升版')
    if (rawRev.globalBudget && typeof rawRev.globalBudget === 'object' && !Array.isArray(rawRev.globalBudget)) {
      parseSecurityConstraintObject(globalBudgetShape, rawRev.globalBudget, '跨仓全局预算约束')
    }
    const input = parseSecurityConstraintObject(revisionShape, body, '跨仓 Coordinator Mandate 升版')
    const now = new Date().toISOString()
    const nextId = newId()
    const nextChildren = prev.children.map(c => {
      const override = input.childBudgetOverrides[c.projectId]
      return {
        ...c,
        ...(override ? { budget: override, childMandateVersion: c.childMandateVersion + 1 } : {}),
        // Preserve already-frozen unchanged children; reopen failed/suspended/paused children ready for stage gate
        status: c.status === 'failedOrSuspended' ? 'waitingStage' as const : c.status,
        suspendedReason: c.status === 'failedOrSuspended' ? null : c.suspendedReason,
      }
    })
    const nextRecord: CoordinatorMandateRecord = {
      ...prev,
      id: nextId,
      version: prev.version + 1,
      supersededBy: null,
      globalBudget: input.globalBudget,
      children: nextChildren,
      status: 'active',
      suspendedReason: null,
      createdAt: now,
      updatedAt: now,
    }
    nextRecord.status = summarizeParentStatus(nextRecord)
    this.store.mutateExtension(() => {
      this.store.writeExtension(COORDINATOR_MANDATE_KIND, prev.id, {
        ...prev,
        status: 'superseded',
        supersededBy: nextId,
        updatedAt: now,
      } as unknown as ModelRow)
      this.store.writeExtension(COORDINATOR_MANDATE_KIND, nextId, nextRecord as unknown as ModelRow)
      return { changed: true, result: { id: nextId } }
    })
    return nextRecord
  }

  /** FR-03.2, FR-03.3 & Iteration FR-01.2: Unified queue exclusive project write lock + atomic global round pre-reservation. */
  async reserveChildRound(parentId: string, projectId: string): Promise<{
    mandate: CoordinatorMandateRecord, child: CoordinatorChildRecord, roundIndex: number,
  }> {
    const targetProject = identifier.parse(projectId)
    let acquiredClaim: ImmediateWriteClaim | null = null
    if (this.queue && !this.activeQueueClaims.has(targetProject)) {
      const proj = this.store.find('projects', targetProject)
      if (proj) {
        const rootPath = getRoot(proj)
        if (rootPath) {
          acquiredClaim = await this.queue.acquireImmediateWrite(rootPath, `跨仓协同子仓写入：${targetProject}`)
        }
      }
    }
    try {
      const result = this.store.mutateExtension(() => {
        const rec = this.get(parentId)
        if (rec.status === 'superseded' || rec.status === 'revoked' || rec.status === 'revoking') {
          throw new WorkbenchError('CONFLICT', `父 Mandate 当前状态（${rec.status}）不允许派发新子轮。`, 409)
        }
        const child = rec.children.find(c => c.projectId === targetProject)
        if (!child) throw new WorkbenchError('NOT_FOUND', `子仓 ${targetProject} 不在当前拓扑中。`, 404)
        if (child.status === 'paused' || child.status === 'revoking' || child.status === 'revoking_paused' || child.status === 'revoked') {
          throw new WorkbenchError('CONFLICT', `子仓 ${targetProject} 当前处于 ${child.status}，禁止启动写入。`, 409)
        }
        if (child.status === 'blockedByDependency' || child.status === 'upstreamChanged') {
          throw new WorkbenchError('CONFLICT', `子仓 ${targetProject} 处于 ${child.status}，须先解除阻塞或处置上游变更。`, 409)
        }
        for (const dep of child.dependsOn) {
          const up = rec.children.find(c => c.projectId === dep)
          if (!up || !isUpstreamSatisfied(up.status)) {
            throw new WorkbenchError('CONFLICT', `上游子仓 ${dep} 尚未达标冻结，下游 ${targetProject} 禁止提前启动。`, 409)
          }
        }
        const holder = this.activeWriteLocks.get(targetProject)
        if (holder && holder !== rec.id) {
          throw new WorkbenchError('LOCKED', `工程 ${targetProject} 已被其他写任务独占锁定。`, 409)
        }
        if (child.status === 'running') {
          throw new WorkbenchError('LOCKED', `工程 ${targetProject} 当前已有在途写入子轮，禁止单仓并发写。`, 409)
        }
        if (rec.usedTotalRounds >= rec.globalBudget.maxTotalRounds) {
          throw new WorkbenchError('CONFLICT', '父 Mandate 全局总轮次预算已耗尽，禁止继续派发子轮。', 409)
        }
        if (rec.usedTotalActiveDurationMs >= rec.globalBudget.maxTotalActiveDurationMs) {
          throw new WorkbenchError('CONFLICT', '父 Mandate 全局累计活跃执行时长预算已耗尽，禁止继续派发子轮。', 409)
        }
        if (child.usedRounds >= child.budget.maxRounds) {
          throw new WorkbenchError('CONFLICT', `子仓 ${targetProject} 轮次预算已耗尽。`, 409)
        }
        if (child.usedActiveDurationMs >= child.budget.maxActiveDurationMs) {
          throw new WorkbenchError('CONFLICT', `子仓 ${targetProject} 活跃时长预算已耗尽。`, 409)
        }
        const now = new Date().toISOString()
        rec.usedTotalRounds += 1
        child.usedRounds += 1
        child.status = 'running'
        child.suspendedReason = null
        rec.status = summarizeParentStatus(rec)
        rec.updatedAt = now
        this.activeWriteLocks.set(targetProject, rec.id)
        this.store.writeExtension(COORDINATOR_MANDATE_KIND, rec.id, rec as unknown as ModelRow)
        return { changed: true, result: { mandate: rec, child, roundIndex: rec.usedTotalRounds } }
      })
      if (acquiredClaim) {
        this.activeQueueClaims.set(targetProject, acquiredClaim)
      }
      return result as unknown as { mandate: CoordinatorMandateRecord, child: CoordinatorChildRecord, roundIndex: number }
    } catch (error) {
      if (acquiredClaim) {
        try { acquiredClaim.release() } catch {}
      }
      throw error
    }
  }

  /** FR-01.2: Automatically dispatch all stage-ready child projects through real Mandate scheduling. */
  async dispatchReadyChildren(parentId: string): Promise<{
    mandate: CoordinatorMandateRecord
    dispatched: Array<{ projectId: string, mandateId: string }>
    skipped: Array<{ projectId: string, reason: string }>
  }> {
    const dispatched: Array<{ projectId: string, mandateId: string }> = []
    const skipped: Array<{ projectId: string, reason: string }> = []
    const rec = this.get(parentId)
    if (rec.status === 'superseded' || rec.status === 'revoked' || rec.status === 'revoking' || rec.status === 'completed') {
      return { mandate: rec, dispatched, skipped }
    }
    const readyProjects = rec.children
      .filter(c => c.status === 'waitingStage')
      .filter(c => c.dependsOn.every(dep => {
        const up = rec.children.find(u => u.projectId === dep)
        return Boolean(up && isUpstreamSatisfied(up.status))
      }))

    for (const child of readyProjects) {
      if (!child.deliveryId || !this.childDispatcher) {
        skipped.push({ projectId: child.projectId, reason: '缺少交付任务绑定或未配置子仓派发器' })
        continue
      }
      try {
        const reserved = await this.reserveChildRound(parentId, child.projectId)
        let remainingContractChars = 8_000
        const upstreamFreezeSummaries: CoordinatorUpstreamFreezeSummary[] = child.dependsOn.map((dep) => {
          const up = reserved.mandate.children.find(u => u.projectId === dep)
          const frozenSnap = up?.frozenVersionId
            ? (this.store.extensionById(DELIVERY_FROZEN_KIND, up.frozenVersionId) as StoredFrozenSnapshot | null)
            : null
          const changedFiles = Array.isArray(frozenSnap?.changes)
            ? frozenSnap.changes.map(c => c.path).slice(0, 32)
            : []
          let contractSummary: string | null = null
          if (frozenSnap && remainingContractChars > 200) {
            const rawExcerpt = typeof frozenSnap.diffText === 'string' && frozenSnap.diffText.trim()
              ? frozenSnap.diffText.trim().slice(0, Math.min(2000, remainingContractChars))
              : (frozenSnap.manualBasis ? String(frozenSnap.manualBasis).slice(0, Math.min(1000, remainingContractChars)) : '')
            if (rawExcerpt) {
              contractSummary = rawExcerpt
              remainingContractChars -= rawExcerpt.length
            }
          }
          return {
            projectId: dep,
            frozenOid: up?.frozenOid ?? null,
            frozenVersionId: up?.frozenVersionId ?? null,
            changedFiles,
            contractSummary,
          }
        })
        this.releaseProjectWriteLock(child.projectId)
        const out = await this.childDispatcher({
          coordinator: reserved.mandate,
          child: reserved.child,
          upstreamFreezeSummaries,
        })
        this.store.mutateExtension(() => {
          const live = this.get(parentId)
          const liveChild = live.children.find(c => c.projectId === child.projectId)
          if (liveChild) {
            liveChild.activeMandateId = out.mandateId
            live.updatedAt = new Date().toISOString()
            this.store.writeExtension(COORDINATOR_MANDATE_KIND, live.id, live as unknown as ModelRow)
          }
          return { changed: true, result: { ok: true } }
        })
        dispatched.push({ projectId: child.projectId, mandateId: out.mandateId })
      } catch (error) {
        this.releaseProjectWriteLock(child.projectId)
        skipped.push({
          projectId: child.projectId,
          reason: error instanceof Error ? error.message : '子仓派发受阻',
        })
      }
    }
    return { mandate: this.get(parentId), dispatched, skipped }
  }

  async syncFromChildMandate(
    mandate: StoredMandate,
    cycle: StoredMandateCycle | null,
    frozenOid?: string | null,
    options?: { readonly dispatchDownstream?: boolean },
  ): Promise<void> {
    const dispatchDownstream = options?.dispatchDownstream ?? true
    for (const rec of this.list({ includeSuperseded: false })) {
      if (rec.status === 'completed' || rec.status === 'revoked') continue
      const child = rec.children.find(c => c.activeMandateId === mandate.id || (!c.activeMandateId && c.deliveryId && c.deliveryId === mandate.deliveryId))
      if (!child || ['revoked', 'revoking', 'revoking_paused'].includes(child.status)) continue
      const elapsed = cycle?.activeElapsedMs ?? 0
      if ((mandate.status === 'frozen' || mandate.status === 'ready_accept') && mandate.frozenId && frozenOid) {
        if (child.frozenVersionId === mandate.frozenId && child.frozenOid === frozenOid) continue
        this.recordChildFrozen(rec.id, { projectId: child.projectId, losslessTreeOid: frozenOid, frozenVersionId: mandate.frozenId, deliveryId: mandate.deliveryId, activeDurationMs: elapsed })
        if (dispatchDownstream) await this.dispatchReadyChildren(rec.id)
      } else if (mandate.status === 'suspended' || mandate.status === 'manual_handoff' || mandate.status === 'terminated') {
        const reason = cycle?.suspendedMessage || mandate.terminatedReason || `子 Mandate 状态：${mandate.status}`
        if (child.status === 'failedOrSuspended' && child.suspendedReason === reason) continue
        this.recordChildFailed(rec.id, { projectId: child.projectId, reason, activeDurationMs: elapsed })
      }
    }
  }

  /** FR-04.1 & FR-04.2: Record child freeze, cascade `upstreamChanged` on re-freeze, and unlock downstream gates. */
  recordChildFrozen(parentId: string, body: unknown): CoordinatorMandateRecord {
    const input = freezeSchema.parse(body)
    return this.store.mutateExtension(() => {
      const rec = this.get(parentId)
      const child = rec.children.find(c => c.projectId === input.projectId)
      if (!child) throw new WorkbenchError('NOT_FOUND', `子仓 ${input.projectId} 不存在。`, 404)
      const previousOid = child.frozenOid
      const isRefreeze = previousOid !== null && previousOid !== input.losslessTreeOid
      const now = new Date().toISOString()

      child.status = 'frozen'
      child.wasFrozen = true
      child.frozenOid = input.losslessTreeOid
      child.frozenVersionId = input.frozenVersionId
      if (input.deliveryId !== undefined) child.deliveryId = input.deliveryId
      child.usedActiveDurationMs += input.activeDurationMs
      rec.usedTotalActiveDurationMs += input.activeDurationMs
      child.suspendedReason = null
      this.releaseProjectWriteLock(child.projectId)

      if (isRefreeze) {
        const descendants = transitiveDescendants(rec.children, child.projectId)
        for (const descId of descendants) {
          const desc = rec.children.find(c => c.projectId === descId)
          if (!desc) continue
          if (desc.status === 'frozen' || desc.status === 'frozenWaived' || desc.status === 'running') {
            desc.status = 'upstreamChanged'
            desc.suspendedReason = `upstream_refrozen:${child.projectId}:${input.losslessTreeOid}`
            this.releaseProjectWriteLock(desc.projectId)
            if (desc.deliveryId && this.onDownstreamTeamQueueInvalidate) {
              this.onDownstreamTeamQueueInvalidate(desc.deliveryId, `上游子仓 ${child.projectId} 已重冻结（${input.losslessTreeOid}），请核对后再上送。`)
            }
            if (desc.teamReportedUpstreamOids) {
              desc.teamUpstreamStaleWarning = `所依上游 ${child.projectId} 已重冻结为 ${input.losslessTreeOid}，当前已报证据基于旧上游 OID。`
            }
          }
        }
      }

      // Unlock any blockedByDependency nodes whose upstreams are now all satisfied
      for (const unlockId of computeUnlockableProjects(rec.children)) {
        const node = rec.children.find(c => c.projectId === unlockId)
        if (node && node.status === 'blockedByDependency') {
          node.status = 'waitingStage'
          node.suspendedReason = null
        }
      }

      rec.status = summarizeParentStatus(rec)
      rec.updatedAt = now
      this.store.writeExtension(COORDINATOR_MANDATE_KIND, rec.id, rec as unknown as ModelRow)
      return { changed: true, result: rec as unknown as ModelRow }
    }) as unknown as CoordinatorMandateRecord
  }

  /** FR-04.1: Partial failure blocks ONLY direct & indirect descendants; independent siblings continue. */
  recordChildFailed(parentId: string, body: unknown): CoordinatorMandateRecord {
    const input = failSchema.parse(body)
    return this.store.mutateExtension(() => {
      const rec = this.get(parentId)
      const child = rec.children.find(c => c.projectId === input.projectId)
      if (!child) throw new WorkbenchError('NOT_FOUND', `子仓 ${input.projectId} 不存在。`, 404)
      const now = new Date().toISOString()
      child.status = 'failedOrSuspended'
      child.suspendedReason = input.reason
      child.usedActiveDurationMs += input.activeDurationMs
      rec.usedTotalActiveDurationMs += input.activeDurationMs
      this.releaseProjectWriteLock(child.projectId)

      for (const descId of transitiveDescendants(rec.children, child.projectId)) {
        const desc = rec.children.find(c => c.projectId === descId)
        if (desc && desc.status === 'waitingStage') {
          desc.status = 'blockedByDependency'
          desc.suspendedReason = `blocked_by:${child.projectId}`
        }
      }
      rec.status = summarizeParentStatus(rec)
      rec.updatedAt = now
      this.store.writeExtension(COORDINATOR_MANDATE_KIND, rec.id, rec as unknown as ModelRow)
      return { changed: true, result: rec as unknown as ModelRow }
    }) as unknown as CoordinatorMandateRecord
  }

  /** FR-03.4 & FR-04.1: Manually resume paused or failed child back to stage gate. */
  resumeChild(parentId: string, projectId: string): CoordinatorMandateRecord {
    const targetProject = identifier.parse(projectId)
    return this.store.mutateExtension(() => {
      const rec = this.get(parentId)
      const child = rec.children.find(c => c.projectId === targetProject)
      if (!child) throw new WorkbenchError('NOT_FOUND', `子仓 ${targetProject} 不存在。`, 404)
      if (child.status === 'revoking_paused' || child.status === 'revoking' || child.status === 'revoked') {
        throw new WorkbenchError('CONFLICT', '已进入撤权或撤权暂停态的子仓严禁复活恢复，仅允许收敛至 revoked。', 409)
      }
      if (child.status !== 'paused' && child.status !== 'failedOrSuspended') {
        throw new WorkbenchError('CONFLICT', `仅 paused 或 failedOrSuspended 状态允许恢复（当前：${child.status}）。`, 409)
      }
      child.status = 'waitingStage'
      child.suspendedReason = null
      rec.status = summarizeParentStatus(rec)
      rec.updatedAt = new Date().toISOString()
      this.store.writeExtension(COORDINATOR_MANDATE_KIND, rec.id, rec as unknown as ModelRow)
      return { changed: true, result: rec as unknown as ModelRow }
    }) as unknown as CoordinatorMandateRecord
  }

  /** FR-04.2: Resolve `upstreamChanged` via top-down rerun or audited waiver (frozen nodes only!). */
  resolveUpstreamChanged(parentId: string, body: unknown): CoordinatorMandateRecord {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new WorkbenchError('INVALID_INPUT', '上游变更处置请求格式无效。', 400)
    }
    assertMandatorySecurityConstraints(body as Record<string, unknown>, ['projectId', 'action'], '上游变更处置')
    const input = parseSecurityConstraintObject(resolveUpstreamShape, body, '上游变更处置')
    return this.store.mutateExtension(() => {
      const rec = this.get(parentId)
      const child = rec.children.find(c => c.projectId === input.projectId)
      if (!child) throw new WorkbenchError('NOT_FOUND', `子仓 ${input.projectId} 不存在。`, 404)
      if (child.status !== 'upstreamChanged') {
        throw new WorkbenchError('CONFLICT', `子仓 ${input.projectId} 当前不处于 upstreamChanged 状态。`, 409)
      }
      // Top-down check: all direct upstreams must be resolved first
      for (const dep of child.dependsOn) {
        const up = rec.children.find(c => c.projectId === dep)
        if (!up || !isUpstreamSatisfied(up.status)) {
          throw new WorkbenchError('CONFLICT', `须按拓扑顺序自上而下处置，上游 ${dep} 尚未完成重跑或豁免。`, 409)
        }
      }
      const now = new Date().toISOString()
      if (input.action === 'waive') {
        if (!child.wasFrozen || !child.frozenOid) {
          throw new WorkbenchError(
            'CONFLICT',
            '未完成冻结的下游子仓严禁经豁免跳过必跑受控验证直接标为 frozenWaived，请选择重跑或继续完成验证。',
            409,
          )
        }
        if (!input.reason) {
          throw new WorkbenchError('INVALID_INPUT', '留痕豁免必须填写明确理由。', 400)
        }
        const upstreamOids: Record<string, string> = {}
        for (const dep of child.dependsOn) {
          const up = rec.children.find(c => c.projectId === dep)
          if (up?.frozenOid) upstreamOids[dep] = up.frozenOid
        }
        child.status = 'frozenWaived'
        child.waivedUpstreamOids = upstreamOids
        child.waiver = {
          waivedAt: now,
          operator: input.operator,
          reason: input.reason,
          upstreamOids,
        }
        child.suspendedReason = null
      } else {
        // Explicit rerun resets stage to waitingStage (must run full verification before freezing again)
        child.status = 'waitingStage'
        child.wasFrozen = false
        child.suspendedReason = null
      }
      rec.status = summarizeParentStatus(rec)
      rec.updatedAt = now
      this.store.writeExtension(COORDINATOR_MANDATE_KIND, rec.id, rec as unknown as ModelRow)
      return { changed: true, result: rec as unknown as ModelRow }
    }) as unknown as CoordinatorMandateRecord
  }

  /** FR-04.2 & FR-05.2: Guard team submission for child (blocks upstreamChanged, localOnly, missing report, delegatedBy origin). */
  validateChildTeamSubmit(parentId: string, projectId: string, options?: { includesControlledArtifacts?: boolean }): {
    allowed: true, upstreamOids: Record<string, string>, mixedModeNotice: string | null,
  } {
    const rec = this.get(parentId)
    const child = rec.children.find(c => c.projectId === identifier.parse(projectId))
    if (!child) throw new WorkbenchError('NOT_FOUND', `子仓 ${projectId} 不存在。`, 404)
    if (child.status === 'upstreamChanged') {
      throw new WorkbenchError('CONFLICT', '当前子仓处于 upstreamChanged 标旧态，禁止直接上送团队；请先重跑或显式留痕豁免。', 409)
    }
    if (!isUpstreamSatisfied(child.status)) {
      throw new WorkbenchError('CONFLICT', `子仓尚未冻结（当前状态：${child.status}），无法上送团队。`, 409)
    }
    if (!child.teamBinding || child.teamBinding.mode === 'localOnly') {
      throw new WorkbenchError('FORBIDDEN', '仅本机演练（localOnly）子仓严禁上送团队轮次。', 403)
    }
    if (!child.teamBinding.hasReportPermission) {
      throw new WorkbenchError('FORBIDDEN', '当前成员缺少该子仓团队 report 权限。', 403)
    }
    if (options?.includesControlledArtifacts && (child.teamBinding.delegatedBy || !child.teamBinding.hasOriginPermission)) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）或缺少 origin 权限的成员严禁上传或读取受控原件。', 403)
    }
    const upstreamOids: Record<string, string> = {}
    for (const dep of child.dependsOn) {
      const up = rec.children.find(c => c.projectId === dep)
      if (up?.frozenOid) upstreamOids[dep] = up.frozenOid
    }
    child.teamReportedUpstreamOids = upstreamOids
    this.store.saveExtension(COORDINATOR_MANDATE_KIND, rec.id, rec as unknown as ModelRow)
    return { allowed: true, upstreamOids, mixedModeNotice: child.mixedModeNotice }
  }

  /** FR-04.3: Handle specDigest drift (suspend entire parent) vs single teamBound project drift. */
  handleTeamDrift(parentId: string, body: unknown): CoordinatorMandateRecord {
    const input = teamDriftSchema.parse(body)
    return this.store.mutateExtension(() => {
      const rec = this.get(parentId)
      const now = new Date().toISOString()
      if (input.kind === 'spec_digest_changed') {
        for (const child of rec.children) {
          if (!isUpstreamSatisfied(child.status) && child.status !== 'revoked') {
            child.status = 'failedOrSuspended'
            child.suspendedReason = 'team_goal_drifted'
            this.releaseProjectWriteLock(child.projectId)
          }
        }
        rec.suspendedReason = 'team_goal_drifted'
      } else {
        if (!input.projectId) throw new WorkbenchError('INVALID_INPUT', '单仓漂移必须指定 projectId。')
        const child = rec.children.find(c => c.projectId === input.projectId)
        if (!child) throw new WorkbenchError('NOT_FOUND', `子仓 ${input.projectId} 不存在。`, 404)
        if (child.teamBinding?.mode === 'teamBound' && !isUpstreamSatisfied(child.status)) {
          child.status = 'failedOrSuspended'
          child.suspendedReason = input.reason
          this.releaseProjectWriteLock(child.projectId)
          for (const descId of transitiveDescendants(rec.children, child.projectId)) {
            const desc = rec.children.find(c => c.projectId === descId)
            if (desc && desc.status === 'waitingStage') {
              desc.status = 'blockedByDependency'
              desc.suspendedReason = `blocked_by:${child.projectId}`
            }
          }
        }
      }
      rec.status = summarizeParentStatus(rec)
      rec.updatedAt = now
      this.store.writeExtension(COORDINATOR_MANDATE_KIND, rec.id, rec as unknown as ModelRow)
      return { changed: true, result: rec as unknown as ModelRow }
    }) as unknown as CoordinatorMandateRecord
  }

  /** FR-04.4: Parent broadcast revoke or single-child revoke via `revoking` closure invariant. */
  revoke(parentId: string, body: unknown, stalled = false): {
    mandate: CoordinatorMandateRecord, stalledNotice: string | null,
  } {
    const input = parseSecurityConstraintObject(revokeShape, body ?? {}, '跨仓 Coordinator Mandate 撤权')
    let stalledNotice: string | null = null
    try {
      const mandate = this.store.mutateExtension(() => {
        const rec = this.get(parentId)
        const now = new Date().toISOString()
        const targets = input.projectId
          ? rec.children.filter(c => c.projectId === input.projectId)
          : rec.children
        if (input.projectId && targets.length === 0) {
          throw new WorkbenchError('NOT_FOUND', `子仓 ${input.projectId} 不存在。`, 404)
        }
        for (const child of targets) {
          if (isUpstreamSatisfied(child.status) || child.status === 'revoked') continue
          if (child.status === 'running') {
            // Keep write lock until confirmChildRevoked proves process closure!
            child.status = 'revoking'
            child.suspendedReason = input.reason ?? 'emergency_revoked'
          } else if (child.status !== 'revoking' && child.status !== 'revoking_paused') {
            child.status = 'revoked'
            child.suspendedReason = input.reason ?? 'emergency_revoked'
          }
        }
        if (input.projectId) {
          for (const descId of transitiveDescendants(rec.children, input.projectId)) {
            const desc = rec.children.find(c => c.projectId === descId)
            if (desc && desc.status === 'waitingStage') {
              desc.status = 'blockedByDependency'
              desc.suspendedReason = `blocked_by_revoked:${input.projectId}`
            }
          }
        }
        rec.status = summarizeParentStatus(rec)
        rec.updatedAt = now
        this.store.writeExtension(COORDINATOR_MANDATE_KIND, rec.id, rec as unknown as ModelRow)
        return { changed: true, result: rec as unknown as ModelRow }
      }) as unknown as CoordinatorMandateRecord
      if (stalled) stalledNotice = '止损已下发并落账；如仍有受阻在途进程，终态待重启核对。'
      return { mandate, stalledNotice }
    } catch (error) {
      if (stalled) {
        stalledNotice = '止损已下发，持久化终态待重启核对。'
        return { mandate: this.get(parentId), stalledNotice }
      }
      throw error
    }
  }

  /** FR-04.4: Finalize `revoking` or `revoking_paused` -> `revoked` and release write lock (never revives). */
  confirmChildRevoked(parentId: string, projectId: string): CoordinatorMandateRecord {
    const targetProject = identifier.parse(projectId)
    return this.store.mutateExtension(() => {
      const rec = this.get(parentId)
      const child = rec.children.find(c => c.projectId === targetProject)
      if (!child) throw new WorkbenchError('NOT_FOUND', `子仓 ${targetProject} 不存在。`, 404)
      if (child.status !== 'revoking' && child.status !== 'revoking_paused') {
        throw new WorkbenchError('CONFLICT', `子仓 ${targetProject} 不处于撤权封闭中（当前：${child.status}）。`, 409)
      }
      child.status = 'revoked'
      this.releaseProjectWriteLock(child.projectId)
      rec.status = summarizeParentStatus(rec)
      rec.updatedAt = new Date().toISOString()
      this.store.writeExtension(COORDINATOR_MANDATE_KIND, rec.id, rec as unknown as ModelRow)
      return { changed: true, result: rec as unknown as ModelRow }
    }) as unknown as CoordinatorMandateRecord
  }

  /** FR-05.1: Expose active non-localOnly child deliveries for Wave 2 `oldCandidates` detection. */
  activeOldCandidates(specId: string): Array<{ coordinatorId: string, projectId: string, deliveryId: string | null }> {
    const out: Array<{ coordinatorId: string, projectId: string, deliveryId: string | null }> = []
    for (const rec of this.list({ specId })) {
      if (rec.status === 'completed' || rec.status === 'revoked') continue
      for (const child of rec.children) {
        if (child.teamBinding?.mode === 'localOnly') continue
        if (child.status !== 'revoked') {
          out.push({ coordinatorId: rec.id, projectId: child.projectId, deliveryId: child.deliveryId })
        }
      }
    }
    return out
  }
}
