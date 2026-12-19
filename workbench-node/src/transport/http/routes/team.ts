import type { Express } from 'express'
import { z } from 'zod'
import { WorkbenchError } from '../../../protocol.js'
import { wireObject } from '../../../protocol/wire.js'
import { digest, id, inaccessible, locator, retiredTeamWorkflow } from '../../../contexts/team-forge/index.js'
import type { TeamRoutesContext } from '../context.js'

const listQuery = wireObject({ q: z.string().max(300).default(''), project: id.optional() })
const artifactQuery = wireObject({ format: z.enum(['raw', 'text', 'json']).optional() })

export function registerTeamRoutes(app: Express, ctx: TeamRoutesContext) {
  const team = ctx.teamBridge.team
  const read: TeamRoutesContext['localRead'] = handler => ctx.localRead(async (request, signal) => {
    const session = ctx.sessionView(request.get('authorization'))
    if (session?.specId || session?.jobId || request.get('x-yss-allowed-projects') || request.get('x-yss-delegated-by')) inaccessible()
    try {
      return await handler(request, signal)
    } catch (cause) {
      // Team authentication is independent of the loopback session.
      if (cause instanceof WorkbenchError && cause.status === 401) {
        throw new WorkbenchError('TEAM_AUTH_REQUIRED', cause.message, 403)
      }
      throw cause
    }
  })
  app.get('/api/team/config', read(async () => ({ configured: team.configured() })))
  app.get('/api/team/projects', read(() => team.projects()))
  app.get('/api/team/specs', read(req => {
    const { q, project } = listQuery.parse(req.query)
    return team.list(q, project)
  }))
  app.get('/api/team/specs/:id', read(req => team.detail(id.parse(req.params.id))))
  app.get('/api/team/specs/:id/reader', read(async req => (await team.detail(id.parse(req.params.id))).value.reader))
  app.post('/api/team/locate', read(req => team.locate(locator.parse(req.body))))
  app.get('/api/team/projects/:project/artifacts/:digest', read(async req => {
    const { format } = artifactQuery.parse(req.query)
    const result = await team.downloadArtifact(id.parse(req.params.project), digest.parse(req.params.digest))
    if (format !== 'text' && format !== 'json') return result.body
    return { digest: result.digest, kind: result.kind, byteLength: result.byteLength, text: result.body.toString('utf8') }
  }))
  app.post('/api/team/actions', read(req => {
    if (req.body?.kind !== 'grant') retiredTeamWorkflow()
    if (ctx.sessionView(req.get('authorization'))?.kind === 'dsh') inaccessible()
    return team.grantAccess(req.body)
  }))
  app.get(['/api/team/local/:id', '/api/team/pending', '/api/team/receipts/:project/:operation'], retiredTeamWorkflow)
  app.post(['/api/team/local/:id/open', '/api/team/report/:action', '/api/team/deliveries/:id/rebind',
    '/api/team/deliveries/:id/exit-readonly', '/api/team/deliveries/:id/frozen/:version/:action',
    '/api/team/local/:id/return-draft', '/api/team/handoff', '/api/team/legacy'], retiredTeamWorkflow)
}
