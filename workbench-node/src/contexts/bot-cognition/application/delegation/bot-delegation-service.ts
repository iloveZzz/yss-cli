import type {
  DelegationCatalogEntry,
  DelegationTaskRecord,
  WorkbenchDelegationGuardrails,
} from '../../../../protocol/contracts/bot-delegation.js'
import { JobLedgerRepository } from '../../../../kernel/storage/job-ledger-repository.js'
import type { WorkbenchStore } from '../../../../store.js'
import type { Workbench } from '../../../spec-governance/index.js'
import { BotDirectoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import type { LocalBotsAdmin } from '../admin/local-bots-admin.js'
import { DelegationBatchService } from './delegation-batch-service.js'
import { DelegationDispatcher } from './delegation-dispatch.js'
import { DelegationExecutor } from './delegation-executor.js'
import { DelegationToolPack } from './delegation-tool-pack.js'
import {
  DelegationLedger,
  type DelegationCallerContext,
  type DelegationJobLedger,
  type DelegationOverviewQuery,
  type DelegationRuntimePorts,
  type DelegationSharedState,
  type DelegationToolBridge,
  type DelegationToolDefinition,
  type DelegationViewAccess,
} from './delegation-types.js'
import { DelegationViewService } from './delegation-view-service.js'

export type {
  DelegationCallerContext,
  DelegationJobLedger,
  DelegationOverviewQuery,
  DelegationRuntimePorts,
  DelegationToolBridge,
  DelegationToolDefinition,
  DelegationViewAccess,
}

export class BotDelegationService {
  private readonly ledger: DelegationLedger
  private readonly executor: DelegationExecutor
  private readonly batches: DelegationBatchService
  private readonly toolPack: DelegationToolPack
  private readonly views: DelegationViewService

  constructor(
    store: WorkbenchStore,
    workbench: Workbench,
    admin: LocalBotsAdmin,
    ports?: DelegationRuntimePorts,
    directoryRepo?: BotDirectoryRepository,
    jobLedger?: DelegationJobLedger,
  ) {
    const state: DelegationSharedState = {
      store,
      workbench,
      admin,
      directoryRepo: directoryRepo ?? ports?.directoryRepo ?? new BotDirectoryRepository(store),
      jobLedger: jobLedger ?? ports?.jobLedger ?? new JobLedgerRepository(store),
      ports,
      activeWriteClaims: new Map(),
      writeWaiters: new Map(),
      taskTimers: new Map(),
      syncWaiters: new Map(),
      pendingWakeupsByConv: new Map(),
      restartInterruptNotices: new Map(),
      lockPumpTimer: null,
      closed: false,
    }
    this.ledger = new DelegationLedger(state)
    this.executor = new DelegationExecutor(state, this.ledger)
    this.batches = new DelegationBatchService(state, this.ledger, this.executor)
    this.executor.bindCallbacks({
      cancel: (delegationId, reason, options) => this.batches.cancel(delegationId, reason, options),
      evaluateBatchConvergence: (settledTask, options) => this.batches.evaluateBatchConvergence(settledTask, options),
      drainQueuedWakeup: conversationId => this.batches.drainQueuedWakeup(conversationId),
    })
    const dispatcher = new DelegationDispatcher(state, this.ledger, this.executor)
    this.toolPack = new DelegationToolPack(state, this.ledger, dispatcher, this.batches)
    this.views = new DelegationViewService(state, this.ledger)
  }

  close(): void {
    this.executor.close()
  }

  getGuardrails(): WorkbenchDelegationGuardrails {
    return this.ledger.getGuardrails()
  }

  updateGuardrails(body: unknown): WorkbenchDelegationGuardrails {
    return this.ledger.updateGuardrails(body)
  }

  getTask(id: string): DelegationTaskRecord | null {
    return this.ledger.getTask(id)
  }

  startupReconcile(): void {
    this.batches.startupReconcile()
  }

  hasBlockingForAssistant(assistantId: string): boolean {
    return this.batches.hasBlockingForAssistant(assistantId)
  }

  hasBlockingForConversation(conversationId: string): boolean {
    return this.batches.hasBlockingForConversation(conversationId)
  }

  countTreeForConversation(conversationId: string): number {
    return this.batches.countTreeForConversation(conversationId)
  }

  onParentConversationDeleted(conversationId: string, cleanupDelegations: boolean): void {
    this.batches.onParentConversationDeleted(conversationId, cleanupDelegations)
  }

  onCategoryBInvalidated(conversationId: string, reason: string): void {
    this.batches.onCategoryBInvalidated(conversationId, reason)
  }

  discoverDelegateBots(caller: DelegationCallerContext): DelegationCatalogEntry[] {
    return this.toolPack.discoverDelegateBots(caller)
  }

  createToolBridge(caller: DelegationCallerContext): DelegationToolBridge | null {
    return this.toolPack.createToolBridge(caller)
  }

  onChildRoundWaitingInput(
    delegationId: string,
    waitType: 'writeApproval' | 'guiForeground' | 'guiUpload' | 'guiHandoff' | 'question' | 'structuredInput',
    waitingReason: string,
  ): void {
    this.executor.onChildRoundWaitingInput(delegationId, waitType, waitingReason)
  }

  onChildRoundInputResolved(delegationId: string): void {
    this.executor.onChildRoundInputResolved(delegationId)
  }

  async onRoundSettled(params: {
    conversationId: string
    jobId: string
    status: string
    delegationId?: string | null
    errorText?: string | null
    changedFiles?: string[]
  }): Promise<void> {
    await this.executor.onRoundSettled(params)
  }

  async cancel(
    delegationId: string,
    reason = '操作者手动中止',
    options?: { userInitiated?: boolean },
  ): Promise<DelegationTaskRecord> {
    return await this.batches.cancel(delegationId, reason, options)
  }

  async cancelAllForConversation(
    conversationId: string,
    reason = '操作者一键全部中止',
  ): Promise<{ canceledIds: string[] }> {
    return await this.batches.cancelAllForConversation(conversationId, reason)
  }

  reconcileUnverifiable(delegationId: string): DelegationTaskRecord {
    return this.batches.reconcileUnverifiable(delegationId)
  }

  async retry(delegationId: string, sharedRetryBatchId?: string): Promise<DelegationTaskRecord> {
    return await this.batches.retry(delegationId, sharedRetryBatchId)
  }

  async retryAllInterruptedForConversation(
    conversationId: string,
  ): Promise<{ retriedIds: string[]; skipped: Array<{ id: string; reason: string }> }> {
    return await this.batches.retryAllInterruptedForConversation(conversationId)
  }

  getActiveSummaryForPrompt(conversationId: string): string | null {
    return this.toolPack.getActiveSummaryForPrompt(conversationId)
  }

  listForConversation(conversationId: string, access: DelegationViewAccess) {
    return this.views.listForConversation(conversationId, access)
  }

  listOverview(query: DelegationOverviewQuery, access: DelegationViewAccess) {
    return this.views.listOverview(query, access)
  }

  getTraceTree(traceId: string, access: DelegationViewAccess) {
    return this.views.getTraceTree(traceId, access)
  }

  async getTaskFullReplyForView(
    delegationId: string,
    offset: number,
    limit: number,
    access: DelegationViewAccess,
    signal?: AbortSignal,
  ) {
    return await this.views.getTaskFullReplyForView(delegationId, offset, limit, access, signal)
  }
}
