import { sha256 } from '../../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../../store.js'
import type { MemorySource } from '../../domain/memory-policy.js'
import {
  decisionsByJob, describeTurn, excerpt, historicalTurns, historyDigest,
  matterOf, packHistory, roundAnswers, type HandoffCoverage, type HistoryItem,
} from '../handoff/conversation-history.js'
import type { PreferredZeroToolRuntime } from '../handoff/handoff-runtime.js'
import { cleanMaterial } from './evolution-guard.js'
import type { DistillServiceDeps, DistillTargetKind } from './types.js'

export interface DistillMaterial {
  sourceText: string
  excluded?: { otherModel: number, unknown: number, obsolete: number }
  coverage: HandoffCoverage
  references: Map<number, MemorySource>
  blocked: number
  digest: string
}

function row(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
}

// Inspect the full final answer before clipping, including a streamed answer whose
// credential might straddle two deltas. Tool output and approval payloads never enter it.
function latestAnswer(store: WorkbenchStore, job: ModelRow) {
  let cursor = 0
  let latest = ''
  let itemId: unknown
  let streaming = ''
  for (;;) {
    const page = store.jobEvents(String(job.id), cursor)
    for (const event of page.items) {
      const payload = row(event.payload)
      if (event.kind === 'item/agentMessage/delta' && typeof payload.delta === 'string') {
        if (payload.itemId !== itemId) streaming = ''
        itemId = payload.itemId
        streaming += payload.delta
      } else if (event.kind === 'item/completed') {
        const item = row(payload.item)
        if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
          latest = item.text.trim()
          streaming = ''
        }
      }
    }
    if (!page.hasMore || !page.items.length) break
    cursor = page.nextAfter
  }
  return streaming.trim() || latest || String(job.replyExcerpt ?? '')
}

export function conversationMaterial(
  deps: DistillServiceDeps, conversation: ModelRow, jobs: ModelRow[], projectId: string | null, assistantId: string | null,
  target: PreferredZeroToolRuntime | null = null,
): DistillMaterial {
  // Replies and tool receipts can repeat material from a previously excluded turn.
  // Only the approved user inputs shown in the solo preview may be distilled.
  const inputsOnly = assistantId !== null
  const cid = String(conversation.id)
  const rounds = historicalTurns(jobs).filter(job => {
    const bot = row(job.bot)
    const checkout = row(bot.checkout)
    return bot.conversationId === cid && bot.contextStart === conversation.contextStart && (!assistantId || bot.assistantId === assistantId) &&
      (job.projectId ?? checkout.projectId ?? null) === projectId &&
      (checkout.projectId === undefined || checkout.projectId === projectId)
  })
  // Never mix independent matters. The latest ordinary turn identifies the current one.
  const matterId = matterOf(rounds.at(-1) ?? {})
  const cards = deps.directoryRepo.list('botStructuredInput').filter(c =>
    c.conversationId === cid && (!conversation.contextStart || String(c.createdAt) >= String(conversation.contextStart)) && (c.matterId ?? null) === matterId && c.sessionKind !== 'setup_guide')
  const { decisions, changes, conflicts } = decisionsByJob(cards, cid, matterId)
  const skipped = { otherModel: 0, unknown: 0, obsolete: 0 }
  const ranks = new Map(rounds.map((job, index) => [String(job.id), index + 1]))
  const kept: HistoryItem[] = []
  const excluded: HandoffCoverage['sources'] = []
  const answerDigests: string[] = []
  let blocked = 0
  for (const job of rounds) {
    const id = String(job.id)
    const number = ranks.get(id)!
    const supersededBy = ranks.get(changes.get(id) ?? '')
    const conflict = conflicts.has(id)
    const omit = () => excluded.push({ id, number, kind: 'omitted', conflict, supersededBy,
      hasFiles: false, missingReceipt: false })
    if (matterOf(job) === matterId && (conflict || (changes.has(id) && changes.get(id) !== id))) {
      skipped.obsolete++
      omit()
      continue
    }
    if ((assistantId && row(job.bot).memoryCandidatesEnabled !== true) || matterOf(job) !== matterId ||
        !['completed', 'succeeded'].includes(String(job.status))) {
      omit()
      continue
    }
    const reply = inputsOnly ? '' : latestAnswer(deps.store, job)
    answerDigests.push(sha256(reply))
    const answers = inputsOnly ? [] : [...(changes.has(id) ? [] : roundAnswers(deps.store, id)), ...(decisions.get(id) ?? [])]
    const item = describeTurn(job, number, deps.directoryRepo.find('botEvidence', id), () => reply, answers)
    if (inputsOnly) {
      if (!String(row(job.bot).prompt ?? '').trim()) { omit(); continue }
      item.reply = ''
      item.receipt = ''
      item.hasFiles = false
    }
    if (!cleanMaterial(item)) {
      blocked++
      omit()
      continue
    }
    if (item.missingReceipt || !(item.user.trim() || answers.length || item.reply.trim())) {
      omit()
      continue
    }
    if (!inputsOnly) item.reply = excerpt(item.reply, 4000)
    kept.push(item)
  }
  const { transcript, coverage } = packHistory(kept, '', matterId)
  const references = new Map<number, MemorySource>()
  let sourceText = transcript
  for (const [index, source] of coverage.sources.entries()) {
    const item = kept[index]!
    const detail = [item.user, ...item.decisions].filter(Boolean).join('\n')
    // Beyond the normal window, reserve the first constraint as well as the latest correction.
    if (source.kind === 'omitted' && detail && (index === 0 || index === kept.length - 1)) {
      sourceText += '第 ' + item.number + ' 轮（约束摘录）\n用户：' + excerpt(detail, 480) + '\n'
      source.kind = 'excerpt'
    }
    if (source.kind === 'omitted') continue
    const quote = excerpt(detail || (source.kind === 'full' ? item.reply : ''), 220)
    if (!quote.trim() || !cleanMaterial(quote)) continue
    references.set(item.number, { kind: 'round', id: item.id, conversationId: cid, roundId: item.id, excerpt: quote })
  }
  coverage.sources.push(...excluded)
  coverage.sources.sort((a, b) => a.number - b.number)
  coverage.total = coverage.sources.length
  coverage.omitted = coverage.sources.filter(s => s.kind === 'omitted').length
  coverage.partial = coverage.sources.filter(s => s.kind === 'excerpt').length
  coverage.requiresReview ||= !!(coverage.omitted || coverage.partial)
  return {
    sourceText, coverage, references, blocked, excluded: skipped,
    digest: sha256(JSON.stringify([historyDigest(rounds), conversation.version, conversation.revision, conversation.checkout, conversation.ownerId,
      target, rounds.map(job => [row(job.bot).prompt, row(job.bot).runtime, job.version, job.revision]), cards.map(c => [c.id, c.status, c.revision, c.revises]),
      answerDigests, kept, coverage])),
  }
}

// Only the prepared summary/acceptance fields are scanned or sent. A source
// number denotes one complete summary, never a model-supplied document ID.
export function documentMaterial(kind: DistillTargetKind, id: string, text: string, revision: unknown): DistillMaterial {
  const blocked = cleanMaterial(text) ? 0 : 1
  const detail = blocked ? '' : excerpt(text, 24_000)
  const partial = detail && detail !== text ? 1 : 0
  const references = new Map<number, MemorySource>()
  if (detail) references.set(1, { kind, id, excerpt: excerpt(detail, 320) })
  const coverage: HandoffCoverage = {
    total: 1, omitted: detail ? 0 : 1, partial, matterId: null, inherited: false, requiresReview: !detail || !!partial,
    sources: [{ number: 1, id, kind: !detail ? 'omitted' : partial ? 'excerpt' : 'full', hasFiles: false, missingReceipt: false }],
  }
  return { sourceText: detail ? '来源 1\n' + detail : '', coverage, references, blocked,
    digest: sha256(JSON.stringify([id, text, revision])) }
}
