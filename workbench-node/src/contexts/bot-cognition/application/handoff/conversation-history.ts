import type { BotDirectoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import { terminalJobStatus } from '../../../../kernel/storage/history.js'
import { WorkbenchError, sha256 } from '../../../../protocol.js'
import { skillInteractionSchema } from '../../../../protocol/bot-skill-interaction.js'
import type { ModelRow, WorkbenchStore } from '../../../../store.js'
import { sameProject } from '../../domain/memory-policy.js'
import { assertNoMemorySecrets } from '../../domain/bot-memory-security.js'
import type { HandoffSixSections } from './handoff-runtime.js'

export interface HistorySource {
  id: string
  number: number
  kind: 'full' | 'excerpt' | 'omitted'
  hasFiles: boolean
  missingReceipt: boolean
  suggestedRevision?: number
  supersededBy?: number
  conflict?: boolean
}
export interface HandoffCoverage {
  phoneRestriction?: 'mask' | 'omit'
  phoneChoice?: import('./handoff-decisions.js').PhoneChoice
  sources: HistorySource[]
  total: number
  matterId: string | null
  inherited: boolean
  omitted: number
  partial: number
  requiresReview: boolean
}
export interface HistoryItem extends HistorySource {
  user: string
  reply: string
  receipt: string
  decisions: string[]
  assistant: string
}

function row(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as ModelRow) : {}
}

export function withinConversationScope(conversation: ModelRow, round: ModelRow, solo = false) {
  const project = row(conversation.checkout).projectId ?? null
  const bot = row(round.bot)
  // A routed reply is only available through an explicit, recipient-scoped reference.
  if (bot.consultation || bot.routingScope || conversation.contextStart !== bot.contextStart) return false
  const checkout = row(bot.checkout).projectId
  return (!solo || bot.assistantId == null || bot.assistantId === conversation.ownerId) &&
    sameProject(project, checkout ?? round.projectId) && (round.projectId == null || sameProject(round.projectId, project))
}

export function historicalTurns(jobs: ModelRow[], currentId?: string) {
  return jobs
    .filter((job) => {
      const bot = row(job.bot)
      return (
        job.id !== currentId &&
        !bot.delivery &&
        !bot.delegation &&
        !bot.delegationWakeup &&
        !bot.matterExpert &&
        !row(bot.matterContinuation).expertId &&
        terminalJobStatus(String(job.status))
      )
    })
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)))
}

export function matterOf(job: ModelRow) {
  const id = row(job.bot).matterId
  return typeof id === 'string' ? id : null
}

export function hasUnknownResult(job: ModelRow, evidence: ModelRow | null | undefined) {
  const bot = row(job.bot)
  return (
    job.status === 'recoveryRequired' || !!bot.gitPending || !!bot.gitPushPending ||
    (Array.isArray(evidence?.uncertainPaths) && evidence.uncertainPaths.length > 0) ||
    (bot.accessMode === 'requestEdit' && row(bot.writeApproval).status === 'approved' && !evidence?.captured) ||
    (bot.edit === true && (evidence?.captured !== true || typeof evidence.changeCount !== 'number'))
  )
}

export function readLatestAgentText(store: WorkbenchStore, jobId: string): string {
  let cursor = 0
  let latest = ''
  let streamingId: unknown
  let streaming = ''
  for (;;) {
    const page = store.jobEvents(jobId, cursor)
    for (const evt of page.items) {
      if (evt.kind === 'item/agentMessage/delta') {
        const payload = row(evt.payload)
        if (typeof payload.delta !== 'string') continue
        if (streamingId !== payload.itemId) streaming = ''
        streamingId = payload.itemId
        streaming = excerpt(streaming + payload.delta, 4000)
      } else if (evt.kind === 'item/completed') {
        const payload = row(evt.payload)
        const item = row(payload.item)
        if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
          latest = excerpt(item.text.trim(), 4000)
          streaming = ''
        }
      }
    }
    if (!page.hasMore || page.items.length === 0) break
    cursor = page.nextAfter
  }
  return streaming.trim() || latest
}

export function safeHistoryText(text: string) {
  try {
    assertNoMemorySecrets('historical-message', text)
    return text
  } catch { return '〔敏感材料已排除〕' }
}

// Only complete user messages can be treated as decisions. A clipped span is never
// automatically used to fill a handoff. Preserve both ends for human review.
export function excerpt(text: string, limit: number) {
  if (text.length <= limit) return text
  const span = Math.max(0, Math.floor((limit - 20) / 2))
  return text.slice(0, span) + ' …〔中段省略，需核对原文〕… ' + (span ? text.slice(-span) : '')
}

export function describeTurn(
  job: ModelRow,
  number: number,
  evidence: ModelRow | null | undefined,
  read: () => string,
  answers: string[] = [],
): HistoryItem {
  const bot = row(job.bot)
  const count = Array.isArray(bot.images) ? bot.images.length : 0
  const text = String(bot.prompt ?? '').trim()
  const user = safeHistoryText(text) + (count ? `\n〔原轮有 ${count} 张图片，本轮未重读〕` : '')
  const missingReceipt = hasUnknownResult(job, evidence)
  const files = Array.isArray(evidence?.files)
    ? evidence.files
        .map((f) => {
          const { path, beforeDigest, afterDigest } = row(f)
          if (!path) return ''
          return (
            String(path) +
            (typeof afterDigest === 'string'
              ? '（' +
                (typeof beforeDigest === 'string' ? beforeDigest.slice(0, 12) : '新增') +
                ' → ' +
                afterDigest.slice(0, 12) +
                '）'
              : '')
          )
        })
        .filter(Boolean)
    : []
  const receipt = missingReceipt
    ? '写入结果未知，须查原请求，不能补发'
    : evidence?.captured && typeof evidence.changeCount === 'number'
      ? `受控文件变更 ${evidence.changeCount} 项${files.length ? ' · ' + files.join('、') : ''}`
      : bot.edit === false
        ? '只读轮次'
        : '未提供文件回执'
  const reply = safeHistoryText(read() || String(job.replyExcerpt ?? ''))
  return {
    id: String(job.id),
    number,
    user,
    reply,
    decisions: answers.map(safeHistoryText),
    kind: 'full',
    assistant: String(bot.assistantName ?? '助手'),
    hasFiles: files.length > 0,
    missingReceipt,
    receipt: safeHistoryText(`${job.status} · ${receipt}`),
  }
}

/** Read original answers paired to the question. Never include write, GUI, or other approval payloads. */
export function roundAnswers(store: WorkbenchStore, id: string, answersOnly = false) {
  if (!store.firstJobEventPayload(id, 'botQuestionResult') && !store.firstJobEventPayload(id, 'botSteerStatus')) return []
  const submitted = new Map<string, string>()
  const questions = new Map<unknown, string>()
  const answers: string[] = []
  let cursor = 0
  for (;;) {
    const page = store.jobEvents(id, cursor)
    for (const event of page.items) {
      const p = row(event.payload)
      const request = row(p.request)
      if (event.kind === 'botSteerSubmitted' && p.host === 'opencode' && typeof p.steerId === 'string' && typeof p.text === 'string') {
        submitted.set(p.steerId, p.text)
      }
      if (event.kind === 'botSteerStatus' && p.status === 'consumed' && typeof p.steerId === 'string') {
        const text = submitted.get(p.steerId)
        if (text) answers.push(safeHistoryText('轮中补充 · ' + text))
        submitted.delete(p.steerId)
      }
      if (event.kind === 'inputRequested' && request.protocolMethod === 'bot/askQuestion') {
        const list = row(request.params).questions
        if (Array.isArray(list)) questions.set(p.requestId, list.map((q) => row(q).question).join(' / '))
      }
      if (event.kind === 'botQuestionResult' && typeof p.answer === 'string' && questions.has(p.requestId))
        answers.push(safeHistoryText(answersOnly ? p.answer : questions.get(p.requestId) + ' · ' + p.answer))
    }
    if (!page.hasMore || !page.items.length) return answers
    cursor = page.nextAfter
  }
}

export function decisionsByJob(records: ModelRow[], conversationId: string, matterId: string | null) {
  const cards = records.filter(
    (c) =>
      c.conversationId === conversationId &&
      (c.matterId ?? null) === matterId &&
      c.status === 'answered' &&
      c.sessionKind !== 'setup_guide',
  )
  const superseded = new Set(cards.map((c) => c.revises).filter(Boolean))
  const changes = new Map<string, string>()
  const conflicts = new Set<string>()
  const decisions = new Map<string, string[]>()
  for (const c of cards) {
    const original = c.revises ? cards.find((old) => old.id === c.revises) : undefined
    if (original) changes.set(String(original.jobId), String(c.jobId))
    if (superseded.has(c.id) || !c.readableSummary) continue
    if (c.interaction && !skillInteractionSchema.safeParse(c.interaction).success) continue
    const issues = row(c.interaction).conflicts
    if (Array.isArray(issues) && issues.length) conflicts.add(String(c.jobId))
    const id = String(c.jobId)
    decisions.set(id, [...(decisions.get(id) ?? []), String(c.readableSummary)])
  }
  return { decisions, changes, conflicts }
}

export function historyDigest(jobs: ModelRow[]) {
  return sha256(JSON.stringify(jobs.map((j) => [j.id, j.status, matterOf(j), j.updatedAt])))
}

export function packHistory(items: HistoryItem[], inherited: string, matterId: string | null) {
  const prefix = inherited ? '上次人工确认的背景（不代表当前授权）\n' + safeHistoryText(inherited) + '\n\n' : ''
  let remaining = 36_000 - prefix.length
  const blocks = new Map<number, string>()
  const sources: HistorySource[] = items.map(({ id, number, hasFiles, missingReceipt, supersededBy, conflict }) => ({
    id,
    number,
    kind: 'omitted',
    hasFiles,
    missingReceipt,
    supersededBy,
    conflict,
  }))
  // Reserve space for early user constraints and durable receipts before spending
  // the remainder on full, recent question/answer pairs.
  const reserve = Math.max(0, Math.floor(remaining * 0.38))
  for (let i = items.length - 1; i >= 0; i--) {
    const r = items[i]!
    const block = `第 ${r.number} 轮\n用户：${r.user}\n${r.decisions.join('\n')}\n回执：${r.receipt}\n助手：${r.reply || '（无可核对正文）'}\n\n`
    if (block.length > remaining - reserve) break
    blocks.set(i, block)
    remaining -= block.length
    sources[i]!.kind = r.user.includes('〔') || r.reply.includes('〔') || !r.reply ? 'excerpt' : 'full'
  }
  const pending = items.map((_, i) => i).filter((i) => !blocks.has(i))
  for (const i of pending.reverse()) {
    const r = items[i]!
    const limit = Math.min(2400, Math.max(250, Math.floor(remaining / (i + 1)) - 80))
    const detail = [r.user, ...r.decisions].join('\n')
    const block = `第 ${r.number} 轮（摘录）\n用户：${excerpt(detail, limit)}\n回执：${excerpt(r.receipt, 240)}\n\n`
    if (block.length > remaining) continue
    blocks.set(i, block)
    remaining -= block.length
    sources[i]!.kind = 'excerpt'
  }
  const omitted = sources.filter((r) => r.kind === 'omitted').length
  const partial = sources.filter((r) => r.kind === 'excerpt').length
  const requiresReview = !!(
    partial ||
    omitted ||
    inherited ||
    items.some(
      (r) =>
        r.missingReceipt ||
        r.conflict ||
        r.user.includes('〔') ||
        r.reply.includes('〔') ||
        r.reply.length >= 4000 ||
        r.decisions.some((s) => s.includes('〔')),
    )
  )
  const coverage: HandoffCoverage = {
    sources,
    total: items.length,
    matterId,
    inherited: !!inherited,
    omitted,
    partial,
    requiresReview,
  }
  return { coverage, transcript: prefix + items.map((_, i) => blocks.get(i) ?? '').join('') }
}

function wholeLines(lines: string[], limit = 2100) {
  let text = ''
  for (const line of [...lines].reverse()) {
    if (!line.trim() || line.includes('〔') || line.length + text.length + 1 > limit) continue
    text = line + (text ? '\n' + text : '')
  }
  return text
}

export function snapshotHistory(
  store: WorkbenchStore,
  directory: Pick<BotDirectoryRepository, 'find' | 'list'>,
  conv: ModelRow,
  rounds: ModelRow[],
  selection?: string | null,
) {
  const cid = String(conv.id)
  const assistants = directory.find('botCatalog', 'main')?.assistants
  const solo = Array.isArray(assistants) && assistants.some(a => a.id === conv.ownerId)
  const allowed = rounds.filter(round => withinConversationScope(conv, round, solo))
  const scopes = new Set(allowed.map(matterOf))
  if (scopes.size > 1 && selection === undefined)
    throw new WorkbenchError('CONFLICT', '该话题包含多个事项，请先选择本次交接的事项。', 409)
  const matterId = selection === undefined ? matterOf(allowed.at(-1) ?? {}) : selection
  if (rounds.length && !scopes.has(matterId)) throw new WorkbenchError('CONFLICT', '原事项已变化，请重新选择。', 409)
  const { decisions, changes, conflicts } = decisionsByJob(directory.list('botStructuredInput'), cid, matterId)
  const ranks = new Map(rounds.map((r, i) => [String(r.id), i + 1]))
  const versions: unknown[] = []
  const items = rounds.flatMap((r, i) => {
    if (matterOf(r) !== matterId || !withinConversationScope(conv, r, solo)) return []
    const id = String(r.id)
    const receipt = directory.find('botEvidence', id)
    const files = Array.isArray(receipt?.files) ? receipt.files as ModelRow[] : []
    versions.push([id, files.map(file => [file?.path, file?.beforeDigest, file?.afterDigest])])
    const item = describeTurn(r, i + 1, receipt,
      () => readLatestAgentText(store, id), [...roundAnswers(store, id), ...(decisions.get(id) ?? [])])
    item.supersededBy = ranks.get(changes.get(id) ?? '')
    item.conflict = conflicts.has(id)
    return [item]
  })
  if (items.some(r => r.missingReceipt)) throw new WorkbenchError('CONFLICT', '原操作结果尚未核实，请先回到原请求核对写入回执。', 409)
  const inherited = !conv.contextStart && matterId === null ? String(conv.handoffSummary ?? '') : ''
  // Job timestamps do not change when a card is corrected or a receipt is
  // reconciled separately. Bind exactly the evidence used for this handoff.
  const evidenceDigest = sha256(JSON.stringify([matterId, items, versions, inherited,
    inherited ? conv.handoffSections : null]))
  return { ...packHistory(items, inherited, matterId), items, roundCount: rounds.length,
    sourceDigest: historyDigest(rounds), evidenceDigest }
}

export function prefillFacts(items: HistoryItem[], inherited?: HandoffSixSections): HandoffSixSections {
  const latest = items.at(-1)
  const facts = items.flatMap((r) => r.decisions.map((v) => `第 ${r.number} 轮用户答复 · ${v}`))
  const gaps = items
    .filter((r) => r.conflict || r.user.includes('〔') || !r.reply)
    .map((r) => `第 ${r.number} 轮 · ${r.conflict ? '原审阅有冲突，需明确取舍' : '材料不全，请核对影响'}`)
  const receipts = items.filter((r) => r.hasFiles || r.missingReceipt).map((r) => `第 ${r.number} 轮 · ${r.receipt}`)
  return {
    goalAndStage: wholeLines(latest ? [latest.user] : [inherited?.goalAndStage ?? '']),
    confirmedDecisions: wholeLines([inherited?.confirmedDecisions ?? '', ...facts]),
    filesAndState: wholeLines([inherited?.filesAndState ?? '', ...receipts]),
    excludedAttempts: inherited?.excludedAttempts ?? '',
    pendingConstraints: wholeLines([inherited?.pendingConstraints ?? '', ...gaps]),
    nextSteps: '',
  }
}

export function validateReview(sections: HandoffSixSections, review: unknown, structuredChoice = false) {
  if (
    !sections.goalAndStage ||
    !sections.nextSteps ||
    !sections.confirmedDecisions ||
    !sections.filesAndState ||
    !sections.pendingConstraints
  )
    throw new WorkbenchError(
      'INVALID_INPUT',
      '请补齐目标、决定、文件状态、约束和下一步。无相关内容时请明确填“无”。',
      400,
    )
  const input = row(review)
  if (input.kind !== 'verified' && input.kind !== 'resolved' && input.kind !== 'excluded')
    throw new WorkbenchError('CONFLICT', '请核对原话、已变更决定和执行回执，先解决影响本次任务的缺口。', 409)
  if (!structuredChoice && input.kind !== 'verified') {
    const note = typeof input.note === 'string' ? input.note.trim() : ''
    const label = input.kind === 'excluded' ? '本次排除，不执行' : '核对后采用'
    if (!note || !sections.pendingConstraints.includes(note))
      throw new WorkbenchError('CONFLICT', '请在约束栏明确写入本次采用的裁决或排除的工作。', 409)
    if (sections.pendingConstraints === label + ' · ' + note)
      throw new WorkbenchError('INVALID_INPUT', '处理结论不能代替约束，请补充约束或明确填“无”。', 400)
  }
  return input.kind
}
