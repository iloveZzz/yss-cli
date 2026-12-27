import { z } from 'zod'
import { retiredTeamWorkflow } from '../domain/team-protocol.js'
import type { ForgeReads } from './forge-reads.js'
import { createTypedCollection, type TypedCollection } from '../../../kernel/storage/typed-collection.js'
import type { RegisteredRecordKind } from '../../../kernel/storage/record-ownership.js'
import type { SpecGovernanceRepository } from '../../spec-governance/index.js'
import { issueSources, mergeRequestSources, saveMergeRequestSources } from './repository-sources.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'

export type TeamForgeRecordKind =
  | 'acceptanceBoard'
  | 'acceptanceObservation'
  | 'mrTriageBinding'
  | 'mrTriageItem'
  | 'mrTriageDraft'
  | 'mergeRequestSources'
  | 'teamPendingReport'

const looseObjectSchema = z.record(z.string(), z.unknown()) as z.ZodType<ModelRow>
const identifiedObjectSchema = z.object({ id: z.string().min(1) }).passthrough() as unknown as z.ZodType<ModelRow>

/**
 * Single-writer strongly-typed repository & Forge sources facade for `team-forge` (7 extension record kinds).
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
      'acceptanceBoard',
      'acceptanceObservation',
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
    if (kind === 'teamPendingReport') retiredTeamWorkflow()
    return this.collection(kind).save(id, payload)
  }

  // The delivery context still calls this port during its own transaction.
  // Retiring reports must neither fail that transaction nor recreate a queue.
  markTeamPendingReportsReviewInTx(_deliveryId: string, _reason: string): number { return 0 }

  retireReviewMarkers() {
    const markers = this.collection('teamPendingReport')
    const oldMarker = z.object({
      id: z.string(), deliveryId: z.string().min(1), status: z.literal('review'),
      generation: z.string(), reviewReason: z.string(), updatedAt: z.string(),
    }).strict()
    this.store.mutateExtension(() => {
      let changed = false
      for (const row of markers.listAll()) {
        const parsed = oldMarker.safeParse(row)
        if (!parsed.success || parsed.data.id !== 'review:' + parsed.data.deliveryId) continue
        const current = markers.findByIdForWrite(parsed.data.id)
        if (!current || JSON.stringify(current) !== JSON.stringify(row)) continue
        markers.deleteInTx(parsed.data.id)
        changed = true
      }
      return { changed, result: {} }
    })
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


}
