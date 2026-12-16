import { extractActor } from './bot-handoff.js'
import { WorkbenchError } from '../../../protocol.js'
import type { Express } from 'express'
import type { DeliveryRoutesContext } from '../context.js'

export function registerMandateAndQueueRoutes(app: Express, ctx: DeliveryRoutesContext): void {
  const schedules = '/api/bots/schedules'
  const grants = '/api/bots/automation-grants'
  app.use(['/api/automation',schedules,grants], (request, _response, next) => {
    const view = ctx.sessionView(request.get('authorization'))
    const access = extractActor(request)
    if (!view || view.readOnly || !['owner', 'local'].includes(view.kind) ||
        access.delegatedBy || access.allowedProjectIds || !access.hasProjectReportPermission) {
      return next(new WorkbenchError('FORBIDDEN', '定时计划仅限本机管理。', 403))
    }
    next()
  })
  app.get(schedules, ctx.localRead(async () => ctx.automation.snapshot()))
  app.post(schedules, ctx.localRead(request => ctx.automation.command(request.body)))
  app.get(schedules + '/:id/runs', ctx.localRead(async request => ({ runs:ctx.automation.history(request.params.id) })))
  app.get(grants, ctx.localRead(async () => ({ grants:ctx.automation.snapshot().grants })))
  app.post(grants, ctx.localRead(request => ctx.automation.command({ ...request.body, action:'grant' })))
  app.post(grants + '/:id/revoke', ctx.localRead(request =>
    ctx.automation.revokeGrant(request.params.id, request.body?.version)))
  app.get('/api/automation', ctx.localRead(async () => ctx.automation.snapshot()))
  app.get('/api/automation/attention', ctx.localRead(async () => ctx.automation.attention()))
  app.get('/api/automation/:id/scope', ctx.localRead(async request => ctx.automation.inspect(request.params.id)))
  app.post('/api/automation/preview', ctx.localRead(async request => ctx.automation.preview(request.body)))
  app.post('/api/automation/command', ctx.localRead(request => ctx.automation.command(request.body)))
  app.get('/api/verifier/capability', ctx.localRead((request) =>
    ctx.verifiers.capability(request.query.refresh === '1')))
  app.get('/api/projects/:id/verifiers', (request, response) => {
    response.json(ctx.verifiers.listProjectVerifiers(request.params.id))
  })
  app.put('/api/projects/:id/verifiers', (request, response) => {
    const result = ctx.verifiers.saveProjectVerifiers(request.params.id, request.body)
    response.json(result)
  })
  app.get('/api/verifiers/credentials/:id', (request, response) => {
    response.json(ctx.verifiers.getCredential(request.params.id))
  })

  app.get('/api/mandates/:id', (request, response) => {
    response.json(ctx.mandates.getMandate(request.params.id))
  })
  app.post('/api/mandates/:id/resolve', ctx.localRead(async (request) => {
    const result = await ctx.mandates.resolveSuspension(request.params.id, request.body)
    return result
  }))
  app.post('/api/mandates/:id/revoke', ctx.localRead(async (request) => {
    const result = await ctx.mandates.revoke(request.params.id, request.body)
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
