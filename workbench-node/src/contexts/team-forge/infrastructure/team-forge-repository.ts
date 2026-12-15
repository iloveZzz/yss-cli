import { z } from 'zod'
import type { ForgeReads } from './forge-reads.js'
import { createTypedCollection, type TypedCollection } from '../../../kernel/storage/typed-collection.js'
import type { RegisteredRecordKind } from '../../../kernel/storage/record-ownership.js'
import type { SpecGovernanceRepository } from '../../spec-governance/index.js'
import { issueSources, mergeRequestSources, saveMergeRequestSources } from './repository-sources.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'

export type TeamForgeRecordKind =
  | 'mrTriageBinding'
  | 'mrTriageItem'
  | 'mrTriageDraft'
  | 'mergeRequestSources'
  | 'teamPendingReport'

const looseObjectSchema = z.record(z.string(), z.unknown()) as z.ZodType<ModelRow>
const identifiedObjectSchema = z.object({ id: z.string().min(1) }).passthrough() as unknown as z.ZodType<ModelRow>

/**
 * Single-writer strongly-typed repository & Forge sources facade for `team-forge` (5 extension record kinds).
 * Enforces Write-Strict Zod validation + Read-Tolerant list quarantine + Fail-Closed RMW (`findForWrite`).
 */
export class TeamForgeRepository {
  private readonly collections = new Map<TeamForgeRecordKind, TypedCollection<ModelRow, never>>()

  constructor(
    private readonly store: WorkbenchStore,
    private readonly forgeReads?: ForgeReads,
    private readonly specGovernance?: SpecGovernanceRepository,
  ) {
    const kinds: TeamForgeRecordKind[] = [
      'mrTriageBinding',
      'mrTriageItem',
      'mrTriageDraft',
      'mergeRequestSources',
      'teamPendingReport',
    ]
    const looseKinds = new Set<TeamForgeRecordKind>(['mrTriageBinding', 'mergeRequestSources'])
    for (const kind of kinds) {
      const schema = looseKinds.has(kind) ? looseObjectSchema : identifiedObjectSchema
      this.collections.set(kind, createTypedCollection(store, {
        owner: 'team-forge',
        kind: kind as RegisteredRecordKind,
        writeSchema: schema,
        readSchema: schema,
        readFailurePolicy: 'quarantine-and-warn',
      }))
    }
  }

  private collection(kind: string): TypedCollection<ModelRow, never> {
    const col = this.collections.get(kind as TeamForgeRecordKind)
    if (!col) throw new Error(`Kind "${kind}" does not belong to TeamForgeRepository`)
    return col
  }

  find(kind: string, id: string): ModelRow | null {
    return this.collection(kind).findById(id)
  }

  findForWrite(kind: string, id: string): ModelRow | null {
    return this.collection(kind).findByIdForWrite(id)
  }

  list(kind: string): ModelRow[] {
    return this.collection(kind).listAll()
  }

  save(kind: string, id: string, payload: ModelRow): ModelRow {
    return this.collection(kind).save(id, payload)
  }

  pendingReview(deliveryId: string) {
    const row = this.findForWrite('teamPendingReport', 'review:' + deliveryId)
    return row ? { generation: String(row.generation), reason: String(row.reviewReason) } : undefined
  }

  /**
   * Type B (Same-transaction strong-consistency cross-aggregate flip — Wave 2 FR-04.2).
   * Flips saved offline `teamPendingReport` rows referencing a stale downstream delivery
   * to `review` atomically inside the caller's active SQLite BEGIN IMMEDIATE transaction.
   */
  markTeamPendingReportsReviewInTx(deliveryId: string, reason: string): number {
    const col = this.collection('teamPendingReport')
    // The durable barrier is authoritative even if the account is offline, not selected,
    // or the process stops between SQLite commit and the private queue file update.
    const id = 'review:' + deliveryId
    col.writeInTx(id, { id, deliveryId, status: 'review', generation: newId(), reviewReason: reason, updatedAt: new Date().toISOString() })
    let flipped = 0
    for (const row of col.listAll()) {
      const payload = row.payload as Record<string, unknown> | undefined
      if ((row.status === 'saved' || row.status === 'unknown') && (row.deliveryId === deliveryId || payload?.deliveryId === deliveryId)) {
        col.writeInTx(String(row.id), {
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
    return mergeRequestSources(this.store, signal, this.specGovernance)
  }

  saveMergeRequestSources(body: unknown, signal: AbortSignal) {
    return saveMergeRequestSources(this.store, body, signal, this.specGovernance)
  }

  issueSources(signal: AbortSignal) {
    return issueSources(this.store, signal, this.specGovernance)
  }

  matchIssues(body: unknown, signal: AbortSignal) {
    if (!this.forgeReads || !this.specGovernance) throw new Error('ForgeReads and SpecGovernanceRepository must be attached to TeamForgeRepository')
    return this.specGovernance.localIssueMatch(this.forgeReads, body, signal, (s, sig) => issueSources(s, sig, this.specGovernance))
  }
}
