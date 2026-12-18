import { existsSync } from 'node:fs'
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
import type { WorkbenchStore } from '../../../../store.js'
import { fingerprint, type ManagedArtifactRef } from '../../domain/team-protocol.js'
import { TeamForgeRepository } from '../../infrastructure/team-forge-repository.js'
import { command } from '../../infrastructure/forge.js'
import { teamRepositoryIdentity } from '../../infrastructure/repository-sources.js'
import { bindingBlocker, bindingWindow, stepBlocker } from './team-step-continuity.js'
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
  verifyPendingDelivery,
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
    const repo = new TeamForgeRepository(workbench.store)
    this.team = new TeamDevice(workbench.store.directory, (row, accountId) =>
      verifyPendingDelivery(this.reportDraftContext(), row, accountId), id => repo.pendingReview(id))
    workbench.store.onPostCommit(batch => {
      if (batch.mutations.some(row => row.kind === 'teamPendingReport')) this.team.refreshPendingReviews()
    })
    this.l1DraftSink = l1DraftSink
    if (!deliveryPort) throw new Error('TeamBridgeDeliveryPort must be injected into BotTeamBridgeService')
    this.deliveryPort = deliveryPort
  }

  async verifyDeliveryManagement(task: StoredDeliveryTask) {
    const b = task.teamBinding
    if (!b?.teamSpecId || !b.roundId || !b.projectId || !b.accountId) {
      throw new WorkbenchError('FORBIDDEN', '请先核实原团队账号与轮次。', 403)
    }
    const detail = await this.team.detail(b.teamSpecId, b.roundId)
    if (detail.freshness !== 'online' || detail.accountId !== b.accountId ||
        detail.value.spec.projectId !== b.projectId || detail.value.spec.id !== b.teamSpecId ||
        detail.value.round?.id !== b.roundId || !detail.value.permissions.includes('report')) {
      throw new WorkbenchError('FORBIDDEN', '请联网核对原团队轮次和上报权限。', 403)
    }
  }

  deliveryQueueBlocker(task: StoredDeliveryTask) {
    const binding = task.teamBinding
    if (!binding?.projectId || !binding.teamSpecId) return '团队步骤归属待核对。'
    return this.team.deliveryQueueBlocker(task.id, binding.projectId, binding.teamSpecId, binding.accountId)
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
      value: TeamSpecDetailView, freshness: 'online' | 'cached', readAt: string, accountId: string, delegatedBy?: string | null
    }

    const detail = detailRes.value
    const round = detail.round
    if (!round || !round.active || detail.spec.projectId !== projectId || detail.spec.id !== teamSpecId ||
        round.projectId !== projectId || round.specId !== teamSpecId || round.id !== roundId) {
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
    const blocked = stepBlocker(round, stepId, detailRes.delegatedBy ?? detailRes.accountId, params.selectedItems)
    if (blocked) throw new WorkbenchError('CONFLICT', blocked, 409)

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
    if (missingRequired.length > 0 && (!params.selectedItems.length ||
        stepItems.some(item => params.selectedItems.includes(item.id) && !item.paths?.length))) {
      throw new WorkbenchError(
        'CONFLICT',
        `绑定步骤 ${stepId} 时不可放宽剔除必验 AC：${missingRequired.join(', ')}。`,
        409,
      )
    }

    const lockedItemIds = stepItems.map(i => i.id).filter(id => params.selectedItems.includes(id))

    if (params.selectedItems.some(id => !lockedItemIds.includes(id))) {
      throw new WorkbenchError('CONFLICT', '所选验收项超出绑定步骤，请只选择该步骤的适用项。', 409)
    }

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
        lockedItemIds,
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
      operationId: fingerprint(['bindWork', params.deliveryId, round.id, round.goal.version, stepId]),
      projectId,
      roundId: round.id,
      goalVersion: round.goal.version,
      step: stepId,
      ...(lockedItemIds.length && { items: lockedItemIds }),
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
      lockedItemIds,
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
    options: { allowCachedWhenOffline?: boolean, persistDrift?: boolean, requireOrigin?: boolean } = {},
  ): Promise<TeamConsistencyResult> {
    const binding = task.teamBinding
    if (!binding || binding.mode !== 'teamBound') {
      return { ok: true, canRebind: false, specDigestChanged: false }
    }
    const deny = (reason: string): TeamConsistencyResult =>
      ({ ok: false, canRebind: false, specDigestChanged: false, reason })
    if (binding.bindingState === 'exitedReadOnly' || binding.bindingState === 'ended' ||
        ['stopPending', 'canceling', 'canceled', 'passed'].includes(task.status)) {
      return deny('原任务已停写、退出或结束，禁止继续执行或重签。')
    }
    if (!binding.bindingId || binding.bindingState === 'draftOffline') {
      return deny('离线草稿尚无团队作业绑定，请联网核对原步骤。')
    }
    if (!binding.projectId || !binding.teamSpecId || !binding.roundId || !binding.stepId ||
        !binding.accountId || !binding.goalVersion || !binding.roundCandidate || !binding.repository ||
        !binding.specDigest || !binding.lockedItemIds || binding.specDigest !== task.source.version) {
      return deny('原任务的团队绑定、账号或采用材料不完整，暂停待核。')
    }

    let detailRes: { value: TeamSpecDetailView, freshness: 'online' | 'cached', readAt: string, accountId: string, delegatedBy?: string | null }
    try {
      detailRes = await this.team.detail(binding.teamSpecId, binding.roundId) as unknown as typeof detailRes
    } catch (error) {
      if (error instanceof WorkbenchError && error.status === 503) {
        return { ...deny('团队共享服务离线，无法核实原步骤与当前授权。'), offline: true }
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

    if (detailRes.freshness !== 'online') {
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
    if (detailRes.accountId !== binding.accountId) return deny('当前团队账号已切换，已挂起原绑定任务。')
    if (options.requireOrigin && (detailRes.delegatedBy || !detail.permissions.includes('origin'))) return deny('原件共享要求本人在线且具有原件权限。')
    if (!detail.permissions.includes('report')) return deny('当前账号已失去项目上报权限，禁止续跑或上报。')
    if (!round || detail.spec.id !== binding.teamSpecId || detail.spec.projectId !== binding.projectId ||
        round.id !== binding.roundId || round.projectId !== binding.projectId || round.specId !== binding.teamSpecId) {
      return deny('无法核实原团队、规格或轮次，已暂停。')
    }

    const goal = round.goal.value
    const specDigestChanged = goal.specDigest !== binding.specDigest
    const changed = round.goal.version !== binding.goalVersion
    const step = goal.steps.find(s => s.id === binding.stepId)
    const principal = detailRes.delegatedBy ?? detailRes.accountId
    const continuity = bindingWindow(round, {
      bindingId: binding.bindingId, step: binding.stepId, goalVersion: binding.goalVersion,
      candidate: binding.roundCandidate, specDigest: binding.specDigest,
      items: binding.lockedItemIds,
    }, detailRes.accountId, detailRes.delegatedBy, true)
    if ('reason' in continuity || !step || step.repository !== binding.repository) {
      const canRebind = Boolean(changed && !specDigestChanged && step?.repository === binding.repository &&
        !stepBlocker(round, binding.stepId, principal))
      if (options.persistDrift && changed && round.active && step && (!step.assignee || step.assignee === principal)) {
        this.notifyTeamDrift(task, binding, round, step, detail, principal, binding.specDigest, goal.specDigest)
      }
      return this.recordDrift(task, {
        ok: false, canRebind, specDigestChanged,
        reason: 'reason' in continuity ? continuity.reason : '原步骤的目标仓库已变化，禁止原地续跑。',
        latestGoalVersion: round.goal.version,
        latestCandidate: goal.candidate,
      }, options.persistDrift)
    }

    const scope = task.scopes.at(-1)
    const selected = new Set(binding.lockedItemIds)
    if (!scope || scope.items.some(item => !selected.has(item.id)) ||
        binding.lockedItemIds.some(id => !scope.items.some(item => item.id === id))) {
      return deny('任务验收范围与团队步骤不一致，请核对关联项。')
    }
    const candidate = this.deliveryPort.findDeliveryCandidate(scope.candidateKey)
    if ((candidate && (candidate.deliveryId !== task.id || candidate.key !== scope.candidateKey ||
        candidate.revision !== scope.revision || candidate.gitRoot !== scope.implement.checkout.gitRoot ||
        candidate.baseHead !== (task.handoffOrigin?.baselineHead ?? scope.implement.checkout.expectedHead) ||
        candidate.prefix !== scope.implement.checkout.prefix || !existsSync(candidate.worktree))) || (!candidate && (task.attempts.some(row => row.revision === scope.revision) ||
        task.freezes.some(row => row.revision === scope.revision)))) {
      return deny('原隔离候选与任务修订无法核对，暂停后续动作。')
    }
    try {
      this.delivery.readBoundSpec(task, continuity.window.items)
    } catch {
      return deny('无法读取并核实原规格及关联材料，恢复原件后重新核对。')
    }
    if (this.delivery.getTaskRecord(task.id).task.version !== task.version) {
      return deny('在线核对期间原任务已变化，请重新读取。')
    }
    if (options.persistDrift && binding.bindingState === 'drifted') {
      task.teamBinding = { ...binding, bindingState: 'bound', driftReason: null, driftSpecChanged: false }
      this.saveBinding(task)
    }
    return { ok: true, canRebind: false, specDigestChanged, window: continuity.window,
      latestGoalVersion: round.goal.version, latestCandidate: goal.candidate }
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
    if (persist && task.teamBinding?.mode === 'teamBound' &&
        this.delivery.getTaskRecord(task.id).task.version === task.version &&
        (task.teamBinding.bindingState !== 'drifted' || task.teamBinding.driftReason !== result.reason)) {
      task.teamBinding = {
        ...task.teamBinding,
        bindingState: 'drifted',
        driftReason: result.reason ?? '团队目标已漂移',
        driftSpecChanged: result.specDigestChanged,
      }
      this.saveBinding(task)
    }
    return result
  }

  private saveBinding(task: StoredDeliveryTask): void {
    task.version += 1
    task.updatedAt = new Date().toISOString()
    this.deliveryPort.saveDeliveryTask(task)
    this.onChanged?.()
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
      value: TeamSpecDetailView, freshness: 'online' | 'cached', accountId: string, delegatedBy?: string | null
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
    const step = goal.steps.find(s => s.id === binding.stepId)
    if (!step) {
      throw new WorkbenchError('CONFLICT', `步骤 ${binding.stepId} 已移除，严禁重绑。`, 409)
    }
    const blocked = stepBlocker(round, binding.stepId, detailRes.delegatedBy ?? detailRes.accountId)
    if (blocked) throw new WorkbenchError('CONFLICT', blocked, 409)
    if (step.repository !== binding.repository || round.id !== binding.roundId || round.specId !== binding.teamSpecId ||
        round.projectId !== binding.projectId || binding.accountId !== detailRes.accountId ||
        !['draft', 'review', 'returned'].includes(task.status)) {
      throw new WorkbenchError('CONFLICT', '任务状态、原轮次、账号或目标仓库已变化，禁止重绑。', 409)
    }
    this.delivery.readBoundSpec(task)
    if (binding.bindingId && binding.goalVersion && binding.roundCandidate && !bindingBlocker(round, {
      bindingId: binding.bindingId, step: binding.stepId, goalVersion: binding.goalVersion,
      candidate: binding.roundCandidate, specDigest: binding.specDigest,
    }, detailRes.accountId, detailRes.delegatedBy)) {
      return { task, binding }
    }

    if (goal.specDigest !== binding.specDigest) {
      throw new WorkbenchError('CONFLICT', '原任务缺少独立性依据，请保留原成果并按新范围接续。', 409)
    }
    const locked = new Set(binding.lockedItemIds)
    const applicable = round.progress.items.filter(item => item.step === binding.stepId)
    if (applicable.some(item => item.required && !locked.has(item.id)) ||
        [...locked].some(id => !applicable.some(item => item.id === id))) {
      throw new WorkbenchError('CONFLICT', '步骤适用的验收范围已变化，请按当前范围接续。', 409)
    }

    const receipt = await this.team.action({
      kind: 'bindWork',
      operationId: fingerprint(['rebindWork', task.id, round.id, round.goal.version, binding.stepId]),
      projectId: binding.projectId,
      roundId: round.id,
      goalVersion: round.goal.version,
      step: binding.stepId,
      ...(binding.lockedItemIds?.length && { items: binding.lockedItemIds }),
      candidate: goal.candidate,
      source: `Bot 工程交付重绑 ${task.id}`,
    }) as { recordId: string }

    if (this.delivery.getTaskRecord(task.id).task.version !== task.version) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '重绑期间任务已变化，请先核对原回执。', 409)
    }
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
