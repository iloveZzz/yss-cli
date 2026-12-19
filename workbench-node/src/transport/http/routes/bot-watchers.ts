import { requireBotDetail } from './bot-projection.js'
import type { Express } from 'express'
import { identifier, opaqueId } from '../../../protocol.js'
import type { BotsRoutesContext } from '../context.js'
import { extractActor } from './bot-handoff.js'

export function registerBotWatcherRoutes(app: Express, ctx: BotsRoutesContext): void {
  app.use('/api/bots/watchers', (request, _response, next) => {
    if (request.method !== 'GET') requireBotDetail(request)
    next()
  })
  // === FR-02: Bounded Read-Only Watchers & Conversation Heartbeats ===
  app.get('/api/bots/watchers', (request, response) => {
    const actor = extractActor(request)
    const projectId = typeof request.query.projectId === 'string' && request.query.projectId
      ? identifier.parse(request.query.projectId) : undefined
    const conversationId = typeof request.query.conversationId === 'string' && request.query.conversationId
      ? opaqueId.parse(request.query.conversationId) : undefined
    const includeTerminal = request.query.includeTerminal === '1'
    response.json({
      items: ctx.watchers.list({
        projectId,
        conversationId,
        includeTerminal,
        allowedProjectIds: actor.allowedProjectIds,
        delegatedBy: actor.delegatedBy,
      }),
    })
  })

  app.post('/api/bots/watchers', (request, response) => {
    const actor = extractActor(request)
    const out = ctx.watchers.create(request.body, { delegatedBy: actor.delegatedBy })
    response.json(out)
  })

  app.post('/api/bots/watchers/:id/check', ctx.localRead(async (request) => {
    const out = await ctx.watchers.runCheckOnce(opaqueId.parse(request.params.id))
    return out
  }))

  app.post('/api/bots/watchers/:id/read', (request, response) => {
    const updated = ctx.watchers.markRead(opaqueId.parse(request.params.id))
    response.json(updated)
  })

  app.post('/api/bots/watchers/:id/pause', (request, response) => {
    const updated = ctx.watchers.pause(opaqueId.parse(request.params.id))
    response.json(updated)
  })

  app.post('/api/bots/watchers/:id/resume', (request, response) => {
    const actor = extractActor(request)
    const updated = ctx.watchers.resume(opaqueId.parse(request.params.id), { delegatedBy: actor.delegatedBy })
    response.json(updated)
  })

  app.post('/api/bots/watchers/:id/stop', (request, response) => {
    const stalled = ctx.health.snapshot().status === 'stalled'
    const reason = typeof (request.body as Record<string, unknown> | undefined)?.reason === 'string'
      ? String((request.body as Record<string, unknown>).reason)
      : 'manual_stopped'
    const out = ctx.watchers.stopOrClose(opaqueId.parse(request.params.id), reason, stalled)
    response.json(out)
  })
}
