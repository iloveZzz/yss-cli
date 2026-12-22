import { retiredDelivery } from '../../../protocol/retired-delivery.js'
import type { Express, Request } from 'express'
import { requireBotDetail } from './bot-projection.js'
import { extractActor } from './bot-handoff.js'
import { identifier, opaqueId } from '../../../protocol.js'
import { retiredTeamWorkflow } from '../../../contexts/team-forge/index.js'
import type { DeliveryRoutesContext } from '../context.js'

export function registerAutonomyPhase2Routes(app: Express, ctx: DeliveryRoutesContext): void {
  app.use(['/api/l1-drafts', '/api/coordinator-mandates'], (request, _response, next) => {
    if (request.method !== 'GET' || request.path !== '/') requireBotDetail(request)
    next()
  })
  // === Wave 3 FR-01 & FR-02: L1-Draft ===
  app.get('/api/l1-drafts', (request, response) => {
    const projectId = typeof request.query.projectId === 'string' && request.query.projectId
      ? identifier.parse(request.query.projectId) : undefined
    const specId = typeof request.query.specId === 'string' && request.query.specId
      ? identifier.parse(request.query.specId) : undefined
    const includeStale = request.query.includeStale === '1'
    const { allowedProjectIds, delegatedBy } = extractActor(request)
    if (delegatedBy || !allowedProjectIds) requireBotDetail(request)
    response.json({ items: ctx.l1Drafts.list({ projectId, specId, includeStale, allowedProjectIds }) })
  })

  app.get('/api/l1-drafts/:id', (request, response) => {
    response.json(ctx.l1Drafts.get(opaqueId.parse(request.params.id)))
  })

  app.post('/api/l1-drafts/ingest/mr-triage', (request, response) => {
    const out = ctx.l1Drafts.ingestMrTriage(request.body)
    response.json(out)
  })

  app.post(['/api/l1-drafts/ingest/team-return', '/api/l1-drafts/ingest/team-drift',
    '/api/l1-drafts/open-team-return'], retiredTeamWorkflow)

  app.patch('/api/l1-drafts/:id', (request, response) => {
    const updated = ctx.l1Drafts.update(opaqueId.parse(request.params.id), request.body)
    response.json(updated)
  })

  app.post('/api/l1-drafts/:id/pre-analysis', ctx.localRead(async (request) => {
    const updated = await ctx.l1Drafts.runPreAnalysis(opaqueId.parse(request.params.id))
    return updated
  }))

  app.post('/api/l1-drafts/:id/dismiss', (request, response) => {
    const updated = ctx.l1Drafts.dismiss(opaqueId.parse(request.params.id))
    response.json(updated)
  })

  app.post('/api/l1-drafts/:id/convert', ctx.localRead(async (request) => {
    const mobile = ctx.sessionView(request.get('authorization'))?.kind === 'mobile'
    const updated = await ctx.l1Drafts.convert(opaqueId.parse(request.params.id), request.body,
      mobile ? { requireRealMandate: true, disallowInlineLocalOnlySwitch: true } : undefined)
    return updated
  }))

  app.post('/api/l1-drafts/invalidate', (request, response) => {
    const out = ctx.l1Drafts.invalidate(request.body)
    response.json(out)
  })

  // === Wave 3 FR-03, FR-04 & FR-05: Cross-Repo Coordinator Mandate ===
  app.get('/api/coordinator-mandates', (request, response) => {
    const specId = typeof request.query.specId === 'string' && request.query.specId
      ? identifier.parse(request.query.specId) : undefined
    const includeSuperseded = request.query.includeSuperseded === '1'
    const { allowedProjectIds, delegatedBy } = extractActor(request)
    if (delegatedBy || !allowedProjectIds) requireBotDetail(request)
    const items = ctx.coordinatorMandates.list({ specId, includeSuperseded })
    response.json({ items: allowedProjectIds ? items.filter(item => item.children.every(child => allowedProjectIds.has(child.projectId))) : items })
  })

  app.get('/api/coordinator-mandates/:id', (request, response) => {
    response.json(ctx.coordinatorMandates.get(opaqueId.parse(request.params.id)))
  })

  app.post('/api/coordinator-mandates', ctx.localRead(async (request) => {
    const rec = await ctx.coordinatorMandates.issue(request.body)
    return rec
  }))

  app.post('/api/coordinator-mandates/:id/dispatch', ctx.localRead(async (request) => {
    const out = await ctx.coordinatorMandates.dispatchReadyChildren(opaqueId.parse(request.params.id))
    return out
  }))

  app.post('/api/coordinator-mandates/:id/revisions', (request, response) => {
    const rec = ctx.coordinatorMandates.issueRevision(opaqueId.parse(request.params.id), request.body)
    response.json(rec)
  })

  app.post('/api/coordinator-mandates/:id/children/:projectId/reserve-round', ctx.localRead(async (request) => {
    const out = await ctx.coordinatorMandates.reserveChildRound(opaqueId.parse(request.params.id), identifier.parse(request.params.projectId))
    return out
  }))

  app.post('/api/coordinator-mandates/:id/freeze', (request, response) => {
    ctx.coordinatorMandates.get(opaqueId.parse(request.params.id), 'control')
    retiredDelivery()
  })

  app.post('/api/coordinator-mandates/:id/fail', (request, response) => {
    ctx.coordinatorMandates.get(opaqueId.parse(request.params.id), 'control')
    retiredDelivery()
  })

  app.post('/api/coordinator-mandates/:id/children/:projectId/resume', (request, response) => {
    const rec = ctx.coordinatorMandates.resumeChild(opaqueId.parse(request.params.id), identifier.parse(request.params.projectId))
    response.json(rec)
  })

  app.post('/api/coordinator-mandates/:id/resolve-upstream', (request, response) => {
    const rec = ctx.coordinatorMandates.resolveUpstreamChanged(opaqueId.parse(request.params.id), request.body)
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

  app.post('/api/coordinator-mandates/:id/team-drift', ctx.localRead(async request => {
    return ctx.coordinatorMandates.handleTeamDrift(opaqueId.parse(request.params.id), request.body)
  }))

  app.post('/api/coordinator-mandates/:id/revoke', ctx.localRead(async (request: Request) => {
    const stalled = ctx.health.snapshot().status === 'stalled'
    const out = ctx.coordinatorMandates.revoke(opaqueId.parse(request.params.id), request.body, stalled)
    await ctx.coordinatorMandates.reconcileRevocations(out.mandate.id)
    return { ...out, mandate: ctx.coordinatorMandates.get(out.mandate.id) }
  }))

  app.post('/api/coordinator-mandates/:id/children/:projectId/confirm-revoked', (request, response) => {
    const rec = ctx.coordinatorMandates.confirmChildRevoked(opaqueId.parse(request.params.id), identifier.parse(request.params.projectId))
    response.json(rec)
  })
}
