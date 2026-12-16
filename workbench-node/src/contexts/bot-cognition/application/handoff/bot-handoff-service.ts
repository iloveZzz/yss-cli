import { prepareChild } from './handoff-confirmation.js'
import { historicalJob, recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { JobLedgerRepository, type JobLedgerPort } from '../../../../kernel/storage/job-ledger-repository.js'
import { opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../../store.js'
import { getDefaultAgentRuntimeRegistry } from '../../../agent-runtime/index.js'
import { readLatestAgentText, decisionsByJob, describeTurn, historicalTurns, historyDigest, matterOf, packHistory, prefillFacts, roundAnswers, withinConversationScope } from './conversation-history.js'
import { assertNoMemorySecrets } from '../../domain/bot-memory-security.js'
import { BotDirectoryRepository, BotMemoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import type { BotContextSyncService } from '../bot-context-sync.js'
import {
  asHandoff,
  BOT_HANDOFF_DRAFT_KIND,
  DEFAULT_HANDOFF_TIMEOUT_MS,
  emptyHandoffSections,
  handoffSectionsSchema,
  MAX_HANDOFF_SUMMARY_CHARS,
  renderHandoffMarkdown,
  resolvePreferredZeroToolRuntime,
  runDefaultHandoffModel,
  type HandoffModelRunner,
  type HandoffServiceCallbacks,
  type HandoffSixSections,
  type StoredHandoffDraft,
  type ZeroToolRuntimeLookup,
} from './handoff-runtime.js'

export interface BotHandoffServiceDeps extends HandoffServiceCallbacks {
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
  private readonly activeDraftingByConv = new Map<string, { draftId: string, controller: AbortController }>()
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

  isDraftingForConversation(conversationId: string): boolean {
    return this.activeDraftingByConv.has(conversationId)
  }

  get(id: string): StoredHandoffDraft {
    const rec = asHandoff(this.memoryRepo.find(BOT_HANDOFF_DRAFT_KIND, opaqueId.parse(id)))
    if (!rec) throw new WorkbenchError('NOT_FOUND', '未找到指定的结构化交接摘要草稿。', 404)
    return rec
  }

  getLatestForConversation(conversationId: string): StoredHandoffDraft | null {
    const cid = opaqueId.parse(conversationId)
    const since = String(this.directoryRepo.find('botConversation', cid)?.contextStart ?? '')
    const latest = this.allDrafts().find(d => d.targetKind === 'conversation' && d.sourceConversationId === cid && d.createdAt >= since)
    return latest && latest.status !== 'discarded' && latest.status !== 'failed' ? latest : null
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
    for (const draft of this.allDrafts()) {
      if (draft.status === 'handoffDrafting') {
        this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draft.id, {
          ...draft,
          revision: draft.revision + 1,
          status: 'failed',
          failureReason: '服务冷重启已中止未完成的交接摘要生成（已无损退回原会话空闲态，绝不静默重跑）。',
          updatedAt: now,
        } as unknown as ModelRow)
      } else if (draft.status === 'handoffReady' && draft.sourceConversationId) {
        const conv = this.directoryRepo.find('botConversation', draft.sourceConversationId)
        const invalidated = !conv || conv.archived === true || this.contextSync.isConversationInvalidated(draft.sourceConversationId)
        if (!invalidated && draft.targetDigest) {
          // A temporarily unavailable target does not revoke or erase a lawful draft.
          try { this.checkTarget(conv,draft.targetAssistantId) } catch { continue }
        }
        if (!invalidated && (!draft.targetDigest || draft.sourceDigest !== historyDigest(this.turns(draft.sourceConversationId)))) {
          this.onConversationRoundAdded(draft.sourceConversationId)
        }
        if (invalidated) {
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
    const now = new Date().toISOString()
    for (const draft of this.allDrafts()) {
      if (draft.targetKind === 'conversation' && draft.sourceConversationId === conversationId && draft.status === 'handoffReady') {
        this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draft.id, {
          ...draft,
          revision: draft.revision + 1,
          status: 'handoffStaleRegular',
          staleReason: '待确认期间源会话新增了常规问答轮次，请重新生成最新交接摘要。',
          updatedAt: now,
        } as unknown as ModelRow)
      }
    }
  }

  /**
   * FR-03.2: Category B invalidation on source conversation:
   * - If `handoffDrafting` -> immediately abort & discard all partial output!
   * - If `handoffReady` or `handoffStaleRegular` -> transition to `handoffStaleBlocked` (forbids submit & regenerate!).
   */
  onCategoryBInvalidated(conversationId: string, reason: string): void {
    const now = new Date().toISOString()
    const inFlight = this.activeDraftingByConv.get(conversationId)
    if (inFlight) {
      inFlight.controller.abort()
      this.activeDraftingByConv.delete(conversationId)
      this.activeControllers.delete(inFlight.draftId)
    }
    for (const draft of this.allDrafts()) {
      if (draft.targetKind !== 'conversation' || draft.sourceConversationId !== conversationId) continue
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
    const set = new Set(conversationIds)
    for (const draft of this.allDrafts()) {
      if (draft.sourceConversationId && set.has(draft.sourceConversationId)) {
        const ctrl = this.activeControllers.get(draft.id)
        if (ctrl) ctrl.abort()
        this.activeControllers.delete(draft.id)
        this.activeDraftingByConv.delete(draft.sourceConversationId)
        this.memoryRepo.delete(BOT_HANDOFF_DRAFT_KIND, draft.id)
      }
    }
  }

  private turns(cid: string) {
    return historicalTurns(this.jobLedger.listJobsByConversationId(cid).filter(historicalJob).map(recordedJob))
  }

  private checkTarget(conv: ModelRow, assistantId?: string) {
    const preferredRuntime = resolvePreferredZeroToolRuntime(this.runtimeLookup, { conversationId: String(conv.id), assistantId })
    const catalog = this.directoryRepo.find('botCatalog', 'main')
    const owners = [catalog?.assistants, catalog?.channels].flatMap(list => Array.isArray(list) ? list as ModelRow[] : [])
    const owner = owners.find(o => o.id === conv.ownerId)
    if (conv.archived || !owner || owner.archived || !preferredRuntime) {
      throw new WorkbenchError('CONFLICT', '话题已归档或当前助手、模型不可核对。请先恢复目标。', 409)
    }
    getDefaultAgentRuntimeRegistry().get(preferredRuntime.host)?.validateTarget?.(this.store.directory, preferredRuntime.model)
    const checkout = conv.checkout as ModelRow | undefined
    const root = typeof checkout?.projectId === 'string' ? this.callbacks.verifyProject?.(checkout.projectId, checkout.path) : null
    const targetAssistantId = assistantId ?? String((owner.settings as ModelRow)?.defaultAssistantId ?? owner.id)
    const options = this.directoryRepo.find('botAssistantOptions', targetAssistantId)
    const targetDigest = sha256(JSON.stringify([conv.ownerId, targetAssistantId, owner.settings, conv.checkout,
      root, preferredRuntime, conv.permission, options?.permission, options?.folders]))
    return { preferredRuntime, targetDigest, targetAssistantId }
  }

  private snapshot(conv: ModelRow, selection?: string | null) {
    const cid = String(conv.id)
    const rounds = this.turns(cid)
    const assistants = this.directoryRepo.find('botCatalog', 'main')?.assistants
    const solo = Array.isArray(assistants) && assistants.some(a => a.id === conv.ownerId)
    const allowed = rounds.filter(round => withinConversationScope(conv, round, solo))
    const scopes = new Set(allowed.map(matterOf))
    if (scopes.size > 1 && selection === undefined)
      throw new WorkbenchError('CONFLICT', '该话题包含多个事项，请先选择本次交接的事项。', 409)
    const matterId = selection === undefined ? matterOf(allowed.at(-1) ?? {}) : selection
    if (rounds.length && !scopes.has(matterId)) throw new WorkbenchError('CONFLICT', '原事项已变化，请重新选择。', 409)
    const { decisions, changes, conflicts } = decisionsByJob(this.directoryRepo.list('botStructuredInput'), cid, matterId)
    const ranks = new Map(rounds.map((r,i) => [String(r.id), i + 1]))
    const items = rounds.flatMap((r, i) => {
      if (matterOf(r) !== matterId || !withinConversationScope(conv, r, solo)) return []
      const id = String(r.id)
      const item = describeTurn(r, i + 1, this.directoryRepo.find('botEvidence', id),
        () => readLatestAgentText(this.store, id), [...roundAnswers(this.store,id), ...decisions.get(id) ?? []])
      item.supersededBy = ranks.get(changes.get(id) ?? '')
      item.conflict = conflicts.has(id)
      return [item]
    })
    if (items.some(r => r.missingReceipt)) throw new WorkbenchError('CONFLICT', '原操作结果尚未核实，请先回到原请求核对写入回执。', 409)
    const inherited = !conv.contextStart && matterId === null ? String(conv.handoffSummary ?? '') : ''
    return { ...packHistory(items, inherited, matterId), items, roundCount: rounds.length, sourceDigest: historyDigest(rounds) }
  }

  private assertCurrent(draft: StoredHandoffDraft, conv: ModelRow) {
    const { targetDigest } = this.checkTarget(conv,draft.targetAssistantId)
    if (!draft.targetDigest || draft.targetDigest !== targetDigest)
      throw new WorkbenchError('CONCURRENT_CHANGE', '助手、模型、成员或工程已变化，请先核对原目标，未转交材料。', 409)
    const rounds = this.turns(String(conv.id))
    if (draft.sourceDigest !== historyDigest(rounds))
      throw new WorkbenchError('CONCURRENT_CHANGE', '来源轮次或结果已变化，请重新整理。', 409)
    if (this.callbacks.hasPendingCoordination?.(String(conv.id)) || this.callbacks.isStalled?.())
      throw new WorkbenchError('CONFLICT', '仍有未结事项、委派或服务不可用，已保留原话题。', 409)
  }

  /** FR-03.2: Trigger zero-tool read-only structured 6-section handoff summary generation for an idle conversation. */
  async generateForConversation(
    conversationId: string,
    actor?: { delegatedBy?: string | null },
    input: { manual?: boolean, matterId?: string | null, assistantId?:string } = {},
  ): Promise<StoredHandoffDraft> {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止操作他人个人单聊或频道的交接摘要。', 403)
    }
    if (this.callbacks.isStalled?.()) {
      throw new WorkbenchError('SERVICE_STALLED', '工作台异步 I/O 停滞，已阻断生成交接摘要。', 503)
    }
    const cid = opaqueId.parse(conversationId)
    const conv = this.directoryRepo.find('botConversation', cid)
    if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
    if (conv.archived === true) {
      throw new WorkbenchError('CONFLICT', '已归档会话仅可回看，无法发起交接摘要。', 409)
    }
    if (this.contextSync.isConversationInvalidated(cid)) {
      throw new WorkbenchError('FORBIDDEN', '当前会话已触发类别 B 敏感失效，严禁生成或重新生成交接摘要，请直接新建干净会话。', 403)
    }
    if (typeof input.manual !== 'undefined' && typeof input.manual !== 'boolean') throw new WorkbenchError('INVALID_INPUT', '无效的交接方式。', 400)
    if (input.assistantId !== undefined) opaqueId.parse(input.assistantId)
    if (input.matterId != null) opaqueId.parse(input.matterId)
    const existing = this.getLatestForConversation(cid)
    if (existing?.status === 'handoffStaleBlocked') {
      throw new WorkbenchError('FORBIDDEN', '原交接草稿已因类别 B 敏感失效被阻断，严禁在原会话重新生成，请直接新建干净会话。', 403)
    }
    if (this.activeDraftingByConv.has(cid)) {
      throw new WorkbenchError('CONFLICT', '当前会话正在生成结构化交接摘要，请勿重复发起。', 409)
    }
    if (this.callbacks.hasPendingCoordination?.(cid)) {
      throw new WorkbenchError('CONFLICT', '当前对话还有未结事项或待核对委派，请先办结或终止，再交接对话。', 409)
    }
    if (this.callbacks.isConversationBusy?.(cid)) {
      throw new WorkbenchError('CONFLICT', '仅空闲态会话允许生成结构化交接摘要（当前有运行中或待答复轮次）。', 409)
    }

    const rounds = this.jobLedger.listJobsByConversationId(cid).map(recordedJob)
    if (rounds.some(r => !terminalJobStatus(String(r.status ?? '')))) {
      throw new WorkbenchError('CONFLICT', '会话存在未结束或待答复轮次，禁止发起结构化交接摘要。', 409)
    }

    if (existing?.status === 'handoffReady') {
      this.assertCurrent(existing, conv)
      if (input.matterId !== undefined && existing.coverage?.matterId !== input.matterId)
        throw new WorkbenchError('CONFLICT', '请先处理原事项的待审稿。', 409)
      return existing
    }
    const { preferredRuntime, targetDigest, targetAssistantId } = this.checkTarget(conv,input.assistantId)
    const { transcript, roundCount, items, coverage, sourceDigest } = this.snapshot(conv, input.matterId)
    if (!items.length && !coverage.inherited) throw new WorkbenchError('CONFLICT', '当前范围没有可交接的已结束对话。', 409)
    const manual = input.manual === true || getDefaultAgentRuntimeRegistry().get(preferredRuntime.host)?.ordinaryOnly === true
    const title = String(conv.title ?? '未命名话题')
    assertNoMemorySecrets('handoff-title', title)
    const ownerId = String(conv.ownerId)
    const projectId = (conv.checkout as ModelRow | null)?.projectId
    const sections = manual ? prefillFacts(items, coverage.inherited ? conv.handoffSections as HandoffSixSections : undefined) : emptyHandoffSections()
    if (manual) assertNoMemorySecrets('handoff-prefill', renderHandoffMarkdown(sections))
    const now = new Date().toISOString()
    const draftId = newId()
    const draft: StoredHandoffDraft = {
      id: draftId,
      revision: 1,
      targetKind: 'conversation',
      sourceConversationId: cid,
      sourceMandateId: null,
      sourceDeliveryId: null,
      projectId: typeof projectId === 'string' ? projectId : null,
      ownerId, coverage, sourceDigest, targetDigest, targetAssistantId,
      sourceTitle: title,
      sourceRoundCount: roundCount,
      status: manual ? 'handoffReady' : 'handoffDrafting',
      sections,
      renderedMarkdown: manual ? renderHandoffMarkdown(sections) : '',
      hostUsed: manual ? 'manual' : null,
      staleReason: null,
      failureReason: null,
      confirmedConversationId: null,
      delegatedBy: null,
      createdAt: now,
      updatedAt: now,
    }
    this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draftId, draft as unknown as ModelRow)

    if (manual) {
      this.callbacks.onChanged?.()
      return draft
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_HANDOFF_TIMEOUT_MS)
    timer.unref()
    this.activeDraftingByConv.set(cid, { draftId, controller })
    this.activeControllers.set(draftId, controller)
    this.callbacks.onChanged?.()

    try {
      const runner = this.runnerOverride ?? (p => runDefaultHandoffModel({ dataDir:this.store.directory, ...p }))
      const result = await runner({ sourceTitle: title, transcript, preferredRuntime, signal: controller.signal })

      // Re-check Category B invalidation that may have occurred while drafting!
      if (this.contextSync.isConversationInvalidated(cid) || !this.memoryRepo.find(BOT_HANDOFF_DRAFT_KIND, draftId)) {
        this.memoryRepo.delete(BOT_HANDOFF_DRAFT_KIND, draftId)
        throw new WorkbenchError('CONFLICT', '生成交接摘要期间触发类别 B 敏感失效，已立即中止并丢弃产出。', 409)
      }

      if (controller.signal.aborted || this.get(draftId).status !== 'handoffDrafting')
        throw new WorkbenchError('CANCELED', '已停止整理，未采用部分结果。', 409)
      this.assertCurrent(draft, this.directoryRepo.find('botConversation', cid) ?? {})
      const evidence = new Map(coverage.sources.filter(s=>s.kind !== 'omitted').map(s=>[s.number,s]))
      for (const number of result.conflicts ?? []) {
        const source = evidence.get(number)
        if (!source) throw new WorkbenchError('CONFLICT','冲突来源无法核对。',409)
        source.conflict = true
        coverage.requiresReview = true
      }
      for (const change of result.revisions ?? []) {
        const old = evidence.get(change.old)
        if (old && !old.supersededBy && change.current > change.old && evidence.has(change.current))
          old.suggestedRevision = change.current
      }
      const rendered = renderHandoffMarkdown(result.sections)
      assertNoMemorySecrets('handoff-result', rendered)
      const finished: StoredHandoffDraft = {
        ...draft,
        revision: draft.revision + 1,
        status: 'handoffReady',
        sections: result.sections,
        renderedMarkdown: rendered,
        hostUsed: result.host,
        updatedAt: new Date().toISOString(),
      }
      this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draftId, finished as unknown as ModelRow)
      this.callbacks.onChanged?.()
      return finished
    } catch (error) {
      // Lossless rollback to idle (preserving pending Delta); discard if Category B invalidated!
      if (this.contextSync.isConversationInvalidated(cid)) {
        this.memoryRepo.delete(BOT_HANDOFF_DRAFT_KIND, draftId)
      } else {
        const msg = controller.signal.aborted ? '整理已停止或超时，未采用部分结果。'
          : '受控摘要未完成，原话题已保留。可检查当前宿主，或改用事实预填。'
        const existingRow = asHandoff(this.memoryRepo.find(BOT_HANDOFF_DRAFT_KIND, draftId))
        if (existingRow && existingRow.status === 'handoffDrafting') {
          this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draftId, {
            ...existingRow,
            revision: existingRow.revision + 1,
            status: 'failed',
            failureReason: msg,
            updatedAt: new Date().toISOString(),
          } as unknown as ModelRow)
        }
      }
      this.callbacks.onChanged?.()
      if (this.contextSync.isConversationInvalidated(cid)) throw new WorkbenchError('FORBIDDEN', '来源已失效，未保留交接内容。', 403)
      if (controller.signal.aborted) throw new WorkbenchError('CANCELED', '整理已停止或超时，未采用部分结果。', 409)
      throw new WorkbenchError('CONFLICT', '受控摘要未完成，原话题已保留。请核对当前目标或改用事实预填。', 409)
    } finally {
      clearTimeout(timer)
      if (this.activeDraftingByConv.get(cid)?.draftId === draftId) this.activeDraftingByConv.delete(cid)
      this.activeControllers.delete(draftId)
    }
  }

  /** FR-03.2: Emergency stop an in-flight handoff drafting task (allowed during `stalled` for operable entries). */
  stop(
    handoffId: string,
    stalled = false,
    actor?: { delegatedBy?: string | null },
  ): { draft: StoredHandoffDraft, stalledNotice: string | null } {
    const id = opaqueId.parse(handoffId)
    const draft = this.get(id)
    if (actor?.delegatedBy && (draft.targetKind !== 'mandate' || draft.delegatedBy !== actor.delegatedBy)) {
      throw new WorkbenchError('FORBIDDEN', '受托账号仅可急停本人受托发起的 Mandate 交接摘要生成任务。', 403)
    }
    const ctrl = this.activeControllers.get(id)
    if (ctrl) ctrl.abort()
    this.activeControllers.delete(id)
    if (draft.sourceConversationId && this.activeDraftingByConv.get(draft.sourceConversationId)?.draftId === id) this.activeDraftingByConv.delete(draft.sourceConversationId)
    if (draft.status !== 'handoffDrafting') {
      return { draft, stalledNotice: null }
    }
    try {
      const stopped: StoredHandoffDraft = {
        ...draft,
        revision: draft.revision + 1,
        status: 'failed',
        failureReason: '操作者已手动停止交接摘要生成，已无损退回原会话空闲态。',
        updatedAt: new Date().toISOString(),
      }
      this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, id, stopped as unknown as ModelRow)
      this.callbacks.onChanged?.()
      return {
        draft: stopped,
        stalledNotice: stalled ? '止损已下发并落账；交接摘要任务已停止。' : null,
      }
    } catch (error) {
      if (stalled) {
        return { draft, stalledNotice: '止损已下发、终态待重启核对。' }
      }
      throw error
    }
  }

  /** FR-03.2: Discard a ready handoff draft and return losslessly to original conversation (preserving pending Delta). */
  discard(handoffId: string, actor?: { delegatedBy?: string | null }): StoredHandoffDraft {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号禁止放弃他人单聊交接草稿。', 403)
    }
    const draft = this.get(handoffId)
    if (draft.targetKind !== 'conversation' || !['handoffReady','handoffStaleRegular'].includes(draft.status))
      throw new WorkbenchError('CONFLICT', '只可放弃待审或已过期的交接草稿。', 409)
    const updated: StoredHandoffDraft = {
      ...draft,
      revision: draft.revision + 1,
      status: 'discarded',
      sections: emptyHandoffSections(), renderedMarkdown: '', coverage: undefined,
      updatedAt: new Date().toISOString(),
    }
    this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draft.id, updated as unknown as ModelRow)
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
    this.assertCurrent(draft, conv)
    const turns = this.turns(cid)
    const index = turns.findIndex(r => r.id === jobId && matterOf(r) === draft.coverage?.matterId)
    if (index < 0) throw new WorkbenchError('NOT_FOUND', '未找到原轮次。', 404)
    return describeTurn(turns[index]!, index + 1, this.directoryRepo.find('botEvidence', jobId),
      () => readLatestAgentText(this.store, jobId), [...roundAnswers(this.store,jobId), ...decisionsByJob(this.directoryRepo.list('botStructuredInput'),cid,draft.coverage.matterId).decisions.get(jobId) ?? []])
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
    if (latest?.id !== draft.id || this.callbacks.isConversationBusy?.(draft.sourceConversationId))
      throw new WorkbenchError('CONFLICT', '话题忙碌或已有更新的交接，请回到原话题核对。', 409)
    const confirmationId = opaqueId.parse(body.confirmationId)
    const sourceConv = this.directoryRepo.find('botConversation', draft.sourceConversationId)
    if (!sourceConv) {
      throw new WorkbenchError('NOT_FOUND', '源会话已不存在，无法创建关联交接会话。', 404)
    }

    const now = new Date().toISOString()
    this.assertCurrent(draft, sourceConv)
    this.snapshot(sourceConv, draft.coverage?.matterId)
    const newConvId = newId()
    const ownerOptions = this.directoryRepo.find('botAssistantOptions', String(sourceConv.ownerId))
    const { newConv, reviewedAs, mergedSections, rendered } = prepareChild(draft, body, sourceConv, ownerOptions, newConvId, now)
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
      confirmationId, reviewedAs,
      sections: mergedSections,
      renderedMarkdown: rendered,
      confirmedConversationId: newConvId,
      updatedAt: now,
    }
    records.push({ kind: BOT_HANDOFF_DRAFT_KIND, id: draft.id, payload: confirmedDraft as unknown as ModelRow })
    this.store.commitEffects({ records })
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

    const now = new Date().toISOString()
    const draftId = newId()
    if (params.manualSections) {
      const sections = handoffSectionsSchema.parse(params.manualSections)
      const rendered = renderHandoffMarkdown(sections)
      if ([...rendered].length > MAX_HANDOFF_SUMMARY_CHARS) {
        throw new WorkbenchError('INVALID_INPUT', `交接摘要超过 ${MAX_HANDOFF_SUMMARY_CHARS} 字上限。`, 400)
      }
      assertNoMemorySecrets(`mandate-handoff:${params.mandateId}`, rendered)
      const ready: StoredHandoffDraft = {
        id: draftId,
        revision: 1,
        targetKind: 'mandate',
        sourceConversationId: null,
        sourceMandateId: params.mandateId,
        sourceDeliveryId: params.deliveryId,
        projectId: params.projectId,
        ownerId: null,
        sourceTitle: params.title,
        sourceRoundCount: 0,
        status: 'handoffReady',
        sections,
        renderedMarkdown: rendered,
        hostUsed: 'manual',
        staleReason: null,
        failureReason: null,
        confirmedConversationId: null,
        delegatedBy: params.actor?.delegatedBy ?? null,
        createdAt: now,
        updatedAt: now,
      }
      this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draftId, ready as unknown as ModelRow)
      this.callbacks.onChanged?.()
      return ready
    }

    const draft: StoredHandoffDraft = {
      id: draftId,
      revision: 1,
      targetKind: 'mandate',
      sourceConversationId: null,
      sourceMandateId: params.mandateId,
      sourceDeliveryId: params.deliveryId,
      projectId: params.projectId,
      ownerId: null,
      sourceTitle: params.title,
      sourceRoundCount: 0,
      status: 'handoffDrafting',
      sections: emptyHandoffSections(),
      renderedMarkdown: '',
      hostUsed: null,
      staleReason: null,
      failureReason: null,
      confirmedConversationId: null,
      delegatedBy: params.actor?.delegatedBy ?? null,
      createdAt: now,
      updatedAt: now,
    }
    this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draftId, draft as unknown as ModelRow)
    const controller = new AbortController()
    this.activeControllers.set(draftId, controller)
    try {
      const preferredRuntime = resolvePreferredZeroToolRuntime(this.runtimeLookup, {
        mandateId: params.mandateId,
        deliveryId: params.deliveryId,
        projectId: params.projectId,
      })
      const runner = this.runnerOverride ?? (p => runDefaultHandoffModel({ dataDir:this.store.directory, mandate:true, ...p }))
      assertNoMemorySecrets('mandate-title', params.title)
      assertNoMemorySecrets('mandate-transcript', params.safeContextText)
      const res = await runner({ sourceTitle: params.title, transcript: params.safeContextText, preferredRuntime, signal: controller.signal })
      const rendered = renderHandoffMarkdown(res.sections).slice(0, MAX_HANDOFF_SUMMARY_CHARS)
      assertNoMemorySecrets(`mandate-handoff:${params.mandateId}`, rendered)
      const finished: StoredHandoffDraft = {
        ...draft,
        revision: 2,
        status: 'handoffReady',
        sections: res.sections,
        renderedMarkdown: rendered,
        hostUsed: res.host,
        updatedAt: new Date().toISOString(),
      }
      this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draftId, finished as unknown as ModelRow)
      this.callbacks.onChanged?.()
      return finished
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.memoryRepo.save(BOT_HANDOFF_DRAFT_KIND, draftId, {
        ...draft,
        revision: 2,
        status: 'failed',
        failureReason: msg,
        updatedAt: new Date().toISOString(),
      } as unknown as ModelRow)
      this.callbacks.onChanged?.()
      throw error
    } finally {
      this.activeControllers.delete(draftId)
    }
  }

  /** Abort all in-flight handoff analysis controllers during graceful server shutdown. */
  close(): void {
    for (const ctrl of this.activeControllers.values()) ctrl.abort()
    this.activeControllers.clear()
    this.activeDraftingByConv.clear()
  }

  /** GAP-06c: Clean up handoff drafts owned by a permanently deleted assistant or channel. */
  deleteByOwner(ownerId: string): number {
    let removed = 0
    for (const draft of this.allDrafts()) {
      if (draft.ownerId === ownerId) {
        this.activeControllers.get(draft.id)?.abort()
        this.memoryRepo.delete(BOT_HANDOFF_DRAFT_KIND, draft.id)
        removed += 1
      }
    }
    return removed
  }

  /** GAP-06c: Clean up handoff drafts tied to a permanently deleted source conversation (keeps child S2 safe tombstone!). */
  deleteByConversation(conversationId: string): number {
    let removed = 0
    for (const draft of this.allDrafts()) {
      if (draft.sourceConversationId === conversationId) {
        this.activeControllers.get(draft.id)?.abort()
        this.memoryRepo.delete(BOT_HANDOFF_DRAFT_KIND, draft.id)
        removed += 1
      }
    }
    return removed
  }
}
