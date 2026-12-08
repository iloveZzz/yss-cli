import type { ForgeReads } from '../../../forge-reads.js'
import { assertRecordKindOwner } from '../../../kernel/storage/record-ownership.js'
import { localIssueMatch } from '../../../local-issue-lifecycle.js'
import { issueSources, mergeRequestSources, saveMergeRequestSources } from '../../../repository-sources.js'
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
    return localIssueMatch(this.store, this.forgeReads, body, signal)
  }
}
