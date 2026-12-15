import type {
  DeliveryHandoffOrigin,
  DeliveryReturnedOrigin,
  DeliveryTeamBinding,
  StoredDeliveryTask,
  StoredFrozenSnapshot,
} from '../../../delivery-autonomy/index.js'
import type { DeliveryCandidate } from '../../../execution-sandbox/index.js'
import { getRoot, type Workbench } from '../../../spec-governance/index.js'
import { WorkbenchError } from '../../../../protocol.js'
import { newId, type WorkbenchStore } from '../../../../store.js'
import type { ManagedArtifactRef } from '../../domain/team-protocol.js'
import { command } from '../../infrastructure/forge.js'
import { teamRepositoryIdentity } from '../../infrastructure/repository-sources.js'
import { TeamDevice, type Pending } from '../team-device.js'
import type { ActiveDeliveryCandidate } from '../team-local-source.js'
import type {
  TeamBridgeDeliveryPort,
  TeamBridgeDeliveryServicePort,
  TeamBridgeL1DraftSink,
  TeamConsistencyResult,
  TeamOverviewContext,
  TeamReportDraftPreview,
  TeamRoundView,
  TeamSpecDetailView,
} from './team-bridge-types.js'
import { buildCachedTeamOverviewContext, buildTeamOverviewContext, initCrossMemberHandoff } from './team-handoff.js'
import {
  draftFromTeamReturn,
  previewTeamReportDraft,
  submitTeamReportDraft,
  type TeamReportDraftContext,
} from './team-report-draft.js'

export class BotTeamBridgeService {
  readonly team: TeamDevice
  private readonly deliveryPort: TeamBridgeDeliveryPort
  private l1DraftSink?: TeamBridgeL1DraftSink

  constructor(
    private readonly workbench: Workbench,
    private readonly delivery: TeamBridgeDeliveryServicePort,
    private readonly onChanged?: () => void,
    l1DraftSink?: TeamBridgeL1DraftSink,
    deliveryPort?: TeamBridgeDeliveryPort,
  ) {
    this.team = new TeamDevice(workbench.store.directory)
    this.l1DraftSink = l1DraftSink
    if (!deliveryPort) throw new Error('TeamBridgeDeliveryPort must be injected into BotTeamBridgeService')
    this.deliveryPort = deliveryPort
  }

  private get store(): WorkbenchStore {
    return this.workbench.store
  }

  private reportDraftContext(): TeamReportDraftContext {
    return {
      workbench: this.workbench,
      store: this.store,
      team: this.team,
      delivery: this.delivery,
      deliveryPort: this.deliveryPort,
      l1DraftSink: this.l1DraftSink,
      onChanged: this.onChanged,
    }
  }

  listActiveDeliveryCandidatesForSpec(specId: string): ActiveDeliveryCandidate[] {
    return this.delivery.listActiveTeamCandidatesForSpec(specId)
  }

  private async projectRepositoryIdentity(projectId: string): Promise<string> {
    const project = this.workbench.project(projectId)
    const root = getRoot(project)
    const out = await command('git', ['-C', root, 'remote', 'get-url', '--all', 'origin'], AbortSignal.timeout(8000))
    if (out.code !== 0) {
      throw new WorkbenchError('RECOVERY_REQUIRED', `无法核对本地工程 ${projectId} 的 Git origin 仓库身份。`, 409)
    }
    const repos = [...new Set(out.stdout.trim().split('\n').filter(Boolean).map(teamRepositoryIdentity).filter(Boolean))]
    if (repos.length !== 1 || !repos[0]) {
      throw new WorkbenchError('RECOVERY_REQUIRED', `本地工程 ${projectId} 的 Git origin 仓库身份无法唯一核实。`, 409)
    }
    return repos[0]
  }

  /**
   * Resolve and validate Team Step Binding during Bot Delivery creation (FR-01 / AC-01).
   */
  async resolveTeamBindingForCreate(params: {
    deliveryId: string
    specId: string
    specDigest: string
    implementProjectId: string
    selectedItems: readonly string[]
    input?: {
      mode: 'teamBound' | 'localOnly'
      projectId?: string
      teamSpecId?: string
      roundId?: string
      goalVersion?: string
      stepId?: string
      offlineDraft?: boolean
    }
  }): Promise<DeliveryTeamBinding | undefined> {
    if (!params.input) return undefined
    if (params.input.mode === 'localOnly') {
      return { mode: 'localOnly' }
    }
    const { projectId, teamSpecId, roundId, stepId, offlineDraft } = params.input
    if (!projectId || !teamSpecId || !roundId || !stepId) {
      throw new WorkbenchError('INVALID_INPUT', '绑定团队步骤时必须指定 projectId、teamSpecId、roundId 与 stepId。')
    }
    if (!this.team.configured()) {
      throw new WorkbenchError('NOT_READY', '当前设备尚未配置团队服务，无法绑定团队步骤。', 501)
    }

    const detailRes = await this.team.detail(teamSpecId, roundId) as unknown as {
      value: TeamSpecDetailView, freshness: 'online' | 'cached', readAt: string, accountId: string
    }

    const detail = detailRes.value
    const round = detail.round
    if (!round || !round.active || detail.spec.projectId !== projectId) {
      throw new WorkbenchError('CONFLICT', '目标团队轮次不存在、已结束或与项目不匹配。', 409)
    }
    if (!detail.permissions.includes('report')) {
      throw new WorkbenchError('FORBIDDEN', '当前团队账号没有该项目的上报授权（report）。', 403)
    }
    const goal = round.goal.value
    if (params.input.goalVersion && params.input.goalVersion !== round.goal.version) {
      throw new WorkbenchError('CONFLICT', '团队目标版本已变化，请刷新后重新选择步骤。', 409)
    }
    if (goal.specDigest !== params.specDigest) {
      throw new WorkbenchError('CONFLICT', '本机采用 Spec 摘要与团队轮次锁定 specDigest 不一致，请先核对版本。', 409)
    }
    const step = goal.steps.find(s => s.id === stepId)
    if (!step) {
      throw new WorkbenchError('CONFLICT', `团队轮次中不存在步骤 ${stepId}。`, 409)
    }
    if (step.assignee && step.assignee !== detailRes.accountId) {
      throw new WorkbenchError('FORBIDDEN', `步骤 ${stepId} 已指派给 ${step.assignee}，当前账号无权绑定。`, 403)
    }
    const stepProgress = round.progress.steps.find(s => s.id === stepId)
    if (stepProgress?.state === 'ownershipPending') {
      throw new WorkbenchError('CONFLICT', `步骤 ${stepId} 当前处于「归属待核对」暂停态，不可绑定。`, 409)
    }

    const localRepo = await this.projectRepositoryIdentity(params.implementProjectId)
    if (localRepo !== step.repository) {
      throw new WorkbenchError(
        'CONFLICT',
        `所选本机工程仓库（${localRepo}）与步骤目标仓库（${step.repository}）不一致。`,
        409,
      )
    }

    const excluded = new Set(goal.exclusions.map(e => e.id))
    const stepItems = goal.items.filter(item => item.step === stepId && !excluded.has(item.id))
    const requiredStepItemIds = stepItems.filter(item => item.required).map(item => item.id)
    const missingRequired = requiredStepItemIds.filter(id => !params.selectedItems.includes(id))
    if (missingRequired.length > 0) {
      throw new WorkbenchError(
        'CONFLICT',
        `绑定步骤 ${stepId} 时不可放宽剔除必验 AC：${missingRequired.join(', ')}。`,
        409,
      )
    }

    const lockedItemIds = stepItems.map(i => i.id).filter(id => params.selectedItems.includes(id))

    if (detailRes.freshness !== 'online' || offlineDraft) {
      return {
        mode: 'teamBound',
        projectId,
        teamSpecId,
        roundId: round.id,
        goalVersion: round.goal.version,
        stepId,
        repository: step.repository,
        specDigest: goal.specDigest,
        roundCandidate: goal.candidate,
        lockedItemIds: lockedItemIds.length > 0 ? lockedItemIds : [...params.selectedItems],
        bindingId: null,
        bindingState: 'draftOffline',
        driftReason: null,
        driftSpecChanged: false,
        accountId: detailRes.accountId,
        boundAt: new Date().toISOString(),
      }
    }

    const receipt = await this.team.action({
      kind: 'bindWork',
      operationId: newId(),
      projectId,
      roundId: round.id,
      goalVersion: round.goal.version,
      step: stepId,
      candidate: goal.candidate,
      source: `Bot 工程交付 ${params.deliveryId}`,
    }) as { recordId: string }

    return {
      mode: 'teamBound',
      projectId,
      teamSpecId,
      roundId: round.id,
      goalVersion: round.goal.version,
      stepId,
      repository: step.repository,
      specDigest: goal.specDigest,
      roundCandidate: goal.candidate,
      lockedItemIds: lockedItemIds.length > 0 ? lockedItemIds : [...params.selectedItems],
      bindingId: receipt.recordId,
      bindingState: 'bound',
      driftReason: null,
      driftSpecChanged: false,
      accountId: detailRes.accountId,
      boundAt: new Date().toISOString(),
    }
  }

  /**
   * Check whether a team-bound delivery task is still consistent with the shared team round (FR-02 / AC-03).
   */
  async checkTeamConsistency(
    task: StoredDeliveryTask,
    options: { allowCachedWhenOffline?: boolean, persistDrift?: boolean } = {},
  ): Promise<TeamConsistencyResult> {
    const binding = task.teamBinding
    if (!binding || binding.mode !== 'teamBound') {
      return { ok: true, canRebind: false, specDigestChanged: false }
    }
    if (binding.bindingState === 'exitedReadOnly') {
      return {
        ok: false,
        canRebind: false,
        specDigestChanged: true,
        reason: '该任务已退出团队自驱并保留为本机只读参考，禁止继续绑定写入或重签。',
      }
    }
    if (!binding.bindingId || binding.bindingState === 'draftOffline') {
      return {
        ok: false,
        canRebind: false,
        specDigestChanged: false,
        reason: '离线绑定草稿尚未取得在线团队 bindingId，请联网建立绑定后再启动候选写入或签发 Mandate。',
      }
    }
    if (!binding.projectId || !binding.teamSpecId || !binding.roundId || !binding.stepId) {
      return {
        ok: false,
        canRebind: false,
        specDigestChanged: true,
        reason: '团队绑定元数据不完整，请核对后另开新任务。',
      }
    }

    let detailRes: { value: TeamSpecDetailView, freshness: 'online' | 'cached', readAt: string, accountId: string }
    try {
      detailRes = await this.team.detail(binding.teamSpecId, binding.roundId) as unknown as typeof detailRes
    } catch (error) {
      if (error instanceof WorkbenchError && error.status === 503 && options.allowCachedWhenOffline) {
        return { ok: true, offline: true, canRebind: false, specDigestChanged: false }
      }
      const message = error instanceof Error ? error.message : '团队服务校验失败'
      const lostAccess = error instanceof WorkbenchError && [401, 403, 404].includes(error.status)
      return this.recordDrift(task, {
        ok: false,
        canRebind: false,
        specDigestChanged: lostAccess,
        reason: lostAccess ? `当前团队账号已失去访问权限或已切换账号：${message}` : message,
      }, options.persistDrift && lostAccess)
    }

    if (detailRes.freshness !== 'online' && !options.allowCachedWhenOffline) {
      return {
        ok: false,
        offline: true,
        canRebind: false,
        specDigestChanged: false,
        reason: '团队共享服务离线，无法完成在线版本核对。',
      }
    }

    const detail = detailRes.value
    const round = detail.round
    if (binding.accountId && detailRes.accountId !== binding.accountId) {
      return this.recordDrift(task, {
        ok: false,
        canRebind: false,
        specDigestChanged: true,
        reason: `当前团队账号已切换（当前 ${detailRes.accountId}，原绑定 ${binding.accountId}），已挂起。`,
      }, options.persistDrift)
    }
    if (!detail.permissions.includes('report')) {
      return this.recordDrift(task, {
        ok: false,
        canRebind: false,
        specDigestChanged: true,
        reason: '当前账号已失去该项目 report 上报权限，严禁续跑或上报。',
      }, options.persistDrift)
    }
    if (!round || !round.active) {
      return this.recordDrift(task, {
        ok: false,
        canRebind: false,
        specDigestChanged: true,
        reason: '团队共享轮次已取消或已结案，严禁续跑原绑定任务。',
      }, options.persistDrift)
    }

    const goal = round.goal.value
    const step = goal.steps.find(s => s.id === binding.stepId)
    if (!step) {
      return this.recordDrift(task, {
        ok: false,
        canRebind: false,
        specDigestChanged: true,
        reason: `步骤 ${binding.stepId} 已从团队轮次中移除，严禁续跑。`,
      }, options.persistDrift)
    }
    if (step.assignee && step.assignee !== detailRes.accountId) {
      return this.recordDrift(task, {
        ok: false,
        canRebind: false,
        specDigestChanged: true,
        reason: `步骤 ${binding.stepId} 已改派给 ${step.assignee}，当前账号不可继续办理。`,
      }, options.persistDrift)
    }
    if (step.repository !== binding.repository) {
      return this.recordDrift(task, {
        ok: false,
        canRebind: false,
        specDigestChanged: true,
        reason: `步骤 ${binding.stepId} 目标仓库已变更（当前 ${step.repository}），严禁原地续跑。`,
      }, options.persistDrift)
    }
    const stepProgress = round.progress.steps.find(s => s.id === binding.stepId)
    if (stepProgress?.state === 'ownershipPending') {
      return this.recordDrift(task, {
        ok: false,
        canRebind: false,
        specDigestChanged: false,
        reason: `步骤 ${binding.stepId} 已进入「归属待核对」暂停态，待负责人处置后方可继续。`,
      }, options.persistDrift)
    }
    const pendingItems = round.progress.items.filter(item =>
      (binding.lockedItemIds ?? []).includes(item.id) && item.state === 'ownershipPending')
    if (pendingItems.length > 0) {
      return this.recordDrift(task, {
        ok: false,
        canRebind: false,
        specDigestChanged: false,
        reason: `所涉验收项（${pendingItems.map(i => i.id).join(', ')}）进入「归属待核对」暂停态，已挂起。`,
      }, options.persistDrift)
    }

    const specDigestChanged = goal.specDigest !== binding.specDigest
    if (specDigestChanged) {
      this.notifyTeamDrift(task, binding, round, step, detail, detailRes.accountId, binding.specDigest || '', goal.specDigest)
      return this.recordDrift(task, {
        ok: false,
        canRebind: false,
        specDigestChanged: true,
        reason: `团队轮次采用 Spec 已换版（specDigest 已变更为 ${goal.specDigest.slice(0, 12)}），严禁原任务续跑或原地重签。`,
        latestGoalVersion: round.goal.version,
        latestCandidate: goal.candidate,
      }, options.persistDrift)
    }

    if (round.goal.version !== binding.goalVersion) {
      this.notifyTeamDrift(task, binding, round, step, detail, detailRes.accountId, binding.specDigest || goal.specDigest, goal.specDigest)
      return this.recordDrift(task, {
        ok: false,
        canRebind: true,
        specDigestChanged: false,
        reason: `团队目标版本已升级（原 ${binding.goalVersion} → 新 ${round.goal.version}，specDigest 未变），请核对变更后显式重绑新版目标继续。`,
        latestGoalVersion: round.goal.version,
        latestCandidate: goal.candidate,
      }, options.persistDrift)
    }

    return { ok: true, canRebind: false, specDigestChanged: false }
  }

  private notifyTeamDrift(
    task: StoredDeliveryTask,
    binding: DeliveryTeamBinding,
    round: TeamRoundView,
    step: { assignee?: string },
    detail: TeamSpecDetailView,
    accountId: string,
    previousSpecDigest: string,
    newSpecDigest: string,
  ): void {
    if (!this.l1DraftSink || !binding.projectId || !binding.roundId || !binding.stepId) return
    try {
      this.l1DraftSink.ingestTeamDrift({
        projectId: binding.projectId,
        specId: task.source.specId,
        deliveryId: task.id,
        roundId: binding.roundId,
        stepId: binding.stepId,
        goalVersion: round.goal.version,
        previousSpecDigest,
        newSpecDigest,
        roundActive: round.active,
        stepValid: Boolean(step),
        hasReportAndAssignee: detail.permissions.includes('report') && (!step.assignee || step.assignee === accountId),
        bindingId: binding.bindingId ?? null,
        adoptedSpecClauses: [],
      })
    } catch {}
  }

  private recordDrift(task: StoredDeliveryTask, result: TeamConsistencyResult, persist?: boolean): TeamConsistencyResult {
    if (persist && task.teamBinding && task.teamBinding.mode === 'teamBound') {
      task.teamBinding = {
        ...task.teamBinding,
        bindingState: 'drifted',
        driftReason: result.reason ?? '团队目标已漂移',
        driftSpecChanged: result.specDigestChanged,
      }
      task.version += 1
      task.updatedAt = new Date().toISOString()
      this.deliveryPort.saveDeliveryTask(task)
      this.onChanged?.()
    }
    return result
  }

  /**
   * Explicitly rebind a drifted (same-specDigest) or offline-draft team-bound delivery task to the latest goalVersion (FR-02.3 / AC-03).
   */
  async rebindTeamGoal(deliveryId: string): Promise<{ task: StoredDeliveryTask, binding: DeliveryTeamBinding }> {
    const { task } = this.delivery.getTaskRecord(deliveryId)
    const binding = task.teamBinding
    if (!binding || binding.mode !== 'teamBound') {
      throw new WorkbenchError('CONFLICT', '该交付任务未绑定团队共享轮次。', 409)
    }
    if (binding.bindingState === 'exitedReadOnly') {
      throw new WorkbenchError('CONFLICT', '该任务已退出团队自驱并保留本机只读，严禁重新绑定或续跑。', 409)
    }
    if (!binding.projectId || !binding.teamSpecId || !binding.roundId || !binding.stepId) {
      throw new WorkbenchError('CONFLICT', '团队绑定元数据不完整。', 409)
    }

    const detailRes = await this.team.detail(binding.teamSpecId, binding.roundId) as unknown as {
      value: TeamSpecDetailView, freshness: 'online' | 'cached', accountId: string
    }
    if (detailRes.freshness !== 'online') {
      throw new WorkbenchError('UNAVAILABLE', '团队服务离线，无法在线重绑新版目标。', 503)
    }
    const detail = detailRes.value
    const round = detail.round
    if (!round || !round.active) {
      throw new WorkbenchError('CONFLICT', '团队轮次已取消或已结案，严禁重绑或续跑。', 409)
    }
    if (!detail.permissions.includes('report')) {
      throw new WorkbenchError('FORBIDDEN', '当前团队账号已失去该项目 report 上报权限。', 403)
    }
    if (binding.accountId && detailRes.accountId !== binding.accountId) {
      throw new WorkbenchError('FORBIDDEN', '当前团队账号已切换，禁止跨账号重绑原任务。', 403)
    }
    const goal = round.goal.value
    if (goal.specDigest !== binding.specDigest) {
      throw new WorkbenchError('CONFLICT', '团队轮次 specDigest 已变更，严禁原地重绑或续跑；请退出保留只读或从新版 Spec 另开新任务。', 409)
    }
    const step = goal.steps.find(s => s.id === binding.stepId)
    if (!step) {
      throw new WorkbenchError('CONFLICT', `步骤 ${binding.stepId} 已移除，严禁重绑。`, 409)
    }
    if (step.assignee && step.assignee !== detailRes.accountId) {
      throw new WorkbenchError('FORBIDDEN', `步骤 ${binding.stepId} 已改派给 ${step.assignee}，严禁重绑。`, 403)
    }
    if (step.repository !== binding.repository) {
      throw new WorkbenchError('CONFLICT', `步骤 ${binding.stepId} 目标仓库已变更，严禁重绑。`, 409)
    }
    const stepProgress = round.progress.steps.find(s => s.id === binding.stepId)
    if (stepProgress?.state === 'ownershipPending') {
      throw new WorkbenchError('CONFLICT', `步骤 ${binding.stepId} 归属待核对，暂不可重绑。`, 409)
    }

    const receipt = await this.team.action({
      kind: 'bindWork',
      operationId: newId(),
      projectId: binding.projectId,
      roundId: round.id,
      goalVersion: round.goal.version,
      step: binding.stepId,
      candidate: goal.candidate,
      source: `Bot 工程交付重绑 ${task.id}`,
    }) as { recordId: string }

    const nextBinding: DeliveryTeamBinding = {
      ...binding,
      goalVersion: round.goal.version,
      roundCandidate: goal.candidate,
      bindingId: receipt.recordId,
      bindingState: 'bound',
      driftReason: null,
      driftSpecChanged: false,
      boundAt: new Date().toISOString(),
    }
    task.teamBinding = nextBinding
    task.version += 1
    task.updatedAt = new Date().toISOString()
    this.deliveryPort.saveDeliveryTask(task)
    this.onChanged?.()
    return { task, binding: nextBinding }
  }

  /**
   * Exit a drifted team-bound task into local read-only retention (NEVER converts to `localOnly` solo acceptance — FR-02.3 / AC-03).
   */
  exitTeamToReadOnly(deliveryId: string): { task: StoredDeliveryTask, binding: DeliveryTeamBinding } {
    const { task } = this.delivery.getTaskRecord(deliveryId)
    const binding = task.teamBinding
    if (!binding || binding.mode !== 'teamBound') {
      throw new WorkbenchError('CONFLICT', '该交付任务未绑定团队共享轮次。', 409)
    }
    const nextBinding: DeliveryTeamBinding = {
      ...binding,
      bindingState: 'exitedReadOnly',
      driftSpecChanged: true,
    }
    task.teamBinding = nextBinding
    task.version += 1
    task.updatedAt = new Date().toISOString()
    this.deliveryPort.saveDeliveryTask(task)
    this.onChanged?.()
    return { task, binding: nextBinding }
  }

  /**
   * Build an unqueued local review draft after freeze (zero network egress — FR-03, FR-04, FR-05).
   */
  previewTeamReportDraft(
    deliveryId: string,
    frozenId: string,
    options: { includePatch?: boolean, excludedLogIds?: readonly string[] } = {},
  ): Promise<{
    preview: TeamReportDraftPreview
    patchBytes: Uint8Array | null
    logBlobs: Map<string, { ref: ManagedArtifactRef, bytes: Uint8Array, evidenceId: string, itemId: string }>
    teamRound: TeamRoundView | null
  }> {
    return previewTeamReportDraft(this.reportDraftContext(), deliveryId, frozenId, options)
  }

  /**
   * Explicitly enqueue (with immutable local staged snapshots) and optionally submit a reviewed team report draft (FR-04, FR-05).
   */
  submitTeamReportDraft(deliveryId: string, frozenId: string, rawInput: unknown): Promise<{
    operationId: string
    pending: Pending
    preview: TeamReportDraftPreview
  }> {
    return submitTeamReportDraft(this.reportDraftContext(), deliveryId, frozenId, rawInput)
  }

  /**
   * Build a read-only starting repair draft from returned or invalidated team ACs (FR-07.1 / AC-09).
   * NEVER starts writes or issues a Mandate automatically.
   */
  draftFromTeamReturn(localSpecId: string, rawInput: unknown): Promise<{
    readOnlyStart: true
    specId: string
    l1DraftId?: string | null
    teamBinding: {
      mode: 'teamBound'
      projectId: string
      teamSpecId: string
      roundId: string
      goalVersion: string
      stepId: string
    }
    returnedOrigin: DeliveryReturnedOrigin
    suggestedDraft: {
      goal: string
      deliverable: string
      items: string[]
      implementProjectId: string | null
      assistantId: string | null
      paths: string[]
    }
  }> {
    return draftFromTeamReturn(this.reportDraftContext(), localSpecId, rawInput)
  }

  /**
   * Initialize a cross-member handoff repair task on another device from a managed `.patch` (FR-07.2 / AC-10).
   */
  initCrossMemberHandoff(rawInput: unknown): Promise<{
    deliveryId: string
    bindingId: string
    handoffOrigin: DeliveryHandoffOrigin
    candidate: DeliveryCandidate
  }> {
    return initCrossMemberHandoff(
      {
        workbench: this.workbench,
        store: this.store,
        team: this.team,
        delivery: this.delivery,
        deliveryPort: this.deliveryPort,
        onChanged: this.onChanged,
        projectRepositoryIdentity: projectId => this.projectRepositoryIdentity(projectId),
      },
      rawInput,
    )
  }

  /**
   * Assemble account-scoped team context for BotOverviewService (FR-08 / AC-12).
   */
  overviewContext(): Promise<TeamOverviewContext> {
    return buildTeamOverviewContext(this.team, this.deliveryPort)
  }

  cachedOverviewContext(): TeamOverviewContext {
    return buildCachedTeamOverviewContext(this.team, this.deliveryPort)
  }
}
