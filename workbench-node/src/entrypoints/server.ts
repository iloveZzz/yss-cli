import { preparePersonalMemoryUpgrade } from '../contexts/bot-cognition/index.js'
import { randomBytes } from 'node:crypto'
import { unlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import express, { type Request, type Response } from 'express'
import type { AsyncIoProbeOptions } from '../adapters/health/async-io-probe.js'
import type { AgentRuntimeRegistryOptions } from '../contexts/agent-runtime/index.js'
import { composeWorkbenchServices } from './composition.js'
import { HomeSummaryAggregator } from './home-summary.js'
import { loadJobPreview } from '../kernel/storage/job-preview.js'
import { missing, publishPrivateFile, readLocal } from '../kernel/app-paths.js'
import {
  isDefaultWorkbenchDataDir,
  registerActiveInstance,
  unregisterActiveInstance,
  type InstanceSourceKind,
} from '../kernel/instance-registry.js'
import {
  errorBody, protocolVersion, sameSecret, sessionFile, sha256, sessionInfo, type SessionInfo, WorkbenchError,
} from '../protocol.js'
import type { PlatformIdentity } from '../runtime/capability-policy.js'
import { ServiceLifetime, type LifetimeStopResult } from '../runtime/lifetime.js'
import { retireLocalRecords, SpecSyncService, type SpecReadModel } from '../contexts/spec-governance/index.js'
import { newId, parseJson, WorkbenchStore } from '../store.js'
import {
  apiAuthGateMiddleware, apiJsonAndActiveMiddleware, securityAndOriginMiddleware,
} from '../transport/http/auth-gate.js'
import type { ServerContext } from '../transport/http/context.js'
import { PrototypePreview } from '../transport/http/prototype-preview.js'
import { registerAutonomyPhase2Routes } from '../transport/http/routes/autonomy-phase2.js'
import { registerBotConversationalSetupRoutes } from '../transport/http/routes/bot-conversational-setup.js'
import { registerMatterRoutes } from '../transport/http/routes/bot-matters.js'
import { registerBotDelegationRoutes } from '../transport/http/routes/bot-delegation.js'
import { registerBotIterationRoutes } from '../transport/http/routes/bot-iteration.js'
import { registerBotAndDeliveryRoutes } from '../transport/http/routes/bots-deliveries.js'
import { registerBotMediaRoutes } from '../transport/http/routes/bot-media.js'
import { registerMandateAndQueueRoutes } from '../transport/http/routes/mandates-queue.js'
import { registerGuiControlRoutes } from '../transport/http/routes/gui-control.js'
import { registerPiRuntimeRoutes } from '../transport/http/routes/pi-runtime.js'
import { registerProjectAndSpecRoutes } from '../transport/http/routes/projects-specs.js'
import { registerChannelHomeRoutes } from '../transport/http/routes/channel-home.js'
import { registerOpenUiSettingsRoutes } from '../transport/http/routes/openui-settings.js'
import { registerBotTraceDiagnosisRoutes } from '../transport/http/routes/bot-trace-diagnosis.js'
import { detectCompatibleStandaloneDriver } from '../contexts/execution-sandbox/index.js'
import { DesktopExtensions } from '../runtime/desktop-extensions/manager.js'
import { registerDesktopExtensions } from '../transport/http/routes/desktop-extensions.js'
import { registerDesktopService, type DesktopOwner } from '../transport/http/routes/desktop-service.js'
import { terminalJobStatus } from '../kernel/storage/history.js'
import { registerSystemAndJobRoutes } from '../transport/http/routes/system-jobs.js'
import { registerMobileRoutes } from '../transport/http/routes/mobile.js'
import { startLocalRechecks } from './local-recheck-worker.js'
import { registerBoardExecution } from '../transport/http/routes/board-execution.js'
import { registerBoardExperience } from '../transport/http/routes/board-experience.js'
import { registerBoardProgress } from '../transport/http/routes/board-progress.js'
import { registerAcceptanceBoard } from '../transport/http/routes/acceptance-board.js'
import { registerTeamRoutes } from '../transport/http/routes/team.js'
import { registerPublicChallengeRoute, registerViewRoutes } from '../transport/http/routes/views.js'
import { registerWikiAndForgeRoutes } from '../transport/http/routes/wiki-forge.js'
import { MobileTunnelBridge } from '../transport/mobile/mobile-bridge.js'
import { MobilePushDispatcher } from '../transport/mobile/mobile-push-dispatcher.js'
import { RealtimeHub, type RealtimeHubOptions } from '../transport/realtime/hub.js'

const build = createRequire(import.meta.url)('../../package.json') as { version: string }

export interface StartServerOptions {
  readonly platform?: PlatformIdentity
  readonly healthProbe?: AsyncIoProbeOptions
  readonly realtime?: RealtimeHubOptions
  readonly agentRuntimes?: AgentRuntimeRegistryOptions
  readonly cleanupTimeoutMs?: number
  readonly sourceKind?: InstanceSourceKind
  readonly hostMode?: 'desktop' | 'daemon'
  readonly desktopOwner?: DesktopOwner
}

export async function startServer(
  dataDir: string,
  assetDir: string,
  port: number,
  initialize: boolean,
  expectedId?: string,
  options: StartServerOptions = {},
) {
  readLocal(join(assetDir, 'index.html'), 1024 * 1024)

  const lifetime = new ServiceLifetime(options.cleanupTimeoutMs)
  const store = WorkbenchStore.open(dataDir, initialize, expectedId, true)
  let archive
  try {
    archive = await preparePersonalMemoryUpgrade(store, build.version)
    store.completeSchemaUpgrade()
  } catch (error) {
    store.close()
    throw error
  }
  lifetime.add('store', () => { store.close() })

  const services = composeWorkbenchServices(store, {
    platform: options.platform,
    healthProbe: options.healthProbe,
    agentRuntimes: options.agentRuntimes,
  })
  const {
    bus, unitOfWork, capabilities, health, specReads, external, runActivity, views,
    botsAdmin, engineering, botRounds, botDelegation, delivery, queue, mandates, triage, watchers,
    cognitiveReviews, handoff, memoryEvolution, structuredInputs, setupGuide, coordinatorMandates,
    piManager, mobileControl,
  } = services
  mobileControl.setHostMode(options.hostMode ?? (options.sourceKind === 'desktop' ? 'desktop' : 'daemon'))
  lifetime.add('unit-of-work', () => { unitOfWork.close() })

  try {
    await services.migratePersonalMemory(archive)
    await services.conversationalSetup.migrateSkillCompositions()
  } catch (error) {
    unitOfWork.close()
    store.close()
    throw error
  }
  if (options.sourceKind === 'desktop' && process.platform === 'darwin' && process.arch === 'arm64') {
    try {
      const close = services.botSearch.attachDesktop(store.directory, undefined, async pid => {
        const team = services.teamBridge.team
        const ids = services.deliveryRepo.teamIdsForProject(pid)
        const identity = team.memoryIdentity()
        let account = ''
        if (ids.length) {
          const access = await team.projects()
          if (access.freshness !== 'online' || access.value.delegatedBy || !access.value.accountId ||
              team.memoryIdentity() !== identity || services.deliveryRepo.teamIdsForProject(pid).join() !== ids.join() ||
              !ids.every(id => access.value.items.some(item => item.id === id && item.permissions.includes('view'))))
            throw new Error('Project unavailable')
          account = access.value.accountId
        }
        return JSON.stringify([store.databaseId,identity,account,ids])
      })
      lifetime.add('claude-mem', close)
    } catch { console.warn('无法读取本机增强检索设置，已保留原搜索。') }
  }
  const sessionPath = join(store.directory, sessionFile)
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
  const homeSummaryAggregator = new HomeSummaryAggregator()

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
    const mobilePrincipal = mobileControl.resolveTunnelPrincipal(authorization)
    if (mobilePrincipal) {
      return { kind: 'mobile' as const, readOnly: false as const, ...mobilePrincipal }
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

  const specSync = new SpecSyncService(services.workbench, specReads,
    () => !closing && health.snapshot().status !== 'stalled',
    () => {
      try { return services.teamBridge.team.memoryIdentity() } catch { return undefined }
    },
    projectId => services.deliveryRepo.teamIdsForProject(projectId),
    projectId => {
      if (projectId) {
        observation++
        projection = undefined
        homeSummaryAggregator.invalidate()
        bus.emit('directory', { aggregateId: 'spec-sync', projectId })
      } else {
        bus.emit('preference', { aggregateId: 'spec-sync' })
      }
    })

  function sourceState(authorization?: string) {
    const view = sessionView(authorization)
    const local = view?.kind === 'owner' || (view?.kind === 'local' && !view.specId && !view.jobId && !view.readOnly)
    const revision = store.revision()
    if (lastExternal?.revision !== revision) {
      lastExternal = { revision, version: sha256(JSON.stringify(external.list())) }
    }
    return {
      revision,
      changeSequence: bus.sequence,
      sourceVersions: {},
      ...(local ? {
        specVersions: specSync.specVersions,
        specSyncSequence: specSync.sequence,
        specProjectVersions: specSync.projectVersions,
      } : {}),
      jobsVersion: allPendingJobs().version,
      activityVersions: runActivity.versions(),
      externalVersion: lastExternal.version,
      readBasis: 'recorded' as const,
      verification: (observation ? 'current' : 'pending') as 'current' | 'pending',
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
    ...services,
    dshNotificationId,
    desktopFlushes,
    getSession: () => session,
    isClosing: () => closing,
    sessionView,
    assertActive,
    activeStream,
    sourceState,
    specSync,
    observationId: () => observation,
    allPendingJobs,
    homeSummary: (projectId, view, fresh = false, options) => homeSummaryAggregator.read(ctx, projectId, view, fresh, options),
    refreshProjection: () => {
      projection = specReads.refresh()
      homeSummaryAggregator.invalidate()
      observation += 1
      bus.emit('directory', { aggregateId: 'projection' })
      return observation
    },
    localRead,
  }

  const realtime = new RealtimeHub(ctx, options.realtime)
  const mobilePush = new MobilePushDispatcher(mobileControl)
  const mobileBridge = new MobileTunnelBridge(ctx, mobilePush)
  const previews = new PrototypePreview()
  lifetime.add('prototype-previews', () => previews.close())
  lifetime.add('gui-control', () => services.guiControl.shutdownAllActiveRounds())

  app.use(securityAndOriginMiddleware(ctx))
  registerPublicChallengeRoute(app, ctx)
  app.use('/api', apiAuthGateMiddleware(ctx))
  app.use('/api', ...apiJsonAndActiveMiddleware(ctx))

  let extensions: DesktopExtensions | undefined
  if (options.sourceKind === 'desktop' && process.platform === 'darwin' && process.arch === 'arm64') {
    extensions = new DesktopExtensions(store.directory, store.databaseId, build.version, {
      external: detectCompatibleStandaloneDriver,
      memory: root => services.botSearch.setMemoryRuntime(root),
      driver: binary => services.guiControl.setManagedCuaDriver(binary),
      busy: () => services.guiControl.isCuaDriverBusy(),
    })
    lifetime.add('desktop-extensions', () => extensions!.close())
    await extensions.restore()
  }
  registerDesktopExtensions(app, ctx, extensions)
  registerViewRoutes(app, ctx)
  registerProjectAndSpecRoutes(app, ctx, previews)
  registerChannelHomeRoutes(app, ctx, engineering)
  registerOpenUiSettingsRoutes(app, ctx)
  registerBotTraceDiagnosisRoutes(app, ctx)
  registerTeamRoutes(app, ctx)
  const board=registerAcceptanceBoard(app, ctx)
  registerBoardExecution(app,ctx)
  const experience=registerBoardExperience(app,ctx,board.reserved)
  registerBoardProgress(app, ctx, board.reserved, experience.beforeConfirm)
  lifetime.add('board-experience',experience.close,{timeoutMs:16000})
  lifetime.add('acceptance-board',board.close)
  registerWikiAndForgeRoutes(app, ctx)
  registerBotAndDeliveryRoutes(app, ctx,board.prepare)
  registerBotDelegationRoutes(app, ctx)
  registerMatterRoutes(app, ctx)
  registerBotMediaRoutes(app, ctx)
  registerMandateAndQueueRoutes(app, ctx)
  registerAutonomyPhase2Routes(app, ctx)
  registerBotIterationRoutes(app, ctx)
  registerBotConversationalSetupRoutes(app, ctx, engineering)
  registerGuiControlRoutes(app, ctx)
  registerPiRuntimeRoutes(app, ctx)
  registerMobileRoutes(app, ctx, mobilePush)
  if (options.desktopOwner && options.sourceKind === 'desktop') {
    const verifyStop = registerDesktopService(app, ctx, options.desktopOwner, async impact => {
      const jobs = new Set(impact.tasks.map(item => item.jobId))
      const cards = new Set(impact.tasks.filter(item => item.kind === 'card').map(item => item.id))
      const devices = new Set(impact.devices.map(item => item.id))
      store.restrictForShutdown((kind, id, payload) => {
        if (kind === 'job') return jobs.has(id) || terminalJobStatus(String(payload.status))
        if (kind === 'mobilePairedDevice') return devices.has(id) || payload.status !== 'active'
        if (kind === 'botStructuredInput') return cards.has(id) || payload.status !== 'pending'
        return true
      })
      return (await close()).ok
    })
    lifetime.add('desktop-stop-results', verifyStop)
  }
  registerSystemAndJobRoutes(app, ctx, engineering)
  realtime.mountHttpRoutes(app)

  app.use('/api', (_request, _response, next) => {
    next(new WorkbenchError('NOT_IMPLEMENTED', '此工作台接口尚未迁移。', 501))
  })
  app.use(express.static(assetDir, { fallthrough: false, dotfiles: 'deny', redirect: false }))
  app.use((cause: unknown, request: Request, response: Response, _next: express.NextFunction) => {
    if (response.headersSent) return response.end()
    const fault = cause as { type?: string, status?: number }
    const rejectedBotRun = request.path === '/api/bot-cli/run' && cause instanceof WorkbenchError
      && cause.context?.receiptState === 'notAccepted'
    const error = fault?.type === 'entity.parse.failed'
      ? new WorkbenchError('INVALID_INPUT', '工作台请求的 JSON 无效。')
      : fault?.status === 413
        ? new WorkbenchError('INVALID_INPUT', '工作台请求超出大小限制。', 413)
        : fault?.status === 404 && !rejectedBotRun
          ? new WorkbenchError('NOT_FOUND', '资源不存在。', 404)
          : cause
    const result = errorBody(error)
    response.status(result.status).json(result.value)
  })
  realtime.attachUpgrade(server)

  try {
    botsAdmin.initializeAvatars()
    engineering.startupReconcile()
    void engineering.ensureBundleCatalog().catch(() => {})
    botRounds.startupReconcile()
    botDelegation.startupReconcile()
    await delivery.startupReconcile()
    queue.startupReconcile()
    coordinatorMandates.startupReconcile()
    watchers.startupReconcile()
    cognitiveReviews.startupReconcile()
    handoff.startupReconcile()
    memoryEvolution.startupReconcile()
    structuredInputs.startupReconcile()
    setupGuide.startupReconcile()
    piManager.startupReconcile()
    // Disposal is explicitly enabled by the local owner. Team-bound evidence requires its
    // own authority and must never be removed by a local upgrade flag.
    if (process.env.YSS_WORKBENCH_RETIRE_SPEC_RECORDS === '1') {
      retireLocalRecords(ctx.workbench.store, id =>
        ctx.deliveryRepo.teamIdsForProject(id).length === 0 && ctx.workbench.projectDirectoryStatus(id).available)
    }
    await unitOfWork.replayPendingOutbox()

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    lifetime.add('http-server', async () => {
      await new Promise<void>((resolve, reject) => {
        // Chromium can retain speculative sockets with no HTTP request. The
        // writers and realtime streams have already drained by this point.
        const cutoff = options.desktopOwner ? setTimeout(() => server.closeAllConnections(), 750) : undefined
        server.close(error => {
          clearTimeout(cutoff)
          if (error) reject(error)
          else resolve()
        })
      })
    })

    const boundPort = (server.address() as AddressInfo).port
    services.guiControl.setSelfWorkbenchPort(boundPort)
    const activeSession: SessionInfo = {
      protocolVersion,
      runtime: 'node',
      version: build.version,
      pid: process.pid,
      dataDir: store.directory,
      databaseId: store.databaseId,
      instanceId: newId(),
      origin: `http://127.0.0.1:${boundPort}`,
      token: randomBytes(32).toString('hex'),
    }
    session = activeSession
    store.assertCurrent()
    publishPrivateFile(sessionPath, JSON.stringify(activeSession))
    const startedAt = new Date().toISOString()
    registerActiveInstance({
      schemaVersion: 1,
      dataDir: store.directory,
      databaseId: store.databaseId,
      instanceId: activeSession.instanceId,
      pid: activeSession.pid,
      port: boundPort,
      startedAt,
      isDefault: isDefaultWorkbenchDataDir(store.directory),
      sourceKind: options.sourceKind ?? 'manual',
    })
    lifetime.add('instance-registry', () => {
      unregisterActiveInstance(store.directory, activeSession.instanceId)
    })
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

    // Register realtime/bus teardown BEFORE writers/queue so LIFO shutdown drains writers & async outbox
    // while domain subscribers are still active, then tears down bus listeners before store.close().
    lifetime.add('realtime', async () => {
      await unitOfWork.drainPendingSettlements()
      realtime.close()
      bus.removeAllListeners()
      unitOfWork.close()
    })

    const accountUnclosedWriters = () => {
      queue.startupReconcile()
    }
    lifetime.add('writers', async () => {
      await Promise.all([delivery.close(), botRounds.close(), mandates.close(), engineering.close(), setupGuide.close()])
    }, { onTimeout: accountUnclosedWriters })
    lifetime.add('queue', () => { queue.close() })
    lifetime.add('bot-delegation', () => { botDelegation.close() })
    lifetime.add('triage', () => { triage.close() })
    lifetime.add('watchers', () => { watchers.close() })
    lifetime.add('cognitive-reviews', () => { cognitiveReviews.close() })
    lifetime.add('handoff', () => { handoff.close() })
    lifetime.add('memory-evolution', () => { memoryEvolution.close() })
    lifetime.add('coordinator-mandates', () => { coordinatorMandates.close() })
    lifetime.add('trace-diagnosis', () => ctx.traceDiagnosis.close())
    lifetime.add('pi-manager', () => { piManager.close() })

    health.start()
    lifetime.add('health-probe', () => { health.stop() })
    lifetime.add('automation', () => services.automation.close())
    await services.automation.start()
    await mobileBridge.start()
    lifetime.add('mobile-bridge', () => mobileBridge.close())

    const watchStreams = setInterval(() => bus.emitVerify(), 15_000).unref()
    lifetime.add('verify-timer', () => { clearInterval(watchStreams) })

    lifetime.add('spec-sync', () => specSync.stop())
    specSync.start()
    if (process.platform==='darwin') {
      const closeRechecks=startLocalRechecks(ctx,activeSession,experience.preparing)
      lifetime.add('local-rechecks',closeRechecks,{timeoutMs:16000})
    }
  } catch (error) {
    closing = true
    await lifetime.stop()
    throw error
  }

  async function close(): Promise<LifetimeStopResult> {
    if (closing) return lifetime.stop()
    closing = true
    bus.emit('directory', { aggregateId: 'server' })
    const result = await lifetime.stop()
    if (result.accountingFailed) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '工作台退出时未封闭写者落账失败，请核对数据目录与残留进程。', 500)
    }
    return result
  }

  return { session: session!, close, health, capabilities, bus, unitOfWork }
}
