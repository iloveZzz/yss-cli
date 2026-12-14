import { z } from 'zod'
import { opaqueId, WorkbenchError } from '../../protocol.js'
import type { ServerContext } from './context.js'
import { digest, type Follow } from '../../kernel/mobile/mobile-private.js'
const target = z.strictObject({
  conversationId: opaqueId,
  jobId: opaqueId.or(z.literal('')),
  matterId: opaqueId.or(z.literal('')),
  enabled: z.boolean(),
})
const conflict = () => new WorkbenchError('CONFLICT', '原对象已变化，请刷新原事项。', 409)
function snapshot(ctx: ServerContext, f: Follow) {
  const { conversationId, jobId, matterId } = f
  if (matterId) {
    const m = ctx.botMatters.service
      .list(conversationId)
      .find((m) => m.id === matterId && m.conversationId === conversationId)
    if (!m) throw conflict()
    return {
      ...f,
      title: m.goal,
      status: m.status,
      version: String(m.version),
      updatedAt: m.updatedAt,
      revision: digest(
        JSON.stringify([
          m.status,
          m.nextStep,
          m.blockers,
          m.rounds.map((r) => [r.jobId, r.status, r.summary]),
          m.tasks.map((t) => [t.id, t.status, t.summary]),
          m.final,
          m.evidence,
          m.deliveries,
          m.changedFiles,
        ]),
      ),
    }
  }
  const job = ctx.jobLedger.readJob(jobId, true)
  const bot = job.bot as Record<string, unknown>
  if (!bot || bot.matterId || bot.conversationId !== conversationId || bot.homeWorkspace || bot.delegation)
    throw conflict()
  return {
    ...f,
    title: String(bot.prompt || '原轮次').slice(0, 100),
    status: String(job.status),
    version: String(job.updatedAt),
    updatedAt: job.updatedAt,
    revision: digest(JSON.stringify([job.status, job.updatedAt, job.replyExcerpt, job.error])),
  }
}
export function followList(ctx: ServerContext, device: string) {
  const list = ctx.mobileControl.privateFor(device).follows ?? []
  return list.map((f) => {
    try {
      return snapshot(ctx, f)
    } catch {
      return { ...f, unavailable: true }
    }
  })
}
export function changeFollow(ctx: ServerContext, device: string, body: unknown) {
  const { enabled, ...key } = target.parse(body)
  if (!!key.matterId === !!key.jobId) throw conflict()
  const list = ctx.mobileControl.privateFor(device).follows ?? []
  const next = list.filter(
    (f) => f.conversationId !== key.conversationId || f.matterId !== key.matterId || f.jobId !== key.jobId,
  )
  if (enabled) {
    const view = ctx.bots.conversation(key.conversationId)
    if (
      (key.jobId && ctx.bots.isChannelOwner(String(view.conversation.ownerId))) ||
      view.conversation.delegationIsolated ||
      (key.jobId && !view.rounds.some((r) => r.id === key.jobId))
    )
      throw conflict()
    if (list.length !== next.length) return followList(ctx, device)
    if (next.length >= 100) throw new WorkbenchError('INVALID_INPUT', '本机关注已达 100 项，请先整理。', 400)
    const f = { ...key, since: new Date().toISOString(), baseline: '' }
    f.baseline = snapshot(ctx, f).revision
    next.push(f)
  }
  ctx.mobileControl.updatePrivate(device, { follows: next })
  return followList(ctx, device)
}
