import { z } from 'zod'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import type { BotDirectoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import { standardInitialization, initializationReply } from '../../../../protocol/contracts/bot-initialization.js'
import { scaffoldAnswer, supplementText } from '../../../../protocol/contracts/bot-scaffold.js'

const version = z.int().nonnegative()
const command = z.object({
  action: z.literal('channelIntake'), id: opaqueId, version,
  operation: z.enum(['receive', 'cancel', 'supplement', 'resume', 'decline', 'queue']),
  kind: z.enum(['scaffold', 'plan', 'selector', 'clarify', 'busy', 'project', 'expand']).optional(),
  independent: z.object({ token: opaqueId, contextStart: z.string().optional(),
    text: z.string().trim().min(1).max(32768).refine(t => !t.includes('\0') && Buffer.byteLength(t) <= 32768) }).strict().optional(),
  target: opaqueId.optional(), revision: version.optional(), reason: z.string().max(500).optional(),
  answer: z.string().trim().min(1).max(4000).optional(), fromComposer: z.boolean().optional(),
}).strict()
const conflict = (message = '原消息或草稿已变化，请核对最新内容。未重复提交。'): never => {
  throw new WorkbenchError('CONCURRENT_CHANGE', message, 409)
}
const hasContent = (d: ModelRow) => !!String(d.text ?? '').trim() || asArray(d.images).length ||
  asArray(d.composerReferences).length || d.reference || d.newMatter || d.replyMatterId ||
  asArray(d.recipientIds).length || asArray(d.expectedDelivery).length || d.assistantId

export function intakeList(repo: BotDirectoryRepository, id: string, start: unknown) {
  const row = repo.find('botChannelIntake', id)
  return asArray(row?.items).filter(item => (item.contextStart ?? '') === (start ?? ''))
}

// One synchronous compare-and-swap moves the draft, including its media references.
// Nothing here can start a job, grant access, or publish a message to a bot.
export function changeIntake(repo: BotDirectoryRepository, input: unknown, conversation: ModelRow, enabled: boolean) {
  const cmd = command.parse(input)
  const { id, operation } = cmd
  const current = asObject(conversation.draft)
  const source = repo.findForWrite('botConversation', id)
  if (!source || conversation.id !== id || conversation.archived || source.archived ||
      asObject(conversation.contextSession).invalidatedNeedsFresh || source.contextStart !== conversation.contextStart)
    return conflict('话题不可办理，请核对当前上下文。')
  const state = repo.findForWrite('botChannelIntake', id)
  const items = intakeList(repo, id, source.contextStart)
  const target = items.find(item => item.id === cmd.target)
  const empty = { version: cmd.version + 1, text: '', reference: null, assistantId: null, recipientIds: [],
    composerReferences: [], needsRecipient: false, images: [], expectedDelivery: [] }
  let draft: ModelRow | undefined
  // A missing work receipt locks the submitted draft. Store any independent
  // question separately, without consuming that draft, its images or its grant.
  if (operation === 'queue') {
    const entry = cmd.independent
    if (!entry || (entry.contextStart ?? '') !== (source.contextStart ?? '')) return conflict()
    const queued = Array.isArray(state?.queued) ? state.queued : []
    if (queued.includes(entry.token)) {
      if (items.some(i => i.id === entry.token && asObject(i.draft).text === entry.text)) return
      return conflict()
    }
    if (items.some(i => i.id === entry.token)) return conflict()
    items.push({ id: entry.token, kind: 'busy', createdAt: new Date().toISOString(), contextStart: source.contextStart,
      revision: Number(state?.version ?? 0) + 1,
      draft: { ...empty, text: entry.text, intakeId: entry.token, routingStart: entry.token } })
    repo.saveIntakes(id, items, state, undefined, [...queued, entry.token])
    return
  }
  if (operation !== 'cancel' && (current.version !== cmd.version || asObject(source.draft).version !== cmd.version)) return conflict()
  if (operation === 'receive') {
    if (!cmd.kind || (!enabled && !['clarify', 'busy'].includes(cmd.kind)) || current.newMatter || current.replyMatterId ||
        !String(current.text ?? '').trim() && !asArray(current.images).length) return conflict()
    const key = current.intakeId ?? newId()
    if (items.some(item => item.id === key)) return conflict()
    // Resuming then returning the same request must never revalidate a stale card.
    items.push({ id: key, revision: Number(state?.version ?? 0) + 1, createdAt: new Date().toISOString(), contextStart: source.contextStart,
      reason: cmd.reason, kind: cmd.kind, draft: { ...asObject(source.draft), intakeId: key } })
    draft = empty
  } else {
    if (!target || target.revision !== cmd.revision) return conflict()
    const initialization = asObject(target.initialization)
    if (initialization.status === 'running' || initialization.status === 'completed')
      return conflict('初始化已受理，请查看原消息进度。')
    const pending = asObject(target.draft)
    const selection = target.kind === 'scaffold' && standardInitialization(String(pending.text))
    if (operation === 'decline') {
      if (target.kind !== 'selector') return conflict()
      target.kind = 'clarify'
      target.reason = '请补充具体环节或期望结果。'
      target.revision = Number(target.revision) + 1
    } else if (operation === 'supplement') {
      const answer = selection ? initializationReply(cmd.answer ?? '', selection.candidates) : scaffoldAnswer(cmd.answer ?? '')
      if (!cmd.answer || cmd.answer.includes('\0') || (cmd.fromComposer && (target.kind !== 'scaffold' || !answer ||
          String(current.text).trim() !== cmd.answer || hasContent({ ...current, text: '' }))))
        return conflict()
      const side = target.kind === 'scaffold' && scaffoldAnswer(cmd.answer)
      const text = supplementText(String(pending.text), cmd.answer, !selection && target.kind === 'scaffold')
      if (Buffer.byteLength(text) > 32768) return conflict('补充后内容过长，请精简。')
      target.draft = { ...pending, text }
      target.revision = Number(target.revision) + 1
      delete target.initialization
      target.kind = selection && answer ? 'scaffold' : side === 'both' ? 'plan' : 'ready'
      target.reason = ''
      if (cmd.fromComposer) draft = empty
    } else {
      items.splice(items.indexOf(target), 1)
      if (operation === 'resume') {
        if (hasContent(current)) return conflict('底部有其他草稿，请先处理或保留为独立问题。')
        draft = { ...pending, version: cmd.version + 1 }
      }
    }
  }
  repo.saveIntakes(id, items, state, draft && { ...source, draft, grant: null })
}
