import { scopedEvidence } from './turn-review.js'
import { playbookEvidence } from './playbook.js'
import { shareHistory } from './channel-memory.js'
import { DirectHandoffs } from './direct-handoffs.js'
import { answerChannelQuestion, readChannelAnswers } from './channel-answers.js'
import type { ScopeAccess } from '../related-folders.js'
import { selectChannelMember } from './channel-selector.js'
import { resumeWaitingConsultation, retryConsultation } from './channel-consultations.js'
import type { Workbench } from '../../../spec-governance/index.js'
import { JobLedgerRepository } from '../../../../kernel/storage/job-ledger-repository.js'
import type { ModelRow, WorkbenchStore } from '../../../../store.js'
import { BotDirectoryRepository, BotMemoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import type { StoredBotWatcher } from '../../infrastructure/bot-watchers.js'
import type { LocalBotsAdmin } from '../admin/local-bots-admin.js'
import { BotAutoTitleService } from '../bot-auto-title.js'
import { buildBotRoundTrace } from '../local-bot-trace.js'
import type { LocalBots } from '../local-bots.js'
import {
  answerRoundInput,
  buildRoundEvidence,
  cancelRoundJob,
  closeRounds,
  getFirstRunShapingState,
  hasAnyInFlightBotActivity,
  hasAssistantInFlight,
  hasChannelInFlight,
  isConversationBusy,
  startupReconcileRounds,
} from './round-job-coordinator.js'
import {
  getEmbeddedBrowserProjection,
  type EmbeddedBrowserProjectionWithPartition,
} from './round-embedded-browser.js'
import { runReadOnlyHeartbeat } from './round-runner.js'
import { withGuidance } from './round-guidance-view.js'
import { guideActiveRound, type GuideActorContext, type GuideRoundResult } from './round-guidance.js'
import { startBrowserVerification } from './browser-verification.js'
import { startRound } from './round-start-dispatcher.js'
import type {
  ActiveRun,
  BotRoundsDeps,
  RoundInternalOptions,
  RoundRuntimeContext,
} from './round-types.js'
import { getHomeWorkspace, getHomeWorkspaceImageRoots } from './turn-context-assembler.js'

export type { BotRoundsDeps, ProjectWriteClaimAcquirer, RoundInternalOptions } from './round-types.js'

export class BotRoundsService {
  observations(view: import('../../../../protocol/spec-reader.js').SpecReader, active: Set<string>) { return playbookEvidence(this.ctx, view, active) }
  shareHistory(cid:string, body:unknown) { return shareHistory(this.ctx,cid,body) }
  private readonly pendingAccepts: Map<string, string>
  private readonly activeJobs = new Map<string, ActiveRun>()
  private closing = false
  private readonly autoTitle: BotAutoTitleService
  private readonly ctx: RoundRuntimeContext
  readonly direct: DirectHandoffs

  constructor(
    private readonly workbench: Workbench,
    private readonly bots: LocalBots,
    private readonly admin: LocalBotsAdmin,
    private readonly onChanged?: () => void,
    private readonly onCancelDelivery?: (jobId: string) => ModelRow | null,
    deps?: BotRoundsDeps,
  ) {
    const store = this.workbench.store
    this.pendingAccepts = deps?.pendingAccepts ?? new Map<string, string>()
    this.autoTitle = new BotAutoTitleService(store, this.onChanged)
    const directoryRepo = deps?.directoryRepo ?? new BotDirectoryRepository(store)
    const memoryRepo = deps?.memoryRepo ?? new BotMemoryRepository(store)
    const jobLedger = deps?.jobLedger ?? new JobLedgerRepository(store)

    this.ctx = {
      workbench: this.workbench,
      store,
      bots: this.bots,
      admin: this.admin,
      directoryRepo,
      memoryRepo,
      jobLedger,
      specGovernance: deps?.specGovernance,
      pendingAccepts: this.pendingAccepts,
      activeJobs: this.activeJobs,
      autoTitle: this.autoTitle,
      onChanged: this.onChanged,
      onCancelDelivery: this.onCancelDelivery,
      chatMedia: deps?.chatMedia,
      home: deps?.homeWorkspace,
      guiControl: deps?.guiControl,
      memoryFacts: deps?.memoryFacts,
      queuedNotes: deps?.queuedNotes,
      conversationalSetup: deps?.conversationalSetup,
      structuredInputs: deps?.structuredInputs,
      contextSync: deps?.contextSync,
      episodicLog: deps?.episodicLog,
      handoff: deps?.handoff,
      botSearch: deps?.botSearch,
      bundleProfiles: deps?.bundleProfiles,
      isStalled: deps?.isStalled,
      onUnconsumedSteers: deps?.onUnconsumedSteers,
      projectWriteClaimAcquirer: deps?.acquireProjectWriteClaim,
      getDelegation: () => deps?.delegation?.(),
      matters: deps?.matters,
      isClosing: () => this.closing,
      setClosing: (value: boolean) => {
        this.closing = value
      },
      startRound: (conversationId, body, internal) => this.start(conversationId, body, internal),
    }
    this.direct = new DirectHandoffs(this.ctx)
  }

  answerChannelQuestion(id: string, body: unknown, access: ScopeAccess) {
    return answerChannelQuestion(this.ctx, id, body, access)
  }

  channelAnswers(conversation: ModelRow, access: ScopeAccess) {
    return readChannelAnswers(this.ctx, conversation, access)
  }

  selectMember(id: string, version: number, service: string, signal?: AbortSignal, consent?: Parameters<typeof selectChannelMember>[5]) {
    return selectChannelMember(this.ctx, id, version, service, signal, consent)
  }

  resumeWaitingMember(id: string, root: string, member: string) {
    return resumeWaitingConsultation(this.ctx, id, root, member)
  }

  retryMember(id: string, root: string, member: string, previous: string, images: string[]) {
    return retryConsultation(this.ctx, id, root, member, previous, images)
  }

  private readonly verifying = new Map<string, Promise<ModelRow>>()

  async retryVerification(id: string, jobId: string, item: string, requestId: string, access: import('../related-folders.js').ScopeAccess) {
    const key = JSON.stringify([id, jobId, item])
    const pending = this.verifying.get(key)
    if (pending) {
      const job = await pending
      await access(String(job.projectId), 'read')
      if (!this.store.jobByRequest(requestId) || job.requestId === requestId) return job
    }
    const work = startBrowserVerification(this.ctx, id, jobId, item, requestId, access)
    this.verifying.set(key, work)
    try { return await work }
    finally { if (this.verifying.get(key) === work) this.verifying.delete(key) }
  }

  private get store(): WorkbenchStore {
    return this.workbench.store
  }

  /** Full concurrency lock check across all running/waiting/pending/queued Bot rounds (FR-06.2). */
  hasAnyInFlightBotActivity(): { busy: boolean, reason?: string } {
    return hasAnyInFlightBotActivity(this.ctx)
  }

  async folderSettings(id: string, pid: string, access: import('../related-folders.js').ScopeAccess) {
    return this.ctx.home!.folderSettings(id, pid, access)
  }

  async homeWorkspace(conversationId: string, preferredHome: string | undefined,
    access: import('../related-folders.js').ScopeAccess, owner: boolean) {
    return getHomeWorkspace(this.ctx, conversationId, preferredHome, access, owner)
  }

  /** Resolves deterministic Home root & mounted member worktrees for controlled workspace image reading (FR-03.1.1). */
  async homeWorkspaceImageRoots(conversationId: string): Promise<{
    root: string | null
    members: Array<{ key: string, path: string | null, allowedDirs: string[], status: 'available' | 'readonly' | 'blocked' | 'ambiguous' }>
  } | null> {
    return getHomeWorkspaceImageRoots(this.ctx, conversationId)
  }

  isJobActive(jobId: string): boolean {
    return this.activeJobs.has(jobId)
  }

  /** FR-04.2: Compute explicit first-run shaping state for an assistant's solo chats (`eligible` | `shaping` | `completed`). */
  getFirstRunShapingState(assistantId: string): 'eligible' | 'shaping' | 'completed' {
    return getFirstRunShapingState(this.ctx, assistantId)
  }

  /** FR-03.3 / FR-06.1: True if assistant has ANY non-terminal in-flight round across solo chats, channels, delegations, or engineering deliveries/Mandates. */
  hasAssistantInFlight(assistantId: string): boolean {
    return hasAssistantInFlight(this.ctx, assistantId)
  }

  /** FR-03.3 / FR-06.1: True ONLY if this channel's own conversations have a non-terminal in-flight round. */
  hasChannelInFlight(channelId: string): boolean {
    return hasChannelInFlight(this.ctx, channelId)
  }

  /** FR-02.3 / FR-03.2: True whenever conversation has an active, pending-accept, waiting-input, or handoff-drafting round. */
  isConversationBusy(conversationId: string, exceptOperation?: string): boolean {
    return isConversationBusy(this.ctx, conversationId, exceptOperation)
  }

  // Only observe the round already running. A pending acceptance or a draft
  // has no completion signal and must never authorize another dispatch.
  currentRoundCompletion(conversationId: string) {
    for (const run of this.activeJobs.values())
      if (run.conversationId === conversationId) return run.promise
  }

  /** Whether a round submission for `conversationId` + `requestId` is currently accepting before persistence. */
  isPendingRequest(conversationId: string, requestId: string): boolean {
    return this.pendingAccepts.get(requestId) === conversationId
  }

  isAcceptingRequest(requestId: string): boolean {
    return this.pendingAccepts.has(requestId)
  }

  pendingInputIds(jobId: string): string[] {
    return [...(this.activeJobs.get(jobId)?.waiters.keys() ?? [])]
  }

  /** Reconcile stale running normal Bot rounds after process restart and clear leftover temp CWDs. */
  startupReconcile(): void {
    startupReconcileRounds(this.ctx)
    this.ctx.queuedNotes?.recoverManualQueue()
  }

  /** Abort active Bot rounds and wait briefly for temp workspaces and edit servers to close cleanly. */
  async close(): Promise<void> {
    await closeRounds(this.ctx)
  }

  /** Accept and dispatch a normal Bot conversation turn (`POST /api/bots/:id/rounds`). */
  async start(
    conversationId: string,
    body: unknown,
    internal?: RoundInternalOptions,
  ): Promise<ModelRow> {
    return startRound(this.ctx, conversationId, body, internal)
  }

  /**
   * FR-01.2 / Wave 3.5 FR-02.3: Execute one strictly read-only Heartbeat follow-up using the
   * real assistant & solo-chat context (zero file writes, zero edit grant, zero draft mutation,
   * zero setup/question tools).
   */
  async runReadOnlyHeartbeat(watcher: StoredBotWatcher): Promise<string> {
    return runReadOnlyHeartbeat(this.ctx, watcher)
  }

  /** Cancel an active job (`POST /api/jobs/:id/cancel`). */
  cancelJob(jobId: string): ModelRow {
    return cancelRoundJob(this.ctx, jobId)
  }

  /** FR-04.2 / MOB-06 / MOB-12: Unified 3-mode active-turn guidance (`steer` / `queue` / `interrupt`). */
  withGuidance(rounds: ModelRow[]) {
    return withGuidance(this.ctx, rounds)
  }

  async guide(
    conversationId: string,
    jobId: string,
    body: unknown,
    actor: GuideActorContext,
  ): Promise<GuideRoundResult> {
    return guideActiveRound(this.ctx, conversationId, jobId, body, actor)
  }

  /** Submit an answer for a waiting question input (`POST /api/jobs/:id/input`). */
  answerInput(jobId: string, body: unknown, homeOwner = false, canApproveGui = homeOwner, actorLabel?: string, recheckMobile?: () => void): ModelRow {
    return answerRoundInput(this.ctx, jobId, body, homeOwner, canApproveGui, actorLabel, recheckMobile)
  }

  /** Build step/timeline trace for a normal Bot round (`GET /api/bots/:id/rounds/:job/trace`). */
  trace(conversationId: string, jobId: string, viewer?: { restricted?: boolean, reason?: string | null }): ModelRow {
    return buildBotRoundTrace(this.store, conversationId, jobId, viewer)
  }

  /** Build workspace read/write/failure/delivery evidence for a Bot round (`GET /api/bots/:id/rounds/:job/evidence`). */
  reviewEvidence(conversationId: string, jobId: string, access: ScopeAccess | undefined, details: boolean) {
    return scopedEvidence(this.ctx, conversationId, jobId, this.evidence(conversationId, jobId), access, details)
  }

  evidence(conversationId: string, jobId: string): ModelRow {
    return buildRoundEvidence(this.ctx, conversationId, jobId)
  }

  /** FR-01.3 / 2.2: Read-only degraded checkpoint projection + desktop owner partition binding. */
  embeddedBrowserProjection(
    conversationId: string,
    viewKind: 'owner' | 'local' | 'dsh_writable' | 'dsh_readonly',
  ): EmbeddedBrowserProjectionWithPartition {
    return getEmbeddedBrowserProjection(this.ctx, conversationId, viewKind)
  }
}
