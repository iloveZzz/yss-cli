import { registerDiscussionRoutes } from './spec-discussion.js'
import { checkProjectAccess, interactiveWorkspaceAccess } from '../project-access.js'
import type { Express, Request, Response } from 'express'
import { z } from 'zod'
import {
  acceptedClauses,
  changeRegistrations,
  registrationChange,
  currentArtifactFile,
  discoverProjectSpecs,
  getRoot,
  readProjectSummary,
  recommendSpecStatus,
  type CapturedFile,
  type RepoLedgerSnapshot,
} from '../../../contexts/spec-governance/index.js'
import { localLifecycle } from '../../../kernel/storage/local-records.js'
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

export function registerProjectAndSpecRoutes(app: Express, ctx: SpecRoutesContext, previews: PrototypePreview): void {
  const checkBusinessAuthority = registerDiscussionRoutes(app, ctx)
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
    }
    // An unchanged title leaves the SQLite revision intact. The source, its
    // materials or the decision ledger can still have changed outside the app.
    if (result.refreshed === true) {
      try { ctx.refreshProjection() } catch {
        // Registration already committed. Keep the original receipt retryable.
        console.warn('Spec 已登记，当前列表未能同步更新，请刷新结果。')
      }
    }
    response.json(result)
  })

  app.get('/api/specs/resolve', (request, response) => {
    const query = resolveSpecQuerySchema.parse(request.query)
    response.json(ctx.workbench.resolveSpecBySource(query.root, query.source))
  })

  app.get('/api/specs/:id/clauses', ctx.localRead(async (request, signal) => {
    const specId = identifier.parse(request.params.id)
    const query = specClausesQuerySchema.parse(request.query)
    const result=await ctx.specClauses.readSpecClauses(specId, {
      scope: query.scope,
      includeInactive: query.includeInactive === 'true' || query.includeInactive === '1',
      signal,
    })
    const scope=acceptedClauses(ctx.workbench,ctx.workbench.spec(specId))
    return {...result,adoptedScope:scope&&{...scope,text:undefined}}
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
    return ctx.specClauses.queryGlobalClauses(parseGlobalClausesGetQuery(request.query), signal)
  }))

  app.post('/api/clauses/query', ctx.localRead(async (request, signal) => {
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
      const home = (await ctx.specGovernance.listHomes(String(value.id))).homes[0]
      if (home && !home.stale) ctx.specSync.request(home.projectIds, undefined, false)
    }
    return value
  }))

  app.post('/api/home/bind', ctx.localRead(async (request, signal) => {
    const value = await ctx.specGovernance.bindHome(request.body)
    if (ctx.health.snapshot().status !== 'stalled') {
      const home = (await ctx.specGovernance.listHomes(String(value.id))).homes[0]
      if (home && !home.stale) ctx.specSync.request(home.projectIds, undefined, false)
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
      status: row?.effectiveStatus ?? 'unmarked',
      primaryStage: effectiveProgress?.primaryStage ?? 'unmarked',
      activeStages: effectiveProgress?.activeStages ?? [],
      source: effectiveProgress?.sourceKind ?? null,
      validity: effectiveProgress?.validity ?? null,
      attention: row?.attention ?? [],
      goalState,
      ...(verificationReason ? { verificationReason } : {}),
      goalVersion: effectiveProgress?.goalVersion ?? null, goalSpecDigest:effectiveProgress?.specDigest,
      roundId: effectiveProgress?.roundId,
      toSign: effectiveProgress?.toSign, tasks: effectiveProgress?.tasks,
      pending: effectiveProgress?.pending,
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
        canConfirm: !view.content.adoptedScope && view.content.canConfirm,
        canDecide: row?.canDecide,
        hasUnadoptedChanges: view.content.hasUnadoptedChanges,
        adopted: view.content.adoptedScope ? {scope:view.content.adoptedScope.scope,artifactDigest:view.content.adoptedScope.digest} : view.content.confirmedVersion ? {
          scope: String(view.content.confirmedVersion.scope),
          artifactDigest: String(view.content.confirmedVersion.artifactDigest),
        } : undefined,
        blockers: view.content.blockers,
        metadataError: view.content.metadataError,
        artifactDigest: view.content.artifactDigest,
        needsReconfirmation: view.content.needsReconfirmation,
        materialChanges: view.content.materialChanges,
        questions: view.content.questions,
        ledger: view.content.ledger,
      },
      effective: {
        status: row?.effectiveStatus ?? 'unmarked',
        primaryStage: effectiveProgress?.primaryStage ?? 'unmarked',
        activeStages: effectiveProgress?.activeStages ?? [],
        source: effectiveProgress?.sourceKind ?? null,
        validity: effectiveProgress?.validity ?? null,
        attention: row?.attention ?? [],
        goalState,
        verificationReason: row?.item.verificationReason,
        goalVersion: effectiveProgress?.goalVersion ?? null, goalSpecDigest:effectiveProgress?.specDigest,
        roundId: effectiveProgress?.roundId,
        toSign: effectiveProgress?.toSign, tasks: effectiveProgress?.tasks,
        pending: effectiveProgress?.pending,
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
    const base = localLifecycle(ctx.workbench, ctx.specGovernance, specId)
    const spec = ctx.workbench.spec(specId)
    const row = ctx.specReads.specRow(specId)
    const stageRecords = ctx.specGovernance.listStageRecords(specId)
    const effectiveProgress = row?.progress
    const goalState = row?.item.goalState ?? 'missing'
    const archived = await ctx.specGovernance.readLocalArchive(specId, signal).catch(() => undefined)
    return {
      ...base,
      revision: ctx.specGovernance.revision(),
      goalState,
      ...(row?.item.verificationReason ? { verificationReason: row.item.verificationReason } : {}),
      effective: {
        status: row?.effectiveStatus ?? 'unmarked',
        primaryStage: effectiveProgress?.primaryStage ?? 'unmarked',
        activeStages: effectiveProgress?.activeStages ?? [],
        source: effectiveProgress?.sourceKind ?? null,
        validity: effectiveProgress?.validity ?? null,
        attention: row?.attention ?? [],
        goalState,
        ...(row?.item.verificationReason ? { verificationReason: row.item.verificationReason } : {}),
        goalVersion: effectiveProgress?.goalVersion ?? null, goalSpecDigest:effectiveProgress?.specDigest,
        roundId: effectiveProgress?.roundId,
        toSign: effectiveProgress?.toSign, tasks: effectiveProgress?.tasks,
        pending: effectiveProgress?.pending,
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
    response.json(ctx.specGovernance.localIssueRound(identifier.parse(request.params.id), request.query))
  })

  app.get('/api/specs/:id/lifecycle-sync', (request, response) => {
    response.json(ctx.specGovernance.readLocalLifecycleSync(identifier.parse(request.params.id), request.query))
  })

  app.get('/api/specs/:id/lifecycle-adopted', (request, response) => {
    response.json(ctx.specGovernance.localAdoptedSource(identifier.parse(request.params.id), request.query))
  })

  app.get('/api/specs/:id/content', (request, response) => {
    const spec = ctx.workbench.spec(identifier.parse(request.params.id))
    response.json(ctx.specGovernance.specView(spec).content)
  })

  app.get('/api/specs/:id/request', ctx.localRead(async(request,signal) => {
    const view = ctx.sessionView(request.get('authorization'))
    const hideHostPaths = view?.kind === 'dsh' && view.readOnly
    const id=identifier.parse(request.params.id)
    await ctx.specReads.syncTeam(false,signal)
    const material=ctx.workbench.requestMaterial(id,{hideHostPaths})
    const row=ctx.specReads.specRow(id)
    const progress=row?.progress
    const accepted=acceptedClauses(ctx.workbench,ctx.workbench.spec(id))
    const adopted = accepted?.digest ??
      (material.confirmation?.appliesTo !== 'historical' ? material.confirmation?.artifactDigest : undefined)
    const executable = progress?.roundId
      ? Boolean(adopted && !accepted?.unavailable.length && progress.specDigest === adopted && progress.teamFreshness === 'online')
      : undefined
    const lines=[material.text]
    if(progress?.roundId) lines.push('团队轮次 '+progress.roundId+' · '+progress.goalVersion+' · '+progress.teamFreshness)
    if(progress?.blocker) lines.push('当前阻塞 '+progress.blocker)
    if(progress?.nextAction) lines.push('下一步 '+progress.nextAction)
    if(accepted) {
      lines.push('本机按条款采用 '+accepted.scope+' · '+accepted.digest)
      if(accepted.changed.length) lines.push('文件另有未纳入变化 '+accepted.changed.join('、'))
      if(accepted.unavailable.length) lines.push('材料待核对 '+accepted.unavailable.join('、'))
      if(executable === false) lines.push('本机采用和团队执行范围尚未核实一致，请按实际受理范围续办。')
    }
    return {...material,adoptedScope:accepted,teamScopeMatched:executable,progress,effectiveStatus:row?.effectiveStatus,
      attention:row?.attention,text:lines.join('\n')}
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

  app.post('/api/work-items', ctx.localRead(async (request, signal) => {
    await ctx.specReads.syncTeam(false, signal)
    return ctx.specReads.workItems(request.body)
  }))

  app.get('/api/specs/:id/detail', ctx.localRead(async (request, signal) => {
    await ctx.specReads.syncTeam(false, signal)
    const rev = ctx.specGovernance.revision()
    const id = identifier.parse(request.params.id)
    return {
      snapshot: ctx.workbench.snapshot(identifier.parse(request.params.id), ctx.specReads.progressBySpecId()),
      observationId: ctx.observationId(),
      specVersion: ctx.specSync.specVersions[id] ?? `node-${rev}`,
    }
  }))

  app.get('/api/specs/:id/source', (request, response) => response.json(ctx.workbench.source(identifier.parse(request.params.id))))

  app.post('/api/specs/:id/preview', ctx.localRead((request, signal) => {
    const { target } = previewRequestSchema.parse(request.body)
    const bundle = ctx.workbench.previewPrototype(opaqueId.parse(request.params.id), target)
    return previews.open(bundle, ctx.getSession()!.origin, signal)
  }))

  app.get('/api/specs/:id/checkout', (request, response) => {
    response.json(ctx.specGovernance.specCheckout(opaqueId.parse(request.params.id)))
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
      return ctx.specGovernance.specEdit(request.body)
    } finally {
      writeClaim?.release()
    }
  }))

  app.post('/api/spec-review', (request, response) => {
    try {
      response.json(ctx.specGovernance.specReview(request.body))
    } finally {
    }
  })

  app.post('/api/dsh-proposal', ctx.localRead(async (request) => {
    const body = request.body as { basis?:{specId?: unknown},operation?:{action?:string} } | undefined
    const specId=body?.basis?.specId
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
    const action = request.body?.action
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
      if (!prior.requestDigest && (action.kind === 'confirmContent' || action.kind === 'respondQuestion'))
        await checkBusinessAuthority(request, action.specId, signal)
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
    if (result.specId && ctx.workbench.spec(String(result.specId)).projectId !== result.projectId)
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
    const action = request.body?.action
    if (ctx.sessionView(request.get('authorization'))?.readOnly &&
        !['advanceSpec', 'editSpec', 'setStageRecord', 'confirmContent', 'respondQuestion', 'retryLedgerFlush'].includes(action?.kind))
      throw new WorkbenchError('FORBIDDEN', '只读会话仅允许核对规格回执。', 403)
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
    const access = new Map<string, Promise<void>>()
    const ledgerCache = new Map<string, RepoLedgerSnapshot>()
    const items = []
    for (const item of pending.items) {
      try {
        if (typeof item.jobId === 'string') ctx.delivery.checkJobVisibility(ctx.jobLedger.readJob(item.jobId, true))
        if (item.kind === 'mutation' && item.result) {
          const result = item.result as Record<string, unknown>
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
      const { runId } = ctx.specSync.request(ids, specId, true, skipped, unavailable)
      response.status(202).json({ runId })
    } catch (error) { next(error) }
  })
  app.get('/api/workbench/spec-sync/status', ctx.localRead(async request => {
    local(request)
    if (request.query.runId !== undefined) {
      const run = ctx.specSync.lookup(identifier.parse(request.query.runId))
      const { ids, skipped } = await authorized(request, run.targets.map(target => target.projectId), false)
      const current = ctx.specSync.lookup(run.runId)
      if (!skipped) return current
      return { ...current, skipped: skipped + current.skipped, status: current.finishedAt ? 'partial' : 'running',
        targets: current.targets.filter(row => ids.includes(row.projectId)),
        results: current.results.filter(row => ids.includes(row.projectId)) }
    }
    const { projectIds, ...rest } = request.query
    const { ids, specId, skipped, unavailable } = await resolve(request, parseSyncScope({
      ...rest, ...(projectIds === undefined ? {} : { projectIds: Array.isArray(projectIds) ? projectIds : [projectIds] }),
    }), false)
    return { results: ctx.specSync.status(ids, specId, unavailable), skipped }
  }))
}
