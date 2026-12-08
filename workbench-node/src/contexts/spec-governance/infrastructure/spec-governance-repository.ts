import { receiptHistory } from '../../../history.js'
import { listHomes, importHome } from '../../../home-maps.js'
import {
  confirmationDiff,
  findConfirmation,
  historicalArtifactFile,
  historicalPrototype,
  manifest,
  saveSnapshot,
} from '../../../local-artifacts.js'
import { assertRecordKindOwner } from '../../../kernel/storage/record-ownership.js'
import { digest } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import { getRoot, type Workbench } from '../../../workbench.js'

/**
 * Single-writer repository & application facade for `spec-governance`
 * (8 business core tables + 25 extension record kinds).
 */
export class SpecGovernanceRepository {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly workbench: Workbench,
  ) {}

  revision(): number {
    return this.store.revision()
  }

  listConfirmations(specId?: string): ModelRow[] {
    const rows = this.store.rows('confirmations')
    return specId ? rows.filter(item => item.specId === specId) : rows
  }

  specView(spec: ModelRow) {
    return this.workbench.specView(spec, this.listConfirmations())
  }

  listHomes() {
    return listHomes(this.store)
  }

  importHome(body: unknown) {
    return importHome(this.store, body)
  }

  receiptHistory(specId: string, requestId?: string, sessionId?: string) {
    return receiptHistory(this.store, specId, requestId, sessionId)
  }

  confirmationManifest(confirmationId: string) {
    return manifest(this.store, confirmationId)
  }

  historicalArtifactFile(confirmationId: string, query: unknown) {
    return historicalArtifactFile(this.store, confirmationId, query)
  }

  historicalPrototype(confirmationId: string, target: string) {
    return historicalPrototype(this.store, confirmationId, target)
  }

  captureConfirmationSnapshot(confirmationId: string) {
    const prior = manifest(this.store, confirmationId)
    if (prior.snapshot) return prior
    const record = findConfirmation(this.store, confirmationId)
    const spec = this.workbench.spec(record.specId)
    const captured = this.workbench.captureVersion(spec, getRoot(this.workbench.project(String(spec.projectId))))
    return this.store.mutate('confirmation-snapshot-' + confirmationId, digest.parse(record.artifactDigest), undefined, () => ({
      changed: true,
      result: { baselineAvailable: true, snapshot: saveSnapshot(this.store, record, captured) },
    }))
  }

  confirmationDiff(specId: string, body: unknown) {
    const spec = this.workbench.spec(specId)
    return confirmationDiff(this.store, specId, body, () =>
      this.workbench.captureVersion(spec, getRoot(this.workbench.project(String(spec.projectId)))))
  }

  writeOwnedRecord(kind: string, id: string, payload: ModelRow): ModelRow {
    assertRecordKindOwner(kind, 'spec-governance')
    return this.store.saveExtension(kind, id, payload)
  }

  readOwnedRecord(kind: string, id: string): ModelRow | null {
    assertRecordKindOwner(kind, 'spec-governance')
    return this.store.extensionById(kind, id)
  }

  listOwnedRecords(kind: string): ModelRow[] {
    assertRecordKindOwner(kind, 'spec-governance')
    return this.store.extensionRows(kind)
  }

  listOwnedRecordsBySpecId(kind: string, specId: string): ModelRow[] {
    assertRecordKindOwner(kind, 'spec-governance')
    return this.store.extensionRows(kind, '$.specId', specId)
  }
}
