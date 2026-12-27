import type { Express } from 'express'
import { z } from 'zod'
import { digest, opaqueId, proveSession, WorkbenchError } from '../../../protocol.js'
import { isDefaultWorkbenchDataDir } from '../../../kernel/instance-registry.js'
import { registerAppearanceRoutes } from './appearance.js'
import { wireObject } from '../../../protocol/wire.js'
import { validDshSessionId } from '../../../contexts/spec-governance/index.js'
import type { SystemRoutesContext } from '../context.js'

const dshGrantSchema = wireObject({
  specId: opaqueId.optional(),
  jobId: opaqueId.optional(),
  notificationId: opaqueId.optional(),
  readOnly: z.boolean().optional(),
})

const dshNoticesSchema = wireObject({
  after: z.number().int().nonnegative().optional(),
  notificationId: opaqueId.optional(),
})

const bridgeTakeSchema = wireObject({
  bridge: z.union([z.literal(''), opaqueId]),
})

const bridgeCloseSchema = wireObject({
  bridge: opaqueId,
})

const desktopFlushSchema = wireObject({
  requestId: opaqueId,
  editorId: opaqueId,
  ok: z.boolean(),
})

export function registerPublicChallengeRoute(app: Express, ctx: SystemRoutesContext): void {
  app.get('/api/desktop-challenge', (request, response) => {
    const challenge = digest.parse(request.query.challenge)
    ctx.assertActive()
    const session = ctx.getSession()!
    response.json({ proof: proveSession(session, challenge), instanceId: session.instanceId })
  })
}

export function registerViewRoutes(app: Express, ctx: SystemRoutesContext): void {
  registerAppearanceRoutes(app, ctx)

  app.post('/api/settings/dsh-access', (request, response) => {
    const caller = ctx.sessionView(request.get('authorization'))
    if (caller?.kind !== 'owner' && caller?.kind !== 'local')
      throw new WorkbenchError('FORBIDDEN', '请从 YSS 本机桌面或本地浏览器授权。', 403)
    const { enabled } = wireObject({ enabled: z.boolean() }).parse(request.body)
    if (enabled) ctx.capabilities.assertSupported('dsh-proposal')
    ctx.views.setDshAccess(enabled)
    response.json({ enabled: ctx.views.dshAccessEnabled })
  })

  app.post('/api/dsh-view/grant', (request, response) => {
    const body = dshGrantSchema.parse(request.body)
    if (body.jobId !== undefined) {
      if (body.specId !== undefined || body.notificationId !== ctx.dshNotificationId) {
        throw new WorkbenchError('INVALID_INPUT', '此作业通知已失效，请从工作台核对原作业。')
      }
      if (!ctx.jobLedger.jobExists(body.jobId)) {
        throw new WorkbenchError('INVALID_INPUT', '找不到此通知对应的作业。')
      }
    }
    if (body.specId !== undefined) ctx.workbench.spec(body.specId)
    const session = ctx.getSession()!
    const defaultReadOnly = ctx.capabilities.defaultDshReadOnly()
    response.json(ctx.views.issueDsh(session.origin, body.specId ?? null, body.jobId ?? null, defaultReadOnly || body.readOnly === true))
  })

  app.post('/api/dsh-view/draft-links', (request, response) => {
    response.json(ctx.specGovernance.dshDraftLinks(request.body))
  })

  app.post('/api/dsh-view/notices', (request, response) => {
    const body = dshNoticesSchema.parse(request.body ?? {})
    const page = body.notificationId === ctx.dshNotificationId
      ? ctx.jobLedger.desktopNotificationPage(body.after ?? 0)
      : { items: [], nextAfter: ctx.jobLedger.desktopNotificationCursor(), hasMore: false }
    response.json({ ...page, notificationId: ctx.dshNotificationId })
  })

  app.post('/api/local-view/grant', (request, response) => response.json(ctx.views.issueLocal(request.body ?? {})))
  app.post('/api/local-view/open', (request, response) => response.json(ctx.views.open(request.body, 'local')))
  app.post('/api/dsh-view/open', (request, response) => {
    const view = ctx.views.open(request.body, 'dsh')
    // Resolve the conversation from the verified job, never from the notification payload.
    const job = view.jobId && ctx.jobLedger.findJob(view.jobId)
    const bot = job ? job.bot as Record<string, unknown> | undefined : undefined
    const conversationId = opaqueId.safeParse(bot?.conversationId)
    response.json(conversationId.success ? { ...view, conversationId: conversationId.data } : view)
  })

  app.post('/api/dsh-view/take', (request, response, next) => {
    const { bridge } = bridgeTakeSchema.parse(request.body)
    const cancel = new AbortController()
    response.once('close', () => cancel.abort())
    void ctx.views.takeWait(bridge, cancel.signal, 12_000).then(status => {
      if (cancel.signal.aborted) return
      ctx.assertActive()
      response.json(status)
    }).catch(cause => { if (!cancel.signal.aborted) next(cause) })
  })

  app.post('/api/dsh-view/close', (request, response) => {
    const { bridge } = bridgeCloseSchema.parse(request.body)
    response.json(ctx.views.close(bridge))
  })

  app.post('/api/dsh-view/handoff', (request, response) => response.json(
    ctx.views.handoff(request.get('authorization') ?? '', request.body, (id, sessionId, sourceDigest) => {
      ctx.workbench.spec(id)
      if (sourceDigest && ctx.workbench.source(id).digest !== sourceDigest) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '规格正文已变化，请刷新后重新核对。', 409)
      }
      if (sessionId && !validDshSessionId(sessionId, id)) {
        throw new WorkbenchError('INVALID_INPUT', 'DSH 原会话与 Spec 不匹配。')
      }
    }),
  ))

  app.get('/api/node-session', (request, response) => {
    const session = ctx.getSession()!
    const view = ctx.sessionView(request.get('authorization'))
    const capabilities = ctx.capabilities.capabilities()
    const runtimeHealth = ctx.health.snapshot()
    if (view?.kind === 'dsh' && view.readOnly) {
      response.json({
        protocolVersion: session.protocolVersion,
        runtime: session.runtime,
        version: session.version,
        capabilities,
        runtimeHealth,
      })
      return
    }
    const { token: _credential, ...info } = session
    response.json({
      ...info,
      ...(view?.kind === 'owner' || view?.kind === 'local' ? {
        dshAccess: { enabled: ctx.views.dshAccessEnabled, supported: ctx.capabilities.canDeliver() },
      } : {}),
      isDefaultDataDir: isDefaultWorkbenchDataDir(session.dataDir),
      capabilities,
      runtimeHealth,
    })
  })

  app.get('/api/instance-summary', (request, response) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (view?.kind === 'dsh' && view.readOnly) {
      throw new WorkbenchError('FORBIDDEN', '只读 DSH 会话不可读取宿主机实例目录摘要。', 403)
    }
    const session = ctx.getSession()!
    response.json({
      ...ctx.workbench.instanceSummary(),
      instanceId: session.instanceId,
      pid: session.pid,
    })
  })

  app.post('/api/desktop/flush', (request, response) => {
    const { requestId, editorId, ok } = desktopFlushSchema.parse(request.body)
    const now = performance.now()
    for (const [id, value] of ctx.desktopFlushes) {
      if (now - value.at >= 60_000) ctx.desktopFlushes.delete(id)
    }
    const prior = ctx.desktopFlushes.get(requestId)
    if (prior && (prior.editorId !== editorId || prior.ok !== ok)) {
      throw new WorkbenchError('CONFLICT', '桌面草稿回执身份不一致。', 409)
    }
    if (!prior && ctx.desktopFlushes.size >= 128) {
      throw new WorkbenchError('UNAVAILABLE', '桌面草稿回执数量超限，请稍后重试。', 503)
    }
    ctx.desktopFlushes.set(requestId, prior ?? { editorId, ok, at: now })
    response.json({ recorded: true })
  })

  app.get('/api/desktop/flush/:id', (request, response) => {
    const id = opaqueId.parse(request.params.id)
    const result = ctx.desktopFlushes.get(id)
    response.json(result && performance.now() - result.at < 60_000
      ? { found: true, editorId: result.editorId, ok: result.ok } : { found: false })
  })

  app.get('/api/desktop/overview', ctx.localRead(async (request, signal) => {
    const fresh = request.query.fresh === '1'
    await ctx.specReads.syncTeam(fresh, signal)
    const view = ctx.sessionView(request.get('authorization'))
    const summary = ctx.homeSummary(undefined, view, fresh, {
      includeSpecReminders: false,
      includeFacilityAlerts: false,
    })
    return {
      ...ctx.specReads.menuBar(fresh),
      runtimeHealth: ctx.health.snapshot(),
      ai: {
        attentionCount: summary.shellBadges.botsAttention,
        runningCount: summary.running.total,
        hardBlockerCount: summary.shellBadges.workbenchHardBlockers,
      },
    }
  }))
}
