import { recordedJob } from '../../../../kernel/storage/history.js'
import { asObject, asArray } from '../local-bot-prompt.js'
import { BOT_CATALOG_KIND, BOT_CONVERSATION_KIND, BOT_FIRST_RUN_SHAPING_KIND, type RoundRuntimeContext } from './round-types.js'

export function getFirstRunShapingState(
  ctx: RoundRuntimeContext,
  assistantId: string,
): 'eligible' | 'shaping' | 'completed' {
  const stored = ctx.directoryRepo.find(BOT_FIRST_RUN_SHAPING_KIND, assistantId)
  if (stored?.state === 'completed') return 'completed'
  const catalogRaw = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
  const assistant = asArray(catalogRaw?.assistants).find(a => String(a.id) === assistantId)
  if (!assistant) return 'completed'
  const instruction = String(asObject(assistant.settings).instruction ?? '').trim()
  if (instruction.length > 0) return 'completed'
  if (stored?.state === 'shaping') return 'shaping'
  // Check if assistant already has any completed solo chat round
  const soloConvIds = new Set(
    ctx.directoryRepo.list(BOT_CONVERSATION_KIND)
      .filter(c => String(c.ownerId) === assistantId)
      .map(c => String(c.id)),
  )
  for (const row of ctx.jobLedger.listJobs()) {
    const rec = recordedJob(row)
    if (rec.kind !== 'botRound') continue
    const bot = asObject(rec.bot)
    if (bot.delivery || typeof bot.conversationId !== 'string') continue
    if (soloConvIds.has(bot.conversationId) && rec.status === 'completed') return 'completed'
  }
  return 'eligible'
}
