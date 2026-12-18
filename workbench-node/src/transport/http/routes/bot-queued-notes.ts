import type { Express } from 'express'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import type { BotsRoutesContext } from '../context.js'
import { executionCheck } from '../mobile-action-check.js'
import { extractActor } from './bot-handoff.js'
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
    const actor = extractActor(request)
    checkQueueRevision(request)
    const { matterId, assistantId, ...changes } = request.body
    const updated = ctx.queuedNotes.edit(opaqueId.parse(request.params.id), changes, {
      delegatedBy: actor.delegatedBy,
    })
    response.json(updated)
  })

  app.post('/api/bots/queued-notes/:id/withdraw', (request, response) => {
    const actor = extractActor(request)
    checkQueueRevision(request)
    const updated = ctx.queuedNotes.withdraw(opaqueId.parse(request.params.id), { delegatedBy: actor.delegatedBy })
    response.json(updated)
  })

  app.post('/api/bots/queued-notes/:id/requeue', (request, response) => {
    const updated = ctx.queuedNotes.requeueRetained(opaqueId.parse(request.params.id))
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
