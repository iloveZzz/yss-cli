import { lstatSync, mkdirSync, realpathSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { defaultWorkbenchDirectory, missing, publishPrivateFile, readLocal } from './app-paths.js'
import { opaqueId, sha256, WorkbenchError } from '../protocol.js'

export type InstanceSourceKind = 'desktop' | 'cli' | 'manual'

export const activeInstanceEntrySchema = z.object({
  schemaVersion: z.literal(1),
  dataDir: z.string().min(1).max(4096),
  databaseId: opaqueId,
  instanceId: opaqueId,
  pid: z.int().positive(),
  port: z.int().min(1).max(65535),
  startedAt: z.string().min(1).max(64),
  isDefault: z.boolean(),
  sourceKind: z.enum(['desktop', 'cli', 'manual']),
}).strict()

export type ActiveInstanceEntry = z.infer<typeof activeInstanceEntrySchema>

function windowsLocalAppData(): string {
  const dir = process.env.LOCALAPPDATA
  if (!dir || !isAbsolute(dir)) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '无法确定当前账号的工作台缓存目录。', 409)
  }
  return dir
}

export function instanceRegistryDirectory(): string {
  const override = process.env.YSS_WORKBENCH_INSTANCE_REGISTRY_DIR?.trim()
  if (override) {
    if (!isAbsolute(override)) {
      throw new WorkbenchError('INVALID_INPUT', '工作台活跃实例索引目录必须是绝对路径。')
    }
    return resolve(override)
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Caches', 'com.ysstech.yss-workbench', 'instances')
  }
  if (process.platform === 'win32') {
    return join(windowsLocalAppData(), 'ysstech', 'yss-workbench', 'cache', 'instances')
  }
  const xdg = process.env.XDG_CACHE_HOME
  return join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.cache'), 'yss-workbench', 'instances')
}

export function isDefaultWorkbenchDataDir(dataDir: string): boolean {
  try {
    const target = realpathSync(dataDir)
    const def = defaultWorkbenchDirectory()
    let resolvedDefault = resolve(def)
    try {
      resolvedDefault = realpathSync(def)
    } catch {
      // default directory may not exist yet
    }
    return process.platform === 'win32'
      ? target.toLowerCase() === resolvedDefault.toLowerCase()
      : target === resolvedDefault
  } catch {
    return false
  }
}

function ensurePrivateDirectory(dirPath: string): string {
  const full = resolve(dirPath)
  const pending: string[] = []
  let ancestor = full
  for (;;) {
    try {
      const st = lstatSync(ancestor)
      if (st.isSymbolicLink() && ancestor === full) {
        throw new WorkbenchError('UNSAFE_PATH', '工作台实例索引目录不能是符号链接。')
      }
      break
    } catch (error) {
      if (!missing(error) || ancestor === dirname(ancestor)) throw error
      pending.push(basename(ancestor))
      ancestor = dirname(ancestor)
    }
  }
  let cur = realpathSync(ancestor)
  for (const part of pending.reverse()) {
    const next = join(cur, part)
    try {
      mkdirSync(next, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const lst = lstatSync(next)
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new WorkbenchError('UNSAFE_PATH', '工作台实例索引目录必须是普通目录。')
    }
    cur = next
  }
  const lst = lstatSync(cur)
  if (lst.isSymbolicLink() || !lst.isDirectory()) {
    throw new WorkbenchError('UNSAFE_PATH', '工作台实例索引目录必须是普通目录。')
  }
  const uid = process.getuid?.()
  if (uid !== undefined && (lst.uid !== uid || (lst.mode & 0o077) !== 0)) {
    throw new WorkbenchError('UNSAFE_PATH', '工作台实例索引目录须为当前账号私有权限（0700）。')
  }
  return cur
}

function entryFileName(dataDir: string): string {
  const normalized = process.platform === 'win32' ? dataDir.toLowerCase() : dataDir
  return `${sha256(normalized).slice(0, 32)}.json`
}

export function registerActiveInstance(entry: ActiveInstanceEntry): void {
  const validated = activeInstanceEntrySchema.parse(entry)
  try {
    const dir = ensurePrivateDirectory(instanceRegistryDirectory())
    const file = join(dir, entryFileName(validated.dataDir))
    publishPrivateFile(file, JSON.stringify(validated))
  } catch {
    // 索引登记失败不阻断工作台本体启动
  }
}

export function unregisterActiveInstance(dataDir: string, instanceId: string): void {
  try {
    const dir = instanceRegistryDirectory()
    const lst = lstatSync(dir)
    if (lst.isSymbolicLink() || !lst.isDirectory()) return
    const file = join(dir, entryFileName(dataDir))
    const raw = readLocal(file, 16 * 1024, { privateFile: true }).toString('utf8')
    const parsed = activeInstanceEntrySchema.safeParse(JSON.parse(raw))
    if (parsed.success && parsed.data.instanceId === instanceId) {
      unlinkSync(file)
    }
  } catch {
    // 清理阶段 fail-safe，不覆盖其他活跃进程条目
  }
}
