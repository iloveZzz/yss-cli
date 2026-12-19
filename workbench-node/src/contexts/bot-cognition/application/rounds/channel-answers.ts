import { z } from 'zod'
import { terminalJobStatus } from '../../../../kernel/storage/history.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import { channelInfoQuery, plainChannelDraft, type ChannelAnswer } from '../../../../protocol/contracts/bot-channel-info.js'
import { newId, type ModelRow } from '../../../../store.js'
import type { ScopeAccess } from '../related-folders.js'
import { asObject } from '../local-bot-prompt.js'
import { channelReceiptAddress } from './channel-receipts.js'
import { channelAnswer, channelInformation, visibleProjects } from './channel-information.js'
import type { RoundRuntimeContext } from './round-types.js'

const version = z.int().nonnegative()
const command = z.object({
  version, channelVersion: version, draftVersion: version, requestId: identifier,
  prompt: z.string().trim().min(1).max(256), followId: opaqueId.optional(),
}).strict()

function changed(): never {
  throw new WorkbenchError('CONCURRENT_CHANGE', '频道信息或草稿已变化，请核对后再发送。', 409)
}

// Separate receipts keep local answers out of model history, search, handoff,
// mobile job summaries, usage counters and the reply/continuation target list.
function receipts(ctx: RoundRuntimeContext, conversation: ModelRow) {
  const id = String(conversation.id)
  return ctx.directoryRepo.listByIndex('botChannelReceipt', '$.bot.conversationId', id)
    .filter(r => r.state === 'answered' && r.conversationId === id && r.channelId === conversation.ownerId &&
      (r.contextStart ?? '') === (conversation.contextStart ?? '') && Array.isArray(r.projectIds))
    .map(r => ({ answer: r.answer as ChannelAnswer, projectIds: r.projectIds as string[] }))
    .sort((a, b) => a.answer.createdAt.localeCompare(b.answer.createdAt))
}

export async function readChannelAnswers(ctx: RoundRuntimeContext, conversation: ModelRow, access: ScopeAccess) {
  if (asObject(conversation.contextSession).invalidatedNeedsFresh || conversation.delegationIsolated) return []
  const rows = receipts(ctx, conversation)
  if (!rows.length) return []
  const allowed = await visibleProjects(ctx, rows.flatMap(r => r.projectIds), access)
  const current = ctx.directoryRepo.find('botConversation', String(conversation.id))
  if (!current || current.contextStart !== conversation.contextStart || current.ownerId !== conversation.ownerId ||
      ctx.contextSync?.isConversationInvalidated(String(conversation.id))) return []
  // Never rewrite a historical count to today's roster or expose its previous
  // total after any project in its original scope has become inaccessible.
  return rows.filter(row => row.projectIds.every(id => allowed.has(id))).map(row => row.answer)
}

export async function answerChannelQuestion(ctx: RoundRuntimeContext, id: string, body: unknown, access: ScopeAccess) {
  const conversationId = opaqueId.parse(id)
  const input = command.parse(body)
  const key = channelReceiptAddress(conversationId, input.requestId)
  const digest = sha256(JSON.stringify(input))
  return ctx.admin.runWithConversationLock(conversationId, 'workbench', async () => {
    if (ctx.isClosing() || ctx.isStalled?.()) throw new WorkbenchError('NOT_READY', '请等待工作台恢复后重试。', 503)
    const saved = ctx.directoryRepo.find(key.kind, key.id)
    if (saved) {
      if (saved.state !== 'answered' || saved.digest !== digest || saved.conversationId !== conversationId) changed()
      // Idempotent acknowledgement carries no historical content; the subsequent
      // conversation read always rechecks visibility.
      return { id: asObject(saved.answer).id }
    }
    if (ctx.store.jobByRequest(input.requestId) || ctx.pendingAccepts.has(input.requestId) ||
        ctx.directoryRepo.has('botExternalRequest', input.requestId)) changed()
    // Follow-ups may refer only to a receipt still readable in this topic.
    const prior = input.followId
      ? (await readChannelAnswers(ctx, ctx.bots.conversation(conversationId).conversation, access)).at(-1)
      : undefined
    if (prior?.id !== input.followId) changed()
    function check() {
      const { conversation, rounds } = ctx.bots.conversation(conversationId)
      const draft = conversation.draft
      if (conversation.archived || conversation.delegationIsolated || conversation.version !== input.version ||
          asObject(conversation.contextSession).invalidatedNeedsFresh || ctx.handoff?.isDraftingForConversation(conversationId) ||
          rounds.some(r => !terminalJobStatus(String(r.status))) || draft.version !== input.draftVersion ||
          !plainChannelDraft(draft) || String(draft.text ?? '').trim() !== input.prompt) changed()
      if (prior && prior.createdAt < String(rounds.at(-1)?.createdAt ?? '')) changed()
      const query = channelInfoQuery(input.prompt, prior)
      if (!query || query.followId !== input.followId) changed()
      return query
    }
    check()
    const info = await channelInformation(ctx, conversationId, access)
    if (info.version !== input.channelVersion) changed()
    const { topics, countSubjects } = check()
    info.verify()
    const current = ctx.directoryRepo.findForWrite('botConversation', conversationId)
    if (!current || current.version !== input.version || asObject(current.draft).version !== input.draftVersion) changed()
    const answer: ChannelAnswer = {
      id: newId(), createdAt: new Date().toISOString(), prompt: input.prompt, topics, countSubjects,
      answer: channelAnswer(info.facts, topics), channelVersion: info.version,
      partial: info.facts.partial, productSource: info.facts.productCount != null,
      homeDraft: topics.includes('home') || topics.includes('registerHome') ? info.homeDraft : undefined,
    }
    const draft = { version: input.draftVersion + 1, text: '', assistantId: null, needsRecipient: false,
      recipientIds: [], reference: null, composerReferences: [], expectedDelivery: [], images: [] }
    ctx.store.commitEffects({
      guards: [{ ...key, mustNotExist: true }, { kind: 'botConversation', id: conversationId, expectedVersion: input.version }],
      records: [
        { ...key, payload: { id: key.id, digest, state: 'answered', conversationId, bot: { conversationId },
          channelId: current.ownerId, contextStart: current.contextStart, projectIds: info.projectIds, answer } },
        { kind: 'botConversation', id: conversationId, payload: { ...current, draft } },
      ],
    })
    ctx.onChanged?.()
    return { id: answer.id }
  })
}
