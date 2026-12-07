import type { Express } from 'express'
import type { ServerContext } from '../context.js'

export function registerMandateAndQueueRoutes(app: Express, ctx: ServerContext): void {
  app.get('/api/verifier/capability', ctx.localRead((request) =>
    ctx.verifiers.capability(request.query.refresh === '1')))
  app.get('/api/projects/:id/verifiers', (request, response) => {
    response.json(ctx.verifiers.listProjectVerifiers(request.params.id))
  })
  app.put('/api/projects/:id/verifiers', (request, response) => {
    const revision = ctx.store.revision()
    const result = ctx.verifiers.saveProjectVerifiers(request.params.id, request.body)
    if (revision !== ctx.store.revision()) ctx.bus.emit('directory')
    response.json(result)
  })
  app.get('/api/verifiers/credentials/:id', (request, response) => {
    response.json(ctx.verifiers.getCredential(request.params.id))
  })

  app.get('/api/mandates/:id', (request, response) => {
    response.json(ctx.mandates.getMandate(request.params.id))
  })
  app.post('/api/mandates/:id/resolve', ctx.localRead(async (request) => {
    const revision = ctx.store.revision()
    const result = await ctx.mandates.resolveSuspension(request.params.id, request.body)
    if (revision !== ctx.store.revision()) ctx.bus.emit('mandate', { mandateId: request.params.id })
    return result
  }))
  app.post('/api/mandates/:id/revoke', ctx.localRead(async (request) => {
    const revision = ctx.store.revision()
    const result = await ctx.mandates.revoke(request.params.id, request.body)
    if (revision !== ctx.store.revision()) ctx.bus.emit('mandate', { mandateId: request.params.id })
    return result
  }))

  app.get('/api/queue', (request, response) => {
    const includeTerminal = request.query.includeTerminal === '1'
    const projectCanonicalKey =
      typeof request.query.projectCanonicalKey === 'string' && request.query.projectCanonicalKey
        ? request.query.projectCanonicalKey
        : undefined
    const requestId =
      typeof request.query.requestId === 'string' && request.query.requestId
        ? request.query.requestId
        : undefined
    response.json(ctx.queue.list({ includeTerminal, projectCanonicalKey, requestId }))
  })
  app.put('/api/queue/settings', (request, response) => {
    response.json(ctx.queue.updateSettings(request.body))
  })
  app.post('/api/queue/:id/verify-closure', ctx.localRead(async (request) => {
    return await ctx.queue.verifyClosure(request.params.id, request.body)
  }))
  app.post('/api/queue/:id/command', ctx.localRead(async (request) => {
    return await ctx.queue.command(request.params.id, request.body)
  }))
}
