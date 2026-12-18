import { lstatSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { checkPrivateBinding, checkoutIdentity, inspectProjectGit } from '../../../execution-sandbox/index.js'
import { directoryPin, rejectHome } from './channel-home-files.js'
import type { HomeProgress } from './project-progress.js'

function readCache(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024)
    rejectHome('本机缓存不是安全的小型普通文件。')
  return readFileSync(path, 'utf8')
}

export async function cacheHome(task: HomeProgress & { mapFile?: string }, guard: () => void) {
  const spec = task.entries[0]!
  if (!task.homeId || !task.mapFile || spec.role !== 'spec') rejectHome('登记尚未核实，不能写入本机绑定。')
  const root = spec.rootPath
  const dir = join(root, '.yss')
  const path = join(dir, 'home-local.json')
  const now = new Date().toISOString()
  const pin = directoryPin(dir)
  await checkPrivateBinding(root, spec.sharedRoot)
  const before = readCache(path)
  const cache =
    before === undefined
      ? { schemaVersion: 1, mapPath: task.mapFile, source: 'workbench-verified', entries: {} }
      : JSON.parse(before)
  if (
    cache?.schemaVersion !== 1 ||
    cache.mapPath !== task.mapFile ||
    !cache.entries ||
    typeof cache.entries !== 'object' ||
    Array.isArray(cache.entries)
  )
    rejectHome('本机缓存格式或地图不一致，已保留原文件。')
  let changed = false
  for (const row of task.entries) {
    const git = await inspectProjectGit(row.rootPath, true)
    if (
      !row.projectId ||
      directoryPin(row.rootPath) !== row.pin ||
      git.status !== 'ready' ||
      git.repositoryKey !== row.repositoryKey ||
      git.digest !== row.git
    )
      rejectHome('登记与检出不一致，请重新核对。')
    const identity = await checkoutIdentity(row.rootPath, row.sharedRoot)
    const data = {
      localPath: row.rootPath,
      gitTopLevel: row.sharedRoot ?? row.rootPath,
      subpath: row.subpath ?? '.',
      ...identity,
    }
    if (Object.hasOwn(cache.entries, row.entryId)) {
      const saved = cache.entries[row.entryId]
      if (Object.entries(data).some(([k, v]) => saved?.[k] !== v))
        rejectHome('本机缓存与当前检出不一致，已保留原绑定。请核对 ' + row.entryId)
    } else {
      Object.defineProperty(cache.entries, row.entryId, {
        value: { ...data, lastVerifiedAt: now },
        enumerable: true,
      })
      changed = true
    }
  }
  await checkPrivateBinding(root, spec.sharedRoot)
  guard()
  if (directoryPin(root) !== spec.pin || directoryPin(dir) !== pin || before !== readCache(path))
    rejectHome('本机缓存位置或内容已变化。')
  if (changed) {
    if (!pin) mkdirSync(dir, { mode: 0o700 })
    const text = JSON.stringify({ ...cache, updatedAt: now }, null, 2) + '\n'
    if (before === undefined) writeFileSync(path, text, { mode: 0o600, flag: 'wx' })
    else {
      const tmp = join(dir, '.home-' + randomBytes(12).toString('hex') + '.tmp')
      writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' })
      try {
        if (directoryPin(dir) !== pin || readCache(path) !== before) rejectHome('绑定已变化，请重新核对。')
        renameSync(tmp, path)
      } catch (e) {
        unlinkSync(tmp)
        throw e
      }
    }
    if (readCache(path) !== text) rejectHome('无法确认本机缓存写入。')
  }
  task.localState = 'verified'
}
