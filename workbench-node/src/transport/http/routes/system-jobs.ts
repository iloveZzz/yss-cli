import { readableProjects } from './spec-reader.js'
import { executionCheck } from '../mobile-action-check.js'
import { recordStop } from '../mobile-operations.js'
import type { Express } from 'express'
import { z } from 'zod'
import type { EngineeringService } from '../../../kernel/storage/engineering-worker.js'
import { buildIdentity } from '../../../kernel/runtime/local-settings.js'
import { jobCursor } from '../../../kernel/storage/local-activities.js'
import { identifier, opaqueId, WorkbenchError } from '../../../protocol.js'
import { workbenchHomeSummaryQuery } from '../../../protocol/workbench-home.js'
import { wireObject } from '../../../protocol/wire.js'
import type { SystemRoutesContext } from '../context.js'

const storagePreviewSchema = z.discriminatedUnion('action', [
  wireObject({ action: z.literal('reclaim') }),
  wireObject({ action: z.literal('archive'), before: z.iso.date() }),
])

const engineeringInspection = wireObject({ root: z.string().min(1).max(4096) })

export function registerSystemAndJobRoutes(app: Express, ctx: SystemRoutesContext, engineering: EngineeringService): void {
  async function catalog(req: import('express').Request) {
    const allowed = await readableProjects(ctx, req)
    const data = ctx.workbench.catalog()
    const session = ctx.sessionView(req.get('authorization'))
    const specs = data.specs.filter(s => allowed.has(String(s.projectId)) && (!session?.specId || session.specId === s.id))
      .map(({ id, projectId, title, sourcePath, active, updatedAt }) => ({ id, projectId, title, sourcePath, active, updatedAt }))
    const permitted = new Set(specs.map(s => s.id))
    const savedViews = data.savedViews.flatMap(v => {
      const query = v.query as Record<string, unknown> | undefined
      if (!query || query.entity !== 'spec') return []
      const { q, entity, projectIds, specIds, activity, sourceProblemsOnly, sort } = query
      if (Array.isArray(projectIds) && projectIds.some(id => !allowed.has(id)) ||
          Array.isArray(specIds) && specIds.some(id => !permitted.has(id))) return []
      return [{ id: v.id, name: v.name, query: { q, entity, projectIds, specIds, activity, sourceProblemsOnly, sort } }]
    })
    return { ...data, projects: data.projects.filter(p => allowed.has(String(p.id))), specs, savedViews }
  }
  app.get('/api/snapshot', ctx.localRead(async request => {
    const data = await catalog(request)
    return { ...data, projects: data.projects.map(record => ({ record, sourceDirectories: [],
      ...ctx.workbench.projectDirectoryStatus(String(record.id)) })),
      specs: data.specs.map(record => ({ record })), tasks: [] }
  }))
  app.get('/api/workbench/catalog', ctx.localRead(catalog))
  app.get('/api/workbench/overview', ctx.localRead(async request =>
    ctx.specReads.overview(identifier.optional().parse(request.query.project), request.query.fresh === '1',
      await readableProjects(ctx, request), ctx.sessionView(request.get('authorization'))?.specId ?? undefined)))
  app.get('/api/workbench/home-summary', ctx.localRead(async (request, signal) => {
    const parsed = workbenchHomeSummaryQuery.parse(request.query)
    const view = ctx.sessionView(request.get('authorization'))
    await ctx.specReads.syncTeam(parsed.fresh === '1', signal)
    return ctx.homeSummary(parsed.project, view, parsed.fresh === '1')
  }))
  app.post('/api/workbench/refresh', (request, response) => {
    wireObject({}).parse(request.body ?? {})
    const observation = ctx.refreshProjection()
    response.json({ requested: true, minimumObservationId: observation })
  })
  app.get('/api/revision', (_request, response) => response.json({ revision: ctx.jobLedger.revision() }))
  app.get('/api/history', () => { throw new WorkbenchError('GONE', '规格时间线已停用。', 410) })
  app.get('/api/system', ctx.localRead(async (request, signal) => {
    const force = request.query.refresh === '1'
    const [system, runtimeHealth] = await Promise.all([
      ctx.jobLedger.systemInfo(ctx.buildVersion, signal, force),
      ctx.health.check(force),
    ])
    return { ...(system as Record<string, unknown>), runtimeHealth }
  }))
  app.post('/api/storage/preview', (request, response) => {
    const input = storagePreviewSchema.parse(request.body)
    response.json(ctx.jobLedger.storagePreview(input.action === 'archive' ? input.before : undefined))
  })
  app.post('/api/storage/maintain', (request, response) => {
    const job = ctx.jobLedger.executeStorageMaintenance(request.body)
    response.json(job)
  })
  app.post('/api/backups', ctx.localRead(async (request) => {
    const job = await ctx.jobLedger.createBackupArchive(ctx.buildVersion, request.body)
    return job
  }))
  app.post('/api/restore-preview', (request, response) => {
    response.json(ctx.jobLedger.previewRestoreArchive(request.body))
  })
  app.post('/api/restore', (request, response) => {
    const job = ctx.jobLedger.executeRestoreArchive(request.body)
    response.json(job)
  })

  app.get('/api/engineering/catalog', ctx.localRead(async (_request, signal) => ({
    ...await engineering.catalog(signal),
    workbench: { version: ctx.buildVersion, source: buildIdentity() },
  })))
  app.post('/api/engineering/inspect', ctx.localRead((request, signal) =>
    engineering.inspect(engineeringInspection.parse(request.body).root, signal)))
  app.post('/api/engineering/preview', ctx.localRead((request, signal) =>
    engineering.preview(request.body, signal, ctx.assertActive)))
  app.post('/api/engineering/execute', ctx.localRead((request, signal) =>
    engineering.start(request.body, signal, ctx.assertActive)))

  app.get('/api/workbench/jobs', (request, response) => {
    response.json(Object.keys(request.query).length ? ctx.jobLedger.loadJobPreview(request.query) : ctx.allPendingJobs())
  })
  app.post('/api/workbench/jobs/:id/visibility', (request, response) => {
    const value = ctx.jobLedger.setJobVisibility(identifier.parse(request.params.id), request.body, request.query)
    response.json(value)
  })

  app.get('/api/jobs', (_request, response) => {
    const visible = ctx.jobLedger.listVisibleJobs(ctx.capabilities.canDeliver(), (job) => {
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
    response.json({ items: ctx.jobLedger.listRecoveryRequiredJobs() })
  })

  app.post('/api/jobs/:id/dismiss-recovery-reminder', (request, response) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (!view || (view.kind !== 'owner' && view.kind !== 'local') || view.readOnly || view.specId || view.jobId) {
      throw new WorkbenchError('FORBIDDEN', '请从本机工作台清理中断提醒。', 403)
    }
    const { revision } = wireObject({ revision: z.string().regex(/^[a-f0-9]{64}$/) }).parse(request.body)
    response.json(ctx.jobLedger.dismissRecoveryReminder(opaqueId.parse(request.params.id), revision))
  })

  // Mounted before checkJobVisibility so orphaned/withdrawn recoveryRequired jobs remain resolvable by local admin
  app.post('/api/jobs/:id/resolve-recovery', (request, response) => {
    const result = ctx.jobLedger.resolveRecoveryJob(opaqueId.parse(request.params.id), request.body)
    response.json(result)
  })

  app.use('/api/jobs/:id', (request, _response, next) => {
    ctx.delivery.checkJobVisibility(ctx.jobLedger.readJob(request.params.id, true))
    next()
  })

  app.get('/api/jobs/:id', (request, response) => {
    const job = ctx.jobLedger.readJob(request.params.id, true)
    const session = ctx.sessionView(request.get('authorization'))
    if (session?.kind !== 'dsh') {
      response.json(job)
      return
    }
    const bot = job.bot && typeof job.bot === 'object' ? (job.bot as Record<string, unknown>) : null
    if (!bot?.guiApproval || typeof bot.guiApproval !== 'object') {
      response.json(job)
      return
    }
    const g = { ...(bot.guiApproval as Record<string, unknown>) }
    if (typeof g.recheckNotice === 'string' || typeof g.recheckNoticeRedacted === 'string') {
      const safe = typeof g.recheckNoticeRedacted === 'string' && g.recheckNoticeRedacted.trim()
        ? g.recheckNoticeRedacted
        : '当前页面仍停留在非白名单外部页面，等待本机操作者完成跳转回到授权业务页后继续。'
      g.recheckNotice = safe
      g.recheckNoticeRedacted = safe
    }
    if (session.readOnly && 'thumbnailMediaFile' in g) {
      delete g.thumbnailMediaFile
    }
    response.json({ ...job, bot: { ...bot, guiApproval: g } })
  })
  app.post('/api/jobs/:id/cancel', (request, response) => {
    if(ctx.sessionView(request.get('authorization'))?.kind==='mobile'){
      const job=ctx.jobLedger.readJob(request.params.id,true)
      const bot=(job.bot??{}) as Record<string,unknown>
      if(typeof bot.conversationId!=='string'||(request.body?.conversationId && request.body.conversationId!==bot.conversationId)||
         ctx.bots.conversation(bot.conversationId).conversation.delegationIsolated)
        throw new WorkbenchError('FORBIDDEN','请在原会话或可核对的分支上停止。',403)
      recordStop(request,bot.conversationId,[{id:request.params.id,type:'job',attempt:1,name:'原轮急停'}])
      return response.json(ctx.botRounds.cancelJob(request.params.id))
    }
    const maintenance = engineering.cancel(request.params.id)
    if (maintenance) return response.json(maintenance)
    const result = ctx.botRounds.cancelJob(request.params.id)
    response.json(result)
  })
  app.post('/api/jobs/:id/input', (request, response) => {
    const view = ctx.sessionView(request.get('authorization'))
    const canApproveGui =
      view?.kind === 'owner' ||
      view?.kind === 'local' ||
      (view?.kind === 'mobile' && ((view.highPrivilege && !!executionCheck(request)) || request.body?.value === 'deny'))
    const actorLabel =
      view?.kind === 'mobile'
        ? `移动端（${view.deviceName}）`
        : view?.kind === 'owner'
          ? '桌面端'
          : '本机浏览器'
    const localFiles = view?.kind === 'local' &&
      (ctx.jobLedger.readJob(request.params.id, true).bot as Record<string, unknown> | undefined)?.workspaceFilesOnly === true
    const bot = ctx.jobLedger.readJob(request.params.id,true).bot as Record<string,unknown> | undefined
    const approval = bot?.writeApproval as Record<string,unknown> | undefined
    if (approval?.scoped && approval.id === request.body?.requestId && ((view?.kind !== 'owner' && view?.kind !== 'local') ||
        view.readOnly || view.specId || view.jobId || request.get('x-yss-delegated-by')?.trim()))
      throw new WorkbenchError('FORBIDDEN','请在桌面或本机浏览器原话题核对并确认。',403)
    const result = ctx.botRounds.answerInput(
      request.params.id,
      view?.kind === 'mobile' ? { requestId: request.body.requestId, value: request.body.value } : request.body,
      (view?.kind === 'owner' || localFiles) && !view.readOnly && !view.specId && !view.jobId &&
        !request.get('x-yss-delegated-by')?.trim(),
      canApproveGui,
      actorLabel,
      executionCheck(request),
    )
    response.json(result)
  })
  app.get('/api/jobs/:id/event-page', (request, response) => {
    const id = opaqueId.parse(request.params.id)
    ctx.jobLedger.readJob(id, true)
    const { after = 0 } = jobCursor.parse(request.query)
    response.json(ctx.jobLedger.jobEvents(id, after))
  })
  app.get('/api/jobs/:id/activities', ctx.localRead((request, signal) =>
    ctx.jobLedger.activities(request.params.id, request.query, signal)))
  app.get('/api/jobs/:id/activities/:first', ctx.localRead((request, signal) =>
    ctx.jobLedger.activity(request.params.id, request.params.first, signal)))
  app.get('/api/jobs/:id/canvases', (request, response) => {
    response.json(ctx.bots.canvasesForRound(request.params.id))
  })

  app.get('/api/agent/:run/queue', (request, response) => {
    response.json(ctx.queueRepo.getAgentQueue(request.params.run))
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

  const retiredLifecycleWrite = retiredLegacyWrite('原工程或原会话')
  app.post('/api/specs/:id/lifecycle-sync', retiredLifecycleWrite)
  app.post('/api/specs/:id/lifecycle-issue', retiredLifecycleWrite)
  app.post('/api/specs/:id/quality-loop', retiredLifecycleWrite)
  app.post('/api/projects/:id/research-sources', retiredLifecycleWrite)

  app.get('/api/source-state', (request, response) => response.json(ctx.sourceState(request.get('authorization'))))
}
