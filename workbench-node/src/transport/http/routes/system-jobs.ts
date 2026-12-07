import type { Express } from 'express'
import { z } from 'zod'
import type { EngineeringService } from '../../../engineering.js'
import { loadJobPreview, setJobVisibility } from '../../../job-preview.js'
import { jobCursor, localActivities, localActivity } from '../../../local-activities.js'
import {
  createBackupArchive,
  executeRestoreArchive,
  executeStorageMaintenance,
  previewRestoreArchive,
} from '../../../local-backup-maintenance.js'
import { listRecoveryRequiredJobs, resolveRecoveryJob } from '../../../local-recovery-disposal.js'
import { localHistory } from '../../../local-records.js'
import { localSystem } from '../../../local-settings.js'
import { identifier, opaqueId, WorkbenchError } from '../../../protocol.js'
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
  app.post('/api/storage/maintain', (request, response) => {
    const job = executeStorageMaintenance(ctx.store, request.body)
    ctx.bus.emit('directory')
    response.json(job)
  })
  app.post('/api/backups', ctx.localRead(async (request) => {
    const job = await createBackupArchive(ctx.store, ctx.buildVersion, request.body)
    ctx.bus.emit('directory')
    return job
  }))
  app.post('/api/restore-preview', (request, response) => {
    response.json(previewRestoreArchive(ctx.store, request.body))
  })
  app.post('/api/restore', (request, response) => {
    const job = executeRestoreArchive(ctx.store, request.body)
    ctx.bus.emit('directory')
    response.json(job)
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

  app.get('/api/jobs/recovery-required', (_request, response) => {
    response.json({ items: listRecoveryRequiredJobs(ctx.store) })
  })

  // Mounted before checkJobVisibility so orphaned/withdrawn recoveryRequired jobs remain resolvable by local admin
  app.post('/api/jobs/:id/resolve-recovery', (request, response) => {
    const result = resolveRecoveryJob(ctx.store, opaqueId.parse(request.params.id), request.body)
    ctx.bus.emit('job', { jobId: request.params.id })
    ctx.bus.emit('directory')
    response.json(result)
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

  // W2-DEF-01 FR-03: retired legacy agent & local lifecycle write endpoints return explicit 410 Gone
  const retiredLegacyWrite = (replacement: string) => (_request: unknown, _response: unknown, next: (err?: unknown) => void) => {
    next(new WorkbenchError('GONE', `该旧工作台写入接口已退役，请改用${replacement}。`, 410))
  }
  const retiredAgentWrite = retiredLegacyWrite('新版 Bot 工程交付入口')
  app.post('/api/agent/start', retiredAgentWrite)
  app.post('/api/agent/test-model', retiredAgentWrite)
  app.post('/api/agent/:id/local-tasks', retiredAgentWrite)
  app.post('/api/agent/:id/queue', retiredAgentWrite)
  app.post('/api/agent/:id/queue/resume', retiredAgentWrite)
  app.patch('/api/agent/:id/queue/:entry', retiredAgentWrite)
  app.delete('/api/agent/:id/queue/:entry', retiredAgentWrite)
  app.post('/api/agent/:id/respond', retiredAgentWrite)
  app.post('/api/agent/:id/rebind', retiredAgentWrite)
  app.post('/api/agent/:id/verify-acceptance', retiredAgentWrite)
  app.post('/api/agent/:id/accept', retiredAgentWrite)
  app.delete('/api/agent/:id', retiredAgentWrite)

  const retiredLifecycleWrite = retiredLegacyWrite('团队 Spec 协作入口')
  app.post('/api/specs/:id/lifecycle-sync', retiredLifecycleWrite)
  app.post('/api/specs/:id/lifecycle-issue', retiredLifecycleWrite)
  app.post('/api/specs/:id/quality-loop', retiredLifecycleWrite)
  app.post('/api/projects/:id/research-sources', retiredLifecycleWrite)

  app.get('/api/source-state', (_request, response) => response.json(ctx.sourceState()))
}
