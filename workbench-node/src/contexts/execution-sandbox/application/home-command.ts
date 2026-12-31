import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, delimiter } from 'node:path'
import { WorkbenchError } from '../../../protocol.js'
import { prepareTrialCapture } from './home-readback.js'

const sandbox = '/usr/bin/sandbox-exec'
const runtimeRoots = ['/usr', '/bin', '/sbin', '/System', '/Library/Apple', '/Library/Frameworks', '/opt/homebrew', '/private/etc']
// The child inherits a pipe from Workbench. Its read end closes even if Workbench crashes.
const supervisedCommand = `
  const {spawn} = require('node:child_process');
  const [program, ...argv] = process.argv.slice(1);
  const cleanup = process.env.YSS_TEST_CLEANUP === '1';
  if (cleanup) process.on('SIGTERM', () => {});
  delete process.env.YSS_TEST_CLEANUP;
  const stop = () => { try { process.kill(-process.pid, 'SIGKILL'); } catch { process.exit(1); } };
  let closing = false;
  const disconnected = () => {
    if (closing) return;
    closing = true;
    if (!cleanup) return stop();
    // Let the approved wrapper reach its finally block even if the desktop
    // application itself was closed and only the pipe reports the shutdown.
    try { process.kill(-process.pid, 'SIGTERM'); } catch { return stop(); }
    setTimeout(stop, 10000);
  };
  process.stdin.on('end', disconnected).on('error', disconnected).resume();
  const child = spawn(program, argv, {stdio:['ignore','inherit','inherit']});
  child.once('error', error => { process.stderr.write(error.message + '\\n'); process.exit(127); });
  child.once('exit', (code, signal) => {
    if (signal && !cleanup) process.kill(process.pid, signal);
    else process.exit(code ?? 1);
  });
`;
const runtimePath = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
export const runnerPath = (required:boolean) => required ? runtimePath :
  [...new Set([...(process.env.PATH ?? '').split(delimiter).filter(Boolean), ...runtimePath])]

export function homeCommandAvailable(sandboxMode: 'off' | 'required' = 'off') {
  if (sandboxMode === 'required') {
    return process.platform === 'darwin' && existsSync(sandbox)
  }
  return true
}

export async function runHomeCommand(
  root: string,
  argv: readonly string[],
  signal: AbortSignal,
  authorize: () => Promise<void>,
  options: { onStarted?: () => void, timeoutMs?: number, sandboxMode?: 'off' | 'required',
    testRunner?: boolean; excludeRoots?:string[]; cleanup?:boolean; loopback?:boolean
    collect?: (directory:string)=>void
    /** Read-only local rechecks have no project writes or network, even on loopback. */
    observationOnly?:boolean
    /** Only for Workbench-created service fixtures in a disposable copy. */
    serviceFixture?: {
      env:Record<string,string>; readOnly:string[]; ports:number[]; server?:boolean
    } } = {},
) {
  const service=options.serviceFixture
  const useSandbox = !!service || options.observationOnly || options.sandboxMode === 'required'
  if (useSandbox && !homeCommandAvailable('required')) {
    throw new WorkbenchError('NOT_READY', '当前宿主缺少特别指定的 Home 命令沙箱隔离能力。', 503)
  }
  const executable = argv[0]
  if (!executable || (!/^[A-Za-z0-9_.+-]+$/.test(executable) && !(options.testRunner && executable === './mvnw'))) {
    throw new WorkbenchError('INVALID_INPUT', '请用程序名和独立参数指定命令。', 400)
  }
  // Remote actions belong to the user's explicitly authorized Git, deployment or publication entry.
  if (['open', 'osascript', 'sudo', 'ssh', 'scp', 'kubectl', 'docker', 'nerdctl', 'gh', 'glab'].includes(executable) ||
      executable === 'git' && argv.slice(1).some(arg => ['push', 'commit', 'fetch', 'pull', 'clone'].includes(arg))) {
    throw new WorkbenchError('FORBIDDEN', '该动作请使用相应的 Git 或交付入口。', 403)
  }
  const install = executable === 'pnpm' && argv[1] === 'install'
  const allowedInstallFlags = new Set(['--offline', '--prefer-offline', '--frozen-lockfile', '--prod', '--dev'])
  if (install && argv.slice(2).some(flag => !allowedInstallFlags.has(flag))) {
    throw new WorkbenchError('INVALID_INPUT', '安装依赖只接受工程锁文件与常规安装参数。', 400)
  }
  const command = install
    ? [...argv, '--ignore-scripts', '--ignore-pnpmfile', '--package-import-method=copy']
    : argv
  signal.throwIfAborted()
  await authorize()
  signal.throwIfAborted()
  const executableNode = realpathSync(process.execPath)
  const scratch = useSandbox || options.collect ? realpathSync(mkdtempSync(join(tmpdir(), 'yss-home-command-'))) : null
  try {
    const capture = options.collect && scratch ? mkdtempSync(join(scratch,'readback-')) : undefined
    const fixture = capture && scratch && options.testRunner && executable==='node' && prepareTrialCapture(scratch,capture)
    // Vitest replaces execArgv on its workers. Pass the fixture directly to
    // those workers, never through an inherited NODE_OPTIONS value.
    // The macOS /usr/bin/java selector can choose another installed JDK.
    // Pin only the same locally verified JDK granted to this isolated probe.
    const java=service?.env.JAVA_HOME
    const pinnedJava=options.observationOnly && executable==='java' && java &&
      /^\/Library\/Java\/JavaVirtualMachines\/[\w.+-]+\/Contents\/Home$/.test(java) &&
      service.readOnly.includes(java) && realpathSync(java)===java ? join(java,'bin','java') : undefined
    const invocation = pinnedJava ? [pinnedJava,...command.slice(1)]
      : (options.observationOnly || service) && executable==='node' ? [executableNode,...command.slice(1)]
      : !fixture ? command : command[1]==='node_modules/vitest/vitest.mjs'
      ? [...command,'--execArgv=--require='+fixture]
      : [executable,'--require',fixture,...command.slice(1)]
    // For a standalone observation, deny access to every other member at
    // the OS boundary. Never relax a channel that already requires confinement.
    const fence = !useSandbox && options.testRunner && options.excludeRoots
    const spawnCmd = useSandbox || fence ? sandbox : executableNode
    const spawnArgs = useSandbox
      ? [
          '-D', 'ROOT=' + root, '-D', 'SCRATCH=' + scratch!, '-D', 'NODE=' + executableNode,
          '-D', 'REPO_CONTEXT=' + join(root, 'CONTEXT.md'), '-D', 'REPO_FACTS=' + join(root, 'docs/project-facts.md'),
          ...(service?.readOnly.map((p,i)=>['-D','RUNTIME'+i+'='+p]).flat() ?? []),
          '-p', [
            '(version 1)', options.observationOnly || service ? '(deny default (with errno ENOENT))' : '(deny default)',
            '(import "system.sb")', '(allow process-fork process-exec*)',
            '(allow signal (target same-sandbox))', '(allow sysctl-read)', '(allow file-read-metadata)',
            '(allow mach-lookup)',
            '(deny mach-lookup (global-name-prefix "com.apple.security.") (global-name "com.apple.SecurityServer") (global-name "com.apple.coreservices.launchservicesd"))',
            '(deny network*)',
            ...(service ? [
              ...service.readOnly.map((_,i)=>'(allow file-read* file-map-executable (subpath (param "RUNTIME'+i+'")))'),
              ...service.ports.map(port=>'(allow network-outbound (remote tcp "localhost:'+port+'"))'),
              ...(service.server ? [
                '(allow network-bind (local tcp "localhost:*"))',
                '(allow network-inbound (local tcp "localhost:*"))',
              ] : []),
            ] : !options.observationOnly ? [
              '(allow network-outbound (remote tcp "localhost:*") (remote udp "localhost:*"))',
              ...(install && !argv.includes('--offline') ? ['(allow network-outbound (remote tcp "*:443") (remote udp "*:53"))'] : []),
              '(allow network-bind (local tcp "localhost:*") (local udp "localhost:*"))',
              '(allow network-inbound (local tcp "localhost:*") (local udp "localhost:*"))',
            ] : []),
            '(allow file-read* file-map-executable ' + runtimeRoots.map(path => '(subpath "' + path + '")').join(' ') + ')',
            '(allow file-read* file-map-executable (literal (param "NODE")))',
            '(allow file-read* file-write* file-map-executable (subpath (param "ROOT")) (subpath (param "SCRATCH")))',
            '(allow file-read* (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random"))',
            '(allow file-write-data (literal "/dev/null"))',
            '(deny file-link)',
            '(deny file-read* file-write* (regex #"/[.](grok|claude|cursor)(/|$)") (require-all (subpath (param "ROOT")) (regex #"/[.]env([./]|$)")) (regex #"/[^/]+[.](pem|key|p12|pfx)$") (regex #"/([.]npmrc|[.]netrc|[.]mcp[.]json|[.]gitmodules)$"))',
            '(deny file-write* (regex #"/[.]git(/|$)") (literal (param "REPO_CONTEXT")) (literal (param "REPO_FACTS")))',
            ...(options.observationOnly ? [
              '(deny file-write* (subpath (param "ROOT")))',
              '(deny file-read* (require-all (subpath (param "ROOT")) (regex #"/[.](git|yss|ssh|gnupg|aws|config)(/|$)")))',
            ] : []),
          ].join('\n'),
          executableNode, '-e', supervisedCommand, '--', ...invocation,
        ]
      : fence ? [
        ...fence.flatMap((path,i)=>['-D','PEER'+i+'='+path]),
        '-D','ROOT='+root,
        '-p',[
          '(version 1)', '(allow default)',
          ...fence.map((_,i)=>'(deny file-read* file-write* (subpath (param "PEER'+i+'")))' ),
          '(deny network-outbound (remote tcp "*:*") (remote udp "*:*"))',
          ...(options.loopback ? ['(allow network-outbound (remote tcp "localhost:*"))'] : []),
          '(deny file-write* (subpath (param "ROOT")))',
          '(allow file-write* (require-all (subpath (param "ROOT")) (regex #"/(target|node_modules/[.]vite[^/]*)(/|$)")))',
          '(deny file-write* (regex #"/[.]git(/|$)"))',
        ].join('\n'), executableNode,'-e',supervisedCommand,'--',...invocation,
      ] : ['-e', supervisedCommand, '--', ...invocation]
    const directPath = runnerPath(false).join(delimiter)
    // Native tests need local runtimes and caches, never the desktop server's
    // model credentials, proxy tokens, Node preload flags or inherited agents.
    const testEnv = /^(?:HOME|USER|LOGNAME|TMPDIR|TEMP|TMP|LANG|SystemRoot|ComSpec|USERPROFILE|APPDATA|LOCALAPPDATA|JAVA_HOME|MAVEN_USER_HOME|XDG_CACHE_HOME|PLAYWRIGHT_BROWSERS_PATH|ELECTRON_RUN_AS_NODE)$/i
    const spawnEnv = useSandbox
      ? {
          PATH: runtimePath.join(delimiter),
          HOME: scratch!,
          TMPDIR: scratch!,
          LC_ALL: 'en_US.UTF-8',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_TERMINAL_PROMPT: '0',
          CI: '1',
          ...(service?.env ?? {}),
        }
      : {
          ...(options.testRunner
            ? Object.fromEntries(Object.entries(process.env).filter(([name])=>testEnv.test(name)))
            : process.env),
          ...(options.cleanup ? { YSS_TEST_CLEANUP:'1' } : {}),
          PATH: directPath,
          LC_ALL: 'en_US.UTF-8',
          GIT_TERMINAL_PROMPT: '0',
          CI: '1',
        }
    const result = await new Promise<{ code: number | null, signal: NodeJS.Signals | null, output: string, truncated?: boolean, reason?: string }>((resolve, reject) => {
      const child = spawn(spawnCmd, spawnArgs, {
        cwd: root,
        env: capture ? {...spawnEnv,YSS_TEST_EVIDENCE_DIR:capture} : spawnEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      })
      let output = ''
      let reason: string | undefined
      let checking = false
      let ended = false
      let killTimer: NodeJS.Timeout | undefined
      const kill = (signalName: NodeJS.Signals) => {
        if (!child.pid) return
        try {
          if (process.platform !== 'win32') process.kill(-child.pid, signalName)
          else child.kill(signalName)
        } catch { /* Already gone. */ }
      }
      const stop = (cause: string) => {
        if (ended || reason) return
        reason = cause
        kill('SIGTERM')
        killTimer = setTimeout(() => kill('SIGKILL'), options.cleanup ? 10000 : 1500)
      }
      const abort = () => stop('命令已取消。')
      let truncated = false
      const cap = options.testRunner ? 3_000_000 : 24000
      const append = (data: string) => {
        truncated ||= output.length + data.length > cap
        output = (output + data).slice(-cap)
      }
      child.stdout.setEncoding('utf8').on('data', append)
      child.stderr.setEncoding('utf8').on('data', append)
      const limit = setTimeout(() => stop('命令超时。'), options.timeoutMs ?? 240000)
      const recheck = setInterval(() => {
        if (checking || reason) return
        checking = true
        void authorize().catch(() => stop('工程范围或授权已变化，命令已停止。')).finally(() => { checking = false })
      }, 1000)
      const clean = () => {
        ended = true
        signal.removeEventListener('abort', abort)
        clearInterval(recheck)
        clearTimeout(limit)
        if (killTimer) clearTimeout(killTimer)
        kill('SIGKILL')
      }
      child.stdin.on('error', () => { /* The command may already have exited. */ })
      child.once('spawn', () => {
        try { options.onStarted?.() }
        catch { stop('命令启动记录未保存，已停止执行。') }
      })
      child.once('error', error => { clean(); reject(error) })
      child.once('close', (code, childSignal) => {
        clean()
        resolve({ code, signal: childSignal, output, ...(truncated ? {truncated} : {}), ...(reason ? { reason } : {}) })
      })
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    })
    if (capture && !result.reason && !result.signal && !result.truncated && result.code!==null) {
      signal.throwIfAborted()
      await authorize()
      options.collect?.(capture)
    }
    return result
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true })
  }
}
