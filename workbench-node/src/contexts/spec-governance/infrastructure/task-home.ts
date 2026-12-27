import { lstatSync, opendirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { absoluteDirectory, inside, readLocal } from '../../../kernel/app-paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import type { ModelRow } from '../../../store.js'
import {
  assertHomeWriteAllowed, bindHome, currentRecordedBindings, gitWorktreePaths, internalCheckout,
  listHomes, readCheckoutGit, recordedHomes, remoteKey, rowRemote, rowSubpath,
} from './home-maps.js'
import type { HomeRow } from './home-registration.js'
import type { Workbench } from './workbench.js'

const digest = (value: unknown) => sha256(JSON.stringify(value))
const changed = () => new WorkbenchError('CONCURRENT_CHANGE', '产品、工程或本机检出已变化，请重新核对。', 409)
const active = (p: ModelRow, allowed: Set<string>) =>
  p.active === true && (p.disposition ?? 'registered') === 'registered' && allowed.has(String(p.id))

function directoryKey(path: string) {
  if (absoluteDirectory(path) !== path) throw changed()
  const s = lstatSync(path, { bigint: true })
  return [path, String(s.dev), String(s.ino), String(s.birthtimeNs)]
}

// Never run status or read the working copy. A branch name or a folder label is
// only a display hint, not an identity. Linked worktrees share a common Git dir.
async function probe(path: string) {
  try {
    const before = directoryKey(path)
    const result = await readCheckoutGit(path, ['rev-parse', '--show-toplevel', '--path-format=absolute',
      '--absolute-git-dir', '--git-common-dir', 'HEAD^{commit}', '--abbrev-ref', 'HEAD'])
    const [top, git, common, head, branch, extra] = result.split(/\r?\n/)
    if (!head || !branch || extra !== undefined || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head) ||
        !inside(top, path) || !inside(common, git)) return
    const marker = join(top, '.git')
    const kind = lstatSync(marker)
    if (git === common) {
      if (!kind.isDirectory() || git !== marker) return
    } else {
      // Linked worktrees must identify this exact checkout in both directions.
      if (!kind.isFile() || dirname(git) !== join(common, 'worktrees') ||
          readLocal(join(git, 'gitdir'), 4096).toString('utf8').trimEnd() !== marker) return
    }
    const remote = remoteKey(await readCheckoutGit(path, ['remote', 'get-url', 'origin']))
    if (!remote || digest(before) !== digest(directoryKey(path))) return
    const pin = digest([before, remote, directoryKey(top), directoryKey(git), directoryKey(common), head, branch])
    return { top, remote, common, branch: branch === 'HEAD' ? head.slice(0, 12) : branch, pin }
  } catch {
    return
  }
}

function mapPath(row: HomeRow, checkout: Awaited<ReturnType<typeof probe>>) {
  if (!checkout || rowRemote(row) !== checkout.remote) return
  try { return resolve(checkout.top, rowSubpath(row) ?? '.') } catch { return }
}

function directCheckouts(root: string, eligible: (path: string) => boolean) {
  const paths: string[] = []
  if (root === dirname(root) || root === homedir()) return paths
  try {
    directoryKey(root)
    const dir = opendirSync(root)
    try {
      for (let i = 0; i < 256; i++) {
        const entry = dir.readSync()
        if (!entry) break
        if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
        const path = join(root, entry.name)
        if (!eligible(path)) continue
        const marker = lstatSync(join(path, '.git'), { throwIfNoEntry: false })
        if (marker?.isFile() || marker?.isDirectory()) paths.push(path)
      }
    } finally { dir.closeSync() }
  } catch { /* Inaccessible folders are never candidates. */ }
  return paths
}

type Choice = {
  key: string; entry: string; path: string; owner: string; project?: string; name: string; branch: string
}

// Keep checkout paths and pins inside the service. The transport returns only
// display labels and a short-lived selection digest to the local user.
export async function taskHome(workbench: Workbench, source: string, allowed: Set<string>) {
  const { store } = workbench
  const projects = store.rows('projects')
  const visible = projects.filter(p => active(p, allowed))
  const anchor = visible.find(p => p.id === source)
  if (!anchor) return
  const sourceRoot = String(anchor.rootPath)
  const ids = new Set(visible.map(p => String(p.id)))
  const visibleRoots = visible.map(p => String(p.rootPath)).sort((a, b) => b.length - a.length)
  const hidden = projects.filter(p => !ids.has(String(p.id)))
  const readable = (path: string) => visibleRoots.some(root => inside(root, path)) &&
    !hidden.some(p => inside(String(p.rootPath), path)) && !internalCheckout(store.directory, path)
  const eligible = (path: string) => readable(path) && !inside(path, store.directory) &&
    !hidden.some(p => inside(path, String(p.rootPath)))
  const matches = () => recordedHomes(store).filter(home => !home.requiresReview &&
    (home.root === sourceRoot || currentRecordedBindings(store, home).some(
      b => b.projectId === source && b.rootPath === sourceRoot)))
  const records = matches()
  const valid = []
  for (const record of records) {
    if (currentRecordedBindings(store, record).some(b => !b.projectId || !ids.has(b.projectId))) return
    const home = (await listHomes(store, record.id)).homes[0]
    if (home && !home.stale && home.projectIds.includes(source)) valid.push(home)
  }
  if (valid.length !== 1) return
  const home = valid[0]
  if (!home.projectIds.every(id => ids.has(id)) || home.bindings.some(b => !b.available || b.identityMismatch ||
    !b.projectId || !visible.some(p => p.id === b.projectId && p.rootPath === b.rootPath))) return
  const writable = (path: string, project?: string) => {
    try { assertHomeWriteAllowed(store, project ?? '', path); return true } catch { return false }
  }
  const bound = [...new Set(home.bindings.flatMap(b => b.projectId && b.projectId !== source &&
    b.rootPath !== home.root && home.rows.some(row => row.id === b.entryId && !row.readOnly) &&
    writable(b.rootPath, b.projectId) ? [b.projectId] : []))]
  const rows = home.rows.filter(row => !row.readOnly && !home.bindings.some(b => b.entryId === row.id))
  const choices = new Map<string, Choice[]>()
  const omitted = new Set<string>()
  const roots = new Set<string>()
  const probes = new Map<string, ReturnType<typeof probe>>()
  const inspect = (path: string) => {
    if (!probes.has(path)) probes.set(path, probe(path))
    return probes.get(path)!
  }
  const identity = digest([home.id, home.removalRevision, source, anchor.rootPath, anchor.updatedAt])
  const stamp = digest([records, projects])
  let searchable = rows.filter(row => rowRemote(row))
  // A specification may already be the Home checkout. Do not suggest it as
  // an implementation gap or probe unrelated projects for this row.
  for (const path of new Set([sourceRoot, home.root])) {
    if (!searchable.length || !readable(path)) continue
    const current = await inspect(path)
    for (const row of searchable) if (mapPath(row, current) === path) omitted.add(row.id)
    searchable = searchable.filter(row => !omitted.has(row.id))
  }
  if (searchable.length) {
    // No sibling enumeration, hint expansion, or guesses from project names.
    // Within an active registered root consider its own Git root, a declared
    // subpath, direct nested checkouts and already authorised Git worktrees.
    for (const root of visibleRoots) {
      if (!readable(root)) continue
      roots.add(root)
      if (roots.size >= visibleRoots.length + 64) continue
      for (const path of directCheckouts(root, eligible)) {
        if (roots.size >= visibleRoots.length + 64) break
        roots.add(path)
      }
    }
    const candidates = new Map<HomeRow, Set<string>>()
    const paths = [...roots]
    for (let i = 0; i < paths.length; i += 6) {
      await Promise.all(paths.slice(i, i + 6).map(async root => {
        const checkout = await inspect(root)
        for (const row of searchable) {
          const path = mapPath(row, checkout)
          if (!path || path === sourceRoot || path === home.root || !eligible(path)) continue
          if (!candidates.has(row)) candidates.set(row, new Set())
          candidates.get(row)!.add(path)
        }
      }))
    }
    for (const [row, paths] of candidates) {
      const seen = new Set<string>()
      for (const path of [...paths]) {
        const checkout = await inspect(path)
        if (!checkout || mapPath(row, checkout) !== path || seen.has(checkout.common)) continue
        seen.add(checkout.common)
        for (const tree of await gitWorktreePaths(path, row, store.directory, eligible)) paths.add(tree)
      }
      const list: Choice[] = []
      for (const path of paths) {
        if (home.bindings.some(b => b.rootPath === path) || path === sourceRoot || path === home.root) continue
        const checkout = await inspect(path)
        if (!checkout || mapPath(row, checkout) !== path) continue
        const ownerRoot = visibleRoots.find(root => inside(root, path))
        const owner = visible.find(p => p.rootPath === ownerRoot)
        if (!owner || !writable(path, String(owner.id))) continue
        const project = ownerRoot === path ? String(owner.id) : undefined
        const key = digest([identity, row.id, checkout.pin, owner.id, owner.updatedAt, project])
        list.push({ key, entry: row.id, path, owner: String(owner.id), project,
          name: project ? String(owner.name) : basename(path), branch: checkout.branch })
      }
      choices.set(row.id, list.sort((a, b) => Number(!!b.project) - Number(!!a.project) || a.path.localeCompare(b.path)))
    }
  }
  const check = () => {
    if (stamp !== digest([matches(), store.rows('projects')])) throw changed()
  }
  check()
  return {
    id: home.id, identity, bound, hidden: hidden.flatMap(p => [String(p.id), String(p.name)]),
    rows: rows.filter(row => !omitted.has(row.id)).map(row => ({ entry: row.id, choices: choices.get(row.id) ?? [] })),
    async append(selected: Choice[], guard: () => void) {
      if (!selected.length || new Set(selected.map(s => s.entry)).size !== selected.length ||
          new Set(selected.map(s => s.path)).size !== selected.length ||
          selected.some(s => !choices.get(s.entry)?.includes(s))) throw changed()
      for (const choice of selected) {
        const actual = await probe(choice.path)
        if (!actual || actual.pin !== (await inspect(choice.path))?.pin) throw changed()
      }
      await bindHome(workbench, {
        homeId: home.id, sourceDigest: home.sourceDigest, expectedRevision: home.removalRevision,
        bindings: selected.map(s => ({ entryId: s.entry, rootPath: s.path })),
      }, true, () => {
        guard()
        check()
        for (const choice of selected) assertHomeWriteAllowed(store, choice.owner, choice.path)
      })
    },
  }
}
