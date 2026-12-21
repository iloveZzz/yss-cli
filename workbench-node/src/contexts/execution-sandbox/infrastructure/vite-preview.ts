import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, relative, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { EmbeddedBrowserBridge } from './embedded-browser-bridge.js'
import { prototypeDigest } from './gui-prototype-preview.js'

const run = promisify(execFile)
const managedPids = new Set<number>()
const registry = new Map<string, Promise<Instance | undefined>>()
type Instance = {
  address: string
  child?: ChildProcess
  identity: () => Promise<boolean>
  refs: number
  partition: string
  timer?: NodeJS.Timeout
  closed?: boolean
}
type Request = {
  root: string
  file: string
  scope: string
  launch: boolean
  allowed: (url: string) => boolean
  bridge: EmbeddedBrowserBridge
}

export function viteEntry(file: string, root?: string) {
  if (!root || !prototypeDigest(root, file) || !/^prototypes[/\\][^/\\]+[/\\]index\.html$/.test(relative(root, file)))
    return
  const dir = dirname(file)
  try {
    const pkg = join(dir, 'package.json')
    if (!lstatSync(pkg).isFile() || lstatSync(pkg).size > 65536) return
    const meta = JSON.parse(readFileSync(pkg, 'utf8'))
    if (!(meta.dependencies?.vite || meta.devDependencies?.vite)) return
    const src = readFileSync(file, 'utf8').match(/<script\b[^>]*\bsrc=["'](\.?\/src\/[\w./-]+\.[cm]?[jt]sx?)["']/i)?.[1]
    if (src && !src.includes('..')) return { dir, src }
  } catch {
    return
  }
}

// Only examine processes whose working directory is the authorized prototype.
// Never adopt a service by port, title, or an HTTP response alone.
async function local(command: string, ...args: string[]) {
  try {
    return (await run(command, args, { timeout: 1800, maxBuffer: 65536, windowsHide: true })).stdout.trim()
  } catch {
    return ''
  }
}
async function listener(pid: number) {
  if (process.platform === 'win32') {
    const table = await local(
      join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'netstat.exe'),
      '-ano',
      '-p',
      'tcp',
    )
    return [...table.matchAll(/127\.0\.0\.1:(\d+)\s+\S+\s+LISTENING\s+(\d+)/g)]
      .filter((m) => Number(m[2]) === pid)
      .map((m) => Number(m[1]))
  }
  const info = await local('/usr/sbin/lsof', '-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn')
  return [...info.matchAll(/^n127\.0\.0\.1:(\d+)$/gm)].map((m) => Number(m[1]))
}
async function isEntry(url: string, src: string) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1300), redirect: 'error' })
    if (!res.ok || !res.body) return false
    const reader = res.body.getReader()
    const first = await reader.read()
    await reader.cancel()
    const html = Buffer.from(first.value ?? []).toString()
    return html.includes('/@vite/client') && html.includes(src.replace(/^\./, ''))
  } catch {
    return false
  }
}
async function discover(dir: string, src: string, r: Request): Promise<Instance | undefined> {
  if (process.platform !== 'darwin') return
  const info = await local('/usr/sbin/lsof', '-nP', '-a', '-d', 'cwd', '-u', String(process.getuid!()), '-Fpcn', dir)
  for (const match of [...info.matchAll(/^p(\d+)\ncnode\nfcwd\nn(.+)$/gm)].slice(0, 12)) {
    if (match[2] !== dir) continue
    const pid = Number(match[1])
    if (managedPids.has(pid)) continue
    const describe = () => local('/bin/ps', '-p', String(pid), '-o', 'lstart=,command=')
    const cmd = await describe()
    if (
      !/\/vite\/bin\/vite\.js(?:\s|$)|\/\.bin\/vite(?:\s|$)/.test(cmd) ||
      /\s(?:preview|--config|-c|--root)(?:=|\s|$)/.test(cmd)
    )
      continue
    const ports = await listener(pid)
    if (ports.length !== 1) continue
    const address = 'http://127.0.0.1:' + ports[0] + '/'
    if (!r.allowed(address) || !(await isEntry(address, src))) continue
    const identity = async () => (await describe()) === cmd && (await listener(pid)).includes(ports[0]!)
    if (await identity()) return { address, identity, refs: 0, partition: 'ephem-vite-' + randomUUID() }
  }
}
function reservePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      server.close(() => (addr && typeof addr === 'object' ? resolve(addr.port) : reject()))
    })
  })
}
function stop(s: Instance) {
  s.closed = true
  clearTimeout(s.timer)
  if (s.child && s.child.exitCode === null && !s.child.killed) s.child.kill()
}
async function start(r: Request): Promise<Instance | undefined> {
  const entry = viteEntry(r.file, r.root)
  if (!entry) return
  const { dir, src } = entry
  const borrowed = await discover(dir, src, r)
  if (borrowed) return borrowed
  if (!r.launch) return
  const bin = realpathSync(join(dir, 'node_modules/vite/bin/vite.js'))
  if (!bin.startsWith(join(dir, 'node_modules') + sep)) return
  const port = await reservePort()
  const address = 'http://127.0.0.1:' + port + '/'
  if (!r.allowed(address) || !viteEntry(r.file, r.root)) return
  // No package scripts, shell interpolation or inherited provider credentials.
  const child = spawn(process.execPath, [bin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: dir,
    shell: false,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TMPDIR: process.env.TMPDIR,
      ELECTRON_RUN_AS_NODE: '1',
      BROWSER: 'none',
    },
  })
  let alive = true
  const pid = child.pid
  if (pid) managedPids.add(pid)
  const ended = () => {
    alive = false
    if (pid) managedPids.delete(pid)
  }
  child.once('error', ended)
  child.once('exit', ended)
  const identity = async () =>
    !!(alive && child.pid && child.exitCode === null && !child.killed && (await listener(child.pid)).includes(port))
  for (let i = 0; i < 50 && alive && r.allowed(address); i++) {
    await wait(150)
    if ((await isEntry(address, src)) && (await identity()))
      return { address, child, identity, refs: 0, partition: 'ephem-vite-' + randomUUID() }
  }
  if (alive) child.kill()
}

export async function acquireVitePreview(r: Request) {
  const key = JSON.stringify([r.scope, r.root, r.file, r.launch])
  for (let n = 0; n < 2; n++) {
    let pending = registry.get(key)
    if (!pending) {
      pending = start(r).catch(() => undefined)
      registry.set(key, pending)
    }
    const s = await pending
    if (!s || s.closed || !(await s.identity())) {
      if (pending === registry.get(key)) registry.delete(key)
      if (!s) return
      if (!s.refs) stop(s)
      continue
    }
    if (s.closed || pending !== registry.get(key)) continue
    s.refs++
    clearTimeout(s.timer)
    const collect = async () => {
      if (s.refs || s.closed) return
      const ping = await r.bridge
        .callRpc(
          'ping',
          { previewPartition: s.partition, previewOrigin: new URL(s.address).origin },
          { timeoutMs: 2000 },
        )
        .catch(() => undefined)
      if (s.refs || s.closed) return
      if (ping?.ok && ping.result?.previewInUse && (await s.identity())) {
        s.timer = setTimeout(collect, 3000).unref()
        return
      }
      if (!s.refs) {
        stop(s)
        if (registry.get(key) === pending) registry.delete(key)
      }
    }
    let released = false
    const release = () => {
      if (released) return
      released = true
      if (--s.refs === 0 && !s.closed) s.timer = setTimeout(collect, 1500).unref()
    }
    if (!r.allowed(s.address)) {
      release()
      return
    }
    return {
      url: s.address,
      partition: s.partition,
      managed: !!s.child,
      release,
      verify: async () => !released && !s.closed && r.allowed(s.address) && (await s.identity()),
      active: () =>
        !released &&
        !s.closed &&
        (!s.child || (s.child.exitCode === null && !s.child.killed && s.child.signalCode === null)),
    }
  }
}
export function shutdownVitePreviews() {
  for (const pending of registry.values())
    void pending.then((s) => {
      if (s) stop(s)
    })
  registry.clear()
}
