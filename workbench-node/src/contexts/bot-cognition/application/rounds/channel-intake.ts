import { captureAccess } from '../task-access.js'
import { continuationIndex, continueRequest, historyEntry, type IntakeContext } from './channel-continuation.js'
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
  operation: z.enum(['receive', 'cancel', 'supplement', 'resume', 'decline', 'queue', 'continue']),
  roundId: opaqueId.optional(), cardId: opaqueId.optional(), intakeVersion: version.optional(),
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
  Array.isArray(d.recipientIds) && d.recipientIds.length || Array.isArray(d.expectedDelivery) && d.expectedDelivery.length || d.assistantId

export function intakeList(repo: BotDirectoryRepository, id: string, start: unknown) {
  const row = repo.find('botChannelIntake', id)
  return asArray(row?.items).filter(item => (item.contextStart ?? '') === (start ?? ''))
}

// One synchronous compare-and-swap moves the draft, including its media references.
// Nothing here can start a job, grant access, or publish a message to a bot.
export function changeIntake(repo: BotDirectoryRepository, input: unknown, view: IntakeContext, enabled: boolean) {
  const { conversation } = view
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
      draft: { ...empty, taskAccess: captureAccess(repo, source), text: entry.text, intakeId: entry.token, routingStart: entry.token } })
    repo.saveIntakes(id, items, state, undefined, [...queued, entry.token])
    return
  }
  if (operation !== 'cancel' && operation !== 'continue' && (current.version !== cmd.version || asObject(source.draft).version !== cmd.version)) return conflict()
  if (operation === 'continue') {
    const result = continueRequest(view, items, state, cmd)
    if (result.changed) repo.saveIntakes(id, items, state)
    return result
  }
  if (operation === 'receive') {
    if (!cmd.kind || (!enabled && !['clarify', 'busy'].includes(cmd.kind)) || current.newMatter || current.replyMatterId ||
        !String(current.text ?? '').trim() && !asArray(current.images).length) return conflict()
    const key = current.intakeId ?? newId()
    if (items.some(item => item.id === key)) return conflict()
    if (current.continuation && cmd.kind === 'selector') return conflict('原任务已有接手记录，请在原消息核对成员。')
    // Resuming then returning the same request must never revalidate a stale card.
    items.push({ id: key, revision: Number(state?.version ?? 0) + 1, createdAt: new Date().toISOString(), contextStart: source.contextStart,
      reason: cmd.reason, kind: cmd.kind, draft: { ...asObject(source.draft), taskAccess: asObject(source.draft).taskAccess ?? captureAccess(repo, source), intakeId: key } })
    draft = empty
  } else {
    if (!target || target.revision !== cmd.revision) return conflict()
    const index = continuationIndex(view)
    const origin = index.identify(target)
    if (index.receipts.has(String(target.id)) || origin && index.latest.get(origin.rootRoundId)?.id !== origin.sourceRoundId)
      return conflict('已有更新的执行记录，请刷新查看。')
    const related = origin ? index.group(items).get(origin.rootRoundId)!.filter(i =>
      index.identify(i)?.sourceRoundId === origin.sourceRoundId && !index.receipts.has(String(i.id))) : [target]
    if (origin && operation === 'cancel' && related.some(i => i !== target && asObject(i.draft).continuation))
      return conflict('已有续办记录，请刷新后核对。')
    if (origin && operation !== 'cancel' && (!asObject(target.draft).continuation || related.length > 1))
      return conflict('请先在原任务继续处理。')
    if (origin && operation === 'cancel' && related.some(i => ['running','completed'].includes(String(asObject(i.initialization).status))))
      return conflict('初始化已受理，请核对原记录。')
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
    } else if (operation === 'supplement' && origin && target.kind === 'ready') {
      if (!cmd.answer || cmd.answer.includes('\0') || cmd.fromComposer) return conflict()
      const context = asObject(pending.continuation)
      const prior = Array.isArray(context.supplements) ? context.supplements : []
      if (prior.includes(cmd.answer)) return
      const supplements = [...prior, cmd.answer]
      if (Buffer.byteLength(supplements.join('\n')) > 8192) return conflict('补充信息过长，请精简。')
      target.draft = { ...pending, continuation: { ...context, supplements } }
      target.revision = Number(state?.version ?? 0) + 1
    } else if (operation === 'supplement') {
      const answer = selection ? initializationReply(cmd.answer ?? '', selection.candidates) : scaffoldAnswer(cmd.answer ?? '')
      if (!cmd.answer || cmd.answer.includes('\0') || (cmd.fromComposer && (
          target.kind !== 'clarify' && (target.kind !== 'scaffold' || !answer) ||
          current.continuation || current.intakeId || current.prepared || current.previewOnly ||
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
      for (const item of related) items.splice(items.indexOf(item), 1)
      if (origin && state) {
        const entries = related.flatMap(i => [...asArray(i.history), historyEntry(i, operation === 'cancel' ? '已取消' : '已恢复')])
        state.past = [...asArray(state.past), ...entries.map(e => ({ ...e, rootRoundId: origin.rootRoundId,
          closedAtVersion: Number(state.version) + 1, contextStart: source.contextStart }))]
      }
      if (operation === 'resume') {
        if (hasContent(current)) return conflict('底部有其他草稿，请先处理或保留为独立问题。')
        draft = { ...pending, version: cmd.version + 1 }
      }
    }
  }
  repo.saveIntakes(id, items, state, draft && { ...source, draft, grant: null })
}
