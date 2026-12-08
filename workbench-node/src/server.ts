import { randomBytes } from 'node:crypto'
import { unlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import express, { type Request, type Response } from 'express'
import { AgentRuntimeRegistry, type AgentRuntimeRegistryOptions } from './adapters/agent-runtime/index.js'
import { AsyncIoHealthProbe, type AsyncIoProbeOptions } from './adapters/health/async-io-probe.js'
import { BotBaselineMetricsService } from './bot-baseline-metrics.js'
import { BotCognitiveReviewService } from './bot-cognitive-review.js'
import { BotCoordinatorMandateService } from './bot-coordinator-mandate.js'
import { BotDeliveryService } from './bot-delivery.js'
import { BotL1DraftService } from './bot-l1-draft.js'
import { BotMandateService } from './bot-mandate.js'
import { BotMemoryFactsService } from './bot-memory-facts.js'
import { BotOverviewService } from './bot-overview.js'
import { BotQueuedNotesService } from './bot-queued-notes.js'
import { BotSearchService } from './bot-search.js'
import { BotTeamBridgeService } from './bot-team-bridge.js'
import { BotWatcherService } from './bot-watchers.js'
import { WorkbenchViews } from './dsh-views.js'
import { EngineeringService } from './engineering.js'
import { ForgeReads } from './forge-reads.js'
import { loadJobPreview } from './job-preview.js'
import { BotRoundsService } from './local-bot-rounds.js'
import { LocalBotsAdmin } from './local-bots-admin.js'
import { LocalBots } from './local-bots.js'
import { LocalDrafts } from './local-drafts.js'
import { LocalExternal } from './local-external.js'
import { LocalRunActivities } from './local-run-activities.js'
import { createIsolatedReadOnlyTriageAnalyzer, MrTriageService } from './mr-triage.js'
import { missing, publishPrivateFile, readLocal } from './paths.js'
import { ProgressPilot } from './progress-pilot.js'
import type { PilotGenerator } from './progress-pilot-model.js'
import {
  errorBody, protocolVersion, sameSecret, sessionFile, sha256, sessionInfo, type SessionInfo, WorkbenchError,
} from './protocol.js'
import { CapabilityPolicy, type PlatformIdentity } from './runtime/capability-policy.js'
import { DomainEventBus } from './runtime/event-bus.js'
import { ServiceLifetime, type LifetimeStopResult } from './runtime/lifetime.js'
import { ScopedVerifierService } from './scoped-verifier.js'
import { SpecReadModel } from './spec-reads.js'
import { createWorkbenchRepositories } from './storage/repositories/index.js'
import { newId, parseJson, WorkbenchStore } from './store.js'
import {
  apiAuthGateMiddleware, apiJsonAndActiveMiddleware, securityAndOriginMiddleware,
} from './transport/http/auth-gate.js'
import type { ServerContext } from './transport/http/context.js'
import { PrototypePreview } from './transport/http/prototype-preview.js'
import { registerAutonomyPhase2Routes } from './transport/http/routes/autonomy-phase2.js'
import { registerBotIterationRoutes } from './transport/http/routes/bot-iteration.js'
import { registerBotAndDeliveryRoutes } from './transport/http/routes/bots-deliveries.js'
import { registerMandateAndQueueRoutes } from './transport/http/routes/mandates-queue.js'
import { registerProjectAndSpecRoutes } from './transport/http/routes/projects-specs.js'
import { registerProgressPilotRoutes } from './transport/http/routes/progress-pilot.js'
import { registerTeamRoutes } from './transport/http/routes/team.js'
import { registerSystemAndJobRoutes } from './transport/http/routes/system-jobs.js'
import { registerPublicChallengeRoute, registerViewRoutes } from './transport/http/routes/views.js'
import { registerWikiAndForgeRoutes } from './transport/http/routes/wiki-forge.js'
import { RealtimeHub, type RealtimeHubOptions } from './transport/realtime/hub.js'
import { UnifiedQueueService } from './unified-queue.js'
import { WorkbenchWiki } from './wiki.js'
import { Workbench } from './workbench.js'

const build = createRequire(import.meta.url)('../package.json') as { version: string }

export interface StartServerOptions {
  readonly platform?: PlatformIdentity
  readonly healthProbe?: AsyncIoProbeOptions
  readonly realtime?: RealtimeHubOptions
  readonly agentRuntimes?: AgentRuntimeRegistryOptions
  readonly cleanupTimeoutMs?: number
  readonly progressPilot?: { readonly enabled: boolean; readonly generator?: PilotGenerator }
}

export async function startServer(
  dataDir: string,
  assetDir: string,
  port: number,
  initialize: boolean,
  expectedId?: string,
  options: StartServerOptions = {},
) {
  // Resolve required assets before taking directory ownership.
  readLocal(join(assetDir, 'index.html'), 1024 * 1024)

  const lifetime = new ServiceLifetime(options.cleanupTimeoutMs)
  const store = WorkbenchStore.open(dataDir, initialize, expectedId)
  lifetime.add('store', () => { store.close() })

  const sessionPath = join(store.directory, sessionFile)
  const workbench = new Workbench(store)
  const specReads = new SpecReadModel(workbench)
  const wiki = new WorkbenchWiki(workbench)
  const forgeReads = new ForgeReads(store)
  const drafts = new LocalDrafts(workbench)
  const external = new LocalExternal(workbench)
  const bus = new DomainEventBus()
  const capabilities = new CapabilityPolicy(options.platform)
  const repositories = createWorkbenchRepositories(store)
  const agentRuntimes = new AgentRuntimeRegistry(capabilities, options.agentRuntimes)
  const health = new AsyncIoHealthProbe({
    ...options.healthProbe,
    onTransition: (next, previous, snapshot) => {
      bus.emit('health')
      options.healthProbe?.onTransition?.(next, previous, snapshot)
    },
  })

  let botRounds: BotRoundsService
  let delivery: BotDeliveryService
  const bots = new LocalBots(workbench, (convId, reqId) => botRounds.isPendingRequest(convId, reqId))
  const botsAdmin = new LocalBotsAdmin(workbench, bots)
  botRounds = new BotRoundsService(
    workbench,
    bots,
    botsAdmin,
    () => bus.emit('job'),
    jobId => delivery.cancelJob(jobId),
  )
  delivery = new BotDeliveryService(workbench, () => bus.emit('delivery'))
  const verifiers = new ScopedVerifierService(workbench)
  let mandates: BotMandateService
  const queue = new UnifiedQueueService(
    store,
    () => bus.emit('queue'),
    item => mandates.syncFromQueueItem(item),
  )
  const engineering = new EngineeringService(store, queue, jobId => bus.emit('job', { jobId }))
  mandates = new BotMandateService(workbench, delivery, verifiers, queue, () => bus.emit('mandate'))
  const teamBridge = new BotTeamBridgeService(workbench, delivery, () => bus.emit('delivery'))
  delivery.setTeamBridge(teamBridge)
  mandates.setTeamBridge(teamBridge)
  delivery.setProjectWriteClaimAcquirer((rootPath, title) => queue.acquireImmediateWrite(rootPath, title))
  botRounds.setProjectWriteClaimAcquirer((rootPath, title) => queue.acquireImmediateWrite(rootPath, title))
  queue.setBeforeResumeHook((item, options) => mandates.verifyBeforeQueueResume(item, options))
  const triage = new MrTriageService(workbench, delivery, () => bus.emit('triage'), {
    analyzer: createIsolatedReadOnlyTriageAnalyzer({ dataDir: store.directory }),
  })
  mandates.setTriageFreshnessChecker((deliveryId, source, specDigest) =>
    triage.verifyTriageSourceFresh(deliveryId, source, specDigest),
  )
  const l1Drafts = new BotL1DraftService(store)
  l1Drafts.setMandateIssuer(async (params) => {
    const out = await mandates.issue(params.deliveryId, {
      requestId: params.requestId,
      readPaths: params.readPaths,
      forbiddenDirs: params.forbiddenDirs,
      writePaths: params.writePaths,
      requiredVerifierIds: params.requiredVerifierIds,
      optionalVerifierIds: params.optionalVerifierIds,
      budget: params.budget,
      acknowledgeExistingChanges: params.acknowledgeExistingChanges,
      autoReview: params.autoReview,
      triageSource: params.triageSource,
    })
    return { mandateId: out.mandate.id }
  })
  triage.setL1DraftSink(l1Drafts)
  teamBridge.setL1DraftSink(l1Drafts)

  const coordinatorMandates = new BotCoordinatorMandateService(
    store,
    workbench,
    (deliveryId, reason) => {
      // Flip any saved offline team pending reports referencing this downstream delivery to `review` atomically (FR-04.2)
      for (const row of store.extensionRows('teamPendingReport')) {
        if (row.status === 'saved' && (row.deliveryId === deliveryId || (row.payload as Record<string, unknown> | undefined)?.deliveryId === deliveryId)) {
          store.writeExtension('teamPendingReport', String(row.id), {
            ...row,
            status: 'review',
            reviewReason: reason,
            updatedAt: new Date().toISOString(),
          })
        }
      }
    },
    {
      queue,
      verifiers,
      childDispatcher: async ({ coordinator, child }) => {
        if (!child.deliveryId) {
          throw new WorkbenchError('CONFLICT', `子仓 ${child.projectId} 尚未绑定交付任务。`, 409)
        }
        const out = await mandates.issue(child.deliveryId, {
          requestId: `coord_${coordinator.id.slice(0, 12)}_${child.projectId.slice(0, 12)}_r${child.usedRounds}`,
          readPaths: child.allowedPaths,
          forbiddenDirs: [],
          writePaths: child.allowedPaths,
          requiredVerifierIds: child.requiredVerifiers,
          optionalVerifierIds: [],
          budget: {
            maxRounds: child.budget.maxRounds,
            verifierTimeoutMs: 10 * 60 * 1000,
            maxActiveDurationMs: child.budget.maxActiveDurationMs,
            sameErrorThreshold: 3,
          },
          acknowledgeExistingChanges: false,
          autoReview: { enabled: false },
          triageSource: null,
        })
        return { mandateId: out.mandate.id }
      },
    },
  )
  mandates.setOnMandateSettled(async (mandate, cycle, frozenOid) => {
    await coordinatorMandates.syncFromChildMandate(mandate, cycle, frozenOid)
  })

  const memoryFacts = new BotMemoryFactsService(store, () => bus.emit('directory'))
  botsAdmin.setMemoryFacts(memoryFacts)
  botRounds.setMemoryFacts(memoryFacts)

  const queuedNotes = new BotQueuedNotesService(store, () => bus.emit('directory'))
  mandates.setQueuedNotes(queuedNotes)
  botRounds.setQueuedNotes(queuedNotes)

  const watchers = new BotWatcherService(
    store,
    {
      isConversationBusy: convId => botRounds.isConversationBusy(convId),
      hasPendingAutoContinue: convId => queuedNotes.hasPendingAutoContinue(convId),
      validateConversationIsSingleChat: (convId) => {
        const { catalog, conversations } = bots.catalog()
        const conv = conversations.find(c => String(c.id) === convId)
        if (!conv || conv.archived === true) {
          return { ok: false, reason: '目标会话不存在或已归档，禁止绑定会话跟进（Heartbeat）。' }
        }
        const ownerId = String(conv.ownerId)
        const isChannel = catalog.channels.some(ch => String(ch.id) === ownerId)
        if (isChannel) {
          return { ok: false, reason: 'Heartbeat 严禁绑定频道多人群聊，仅允许绑定存量普通单聊会话。' }
        }
        const assistant = catalog.assistants.find(a => String(a.id) === ownerId)
        if (!assistant || assistant.archived === true) {
          return { ok: false, reason: '所属助手不存在或已归档。' }
        }
        const fullConv = store.extensionById('botConversation', convId)
        const checkout = fullConv?.checkout && typeof fullConv.checkout === 'object' ? fullConv.checkout as Record<string, unknown> : null
        return {
          ok: true,
          assistantId: ownerId,
          projectId: typeof checkout?.projectId === 'string' ? checkout.projectId : null,
        }
      },
      validateMrBound: (deliveryId) => {
        try {
          const { binding } = triage.getForDelivery(deliveryId)
          if (!binding || binding.status !== 'active') {
            return { ok: false, reason: '目标交付任务未绑定活跃 MR 或鉴权已失效。' }
          }
          const { task, scope } = delivery.getTaskRecord(deliveryId)
          return { ok: true, projectId: scope.implement.projectId, specId: task.source.specId, mrKey: binding.mrKey }
        } catch {
          return { ok: false, reason: '目标交付任务不存在或 MR 未绑定。' }
        }
      },
      onChanged: () => bus.emit('directory'),
    },
    l1Drafts,
  )
  botsAdmin.setLifecycleEventHook((evt) => {
    if (evt.kind === 'assistant_archived' || evt.kind === 'assistant_deleted') {
      watchers.closeByTarget({ assistantId: evt.id, reason: evt.kind })
    } else if (evt.kind === 'conversation_archived') {
      watchers.closeByTarget({ conversationId: evt.id, reason: evt.kind })
    }
  })

  const cognitiveReviews = new BotCognitiveReviewService(store, {
    isStalled: () => health.snapshot().status === 'stalled',
    isL1DraftPending: (draftId) => {
      try {
        const d = l1Drafts.get(draftId)
        return d.status === 'pendingReview'
          ? { ok: true }
          : { ok: false, reason: `L1-Draft 已处于 ${d.status} 状态。` }
      } catch {
        return { ok: false, reason: '找不到有效的 L1-Draft 草稿。' }
      }
    },
    onChanged: () => bus.emit('directory'),
  })

  const baselineMetrics = new BotBaselineMetricsService(store)
  const botSearch = new BotSearchService(store, bots)
  const overview = new BotOverviewService(
    store, bots, delivery, mandates, queue, triage, l1Drafts, coordinatorMandates,
    watchers, cognitiveReviews, memoryFacts, queuedNotes,
  )
  const runActivity = new LocalRunActivities(workbench)
  const views = new WorkbenchViews()
  const dshNotificationId = newId()

  const app = express()
  app.disable('x-powered-by')
  app.enable('case sensitive routing')
  app.enable('strict routing')
  const server = createServer(app)

  let session: SessionInfo | undefined
  let closing = false
  const desktopFlushes = new Map<string, { editorId: string, ok: boolean, at: number }>()
  let observation = 0
  let projection: ReturnType<SpecReadModel['refresh']> | undefined
  let globalJobPreview: { revision: number, value: ReturnType<typeof loadJobPreview> } | undefined
  let lastExternal: { revision: number, version: string } | undefined

  function allPendingJobs() {
    const revision = store.revision()
    if (globalJobPreview?.revision !== revision) {
      globalJobPreview = { revision, value: loadJobPreview(store, {}) }
    }
    return globalJobPreview.value
  }

  function sessionView(authorization: string | undefined) {
    if (session && sameSecret(authorization, `Bearer ${session.token}`)) {
      return { kind: 'owner' as const, readOnly: false }
    }
    return views.describe(authorization)
  }

  function publishedSession() {
    return sessionInfo.safeParse(parseJson(readLocal(sessionPath, 16 * 1024, { privateFile: true })))
  }

  function assertActive() {
    store.assertCurrent()
    try {
      const stored = publishedSession()
      if (
        session &&
        stored.success &&
        stored.data.instanceId === session.instanceId &&
        stored.data.databaseId === session.databaseId &&
        stored.data.dataDir === session.dataDir &&
        stored.data.version === session.version &&
        stored.data.pid === session.pid &&
        stored.data.origin === session.origin &&
        sameSecret(stored.data.token, session.token)
      ) {
        return
      }
    } catch (cause) {
      if (!missing(cause) && !(cause instanceof WorkbenchError)) throw cause
    }
    throw new WorkbenchError('RECOVERY_REQUIRED', '工作台服务身份已发生变化，请重新连接。', 409)
  }

  function activeStream(authorization: string | undefined, localOnly = false) {
    if (closing) return false
    const view = sessionView(authorization)
    if (!view || (localOnly && view.kind === 'dsh' && view.readOnly)) return false
    try { assertActive() } catch { return false }
    return true
  }

  function sourceState() {
    const revision = store.revision()
    if (lastExternal?.revision !== revision) {
      lastExternal = { revision, version: sha256(JSON.stringify(external.list())) }
    }
    return {
      revision,
      changeSequence: bus.sequence,
      sourceVersions: {},
      jobsVersion: allPendingJobs().version,
      activityVersions: runActivity.versions(),
      externalVersion: lastExternal.version,
      readBasis: 'recorded' as const,
      verification: (projection ? 'current' : 'pending') as 'current' | 'pending',
      projectionObservationId: observation || null,
      projectionRevision: projection?.revision ?? null,
      projectionVersion: projection?.version ?? null,
      readAt: projection?.readAt ?? new Date().toISOString(),
      runtimeHealth: health.snapshot(),
    }
  }

  function localRead(read: (request: Request, signal: AbortSignal) => Promise<unknown>): express.RequestHandler {
    return (request, response, next) => {
      const cancel = new AbortController()
      response.once('close', () => cancel.abort())
      void read(request, cancel.signal).then(value => {
        if (cancel.signal.aborted) return
        assertActive()
        if (Buffer.isBuffer(value)) {
          response.set('Content-Disposition', 'attachment').type('application/octet-stream').send(value)
        } else response.json(value)
      }).catch(cause => { if (!cancel.signal.aborted) next(cause) })
    }
  }

  const ctx: ServerContext = {
    buildVersion: build.version,
    store,
    repositories,
    agentRuntimes,
    workbench,
    specReads,
    wiki,
    forgeReads,
    drafts,
    external,
    bots,
    botsAdmin,
    botRounds,
    delivery,
    verifiers,
    queue,
    mandates,
    triage,
    l1Drafts,
    coordinatorMandates,
    baselineMetrics,
    watchers,
    queuedNotes,
    cognitiveReviews,
    memoryFacts,
    botSearch,
    overview,
    teamBridge,
    runActivity,
    views,
    bus,
    capabilities,
    health,
    dshNotificationId,
    desktopFlushes,
    getSession: () => session,
    isClosing: () => closing,
    sessionView,
    assertActive,
    activeStream,
    sourceState,
    allPendingJobs,
    refreshProjection: () => {
      projection = specReads.refresh()
      observation += 1
      return observation
    },
    localRead,
  }

  const realtime = new RealtimeHub(ctx, options.realtime)
  const previews = new PrototypePreview()
  const progressPilot = new ProgressPilot(ctx, options.progressPilot?.enabled ?? process.env.YSS_WORKBENCH_PROGRESS_PILOT === '1',
    options.progressPilot?.generator)
  lifetime.add('prototype-previews', () => previews.close())

  // Middleware & domain routers
  app.use(securityAndOriginMiddleware(ctx))
  registerPublicChallengeRoute(app, ctx)
  app.use('/api', apiAuthGateMiddleware(ctx))
  app.use('/api', ...apiJsonAndActiveMiddleware(ctx))

  registerViewRoutes(app, ctx)
  registerProjectAndSpecRoutes(app, ctx, previews)
  registerProgressPilotRoutes(app, ctx, progressPilot)
  registerTeamRoutes(app, ctx)
  registerWikiAndForgeRoutes(app, ctx)
  registerBotAndDeliveryRoutes(app, ctx)
  registerMandateAndQueueRoutes(app, ctx)
  registerAutonomyPhase2Routes(app, ctx)
  registerBotIterationRoutes(app, ctx)
  registerSystemAndJobRoutes(app, ctx, engineering)
  realtime.mountHttpRoutes(app)

  app.use('/api', (_request, _response, next) => {
    next(new WorkbenchError('NOT_IMPLEMENTED', '此工作台接口尚未迁移。', 501))
  })
  app.use(express.static(assetDir, { fallthrough: false, dotfiles: 'deny', redirect: false }))
  app.use((cause: unknown, _request: Request, response: Response, _next: express.NextFunction) => {
    if (response.headersSent) return response.end()
    const fault = cause as { type?: string, status?: number }
    const error = fault?.type === 'entity.parse.failed'
      ? new WorkbenchError('INVALID_INPUT', '工作台请求的 JSON 无效。')
      : fault?.status === 413
        ? new WorkbenchError('INVALID_INPUT', '工作台请求超出大小限制。', 413)
        : fault?.status === 404
          ? new WorkbenchError('NOT_FOUND', '资源不存在。', 404)
          : cause
    const result = errorBody(error)
    response.status(result.status).json(result.value)
  })
  realtime.attachUpgrade(server)

  try {
    engineering.startupReconcile()
    botRounds.startupReconcile()
    await delivery.startupReconcile()
    queue.startupReconcile()
    mandates.startupReconcile()
    watchers.startupReconcile()
    cognitiveReviews.startupReconcile()

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    lifetime.add('http-server', async () => {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    })

    const activeSession: SessionInfo = {
      protocolVersion,
      runtime: 'node',
      version: build.version,
      pid: process.pid,
      dataDir: store.directory,
      databaseId: store.databaseId,
      instanceId: newId(),
      origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      token: randomBytes(32).toString('hex'),
    }
    session = activeSession
    store.assertCurrent()
    publishPrivateFile(sessionPath, JSON.stringify(activeSession))
    // Ownership invariant (FR-08): only unlink the session file if it still belongs to this instanceId.
    lifetime.add('session-file', () => {
      try {
        store.assertCurrent()
        const stored = publishedSession()
        if (stored.success && stored.data.instanceId === activeSession.instanceId) {
          unlinkSync(sessionPath)
        }
      } catch (error) {
        if (!missing(error) && !(error instanceof WorkbenchError)) throw error
      }
    })

    // Register writer/executor teardown in LIFO order with timeout closure accounting (FR-08).
    const accountUnclosedWriters = () => {
      queue.startupReconcile()
      mandates.startupReconcile()
    }
    lifetime.add('writers', async () => {
      await Promise.all([delivery.close(), botRounds.close(), mandates.close(), engineering.close()])
    }, { onTimeout: accountUnclosedWriters })
    lifetime.add('mandates', async () => { await mandates.close() }, { onTimeout: accountUnclosedWriters })
    lifetime.add('queue', () => { queue.close() })
    lifetime.add('triage', () => { triage.close() })
    lifetime.add('watchers', () => { watchers.close() })
    lifetime.add('cognitive-reviews', () => { cognitiveReviews.close() })
    lifetime.add('coordinator-mandates', () => { coordinatorMandates.close() })
    lifetime.add('progress-pilot', () => progressPilot.close())
    lifetime.add('realtime', () => {
      realtime.close()
      bus.removeAllListeners()
    })

    triage.startPolling(true)
    health.start()
    lifetime.add('health-probe', () => { health.stop() })

    const watchStreams = setInterval(() => bus.emitVerify(), 15_000).unref()
    lifetime.add('verify-timer', () => { clearInterval(watchStreams) })
  } catch (error) {
    closing = true
    await lifetime.stop()
    throw error
  }

  async function close(): Promise<LifetimeStopResult> {
    if (closing) return lifetime.stop()
    closing = true
    bus.emit('directory')
    const result = await lifetime.stop()
    if (result.accountingFailed) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '工作台退出时未封闭写者落账失败，请核对数据目录与残留进程。', 500)
    }
    return result
  }

  return { session: session!, close, health, capabilities, bus }
}
