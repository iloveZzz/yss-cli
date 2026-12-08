import type { ForgeReads } from './forge-reads.js'
import { assertRecordKindOwner } from '../../../kernel/storage/record-ownership.js'
import { localIssueMatch } from '../../spec-governance/index.js'
import { issueSources, mergeRequestSources, saveMergeRequestSources } from './repository-sources.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'

/**
 * Single-writer repository & Forge sources facade for `team-forge` (5 extension record kinds).
 */
export class TeamForgeRepository {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly forgeReads?: ForgeReads,
  ) {}

  find(kind: string, id: string): ModelRow | null {
    assertRecordKindOwner(kind, 'team-forge')
    return this.store.extensionById(kind, id)
  }

  list(kind: string): ModelRow[] {
    assertRecordKindOwner(kind, 'team-forge')
    return this.store.extensionRows(kind)
  }

  save(kind: string, id: string, payload: ModelRow): ModelRow {
    assertRecordKindOwner(kind, 'team-forge')
    return this.store.saveExtension(kind, id, payload)
  }

  /**
   * Type B (Same-transaction strong-consistency cross-aggregate flip — Wave 2 FR-04.2).
   * Flips saved offline `teamPendingReport` rows referencing a stale downstream delivery
   * to `review` atomically inside the caller's active SQLite BEGIN IMMEDIATE transaction.
   */
  markTeamPendingReportsReviewInTx(deliveryId: string, reason: string): number {
    assertRecordKindOwner('teamPendingReport', 'team-forge')
    let flipped = 0
    for (const row of this.store.extensionRows('teamPendingReport')) {
      const payload = row.payload as Record<string, unknown> | undefined
      if (row.status === 'saved' && (row.deliveryId === deliveryId || payload?.deliveryId === deliveryId)) {
        this.store.writeExtension('teamPendingReport', String(row.id), {
          ...row,
          status: 'review',
          reviewReason: reason,
          updatedAt: new Date().toISOString(),
        })
        flipped += 1
      }
    }
    return flipped
  }

  mergeRequestSources(signal: AbortSignal) {
    return mergeRequestSources(this.store, signal)
  }

  saveMergeRequestSources(body: unknown, signal: AbortSignal) {
    return saveMergeRequestSources(this.store, body, signal)
  }

  issueSources(signal: AbortSignal) {
    return issueSources(this.store, signal)
  }

  matchIssues(body: unknown, signal: AbortSignal) {
    if (!this.forgeReads) throw new Error('ForgeReads not attached to TeamForgeRepository')
    return localIssueMatch(this.store, this.forgeReads, body, signal, issueSources)
  }
}
