import type { ModelRow, WorkbenchStore } from '../../store.js'
import { assertRecordKindOwner } from './record-ownership.js'

/** Lightweight read-only job ledger helper that avoids importing heavy maintenance/disposal modules. */
export function listJobRows(store: WorkbenchStore): ModelRow[] {
  assertRecordKindOwner('job', 'kernel')
  return store.extensionRows('job')
}
