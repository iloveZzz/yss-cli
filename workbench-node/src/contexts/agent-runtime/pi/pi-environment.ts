import { spawn } from 'node:child_process'
import { accessSync, closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { inside } from '../../../kernel/paths.js'
import { WorkbenchError } from '../../../protocol.js'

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

export interface PiLaunch {
  executable: string
  command: string
  args: string[]
  node: string | null
  configDir: string
  path: string
}

export async function resolvePiLaunch(protectedRoots: readonly string[], force: boolean): Promise<PiLaunch> {
  const login = await loginEnvironment(force)
  const home = homedir()
  const inherited = (process.env.PATH || '').split(delimiter)
  const userPath = (login.PATH || '').split(delimiter)
  const prefix = process.env.NPM_CONFIG_PREFIX || process.env.npm_config_prefix || login.NPM_CONFIG_PREFIX || login.npm_config_prefix
  const pnpm = process.env.PNPM_HOME || login.PNPM_HOME
  const common = process.platform === 'darwin'
    ? [join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), join(home, 'Library', 'pnpm'),
      '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
    : []
  const paths = [...new Set([
    ...inherited, ...userPath, ...(prefix && isAbsolute(prefix) ? [join(prefix, 'bin')] : []), pnpm ?? '', ...common,
  ].filter(path => isAbsolute(path) && !path.includes('\0')))].filter(path => {
    try {
      const real = realpathSync(path)
      return !protectedRoots.some(root => inside(root, real)) && statSync(real).isDirectory()
    } catch { return false }
  })
  const find = (name: string) => {
    for (const path of paths) {
      const executable = canonicalExecutable(join(path, name), protectedRoots)
      if (executable) return executable
    }
  }
  const override = process.env.YSS_PI_EXECUTABLE?.trim() || login.YSS_PI_EXECUTABLE?.trim()
  if (override && !isAbsolute(override)) {
    throw new WorkbenchError('NOT_READY', 'YSS_PI_EXECUTABLE 须使用 Pi 的绝对路径。', 503)
  }
  const executable = override ? canonicalExecutable(override, protectedRoots) : find('pi')
  if (!executable) {
    throw new WorkbenchError('NOT_READY', override
      ? 'YSS_PI_EXECUTABLE 指向的 Pi 无法执行或位于受保护目录。'
      : '未找到可执行的 Pi。请安装 Pi CLI 后重新检测，或通过 YSS_PI_EXECUTABLE 指定绝对路径。', 503)
  }

  const configured = process.env.PI_CODING_AGENT_DIR?.trim()
  const loginConfig = login.PI_CODING_AGENT_DIR?.trim()
  const rawConfig = configured || loginConfig || join(home, '.pi', 'agent')
  const path = rawConfig.startsWith('~/') ? join(home, rawConfig.slice(2)) : resolve(configured ? process.cwd() : home, rawConfig)
  let configDir = path
  try { configDir = realpathSync(path) } catch { /* Pi can initialize a missing configuration directory. */ }
  if (protectedRoots.some(root => inside(root, configDir))) {
    throw new WorkbenchError('INVALID_INPUT', 'Pi 配置目录须位于工作台数据目录之外。')
  }

  const hostNode = find(process.platform === 'win32' ? 'node.exe' : 'node')
  const node = hostNode ?? canonicalExecutable(process.execPath, protectedRoots) ?? null
  const usesNode = hasNodeShebang(executable)
  if (usesNode && !node) throw new WorkbenchError('NOT_READY', '已找到 Pi，但缺少可执行的 Node.js。', 503)
  const pathWithNode = !hostNode && node ? [...new Set([...paths, dirname(node)])] : paths
  return {
    executable,
    command: usesNode && node ? node : executable,
    args: usesNode ? [executable] : [],
    node,
    configDir,
    path: pathWithNode.join(delimiter) || (process.platform === 'win32' ? '' : '/usr/bin:/bin'),
  }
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
