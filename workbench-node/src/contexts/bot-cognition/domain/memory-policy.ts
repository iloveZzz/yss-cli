import { assertNoMemorySecrets } from './bot-memory-security.js'

export type MemorySource = { kind: string, id: string, conversationId?: string, roundId?: string, excerpt?: string }
type Row = Record<string, unknown>
type Validity = { state?: unknown, archived?: unknown, reviewStatus?: unknown, lifecycleStatus?: unknown,
  supersededBy?: unknown, validFrom?: unknown, validUntil?: unknown }

export function sameProject(a: unknown, b: unknown): boolean {
  return (a ?? null) === (b ?? null)
}

function effective(m: Validity, now = Date.now()): boolean {
  return m.state === 'saved' && !m.archived && !m.supersededBy &&
    (m.lifecycleStatus == null || m.lifecycleStatus === 'active') &&
    (m.reviewStatus == null || m.reviewStatus === 'confirmed') &&
    (m.validFrom == null || Date.parse(String(m.validFrom)) <= now) &&
    (m.validUntil == null || Date.parse(String(m.validUntil)) > now)
}

export function safeFields(m: Row): boolean {
  try {
    for (const value of [m.text, m.title, m.topic, m.sourceExcerpt,
      ...(Array.isArray(m.sourceRefs) ? m.sourceRefs.map(ref => ref?.excerpt) : []), ...[m.aliases, m.pathPrefixes].flatMap(a => Array.isArray(a) ? a : [])]) {
      if (typeof value === 'string' && value.includes('日志原文')) return false
      if (typeof value === 'string') assertNoMemorySecrets('memory-field', value)
    }
    return true
  } catch { return false }
}

export function isActiveFact(m: Validity & { text?: string }): boolean {
  return effective(m) && safeFields(m as Row)
}

export function isActiveMemory(m: Row): boolean {
  return m.reviewStatus === 'confirmed' && effective(m) && typeof m.text === 'string' && !!m.text.trim() &&
    ((m.scope === 'assistant' && m.projectId == null) ||
      (m.scope === 'project' && typeof m.projectId === 'string' && !!m.projectId)) && safeFields(m)
}

export function canUseMemory(m: Row, projectId: string | null): boolean {
  return isActiveMemory(m) && (sameProject(m.projectId, projectId) ||
    (m.scope === 'assistant' && m.category !== 'decision' && m.category !== 'fact'))
}

export function personalForTurn(options: { memories: Row[], memoryEnabled: boolean }, projectId: string | null,
  solo: boolean, ignored: readonly string[] = []): Row[] {
  if (!solo || !options.memoryEnabled) return []
  const blocked = new Set(ignored)
  return withPendingConflicts(options.memories).filter(m => !blocked.has(String(m.id)) && canUseMemory(m, projectId))
}

// A pending replacement temporarily suspends just its unlocked target. Rejection or
// removal of the last proposal restores that target without rewriting its contents.
export function withPendingConflicts(rows: Row[]): Row[] {
  const targets = new Set(rows.filter(m => m.state === 'candidate' && !m.archived &&
    m.intent === 'replace' && m.supersedes).map(m => m.supersedes))
  return rows.map(m => {
    if (m.state !== 'saved' || m.archived || m.locked) return m
    if (targets.has(m.id) && m.reviewStatus === 'confirmed')
      return { ...m, reviewStatus: 'recheck', pendingReplacement: true }
    if (!targets.has(m.id) && m.pendingReplacement)
      return { ...m, reviewStatus: 'confirmed', pendingReplacement: false }
    return m
  })
}

/** Also applied on Undo and configuration restore. Unknown old scopes never become assistant-wide. */
export function reviewLegacy(rows: Row[]): Row[] {
  return rows.map(m => m.state === 'saved' && !m.archived && !m.supersededBy &&
    (!m.scope || !m.reviewStatus) && (!m.lifecycleStatus || m.lifecycleStatus === 'active')
    ? { ...m, legacy: true, state: 'candidate', reviewStatus: 'pending', lifecycleStatus: 'active', revision: m.revision ?? 1 }
    : m)
}
