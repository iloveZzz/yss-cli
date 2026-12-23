import { captureAccess } from '../task-access.js'
import { writeRestriction } from '../../../../protocol/contracts/bot-matter-control.js'
import { operationIntent } from './operation-intent.js'
import { createHash, randomBytes } from 'node:crypto'
import { getDefaultAgentRuntimeRegistry } from '../../../agent-runtime/index.js'
import { recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import { channelMessage, routingScope } from '../../../../protocol/contracts/bot-professional-routing.js'
import { guideRecipient } from '../../../../protocol/bot-guidance.js'
import { botRuntimeSchema } from '../admin/admin-types-and-options.js'
import { activeTurnGuideSchema } from '../../../../protocol/contracts/mobile.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import { cancelRoundJob } from './round-job-coordinator.js'
import {
  BOT_CATALOG_KIND,
  BOT_CONVERSATION_KIND,
  BOT_EVIDENCE_KIND,
  type RoundRuntimeContext,
} from './round-types.js'

export interface GuideActorContext {
  readonly clientScope: 'desktop' | 'mobile'
  readonly deviceId: string
  readonly deviceName: string
  readonly homeOwner: boolean
  readonly workspaceAccess?: import('../related-folders.js').ScopeAccess
  readonly lookupOnly?: boolean
  readonly allowDeferredReply?: boolean
  readonly recheckMobile?: () => void
}

export interface GuideRoundResult {
  readonly ok: true
  readonly mode: 'steer' | 'queue' | 'interrupt'
  readonly delivered: 'write_restricted' | 'native_steer' | 'degraded_to_queue' | 'queued' | 'interrupted_and_restarted'
  readonly requestId: string
  readonly steerId?: string
  readonly disposition?: string
  readonly degradedToQueue?: boolean
  readonly queuedNoteId?: string
  readonly newJobId?: string
  readonly newJob?: Record<string, unknown>
  readonly clearedDraftVersion?: number
  readonly message: string
}

/**
 * FR-04.2 / FR-04.3 / FR-04.4 / MOB-06 / MOB-12:
 * Unified 3-mode active-turn guidance (`steer` / `queue` / `interrupt`):
 * - Queries `AgentRuntimeRegistry.supportsMidTurnSteer(host)` (R9 compliant, zero host literals).
 * - Persists audit event BEFORE delivery.
 * - Explicitly degrades unsupported hosts (e.g. DSH) to persistent `botQueuedNote` with deduplicated `withdrawQueuedNoteId` upgrade path.
 * - Enforces waitingInput/suspended/human_handoff/Mandate/channel-@otherBot constraints.
 * - Executes 2-phase `interrupt` with upfront `stalled` rejection and partial-success draft preservation.
 */
export async function guideActiveRound(
  ctx: RoundRuntimeContext,
  conversationId: string,
  jobId: string,
  body: unknown,
  actor: GuideActorContext,
): Promise<GuideRoundResult> {
  const convId = opaqueId.parse(conversationId)
  const jid = opaqueId.parse(jobId)
  const parsed = activeTurnGuideSchema.safeParse(body)
  if (!parsed.success) {
    throw new WorkbenchError('INVALID_INPUT', parsed.error.issues[0]?.message ?? '运行中引导参数无效。', 400)
  }
  const input = parsed.data

  if (ctx.isStalled?.()) {
    throw new WorkbenchError(
      'SERVICE_STALLED',
      '目标主机处于异步 I/O 停滞态（stalled），已前置拒绝运行中引导与中止改向请求，原在途轮次保持不受半途中止。',
      503,
      { runtimeHealth: 'stalled', preserveDraft: 'true' },
    )
  }

  const jobRow = ctx.jobLedger.findJob(jid)
  if (!jobRow) throw new WorkbenchError('NOT_FOUND', '未找到目标执行轮次。', 404)
  const job = recordedJob(jobRow)
  const bot = asObject(job.bot)
  if (asObject(bot.delegationWakeup).transfer) throw new WorkbenchError('FORBIDDEN', '转交回执仅限已核对的材料，不能追加引导。', 403)
  if (String(bot.conversationId ?? '') !== convId) {
    throw new WorkbenchError('NOT_FOUND', '目标执行轮次不属于当前会话。', 404)
  }

  const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
  if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
  const queued = (actor.workspaceAccess || actor.clientScope === 'mobile') && !bot.matterId ? {
    taskAccess: captureAccess(ctx.directoryRepo, conv), projectId: String(asObject(conv.checkout).projectId ?? '') || null,
  } : undefined
  const catalogRaw = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
  const assistants = asArray(catalogRaw?.assistants)
  const channels = asArray(catalogRaw?.channels)
  const channel = channels.find((c) => String(c.id ?? '') === String(conv.ownerId ?? ''))
  const members = asObject(channel?.settings).memberIds
  const channelMemberIds = Array.isArray(members) ? members.map(String) : []

  if (input.sendAfterReply && (!actor.allowDeferredReply || actor.clientScope !== 'desktop' || input.mode !== 'steer' || !channel))
    throw new WorkbenchError('FORBIDDEN', '仅可在本机向当前频道接手人发送补充。', 403)
  const key = createHash('sha256').update(JSON.stringify([input, actor.deviceId])).digest('hex')
  const version = input.composerDraftVersion
  const composer = version !== undefined
  const transferId = input.withdrawQueuedNoteId
  const transfer = transferId && input.mode !== 'queue' ? { job: jid, mode: input.mode, requestId: input.requestId, request: input } : undefined
  const transferRecords = (action: 'claim' | 'consume' | 'release') =>
    transferId && transfer && ctx.queuedNotes ? [ctx.queuedNotes.transferRecord(transferId, transfer, action)] : []
  const receipt = (extra: Record<string, unknown>) => ctx.store.commitEffects({
    records: extra.replacement ? [] : transferRecords(extra.result ? 'consume' : extra.error ? 'release' : 'claim'),
    events: [{ jobId: jid, kind: 'botGuideReceipt', payload: { key, requestId: input.requestId, ...extra }, createdAt: new Date().toISOString() }],
  })
  function clearPendingSteer() {
    const active = ctx.activeJobs.get(jid)
    if (active?.pendingSteerRequestId === input.requestId) delete active.pendingSteerRequestId
  }
  function recordResult(result: GuideRoundResult): GuideRoundResult {
    const { newJob: _newJob, ...summary } = result
    // Never consume edits that raced the host acknowledgement.
    const live = composer ? ctx.directoryRepo.findForWrite(BOT_CONVERSATION_KIND, convId) : undefined
    if (live && version !== undefined && asObject(live.draft).version === version) {
      const draft = { version: version + 1, text: '', assistantId: null, needsRecipient: false,
        recipientIds: [], reference: null, expectedDelivery: [], composerReferences: [], images: [] }
      ctx.store.commitEffects({
        records: [{ kind: BOT_CONVERSATION_KIND, id: convId, payload: { ...live, draft } }],
        events: [{ jobId: jid, kind: 'botGuideReceipt', createdAt: new Date().toISOString(),
          payload: { key, requestId: input.requestId, result: { ...summary, clearedDraftVersion: draft.version } } }],
      })
      ctx.onChanged?.()
      return { ...result, clearedDraftVersion: draft.version }
    }
    receipt({ result: summary })
    return result
  }

  let pending = false
  let replacement: ModelRow | undefined
  const previous = ctx.store.guidanceEvents([jid]).filter(e => e.payload.requestId === input.requestId)
  for (const event of previous) {
    const p = event.payload
    if (event.kind !== 'botGuideReceipt') continue
    if (key !== p.key) throw new WorkbenchError('CONFLICT', '同一请求号不能更换指令或目标。', 409)
    if (p.result) return p.result as GuideRoundResult
    if (p.error) throw new WorkbenchError('CONFLICT', String(p.error), 409)
    if (input.mode === 'interrupt' && p.replacement) replacement = asObject(p.replacement)
    pending = true
  }
  if (pending && input.mode === 'steer') {
    const applied = previous.find(e => e.kind === 'botSteerAccepted' || (e.kind === 'botSteerStatus' &&
      ['accepted', 'consumed'].includes(String(e.payload.status))))
    if (applied) {
      clearPendingSteer()
      return recordResult({ ok: true, mode: 'steer', delivered: 'native_steer', requestId: input.requestId,
        steerId: String(applied.payload.steerId), message: '已核实本轮接收。' })
    }
    if (previous.some(e => e.kind === 'botSteerRejected' || e.kind === 'botSteerStatus' && e.payload.status === 'rejected')) {
      receipt({ error: '本轮未接收，原文已保留。' })
      clearPendingSteer()
      throw new WorkbenchError('CONFLICT', '本轮未接收，原文已保留。', 409)
    }
  }
  if (pending && replacement) {
    const accepted = ctx.store.jobByRequest(input.requestId)
    if (accepted) {
      const next = recordedJob(accepted)
      const recipient = asObject(next.bot)
      const actual = asObject(recipient.requestedRuntime ?? recipient.runtime)
      const expected = asObject(replacement.runtime)
      if (next.kind === 'botRound' && next.id !== jid && recipient.conversationId === convId &&
          recipient.assistantId === replacement.id && recipient.prompt === input.text &&
          actual.host === expected.host && (actual.thinkingLevel ?? null) === (expected.thinkingLevel ?? null) &&
          asObject(actual.model).provider === asObject(expected.model).provider && asObject(actual.model).id === asObject(expected.model).id) {
        return recordResult({ ok: true, mode: 'interrupt', delivered: 'interrupted_and_restarted', requestId: input.requestId,
          newJobId: String(next.id), message: '原轮已中止，已核实新轮受理回执。' })
      }
    }
  }
  // A restart can occur after the durable enqueue but before writing the final receipt.
  if (pending && composer) {
    const note = ctx.queuedNotes?.list({ targetKind: 'conversation', targetId: convId, includeTerminal: true })
      .find(n => n.originJobId === jid && n.manualRequestId === input.requestId)
    if (note) return recordResult({ ok: true, mode: input.mode, requestId: input.requestId,
      delivered: input.mode === 'queue' ? 'queued' : 'degraded_to_queue',
      queuedNoteId: note.id, message: '已核实原队列记录。' })
  }
  if (pending) throw new WorkbenchError('CONFLICT', '原指令送达待核对，请勿重新派发。', 409, { uncertain: 'true' })
  if (actor.lookupOnly) {
    if (terminalJobStatus(String(job.status))) {
      throw new WorkbenchError('CONFLICT', '原轮已结束，未受理本次指令。原文已保留。', 409)
    }
    throw new WorkbenchError('CONFLICT', '暂无送达回执，请稍后再次核对。', 409, { uncertain: 'true' })
  }
  const status = String(job.status ?? '')
  const guiApproval = asObject(bot.guiApproval)
  const isHumanHandoff =
    status === 'waitingInput' &&
    (guiApproval.kind === 'human_handoff' || guiApproval.kind === 'browser_handoff' || guiApproval.handoff === true)
  const isMandateRound = Boolean(bot.delivery || bot.mandateId)
  const currentAssistantId = String(bot.assistantId ?? '')
  const mobileMatter=actor.clientScope==='mobile' && typeof bot.matterId==='string' && bot.matterId
  const liveMatter=mobileMatter?ctx.matters?.service.require(mobileMatter):undefined
  if (mobileMatter && (!liveMatter || liveMatter.conversationId!==convId || liveMatter.version!==input.confirmedMatterVersion ||
    input.matterId!==mobileMatter || input.assistantId!==currentAssistantId || !channelMemberIds.includes(currentAssistantId) ||
    ['completed','terminated','stopping'].includes(liveMatter.status) || resolveRecipient().id!==currentAssistantId))
    throw new WorkbenchError('CONCURRENT_CHANGE','原事项、轮次或接收助手已变更，请刷新。',409)
  const queueScope=typeof bot.matterId==='string'?{matterId:bot.matterId,assistantId:currentAssistantId,originJobId:jid,
    expectedRuntime:bot.requestedRuntime??bot.runtime,projectId:asObject(conv.checkout).projectId}:{}
  if (conv.delegationIsolated || (input.matterId && input.matterId!==bot.matterId)) {
    throw new WorkbenchError('FORBIDDEN', '请在原频道中跟进，不能直接改向隔离分工。', 403)
  }

  if (terminalJobStatus(status) || !ctx.activeJobs.has(jid) || ctx.contextSync?.isConversationInvalidated(convId)) {
    throw new WorkbenchError('CONFLICT', '原轮已结束或失效，请核对原会话。', 409)
  }
  if (input.expectedConversationVersion !== undefined && input.expectedConversationVersion !== conv.version) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '会话已变化，请核对后再操作。', 409)
  }
  const running = ctx.activeJobs.get(jid)!
  if (composer && writeRestriction(input.text)) {
    const current = asObject(conv.draft)
    if (actor.clientScope !== 'desktop' || transferId || conv.archived || channel?.archived || current.version !== version ||
        String(current.text ?? '').trim() !== input.text || input.assistantId !== currentAssistantId ||
        running.controller.signal.aborted || status === 'stopping' || isMandateRound || bot.matterId ||
        !['running', 'waitingInput'].includes(status))
      throw new WorkbenchError('CONCURRENT_CHANGE', '原轮或草稿已变化，请在原任务确认停写。', 409)
    const rules = running.restrictions ??= []
    rules.push({ ...operationIntent(input.text), readOnly: true, noCommit: true, noPush: true })
    const result: GuideRoundResult = { ok: true, mode: input.mode, requestId: input.requestId, delivered: 'write_restricted',
      message: '已限制本轮后续文件写入、提交和推送。已完成的操作不回滚。' }
    if (current.reference || current.intakeId || asArray(current.images).length || asArray(current.composerReferences).length ||
        !/^(?:请)?(?:立即)?(?:停写|停止修改文件|停止写入|暂停写入)[。！! ]*$/.test(input.text)) {
      const kept = { ...result, message: result.message + ' 其余要求未发送，原稿已保留。' }
      receipt({ result: kept })
      return kept
    }
    return recordResult(result)
  }
  if (running.controller.signal.aborted || status === 'stopping') {
    throw new WorkbenchError('CONFLICT', '原轮正在停止，请先核对原请求。', 409)
  }
  if (running.switchingContext) throw new WorkbenchError('CONFLICT', '正在恢复任务，草稿会保留。', 409)
  if (running.pendingSteerRequestId && !(composer && channel && input.mode === 'queue' && !input.continueOnce)) {
    throw new WorkbenchError('CONFLICT', '仍有轮中指令待核对，请先查看原请求。', 409)
  }
  const enqueue = composer && input.mode === 'queue'
  const draft = asObject(conv.draft)
  const ids = Array.isArray(draft.recipientIds) ? draft.recipientIds.map(String) : []
  const materials = !!(draft.reference || [draft.images, draft.expectedDelivery, draft.composerReferences].some(v => Array.isArray(v) && v.length))
  const multiple = enqueue && !!channel && ids.length > 1
  let deliveryTags: Record<string, string> | undefined
  let originalDeliveryTag: string | undefined
  let targetId = currentAssistantId
  let expectedRuntime = bot.requestedRuntime ?? bot.runtime
  let snapshot: ModelRow | undefined
  if (composer) {
    if (actor.clientScope !== 'desktop' || input.sendAfterReply || transferId || isMandateRound ||
        bot.matterId || bot.delegation || bot.delegationWakeup || conv.archived || channel?.archived ||
        isHumanHandoff || (bot.consultation && !enqueue) ||
        status !== 'running' && !(input.mode !== 'steer' && ['waitingInput', 'suspended'].includes(status))) {
      throw new WorkbenchError('CONFLICT', '当前状态不可补充，请核对原轮或处理原卡。', 409)
    }
    if (draft.version !== version || String(draft.text ?? '').trim() !== input.text ||
        draft.prepared || draft.intakeId || draft.previewOnly || draft.newMatter || draft.replyMatterId ||
        draft.continuation || draft.needsRecipient || !enqueue && materials ||
        !input.text && !asArray(draft.images).length && !asArray(draft.composerReferences).some(r => r.kind === 'skill')) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '草稿、材料或接收人已变化，原文已保留。', 409)
    }
    let speaker: string | undefined
    if (multiple) {
      const ctxChannel = ctx.matters?.context(convId)
      if (!ctxChannel || new Set(ids).size !== ids.length || ids.some(id => !ctxChannel.memberIds.includes(id)))
        throw new WorkbenchError('CONCURRENT_CHANGE', '频道成员已变化，请核对点名名单。', 409)
      const route = channelMessage(input.text, ids, ctxChannel.roles ?? {}, ctxChannel.capability, {
        routing: ctxChannel.routing, hostId: ctxChannel.hostId, defaultId: ctxChannel.defaultAssistantId,
        images: !!asArray(draft.images).length,
      })
      speaker = route.mode === 'coordinate' ? ctxChannel.hostId : route.independent?.[0]
      if (!speaker || speaker !== input.assistantId || route.independent && JSON.stringify(route.independent) !== JSON.stringify(ids))
        throw new WorkbenchError('CONCURRENT_CHANGE', '请先确认本次分配方式和接收名单。', 409)
      deliveryTags = {}
      for (const id of new Set([speaker, ...ids])) {
        const cap = ctxChannel.capability?.(id)
        if (!cap?.deliveryTag || cap.blocked) throw new WorkbenchError('CONFLICT', '有成员暂时无法接收，请核对名单。', 409)
        deliveryTags[id] = cap.deliveryTag
      }
    }
    const target = resolveRecipient(speaker)
    targetId = target.id
    expectedRuntime = target.runtime
    if (input.assistantId !== targetId || !multiple && ids.some(id => id !== targetId) ||
        draft.assistantId && draft.assistantId !== targetId || input.mode === 'steer' && targetId !== currentAssistantId)
      throw new WorkbenchError('CONCURRENT_CHANGE', '请核对接收人后重新发送。', 409)
    if (channel) {
      const member = ctx.matters?.context(convId).capability?.(targetId)
      originalDeliveryTag = member?.deliveryTag
      if (!member || member.blocked || !originalDeliveryTag || targetId === currentAssistantId && routingScope(member) !== bot.routingScope)
        throw new WorkbenchError('CONCURRENT_CHANGE', '成员的接收范围已变化，请核对。', 409)
    }
    const availability = getDefaultAgentRuntimeRegistry().steerAvailability(String(running.host ?? job.agentHost), jid)
    if (input.mode === 'steer' && availability === 'starting')
      throw new WorkbenchError('CONFLICT', '原轮暂未就绪，草稿已保留。', 409)
    if (enqueue) {
      if (!queued?.taskAccess) throw new WorkbenchError('FORBIDDEN', '请从有权操作的本机工作台排队。', 403)
      if (asArray(draft.images).length) {
        if (!ctx.chatMedia) throw new WorkbenchError('CONFLICT', '图片尚不可用。', 409)
        ctx.chatMedia.validateDraftAttachments(convId, asArray(draft.images).map(i => String(i.mediaId)))
      }
      if (multiple || materials || targetId !== currentAssistantId || bot.consultation || input.text.length > 2000)
        snapshot = { ...draft, recipientIds: multiple ? ids : channel ? [targetId] : [], deliveryTags }
      if (input.continueOnce && (snapshot || availability !== 'ready' || status !== 'running' ||
          bot.fromQueuedNote || bot.automaticContinuation || !input.text || running.pendingSteerRequestId))
        throw new WorkbenchError('CONFLICT', '此消息只能排队待确认，请取消自动接续。', 409)
    }
  }
  if (input.continueOnce && !enqueue) throw new WorkbenchError('INVALID_INPUT', '请在排队时选择接续。')
  const transferring = transferId ? ctx.queuedNotes?.get(transferId) : undefined
  if (transferId && (!transfer || !transferring || transferring.targetKind !== 'conversation' ||
      transferring.targetId !== convId || transferring.status !== 'queued' || transferring.content !== input.text ||
      transferring.draft || transferring.transfer || transferring.originJobId && transferring.originJobId !== jid ||
      transferring.manualRequestId && (actor.clientScope !== 'desktop' || input.expectedQueuedRevision !== transferring.revision ||
        transferring.assistantId !== currentAssistantId || transferring.projectId !== (asObject(conv.checkout).projectId ?? null)) ||
      input.mode === 'steer' && (!transferring.manualRequestId ||
        getDefaultAgentRuntimeRegistry().steerAvailability(String(running.host ?? job.agentHost), jid) !== 'ready')))
    throw new WorkbenchError('CONFLICT', '所选队列项或接收能力已变化，请核对。', 409)
  if (transferring?.manualRequestId && (transferring.assistantId !== input.assistantId ||
      channel && transferring.originalDeliveryTag !== ctx.matters?.context(convId).capability?.(currentAssistantId)?.deliveryTag))
    throw new WorkbenchError('CONCURRENT_CHANGE', '原成员接收范围已变更，请保留原消息。', 409)
  const queueActor = composer ? { ...queued, manualRequestId: input.requestId, originalDeliveryTag,
    draft: snapshot, continueOnce: input.continueOnce } : queued
  const bound = composer ? {
    originJobId: jid, assistantId: targetId, expectedRuntime,
    projectId: asObject(conv.checkout).projectId ?? null,
  } : queueScope
  actor.recheckMobile?.()
  receipt({})
  if (input.mode === 'steer') running.pendingSteerRequestId = input.requestId
  try {
    const result = await dispatch()
    const recorded = recordResult(result)
    clearPendingSteer()
    return recorded
  } catch (error) {
    if (error instanceof WorkbenchError && error.context?.uncertain !== 'true' &&
        (input.mode !== 'steer' || !['TIMEOUT', 'NOT_READY'].includes(error.code))) {
      receipt({ error: error.message })
      clearPendingSteer()
    }
    throw error
  }

  function resolveRecipient(speaker?: string) {
    const members = assistants
      .filter(a => a.archived !== true && channelMemberIds.includes(String(a.id)))
      .map(a => ({ id: String(a.id), name: String(asObject(a.settings).name ?? '') }))
    const id = channel ? speaker ?? guideRecipient(input.text, members, currentAssistantId, input.assistantId) : currentAssistantId
    const assistant = assistants.find(a => a.id === id && a.archived !== true)
    if (!id || !assistant || channel?.archived === true || (!channel && (id !== conv?.ownerId ||
        (input.assistantId && input.assistantId !== id))) ||
        (input.expectedAssistantVersion !== undefined && input.expectedAssistantVersion !== assistant.version)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '接手成员不明确或设置已变化，请重新核对后操作。', 409)
    }
    const runtime = botRuntimeSchema.parse((!channel && conv?.runtime) || asObject(assistant.settings).runtime)
    const expected = id === currentAssistantId ? asObject(bot.requestedRuntime ?? bot.runtime) : runtime
    if (expected.host !== runtime.host || asObject(expected.model).provider !== runtime.model?.provider ||
        asObject(expected.model).id !== runtime.model?.id || (expected.thinkingLevel ?? null) !== (runtime.thinkingLevel ?? null)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '本轮接手助手的模型已变化，请核对原选择。', 409)
    }
    getDefaultAgentRuntimeRegistry().get(runtime.host)?.validateTarget?.(ctx.store.directory, runtime.model)
    return { id, runtime }
  }

  async function dispatch(): Promise<GuideRoundResult> {
    // === Mode 1: `queue` (persistent next-turn note) ===
    if (input.mode === 'queue') {
      if (!ctx.queuedNotes) {
        throw new WorkbenchError('UNAVAILABLE', '持久化下轮队列服务未就绪。', 503)
      }
      const note = ctx.queuedNotes.enqueue({
        targetKind: 'conversation',
        targetId: convId, ...bound,
        content: input.text,
        author: actor.deviceName || actor.deviceId,
      }, queueActor)
      return {
        ok: true,
        mode: 'queue',
        delivered: 'queued',
        requestId: input.requestId,
        queuedNoteId: note.id,
        message: '已排队，待确认发送。',
      }
    }

    // === Mode 2: `steer` (default active-turn guidance) ===
    if (input.mode === 'steer') {
      if (isHumanHandoff || status === 'waitingInput' || status === 'suspended') {
        throw new WorkbenchError(
          'CONFLICT',
          '当前会话处于挂起待答/审批或人工接管状态，禁止发送轮中引导（steer），请先办理当前卡片、写入下轮排队或执行急停。',
          409,
          { reason: 'STEER_BLOCKED_IN_WAITING' },
        )
      }
      if (isMandateRound) {
        if (!ctx.queuedNotes) {
          throw new WorkbenchError('CONFLICT', 'Mandate 自驱周期禁止易失轮中引导（steer），请改用下轮排队。', 409)
        }
        const note = ctx.queuedNotes.enqueue({
          targetKind: 'conversation',
          targetId: convId, ...bound,
          content: input.text,
          author: actor.deviceName || actor.deviceId,
        }, queued)
        return {
          ok: true,
          mode: 'steer',
          delivered: 'degraded_to_queue',
          requestId: input.requestId,
          degradedToQueue: true,
          queuedNoteId: note.id,
          message: 'Mandate 自驱周期不支持易失轮中注入，已自动转入持久化下轮队列。',
        }
      }
      if ((channel || input.assistantId) && resolveRecipient().id !== currentAssistantId) {
        throw new WorkbenchError(
          'CONFLICT', '轮中追加只能交给当前接手人。如需换人，请排队或中止并改向。', 409,
          { reason: 'CHANNEL_STEER_OTHER_ASSISTANT_FORBIDDEN' },
        )
      }

      let deliveryTag: string | undefined
      if (bot.routingScope) {
        const member = ctx.matters?.context(convId).capability?.(currentAssistantId)
        if (!member || member.blocked || routingScope(member) !== bot.routingScope)
          throw new WorkbenchError('CONFLICT', '原接手人的接收范围有变，已保留追加内容。', 409)
        if (input.sendAfterReply && !bot.matterId && !bot.consultation && !bot.fromQueuedNote && !bot.delegationWakeup &&
            !bot.delegation && !isMandateRound && (member.projectId ?? null) === (asObject(bot.checkout).projectId ?? null))
          deliveryTag = member.deliveryTag
      }
      const active = ctx.activeJobs.get(jid)
      const host = active?.host ?? (typeof bot.host === 'string' ? bot.host : '')
      const steerId = `str_${randomBytes(10).toString('hex')}`
      const nowIso = new Date().toISOString()

      // Audit-persist BEFORE delivery (FR-04.2)
      ctx.store.commitEffects({
        events: [
          {
            jobId: jid,
            kind: 'botSteerSubmitted',
            payload: {
              steerId,
              requestId: input.requestId,
              deviceId: actor.deviceId,
              deviceName: actor.deviceName,
              text: input.text,
              host,
            },
            createdAt: nowIso,
          },
        ],
      })
      ctx.onChanged?.()

      const registry = getDefaultAgentRuntimeRegistry()
      if (host && registry.supportsMidTurnSteer(host)) {
        // Narrow access synchronously, even when a write is still awaiting its checkout check.
        const restriction = operationIntent(input.text)
        running.restrictions ??= []
        running.restrictions.push(restriction)
        if (host === 'opencode') {
          running.openCodeGuidance ??= new Map()
          running.openCodeGuidance.set(steerId, { requestId: input.requestId, text: input.text, status: 'unknown' })
        }
        const res = await registry.steerActiveRun(host, jid, {
          steerId,
          requestId: input.requestId,
          deviceId: actor.deviceId,
          text: input.text,
          createdAt: nowIso,
        }).catch((cause: unknown) => {
          if (cause instanceof WorkbenchError && cause.context?.steerRejected === 'true')
            return { accepted: false, steerId, disposition: 'rejected' }
          throw cause
        })
        if (!res.accepted && ['ack_unknown', 'round_ended_before_ack'].includes(res.disposition)) {
          throw new WorkbenchError('CONFLICT', '回执待核对，请勿重复发送。', 409, { uncertain: 'true' })
        }
        if (!res.accepted) running.restrictions = running.restrictions.filter(item => item !== restriction)
        if (!res.accepted) {
          running.openCodeGuidance?.delete(steerId)
          ctx.store.commitEffects({ events: [{ jobId: jid, kind: 'botSteerRejected',
            payload: { steerId, requestId: input.requestId, disposition: res.disposition }, createdAt: new Date().toISOString() }] })
          if (res.disposition !== 'unsupported_host') {
            throw new WorkbenchError('CONFLICT', '原轮已无法接收追加指令，原文已保留，未转入下轮。', 409)
          }
        }
        if (res.accepted) {
          ctx.store.commitEffects({
            events: [
              {
                jobId: jid,
                kind: 'botSteerAccepted',
                payload: {
                  steerId,
                  requestId: input.requestId,
                  deviceId: actor.deviceId,
                  disposition: res.disposition,
                },
                createdAt: new Date().toISOString(),
              },
            ],
          })
          ctx.onChanged?.()
          return {
            ok: true,
            mode: 'steer',
            delivered: 'native_steer',
            requestId: input.requestId,
            steerId,
            disposition: res.disposition,
            message: '本轮已接收，执行结果请查看原轮答复。',
          }
        }
      }

      actor.recheckMobile?.()
      if (transferId) throw new WorkbenchError('CONFLICT', '未支持追加，原消息仍在队列。', 409)
      // Explicit degradation to persistent `botQueuedNote` when host does not support mid-turn steer (DSH, etc.) — AC-06 / E-04!
      if (!ctx.queuedNotes) {
        throw new WorkbenchError('CONFLICT', '当前宿主暂不支持轮中注入，且下轮排队服务不可用，原指令已保留在输入框。', 409)
      }
      if (ctx.activeJobs.get(jid) !== running || running.controller.signal.aborted)
        throw new WorkbenchError('CONFLICT', '原答复已结束，补充未发送，请在话题中继续。', 409)
      const note = ctx.queuedNotes.enqueue({
        targetKind: 'conversation',
        targetId: convId, ...bound,
        ...(deliveryTag && { originJobId: jid, assistantId: currentAssistantId, autoContinueReadOnly: true }),
        content: input.text,
        author: actor.deviceName || actor.deviceId,
      }, { ...queueActor, channelDeliveryTag: deliveryTag })
      ctx.store.commitEffects({
        events: [
          {
            jobId: jid,
            kind: 'botSteerDegradedToQueue',
            payload: {
              steerId,
              requestId: input.requestId,
              deviceId: actor.deviceId,
              queuedNoteId: note.id,
              reason: 'host_mid_turn_steer_unsupported',
            },
            createdAt: new Date().toISOString(),
          },
        ],
      })
      ctx.onChanged?.()
      return {
        ok: true,
        mode: 'steer',
        delivered: 'degraded_to_queue',
        requestId: input.requestId,
        steerId,
        degradedToQueue: true,
        queuedNoteId: note.id,
        message: deliveryTag ? '当前答复完成后将按发送时权限交给原成员处理，可撤回。'
          : '暂时无法立即补充，已保留原文，稍后可手动发送。',
      }
    }

    // === Mode 3: `interrupt` (2-phase abort & restart with deduplication + partial-success draft preservation) ===
    if (isHumanHandoff) {
      throw new WorkbenchError(
        'CONFLICT',
        '当前桌面正在进行人工敏感接管（human_handoff），禁止执行中止并改向；如需终止请点击显式「放弃接管」或急停。',
        409,
      )
    }
    if (status === 'suspended' || isMandateRound) {
      throw new WorkbenchError('CONFLICT', 'Mandate 周期不支持中止并改向，请使用恢复、升版或一键撤权。', 409)
    }
    if (status === 'waitingInput' && input.confirmAbortWaiting !== true) {
      throw new WorkbenchError(
        'CONFLICT',
        '当前轮次正等待你的审批或提问答复，执行中止并改向将同步作废挂起请求，请二次确认后提交。',
        409,
        { requireConfirmAbortWaiting: 'true' },
      )
    }

    // Validate before withdrawing a note or revoking a pending approval.
    const target = resolveRecipient()
    if (bot.consultation) {
      throw new WorkbenchError('CONFLICT', '分别答复只允许追加给当前接手人。请把新问题放入下轮队列。', 409)
    }
    const context = channel && !bot.matterId && actor.clientScope !== 'mobile' ? ctx.matters?.context(convId) : undefined
    const smart = !!context
    const destination = smart && context ? channelMessage(input.text, [target.id], context.roles ?? {},
      context.capability, { routing: context.routing, hostId: context.hostId, defaultId: context.defaultAssistantId }) : undefined
    const cap = smart && context ? context.capability?.(target.id) : undefined
    if (smart && (!cap?.deliveryTag || destination?.mode !== 'direct'))
      throw new WorkbenchError('CONFLICT', destination?.reason || '改向目标不可用，请先核对。', 409)
    if (ctx.store.jobByRequest(input.requestId)) {
      throw new WorkbenchError('CONFLICT', '改向请求号已用于其他任务，请核对原任务。', 409)
    }
    // Phase 1: Abort old round & wait for serial conversation lock release
    const active = ctx.activeJobs.get(jid)
    if (!terminalJobStatus(status)) {
      cancelRoundJob(ctx, jid)
    }
    if (active) {
      await Promise.race([
        active.promise.catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, 6000)),
      ])
    }

    const previous = ctx.jobLedger.findJob(jid)
    const evidence = ctx.directoryRepo.find(BOT_EVIDENCE_KIND, jid)
    if (running.host === 'opencode' && Array.isArray(evidence?.uncertainPaths) && evidence.uncertainPaths.length) {
      throw new WorkbenchError('CONFLICT', '原轮写入结果待核对，已暂停改向。新指令未派发。', 409)
    }
    if (!previous || recordedJob(previous).status !== 'canceled' || ctx.activeJobs.has(jid)) {
      throw new WorkbenchError('CONFLICT', '未确认原轮已停止。新指令已保留，尚未派发。', 409)
    }
    // Phase 2: Start replacement round in same conversation context (preserves draft on Phase 2 failure — E-06 / AC-08!)
    const latestConv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, convId)
    if (!latestConv) {
      throw new WorkbenchError(
        'CONFLICT',
        `原轮次已中止，但目标会话已不存在，新指令已保留在${transferring ? '原队列' : '输入框'}。`,
        409,
        { code: 'INTERRUPT_PHASE2_FAILED', partialSuccess: 'true', phase1Stopped: 'true' },
      )
    }
    const latestVersion = typeof latestConv.version === 'number' ? latestConv.version : 0
    const latestDraftVersion = Number(asObject(latestConv.draft).version ?? 0)

    try {
      if (ctx.isStalled?.()) {
        throw new WorkbenchError('SERVICE_STALLED', '主机在阶段 2 突发停滞。', 503)
      }
      if (actor.clientScope==='mobile' && (JSON.stringify(latestConv.checkout)!==JSON.stringify(conv?.checkout) ||
          latestConv.permission!==conv?.permission || (mobileMatter && ctx.matters?.service.require(mobileMatter).conversationId!==convId))) {
        throw new WorkbenchError('CONCURRENT_CHANGE','工程或权限已变化，未启动改向轮。',409)
      }
      receipt({ replacement: target })
      const newJob = await ctx.startRound(
        convId,
        {
          requestId: input.requestId,
          prompt: input.text,
          assistantId: target.id,
          ...(mobileMatter ? { matterId: mobileMatter, confirmedMatterVersion:ctx.matters?.service.require(mobileMatter).version } :
            typeof bot.matterId === 'string' ? { matterId: bot.matterId, recipientIds: [target.id] } : {}),
          ...(cap?.deliveryTag ? { recipientIds: [target.id], deliveryTags: { [target.id]: cap.deliveryTag },
            expectedChannelProject: cap.projectId || 'no_project' } : {}),
          expectedRuntime: target.runtime,
          ...(actor.workspaceAccess && typeof bot.scopeVersion === 'string' ? {
            scopeVersion: bot.scopeVersion, homeId: bot.preferredHomeId,
          } : {}),
          version: latestVersion,
          draftVersion: latestDraftVersion,
          grantId: null,
        },
        {
          fromGuidance: true, taskAccess: transferring && !transferring.manualRequestId && queued?.taskAccess
            ? { ...queued.taskAccess, permission: 'readOnly' } : transferring?.taskAccess ?? queued?.taskAccess,
          clientScope: actor.clientScope,
          mobileDeviceId: actor.deviceId,
          recheckMobile: actor.recheckMobile,
          mobileDeviceName: actor.deviceName,
          homeOwner: actor.homeOwner,
          workspaceAccess: actor.workspaceAccess,
        },
      )
      return {
        ok: true,
        mode: 'interrupt',
        delivered: 'interrupted_and_restarted',
        requestId: input.requestId,
        newJobId: String(newJob.id ?? ''),
        newJob: newJob as Record<string, unknown>,
        message: '已中止上一轮次并按修订指令开启新轮次。',
      }
    } catch (err) {
      // A lost acknowledgement must never turn an accepted replacement into a resendable draft.
      if (ctx.store.jobByRequest(input.requestId) || !(err instanceof WorkbenchError) ||
          err.code === 'TIMEOUT' || err.context?.uncertain === 'true') {
        throw new WorkbenchError('CONFLICT', '原轮已停止，新轮受理结果待核对。请查询原请求，勿重复派发。', 409,
          { uncertain: 'true', phase1Stopped: 'true' })
      }
      const reason = err.message
      throw new WorkbenchError(
        'CONFLICT',
        `原轮次已中止，但新轮次发起失败（原因：${reason}），新指令已保留在${transferring ? '原队列' : '输入框'}。`,
        409,
        {
          code: 'INTERRUPT_PHASE2_FAILED',
          partialSuccess: 'true',
          phase1Stopped: 'true',
          phase2Error: reason,
        },
      )
    }
  }
}
