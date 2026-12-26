import { execFile } from 'node:child_process'
import { accessSync, constants, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
export const MIN_CUA_DRIVER_VERSION = '0.73.0'

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]!
      .split('.')
      .map(n => Number.parseInt(n, 10) || 0)
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

export function extractSemver(raw: string): string | undefined {
  const m = raw.match(/\b[vV]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/)
  return m?.[1]
}

export function findEnclosingAppBundlePath(targetPath: string | undefined): string | undefined {
  if (!targetPath) return undefined
  let cursor: string
  try {
    cursor = realpathSync(targetPath)
  } catch {
    return undefined
  }
  for (let i = 0; i < 8; i += 1) {
    if (cursor.endsWith('.app')) return cursor
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return undefined
}

// Resolve the app from the responsible executable, including CLI symlinks. A
// different copy in /Applications must never become the drag or reset target.
export async function macPermissionOwner(executable: string | undefined, bundleId: string) {
  const appPath = findEnclosingAppBundlePath(executable)
  if (!appPath) return
  try {
    const { stdout } = await execFileAsync('/usr/bin/plutil', [
      '-convert', 'json', '-o', '-', join(appPath, 'Contents', 'Info.plist'),
    ], { timeout: 2000 })
    const info = JSON.parse(stdout) as Record<string, unknown>
    if (info.CFBundleIdentifier !== bundleId) return
    const fileName = basename(appPath, '.app')
    const displayName = [info.CFBundleDisplayName, info.CFBundleName].find(
      (name): name is string => typeof name === 'string' && !!name.trim(),
    )
    return {
      version: typeof info.CFBundleShortVersionString === 'string' ? extractSemver(info.CFBundleShortVersionString) : undefined,
      permissionOwnerBundleId: bundleId,
      permissionOwnerAppPath: appPath,
      permissionOwnerLabel: bundleId === 'com.trycua.driver' ? fileName : displayName ?? fileName,
    }
  } catch {
    return undefined
  }
}

function externalCandidates(env: NodeJS.ProcessEnv): string[] {
  // An explicit override must not accidentally probe a different user's application.
  const override = env.YSS_CUA_STANDALONE_BIN?.trim()
  const candidates = override ? [override] : [
    '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
    join(homedir(), 'Applications', 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver'),
    ...(env.PATH ?? '').split(':').filter(isAbsolute).map(dir => join(dir, 'cua-driver')),
    join(homedir(), '.local', 'bin', 'cua-driver'),
    '/opt/homebrew/bin/cua-driver',
    '/usr/local/bin/cua-driver',
  ]
  const managed = join(homedir(), 'Library', 'Application Support', 'com.ysstech.yss-workbench-extensions')
  let managedRoot = managed
  try { managedRoot = realpathSync(managed) } catch { /* no managed packages */ }
  const paths = new Set<string>()
  for (const candidate of candidates) {
    try {
      if (!isAbsolute(candidate)) continue
      const binary = realpathSync(candidate)
      if (binary.startsWith(managedRoot + sep)) continue
      accessSync(binary, constants.X_OK)
      paths.add(binary)
    } catch { /* missing or non-executable */ }
  }
  return [...paths]
}

export function detectStandaloneBinary(env: NodeJS.ProcessEnv = process.env) {
  return externalCandidates(env)[0]
}

/** Passive discovery only. Opening Settings must not spawn a CuaDriver daemon. */
export async function findCompatibleStandaloneDriver(env: NodeJS.ProcessEnv) {
  const apps = externalCandidates(env).filter(binary => binary.endsWith('.app/Contents/MacOS/cua-driver'))
  const candidates = await Promise.all(apps.map(async binaryPath => {
    const owner = await macPermissionOwner(binaryPath, 'com.trycua.driver')
    if (owner?.version && compareSemver(owner.version, MIN_CUA_DRIVER_VERSION) >= 0)
      return { binaryPath, version: owner.version }
  }))
  return candidates.find(Boolean)
}
