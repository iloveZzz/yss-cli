import type { Express, Request } from 'express'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import type { BotsRoutesContext } from '../context.js'

export function extractActor(request: Request) {
  const delegatedBy =
    typeof request.get('x-yss-delegated-by') === 'string' && request.get('x-yss-delegated-by')!.trim()
      ? request.get('x-yss-delegated-by')!.trim()
      : null
  const viewOnlyHeader = request.get('x-yss-project-role') === 'view'
  const allowedHeader = request.get('x-yss-allowed-projects')
  const allowedProjectIds =
    // An explicitly empty project set grants no project visibility.
    typeof allowedHeader === 'string'
      ? new Set(
          allowedHeader
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        )
      : null
  return {
    delegatedBy,
    hasProjectReportPermission: viewOnlyHeader ? false : true,
    allowedProjectIds,
  }
}

export function localEditor(ctx: BotsRoutesContext, request: Request) {
  const view = ctx.sessionView(request.get('authorization'))
  const actor = extractActor(request)
  return (
    (view?.kind === 'owner' || view?.kind === 'local') &&
    !view.readOnly &&
    !view.jobId &&
    !view.specId &&
    !actor.delegatedBy &&
    actor.hasProjectReportPermission &&
    !actor.allowedProjectIds
  )
}

export function registerBotHandoffRoutes(app: Express, ctx: BotsRoutesContext) {
  // === FR-03.2 & FR-03.3: Structured 6-Section Handoff Summary ===
  function ensureHandoffActor(request: Request, cid: string, write: boolean) {
    const actor = extractActor(request)
    if (actor.delegatedBy || (write && !actor.hasProjectReportPermission))
      throw new WorkbenchError('FORBIDDEN', '当前身份不能办理该话题交接。', 403)
    if (actor.allowedProjectIds) {
      const conv = ctx.bots.conversation(cid).conversation
      const projectId = (conv.checkout as Record<string, unknown> | null)?.projectId
      if (typeof projectId !== 'string' || !actor.allowedProjectIds.has(projectId))
        throw new WorkbenchError('FORBIDDEN', '当前身份不能访问该话题。', 403)
    }
    return actor
  }

  function requireLocal(request: Request, cid: string) {
    if (!localEditor(ctx, request)) throw new WorkbenchError('FORBIDDEN', '仅本机工作台可以编辑交接。', 403)
    ensureHandoffActor(request, cid, true)
  }
  app.post('/api/bots/conversations/:id/handoff/requests', (request, response) => {
    const cid = opaqueId.parse(request.params.id)
    requireLocal(request, cid)
    const out = ctx.handoff.request(cid, request.body)
    response.status(['ready', 'failed', 'stopped'].includes(out.progress.phase) ? 200 : 202).json(out)
  })
  app.get(
    '/api/bots/conversations/:id/handoff/requests/:operationId',
    (_request, response, next) => {
      response.set('Cache-Control', 'no-store')
      next()
    },
    ctx.localRead(async (request, signal) => {
      const cid = opaqueId.parse(request.params.id)
      const id = opaqueId.parse(request.params.operationId)
      requireLocal(request, cid)
      const after = request.query.after
      if (after !== undefined) {
        if (typeof after !== 'string' || !/^[1-9][0-9]{0,8}$/.test(after))
          throw new WorkbenchError('INVALID_INPUT', '无效的整理进度序号。', 400)
        await ctx.handoff.waitForProgress(cid, id, Number(after), signal)
        signal.throwIfAborted()
        requireLocal(request, cid)
      }
      return ctx.handoff.progress(cid, id)
    }),
  )
  for (const method of ['get', 'post'] as const) {
    app[method]('/api/bots/handoffs/:id/editor', (request, response) => {
      const id = opaqueId.parse(request.params.id)
      const cid = ctx.handoff.get(id).sourceConversationId
      if (!cid) throw new WorkbenchError('NOT_FOUND', '来源已不可用。', 404)
      requireLocal(request, cid)
      response
        .set('Cache-Control', 'no-store')
        .json(method === 'get' ? ctx.handoff.editor(id) : ctx.handoff.saveEditor(id, request.body))
    })
  }

  app.get('/api/bots/conversations/:id/handoff', (request, response) => {
    const convId = opaqueId.parse(request.params.id)
    ensureHandoffActor(request, convId, false)
    if (request.query.contextFor !== undefined) {
      requireLocal(request, convId)
      const member = opaqueId.parse(request.query.contextFor)
      response.set('Cache-Control', 'no-store').json({ context: ctx.handoff.contexts.contextStatus(convId, member) })
      return
    }
    const overview = !request.query.draftId && localEditor(ctx, request) ? ctx.handoff.overview(convId) : {}
    const draft = request.query.draftId
      ? ctx.handoff.get(opaqueId.parse(request.query.draftId))
      : ctx.handoff.getLatestForConversation(convId)
    if (draft && draft.sourceConversationId !== convId) throw new WorkbenchError('NOT_FOUND', '交接不存在。', 404)
    response.set('Cache-Control', 'no-store').json({ draft, ...overview })
  })

  app.post(
    '/api/bots/conversations/:id/handoff',
    ctx.localRead(async (request) => {
      const convId = opaqueId.parse(request.params.id)
      const actor = ensureHandoffActor(request, convId, true)
      const draft = await ctx.handoff.generateForConversation(convId, actor, {
        manual: request.body?.manual,
        matterId: request.body?.matterId,
        assistantId: request.body?.assistantId,
      })
      return { draft }
    }),
  )

  app.get('/api/bots/handoffs/:id/sources/:jobId', (request, response) => {
    const id = opaqueId.parse(request.params.id)
    const sourceId = ctx.handoff.get(id).sourceConversationId
    if (!sourceId) throw new WorkbenchError('NOT_FOUND', '未找到原话题。', 404)
    ensureHandoffActor(request, sourceId, false)
    response.set('Cache-Control', 'no-store').json(ctx.handoff.source(id, opaqueId.parse(request.params.jobId)))
  })

  app.post('/api/bots/handoffs/:id/reconcile', (request, response) => {
    const id = opaqueId.parse(request.params.id)
    const sourceId = ctx.handoff.get(id).sourceConversationId
    if (!sourceId) throw new WorkbenchError('NOT_FOUND', '未找到原话题。', 404)
    ensureHandoffActor(request, sourceId, true)
    response.json(ctx.handoff.reconcile(id, request.body?.confirmationId, request.body?.expectedRevision))
  })

  app.post('/api/bots/handoffs/:id/confirm', (request, response) => {
    const draftId = opaqueId.parse(request.params.id)
    const sourceId = ctx.handoff.get(draftId).sourceConversationId
    const actor = sourceId ? ensureHandoffActor(request, sourceId, true) : extractActor(request)
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
    if (body.expectedEditRevision !== undefined && sourceId) requireLocal(request, sourceId)
    const out = ctx.handoff.confirmAndOpenNewConversation(draftId, body, { delegatedBy: actor.delegatedBy })
    response.json(out)
  })

  app.post('/api/bots/handoffs/:id/discard', (request, response) => {
    const draftId = opaqueId.parse(request.params.id)
    const sourceId = ctx.handoff.get(draftId).sourceConversationId
    const actor = sourceId ? ensureHandoffActor(request, sourceId, true) : extractActor(request)
    if (request.body?.expectedEditRevision !== undefined && sourceId) requireLocal(request, sourceId)
    const draft = ctx.handoff.discard(draftId, { delegatedBy: actor.delegatedBy }, request.body)
    response.json({ draft })
  })

  app.post('/api/bots/handoffs/:id/stop', (request, response) => {
    const draftId = opaqueId.parse(request.params.id)
    const sourceId = ctx.handoff.get(draftId).sourceConversationId
    const actor = sourceId ? ensureHandoffActor(request, sourceId, true) : extractActor(request)
    const stalled = ctx.health.snapshot().status === 'stalled'
    const out = ctx.handoff.stop(draftId, stalled, { delegatedBy: actor.delegatedBy }, request.body?.operationId)
    response.json(out)
  })
}
