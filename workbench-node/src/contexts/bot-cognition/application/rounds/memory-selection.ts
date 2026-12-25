import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import { personalForTurn } from '../../domain/memory-policy.js'
import { recallTopics } from '../../domain/memory-recall.js'
import type { StoredOptions } from '../admin/admin-types-and-options.js'
import type { SeenBaselineItem, StoredConversationSession } from '../bot-context-sync.js'

export type ContextMode = 'auto' | 'lean' | 'temporary'
export function contextMode(conv: ModelRow): ContextMode {
  if (conv.contextMode == null || conv.contextMode === 'auto') return 'auto'
  if (conv.contextMode === 'temporary' || conv.contextMode === 'lean') return conv.contextMode
  throw new WorkbenchError('CONFLICT', '无法核实话题模式，请先核对设置。', 409)
}

// Both explicit checks and accepted turns use the same scope, revision, ranking and byte budget.
export function selectMemory(input: {
  mode: ContextMode, assistantId: string, projectId: string | null, solo: boolean, matterId?: string,
  options: StoredOptions, facts: readonly object[], priorSession?: StoredConversationSession | null,
  references: readonly {kind: string, id: string, revision?: number}[], prompt: string,
}) {
  const { mode, assistantId, projectId, facts, priorSession, prompt: trimmedPrompt } = input
  const personal = personalForTurn(input.options, projectId, input.solo && mode !== 'temporary')
  const ignored = input.references.filter(ref => ref.kind === 'ignore_memory')
  if (ignored.some(ref => !personal.some(m => m.id === ref.id && Number(m.revision ?? 1) === ref.revision &&
      (mode === 'auto' || m.pinned !== false))))
    throw new WorkbenchError('CONFLICT', '忽略项版本或适用范围已变化，草稿已保留。请核对新版重选或移除。', 409)
  const ignoredMemoryIds = ignored.map(ref => ref.id)
  const previous = new Map<string, SeenBaselineItem>()
  if (priorSession && !priorSession.invalidatedNeedsFresh && priorSession.assistantId === assistantId &&
    (priorSession.matterId ?? null) === (input.matterId ?? null)) {
    for (const m of priorSession.seenMemories ?? []) previous.set('personal:' + m.id, m)
    for (const m of priorSession.seenProjectFacts ?? []) previous.set('project_fact:' + m.id, m)
  }
  const rows = [
    ...personal.filter(m => !ignoredMemoryIds.includes(String(m.id))).map(m => ({ ...m, source: 'personal' })),
    ...facts.map(m => ({ ...m, source: 'project_fact' })),
  ].map((m: ModelRow) => ({
    refresh: false, source: String(m.source), id: String(m.id), text: String(m.text), topic: String(m.topic || '默认'),
    pinned: m.pinned !== false, revision: Number(m.revision ?? 1), category: m.category,
    updatedAt: m.updatedAt, lastVerifiedAt: m.lastVerifiedAt,
    keywords: Array.isArray(m.keywords) ? m.keywords : [], aliases: Array.isArray(m.aliases) ? m.aliases : [], pathPrefixes: Array.isArray(m.pathPrefixes) ? m.pathPrefixes : [],
  }))
  const allowed = rows.filter(m => mode === 'auto' || mode === 'lean' && m.pinned)
  const dynamic = allowed.filter(m => !m.pinned).map(m => {
    const old = previous.get(m.source + ':' + m.id)
    const refresh = !!old && (old.digest ? old.digest !== sha256(JSON.stringify([m.text, m.topic, m.revision]))
      : old.text !== m.text || old.topic !== m.topic)
    return Object.assign(m, { refresh })
  })
  const { selected, skipped, usage } = recallTopics(dynamic, trimmedPrompt)
  return { rows: allowed, eligible: rows, selected, skipped, usage, ignoredMemoryIds }
}
