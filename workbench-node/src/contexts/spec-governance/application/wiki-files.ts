import { execFile } from 'node:child_process'
import { lstatSync, type BigIntStats } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { inside, readLocal } from '../../../kernel/app-paths.js'
import { WorkbenchError } from '../../../protocol.js'
import { getRoot, projectFile } from '../infrastructure/workbench.js'

const execGit = promisify(execFile)
const gitLimit = 16 * 1024 * 1024
export const wikiPathKey = (path: string) => path.normalize('NFD').toLowerCase()

export function deniedWikiPath(message = '无法访问此资料路径。') {
  return new WorkbenchError('UNSAFE_PATH', message, 403, { reason: 'unreadable' })
}

export function checkWikiPath(path: string): string {
  if (Buffer.byteLength(path) > 4096 || /[:\\<>"|?*\p{Cc}]/u.test(path) || path.split('/').some(part =>
    !part || part === '.' || part === '..' || ['.git', '.yss'].includes(part.toLowerCase()) ||
    /[ .]$/.test(part) || /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\.|$)/i.test(part))) {
    throw deniedWikiPath()
  }
  return path
}

function marker(path: string, name: string) {
  return lstatSync(join(path, name), { throwIfNoEntry: false })
}

function repositoryOf(root: string) {
  for (let path = root; ; path = dirname(path)) {
    if (marker(path, '.git')) return path
    if (path === dirname(path)) return undefined
  }
}

function sameFile(left: BigIntStats, right: BigIntStats) {
  return left.dev === right.dev && left.ino === right.ino
}

function changed() {
  return new WorkbenchError('CONCURRENT_CHANGE', '资料目录在读取期间发生变化，请重试。', 409)
}

function gitOptions(signal: AbortSignal) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  return { env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
    signal, timeout: 5000, maxBuffer: gitLimit }
}

// Only a committed deletion in this checkout is evidence of removal. A missing
// working copy, sparse checkout, staged change or untracked draft is insufficient.
export async function committedRemovals(root: string, paths: string[], signal: AbortSignal) {
  const removed = new Set<string>()
  if (!paths.length) return removed
  const git = async (args: string[], sources: string[]) => {
    const { stdout } = await execGit('git', ['-C', root, '--literal-pathspecs', ...args, '--', ...sources], gitOptions(signal))
    return stdout.split('\0').filter(Boolean)
  }
  try {
    const tracked = new Set((await git(['ls-files', '--with-tree=HEAD', '-z'], paths)).map(wikiPathKey))
    const candidates = paths.filter(path => !tracked.has(wikiPathKey(path)))
    if (candidates.length) {
      const deleted = await git(['log', '--no-renames', '--diff-filter=D', '--format=', '--name-only', '--relative', '-z', 'HEAD'], candidates)
      for (const path of deleted) removed.add(path)
    }
  } catch { signal.throwIfAborted() } // Keep the source warning when Git cannot confirm the removal.
  return removed
}

async function gitBoundary(root: string, signal: AbortSignal) {
  const repository = repositoryOf(root)
  const top = repository ?? root
  const modules = marker(top, '.gitmodules')
  const paths = new Set<string>()
  if (!repository && !modules) return paths
  const options = gitOptions(signal)
  try {
    if (repository) {
      const { stdout } = await execGit('git', ['-C', top, 'ls-files', '--stage', '-z'], options)
      for (const entry of stdout.split('\0')) {
        if (entry.startsWith('160000 ') && entry.includes('\t')) paths.add(entry.slice(entry.indexOf('\t') + 1))
      }
    }
    if (modules) {
      const file = projectFile(top, '.gitmodules')
      const before = readLocal(file, 8 * 1024 * 1024)
      let output = ''
      try {
        const { stdout } = await execGit('git', ['-C', top, 'config', '--no-includes', '--null',
          '--file', file, '--get-regexp', '^submodule\\..*\\.path$'], options)
        output = stdout
      } catch (cause) {
        if ((cause as { code?: unknown }).code !== 1) throw cause
      }
      if (!readLocal(projectFile(top, '.gitmodules'), 8 * 1024 * 1024).equals(before)) throw changed()
      for (const entry of output.split('\0')) {
        if (entry.includes('\n')) paths.add(entry.slice(entry.indexOf('\n') + 1))
      }
    }
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof WorkbenchError) throw cause
    throw deniedWikiPath('无法核对工程的 Git 子模块范围。')
  }
  const prefix = wikiPathKey(relative(top, root).split(sep).join('/'))
  const blocked = new Set<string>()
  for (const path of paths) {
    const key = wikiPathKey(checkWikiPath(path))
    if (!prefix) blocked.add(key)
    else if (key === prefix || prefix.startsWith(key + '/')) throw deniedWikiPath('资料目录位于独立的子模块内。')
    else if (key.startsWith(prefix + '/')) blocked.add(key.slice(prefix.length + 1))
  }
  return blocked
}

export async function openWikiFiles(rootPath: string, dataDir: string, signal: AbortSignal) {
  const root = getRoot({ rootPath })
  const identity = lstatSync(root, { bigint: true })
  if (inside(dataDir, root)) throw deniedWikiPath()
  const blocked = await gitBoundary(root, signal)

  function assertRoot() {
    signal.throwIfAborted()
    if (getRoot({ rootPath }) !== root || !sameFile(identity, lstatSync(root, { bigint: true }))) throw changed()
  }

  function locate(relativePath: string) {
    signal.throwIfAborted()
    if (!relativePath) return { path: root, info: lstatSync(root, { bigint: true }) }
    const parts = checkWikiPath(relativePath).split('/')
    let parent = root
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index]
      const prefix = parts.slice(0, index + 1).join('/')
      if (blocked.has(wikiPathKey(prefix))) throw deniedWikiPath('资料位于独立的子模块内。')
      parent = join(parent, part)
      if (inside(dataDir, parent)) throw deniedWikiPath()
      const info = lstatSync(parent, { bigint: true })
      if (info.isDirectory() && marker(parent, '.git')) throw deniedWikiPath('资料位于其他工程内。')
      if (index < parts.length - 1 && !info.isDirectory()) throw deniedWikiPath()
    }
    const path = projectFile(root, relativePath)
    return { path, info: lstatSync(path, { bigint: true }) }
  }

  function read(relativePath: string, limit: number) {
    assertRoot()
    const { path, info } = locate(relativePath)
    if (!info.isFile()) throw deniedWikiPath('目标不是可打开的普通文件。')
    const bytes = readLocal(path, limit, { expected: info })
    const after = locate(relativePath).info
    assertRoot()
    if (!sameFile(info, after) || info.ctimeNs !== after.ctimeNs || info.size !== after.size) throw changed()
    return { bytes, modifiedAt: info.mtimeMs >= 0n ? info.mtime.toISOString() : null }
  }

  assertRoot()
  return { locate, read, assertRoot }
}
