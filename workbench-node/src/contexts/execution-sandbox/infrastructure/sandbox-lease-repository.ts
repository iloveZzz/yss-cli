import { assertRecordKindOwner } from '../../../kernel/storage/record-ownership.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'

/** Single-writer repository for `execution-sandbox` (`activeProcessLease`, `projectVerifiers`, `verifierCredential`). */
export class SandboxLeaseRepository {
  constructor(private readonly store: WorkbenchStore) {}

  find(kind: string, id: string): ModelRow | null {
    assertRecordKindOwner(kind, 'execution-sandbox')
    return this.store.extensionById(kind, id)
  }

  list(kind: string): ModelRow[] {
    assertRecordKindOwner(kind, 'execution-sandbox')
    return this.store.extensionRows(kind)
  }

  save(kind: string, id: string, payload: ModelRow): ModelRow {
    assertRecordKindOwner(kind, 'execution-sandbox')
    return this.store.saveExtension(kind, id, payload)
  }

  delete(kind: string, id: string): boolean {
    assertRecordKindOwner(kind, 'execution-sandbox')
    return this.store.deleteExtension(kind, id)
  }
}
