import { JobLedgerRepository } from '../../../../kernel/storage/job-ledger-repository.js'
import type { WorkbenchStore } from '../../../../store.js'
import { BotDirectoryRepository, BotMemoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import type { BotMemoryFactsService } from '../../infrastructure/bot-memory-facts.js'
import type { LocalBotsAdmin } from '../admin/local-bots-admin.js'
import type { BotContextSyncService } from '../bot-context-sync.js'
import type { ZeroToolRuntimeLookup } from '../handoff/handoff-runtime.js'
import { BotDistillService } from './distill-service.js'
import { BotTidyService } from './tidy-service.js'
import type {
  BotMemoryEvolutionDeps,
  DistillModelRunner,
  DistillTargetKind,
  MemoryEvolutionActor,
  MemoryEvolutionCallbacks,
  StoredDistillRun,
  StoredTidyPlan,
  TidyModelRunner,
  TidyScope,
} from './types.js'

/**
 * Memory Evolution Service implementing FR-06 (/learn Smart Distillation) and FR-07 (Guided Tidy-up).
 * Strictly zero-tool, zero-write analysis, human-gated confirmation, single-flight concurrency locks,
 * cold-restart -> failed (zero silent rerun), and emergency stop support during `stalled`.
 */
export class BotMemoryEvolutionService {
  private callbacks: MemoryEvolutionCallbacks
  private readonly distill: BotDistillService
  private readonly tidy: BotTidyService

  constructor(
    store: WorkbenchStore,
    memoryFacts: BotMemoryFactsService,
    botsAdmin: LocalBotsAdmin,
    contextSync: BotContextSyncService,
    deps: BotMemoryEvolutionDeps = {},
  ) {
    const directoryRepo = deps.directoryRepo ?? new BotDirectoryRepository(store)
    const memoryRepo = deps.memoryRepo ?? new BotMemoryRepository(store)
    const jobLedger = deps.jobLedger ?? new JobLedgerRepository(store)
    if (deps.findDelivery || deps.findMandate) {
      memoryFacts.setDocumentLookup((kind, id) =>
        (kind === 'delivery' ? deps.findDelivery : deps.findMandate)?.(id) ?? null)
    }
    const runtimeLookup: ZeroToolRuntimeLookup = {
      directoryRepo,
      findDelivery: deps.findDelivery,
      findMandate: deps.findMandate,
    }
    this.callbacks = {
      isStalled: deps.isStalled,
      isConversationBusy: deps.isConversationBusy,
      onChanged: deps.onChanged,
    }
    const getCallbacks = () => this.callbacks
    this.distill = new BotDistillService({
      store,
      memoryFacts,
      contextSync,
      directoryRepo,
      memoryRepo,
      jobLedger,
      runtimeLookup,
      findDelivery: deps.findDelivery,
      findMandate: deps.findMandate,
      findDeliveryCycle: deps.findDeliveryCycle,
      getCallbacks,
    })
    this.tidy = new BotTidyService({
      store,
      memoryFacts,
      botsAdmin,
      directoryRepo,
      memoryRepo,
      runtimeLookup,
      getCallbacks,
    })
  }

  setCallbacks(callbacks: Partial<MemoryEvolutionCallbacks>): void {
    this.callbacks = { ...this.callbacks, ...callbacks }
  }

  setDistillRunnerOverride(runner: DistillModelRunner | undefined): void {
    this.distill.setRunnerOverride(runner)
  }

  setTidyRunnerOverride(runner: TidyModelRunner | undefined): void {
    this.tidy.setRunnerOverride(runner)
  }

  /** FR-06.1 & FR-07.2: Cold-restart forces all in-flight distilling/analyzing tasks straight to `failed` (zero silent rerun). */
  startupReconcile(): void {
    const now = new Date().toISOString()
    this.distill.reconcileInFlight(now)
    this.tidy.reconcileInFlight(now)
  }

  /** Cleanup pending proposals/plans/runs when an assistant, channel, conversation, or project is deleted/archived/revoked. */
  cleanupByTarget(filter: {
    assistantId?: string
    projectId?: string
    conversationIds?: readonly string[]
  }): void {
    this.distill.cleanupByTarget(filter)
    this.tidy.cleanupByTarget(filter)
  }

  // ==================== FR-06: /learn Smart Distillation ====================

  listDistillRuns(targetKind?: DistillTargetKind, targetId?: string, actor?: MemoryEvolutionActor): StoredDistillRun[] {
    return this.distill.listDistillRuns(targetKind, targetId, actor)
  }

  getDistillRun(runId: string, actor?: MemoryEvolutionActor): StoredDistillRun {
    return this.distill.getDistillRun(runId, actor)
  }

  async runDistill(
    targetKind: DistillTargetKind,
    targetId: string,
    actor?: MemoryEvolutionActor,
    detached = false,
  ): Promise<StoredDistillRun> {
    return this.distill.runDistill(targetKind, targetId, actor, detached)
  }

  stopDistill(
    runId: string,
    stalled = false,
    actor?: MemoryEvolutionActor,
  ): { run: StoredDistillRun, stalledNotice: string | null } {
    return this.distill.stopDistill(runId, stalled, actor)
  }

  /** Abort all in-flight distillation and tidy-up controllers during graceful server shutdown. */
  close(): void {
    this.distill.close()
    this.tidy.close()
  }

  // ==================== FR-07: Guided Tidy-up ====================

  listTidyPlans(scope?: TidyScope, ownerId?: string, actor?: MemoryEvolutionActor): StoredTidyPlan[] {
    return this.tidy.listTidyPlans(scope, ownerId, actor)
  }

  getTidyPlan(planId: string): StoredTidyPlan {
    return this.tidy.getTidyPlan(planId)
  }

  async runTidyAnalysis(
    scope: TidyScope,
    rawOwnerId: string,
    actor?: MemoryEvolutionActor,
  ): Promise<StoredTidyPlan> {
    return this.tidy.runTidyAnalysis(scope, rawOwnerId, actor)
  }

  stopTidy(
    planId: string,
    stalled = false,
    actor?: MemoryEvolutionActor,
  ): { plan: StoredTidyPlan, stalledNotice: string | null } {
    return this.tidy.stopTidy(planId, stalled, actor)
  }

  dismissTidyPlan(planId: string, actor?: MemoryEvolutionActor): StoredTidyPlan {
    return this.tidy.dismissTidyPlan(planId, actor)
  }

  applyTidyPlan(
    planId: string,
    selectedOpIds: readonly string[],
    actor?: MemoryEvolutionActor,
  ): { plan: StoredTidyPlan, journalId: string } {
    return this.tidy.applyTidyPlan(planId, selectedOpIds, actor)
  }
}
