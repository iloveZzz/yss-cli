import { z } from 'zod'
import { createTypedCollection, type TypedCollection } from '../../../kernel/storage/typed-collection.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'

const leaseSchema = z.object({}).passthrough() as z.ZodType<ModelRow>

/**
 * Single-writer strongly-typed repository for active process leases (`execution-sandbox`, Fail-Closed).
 */
export class SandboxLeaseRepository {
  private readonly leases: TypedCollection<ModelRow>

  constructor(store: WorkbenchStore) {
    this.leases = createTypedCollection(store, {
      owner: 'execution-sandbox',
      kind: 'activeProcessLease',
      writeSchema: leaseSchema,
      readSchema: leaseSchema,
      readFailurePolicy: 'fail-closed',
    })
  }

  listActiveLeases(): ModelRow[] {
    return this.leases.listAll()
  }

  saveActiveLease(id: string, payload: ModelRow): ModelRow {
    return this.leases.save(id, payload)
  }

  deleteActiveLease(id: string): boolean {
    return this.leases.delete(id)
  }
}
