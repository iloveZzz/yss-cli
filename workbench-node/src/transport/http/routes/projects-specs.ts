import { registerReader, readableProjects, requireSpec } from './spec-reader.js'
import { registerDiscussionRoutes } from './spec-discussion.js'
import { checkProjectAccess, interactiveWorkspaceAccess } from '../project-access.js'
import type { Express, Request, Response } from 'express'
import { z } from 'zod'
import {
  changeRegistrations,
  registrationChange,
  currentArtifactFile,
  discoverProjectSpecs,
  getRoot,
  readProjectSummary,
  type CapturedFile,
  type RepoLedgerSnapshot,
} from '../../../contexts/spec-governance/index.js'
import { identifier, opaqueId, WorkbenchError } from '../../../protocol.js'
import { parseSecurityConstraintObject, wireObject } from '../../../protocol/wire.js'
import type { SpecRoutesContext } from '../context.js'
import type { PrototypePreview } from '../prototype-preview.js'

const nodeSpecsQuerySchema = wireObject({
  q: z.string().max(120).optional(),
  project: opaqueId.optional(),
})

const resolveSpecQuerySchema = wireObject({
  root: z.string().min(1).max(4096),
  source: z.string().min(1).max(4096),
})

const documentRequestSchema = wireObject({
  specId: identifier,
  path: z.string().min(1).max(4096),
})

const previewRequestSchema = wireObject({ target: z.string().min(1).max(4096) })

const runHistoryQuerySchema = wireObject({
  requestId: identifier.optional(),
  sessionId: z.string().max(250).optional(),
})

const dshViewRunsQuerySchema = wireObject({
  summary: z.literal('1').optional(),
  specId: opaqueId,
  requestId: identifier.optional(),
  sessionId: z.string().max(250).optional(),
})

function sendArtifact(response: Response, file: CapturedFile): void {
  response.set('Content-Disposition', 'attachment').type(file.mime).send(file.bytes)
}

export function registerProjectAndSpecRoutes(app: Express, ctx: SpecRoutesContext, previews: PrototypePreview): void {
  registerReader(app, ctx)
  registerDiscussionRoutes(app, ctx)
  app.all(/^\/api\/(spec-discussions|progress-pilot|issues\/lifecycle|targets|specs\/portfolio-analysis|specs\/[^/]+\/(?:lifecycle[^/]*|quality-loop|changes|activity|discussion|request|content|status|recommend-status|diff|confirmations|detail))(?=\/|$)/, () => {
    throw new WorkbenchError('GONE', 'Spec 流程已停用。请从规格正文、需求与验收或 Playbook 查证。', 410)
  })
  registerSpecSync(app, ctx)
  app.post('/api/register', (request, response) => {
    const previous = request.body?.refreshOnly === true ? undefined : new Set(ctx.specSync.activeIds())
    const result = ctx.workbench.register(request.body)
    // The first CLI registration may also create the project. A refresh-only hook
    // or a replay of the original receipt must never start a project-wide scan.
    if (previous && result.registered && typeof result.projectId === 'string' &&
        !previous.has(result.projectId) && ctx.health.snapshot().status !== 'stalled' &&
        ctx.specSync.activeIds().includes(result.projectId)) {
      ctx.specSync.request([result.projectId], undefined, false)
    } else if (result.registered && typeof result.projectId === 'string' && typeof result.specId === 'string') {
      // Merge editor hooks and native file events, including unchanged titles.
      ctx.specSync.saved(result.projectId, result.specId)
    }
    response.json(result)
  })

  app.get('/api/specs/resolve', (request, response) => {
    const query = resolveSpecQuerySchema.parse(request.query)
    response.json(ctx.workbench.resolveSpecBySource(query.root, query.source))
  })

  app.get('/api/projects', (_request, response) => {
    const items = ctx.workbench.catalog().projects
      .filter(project => project.active)
      .map(({ id, name, rootPath }) => ({ id, name, rootPath }))
    response.json({ items, total: items.length })
  })

  app.get('/api/projects/:id/directory-status', (request, response) => {
    response.json(ctx.workbench.projectDirectoryStatus(identifier.parse(request.params.id)))
  })

  app.get('/api/projects/:id/summary', ctx.localRead((request, signal) =>
    readProjectSummary(ctx.workbench, identifier.parse(request.params.id), signal)))

  app.post('/api/discover', ctx.localRead((request, signal) => discoverProjectSpecs(ctx.workbench, request.body, signal)))

  app.get('/api/homes', (_request, response, next) => {
    void ctx.specGovernance.listHomes().then(value => {
      ctx.assertActive()
      response.json(value)
    }).catch(next)
  })

  app.post('/api/home/import', ctx.localRead(async (request, signal) => {
    const value = ctx.specGovernance.importHome(request.body)
    if (ctx.health.snapshot().status !== 'stalled') {
      const home = (await ctx.specGovernance.listHomes(String(value.id))).homes[0]
      if (home && !home.stale) ctx.specSync.request(home.projectIds, undefined, false)
    }
    return value
  }))

  app.post('/api/home/remove', ctx.localRead(async (request, signal) => {
    const access = interactiveWorkspaceAccess(ctx, request)
    if (!access || request.query.delegatedBy) throw new WorkbenchError('FORBIDDEN', '仅本机有写权限的用户可以移除产品 Home。', 403)
    await access(undefined, 'write')
    signal.throwIfAborted()
    return ctx.specGovernance.removeHome(request.body)
  }))

  app.post('/api/home/bind', ctx.localRead(async (request, signal) => {
    const value = await ctx.specGovernance.bindHome(request.body)
    if (ctx.health.snapshot().status !== 'stalled') {
      const home = (await ctx.specGovernance.listHomes(String(value.id))).homes[0]
      if (home && !home.stale) ctx.specSync.request(home.projectIds, undefined, false)
    }
    return value
  }))

  app.get('/api/node-specs', ctx.localRead(async request => {
    const onlySpec = ctx.sessionView(request.get('authorization'))?.specId
    const allowed = await readableProjects(ctx, request)
    const query = nodeSpecsQuerySchema.parse(request.query)
    const keyword = (query.q || '').toLowerCase()
    const catalog = ctx.workbench.catalog()
    const projects = new Map(catalog.projects.filter(item => item.active).map(item => [item.id, item]))
    const matches = catalog.specs.filter(record =>
      record.active && (!onlySpec || record.id === onlySpec) && allowed.has(String(record.projectId)) && projects.has(record.projectId) &&
      (!query.project || query.project === record.projectId) &&
      (!keyword || [record.title, record.sourcePath].some(value => String(value).toLowerCase().includes(keyword))))
    const items = matches.slice(0, 50).map(record => ({
      specId: record.id, title: record.title, projectId: record.projectId, projectName: projects.get(record.projectId)?.name,
    }))
    return { items, total: matches.length }
  }))

  app.get('/api/drafts', (request, response) => response.json(ctx.drafts.list(request.query).filter(d => d.targetType === 'desktopPi')))
  app.all('/api/drafts/:id', (req, _res, next) => {
    const prior = ctx.drafts.read(req.params.id)
    if ((prior && prior.targetType !== 'desktopPi') || req.method === 'PUT' && req.body?.targetType !== 'desktopPi')
      throw new WorkbenchError('GONE', 'Spec 流程草稿已停用。', 410)
    next()
  })
  app.get('/api/drafts/:id', (req, res) => res.json(ctx.drafts.read(req.params.id)))
  app.put('/api/drafts/:id', (req, res) => res.json(ctx.drafts.save(req.params.id, req.body)))
  app.delete('/api/drafts/:id', (req, res) => res.json(ctx.drafts.remove(req.params.id, req.body)))

  app.post('/api/document', ctx.localRead(async request => {
    const session = ctx.sessionView(request.get('authorization'))
    const { specId, path } = documentRequestSchema.parse(request.body)
    await requireSpec(ctx, request, specId)
    if (!/\.(md|markdown)$/i.test(path)) throw new WorkbenchError('NOT_FOUND', '目标文档不可读。', 404)
    return ctx.workbench.document(specId, path, { interactionOnly: session?.readOnly ?? true })
  }))

  app.post('/api/specs/registrations', ctx.localRead(async (request, signal) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (!view || view.readOnly || (view.kind !== 'owner' && view.kind !== 'local'))
      throw new WorkbenchError('FORBIDDEN', '请在本机工作台管理 Spec 登记。', 403)
    const change = registrationChange.parse(request.body)
    await ctx.specReads.syncTeam(true, signal)
    for (const projectId of new Set(change.targets.map(target => target.projectId))) {
      await checkProjectAccess(ctx, request, projectId, 'write')
    }
    signal.throwIfAborted()
    return changeRegistrations(ctx.specGovernance, ctx.specReads, change)
  }))

  app.post('/api/work-items', ctx.localRead(async request =>
    ctx.specReads.workItems(request.body, await readableProjects(ctx, request), ctx.sessionView(request.get('authorization'))?.specId ?? undefined)))

  app.get('/api/specs/:id/source', ctx.localRead(async request => {
    const id = identifier.parse(request.params.id)
    await requireSpec(ctx, request, id)
    return ctx.workbench.source(id)
  }))

  app.post('/api/specs/:id/preview', ctx.localRead(async (request, signal) => {
    const id = opaqueId.parse(request.params.id)
    const authorization = request.get('authorization')
    const dsh = ctx.sessionView(authorization)?.kind === 'dsh'
    await requireSpec(ctx, request, id)
    const { target } = previewRequestSchema.parse(request.body)
    const bundle = ctx.workbench.previewPrototype(id, target)
    // The static preview has its own loopback origin. Closing the DSH bridge
    // must also invalidate existing preview URLs and their session cookies.
    const active = dsh ? () => ctx.sessionView(authorization)?.kind === 'dsh' : undefined
    return previews.open(bundle, ctx.getSession()!.origin, signal, active)
  }))

  app.get('/api/specs/:id/checkout', ctx.localRead(async request => {
    const id = opaqueId.parse(request.params.id)
    await requireSpec(ctx, request, id)
    if (request.get('x-yss-dsh-client') === 'dsh-runtime-only-v1' &&
        ctx.sessionView(request.get('authorization'))?.kind === 'owner')
      return ctx.specGovernance.dshSessionCheckout(id)
    return ctx.specGovernance.specCheckout(id)
  }))

  app.post('/api/spec-edit', ctx.localRead(async (request) => {
    const body = request.body as { action?: unknown, specId?: unknown } | undefined
    if (typeof body?.specId === 'string') {
      const { spec } = await requireSpec(ctx, request, opaqueId.parse(body.specId))
      if (body.action === 'execute') await checkProjectAccess(ctx, request, String(spec.projectId), 'write')
    }
    const writeClaim =
      body?.action === 'execute' && typeof body.specId === 'string'
        ? await ctx.queue.acquireImmediateWrite(
            getRoot(ctx.workbench.project(String(ctx.workbench.spec(opaqueId.parse(body.specId)).projectId))),
            'Spec 直接编辑',
          )
        : null
    try {
      return ctx.specGovernance.specEdit(request.body)
    } finally {
      writeClaim?.release()
    }
  }))

  app.post('/api/spec-review', ctx.localRead(async request => {
    await requireSpec(ctx, request, opaqueId.parse(request.body?.specId))
    return ctx.specGovernance.specReview(request.body)
  }))

  app.post('/api/dsh-proposal', ctx.localRead(async (request) => {
    const body = request.body as { basis?:{specId?: unknown},operation?:{action?:string} } | undefined
    const specId = body?.basis?.specId
    if (typeof specId === 'string') {
      const { spec } = await requireSpec(ctx, request, opaqueId.parse(specId))
      if (body?.operation?.action === 'apply') await checkProjectAccess(ctx, request, String(spec.projectId), 'write')
    }
    const writeClaim =
      typeof specId === 'string' && body?.operation?.action==='apply'
        ? await ctx.queue.acquireImmediateWrite(
            getRoot(ctx.workbench.project(String(ctx.workbench.spec(opaqueId.parse(specId)).projectId))),
            'DSH 提案直接写入',
          )
        : null
    try {
      return ctx.specGovernance.dshProposal(request.body)
    } finally {
      writeClaim?.release()
    }
  }))

  function runHistory(request: Request, specId: string) {
    const query = runHistoryQuerySchema.parse(request.query)
    ctx.workbench.spec(specId)
    return ctx.specGovernance.receiptHistory(specId, query.requestId, query.sessionId)
  }

  app.get('/api/specs/:id/runs', (request, response) => response.json(runHistory(request, opaqueId.parse(request.params.id))))

  app.get('/api/dsh-view/runs', (request, response) => {
    const { specId, requestId, sessionId, summary } = dshViewRunsQuerySchema.parse(request.query)
    ctx.workbench.spec(specId)
    const result = ctx.specGovernance.receiptHistory(specId, requestId, sessionId)
    if (!summary) return response.json(result)
    // The guest lists native sessions without receiving file contents or checkout paths.
    const seen = new Set<string>()
    const items = result.items.flatMap(row => {
      if (typeof row.sessionId !== 'string' || !row.sessionId.startsWith('yss-local-draft-' + specId + '-') ||
          seen.has(row.sessionId)) return []
      seen.add(row.sessionId)
      return [{ sessionId: row.sessionId, updatedAt: row.updatedAt, status: row.status, specDigest: row.specDigest,
        mode: 'mode' in row ? row.mode : 'edit' }]
    })
    response.json({ items, truncated: result.total > result.items.length })
  })

  app.get('/api/specs/:id/file', async (request, response, next) => {
    try {
      const { spec, project } = await requireSpec(ctx, request, opaqueId.parse(request.params.id))
      const root = getRoot(project)
      sendArtifact(response, currentArtifactFile(request.query, () => ctx.workbench.captureVersion(spec, root),
        path => ctx.workbench.latestArtifactFile(spec, root, path)))
    } catch (error) { next(error) }
  })

  app.post('/api/commands', ctx.localRead(async (request, signal) => {
    const action = request.body?.action
    if (['editSpec','visitSpec','advanceSpec','setStageRecord','respondQuestion','confirmContent','retryLedgerFlush','exportSpecLedger'].includes(action?.kind))
      throw new WorkbenchError('GONE', 'Spec 流程操作已停用。请在原工程或会话中记录事实。', 410)
    if (action?.kind === 'deleteProject') {
      const access = interactiveWorkspaceAccess(ctx, request)
      if (!access) throw new WorkbenchError('FORBIDDEN', '仅本机有写权限的用户可以删除工程。', 403)
      await access(identifier.parse(action.projectId), 'write')
      signal.throwIfAborted()
    }
    if (typeof action?.specId === 'string') {
      const spec = ctx.workbench.spec(identifier.parse(action.specId))
      const prior = ctx.jobLedger.requestReceipt(identifier.parse(request.body.requestId))
      await checkProjectAccess(ctx, request, String(spec.projectId), prior.requestDigest ? 'read' : 'write')
    }
    const result = ctx.workbench.command(request.body)
    const actionKind = (request.body as { action?: { kind?: unknown } } | undefined)?.action?.kind
    const projectId = (result as { projectId?: unknown } | undefined)?.projectId
    if (actionKind === 'addProject' && typeof projectId === 'string' && ctx.health.snapshot().status !== 'stalled') {
      ctx.specSync.request([projectId], undefined, false)
    }
    return result
  }))

  async function checkReceiptAccess(request: Request, result: Record<string, unknown>, mode: 'read' | 'write') {
    if (!result.projectId && !result.specId) return
    const scope = ctx.sessionView(request.get('authorization'))?.specId
    if (result.specId && ((scope && scope !== result.specId) || ctx.workbench.spec(String(result.specId)).projectId !== result.projectId))
      throw new WorkbenchError('FORBIDDEN', '回执归属无法核实。', 403)
    await checkProjectAccess(ctx, request, String(result.projectId), mode)
  }

  app.get(['/api/receipts', '/api/receipts/:id'], ctx.localRead(async (request) => {
    const receipt = ctx.jobLedger.requestReceipt(identifier.parse(request.params.id ?? request.query.requestId))
    const result = receipt.result
    if (result && receipt.requestDigest) {
      await checkReceiptAccess(request, result, 'read')
      if (result.specId) return { ...receipt, result: ctx.workbench.checkedReceipt(String(result.specId), result) }
    }
    return receipt
  }))

  app.post('/api/receipts/:id/match', ctx.localRead(async (request) => {
    if (ctx.sessionView(request.get('authorization'))?.readOnly)
      throw new WorkbenchError('FORBIDDEN', '只读会话不支持核对写入请求。', 403)
    const id = identifier.parse(request.params.id)
    const receipt = ctx.jobLedger.requestReceipt(id)
    if (receipt.result && receipt.requestDigest) await checkReceiptAccess(request, receipt.result, 'read')
    return ctx.workbench.matchReceipt(id, request.body)
  }))

  app.post('/api/receipts/:id/ack', ctx.localRead(async (request) => {
    const requestId = identifier.parse(request.params.id)
    const receipt = ctx.jobLedger.requestReceipt(requestId)
    if (receipt.result && receipt.requestDigest) await checkReceiptAccess(request, receipt.result, 'write')
    ctx.jobLedger.acknowledgeRequest(requestId)
    return { acknowledged: true }
  }))

  app.get('/api/requests', ctx.localRead(async (request) => {
    const pending = ctx.jobLedger.pendingRequests()
    const scope = ctx.sessionView(request.get('authorization'))?.specId
    const access = new Map<string, Promise<void>>()
    const ledgerCache = new Map<string, RepoLedgerSnapshot>()
    const items = []
    for (const item of pending.items) {
      try {
        if (typeof item.jobId === 'string') ctx.delivery.checkJobVisibility(ctx.jobLedger.readJob(item.jobId, true))
        if (item.kind === 'mutation' && item.result) {
          const result = item.result as Record<string, unknown>
          // The old Spec mutation queue has no counterpart in the reader.
          if (result.specId && (result.registered !== true || (scope && scope !== result.specId))) continue
          if (typeof result.projectId === 'string') {
            const projectId = result.projectId
            if (!access.has(projectId)) access.set(projectId, checkProjectAccess(ctx, request, projectId, 'read'))
            await access.get(projectId)
          }
          if (result.specId) {
            items.push({ ...item, result: ctx.workbench.checkedReceipt(String(result.specId), result, ledgerCache) })
            continue
          }
        }
        items.push(item)
      } catch { /* Never disclose an inaccessible project or an ambiguous receipt through the list. */ }
    }
    return { total: items.length, items }
  }))
}

const syncScopeKind = wireObject({ kind: z.enum(['all', 'projects', 'home', 'spec']) })
const syncProjectIds = z.array(identifier).max(1000)

function parseSyncScope(input: unknown) {
  // Validate the original payload so unknown filters cannot silently widen the scope.
  const { kind } = syncScopeKind.parse(input)
  const label = 'Spec 同步范围'
  switch (kind) {
    case 'all':
      return parseSecurityConstraintObject({ kind: z.literal(kind) }, input, label)
    case 'projects':
      return parseSecurityConstraintObject({ kind: z.literal(kind), projectIds: syncProjectIds.min(1) }, input, label)
    case 'home':
      return parseSecurityConstraintObject({
        kind: z.literal(kind), homeId: identifier, projectIds: syncProjectIds.optional(),
      }, input, label)
    case 'spec':
      return parseSecurityConstraintObject({ kind: z.literal(kind), specId: identifier }, input, label)
  }
}

function registerSpecSync(app: Express, ctx: SpecRoutesContext) {
  function local(request: Request) {
    const view = ctx.sessionView(request.get('authorization'))
    if (!view || view.readOnly || !['owner', 'local'].includes(view.kind) || view.jobId || view.specId ||
        request.get('x-yss-delegated-by') || request.get('x-yss-project-role') === 'view')
      throw new WorkbenchError('FORBIDDEN', '请在有管理权限的本机工作台同步。', 403)
    ctx.assertActive()
  }

  // Never include an inaccessible project's paths, counts or identifiers in a shared result.
  async function authorized(request: Request, projectIds: string[], write: boolean) {
    const ids: string[] = []
    for (const id of projectIds) {
      try {
        await checkProjectAccess(ctx, request, id, write ? 'write' : 'read')
        ids.push(id)
      } catch (cause) {
        if (projectIds.length < 2 || request.get('x-yss-allowed-projects') !== undefined ||
            (cause instanceof WorkbenchError && cause.code === 'SERVICE_STALLED') ||
            (request.destroyed && !request.complete)) throw cause
      }
    }
    local(request)
    if (!ids.length && projectIds.length) throw new WorkbenchError('FORBIDDEN', '当前范围的工程权限无法核实。', 403)
    return { ids, skipped: projectIds.length - ids.length }
  }

  async function resolve(request: Request, scope: ReturnType<typeof parseSyncScope>, write: boolean) {
    local(request)
    let ids = ctx.specSync.activeIds()
    const unavailable = new Set<string>()
    let specId: string | undefined
    if (scope.kind === 'spec') {
      specId = scope.specId
      const spec = ctx.workbench.spec(scope.specId)
      ids = ids.filter(id => spec.active && spec.projectId === id)
    } else if (scope.kind === 'projects' || scope.kind === 'home') {
      if (scope.projectIds) ids = ids.filter(id => scope.projectIds!.includes(id))
      if (scope.kind === 'home') {
        const home = (await ctx.specGovernance.listHomes(scope.homeId)).homes[0]
        if (!home || home.stale || home.sourceError)
          throw new WorkbenchError('CONFLICT', 'Home 绑定已失效，请重新核对。', 409)
        // Saved but currently unverifiable bindings must not be scanned or silently counted as success.
        for (const binding of home.bindings) {
          if (binding.projectId && !home.projectIds.includes(binding.projectId)) unavailable.add(binding.projectId)
        }
        ids = ids.filter(id => home.projectIds.includes(id) || unavailable.has(id))
      }
    }
    if (write && !ids.length) throw new WorkbenchError('CONFLICT', '当前范围没有可同步的启用工程或规格。', 409)
    return { ...await authorized(request, ids, write), specId, unavailable }
  }

  app.post('/api/workbench/spec-sync', async (request, response, next) => {
    try {
      const { ids, specId, skipped, unavailable } = await resolve(request, parseSyncScope(request.body), true)
      const origins = await readableProjects(ctx, request)
      local(request)
      const { runId } = ctx.specSync.request(ids, specId, true, skipped, unavailable, origins)
      response.status(202).json({ runId })
    } catch (error) { next(error) }
  })
  app.get('/api/workbench/spec-sync/status', ctx.localRead(async request => {
    local(request)
    if (request.query.runId !== undefined) {
      const run = ctx.specSync.lookup(identifier.parse(request.query.runId))
      const { ids, skipped } = await authorized(request, run.targets.map(target => target.projectId), false)
      const allowed = await readableProjects(ctx, request)
      const current = ctx.specSync.lookup(run.runId)
      const results = ctx.specSync.visible(current.results.filter(row => ids.includes(row.projectId)), allowed)
      if (!skipped) return { ...current, results }
      return { ...current, skipped: skipped + current.skipped, status: current.finishedAt ? 'partial' : 'running',
        targets: current.targets.filter(row => ids.includes(row.projectId)),
        results }
    }
    const { projectIds, ...rest } = request.query
    const { ids, specId, skipped, unavailable } = await resolve(request, parseSyncScope({
      ...rest, ...(projectIds === undefined ? {} : { projectIds: Array.isArray(projectIds) ? projectIds : [projectIds] }),
    }), false)
    const allowed = await readableProjects(ctx, request)
    return { results: ctx.specSync.visible(ctx.specSync.status(ids, specId, unavailable), allowed, true), skipped }
  }))
}
