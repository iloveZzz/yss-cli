import { existsSync } from 'node:fs'
import { z } from 'zod'
import {
  asDeliveryTask,
  DELIVERY_CANDIDATE_KIND,
  DELIVERY_FROZEN_KIND,
  DELIVERY_TASK_KIND,
  type DeliveryHandoffOrigin,
  type DeliveryReturnedOrigin,
  type DeliveryScope,
  type DeliveryTeamBinding,
  type StoredDeliveryTask,
  type StoredFrozenSnapshot,
} from './contexts/delivery-autonomy/index.js'
import { readEvidenceBasisText } from './contexts/delivery-autonomy/index.js'
import {
  applyLosslessPatchToCandidate,
  inspectCandidateAudit,
  pinProjectCheckout,
  prepareCandidateWorktree,
  removeCandidateWorktree,
  verifyCommitExists,
  type DeliveryCandidate,
} from './contexts/execution-sandbox/index.js'
import type { BotDeliveryService } from './bot-delivery.js'
import { asMandate, BOT_MANDATE_KIND } from './contexts/delivery-autonomy/index.js'
import { command } from './contexts/team-forge/index.js'
import { identifier, opaqueId, sha256, WorkbenchError } from './protocol.js'
import { teamRepositoryIdentity } from './contexts/team-forge/index.js'
import { newId, type ModelRow, type WorkbenchStore } from './store.js'
import { TeamDevice, type Pending, type StagedArtifactInput } from './team/device.js'
import {
  id as teamIdSchema,
  type DeliveryArtifact,
  type ManagedArtifactRef,
  type ReportInput,
  type Role,
} from './team/protocol.js'
import {
  MAX_MANAGED_LOG_BYTES,
  MAX_MANAGED_PATCH_BYTES,
  relativizeLogText,
  scanManagedContent,
  type SecretFinding,
} from './team/sanitize.js'
import { getRoot, type Workbench } from './contexts/spec-governance/index.js'

interface TeamRoundGoalItem {
  id: string
  step: string
  rule: string
  required: boolean
  manual: boolean
  originalRequired: boolean
  evidenceKind: 'actual' | 'integration' | 'environment'
}

interface TeamRoundStep {
  id: string
  stage: string
  repository: string
  title: string
  assignee?: string
  required: boolean
}

interface TeamRoundReportView {
  id: string
  actor: string
  at: string
  delegatedBy?: string
  attribution: string
  invalidated?: boolean
  input: {
    step: string
    goalVersion: string
    state: string
    summary: string
    deliveryArtifact?: {
      repository: string
      baselineHead: string
      losslessTreeOid: string
      frozenDigest: string
      files: Array<{ path: string, kind: string, previousPath?: string, beforeMode?: number, afterMode?: number }>
      patchArtifact?: { digest?: string, kind: string, name: string, byteLength: number, restricted?: boolean }
      logArtifacts?: Array<{ digest?: string, kind: string, name: string, byteLength: number, restricted?: boolean }>
    }
    evidence?: Array<{ item: string, result: string }>
  }
}

interface TeamRoundView {
  id: string
  specId: string
  projectId: string
  revision: number
  active: boolean
  goal: {
    version: string
    value: {
      scope: string
      specDigest: string
      candidate: string
      target: { kind: string, reference?: string }
      steps: TeamRoundStep[]
      items: TeamRoundGoalItem[]
      exclusions: Array<{ id: string }>
      autoClose: boolean
    }
  }
  outcomes: Array<{ kind: string, reason: string, at: string }>
  reports: TeamRoundReportView[]
  decisions: Array<{
    id: string
    actor: string
    at: string
    input: { item: string, decision: 'accept' | 'return', reason: string, goalVersion: string }
  }>
  invalidations: Array<{ id: string, actor: string, at: string, reportId: string, item?: string, reason: string }>
  progress: {
    status: string
    steps: Array<TeamRoundStep & { state: string, lastReport?: string }>
    items: Array<TeamRoundGoalItem & {
      state: string
      passed: boolean
      returnedHasNewEvidence?: boolean
      itemVersion: string
      decision?: { actor: string, at: string, input: { decision: string, reason: string } }
      evidence: Array<{ reportId: string, result: string, originalUrl?: string, managedArtifacts?: string[] }>
    }>
  }
}

interface TeamSpecDetailView {
  spec: { id: string, projectId: string, title: string, source: { kind: string, repository: string } }
  permissions: Role[]
  round: TeamRoundView | null
}

export interface TeamConsistencyResult {
  ok: boolean
  offline?: boolean
  canRebind: boolean
  specDigestChanged: boolean
  reason?: string
  latestGoalVersion?: string
  latestCandidate?: string
}

export interface ManagedArtifactPreview {
  kind: 'patch' | 'verifierLog' | 'ciLog'
  id: string
  name: string
  digest: string | null
  byteLength: number
  limitBytes: number
  oversize: boolean
  losslessAvailable?: boolean
  findings: SecretFinding[]
  relativizedReplacements?: number
  previewText?: string
  included: boolean
  evidenceId?: string
  itemId?: string
}

export interface TeamReportDraftPreview {
  deliveryId: string
  frozenId: string
  projectId: string
  teamSpecId: string
  roundId: string
  goalVersion: string
  stepId: string
  bindingId: string | null
  repository: string
  baselineHead: string
  losslessTreeOid: string | null
  frozenDigest: string
  worktreeDrifted: boolean
  autoReviewWarning: string | null
  patch: ManagedArtifactPreview
  logs: ManagedArtifactPreview[]
  items: Array<{
    itemId: string
    outcome: 'pass' | 'fail' | 'missing'
    evidenceKind: 'actual' | 'integration' | 'environment'
    originalRequired: boolean
    missingOriginalWarning: boolean
    managedArtifacts: string[]
    originalUrl?: string
    resolves: string[]
    check: string
    observation: string
    reference: string
  }>
  canSubmitWithSelectedArtifacts: boolean
  blockingReasons: string[]
}

export interface TeamOverviewContext {
  configured: boolean
  accountId: string | null
  freshness: 'online' | 'cached' | 'unavailable'
  readAt: string | null
  permissionsByProject: Map<string, Role[]>
  pendingByDelivery: Map<string, Array<Pending & { canSubmit: boolean }>>
  roundsBySpecKey: Map<string, { detail: TeamSpecDetailView, freshness: 'online' | 'cached', readAt: string }>
}

export const submitTeamReportDraftSchema = z.object({
  summary: z.string().trim().min(1).max(4000).optional(),
  state: z.enum(['doing', 'done', 'blocked']).default('done'),
  next: z.string().trim().min(1).max(4000).optional(),
  includePatch: z.boolean().default(true),
  excludedLogIds: z.array(z.string().min(1).max(128)).max(64).default([]),
  saveOnly: z.boolean().default(false),
  externalLinks: z.array(z.object({
    kind: z.enum(['mr', 'pr', 'ci', 'other']).default('other'),
    label: z.string().trim().min(1).max(4000).optional(),
    originalUrl: z.string().trim().min(1).max(1600),
    originProjectId: teamIdSchema.optional(),
  }).strict()).max(16).default([]),
  endpoint: z.object({
    kind: z.enum(['specHandoff', 'localAcceptance', 'merge', 'environment']),
    reference: z.string().trim().min(1).max(4000),
    observation: z.string().trim().min(1).max(4000),
    source: z.string().trim().min(1).max(4000),
    originalUrl: z.string().trim().min(1).max(1600).optional(),
    originProjectId: teamIdSchema.optional(),
  }).strict().optional(),
}).strict()

export const handoffInitSchema = z.object({
  projectId: teamIdSchema,
  teamSpecId: teamIdSchema,
  roundId: teamIdSchema,
  stepId: teamIdSchema,
  reportId: teamIdSchema,
  localSpecId: opaqueId,
  implementProjectId: identifier,
  assistantId: identifier,
  paths: z.array(z.string().max(512)).min(1).max(64),
  goal: z.string().trim().min(1).max(8 * 1024).optional(),
  deliverable: z.string().trim().min(1).max(8 * 1024).optional(),
}).strict()

export const returnDraftSchema = z.object({
  teamSpecId: teamIdSchema,
  roundId: teamIdSchema,
  stepId: teamIdSchema,
  reportId: teamIdSchema.optional(),
}).strict()

const isHttpUrl = (value: string | null | undefined): string | undefined => {
  if (!value) return undefined
  const trimmed = value.trim()
  const parsed = URL.parse(trimmed)
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return undefined
  }
  return trimmed
}

export interface TeamBridgeL1DraftSink {
  ingestTeamReturn(body: unknown): { created: boolean, reused: boolean, draft?: { id: string } | null }
  openOrRecreateForTeamReturn(body: unknown): { created: boolean, reused: boolean, draft?: { id: string } | null }
  ingestTeamDrift(body: unknown): { created: boolean, reused: boolean }
  invalidate(body: unknown): { affected: number }
}

export class BotTeamBridgeService {
  readonly team: TeamDevice
  private l1DraftSink?: TeamBridgeL1DraftSink

  constructor(
    private readonly workbench: Workbench,
    private readonly delivery: BotDeliveryService,
    private readonly onChanged?: () => void,
  ) {
    this.team = new TeamDevice(workbench.store.directory)
  }

  setL1DraftSink(sink: TeamBridgeL1DraftSink): void {
    this.l1DraftSink = sink
  }

  private get store(): WorkbenchStore {
    return this.workbench.store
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

    let detailRes: { value: TeamSpecDetailView, freshness: 'online' | 'cached', readAt: string, accountId: string }
    try {
      detailRes = await this.team.detail(teamSpecId, roundId) as unknown as typeof detailRes
    } catch (error) {
      throw error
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
      if (this.l1DraftSink && binding.projectId && binding.roundId && binding.stepId) {
        try {
          this.l1DraftSink.ingestTeamDrift({
            projectId: binding.projectId,
            specId: task.source.specId,
            deliveryId: task.id,
            roundId: binding.roundId,
            stepId: binding.stepId,
            goalVersion: round.goal.version,
            previousSpecDigest: binding.specDigest || '',
            newSpecDigest: goal.specDigest,
            roundActive: round.active,
            stepValid: Boolean(step),
            hasReportAndAssignee: detail.permissions.includes('report') && (!step.assignee || step.assignee === detailRes.accountId),
            bindingId: binding.bindingId ?? null,
            adoptedSpecClauses: [],
          })
        } catch {}
      }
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
      if (this.l1DraftSink && binding.projectId && binding.roundId && binding.stepId) {
        try {
          this.l1DraftSink.ingestTeamDrift({
            projectId: binding.projectId,
            specId: task.source.specId,
            deliveryId: task.id,
            roundId: binding.roundId,
            stepId: binding.stepId,
            goalVersion: round.goal.version,
            previousSpecDigest: binding.specDigest || goal.specDigest,
            newSpecDigest: goal.specDigest,
            roundActive: round.active,
            stepValid: Boolean(step),
            hasReportAndAssignee: detail.permissions.includes('report') && (!step.assignee || step.assignee === detailRes.accountId),
            bindingId: binding.bindingId ?? null,
            adoptedSpecClauses: [],
          })
        } catch {}
      }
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
      this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task)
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
    this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task)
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
    this.store.saveExtension(DELIVERY_TASK_KIND, task.id, task)
    this.onChanged?.()
    return { task, binding: nextBinding }
  }

  private loadFrozenAndCandidate(task: StoredDeliveryTask, frozenId: string): {
    scope: DeliveryScope
    snapshot: StoredFrozenSnapshot
    candidate: DeliveryCandidate | null
  } {
    const fid = opaqueId.parse(frozenId)
    const ref = task.freezes.find(f => f.id === fid)
    if (!ref) throw new WorkbenchError('NOT_FOUND', '找不到指定的冻结版本。', 404)
    const snapshot = this.store.extensionById(DELIVERY_FROZEN_KIND, fid) as StoredFrozenSnapshot | null
    if (!snapshot) throw new WorkbenchError('RECOVERY_REQUIRED', '冻结版本快照记录缺失。', 409)
    const scope = task.scopes.find(s => s.revision === ref.revision) ?? task.scopes.at(-1)!
    const candidate = this.store.extensionById(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
    return { scope, snapshot, candidate }
  }

  /**
   * Build an unqueued local review draft after freeze (zero network egress — FR-03, FR-04, FR-05).
   */
  async previewTeamReportDraft(
    deliveryId: string,
    frozenId: string,
    options: { includePatch?: boolean, excludedLogIds?: readonly string[] } = {},
  ): Promise<{
    preview: TeamReportDraftPreview
    patchBytes: Uint8Array | null
    logBlobs: Map<string, { ref: ManagedArtifactRef, bytes: Uint8Array, evidenceId: string, itemId: string }>
    teamRound: TeamRoundView | null
  }> {
    const { task } = this.delivery.getTaskRecord(deliveryId)
    const binding = task.teamBinding
    if (!binding || binding.mode !== 'teamBound') {
      throw new WorkbenchError('FORBIDDEN', '「仅本机演练」或未绑定团队轮次的任务严禁上送团队共享轮次。', 403)
    }
    if (binding.bindingState === 'exitedReadOnly') {
      throw new WorkbenchError('FORBIDDEN', '该任务已退出团队自驱并保留为本机只读参考，不可上送团队轮次。', 403)
    }
    if (!binding.projectId || !binding.teamSpecId || !binding.roundId || !binding.stepId || !binding.goalVersion) {
      throw new WorkbenchError('CONFLICT', '团队绑定元数据不完整。', 409)
    }

    const { scope, snapshot, candidate } = this.loadFrozenAndCandidate(task, frozenId)
    const includePatch = options.includePatch ?? true
    const excludedSet = new Set(options.excludedLogIds ?? [])

    // 1. Check lossless frozen patch (ZERO byte alteration!)
    let worktreeDrifted = false
    if (candidate && existsSync(candidate.worktree) && snapshot.worktreeDigest) {
      try {
        const audit = await inspectCandidateAudit(candidate, {
          includePatch: false,
          expectedArtifactPaths: snapshot.expectedArtifactPaths ?? [],
        })
        worktreeDrifted = audit.worktreeDigest !== snapshot.worktreeDigest
      } catch {
        worktreeDrifted = false
      }
    }

    const hasLossless = Boolean(snapshot.losslessTreeOid && snapshot.patchBlobSha256)
    let rawPatchBytes: Uint8Array | null = null
    if (hasLossless && snapshot.patchBlobSha256) {
      try {
        rawPatchBytes = this.store.readArtifactBlob(snapshot.patchBlobSha256, snapshot.patchByteLength ?? undefined)
      } catch {
        rawPatchBytes = null
      }
    }
    const patchLosslessAvailable = Boolean(hasLossless && rawPatchBytes !== null)
    const patchByteLength = rawPatchBytes?.byteLength ?? snapshot.patchByteLength ?? 0
    const patchOversize = patchByteLength > MAX_MANAGED_PATCH_BYTES
    const patchScan = rawPatchBytes ? scanManagedContent('candidate.patch', rawPatchBytes) : null
    const patchDigest = rawPatchBytes ? sha256(rawPatchBytes) : null

    const patchPreview: ManagedArtifactPreview = {
      kind: 'patch',
      id: 'patch',
      name: 'candidate.patch',
      digest: patchDigest,
      byteLength: patchByteLength,
      limitBytes: MAX_MANAGED_PATCH_BYTES,
      oversize: patchOversize,
      losslessAvailable: patchLosslessAvailable,
      findings: patchScan?.findings ?? [],
      previewText: rawPatchBytes && !patchOversize && (patchScan?.clean ?? false)
        ? Buffer.from(rawPatchBytes.buffer, rawPatchBytes.byteOffset, Math.min(rawPatchBytes.byteLength, 32 * 1024)).toString('utf8')
        : undefined,
      included: includePatch,
    }

    // 2. Collect & relativize verifier/CI logs (NEVER modifies .patch!)
    const projectRoot = scope.implement.checkout.rootPath
    const gitRoot = scope.implement.checkout.gitRoot
    const worktreeRoot = candidate?.worktree ?? null
    const frozenEvidences = task.evidences.filter(e => e.frozenId === frozenId && e.revision === scope.revision)
    const logPreviews: ManagedArtifactPreview[] = []
    const logBlobs = new Map<string, { ref: ManagedArtifactRef, bytes: Uint8Array, evidenceId: string, itemId: string }>()
    const evidenceExternalUrl = new Map<string, string>()

    for (const ev of frozenEvidences) {
      const basisData = readEvidenceBasisText(this.store, ev.id, {
        id: snapshot.version.id,
        revision: snapshot.version.revision,
        digest: snapshot.version.digest,
      })
      const basisText = basisData?.text ?? null
      const rawRef = basisData?.basis.reference ?? null
      const extUrl = isHttpUrl(rawRef)
      if (extUrl) evidenceExternalUrl.set(ev.id, extUrl)
      if (!basisText) continue

      const { text: relativized, replacements } = relativizeLogText(basisText, {
        projectRoot,
        gitRoot,
        worktreeRoot,
      })
      const bytes = new Uint8Array(Buffer.from(relativized, 'utf8'))
      const logDigest = sha256(bytes)
      const kind: 'verifierLog' | 'ciLog' = ev.basisKind === 'ciResult' ? 'ciLog' : 'verifierLog'
      const name = `${ev.input.itemId}-${ev.id.slice(0, 8)}.log`
      const scan = scanManagedContent(name, bytes)
      const oversize = bytes.byteLength > MAX_MANAGED_LOG_BYTES
      const included = !excludedSet.has(ev.id)

      logPreviews.push({
        kind,
        id: ev.id,
        name,
        digest: logDigest,
        byteLength: bytes.byteLength,
        limitBytes: MAX_MANAGED_LOG_BYTES,
        oversize,
        findings: scan.findings,
        relativizedReplacements: replacements,
        previewText: !oversize && scan.clean ? relativized.slice(0, 16 * 1024) : undefined,
        included,
        evidenceId: ev.id,
        itemId: ev.input.itemId,
      })

      if (included) {
        logBlobs.set(ev.id, {
          ref: { digest: logDigest, kind, name, byteLength: bytes.byteLength },
          bytes,
          evidenceId: ev.id,
          itemId: ev.input.itemId,
        })
      }
    }

    // 3. Check Mandate auto_review warnings (FR-05.1 / AC-07 #1)
    let autoReviewWarning: string | null = null
    const mandate = this.store
      .extensionRows(BOT_MANDATE_KIND)
      .map(asMandate)
      .filter((m): m is NonNullable<typeof m> => m !== null && m.deliveryId === task.id && m.frozenId === frozenId)
      .at(-1)
    const reviewRecord = task.reviews.findLast(r => r.frozenId === frozenId)
    if (mandate && ['failed', 'timeout', 'stopped', 'skipped_drift'].includes(mandate.autoReviewStatus)) {
      autoReviewWarning = `存在未处理的跨仓只读核对异常（${mandate.autoReviewStatus}）：${mandate.autoReviewDetail || '请人工复核后再上送'}`
    } else if (reviewRecord && !reviewRecord.clear) {
      autoReviewWarning = `存在未处理的跨仓核对阻塞意见：${reviewRecord.basis.slice(0, 200)}`
    }

    // 4. Read team round (online or cached) to enrich AC metadata & unresolved fail report IDs
    let teamRound: TeamRoundView | null = null
    try {
      const detailRes = await this.team.detail(binding.teamSpecId, binding.roundId) as unknown as { value: TeamSpecDetailView }
      teamRound = detailRes.value.round
    } catch {
      teamRound = null
    }

    const roundItemsMap = new Map((teamRound?.progress.items ?? []).map(item => [item.id, item]))
    const stepItemIds = binding.lockedItemIds?.length ? binding.lockedItemIds : scope.items.map(i => i.id)
    const items: TeamReportDraftPreview['items'] = []

    for (const itemId of stepItemIds) {
      const roundItem = roundItemsMap.get(itemId)
      const latestEv = frozenEvidences.findLast(e => e.input.itemId === itemId && (e.input.outcome === 'passed' || e.input.outcome === 'failed'))
      const attachedDigests: string[] = []
      if (includePatch && patchLosslessAvailable && patchDigest && !patchOversize && (patchScan?.clean ?? false)) {
        attachedDigests.push(patchDigest)
      }
      if (latestEv) {
        const logEntry = logBlobs.get(latestEv.id)
        const logPrev = logPreviews.find(l => l.id === latestEv.id)
        if (logEntry && logPrev && !logPrev.oversize && logPrev.findings.length === 0) {
          attachedDigests.push(logEntry.ref.digest)
        }
      }
      const originalUrl = latestEv ? evidenceExternalUrl.get(latestEv.id) : undefined
      const originalRequired = Boolean(roundItem?.originalRequired)
      // Note: if the item requires an original AND has an excluded log / no patch / no external URL, warn explicitly.
      const missingOriginalWarning = originalRequired && attachedDigests.length === 0 && !originalUrl

      // Collect unresolved `fail` report IDs on this AC from team round so new pass report resolves them cleanly (FR-07.1 / AC-09).
      const unresolvedFails: string[] = []
      if (latestEv?.input.outcome === 'passed' && roundItem) {
        const failReports = new Set<string>()
        for (const row of roundItem.evidence) {
          if (row.result === 'fail') failReports.add(row.reportId)
        }
        unresolvedFails.push(...failReports)
      }

      items.push({
        itemId,
        outcome: latestEv ? (latestEv.input.outcome === 'passed' ? 'pass' : 'fail') : 'missing',
        evidenceKind: roundItem?.evidenceKind ?? 'actual',
        originalRequired,
        missingOriginalWarning,
        managedArtifacts: attachedDigests,
        ...(originalUrl ? { originalUrl } : {}),
        resolves: unresolvedFails,
        check: latestEv?.input.method || 'Bot 冻结与验证核对',
        observation: latestEv?.input.observation || '尚无当前冻结版本的验证记录',
        reference: `frozen:${frozenId}:${snapshot.version.digest.slice(0, 12)}`,
      })
    }

    const blockingReasons: string[] = []
    if (includePatch) {
      if (!patchLosslessAvailable) {
        blockingReasons.push('当前冻结版本仅含旧版摘要，缺少无损 .patch 与 losslessTreeOid，禁止上传受控 .patch 原件（请取消勾选改为仅报摘要或附外部 MR/CI 链接）。')
      }
      if (worktreeDrifted) {
        blockingReasons.push('冻结后候选工作树发生漂移，请重新冻结后再上传受控 .patch 原件。')
      }
      if (patchOversize) {
        blockingReasons.push(`受控 .patch 原件体积 ${patchByteLength} 字节超过 4 MiB 上限，禁止截断上传；请取消勾选改为仅报摘要并附远端 Git/MR 链接。`)
      }
      if (patchPreview.findings.length > 0) {
        blockingReasons.push(`受控 .patch 原件命中敏感凭据（${patchPreview.findings.map(f => `${f.rule}@L${f.line}`).join(', ')}），已阻断上传。`)
      }
    }
    for (const log of logPreviews) {
      if (!log.included) continue
      if (log.oversize) {
        blockingReasons.push(`验证日志「${log.name}」体积 ${log.byteLength} 字节超过 256 KiB 上限，禁止截断上传；请取消勾选改为仅报摘要或附外部 CI 链接。`)
      }
      if (log.findings.length > 0) {
        blockingReasons.push(`验证日志「${log.name}」命中敏感凭据（${log.findings.map(f => `${f.rule}@L${f.line}`).join(', ')}），已阻断上传。`)
      }
    }

    return {
      preview: {
        deliveryId: task.id,
        frozenId,
        projectId: binding.projectId,
        teamSpecId: binding.teamSpecId,
        roundId: binding.roundId,
        goalVersion: binding.goalVersion,
        stepId: binding.stepId,
        bindingId: binding.bindingId ?? null,
        repository: binding.repository ?? '',
        baselineHead: snapshot.baseline,
        losslessTreeOid: snapshot.losslessTreeOid ?? null,
        frozenDigest: snapshot.version.digest,
        worktreeDrifted,
        autoReviewWarning,
        patch: patchPreview,
        logs: logPreviews,
        items,
        canSubmitWithSelectedArtifacts: blockingReasons.length === 0,
        blockingReasons,
      },
      patchBytes: rawPatchBytes,
      logBlobs,
      teamRound,
    }
  }

  /**
   * Explicitly enqueue (with immutable local staged snapshots) and optionally submit a reviewed team report draft (FR-04, FR-05).
   */
  async submitTeamReportDraft(deliveryId: string, frozenId: string, rawInput: unknown): Promise<{
    operationId: string
    pending: Pending
    preview: TeamReportDraftPreview
  }> {
    const input = submitTeamReportDraftSchema.parse(rawInput)
    const { task } = this.delivery.getTaskRecord(deliveryId)
    const binding = task.teamBinding
    if (!binding || binding.mode !== 'teamBound') {
      throw new WorkbenchError('FORBIDDEN', '「仅本机演练」或未绑定团队轮次的任务严禁上送团队共享轮次。', 403)
    }
    if (binding.bindingState === 'exitedReadOnly') {
      throw new WorkbenchError('FORBIDDEN', '该任务已退出团队自驱并保留为本机只读参考，不可上送团队轮次。', 403)
    }
    if (!binding.projectId || !binding.teamSpecId || !binding.roundId || !binding.goalVersion || !binding.stepId || !binding.roundCandidate || !binding.repository) {
      throw new WorkbenchError('CONFLICT', '团队绑定元数据不完整。', 409)
    }

    const { snapshot } = this.loadFrozenAndCandidate(task, frozenId)
    const { preview, patchBytes, logBlobs } = await this.previewTeamReportDraft(deliveryId, frozenId, {
      includePatch: input.includePatch,
      excludedLogIds: input.excludedLogIds,
    })

    if (!preview.canSubmitWithSelectedArtifacts) {
      throw new WorkbenchError('CONFLICT', preview.blockingReasons.join(' '), 409, {
        blockingReasons: JSON.stringify(preview.blockingReasons),
      })
    }

    const staged: StagedArtifactInput[] = []
    let patchRef: ManagedArtifactRef | undefined
    if (input.includePatch && patchBytes && preview.patch.digest) {
      patchRef = {
        digest: preview.patch.digest,
        kind: 'patch',
        name: preview.patch.name,
        byteLength: patchBytes.byteLength,
      }
      staged.push({ ...patchRef, bytes: patchBytes })
    }

    const logRefs: ManagedArtifactRef[] = []
    const dedupLogDigest = new Set<string>()
    for (const entry of logBlobs.values()) {
      if (dedupLogDigest.has(entry.ref.digest)) continue
      dedupLogDigest.add(entry.ref.digest)
      logRefs.push(entry.ref)
      staged.push({ ...entry.ref, bytes: entry.bytes })
    }

    const files = snapshot.changes.slice(0, 500).map(ch => ({
      path: ch.path,
      kind: (ch.previousPath && ch.previousPath !== ch.path
        ? 'renamed'
        : ch.before === null
          ? 'added'
          : ch.after === null
            ? 'removed'
            : 'modified') as 'added' | 'modified' | 'removed' | 'renamed',
      ...(ch.previousPath && ch.previousPath !== ch.path ? { previousPath: ch.previousPath } : {}),
      ...(ch.beforeDescriptor?.mode !== undefined ? { beforeMode: ch.beforeDescriptor.mode } : {}),
      ...(ch.afterDescriptor?.mode !== undefined ? { afterMode: ch.afterDescriptor.mode } : {}),
    }))

    const deliveryArtifact: DeliveryArtifact | undefined = snapshot.losslessTreeOid
      ? {
          repository: binding.repository,
          baselineHead: snapshot.baseline,
          losslessTreeOid: snapshot.losslessTreeOid,
          frozenDigest: snapshot.version.digest,
          files,
          ...(patchRef ? { patchArtifact: patchRef } : {}),
          logArtifacts: logRefs,
          externalLinks: input.externalLinks,
        }
      : undefined

    const operationId = newId()
    const evidence: ReportInput['evidence'] = preview.items
      .filter(row => row.outcome !== 'missing')
      .map(row => ({
        item: row.itemId,
        kind: row.evidenceKind,
        check: row.check,
        observation: row.observation,
        result: row.outcome as 'pass' | 'fail',
        reference: row.reference,
        ...(row.originalUrl ? { originalUrl: row.originalUrl } : {}),
        managedArtifacts: deliveryArtifact ? row.managedArtifacts : [],
        resolves: row.resolves,
      }))

    const summary = input.summary || `Bot 交付 ${task.id} 冻结版本 ${frozenId.slice(0, 8)} 上报（${files.length} 个文件变更）`
    const action: ReportInput = {
      kind: 'report',
      operationId,
      projectId: binding.projectId,
      roundId: binding.roundId,
      goalVersion: binding.goalVersion,
      step: binding.stepId,
      candidate: binding.roundCandidate,
      state: input.state,
      summary,
      ...(input.next ? { next: input.next } : {}),
      ...(binding.bindingId ? { bindingId: binding.bindingId } : {}),
      historicalObservation: false,
      evidence,
      ...(input.endpoint ? { endpoint: input.endpoint } : {}),
      ...(deliveryArtifact ? { deliveryArtifact } : {}),
      ...(task.handoffOrigin
        ? {
            handoffOrigin: {
              roundId: task.handoffOrigin.roundId,
              step: task.handoffOrigin.stepId,
              reportId: task.handoffOrigin.reportId,
              originalActor: task.handoffOrigin.originalActor,
              patchDigest: task.handoffOrigin.patchDigest,
            },
          }
        : {}),
    }

    const saved = await this.team.saveReport(binding.teamSpecId, action, staged, {
      deliveryId: task.id,
      frozenId,
    })
    if (input.saveOnly) {
      this.onChanged?.()
      return { operationId, pending: saved, preview }
    }
    const submitted = await this.team.submit(binding.teamSpecId, binding.projectId, operationId)
    this.onChanged?.()
    return { operationId, pending: submitted, preview }
  }

  /**
   * Build a read-only starting repair draft from returned or invalidated team ACs (FR-07.1 / AC-09).
   * NEVER starts writes or issues a Mandate automatically.
   */
  async draftFromTeamReturn(localSpecId: string, rawInput: unknown): Promise<{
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
    const input = returnDraftSchema.parse(rawInput)
    const spec = this.workbench.spec(opaqueId.parse(localSpecId))
    const detailRes = await this.team.detail(input.teamSpecId, input.roundId) as unknown as {
      value: TeamSpecDetailView, freshness: 'online' | 'cached', accountId: string
    }
    const detail = detailRes.value
    const round = detail.round
    if (!round || !round.active) {
      throw new WorkbenchError('CONFLICT', '团队轮次已结束，无法基于退回起草修复。', 409)
    }
    const step = round.goal.value.steps.find(s => s.id === input.stepId)
    if (!step) {
      throw new WorkbenchError('NOT_FOUND', `团队轮次中找不到步骤 ${input.stepId}。`, 404)
    }

    const returnedItems = round.progress.items.filter(item =>
      item.step === input.stepId && (item.state === 'returned' || item.state === 'failed' || item.state === 'missing'))
    const invalidatedItems = input.reportId
      ? round.invalidations
          .filter(inv => inv.reportId === input.reportId)
          .flatMap(inv => inv.item ? [inv.item] : round.progress.items.filter(i => i.step === input.stepId).map(i => i.id))
      : []

    const targetItemIds = [...new Set([
      ...returnedItems.filter(i => i.state === 'returned' || i.state === 'failed').map(i => i.id),
      ...invalidatedItems,
    ])]
    if (targetItemIds.length === 0) {
      throw new WorkbenchError('CONFLICT', '当前步骤下没有待修复的退回或作废验收项。', 409)
    }

    const reasons: DeliveryReturnedOrigin['reasons'] = []
    const resolvesReportIds = new Set<string>()
    for (const itemId of targetItemIds) {
      const item = round.progress.items.find(i => i.id === itemId)
      if (item?.decision && item.decision.input.decision === 'return') {
        reasons.push({
          itemId,
          actor: item.decision.actor,
          at: item.decision.at,
          reason: item.decision.input.reason,
        })
      }
      for (const ev of item?.evidence ?? []) {
        if (ev.result === 'fail') resolvesReportIds.add(ev.reportId)
      }
    }
    if (input.reportId) {
      for (const inv of round.invalidations.filter(i => i.reportId === input.reportId)) {
        reasons.push({
          itemId: inv.item ?? targetItemIds[0],
          actor: inv.actor,
          at: inv.at,
          reason: `证据已作废：${inv.reason}`,
        })
      }
    }

    // Inherit local repo & paths from most recent task for this spec/step if available (read-only suggestion).
    const previousTask = this.store.extensionRows(DELIVERY_TASK_KIND)
      .map(asDeliveryTask)
      .filter((t): t is StoredDeliveryTask =>
        t !== null && t.source.specId === String(spec.id) && t.teamBinding?.stepId === input.stepId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
    const prevScope = previousTask?.scopes.at(-1)

    const reasonLines = reasons.map(r => `- [${r.itemId}] ${r.actor} (${r.at}): ${r.reason}`).join('\n')
    let l1DraftId: string | null = null
    const hasReturnedItem = returnedItems.some(i => i.state === 'returned' || i.state === 'failed')
    if (this.l1DraftSink && hasReturnedItem) {
      try {
        const res = this.l1DraftSink.openOrRecreateForTeamReturn({
          projectId: prevScope?.implement.projectId ?? detail.spec.projectId,
          specId: String(spec.id),
          deliveryId: previousTask?.id ?? null,
          roundId: round.id,
          stepId: input.stepId,
          itemVersion: `${round.goal.version}:${targetItemIds.slice().sort().join(',')}`,
          targetSpecDigest: round.goal.value.specDigest,
          eventType: 'returned',
          hasReportAndAssignee: detail.permissions.includes('report') && (!step.assignee || step.assignee === detailRes.accountId),
          resolvesReportId: [...resolvesReportIds][0] ?? null,
          bindingId: previousTask?.teamBinding?.bindingId ?? null,
          reason: reasonLines || `步骤 ${input.stepId} 收到退回意见`,
          affectedAcceptanceIds: targetItemIds,
          adoptedSpecClauses: [],
          suggestedAllowedPaths: prevScope?.implement.paths ?? [],
        })
        l1DraftId = res.draft?.id ?? null
      } catch {}
    }
    return {
      readOnlyStart: true,
      specId: String(spec.id),
      l1DraftId,
      teamBinding: {
        mode: 'teamBound',
        projectId: detail.spec.projectId,
        teamSpecId: detail.spec.id,
        roundId: round.id,
        goalVersion: round.goal.version,
        stepId: input.stepId,
      },
      returnedOrigin: {
        roundId: round.id,
        stepId: input.stepId,
        itemIds: targetItemIds,
        reasons,
        resolvesReportIds: [...resolvesReportIds],
      },
      suggestedDraft: {
        goal: `针对团队退回/作废项起草修复（${targetItemIds.join(', ')}）`,
        deliverable: `修复以下团队退回/作废问题并补齐验证证据：\n${reasonLines || targetItemIds.join(', ')}`,
        items: targetItemIds,
        implementProjectId: prevScope?.implement.projectId ?? null,
        assistantId: prevScope?.implement.assistantId ?? null,
        paths: prevScope?.implement.paths ?? [],
      },
    }
  }

  /**
   * Initialize a cross-member handoff repair task on another device from a managed `.patch` (FR-07.2 / AC-10).
   * Strictly enforces `report + origin`, non-delegated, assignee match, non-invalidated source report,
   * baselineHead existence, byte-exact `losslessTreeOid` verification, fresh B `bindingId`, and zero private memory inheritance.
   */
  async initCrossMemberHandoff(rawInput: unknown): Promise<{
    deliveryId: string
    bindingId: string
    handoffOrigin: DeliveryHandoffOrigin
    candidate: DeliveryCandidate
  }> {
    const input = handoffInitSchema.parse(rawInput)
    const detailRes = await this.team.detail(input.teamSpecId, input.roundId) as unknown as {
      value: TeamSpecDetailView, freshness: 'online' | 'cached', accountId: string
    }
    if (detailRes.freshness !== 'online') {
      throw new WorkbenchError('UNAVAILABLE', '发起跨成员接力修复需在线连接团队服务。', 503)
    }
    const detail = detailRes.value
    const round = detail.round
    if (!round || !round.active || detail.spec.projectId !== input.projectId) {
      throw new WorkbenchError('CONFLICT', '目标团队轮次不存在、已结束或项目不匹配。', 409)
    }
    if (!detail.permissions.includes('report') || !detail.permissions.includes('origin')) {
      throw new WorkbenchError('FORBIDDEN', '跨成员接力修复要求当前团队账号同时具备项目 report 与 origin 权限（受托账号禁止接力）。', 403)
    }
    const step = round.goal.value.steps.find(s => s.id === input.stepId)
    if (!step) {
      throw new WorkbenchError('NOT_FOUND', `团队轮次中不存在步骤 ${input.stepId}。`, 404)
    }
    if (step.assignee && step.assignee !== detailRes.accountId) {
      throw new WorkbenchError(
        'FORBIDDEN',
        `步骤 ${input.stepId} 当前指派给 ${step.assignee}，需先由项目负责人改派给当前账号后方可发起接力修复（您仍可只读下载查看补丁）。`,
        403,
      )
    }

    const sourceReport = round.reports.find(r => r.id === input.reportId && r.input.step === input.stepId)
    if (!sourceReport) {
      throw new WorkbenchError('NOT_FOUND', '找不到指定的来源步骤报告。', 404)
    }
    if (sourceReport.invalidated || round.invalidations.some(i => i.reportId === sourceReport.id && i.item === undefined)) {
      throw new WorkbenchError('CONFLICT', '该来源报告已被负责人作废，禁止将其作为有效基线发起跨成员接力修复。', 409)
    }
    const artifact = sourceReport.input.deliveryArtifact
    if (!artifact?.patchArtifact?.digest || !artifact.baselineHead || !artifact.losslessTreeOid) {
      throw new WorkbenchError('CONFLICT', '来源报告未附带有效的受控 .patch 原件或无损树 OID，无法初始化接力工作区。', 409)
    }

    // Check local project repository matches artifact.repository AND has baselineHead commit
    const localRepo = await this.projectRepositoryIdentity(input.implementProjectId)
    if (localRepo !== artifact.repository) {
      throw new WorkbenchError(
        'CONFLICT',
        `本机所选工程仓库（${localRepo}）与来源补丁仓库（${artifact.repository}）不一致。`,
        409,
      )
    }
    const project = this.workbench.project(input.implementProjectId)
    const rootPath = getRoot(project)
    const pinned = await pinProjectCheckout(input.implementProjectId, rootPath)
    const hasBaseline = await verifyCommitExists(pinned.gitRoot, artifact.baselineHead)
    if (!hasBaseline) {
      throw new WorkbenchError(
        'CONFLICT',
        `本机 Git 仓库缺少来源基线提交 ${artifact.baselineHead.slice(0, 12)}，请先同步远端仓库后重试（原检出零改动）。`,
        409,
      )
    }

    // Download managed .patch (verifies origin permission + SHA-256)
    const downloaded = await this.team.downloadArtifact(input.projectId, artifact.patchArtifact.digest)

    // Prepare isolated worktree at baselineHead and verify lossless patch application + tree OID
    const deliveryId = newId()
    const pinnedAtBaseline = { ...pinned, expectedHead: artifact.baselineHead }
    // Verify pinned checkout root exists while allowing baseHead to be historical commit
    const candidate = await prepareCandidateWorktree({
      dataDir: this.store.directory,
      deliveryId,
      revision: 1,
      pinned: {
        ...pinnedAtBaseline,
        // prepareCandidateWorktree calls verifyPinnedCheckout on expectedHead; temporarily prepare via current HEAD then reset?
        // No: let's prepare at current pinned HEAD, then verify/reset worktree cleanly to baselineHead!
        expectedHead: pinned.expectedHead,
      },
    })

    try {
      // Detach/reset the isolated candidate branch strictly onto `artifact.baselineHead` (never touches main checkout!).
      const resetOut = await command('git', ['-C', candidate.worktree, 'reset', '--hard', artifact.baselineHead], AbortSignal.timeout(15_000))
      if (resetOut.code !== 0) {
        throw new WorkbenchError('CONFLICT', `无法在隔离候选工作树检出基线提交 ${artifact.baselineHead.slice(0, 12)}。`, 409)
      }
      candidate.baseHead = artifact.baselineHead

      await applyLosslessPatchToCandidate(candidate, downloaded.body, artifact.losslessTreeOid)

      // Establish a brand-new bindingId attributed strictly to member B!
      const bindingReceipt = await this.team.action({
        kind: 'bindWork',
        operationId: newId(),
        projectId: input.projectId,
        roundId: round.id,
        goalVersion: round.goal.version,
        step: input.stepId,
        candidate: round.goal.value.candidate,
        source: `跨成员接力修复 ${deliveryId}（源自 ${sourceReport.actor}/${sourceReport.id}）`,
      }) as { recordId: string }

      const handoffOrigin: DeliveryHandoffOrigin = {
        roundId: round.id,
        stepId: input.stepId,
        reportId: sourceReport.id,
        originalActor: sourceReport.actor,
        patchDigest: artifact.patchArtifact.digest,
        baselineHead: artifact.baselineHead,
        losslessTreeOid: artifact.losslessTreeOid,
      }

      const excluded = new Set(round.goal.value.exclusions.map(e => e.id))
      const stepItems = round.goal.value.items.filter(item => item.step === input.stepId && !excluded.has(item.id)).map(i => i.id)
      const sourceInfo = await this.delivery.source(input.localSpecId)
      const validSpecItemIds = sourceInfo.items.map(i => i.id)
      const selectedItems = stepItems.filter(id => validSpecItemIds.includes(id))
      const finalItems = selectedItems.length > 0 ? selectedItems : validSpecItemIds

      // Create brand-new read-only starting delivery task attributed to B (ZERO private memory/session/grant inheritance!)
      await this.delivery.createHandoffTask({
        deliveryId,
        specId: input.localSpecId,
        specVersion: sourceInfo.source.version,
        draft: {
          goal: input.goal || `跨成员接力修复（源自 ${sourceReport.actor} · 步骤 ${input.stepId}）`,
          deliverable: input.deliverable || `基于受控补丁 ${artifact.patchArtifact.digest.slice(0, 12)} 接力修复并补齐验证证据`,
          items: finalItems,
          implement: {
            projectId: input.implementProjectId,
            assistantId: input.assistantId,
            base: artifact.baselineHead,
            paths: input.paths,
          },
          review: null,
          reviewQuestion: null,
        },
        candidate,
        teamBinding: {
          mode: 'teamBound',
          projectId: input.projectId,
          teamSpecId: detail.spec.id,
          roundId: round.id,
          goalVersion: round.goal.version,
          stepId: input.stepId,
          repository: step.repository,
          specDigest: round.goal.value.specDigest,
          roundCandidate: round.goal.value.candidate,
          lockedItemIds: stepItems.length > 0 ? stepItems : finalItems,
          bindingId: bindingReceipt.recordId,
          bindingState: 'bound',
          driftReason: null,
          driftSpecChanged: false,
          accountId: detailRes.accountId,
          boundAt: new Date().toISOString(),
        },
        handoffOrigin,
      })

      this.onChanged?.()
      return { deliveryId, bindingId: bindingReceipt.recordId, handoffOrigin, candidate }
    } catch (error) {
      await removeCandidateWorktree(candidate).catch(() => {})
      throw error
    }
  }

  /**
   * Assemble account-scoped team context for BotOverviewService (FR-08 / AC-12).
   * Respects offline cached preservation, report-only revocation, view revocation, and account switching.
   */
  async overviewContext(): Promise<TeamOverviewContext> {
    if (!this.team.configured()) {
      return {
        configured: false,
        accountId: null,
        freshness: 'unavailable',
        readAt: null,
        permissionsByProject: new Map(),
        pendingByDelivery: new Map(),
        roundsBySpecKey: new Map(),
      }
    }

    const pendingSnap = await this.team.listAllPendingForCurrentAccount()
    if (!pendingSnap) {
      return {
        configured: true,
        accountId: null,
        freshness: 'unavailable',
        readAt: null,
        permissionsByProject: new Map(),
        pendingByDelivery: new Map(),
        roundsBySpecKey: new Map(),
      }
    }

    const permissionsByProject = new Map<string, Role[]>(
      pendingSnap.projects.map(p => [p.id, p.permissions]),
    )
    const pendingByDelivery = new Map<string, Array<Pending & { canSubmit: boolean }>>()
    for (const item of pendingSnap.items) {
      const key = item.deliveryId || `${item.action.projectId}:${item.specId}:${item.action.roundId}:${item.action.step}`
      const list = pendingByDelivery.get(key) ?? []
      list.push(item)
      pendingByDelivery.set(key, list)
    }

    // Collect distinct (projectId, teamSpecId, roundId) referenced by local team-bound tasks
    const deliveries = this.store.extensionRows(DELIVERY_TASK_KIND).map(asDeliveryTask)
    const roundKeys = new Map<string, { projectId: string, teamSpecId: string, roundId: string }>()
    for (const task of deliveries) {
      const b = task?.teamBinding
      if (!b || b.mode !== 'teamBound' || !b.projectId || !b.teamSpecId || !b.roundId) continue
      // Only fetch rounds for projects visible to the CURRENT account (view revocation / account switch isolation!).
      if (!permissionsByProject.has(b.projectId)) continue
      if (b.accountId && b.accountId !== pendingSnap.accountId) continue
      const key = `${b.projectId}:${b.teamSpecId}:${b.roundId}`
      if (!roundKeys.has(key)) roundKeys.set(key, { projectId: b.projectId, teamSpecId: b.teamSpecId, roundId: b.roundId })
    }

    const roundsBySpecKey = new Map<string, { detail: TeamSpecDetailView, freshness: 'online' | 'cached', readAt: string }>()
    await Promise.all([...roundKeys.entries()].map(async ([key, ref]) => {
      try {
        const res = await this.team.detail(ref.teamSpecId, ref.roundId) as unknown as {
          value: TeamSpecDetailView, freshness: 'online' | 'cached', readAt: string
        }
        roundsBySpecKey.set(key, { detail: res.value, freshness: res.freshness, readAt: res.readAt })
      } catch {
        // Offline or revoked: keep absent so revoked project stays hidden and offline uses cached if detail returned cached.
      }
    }))

    return {
      configured: true,
      accountId: pendingSnap.accountId,
      freshness: pendingSnap.freshness,
      readAt: pendingSnap.readAt,
      permissionsByProject,
      pendingByDelivery,
      roundsBySpecKey,
    }
  }
}
