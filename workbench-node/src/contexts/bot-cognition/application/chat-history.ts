import type { ModelRow } from '../../../store.js'
import type { BotDirectoryRepository } from '../infrastructure/bot-cognition-repositories.js'
import type { JobLedgerPort } from '../../../kernel/storage/job-ledger-repository.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { historicalJob, terminalJobStatus } from '../../../kernel/storage/history.js'
import { stoppedRound } from '../../../protocol/contracts/bot-process.js'

const rows = (value: unknown) => Array.isArray(value) ? value.map(row) : []
const overviewDispositionKind = 'botOverviewDisposition'

function row(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
}

export function hasUnknownResult(job: ModelRow, evidence: ModelRow | null | undefined) {
  const bot = row(job.bot)
  return (
    needsRecovery(job) ||
    (Array.isArray(evidence?.uncertainPaths) && evidence.uncertainPaths.length > 0) ||
    (bot.accessMode === 'requestEdit' && row(bot.writeApproval).status === 'approved' && !evidence?.captured) ||
    (bot.edit === true && (evidence?.captured !== true || typeof evidence.changeCount !== 'number'))
  )
}

// A review acknowledges an outcome. It cannot resolve a recovery operation.
export function needsRecovery(job: ModelRow) {
  const bot = row(job.bot)
  return job.status === 'recoveryRequired' || !!bot.gitPending || !!bot.gitPushPending
}

export function needsResultReview(directory: BotDirectoryRepository, job: ModelRow) {
  const status = String(job.status)
  if (!terminalJobStatus(status)) return false
  const paths = row(row(job.bot).fileOutcome).uncertain
  const uncertain = needsRecovery(job) || row(job.error).code === 'native_exit_unverified' ||
    (Array.isArray(paths) && paths.length > 0) || Number(row(row(job.result).writeReceipt).uncertain) > 0
  if (!uncertain && !stoppedRound(status)) return false
  const id = String(job.id)
  return !directory.has('botAttentionReviewed', id) &&
    (uncertain || hasUnknownResult(job, directory.find('botEvidence', id)))
}

export function hiddenChatRounds(directory: BotDirectoryRepository, conversationId: string) {
  return new Map(directory.listByIndex('botChatVisibility', '$.bot.conversationId', conversationId)
    .map(record => [String(record.id), record]))
}

function directRequests(directory: BotDirectoryRepository, saved: ModelRow) {
  return directory.listByIndex('botDirectRequest', '$.bot.conversationId', String(saved.id))
    .filter(r => r.ownerId === saved.ownerId && r.conversationId === saved.id && r.contextStart === saved.contextStart)
    .sort((a, b) => Number(a.draftVersion) - Number(b.draftVersion))
}

export function hasPendingChatWork(directory: BotDirectoryRepository, saved: ModelRow) {
  const requests = directRequests(directory, saved)
  const last = requests.at(-1)
  if (last && !last.matterId && !last.localOnly && !last.cancelled) return true
  const linked = new Set(requests.flatMap(r => typeof r.matterId === 'string' ? [r.matterId] : []))
  return directory.list('botChannelMatter').some(m =>
    (m.conversationId === saved.id || linked.has(String(m.id))) && m.status !== 'completed' && m.status !== 'terminated') ||
    directory.list('botChannelReceipt').some(r => r.conversationId === saved.id &&
      (r.state === 'binding' || r.state === 'restoring'))
}

export function chatHistoryState(
  directory: BotDirectoryRepository, saved: ModelRow, rounds: ModelRow[], hidden: Map<string, ModelRow>,
) {
  const id = String(saved.id)
  return {
    unreviewedRoundIds: rounds.filter(round => needsResultReview(directory, round)).map(round => String(round.id)),
    historyRevision: sha256(JSON.stringify([
      saved.contextStart, directory.find('botChannelIntake', id)?.version,
      directRequests(directory, saved).map(r => [r.id, r.version]),
      rounds.map(r => [r.id, r.status, r.updatedAt, hidden.has(String(r.id))]),
      directory.listByIndex('botChannelReceipt', '$.bot.conversationId', id)
        .filter(r => r.state === 'answered' && (r.contextStart ?? '') === (saved.contextStart ?? '')).map(r => r.id),
    ])),
    retainedTraces: Array.from(hidden.values(), r => ({ id: String(r.id), at: r.at, cleared: !!r.cleared })),
  }
}

// Apply the same display rules to GET, draft saves and mutation responses.
export function chatView<T extends ModelRow>(view: T): T {
  if (!Array.isArray(view.rounds) || !Array.isArray(view.retainedTraces)) return view
  const hidden = new Set(rows(view.retainedTraces).map(r => r.id))
  if (!hidden.size) return view
  const visible = (r: ModelRow) => ![r.jobId, r.roundId, r.sourceRoundId, r.rootRoundId].some(id => hidden.has(id))
  const inputs = rows(view.structuredInputs).filter(visible)
  const proposals = rows(view.setupProposals).filter(visible)
  const ids = new Set(proposals.map(r => r.id))
  return {
    ...view,
    rounds: rows(view.rounds).filter(r => !hidden.has(r.id)),
    structuredInputs: inputs,
    setupProposals: proposals,
    setupReceipts: rows(view.setupReceipts).filter(r => visible(r) && (!r.proposalId || ids.has(r.proposalId))),
    canvases: rows(view.canvases).filter(visible),
    ...(view.continuationHistory ? { continuationHistory: rows(view.continuationHistory).filter(visible) } : {}),
  }
}

export function attentionItems(
  directory: BotDirectoryRepository, ledger: Pick<JobLedgerPort, 'listJobs'>,
  { catalog, conversations }: { catalog: { assistants: ModelRow[], channels: ModelRow[] }, conversations: ModelRow[] },
) {
  const owners = new Map([...catalog.assistants, ...catalog.channels]
    .filter(row => row.archived !== true).map(row => [row.id, row]))
  const active = new Map(conversations.filter(row => !row.archived && owners.has(row.ownerId))
    .map(row => [row.id, row.ownerId]))
  const jobs = ledger.listJobs().filter(job => historicalJob(job) && active.has(row(job.bot).conversationId))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  return jobs.flatMap(job => {
    const bot = row(job.bot)
    if (typeof bot.conversationId !== 'string' || typeof job.id !== 'string') return []
    const state = job.status === 'waitingInput' ? 'answer'
      : shouldNotify(directory, job) ? 'interrupted' : null
    if (!state || directory.has('botChatVisibility', job.id)) return []
    const owner = row(owners.get(active.get(bot.conversationId))?.settings).name ?? null
    return [{ conversationId: bot.conversationId, owner, assistant: bot.assistantName ?? null,
      prompt: String(bot.prompt ?? '').slice(0, 160), jobId: job.id, requestId: job.requestId, state }]
  })
}

export function shouldNotify(directory: BotDirectoryRepository, job: ModelRow) {
  if (terminalJobStatus(String(job.status)) && needsRecovery(job)) return true
  if (!needsResultReview(directory, job)) return false
  const itemId = 'conv:' + row(job.bot).conversationId + ':job:' + job.id
  return !stoppedRound(String(job.status)) || directory.find(overviewDispositionKind, itemId)?.state !== 'attentionRemoved'
}

export function removeAttention(directory: BotDirectoryRepository, ledger: Pick<JobLedgerPort, 'findJob'>, itemId: string) {
  const match = /^conv:([a-f0-9]{32}):job:([a-zA-Z0-9._-]{1,128})$/.exec(itemId)
  const job = match && ledger.findJob(match[2])
  if (!job || !match || !historicalJob(job) || row(job.bot).conversationId !== match[1] ||
      job.kind !== 'botRound' || needsRecovery(job) || !stoppedRound(String(job.status)) || !directory.has('botConversation', match[1]))
    throw new WorkbenchError('CONFLICT', '待办状态已改变，请刷新后查看。', 409)
  // Dismissal only affects notifications. Review and write guards remain in force.
  if (shouldNotify(directory, job)) {
    directory.save(overviewDispositionKind, itemId, {
      id: itemId, state: 'attentionRemoved', updatedAt: new Date().toISOString(),
    })
  }
  return { itemId, state: 'attentionRemoved' as const }
}

export function conversationList(directory: BotDirectoryRepository) {
  return directory.list('botConversation')
    .filter(conv => conv.delegationIsolated !== true)
    .map(({ id, ownerId, title, archived, pinned, pinnedAt, branchSource, createdAt, version, contextMode, checkout, temporaryOrigin, temporaryClosed }) => {
      const isArchived = archived === true
      const isPinned = !isArchived && pinned === true
      return {
        id,
        ownerId, contextMode, temporaryOrigin, temporaryClosed, projectId: row(checkout).projectId ?? null,
        title,
        archived: isArchived,
        pinned: isPinned,
        pinnedAt: isPinned && typeof pinnedAt === 'string' ? pinnedAt : null,
        isBranch: Boolean(branchSource && typeof branchSource === 'object'),
        createdAt,
        version: typeof version === 'number' ? version : 0,
      }
    })
    .sort((a, b) => {
      const pinDiff = Number(b.pinned) - Number(a.pinned)
      if (pinDiff !== 0) return pinDiff
      if (a.pinned && b.pinned) {
        const pinnedAtDiff = String(b.pinnedAt ?? '').localeCompare(String(a.pinnedAt ?? ''))
        if (pinnedAtDiff !== 0) return pinnedAtDiff
      }
      return String(b.createdAt).localeCompare(String(a.createdAt))
    })
}
