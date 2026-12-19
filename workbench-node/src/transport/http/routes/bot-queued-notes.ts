import type { Express } from 'express'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import type { BotsRoutesContext } from '../context.js'
import { executionCheck } from '../mobile-action-check.js'
import { extractActor } from './bot-handoff.js'
import { requireBotDetail } from './bot-projection.js'
import { matterRights } from './bot-matters.js'

export function registerBotQueuedNotesRoutes(app: Express, ctx: BotsRoutesContext) {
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
      items: ctx.queuedNotes.list({ targetKind, targetId, includeTerminal }),
    })
  })

  app.post('/api/bots/queued-notes', (request, response) => {
    const actor = extractActor(request)
    const note = ctx.queuedNotes.enqueue(request.body, { delegatedBy: actor.delegatedBy })
    response.json(note)
  })

  function checkQueueRevision(req: import('express').Request) {
    if (ctx.sessionView(req.get('authorization'))?.kind !== 'mobile') return
    const note = ctx.queuedNotes.get(req.params.id)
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
    if (request.body?.expectedRevision !== undefined && request.body.expectedRevision !== note.revision)
      throw new WorkbenchError('CONCURRENT_CHANGE', '补充已变化，请重新核对。', 409)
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
        const channel = ctx.botMatters.context(note.targetId)
        if (!note.assistantId || !channel.memberIds.includes(note.assistantId) || channel.unassignedMemberIds?.includes(note.assistantId))
          throw new WorkbenchError('CONFLICT', '原接收人已不可用，补充仍保留在原话题。', 409)
      } else if ((note.assistantId && note.assistantId !== conv.ownerId) ||
        !ctx.bots.catalog().catalog.assistants.some(row => row.id === conv.ownerId && !row.archived)) {
        throw new WorkbenchError('CONFLICT', '原助手已不可用，补充仍保留在原话题。', 409)
      }
      if (note.matterId) {
        const matter = ctx.botMatters.service.require(note.matterId)
        if (matter.conversationId !== note.targetId || ['completed', 'terminated', 'stopping'].includes(matter.status) ||
          !note.assistantId || matter.revokedRecipientIds?.includes(note.assistantId) || matter.unavailableMemberIds.includes(note.assistantId) ||
          (matter.audience && !matter.audience.members.some(row => row.id === note.assistantId)))
          throw new WorkbenchError('CONFLICT', '原事项已不可用，不能重新入队。', 409)
      }
    }
    const updated = ctx.queuedNotes.requeueRetained(note.id)
    response.json(updated)
  })

  app.post(
    '/api/bots/conversations/:id/queued-notes/send',
    ctx.localRead(async (request) => {
      const convId = opaqueId.parse(request.params.id)
      const actor = extractActor(request)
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
      if (matterId) {
        const live = ctx.botMatters.service.require(opaqueId.parse(matterId))
        const note = ctx.queuedNotes.get(opaqueId.parse(request.body?.expectedNotes?.[0]?.id))
        if (
          live.conversationId !== convId ||
          live.version !== request.body?.confirmedMatterVersion ||
          note.projectId !== (projectId ?? null) ||
          JSON.stringify(note.expectedRuntime) !== JSON.stringify(request.body.expectedRuntime)
        )
          throw new WorkbenchError('CONCURRENT_CHANGE', '工程、模型或事项版本已变化。', 409)
      }
      const { notes, combinedPrompt } = ctx.queuedNotes.consumeReadyToSend(
        convId,
        request.body?.expectedNotes,
        matterId,
        assistantId,
      )
      try {
        const draft = (conv.draft && typeof conv.draft === 'object' ? conv.draft : {}) as Record<string, unknown>
        const job = await ctx.botRounds.start(
          convId,
          {
            expectedRuntime: request.body?.expectedRuntime,
            expectedDefaultId: request.body?.expectedDefaultId,
            expectedChannelProject: request.body?.expectedChannelProject,
            requestId: `qsend_${notes[0]!.id.slice(0, 18)}`,
            prompt: combinedPrompt,
            ...(matterId ? { matterId, confirmedMatterVersion: request.body.confirmedMatterVersion } : {}),
            assistantId,
            version: Number(conv.version ?? 0),
            draftVersion: Number(draft.version ?? 0),
            grantId: null, // Strictly read-only
          },
          {
            fromQueuedNote: true,
            queuedDeliveryTag: !matterId && mobile?.kind !== 'mobile' && typeof request.body?.deliveryTag === 'string'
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
        const msg = error instanceof Error ? error.message : String(error)
        ctx.queuedNotes.revertConsumedToRetained(
          notes.map((n) => n.id),
          `手动只读续跑未能启动：${msg}`,
        )
        throw error
      }
    }),
  )
}
