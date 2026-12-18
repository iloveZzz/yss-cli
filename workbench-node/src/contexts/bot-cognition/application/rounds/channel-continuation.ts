import { WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { standardInitialization } from '../../../../protocol/contracts/bot-initialization.js'
import { asArray, asObject } from '../local-bot-prompt.js'

export type IntakeContext = {
  conversation: ModelRow
  rounds: ModelRow[]
  structuredInputs: ModelRow[]
  unreviewedRoundIds: string[]
  activity?: (id: string) => ReadonlyArray<{ kind: string }>
}
type Origin = { rootRoundId: string; sourceRoundId: string; cardId?: string }
const reject = (message: string): never => { throw new WorkbenchError('CONCURRENT_CHANGE', message, 409) }

function eligible(row: ModelRow, conversation: ModelRow) {
  const bot = asObject(row.bot)
  return bot.conversationId === conversation.id && (bot.contextStart ?? '') === (conversation.contextStart ?? '') &&
    !bot.matterId && !bot.delegation && !bot.consultation && !bot.verificationSource && !bot.delivery &&
    !bot.fromQueuedNote && !bot.delegationWakeup && typeof bot.prompt === 'string' && !!bot.prompt.trim()
}

export function continuationIndex(view: IntakeContext) {
  const rounds = view.rounds.filter(r => eligible(r, view.conversation))
  const byId = new Map(rounds.map(row => [String(row.id), row]))
  const cards = new Map(view.structuredInputs.map(card => [String(card.id), card]))
  function rootOf(row: ModelRow) {
    const seen = new Set<string>()
    let candidate = row
    while (!seen.has(String(candidate.id))) {
      seen.add(String(candidate.id))
      const bot = asObject(candidate.bot)
      const parent = byId.get(String(asObject(bot.continuation).rootRoundId ?? bot.retryOf))
      if (!parent) return String(candidate.id)
      candidate = parent
    }
    return String(row.id)
  }
  const latest = new Map<string, ModelRow>()
  const receipts = new Map<string, ModelRow>()
  for (const row of rounds) {
    latest.set(rootOf(row), row)
    const id = asObject(row.bot).intakeId
    if (typeof id === 'string') receipts.set(id, row)
  }
  // Older clients stored a generated retry in the text. Exact framing alone is
  // never a link: require the stored round reference or a verified card owner.
  function identify(item: ModelRow): Origin | undefined {
    const draft = asObject(item.draft)
    const origin = asObject(draft.continuation)
    const existing = byId.get(String(origin.sourceRoundId))
    if (existing && rootOf(existing) === origin.rootRoundId) return origin as Origin
    if (!['selector','clarify','busy','ready'].includes(String(item.kind)) || item.initialization ||
        draft.newMatter || draft.replyMatterId || Array.isArray(draft.expectedDelivery) && draft.expectedDelivery.length ||
        asArray(draft.images).length || asArray(draft.composerReferences).length ||
        Array.isArray(draft.recipientIds) && draft.recipientIds.length || draft.assistantId) return
    const text = String(draft.text ?? '')
    const reference = asObject(draft.reference)
    if (reference.kind && !['conclusion','user'].includes(String(reference.kind))) return
    const cardId = text.match(/请核对本话题「[^\n]+」第 \d+ 版答复（([a-f0-9]{32})）。只沿用仍有效的决定。/)?.[1]
    const card = cardId ? cards.get(cardId) : undefined
    if (cardId && (!card || card.matterId || card.conversationId !== view.conversation.id)) return
    const row = byId.get(String(reference.roundId ?? card?.jobId))
    if (!row || card && card.jobId !== row.id || !['failed','canceled','cancelled','stopped','interrupted'].includes(String(row.status))) return
    const prompt = String(asObject(row.bot).prompt).trim()
    const guidance = [
      '请按当前只读范围核对原轮结果与当前检出（不修改工程文件）。',
      '请先核对原轮改动与当前工作区状态（保留无关用户改动），直接按当前完全访问权限继续推进并落实修改。',
      '请按当前完全访问权限直接继续推进并落实所需修改与验证。',
      '请核对原轮结果与当前工作区状态，继续推进未完成事项；涉及首次写入时按「先询问」流程发起确认。',
    ]
    const attempts = guidance.flatMap((g, i) => [
      g + '\n' + (i ? '重新继续处理原任务：' : '再次核对原任务：') + prompt,
      g + '\n' + (i ? '继续完成原轮的未完成事项。' : '继续核对原轮的未完成事项。'),
    ])
    const suffix = card ? '原轮已中断。请核实已有回执，仅重新提出未决定的问题或未完成的评审，不重复成稿或写入。\n请核对本话题「' +
      card.title + '」第 ' + card.revision + ' 版答复（' + card.id + '）。只沿用仍有效的决定。' : ''
    const prefixes = card ? [suffix, prompt + '\n\n' + suffix] : ['']
    if (!prefixes.some(p => p && text === p || attempts.some(t => text === (p ? p + '\n\n' : '') + t)) &&
        !(reference.kind === 'user' && row.status === 'failed' && ['再次尝试原任务。','继续处理原任务。'].includes(text))) return
    return { rootRoundId: rootOf(row), sourceRoundId: String(row.id), cardId }
  }
  function group(items: ModelRow[]) {
    const groups = new Map<string, ModelRow[]>()
    for (const item of items) {
      const origin = identify(item)
      if (!origin) continue
      const list = groups.get(origin.rootRoundId) ?? []
      // Prefer an already materialized request over a generated legacy draft.
      if (asObject(item.draft).continuation) list.unshift(item)
      else list.push(item)
      groups.set(origin.rootRoundId, list)
    }
    return groups
  }
  return { byId, cards, rootOf, latest, identify, group, receipts }
}

export function historyEntry(item: ModelRow, status?: string) {
  return { id: item.id, createdAt: item.createdAt, reason: item.reason, status,
    text: asObject(item.draft).text, revision: item.revision,
    supplements: asObject(asObject(item.draft).continuation).supplements }
}

export function channelRequests(items: ModelRow[], view: IntakeContext) {
  const index = continuationIndex(view)
  const heads: Record<string, string> = {}
  for (const [id, row] of index.byId) {
    const latest = index.latest.get(index.rootOf(row))
    if (latest && latest.id !== id) heads[id] = String(latest.id)
  }
  const past: ModelRow[] = []
  items = items.filter(item => {
    const receipt = index.receipts.get(String(item.id))
    const origin = index.identify(item)
    const superseded = origin && heads[origin.sourceRoundId] && !item.initializationStatus
    if (!receipt && !superseded) return true
    const rootRoundId = receipt ? index.rootOf(receipt) : origin!.rootRoundId
    for (const entry of [...asArray(item.history), historyEntry(item, '已有执行回执')])
      past.push({ ...entry, rootRoundId })
    return false
  })
  const groups = index.group(items)
  const intakes = items.flatMap((item): ModelRow[] => {
    const origin = index.identify(item)
    if (!origin) return [item]
    const group = groups.get(origin.rootRoundId)!
    if (group[0] !== item) return []
    const legacy = group.filter(i => !asObject(i.draft).continuation)
    return [{ ...item, origin, legacy: legacy.includes(item),
      history: [...asArray(item.history), ...legacy.map(i => historyEntry(i))] }]
  })
  return { intakes, heads, past }
}

export type ContinueAction = { roundId?: string; cardId?: string; target?: string; revision?: number; intakeVersion?: number }
export function continueRequest(view: IntakeContext, items: ModelRow[], state: ModelRow | null, cmd: ContinueAction) {
  const index = continuationIndex(view)
  const row = index.byId.get(String(cmd.roundId))
  if (!row) return reject('原任务不属于当前有效话题。请核对原记录。')
  const rootRoundId = index.rootOf(row)
  const sourceRoundId = String(row.id)
  const latest = index.latest.get(rootRoundId)!
  const bot = asObject(row.bot)
  const card = cmd.cardId ? index.cards.get(cmd.cardId) : undefined
  if (cmd.cardId && (!card || card.jobId !== row.id || card.matterId || card.conversationId !== view.conversation.id ||
      card.status !== 'expired')) return reject('原卡状态已变化，请核对最新回执。')
  const target = cmd.target && items.find(i => i.id === cmd.target)
  const accepted = cmd.target && index.receipts.get(cmd.target)
  if (accepted) return { roundId: accepted.id }
  const draft = asObject(view.conversation.draft)
  if (latest.id !== row.id) return { roundId: latest.id }
  if (asObject(draft.continuation).rootRoundId === rootRoundId) return { draftId: draft.intakeId }
  if (view.unreviewedRoundIds.includes(sourceRoundId) || row.status === 'recoveryRequired' || bot.gitPending || bot.gitPushPending)
    return reject('执行结果待核对，请先查看追踪和工程回执。')
  if (!['failed','interrupted','canceled','cancelled','stopped'].includes(String(row.status))) return { roundId: row.id }
  const group = index.group(items).get(rootRoundId)?.filter(i => !index.receipts.has(String(i.id)) &&
    index.identify(i)?.sourceRoundId === sourceRoundId) ?? []
  const ready = group.find(i => asObject(i.draft).continuation)
  if (ready && (!cmd.target || group.includes(target as ModelRow))) return { intakeId: ready.id }
  // Progress on an unrelated card advances the inbox revision. Only a change
  // to this request can invalidate a user's attempt to continue it.
  const version = cmd.intakeVersion
  if (version === undefined || version > Number(state?.version ?? 0) || asArray(state?.past).some(entry =>
      entry.rootRoundId === rootRoundId && Number(entry.closedAtVersion) > version))
    return reject('原任务状态已更新，请核对最新记录。')
  if (cmd.target) {
    if (!target || target.revision !== cmd.revision || target.initialization) return reject('所选记录已变化，请重新核对。')
    if (!group.includes(target)) {
      const d = asObject(target.draft)
      if (index.identify(target) || !['selector','clarify','busy','ready'].includes(String(target.kind)) ||
          asArray(d.images).length || asArray(d.composerReferences).length || d.newMatter || d.replyMatterId ||
          Array.isArray(d.expectedDelivery) && d.expectedDelivery.length || asObject(d.reference).kind === 'message' ||
          d.assistantId || Array.isArray(d.recipientIds) && d.recipientIds.length ||
          asObject(d.reference).roundId && asObject(d.reference).roundId !== sourceRoundId)
        return reject('这条消息带有其他归属或材料，不能关联到原任务。')
      group.push(target)
    }
  }
  if (ready && asObject(ready.initialization).status === 'running') return reject('工程正在初始化，请完成后再关联。')
  const history = group.flatMap(i => [...asArray(i.history), ...(!asObject(i.draft).continuation ? [historyEntry(i)] : [])])
  const selected = ready ?? group[0]
  const id = selected?.id ?? newId()
  // Older retryOf jobs recorded the retry instruction as the prompt.
  const original = bot.retryOf ? asObject(index.byId.get(rootRoundId)?.bot) : bot
  const prompt = String(original.prompt).trim()
  const hasMaterials = [bot, original].some(b => asArray(b.images).length || asArray(b.composerReferences).length ||
    b.reference && !(b.retryOf && asObject(b.reference).roundId === b.retryOf))
  const expected = Array.isArray(bot.expectedDelivery) && bot.expectedDelivery.length ? bot.expectedDelivery :
    Array.isArray(original.expectedDelivery) ? original.expectedDelivery : []
  const scaffold = !hasMaterials && !expected.length && standardInitialization(prompt)
  const events = view.activity?.(sourceRoundId) ?? []
  const activity = { written: events.filter(e => e.kind === 'agentFileWritten').length,
    failed: events.filter(e => e.kind === 'agentFileWriteFailed').length }
  const priorCard = group.map(i => index.identify(i)?.cardId).find(Boolean)
  const supplements = asObject(bot.continuation).supplements
  const origin = { rootRoundId, sourceRoundId, cardId: cmd.cardId ?? priorCard, supplements,
    action: row.status === 'failed' ? 'retry' : 'continue', hasMaterials, activity }
  const receiver = bot.assistantId
  const next: ModelRow = { id, contextStart: view.conversation.contextStart,
    createdAt: selected?.createdAt ?? new Date().toISOString(),
    kind: scaffold ? 'scaffold' : 'ready',
    draft: { text: prompt, version: draft.version, reference: null, continuation: origin, intakeId: id,
      routingStart: id, assistantId: receiver, recipientIds: receiver ? [receiver] : [],
      expectedDelivery: expected, composerReferences: [], images: [], needsRecipient: false },
    ...(ready ?? {}), history, revision: ready?.initialization ? ready.revision : Number(state?.version ?? 0) + 1 }
  const at = selected ? items.indexOf(selected) : items.length
  items.splice(at, selected ? 1 : 0, next)
  for (const old of group) if (old !== selected) items.splice(items.indexOf(old), 1)
  return { intakeId: id, changed: true, created: !ready }
}
