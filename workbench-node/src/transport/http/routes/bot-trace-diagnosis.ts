import type { Express, Request } from 'express'
import { opaqueId } from '../../../protocol.js'
import type { TraceViewerAccess } from '../../../contexts/bot-cognition/index.js'
import type { BotsRoutesContext } from '../context.js'

/**
 * Phase 3b HTTP & NDJSON streaming routes for BotTraceDialog smart diagnosis.
 */
export function registerBotTraceDiagnosisRoutes(app: Express, ctx: BotsRoutesContext) {
  const base = '/api/bots/:id/rounds/:job/trace/diagnosis'

  const resolveViewer = (request: Request): { readOnlySession: boolean; viewer?: TraceViewerAccess } => {
    const view = ctx.sessionView(request.get('authorization'))
    const isDshReadonly = Boolean(view?.kind === 'dsh' && view.readOnly)
    return {
      readOnlySession: isDshReadonly,
      viewer: isDshReadonly
        ? { restricted: true, reason: '当前处于 DSH 只读会话，已隐藏原始截图、点击落点、轨迹视频与本机绝对路径。' }
        : undefined,
    }
  }

  app.get(base, ctx.localRead((request, signal) => {
    const { readOnlySession, viewer } = resolveViewer(request)
    return ctx.traceDiagnosis.facts(request.params.id, request.params.job, { readOnlySession, viewer, signal })
  }))

  app.post(base + '/requests', ctx.localRead((request, signal) => {
    const { readOnlySession, viewer } = resolveViewer(request)
    return ctx.traceDiagnosis.submit(request.params.id, request.params.job, request.body, { readOnlySession, viewer, signal })
  }))

  app.get(base + '/requests/:requestId', ctx.localRead(async (request) => {
    const { viewer } = resolveViewer(request)
    return ctx.traceDiagnosis.run(request.params.id, request.params.job, opaqueId.parse(request.params.requestId), viewer)
  }))

  app.get(base + '/requests/:requestId/stream', (request, response) => {
    const cancel = new AbortController()
    response.once('close', () => cancel.abort())
    const auth = request.get('authorization')
    const { viewer } = resolveViewer(request)
    ctx.traceDiagnosis.attachStream(
      request.params.id,
      request.params.job,
      opaqueId.parse(request.params.requestId),
      response,
      () => !cancel.signal.aborted && !ctx.isClosing() && ctx.activeStream(auth, false),
      viewer,
    )
  })
}
