import type {
  DelegationCatalogEntry,
  DelegationReceiptDecision,
  DelegationTaskRecord,
  WorkbenchDelegationGuardrails,
} from '../../../../protocol/contracts/bot-delegation.js'
import { JobLedgerRepository } from '../../../../kernel/storage/job-ledger-repository.js'
import { WorkbenchError } from '../../../../protocol.js'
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
  private readonly dispatcher: DelegationDispatcher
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
      lockPumpTimer: null,
      closed: false,
    }
    this.ledger = new DelegationLedger(state)
    this.executor = new DelegationExecutor(state, this.ledger)
    this.dispatcher = new DelegationDispatcher(state, this.ledger, this.executor)
    this.batches = new DelegationBatchService(state, this.ledger, this.executor, this.dispatcher)
    this.executor.bindCallbacks({
      assertStart: task => this.dispatcher.assertStart(task),
      assertSummaryMayStart: (id, manual) => this.batches.receipts.assertSummaryMayStart(id, manual),
      onSummaryAccepted: (id, job) => this.batches.receipts.onSummaryAccepted(id, job),
      onSummaryFailed: (id, error) => this.batches.receipts.onSummaryFailed(id, error),
      onRoundClosing: (id, job, status) => this.batches.receipts.onRoundClosing(id, job, status),
      onRoundClosed: (id, job) => this.batches.receipts.onRoundClosed(id, job),
      abortChildBatches: (task, reason) => this.batches.abortChildBatches(task, reason),
      cancel: (delegationId, reason, options) => this.batches.cancel(delegationId, reason, options),
      evaluateBatchConvergence: (settledTask, options) => this.batches.evaluateBatchConvergence(settledTask, options),
      drainQueuedWakeup: conversationId => this.batches.receipts.drainQueuedWakeup(conversationId),
    })
    this.toolPack = new DelegationToolPack(state, this.ledger, this.dispatcher, this.batches)
    this.views = new DelegationViewService(state, this.ledger)
  }

  get trees() { return this.executor.trees }

  close(): void {
    this.trees.closeHome()
    this.executor.close()
  }

  getGuardrails(): WorkbenchDelegationGuardrails {
    return this.ledger.getGuardrails()
  }

  updateGuardrails(body: unknown): WorkbenchDelegationGuardrails {
    return this.ledger.updateGuardrails(body)
  }

  get boardRuns() { return this.dispatcher.boardRuns }

  getTask(id: string): DelegationTaskRecord | null {
    return this.ledger.getTask(id)
  }

  startupReconcile(): void {
    this.batches.startupReconcile()
    void this.trees.startup().catch(() => {})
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

  correctCandidate(caller: DelegationCallerContext, delegationId: string, requestId: string, prompt: string, signal?: AbortSignal) {
    return this.dispatcher.followUpFromTool(caller, { delegationId, requestId, prompt, executionMode: 'async_notify', joinPolicy: 'all' }, signal)
  }

  delegateSelected(caller: DelegationCallerContext, inputs: readonly unknown[], signal?: AbortSignal): Promise<DelegationTaskRecord[]> {
    return this.dispatcher.delegateSelected(caller, inputs, signal)
  }

  verifyChannelTask(id: string) {
    return this.ledger.verifyChannelTask(this.ledger.requireTask(id))
  }

  audienceProof(matterId: string, id: string) {
    const rows = this.ledger.allTasks().filter(t => t.matterId === matterId &&
      (t.callerAssistantId === id || t.calleeAssistantId === id)).sort((a,b) => b.createdAt.localeCompare(a.createdAt))
    const last = rows[0]
    return last?.callerAssistantId === id ? last.callerDigest : last?.recipientDigest
  }

  checkTransfer(matterId: string, batchId: string) {
    return this.batches.receipts.checkTransfer(matterId, batchId)
  }

  transferReceipt(matterId: string, approval: import('../../../../protocol/contracts/bot-matter.js').ReceiptTransfer) {
    return this.batches.receipts.transfer(matterId, approval)
  }

  verifyTransfer(jobId: string, assistantId: string, digest: string) {
    return this.batches.receipts.verifyTransfer(jobId, assistantId, digest)
  }

  processReceipt(jobId: string, delegationId: string, decision: DelegationReceiptDecision, reason: string) {
    return this.batches.receipts.processReceipt(jobId, delegationId, decision, reason)
  }

  reconcileProcessed(matterId: string, batchId: string, jobId: string) {
    return this.batches.receipts.reconcileProcessed(matterId,batchId,jobId)
  }

  /** Called without yielding between the last check and the round's durable acceptance. */
  assertRoundMayStart(
    delegation?: { delegationId: string; attempt?: number; matterInvitationId?: string },
    wakeup?: { batchId: string; manualSummary?: boolean; transfer?: { requestId: string } },
    request?: { requestId: string; assistantId: string; prompt: string },
  ): void {
    if (delegation) {
      const task = this.ledger.requireTask(delegation.delegationId)
      if (task.status !== 'queued' || !task.startRequestId
          || task.matterInvitationId !== delegation.matterInvitationId
          || task.attemptCount !== delegation.attempt || Date.parse(task.deadlineAt) <= Date.now()) {
        throw new WorkbenchError('CONFLICT', '原委派已停止、过期或尝试已变化，不能启动。', 409)
      }
      this.dispatcher.assertStart(task)
    }
    if (wakeup) this.batches.receipts.assertSummaryMayStart(wakeup.batchId, wakeup.manualSummary, wakeup.transfer?.requestId, request)
  }

  resumeMatter(matterId: string): Promise<void> {
    return this.batches.resumeMatter(matterId)
  }

  cancelMatter(matterId: string): Promise<void> {
    return this.batches.cancelMatter(matterId)
  }

  recoverSummaries(conversationId: string, matterId?: string | null, batchId?: string, manual = false) {
    return this.batches.receipts.recoverSummaries(conversationId, matterId, batchId, manual)
  }

  onChildRoundWaitingInput(
    delegationId: string,
    waitType: 'writeApproval' | 'guiForeground' | 'guiUpload' | 'guiHandoff' | 'question' | 'structuredInput',
    waitingReason: string,
    jobId?: string,
  ): void {
    this.executor.onChildRoundWaitingInput(delegationId, waitType, waitingReason, jobId)
  }

  onChildRoundInputResolved(delegationId: string, jobId?: string): void {
    this.executor.onChildRoundInputResolved(delegationId, jobId)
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

  getActiveSummaryForPrompt(conversationId: string, matterId?: string | null): string | null {
    return this.toolPack.getActiveSummaryForPrompt(conversationId, matterId)
  }

  listForConversation(conversationId: string, access: DelegationViewAccess) {
    return this.views.listForConversation(conversationId, access)
  }

  listOverview(query: DelegationOverviewQuery, access: DelegationViewAccess) {
    return this.views.listOverview(query, access)
  }

  boardCollaborations(access: DelegationViewAccess) {
    return this.views.boardCollaborations(access)
  }

  listSummaryTasks(access: DelegationViewAccess) {
    return this.views.listSummaryTasks(access)
  }

  removeAttention(id: string, revision: string) {
    return this.ledger.removeAttention(id, revision)
  }

  summarizeWorktrees(access: DelegationViewAccess, projectId?: string) {
    return this.views.summarizeWorktrees(access, projectId)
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
    attempt?: number,
  ) {
    return await this.views.getTaskFullReplyForView(delegationId, offset, limit, access, signal, attempt)
  }
}
