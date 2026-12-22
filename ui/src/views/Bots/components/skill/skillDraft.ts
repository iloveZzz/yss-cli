import { z } from 'zod'
import { applicable, skillAnswerLimit, skillAnswerSchema, skillSummary, type SkillAnswer } from '@yss/protocol/bot-skill-interaction'
import { dshWorkbenchView } from '@/services/workbench'
import type { BotStructuredInputCard } from '@/services/workbench-bots'

// Tab-local only. Never put a pending reply in the next-turn draft or desktop sync.
const draftSchema = z.object({
  answers: z.record(z.string(), z.string().max(skillAnswerLimit)),
  custom: z.array(z.string()),
  text: z.string().max(4000),
  defer: z.boolean(),
  uncertain: z.boolean(),
  scopeBlocked: z.boolean().optional(),
  submitted: skillAnswerSchema.optional(),
})
type Draft = z.infer<typeof draftSchema>

function draftKey(card: BotStructuredInputCard) {
  return ['yss.bot.skill', dshWorkbenchView.value ? 'dsh' : 'local', card.conversationId,
    card.jobId, card.id, card.revision].join('.')
}

export function readSkillDraft(card: BotStructuredInputCard) {
  const raw = sessionStorage.getItem(draftKey(card))
  if (!raw) return
  const draft = draftSchema.parse(JSON.parse(raw))
  const ids = new Set(applicable(card.interaction!, draft.answers).map(q => q.id))
  if ((draft.submitted && draft.submitted.cardId !== card.id) ||
      [...Object.keys(draft.answers), ...draft.custom].some(id => !ids.has(id))) {
    throw new Error('草稿与当前题组不匹配')
  }
  return draft
}

export function unacceptedDraft(card: BotStructuredInputCard, submitted?: SkillAnswer) {
  const draft = submitted ? undefined : readSkillDraft(card)
  const attempt = submitted ?? draft?.submitted
  if (attempt) {
    const summary = skillSummary(card.interaction!, attempt)
    return summary === card.readableSummary ? '' : summary
  }
  if (!draft) return ''
  // A different window may have answered while this one was still editing.
  const receipt = skillAnswerSchema.safeParse(card.lockedPayload).data
  const lines = Object.entries(draft.answers)
    .filter(([id, value]) => value.trim() && value.trim() !== receipt?.answers[id])
    .map(([id, value]) => id + ' ' + value)
  if (draft.text.trim() && draft.text.trim() !== receipt?.text) lines.push(draft.text)
  return lines.join('\n')
}

// Retain only what the user entered. A rejected confirmation is never a decision.
export function blockedDraftText({ answers, text, defer }: Pick<Draft, 'answers' | 'text' | 'defer'>) {
  const lines = Object.entries(answers).filter(([, value]) => value.trim()).map(([id, value]) => id + ' ' + value)
  if (text.trim()) lines.push((defer ? '延期说明：' : '') + text)
  return lines.join('\n')
}

export function writeSkillDraft(card: BotStructuredInputCard, draft?: Draft) {
  const key = draftKey(card)
  if (draft && (draft.text || draft.custom.length || Object.keys(draft.answers).length || draft.uncertain || draft.scopeBlocked)) {
    sessionStorage.setItem(key, JSON.stringify(draft))
  } else {
    sessionStorage.removeItem(key)
  }
}
