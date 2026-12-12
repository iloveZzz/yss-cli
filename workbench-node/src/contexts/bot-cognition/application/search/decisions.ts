import { sha256 } from '../../../../protocol.js'
import { skillAnswerSchema, skillInteractionSchema, skillSummary, validateSkillAnswer } from '../../../../protocol/bot-skill-interaction.js'
import type { ModelRow } from '../../../../store.js'
import { assertNoMemorySecrets } from '../../domain/bot-memory-security.js'
import type { StoredStructuredInputCard } from '../../infrastructure/bot-structured-input.js'
import type { LocalSearchIndex, SearchDocument } from './local-index.js'
import { row, str } from './documents.js'

/** Reconstruct decisions from the server-locked submission, never from generated prose or an approval event. */
function answer(card: StoredStructuredInputCard): string | null {
  if (card.lockedAction !== 'submit' || !card.readableSummary || !card.title) return null
  const payload = row(card.lockedPayload)
  let summary: string
  if (card.interaction) {
    const pack = skillInteractionSchema.safeParse(card.interaction)
    const reply = skillAnswerSchema.safeParse(payload)
    if (!pack.success || !reply.success || pack.data.conflicts?.length || validateSkillAnswer(pack.data, reply.data) ||
        ![card.id, card.revises].includes(reply.data.cardId)) return null
    if (reply.data.source === 'draft' || reply.data.source === 'defer' ||
        (reply.data.source === 'review' && !reply.data.confirmed?.length)) return null
    summary = skillSummary(pack.data, reply.data)
  } else if (card.cardType === 'choice') {
    const selected = Array.isArray(payload.selected) ? payload.selected : [payload.selected]
    if (!selected.length || selected.some(s => !str(s))) return null
    summary = '已选择：' + selected.join('、')
  } else if (card.cardType === 'confirm' && str(payload.action)) {
    summary = '已确认：' + String(payload.action)
  } else return null
  return summary === card.readableSummary ? summary : null
}

export function decisionDocuments(records: ModelRow[], index: LocalSearchIndex): SearchDocument[] {
  const latest = new Map<string, StoredStructuredInputCard>()
  const replaced = new Set<string>()
  for (const r of records) {
    const c = r as unknown as StoredStructuredInputCard
    if (c.status !== 'answered' || c.isChannel || c.sessionKind !== 'conversation' || c.matterId) continue
    if (c.revises) replaced.add(c.revises)
    const key = JSON.stringify([c.conversationId, c.interaction?.purpose ?? c.cardType, c.interaction?.key ?? c.title])
    const prev = latest.get(key)
    if (!prev || c.revises === prev.id || c.updatedAt > prev.updatedAt ||
        (c.updatedAt === prev.updatedAt && c.id > prev.id)) latest.set(key, c)
  }
  const docs: SearchDocument[] = []
  for (const card of latest.values()) {
    if (replaced.has(card.id)) continue
    const round = index.get('round:' + card.jobId)
    if (!round || round.blockedForModel || round.channelId || round.matterId ||
        round.conversationId !== card.conversationId || !round.assistantId) continue
    const body = answer(card)
    if (!body) continue
    try { assertNoMemorySecrets('search-decision', JSON.stringify(card.lockedPayload)) } catch { continue }
    docs.push({
      id: 'decision:' + card.id, type: 'conversation_round', card: true, decision: true,
      title: '已答复 · ' + card.title, body, channelId: null, deliveryId: null, specId: null,
      assistantId: round.assistantId, projectId: round.projectId, roundId: card.jobId,
      conversationId: card.conversationId, updatedAt: card.updatedAt,
      revision: sha256(JSON.stringify([round.fingerprint, card.revision, card.lockedPayload, card.interaction])),
    })
  }
  return docs
}
