import { existsSync } from 'node:fs'
import type { DeliveryTeamBinding, StoredDeliveryTask } from '../../../delivery-autonomy/index.js'
import type { Workbench } from '../../../spec-governance/index.js'
import { WorkbenchError } from '../../../../protocol.js'
import { jobProof, retiredTeamWorkflow } from '../../domain/team-protocol.js'
import { TeamDevice } from '../team-device.js'
import type {
  TeamBridgeDeliveryPort,
  TeamBridgeDeliveryServicePort,
  TeamConsistencyResult,
  TeamOverviewContext,
} from './team-bridge-types.js'

export class BotTeamBridgeService {
  readonly team: TeamDevice

  constructor(
    workbench: Workbench,
    private readonly delivery: TeamBridgeDeliveryServicePort,
    private readonly deliveryPort: TeamBridgeDeliveryPort,
  ) {
    this.team = new TeamDevice(workbench.store.directory)
  }

  async verifyDeliveryManagement(task: StoredDeliveryTask) {
    const b = task.teamBinding
    if (!b?.teamSpecId || !b.projectId || !b.accountId) {
      throw new WorkbenchError('FORBIDDEN', '无法核实原团队账号与工程。', 403)
    }
    const detail = await this.team.detail(b.teamSpecId)
    if (detail.accountId !== b.accountId || detail.value.spec.projectId !== b.projectId ||
        detail.value.spec.id !== b.teamSpecId || !detail.value.permissions.includes('report')) {
      throw new WorkbenchError('FORBIDDEN', '无法核实原工程的作业权限。', 403)
    }
  }

  deliveryQueueBlocker(task: StoredDeliveryTask) {
    const binding = task.teamBinding
    return binding?.projectId && binding.teamSpecId && binding.accountId ? null : '无法核实原团队账号与工程。'
  }

  async resolveTeamBindingForCreate(params: {
    input?: { mode: 'teamBound' | 'localOnly' }
  }): Promise<DeliveryTeamBinding | undefined> {
    if (params.input?.mode === 'teamBound') retiredTeamWorkflow()
    return params.input ? { mode: 'localOnly' } : undefined
  }

  /** Existing Bot jobs retain their original authorization and stop conditions.
   * They never start a new round, report steps or inherit a newer Spec. */
  async checkTeamConsistency(
    task: StoredDeliveryTask,
    options: { allowCachedWhenOffline?: boolean, persistDrift?: boolean, requireOrigin?: boolean } = {},
  ): Promise<TeamConsistencyResult> {
    const b = task.teamBinding
    if (b?.mode !== 'teamBound') return { ok: true, canRebind: false, specDigestChanged: false }
    const deny = (reason: string): TeamConsistencyResult => ({ ok: false, canRebind: false, specDigestChanged: false, reason })
    if (b.bindingState !== 'bound' || ['stopPending', 'canceling', 'canceled', 'passed'].includes(task.status)) {
      return deny('原任务不在执行授权内。')
    }
    if (!b.bindingId || !b.projectId || !b.teamSpecId || !b.roundId || !b.stepId || !b.accountId ||
        !b.goalVersion || !b.roundCandidate || !b.repository || !b.specDigest || !b.lockedItemIds ||
        b.specDigest !== task.source.version) return deny('原作业授权、账号或采用材料不完整。')
    const proof = jobProof({ projectId: b.projectId, specId: b.teamSpecId, bindingId: b.bindingId,
      roundId: b.roundId, accountId: b.accountId, goalVersion: b.goalVersion, candidate: b.roundCandidate,
      repository: b.repository, step: b.stepId, specDigest: b.specDigest, items: b.lockedItemIds })
    let access
    try { access = await this.team.jobAccess(b.projectId, b.teamSpecId, proof) }
    catch (cause) {
      return { ...deny('无法在线核实原作业授权。'), offline: cause instanceof WorkbenchError && cause.status === 503 }
    }
    if (access.accountId !== b.accountId || options.requireOrigin && (!access.value.origin || access.delegatedBy)) {
      return deny('当前账号或原件权限已变化。')
    }
    const scope = task.scopes.at(-1)
    const selected = new Set(b.lockedItemIds)
    const { window } = access.value
    if (!scope || scope.items.some(item => !selected.has(item.id)) ||
        b.lockedItemIds.some(id => !scope.items.some(item => item.id === id)) ||
        window.items.some(id => !selected.has(id))) return deny('原作业的验收范围不一致。')
    const candidate = this.deliveryPort.findDeliveryCandidate(scope.candidateKey)
    if ((candidate && (candidate.deliveryId !== task.id || candidate.key !== scope.candidateKey ||
        candidate.revision !== scope.revision || candidate.gitRoot !== scope.implement.checkout.gitRoot ||
        candidate.baseHead !== (task.handoffOrigin?.baselineHead ?? scope.implement.checkout.expectedHead) ||
        candidate.prefix !== scope.implement.checkout.prefix || !existsSync(candidate.worktree))) ||
        (!candidate && (task.attempts.some(row => row.revision === scope.revision) ||
        task.freezes.some(row => row.revision === scope.revision)))) {
      return deny('原隔离候选与任务修订无法核对。')
    }
    try { this.delivery.readBoundSpec(task, window.items) }
    catch { return deny('无法读取并核实原规格及关联材料。') }
    if (this.delivery.getTaskRecord(task.id).task.version !== task.version) return deny('核对期间原任务已变化。')
    return { ok: true, canRebind: false, specDigestChanged: false, window }
  }

  // Revoking a live execution mandate must still make the original job read-only.
  exitTeamToReadOnly(deliveryId: string) {
    const { task } = this.delivery.getTaskRecord(deliveryId)
    const binding = task.teamBinding
    if (binding?.mode !== 'teamBound') throw new WorkbenchError('CONFLICT', '该任务无团队授权。', 409)
    task.teamBinding = { ...binding, bindingState: 'exitedReadOnly', driftSpecChanged: true }
    task.version += 1
    task.updatedAt = new Date().toISOString()
    this.deliveryPort.saveDeliveryTask(task)
    return { task, binding: task.teamBinding }
  }

  async overviewContext(): Promise<TeamOverviewContext> {
    if (!this.team.configured()) return this.cachedOverviewContext()
    try {
      const { value, readAt } = await this.team.projects()
      return {
        configured: true, accountId: value.accountId, delegatedBy: value.delegatedBy, freshness: 'online', readAt,
        permissionsByProject: new Map(value.items.map(row => [row.id, row.permissions])),
      }
    } catch { return this.cachedOverviewContext() }
  }

  cachedOverviewContext(): TeamOverviewContext {
    return { configured: this.team.configured(), accountId: null, freshness: 'unavailable', readAt: null, permissionsByProject: new Map() }
  }
}
