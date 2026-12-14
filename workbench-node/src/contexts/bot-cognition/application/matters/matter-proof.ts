import { materialVersion } from './matter-materials.js'
import { createHash } from 'node:crypto'
import { open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import type { ChannelMatter, MatterEvidence } from '../../../../protocol/contracts/bot-matter.js'
import { validScope } from './matter-state.js'

type FileRef = { projectId: string; path: string }
type Checkout = { path: string; head?: string | null }
export type Observation = { previous: string; head: string | null }
export type ProofResult = { unavailable: string[]; changed?: string }

export function original(source: string): FileRef {
  const i = source.indexOf(':')
  return { projectId: i > 0 ? source.slice(0, i) : '', path: source.slice(i + 1) }
}

// One inspection per project and referenced artifact per decision. Never read a client-supplied absolute path.
export class ProofReader {
  private roots = new Map<string, Promise<Checkout | null>>()
  private hashes = new Map<string, Promise<string | null>>()

  constructor(private checkout: (id: string) => Promise<Checkout>, private allowed: (ref: FileRef) => boolean) {}

  root(id: string) {
    if (!this.roots.has(id)) this.roots.set(id, this.checkout(id).catch(() => null))
    return this.roots.get(id)!
  }

  private async read(ref: FileRef) {
    if (!validScope(ref.path) || ref.path.endsWith('/') || ref.path.split('/').some(p => /^\.git$/i.test(p)) ||
        !this.allowed(ref)) return null
    const checkout = await this.root(ref.projectId)
    if (!checkout) return null
    const path = join(await realpath(checkout.path), ref.path)
    if (await realpath(path) !== path) return null
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > 128 * 1024 * 1024) return null
      const hash = createHash('sha256')
      for await (const buffer of file.createReadStream({ autoClose: false })) hash.update(buffer)
      const after = await file.stat()
      return after.ctimeMs === stat.ctimeMs && after.size === stat.size ? hash.digest('hex') : null
    } finally {
      await file.close()
    }
  }

  async capture(files: FileRef[]) {
    const result: Record<string, string> = {}
    for (const ref of files) {
      const key = ref.projectId + ':' + ref.path
      if (!this.hashes.has(key)) this.hashes.set(key, this.read(ref).catch(() => null))
      const value = await this.hashes.get(key)
      if (value) result[key] = value
    }
    return result
  }

  async inspect(m: ChannelMatter, e: MatterEvidence, pins: Record<string, Record<string, string>>,
    projects: Set<string>, observed: Map<string, Observation>, invalid: Set<string>) {
    const result: ProofResult = { unavailable: [] }
    if (!e.dependsOn.length) result.unavailable.push('缺少原取证依赖，请补充实测')
    for (const name of e.dependsOn) {
      if (name === 'materials' && !e.projectId && !e.files?.length && e.versions[name] === materialVersion(m)) continue
      if (!m.projectId) { result.unavailable.push(name); continue }
      if (projects.has(name)) {
        const root = await this.root(name)
        observed.set(name, { previous: e.versions[name]!, head: root?.head ?? null })
        const files = e.files?.filter(f => f.projectId === name) ?? []
        if (!root?.head || !files.length) result.unavailable.push(name)
        const current = await this.capture(files)
        for (const f of files) {
          const key = name + ':' + f.path
          if (!current[key] || !pins[e.id]?.[key]) result.unavailable.push(key)
          else if (current[key] !== pins[e.id]?.[key]) result.changed = key
        }
      } else {
        const label = m.verifiedLabels?.findLast(v => v.name === name && v.value === e.versions[name] && v.checkIds.includes(e.checkId))
        if (!label) { result.unavailable.push(name); continue }
        const key = 'label:' + label.at + ':' + name
        const value = (await this.capture([original(label.source)]))[label.source]
        if (!value || value !== pins[key]?.[label.source]) {
          result.unavailable.push(name)
          if (value) invalid.add(key)
        }
      }
    }
    return result
  }
}
