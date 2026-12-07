import type { Express } from 'express'
import { z } from 'zod'
import type { EngineeringService } from '../../../engineering.js'
import { loadJobPreview, setJobVisibility } from '../../../job-preview.js'
import { jobCursor, localActivities, localActivity } from '../../../local-activities.js'
import { localHistory } from '../../../local-records.js'
import { localSystem } from '../../../local-settings.js'
import { identifier, opaqueId } from '../../../protocol.js'
import { wireObject } from '../../../protocol/wire.js'
import type { ServerContext } from '../context.js'

const storagePreviewSchema = z.discriminatedUnion('action', [
  wireObject({ action: z.literal('reclaim') }),
  wireObject({ action: z.literal('archive'), before: z.iso.date() }),
])

const engineeringInspection = wireObject({ root: z.string().min(1).max(4096) })

export function registerSystemAndJobRoutes(app: Express, ctx: ServerContext, engineering: EngineeringService): void {
  app.get('/api/snapshot', (_request, response) => response.json(ctx.workbench.snapshot()))
  app.get('/api/workbench/catalog', (_request, response) => response.json(ctx.workbench.catalog()))
  app.get('/api/workbench/overview', (request, response) => {
    response.json(ctx.specReads.overview(identifier.optional().parse(request.query.project), request.query.fresh === '1'))
  })
  app.post('/api/workbench/refresh', (request, response) => {
    wireObject({}).parse(request.body ?? {})
    const observation = ctx.refreshProjection()
    ctx.bus.emit('directory')
    response.json({ requested: true, minimumObservationId: observation })
  })
  app.get('/api/revision', (_request, response) => response.json({ revision: ctx.store.revision() }))
  app.get('/api/history', (request, response) => response.json(localHistory(ctx.store, request.query)))
  app.get('/api/system', ctx.localRead(async (request, signal) => {
    const force = request.query.refresh === '1'
    const [system, runtimeHealth] = await Promise.all([
      localSystem(ctx.store, ctx.buildVersion, signal, force),
      ctx.health.check(force),
    ])
    return { ...system, runtimeHealth }
  }))
  app.post('/api/storage/preview', (request, response) => {
    const input = storagePreviewSchema.parse(request.body)
    response.json(ctx.store.storagePreview(input.action === 'archive' ? input.before : undefined))
  })

  app.get('/api/engineering/catalog', ctx.localRead((_request, signal) => engineering.catalog(signal)))
  app.post('/api/engineering/inspect', ctx.localRead((request, signal) =>
    engineering.inspect(engineeringInspection.parse(request.body).root, signal)))
  app.post('/api/engineering/preview', ctx.localRead((request, signal) =>
    engineering.preview(request.body, signal, ctx.assertActive)))
  app.post('/api/engineering/execute', ctx.localRead((request, signal) =>
    engineering.start(request.body, signal, ctx.assertActive)))

  app.get('/api/workbench/jobs', (request, response) => {
    response.json(Object.keys(request.query).length ? loadJobPreview(ctx.store, request.query) : ctx.allPendingJobs())
  })
  app.post('/api/workbench/jobs/:id/visibility', (request, response) => {
    const revision = ctx.store.revision()
    const value = setJobVisibility(ctx.store, identifier.parse(request.params.id), request.body, request.query)
    if (revision !== ctx.store.revision()) ctx.bus.emit('job', { jobId: request.params.id })
    response.json(value)
  })

  app.get('/api/jobs', (_request, response) => {
    const visible = ctx.repositories.jobs.listVisible(ctx.capabilities.canDeliver(), (job) => {
      try {
        ctx.delivery.checkJobVisibility(job)
        return true
      } catch {
        return false
      }
    })
    response.json(visible)
  })

  app.use('/api/jobs/:id', (request, _response, next) => {
    ctx.delivery.checkJobVisibility(ctx.repositories.jobs.getRequired(request.params.id, true))
    next()
  })

  app.get('/api/jobs/:id', (request, response) => {
    response.json(ctx.repositories.jobs.getRequired(request.params.id, true))
  })
  app.post('/api/jobs/:id/cancel', (request, response) => {
    const maintenance = engineering.cancel(request.params.id)
    if (maintenance) return response.json(maintenance)
    const result = ctx.botRounds.cancelJob(request.params.id)
    ctx.bus.emit('job', { jobId: request.params.id })
    response.json(result)
  })
  app.post('/api/jobs/:id/input', (request, response) => {
    const result = ctx.botRounds.answerInput(request.params.id, request.body)
    ctx.bus.emit('job', { jobId: request.params.id })
    response.json(result)
  })
  app.get('/api/jobs/:id/event-page', (request, response) => {
    const id = opaqueId.parse(request.params.id)
    ctx.repositories.jobs.getRequired(id, true)
    const { after = 0 } = jobCursor.parse(request.query)
    response.json(ctx.repositories.jobs.events(id, after))
  })
  app.get('/api/jobs/:id/activities', ctx.localRead((request, signal) =>
    localActivities(ctx.store, request.params.id, request.query, signal, undefined, true)))
  app.get('/api/jobs/:id/activities/:first', ctx.localRead((request, signal) =>
    localActivity(ctx.store, request.params.id, request.params.first, signal, true)))

  app.get('/api/agent/:run/queue', (request, response) => {
    response.json(ctx.repositories.jobs.getAgentQueue(request.params.run))
  })

  app.get('/api/source-state', (_request, response) => response.json(ctx.sourceState()))
}
