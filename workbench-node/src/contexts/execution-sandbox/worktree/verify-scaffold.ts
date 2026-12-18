import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  readdirSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, basename, isAbsolute, delimiter } from 'node:path'
import { sha256 } from '../../../protocol.js'

// The source of this allowlist is the server-side CLI preview, never an edited project or client command.
export async function verifyScaffold(
  root: string,
  files: Record<string, string>,
  web: boolean,
  start: boolean,
  guard: () => void,
  signal: AbortSignal,
) {
  const cwd = mkdtempSync(join(tmpdir(), 'yss-build-'))
  const env = {
    PATH: (process.env.PATH ?? '').split(delimiter).filter(isAbsolute).join(delimiter),
    HOME: homedir(),
    JAVA_HOME: process.env.JAVA_HOME,
    COREPACK_ENABLE_NETWORK: '0',
    npm_config_offline: 'true',
    npm_config_manage_package_manager_versions: 'false',
    npm_config_update_notifier: 'false',
    NO_COLOR: '1',
    CI: 'true',
  }
  let stage = '准备临时副本'
  let state: 'failed' | 'blocked' = 'blocked'
  const digest = sha256(JSON.stringify(files))
  const result = (status: 'failed' | 'blocked' | 'passed', message: string) => ({
    status,
    message,
    digest,
    checkedAt: new Date().toISOString(),
  })
  async function execute(program: string, args: string[], serve = false) {
    guard()
    signal.throwIfAborted()
    const child = spawn(program, args, {
      cwd,
      env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    let log = ''
    const collect = (b: Buffer) => {
      log = (log + b.toString()).slice(-16384)
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    const stop = (sig: NodeJS.Signals = 'SIGTERM') => {
      if (!child.pid || child.exitCode !== null || child.signalCode) return
      try {
        if (process.platform === 'win32') child.kill(sig)
        else process.kill(-child.pid, sig)
      } catch {
        /* exited */
      }
    }
    const cancel = () => stop('SIGKILL')
    const timer = setTimeout(cancel, serve ? 45000 : 120000)
    signal.addEventListener('abort', cancel, { once: true })
    const exit = once(child, 'close').then(
      ([code]) => code as number | null,
      () => null,
    )
    try {
      if (serve) {
        while (child.exitCode === null && !child.signalCode && child.pid && !signal.aborted) {
          const port = (web ? /http:\/\/127\.0\.0\.1:(\d+)/ : /started on port (\d+)/i).exec(log)?.[1]
          if (port) {
            const response = await fetch('http://127.0.0.1:' + port + (web ? '/' : '/actuator/health'), {
              signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
              redirect: 'error',
            }).catch(() => undefined)
            if (
              response?.ok &&
              (web
                ? (await response.text()).includes('id="app"')
                : ((await response.json()) as { status: string }).status === 'UP')
            )
              return
          }
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
      }
      const code = await exit
      if (serve || code !== 0) {
        if (
          code !== null &&
          !/offline mode|not available|not found|offline_meta|no_offline|java_home|cannot access|not been downloaded/i.test(
            log,
          )
        )
          state = 'failed'
        stage += code === null ? '（工具不可用、已取消或超时）' : '（退出码 ' + code + '）'
        throw new Error()
      }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      stop()
      const force = setTimeout(cancel, 1800)
      await exit
      clearTimeout(force)
    }
  }
  try {
    for (const [file, hash] of Object.entries(files)) {
      if (isAbsolute(file) || file.split(/[\\/]/).some((s) => ['', '.', '..', '.git', '.yss'].includes(s)))
        throw new Error()
      const src = join(root, file)
      if (realpathSync(src) !== src) throw new Error()
      const bytes = readFileSync(src)
      if (sha256(bytes) !== hash) throw new Error()
      const dest = join(cwd, file)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, bytes, { flag: 'wx', mode: file === 'mvnw' ? 0o700 : 0o600 })
    }
    if (web) {
      stage = '冻结依赖安装'
      if (!files['pnpm-lock.yaml']) throw new Error()
      await execute('pnpm', [
        'install',
        '--offline',
        '--ignore-workspace',
        '--frozen-lockfile',
        '--ignore-scripts',
      ])
      stage = '前端类型检查'
      await execute('pnpm', ['typecheck'])
      stage = '前端构建'
      await execute('pnpm', ['build'])
      if (!existsSync(join(cwd, 'dist/index.html'))) throw new Error()
      if (start) {
        stage = '页面入口自检'
        await execute(
          'node',
          ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '0'],
          true,
        )
      }
    } else {
      // Only use the exact wrapper distribution in the local cache. Never trigger a wrapper download.
      stage = '本机 Maven Wrapper 缓存核对'
      const props = readFileSync(join(cwd, '.mvn/wrapper/maven-wrapper.properties'), 'utf8')
      const url = props.match(/^distributionUrl=(https:\S+)$/m)?.[1]
      if (!url) throw new Error()
      const hash = [...url].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 0).toString(16)
      const bin = join(homedir(), '.m2/wrapper/dists', basename(url, '-bin.zip'), hash, 'bin/mvn')
      if (!existsSync(bin)) throw new Error()
      stage = '后端离线构建'
      await execute(bin, ['-o', '-DskipTests', ...(start ? ['-Pscaffold-local'] : []), 'clean', 'package'])
      if (start) {
        stage = '内存库健康自检'
        const entry = Object.keys(files).find((file) => /^[^/]+-(bootstrap|server)\/pom\.xml$/.test(file))
        if (!entry) throw new Error()
        const target = join(cwd, dirname(entry), 'target')
        const jar = readdirSync(target).find(
          (file) => file.endsWith('.jar') && !/-(sources|javadoc)\.jar$/.test(file),
        )
        if (!jar) throw new Error()
        await execute(
          env.JAVA_HOME ? join(env.JAVA_HOME, 'bin/java') : 'java',
          [
            '-jar',
            join(target, jar),
            '--spring.profiles.active=scaffold-local',
            '--server.address=127.0.0.1',
            '--server.port=0',
          ],
          true,
        )
      }
    }
    guard()
    return result(
      'passed',
      (web ? '冻结依赖、类型检查、构建通过' : '离线构建通过') +
        (start ? (web ? ' · 页面可达，已停止' : ' · 健康 UP，已停止') : ' · 未启动'),
    )
  } catch {
    signal.throwIfAborted()
    guard()
    return result(
      state,
      stage + (String(state) === 'blocked' ? '受阻，请核对本机工具链和依赖缓存' : '失败，保留生成文件'),
    )
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
