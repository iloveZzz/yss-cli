import { sha256 } from '../../../protocol.js'
import type { ModelRow } from '../../../store.js'
import { deliveryIndex } from './spec-reader.js'

type Snapshot = {
  id: string, path: string, versions: Map<string, string>, changed: Set<string>, removed: Set<string>,
  localChange: boolean, readAt: string
}
type Result = { specId?: string, stateChanged: number }
type Origin = { root: string, index: ReturnType<typeof deliveryIndex> }

// Cross-project versions never enter the broadcast source state or unfiltered
// run objects. Apply the caller's current read scope even for a historical run.
export class DeliveryChanges {
  private readonly origins = new Map<string, Origin>()
  private readonly prior = new Map<string, Snapshot>()
  private readonly snapshots = new WeakMap<Result, Snapshot[]>()

  clear() { this.origins.clear(); this.prior.clear() }
  forget(id: string) { this.prior.delete(id) }

  retain(active: Map<string, string>) {
    for (const [id, origin] of this.origins) if (origin.root !== active.get(id)) this.origins.delete(id)
  }

  read(project: ModelRow) {
    const id = String(project.id)
    const before = this.origins.get(id)?.index
    const index = deliveryIndex(project)
    this.origins.set(id, { root: String(project.rootPath), index })
    const ids = new Set([...(before?.keys() ?? []), ...index.keys()])
    return [...ids].filter(id => JSON.stringify(before?.get(id)) !== JSON.stringify(index.get(id)))
  }

  // An export is read-only input. It must never cause an update to the
  // receiving project's registration, nor change its public check time.
  refresh(id: string) {
    const prior = this.prior.get(id)
    if (!prior) return false
    const next = this.snapshot(id, prior.path, prior.localChange)
    if (!next.changed.size) return false
    this.prior.set(id, next)
    return true
  }

  private snapshot(id: string, path: string, localChange: boolean): Snapshot {
    const versions = new Map<string, string>()
    for (const [origin, { index }] of this.origins) {
      const records = index.get(id)?.filter(row => !row.path || row.path === path)
      if (records?.length) versions.set(origin, sha256(JSON.stringify(records)))
    }
    const before = this.prior.get(id)?.versions
    const changed = new Set<string>()
    if (before) for (const origin of [...before.keys(), ...versions.keys()]) {
      if (before.get(origin) !== versions.get(origin)) changed.add(origin)
    }
    const removed = new Set([...changed].filter(origin => !versions.has(origin)))
    return { id, path, versions, changed, removed, localChange, readAt: new Date().toISOString() }
  }

  capture(id: string, path: string, localChange: boolean, ...results: Result[]) {
    const snapshot = this.snapshot(id, path, localChange)
    this.prior.set(id, snapshot)
    for (const result of results) {
      const rows = this.snapshots.get(result) ?? []
      rows.push(snapshot)
      this.snapshots.set(result, rows)
    }
  }

  visible<T extends Result>(result: T, allowed: Set<string>, live: boolean) {
    let deliveryReadAt = ''
    let deliveryRemoved = 0
    let deliveryChanged = 0
    let stateChanged = result.stateChanged
    const versions: [string, string][] = []
    for (const observed of this.snapshots.get(result) ?? []) {
      const row = (live && this.prior.get(observed.id)) || observed
      if ([...row.changed].some(id => allowed.has(id))) {
        deliveryChanged++
        if ([...row.removed].some(id => allowed.has(id))) deliveryRemoved++
        if (row.readAt > deliveryReadAt) deliveryReadAt = row.readAt
        if (!observed.localChange) stateChanged++
      }
      if (result.specId) for (const pair of row.versions) if (allowed.has(pair[0])) versions.push(pair)
    }
    return { ...result, stateChanged, deliveryChanged, deliveryRemoved, deliveryReadAt: deliveryReadAt || undefined,
      deliveryVersion: result.specId ? sha256(JSON.stringify(versions.sort())) : undefined }
  }
}
