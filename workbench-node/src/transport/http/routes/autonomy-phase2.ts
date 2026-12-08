import type { Express, Request } from 'express'
import { identifier, opaqueId } from '../../../protocol.js'
import type { ServerContext } from '../context.js'

export function registerAutonomyPhase2Routes(app: Express, ctx: ServerContext): void {
  // === Wave 3 FR-01 & FR-02: L1-Draft ===
  app.get('/api/l1-drafts', (request, response) => {
    const projectId = typeof request.query.projectId === 'string' && request.query.projectId
      ? identifier.parse(request.query.projectId) : undefined
    const specId = typeof request.query.specId === 'string' && request.query.specId
      ? identifier.parse(request.query.specId) : undefined
    const includeStale = request.query.includeStale === '1'
    response.json({ items: ctx.l1Drafts.list({ projectId, specId, includeStale }) })
  })

  app.get('/api/l1-drafts/:id', (request, response) => {
    response.json(ctx.l1Drafts.get(opaqueId.parse(request.params.id)))
  })

  app.post('/api/l1-drafts/ingest/mr-triage', (request, response) => {
    const out = ctx.l1Drafts.ingestMrTriage(request.body)
    if (out.created) ctx.bus.emit('directory')
    response.json(out)
  })

  app.post('/api/l1-drafts/ingest/team-return', (request, response) => {
    const out = ctx.l1Drafts.ingestTeamReturn(request.body)
    if (out.created) ctx.bus.emit('directory')
    response.json(out)
  })

  app.post('/api/l1-drafts/ingest/team-drift', (request, response) => {
    const out = ctx.l1Drafts.ingestTeamDrift(request.body)
    if (out.created) ctx.bus.emit('directory')
    response.json(out)
  })

  app.post('/api/l1-drafts/open-team-return', (request, response) => {
    const out = ctx.l1Drafts.openOrRecreateForTeamReturn(request.body)
    if (out.created) ctx.bus.emit('directory')
    response.json(out)
  })

  app.patch('/api/l1-drafts/:id', (request, response) => {
    const updated = ctx.l1Drafts.update(opaqueId.parse(request.params.id), request.body)
    ctx.bus.emit('directory')
    response.json(updated)
  })

  app.post('/api/l1-drafts/:id/pre-analysis', ctx.localRead(async (request) => {
    const updated = await ctx.l1Drafts.runPreAnalysis(opaqueId.parse(request.params.id))
    ctx.bus.emit('directory')
    return updated
  }))

  app.post('/api/l1-drafts/:id/dismiss', (request, response) => {
    const updated = ctx.l1Drafts.dismiss(opaqueId.parse(request.params.id))
    ctx.bus.emit('directory')
    response.json(updated)
  })

  app.post('/api/l1-drafts/:id/convert', ctx.localRead(async (request) => {
    const updated = await ctx.l1Drafts.convert(opaqueId.parse(request.params.id), request.body)
    ctx.bus.emit('directory')
    ctx.bus.emit('mandate')
    return updated
  }))

  app.post('/api/l1-drafts/invalidate', (request, response) => {
    const out = ctx.l1Drafts.invalidate(request.body)
    if (out.affected > 0) ctx.bus.emit('directory')
    response.json(out)
  })

  // === Wave 3 FR-03, FR-04 & FR-05: Cross-Repo Coordinator Mandate ===
  app.get('/api/coordinator-mandates', (request, response) => {
    const specId = typeof request.query.specId === 'string' && request.query.specId
      ? identifier.parse(request.query.specId) : undefined
    const includeSuperseded = request.query.includeSuperseded === '1'
    response.json({ items: ctx.coordinatorMandates.list({ specId, includeSuperseded }) })
  })

  app.get('/api/coordinator-mandates/:id', (request, response) => {
    response.json(ctx.coordinatorMandates.get(opaqueId.parse(request.params.id)))
  })

  app.post('/api/coordinator-mandates', ctx.localRead(async (request) => {
    const rec = await ctx.coordinatorMandates.issue(request.body)
    ctx.bus.emit('mandate')
    return rec
  }))

  app.post('/api/coordinator-mandates/:id/dispatch', ctx.localRead(async (request) => {
    const out = await ctx.coordinatorMandates.dispatchReadyChildren(opaqueId.parse(request.params.id))
    ctx.bus.emit('mandate')
    return out
  }))

  app.post('/api/coordinator-mandates/:id/revisions', (request, response) => {
    const rec = ctx.coordinatorMandates.issueRevision(opaqueId.parse(request.params.id), request.body)
    ctx.bus.emit('mandate')
    response.json(rec)
  })

  app.post('/api/coordinator-mandates/:id/children/:projectId/reserve-round', ctx.localRead(async (request) => {
    const out = await ctx.coordinatorMandates.reserveChildRound(opaqueId.parse(request.params.id), identifier.parse(request.params.projectId))
    ctx.bus.emit('mandate')
    return out
  }))

  app.post('/api/coordinator-mandates/:id/freeze', (request, response) => {
    const rec = ctx.coordinatorMandates.recordChildFrozen(opaqueId.parse(request.params.id), request.body)
    ctx.bus.emit('mandate')
    response.json(rec)
  })

  app.post('/api/coordinator-mandates/:id/fail', (request, response) => {
    const rec = ctx.coordinatorMandates.recordChildFailed(opaqueId.parse(request.params.id), request.body)
    ctx.bus.emit('mandate')
    response.json(rec)
  })

  app.post('/api/coordinator-mandates/:id/children/:projectId/resume', (request, response) => {
    const rec = ctx.coordinatorMandates.resumeChild(opaqueId.parse(request.params.id), identifier.parse(request.params.projectId))
    ctx.bus.emit('mandate')
    response.json(rec)
  })

  app.post('/api/coordinator-mandates/:id/resolve-upstream', (request, response) => {
    const rec = ctx.coordinatorMandates.resolveUpstreamChanged(opaqueId.parse(request.params.id), request.body)
    ctx.bus.emit('mandate')
    response.json(rec)
  })

  app.post('/api/coordinator-mandates/:id/children/:projectId/validate-team-submit', (request, response) => {
    const includesControlledArtifacts = Boolean((request.body as Record<string, unknown> | undefined)?.includesControlledArtifacts)
    const out = ctx.coordinatorMandates.validateChildTeamSubmit(
      opaqueId.parse(request.params.id),
      identifier.parse(request.params.projectId),
      { includesControlledArtifacts },
    )
    response.json(out)
  })

  app.post('/api/coordinator-mandates/:id/team-drift', (request, response) => {
    const rec = ctx.coordinatorMandates.handleTeamDrift(opaqueId.parse(request.params.id), request.body)
    ctx.bus.emit('mandate')
    response.json(rec)
  })

  app.post('/api/coordinator-mandates/:id/revoke', (request: Request, response) => {
    const stalled = ctx.health.snapshot().status === 'stalled'
    const out = ctx.coordinatorMandates.revoke(opaqueId.parse(request.params.id), request.body, stalled)
    ctx.bus.emit('mandate')
    response.json(out)
  })

  app.post('/api/coordinator-mandates/:id/children/:projectId/confirm-revoked', (request, response) => {
    const rec = ctx.coordinatorMandates.confirmChildRevoked(opaqueId.parse(request.params.id), identifier.parse(request.params.projectId))
    ctx.bus.emit('mandate')
    response.json(rec)
  })
}
