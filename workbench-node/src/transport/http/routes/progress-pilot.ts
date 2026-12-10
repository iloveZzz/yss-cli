import type { Express, Request } from 'express'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import type { ProgressPilot } from '../../../entrypoints/progress-pilot/progress-pilot.js'
import type { SpecRoutesContext } from '../context.js'

export function registerProgressPilotRoutes(app: Express, ctx: SpecRoutesContext, pilot: ProgressPilot) {
  const view = (request: Request) => {
    const access = ctx.sessionView(request.get('authorization'))
    if (!access) throw new WorkbenchError('SESSION_EXPIRED', '工作台会话已过期。', 401)
    return access
  }
  const scope = (request: Request) => pilot.scope(request.params.source, request.params.id)
  const base = '/api/progress-pilot/:source/:id'

  app.get('/api/progress-pilot', ctx.localRead((request, signal) => pilot.capability(view(request), signal)))
  app.get(base, ctx.localRead((request, signal) => pilot.facts(scope(request), view(request), signal)))
  app.get(base + '/history', ctx.localRead((request, signal) => pilot.history(scope(request), view(request), signal)))
  app.get(base + '/requests/:requestId', ctx.localRead((request, signal) =>
    pilot.run(scope(request), view(request), opaqueId.parse(request.params.requestId), signal)))
  app.get(base + '/requests/:requestId/stream', (request, response, next) => {
    const cancel = new AbortController()
    response.once('close', () => cancel.abort())
    const auth = request.get('authorization')
    const session = view(request)
    const requestId = opaqueId.parse(request.params.requestId)
    void pilot.attachStream(
      scope(request),
      session,
      requestId,
      response,
      () => !cancel.signal.aborted && !ctx.isClosing() && ctx.activeStream(auth, false),
      cancel.signal,
    ).catch(cause => {
      if (!cancel.signal.aborted && !response.headersSent) next(cause)
    })
  })
  app.post(base + '/requests', ctx.localRead((request, signal) =>
    pilot.submit(scope(request), view(request), request.body, signal)))
  app.post(base + '/actions', ctx.localRead((request, signal) =>
    pilot.executeLocalAction(scope(request), view(request), request.body, signal)))
  app.get(base + '/open', ctx.localRead((request, signal) =>
    pilot.open(scope(request), view(request), request.query, signal)))
}
