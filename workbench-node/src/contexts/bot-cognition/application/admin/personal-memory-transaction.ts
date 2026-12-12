import { newId, type ModelRow, type WorkbenchStore } from '../../../../store.js'
import type { StagedDomainEventInput } from '../../../../kernel/storage/unit-of-work.js'
import { computeSuppressionFingerprint } from '../../domain/bot-memory-security.js'
import { SUPPRESSION_TTL_DAYS, type MemoryJournalEntry } from '../../infrastructure/bot-memory-facts.js'
import type { LocalBotsAdminContext } from './admin-types-and-options.js'

type Journal = Pick<MemoryJournalEntry, 'action' | 'summary' | 'beforeSnapshot' | 'afterSnapshot' | 'revision' | 'undoneEntryId'>

/** The snapshot, suppressions and conversation revocation must survive crashes together. */
export function commitPersonal(ctx: LocalBotsAdminContext, ownerId: string,
  effects: Parameters<WorkbenchStore['commitEffects']>[0], events: StagedDomainEventInput[],
  reason: string | null, change?: Journal, suppress: readonly string[] = [], lift: readonly string[] = [],
  undo?: MemoryJournalEntry,
) {
  return ctx.store.mutateExtension(() => {
    const journalId = change ? newId() : ''
    let revoked = 0
    if (change) {
      const ledger = ctx.memoryRepo.collection('botMemorySuppression')
      const lifted = new Set(lift.map(computeSuppressionFingerprint))
      for (const row of ledger.listAll()) {
        if (row.ownerId !== ownerId || row.scope !== 'personal') continue
        if ((undo && (row.journalId === undo.id || undo.suppressionIds?.includes(String(row.id)))) ||
          lifted.has(String(row.fingerprint))) {
          ledger.deleteInTx(String(row.id))
          if (undo) revoked++
        }
      }
      const createdAt = new Date().toISOString()
      const expiresAt = new Date(Date.parse(createdAt) + SUPPRESSION_TTL_DAYS * 86400000).toISOString()
      const suppressionIds = [...new Set(suppress.filter(Boolean).map(computeSuppressionFingerprint))].map(fingerprint => {
        const id = newId()
        ledger.writeInTx(id, { id, ownerId, scope: 'personal', journalId, fingerprint, createdAt, expiresAt })
        return id
      })
      ctx.memoryRepo.collection('botMemoryJournal').writeInTx(journalId, {
        ...change, id: journalId, ownerId, scope: 'personal', createdAt, suppressionIds, revokedSuppressions: revoked,
      })
    }
    if (reason && ctx.protectPersonal) {
      ctx.protectPersonal(ownerId, reason)
      for (const event of events) (event.payload as ModelRow).protectionApplied = true
    }
    if (ctx.unitOfWork) ctx.unitOfWork.applyInTx(effects, events)
    else ctx.store.commitEffectsInTx(effects)
    return { changed: true, result: { journalId, revoked } }
  })
}
