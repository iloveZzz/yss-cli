import type { Express, Request, Response } from 'express'
import { z } from 'zod'
import { bindHome } from '../../../contexts/spec-governance/index.js'
import {
  currentArtifactFile,
  recommendSpecStatus,
  type CapturedFile,
} from '../../../contexts/spec-governance/index.js'
import { localAdoptedSource, localIssueRound, readLocalLifecycleSync } from '../../../contexts/spec-governance/index.js'
import { localLifecycle } from '../../../kernel/storage/local-records.js'
import {
  discoverProjectSpecs,
  readProjectSummary,
  syncAllActiveProjectSpecs,
  syncConventionalProjectSpecs,
} from '../../../contexts/spec-governance/index.js'
import { identifier, opaqueId } from '../../../protocol.js'
import { wireObject } from '../../../protocol/wire.js'
import { dshProposal, specCheckout, specEdit, specReview } from '../../../contexts/spec-governance/index.js'
import { getRoot } from '../../../contexts/spec-governance/index.js'
import type { ServerContext } from '../context.js'
import type { PrototypePreview } from '../prototype-preview.js'

const nodeSpecsQuerySchema = wireObject({
  q: z.string().max(120).optional(),
  project: opaqueId.optional(),
})

const resolveSpecQuerySchema = wireObject({
  root: z.string().min(1).max(4096),
  source: z.string().min(1).max(4096),
})

const specClausesQuerySchema = wireObject({
  scope: z.enum(['disk', 'adopted']).optional(),
  includeInactive: z.enum(['true', 'false', '1', '0']).optional(),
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
    const result = ctx.workbench.register(request.body)
    response.json(result)
  })

  app.get('/api/specs/resolve', (request, response) => {
    const query = resolveSpecQuerySchema.parse(request.query)
    response.json(ctx.workbench.resolveSpecBySource(query.root, query.source))
  })

  app.get('/api/specs/:id/clauses', ctx.localRead(async (request, signal) => {
    const specId = identifier.parse(request.params.id)
    const query = specClausesQuerySchema.parse(request.query)
    return ctx.specClauses.readSpecClauses(specId, {
      scope: query.scope,
      includeInactive: query.includeInactive === 'true' || query.includeInactive === '1',
      signal,
    })
  }))

  app.get('/api/team/specs/:id/clauses', ctx.localRead(async (request) => {
    const teamSpecId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/).parse(request.params.id)
    return ctx.specClauses.readTeamSpecClauses(teamSpecId)
  }))

  const parseGlobalClausesGetQuery = (raw: Request['query']) => {
    const asList = (v: unknown): string[] =>
      Array.isArray(v) ? v.flatMap(item => String(item).split(',')).map(s => s.trim()).filter(Boolean)
        : typeof v === 'string' ? v.split(',').map(s => s.trim()).filter(Boolean) : []
    const asBool = (v: unknown): boolean | undefined =>
      v === 'true' || v === '1' ? true : v === 'false' || v === '0' ? false : undefined
    const asInt = (v: unknown): number | undefined => {
      if (typeof v !== 'string' || !v.trim()) return undefined
      const n = Number.parseInt(v, 10)
      return Number.isSafeInteger(n) ? n : undefined
    }
    return {
      ...(typeof raw.dimension === 'string' ? { dimension: raw.dimension } : {}),
      ...(typeof raw.q === 'string' ? { q: raw.q } : {}),
      ...(raw.projectIds !== undefined ? { projectIds: asList(raw.projectIds) } : {}),
      ...(raw.teamProjectIds !== undefined ? { teamProjectIds: asList(raw.teamProjectIds) } : {}),
      ...(raw.specIds !== undefined ? { specIds: asList(raw.specIds) } : {}),
      ...(typeof raw.activity === 'string' ? { activity: raw.activity } : {}),
      ...(asBool(raw.includeClosed) !== undefined ? { includeClosed: asBool(raw.includeClosed) } : {}),
      ...(raw.contentStatuses !== undefined ? { contentStatuses: asList(raw.contentStatuses) } : {}),
      ...(raw.statusBuckets !== undefined ? { statusBuckets: asList(raw.statusBuckets) } : {}),
      ...(raw.authoritySources !== undefined ? { authoritySources: asList(raw.authoritySources) } : {}),
      ...(typeof raw.coverage === 'string' ? { coverage: raw.coverage } : {}),
      ...(asBool(raw.hasPendingOq) !== undefined ? { hasPendingOq: asBool(raw.hasPendingOq) } : {}),
      ...(asBool(raw.hasDrift) !== undefined ? { hasDrift: asBool(raw.hasDrift) } : {}),
      ...(asBool(raw.includePureTeam) !== undefined ? { includePureTeam: asBool(raw.includePureTeam) } : {}),
      ...(asInt(raw.offset) !== undefined ? { offset: asInt(raw.offset) } : {}),
      ...(asInt(raw.limit) !== undefined ? { limit: asInt(raw.limit) } : {}),
    }
  }

  app.get('/api/clauses', ctx.localRead(async (request, signal) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (!view?.readOnly && ctx.health.snapshot().status !== 'stalled') {
      await syncAllActiveProjectSpecs(ctx.workbench, signal)
    }
    return ctx.specClauses.queryGlobalClauses(parseGlobalClausesGetQuery(request.query), signal)
  }))

  app.post('/api/clauses/query', ctx.localRead(async (request, signal) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (!view?.readOnly && ctx.health.snapshot().status !== 'stalled') {
      await syncAllActiveProjectSpecs(ctx.workbench, signal)
    }
    return ctx.specClauses.queryGlobalClauses(request.body ?? {}, signal)
  }))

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
      await syncAllActiveProjectSpecs(ctx.workbench, signal, { force: true })
    }
    return value
  }))

  app.post('/api/home/bind', ctx.localRead(async (request, signal) => {
    const value = await bindHome(ctx.workbench, request.body)
    if (ctx.health.snapshot().status !== 'stalled') {
      await syncAllActiveProjectSpecs(ctx.workbench, signal, { force: true })
    }
    return value
  }))

  app.get('/api/node-specs', (request, response) => {
    const query = nodeSpecsQuerySchema.parse(request.query)
    const keyword = (query.q || '').toLowerCase()
    const catalog = ctx.workbench.catalog()
    const projects = new Map(catalog.projects.filter(item => item.active).map(item => [item.id, item]))
    const matches = catalog.specs.filter(record =>
      record.active && projects.has(record.projectId) &&
      (!query.project || query.project === record.projectId) &&
      (!keyword || [record.title, record.sourcePath].some(value => String(value).toLowerCase().includes(keyword))))
    const allConfirmations = ctx.specGovernance.listConfirmations()
    const ledgerCache = new Map()
    const items = matches.slice(0, 50).map(record => {
      const content = ctx.workbench.specView(record, allConfirmations, ledgerCache).content
      return {
        specId: record.id, title: record.title, projectId: record.projectId, projectName: projects.get(record.projectId)?.name,
        contentStatus: content.status, nextAction: record.nextAction,
      }
    })
    response.json({ items, total: matches.length })
  })

  app.get('/api/specs/:id/status', ctx.localRead(async (request, signal) => {
    await ctx.specReads.syncTeam(false, signal)
    const specId = identifier.parse(request.params.id)
    const spec = ctx.workbench.spec(specId)
    const project = ctx.workbench.project(String(spec.projectId))
    const view = ctx.specGovernance.specView(spec)
    const row = ctx.specReads.specRow(specId)
    const stageRecords = ctx.specGovernance.listStageRecords(specId)
    const goalState = row?.item.goalState ?? (view.sourceHealth !== 'available' ? 'unverified' : 'missing')
    const verificationReason = row?.item.verificationReason
    const effectiveProgress = row?.progress
    const effective = {
      status: effectiveProgress?.status ?? 'unmarked',
      primaryStage: effectiveProgress?.primaryStage ?? 'unmarked',
      activeStages: effectiveProgress?.activeStages ?? [],
      source: effectiveProgress?.sourceKind ?? null,
      validity: effectiveProgress?.validity ?? null,
      attention: row?.attention ?? [],
      goalState,
      ...(verificationReason ? { verificationReason } : {}),
      goalVersion: effectiveProgress?.goalVersion ?? null,
      nextAction: effectiveProgress?.nextAction ?? '',
      blocker: effectiveProgress?.blocker ?? '',
      ...(effectiveProgress?.acceptance ? { acceptance: effectiveProgress.acceptance } : {}),
      ...(effectiveProgress?.teamFreshness ? { teamFreshness: effectiveProgress.teamFreshness } : {}),
      ...(effectiveProgress?.teamReadAt ? { teamReadAt: effectiveProgress.teamReadAt } : {}),
    }
    const personal = {
      stage: String(spec.stage ?? 'unmarked'),
      status: String(spec.status ?? 'unmarked'),
      nextAction: String(spec.nextAction ?? ''),
      blocker: String(spec.blocker ?? ''),
      notes: String(spec.notes ?? ''),
      stages: stageRecords,
    }
    return {
      ...view,
      specId: spec.id,
      projectId: project.id,
      title: spec.title,
      sourcePath: spec.sourcePath,
      projectRoot: project.rootPath,
      revision: ctx.specGovernance.revision(),
      readAt: new Date().toISOString(),
      active: Boolean(project.active && spec.active),
      goalState,
      ...(verificationReason ? { verificationReason } : {}),
      effective,
      personal,
      stageRecords,
      progress: {
        ...(effectiveProgress ?? {}),
        sourceKind: effectiveProgress?.sourceKind ?? null,
        goalState,
        ...(verificationReason ? { verificationReason } : {}),
        nextAction: effectiveProgress?.nextAction || String(spec.nextAction ?? ''),
        blocker: effectiveProgress?.blocker || String(spec.blocker ?? ''),
      },
    }
  }))

  app.get('/api/specs/:id/recommend-status', ctx.localRead(async (request, signal) => {
    await ctx.specReads.syncTeam(false, signal)
    const specId = identifier.parse(request.params.id)
    const spec = ctx.workbench.spec(specId)
    const project = ctx.workbench.project(String(spec.projectId))
    const view = ctx.specGovernance.specView(spec)
    const row = ctx.specReads.specRow(specId)
    const stageRecords = ctx.specGovernance.listStageRecords(specId)
    const effectiveProgress = row?.progress
    const goalState = row?.item.goalState ?? (view.sourceHealth !== 'available' ? 'unverified' : 'missing')
    return recommendSpecStatus({
      spec: {
        id: String(spec.id),
        projectId: String(spec.projectId),
        title: String(spec.title),
        sourcePath: String(spec.sourcePath),
        active: spec.active === true,
        stage: String(spec.stage ?? 'unmarked'),
        status: String(spec.status ?? 'unmarked'),
        nextAction: String(spec.nextAction ?? ''),
        blocker: String(spec.blocker ?? ''),
      },
      project: {
        id: String(project.id),
        name: String(project.name),
        rootPath: String(project.rootPath),
        active: project.active === true,
      },
      sourceHealth: view.sourceHealth,
      sourceMessage: view.sourceMessage,
      content: {
        status: view.content.status,
        scope: view.content.scope,
        canConfirm: view.content.canConfirm,
        blockers: view.content.blockers,
        metadataError: view.content.metadataError,
        artifactDigest: view.content.artifactDigest,
        needsReconfirmation: view.content.needsReconfirmation,
        materialChanges: view.content.materialChanges,
        questions: view.content.questions,
        ledger: view.content.ledger,
      },
      effective: {
        status: effectiveProgress?.status ?? 'unmarked',
        primaryStage: effectiveProgress?.primaryStage ?? 'unmarked',
        activeStages: effectiveProgress?.activeStages ?? [],
        source: effectiveProgress?.sourceKind ?? null,
        validity: effectiveProgress?.validity ?? null,
        attention: row?.attention ?? [],
        goalState,
        verificationReason: row?.item.verificationReason,
        goalVersion: effectiveProgress?.goalVersion ?? null,
        nextAction: effectiveProgress?.nextAction ?? '',
        blocker: effectiveProgress?.blocker ?? '',
      },
      personalStages: stageRecords,
    })
  }))

  app.get('/api/drafts', (request, response) => response.json(ctx.drafts.list(request.query)))
  app.get('/api/drafts/:id', (request, response) => response.json(ctx.drafts.read(request.params.id)))
  app.post('/api/targets', (request, response) => response.json(ctx.workbench.editableTarget(request.body)))

  app.put('/api/drafts/:id', (request, response) => {
    const draft = ctx.drafts.save(request.params.id, request.body)
    response.json(draft)
  })

  app.delete('/api/drafts/:id', (request, response) => {
    const outcome = ctx.drafts.remove(request.params.id, request.body)
    response.json(outcome)
  })

  app.post('/api/document', (request, response) => {
    const { specId, path } = documentRequestSchema.parse(request.body)
    response.json(ctx.workbench.document(specId, path))
  })

  app.get('/api/specs/:id/lifecycle', ctx.localRead(async (request, signal) => {
    await ctx.specReads.syncTeam(false, signal)
    const specId = identifier.parse(request.params.id)
    const base = localLifecycle(ctx.workbench, specId)
    const spec = ctx.workbench.spec(specId)
    const row = ctx.specReads.specRow(specId)
    const stageRecords = ctx.specGovernance.listStageRecords(specId)
    const effectiveProgress = row?.progress
    const goalState = row?.item.goalState ?? 'missing'
    const archiveModulePath = '../../../contexts/spec-governance/index.js'
    const archiveMod = await (import(archiveModulePath) as Promise<{
      readLocalArchive?: (wb: typeof ctx.workbench, id: string, sig: AbortSignal) => Promise<{ progress?: unknown } | undefined>
    }>).catch(() => null)
    const archived = archiveMod?.readLocalArchive
      ? await archiveMod.readLocalArchive(ctx.workbench, specId, signal).catch(() => undefined)
      : undefined
    return {
      ...base,
      revision: ctx.specGovernance.revision(),
      goalState,
      ...(row?.item.verificationReason ? { verificationReason: row.item.verificationReason } : {}),
      effective: {
        status: effectiveProgress?.status ?? 'unmarked',
        primaryStage: effectiveProgress?.primaryStage ?? 'unmarked',
        activeStages: effectiveProgress?.activeStages ?? [],
        source: effectiveProgress?.sourceKind ?? null,
        validity: effectiveProgress?.validity ?? null,
        attention: row?.attention ?? [],
        goalState,
        ...(row?.item.verificationReason ? { verificationReason: row.item.verificationReason } : {}),
        goalVersion: effectiveProgress?.goalVersion ?? null,
        nextAction: effectiveProgress?.nextAction ?? '',
        blocker: effectiveProgress?.blocker ?? '',
        ...(effectiveProgress?.acceptance ? { acceptance: effectiveProgress.acceptance } : {}),
      },
      personal: {
        stage: String(spec.stage ?? 'unmarked'),
        status: String(spec.status ?? 'unmarked'),
        nextAction: String(spec.nextAction ?? ''),
        blocker: String(spec.blocker ?? ''),
        notes: String(spec.notes ?? ''),
        stages: stageRecords,
      },
      progress: archived?.progress ?? null,
    }
  }))

  app.get('/api/specs/:id/activity', (request, response) => {
    response.json(ctx.runActivity.list(opaqueId.parse(request.params.id), request.query))
  })

  app.get('/api/specs/:id/lifecycle-issue', (request, response) => {
    response.json(localIssueRound(ctx.workbench, identifier.parse(request.params.id), request.query))
  })

  app.get('/api/specs/:id/lifecycle-sync', (request, response) => {
    response.json(readLocalLifecycleSync(ctx.workbench, identifier.parse(request.params.id), request.query))
  })

  app.get('/api/specs/:id/lifecycle-adopted', (request, response) => {
    response.json(localAdoptedSource(ctx.workbench, identifier.parse(request.params.id), request.query))
  })

  app.get('/api/specs/:id/content', (request, response) => {
    const spec = ctx.workbench.spec(identifier.parse(request.params.id))
    response.json(ctx.specGovernance.specView(spec).content)
  })

  app.get('/api/specs/:id/request', (request, response) => {
    const view = ctx.sessionView(request.get('authorization'))
    const hideHostPaths = view?.kind === 'dsh' && view.readOnly
    response.json(ctx.workbench.requestMaterial(identifier.parse(request.params.id), { hideHostPaths }))
  })

  app.post('/api/work-items', ctx.localRead(async (request, signal) => {
    const view = ctx.sessionView(request.get('authorization'))
    if (!(view?.kind === 'dsh' && view.readOnly) && ctx.health.snapshot().status !== 'stalled') {
      await syncAllActiveProjectSpecs(ctx.workbench, signal)
    }
    await ctx.specReads.syncTeam(false, signal)
    return ctx.specReads.workItems(request.body)
  }))

  app.get('/api/specs/:id/detail', ctx.localRead(async (request, signal) => {
    await ctx.specReads.syncTeam(false, signal)
    const rev = ctx.specGovernance.revision()
    return {
      snapshot: ctx.workbench.snapshot(identifier.parse(request.params.id), ctx.specReads.progressBySpecId()),
      observationId: rev,
      specVersion: `node-${rev}`,
    }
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
    try {
      return specEdit(ctx.workbench, request.body)
    } finally {
      writeClaim?.release()
    }
  }))

  app.post('/api/spec-review', (request, response) => {
    try {
      response.json(specReview(ctx.workbench, request.body))
    } finally {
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
    try {
      return dshProposal(ctx.workbench, request.body)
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
    const { specId, requestId, sessionId } = dshViewRunsQuerySchema.parse(request.query)
    ctx.workbench.spec(specId)
    response.json(ctx.specGovernance.receiptHistory(specId, requestId, sessionId))
  })

  app.get('/api/specs/:id/confirmations', (request, response) => {
    const id = opaqueId.parse(request.params.id)
    ctx.workbench.spec(id)
    response.json(ctx.specGovernance.listConfirmationsWithManifest(id))
  })

  app.get('/api/confirmations/:id/artifacts', (request, response) => {
    response.json(ctx.specGovernance.confirmationManifest(request.params.id))
  })

  app.get('/api/confirmations/:id/file', (request, response) => {
    sendArtifact(response, ctx.specGovernance.historicalArtifactFile(request.params.id, request.query))
  })

  app.post('/api/confirmations/:id/preview', ctx.localRead((request, signal) => {
    const { target } = previewRequestSchema.parse(request.body)
    const bundle = ctx.specGovernance.historicalPrototype(opaqueId.parse(request.params.id), target)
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
    response.json(ctx.specGovernance.captureConfirmationSnapshot(id))
  })

  app.post('/api/specs/:id/diff', (request, response) => {
    const id = identifier.parse(request.params.id)
    response.json(ctx.specGovernance.confirmationDiff(id, request.body))
  })

  app.post('/api/commands', ctx.localRead(async (request, signal) => {
    const result = ctx.workbench.command(request.body)
    const actionKind = (request.body as { action?: { kind?: unknown } } | undefined)?.action?.kind
    const projectId = (result as { projectId?: unknown } | undefined)?.projectId
    if (actionKind === 'addProject' && typeof projectId === 'string' && ctx.health.snapshot().status !== 'stalled') {
      await syncConventionalProjectSpecs(ctx.workbench, projectId, signal, { force: true })
    }
    return result
  }))

  app.get(['/api/receipts', '/api/receipts/:id'], (request, response) => {
    response.json(ctx.jobLedger.requestReceipt(identifier.parse(request.params.id ?? request.query.requestId)))
  })

  app.post('/api/receipts/:id/match', (request, response) => {
    response.json(ctx.workbench.matchReceipt(identifier.parse(request.params.id), request.body))
  })

  app.post('/api/receipts/:id/ack', (request, response) => {
    const requestId = identifier.parse(request.params.id)
    ctx.jobLedger.acknowledgeRequest(requestId)
    response.json({ acknowledged: true })
  })

  app.get('/api/requests', (_request, response) => {
    const pending = ctx.jobLedger.pendingRequests()
    const items = pending.items.filter((item) => {
      if (typeof item.jobId !== 'string') return true
      try {
        ctx.delivery.checkJobVisibility(ctx.jobLedger.readJob(item.jobId, true))
        return true
      } catch {
        return false
      }
    })
    response.json({ total: items.length, items })
  })
}
