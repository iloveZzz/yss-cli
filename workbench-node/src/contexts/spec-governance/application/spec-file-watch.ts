import { lstatSync, watch, type FSWatcher } from 'node:fs'
import { posix } from 'node:path'
import { projectFile } from '../../../kernel/app-paths.js'
import { prototypeMime } from './prototype-files.js'
import { deliveryDirectory } from './spec-reader.js'

type Change = { projectId: string, root: string, specId?: string, delivery?: boolean }
type Directory = {
  files: Map<string, Set<string>>, bundles: Set<string>, discovery?: boolean, ledger?: boolean, delivery?: boolean
}
type Sources = { paths: Set<string>, bundles: Set<string> }
type Project = {
  root: string, paths: Map<string, Sources>, directories: Set<string>, ledger: Set<string>,
  watches: Map<string, { handle: FSWatcher, filter: Directory, identity: string }>
}

// Watch only directories selected by the existing scanner and the reader. Directory
// handles survive editors' atomic file replacements. A missing path is watched at
// the first existing ancestor until the next observation can move the handle down.
export class SpecFileWatch {
  private readonly projects = new Map<string, Project>()
  private readonly queued = new Map<string, { timer: NodeJS.Timeout, since: number, change: Change }>()
  private count = 0
  constructor(private readonly changed: (change: Change) => void) {}

  queue(change: Change) {
    const key = JSON.stringify([change.projectId, change.specId, change.delivery])
    const prior = this.queued.get(key)
    clearTimeout(prior?.timer)
    const since = prior?.since ?? Date.now()
    const timer = setTimeout(() => {
      this.queued.delete(key)
      this.changed(change)
    }, Math.min(350, Math.max(0, since + 1400 - Date.now()))).unref()
    this.queued.set(key, { timer, since, change })
  }

  retain(active: Map<string, string>) {
    for (const [id, project] of this.projects) {
      if (active.get(id) === project.root) continue
      for (const { handle } of project.watches.values()) handle.close()
      this.count -= project.watches.size
      this.projects.delete(id)
    }
    for (const [id, { timer, change }] of this.queued) {
      if (active.get(change.projectId) === change.root) continue
      clearTimeout(timer)
      this.queued.delete(id)
    }
  }

  update(projectId: string, root: string, paths: Map<string, Sources>, directories: Set<string> | undefined,
    ledger: Iterable<string>) {
    let project = this.projects.get(projectId)
    if (!project) {
      project = { root, paths: new Map(), directories: new Set(), ledger: new Set(), watches: new Map() }
      this.projects.set(projectId, project)
    }
    if (project.root !== root) return
    if (directories) {
      project.directories = directories
      project.paths.clear()
    }
    for (const [id, files] of paths) project.paths.set(id, files)
    project.ledger = new Set(['.yss/spec-ledger'])
    for (const path of ledger) project.ledger.add(posix.dirname(path))
    this.rearm(projectId, root)
  }

  rearm(projectId: string, root: string) {
    const project = this.projects.get(projectId)
    if (!project || project.root !== root) return
    const desired = new Map<string, Directory>()
    const directory = (name: string) => {
      let filter = desired.get(name)
      if (!filter) desired.set(name, filter = { files: new Map(), bundles: new Set() })
      return filter
    }
    const attach = (path: string, id: string) => {
      if (posix.isAbsolute(path) || path.split('/').includes('..')) return
      const name = posix.basename(path)
      const files = directory(posix.dirname(path)).files
      if (!files.has(name)) files.set(name, new Set())
      files.get(name)!.add(id)
    }
    for (const [id, files] of project.paths) {
      for (const path of files.paths) attach(path, id)
      for (const path of files.bundles) directory(path).bundles.add(id)
    }
    for (const path of project.directories) directory(path).discovery = true
    for (const path of project.ledger) directory(path).ledger = true
    directory(deliveryDirectory).delivery = true
    const base = { projectId, root }
    // Track parents as well: a directory may disappear, or be created with
    // all its children already in place. Never follow a symlink outside root.
    for (const [dir, filter] of desired) {
      if (dir === '.') continue
      if (filter.delivery) attach(dir, '@delivery')
      if (filter.ledger || filter.discovery) attach(dir, '@project')
      for (const ids of filter.files.values()) for (const id of ids) attach(dir, id)
    }
    const close = (dir: string) => {
      const prior = project.watches.get(dir)
      if (prior) { prior.handle.close(); project.watches.delete(dir); this.count-- }
    }
    for (const dir of project.watches.keys()) if (!desired.has(dir)) close(dir)
    for (const [dir, filter] of desired) {
      if (!project.watches.has(dir) && this.count >= 1024) continue
      try {
        const path = dir === '.' ? root : projectFile(root, dir)
        const stat = lstatSync(path)
        if (!stat.isDirectory()) { close(dir); continue }
        const identity = stat.dev + '/' + stat.ino
        const previous = project.watches.get(dir)
        if (previous?.identity === identity) { previous.filter = filter; continue }
        close(dir)
        const handle = watch(path, { persistent: false }, (event, file) => {
          const current = project.watches.get(dir)
          if (current?.handle !== handle) return
          const state = current.filter
          const ids = file ? state.files.get(file) : new Set([...state.files.values()].flatMap(set => [...set]))
          // A production build may add a new hashed script or style before
          // replacing the entry. Observe new assets alongside existing files.
          if (!file || prototypeMime(file) || event === 'rename' && !file.includes('.')) {
            for (const specId of state.bundles) if (!ids?.has(specId)) this.queue({ ...base, specId })
          }
          if (state.delivery && (!file || file.endsWith('.json')) || ids?.has('@delivery'))
            this.queue({ ...base, delivery: true })
          if (state.ledger || ids?.has('@project') || state.discovery && !ids &&
              (!file || /(?:^|-)spec\.md$/i.test(file) || event === 'rename' && !file.includes('.'))) {
            this.queue(base)
          } else if (ids) {
            for (const specId of ids) if (!specId.startsWith('@')) this.queue({ ...base, specId })
          }
        })
        handle.on('error', () => { if (project.watches.get(dir)?.handle === handle) close(dir) })
        project.watches.set(dir, { handle, filter, identity })
        this.count++
      } catch {
        // The timed check also covers missing paths and descriptor limits.
        close(dir)
      }
    }
  }
}
