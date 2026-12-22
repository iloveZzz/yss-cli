import { retiredDelivery } from '../../../../protocol/retired-delivery.js'
import { prepareChild } from './handoff-confirmation.js'
import { recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { JobLedgerRepository, type JobLedgerPort } from '../../../../kernel/storage/job-ledger-repository.js'
import { opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../../store.js'
import { getDefaultAgentRuntimeRegistry } from '../../../agent-runtime/index.js'
import { MemberContexts, type ChannelReaders } from './member-contexts.js'
import { snapshotHistory } from './conversation-history.js'
import { BotDirectoryRepository, BotMemoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import type { BotContextSyncService } from '../bot-context-sync.js'
import {
  asHandoff,
  BOT_HANDOFF_DRAFT_KIND,
  emptyHandoffSections,
  resolvePreferredZeroToolRuntime,
  type HandoffModelRunner,
  type HandoffServiceCallbacks,
  type HandoffSixSections,
  type StoredHandoffDraft,
  type ZeroToolRuntimeLookup
} from './handoff-runtime.js'

import { z } from 'zod'
import type { HandoffProgress, HandoffRequest } from '../../../../protocol/contracts/bot-handoff.js'
import { ATTEMPT, EDIT, confirmationInput, editRecord, editorInput, inheritedContent,
  saveSchema, separateRemark, type EditorRecord } from './handoff-editor.js'
import { startGeneration, waitForChange, editGuard, draftGuard, type ActiveGeneration, type Attempt } from './handoff-generation.js'
type Write = {kind:string,id:string,payload:ModelRow|null}
const requestSchema = z.strictObject({
  operationId:opaqueId,mode:z.enum(['auto','model','facts','reuse','incremental']),assistantId:opaqueId,
  matterId:opaqueId.nullable().optional(),baseDraftId:opaqueId.optional(),expectedRevision:z.number().int().positive().optional(),
})

export interface BotHandoffServiceDeps extends HandoffServiceCallbacks {
  readonly channelReaders?: ChannelReaders
  readonly directoryRepo?: Pick<BotDirectoryRepository, 'find' | 'list'>
  readonly memoryRepo?: Pick<BotMemoryRepository, 'find' | 'list' | 'save' | 'delete'>
  readonly jobLedger?: Pick<JobLedgerPort, 'listJobsByConversationId'>
  readonly findMandate?: (mandateId: string) => ModelRow | null
  readonly findDelivery?: (deliveryId: string) => ModelRow | null
}

/**
 * Structured 6-section Handoff Summary service (FR-03.2 & FR-03.3 / AC-03).
 * - Zero-write, zero-tool isolated read-only LLM analysis
 * - Single-flight per conversation; Heartbeat yields `skipped_busy` while drafting
 * - Strict separation of `handoffStaleRegular` (can regenerate) vs `handoffStaleBlocked` (Category B: no submit, no regenerate)
 * - High-precision structured secret scan on confirm (allows architecture words like "密码/凭据", blocks real keys/tokens)
 * - Source conversation remains freely deletable; child conversation degrades provenance to safe tombstone
 */
export class BotHandoffService {
  readonly contexts: MemberContexts
  private readonly activeDraftingByConv = new Map<string, ActiveGeneration>()
  private readonly activeControllers = new Map<string, AbortController>()
  private readonly directoryRepo: Pick<BotDirectoryRepository, 'find' | 'list'>
  private readonly memoryRepo: Pick<BotMemoryRepository, 'find' | 'list' | 'save' | 'delete'>
  private readonly jobLedger: Pick<JobLedgerPort, 'listJobsByConversationId'>
  private readonly runtimeLookup: ZeroToolRuntimeLookup
  private callbacks: HandoffServiceCallbacks
  private runnerOverride?: HandoffModelRunner

  constructor(
    private readonly store: WorkbenchStore,
    private readonly contextSync: BotContextSyncService,
    deps: BotHandoffServiceDeps = {},
  ) {
    this.directoryRepo = deps.directoryRepo ?? new BotDirectoryRepository(store)
    this.memoryRepo = deps.memoryRepo ?? new BotMemoryRepository(store)
    this.jobLedger = deps.jobLedger ?? new JobLedgerRepository(store)
    this.runtimeLookup = {
      directoryRepo: this.directoryRepo,
      findMandate: deps.findMandate,
      findDelivery: deps.findDelivery,
    }
    this.contexts = new MemberContexts(store, contextSync, this.runtimeLookup, this.jobLedger, deps.channelReaders,
      () => this.callbacks, () => this.runnerOverride, cid => this.activeDraftingByConv.has(cid))
    this.callbacks = {
      isStalled: deps.isStalled,
      verifyProject: deps.verifyProject,
      isConversationBusy: deps.isConversationBusy,
      hasPendingCoordination: deps.hasPendingCoordination,
      onChanged: deps.onChanged,
    }
  }

  setCallbacks(callbacks: Partial<HandoffServiceCallbacks>): void {
    this.callbacks = { ...this.callbacks, ...callbacks }
  }

  setRunnerOverride(runner: HandoffModelRunner | undefined): void {
    this.runnerOverride = runner
  }

  private allDrafts(): StoredHandoffDraft[] {
    return this.memoryRepo.list(BOT_HANDOFF_DRAFT_KIND)
      .map(asHandoff)
      .filter((d): d is StoredHandoffDraft => d !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  isDraftingForConversation(conversationId: string, exceptOperation?: string): boolean {
    const active = this.activeDraftingByConv.get(conversationId)
    return !!active && active.operationId !== exceptOperation
  }

  get(id: string): StoredHandoffDraft {
    const rec = asHandoff(this.memoryRepo.find(BOT_HANDOFF_DRAFT_KIND, opaqueId.parse(id)))
    if (!rec || rec.sourceConversationId && rec.createdAt < String(this.directoryRepo.find('botConversation',rec.sourceConversationId)?.contextStart ?? ''))
      throw new WorkbenchError('NOT_FOUND', '未找到指定的结构化交接摘要草稿。', 404)
    return this.visibleDraft(rec)
  }

  private visibleDraft(draft: StoredHandoffDraft): StoredHandoffDraft {
    const cid = draft.sourceConversationId
    if (!draft.sharedChannel || !cid || !draft.coverage || draft.status === 'confirmed' ||
        this.contexts.publicSourcesVisible(cid, draft.coverage.sources.map(s => s.id))) return draft
    return { ...draft, status: 'handoffStaleBlocked', sections: emptyHandoffSections(), renderedMarkdown: '',
      coverage: undefined, staleReason: '共享来源已变化，当前范围无法核对。' }
  }

  getLatestForConversation(conversationId: string): StoredHandoffDraft | null {
    const cid = opaqueId.parse(conversationId)
    const since = String(this.directoryRepo.find('botConversation', cid)?.contextStart ?? '')
    const latest = this.allDrafts().find(d => !['discarded','failed'].includes(d.status) && d.targetKind === 'conversation' && d.sourceConversationId === cid && d.createdAt >= since)
    return latest ? this.visibleDraft(latest) : null
  }

  /** Latest confirmed (non-blocked) handoff summary for cold recovery fallback (FR-03.3). */
  getLatestConfirmedForConversation(conversationId: string): StoredHandoffDraft | null {
    if (this.contextSync.isConversationInvalidated(conversationId)) return null
    const since = String(this.directoryRepo.find('botConversation', conversationId)?.contextStart ?? '')
    return this.allDrafts().find(
      d => d.targetKind === 'conversation' && d.sourceConversationId === conversationId && d.createdAt >= since && d.status === 'confirmed',
    ) ?? null
  }

  /**
   * FR-03.2: Cold-restart reconciliation:
   * - In-flight `handoffDrafting` -> converged/canceled back to idle (zero silent re-run, preserves pending Delta)
   * - Persisted `handoffReady` -> re-checked against Category B & target validity; invalid -> `handoffStaleBlocked`.
   */
  startupReconcile(): void {
    const now = new Date().toISOString()
    for (const entry of this.memoryRepo.list(ATTEMPT)) {
      const a = entry as unknown as Attempt
      if (!['failed','stopped','ready'].includes(a.phase)) this.fail(a,'服务重启，未自动重新整理。','failed')
    }
    for (const draft of this.allDrafts()) {
      if (draft.status === 'handoffDrafting') {
        this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draft.id, {
          ...draft,
          revision: draft.revision + 1,
          status: 'failed',
          failureReason: '服务冷重启已中止未完成的交接摘要生成（已无损退回原会话空闲态，绝不静默重跑）。',
          updatedAt: now,
        } as unknown as ModelRow)
      } else if (['handoffReady','handoffStaleRegular'].includes(draft.status) && draft.sourceConversationId) {
        const conv = this.directoryRepo.find('botConversation', draft.sourceConversationId)
        const invalidated = !conv || draft.createdAt < String(conv.contextStart ?? '') || conv.archived === true || this.contextSync.isConversationInvalidated(draft.sourceConversationId)
        if (!invalidated) {
          try {
            if (draft.targetDigest) this.contexts.checkTarget(conv, draft.targetAssistantId)
            if (draft.status === 'handoffReady') this.verifyEvidence(draft, conv)
          } catch (error) {
            // Leave unavailable targets or unresolved receipts pending. Surface storage errors.
            if (!(error instanceof WorkbenchError) || error.status >= 500) throw error
          }
        } else {
          this.clearPrivate(draft)
          this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draft.id, {
            ...draft,
            revision: draft.revision + 1,
            status: 'handoffStaleBlocked',
            sections: emptyHandoffSections(), renderedMarkdown: '', coverage: undefined,
            staleReason: '服务重启核验发现原会话已触发类别 B 敏感失效、归档或失权，严禁提交或重新生成，请新建干净会话。',
            updatedAt: now,
          } as unknown as ModelRow)
        }
      }
    }
  }

  /** FR-03.2: New regular Q&A round on source conversation transitions `handoffReady` -> `handoffStaleRegular`. */
  onConversationRoundAdded(conversationId: string): void {
    const records = this.stageRoundAdded(conversationId)
    if (records.length) this.store.commitEffects({records})
  }

  /**
   * FR-03.2: Category B invalidation on source conversation:
   * - If `handoffDrafting` -> immediately abort & discard all partial output!
   * - If `handoffReady` or `handoffStaleRegular` -> transition to `handoffStaleBlocked` (forbids submit & regenerate!).
   */
  onCategoryBInvalidated(conversationId: string, reason: string): void {
    this.contexts.clear(conversationId)
    const now = new Date().toISOString()
    const inFlight = this.activeDraftingByConv.get(conversationId)
    if (inFlight) {
      inFlight.controller.abort()
      this.activeDraftingByConv.delete(conversationId)
      this.activeControllers.delete(inFlight.draftId)
    }
    for (const draft of this.allDrafts()) {
      if (draft.targetKind !== 'conversation' || draft.sourceConversationId !== conversationId) continue
      this.clearPrivate(draft)
      if (draft.status === 'handoffDrafting') {
        this.memoryRepo.delete(BOT_HANDOFF_DRAFT_KIND, draft.id)
      } else if (['handoffReady', 'handoffStaleRegular', 'confirmed'].includes(draft.status)) {
        if (draft.confirmedConversationId) this.contextSync.invalidateConversation(draft.confirmedConversationId, reason)
        this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draft.id, {
          ...draft,
          revision: draft.revision + 1,
          status: 'handoffStaleBlocked',
          sections: emptyHandoffSections(), renderedMarkdown: '', coverage: undefined,
          staleReason: `原会话已触发类别 B 敏感撤回/失权（${reason}），严禁提交或重新生成，请新建干净会话。`,
          updatedAt: now,
        } as unknown as ModelRow)
      }
    }
    this.callbacks.onChanged?.()
  }

  /** Delete pending handoff drafts when an archived conversation/channel/assistant is permanently deleted (FR-01.5). */
  cleanupForConversations(conversationIds: readonly string[]): void {
    for (const id of conversationIds) this.contexts.clear(id)
    const set = new Set(conversationIds)
    for (const draft of this.allDrafts()) {
      if (draft.sourceConversationId && set.has(draft.sourceConversationId)) {
        const ctrl = this.activeControllers.get(draft.id)
        if (ctrl) ctrl.abort()
        this.activeControllers.delete(draft.id)
        this.activeDraftingByConv.delete(draft.sourceConversationId)
        this.clearPrivate(draft)
        this.memoryRepo.delete(BOT_HANDOFF_DRAFT_KIND, draft.id)
      }
    }
  }

  private snapshot(conv: ModelRow, selection?: string | null) {
    return snapshotHistory(this.store, this.directoryRepo, conv, this.contexts.turns(String(conv.id)), selection)
  }

  private verifyEvidence(draft: StoredHandoffDraft, conv: ModelRow) {
    const current = this.snapshot(conv, draft.coverage?.matterId)
    if (draft.targetDigest && draft.sourceDigest === current.sourceDigest && draft.evidenceDigest === current.evidenceDigest)
      return current
    if (draft.status === 'handoffReady') {
      this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draft.id, {
        ...draft, status: 'handoffStaleRegular', revision: draft.revision + 1,
        staleReason: '来源轮次、答复或回执已变化，或旧稿缺少核对依据。请重新整理。',
        updatedAt: new Date().toISOString(),
      })
      this.callbacks.onChanged?.()
    }
    throw new WorkbenchError('CONCURRENT_CHANGE', '交接依据已变化，请重新整理。', 409)
  }

  private assertCurrent(draft: StoredHandoffDraft, conv: ModelRow) {
    const { targetDigest } = this.contexts.checkTarget(conv,draft.targetAssistantId)
    if (!draft.targetDigest || draft.targetDigest !== targetDigest)
      throw new WorkbenchError('CONCURRENT_CHANGE', '助手、模型、成员或工程已变化，请先核对原目标，未转交材料。', 409)
    if (this.callbacks.hasPendingCoordination?.(String(conv.id)) || this.callbacks.isStalled?.())
      throw new WorkbenchError('CONFLICT', '仍有未结事项、委派或服务不可用，已保留原话题。', 409)
    return this.verifyEvidence(draft, conv)
  }

  private fail(a: Attempt, error: string, phase: 'failed' | 'stopped') {
    const records: Write[] = [{ kind: ATTEMPT, id: a.id, payload: { ...a, phase, error, stateSeq: a.stateSeq + 1 } }]
    const draft = asHandoff(this.memoryRepo.find(BOT_HANDOFF_DRAFT_KIND, a.draftId))
    if (draft?.status === 'handoffDrafting')
      records.push({
        kind: BOT_HANDOFF_DRAFT_KIND,
        id: draft.id,
        payload: {
          ...draft,
          status: 'failed',
          failureReason: error,
          revision: draft.revision + 1,
          updatedAt: new Date().toISOString(),
        },
      })
    this.store.commitEffects({ records })
  }

  allowsParallelSend(cid: string) {
    return this.activeDraftingByConv.get(cid)?.background === true
  }

  stageRoundAdded(cid: string) {
    return this.memoryRepo
      .list(BOT_HANDOFF_DRAFT_KIND)
      .map(asHandoff)
      .filter((d): d is StoredHandoffDraft => !!d && d.sourceConversationId === cid && d.status === 'handoffReady')
      .map((d) => ({
        kind: BOT_HANDOFF_DRAFT_KIND,
        id: d.id,
        payload: {
          ...d,
          revision: d.revision + 1,
          status: 'handoffStaleRegular',
          staleReason: '原话题有新消息，原稿已保留。请在本轮结束后更新。',
          updatedAt: new Date().toISOString(),
        },
      }))
  }

  private clearPrivate(draft: StoredHandoffDraft) {
    this.memoryRepo.delete(EDIT, draft.id)
    for (const item of this.memoryRepo.list(ATTEMPT)) if (item.draftId === draft.id) this.memoryRepo.delete(ATTEMPT, String(item.id))
  }
  private readEdit(id: string) {
    return this.memoryRepo.find(EDIT, id) as unknown as EditorRecord | null
  }

  private editable(id: string) {
    const draft = this.get(id)
    const cid = draft.sourceConversationId
    const conv = cid && this.directoryRepo.find('botConversation', cid)
    if (
      !conv ||
      !cid ||
      this.contextSync.isConversationInvalidated(cid) ||
      this.getLatestForConversation(cid)?.id !== id ||
      !['handoffReady', 'handoffStaleRegular'].includes(draft.status)
    )
      throw new WorkbenchError('FORBIDDEN', '此交接稿已不可编辑。', 403)
    if (draft.targetDigest !== this.contexts.checkTarget(conv, draft.targetAssistantId).targetDigest)
      throw new WorkbenchError('CONCURRENT_CHANGE', '请恢复原接手目标后继续。', 409)
    return { draft, conv, cid }
  }

  private confirmedContent(draft: StoredHandoffDraft) {
    let length = draft.remarkLength
    if (length === undefined && draft.confirmedConversationId) {
      const child = this.directoryRepo.find('botConversation', draft.confirmedConversationId)
      const link = child?.handoffSource as ModelRow | undefined
      if (
        link?.handoffId === draft.id &&
        link.conversationId === draft.sourceConversationId &&
        child?.handoffSummary === draft.renderedMarkdown &&
        !this.contextSync.isConversationInvalidated(draft.confirmedConversationId)
      )
        length = child.handoffRemarkLength as number | undefined
    }
    return separateRemark(draft.sections, length)
  }

  editor(id: string) {
    const { draft, conv, cid } = this.editable(id)
    const edit = this.readEdit(id)
    const previous = this.getLatestConfirmedForConversation(cid)
    const last =
      previous && previous.targetDigest === draft.targetDigest && previous.coverage?.matterId === draft.coverage?.matterId
        ? this.confirmedContent(previous)
        : !previous && !conv.contextStart && draft.coverage?.matterId === null
          ? inheritedContent(conv)
          : undefined
    return {
      ...editorInput(draft, edit),
      baseRevision: draft.revision,
      editRevision: edit?.version ?? 0,
      conflicts: edit?.conflicts ?? {},
      previousRemark: last?.remark || undefined,
    }
  }

  saveEditor(id: string, body: unknown) {
    const { draft } = this.editable(id)
    const data = saveSchema.parse(body)
    const edit = this.readEdit(id)
    if (edit && edit.saveId === data.saveId && edit.fingerprint === sha256(JSON.stringify(data))) return this.editor(id)
    if (edit?.saveId === data.saveId || draft.revision !== data.expectedRevision || (edit?.version ?? 0) !== data.expectedEditRevision)
      throw new WorkbenchError('CONCURRENT_CHANGE', '手稿有更新，请核对后再保存。', 409)
    const conflicts = { ...edit?.conflicts }
    for (const key of data.resolved) delete conflicts[key]
    const saved = editRecord(draft, edit, data, conflicts, data.saveId)
    this.store.commitEffects({
      guards: [{ kind: BOT_HANDOFF_DRAFT_KIND, id, expectedRevision: draft.revision }, editGuard(id, edit)],
      records: [{ kind: EDIT, id, payload: { ...saved } }],
    })
    return this.editor(id)
  }

  private readAttempt(id: string) {
    return this.memoryRepo.find(ATTEMPT, id) as unknown as Attempt | null
  }

  private visibleAttempt(a: Attempt) {
    const conv = this.directoryRepo.find('botConversation', a.cid)
    if (!conv || this.contextSync.isConversationInvalidated(a.cid) || a.createdAt < String(conv.contextStart ?? ''))
      throw new WorkbenchError('FORBIDDEN', '交接范围已失效。', 403)
    const { cid, operationId, draftId, phase, stateSeq, throughRound, error, timings, thinkingLevel } = a
    const progress: HandoffProgress = { operationId, draftId, phase, stateSeq, throughRound, error, timings, thinkingLevel, startedAt: a.createdAt,
      progressive: a.progressive, summaryThroughRound: a.summaryThroughRound, strategy: a.strategy }
    const draft = this.get(a.draftId)
    if (draft.sourceConversationId !== cid) throw new WorkbenchError('NOT_FOUND', '未找到原交接。', 404)
    return { progress, draft }
  }

  progress(cid: string, id: string) {
    const a = this.readAttempt(id)
    if (!a || a.cid !== cid) throw new WorkbenchError('NOT_FOUND', '未找到整理请求。', 404)
    return this.visibleAttempt(a)
  }

  waitForProgress(cid: string, id: string, after: number, signal: AbortSignal) {
    const active = this.activeDraftingByConv.get(cid)
    if (!active || active.operationId !== id || this.readAttempt(id)?.stateSeq !== after) return
    return waitForChange(active, signal)
  }

  overview(cid: string) {
    const active = this.activeDraftingByConv.get(cid)
    const confirmed = this.getLatestConfirmedForConversation(cid)
    const draft = this.getLatestForConversation(cid)
    const conv = this.directoryRepo.find('botConversation', cid)
    let reusable = false
    if (draft?.status === 'handoffReady' && conv && !active && !conv.archived && !this.contextSync.isConversationInvalidated(cid)) {
      try {
        this.verifyEvidence(draft, conv)
      } catch (error) {
        if (!(error instanceof WorkbenchError) || error.status >= 500) throw error
      }
    }
    if (confirmed && conv && confirmed.id === draft?.id && !conv.archived && !active) {
      try {
        this.assertCurrent(confirmed, conv)
        reusable = !!confirmed.coverage && !this.confirmedContent(confirmed).ambiguous
      } catch (error) {
        if (!(error instanceof WorkbenchError) || error.status >= 500) throw error
      }
    }
    const related = confirmed?.confirmedConversationId
    const confirmedId =
      related && this.directoryRepo.find('botConversation', related) && !this.contextSync.isConversationInvalidated(related)
        ? related
        : null
    return { handoffV2: true, progressiveDraft: true, reusable, confirmedId, progress: active && this.progress(cid, active.operationId).progress }
  }

  request(cid: string, body: unknown) {
    const input = requestSchema.parse(body)
    const fingerprint = sha256(JSON.stringify([cid, { ...input, operationId: undefined }]))
    const previous = this.readAttempt(input.operationId)
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new WorkbenchError('CONFLICT', '操作编号已用于其他请求。', 409)
      return this.visibleAttempt(previous)
    }
    const active = this.activeDraftingByConv.get(cid)
    if (active && this.readAttempt(active.operationId)?.fingerprint === fingerprint) return this.progress(cid, active.operationId)
    this.begin(cid, undefined, { ...input, manual: input.mode === 'facts', fingerprint })
    return this.progress(cid, input.operationId)
  }

  async generateForConversation(
    conversationId: string,
    actor?: { delegatedBy?: string | null },
    input: { manual?: boolean; matterId?: string | null; assistantId?: string } = {},
  ): Promise<StoredHandoffDraft> {
    return this.begin(conversationId, actor, input)
  }

  private begin(
    conversationId: string,
    actor?: { delegatedBy?: string | null },
    input: Partial<HandoffRequest> & { manual?: boolean; fingerprint?: string } = {},
  ): StoredHandoffDraft | Promise<StoredHandoffDraft> {
    return startGeneration(
      {
        store: this.store,
        directoryRepo: this.directoryRepo,
        memoryRepo: this.memoryRepo,
        callbacks: this.callbacks,
        activeDraftingByConv: this.activeDraftingByConv,
        activeControllers: this.activeControllers,
        runnerOverride: this.runnerOverride,
        preparation: this.contexts,
        invalidated: (id) => this.contextSync.isConversationInvalidated(id),
        jobs: (id) => this.jobLedger.listJobsByConversationId(id),
        turns: (id) => this.contexts.turns(id),
        get: (id) => this.get(id),
        getLatestForConversation: (id) => this.getLatestForConversation(id),
        checkTarget: (conv, id) => this.contexts.checkTarget(conv, id),
        assertCurrent: (draft, conv) => this.assertCurrent(draft, conv),
        confirmedContent: (draft) => this.confirmedContent(draft),
        readEdit: (id) => this.readEdit(id),
        fail: (attempt, error, phase) => this.fail(attempt, error, phase),
      },
      conversationId,
      actor,
      input,
    )
  }

  /** FR-03.2: Emergency stop an in-flight handoff drafting task (allowed during `stalled` for operable entries). */
  stop(
    handoffId: string,
    stalled = false,
    actor?: { delegatedBy?: string | null },
    operationId?: string,
  ): { draft: StoredHandoffDraft; stalledNotice: string | null } {
    const id = opaqueId.parse(handoffId)
    const draft = this.get(id)
    if (actor?.delegatedBy && (draft.targetKind !== 'mandate' || draft.delegatedBy !== actor.delegatedBy)) {
      throw new WorkbenchError('FORBIDDEN', '受托账号仅可急停本人受托发起的 Mandate 交接摘要生成任务。', 403)
    }
    const running = draft.sourceConversationId && this.activeDraftingByConv.get(draft.sourceConversationId)
    if (running && running.draftId === id) {
      if ((operationId || (running.background && !stalled)) && operationId !== running.operationId)
        throw new WorkbenchError('CONCURRENT_CHANGE', '请刷新后停止当前整理。', 409)
      this.activeDraftingByConv.delete(draft.sourceConversationId!)
      this.activeControllers.delete(id)
      running.controller.abort()
      const a = this.readAttempt(running.operationId)
      try {
        if (a) this.fail(a, '已停止整理。', 'stopped')
      } catch (error) {
        if (stalled) return { draft, stalledNotice: '停止已下发，请重启后核对状态。' }
        throw error
      }
      this.callbacks.onChanged?.()
      return { draft: this.get(id), stalledNotice: stalled ? '已下发停止请求。' : null }
    }
    if (operationId && this.readAttempt(operationId)?.draftId !== id) throw new WorkbenchError('CONFLICT', '停止编号与交接稿不一致。', 409)
    // A retired controller must never stop a later operation on the same draft.
    return { draft, stalledNotice: null }
  }

  /** FR-03.2: Discard a ready handoff draft and return losslessly to original conversation (preserving pending Delta). */
  discard(handoffId: string, actor?: { delegatedBy?: string | null }, body?:ModelRow): StoredHandoffDraft {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号禁止放弃他人单聊交接草稿。', 403)
    }
    const draft = this.get(handoffId)
    if (draft.targetKind !== 'conversation' || !['handoffReady','handoffStaleRegular'].includes(draft.status))
      throw new WorkbenchError('CONFLICT', '只可放弃待审或已过期的交接草稿。', 409)
    const edit=this.readEdit(draft.id)
    if (this.activeControllers.has(draft.id) || ((edit || body?.expectedEditRevision !== undefined) &&
        (body?.expectedEditRevision !== (edit?.version ?? 0) || body.expectedRevision !== draft.revision)) ||
        (body?.expectedRevision !== undefined && body.expectedRevision !== draft.revision))
      throw new WorkbenchError('CONCURRENT_CHANGE','手稿或生成状态已变化，请核对后再放弃。',409)
    const updated: StoredHandoffDraft = {
      ...draft,
      revision: draft.revision + 1,
      status: 'discarded',
      sections: emptyHandoffSections(), renderedMarkdown: '', coverage: undefined,
      updatedAt: new Date().toISOString(),
    }
    this.store.commitEffects({ guards:[draftGuard(draft.id,draft),editGuard(draft.id,edit)],
      records:[{kind:BOT_HANDOFF_DRAFT_KIND,id:draft.id,payload:{...updated}},{kind:EDIT,id:draft.id,payload:null}] })
    this.callbacks.onChanged?.()
    return updated
  }

  source(id: string, jobId: string) {
    const draft = this.get(id)
    const cid = draft.sourceConversationId
    if (!cid || draft.status !== 'handoffReady' || this.contextSync.isConversationInvalidated(cid) ||
        !draft.coverage?.sources.some(s => s.id === jobId))
      throw new WorkbenchError('FORBIDDEN', '原依据已不可用。', 403)
    const conv = this.directoryRepo.find('botConversation', cid)
    if (!conv) throw new WorkbenchError('NOT_FOUND', '来源已删除。', 404)
    const { items } = this.assertCurrent(draft, conv)
    const source = items.find(item => item.id === jobId)
    if (!source) throw new WorkbenchError('NOT_FOUND', '未找到原轮次。', 404)
    return source
  }

  // Serialize the status check with confirmation. Bumping the revision fences a late
  // arrival of the original request, so a negative receipt is safe to act on.
  reconcile(id: string, request: unknown, revision: unknown) {
    const draft = this.get(id)
    const key = opaqueId.parse(request)
    if (!draft.sourceConversationId || this.contextSync.isConversationInvalidated(draft.sourceConversationId))
      throw new WorkbenchError('FORBIDDEN', '原话题不可用。', 403)
    if (draft.status === 'confirmed' && draft.confirmationId === key) {
      const cid = draft.confirmedConversationId
      if (!cid || !this.directoryRepo.find('botConversation', cid) || this.contextSync.isConversationInvalidated(cid))
        throw new WorkbenchError('CONFLICT', '原请求已受理，关联话题已不可用。', 409)
      return { conversationId:cid, accepted:true }
    }
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1 || revision > draft.revision)
      throw new WorkbenchError('INVALID_INPUT', '请核对原确认请求的版本。', 400)
    if (draft.status === 'handoffReady' && draft.revision === revision) {
      this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, id, { ...draft, revision:revision + 1, updatedAt:new Date().toISOString() })
      this.callbacks.onChanged?.()
    }
    return { conversationId:null, accepted:false }
  }

  /**
   * FR-03.2: Confirm edited 6-section handoff summary, run high-precision secret scan Fail-Closed,
   * and open a brand-new clean conversation `S2` linked to `S1` (source `S1` remains freely deletable with tombstone!).
   */
  confirmAndOpenNewConversation(
    handoffId: string,
    body: {
      expectedRevision?: number
      expectedEditRevision?: number
      sections?: Partial<HandoffSixSections>
      title?: string
      review?: unknown
      confirmationId?: string
    },
    actor?: { delegatedBy?: string | null },
  ): { draft: StoredHandoffDraft, conversation: ModelRow } {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号禁止确认开启他人个人单聊或频道新会话。', 403)
    }
    const draft = this.get(handoffId)
    if (draft.targetKind !== 'conversation' || !draft.sourceConversationId) {
      throw new WorkbenchError('INVALID_INPUT', '该交接草稿不是对话交接类型。', 400)
    }
    if (draft.status === 'handoffStaleBlocked' || this.contextSync.isConversationInvalidated(draft.sourceConversationId)) {
      throw new WorkbenchError('FORBIDDEN', '原会话已触发类别 B 敏感失效，严禁沿用该交接摘要，请直接新建干净会话。', 403)
    }
    if (draft.status === 'confirmed' && draft.confirmationId && body.confirmationId === draft.confirmationId && draft.confirmedConversationId) {
      const existing = this.directoryRepo.find('botConversation', draft.confirmedConversationId)
      if (existing && !this.contextSync.isConversationInvalidated(draft.confirmedConversationId)) return { draft, conversation: existing }
      throw new WorkbenchError('CONFLICT', '该交接已受理，目标话题已不可用。', 409)
    }
    if (draft.status === 'handoffStaleRegular') {
      throw new WorkbenchError('CONFLICT', '源会话新增了问答轮次，交接摘要已过期，请先重新生成。', 409)
    }
    if (draft.status !== 'handoffReady') {
      throw new WorkbenchError('CONFLICT', `当前交接草稿状态（${draft.status}）不可确认开启新会话。`, 409)
    }
    if (body.expectedRevision !== draft.revision) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '交接草稿已被更新，请刷新后重试。', 409)
    }

    const latest = this.getLatestForConversation(draft.sourceConversationId)
    // Only this exact, local editable draft may finish ahead of its own enrichment.
    // Do not exempt pending accepts, other operations or running jobs.
    const active = this.activeDraftingByConv.get(draft.sourceConversationId)
    const pending = active?.draftId === draft.id && active.background && body.expectedEditRevision !== undefined
      ? this.readAttempt(active.operationId) : null
    const enrichment = pending?.progressive ? pending : null
    if (latest?.id !== draft.id || this.callbacks.isConversationBusy?.(draft.sourceConversationId, enrichment?.operationId))
      throw new WorkbenchError('CONFLICT', '话题忙碌或已有更新的交接，请回到原话题核对。', 409)
    const confirmationId = opaqueId.parse(body.confirmationId)
    const sourceConv = this.directoryRepo.find('botConversation', draft.sourceConversationId)
    if (!sourceConv) {
      throw new WorkbenchError('NOT_FOUND', '源会话已不存在，无法创建关联交接会话。', 404)
    }

    const now = new Date().toISOString()
    this.assertCurrent(draft, sourceConv)
    const newConvId = newId()
    const ownerOptions = this.directoryRepo.find('botAssistantOptions', String(sourceConv.ownerId))
    const edit = this.readEdit(draft.id)
    if ((this.activeControllers.has(draft.id) && !enrichment) || (edit || body.expectedEditRevision !== undefined) &&
        (edit?.version ?? 0) !== body.expectedEditRevision)
      throw new WorkbenchError('CONCURRENT_CHANGE','手稿已更新，请核对后再确认。',409)
    if (this.jobLedger.listJobsByConversationId(draft.sourceConversationId).some(j=>!terminalJobStatus(String(recordedJob(j).status))))
      throw new WorkbenchError('CONFLICT','请等待当前轮次结束。',409)
    const input = body.expectedEditRevision !== undefined ? confirmationInput(draft,edit) : body
    const { newConv, reviewedAs, mergedSections, rendered, remarkLength } = prepareChild(draft,input,sourceConv,ownerOptions,newConvId,now)
    const catalogRaw = this.directoryRepo.find('botCatalog', 'main')
    const records: Array<{ kind: string, id: string, payload: ModelRow }> = [
      { kind: 'botConversation', id: newConvId, payload: newConv },
    ]
    // If owner is a channel, update channel.currentId and archive old active channel conversation cleanly
    if (catalogRaw && Array.isArray(catalogRaw.channels)) {
      const channels = catalogRaw.channels as ModelRow[]
      const chIdx = channels.findIndex(c => c.id === sourceConv.ownerId)
      if (chIdx >= 0) {
        if (channels[chIdx]?.currentId !== draft.sourceConversationId || this.callbacks.hasPendingCoordination?.(draft.sourceConversationId)) {
          throw new WorkbenchError('CONFLICT', '来源对话已变化或仍有未结事项，请返回原对话核对。', 409)
        }
        records.push({ kind: 'botConversation', id: draft.sourceConversationId,
          payload: { ...sourceConv, archived: true, grant: null, version: Number(sourceConv.version ?? 0) + 1 } })
        const nextChannels = [...channels]
        nextChannels[chIdx] = { ...nextChannels[chIdx]!, currentId: newConvId }
        records.push({
          kind: 'botCatalog',
          id: 'main',
          payload: { ...catalogRaw, version: Number(catalogRaw.version ?? 0) + 1, channels: nextChannels },
        })
      }
    }

    const confirmedDraft: StoredHandoffDraft = {
      ...draft,
      revision: draft.revision + 1,
      status: 'confirmed',
      confirmationId, reviewedAs, remarkLength,
      sections: mergedSections,
      renderedMarkdown: rendered,
      confirmedConversationId: newConvId,
      updatedAt: now,
    }
    records.push({ kind: BOT_HANDOFF_DRAFT_KIND, id: draft.id, payload: confirmedDraft as unknown as ModelRow })
    if (enrichment) records.push({ kind: ATTEMPT, id: enrichment.id, payload: {
      ...enrichment, phase: 'stopped', stateSeq: enrichment.stateSeq + 1,
      error: '已按核对版本确认，后台补全已结束。',
    } })
    this.store.commitEffects({ guards:[draftGuard(draft.id,draft),editGuard(draft.id,edit)],
      records:[...records,{kind:EDIT,id:draft.id,payload:null}] })
    if (enrichment && active) {
      this.activeDraftingByConv.delete(draft.sourceConversationId)
      this.activeControllers.delete(draft.id)
      active.controller.abort()
    }
    this.callbacks.onChanged?.()
    return { draft: confirmedDraft, conversation: newConv }
  }

  /**
   * FR-03.3: Generate or validate structured handoff summary for Mandate `clean` revision.
   * Permits human with project `report`, OR `delegatedBy` for their own delegated Mandate with `report` & `assignee`.
   * Strictly excludes controlled `.patch` and raw verifier log artifacts (Wave 2 `origin` isolation).
   */
  async generateForMandateCleanRevision(params: {
    mandateId: string
    deliveryId: string
    projectId: string
    title: string
    safeContextText: string
    manualSections?: Partial<HandoffSixSections>
    actor?: { delegatedBy?: string | null, hasProjectReportPermission?: boolean, isDelegatedAssignee?: boolean }
  }): Promise<StoredHandoffDraft> {
    if (this.callbacks.isStalled?.()) {
      throw new WorkbenchError('SERVICE_STALLED', '工作台异步 I/O 停滞，已阻断 Mandate 交接摘要生成。', 503)
    }
    if (params.actor?.hasProjectReportPermission === false) {
      throw new WorkbenchError('FORBIDDEN', '当前成员缺少该项目 report 权，禁止发起 Mandate 交接摘要。', 403)
    }
    if (params.actor?.delegatedBy && params.actor.isDelegatedAssignee !== true) {
      throw new WorkbenchError('FORBIDDEN', '受托账号仅可对本人受托且具 assignee 资格的 Mandate 发起 clean 交接。', 403)
    }

    return retiredDelivery()
  }

  /** Abort all in-flight handoff analysis controllers during graceful server shutdown. */
  close(): void {
    this.contexts.clear()
    for (const ctrl of this.activeControllers.values()) ctrl.abort()
    this.activeControllers.clear()
    this.activeDraftingByConv.clear()
  }

  /** GAP-06c: Clean up handoff drafts owned by a permanently deleted assistant or channel. */
  deleteByOwner(ownerId: string): number {
    this.contexts.clear(ownerId)
    let removed = 0
    for (const draft of this.allDrafts()) {
      if (draft.ownerId === ownerId) {
        this.activeControllers.get(draft.id)?.abort()
        this.activeControllers.delete(draft.id)
        if (draft.sourceConversationId) this.activeDraftingByConv.delete(draft.sourceConversationId)
        this.clearPrivate(draft)
        this.memoryRepo.delete(BOT_HANDOFF_DRAFT_KIND, draft.id)
        removed += 1
      }
    }
    return removed
  }

  /** GAP-06c: Clean up handoff drafts tied to a permanently deleted source conversation (keeps child S2 safe tombstone!). */
  deleteByConversation(conversationId: string): number {
    this.contexts.clear(conversationId)
    let removed = 0
    for (const draft of this.allDrafts()) {
      if (draft.sourceConversationId === conversationId) {
        this.activeControllers.get(draft.id)?.abort()
        this.activeControllers.delete(draft.id)
        if (draft.sourceConversationId) this.activeDraftingByConv.delete(draft.sourceConversationId)
        this.clearPrivate(draft)
        this.memoryRepo.delete(BOT_HANDOFF_DRAFT_KIND, draft.id)
        removed += 1
      }
    }
    return removed
  }
}
