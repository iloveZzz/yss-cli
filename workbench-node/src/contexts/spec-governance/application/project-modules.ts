import { opendirSync } from 'node:fs'
import { posix } from 'node:path'
import yaml from 'js-yaml'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'

type MapOf = Record<string, unknown>
type Package = { path: string; directory: string; doc: MapOf; catalog: string }
type Resolution = { target?: string; issue?: string }

function object(value: unknown): value is MapOf {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function targetOf(doc: MapOf, subpath: string) {
  const field = doc.exports
  let value: unknown = field
  let capture = ''
  if (field === undefined) {
    if (subpath !== '.') return subpath
    const entries = new Set([doc.browser, doc.module, doc.main].filter(x => x !== undefined))
    if (!entries.size) return './index'
    if (entries.size !== 1) return
    value = [...entries][0]
  } else if (object(field) && Object.keys(field).some(k => k.startsWith('.'))) {
    if (Object.hasOwn(field, subpath)) value = field[subpath]
    else {
      const keys = Object.keys(field).filter(k => k.endsWith('/*') && subpath.startsWith(k.slice(0, -1)))
      if (keys.length !== 1) return
      value = field[keys[0]]
      capture = subpath.slice(keys[0].length - 1)
    }
  } else if (subpath !== '.') return
  // Conditional exports, platform fallbacks and arrays may select different code.
  if (object(value)) {
    const options = new Set(Object.entries(value).filter(([k]) => k !== 'types').map(([, v]) => v))
    if (options.size !== 1) return
    value = [...options][0]
  }
  if (typeof value !== 'string' || !value || value.startsWith('/') || value.split('/').includes('..') ||
      field !== undefined && !value.startsWith('./') || capture && !value.includes('*')) return
  return value.replace('*', () => capture)
}

// This is an inventory, never a new measurement. Resolving a missing input
// only identifies a gap. Every file still needs its original per-AC stamp.
export function projectModules(root: string, safe: (path: string) => boolean) {
  const lists = new Map<string, string[]>()
  const metadata = new Map<string, MapOf | undefined>()
  const members = new Map<string, Package[]>()
  let entries = 8192, bytes = 2 * 1024 * 1024
  let catalog: 'pending' | 'unknown' | 'ready' = 'pending'

  function matching(pattern: string, interpolatedSuffix?: string) {
    const key = JSON.stringify([pattern, interpolatedSuffix])
    if (lists.has(key)) return lists.get(key)!
    if (lists.size >= 128 || !safe(pattern.replaceAll('*', 'x')) ||
        /[\\[\]{}?!()$]/.test(pattern) || pattern.length > 256) throw new RangeError()
    const parts = pattern.split('/')
    const first = parts.findIndex(p => p.includes('*'))
    if (first < 0) return [pattern]
    const prefix = parts.slice(0, first).join('/')
    const matches: string[] = []
    function list(name: string, level: number) {
      if (level > 12 || entries <= 0) throw new RangeError()
      const dir = opendirSync(name ? projectFile(root, name) : root)
      try {
        for (let f = dir.readSync(); f; f = dir.readSync()) {
          if (--entries < 0) throw new RangeError()
          const path = name ? name + '/' + f.name : f.name
          if (f.name.startsWith('.') || f.name === 'node_modules') {
            // Unlike a Vite glob, an interpolated esbuild import can
            // include hidden paths and nested packages. Never enter them.
            if (interpolatedSuffix && (!f.isFile() || f.name.endsWith(interpolatedSuffix))) throw new RangeError()
            continue
          }
          const below = parts.includes('**') || first + level + 1 < parts.length
          if (f.isDirectory()) {
            if (below) {
              if (!safe(path)) throw new RangeError()
              list(path, level + 1)
            }
          } else if (f.isSymbolicLink() && below || posix.matchesGlob(path, pattern)) {
            if (!f.isFile() || !safe(path) || matches.length >= 128) throw new RangeError()
            matches.push(path)
          }
        }
      } finally { dir.closeSync() }
    }
    list(prefix, 0)
    matches.sort()
    lists.set(key, matches)
    return matches
  }

  function globs(path: string, patterns: string[], interpolatedSuffix?: string) {
    const files = new Set<string>()
    const excluded = new Set<string>()
    for (const source of patterns) {
      const negate = source.startsWith('!')
      const part = negate ? source.slice(1) : source
      const absolute = part.startsWith('@/') ? 'src/' + part.slice(2)
        : part.startsWith('/') ? part.slice(1)
        : /^\.{1,2}\//.test(part) ? posix.join(posix.dirname(path), part) : ''
      if (!absolute || absolute.startsWith('*') || absolute.includes('***')) throw new RangeError()
      const group = /^(.*\.)\{([a-zA-Z0-9]+(?:,[a-zA-Z0-9]+){1,15})\}$/.exec(absolute)
      const alternatives = group ? group[2].split(',').map(ext => group[1] + ext) : [absolute]
      for (const pattern of alternatives)
        for (const f of matching(pattern, interpolatedSuffix)) (negate ? excluded : files).add(f)
    }
    for (const f of excluded) files.delete(f)
    if (!files.size) throw new RangeError()
    return files
  }

  function read(path: string) {
    if (metadata.has(path)) return metadata.get(path)
    if (!safe(path) || metadata.size >= 128 || bytes <= 0) throw new RangeError()
    let doc: MapOf | undefined
    try {
      const data = readLocal(projectFile(root, path), Math.min(bytes, 256 * 1024))
      bytes -= data.length
      const body = new TextDecoder('utf-8', { fatal: true }).decode(data)
      const dataObject: unknown = path.endsWith('.yaml') ? yaml.load(body, { schema: yaml.JSON_SCHEMA }) : JSON.parse(body)
      if (!object(dataObject)) throw new RangeError()
      doc = dataObject
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      doc = undefined
    }
    metadata.set(path, doc)
    return doc
  }

  function discover() {
    if (catalog !== 'pending') return
    catalog = 'unknown'
    const npm = read('package.json')?.workspaces
    if (object(npm) && !Array.isArray(npm.packages)) throw new RangeError()
    const pnpm = read('pnpm-workspace.yaml')?.packages
    const sets: [string, unknown][] = [['package.json', object(npm) ? npm.packages : npm], ['pnpm-workspace.yaml', pnpm]]
    for (const [source, patterns] of sets) {
      if (patterns === undefined) continue
      if (!Array.isArray(patterns) || patterns.length > 64) throw new RangeError()
      const paths = new Set<string>(), excluded = new Set<string>()
      for (const p of patterns) {
        if (typeof p !== 'string') throw new RangeError()
        const pattern = p.replace(/^!/, '').replace(/^\.\//, '').replace(/\/$/, '')
        if (!pattern || pattern.startsWith('*') || pattern.includes('***')) throw new RangeError()
        for (const path of matching(pattern + '/package.json')) (p.startsWith('!') ? excluded : paths).add(path)
      }
      for (const path of paths) {
        if (excluded.has(path)) continue
        const doc = read(path)
        if (!doc || typeof doc.name !== 'string') throw new RangeError()
        const list = members.get(doc.name) ?? []
        list.push({ path, directory: posix.dirname(path), doc, catalog: source })
        members.set(doc.name, list)
      }
    }
    catalog = 'ready'
  }


  function dependency(doc: MapOf | undefined, pkg: string) {
    let result: 'external' | 'local' | undefined
    for (const group of ['dependencies', 'peerDependencies', 'devDependencies', 'optionalDependencies']) {
      const deps = doc?.[group]
      if (!object(deps) || !Object.hasOwn(deps, pkg)) continue
      const version = deps[pkg]
      if (typeof version !== 'string' || /^(?:workspace:|file:|link:|portal:|\.{0,2}\/)/i.test(version.trim())) return 'local'
      result = 'external'
    }
    return result
  }
  function workspace(name: string, pkg: string, files: Set<string>, importer: string): Resolution {
    const uncertain = { issue: '工作区包无法唯一定位，请核对构建记录 · ' + pkg }
    try {
      discover()
      if (catalog !== 'ready') return uncertain
      const declared = members.get(pkg) ?? []
      const membersOfFile = [...members.values()].flat().filter(m => importer.startsWith(m.directory + '/'))
      const owner = membersOfFile.sort((a, b) => b.directory.length - a.directory.length)[0]
      if (owner && (!files.has(owner.path) || !files.has(owner.catalog))) return { issue: '漏列工作区包依据 · ' + owner.path }
      const version = dependency(owner?.doc, pkg) ?? dependency(read('package.json'), pkg)
      if (!declared.length) {
        if (version === 'local') return uncertain
        if (!version && (owner || files.has('package.json'))) return { issue: '模块引用无法定位，请核对工程配置 · ' + importer }
        return {}
      }
      if (new Set(declared.map(d => d.path)).size !== 1) return uncertain
      const { doc, directory, path } = declared[0]
      for (const f of [...declared.map(d => d.catalog), path])
        if (!files.has(f)) return { issue: '漏列工作区包依据 · ' + f }
      const sub = '.' + name.slice(pkg.length)
      if (sub.split('/').includes('..')) return uncertain
      const value = targetOf(doc, sub)
      if (!value) return uncertain
      const target = posix.join(directory, value)
      if (!target.startsWith(directory + '/') || !safe(target)) return uncertain
      return { target }
    } catch { return uncertain }
  }
  return { globs, workspace }
}
