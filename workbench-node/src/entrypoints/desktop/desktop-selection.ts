import { lstatSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { dataDirectory, defaultWorkbenchDirectory, legacyDesktopSettingsFile, missing, readLocal } from '../../kernel/app-paths.js'
import { opaqueId, WorkbenchError } from '../../protocol.js'

export type Selection = { directory: string, initialize?: boolean, databaseId?: string }

const desktopSelection = z.object({ dataDir: z.string(), databaseId: opaqueId })
const rootIdentity = z.object({ volume: z.number().nonnegative(), index: z.array(z.int().min(0).max(255)).length(16) })
const legacySettings = z.object({
  lastDataDir: z.string().nullish(),
  dataIds: z.record(z.string(), opaqueId).default({}),
  dataRoots: z.record(z.string(), rootIdentity).default({}),
})

export function localPath(path: string): string {
  if (!isAbsolute(path)) throw new WorkbenchError('INVALID_INPUT', '请选择本机绝对数据目录。')
  return resolve(path)
}

function recover(message: string) {
  return new WorkbenchError('RECOVERY_REQUIRED', message, 409)
}

function readSettings(path: string, limit = 64 * 1024): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readLocal(path, limit)))
  } catch (cause) {
    if (missing(cause)) return undefined
    throw recover('无法核对原工作台设置，请在菜单中选择原数据目录。')
  }
}

export function rememberedSelection(settingsFile: string, legacyFile?: string): Selection {
  const current = readSettings(settingsFile)
  if (current !== undefined) {
    const selected = desktopSelection.safeParse(current)
    if (!selected.success) throw recover('无法核对原工作台目录，请在菜单中重新选择。')
    return { directory: localPath(selected.data.dataDir), databaseId: selected.data.databaseId }
  }
  const legacy = readSettings(legacyFile ?? legacyDesktopSettingsFile())
  if (legacy !== undefined) {
    const parsed = legacySettings.safeParse(legacy)
    if (!parsed.success) throw recover('无法核对旧桌面设置，请在菜单中选择原数据目录。')
    const { lastDataDir, dataIds, dataRoots } = parsed.data
    if (lastDataDir != null) {
      try {
        const directory = dataDirectory(localPath(lastDataDir))
        const recordedId = dataIds[lastDataDir] ?? dataIds[directory]
        const recordedRoot = dataRoots[lastDataDir] ?? dataRoots[directory]
        const root = lstatSync(directory, { bigint: true })
        const index = Buffer.alloc(16)
        // Unix Tauri records the inode as a little-endian 128-bit value.
        index.writeBigUInt64LE(root.ino)
        const comparableRoot = process.platform !== 'win32' && recordedRoot
        if ((!recordedId && !comparableRoot) || (comparableRoot &&
            (BigInt(comparableRoot.volume) !== root.dev || !index.equals(Buffer.from(comparableRoot.index))))) {
          throw recover('旧桌面的数据目录身份已变化，请核对后重新选择。')
        }
        const { databaseId } = z.object({ databaseId: opaqueId })
          .parse(readSettings(join(directory, 'state.json'), 16 * 1024))
        if (recordedId && databaseId !== recordedId) throw recover('旧桌面的数据库身份已变化，请核对后重新选择。')
        return { directory, databaseId }
      } catch (cause) {
        if (cause instanceof WorkbenchError && cause.code === 'RECOVERY_REQUIRED') throw cause
        throw recover('找不到或无法核对旧桌面使用的数据目录，请恢复原目录或在菜单中重新选择。')
      }
    }
  }
  return { directory: defaultWorkbenchDirectory(), initialize: true }
}
