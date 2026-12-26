import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { lstatSync, readdirSync, mkdtempSync, renameSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { z } from 'zod'
import { acquireDirectoryLock, dataDirectory, missing, publishPrivateFile, readLocal } from '../../kernel/app-paths.js'
import { digest, sha256, WorkbenchError } from '../../protocol.js'
import { component, compare, driverPath, envelope, invalid, unpackManifest, verifyFiles, version,
  type Component, type Envelope, type Manifest, type Trust } from './packages.js'

const release = z.object({
  id: component, version, folder: z.string().regex(/^pkg-[0-9a-f]{32}$/),
  receipt: envelope, bytes: z.int().positive(), current: z.array(digest), previous: z.array(digest),
})
const schema = z.object({ schema: z.literal(1), releases: z.array(release) })
export type Release = z.infer<typeof release>
export type Candidate = { manifest: Manifest, raw: Envelope, dir: string, bytes: number }
const corrupt = () => new WorkbenchError('RECOVERY_REQUIRED', '共享扩展记录无法核对。已保留文件，请检查本机扩展目录。', 409)

export class ExtensionRepository {
  readonly root: string
  private readonly file: string

  constructor(readonly workspace: string, readonly trust: Trust) {
    // A locally signed candidate must never replace or execute packages belonging
    // to a different publisher, even if their semantic versions coincide.
    const publisher = trust.key ? sha256(trust.key.export({ type: 'spki', format: 'der' })) : 'unconfigured'
    this.root = join(homedir(), 'Library', 'Application Support', 'com.ysstech.yss-workbench-extensions', publisher)
    this.file = join(this.root, 'installations.json')
  }

  path(item: Release) {
    return join(this.root, item.folder)
  }

  private checkRoot(create: boolean) {
    if (dataDirectory(this.root, create) !== this.root || (lstatSync(this.root).mode & 0o077)) throw corrupt()
  }

  // A staging lease survives navigation and excludes other installers. A
  // crashed process releases its flock; cleanup requires its private receipt.
  stage() {
    this.checkRoot(true)
    const path = mkdtempSync(join(this.root, '.stage-'))
    const lock = acquireDirectoryLock(path)
    try {
      publishPrivateFile(join(path, 'owner'), path)
      return { path, dispose: async () => {
        try { lock.assertHeld(); await rm(path, { recursive: true, force: true }) }
        finally { lock.close() }
      } }
    } catch (error) {
      lock.close()
      throw error
    }
  }

  async recover() {
    try { this.checkRoot(false) } catch { return }
    for (const name of readdirSync(this.root)) {
      if (!/^\.stage-[a-zA-Z0-9]{6}$/.test(name)) continue
      const path = join(this.root, name)
      try {
        if (!lstatSync(path).isDirectory() || readLocal(join(path, 'owner'), 8192, { privateFile: true }).toString() !== path)
          continue
        const lock = acquireDirectoryLock(path)
        try {
          lock.assertHeld()
          await rm(path, { recursive: true, force: true })
        } finally { lock.close() }
      } catch { /* Live lease or unconfirmed ownership. */ }
    }
  }

  read(): Release[] {
    try {
      this.checkRoot(false)
      const file = readLocal(this.file, 4 * 1024 * 1024, { privateFile: true })
      const { releases } = schema.parse(JSON.parse(file.toString()))
      const keys = new Set<string>()
      for (const item of releases) {
        const ids = [item.folder, item.id + '-' + item.version,
          ...item.current.map(w => item.id + ':active:' + w),
          ...item.previous.map(w => item.id + ':previous:' + w)]
        for (const id of ids) {
          if (keys.has(id)) throw corrupt()
          keys.add(id)
        }
      }
      return releases
    } catch (err) {
      if (missing(err)) {
        try {
          if (readdirSync(this.root).some(name => name.startsWith('pkg-'))) throw corrupt()
        } catch (cause) { if (!missing(cause)) throw cause }
        return []
      }
      throw corrupt()
    }
  }

  manifest(item: Release) {
    const meta = unpackManifest(item.receipt, this.trust)
    if (meta.id !== item.id || meta.version !== item.version) throw corrupt()
    return meta
  }

  newest(items: Release[], id: Component) {
    return items.filter(item => {
      if (item.id !== id) return false
      try {
        this.manifest(item)
        return lstatSync(this.path(item)).isDirectory()
      } catch { return false }
    }).sort((a, b) => compare(b.version, a.version))[0]
  }

  async exclusive<T>(signal: AbortSignal, operation: (items: Release[], check: () => void) => Promise<T>) {
    this.checkRoot(true)
    const deadline = Date.now() + 120000
    for (;;) {
      signal.throwIfAborted()
      let lock
      try { lock = acquireDirectoryLock(this.root) } catch (err) {
        if (!(err instanceof WorkbenchError && err.code === 'LOCKED')) throw err
        if (Date.now() >= deadline) throw invalid('其他工作台正在处理共享扩展，请稍后重试。')
        await delay(150, undefined, { signal })
        continue
      }
      try {
        const entries = this.read()
        // Create the registry before the first move. A crash between rename and
        // publishing a receipt must not block the next installation.
        if (!entries.length) this.save([])
        return await operation(entries, lock.assertHeld)
      } finally { lock.close() }
    }
  }

  private save(releases: Release[]) {
    const body = JSON.stringify({ schema: 1, releases })
    if (Buffer.byteLength(body) > 4 * 1024 * 1024) throw invalid('共享安装记录已达容量上限。')
    publishPrivateFile(this.file, body)
  }

  // The release is durable before switching the process. If the switch is interrupted,
  // the old association is still authoritative and a later install can reuse the files.
  async add(items: Release[], candidate: Candidate, repair?: Release) {
    const { manifest, raw, dir, bytes } = candidate
    const item: Release = {
      id: manifest.id, version: manifest.version, receipt: raw, bytes,
      folder: 'pkg-' + randomBytes(16).toString('hex'),
      current: repair?.current ?? [], previous: repair?.previous ?? [],
    }
    renameSync(dir, this.path(item))
    // Keep damaged files untouched. Only a verified, identical release can
    // replace the association. Other processes may still hold the original.
    if (repair) items.splice(items.indexOf(repair), 1, item)
    else items.push(item)
    this.save(items)
    return item
  }

  bind(items: Release[], id: Component, target: Release | undefined, old: Release | undefined) {
    for (const item of items) {
      if (item.id !== id) continue
      item.current = item.current.filter(key => key !== this.workspace)
      item.previous = item.previous.filter(key => key !== this.workspace)
    }
    if (target) {
      target.current.push(this.workspace)
      if (old && old !== target && items.includes(old)) old.previous.push(this.workspace)
    }
    this.save(items)
  }

  // Never infer ownership from a pathname or from the list of *running* workbenches.
  async collect(items: Release[], id: Component, signal: AbortSignal, check: () => void) {
    for (const item of items.slice()) {
      if (item.id !== id || item.previous.length || item.current.length) continue
      const path = this.path(item)
      try {
        const meta = this.manifest(item)
        await verifyFiles(path, meta, signal, false)
        if (id === 'cua-driver') {
          try {
            await promisify(execFile)('/usr/sbin/lsof', ['-t', driverPath(path)], { timeout: 5000 })
            continue
          } catch (err) {
            const result = err as { code?: number, stderr?: string }
            if (result.code !== 1 || result.stderr) continue
          }
        }
        check()
        const staging = this.stage()
        try {
          renameSync(path, join(staging.path, 'retired'))
          items.splice(items.indexOf(item), 1)
          this.save(items)
        } finally { await staging.dispose() }
      } catch {
        // Unknown identity, modified contents or an in-use file: retain it.
        continue
      }
    }
  }
}
