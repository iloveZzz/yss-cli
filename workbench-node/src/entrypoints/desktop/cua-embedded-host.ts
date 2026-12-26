import { createHash } from 'node:crypto'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface EmbeddedCuaHostState {
  available: boolean
  running: boolean
  binaryPath?: string
  socketPath?: string
  generation: number
  expectedBundleId?: string
  isAdhocSigned: boolean
  defaultMode: 'standalone' | 'embedded'
  hostPid: number
}

export interface MacDesktopSigningInfo {
  bundleId?: string
  isAdhocSigned: boolean
  teamIdentifier?: string
}

function findEnclosingMacAppBundle(execPath: string): string | undefined {
  let cursor = execPath
  for (let i = 0; i < 8; i += 1) {
    const next = dirname(cursor)
    if (next === cursor) break
    if (cursor.endsWith('.app')) return cursor
    cursor = next
  }
  return undefined
}

function extractPlistString(plistXml: string, key: string): string | undefined {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = plistXml.match(new RegExp(`<key>${escapedKey}</key>\\s*<string>([^<]+)</string>`))
  return match?.[1]?.trim() || undefined
}

/**
 * Inspects the running Electron macOS `.app` bundle to determine its actual
 * CFBundleIdentifier and whether it is ad-hoc/unsigned vs Developer ID signed.
 * Falls back conservatively to `isAdhocSigned: true` unless verified signed.
 */
export function inspectMacDesktopSigning(
  execPath: string,
  isPackaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
): MacDesktopSigningInfo {
  if (env.YSS_CUA_EMBEDDED_SIGNED === 'developer_id') {
    return {
      bundleId: env.YSS_CUA_EMBEDDED_APP_BUNDLE_ID?.trim() || 'com.ysstech.yss-workbench',
      isAdhocSigned: false,
    }
  }
  if (env.YSS_CUA_EMBEDDED_SIGNED === 'adhoc') {
    return {
      bundleId: env.YSS_CUA_EMBEDDED_APP_BUNDLE_ID?.trim() || 'com.ysstech.yss-workbench.electron-candidate',
      isAdhocSigned: true,
    }
  }
  if (process.platform !== 'darwin' || !isPackaged) {
    return {
      bundleId: env.YSS_CUA_EMBEDDED_APP_BUNDLE_ID?.trim() || 'com.ysstech.yss-workbench.electron-candidate',
      isAdhocSigned: true,
    }
  }

  const appBundle = findEnclosingMacAppBundle(execPath)
  let bundleId: string | undefined
  if (appBundle) {
    const infoPlist = join(appBundle, 'Contents', 'Info.plist')
    if (existsSync(infoPlist)) {
      try {
        bundleId = extractPlistString(readFileSync(infoPlist, 'utf8'), 'CFBundleIdentifier')
      } catch {
        // ignore unreadable Info.plist
      }
    }
    try {
      const res = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=2', appBundle], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 3000,
      })
      const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim()
      if (combined) {
        return parseCodesignOutput(combined, bundleId)
      }
    } catch {
      // fall back conservatively to adhoc
    }
  }

  return {
    bundleId: bundleId ?? 'com.ysstech.yss-workbench.electron-candidate',
    isAdhocSigned: true,
  }
}

function parseCodesignOutput(text: string, bundleId?: string): MacDesktopSigningInfo {
  const sigAdhoc = /\bSignature=adhoc\b/i.test(text)
  const teamMatch = text.match(/TeamIdentifier=([^\s]+)/)
  const teamIdentifier = teamMatch?.[1]?.trim()
  const hasRealTeam = Boolean(teamIdentifier && teamIdentifier.toLowerCase() !== 'not' && teamIdentifier.toLowerCase() !== 'not set')
  const hasDeveloperIdAuthority = /Authority=Developer ID Application:/i.test(text)
  const isAdhocSigned = sigAdhoc || (!hasRealTeam && !hasDeveloperIdAuthority)
  return {
    bundleId: bundleId ?? 'com.ysstech.yss-workbench.electron-candidate',
    isAdhocSigned,
    teamIdentifier: hasRealTeam ? teamIdentifier : undefined,
  }
}

export function readSavedCuaPreferredMode(dataDir: string): 'standalone' | 'embedded' | undefined {
  const configPath = join(dataDir, 'tools', 'cua-workbench-config.json')
  if (!existsSync(configPath)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as { preferredMode?: unknown }
    if (parsed.preferredMode === 'embedded' || parsed.preferredMode === 'standalone') {
      return parsed.preferredMode
    }
  } catch {
    // ignore malformed config; service will fall back safely
  }
  return undefined
}

export function embeddedHostDescriptorFilePath(dataDir: string): string {
  return join(dataDir, 'tmp', 'cua-embedded-host.json')
}

/**
 * Electron main-process direct spawner for embedded `cua-driver` (FR-01.2).
 * Obeys check-arch R2 (`ENTRY_ISOLATION`): imports only `node:*` built-ins.
 * Ensures the embedded daemon is a direct child of the Electron main process (never a child of workbench-node),
 * passes `--no-automation-prompts` to avoid unexpected system dialogs, and stops cleanly on desktop quit.
 */
export class CuaEmbeddedHost {
  private child: ChildProcess | null = null
  private generation = 0
  private socketPath: string | undefined
  private activeDataDir: string | undefined
  private readonly binaryPath: string | undefined
  private readonly expectedBundleId: string | undefined
  private readonly isAdhocSigned: boolean

  constructor(opts: {
    binaryPath?: string
    expectedBundleId?: string
    isAdhocSigned: boolean
  }) {
    this.binaryPath = opts.binaryPath && existsSync(opts.binaryPath) ? opts.binaryPath : undefined
    this.expectedBundleId = opts.expectedBundleId
    this.isAdhocSigned = opts.isAdhocSigned
  }

  get available(): boolean {
    return Boolean(this.binaryPath)
  }

  /**
   * Default hosting mode for desktop users without an explicit saved preference:
   * - Real Developer ID signed desktop + bundled `cua-driver` -> `embedded` (seamless native TCC UX)
   * - Ad-hoc/unsigned dev candidate or no bundled driver -> `standalone` (avoids TCC reset on every rebuild)
   */
  get defaultMode(): 'standalone' | 'embedded' {
    return this.available && !this.isAdhocSigned ? 'embedded' : 'standalone'
  }

  getState(): EmbeddedCuaHostState {
    return {
      available: this.available,
      running: Boolean(this.child && !this.child.killed && this.child.exitCode === null),
      binaryPath: this.binaryPath,
      socketPath: this.socketPath,
      generation: this.generation,
      expectedBundleId: this.expectedBundleId,
      isAdhocSigned: this.isAdhocSigned,
      defaultMode: this.defaultMode,
      hostPid: process.pid,
    }
  }

  buildWorkbenchEnv(): Record<string, string> {
    const state = this.getState()
    const env: Record<string, string> = {
      YSS_WORKBENCH_DESKTOP: '1',
      YSS_CUA_EMBEDDED_HOST_PID: String(state.hostPid),
      YSS_CUA_EMBEDDED_SIGNED: state.isAdhocSigned ? 'adhoc' : 'developer_id',
      YSS_CUA_EMBEDDED_GENERATION: String(state.generation),
      YSS_CUA_DEFAULT_MODE: state.defaultMode,
    }
    if (state.available) env.YSS_CUA_EMBEDDED_AVAILABLE = '1'
    if (state.binaryPath) env.YSS_CUA_EMBEDDED_BINARY = state.binaryPath
    if (state.socketPath) env.YSS_CUA_EMBEDDED_SOCKET = state.socketPath
    if (state.expectedBundleId) env.YSS_CUA_EMBEDDED_APP_BUNDLE_ID = state.expectedBundleId
    return env
  }

  private writeDescriptor(dataDir: string): void {
    const sockDir = join(dataDir, 'tmp')
    mkdirSync(sockDir, { recursive: true, mode: 0o700 })
    const state = this.getState()
    const payload = {
      available: state.available,
      running: state.running,
      binaryPath: state.binaryPath,
      socketPath: state.socketPath,
      generation: state.generation,
      expectedBundleId: state.expectedBundleId,
      isAdhocSigned: state.isAdhocSigned,
      hostPid: state.hostPid,
      updatedAt: new Date().toISOString(),
    }
    writeFileSync(embeddedHostDescriptorFilePath(dataDir), `${JSON.stringify(payload, null, 2)}\n`, {
      mode: 0o600,
    })
  }

  private removeDescriptor(): void {
    if (!this.activeDataDir) return
    const descPath = embeddedHostDescriptorFilePath(this.activeDataDir)
    if (existsSync(descPath)) {
      try {
        rmSync(descPath, { force: true })
      } catch {
        // ignore
      }
    }
  }

  ensureStarted(dataDir: string): EmbeddedCuaHostState {
    if (this.child && !this.child.killed && this.child.exitCode === null && this.activeDataDir === dataDir) {
      return this.getState()
    }
    return this.start(dataDir)
  }

  start(dataDir: string): EmbeddedCuaHostState {
    if (!this.binaryPath) return this.getState()
    this.stop()
    this.generation += 1
    this.activeDataDir = dataDir
    const sockDir = join(dataDir, 'tmp')
    mkdirSync(sockDir, { recursive: true, mode: 0o700 })
    const preferredSockPath = join(sockDir, `cua-g${this.generation}-${process.pid}.sock`)
    // macOS sockaddr_un.sun_path hard limit is 104 bytes; fall back to a short 0700 /tmp dir when dataDir is long.
    let sockPath = preferredSockPath
    if (process.platform !== 'win32' && Buffer.byteLength(preferredSockPath, 'utf8') >= 96) {
      const uid = typeof process.getuid === 'function' ? process.getuid() : 0
      const shortDir = join('/tmp', `yss-cua-${uid}`)
      mkdirSync(shortDir, { recursive: true, mode: 0o700 })
      const dataHash = createHash('sha256').update(dataDir).digest('hex').slice(0, 8)
      sockPath = join(shortDir, `e-${dataHash}-g${this.generation}-${process.pid}.sock`)
    }
    if (existsSync(sockPath)) rmSync(sockPath, { force: true })
    this.socketPath = sockPath

    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CUA_DRIVER_EMBEDDED: '1',
      CUA_DRIVER_SOCKET: sockPath,
    }
    const args = [
      'serve',
      '--embedded',
      '--socket',
      sockPath,
      '--no-automation-prompts',
      '--grant',
      'existing-profile',
    ]
    if (this.expectedBundleId) {
      args.push('--host-bundle-id', this.expectedBundleId)
    }
    const child = spawn(
      this.binaryPath,
      args,
      {
        stdio: 'ignore',
        windowsHide: true,
        env: childEnv,
      },
    )
    child.on('exit', () => {
      if (this.child === child) this.child = null
    })
    child.on('error', () => {
      if (this.child === child) this.child = null
    })
    this.child = child
    this.writeDescriptor(dataDir)
    return this.getState()
  }

  restart(dataDir: string): EmbeddedCuaHostState {
    return this.start(dataDir)
  }

  stop(): void {
    const active = this.child
    this.child = null
    if (active && !active.killed && active.exitCode === null) {
      try {
        active.kill('SIGTERM')
      } catch {
        // ignore
      }
    }
    if (this.socketPath && existsSync(this.socketPath)) {
      try {
        rmSync(this.socketPath, { force: true })
      } catch {
        // ignore
      }
    }
    this.removeDescriptor()
  }
}

export function resolveBundledCuaBinary(packaged: boolean): string | undefined {
  // A leftover binary from a previous embedded build is not a standalone app.
  if (packaged && process.platform === 'darwin' && process.arch === 'arm64') return undefined
  const binName = process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver'
  if (packaged) {
    return join(process.resourcesPath, 'cua-driver', binName)
  }
  return process.env.YSS_CUA_EMBEDDED_BINARY?.trim() || undefined
}
