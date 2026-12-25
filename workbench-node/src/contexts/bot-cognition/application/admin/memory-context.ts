import { z } from 'zod'
import { identifier, opaqueId, WorkbenchError } from '../../../../protocol.js'
import { composerReferences } from '../../../../protocol/contracts/bot-composer.js'
import type { ModelRow } from '../../../../store.js'
import { isActiveMemory, safeFields, withPendingConflicts } from '../../domain/memory-policy.js'
import { computeMemoryBudget } from '../../infrastructure/bot-memory-facts.js'
import { contextMode, selectMemory } from '../rounds/memory-selection.js'
import type { StoredConversationSession } from '../bot-context-sync.js'
import { asArray, parseOptions, type LocalBotsAdminContext, type StoredCatalog } from './admin-types-and-options.js'
import { projectOf } from './run-inheritance.js'

const query = z.strictObject({
  action: z.literal('memoryContext'), ownerId: identifier, projectId: identifier.nullable(),
  check: z.strictObject({
    id: opaqueId, version: z.int().nonnegative(), revision: z.int().nonnegative(),
    prompt: z.string().max(32_768).refine(t => !t.includes('\0') && Buffer.byteLength(t) <= 32_768)
      .transform(t => t.trim()).pipe(z.string().min(1)),
    references: composerReferences, compare: z.boolean(),
    factRevision: z.int().nonnegative(),
  }).optional(),
})

export function memoryContext(ctx: LocalBotsAdminContext, catalog: StoredCatalog, body: unknown) {
  const { ownerId, projectId, check } = query.parse(body)
  const channel = catalog.channels.find(o => o.id === ownerId && !o.archived)
  const assistant = catalog.assistants.find(o => o.id === ownerId && !o.archived)
  if ((!assistant && !channel) || (projectId && ctx.workbench.project(projectId).active !== true))
    throw new WorkbenchError('FORBIDDEN', '当前助手或工程不可用，请重新选择。', 403)
  const facts = projectId && ctx.memoryFacts ? ctx.memoryFacts.getInjectableFactsForProject(projectId) : null
  const factRevision = facts?.docRevision ?? 0
  const options = !channel && assistant ? parseOptions(ctx.directoryRepo.find('botAssistantOptions', ownerId)) : null
  if (check) {
    const conv = ctx.directoryRepo.find('botConversation', check.id)
    const session = ctx.directoryRepo.find('botConversationSession', check.id) as unknown as StoredConversationSession | null
    if (!conv || !options || conv.archived || conv.delegationIsolated || conv.unavailableProject ||
        conv.ownerId !== ownerId || projectOf(conv) !== projectId || session?.invalidatedNeedsFresh ||
        contextMode(conv) === 'temporary')
      throw new WorkbenchError('FORBIDDEN', '仅可检查当前可用的普通单聊。', 403)
    if (conv.version !== check.version || check.revision !== options.revision || check.factRevision !== factRevision)
      throw new WorkbenchError('CONCURRENT_CHANGE', '话题或记忆已变化，请刷新后重新检查。', 409)
    if (check.compare && check.references.some(r => r.kind === 'ignore_memory'))
      throw new WorkbenchError('CONFLICT', '请先移除单轮忽略，再比较模式。', 409)
    const inspect = (mode: 'lean' | 'auto') => {
      const result = selectMemory({ mode, assistantId: ownerId, projectId, solo: true, options,
        priorSession: session, references: check.references, prompt: check.prompt, facts: facts?.eligible ?? [] })
      const item = (m: typeof result.rows[number], reason: string) => ({
        id: m.id, source: m.source, revision: m.revision, reason,
      })
      const resident = result.rows.filter(m => m.pinned).map(m => item(m, '始终使用'))
      const matches = result.selected.map(hit => item(hit.item, hit.hitReason.replace('命中关键词', '命中别名')))
      const missed = result.rows.filter(m => !m.pinned && !result.selected.some(hit => hit.item === m))
        .map(m => item(m, result.skipped.get(m) ?? '未匹配专题、别名或路径，或已明确排除'))
      if (mode === 'lean') for (const m of result.eligible) {
        if (!m.pinned) missed.push(item(m, '精简模式不自动选入专题'))
      }
      if (options.memoryEnabled) {
        for (const ref of check.references) if (ref.kind === 'ignore_memory')
          missed.push({ id: ref.id, source: 'personal', revision: ref.revision!, reason: '本轮已忽略' })
      }
      return { mode, resident, matches, missed, bytes: result.usage.bytes }
    }
    const lean = contextMode(conv) === 'lean'
    return { current: inspect(lean ? 'lean' : 'auto'), other: check.compare ? inspect(lean ? 'auto' : 'lean') : null }
  }

  function visible(m: ModelRow) {
    const refs = asArray(m.sourceRefs)
    const sources: ModelRow[] = []
    for (const ref of refs) {
      if (ref.kind === 'manual') { sources.push({ kind: 'manual', id: ref.id }); continue }
      if (!ref.conversationId) continue
      const id = String(ref.conversationId)
      const conv = ctx.directoryRepo.find('botConversation', id)
      if (!conv || conv.contextMode === 'temporary' || conv.archived || conv.unavailableProject ||
          conv.ownerId !== ownerId || projectOf(conv) !== projectId ||
          ctx.directoryRepo.find('botConversationSession', id)?.invalidatedNeedsFresh) continue
      if (ref.roundId) {
        const roundId = String(ref.roundId)
        const bot = ctx.jobLedger.findJob(roundId)?.bot as ModelRow | undefined
        if (!bot || bot.conversationId !== id || bot.contextStart !== conv.contextStart ||
            ctx.directoryRepo.find('botChatVisibility', roundId)) continue
      }
      sources.push({ kind: ref.kind, id: ref.id, conversationId: id, roundId: ref.roundId,
        title: conv.titleSource === 'manual' ? conv.title : '话题 #' + id.slice(0, 8), excerpt: ref.excerpt })
    }
    const { id, text, topic, pinned, archived, category, locked, aliases, pathPrefixes, reviewStatus, state,
      scope, lifecycleStatus, validUntil, validFrom, supersedes, supersededBy, intent, revision, lastVerifiedAt } = m
    return { id, title: m.title, projectOnly: m.projectOnly, text, topic, pinned, archived, category, locked, aliases, pathPrefixes, reviewStatus, state,
      scope, lifecycleStatus, validUntil, validFrom, supersedes, supersededBy, intent, revision, lastVerifiedAt,
      projectId: m.projectId, sourceRefs: sources, restricted: sources.length !== refs.length }
  }
  const shared = projectId ? ctx.memoryFacts?.getProjectFacts(projectId).doc.facts.filter(m =>
    m.state !== 'ignored' && m.projectId === projectId && safeFields({ ...m })).map(m => ({
      ...visible({ ...m }), experience: !!m.experience, eligible: facts?.eligible.some(f => f.id === m.id),
    })) ?? [] : []
  if (!options) return { shared, factRevision }
  const allowed = new Set(ctx.workbench.catalog().projects.filter(p => p.active).map(p => p.id))
  const records = withPendingConflicts(options.memories).filter(m => (!m.projectId || allowed.has(String(m.projectId))) &&
    m.state !== 'ignored' && m.lifecycleStatus !== 'forgotten' && safeFields(m))
  const saved = records.filter(m => m.state === 'saved')
  const occupied = saved.filter(m => !m.archived)
  const memories = records.filter(m => (m.projectId ?? null) === projectId || (!m.projectId && m.scope !== 'project'))
  const resident = memories.filter(m => m.state === 'saved' && !m.archived && m.pinned !== false)
  return { shared, factRevision, saved: saved.length, effective: saved.filter(isActiveMemory).length,
    occupied: occupied.length, budget: computeMemoryBudget(resident.map(m => String(m.text))),
    options: { revision: options.revision, memoryEnabled: options.memoryEnabled,
      memoryCandidatesEnabled: options.memoryCandidatesEnabled, recentWorkEnabled: options.recentWorkEnabled,
      memories: memories.map(visible) } }
}
