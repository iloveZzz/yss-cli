import { createHash } from 'node:crypto'
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { gitBytes } from '../../../kernel/runtime/git-exec.js'
import { missing, projectFile, readLocal } from '../../../kernel/app-paths.js'
import { sha256 } from '../../../protocol.js'
import { getRoot, type Workbench } from '../infrastructure/workbench.js'

type Version = { commit: string; workingTreeDigest: string }
type InputDigest = { legacy: string; portable: string }
const maxFileBytes = 16 * 1024 * 1024
const noChanges = sha256('')
const decodeNames = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const reportResultLimit = 4 * 1024 * 1024

function relativeParts(path: string) {
  const parts = path.split('/')
  if (path.includes('\\') || path.includes(':') || /[\u0000-\u001f\u007f]/u.test(path) ||
    parts.some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) throw new Error('无效的工程相对路径。')
  return parts
}

function rootIdentity(root: string) {
  const info = lstatSync(root, { bigint: true })
  if (!info.isDirectory()) throw new Error('工程位置无法核对。')
  return info
}

function sameRoot(root: string, previous: ReturnType<typeof rootIdentity>) {
  const current = rootIdentity(root)
  if (current.dev !== previous.dev || current.ino !== previous.ino) throw new Error('工程目录在读取期间变化。')
}

async function currentVersion(root: string, signal: AbortSignal): Promise<Version> {
  const identity = rootIdentity(root)
  const head = ['rev-parse', '--verify', 'HEAD']
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD', '--']
  const others = ['ls-files', '--others', '--exclude-standard', '-z']
  const read = () => Promise.all([gitBytes(root, head, signal), gitBytes(root, diff, signal), gitBytes(root, others, signal)])
  const [headText, patch, names] = await read()
  const commit = headText.toString('ascii').trim()
  if (!/^[a-f0-9]{40,64}$/.test(commit)) throw new Error('工程提交无法核对。')
  const contents = createHash('sha256').update(patch)
  for (const name of decodeNames.decode(names).split('\0').filter(Boolean)) {
    signal.throwIfAborted()
    const nested = name.endsWith('/')
    const reference = nested ? name.slice(0, -1) : name
    relativeParts(reference)
    const path = projectFile(root, reference)
    const digest = nested ? sha256('nested git worktree') : sha256(readLocal(path, maxFileBytes))
    const length = Buffer.alloc(8)
    length.writeBigUInt64BE(BigInt(Buffer.byteLength(name)))
    contents.update(length).update(name).update(digest)
  }
  const after = await read()
  if (!headText.equals(after[0]) || !patch.equals(after[1]) || !names.equals(after[2])) throw new Error('读取期间工程版本变化。')
  sameRoot(root, identity)
  return { commit, workingTreeDigest: contents.digest('hex') }
}

function sourceEntry(root: string, relative: string) {
  let path = root
  const parts = relativeParts(relative)
  for (const part of parts) {
    if (['.yss', 'node_modules'].includes(part)) throw new Error('工程输入范围无法核对。')
    path = join(path, part)
    try {
      if (lstatSync(path).isSymbolicLink()) throw new Error('工程输入的路径发生变化。')
    } catch (cause) {
      if (missing(cause)) return
      throw cause
    }
  }
  return projectFile(root, relative)
}

function inputDigest(root: string, paths: string[], signal: AbortSignal): InputDigest {
  if (!paths.length || paths.length > 128) throw new Error('工程输入范围无法核对。')
  const identity = rootIdentity(root)
  const entries = new Map<string, [number, [string, number] | null]>()
  const pending = paths.slice()
  let bytes = 0
  while (pending.length) {
    signal.throwIfAborted()
    const relative = pending.pop()!
    if (entries.has(relative)) continue
    if (entries.size >= 4096) throw new Error('工程输入过多。')
    const path = sourceEntry(root, relative)
    if (!path) {
      entries.set(relative, [0, null])
      continue
    }
    const info = lstatSync(path, { bigint: true })
    if (info.isDirectory()) {
      const children = readdirSync(path)
      if (pending.length + entries.size + children.length >= 4096) throw new Error('工程输入过多。')
      for (const child of children) pending.push(relative + '/' + child)
      entries.set(relative, [1, null])
    } else if (info.isFile()) {
      const contents = readLocal(path, maxFileBytes, { expected: info })
      bytes += contents.length
      if (bytes > 128 * 1024 * 1024) throw new Error('工程输入过大。')
      const mode = Number(info.mode & 0o777n)
      entries.set(relative, [2, [sha256(contents), mode]])
    } else throw new Error('工程输入含不可核实的文件类型。')
  }
  sameRoot(root, identity)
  // Match the legacy archive's UTF-8 map ordering, including numeric path names.
  const serialized = '{' + [...entries].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    .map(([path, entry]) => JSON.stringify(path) + ':' + JSON.stringify(entry)).join(',') + '}'
  return {
    legacy: sha256('[' + JSON.stringify(root) + ',' + serialized + ']'),
    portable: sha256('["lifecycle-inputs-v2",' + serialized + ']'),
  }
}

export function matchesArchiveVersion(reported: { commit?: string | null; workingTreeDigest?: string | null }, actual?: Version) {
  return !!reported.commit && actual?.commit === reported.commit &&
    actual.workingTreeDigest === (reported.workingTreeDigest ?? noChanges)
}

export class ArchivedObservations {
  private readonly versions = new Map<string, Promise<Version | undefined>>()
  private readonly inputs = new Map<string, InputDigest | undefined>()

  constructor(private readonly workbench: Workbench, private readonly signal: AbortSignal) {}

  private projectRoot(project: string) {
    const record = this.workbench.project(project)
    if (record.active !== true) throw new Error('工程访问受限。')
    return getRoot(record)
  }

  projectAvailable(project: string) {
    try { this.projectRoot(project); return true }
    catch { return false }
  }

  async version(project: string) {
    try {
      const root = this.projectRoot(project)
      let value = this.versions.get(root)
      if (!value) {
        value = currentVersion(root, this.signal)
        this.versions.set(root, value)
      }
      return await value
    } catch {
      this.signal.throwIfAborted()
      return undefined
    }
  }

  scope(project: string, paths: string[]) {
    const key = JSON.stringify([project, paths])
    if (!this.inputs.has(key)) {
      try { this.inputs.set(key, inputDigest(this.projectRoot(project), paths, this.signal)) }
      catch {
        this.signal.throwIfAborted()
        this.inputs.set(key, undefined)
      }
    }
    return this.inputs.get(key)
  }

  hasResultFile(project: string, reference: string) {
    try { return readLocal(projectFile(this.projectRoot(project), reference), reportResultLimit).length > 0 }
    catch { return false }
  }
}
