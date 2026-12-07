import { randomBytes } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { unlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import express, { type Request, type Response } from 'express'
import { WebSocketServer, type WebSocket } from 'ws'
import { z } from 'zod'
import { BotDeliveryService } from './bot-delivery.js'
import { BotMandateService } from './bot-mandate.js'
import { probeDsh } from './dsh-acp.js'
import { WorkbenchViews } from './dsh-views.js'
import { ForgeReads } from './forge-reads.js'
import { historicalJob, receiptHistory, recordedJob, terminalJobStatus } from './history.js'
import { bindHome, importHome, listHomes } from './home-maps.js'
import { loadJobPreview, setJobVisibility } from './job-preview.js'
import { jobCursor, localActivities, localActivity, readJob } from './local-activities.js'
import { confirmationDiff, currentArtifactFile, findConfirmation, historicalArtifactFile, manifest, saveSnapshot,
  type CapturedFile } from './local-artifacts.js'
import { BotRoundsService } from './local-bot-rounds.js'
import { LocalBotsAdmin } from './local-bots-admin.js'
import { LocalBots } from './local-bots.js'
import { LocalDrafts } from './local-drafts.js'
import { LocalExternal } from './local-external.js'
import { localAdoptedSource, localIssueMatch, localIssueRound } from './local-issue-lifecycle.js'
import { localHistory, localLifecycle } from './local-records.js'
import { LocalRunActivities } from './local-run-activities.js'
import { localSystem } from './local-settings.js'
import { missing, publishPrivateFile, readLocal } from './paths.js'
import { probePi } from './pi-runtime.js'
import { discoverProjectSpecs, readProjectSummary } from './project-reads.js'
import {
  digest, errorBody, identifier, opaqueId, protocolVersion, proveSession, sameSecret, sessionFile, sha256,
  sessionInfo, type SessionInfo, WorkbenchError,
} from './protocol.js'
import { issueSources, mergeRequestSources, saveMergeRequestSources } from './repository-sources.js'
import { ScopedVerifierService } from './scoped-verifier.js'
import { dshDraftLinks, dshProposal, specCheckout, specEdit, specReview, validDshSessionId } from './spec-edit.js'
import { SpecReadModel } from './spec-reads.js'
import { newId, parseJson, WorkbenchStore } from './store.js'
import { UnifiedQueueService } from './unified-queue.js'
import { wikiReaderLayout, WorkbenchWiki } from './wiki.js'
import { getRoot, Workbench } from './workbench.js'

const build = createRequire(import.meta.url)('../package.json') as { version: string }

const policy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:", "img-src 'self' data: blob:", "connect-src 'self'",
  "worker-src 'self' blob:", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'self'",
].join('; ')

export async function startServer(dataDir: string, assetDir: string, port: number, initialize: boolean, expectedId?: string) {
  // Resolve required assets before taking directory ownership.
  readLocal(join(assetDir, 'index.html'), 1024 * 1024)
  const store = WorkbenchStore.open(dataDir, initialize, expectedId)
  const path = join(store.directory, sessionFile)
  const workbench = new Workbench(store)
  const specReads = new SpecReadModel(workbench)
  const wiki = new WorkbenchWiki(workbench)
  const forgeReads = new ForgeReads(store)
  const drafts = new LocalDrafts(workbench)
  const external = new LocalExternal(workbench)
  const changes = new EventEmitter().setMaxListeners(0)
  let botRounds: BotRoundsService
  let delivery: BotDeliveryService
  const bots = new LocalBots(workbench, (convId, reqId) => botRounds.isPendingRequest(convId, reqId))
  const botsAdmin = new LocalBotsAdmin(workbench, bots)
  botRounds = new BotRoundsService(
    workbench,
    bots,
    botsAdmin,
    () => changes.emit('change'),
    jobId => delivery.cancelJob(jobId),
  )
  delivery = new BotDeliveryService(workbench, () => changes.emit('change'))
  const verifiers = new ScopedVerifierService(workbench)
  let mandates: BotMandateService
  const queue = new UnifiedQueueService(
    store,
    () => changes.emit('change'),
    item => mandates.syncFromQueueItem(item),
  )
  mandates = new BotMandateService(workbench, delivery, verifiers, queue, () => changes.emit('change'))
  const runActivity = new LocalRunActivities(workbench)
  const views = new WorkbenchViews()
  const dshNotificationId = newId()
  const app = express()
  app.disable('x-powered-by')
  app.enable('case sensitive routing')
  app.enable('strict routing')
  const server = createServer(app)
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 })
  let session: SessionInfo
  let closing = false
  const subscribers = new Set<Response>()
  const jobStreams = new Set<Response>()
  const sockets = new Set<WebSocket>()
  const desktopFlushes = new Map<string, { editorId: string, ok: boolean, at: number }>()
  let changeSequence = 0
  let observation = 0
  let projection: ReturnType<SpecReadModel['refresh']> | undefined
  changes.on('change', () => { changeSequence++ })
  let globalJobPreview: { revision: number, value: ReturnType<typeof loadJobPreview> } | undefined
  let lastExternal: { revision: number, version: string } | undefined

  function allPendingJobs() {
    const revision = store.revision()
    if (globalJobPreview?.revision !== revision) {
      globalJobPreview = { revision, value: loadJobPreview(store, {}) }
    }
    return globalJobPreview.value
  }

  function sessionView(authorization: string | undefined): { kind: 'owner' | 'local' | 'dsh', readOnly: boolean } | undefined {
    if (sameSecret(authorization, `Bearer ${session.token}`)) return { kind: 'owner', readOnly: false }
    return views.describe(authorization)
  }

  function publishedSession() {
    return sessionInfo.safeParse(parseJson(readLocal(path, 16 * 1024, { privateFile: true })))
  }

  function assertActive() {
    store.assertCurrent()
    try {
      const stored = publishedSession()
      if (stored.success && stored.data.instanceId === session.instanceId &&
          stored.data.databaseId === session.databaseId && stored.data.dataDir === session.dataDir &&
          stored.data.version === session.version && stored.data.pid === session.pid &&
          stored.data.origin === session.origin && sameSecret(stored.data.token, session.token)) return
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
      revision, changeSequence, sourceVersions: {},
      jobsVersion: allPendingJobs().version,
      activityVersions: runActivity.versions(), externalVersion: lastExternal.version,
      readBasis: 'recorded', verification: projection ? 'current' : 'pending',
      projectionObservationId: observation || null, projectionRevision: projection?.revision ?? null,
      projectionVersion: projection?.version ?? null, readAt: projection?.readAt ?? new Date().toISOString(),
    }
  }

  app.use((request, response, next) => {
    response.set({
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy': policy, 'X-Frame-Options': 'DENY',
    })
    if (!session || closing) return next(new WorkbenchError('UNAVAILABLE', '工作台服务正在准备或退出。', 503))
    const origin = request.get('origin')
    if (request.get('host') !== new URL(session.origin).host ||
        (origin !== undefined && origin !== session.origin) || request.get('sec-fetch-site') === 'cross-site') {
      return next(new WorkbenchError('FORBIDDEN', '请求来源无法核对。', 403))
    }
    next()
  })

  app.get('/api/desktop-challenge', (request, response) => {
    const challenge = digest.parse(request.query.challenge)
    assertActive()
    response.json({ proof: proveSession(session, challenge), instanceId: session.instanceId })
  })

  app.use('/api', (request, _response, next) => {
    const readOnly = request.method === 'GET' || request.method === 'HEAD'
    if (!readOnly && request.get('sec-fetch-site') && !request.get('origin')) {
      return next(new WorkbenchError('FORBIDDEN', '浏览器写入请求缺少来源。', 403))
    }
    if (['/local-view/open', '/dsh-view/open'].includes(request.path) && request.method === 'POST') {
      if (request.get('origin') === session.origin) return next()
      return next(new WorkbenchError('FORBIDDEN', '无法核对工作台链接的请求来源。', 403))
    }
    const view = sessionView(request.get('authorization'))
    if (view?.kind === 'owner') return next()
    if (!view) {
      return next(new WorkbenchError('SESSION_EXPIRED', '会话失效，请从工作台入口重新打开。', 401))
    }
    const ownerOnlyPath = /^\/(dsh-view\/(grant|take|close|notices|draft-links)|local-view\/(grant|take)|spec-review|dsh-proposal)$/.test(request.path)
    if (view.kind === 'local') {
      if (request.path !== '/desktop/overview' && !ownerOnlyPath) {
        return next()
      }
      return next(new WorkbenchError('FORBIDDEN', '此操作须从工作台的启动入口办理。', 403))
    }
    if (request.path === '/dsh-view/handoff' && request.method === 'POST') return next()
    if (!view.readOnly) {
      if (!ownerOnlyPath && !request.path.startsWith('/desktop/')) {
        return next()
      }
      return next(new WorkbenchError('FORBIDDEN', '此操作须从工作台的启动入口或桌面服务连接办理。', 403))
    }
    const readEndpoint = [
      '/snapshot', '/workbench/catalog', '/workbench/overview', '/projects', '/changes', '/source-state',
    ].includes(request.path) || /^\/specs\/[0-9a-f]{32}\/(detail|status|source|confirmations)$/.test(request.path)
    if (readOnly && (readEndpoint || request.path === '/dsh-view/runs')) return next()
    return next(new WorkbenchError('FORBIDDEN', '这个 DSH 候选会话仅供查阅。', 403))
  })

  app.use('/api', express.json({ limit: '256kb', strict: true }), (_request, _response, next) => {
    assertActive()
    next()
  })
  app.post('/api/dsh-view/grant', (request, response) => {
    const body = z.object({
      specId: opaqueId.optional(),
      jobId: opaqueId.optional(),
      notificationId: opaqueId.optional(),
      readOnly: z.boolean().optional(),
    }).strict().parse(request.body)
    if (body.jobId !== undefined) {
      if (body.specId !== undefined || body.notificationId !== dshNotificationId) {
        throw new WorkbenchError('INVALID_INPUT', '此作业通知已失效，请从工作台核对原作业。')
      }
      if (!store.extensionById('job', body.jobId)) {
        throw new WorkbenchError('INVALID_INPUT', '找不到此通知对应的作业。')
      }
    }
    if (body.specId !== undefined) workbench.spec(body.specId)
    const defaultReadOnly = !(process.platform === 'darwin' && process.arch === 'arm64')
    response.json(views.issueDsh(session.origin, body.specId ?? null, body.jobId ?? null, body.readOnly ?? defaultReadOnly))
  })
  app.post('/api/dsh-view/draft-links', (request, response) => {
    const revision = store.revision()
    try {
      response.json(dshDraftLinks(workbench, request.body))
    } finally {
      if (revision !== store.revision()) changes.emit('change')
    }
  })
  app.post('/api/dsh-view/notices', (request, response) => {
    const body = z.object({
      after: z.number().int().nonnegative().optional(),
      notificationId: opaqueId.optional(),
    }).strict().parse(request.body ?? {})
    const page = body.notificationId === dshNotificationId
      ? store.desktopNotificationPage(body.after ?? 0)
      : { items: [], nextAfter: store.desktopNotificationCursor(), hasMore: false }
    response.json({ ...page, notificationId: dshNotificationId })
  })
  app.post('/api/local-view/grant', (request, response) => response.json(views.issueLocal(request.body ?? {})))
  app.post('/api/local-view/open', (request, response) => response.json(views.open(request.body, 'local')))
  app.post('/api/dsh-view/open', (request, response) => response.json(views.open(request.body, 'dsh')))
  app.post('/api/dsh-view/take', (request, response, next) => {
    const { bridge } = z.object({ bridge: z.union([z.literal(''), opaqueId]) }).strict().parse(request.body)
    const cancel = new AbortController()
    response.once('close', () => cancel.abort())
    void views.takeWait(bridge, cancel.signal, 12_000).then(status => {
      if (cancel.signal.aborted) return
      assertActive()
      response.json(status)
    }).catch(cause => { if (!cancel.signal.aborted) next(cause) })
  })
  app.post('/api/dsh-view/close', (request, response) => {
    const { bridge } = z.object({ bridge: opaqueId }).strict().parse(request.body)
    response.json(views.close(bridge))
  })
  app.post('/api/dsh-view/handoff', (request, response) => response.json(
    views.handoff(request.get('authorization') ?? '', request.body, (id, sessionId) => {
      workbench.spec(id)
      if (sessionId && !validDshSessionId(sessionId, id)) {
        throw new WorkbenchError('INVALID_INPUT', 'DSH 原会话与 Spec 不匹配。')
      }
    }),
  ))
  app.get('/api/node-session', (_request, response) => {
    const { token: _credential, ...info } = session
    const capabilities = ['project-registration', 'spec-registration', 'spec-read', 'receipts', 'dsh-view']
    if (process.platform === 'darwin' && process.arch === 'arm64') {
      capabilities.push('spec-file-edit', 'dsh-review', 'dsh-proposal', 'bot-delivery', 'scoped-verifier', 'unified-queue', 'bot-mandate')
    }
    response.json({ ...info, capabilities })
  })
  app.post('/api/register', (request, response) => {
    const revision = store.revision()
    const result = workbench.register(request.body)
    if (revision !== store.revision()) changes.emit('change')
    response.json(result)
  })
  app.get('/api/projects', (_request, response) => {
    const items = workbench.catalog().projects.filter(project => project.active)
      .map(({ id, name, rootPath }) => ({ id, name, rootPath }))
    response.json({ items, total: items.length })
  })
  app.get('/api/projects/:id/directory-status', (request, response) => {
    response.json(workbench.projectDirectoryStatus(identifier.parse(request.params.id)))
  })
  app.get('/api/verifier/capability', localRead((request) =>
    verifiers.capability(request.query.refresh === '1')))
  app.get('/api/projects/:id/verifiers', (request, response) => {
    response.json(verifiers.listProjectVerifiers(request.params.id))
  })
  app.put('/api/projects/:id/verifiers', (request, response) => {
    const revision = store.revision()
    const result = verifiers.saveProjectVerifiers(request.params.id, request.body)
    if (revision !== store.revision()) changes.emit('change')
    response.json(result)
  })
  app.get('/api/verifiers/credentials/:id', (request, response) => {
    response.json(verifiers.getCredential(request.params.id))
  })
  app.get('/api/homes', (_request, response, next) => {
    void listHomes(store).then(value => {
      assertActive()
      response.json(value)
    }).catch(next)
  })
  app.post('/api/home/import', (request, response) => {
    const revision = store.revision()
    const value = importHome(store, request.body)
    if (revision !== store.revision()) changes.emit('change')
    response.json(value)
  })
  app.post('/api/home/bind', (request, response, next) => {
    void bindHome(workbench, request.body).then(value => {
      changes.emit('change')
      response.json(value)
    }).catch(next)
  })
  const wikiScope = (request: Request) => ({
    kind: z.enum(['projects', 'homes']).parse(request.params.scope) === 'projects' ? 'project' as const : 'home' as const,
    id: identifier.parse(request.params.id),
  })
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
  app.get('/api/merge-requests/sources', localRead((_request, signal) => mergeRequestSources(store, signal)))
  app.put('/api/merge-requests/sources', localRead(async (request, signal) => {
    const revision = store.revision()
    const sources = await saveMergeRequestSources(store, request.body, signal)
    if (store.revision() !== revision) changes.emit('change')
    return sources
  }))
  app.post('/api/merge-requests/page', localRead((request, signal) => forgeReads.mergePage(request.body, signal)))
  app.post('/api/merge-requests/detail', localRead((request, signal) => forgeReads.mergeDetail(request.body, signal)))
  app.get('/api/issues/sources', localRead((_request, signal) => issueSources(store, signal)))
  app.post('/api/issues/page', localRead((request, signal) => forgeReads.issuesPage(request.body, signal)))
  app.post('/api/issues/detail', localRead((request, signal) => forgeReads.issueDetail(request.body, signal)))
  app.post('/api/issues/lifecycle', localRead((request, signal) =>
    localIssueMatch(store, forgeReads, request.body, signal)))
  app.get('/api/external', (_request, response) => response.json(external.list()))
  app.get('/api/external/remotes/:id', localRead((request, signal) =>
    external.remotes(identifier.parse(request.params.id), signal)))
  app.post('/api/external', (request, response) => {
    const revision = store.revision()
    const link = external.add(request.body)
    if (revision !== store.revision()) changes.emit('change')
    response.json(link)
  })
  app.post('/api/external/refresh', localRead(async (request, signal) => {
    const revision = store.revision()
    const job = await external.refresh(request.body, signal)
    if (revision !== store.revision()) changes.emit('change')
    return job
  }))
  app.delete('/api/external/:id', (request, response) => {
    if (store.deleteExtension('externalLink', identifier.parse(request.params.id))) changes.emit('change')
    response.json({ deleted: true })
  })
  app.get('/api/projects/:id/summary', localRead((request, signal) =>
    readProjectSummary(workbench, identifier.parse(request.params.id), signal)))
  app.post('/api/discover', localRead((request, signal) => discoverProjectSpecs(workbench, request.body, signal)))
  app.get('/api/wiki/libraries', localRead((_request, signal) => wiki.libraries(signal)))
  app.get('/api/wiki/reader-layout', (_request, response) => {
    const saved = wikiReaderLayout.safeParse(store.extensionById('uiPreference', 'wikiReaderLayout'))
    response.json(saved.success ? saved.data : null)
  })
  app.put('/api/wiki/reader-layout', (request, response) => {
    const layout = wikiReaderLayout.parse(request.body)
    const saved = store.extensionById('uiPreference', 'wikiReaderLayout')
    if (saved?.directory !== layout.directory || saved?.references !== layout.references) {
      store.saveExtension('uiPreference', 'wikiReaderLayout', layout)
      changes.emit('change')
    }
    response.json(layout)
  })
  const wikiPath = '/api/:scope(homes|projects)/:id/wiki'
  app.post(wikiPath + '/catalog', localRead((request, signal) => wiki.catalog(wikiScope(request), request.body, signal)))
  app.post(wikiPath + '/open', localRead((request, signal) => wiki.open(wikiScope(request), request.body, signal)))
  app.post(wikiPath + '/original', localRead((request, signal) => wiki.original(wikiScope(request), request.body, signal)))
  app.get('/api/node-specs', (request, response) => {
    const query = z.object({ q: z.string().max(120).optional(), project: opaqueId.optional() }).strict().parse(request.query)
    const keyword = (query.q || '').toLowerCase()
    const catalog = workbench.catalog()
    const projects = new Map(catalog.projects.filter(item => item.active).map(item => [item.id, item]))
    const matches = catalog.specs.filter(record =>
      record.active && projects.has(record.projectId) &&
      (!query.project || query.project === record.projectId) &&
      (!keyword || [record.title, record.sourcePath].some(value => String(value).toLowerCase().includes(keyword))))
    const items = matches.slice(0, 50).map(record => {
      const content = workbench.specView(record, []).content
      return {
        specId: record.id, title: record.title, projectId: record.projectId, projectName: projects.get(record.projectId)?.name,
        contentStatus: content.status, nextAction: record.nextAction,
      }
    })
    response.json({ items, total: matches.length })
  })
  app.get('/api/specs/:id/status', (request, response) => {
    const spec = workbench.spec(identifier.parse(request.params.id))
    const project = workbench.project(String(spec.projectId))
    const view = workbench.specView(spec, store.rows('confirmations'))
    response.json({
      ...view, specId: spec.id, projectId: project.id, title: spec.title,
      sourcePath: spec.sourcePath, projectRoot: project.rootPath, revision: store.revision(),
      active: spec.active, progress: { nextAction: spec.nextAction, blocker: spec.blocker },
    })
  })
  app.get('/api/snapshot', (_request, response) => response.json(workbench.snapshot()))
  app.get('/api/workbench/catalog', (_request, response) => response.json(workbench.catalog()))
  app.get('/api/workbench/overview', (request, response) => {
    response.json(specReads.overview(identifier.optional().parse(request.query.project), request.query.fresh === '1'))
  })
  app.post('/api/workbench/refresh', (request, response) => {
    z.strictObject({}).parse(request.body)
    projection = specReads.refresh()
    observation++
    changes.emit('change')
    response.json({ requested: true, minimumObservationId: observation })
  })
  app.get('/api/revision', (_request, response) => response.json({ revision: store.revision() }))
  app.get('/api/history', (request, response) => response.json(localHistory(store, request.query)))
  app.get('/api/system', localRead((_request, signal) => localSystem(store, build.version, signal)))
  app.post('/api/storage/preview', (request, response) => {
    const input = z.discriminatedUnion('action', [
      z.strictObject({ action: z.literal('reclaim') }),
      z.strictObject({ action: z.literal('archive'), before: z.iso.date() }),
    ]).parse(request.body)
    response.json(store.storagePreview(input.action === 'archive' ? input.before : undefined))
  })
  app.get('/api/drafts', (request, response) => response.json(drafts.list(request.query)))
  app.get('/api/drafts/:id', (request, response) => response.json(drafts.read(request.params.id)))
  app.post('/api/targets', (request, response) => response.json(workbench.editableTarget(request.body)))
  app.put('/api/drafts/:id', (request, response) => {
    const revision = store.revision()
    const draft = drafts.save(request.params.id, request.body)
    if (store.revision() !== revision) changes.emit('change')
    response.json(draft)
  })
  app.delete('/api/drafts/:id', (request, response) => {
    const revision = store.revision()
    const outcome = drafts.remove(request.params.id, request.body)
    if (store.revision() !== revision) changes.emit('change')
    response.json(outcome)
  })
  app.post('/api/desktop/flush', (request, response) => {
    const { requestId, editorId, ok } = z.object({ requestId: opaqueId, editorId: opaqueId, ok: z.boolean() }).strict().parse(request.body)
    const now = performance.now()
    for (const [id, value] of desktopFlushes) {
      if (now - value.at >= 60_000) desktopFlushes.delete(id)
    }
    const prior = desktopFlushes.get(requestId)
    if (prior && (prior.editorId !== editorId || prior.ok !== ok))
      throw new WorkbenchError('CONFLICT', '桌面草稿回执身份不一致。', 409)
    if (!prior && desktopFlushes.size >= 128)
      throw new WorkbenchError('UNAVAILABLE', '桌面草稿回执数量超限，请稍后重试。', 503)
    desktopFlushes.set(requestId, prior ?? { editorId, ok, at: now })
    response.json({ recorded: true })
  })
  app.get('/api/desktop/flush/:id', (request, response) => {
    const id = opaqueId.parse(request.params.id)
    const result = desktopFlushes.get(id)
    response.json(result && performance.now() - result.at < 60_000
      ? { found: true, editorId: result.editorId, ok: result.ok } : { found: false })
  })
  app.post('/api/document', (request, response) => {
    const { specId, path } = z.object({ specId: identifier, path: z.string().min(1).max(4096) }).strict().parse(request.body)
    response.json(workbench.document(specId, path))
  })
  app.get('/api/specs/:id/lifecycle', (request, response) => {
    response.json(localLifecycle(workbench, identifier.parse(request.params.id)))
  })
  app.get('/api/specs/:id/activity', (request, response) => {
    response.json(runActivity.list(opaqueId.parse(request.params.id), request.query))
  })
  app.get('/api/specs/:id/lifecycle-issue', (request, response) => {
    response.json(localIssueRound(workbench, identifier.parse(request.params.id), request.query))
  })
  app.get('/api/specs/:id/lifecycle-adopted', (request, response) => {
    response.json(localAdoptedSource(workbench, identifier.parse(request.params.id), request.query))
  })
  app.get('/api/specs/:id/content', (request, response) => {
    const spec = workbench.spec(identifier.parse(request.params.id))
    response.json(workbench.specView(spec, store.rows('confirmations')).content)
  })
  app.get('/api/specs/:id/request', (request, response) => {
    response.json(workbench.requestMaterial(identifier.parse(request.params.id)))
  })
  app.get('/api/desktop/overview', (request, response) => {
    response.json(specReads.menuBar(request.query.fresh === '1'))
  })
  app.post('/api/work-items', (request, response) => response.json(specReads.workItems(request.body)))
  app.get('/api/workbench/jobs', (request, response) => {
    response.json(Object.keys(request.query).length ? loadJobPreview(store, request.query) : allPendingJobs())
  })
  app.post('/api/workbench/jobs/:id/visibility', (request, response) => {
    const revision = store.revision()
    const value = setJobVisibility(store, identifier.parse(request.params.id), request.body, request.query)
    if (revision !== store.revision()) changes.emit('change')
    response.json(value)
  })
  app.get('/api/specs/:id/detail', (request, response) => response.json({
    snapshot: workbench.snapshot(identifier.parse(request.params.id)), observationId: store.revision(),
    specVersion: `node-${store.revision()}`,
  }))
  app.get('/api/specs/:id/source', (request, response) => response.json(workbench.source(identifier.parse(request.params.id))))
  app.get('/api/specs/:id/checkout', (request, response) => {
    response.json(specCheckout(workbench, opaqueId.parse(request.params.id)))
  })
  app.post('/api/spec-edit', localRead(async (request) => {
    const body = request.body as { action?: unknown, specId?: unknown } | undefined
    if (body?.action === 'execute' && typeof body.specId === 'string') {
      const spec = workbench.spec(opaqueId.parse(body.specId))
      const project = workbench.project(String(spec.projectId))
      await queue.assertImmediateWriteAllowed(getRoot(project))
    }
    const revision = store.revision()
    try {
      return specEdit(workbench, request.body)
    } finally {
      if (revision !== store.revision()) changes.emit('change')
    }
  }))
  app.post('/api/spec-review', (request, response) => {
    const revision = store.revision()
    try {
      response.json(specReview(workbench, request.body))
    } finally {
      if (revision !== store.revision()) changes.emit('change')
    }
  })
  app.post('/api/dsh-proposal', localRead(async (request) => {
    const body = request.body as { specId?: unknown } | undefined
    if (typeof body?.specId === 'string') {
      const spec = workbench.spec(opaqueId.parse(body.specId))
      const project = workbench.project(String(spec.projectId))
      await queue.assertImmediateWriteAllowed(getRoot(project))
    }
    const revision = store.revision()
    try {
      return dshProposal(workbench, request.body)
    } finally {
      if (revision !== store.revision()) changes.emit('change')
    }
  }))
  function runHistory(request: Request, specId: string) {
    const query = z.object({ requestId: identifier.optional(), sessionId: z.string().max(250).optional() }).strict().parse(request.query)
    workbench.spec(specId)
    return receiptHistory(store, specId, query.requestId, query.sessionId)
  }
  app.get('/api/specs/:id/runs', (request, response) => response.json(runHistory(request, opaqueId.parse(request.params.id))))
  app.get('/api/dsh-view/runs', (request, response) => {
    const specId = opaqueId.parse(request.query.specId)
    workbench.spec(specId)
    const requestId = identifier.optional().parse(request.query.requestId)
    const sessionId = z.string().max(250).optional().parse(request.query.sessionId)
    response.json(receiptHistory(store, specId, requestId, sessionId))
  })
  app.get('/api/specs/:id/confirmations', (request, response) => {
    const id = opaqueId.parse(request.params.id)
    workbench.spec(id)
    response.json(store.rows('confirmations').filter(item => item.specId === id).map(item => {
      const historical = manifest(store, String(item.id))
      return { ...item, baselineAvailable: historical.baselineAvailable, capturedAt: historical.snapshot?.capturedAt ?? null }
    }))
  })
  app.get('/api/confirmations/:id/artifacts', (request, response) => {
    response.json(manifest(store, request.params.id))
  })
  function sendArtifact(response: Response, file: CapturedFile) {
    response.set('Content-Disposition', 'attachment').type(file.mime).send(file.bytes)
  }
  app.get('/api/confirmations/:id/file', (request, response) => {
    sendArtifact(response, historicalArtifactFile(store, request.params.id, request.query))
  })
  app.get('/api/specs/:id/file', (request, response) => {
    const spec = workbench.spec(opaqueId.parse(request.params.id))
    const root = getRoot(workbench.project(String(spec.projectId)))
    sendArtifact(response, currentArtifactFile(request.query, () => workbench.captureVersion(spec, root),
      path => workbench.latestArtifactFile(spec, root, path)))
  })
  app.post('/api/confirmations/:id/snapshot', (request, response) => {
    z.strictObject({}).parse(request.body)
    const id = identifier.parse(request.params.id)
    const prior = manifest(store, id)
    if (prior.snapshot) return response.json(prior)
    const record = findConfirmation(store, id)
    const spec = workbench.spec(record.specId)
    const captured = workbench.captureVersion(spec, getRoot(workbench.project(String(spec.projectId))))
    const result = store.mutate('confirmation-snapshot-' + id, digest.parse(record.artifactDigest), undefined, () => ({
      changed: true, result: { baselineAvailable: true, snapshot: saveSnapshot(store, record, captured) },
    }))
    changes.emit('change')
    response.json(result)
  })
  app.post('/api/specs/:id/diff', (request, response) => {
    const id = identifier.parse(request.params.id)
    const spec = workbench.spec(id)
    response.json(confirmationDiff(store, id, request.body, () =>
      workbench.captureVersion(spec, getRoot(workbench.project(String(spec.projectId))))))
  })
  app.get('/api/agent/runtime', localRead(async (request, signal) => {
    const rawHost = typeof request.query.host === 'string' && request.query.host.trim() ? request.query.host.trim() : 'pi'
    const providerRaw = request.query.selectedProvider ?? request.query.provider
    const modelRaw = request.query.selectedModel ?? request.query.model
    const provider = typeof providerRaw === 'string' && providerRaw.trim() ? providerRaw.trim() : null
    const id = typeof modelRaw === 'string' && modelRaw.trim() ? modelRaw.trim() : null
    const selectedModel = provider && id ? { provider, id } : null
    const force = request.query.refresh === '1'
    if (rawHost === 'dsh') {
      const probed = await probeDsh(store.directory, { force, selectedModel, signal })
      return probed.status
    }
    if (rawHost === 'pi') {
      const probed = await probePi(store.directory, { force, selectedModel })
      return probed.status
    }
    return {
      available: false,
      sandboxReady: false,
      sandboxMessage: `不支持的 Agent 宿主：${rawHost}`,
      version: null,
      executable: null,
      nodeExecutable: process.execPath,
      configDir: null,
      model: null,
      thinkingLevels: [],
      thinkingLevel: null,
      contextWindow: null,
      credentialsReady: null,
      issue: 'unsupported',
      message: `不支持的 Agent 宿主：${rawHost}`,
    }
  }))
  app.get('/api/agent/models', localRead(async (request, signal) => {
    const rawHost = typeof request.query.host === 'string' && request.query.host.trim() ? request.query.host.trim() : 'pi'
    const force = request.query.refresh === '1'
    if (rawHost === 'dsh') {
      const probed = await probeDsh(store.directory, { force, signal })
      return {
        models: probed.models,
        ...(probed.status.message ? { message: probed.status.message } : {}),
      }
    }
    if (rawHost === 'pi') {
      const probed = await probePi(store.directory, { force })
      return {
        models: probed.models,
        ...(probed.status.message ? { message: probed.status.message } : {}),
      }
    }
    return { models: [], message: `不支持的 Agent 宿主：${rawHost}` }
  }))
  app.get('/api/bots', (_request, response) => response.json(bots.catalog()))
  app.get('/api/bots/attention', (_request, response) => response.json(bots.attention()))
  app.post('/api/bots/attention/:id', (request, response) => {
    const revision = store.revision()
    const result = bots.review(request.params.id)
    if (revision !== store.revision()) changes.emit('change')
    response.json(result)
  })
  app.post('/api/bots/creations/:id', localRead(async (request) => {
    const revision = store.revision()
    const result = await botsAdmin.create(request.params.id, request.body)
    if (revision !== store.revision()) changes.emit('change')
    return result
  }))
  app.post('/api/bots/creations/:id/receipt', (request, response) => {
    response.json(botsAdmin.creationReceipt(request.params.id))
  })
  app.get('/api/bots/objects/:id/archive', (request, response) => {
    response.json(botsAdmin.archiveImpact(request.params.id))
  })
  app.get('/api/bots/assistants/:id/configuration', (request, response) => {
    response.json(botsAdmin.configuration(request.params.id, request.query))
  })
  app.post('/api/bots/assistants/:id/configuration', (request, response) => {
    const revision = store.revision()
    const result = botsAdmin.changeConfiguration(request.params.id, request.body)
    if (revision !== store.revision()) changes.emit('change')
    response.json(result)
  })
  app.get('/api/bots/checkout', localRead((request) =>
    botsAdmin.checkout(typeof request.query.projectId === 'string' ? request.query.projectId : '')))
  app.get('/api/bots/deliveries', (request, response) => {
    const specId = typeof request.query.specId === 'string' && request.query.specId ? request.query.specId : undefined
    response.json(delivery.list(specId))
  })
  app.get('/api/bots/deliveries/source/:specId', localRead((request) =>
    delivery.source(request.params.specId)))
  app.post('/api/bots/deliveries/create/:id', localRead(async (request) => {
    const revision = store.revision()
    const result = await delivery.create(request.params.id, request.body)
    if (revision !== store.revision()) changes.emit('change')
    return result
  }))
  app.get('/api/bots/deliveries/:id/frozen/:version', (request, response) => {
    response.json(delivery.frozen(request.params.id, request.params.version))
  })
  app.get('/api/bots/deliveries/:id/evidence/:evidenceId', (request, response) => {
    response.json(delivery.evidence(request.params.id, request.params.evidenceId))
  })
  app.get('/api/bots/deliveries/:id/rounds/:round', (request, response) => {
    response.json(delivery.round(request.params.id, request.params.round))
  })
  app.get('/api/bots/deliveries/:id/requests/:requestId', (request, response) => {
    response.json(delivery.preview(request.params.id, request.params.requestId))
  })
  app.post('/api/bots/deliveries/:id/requests/:requestId/send', localRead(async (request) => {
    const revision = store.revision()
    const result = await delivery.send(request.params.id, request.params.requestId, request.body)
    if (revision !== store.revision()) changes.emit('change')
    return result
  }))
  app.post('/api/bots/deliveries/:id/requests/:requestId/reconcile', localRead(async (request) => {
    const revision = store.revision()
    const result = await delivery.reconcile(request.params.id, request.params.requestId, false)
    if (revision !== store.revision()) changes.emit('change')
    return result
  }))
  app.post('/api/bots/deliveries/:id/requests/:requestId/stop', localRead(async (request) => {
    const revision = store.revision()
    const result = await delivery.reconcile(request.params.id, request.params.requestId, true)
    if (revision !== store.revision()) changes.emit('change')
    return result
  }))
  app.get('/api/bots/deliveries/:id/mandates', (request, response) => {
    response.json({ items: mandates.listForDelivery(request.params.id) })
  })
  app.post('/api/bots/deliveries/:id/mandates', localRead(async (request) => {
    const revision = store.revision()
    const result = await mandates.issue(request.params.id, request.body)
    if (revision !== store.revision()) changes.emit('change')
    return result
  }))
  app.get('/api/mandates/:id', (request, response) => {
    response.json(mandates.getMandate(request.params.id))
  })
  app.post('/api/mandates/:id/resolve', localRead(async (request) => {
    const revision = store.revision()
    const result = await mandates.resolveSuspension(request.params.id, request.body)
    if (revision !== store.revision()) changes.emit('change')
    return result
  }))
  app.post('/api/mandates/:id/revoke', localRead(async (request) => {
    const revision = store.revision()
    const result = await mandates.revoke(request.params.id, request.body)
    if (revision !== store.revision()) changes.emit('change')
    return result
  }))
  app.get('/api/queue', (request, response) => {
    const includeTerminal = request.query.includeTerminal === '1'
    const projectCanonicalKey =
      typeof request.query.projectCanonicalKey === 'string' && request.query.projectCanonicalKey
        ? request.query.projectCanonicalKey
        : undefined
    response.json(queue.list({ includeTerminal, projectCanonicalKey }))
  })
  app.put('/api/queue/settings', (request, response) => {
    response.json(queue.updateSettings(request.body))
  })
  app.post('/api/queue/:id/verify-closure', localRead(async (request) => {
    return await queue.verifyClosure(request.params.id, request.body)
  }))
  app.post('/api/queue/:id/command', (request, response) => {
    response.json(queue.command(request.params.id, request.body))
  })
  app.get('/api/bots/deliveries/:id', (request, response) => {
    const specId = typeof request.query.specId === 'string' && request.query.specId ? request.query.specId : undefined
    response.json(delivery.get(request.params.id, specId))
  })
  app.post('/api/bots/deliveries/:id', localRead(async (request) => {
    const revision = store.revision()
    const result = await delivery.command(request.params.id, request.body)
    if (revision !== store.revision()) changes.emit('change')
    return result
  }))
  app.get('/api/bots/:id([0-9a-f]{32})', (request, response) => response.json(bots.conversation(request.params.id)))
  app.post('/api/bots', localRead(async (request) => {
    const revision = store.revision()
    const isDraft = Boolean(request.body && typeof request.body === 'object' && (request.body as Record<string, unknown>).action === 'saveDraft')
    const result = isDraft ? bots.save(request.body) : await botsAdmin.command(request.body)
    if (revision !== store.revision()) changes.emit('change')
    return result
  }))
  app.post('/api/bots/:id/receipt/:requestId', (request, response) => {
    response.json(bots.receipt(request.params.id, request.params.requestId))
  })
  app.post('/api/bots/:id/rounds', localRead(async (request) => {
    const job = await botRounds.start(request.params.id, request.body)
    changes.emit('change')
    return job
  }))
  app.get('/api/bots/:id/rounds/:job/trace', (request, response) => {
    response.json(botRounds.trace(request.params.id, request.params.job))
  })
  app.get('/api/bots/:id/rounds/:job/evidence', (request, response) => {
    response.json(botRounds.evidence(request.params.id, request.params.job))
  })
  app.get('/api/bots/:id/rounds/:job/messages', localRead((request, signal) =>
    bots.messages(request.params.id, request.params.job, request.query, signal)))
  app.get('/api/jobs', (_request, response) => {
    const canDeliver = process.platform === 'darwin' && process.arch === 'arm64'
    const base = canDeliver ? store.extensionRows('job') : store.extensionRows('job').filter(historicalJob)
    const visible = base.map(recordedJob).filter((job) => {
      try {
        delivery.checkJobVisibility(job)
        return true
      } catch {
        return false
      }
    })
    response.json(visible)
  })
  app.use('/api/jobs/:id', (request, _response, next) => {
    const id = opaqueId.parse(request.params.id)
    delivery.checkJobVisibility(readJob(store, id, true))
    next()
  })
  app.get('/api/jobs/:id', (request, response) => {
    response.json(readJob(store, request.params.id, true))
  })
  app.post('/api/jobs/:id/cancel', (request, response) => {
    response.json(botRounds.cancelJob(request.params.id))
  })
  app.post('/api/jobs/:id/input', (request, response) => {
    response.json(botRounds.answerInput(request.params.id, request.body))
  })
  app.get('/api/jobs/:id/event-page', (request, response) => {
    const id = opaqueId.parse(request.params.id)
    readJob(store, id, true)
    const { after = 0 } = jobCursor.parse(request.query)
    response.json(store.jobEvents(id, after))
  })
  app.get('/api/jobs/:id/activities', localRead((request, signal) =>
    localActivities(store, request.params.id, request.query, signal, undefined, true)))
  app.get('/api/jobs/:id/activities/:first', localRead((request, signal) =>
    localActivity(store, request.params.id, request.params.first, signal, true)))
  app.get('/api/jobs/:id/events', (request, response, next) => {
    if (jobStreams.size >= 64) throw new WorkbenchError('UNAVAILABLE', '工作台任务订阅已满，请稍后重试。', 503)
    const id = opaqueId.parse(request.params.id)
    readJob(store, id, true)
    const { after = 0 } = jobCursor.parse(request.query)
    const cancel = new AbortController()
    jobStreams.add(response)
    const endStream = () => {
      jobStreams.delete(response)
      cancel.abort()
    }
    response.once('close', endStream)
    response.type('application/x-ndjson')
    response.flushHeaders()
    void (async () => {
      let cursor = after
      try {
        while (!cancel.signal.aborted && !closing && activeStream(request.get('authorization'), true)) {
          const page = store.jobEvents(id, cursor)
          for (const event of page.items) {
            if (!response.write(JSON.stringify(event) + '\n')) {
              await once(response, 'drain', { signal: cancel.signal })
            }
          }
          cursor = page.nextAfter
          if (page.hasMore) continue
          const current = readJob(store, id, true)
          if (terminalJobStatus(String(current.status ?? ''))) break
          await new Promise<void>((resolveWait) => {
            const done = () => {
              clearTimeout(timer)
              changes.off('change', done)
              changes.off('verify', done)
              cancel.signal.removeEventListener('abort', done)
              resolveWait()
            }
            const timer = setTimeout(done, 400)
            changes.once('change', done)
            changes.once('verify', done)
            cancel.signal.addEventListener('abort', done, { once: true })
          })
        }
        if (!cancel.signal.aborted && !response.writableEnded) response.end()
      } finally {
        jobStreams.delete(response)
      }
    })().catch((cause) => {
      jobStreams.delete(response)
      if (!cancel.signal.aborted) next(cause)
    })
  })
  app.get('/api/agent/:run/queue', (request, response) => {
    const id = identifier.parse(request.params.run)
    const queue = store.extensionById('agentQueue', id)
    if (!queue) throw new WorkbenchError('NOT_FOUND', '未找到已保存的续办队列。', 404)
    response.json(queue)
  })
  app.get('/api/source-state', (_request, response) => response.json(sourceState()))
  app.get('/api/changes', (request, response) => {
    if (subscribers.size >= 32) throw new WorkbenchError('UNAVAILABLE', '工作台订阅已满，请稍后重试。', 503)
    response.type('application/x-ndjson')
    subscribers.add(response)
    const verify = () => {
      const valid = activeStream(request.get('authorization'))
      if (!valid) response.end()
      return valid
    }
    const write = () => {
      if (!verify()) return
      if (!response.write(JSON.stringify(sourceState()) + '\n')) response.end()
    }
    response.once('close', () => {
      changes.off('change', write)
      changes.off('verify', verify)
      subscribers.delete(response)
    })
    changes.on('change', write)
    changes.on('verify', verify)
    write()
  })
  app.post('/api/commands', (request, response) => {
    const revision = store.revision()
    const result = workbench.command(request.body)
    if (revision !== store.revision()) changes.emit('change')
    response.json(result)
  })
  app.get(['/api/receipts', '/api/receipts/:id'], (request, response) => {
    response.json(store.requestReceipt(identifier.parse(request.params.id ?? request.query.requestId)))
  })
  app.post('/api/receipts/:id/match', (request, response) => {
    response.json(workbench.matchReceipt(identifier.parse(request.params.id), request.body))
  })
  app.post('/api/receipts/:id/ack', (request, response) => {
    store.acknowledgeRequest(identifier.parse(request.params.id))
    response.json({ acknowledged: true })
  })
  app.get('/api/requests', (_request, response) => {
    const pending = store.pendingRequests()
    const items = pending.items.filter((item) => {
      if (typeof item.jobId !== 'string') return true
      try {
        delivery.checkJobVisibility(readJob(store, item.jobId, true))
        return true
      } catch {
        return false
      }
    })
    response.json({ total: items.length, items })
  })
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

  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy())
    if (!session || closing || request.url !== '/api/changes/ws' ||
        request.headers.host !== new URL(session.origin).host || request.headers.origin !== session.origin ||
        sockets.size >= 32) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      sockets.add(ws)
      const timer = setTimeout(() => ws.close(1008, 'Authentication required'), 3000)
      let write: (() => void) | undefined
      let verify: (() => boolean) | undefined
      ws.on('error', () => ws.terminate())
      ws.once('close', () => {
        clearTimeout(timer)
        sockets.delete(ws)
        if (write) changes.off('change', write)
        if (verify) changes.off('verify', verify)
      })
      ws.once('message', (frame, binary) => {
        clearTimeout(timer)
        const credential = `Bearer ${frame.toString()}`
        if (binary || !activeStream(credential, true)) {
          ws.close(1008, 'Invalid session')
          return
        }
        const check = () => {
          const valid = activeStream(credential, true)
          if (!valid) ws.close(1008, 'Invalid session')
          return valid
        }
        verify = check
        write = () => {
          if (!check()) return
          if (ws.bufferedAmount > 64 * 1024) return ws.close(1008, 'Subscriber lag')
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(sourceState()))
        }
        changes.on('change', write)
        changes.on('verify', check)
        write()
      })
    })
  })

  try {
    botRounds.startupReconcile()
    await delivery.startupReconcile()
    queue.startupReconcile()
    mandates.startupReconcile()
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    session = {
      protocolVersion, runtime: 'node', version: build.version, pid: process.pid, dataDir: store.directory,
      databaseId: store.databaseId, instanceId: newId(), origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      token: randomBytes(32).toString('hex'),
    }
    store.assertCurrent()
    publishPrivateFile(path, JSON.stringify(session))
  } catch (error) {
    server.close()
    store.close()
    throw error
  }
  const watchStreams = setInterval(() => changes.emit('verify'), 15_000).unref()

  async function close() {
    if (closing) return
    closing = true
    clearInterval(watchStreams)
    for (const response of subscribers) response.end()
    for (const response of jobStreams) response.end()
    changes.emit('change')
    for (const socket of sockets) socket.terminate()
    wss.close()
    try {
      mandates.close()
      queue.close()
      await Promise.all([delivery.close(), botRounds.close()])
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      try {
        store.assertCurrent()
        const stored = publishedSession()
        if (stored.success && stored.data.instanceId === session.instanceId) unlinkSync(path)
      } catch (error) {
        if (!missing(error) && !(error instanceof WorkbenchError)) throw error
      }
    } finally {
      store.close()
    }
  }

  return { session, close }
}
