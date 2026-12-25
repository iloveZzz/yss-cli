import { recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import type { HandoffProgress, HandoffRequest } from '../../../../protocol/contracts/bot-handoff.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../../store.js'
import { getDefaultAgentRuntimeRegistry } from '../../../agent-runtime/index.js'
import { assertNoMemorySecrets } from '../../domain/bot-memory-security.js'
import type { BotDirectoryRepository, BotMemoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import { type HandoffCoverage, type HistoryReadCache, extendCoverage, packHistory, prefillFacts, snapshotHistory } from './conversation-history.js'
import { proposePhoneChoice } from './handoff-decisions.js'
import { ATTEMPT, EDIT, type EditorRecord, mergeEditor, type separateRemark } from './handoff-editor.js'
import {
  BOT_HANDOFF_DRAFT_KIND,
  DEFAULT_HANDOFF_TIMEOUT_MS,
  emptyHandoffSections,
  handoffSectionsSchema,
  renderHandoffMarkdown,
  runDefaultHandoffModel,
  type HandoffServiceCallbacks,
  type HandoffModelRunner,
  type HandoffSixSections,
  type PreferredZeroToolRuntime,
  type StoredHandoffDraft,
} from './handoff-runtime.js'

type Write = { kind: string; id: string; payload: ModelRow | null }
type Guard = { kind: string; id: string; expectedRevision?: number; expectedVersion?: number; mustNotExist?: boolean }
export type Attempt = HandoffProgress & {
  id: string
  cid: string
  fingerprint: string
  createdAt: string
  background: boolean
}
export function editGuard(id: string, edit: EditorRecord | null) {
  return { kind: EDIT, id, ...(edit ? { expectedVersion: edit.version } : { mustNotExist: true }) }
}
export function draftGuard(id: string, draft: StoredHandoffDraft | null) {
  return { kind: BOT_HANDOFF_DRAFT_KIND, id, ...(draft ? { expectedRevision: draft.revision } : { mustNotExist: true }) }
}

export type ActiveGeneration = {
  draftId: string
  controller: AbortController
  operationId: string
  background: boolean
  waiters: Set<() => void>
}

// Only the sequence is observed. Read the authorized draft again after wakeup.
export function waitForChange(active: ActiveGeneration, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      active.waiters.delete(done)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, 6000)
    if (signal.aborted || active.controller.signal.aborted) return done()
    active.waiters.add(done)
    signal.addEventListener('abort', done, { once: true })
  })
}

type GenerationContext = {
  preparation: import('./context-preparation.js').ContextPreparation
  store: WorkbenchStore
  directoryRepo: Pick<BotDirectoryRepository, 'find' | 'list'>
  memoryRepo: Pick<BotMemoryRepository, 'save'>
  callbacks: HandoffServiceCallbacks
  activeDraftingByConv: Map<string, ActiveGeneration>
  activeControllers: Map<string, AbortController>
  runnerOverride?: HandoffModelRunner
  invalidated: (cid: string) => boolean
  jobs: (cid: string) => ModelRow[]
  turns: (cid: string) => ModelRow[]
  get: (id: string) => StoredHandoffDraft
  getLatestForConversation: (cid: string) => StoredHandoffDraft | null
  checkTarget: (
    conv: ModelRow,
    assistantId?: string,
  ) => { preferredRuntime: PreferredZeroToolRuntime; targetDigest: string; targetAssistantId: string }
  assertCurrent: (draft: StoredHandoffDraft, conv: ModelRow) => void
  confirmedContent: (draft: StoredHandoffDraft) => ReturnType<typeof separateRemark>
  readEdit: (id: string) => EditorRecord | null
  fail: (a: Attempt, error: string, phase: 'failed' | 'stopped') => void
}

type StartInput = Partial<HandoffRequest> & { manual?: boolean; fingerprint?: string }

// Preparing and committing a generation are synchronous. The host is never awaited in a transaction.
export function startGeneration(
  ctx: GenerationContext,
  conversationId: string,
  actor: { delegatedBy?: string | null } | undefined,
  input: StartInput,
) {
  function verifyPrefix(base: StoredHandoffDraft, prefix: { sourceDigest: string; evidenceDigest: string }) {
    if (prefix.sourceDigest !== base.sourceDigest || prefix.evidenceDigest !== base.evidenceDigest)
      throw new WorkbenchError('CONCURRENT_CHANGE', '历史依据已修订，请选择完整整理。', 409)
  }

  function mergeSaved(before: StoredHandoffDraft, after: StoredHandoffDraft, records: Write[], guards: Guard[]) {
    const prior = ctx.readEdit(before.id)
    guards.push(editGuard(before.id, prior))
    if (prior) records.push({ kind: EDIT, id: before.id, payload: { ...mergeEditor(before, after, prior) } })
  }

  const started = performance.now()
  if (actor?.delegatedBy) {
    throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止操作他人个人单聊或频道的交接摘要。', 403)
  }
  if (ctx.callbacks.isStalled?.()) {
    throw new WorkbenchError('SERVICE_STALLED', '工作台异步 I/O 停滞，已阻断生成交接摘要。', 503)
  }
  const cid = opaqueId.parse(conversationId)
  const conv = ctx.directoryRepo.find('botConversation', cid)
  if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
  if (conv.archived === true) {
    throw new WorkbenchError('CONFLICT', '已归档会话仅可回看，无法发起交接摘要。', 409)
  }
  if (conv?.contextMode === 'temporary') throw new WorkbenchError('FORBIDDEN', '临时话题不能整理交接。', 403)
  if (ctx.invalidated(cid)) {
    throw new WorkbenchError(
      'FORBIDDEN',
      '当前会话已触发类别 B 敏感失效，严禁生成或重新生成交接摘要，请直接新建干净会话。',
      403,
    )
  }
  if (typeof input.manual !== 'undefined' && typeof input.manual !== 'boolean')
    throw new WorkbenchError('INVALID_INPUT', '无效的交接方式。', 400)
  if (input.assistantId !== undefined) opaqueId.parse(input.assistantId)
  if (input.matterId != null) opaqueId.parse(input.matterId)
  const existing = ctx.getLatestForConversation(cid)
  if (existing?.status === 'handoffStaleBlocked') {
    throw new WorkbenchError(
      'FORBIDDEN',
      '原交接草稿已因类别 B 敏感失效被阻断，严禁在原会话重新生成，请直接新建干净会话。',
      403,
    )
  }
  if (ctx.activeDraftingByConv.has(cid)) {
    throw new WorkbenchError('CONFLICT', '当前会话正在生成结构化交接摘要，请勿重复发起。', 409)
  }
  if (ctx.callbacks.hasPendingCoordination?.(cid)) {
    throw new WorkbenchError('CONFLICT', '当前对话还有未结事项或待核对委派，请先办结或终止，再交接对话。', 409)
  }
  if (ctx.callbacks.isConversationBusy?.(cid)) {
    throw new WorkbenchError('CONFLICT', '仅空闲态会话允许生成结构化交接摘要（当前有运行中或待答复轮次）。', 409)
  }

  const rounds = ctx.jobs(cid).map(recordedJob)
  if (rounds.some((r) => !terminalJobStatus(String(r.status ?? '')))) {
    throw new WorkbenchError('CONFLICT', '会话存在未结束或待答复轮次，禁止发起结构化交接摘要。', 409)
  }

  const operationId = input.operationId ?? newId()
  const background = !!input.operationId
  const updating = existing?.status === 'handoffStaleRegular' || existing?.status === 'handoffReady'
  const progressive = background && input.mode === 'auto'
  const useConfirmed = progressive && existing?.status === 'confirmed' && input.baseDraftId === existing.id
  const reuse = input.mode === 'reuse'
  const incremental = input.mode === 'incremental'
  if (existing?.status === 'handoffReady' && !background) {
    if (
      (input.assistantId && input.assistantId !== existing.targetAssistantId) ||
      (input.matterId !== undefined && input.matterId !== existing.coverage?.matterId)
    )
      throw new WorkbenchError('CONFLICT', '请先处理原接手人和事项的待审稿。', 409)
    ctx.assertCurrent(existing, conv)
    return existing
  }
  if (
    (reuse || incremental || useConfirmed || (updating && background)) &&
    (!existing || !background || input.baseDraftId !== existing.id || input.expectedRevision !== existing.revision)
  )
    throw new WorkbenchError('CONCURRENT_CHANGE', '原稿已变化，请先刷新。', 409)
  if (
    (reuse && existing?.status !== 'confirmed') ||
    (incremental && !['handoffStaleRegular', 'confirmed'].includes(existing?.status ?? ''))
  )
    throw new WorkbenchError('CONFLICT', '原稿不能用于该操作。', 409)
  const base = updating || reuse || incremental || useConfirmed ? existing : null
  if (updating && !background && ctx.readEdit(existing.id))
    throw new WorkbenchError('CONFLICT', '原稿已有本机编辑，请使用新版工作台。', 409)
  if (updating && Object.keys(ctx.readEdit(existing.id)?.conflicts ?? {}).length)
    throw new WorkbenchError('CONFLICT', '请先核对现有手稿冲突。', 409)
  const { preferredRuntime, targetDigest, targetAssistantId } = ctx.checkTarget(conv, input.assistantId)
  if (base && (targetDigest !== base.targetDigest || base.coverage?.matterId !== input.matterId))
    throw new WorkbenchError('CONCURRENT_CHANGE', '原事项或目标已变化，请核对。', 409)
  const turns = ctx.turns(cid)
  const events: HistoryReadCache = new Map()
  const snapshot = snapshotHistory(ctx.store, ctx.directoryRepo, conv, turns, input.matterId, events)
  const { roundCount, items, sourceDigest, evidenceDigest } = snapshot
  let coverage: HandoffCoverage
  let transcript = ''
  let incrementalBase: HandoffSixSections | undefined
  if (!items.length && !snapshot.inheritedSections) throw new WorkbenchError('CONFLICT', '当前范围没有可交接的已结束对话。', 409)
  const manual =
    !reuse && (input.manual === true || (progressive && process.env.YSS_HANDOFF_AUTOFILL === '0') ||
      getDefaultAgentRuntimeRegistry().get(preferredRuntime.host)?.ordinaryOnly === true)
  const title = String(conv.title ?? '未命名话题')
  assertNoMemorySecrets('handoff-title', title)
  let sections = manual || progressive ? prefillFacts(items, snapshot.inheritedSections) : emptyHandoffSections()
  let summaryThroughRound: number | undefined
  // Verify the export scope independently. A private candidate cannot widen the
  // audience even if the handoff points back to the same assistant.
  const compatible = (p: { targetDigest?: string; sourceDigest?: string; evidenceDigest?: string; roundCount: number }) => {
    if (p.targetDigest !== targetDigest || p.roundCount > roundCount) return false
    const checked = snapshot.digestsThrough(p.roundCount)
    return checked.sourceDigest === p.sourceDigest && checked.evidenceDigest === p.evidenceDigest
  }
  const member = process.env.YSS_CONTEXT_REUSE !== '0' && progressive && !manual && !snapshot.matterId && !base
    ? ctx.preparation.member(cid, targetAssistantId) : undefined
  const joined = member?.task && !member.task.controller.signal.aborted && compatible(member.task.prefix)
    ? member.task : undefined
  const candidate = !joined && member?.prepared && compatible(member.prepared) ? member.prepared : undefined
  const clean = base && (reuse || incremental || progressive) ? ctx.confirmedContent(base) : undefined
  const validBase = base && !manual && clean && !clean.ambiguous && base.hostUsed && base.hostUsed !== 'manual' &&
    base.coverage && !base.coverage.legacyConstraint && !base.coverage.omitted &&
    !base.coverage.sources.some(s => s.conflict) && compatible({ ...base, roundCount: base.sourceRoundCount })
  const previous = candidate ? { count: candidate.roundCount, coverage: candidate.coverage, sections: candidate.result.sections }
    : validBase && base && clean && base.coverage && (incremental || progressive)
      ? { count: base.sourceRoundCount, coverage: base.coverage, sections: clean.sections } : null
  const reusePrepared = !!previous && previous.count === roundCount
  if (incremental && !manual && (!previous || reusePrepared))
    throw new WorkbenchError('CONFLICT', '旧稿无法安全增量更新，请选择完整整理。', 409)
  if (reuse && base) {
    verifyPrefix(base, snapshot)
    if (!clean || clean.ambiguous || !base.coverage)
      throw new WorkbenchError('CONFLICT','旧稿范围或备注边界不明，请核对后重新整理。',409)
    sections = clean.sections
    coverage = structuredClone(base.coverage)
  } else if (previous) {
    summaryThroughRound = previous.count
    const added = items.filter(item => item.number > previous.count)
    if (reusePrepared) {
      sections = structuredClone(previous.sections)
      coverage = structuredClone(previous.coverage)
    } else {
      if (!added.length) throw new WorkbenchError('CONFLICT', '所选事项没有新增材料，请核对范围。', 409)
      incrementalBase = handoffSectionsSchema.parse(previous.sections)
      assertNoMemorySecrets('handoff-base', renderHandoffMarkdown(incrementalBase))
      const delta = packHistory(added, '', snapshot.matterId, incrementalBase)
      transcript = delta.transcript
      if (progressive) sections = prefillFacts(added, previous.sections)
      coverage = extendCoverage(previous.coverage, delta.coverage)
    }
  } else if (joined && joined.prefix.roundCount === roundCount) {
    coverage = structuredClone(joined.prefix.coverage)
  } else {
    const full = snapshot.pack()
    coverage = full.coverage
    transcript = full.transcript
  }
  if (manual || progressive) proposePhoneChoice(coverage, items, sections.confirmedDecisions)
  if (coverage.legacyConstraint) sections.pendingConstraints = ''
  assertNoMemorySecrets('handoff-prefill', renderHandoffMarkdown(sections))
  const now = new Date().toISOString()
  const prior = updating ? existing : null
  const draftId = prior?.id ?? newId()
  const local = manual || reuse || reusePrepared
  const editable = local || progressive
  const projectId = (conv.checkout as ModelRow | null)?.projectId
  const draft: StoredHandoffDraft = {
    id: draftId,
    revision: (prior?.revision ?? 0) + 1,
    targetKind: 'conversation',
    ...(turns.some(t => (t.bot as ModelRow | undefined)?.projectedChannel) ? { sharedChannel: true } : {}),
    sourceConversationId: cid,
    sourceMandateId: null,
    sourceDeliveryId: null,
    projectId: typeof projectId === 'string' ? projectId : null,
    ownerId: String(conv.ownerId),
    coverage,
    sourceDigest,
    evidenceDigest,
    targetDigest,
    targetAssistantId,
    sourceTitle: title,
    sourceRoundCount: roundCount,
    status: editable ? 'handoffReady' : 'handoffDrafting',
    sections,
    renderedMarkdown: editable ? renderHandoffMarkdown(sections) : '',
    hostUsed: manual || (progressive && !reusePrepared) ? 'manual' : local ? (base?.hostUsed ?? candidate?.result.host ?? null) : null,
    staleReason: null,
    failureReason: null,
    confirmedConversationId: null,
    delegatedBy: null,
    createdAt: prior?.createdAt ?? now,
    updatedAt: now,
  }
  const elapsed = () => Math.round(performance.now() - started)
  const a: Attempt = {
    id: operationId,
    operationId,
    cid,
    background,
    createdAt: now,
    fingerprint: input.fingerprint ?? operationId,
    draftId,
    phase: local ? 'ready' : 'preparing',
    stateSeq: 1,
    throughRound: roundCount,
    progressive,
    summaryThroughRound,
    strategy: manual ? 'facts' : joined || (candidate && !base && reusePrepared) ? 'prepared' : local ? 'reuse' : incremental || summaryThroughRound !== undefined ? 'incremental' : 'full',
    timings: { prepareMs: elapsed(), inputChars: local || joined ? 0 : transcript.length, modelRequests: 0 },
  }
  if (editable) a.timings.draftMs = elapsed()
  if (local) a.timings.readyMs = elapsed()
  const records: Write[] = [{ kind: ATTEMPT, id: operationId, payload: { ...a } }]
  const guards: Guard[] = [{ kind: ATTEMPT, id: operationId, mustNotExist: true }, draftGuard(draftId, prior)]
  if (!prior || editable) records.push({ kind: BOT_HANDOFF_DRAFT_KIND, id: draftId, payload: { ...draft } })
  if (base && !prior) guards.push(draftGuard(base.id, base))
  if (prior && editable) mergeSaved(prior, draft, records, guards)
  ctx.store.commitEffects({ records, guards })
  if (member && (joined || summaryThroughRound !== undefined)) member.used++
  if (local) {
    ctx.callbacks.onChanged?.()
    return draft
  }
  const controller = new AbortController()
  if (joined) controller.signal.addEventListener('abort', () => joined.controller.abort(), { once: true })
  const current = () => ctx.activeDraftingByConv.get(cid)?.operationId === operationId
  const timer = setTimeout(() => controller.abort(), DEFAULT_HANDOFF_TIMEOUT_MS)
  timer.unref()
  const waiters = new Set<() => void>()
  const notify = () => { for (const done of waiters) done() }
  controller.signal.addEventListener('abort', notify, { once: true })
  ctx.activeDraftingByConv.set(cid, { draftId, controller, operationId, background, waiters })
  ctx.activeControllers.set(draftId, controller)
  ctx.callbacks.onChanged?.()
  const progress: NonNullable<Parameters<HandoffModelRunner>[0]['progress']> = (phase, level, tokens, modelOutputChars, total) => {
    if (!current() || controller.signal.aborted) return
    a.phase = phase
    a.stateSeq++
    if (level !== undefined) a.thinkingLevel = level
    if (phase === 'waiting') a.timings.modelRequests = 1
    if (typeof tokens === 'number') a.timings.outputTokens = tokens
    if (typeof total === 'number') {
      a.timings.turnTokens = total
      if (typeof tokens === 'number' && tokens <= total) a.timings.inputTokens = total - tokens
    }
    // outputChars is the complete rendered summary, including unchanged fields.
    if (modelOutputChars !== undefined) a.timings.modelOutputChars = modelOutputChars
    a.timings[phase + 'Ms'] = elapsed()
    ctx.memoryRepo.save(ATTEMPT, operationId, { ...a })
    notify()
  }
  const execute = async () => {
    try {
      controller.signal.throwIfAborted()
      const source = ctx.directoryRepo.find('botConversation', cid)
      if (!source || ctx.invalidated(cid) || ctx.checkTarget(source, targetAssistantId).targetDigest !== targetDigest)
        throw new WorkbenchError('CONCURRENT_CHANGE', '来源或接手目标已变化。', 409)
      verifyPrefix(draft, snapshotHistory(ctx.store, ctx.directoryRepo, source,
        ctx.turns(cid), coverage.matterId, events).digestsThrough(roundCount))
      const run: HandoffModelRunner = ctx.runnerOverride ?? (p => runDefaultHandoffModel({ dataDir: ctx.store.directory, ...p }))
      const runner: HandoffModelRunner = joined ? async params => {
        const completed = await joined.promise
        controller.signal.throwIfAborted()
        if (!completed || !compatible(completed)) throw new WorkbenchError('CONFLICT', '预备摘要已失效。', 409)
        if (completed.roundCount === roundCount) return structuredClone(completed.result)
        // New messages may arrive while preparation is running. Recheck before
        // sending the delta, and never resubmit the in-flight prefix.
        const live = ctx.directoryRepo.find('botConversation', cid)
        if (!live || ctx.invalidated(cid) || ctx.checkTarget(live, targetAssistantId).targetDigest !== targetDigest)
          throw new WorkbenchError('CONCURRENT_CHANGE', '来源或接手目标已变化。', 409)
        verifyPrefix(draft, snapshotHistory(ctx.store, ctx.directoryRepo, live,
          ctx.turns(cid), coverage.matterId, events).digestsThrough(roundCount))
        const extra = items.filter(i => i.number > completed.roundCount)
        const incrementalBase = handoffSectionsSchema.parse(completed.result.sections)
        const delta = packHistory(extra, '', snapshot.matterId, incrementalBase)
        if (!extra.length || delta.coverage.omitted || completed.coverage.omitted)
          throw new WorkbenchError('CONFLICT', '新增范围需要核对，请使用事实稿。', 409)
        coverage = extendCoverage(completed.coverage, delta.coverage)
        a.summaryThroughRound = completed.roundCount
        a.strategy = 'incremental'
        a.timings.inputChars = delta.transcript.length
        return run({ ...params, transcript: delta.transcript, incrementalBase })
      } : run
      const abort = new Promise<never>((_, reject) =>
        controller.signal.addEventListener('abort', () => reject(new WorkbenchError('CANCELED', '整理已停止或超时。', 409)), {
          once: true,
        }),
      )
      const result = await Promise.race([
        runner({
          sourceTitle: title,
          transcript,
          incrementalBase,
          preferredRuntime,
          signal: controller.signal,
          complex: items.some((r) => r.conflict || r.supersededBy),
          progress,
        }),
        abort,
      ])
      if (!current() || controller.signal.aborted) throw new WorkbenchError('CANCELED', '整理已停止。', 409)
      const live = ctx.get(draftId)
      const basis = progressive ? draft : prior ?? draft
      const newlyStale =
        basis.status === 'handoffReady' && live.status === 'handoffStaleRegular' && live.revision === basis.revision + 1
      if (
        ctx.invalidated(cid) ||
        (!newlyStale && live.revision !== basis.revision) ||
        ctx.getLatestForConversation(cid)?.id !== draftId
      )
        throw new WorkbenchError('CONCURRENT_CHANGE', '依据已失效。', 409)
      const original = ctx.directoryRepo.find('botConversation', cid)
      if (
        !original ||
        ctx.checkTarget(original, targetAssistantId).targetDigest !== targetDigest ||
        ctx.callbacks.hasPendingCoordination?.(cid) ||
        ctx.callbacks.isStalled?.()
      )
        throw new WorkbenchError('CONCURRENT_CHANGE', '接手目标或协作状态已变化。', 409)
      const latestTurns = ctx.turns(cid)
      // Re-read after the asynchronous model call. Later rounds must not
      // invalidate the fixed prefix, but changed receipts in it must.
      verifyPrefix(draft, snapshotHistory(ctx.store, ctx.directoryRepo, original,
        latestTurns, coverage.matterId, events).digestsThrough(roundCount))
      const changed =
        newlyStale ||
        latestTurns.length > roundCount ||
        ctx.jobs(cid).some((job) => !terminalJobStatus(String(recordedJob(job).status)))
      const evidence = new Map(coverage.sources.filter((s) => s.kind !== 'omitted').map((s) => [s.number, s]))
      for (const number of result.conflicts ?? []) {
        const source = evidence.get(number)
        if (!source) throw new WorkbenchError('INVALID_INPUT', '冲突来源无法核对。', 400)
        source.conflict = true
        coverage.requiresReview = true
      }
      for (const change of result.revisions ?? []) {
        const old = evidence.get(change.old)
        if (!old || change.current <= change.old || !evidence.has(change.current) ||
            (a.strategy === 'incremental' && a.summaryThroughRound !== undefined && change.current <= a.summaryThroughRound))
          throw new WorkbenchError('INVALID_INPUT', '修订来源无法核对。', 400)
        if (!old.supersededBy) old.suggestedRevision = change.current
      }
      proposePhoneChoice(coverage, items, result.sections.confirmedDecisions)
      if (coverage.legacyConstraint) result.sections.pendingConstraints = ''
      const rendered = renderHandoffMarkdown(result.sections)
      assertNoMemorySecrets('handoff-result', rendered)
      const finished: StoredHandoffDraft = {
        ...draft,
        coverage,
        revision: live.revision + 1,
        status: changed ? 'handoffStaleRegular' : 'handoffReady',
        staleReason: changed ? '已有新消息，原稿已保留。请在本轮结束后更新。' : null,
        sections: result.sections,
        renderedMarkdown: rendered,
        hostUsed: result.host,
        updatedAt: new Date().toISOString(),
      }
      a.phase = 'ready'
      a.summaryThroughRound = roundCount
      a.stateSeq++
      a.timings.outputChars = rendered.length
      a.timings.readyMs = elapsed()
      const updates: Write[] = [
        { kind: BOT_HANDOFF_DRAFT_KIND, id: draftId, payload: { ...finished } },
        { kind: ATTEMPT, id: operationId, payload: { ...a } },
      ]
      const checks: Guard[] = [draftGuard(draftId, live)]
      if (prior || progressive) mergeSaved(basis, finished, updates, checks)
      ctx.store.commitEffects({ records: updates, guards: checks })
      return finished
    } catch (error) {
      a.timings.failedMs = elapsed()
      const reason = controller.signal.aborted
        ? '整理已停止或超时。'
        : error instanceof WorkbenchError && error.code === 'CONCURRENT_CHANGE'
          ? '来源或目标已变化，请核对后重新整理。'
          : error instanceof WorkbenchError && error.code === 'NOT_READY'
            ? '当前模型不可用，可改用事实预填。'
            : error instanceof SyntaxError || (error instanceof WorkbenchError && error.code === 'INVALID_INPUT')
              ? '摘要格式、来源或长度不符合要求，请核对范围或改用事实预填。'
              : '受控摘要未完成，请检查当前宿主或改用事实预填。'
      if (current()) ctx.fail(a, reason, 'failed')
      throw new WorkbenchError(controller.signal.aborted ? 'CANCELED' : 'CONFLICT', reason, 409)
    } finally {
      clearTimeout(timer)
      notify()
      if (current()) {
        ctx.activeDraftingByConv.delete(cid)
        ctx.activeControllers.delete(draftId)
        ctx.callbacks.onChanged?.()
      }
    }
  }
  if (!background) return execute()
  setImmediate(
    () =>
      void execute().catch(() => {
        /* terminal status is persisted by execute */
      }),
  )
  return progressive ? draft : prior ?? draft
}
