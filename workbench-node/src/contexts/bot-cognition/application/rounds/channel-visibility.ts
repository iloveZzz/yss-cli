import { sha256 } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import { asObject as obj, asArray } from '../local-bot-prompt.js'
import { matterOf } from '../handoff/conversation-history.js'

export type Reader = { assistantId: string; scope: string; checkout: ModelRow }
export function live(row: ModelRow) {
  return (
    !row.invalidatedNeedsFresh &&
    !row.archived &&
    !row.deleted &&
    !row.revoked &&
    !row.invalidated &&
    !row.withdrawn &&
    !['archived', 'deleted', 'revoked', 'invalidated', 'withdrawn'].includes(String(row.status))
  )
}
export function ordinary(job: ModelRow, conv: ModelRow) {
  const bot = obj(job.bot)
  return (
    live(job) &&
    live(bot) &&
    live(conv) &&
    !conv.delegationIsolated &&
    !matterOf(job) &&
    bot.conversationId === conv.id &&
    bot.contextStart === conv.contextStart &&
    !bot.consultation &&
    !bot.fromQueuedNote &&
    !bot.submissionSource &&
    !bot.verificationSource &&
    !bot.matterExpert &&
    !bot.delivery &&
    !bot.delegation &&
    !bot.delegationWakeup &&
    !bot.approvedOpinions
  )
}

export function visibleTurn(conv: ModelRow, job: ModelRow, reader: Reader) {
  if (!ordinary(job, conv)) return false
  const bot = obj(job.bot),
    checkout = obj(bot.checkout),
    audience = obj(bot.topicAudience)
  if (bot.assistantId === reader.assistantId)
    return (
      bot.routingScope === reader.scope &&
      checkout.projectId === reader.checkout.projectId &&
      checkout.identity === reader.checkout.identity &&
      checkout.branch === reader.checkout.branch
    )
  return (
    !!conv.ownerId &&
    audience.channelId === conv.ownerId &&
    audience.visibility === 'channel' &&
    !!audience.projectId &&
    audience.projectId === obj(conv.checkout).projectId &&
    asArray(audience.readers).some((r) => r.id === reader.assistantId && r.scope === sha256(reader.scope))
  )
}
