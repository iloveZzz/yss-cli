import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync,
  realpathSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { WorkbenchError } from '../protocol.js'

const require = createRequire(import.meta.url)
const noFollow = constants.O_NOFOLLOW ?? 0
const nonblock = constants.O_NONBLOCK ?? 0
const lockMagic = Buffer.from('yss.lock/1\n')

export function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

export function inside(parent: string, child: string): boolean {
  const move = relative(parent, child)
  return move === '' || (move !== '..' && !move.startsWith('..' + sep) && !isAbsolute(move))
}

export function absoluteDirectory(raw: string): string {
  if (!isAbsolute(raw)) throw new WorkbenchError('INVALID_INPUT', '请选择工程的绝对路径。')
  const path = realpathSync(raw)
  if (!lstatSync(path).isDirectory()) throw new WorkbenchError('UNSAFE_PATH', '工程位置不是目录。')
  return path
}

export function getRoot(project: { rootPath?: unknown }): string {
  const root = absoluteDirectory(String(project.rootPath))
  if (resolve(String(project.rootPath)) !== root) {
    throw new WorkbenchError('UNSAFE_PATH', '原工程目录已变更，请重新核对。')
  }
  return root
}

export function projectFile(root: string, relative: string): string {
  if (relative.includes('\\') || relative.includes(':') || relative.includes('\0') ||
      relative.split('/').some(part => part === '' || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
    throw new WorkbenchError('UNSAFE_PATH', '工作台文件须在已登记工程内。')
  }
  const path = resolve(root, relative)
  const canonical = realpathSync(path)
  if (!inside(root, canonical) || canonical !== path) {
    throw new WorkbenchError('UNSAFE_PATH', '文件路径越界或发生改变。')
  }
  return path
}

function windowsAppData(variable: 'APPDATA' | 'LOCALAPPDATA'): string {
  const directory = process.env[variable]
  if (!directory || !isAbsolute(directory)) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '无法确定当前账号的工作台目录。', 409)
  }
  return directory
}

export function defaultWorkbenchDirectory(): string {
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'com.ysstech.yss-workbench')
  }
  if (process.platform === 'win32') {
    return join(windowsAppData('LOCALAPPDATA'), 'ysstech', 'yss-workbench', 'data')
  }
  const xdg = process.env.XDG_DATA_HOME
  return join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'share'), 'yss-workbench')
}

export function legacyDesktopSettingsFile(): string {
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'com.ysstech.yss-workbench-desktop', 'desktop.json')
  }
  if (process.platform === 'win32') {
    return join(windowsAppData('APPDATA'), 'ysstech', 'yss-workbench-desktop', 'config', 'desktop.json')
  }
  const xdg = process.env.XDG_CONFIG_HOME
  return join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.config'), 'yss-workbench-desktop', 'desktop.json')
}

function rejectGit(path: string): void {
  for (let pos = path; ; pos = dirname(pos)) {
    for (const entry of ['.git', '.gitmodules']) {
      try {
        lstatSync(join(pos, entry))
        throw new WorkbenchError('UNSAFE_PATH', '工作台数据目录不能位于 Git 工作树内。')
      } catch (cause) {
        if (!missing(cause)) throw cause
      }
    }
    if (pos === dirname(pos)) return
  }
}

function createDirectoryTree(full: string): void {
  const pending: string[] = []
  let ancestor = full
  for (;;) {
    try {
      lstatSync(ancestor)
      break
    } catch (error) {
      if (!missing(error) || ancestor === dirname(ancestor)) throw error
      pending.push(basename(ancestor))
      ancestor = dirname(ancestor)
    }
  }
  let directory = realpathSync(ancestor)
  rejectGit(directory)
  for (const part of pending.reverse()) {
    const path = join(directory, part)
    try { mkdirSync(path, { mode: 0o700 }) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    directory = realpathSync(path)
    rejectGit(directory)
  }
}

export function dataDirectory(raw: string, create = false): string {
  if (!isAbsolute(raw)) throw new WorkbenchError('INVALID_INPUT', '数据目录必须使用绝对路径。')
  const full = resolve(raw)
  rejectGit(full)
  if (create) createDirectoryTree(full)
  const path = realpathSync(full)
  rejectGit(path)
  const info = statSync(path)
  const uid = process.getuid?.()
  if (!info.isDirectory() || (uid !== undefined && (uid !== info.uid || (info.mode & 0o022) !== 0))) {
    throw new WorkbenchError('UNSAFE_PATH', '数据目录须由当前账号持有，并禁止其他账号写入。')
  }
  return path
}

export function readLocal(path: string, limit: number, { privateFile = false, expected }: {
  privateFile?: boolean, expected?: { dev: bigint, ino: bigint },
} = {}): Buffer {
  const before = lstatSync(path, { bigint: true })
  if (expected && (expected.dev !== before.dev || expected.ino !== before.ino)) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '文件在打开时发生变化。', 409)
  }
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(limit)) {
    throw new WorkbenchError('UNSAFE_PATH', '文件类型或大小超出允许范围。')
  }
  const fd = openSync(path, constants.O_RDONLY | noFollow | nonblock)
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev || opened.nlink !== 1n) {
      throw new WorkbenchError('UNSAFE_PATH', '文件在打开时发生变化。')
    }
    const uid = process.getuid?.()
    if (privateFile && uid !== undefined && (opened.uid !== BigInt(uid) || (opened.mode & 0o077n) !== 0n)) {
      throw new WorkbenchError('UNSAFE_PATH', '工作台私有文件的权限无法核对。', 409)
    }
    const bytes = readLimited(fd, limit)
    const after = fstatSync(fd, { bigint: true })
    if (opened.ctimeNs !== after.ctimeNs || opened.mtimeNs !== after.mtimeNs ||
        opened.size !== after.size || BigInt(bytes.length) !== after.size) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '文件在读取时发生变化。', 409)
    }
    return bytes
  } finally {
    closeSync(fd)
  }
}

function readLimited(fd: number, limit: number): Buffer {
  const bytes = Buffer.alloc(Math.min(limit + 1, fstatSync(fd).size + 1))
  let count = 0
  while (count < bytes.length) {
    const read = readSync(fd, bytes, count, bytes.length - count, count)
    if (read === 0) break
    count += read
  }
  if (count > limit) throw new WorkbenchError('UNSAFE_PATH', '文件超过大小限制。')
  return bytes.subarray(0, count)
}

export function acquireDirectoryLock(directory: string) {
  const native = require('../../build/Release/workbench_lock.node') as { tryLock(fd: number): boolean }
  const path = join(directory, 'lock')
  const identity = lstatSync(directory, { bigint: true })
  const flags = constants.O_RDWR | noFollow | nonblock
  let fd: number
  let created = false
  try {
    fd = openSync(path, flags | constants.O_CREAT | constants.O_EXCL, 0o600)
    created = true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    if (!lstatSync(path).isFile()) throw new WorkbenchError('UNSAFE_PATH', '无法识别工作台锁文件。')
    fd = openSync(path, flags)
  }
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    closeSync(fd)
  }
  try {
    const info = fstatSync(fd, { bigint: true })
    const assertHeld = () => {
      const current = lstatSync(path, { bigint: true })
      const root = lstatSync(directory, { bigint: true })
      if (closed || !root.isDirectory() || identity.dev !== root.dev || identity.ino !== root.ino ||
          !current.isFile() || current.nlink !== 1n || current.ino !== info.ino || current.dev !== info.dev) {
        throw new WorkbenchError('UNSAFE_PATH', '工作台目录或锁文件身份已改变。', 409)
      }
    }
    assertHeld()
    if (created) {
      writeFileSync(fd, lockMagic)
      fsyncSync(fd)
      syncDirectory(directory)
    }
    // A concurrent launcher may still be publishing a newly created lock.
    if ((!created && info.size === 0n) || !native.tryLock(fd)) {
      throw new WorkbenchError('LOCKED', '原工作台仍持有或正在初始化数据目录，请先从原入口核对。', 409)
    }
    assertHeld()
    if (!lockMagic.equals(readLimited(fd, 64))) {
      throw new WorkbenchError('UNSAFE_PATH', '无法识别工作台锁文件。')
    }
    return { assertHeld, close, inheritedFD: () => { assertHeld(); return fd } }
  } catch (cause) {
    close()
    throw cause
  }
}

export function syncDirectory(directory: string): void {
  // Windows has no fsync on a directory handle exposed by Node.
  if (process.platform === 'win32') return
  const fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | noFollow)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

export function publishPrivateFile(path: string, body: string | Uint8Array): void {
  const temporary = path + '.' + randomBytes(8).toString('hex') + '.tmp'
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, body)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, path)
    syncDirectory(dirname(path))
  } catch (error) {
    try { unlinkSync(temporary) } catch (cleanup) {
      if (!missing(cleanup)) throw cleanup
    }
    throw error
  }
}
