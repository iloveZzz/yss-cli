import { isDeepStrictEqual } from 'node:util'
import { WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'
import { DOMAIN_EVENT_TYPES } from '../../../kernel/ports/cross-context-ports.js'
import { computeSuppressionFingerprint } from '../domain/bot-memory-security.js'
import type { MemoryJournalEntry, ProjectFactChangeEvent, StoredProjectFact, StoredProjectFactDoc, StoredSuppressionFingerprint } from '../domain/project-facts.js'

type FactChange = {
  action: MemoryJournalEntry['action']
  summary: string
  event?: ProjectFactChangeEvent
  suppress?: readonly string[]
  lift?: string
  undo?: MemoryJournalEntry
  ttlDays: number
  protect?: (projectId: string, reason: string) => void
}

function conflict(message: string): never {
  throw new WorkbenchError('CONFLICT', message, 409)
}

export function assertCurrentFacts(store: WorkbenchStore, doc: StoredProjectFactDoc) {
  if (store.find('projects', doc.projectId)?.active !== true) conflict('目标项目已停用或不存在。')
  const current = store.extensionById('botProjectFact', doc.projectId)
  if (current && current.projectId !== doc.projectId || (current?.revision ?? 0) !== doc.revision ||
      current?.suppressionsClearedThrough !== doc.suppressionsClearedThrough ||
      !isDeepStrictEqual(current?.facts ?? [], doc.facts))
    conflict('项目或事实版本已变化，请刷新后核对。')
}

export function commitFactChange(store: WorkbenchStore, doc: StoredProjectFactDoc, next: StoredProjectFactDoc, change: FactChange) {
  const pid = doc.projectId
  return store.mutateExtension(() => {
    assertCurrentFacts(store, doc)
    if (next.facts.some(f => f.projectId !== pid) || new Set(next.facts.map(f => f.id)).size !== next.facts.length)
      conflict('事实标识重复或项目归属不符。')
    if (change.action === 'tidy' && doc.facts.some(f => f.locked && !isDeepStrictEqual(f, next.facts.find(n => n.id === f.id))))
      conflict('整理不得修改锁定事实。')
    const id = newId()
    const suppressionIds: string[] = []
    const createdAt = next.updatedAt
    const lift = change.lift && computeSuppressionFingerprint(change.lift)
    const lifted: StoredSuppressionFingerprint[] = []
    let revoked = 0
    if (lift || change.undo) {
      for (const row of store.extensionRows('botMemorySuppression')) {
        if (row.ownerId !== pid || row.scope !== 'project_fact') continue
        if (lift && row.fingerprint === lift || change.undo && row.journalId === change.undo.id) {
          if (!store.deleteExtensionInTx('botMemorySuppression', String(row.id))) conflict('抑重记录已变化，请重新核对。')
          revoked++
          if (lift && Date.parse(String(row.expiresAt)) > Date.parse(createdAt)) {
            lifted.push({
              id: String(row.id), ownerId: pid, scope: 'project_fact', fingerprint: lift,
              journalId: typeof row.journalId === 'string' ? row.journalId : null,
              createdAt: String(row.createdAt), expiresAt: String(row.expiresAt),
            })
          }
        }
      }
    }
    const target = change.undo
    if (target && target.revision > (doc.suppressionsClearedThrough ?? 0)) {
      for (const original of target.liftedSuppressions ?? []) {
        if (original.ownerId !== pid || original.scope !== 'project_fact' || !original.id ||
            !Number.isFinite(Date.parse(original.expiresAt)) || !Array.isArray(target.afterSnapshot) ||
            !target.afterSnapshot.some(f => f.state === 'saved' && computeSuppressionFingerprint(f.text) === original.fingerprint))
          conflict('无法核实原抑重依据。')
        if (Date.parse(original.expiresAt) <= Date.parse(createdAt)) continue
        if (store.extensionById('botMemorySuppression', original.id)) conflict('原抑重记录标识冲突。')
        store.writeExtension('botMemorySuppression', original.id, { ...original })
      }
    }
    for (const fingerprint of new Set((change.suppress ?? []).map(text => computeSuppressionFingerprint(text)))) {
      const suppressionId = newId()
      store.writeExtension('botMemorySuppression', suppressionId, {
        id: suppressionId, ownerId: pid, scope: 'project_fact', fingerprint, createdAt, journalId: id,
        expiresAt: new Date(Date.parse(createdAt) + change.ttlDays * 86400000).toISOString(),
      })
      suppressionIds.push(suppressionId)
    }
    const entry: MemoryJournalEntry = {
      id, action: change.action, scope: 'project_fact', ownerId: pid, revision: next.revision,
      summary: change.summary, createdAt, beforeSnapshot:
        change.event?.reason === 'project_fact_sensitive_retraction' ? null : doc.facts, afterSnapshot: next.facts,
      ...(lift && revoked ? { liftedSuppressions: lifted } : {}),
      suppressionIds, revokedSuppressions: revoked, undoneEntryId: change.undo?.id ?? null,
    }
    store.writeExtension('botProjectFact', pid, next as unknown as ModelRow)
    store.writeExtension('botProjectFactJournal', id, { ...entry })
    const event = change.event
    if (event) {
      if (event.category === 'B') change.protect?.(pid, event.summary || event.reason)
      store.stageDomainEvent({
        type: DOMAIN_EVENT_TYPES.BOT_PROJECT_FACT_CHANGED, aggregateId: pid, projectId: pid,
        eventId: newId(), occurredAt: createdAt, revision: store.revision(),
        payload: { ...event, factRevision: next.revision, protectionApplied: !!change.protect },
      })
    }
    return { changed: true, result: { id, revoked } }
  })
}

function latestAction(history: MemoryJournalEntry[]) {
  const undone = new Set(history.map(h => h.undoneEntryId))
  return history.find(h => h.action !== 'undo' && !undone.has(h.id))
}

export function factUndoState(doc: StoredProjectFactDoc, history: MemoryJournalEntry[]) {
  const latest = latestAction(history)
  if (!latest) {
    const head = history[0]
    const prior = head?.afterSnapshot ?? []
    const validHead = !head || (head.action === 'undo' && history.some(e => e.id === head.undoneEntryId && e.action !== 'undo'))
    if (validHead && Array.isArray(prior) && isDeepStrictEqual(doc.facts.slice(0, prior.length), prior) &&
        doc.revision - (head?.revision ?? 0) === doc.facts.length - prior.length &&
        doc.facts.slice(prior.length).every(f => f.state === 'candidate' && !f.archived)) return { undoTargetId: null }
    return { undoTargetId: null, undoBlockedReason: '撤销流水存在缺口，请核实原记录。' }
  }
  try {
    restoreFacts(doc, history, latest.id)
    return { undoTargetId: latest.id }
  } catch (error) {
    if (!(error instanceof WorkbenchError)) throw error
    return { undoTargetId: null, undoBlockedReason: error.message }
  }
}

// Each candidate proposal appends exactly one row and increments the revision once.
// Never infer that a missing manual journal entry was a proposal from revision alone.
export function restoreFacts(doc: StoredProjectFactDoc, history: MemoryJournalEntry[], targetId?: string) {
  const latest = latestAction(history)
  const head = history[0]
  if (latest?.beforeSnapshot === null) conflict('敏感撤回不能通过撤销恢复。')
  const gap = '撤销流水存在缺口或目标已改变，请核实原记录。'
  if (!head || !latest || !targetId || latest.id !== targetId ||
      !Array.isArray(latest.beforeSnapshot) || !Array.isArray(latest.afterSnapshot) ||
      !Array.isArray(head.afterSnapshot) ||
      (latest.liftedSuppressions !== undefined && !Array.isArray(latest.liftedSuppressions)) ||
      ((latest.revokedSuppressions ?? 0) > 0 && latest.liftedSuppressions === undefined && latest.revision > (doc.suppressionsClearedThrough ?? 0))) conflict(gap)
  const prior = latest.beforeSnapshot as StoredProjectFact[]
  const after = latest.afterSnapshot as StoredProjectFact[]
  if (prior.some(f => !f || f.projectId !== doc.projectId || !f.id || typeof f.text !== 'string' ||
    !['saved', 'candidate', 'ignored'].includes(f.state) || typeof f.pinned !== 'boolean' || typeof f.archived !== 'boolean')) conflict(gap)
  const extra = doc.facts.slice(after.length)
  if (!isDeepStrictEqual(doc.facts.slice(0, after.length), after) ||
      !isDeepStrictEqual(doc.facts.slice(0, head.afterSnapshot.length), head.afterSnapshot) ||
      doc.revision - head.revision !== doc.facts.length - head.afterSnapshot.length ||
      extra.some(c => c.state !== 'candidate' || c.archived || prior.some(p => p.id === c.id))) conflict(gap)
  let revision = head.revision
  for (const [i, row] of history.entries()) {
    if (row.scope !== 'project_fact' || row.revision !== revision || !Array.isArray(row.beforeSnapshot) ||
        !Array.isArray(row.afterSnapshot)) conflict(gap)
    if (row.action === 'undo' && !history.slice(i + 1).some(h => h.id === row.undoneEntryId && h.action !== 'undo'))
      conflict(gap)
    if (row.id === latest.id) break
    const prev = history[i + 1]
    if (!prev || !Array.isArray(prev.afterSnapshot)) conflict(gap)
    const additions = row.beforeSnapshot.slice(prev.afterSnapshot.length)
    if (!isDeepStrictEqual(row.beforeSnapshot.slice(0, prev.afterSnapshot.length), prev.afterSnapshot) ||
        additions.some(c => !c || c.state !== 'candidate' || c.archived)) conflict(gap)
    revision -= 1 + additions.length
  }
  return { latest, restored: [...prior, ...extra] }
}
