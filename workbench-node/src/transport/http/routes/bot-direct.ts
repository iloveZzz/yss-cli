import type { Express, Request } from 'express'
import { WorkbenchError } from '../../../protocol.js'
import type { BotsRoutesContext } from '../context.js'
import { interactiveWorkspaceAccess } from '../project-access.js'
import { requireBotDetail } from './bot-projection.js'

export function registerDirectRoutes(app: Express, ctx: BotsRoutesContext, canManage: (req: Request) => boolean) {
  const path = '/api/bots/conversations/:conversationId([0-9a-f]{32})/direct'
  function rights(req: Request) {
    requireBotDetail(req)
    const access = interactiveWorkspaceAccess(ctx, req)
    if (!access || !canManage(req) || req.get('x-yss-project-role') === 'view')
      throw new WorkbenchError('FORBIDDEN', '请在有权办理的本机单聊中操作。', 403)
    return access
  }
  const service = ctx.botRounds.direct
  app.get(path, ctx.localRead(req => service.list(req.params.conversationId, rights(req))))
  app.post(path + '/prepare', ctx.localRead(req => service.prepare(req.params.conversationId, req.body, rights(req))))
  app.post(path + '/cancel', ctx.localRead(req => service.cancel(req.params.conversationId, req.body, rights(req))))
  app.post(path + '/preview', ctx.localRead(req => service.preview(req.params.conversationId, req.body, rights(req))))
  app.post(path + '/confirm', ctx.localRead(req => service.confirm(req.params.conversationId, req.body, rights(req))))
  app.post(path + '/retry', ctx.localRead(req => service.retry(req.params.conversationId, req.body, rights(req),
    ctx.sessionView(req.get('authorization'))?.kind === 'owner')))
}
