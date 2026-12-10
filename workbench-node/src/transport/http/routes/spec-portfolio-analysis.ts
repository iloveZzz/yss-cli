import type { Express } from 'express'
import { opaqueId } from '../../../protocol.js'
import type { SpecRoutesContext } from '../context.js'

/**
 * Phase 3a HTTP & NDJSON streaming routes for Cross-Spec Situational Q&A (`/api/specs/portfolio-analysis`).
 */
export function registerSpecPortfolioAnalysisRoutes(app: Express, ctx: SpecRoutesContext) {
  const base = '/api/specs/portfolio-analysis'

  app.get(base, ctx.localRead((request, signal) => ctx.portfolioAnalysis.facts({
    projectId: typeof request.query.projectId === 'string' ? request.query.projectId : undefined,
    sourceFilter: typeof request.query.sourceFilter === 'string' ? request.query.sourceFilter : undefined,
    includeInactive: request.query.includeInactive === '1',
  }, signal)))

  app.get(base + '/history', ctx.localRead((_request, signal) => ctx.portfolioAnalysis.history(signal)))

  app.post(base + '/requests', ctx.localRead((request, signal) => ctx.portfolioAnalysis.submit(request.body, signal)))

  app.get(base + '/requests/:requestId', ctx.localRead((request, signal) =>
    ctx.portfolioAnalysis.run(opaqueId.parse(request.params.requestId), signal)))

  app.get(base + '/requests/:requestId/stream', (request, response, next) => {
    const cancel = new AbortController()
    response.once('close', () => cancel.abort())
    const auth = request.get('authorization')
    const requestId = opaqueId.parse(request.params.requestId)
    void ctx.portfolioAnalysis.attachStream(
      requestId,
      response,
      () => !cancel.signal.aborted && !ctx.isClosing() && ctx.activeStream(auth, false),
      cancel.signal,
    ).catch(cause => {
      if (!cancel.signal.aborted && !response.headersSent) next(cause)
    })
  })
}
