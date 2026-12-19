import {
  globalBudgetShape, revisionShape, freezeSchema, failSchema,
  resolveUpstreamShape, teamDriftSchema, revokeShape, parseIssueCoordinatorInput,
} from './coordinator-input.js'
import {
  applyCrashRecoveryToNodes,
  computeUnlockableProjects,
  isUpstreamSatisfied,
  transitiveDescendants,
  validateCoordinatorDag,
  type CoordinatorChildStatus,
  type CoordinatorDagNode,
} from '../domain/coordinator-state-machine.js'
import { asDeliveryTask, DELIVERY_FROZEN_KIND, DELIVERY_TASK_KIND, frozenDigest, type StoredFrozenSnapshot } from '../application/bot-delivery-types.js'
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
  sharedPaths?: string[]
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
  beforeTeamDrift?: CoordinatorChildStatus
  billedActiveMs?: number
  billedRounds?: number
  bindingDigest?: string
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
  private readonly closure?: import('../application/mandate/mandate-closure.js').MandateClosure
  private readonly capture?: (child: CoordinatorChildRecord) => string
  private readonly assertInputs?: (parent: CoordinatorMandateRecord, child: CoordinatorChildRecord) => void
  private readonly checkChild?: (child: CoordinatorChildRecord) => Promise<void>

  constructor(
    private readonly store: WorkbenchStore,
    private readonly workbench: Workbench,
    private readonly onDownstreamTeamQueueInvalidate?: (deliveryId: string, reason: string) => void,
    deps?: {
      queue?: UnifiedQueueService
      verifiers?: ScopedVerifierService
      childDispatcher?: CoordinatorChildMandateDispatcher
      closure?: import('../application/mandate/mandate-closure.js').MandateClosure
      capture?: (child: CoordinatorChildRecord) => string
      assertInputs?: (parent: CoordinatorMandateRecord, child: CoordinatorChildRecord) => void
      checkChild?: (child: CoordinatorChildRecord) => Promise<void>
    },
  ) {
    this.queue = deps?.queue
    this.verifiers = deps?.verifiers
    this.childDispatcher = deps?.childDispatcher
    this.checkChild = deps?.checkChild
    this.closure = deps?.closure
    this.capture = deps?.capture
    this.assertInputs = deps?.assertInputs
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

  /** Restore only from persisted records. Never auto-dispatch on restart. */
  reconcileAfterRestart(): void {
    const now = new Date().toISOString()
    for (const rec of this.allRecords()) {
      if (rec.status === 'completed' || rec.status === 'revoked' || rec.status === 'superseded') continue
      let changed = applyCrashRecoveryToNodes(rec.children)
      for (const child of rec.children) {
        if (!child.activeMandateId || child.frozenOid || child.status !== 'paused') continue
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
          child.status = 'frozen'
          changed = true
        }
      }
      if (changed) {
        rec.status = summarizeParentStatus(rec)
        if (rec.status !== 'completed') rec.suspendedReason = 'restart_paused'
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

  get(id: string, mode: 'read' | 'control' = 'read'): CoordinatorMandateRecord {
    const rec = asCoordinator(this.store.extensionById(COORDINATOR_MANDATE_KIND, opaqueId.parse(id)))
    if (!rec) throw new WorkbenchError('NOT_FOUND', '未找到跨仓任务。', 404)
    if (mode === 'control' && (rec.supersededBy || rec.status === 'superseded'))
      throw new WorkbenchError('CONFLICT', '该跨仓任务已被新版本替代，只能查阅历史。', 409)
    return rec
  }

  /** FR-03.1 & FR-05.1: Validate DAG, project availability, Wave 1 child red lines, and Wave 2 team permissions. */
  async issue(body: unknown): Promise<CoordinatorMandateRecord> {
    const rawObj = body && typeof body === 'object' ? body as Record<string, unknown> : {}
    const rawChildren = Array.isArray(rawObj.children) ? rawObj.children : []
    const bound = rawChildren.find(row => row && typeof row.deliveryId === 'string')
    const original = bound ? asDeliveryTask(this.store.extensionById(DELIVERY_TASK_KIND, bound.deliveryId)) : null
    const input = parseIssueCoordinatorInput({ ...rawObj, specDigest: rawObj.specDigest ?? original?.source.version })
    if (!input.verifierIsolationAvailable) {
      throw new WorkbenchError('NOT_READY', '本机受控验证沙箱能力不可用，按四时点 Fail-Closed 红线拒绝签发。', 409)
    }
    if (this.verifiers) {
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

    for (const child of input.children) {
      if (child.deliveryId) {
        const task = asDeliveryTask(this.store.extensionById(DELIVERY_TASK_KIND, child.deliveryId))
        if (!task || task.source.specId !== input.specId || task.source.version !== input.specDigest ||
            task.scopes.at(-1)?.implement.projectId !== child.projectId) {
          throw new WorkbenchError('CONFLICT', '原交付工程、版本不匹配或已有跨仓委托。', 409)
        }
      }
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
    }

    const now = new Date().toISOString()
    const id = newId()
    const children: CoordinatorChildRecord[] = input.children.map(child => {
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
        sharedPaths: child.sharedPaths,
        allowedPaths: child.allowedPaths,
        requiredVerifiers: child.requiredVerifiers,
        budget: child.budget,
        usedRounds: 0,
        usedActiveDurationMs: 0,
        teamBinding: child.teamBinding,
        mixedModeNotice: null,
        waiver: null,
        teamReportedUpstreamOids: null,
        teamUpstreamStaleWarning: null,
      }
    })

    for (const child of children) {
      if (child.dependsOn.some(id => !children.find(c => c.projectId === id)?.sharedPaths?.length)) {
        throw new WorkbenchError('CONFLICT', '下游依赖须由上游明确授权共享文件。', 409)
      }
      child.bindingDigest = this.capture?.(child)
      if (child.teamBinding?.mode === 'teamBound' && this.capture) {
        if (!this.checkChild) throw new WorkbenchError('NOT_READY', '无法核实原团队权限。', 409)
        await this.checkChild(child)
      }
    }
    if (this.list().some(p => p.children.some(c => c.deliveryId && children.some(i => i.deliveryId === c.deliveryId)))) {
      throw new WorkbenchError('CONFLICT', '原交付已绑定跨仓委托。', 409)
    }
    for (const child of children) {
      if (child.teamBinding?.mode === 'teamBound' && child.dependsOn.some(id => children.find(c => c.projectId === id)?.teamBinding?.mode !== 'teamBound')) {
        child.mixedModeNotice = '上游依赖仓为仅本机演练，未关联团队轮次'
      }
    }
    const record: CoordinatorMandateRecord = {
      id, familyId: id, version: 1, supersededBy: null, specId: input.specId, specDigest: input.specDigest,
      status: 'active', suspendedReason: null, globalBudget: input.globalBudget,
      usedTotalRounds: 0, usedTotalActiveDurationMs: 0, children, createdAt: now, updatedAt: now,
    }
    this.store.saveExtension(COORDINATOR_MANDATE_KIND, record.id, record as unknown as ModelRow)
    return record
  }

  /** FR-03.3: Immutable parent revision chain (v1 -> v2) to expand budget while preserving frozen children. */
  issueRevision(parentId: string, body: unknown): CoordinatorMandateRecord {
    const prev = this.get(parentId)
    if (prev.status === 'superseded' || prev.status === 'revoked' || prev.status === 'revoking' || prev.children.some(c => c.status === 'running')) {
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

  async verifyChain(parentId: string, projectId: string) {
    const original = this.get(parentId)
    const pending = new Set([projectId])
    for (const id of pending) {
      const node = original.children.find(row => row.projectId === id)
      if (!node) throw new WorkbenchError('CONFLICT', '找不到上游工程。', 409)
      if (this.checkChild) await this.checkChild(node)
      node.dependsOn.forEach(up => pending.add(up))
    }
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
      await this.verifyChain(parentId, targetProject)
      const result = this.store.mutateExtension(() => {
        const rec = this.get(parentId)
        if (rec.status === 'superseded' || rec.status === 'revoked' || rec.status === 'revoking') {
          throw new WorkbenchError('CONFLICT', `父 Mandate 当前状态（${rec.status}）不允许派发新子轮。`, 409)
        }
        const child = rec.children.find(c => c.projectId === targetProject)
        if (!child) throw new WorkbenchError('NOT_FOUND', `子仓 ${targetProject} 不在当前拓扑中。`, 404)
        if (child.status === 'failedOrSuspended' || child.status === 'paused' || child.status === 'revoking' || child.status === 'revoking_paused' || child.status === 'revoked') {
          throw new WorkbenchError('CONFLICT', `子仓 ${targetProject} 当前处于 ${child.status}，禁止启动写入。`, 409)
        }
        if (child.status === 'blockedByDependency' || child.status === 'upstreamChanged') {
          throw new WorkbenchError('CONFLICT', `子仓 ${targetProject} 处于 ${child.status}，须先解除阻塞或处置上游变更。`, 409)
        }
        for (const dep of child.dependsOn) {
          const up = rec.children.find(c => c.projectId === dep)
          if (up?.status !== 'frozen') {
            throw new WorkbenchError('CONFLICT', `上游子仓 ${dep} 尚未达标冻结，下游 ${targetProject} 禁止提前启动。`, 409)
          }
        }
        if (child.dependsOn.length && !this.assertInputs) throw new WorkbenchError('NOT_READY', '上游快照核验未就绪。', 409)
        this.assertInputs?.(rec, child)
        const holder = this.activeWriteLocks.get(targetProject)
        if (holder && holder !== rec.id) {
          throw new WorkbenchError('LOCKED', `工程 ${targetProject} 已被其他写任务独占锁定。`, 409)
        }
        const existing = child.activeMandateId ? this.store.extensionById('botDeliveryMandate', child.activeMandateId) : null
        if (child.activeMandateId && (!existing || !['manual_handoff', 'ready_accept', 'terminated', 'superseded'].includes(String(existing.status)))) {
          throw new WorkbenchError('LOCKED', '原子仓委托尚未结束，须按原队列、候选和剩余额度续办。', 409)
        }
        if (child.status !== 'waitingStage') {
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
        child.billedActiveMs = 0
        child.billedRounds = 1
        child.activeMandateId = null
        child.status = 'running'
        child.suspendedReason = null
        rec.status = summarizeParentStatus(rec)
        rec.updatedAt = now
        this.activeWriteLocks.set(targetProject, rec.id)
        this.store.writeExtension(COORDINATOR_MANDATE_KIND, rec.id, rec as unknown as ModelRow)
        return { changed: true, result: { mandate: rec, child, roundIndex: rec.usedTotalRounds } }
      })
      if (acquiredClaim) this.activeQueueClaims.set(targetProject, acquiredClaim)
      return result as unknown as { mandate: CoordinatorMandateRecord, child: CoordinatorChildRecord, roundIndex: number }
    } catch (error) {
      try { acquiredClaim?.release() } catch {}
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
        return up?.status === 'frozen'
      }))

    for (const child of readyProjects) {
      if (!child.deliveryId || !this.childDispatcher) {
        skipped.push({ projectId: child.projectId, reason: '缺少交付任务绑定或未配置子仓派发器' })
        continue
      }
      try {
        const reserved = await this.reserveChildRound(parentId, child.projectId)
        const upstreamFreezeSummaries = child.dependsOn.map(projectId => {
          const up = reserved.mandate.children.find(u => u.projectId === projectId)!
          return { projectId, frozenOid: up.frozenOid, frozenVersionId: up.frozenVersionId }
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
          if (liveChild && ['running', 'revoking', 'revoking_paused', 'upstreamChanged'].includes(liveChild.status)) {
            liveChild.activeMandateId = out.mandateId
            live.updatedAt = new Date().toISOString()
            this.store.writeExtension(COORDINATOR_MANDATE_KIND, live.id, live as unknown as ModelRow)
          }
          return { changed: true, result: { ok: true } }
        })
        dispatched.push({ projectId: child.projectId, mandateId: out.mandateId })
      } catch (error) {
        if (this.activeWriteLocks.get(child.projectId) === parentId) this.releaseProjectWriteLock(child.projectId)
        const live = this.get(parentId).children.find(row => row.projectId === child.projectId)
        if (live?.status === 'running' && live.usedRounds === child.usedRounds + 1 && !live.activeMandateId) {
          this.recordChildFailed(parentId, { projectId: child.projectId, reason: '派发未完成，请核对原队列和剩余额度。' })
        }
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
      if (!child || mandate.coordinatorId !== rec.id || child.status !== 'running' || child.deliveryId !== mandate.deliveryId ||
          child.dependsOn.some(dep => !mandate.upstreamFreezeSummaries?.some(summary => summary.projectId === dep &&
            rec.children.some(up => up.projectId === dep && up.status === 'frozen' &&
              up.frozenVersionId === summary.frozenVersionId && up.frozenOid === summary.frozenOid)))) continue
      const elapsed = Math.max(0, (cycle?.activeElapsedMs ?? 0) - (child.billedActiveMs ?? 0))
      if ((mandate.status === 'frozen' || mandate.status === 'ready_accept') && mandate.frozenId && frozenOid) {
        if (child.frozenVersionId === mandate.frozenId && child.frozenOid === frozenOid) continue
        this.recordChildFrozen(rec.id, { projectId: child.projectId, losslessTreeOid: frozenOid, frozenVersionId: mandate.frozenId, deliveryId: mandate.deliveryId, activeDurationMs: elapsed })
        if (dispatchDownstream) await this.dispatchReadyChildren(rec.id)
      } else if (mandate.status === 'suspended' || mandate.status === 'manual_handoff' || mandate.status === 'terminated') {
        const reason = cycle?.suspendedMessage || mandate.terminatedReason || `子 Mandate 状态：${mandate.status}`
        this.recordChildFailed(rec.id, { projectId: child.projectId, reason, activeDurationMs: elapsed },
          mandate.status === 'suspended' && cycle?.suspendedCategory === 'team_goal_drifted')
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
      if (!['running', 'frozen', 'frozenWaived'].includes(child.status) || rec.supersededBy ||
          (child.deliveryId && input.deliveryId !== undefined && input.deliveryId !== child.deliveryId) ||
          child.dependsOn.some(id => !rec.children.some(row => row.projectId === id && row.status === 'frozen'))) {
        throw new WorkbenchError('CONFLICT', '原子仓已暂停、改派、撤权或依赖已变，不能推进冻结。', 409)
      }
      if (child.frozenVersionId === input.frozenVersionId && input.losslessTreeOid === child.frozenOid) {
        return { changed: false, result: rec as unknown as ModelRow }
      }
      const deliveryId = child.deliveryId ?? input.deliveryId
      if (!deliveryId || !child.activeMandateId) throw new WorkbenchError('CONFLICT', '缺少已签发的原委托。', 409)
      {
        const task = asDeliveryTask(this.store.extensionById(DELIVERY_TASK_KIND, deliveryId))
        const snapshot = this.store.extensionById(DELIVERY_FROZEN_KIND, input.frozenVersionId) as StoredFrozenSnapshot | null
        const origin = this.store.extensionById('botDeliveryMandate', child.activeMandateId)
        if (!origin || origin.coordinatorId !== parentId || origin.deliveryId !== deliveryId ||
            origin.frozenId !== input.frozenVersionId || !['frozen', 'ready_accept'].includes(String(origin.status)) ||
            !task || !snapshot || snapshot.proofVersion !== 1 || !snapshot.verifierRuns?.length || snapshot.deliveryId !== deliveryId || snapshot.version.id !== input.frozenVersionId ||
            task.freezes.at(-1)?.id !== input.frozenVersionId || task.freezes.at(-1)?.digest !== snapshot.version.digest ||
            snapshot.losslessTreeOid !== input.losslessTreeOid ||
            (task.freezes.at(-1)?.format === 2 && (snapshot.version.format !== 2 || frozenDigest(snapshot) !== snapshot.version.digest)) ||
            ['stopPending', 'canceling', 'canceled'].includes(task.status) ||
            (child.teamBinding?.bindingId && snapshot.teamBindingId !== child.teamBinding.bindingId)) {
          throw new WorkbenchError('CONFLICT', '子仓冻结输入与当前实际交付物不一致。', 409)
        }
      }
      const isRefreeze = child.frozenOid !== null
      const now = new Date().toISOString()

      child.status = 'frozen'
      child.wasFrozen = true
      child.frozenOid = input.losslessTreeOid
      child.frozenVersionId = input.frozenVersionId
      if (input.deliveryId !== undefined) child.deliveryId = input.deliveryId
      child.usedActiveDurationMs += input.activeDurationMs
      child.billedActiveMs = (child.billedActiveMs ?? 0) + input.activeDurationMs
      rec.usedTotalActiveDurationMs += input.activeDurationMs
      child.suspendedReason = null
      this.releaseProjectWriteLock(child.projectId)

      if (isRefreeze) {
        const reason = '上游工程 ' + child.projectId + ' 已重新冻结，请核对实际输入后再上送。'
        if (child.deliveryId) this.onDownstreamTeamQueueInvalidate?.(child.deliveryId, '原交付包已更换，请核对最新冻结版本。')
        this.pauseDownstream(rec, child, reason)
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

  private pauseDownstream(rec: CoordinatorMandateRecord, child: CoordinatorChildRecord, reason: string, transient = false) {
    for (const projectId of transitiveDescendants(rec.children, child.projectId)) {
      const desc = rec.children.find(c => c.projectId === projectId)!
      if (['revoked', 'revoking', 'revoking_paused'].includes(desc.status)) continue
      if (transient) {
        if (desc.status === 'running' || isUpstreamSatisfied(desc.status) || desc.status === 'waitingStage') {
          desc.beforeTeamDrift = desc.status
          desc.status = 'failedOrSuspended'
          desc.suspendedReason = reason
        }
        continue
      }
      // A genuine new package permanently invalidates any earlier temporary scope proof.
      if (desc.beforeTeamDrift && desc.status === 'failedOrSuspended') desc.status = desc.beforeTeamDrift
      delete desc.beforeTeamDrift
      if (desc.activeMandateId || desc.status === 'running' || isUpstreamSatisfied(desc.status) || desc.status === 'upstreamChanged') {
        desc.status = 'upstreamChanged'
        desc.suspendedReason = reason
      } else if (desc.status === 'waitingStage') {
        desc.status = 'blockedByDependency'
        desc.suspendedReason = reason
      }
      if (desc.deliveryId) this.onDownstreamTeamQueueInvalidate?.(desc.deliveryId, reason)
      if (desc.teamReportedUpstreamOids) desc.teamUpstreamStaleWarning = reason
    }
  }

  /** FR-04.1: Partial failure blocks ONLY direct & indirect descendants; independent siblings continue. */
  recordChildFailed(parentId: string, body: unknown, teamDrift = false): CoordinatorMandateRecord {
    const input = failSchema.parse(body)
    return this.store.mutateExtension(() => {
      const rec = this.get(parentId)
      const child = rec.children.find(c => c.projectId === input.projectId)
      if (!child) throw new WorkbenchError('NOT_FOUND', `子仓 ${input.projectId} 不存在。`, 404)
      const now = new Date().toISOString()
      if (child.status !== 'running' || rec.supersededBy) throw new WorkbenchError('CONFLICT', '原子仓没有可登记失败的在途工作。', 409)
      if (teamDrift) child.beforeTeamDrift = child.status
      child.status = 'failedOrSuspended'
      child.suspendedReason = input.reason
      child.billedActiveMs = (child.billedActiveMs ?? 0) + input.activeDurationMs
      child.usedActiveDurationMs += input.activeDurationMs
      rec.usedTotalActiveDurationMs += input.activeDurationMs
      this.releaseProjectWriteLock(child.projectId)

      this.pauseDownstream(rec, child, '上游工程 ' + child.projectId + ' 已暂停，暂缓相关动作。', teamDrift)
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
      const rec = this.get(parentId, 'control')
      const child = rec.children.find(c => c.projectId === targetProject)
      if (!child) throw new WorkbenchError('NOT_FOUND', `子仓 ${targetProject} 不存在。`, 404)
      if (child.status === 'revoking_paused' || child.status === 'revoking' || child.status === 'revoked') {
        throw new WorkbenchError('CONFLICT', '已进入撤权或撤权暂停态的子仓严禁复活恢复，仅允许收敛至 revoked。', 409)
      }
      if (child.status !== 'paused' && child.status !== 'failedOrSuspended') {
        throw new WorkbenchError('CONFLICT', `仅 paused 或 failedOrSuspended 状态允许恢复（当前：${child.status}）。`, 409)
      }
      if (child.beforeTeamDrift) throw new WorkbenchError('CONFLICT', '请先核对原团队目标和依赖，再续办原委托。', 409)
      const existing = child.activeMandateId ? this.store.extensionById('botDeliveryMandate', child.activeMandateId) : null
      child.status = existing && ['paused', 'suspended', 'queued', 'running'].includes(String(existing.status))
        ? 'running' : 'waitingStage'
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
      const rec = this.get(parentId, 'control')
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
      if (child.activeMandateId && (!child.deliveryId || !this.closure?.closed(child.activeMandateId, child.deliveryId))) {
        throw new WorkbenchError('LOCKED', '原委托尚未确认停止，禁止重新派发或豁免。', 409)
      }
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

  /** Digest drift only triggers a comparison. Never accept caller-supplied independence claims. */
  async handleTeamDrift(parentId: string, body: unknown): Promise<CoordinatorMandateRecord> {
    const input = teamDriftSchema.parse(body)
    const original = this.get(parentId)
    const scope = input.kind === 'single_project_drift'
      ? original.children.filter(row => row.projectId === input.projectId) : original.children
    if (!scope.length) throw new WorkbenchError('INVALID_INPUT', '无法定位发生漂移的子仓。')
    const reasons = new Map<string, string>()
    for (const child of scope) {
      if (['revoked', 'revoking', 'revoking_paused'].includes(child.status)) continue
      if (input.kind === 'single_project_drift' && child.teamBinding?.mode !== 'teamBound') continue
      try {
        if (!child.deliveryId || !this.checkChild) throw new Error('缺少原子仓材料或受理依据。')
        await this.checkChild(child)
      } catch (error) {
        reasons.set(child.projectId, error instanceof Error ? error.message : input.reason)
      }
    }
    return this.store.mutateExtension(() => {
      const rec = this.get(parentId)
      if (rec.supersededBy || rec.status === 'revoked' || JSON.stringify(original) !== JSON.stringify(rec)) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '核对期间跨仓委托已变更，须按当前状态重新读取。', 409)
      }
      for (const [projectId, reason] of reasons) {
        const child = rec.children.find(c => c.projectId === projectId)!
        if (['revoked', 'revoking', 'revoking_paused', 'upstreamChanged', 'paused'].includes(child.status)) continue
        if (child.status !== 'failedOrSuspended') child.beforeTeamDrift = child.status
        child.status = 'failedOrSuspended'
        child.suspendedReason = reason
        this.pauseDownstream(rec, child, reason, true)
      }
      // Restore in dependency order. A change of actual upstream version is handled
      // by pauseDownstream(..., false) and can never be cleared by this comparison.
      const checked = new Set(scope.filter(row => !reasons.has(row.projectId)).map(row => row.projectId))
      let restored = true
      while (restored) {
        restored = false
        for (const child of rec.children) {
          if (!checked.has(child.projectId) || child.status !== 'failedOrSuspended' || !child.beforeTeamDrift ||
              child.dependsOn.some(id => !rec.children.some(row => row.projectId === id && isUpstreamSatisfied(row.status)))) continue
          child.status = child.beforeTeamDrift
          delete child.beforeTeamDrift
          child.suspendedReason = null
          restored = true
        }
      }
      rec.status = summarizeParentStatus(rec)
      rec.suspendedReason = reasons.size ? [...reasons.values()][0] : null
      rec.updatedAt = new Date().toISOString()
      this.store.writeExtension(COORDINATOR_MANDATE_KIND, rec.id, rec as unknown as ModelRow)
      return { changed: true, result: rec as unknown as ModelRow }
    }) as unknown as CoordinatorMandateRecord
  }

  async reconcileRevocations(id?: string) {
    if (!this.closure) return
    for (const parent of id ? [this.get(id)] : this.list()) {
      for (const child of parent.children) {
        if (!['revoking', 'revoking_paused', 'upstreamChanged'].includes(child.status) || !child.deliveryId || !child.activeMandateId) continue
        try {
          if (await this.closure.request(child.activeMandateId, child.deliveryId) && child.status !== 'upstreamChanged') {
            this.confirmChildRevoked(parent.id, child.projectId)
          }
        } catch { /* Unverified ownership or live processes retain the fence. */ }
      }
    }
  }

  /** FR-04.4: Parent broadcast revoke or single-child revoke via `revoking` closure invariant. */
  revoke(parentId: string, body: unknown, stalled = false): {
    mandate: CoordinatorMandateRecord, stalledNotice: string | null,
  } {
    const input = parseSecurityConstraintObject(revokeShape, body ?? {}, '跨仓 Coordinator Mandate 撤权')
    let stalledNotice: string | null = null
    try {
      const mandate = this.store.mutateExtension(() => {
        const rec = this.get(parentId, 'control')
        const now = new Date().toISOString()
        const targets = input.projectId
          ? rec.children.filter(c => c.projectId === input.projectId)
          : rec.children
        if (input.projectId && targets.length === 0) {
          throw new WorkbenchError('NOT_FOUND', `子仓 ${input.projectId} 不存在。`, 404)
        }
        for (const child of targets) {
          if (child.status === 'revoked') continue
          if (isUpstreamSatisfied(child.status)) {
            child.status = 'revoked'
            child.suspendedReason = input.reason ?? 'emergency_revoked'
            if (child.deliveryId) this.onDownstreamTeamQueueInvalidate?.(child.deliveryId, '原跨仓授权已撤回。')
            continue
          }
          if (!child.activeMandateId && child.deliveryId && child.usedRounds > 0) {
            const requestId = 'coord_' + rec.id.slice(0, 12) + '_' + child.projectId.slice(0, 12) + '_r' + child.usedRounds
            const item = this.queue?.findByRequestId(requestId)
            if (item?.ref.deliveryId === child.deliveryId) child.activeMandateId = item.ref.mandateId
          }
          if (child.status === 'running' || child.activeMandateId) {
            // Keep write lock until confirmChildRevoked proves process closure!
            if (child.status !== 'revoking_paused') child.status = 'revoking'
            child.suspendedReason = input.reason ?? 'emergency_revoked'
          } else if (child.status !== 'revoking' && child.status !== 'revoking_paused') {
            child.status = 'revoked'
            child.suspendedReason = input.reason ?? 'emergency_revoked'
          }
        }
        if (input.projectId) this.pauseDownstream(rec, targets[0]!, '上游工程授权已撤回，须核对原输入。')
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
      if (child.activeMandateId && (!child.deliveryId || !this.closure?.closed(child.activeMandateId, child.deliveryId))) {
        throw new WorkbenchError('LOCKED', '原子委托或执行进程尚未确认封闭。', 409)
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
