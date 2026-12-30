import { sha256, WorkbenchError } from '../../../protocol.js'
import type { Workbench } from './workbench.js'
import { assertHomeWriteAllowed, currentRecordedBindings, listHomes, recordedHomes, rowRemote } from './home-maps.js'

interface ChannelProject {
  entryId: string
  projectId: string
  role: string
  root: string
  readOnly: boolean
  pin: string
  repository?: string
}

function changed(): never {
  throw new WorkbenchError('CONCURRENT_CHANGE', '无法唯一核对频道主工程、Home 地图及本机绑定。', 409)
}

// A map can describe multiple projects with the same responsibility. Only an
// explicit binding (or the map's own registered root) identifies a checkout.
// Actor, task and assistant folder permissions are applied by the caller.
export async function channelHomeBindings(workbench: Workbench, main: string, pinnedHomeId?: string) {
  const { store } = workbench
  const anchor = workbench.project(main)
  if (!anchor.active || (anchor.disposition ?? 'registered') !== 'registered') changed()
  const root = String(anchor.rootPath)
  let id = pinnedHomeId
  if (!id) {
    const matches = recordedHomes(store).filter(home => home.root === root ||
      currentRecordedBindings(store, home).some(b => b.projectId === main && b.rootPath === root))
    if (!matches.length) return
    if (matches.length !== 1) changed()
    id = matches[0].id
  }
  const home = (await listHomes(store, id, pinnedHomeId ? { forExistingChannel: true } : undefined)).homes[0]
  if (!home || home.stale || !home.projectIds.includes(main) ||
      pinnedHomeId && (!home.scenarioMapDigest || home.root !== root)) changed()
  const projects: ChannelProject[] = []
  const add = (entryId: string, projectId: string, path: string, role: string, readOnly: boolean, identity: unknown, remote?: string) => {
    const registered = store.find('projects', projectId)
    if (!registered?.active || (registered.disposition ?? 'registered') !== 'registered' || registered.rootPath !== path) return
    if (projects.some(p => p.entryId === entryId || p.projectId === projectId || p.root === path)) changed()
    try { assertHomeWriteAllowed(store, projectId, path) } catch { readOnly = true }
    const pin = sha256(JSON.stringify([home.removalRevision, entryId, projectId, path, identity, readOnly]))
    projects.push({ entryId, projectId, root: path, role, readOnly, pin, repository: remote && sha256(remote) })
  }
  for (const binding of home.bindings) {
    const row = home.rows.find(row => row.id === binding.entryId)
    if (!row || !binding.projectId || !binding.available || binding.identityMismatch ||
        !home.projectIds.includes(binding.projectId)) continue
    // listHomes compares the origin and subpath for imported Git maps. Local
    // maps require the captured checkout identity, never a plain directory.
    if (!binding.localIdentity && (home.scenarioMapDigest || !rowRemote(row))) continue
    add(row.id, binding.projectId, binding.rootPath, row.responsibility, !!row.readOnly, binding.localIdentity ?? row.git, rowRemote(row))
  }
  // An imported map may list just its implementation repositories. Keep the
  // already-bound topic root without inventing any additional project paths.
  if (!pinnedHomeId && home.root === root && !home.bindings.some(b => b.rootPath === root || b.projectId === main))
    add(String(anchor.name || 'main'), main, root, '主工程', false, home.sourceDigest)
  if (!projects.some(p => p.projectId === main && p.root === root)) changed()
  return { id, root: home.root, revision: home.removalRevision, projects }
}
