import type { Express, Request, Response } from 'express'
import { z } from 'zod'
import { receiptHistory } from '../../../history.js'
import { bindHome, importHome, listHomes } from '../../../home-maps.js'
import {
  confirmationDiff, currentArtifactFile, findConfirmation, historicalArtifactFile, historicalPrototype, manifest, saveSnapshot,
  type CapturedFile,
} from '../../../local-artifacts.js'
import { localAdoptedSource, localIssueRound } from '../../../local-issue-lifecycle.js'
import { readJob } from '../../../local-activities.js'
import { localLifecycle } from '../../../local-records.js'
import { discoverProjectSpecs, readProjectSummary } from '../../../project-reads.js'
import { digest, identifier, opaqueId } from '../../../protocol.js'
import { wireObject } from '../../../protocol/wire.js'
import { dshProposal, specCheckout, specEdit, specReview } from '../../../spec-edit.js'
import { getRoot } from '../../../workbench.js'
import type { ServerContext } from '../context.js'
import type { PrototypePreview } from '../prototype-preview.js'

const nodeSpecsQuerySchema = wireObject({
  q: z.string().max(120).optional(),
  project: opaqueId.optional(),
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
  specId: opaqueId,
  requestId: identifier.optional(),
  sessionId: z.string().max(250).optional(),
})

function sendArtifact(response: Response, file: CapturedFile): void {
  response.set('Content-Disposition', 'attachment').type(file.mime).send(file.bytes)
}

export function registerProjectAndSpecRoutes(app: Express, ctx: ServerContext, previews: PrototypePreview): void {
  app.post('/api/register', (request, response) => {
    const revision = ctx.store.revision()
    const result = ctx.workbench.register(request.body)
    if (revision !== ctx.store.revision()) ctx.bus.emit('directory')
    response.json(result)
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
    void listHomes(ctx.store).then(value => {
      ctx.assertActive()
      response.json(value)
    }).catch(next)
  })

  app.post('/api/home/import', (request, response) => {
    const revision = ctx.store.revision()
    const value = importHome(ctx.store, request.body)
    if (revision !== ctx.store.revision()) ctx.bus.emit('directory')
    response.json(value)
  })

  app.post('/api/home/bind', (request, response, next) => {
    void bindHome(ctx.workbench, request.body).then(value => {
      ctx.bus.emit('directory')
      response.json(value)
    }).catch(next)
  })

  app.get('/api/node-specs', (request, response) => {
    const query = nodeSpecsQuerySchema.parse(request.query)
    const keyword = (query.q || '').toLowerCase()
    const catalog = ctx.workbench.catalog()
    const projects = new Map(catalog.projects.filter(item => item.active).map(item => [item.id, item]))
    const matches = catalog.specs.filter(record =>
      record.active && projects.has(record.projectId) &&
      (!query.project || query.project === record.projectId) &&
      (!keyword || [record.title, record.sourcePath].some(value => String(value).toLowerCase().includes(keyword))))
    const items = matches.slice(0, 50).map(record => {
      const content = ctx.workbench.specView(record, []).content
      return {
        specId: record.id, title: record.title, projectId: record.projectId, projectName: projects.get(record.projectId)?.name,
        contentStatus: content.status, nextAction: record.nextAction,
      }
    })
    response.json({ items, total: matches.length })
  })

  app.get('/api/specs/:id/status', (request, response) => {
    const spec = ctx.workbench.spec(identifier.parse(request.params.id))
    const project = ctx.workbench.project(String(spec.projectId))
    const view = ctx.workbench.specView(spec, ctx.store.rows('confirmations'))
    response.json({
      ...view, specId: spec.id, projectId: project.id, title: spec.title,
      sourcePath: spec.sourcePath, projectRoot: project.rootPath, revision: ctx.store.revision(),
      active: spec.active, progress: { nextAction: spec.nextAction, blocker: spec.blocker },
    })
  })

  app.get('/api/drafts', (request, response) => response.json(ctx.drafts.list(request.query)))
  app.get('/api/drafts/:id', (request, response) => response.json(ctx.drafts.read(request.params.id)))
  app.post('/api/targets', (request, response) => response.json(ctx.workbench.editableTarget(request.body)))

  app.put('/api/drafts/:id', (request, response) => {
    const revision = ctx.store.revision()
    const draft = ctx.drafts.save(request.params.id, request.body)
    if (ctx.store.revision() !== revision) ctx.bus.emit('directory')
    response.json(draft)
  })

  app.delete('/api/drafts/:id', (request, response) => {
    const revision = ctx.store.revision()
    const outcome = ctx.drafts.remove(request.params.id, request.body)
    if (ctx.store.revision() !== revision) ctx.bus.emit('directory')
    response.json(outcome)
  })

  app.post('/api/document', (request, response) => {
    const { specId, path } = documentRequestSchema.parse(request.body)
    response.json(ctx.workbench.document(specId, path))
  })

  app.get('/api/specs/:id/lifecycle', ctx.localRead(async (request, signal) => {
    const specId = identifier.parse(request.params.id)
    const base = localLifecycle(ctx.workbench, specId)
    const archiveModulePath = '../../../local-progress-archive.js'
    const archiveMod = await (import(archiveModulePath) as Promise<{
      readLocalArchive?: (wb: typeof ctx.workbench, id: string, sig: AbortSignal) => Promise<{ progress?: unknown } | undefined>
    }>).catch(() => null)
    const archived = archiveMod?.readLocalArchive
      ? await archiveMod.readLocalArchive(ctx.workbench, specId, signal).catch(() => undefined)
      : undefined
    return {
      ...base,
      progress: archived?.progress ?? null,
    }
  }))

  app.get('/api/specs/:id/activity', (request, response) => {
    response.json(ctx.runActivity.list(opaqueId.parse(request.params.id), request.query))
  })

  app.get('/api/specs/:id/lifecycle-issue', (request, response) => {
    response.json(localIssueRound(ctx.workbench, identifier.parse(request.params.id), request.query))
  })

  app.get('/api/specs/:id/lifecycle-adopted', (request, response) => {
    response.json(localAdoptedSource(ctx.workbench, identifier.parse(request.params.id), request.query))
  })

  app.get('/api/specs/:id/content', (request, response) => {
    const spec = ctx.workbench.spec(identifier.parse(request.params.id))
    response.json(ctx.workbench.specView(spec, ctx.store.rows('confirmations')).content)
  })

  app.get('/api/specs/:id/request', (request, response) => {
    response.json(ctx.workbench.requestMaterial(identifier.parse(request.params.id)))
  })

  app.post('/api/work-items', (request, response) => response.json(ctx.specReads.workItems(request.body)))

  app.get('/api/specs/:id/detail', (request, response) => response.json({
    snapshot: ctx.workbench.snapshot(identifier.parse(request.params.id)),
    observationId: ctx.store.revision(),
    specVersion: `node-${ctx.store.revision()}`,
  }))

  app.get('/api/specs/:id/source', (request, response) => response.json(ctx.workbench.source(identifier.parse(request.params.id))))

  app.post('/api/specs/:id/preview', ctx.localRead((request, signal) => {
    const { target } = previewRequestSchema.parse(request.body)
    const bundle = ctx.workbench.previewPrototype(opaqueId.parse(request.params.id), target)
    return previews.open(bundle, ctx.getSession()!.origin, signal)
  }))

  app.get('/api/specs/:id/checkout', (request, response) => {
    response.json(specCheckout(ctx.workbench, opaqueId.parse(request.params.id)))
  })

  app.post('/api/spec-edit', ctx.localRead(async (request) => {
    const body = request.body as { action?: unknown, specId?: unknown } | undefined
    const writeClaim =
      body?.action === 'execute' && typeof body.specId === 'string'
        ? await ctx.queue.acquireImmediateWrite(
            getRoot(ctx.workbench.project(String(ctx.workbench.spec(opaqueId.parse(body.specId)).projectId))),
            'Spec 直接编辑',
          )
        : null
    const revision = ctx.store.revision()
    try {
      return specEdit(ctx.workbench, request.body)
    } finally {
      writeClaim?.release()
      if (revision !== ctx.store.revision()) ctx.bus.emit('directory')
    }
  }))

  app.post('/api/spec-review', (request, response) => {
    const revision = ctx.store.revision()
    try {
      response.json(specReview(ctx.workbench, request.body))
    } finally {
      if (revision !== ctx.store.revision()) ctx.bus.emit('directory')
    }
  })

  app.post('/api/dsh-proposal', ctx.localRead(async (request) => {
    const body = request.body as { specId?: unknown } | undefined
    const writeClaim =
      typeof body?.specId === 'string'
        ? await ctx.queue.acquireImmediateWrite(
            getRoot(ctx.workbench.project(String(ctx.workbench.spec(opaqueId.parse(body.specId)).projectId))),
            'DSH 提案直接写入',
          )
        : null
    const revision = ctx.store.revision()
    try {
      return dshProposal(ctx.workbench, request.body)
    } finally {
      writeClaim?.release()
      if (revision !== ctx.store.revision()) ctx.bus.emit('directory')
    }
  }))

  function runHistory(request: Request, specId: string) {
    const query = runHistoryQuerySchema.parse(request.query)
    ctx.workbench.spec(specId)
    return receiptHistory(ctx.store, specId, query.requestId, query.sessionId)
  }

  app.get('/api/specs/:id/runs', (request, response) => response.json(runHistory(request, opaqueId.parse(request.params.id))))

  app.get('/api/dsh-view/runs', (request, response) => {
    const { specId, requestId, sessionId } = dshViewRunsQuerySchema.parse(request.query)
    ctx.workbench.spec(specId)
    response.json(receiptHistory(ctx.store, specId, requestId, sessionId))
  })

  app.get('/api/specs/:id/confirmations', (request, response) => {
    const id = opaqueId.parse(request.params.id)
    ctx.workbench.spec(id)
    response.json(ctx.store.rows('confirmations').filter(item => item.specId === id).map(item => {
      const historical = manifest(ctx.store, String(item.id))
      return { ...item, baselineAvailable: historical.baselineAvailable, capturedAt: historical.snapshot?.capturedAt ?? null }
    }))
  })

  app.get('/api/confirmations/:id/artifacts', (request, response) => {
    response.json(manifest(ctx.store, request.params.id))
  })

  app.get('/api/confirmations/:id/file', (request, response) => {
    sendArtifact(response, historicalArtifactFile(ctx.store, request.params.id, request.query))
  })

  app.post('/api/confirmations/:id/preview', ctx.localRead((request, signal) => {
    const { target } = previewRequestSchema.parse(request.body)
    const bundle = historicalPrototype(ctx.store, opaqueId.parse(request.params.id), target)
    return previews.open(bundle, ctx.getSession()!.origin, signal)
  }))

  app.get('/api/specs/:id/file', (request, response) => {
    const spec = ctx.workbench.spec(opaqueId.parse(request.params.id))
    const root = getRoot(ctx.workbench.project(String(spec.projectId)))
    sendArtifact(response, currentArtifactFile(request.query, () => ctx.workbench.captureVersion(spec, root),
      path => ctx.workbench.latestArtifactFile(spec, root, path)))
  })

  app.post('/api/confirmations/:id/snapshot', (request, response) => {
    wireObject({}).parse(request.body ?? {})
    const id = identifier.parse(request.params.id)
    const prior = manifest(ctx.store, id)
    if (prior.snapshot) return response.json(prior)
    const record = findConfirmation(ctx.store, id)
    const spec = ctx.workbench.spec(record.specId)
    const captured = ctx.workbench.captureVersion(spec, getRoot(ctx.workbench.project(String(spec.projectId))))
    const result = ctx.store.mutate('confirmation-snapshot-' + id, digest.parse(record.artifactDigest), undefined, () => ({
      changed: true, result: { baselineAvailable: true, snapshot: saveSnapshot(ctx.store, record, captured) },
    }))
    ctx.bus.emit('directory')
    response.json(result)
  })

  app.post('/api/specs/:id/diff', (request, response) => {
    const id = identifier.parse(request.params.id)
    const spec = ctx.workbench.spec(id)
    response.json(confirmationDiff(ctx.store, id, request.body, () =>
      ctx.workbench.captureVersion(spec, getRoot(ctx.workbench.project(String(spec.projectId))))))
  })

  app.post('/api/commands', (request, response) => {
    const revision = ctx.store.revision()
    const result = ctx.workbench.command(request.body)
    if (revision !== ctx.store.revision()) ctx.bus.emit('directory')
    response.json(result)
  })

  app.get(['/api/receipts', '/api/receipts/:id'], (request, response) => {
    response.json(ctx.store.requestReceipt(identifier.parse(request.params.id ?? request.query.requestId)))
  })

  app.post('/api/receipts/:id/match', (request, response) => {
    response.json(ctx.workbench.matchReceipt(identifier.parse(request.params.id), request.body))
  })

  app.post('/api/receipts/:id/ack', (request, response) => {
    ctx.store.acknowledgeRequest(identifier.parse(request.params.id))
    response.json({ acknowledged: true })
  })

  app.get('/api/requests', (_request, response) => {
    const pending = ctx.store.pendingRequests()
    const items = pending.items.filter((item) => {
      if (typeof item.jobId !== 'string') return true
      try {
        ctx.delivery.checkJobVisibility(readJob(ctx.store, item.jobId, true))
        return true
      } catch {
        return false
      }
    })
    response.json({ total: items.length, items })
  })
}
