import { retiredDelivery } from '../../../protocol/retired-delivery.js'
import { freezeSchema, failSchema, teamDriftSchema, resolveUpstreamShape, revokeShape } from './coordinator-input.js'
import {
  applyCrashRecoveryToNodes,
  computeUnlockableProjects,
  isUpstreamSatisfied,
  transitiveDescendants, type CoordinatorChildStatus,
  type CoordinatorDagNode
} from '../domain/coordinator-state-machine.js'
import { asDeliveryTask, DELIVERY_FROZEN_KIND, DELIVERY_TASK_KIND, frozenDigest, type StoredFrozenSnapshot } from '../application/bot-delivery-types.js'
import type { CoordinatorUpstreamFreezeSummary, StoredMandate, StoredMandateCycle } from '../application/bot-mandate-types.js'
import { identifier, opaqueId, WorkbenchError } from '../../../protocol.js'
import { assertMandatorySecurityConstraints, parseSecurityConstraintObject } from '../../../protocol/wire.js'
import type { ScopedVerifierService } from '../../execution-sandbox/index.js'
import { type ModelRow, type WorkbenchStore } from '../../../store.js'
import type { ImmediateWriteClaim, UnifiedQueueService } from './unified-queue.js'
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
    return retiredDelivery()
  }

  /** FR-03.3: Immutable parent revision chain (v1 -> v2) to expand budget while preserving frozen children. */
  issueRevision(parentId: string, body: unknown): CoordinatorMandateRecord {
    this.get(parentId, 'control')
    return retiredDelivery()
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
    this.get(parentId, 'control')
    return retiredDelivery()
  }

  /** FR-01.2: Automatically dispatch all stage-ready child projects through real Mandate scheduling. */
  async dispatchReadyChildren(parentId: string): Promise<{
    mandate: CoordinatorMandateRecord
    dispatched: Array<{ projectId: string, mandateId: string }>
    skipped: Array<{ projectId: string, reason: string }>
  }> {
    this.get(parentId, 'control')
    return retiredDelivery()
  }

  async syncFromChildMandate(
    mandate: StoredMandate,
    cycle: StoredMandateCycle | null,
    frozenOid?: string | null,
    options?: { readonly dispatchDownstream?: boolean },
  ): Promise<void> {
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
    this.get(parentId, 'control')
    return retiredDelivery()
  }

  /** FR-04.2: Resolve `upstreamChanged` via top-down rerun or audited waiver (frozen nodes only!). */
  resolveUpstreamChanged(parentId: string, body: unknown): CoordinatorMandateRecord {
    this.get(parentId, 'control')
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new WorkbenchError('INVALID_INPUT', '上游变更处置请求格式无效。', 400)
    }
    assertMandatorySecurityConstraints(body as Record<string, unknown>, ['projectId', 'action'], '上游变更处置')
    parseSecurityConstraintObject(resolveUpstreamShape, body, '上游变更处置')
    return retiredDelivery()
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
