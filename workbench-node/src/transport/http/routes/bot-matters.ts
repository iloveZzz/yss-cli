import { registerDirectRoutes } from './bot-direct.js'
import type { Express, Request } from 'express'
import { parseSecurityConstraintObject } from '../../../protocol/wire.js'
import { z } from 'zod'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import type { BotsRoutesContext } from '../context.js'
import { redactPaths } from './bot-projection.js'
import { resolveDelegationAccess } from './bot-delegation.js'

export function matterRights(ctx: BotsRoutesContext, req: Request) {
  const access = resolveDelegationAccess(ctx, req)
  const session = ctx.sessionView(req.get('authorization'))
  if (!session || session.kind === 'mobile' || session.specId || session.jobId) {
    throw new WorkbenchError('FORBIDDEN', '此入口没有频道权限。', 403)
  }
  const canCoordinate = !access.readOnly && !access.delegatedBy && !access.allowedProjectIds
  const canManage = canCoordinate && (access.kind === 'local' || access.kind === 'owner')
  return { access, permissions: { canCoordinate, canManage } }
}

export function registerMatterRoutes(app: Express, ctx: BotsRoutesContext) {
  registerDirectRoutes(app, ctx, req => matterRights(ctx, req).permissions.canManage)
  const conversation = '/api/bots/conversations/:conversationId([0-9a-f]{32})'
  app.get(conversation + '/channel', ctx.localRead(async req => {
    const { permissions } = matterRights(ctx, req)
    if (!permissions.canManage) return { permissions }
    const runtime = ctx.botMatters
    const id = req.params.conversationId
    const context = runtime.context(id, true)
    const [capabilities, projectsByAssistant] = await Promise.all([
      runtime.capabilities.preview(context, undefined, true), runtime.projects(id),
    ])
    if (!matterRights(ctx, req).permissions.canManage)
      throw new WorkbenchError('FORBIDDEN', '频道权限已变化。', 403)
    return { capabilities, projectsByAssistant, permissions }
  }))
  // Never turn a legacy command or an old mobile bookmark into an ordinary send.
  app.get('/api/bots/mobile-matters', ctx.localRead(async () => ({ items: [] })))
  app.use(['/api/bots/matters', conversation + '/matters'], ctx.localRead(() => {
    throw new WorkbenchError('CONFLICT', '频道已停用协作事项，请返回话题直接发送。', 409)
  }))

  app.post('/api/bots/delegations/conversations/:conversationId([0-9a-f]{32})/recover-summaries',
    ctx.localRead(async req => {
      const { permissions } = matterRights(ctx, req)
      if (!permissions.canCoordinate) throw new WorkbenchError('FORBIDDEN', '当前身份不能恢复回执。', 403)
      const body = parseSecurityConstraintObject({ matterId: z.null().optional(), batchId: opaqueId.optional(), manual: z.boolean().optional() }, req.body ?? {}, '汇总请求')
      const id = req.params.conversationId
      const result = await ctx.botDelegation.recoverSummaries(id, body.matterId, body.batchId, !!body.batchId && body.manual === true)
      return permissions.canManage ? result : redactPaths(result)
    }))
}
