import type { Express } from 'express'
import { z } from 'zod'
import { identifier, WorkbenchError } from '../../../protocol.js'
import { parseSecurityConstraintObject } from '../../../protocol/wire.js'
import type { BotsRoutesContext } from '../context.js'
import { requireBotDetail } from './bot-projection.js'
import { stoppedRound } from '../../../protocol/contracts/bot-process.js'

export function registerBotAvatarActivity(app: Express, ctx: BotsRoutesContext) {
  app.get('/api/bots/avatar-activity', (request, response) => {
    requireBotDetail(request)
    const session = ctx.sessionView(request.get('authorization'))
    if (!session || session.kind === 'mobile' || session.jobId || session.specId)
      throw new WorkbenchError('FORBIDDEN', '当前入口不能读取助手状态。', 403)
    const view = ctx.bots.catalog()
    const assistants = new Set(view.catalog.assistants.filter(a => !a.archived).map(a => a.id))
    const ids = view.conversations.filter(c => !c.archived).map(c => String(c.id))
    const items = ctx.workbench.store.botAvatarActivity(ids).filter(item => assistants.has(item.assistantId) &&
      (!(stoppedRound(item.status) || item.status === 'recoveryRequired') ||
        ctx.bots.needsReview(item.id)))
    response.set('Cache-Control', 'no-store').json({ items, readOnly: session.readOnly })
  })
  app.post('/api/bots/:id/rounds/:job/failure-seen', (req, res) => {
    requireBotDetail(req)
    const session = ctx.sessionView(req.get('authorization'))
    if (!session || session.kind === 'mobile' || session.readOnly || session.jobId || session.specId)
      throw new WorkbenchError('FORBIDDEN', '当前入口不能确认失败提示。', 403)
    const id = identifier.parse(req.params.id)
    const job = identifier.parse(req.params.job)
    const { assistantId, version } = parseSecurityConstraintObject({
      assistantId: identifier, version: z.number().int().positive(),
    }, req.body, '确认任务失败提示')
    const view = ctx.bots.conversation(id)
    if (view.conversation.delegationIsolated || view.conversation.archived || !view.rounds.some(r => r.id === job))
      throw new WorkbenchError('FORBIDDEN', '当前话题不可确认。', 403)
    ctx.workbench.store.confirmAvatarFailure(id, assistantId, job, version)
    res.json({ version })
  })
}
