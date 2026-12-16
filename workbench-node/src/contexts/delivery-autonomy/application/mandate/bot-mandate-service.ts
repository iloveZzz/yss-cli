import type { ScopedVerifierService } from '../../../execution-sandbox/index.js'
import type { Workbench } from '../../../spec-governance/index.js'
import {
  DeliveryRepository,
  MandateRepository,
} from '../../infrastructure/delivery-autonomy-repositories.js'
import type { StoredQueueItem, UnifiedQueueService } from '../../infrastructure/unified-queue.js'
import type {
  StoredMandate,
  StoredMandateCycle,
} from '../bot-mandate-types.js'
import type { BotDeliveryService } from '../delivery/bot-delivery-service.js'
import { runDefaultAutoReviewExecutor } from './mandate-auto-review.js'
import {
  closeMandateExecutions,
  handleMandateQueueDispatch,
} from './mandate-cycle-executor.js'
import { runDefaultSubTurnExecutor } from './mandate-subturn-runner.js'
import {
  getMandateRecord,
  hasOccupyingMandate,
  listMandatesForDelivery,
  type MandateAdmission,
  type BotMandateServiceDeps,
  type MandateCognitionPorts,
  type MandateRuntimeContext,
} from './mandate-helpers.js'
import {
  issueMandate,
  revokeMandate,
  startupReconcileMandates,
  suspendRunningForProjectCategoryB,
  syncMandateFromQueueItem,
  verifyBeforeQueueResume,
} from './mandate-issuance-service.js'
import { resolveMandateSuspension } from './mandate-suspension-service.js'

export type { BotMandateServiceDeps, MandateCognitionPorts }
export {
  BOT_MANDATE_CYCLE_KIND,
  BOT_MANDATE_KIND,
  BOT_MANDATE_RECEIPT_KIND,
  WORKBENCH_BUDGET_CEILINGS,
  type AutoReviewExecutionContext,
  type BotMandateServiceOptions,
  type LockedAutoReviewConfig,
  type MandateAutoReviewExecutor,
  type MandateBudget,
  type MandateEscalation,
  type MandateLockedSkill,
  type MandateReadOnlyToolTrace,
  type MandateStatus,
  type MandateSubTurnExecutor,
  type MandateSuspendCategory,
  type PendingBusinessQuestion,
  type StoredMandate,
  type StoredMandateCycle,
  type SubTurnExecutionContext,
  type SubTurnExecutionResult,
} from '../bot-mandate-types.js'

export class BotMandateService {
  private readonly activeControllers = new Map<string, AbortController>()
  private readonly activeDispatches = new Map<string, Promise<void>>()
  private readonly pendingCategoryBSuspend = new Map<string, string>()
  private readonly ctx: MandateRuntimeContext

  constructor(
    workbench: Workbench,
    delivery: BotDeliveryService,
    verifiers: ScopedVerifierService,
    queue: UnifiedQueueService,
    onChanged?: () => void,
    options: BotMandateServiceDeps = {},
  ) {
    const store = workbench.store
    const mandateRepo = options.mandateRepo ?? new MandateRepository(store)
    const deliveryRepo = options.deliveryRepo ?? new DeliveryRepository(store)
    const ctx: MandateRuntimeContext = {
      workbench,
      store,
      delivery,
      verifiers,
      queue,
      mandateRepo,
      deliveryRepo,
      unitOfWork: options.unitOfWork,
      onChanged,
      deps: options,
      activeControllers: this.activeControllers,
      activeDispatches: this.activeDispatches,
      pendingCategoryBSuspend: this.pendingCategoryBSuspend,
      capabilityProbe: options.capabilityProbe ?? (force => verifiers.capability(force)),
      subTurnExecutor: options.subTurnExecutor ?? (execCtx => runDefaultSubTurnExecutor(ctx, execCtx)),
      autoReviewExecutor: options.autoReviewExecutor ?? (execCtx => runDefaultAutoReviewExecutor(ctx, execCtx)),
      requireRuntimeProbeOnIssue: options.requireRuntimeProbeOnIssue ?? options.requireDshProbeOnIssue ?? true,
      findAssistantOptions: options.findAssistantOptions ?? (() => null),
      findTriageItem: options.findTriageItem ?? (() => null),
    }
    this.ctx = ctx

    // Wire mode mutual exclusion in BotDeliveryService (FR-01.2 / AC-13).
    delivery.setMandateOccupancyChecker(deliveryId => this.hasOccupyingMandate(deliveryId))

    // Register unified queue handler for Mandate items.
    queue.registerHandler('botMandate', item => handleMandateQueueDispatch(this.ctx, item))
  }

  protectProjectFactsInTx(projectId: string, reason: string) {
    this.ctx.mandateRepo.protectProjectFactsInTx(projectId, reason)
  }

  suspendRunningForProjectCategoryB(projectId: string, reason: string, cutoff?: string): number {
    return suspendRunningForProjectCategoryB(this.ctx, projectId, reason, cutoff)
  }

  syncFromQueueItem(item: StoredQueueItem): void {
    syncMandateFromQueueItem(this.ctx, item)
  }

  hasOccupyingMandate(deliveryId: string): boolean {
    return hasOccupyingMandate(this.ctx, deliveryId)
  }

  listForDelivery(deliveryId: string): StoredMandate[] {
    return listMandatesForDelivery(this.ctx, deliveryId)
  }

  getMandate(mandateId: string): { mandate: StoredMandate, cycle: StoredMandateCycle, queueItem: StoredQueueItem | null } {
    return getMandateRecord(this.ctx, mandateId)
  }

  countActiveMandates(): number {
    return this.ctx.mandateRepo.countActiveMandates()
  }

  verifyBeforeQueueResume(
    queueItem: StoredQueueItem,
    options: { acknowledgeExternalModification?: boolean } = {},
  ): Promise<void> {
    return verifyBeforeQueueResume(this.ctx, queueItem, options)
  }

  issue(
    deliveryId: string,
    body: unknown,
    admission?: MandateAdmission,
  ): Promise<{ mandate: StoredMandate, cycle: StoredMandateCycle, queueItem: StoredQueueItem }> {
    return issueMandate(this.ctx, deliveryId, body, admission)
  }

  revoke(mandateId: string, body: unknown): Promise<StoredMandate> {
    return revokeMandate(this.ctx, mandateId, body)
  }

  startupReconcile(): void {
    startupReconcileMandates(this.ctx)
  }

  resolveSuspension(
    mandateId: string,
    body: unknown,
  ): Promise<{ mandate: StoredMandate, cycle: StoredMandateCycle, queueItem: StoredQueueItem | null }> {
    return resolveMandateSuspension(this.ctx, mandateId, body)
  }

  close(): Promise<void> {
    return closeMandateExecutions(this.ctx)
  }
}
