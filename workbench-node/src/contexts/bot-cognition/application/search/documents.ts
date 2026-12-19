import { historicalJob, recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { sha256 } from '../../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../../store.js'
import { asDeliveryTask } from '../../../delivery-autonomy/index.js'
import { experienceSchema, experienceText } from '../../domain/experience.js'
import { isActiveFact, isActiveMemory, safeFields, sameProject, withPendingConflicts } from '../../domain/memory-policy.js'
import { assertNoMemorySecrets } from '../../domain/bot-memory-security.js'
import type { StoredEpisodicLog } from '../../infrastructure/bot-episodic-log.js'
import type { SearchDocument } from './local-index.js'

const blank = {
  assistantId: null, channelId: null, conversationId: null, roundId: null, deliveryId: null, specId: null,
}

export const str = (value: unknown) => typeof value === 'string' && value ? value : null
export const row = (value: unknown): ModelRow =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter(v => typeof v === 'string') : []

function extractReplyFromJobEvents(store: WorkbenchStore, jobId: string): string {
  let cursor = 0
  let latest = ''
  let streamingId: unknown
  let streaming = ''
  for (;;) {
    const page = store.jobEvents(jobId, cursor)
    for (const evt of page.items) {
      const p = (evt.payload && typeof evt.payload === 'object' ? evt.payload : {}) as ModelRow
      if (evt.kind === 'item/agentMessage/delta') {
        if (typeof p.delta !== 'string') continue
        if (streamingId !== p.itemId) streaming = ''
        streamingId = p.itemId
        streaming = (streaming + p.delta).slice(0, 8000)
      } else if (evt.kind === 'item/completed') {
        const item = p.item && typeof p.item === 'object' ? (p.item as ModelRow) : null
        if (item?.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
          latest = item.text.trim().slice(0, 8000)
          streaming = ''
        }
      }
    }
    if (!page.hasMore || page.items.length === 0) break
    cursor = page.nextAfter
  }
  return streaming.trim() || latest
}

export function roundDocument(store: WorkbenchStore, source: ModelRow, conv: ModelRow | undefined, channel: boolean): SearchDocument[] {
  const job = recordedJob(source)
  const bot = row(job.bot)
  if ([job,bot,conv].some(r=>r && (r.deleted || r.withdrawn || r.revoked || r.invalidated ||
      ['deleted','withdrawn','revoked','invalidated'].includes(String(r.status))))) return []
  if (!conv || !historicalJob(job) || job.kind !== 'botRound' || bot.delivery || bot.delegation ||
      bot.delegationWakeup || bot.matterExpert || row(bot.matterContinuation).expertId) return []
  const owner = String(conv.ownerId)
  const assistantId = str(bot.assistantId) ?? (channel ? null : owner)
  if (!channel && assistantId !== owner) return []
  const projectId = str(row(bot.checkout).projectId) ?? str(job.projectId)
  const roundId = String(job.id)
  const reply = str(job.reply)?.trim() || str(job.replyExcerpt)?.trim() ||
    (terminalJobStatus(String(job.status)) ? extractReplyFromJobEvents(store, roundId) : '')
  return [{
    ...blank, id: 'round:' + roundId, type: 'conversation_round', roundId, conversationId: String(conv.id),
    title: str(conv.title) || 'Bot 对话 · ' + (str(bot.assistantName) ?? ''),
    body: [str(bot.prompt), reply].filter(Boolean).join('\n'),
    projectId, assistantId, channelId: channel ? owner : null, matterId: str(bot.matterId),
    blockedForModel: !!bot.routingScope || !!bot.consultation || !['completed', 'succeeded'].includes(String(job.status)) || !!bot.homeWorkspace ||
      (job.projectId != null && !sameProject(projectId, job.projectId)),
    updatedAt: str(job.updatedAt) ?? str(job.createdAt) ?? '',
  }]
}

export function logDocument(source: ModelRow | null): SearchDocument[] {
  const log = source as unknown as StoredEpisodicLog
  if (!log || !str(log.id) || log.secretDropped) return []
  const projectLog = log.scopeKind === 'delivery' || log.scopeKind === 'mandate'
  if (projectLog) {
    if (!log.projectId || log.conversationId || log.channelId || log.assistantId) return []
  } else {
    if (!log.conversationId || (log.scopeKind === 'solo' ? !log.assistantId || log.channelId
      : log.scopeKind !== 'channel' || !log.channelId)) return []
  }
  return [{
    id: 'episodic:' + log.id, type: 'episodic_log', title: '情景日志 · ' + log.title,
    body: [log.title, log.summary].filter(Boolean).join('\n'), projectId: log.projectId ?? null,
    assistantId: log.assistantId ?? null, channelId: log.channelId ?? null, conversationId: log.conversationId ?? null,
    deliveryId: log.deliveryId ?? null, specId: log.specId ?? null, roundId: log.roundId ?? null, projectLog,
    matterId: str(source?.matterId),
    blockedForModel: log.invalidatedByCategoryB || log.eligibleForBrief === false,
    updatedAt: log.createdAt,
  }]
}

export function deliveryDocument(source: ModelRow | null): SearchDocument[] {
  const task = asDeliveryTask(source)
  const scope = task?.scopes.at(-1)
  if (!task || task.trash || !scope?.implement?.projectId) return []
  const projectId = scope.implement.projectId
  // A revised delivery may have changed projects. Keep only receipts and
  // conclusions belonging to versions of this implementation project.
  const versions = new Set(task.scopes.filter(s => s.implement.projectId === projectId).map(s => s.revision))
  const body = [
    scope.draft.goal, scope.draft.deliverable,
    ...task.receipts.filter(r => versions.has(r.frozen?.revision)).map(r => '[验收' + (r.passed ? '通过' : '退回') + '] ' + r.reason),
    ...task.reviews.filter(r => versions.has(r.revision)).map(r => '[只读核对' + (r.clear ? '清晰' : '有疑问') + '] ' + r.basis),
  ].filter(Boolean).join('\n')
  return [{
    ...blank, id: 'delivery:' + task.id, type: 'delivery_summary', projectId, assistantId: scope.implement.assistantId,
    title: scope.draft.goal || 'Spec 交付 · ' + task.source.specId, body,
    specId: task.source.specId, deliveryId: task.id, updatedAt: task.updatedAt, revision: task.version,
  }]
}

export function memoryDocuments(items: ModelRow[], ownerId: string, name: string, personal: boolean): SearchDocument[] {
  const docs: SearchDocument[] = []
  for (const m of personal ? withPendingConflicts(items) : items) {
    if (!str(m.id) || !str(m.text)) continue
    if (personal ? !isActiveMemory(m) : !isActiveFact(m) || (m.projectId != null && m.projectId !== ownerId)) continue
    const refs = Array.isArray(m.sourceRefs) ? m.sourceRefs.map(row) : []
    try { assertNoMemorySecrets('search-source', JSON.stringify(refs)) } catch { continue }
    let experience
    if (m.experience) {
      const parsed = experienceSchema.safeParse(m.experience)
      if (personal || !parsed.success || !parsed.data.proof || !parsed.data.evidence || m.reviewStatus !== 'confirmed') continue
      try { if (experienceText(parsed.data) !== m.text) continue } catch { continue }
      experience = parsed.data
    }
    const topic = str(m.topic) ?? '默认'
    const revision = Number(m.revision ?? 1)
    // Follow only reciprocal, confirmed links within this owner's authorized source.
    // No historical text, excerpts or conversation identifiers are copied into the search index.
    const evolution: NonNullable<SearchDocument['evolution']> = []
    const seen = new Set<string>()
    let node: ModelRow | undefined = m
    while (node && !seen.has(String(node.id))) {
      seen.add(String(node.id))
      const sources = Array.isArray(node.sourceRefs) ? node.sourceRefs.map(row) : []
      evolution.push({revision:Number(node.revision ?? 1),updatedAt:str(node.updatedAt) ?? '',
        source:str(sources.at(-1)?.kind) ?? undefined, prior:node !== m,
        reason:str(node.replacementReason) ?? undefined})
      const parent:ModelRow | undefined = items.find(x => x.id === node?.supersedes)
      if (!parent || parent.projectId !== m.projectId || parent.scope !== m.scope ||
          parent.lifecycleStatus !== 'superseded' || parent.supersededBy !== node.id ||
          parent.state !== 'saved' || !safeFields(parent)) break
      node = parent
    }
    docs.push({
      evolution, experience,
      ...blank,
      id: (personal ? 'memory:' : 'fact:') + ownerId + ':' + String(m.id),
      type: personal ? 'personal_memory' : 'project_fact',
      memoryBaseline: {
        id: String(m.id), topic, text: '', revision, pinned: m.pinned !== false,
        digest: sha256(JSON.stringify([m.text, topic, revision])),
      },
      confirmedForDesktop: m.reviewStatus === 'confirmed' &&
        (personal ? m.scope === 'project' : m.scope === 'project_shared' && m.projectId === ownerId),
      title: experience?.title ?? (personal ? '个人记忆 · ' : '项目共享事实 · ') + name + '（' + topic + '）',
      body: '[' + topic + '] ' + String(m.text),
      aliases: strings(m.aliases),
      terms: [...strings(m.aliases), ...strings(m.keywords)], pathPrefixes: strings(m.pathPrefixes),
      projectId: personal ? str(m.projectId) : ownerId, assistantId: personal ? ownerId : null,
      conversationId: personal ? str(m.conversationId) ?? str(refs[0]?.conversationId) : str(m.sourceConversationId),
      roundId: personal ? str(m.roundId) ?? str(refs[0]?.roundId) : null,
      decision: m.category === 'decision', localFact: m.category === 'fact', memoryId: personal ? String(m.id) : undefined,
      verifiedAt: str(m.verifiedAt) ?? str(m.lastVerifiedAt) ?? undefined, updatedAt: str(m.updatedAt) ?? '',
      revision: sha256(JSON.stringify([m.revision, m.validFrom, m.validUntil, refs])),
    })
  }
  return docs
}

export function repoDocument(projectId: string, name: string, path: string, text: string, updatedAt: string): SearchDocument {
  return {
    ...blank, id: 'repofact:' + projectId + ':' + path, type: 'project_fact', projectId,
    title: '随仓工程事实 · ' + name + '（' + path + '）', body: text, repoPath: path, updatedAt,
  }
}
