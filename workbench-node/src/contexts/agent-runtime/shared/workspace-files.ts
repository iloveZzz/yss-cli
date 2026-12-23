import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readdirSync, readSync, realpathSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { boundary, textCost } from './context-page.js'
import { dirname, join, resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { inside, isProtectedFileName, missing, normalizeRelativePath } from '../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'

export const MAX_EDIT_FILE_BYTES = 512 * 1024

export function createEditQueue() {
  // Pi can issue multiple exact replacements in one model response. Hold the
  // per-file slot through approval, persistence/rollback and ledger update.
  // Never queue a whole-file write onto a newer base.
  const editTails = new Map<string, Promise<void>>()
  return async function serializeEdit<T>(path: unknown, invoke: () => Promise<T>): Promise<T> {
    let key: string
    try { key = normalizeRelativePath(path) }
    catch { return invoke() } // Preserve the normal path denial and boundary audit.
    const previous = editTails.get(key)
    let release!: () => void
    const slot = new Promise<void>(resolve => { release = resolve })
    editTails.set(key, slot)
    try {
      if (previous) await previous
      return await invoke()
    } finally {
      release()
      if (editTails.get(key) === slot) editTails.delete(key)
    }
  }
}

export function resolveWorkspaceTarget(realRoot: string, relPath: string, directory = false): { absPath: string, realParent: string } {
  const segments = relPath.split('/')
  let current = realRoot
  for (let i = 0; i < segments.length; i += 1) {
    const next = join(current, segments[i])
    try {
      const st = lstatSync(next)
      if (st.isSymbolicLink()) throw new WorkbenchError('UNSAFE_PATH', `禁止经过符号链接访问：${relPath}`)
      if ((directory || i < segments.length - 1) && !st.isDirectory()) {
        throw new WorkbenchError('UNSAFE_PATH', `父路径不是目录：${relPath}`)
      }
      if (!directory && i === segments.length - 1 && !st.isFile()) {
        throw new WorkbenchError('UNSAFE_PATH', `目标不是普通文件：${relPath}`)
      }
      current = realpathSync(next)
      if (!inside(realRoot, current)) {
        throw new WorkbenchError('UNSAFE_PATH', `路径越出工作区边界：${relPath}`)
      }
    } catch (error) {
      if (!missing(error)) throw error
      for (let j = i; j < segments.length - 1; j += 1) {
        current = join(current, segments[j])
      }
      const absPath = resolve(realRoot, relPath)
      if (!inside(realRoot, absPath) || absPath === realRoot) {
        throw new WorkbenchError('UNSAFE_PATH', `路径越出工作区边界：${relPath}`)
      }
      return { absPath, realParent: dirname(absPath) }
    }
  }
  const absPath = resolve(realRoot, relPath)
  if (!inside(realRoot, absPath) || absPath === realRoot) {
    throw new WorkbenchError('UNSAFE_PATH', `路径越出工作区边界：${relPath}`)
  }
  return { absPath, realParent: dirname(absPath) }
}

type PathFilter = (path: string) => boolean

export interface HomeFileScope {
  project: string
  mayDescend: PathFilter
  lineLimit?: number
}

// Suggest only direct, readable entries. Never search another member or expand a
// denied subtree to recover from a misspelled path.
function nearbyEntries(root: string, dir: string, allowRead: PathFilter): string[] | undefined {
  if (dir !== '.' && !allowRead(dir)) return
  const names: string[] = []
  try {
    const stream = opendirSync(dir === '.' ? root : resolveWorkspaceTarget(root, dir, true).absPath)
    try {
      for (let i = 0; i < 80 && names.length < 10; i++) {
        const item = stream.readSync()
        if (!item) return names.sort()
        if ((!item.isDirectory() && !item.isFile()) || item.name.startsWith('.') ||
            item.name === 'node_modules' || isProtectedFileName(item.name)) continue
        const path = dir === '.' ? item.name : dir + '/' + item.name
        if (allowRead(path)) names.push(item.name + (item.isDirectory() ? '/' : ''))
      }
    } finally {
      stream.closeSync()
    }
  } catch { return } // A failed or truncated scan must not imply an empty directory.
  return names.length ? names.sort() : undefined
}

export function homePathHint(root: string, raw: unknown, allowRead: PathFilter,
  scope: HomeFileScope, action: 'list' | 'read') {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim() === '.') return
  const path = normalizeRelativePath(raw)
  if (path.split('/').includes('node_modules') || !scope.mayDescend(path))
    throw new WorkbenchError('FORBIDDEN', '该路径不在本轮可查阅范围内。', 403)
  let parent = dirname(path)
  if (parent !== '.') resolveWorkspaceTarget(root, parent, true)
  const next = (op: string, rel: string) =>
    '请在 project=' + scope.project + ' 用 ' + op + ' 查看 ' + JSON.stringify(rel) + '。'
  let entry
  try {
    entry = lstatSync(join(root, path), { throwIfNoEntry: false })
  } catch {
    throw new WorkbenchError('NOT_READY', '无法核对路径，请检查读取权限。', 503)
  }
  if (entry?.isDirectory()) {
    if (action === 'read') throw new WorkbenchError('INVALID_INPUT', '目标是目录。' + next('list', path), 400)
    return
  }
  if (!allowRead(path)) throw new WorkbenchError('FORBIDDEN', '路径不在本轮允许读取范围内。', 403)
  if (!entry) {
    while (parent !== '.' && !lstatSync(join(root, parent), { throwIfNoEntry: false })) parent = dirname(parent)
    const entries = nearbyEntries(root, parent, allowRead)
    const hint = entries?.length === 0
      ? 'project=' + scope.project + ' 的 ' + JSON.stringify(parent) + ' 下没有可见的非隐藏条目，请核对资料所属工程。'
      : next('list', parent) + (entries ? '可见条目示例 ' + JSON.stringify(entries) : '')
    if (action === 'read') throw new WorkbenchError('NOT_FOUND', '未找到文件 ' + JSON.stringify(path) + '。' + hint, 404)
    return '未找到目录 ' + JSON.stringify(path) + '。' + hint
  }
  if (action === 'list' && entry.isFile()) return '匹配到普通文件。' + next('read', path)
  // Links and special files still go through the normal safety checks.
}

export function listAllowedFiles(realRoot: string, raw: unknown, allowRead: PathFilter,
  search?: { mayDescend: PathFilter, signal: AbortSignal }, mayDescend = search?.mayDescend) {
  const base = typeof raw === 'string' && raw.trim() && raw.trim() !== '.' ? normalizeRelativePath(raw) : ''
  const files: string[] = []
  const limit = search ? 500 : 200
  let skipped = 0
  let truncated = false
  let remaining = 12000
  const walk = (prefix: string) => {
    search?.signal.throwIfAborted()
    let entries
    try {
      const dir = prefix ? resolveWorkspaceTarget(realRoot, prefix, true).absPath : realRoot
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      if (prefix === base) {
        if (error instanceof WorkbenchError) throw error
        throw new WorkbenchError('NOT_FOUND', `目录不存在或无法读取：${base || '.'}`, 404)
      }
      skipped++
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (truncated || files.length >= limit || (search && --remaining < 0)) {
        truncated = true
        break
      }
      if (entry.isSymbolicLink() || isProtectedFileName(entry.name) || entry.name === 'node_modules') continue
      const path = prefix ? prefix + '/' + entry.name : entry.name
      if (entry.isDirectory()) {
        if (!mayDescend || mayDescend(path)) walk(path)
      } else if (entry.isFile() && allowRead(path)) files.push(path)
    }
  }
  if (base && mayDescend && (!mayDescend(base) || base.split('/').includes('node_modules')))
    throw new WorkbenchError('FORBIDDEN', '请在本轮允许读取的目录中查询。', 403)
  if (search && base) {
    // Validate all components before inspecting a directly specified file.
    const parent = dirname(base)
    if (parent !== '.') resolveWorkspaceTarget(realRoot, parent, true)
    if (lstatSync(join(realRoot, base), { throwIfNoEntry: false })?.isFile()) {
      if (!allowRead(base)) throw new WorkbenchError('FORBIDDEN', '文件不在允许读取范围内。', 403)
      return { files: [base], skipped, truncated }
    }
  }
  walk(base)
  return { files, skipped, truncated }
}

// Shared bounded reader for file evidence. No read-for-edit receipt is issued.
export function workspaceSampler(realRoot: string, allowRead: PathFilter) {
  let bytesLeft = 16 * 1024 * 1024
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const buffer = Buffer.allocUnsafe(MAX_EDIT_FILE_BYTES)
  return (file: string) => {
    try {
      if (normalizeRelativePath(file) !== file || !allowRead(file)) return null
      const { absPath } = resolveWorkspaceTarget(realRoot, file)
      const fd = openSync(absPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = fstatSync(fd)
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > buffer.length) return null
        if (stat.size > bytesLeft) return undefined
        bytesLeft -= stat.size
        const size = readSync(fd, buffer, 0, stat.size, 0)
        const bytes = buffer.subarray(0, size)
        if (size !== stat.size || bytes.includes(0)) return null
        const text = decoder.decode(bytes)
        const after = fstatSync(fd)
        if (stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs || stat.size !== after.size) return null
        return { text, bytes }
      } finally {
        closeSync(fd)
      }
    } catch {
      return null
    }
  }
}

export type FileLocation = { path: string; digest: string; offset: number }
export function locationId() { return 'loc_' + randomBytes(12).toString('hex') }

// A search excerpt is never a full-file read receipt and cannot authorize an edit.
export async function searchWorkspaceFiles(root: string, path: string | undefined, query: string,
  allowRead: PathFilter, mayDescend: PathFilter, signal: AbortSignal, returned?: Map<string, string>,
  allocate?: (requested: number) => number, locations?: Map<string, FileLocation>) {
  if (!query.trim() || /[\r\n\0]/.test(query) || query.length > 256 || /[\uD800-\uDFFF]/u.test(query))
    throw new WorkbenchError('INVALID_INPUT', '请提供最多 256 字符的非空单行 query。', 400)
  const realRoot = realpathSync(root)
  const listing = listAllowedFiles(realRoot, path, allowRead, { mayDescend, signal })
  type Match = { path: string, line: number, excerpt: string, locationRef?: string }
  const versions = new Map<string, string>()
  const byRank: { match: Match; offset: number }[][] = [[], [], []]
  let { skipped, truncated: scanTruncated } = listing
  let scanned = 0
  let omittedLines = false
  const sample = workspaceSampler(realRoot, allowRead)
  for (const [index, file] of listing.files.entries()) {
    if (index % 8 === 0) await setImmediate()
    signal.throwIfAborted()
    const result = sample(file)
    if (result === undefined) { scanTruncated = true; break }
    if (!result) { skipped++; continue }
    const { text } = result
    scanned++
    if (!text.includes(query)) continue
    if (returned || locations) versions.set(file, sha256(result.bytes))
    let hits = 0
    let line = 1
    let start = 0
    for (const separator of text.matchAll(/\r\n?|\n|$/g)) {
      const body = text.slice(start, separator.index)
      const at = body.indexOf(query)
      if (at >= 0) {
        if (hits === byRank.length) { omittedLines = true; break }
        const from = boundary(body, Math.max(0, at - 60))
        const end = boundary(body, Math.min(body.length, at + query.length + 100))
        const excerpt = (from ? '…' : '') + body.slice(from, end) + (end < body.length ? '…' : '')
        byRank[hits++].push({ match: { path: file, line, excerpt }, offset: start + at })
      }
      start = separator.index + separator[0].length
      line++
    }
  }
  // Give each matching file one excerpt before spending the budget on additional lines.
  const matches: Match[] = []
  const candidates = byRank.flat()
  const matchedFiles = byRank[0].length
  const encode = () => {
    const omittedFiles = matchedFiles - new Set(matches.map(match => match.path)).size
    return JSON.stringify({ scanned, skipped, matchedFiles, omittedFiles, scanTruncated,
      truncated: scanTruncated || omittedLines || skipped > 0, matches,
      ...(scanTruncated || omittedLines || skipped ? { hint: '结果不完整。请缩小目录或关键词，按需用 read 读取目标文件。' } : {}) })
  }
  const requested = Math.min(12_000, candidates.slice(0, 40).reduce((cost, { match }) =>
    cost + textCost(JSON.stringify(match)) + (locations ? 56 : 1), textCost(encode()) + 80))
  const limit = allocate?.(requested) ?? requested
  // Keep records whole, including escaping of nested JSON in MCP text.
  let left = limit - textCost(encode()) - 64
  const pending = new Map<string, FileLocation>()
  for (const { match, offset } of candidates) {
    if (matches.length === 40) { omittedLines = true; break }
    if (locations) match.locationRef = locationId()
    const length = textCost(JSON.stringify(match)) + 1
    if (length > left) { omittedLines = true; continue }
    left -= length
    matches.push(match)
    if (match.locationRef) pending.set(match.locationRef, { path: match.path, digest: versions.get(match.path)!, offset })
  }
  const output = encode()
  if (textCost(output) > limit) throw new WorkbenchError('BUDGET_EXHAUSTED', '无法容纳搜索回执，结果不完整。请先整理上下文。', 409)
  if (returned) for (const match of matches) returned.set(match.path, versions.get(match.path)!)
  if (locations) for (const [ref, hit] of pending) locations.set(ref, hit)
  return output
}
