import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { unlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import express, { type Request, type Response } from 'express'
import { WebSocketServer, type WebSocket } from 'ws'
import { z } from 'zod'
import { WorkbenchViews } from './dsh-views.js'
import { receiptHistory, recordedJob } from './history.js'
import { bindHome, importHome, listHomes } from './home-maps.js'
import { loadJobPreview, setJobVisibility } from './job-preview.js'
import { missing, publishPrivateFile, readLocal } from './paths.js'
import { discoverProjectSpecs, readProjectSummary } from './project-reads.js'
import {
  digest, errorBody, identifier, opaqueId, protocolVersion, proveSession, sameSecret, sessionFile,
  sessionInfo, type SessionInfo, WorkbenchError,
} from './protocol.js'
import { specCheckout, specEdit } from './spec-edit.js'
import { SpecReadModel } from './spec-reads.js'
import { newId, parseJson, WorkbenchStore } from './store.js'
import { wikiReaderLayout, WorkbenchWiki } from './wiki.js'
import { Workbench } from './workbench.js'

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
  const views = new WorkbenchViews()
  const changes = new EventEmitter().setMaxListeners(0)
  const app = express()
  app.disable('x-powered-by')
  app.enable('case sensitive routing')
  app.enable('strict routing')
  const server = createServer(app)
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 })
  let session: SessionInfo
  let closing = false
  const subscribers = new Set<Response>()
  const sockets = new Set<WebSocket>()
  let globalJobPreview: { revision: number, value: ReturnType<typeof loadJobPreview> } | undefined

  function allPendingJobs() {
    const revision = store.revision()
    if (globalJobPreview?.revision !== revision) {
      globalJobPreview = { revision, value: loadJobPreview(store, {}) }
    }
    return globalJobPreview.value
  }

  function sessionKind(authorization: string | undefined) {
    return sameSecret(authorization, `Bearer ${session.token}`) ? 'owner' : views.kind(authorization)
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
    const kind = sessionKind(authorization)
    if (!kind || (localOnly && kind === 'dsh')) return false
    try { assertActive() } catch { return false }
    return true
  }

  function sourceState() {
    return {
      revision: store.revision(), changeSequence: store.revision(), sourceVersions: {},
      jobsVersion: allPendingJobs().version,
      readBasis: 'recorded', verification: 'pending', readAt: new Date().toISOString(),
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
    const kind = sessionKind(request.get('authorization'))
    if (kind === 'owner') return next()
    if (!kind) {
      return next(new WorkbenchError('SESSION_EXPIRED', '会话失效，请从工作台入口重新打开。', 401))
    }
    if (kind === 'local') {
      if (request.path !== '/desktop/overview' && !/^\/(dsh-view|local-view)\/(grant|take)$/.test(request.path)) return next()
      return next(new WorkbenchError('FORBIDDEN', '此操作须从工作台的启动入口办理。', 403))
    }
    if (request.path === '/dsh-view/handoff' && request.method === 'POST') return next()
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
    const body = z.object({ specId: opaqueId.optional() }).strict().parse(request.body)
    if (body.specId !== undefined) workbench.spec(body.specId)
    response.json(views.issueDsh(session.origin, body.specId ?? null))
  })
  app.post('/api/local-view/grant', (request, response) => response.json(views.issueLocal(request.body ?? {})))
  app.post('/api/local-view/open', (request, response) => response.json(views.open(request.body, 'local')))
  app.post('/api/dsh-view/open', (request, response) => response.json(views.open(request.body, 'dsh')))
  app.post('/api/dsh-view/take', (request, response) => {
    const { bridge } = z.object({ bridge: z.union([z.literal(''), opaqueId]) }).strict().parse(request.body)
    response.json(views.take(bridge))
  })
  app.post('/api/dsh-view/handoff', (request, response) => response.json(
    views.handoff(request.get('authorization') ?? '', request.body, id => { workbench.spec(id) }),
  ))
  app.get('/api/node-session', (_request, response) => {
    const { token: _credential, ...info } = session
    const capabilities = ['project-registration', 'spec-registration', 'spec-read', 'receipts']
    if (process.platform === 'darwin' && process.arch === 'arm64') capabilities.push('spec-file-edit')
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
  app.post('/api/spec-edit', (request, response) => {
    const revision = store.revision()
    try {
      response.json(specEdit(workbench, request.body))
    } finally {
      if (revision !== store.revision()) changes.emit('change')
    }
  })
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
    response.json(store.rows('confirmations').filter(item => item.specId === id))
  })
  app.get('/api/jobs', (_request, response) => {
    response.json(store.extensionRows('job').map(recordedJob))
  })
  app.get('/api/jobs/:id', (request, response) => {
    const job = store.extensionById('job', opaqueId.parse(request.params.id))
    if (!job) throw new WorkbenchError('NOT_FOUND', '未找到对应作业。', 404)
    response.json(recordedJob(job))
  })
  app.get('/api/jobs/:id/event-page', (request, response) => {
    const id = opaqueId.parse(request.params.id)
    if (!store.extensionById('job', id)) throw new WorkbenchError('NOT_FOUND', '未找到对应作业。', 404)
    const after = z.coerce.number().int().nonnegative().parse(request.query.after ?? 0)
    response.json(store.jobEvents(id, after))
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
  app.get('/api/requests', (_request, response) => response.json(store.pendingRequests()))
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
    for (const socket of sockets) socket.terminate()
    wss.close()
    try {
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
