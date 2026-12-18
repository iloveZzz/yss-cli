import type { z } from 'zod'
import { deliveryInputs } from './delivery-continuity.js'
import type { StoredMandate } from '../bot-mandate-types.js'
import { readBoundSpec } from './team-source.js'
import { verifyPinnedCheckout, type ScopedVerifierService, type DeliveryCandidate } from '../../../execution-sandbox/index.js'
import type { Workbench } from '../../../spec-governance/index.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import { DeliveryRepository } from '../../infrastructure/delivery-autonomy-repositories.js'
import {
  assertPlatformSupported,
  commandSchema,
  draftSchema,
  type AcceptanceEntry,
  type DeliveryHandoffOrigin,
  type DeliveryScope,
  type DeliveryTeamBinding,
  type InFlightRun,
  type StoredDeliveryTask,
  type StoredFrozenRef,
  type StoredFrozenSnapshot,
} from '../bot-delivery-types.js'
import { requireLive, requireScope } from './delivery-access.js'
import {
  decideDeliveryAcceptance,
  listAcceptanceRequests,
  listReceiptsForJob,
  prepareDeliveryAcceptance,
  recordDeliveryReview,
  recordMandateAutoReview,
} from './delivery-acceptance-service.js'
import {
  attachDeliveryEvidenceBasis,
  commitMandateFreeze,
  exportFrozenPatch,
  freezeDeliveryCandidate,
  readDeliveryEvidence,
  readFrozenSnapshot,
  recordDeliveryEvidence,
  verifyDeliveryCiEvidence,
} from './delivery-freeze-service.js'
import {
  computeAcceptanceBasis,
  inspectAssistantScope,
  loadDeliveryTask,
  verifySpecSourceUnchanged,
  type BotDeliveryServiceDeps,
  type DeliveryCognitionPorts,
  type DeliveryRuntimeContext,
} from './delivery-helpers.js'
import {
  cancelDeliveryTask,
  changeTrash,
  createDeliveryTask,
  createHandoffDeliveryTask,
  getDeliveryTaskRecord,
  getDeliveryView,
  hasActiveManualRound,
  invalidatePreparedAttemptsForProject,
  listActiveTeamCandidatesForSpec,
  listDeliveries,
  prepareDeliveryWorkspace,
  readDeliverySource,
  reviseDeliveryTask,
  startupReconcileDeliveries,
} from './delivery-lifecycle-service.js'
import {
  cancelDeliveryJob,
  checkDeliveryJobVisibility,
  closeDeliveryRuns,
  prepareDeliveryRound,
  readDeliveryPreview,
  readDeliveryRound,
  reconcileDeliveryRound,
} from './delivery-round-prepare.js'
import { sendDeliveryRound } from './delivery-runner.js'

export type { BotDeliveryServiceDeps, DeliveryCognitionPorts }
export {
  asDeliveryTask,
  DELIVERY_CANDIDATE_KIND,
  DELIVERY_FROZEN_KIND,
  DELIVERY_MAX_ROUNDS,
  DELIVERY_REQUEST_KIND,
  DELIVERY_SESSION_KIND,
  DELIVERY_TASK_KIND,
  type AcceptanceEntry,
  type DeliveryScope,
  type ResolvedTarget,
  type StoredDeliveryTask,
  type StoredFrozenChange,
  type StoredFrozenRef,
  type StoredFrozenSnapshot,
} from '../bot-delivery-types.js'

export class BotDeliveryService {
  private readonly activeRuns = new Map<string, InFlightRun>()
  private readonly dispatching = new Map<string, string>()
  private readonly canceling = new Set<string>()
  private readonly accepting = new Map<string, string>()
  private readonly preparingWorkspaces = new Set<string>()
  private closing = false
  private mandateOccupancyChecker?: (deliveryId: string) => boolean
  private readonly ctx: DeliveryRuntimeContext

  constructor(
    workbench: Workbench,
    onChanged?: () => void,
    deps?: BotDeliveryServiceDeps,
  ) {
    const store = workbench.store
    const deliveryRepo = deps?.deliveryRepo ?? new DeliveryRepository(store)
    this.ctx = {
      workbench,
      store,
      deliveryRepo,
      deps,
      onChanged,
      activeRuns: this.activeRuns,
      dispatching: this.dispatching,
      canceling: this.canceling,
      accepting: this.accepting,
      preparingWorkspaces: this.preparingWorkspaces,
      isClosing: () => this.closing,
      setClosing: (value: boolean) => { this.closing = value },
      isMandateOccupied: (deliveryId: string) => Boolean(this.mandateOccupancyChecker?.(deliveryId)),
      findJob: deps?.findJob ?? (() => null),
      findBotCatalog: deps?.findBotCatalog ?? (() => null),
      findAssistantOptions: deps?.findAssistantOptions ?? (() => null),
    }
  }

  setMandateOccupancyChecker(checker: (deliveryId: string) => boolean): void {
    this.mandateOccupancyChecker = checker
  }

  invalidatePreparedAttemptsForProject(projectId: string, reason: string, inTx = false, cutoff?: string): number {
    return invalidatePreparedAttemptsForProject(this.ctx, projectId, reason, inTx, cutoff)
  }

  hasActiveManualRound(deliveryId: string): boolean {
    return hasActiveManualRound(this.ctx, deliveryId)
  }

  getTaskRecord(deliveryId: string): { task: StoredDeliveryTask, scope: DeliveryScope, candidate: DeliveryCandidate | null } {
    return getDeliveryTaskRecord(this.ctx, deliveryId)
  }

  inspectAssistantConfig(
    assistantId: string,
    projectId: string,
    paths: readonly string[],
    requireEdit: boolean,
  ) {
    return inspectAssistantScope(this.ctx, assistantId, projectId, paths, requireEdit)
  }

  readBoundSpec(task: StoredDeliveryTask, items?: readonly string[]): string {
    return readBoundSpec(this.ctx.workbench, task, items)
  }

  verifyFrozenInputs(task: StoredDeliveryTask, frozen: StoredFrozenSnapshot): void {
    deliveryInputs(this.ctx.store, task, undefined, frozen)
  }

  async verifySpecUnchanged(deliveryId: string, mandate?: StoredMandate) {
    const task = loadDeliveryTask(this.ctx, deliveryId)
    if (mandate) {
      const scope = task.scopes.at(-1)
      if (!scope || mandate.deliveryId !== task.id || mandate.specId !== task.source.specId ||
          mandate.specVersion !== task.source.version || mandate.specDigest !== task.source.artifactDigest ||
          mandate.implement.projectId !== scope.implement.projectId || mandate.implement.assistantId !== scope.implement.assistantId ||
          (mandate.candidateKey ? mandate.candidateKey !== scope.candidateKey : task.scopes.length > 1) ||
          mandate.selectedItemIds.length !== scope.items.length || scope.items.some(item => !mandate.selectedItemIds.includes(item.id)) ||
          (mandate.teamBindingId && task.teamBinding?.mode !== 'teamBound') ||
          ['stopPending', 'canceling', 'canceled', 'passed', 'returned'].includes(task.status)) {
        throw new WorkbenchError('CONFLICT', '原委托与当前执行人、范围、候选或授权状态不一致。', 409)
      }
    }
    if (mandate && task.teamBinding?.mode === 'teamBound') {
      const binding = task.teamBinding
      const sameBinding = mandate.teamBindingId ? binding.bindingId === mandate.teamBindingId
        : Boolean(binding.boundAt && binding.boundAt <= mandate.issuedAt)
      if (task.source.version !== mandate.specVersion || !sameBinding) {
        throw new WorkbenchError('CONFLICT', '原委托与当前团队作业绑定不一致，不能沿用旧授权。', 409)
      }
    }
    const window = await verifySpecSourceUnchanged(this.ctx, task)
    if (mandate) deliveryInputs(this.ctx.store, task, mandate)
    return window
  }

  /** Only validation of the original isolated candidate. It cannot edit, freeze, or accept a delivery. */
  async verifyScheduledCandidate(
    deliveryId: string, verifiers: ScopedVerifierService, ids: string[], timeoutMs: number, signal: AbortSignal,
    assertActive: () => void,
  ) {
    const { task, scope, candidate } = this.getTaskRecord(deliveryId)
    const { projectId, checkout } = scope.implement
    if (!candidate || candidate.key !== scope.candidateKey || candidate.deliveryId !== deliveryId ||
        !this.ctx.deps?.acquireProjectWriteClaim) throw new WorkbenchError('CONFLICT', '没有可核实的独立候选。', 409)
    this.ctx.deps.assertProjectNotLockedByRecovery?.(this.ctx.store, projectId)
    const claim = await this.ctx.deps.acquireProjectWriteClaim(checkout.rootPath, '核验候选 · ' + task.source.title)
    const results = []
    try {
      for (const id of ids) {
        await this.verifySpecUnchanged(deliveryId)
        await verifyPinnedCheckout(checkout)
        assertActive()
        signal.throwIfAborted()
        if (this.hasActiveManualRound(deliveryId) || this.mandateOccupancyChecker?.(deliveryId) ||
            this.getTaskRecord(deliveryId).task.version !== task.version || verifiers.hasActiveWorktreeLease(candidate.worktree)) {
          throw new WorkbenchError('CONFLICT', '原任务有在途执行、版本变化或未核对的进程。', 409)
        }
        const verifier = verifiers.listProjectVerifiers(projectId).items.find(v => v.id === id && v.enabled)
        if (!verifier) throw new WorkbenchError('CONFLICT', '受控验证项已停用。', 409)
        const credential = await verifiers.runVerifier({
          store: this.ctx.store, projectId, candidate, verifier, deliveryId, signal,
          mainCheckoutRoot: checkout.rootPath, commonGitDir: checkout.gitBaseline.commonDir,
          timeoutMs: Math.min(timeoutMs, verifier.defaultTimeoutMs),
        })
        results.push({ id: credential.id, name: verifier.name, status: credential.status })
        if (credential.status !== 'passed') break
      }
      assertActive()
      return results
    } finally { claim.release() }
  }

  commitMandateFreeze(params: Parameters<typeof commitMandateFreeze>[1]): Promise<{ frozen: StoredFrozenSnapshot, evidenceIds: string[] }> {
    return commitMandateFreeze(this.ctx, params)
  }

  recordMandateAutoReview(params: {
    deliveryId: string
    mandateId: string
    mandateRevision: number
    frozenId: string
    report: string
  }): { reviewId: string, jobId: string } {
    return recordMandateAutoReview(this.ctx, params)
  }

  acceptanceBasis(task: StoredDeliveryTask, frozen: StoredFrozenRef) {
    return computeAcceptanceBasis(this.ctx, task, frozen)
  }

  prepareAcceptance(id: string, body: unknown, entry: AcceptanceEntry) {
    return prepareDeliveryAcceptance(this.ctx, id, body, entry)
  }

  acceptanceRequests(task: StoredDeliveryTask, entry: AcceptanceEntry) {
    return listAcceptanceRequests(this.ctx, task, entry)
  }

  receiptsForJob(jobId: string) {
    return listReceiptsForJob(this.ctx, jobId)
  }

  listActiveTeamCandidatesForSpec(specId: string) {
    return listActiveTeamCandidatesForSpec(this.ctx, specId)
  }

  list(specId?: string, bin?: 'active'|'trash'|'all') {
    return listDeliveries(this.ctx, specId, bin)
  }

  source(specId: string) {
    return readDeliverySource(this.ctx, specId)
  }

  get(id: string, specId?: string, entry?: AcceptanceEntry) {
    return getDeliveryView(this.ctx, id, specId, entry)
  }

  frozen(id: string, versionId: string, options: { requirePassed?: boolean } = {}) {
    return readFrozenSnapshot(this.ctx, id, versionId, options)
  }

  frozenPatch(id: string, versionId: string, options: { requirePassed?: boolean } = {}) {
    return exportFrozenPatch(this.ctx, id, versionId, options)
  }

  evidence(id: string, evidenceId: string) {
    return readDeliveryEvidence(this.ctx, id, evidenceId)
  }

  round(id: string, attemptId: string) {
    return readDeliveryRound(this.ctx, id, attemptId)
  }

  preview(id: string, requestId: string) {
    return readDeliveryPreview(this.ctx, id, requestId)
  }

  create(id: string, body: unknown) {
    return createDeliveryTask(this.ctx, id, body)
  }

  createHandoffTask(params: {
    deliveryId: string
    specId: string
    specVersion: string
    draft: z.infer<typeof draftSchema>
    candidate: DeliveryCandidate
    teamBinding: DeliveryTeamBinding
    handoffOrigin: DeliveryHandoffOrigin
  }) {
    return createHandoffDeliveryTask(this.ctx, params)
  }

  /** Execute one state-transition command on a delivery task with optimistic version lock. */
  async command(id: string, body: unknown, entry: AcceptanceEntry = 'workbench') {
    assertPlatformSupported()
    const taskId = opaqueId.parse(id)
    const cmd = commandSchema.parse(body)
    if (cmd.action === 'decide') return decideDeliveryAcceptance(this.ctx, taskId, cmd, entry)
    const task = loadDeliveryTask(this.ctx, taskId)
    if (task.version !== cmd.version || this.accepting.has(task.id)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '交付任务正在核对或已更新，请刷新当前状态后重试。', 409)
    }
    if (cmd.action === 'trash' || cmd.action === 'restore') return changeTrash(this.ctx, task, cmd)
    requireLive(task)
    requireScope(this.ctx, task)
    if (cmd.action !== 'cancel' && (task.status === 'admissionPending' || task.status === 'canceling')) {
      throw new WorkbenchError('CONFLICT', '原派发或取消仍待核对，请先处理原请求。', 409)
    }

    switch (cmd.action) {
      case 'revise':
        return reviseDeliveryTask(this.ctx, task, cmd.draft, cmd.specVersion)
      case 'workspace':
        return prepareDeliveryWorkspace(this.ctx, task)
      case 'prepare':
        return prepareDeliveryRound(this.ctx, task, cmd.requestId, cmd.input)
      case 'freeze':
        return freezeDeliveryCandidate(this.ctx, task, cmd.manualBasis)
      case 'evidence':
        return recordDeliveryEvidence(this.ctx, task, cmd)
      case 'attachEvidence':
        return attachDeliveryEvidenceBasis(this.ctx, task, cmd)
      case 'verifyGitlabCi':
      case 'verifyCi':
        return verifyDeliveryCiEvidence(this.ctx, task, cmd)
      case 'review':
        return recordDeliveryReview(this.ctx, task, cmd)
      case 'cancel':
        return cancelDeliveryTask(this.ctx, task)
    }
  }

  send(id: string, requestId: string, body?: unknown) {
    return sendDeliveryRound(this.ctx, id, requestId, body)
  }

  reconcile(id: string, requestId: string, stop: boolean): Promise<{ state: 'notAccepted' | 'stopPending' | 'accepted' }> {
    return reconcileDeliveryRound(this.ctx, id, requestId, stop)
  }

  checkJobVisibility(job: ModelRow): void {
    checkDeliveryJobVisibility(this.ctx, job)
  }

  startupReconcile(): Promise<void> {
    return startupReconcileDeliveries(this.ctx)
  }

  cancelJob(jobId: string): ModelRow | null {
    return cancelDeliveryJob(this.ctx, jobId)
  }

  close(): Promise<void> {
    return closeDeliveryRuns(this.ctx)
  }
}
