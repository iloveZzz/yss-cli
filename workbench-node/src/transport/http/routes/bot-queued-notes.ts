import { interactiveWorkspaceAccess } from '../project-access.js'
import type { Express, Request } from 'express'
import { assertAgentHost } from '../../../contexts/agent-runtime/index.js'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import type { BotsRoutesContext } from '../context.js'
import { executionCheck } from '../mobile-action-check.js'
import { extractActor } from './bot-handoff.js'
import { canQueueInDsh, redactPaths, requireBotDetail } from './bot-projection.js'
import { matterRights } from './bot-matters.js'

export function registerTurnGuidance(app: Express, ctx: BotsRoutesContext, canManageBots: (request: Request) => boolean) {
  app.post('/api/bots/:id/rounds/:job/guide', ctx.localRead(async (request) => {
    const view = ctx.sessionView(request.get('authorization'))
    const isMobile = view?.kind === 'mobile'
    requireBotDetail(request)
    const queueOnly = canQueueInDsh(ctx, request)
    if (view?.kind === 'dsh' && (!queueOnly || request.body?.mode !== 'queue' ||
        request.body?.composerDraftVersion === undefined || request.body?.continueOnce || request.body?.sendAfterReply))
      throw new WorkbenchError('FORBIDDEN', 'DSH 仅允许在已授权的单聊中排队，待本轮结束后确认发送。', 403)
    if ((request.body?.composerDraftVersion !== undefined || request.body?.expectedQueuedRevision !== undefined) && !queueOnly && (isMobile || !canManageBots(request) || extractActor(request).delegatedBy))
      throw new WorkbenchError('FORBIDDEN', '当前入口不可发送运行中补充。', 403)
    const result = await ctx.botRounds.guide(request.params.id, request.params.job, request.body, {
      queueOnly,
      lookupOnly: request.query.receipt === '1',
      allowDeferredReply: request.body?.sendAfterReply === true && canManageBots(request),
      recheckMobile: executionCheck(request),
      clientScope: isMobile ? 'mobile' : 'desktop',
      deviceId: isMobile ? view.deviceId : queueOnly ? 'dsh' : 'desktop',
      deviceName: isMobile ? view.deviceName : queueOnly ? 'DSH 工作台' : '桌面端',
      homeOwner: view?.kind === 'owner',
      workspaceAccess: interactiveWorkspaceAccess(ctx, request),
    })
    if (isMobile && result.newJobId) {
      ctx.mobileControl.trackDeviceInFlightJob(view.deviceId, result.newJobId)
    }
    return queueOnly ? redactPaths(result) : result
  }))
}

export function registerBotQueuedNotesRoutes(app: Express, ctx: BotsRoutesContext) {
  function localManager(request: import('express').Request) {
    const session = ctx.sessionView(request.get('authorization'))
    return !!session && (session.kind === 'owner' || session.kind === 'local') && !session.readOnly &&
      !session.jobId && !session.specId && !extractActor(request).delegatedBy &&
      matterRights(ctx, request).permissions.canManage
  }
  const inDsh = (request: Request) => ctx.sessionView(request.get('authorization'))?.kind === 'dsh'
  function dshQueue(request: Request, id: string) {
    if (!canQueueInDsh(ctx, request)) return false
    const conversation = ctx.bots.conversation(id).conversation
    if (!conversation.runtime || conversation.delegationIsolated) return false
    assertAgentHost((conversation.runtime as Record<string, unknown>).host)
    return true
  }
  function requireQueueOwner(request: import('express').Request, id: string) {
    const isolated = canQueueInDsh(ctx, request) && dshQueue(request, id) &&
      ctx.queuedNotes.list({ targetKind: 'conversation', targetId: id }).every(n => n.taskAccess?.dshOnly)
    if (!isolated && !localManager(request)) throw new WorkbenchError('FORBIDDEN', '仅可从本机工作台管理待发送消息。', 403)
    const view = ctx.bots.conversation(id)
    if (view.conversation.archived || view.conversation.delegationIsolated || view.contextSession?.invalidatedNeedsFresh)
      throw new WorkbenchError('CONFLICT', '原话题已失效，不能修改待发送消息。', 409)
  }
  app.post('/api/bots/conversations/:id/queued-notes/reorder', (request, response) => {
    requireBotDetail(request)
    const id = opaqueId.parse(request.params.id)
    requireQueueOwner(request, id)
    ctx.queuedNotes.reorder(id, request.body)
    response.json({ ok: true })
  })
  // === FR-04: Persistent Next-Turn Queue (`queue`) — NO volatile steer ===
  app.get('/api/bots/queued-notes', (request, response) => {
    const targetKind =
      request.query.targetKind === 'mandate' || request.query.targetKind === 'conversation'
        ? request.query.targetKind
        : undefined
    const targetId =
      typeof request.query.targetId === 'string' && request.query.targetId
        ? opaqueId.parse(request.query.targetId)
        : undefined
    // Retained and historical notes can contain complete prompts, never a project summary.
    requireBotDetail(request)
    const includeTerminal = request.query.includeTerminal === '1'
    response.json({
      items: ctx.queuedNotes.list({ targetKind, targetId, includeTerminal })
        .filter(note => inDsh(request)
          ? canQueueInDsh(ctx, request) && note.taskAccess?.dshOnly && note.targetKind === 'conversation' && !note.originalDeliveryTag
          : !note.manualRequestId || localManager(request))
        .map(note => canQueueInDsh(ctx, request) ? redactPaths(note) : note).map(note => note.taskAccess
        ? { ...note, currentPermission: ctx.bots.queuedPermission(note.taskAccess) } : note),
    })
  })

  app.post('/api/bots/queued-notes', (request, response) => {
    const actor = extractActor(request)
    if (request.body?.matterId) throw new WorkbenchError('CONFLICT', '请直接在频道补充消息。', 409)
    const session = ctx.sessionView(request.get('authorization'))
    const isolated = session?.kind === 'dsh'
    if (isolated && (request.body?.targetKind !== 'conversation' || request.body.autoContinueReadOnly ||
        !dshQueue(request, opaqueId.parse(request.body.targetId))))
      throw new WorkbenchError('FORBIDDEN', 'DSH 只支持单聊排队，需确认后发送。', 403)
    const access = request.body?.targetKind === 'conversation' && (isolated || interactiveWorkspaceAccess(ctx, request)) &&
      request.get('x-yss-project-role') !== 'view' ? ctx.bots.queuedAccess(opaqueId.parse(request.body.targetId)) : undefined
    const note = ctx.queuedNotes.enqueue(request.body, { delegatedBy: actor.delegatedBy, ...access })
    response.json(note)
  })

  function checkQueueRevision(req: import('express').Request) {
    const note = ctx.queuedNotes.get(req.params.id)
    if (inDsh(req) && (!note.taskAccess?.dshOnly || note.targetKind !== 'conversation' || req.body?.autoContinueReadOnly))
      throw new WorkbenchError('FORBIDDEN', 'DSH 仅可管理本入口的手动单聊队列。', 403)
    if (note.manualRequestId || inDsh(req)) requireQueueOwner(req, note.targetId)
    if ((note.manualRequestId || inDsh(req)) && req.body?.expectedRevision !== note.revision)
      throw new WorkbenchError('CONCURRENT_CHANGE', '补充已变化，请核对最新消息。', 409)
    if (ctx.sessionView(req.get('authorization'))?.kind !== 'mobile') return
    if (
      note.targetKind !== 'conversation' ||
      ctx.bots.conversation(note.targetId).conversation.delegationIsolated ||
      req.body?.expectedRevision !== note.revision ||
      note.matterId !== req.body?.matterId ||
      note.assistantId !== req.body?.assistantId ||
      req.body?.autoContinueReadOnly !== undefined
    )
      throw new WorkbenchError('CONCURRENT_CHANGE', '队列归属或版本已变化。', 409)
  }
  app.patch('/api/bots/queued-notes/:id', (request, response) => {
    requireBotDetail(request)
    const actor = extractActor(request)
    checkQueueRevision(request)
    const { matterId, assistantId, ...changes } = request.body
    const updated = ctx.queuedNotes.edit(opaqueId.parse(request.params.id), changes, {
      delegatedBy: actor.delegatedBy,
    })
    response.json(updated)
  })

  app.post('/api/bots/queued-notes/:id/withdraw', (request, response) => {
    requireBotDetail(request)
    const actor = extractActor(request)
    checkQueueRevision(request)
    const updated = ctx.queuedNotes.withdraw(opaqueId.parse(request.params.id), { delegatedBy: actor.delegatedBy })
    response.json(updated)
  })

  app.post('/api/bots/queued-notes/:id/requeue', (request, response) => {
    requireBotDetail(request)
    const note = ctx.queuedNotes.get(opaqueId.parse(request.params.id))
    if (inDsh(request)) checkQueueRevision(request)
    else if (note.manualRequestId) requireQueueOwner(request, note.targetId)
    if ((note.manualRequestId || request.body?.expectedRevision !== undefined) && request.body?.expectedRevision !== note.revision)
      throw new WorkbenchError('CONCURRENT_CHANGE', '补充已变化，请重新核对。', 409)
    let channelNote = false
    if (note.targetKind === 'mandate') {
      const { mandate } = ctx.mandates.getMandate(note.targetId)
      if (!['queued', 'running', 'auto_review'].includes(mandate.status) ||
        ctx.workbench.project(mandate.implement.projectId).active !== true ||
        (note.projectId && note.projectId !== mandate.implement.projectId))
        throw new WorkbenchError('CONFLICT', '原工程任务不可用，请先核对任务状态。', 409)
    } else {
      const conv = ctx.bots.conversation(note.targetId).conversation
      const projectId = (conv.checkout as { projectId?: string } | null)?.projectId
      if (conv.archived || conv.delegationIsolated || conv.unavailableProject ||
        (projectId && ctx.workbench.project(projectId).active !== true) ||
        (note.projectId && note.projectId !== projectId))
        throw new WorkbenchError('CONFLICT', '原话题已不可用，不能重新入队。', 409)
      if (conv.runtime == null) {
        if (!matterRights(ctx, request).permissions.canCoordinate)
          throw new WorkbenchError('FORBIDDEN', '请在有权发送的频道入口核对队列接收人。', 403)
        channelNote = true
        const channel = ctx.botMatters.context(note.targetId)
        if (note.assistantId && (!channel.memberIds.includes(note.assistantId) || channel.unassignedMemberIds?.includes(note.assistantId)))
          throw new WorkbenchError('CONFLICT', '原接收人已不可用，补充仍保留在原话题。', 409)
      } else if ((note.assistantId && note.assistantId !== conv.ownerId) ||
        !ctx.bots.catalog().catalog.assistants.some(row => row.id === conv.ownerId && !row.archived)) {
        throw new WorkbenchError('CONFLICT', '原助手已不可用，补充仍保留在原话题。', 409)
      }
      if (note.matterId) throw new WorkbenchError('CONFLICT', '历史补充仅保留原文，不能重新入队。', 409)
    }
    const updated = ctx.queuedNotes.requeueRetained(note.id, channelNote)
    response.json(updated)
  })

  app.post(
    '/api/bots/conversations/:id/queued-notes/send',
    ctx.localRead(async (request) => {
      const convId = opaqueId.parse(request.params.id)
      const actor = extractActor(request)
      if (inDsh(request)) {
        requireQueueOwner(request, convId)
        if (!Array.isArray(request.body?.expectedNotes) || !request.body.expectedNotes.length)
          throw new WorkbenchError('CONCURRENT_CHANGE', '请核对待发送消息后再确认。', 409)
      }
      if (actor.delegatedBy) {
        throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止发送个人单聊队列条目。', 403)
      }
      const view = ctx.bots.conversation(convId)
      const conv = view.conversation as Record<string, unknown>
      const projectId = (conv.checkout as { projectId?: unknown } | null)?.projectId
      if (
        conv.unavailableProject ||
        (typeof projectId === 'string' && ctx.workbench.project(projectId).active !== true)
      ) {
        throw new WorkbenchError('CONFLICT', '原会话的绑定项目不可用，队列补充已保留。', 409)
      }
      const assistantId = typeof request.body?.assistantId === 'string' ? request.body.assistantId : conv.ownerId
      if (
        conv.runtime == null &&
        (assistantId === conv.ownerId ||
          !request.body?.expectedRuntime ||
          !Array.isArray(request.body?.expectedNotes))
      ) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '请核对频道接手成员、模型和队列内容后发送。', 409)
      }
      const mobile = ctx.sessionView(request.get('authorization'))
      const matterId = request.body?.matterId
      if (request.body?.deliveryTag !== undefined && !matterRights(ctx, request).permissions.canCoordinate)
        throw new WorkbenchError('FORBIDDEN', '请在有权发送的频道入口核对队列接收人。', 403)
      if (conv.delegationIsolated || (mobile?.kind === 'mobile' && !Array.isArray(request.body?.expectedNotes)))
        throw new WorkbenchError('FORBIDDEN', '请在原话题核对队列。', 403)
      if (matterId) throw new WorkbenchError('CONFLICT', '历史补充仅保留原文，请在频道重新发送。', 409)
      const head = ctx.queuedNotes.list({ targetKind: 'conversation', targetId: convId })
        .find(n => !n.matterId && n.status === 'readyToSend')
      if (head?.manualRequestId) {
        requireQueueOwner(request, convId)
        if (!Array.isArray(request.body?.expectedNotes) || request.body.expectedNotes[0]?.id !== head.id ||
            head.projectId !== (projectId ?? null) || conv.archived ||
            (conv.runtime == null && (!request.body.deliveryTag || !matterRights(ctx, request).permissions.canCoordinate)))
          throw new WorkbenchError('CONCURRENT_CHANGE', '请重新核对原话题、工程和队首补充。', 409)
        const original = head.expectedRuntime as typeof request.body.expectedRuntime
        const target = request.body?.expectedRuntime
        const changed = assistantId !== head.assistantId || original?.host !== target?.host ||
          (head.originalDeliveryTag && head.originalDeliveryTag !== request.body.deliveryTag) ||
          original?.model?.id !== target?.model?.id || original?.model?.provider !== target?.model?.provider ||
          (original?.thinkingLevel ?? null) !== (target?.thinkingLevel ?? null)
        if (!target || (changed && (head.draft || conv.runtime != null || request.body?.reselectedNoteId !== head.id)))
          throw new WorkbenchError('CONCURRENT_CHANGE', '原成员、接收范围或模型已变化，请核对后重新选择接收人。', 409)
      }
      const { notes, combinedPrompt, stageQueuedNote } = ctx.queuedNotes.prepareReadyToSend(
        convId,
        request.body?.expectedNotes,
        matterId,
        assistantId,
      )
      const note = notes[0]!
      if (notes.some(n => !!n.taskAccess?.dshOnly !== !!note.taskAccess?.dshOnly))
        throw new WorkbenchError('CONFLICT', '请将 DSH 排队内容单独发送。', 409)
      const requestId = `qsend_${note.id}`
      const queuedDraft = note.draft
      const channelDraft = queuedDraft && conv.runtime == null
      if (queuedDraft && (!note.taskAccess || !note.manualRequestId || assistantId !== note.assistantId ||
          channelDraft && request.body.deliveryTag !== note.originalDeliveryTag))
        throw new WorkbenchError('CONCURRENT_CHANGE', '原成员或材料范围已变化，消息已保留。', 409)
      try {
        if (note.taskAccess && (note.taskAccess.conversationId !== convId || note.projectId !== (projectId ?? null)))
          throw new WorkbenchError('CONCURRENT_CHANGE', '原工程已变化，已保留此条补充。', 409)
        const draft = (conv.draft && typeof conv.draft === 'object' ? conv.draft : {}) as Record<string, unknown>
        const job = await ctx.botRounds.start(
          convId,
          {
            expectedRuntime: request.body?.expectedRuntime,
            expectedDefaultId: request.body?.expectedDefaultId,
            expectedChannelProject: request.body?.expectedChannelProject,
            requestId,
            prompt: combinedPrompt,
            ...(queuedDraft && { images: queuedDraft.images, composerReferences: queuedDraft.composerReferences }),
            ...(channelDraft && { recipientIds: queuedDraft.recipientIds, deliveryTags: queuedDraft.deliveryTags ?? { [String(assistantId)]: note.originalDeliveryTag } }),
            assistantId,
            version: Number(conv.version ?? 0),
            draftVersion: Number(queuedDraft?.version ?? draft.version ?? 0),
            grantId: null,
          },
          {
            fromQueuedNote: !queuedDraft, queuedDraft, manageAudience: !!channelDraft, stageQueuedNote, taskAccess: note.taskAccess, workspaceAccess: interactiveWorkspaceAccess(ctx, request),
            queuedDeliveryTag: !queuedDraft && mobile?.kind !== 'mobile' && typeof request.body?.deliveryTag === 'string'
              ? request.body.deliveryTag : undefined,
            ...(mobile?.kind === 'mobile'
              ? {
                  clientScope: 'mobile' as const,
                  mobileDeviceId: mobile.deviceId,
                  recheckMobile: executionCheck(request),
                }
              : {}),
          },
        )
        return { notes, job }
      } catch (error) {
        const receipt = ctx.bots.receipt(convId, requestId)
        if (receipt.state === 'accepted') return { notes, job: receipt.job }
        if (receipt.state === 'pending' && !('canWithdraw' in receipt && receipt.canWithdraw))
          throw new WorkbenchError('CONFLICT', '队首补充受理结果待核对，请勿重发。', 409, { uncertain: 'true' })
        // No job commit means no consumption. Leave any newer edit or withdrawal intact.
        throw error
      }
    }),
  )
}
