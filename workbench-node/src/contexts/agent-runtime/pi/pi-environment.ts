import { execFileSync, spawn } from 'node:child_process'
import { accessSync, closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { inside } from '../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { isPiVersionCompatible, piVersionCompatibilityReason } from './pi-catalog.js'
import {
  readPiWorkbenchConfig,
  resolveActiveManagedPi,
  type ManagedPiReleaseRecord,
  type PiPreferredSource,
  type ResolvedManagedPi,
} from './pi-workbench-config.js'

export function statTag(path: string): string {
  try {
    const st = statSync(path)
    return `${st.dev}:${st.ino}:${st.mtimeMs}:${st.size}`
  } catch {
    return 'missing'
  }
}

export const channelConfigDirs = new Map<string, string>()

export function channelServiceTag(dataDir: string) {
  const configDir = channelConfigDirs.get(dataDir) || process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent')
  return sha256(JSON.stringify([configDir, ...['settings.json', 'auth.json', 'models.json'].map(file => statTag(join(configDir, file)))]))
}

const loginKeys = ['PATH', 'YSS_PI_EXECUTABLE', 'PI_CODING_AGENT_DIR', 'PNPM_HOME', 'NPM_CONFIG_PREFIX', 'npm_config_prefix'] as const
type LoginEnvironment = Partial<Record<typeof loginKeys[number], string>>
let loginCache: { values: LoginEnvironment, expiresAt: number } | undefined
let loginPending: { forced: boolean, result: Promise<LoginEnvironment> } | undefined

function readLoginEnvironment(): Promise<LoginEnvironment> {
  let account: { shell: string | null, homedir: string }
  try { account = userInfo() } catch { return Promise.resolve({}) }
  if (!account.shell || !isAbsolute(account.shell)) return Promise.resolve({})

  // Interactive startup also loads tool managers configured in .zshrc or .bashrc.
  // Use a private pipe so shell startup output and environment values never reach logs.
  const shell = spawn(account.shell, ['-i', '-l', '-c', 'exec /usr/bin/env -0 1>&3'], {
    cwd: account.homedir,
    stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
    detached: true,
  })
  return new Promise(resolveValues => {
    const pipe = shell.stdio[3]!
    const chunks: Buffer[] = []
    let size = 0
    let finished = false
    const timer = setTimeout(() => finish(), 5_000)
    function finish(values?: LoginEnvironment) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (!values) {
        pipe.destroy()
        try { if (shell.pid) process.kill(-shell.pid, 'SIGKILL') } catch { /* Shell has already exited. */ }
      }
      resolveValues(values ?? {})
    }
    pipe.on('error', () => finish())
    pipe.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 1024 * 1024) finish()
      else if (!finished) chunks.push(chunk)
    })
    shell.once('error', () => finish())
    shell.once('close', code => {
      if (finished) return
      if (code !== 0) return finish()
      const values: LoginEnvironment = {}
      for (const entry of Buffer.concat(chunks).toString('utf8').split('\0')) {
        const separator = entry.indexOf('=')
        const name = loginKeys.find(key => key === entry.slice(0, separator))
        if (name) values[name] = entry.slice(separator + 1)
      }
      finish(values)
    })
  })
}

function loginEnvironment(force: boolean): Promise<LoginEnvironment> {
  if (process.platform !== 'darwin') return Promise.resolve({})
  if (loginPending) {
    return force && !loginPending.forced
      ? loginPending.result.then(() => loginEnvironment(true))
      : loginPending.result
  }
  if (!force && loginCache && loginCache.expiresAt > Date.now()) return Promise.resolve(loginCache.values)
  const result = readLoginEnvironment().then(values => {
    loginCache = { values, expiresAt: Date.now() + 60_000 }
    return values
  }).finally(() => { loginPending = undefined })
  loginPending = { forced: force, result }
  return result
}

export function clearPiLoginCache(): void {
  loginCache = undefined
}

function canonicalExecutable(path: string, protectedRoots: readonly string[]): string | undefined {
  try {
    const real = realpathSync(path)
    if (protectedRoots.some(root => inside(root, path) || inside(root, real))) return
    if (!statSync(real).isFile()) return
    accessSync(real, constants.X_OK)
    return real
  } catch { return }
}

function hasNodeShebang(path: string): boolean {
  try {
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
    try {
      if (!fstatSync(fd).isFile()) return false
      const bytes = Buffer.alloc(128)
      const length = readSync(fd, bytes, 0, bytes.length, 0)
      const firstLine = bytes.subarray(0, length).toString('utf8').split('\n', 1)[0]
      return /^#!\s*\/usr\/bin\/env[ \t]+node[ \t\r]*$/.test(firstLine)
    } finally { closeSync(fd) }
  } catch { return false }
}

function readExecutableVersionFast(command: string, args: readonly string[], env: Record<string, string>): string | null {
  try {
    const stdout = execFileSync(command, [...args, '--version'], {
      cwd: tmpdir(),
      env,
      timeout: 5_000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const version = stdout.trim().replace(/^v/i, '')
    return version || null
  } catch {
    return null
  }
}

export type PiLaunchSource = 'env' | 'external' | 'managed'

export interface PiLaunch {
  executable: string
  command: string
  args: string[]
  node: string | null
  configDir: string
  path: string
  source: PiLaunchSource
  managedReleaseDir?: string | null
}

export interface DetectedExternalPi {
  readonly executable: string
  readonly version: string | null
  readonly compatible: boolean
  readonly incompatibilityReason: string | null
}

export interface PiInstallationsSnapshot {
  readonly envOverride: string | null
  readonly external: DetectedExternalPi | null
  readonly managed: ResolvedManagedPi | null
  readonly preferredSource: PiPreferredSource
  readonly activeSource: PiLaunchSource | null
  readonly configDir: string
  readonly node: string | null
  readonly npmExecutable: string | null
  readonly path: string
  readonly previousManaged: ManagedPiReleaseRecord | null
}

function buildSearchPaths(login: LoginEnvironment, protectedRoots: readonly string[]): string[] {
  const home = homedir()
  const inherited = (process.env.PATH || '').split(delimiter)
  const userPath = (login.PATH || '').split(delimiter)
  const prefix = process.env.NPM_CONFIG_PREFIX || process.env.npm_config_prefix || login.NPM_CONFIG_PREFIX || login.npm_config_prefix
  const pnpm = process.env.PNPM_HOME || login.PNPM_HOME
  const common = process.platform === 'darwin'
    ? [join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), join(home, 'Library', 'pnpm'),
      '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
    : process.platform === 'win32'
      ? [join(home, 'AppData', 'Roaming', 'npm'), join(home, '.local', 'bin')]
      : [join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), '/usr/local/bin', '/usr/bin', '/bin']
  return [...new Set([
    ...inherited, ...userPath, ...(prefix && isAbsolute(prefix) ? [join(prefix, 'bin')] : []), pnpm ?? '', ...common,
  ].filter(path => isAbsolute(path) && !path.includes('\0')))].filter(path => {
    try {
      const real = realpathSync(path)
      return !protectedRoots.some(root => inside(root, real)) && statSync(real).isDirectory()
    } catch { return false }
  })
}

function resolveConfigDir(login: LoginEnvironment, protectedRoots: readonly string[]): string {
  const home = homedir()
  const configured = process.env.PI_CODING_AGENT_DIR?.trim()
  const loginConfig = login.PI_CODING_AGENT_DIR?.trim()
  const rawConfig = configured || loginConfig || join(home, '.pi', 'agent')
  const path = rawConfig.startsWith('~/') ? join(home, rawConfig.slice(2)) : resolve(configured ? process.cwd() : home, rawConfig)
  let configDir = path
  try { configDir = realpathSync(path) } catch { /* Pi can initialize a missing configuration directory. */ }
  if (protectedRoots.some(root => inside(root, configDir))) {
    throw new WorkbenchError('INVALID_INPUT', 'Pi 配置目录须位于工作台数据目录之外。')
  }
  return configDir
}

function resolveNodeExecutable(paths: readonly string[], protectedRoots: readonly string[]): {
  readonly node: string | null
  readonly pathWithNode: string[]
} {
  const find = (name: string) => {
    for (const path of paths) {
      const executable = canonicalExecutable(join(path, name), protectedRoots)
      if (executable) return executable
    }
  }
  const hostNode = find(process.platform === 'win32' ? 'node.exe' : 'node')
  // In packaged Electron / CLI node runtime, process.execPath is our bundled Node 24 binary.
  let bundledNode: string | null = null
  try {
    const real = realpathSync(process.execPath)
    if (statSync(real).isFile()) {
      accessSync(real, constants.X_OK)
      bundledNode = real
    }
  } catch { /* ignore */ }
  const node = hostNode ?? bundledNode
  const pathWithNode = !hostNode && node ? [...new Set([...paths, dirname(node)])] : [...paths]
  return { node, pathWithNode }
}

function buildLaunchForExecutable(
  executable: string,
  source: PiLaunchSource,
  node: string | null,
  configDir: string,
  pathWithNode: readonly string[],
  managedReleaseDir?: string | null,
): PiLaunch {
  const usesNode = source === 'managed' || hasNodeShebang(executable) || executable.endsWith('.js') || executable.endsWith('.mjs')
  if (usesNode && !node) throw new WorkbenchError('NOT_READY', '已找到 Pi，但缺少可执行的 Node.js。', 503)
  return {
    executable,
    command: usesNode && node ? node : executable,
    args: usesNode ? [executable] : [],
    node,
    configDir,
    path: pathWithNode.join(delimiter) || (process.platform === 'win32' ? '' : '/usr/bin:/bin'),
    source,
    ...(managedReleaseDir ? { managedReleaseDir } : {}),
  }
}

export async function inspectPiInstallations(
  dataDir: string | undefined,
  protectedRoots: readonly string[],
  force: boolean,
): Promise<PiInstallationsSnapshot> {
  const login = await loginEnvironment(force)
  const paths = buildSearchPaths(login, protectedRoots)
  const find = (name: string) => {
    for (const path of paths) {
      const executable = canonicalExecutable(join(path, name), protectedRoots)
      if (executable) return executable
    }
  }
  const configDir = resolveConfigDir(login, protectedRoots)
  const { node, pathWithNode } = resolveNodeExecutable(paths, protectedRoots)
  const pathStr = pathWithNode.join(delimiter) || (process.platform === 'win32' ? '' : '/usr/bin:/bin')
  const npmName = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const npmExecutable = find(npmName) ?? null

  const override = process.env.YSS_PI_EXECUTABLE?.trim() || login.YSS_PI_EXECUTABLE?.trim() || null
  const externalExec = find(process.platform === 'win32' ? 'pi.cmd' : 'pi') ?? find('pi') ?? null
  let external: DetectedExternalPi | null = null
  if (externalExec) {
    try {
      const extLaunch = buildLaunchForExecutable(externalExec, 'external', node, configDir, pathWithNode)
      const version = readExecutableVersionFast(extLaunch.command, extLaunch.args, cleanPiEnvironment(extLaunch))
      const compatible = isPiVersionCompatible(version)
      external = {
        executable: externalExec,
        version,
        compatible,
        incompatibilityReason: compatible ? null : piVersionCompatibilityReason(version),
      }
    } catch {
      external = {
        executable: externalExec,
        version: null,
        compatible: false,
        incompatibilityReason: '已找到外部 Pi，但无法执行或读取版本号。',
      }
    }
  }

  const managed = dataDir ? resolveActiveManagedPi(dataDir) : null
  const config = dataDir ? readPiWorkbenchConfig(dataDir) : { preferredSource: 'external' as const }

  let activeSource: PiLaunchSource | null = null
  if (override) {
    activeSource = 'env'
  } else if (config.preferredSource === 'managed' && managed) {
    activeSource = 'managed'
  } else if (external?.compatible) {
    activeSource = 'external'
  } else if (managed) {
    activeSource = 'managed'
  } else if (external) {
    activeSource = 'external'
  }

  return {
    envOverride: override,
    external,
    managed,
    preferredSource: config.preferredSource,
    activeSource,
    configDir,
    node,
    npmExecutable,
    path: pathStr,
    previousManaged: managed?.previous ?? null,
  }
}

export async function resolvePiLaunch(
  protectedRoots: readonly string[],
  force: boolean,
  options?: { readonly dataDir?: string },
): Promise<PiLaunch> {
  const snapshot = await inspectPiInstallations(options?.dataDir, protectedRoots, force)
  const pathParts = snapshot.path ? snapshot.path.split(delimiter).filter(Boolean) : []

  if (snapshot.envOverride) {
    if (!isAbsolute(snapshot.envOverride)) {
      throw new WorkbenchError('NOT_READY', 'YSS_PI_EXECUTABLE 须使用 Pi 的绝对路径。', 503)
    }
    const executable = canonicalExecutable(snapshot.envOverride, protectedRoots)
    if (!executable) {
      throw new WorkbenchError('NOT_READY', 'YSS_PI_EXECUTABLE 指向的 Pi 无法执行或位于受保护目录。', 503)
    }
    return buildLaunchForExecutable(executable, 'env', snapshot.node, snapshot.configDir, pathParts)
  }

  if (snapshot.activeSource === 'managed' && snapshot.managed) {
    return buildLaunchForExecutable(
      snapshot.managed.entry,
      'managed',
      snapshot.node,
      snapshot.configDir,
      pathParts,
      snapshot.managed.releaseDir,
    )
  }

  if (snapshot.external) {
    return buildLaunchForExecutable(
      snapshot.external.executable,
      'external',
      snapshot.node,
      snapshot.configDir,
      pathParts,
    )
  }

  throw new WorkbenchError(
    'NOT_READY',
    '未找到可执行的 Pi。请在工作台「本机设置 → Pi 与扩展」一键安装，或通过 YSS_PI_EXECUTABLE 指定绝对路径。',
    503,
  )
}

export function cleanPiEnvironment(launch: PiLaunch, configDir = launch.configDir): Record<string, string> {
  const env: Record<string, string> = {
    HOME: homedir(),
    PI_CODING_AGENT_DIR: configDir,
    PI_TELEMETRY: '0',
    PATH: launch.path,
    LANG: process.env.LANG || 'en_US.UTF-8',
    TMPDIR: process.env.TMPDIR || tmpdir(),
  }
  for (const key of ['TERM', 'USER', 'LOGNAME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME']) {
    const value = process.env[key]
    if (value) env[key] = value
  }
  return env
}
