import { execFile } from 'node:child_process'
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { readLocal } from '../../kernel/app-paths.js'
import { digest, WorkbenchError } from '../../protocol.js'

export const component = z.enum(['claude-mem', 'cua-driver'])
export type Component = z.infer<typeof component>
export const version = z.string().regex(/^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/)
const maxPackage = 320 * 1024 * 1024
const headerLimit = 16 * 1024
const metadata = z.object({
  id: component, version, platform: z.literal('darwin'), arch: z.literal('arm64'),
  minHost: version, file: z.string(), size: z.int().positive().max(maxPackage),
  sha256: digest, treeSha256: digest,
}).refine(m => m.file === m.id + '-' + m.version + '.yssext')
export type Manifest = z.infer<typeof metadata>
export const envelope = z.object({ payload: z.base64(), signature: z.base64() })
export type Envelope = z.infer<typeof envelope>
export type Trust = { key?: KeyObject, url?: URL, host: string }
export const invalid = (message: string) => new WorkbenchError('INVALID_INPUT', message)
const run = promisify(execFile)

export function readTrust(host: string): Trust {
  // Packaged apps trust only their own resource. An alternate feed must use the same key.
  const bin = dirname(process.execPath)
  const file = basename(bin) === 'node-runtime'
    ? join(bin, '..', 'desktop-extensions.json')
    : process.env.YSS_EXTENSIONS_CONFIG
  if (!file) return { host }
  try {
    const config = JSON.parse(readLocal(file, 16 * 1024).toString())
    if (!config.publicKey) return { host }
    const key = createPublicKey(config.publicKey)
    if (key.asymmetricKeyType !== 'ed25519') return { host }
    const source = process.env.YSS_EXTENSIONS_CATALOG_URL?.trim() || config.catalogUrl
    const url = source && URL.canParse(source) ? new URL(source) : undefined
    return { host, key, url: url?.protocol === 'https:' && !url.username && !url.password ? url : undefined }
  } catch { return { host } }
}

export function compare(a: string, b: string) {
  const right = b.split('.').map(Number)
  for (const [i, n] of a.split('.').entries()) {
    if (Number(n) !== right[i]) return Number(n) - right[i]
  }
  return 0
}

function signedJson(raw: Envelope, trust: Trust) {
  if (!trust.key) throw invalid('此版本未配置扩展验签公钥。')
  const bytes = Buffer.from(raw.payload, 'base64')
  if (!verify(null, bytes, trust.key, Buffer.from(raw.signature, 'base64')))
    throw invalid('扩展签名校验失败，请使用可信来源的扩展包。')
  return JSON.parse(bytes.toString())
}

export function unpackManifest(raw: Envelope, trust: Trust) {
  const parsed = metadata.safeParse(signedJson(raw, trust))
  if (!parsed.success || compare(parsed.data.minHost, trust.host) > 0)
    throw invalid('扩展格式、系统架构或工作台版本不兼容。')
  return parsed.data
}

async function download(url: URL, signal: AbortSignal) {
  const response = await fetch(url, { signal, redirect: 'error', credentials: 'omit' })
  if (!response.ok || !response.body) throw invalid('扩展下载失败，请检查来源或改用离线包。')
  return response.body
}

export async function catalog(trust: Trust) {
  if (!trust.url) throw invalid('未配置在线扩展来源，请导入本地包。')
  const body = await download(trust.url, AbortSignal.timeout(15000))
  let index = Buffer.alloc(0)
  for await (const chunk of body) {
    if (index.length + chunk.byteLength > 128 * 1024) throw invalid('扩展清单过大。')
    index = Buffer.concat([index, chunk])
  }
  const data = signedJson(envelope.parse(JSON.parse(index.toString())), trust)
  const list = z.object({ schema: z.literal(1), packages: z.array(metadata).max(128) }).parse(data)
  return list.packages.filter(m => compare(m.minHost, trust.host) <= 0)
    .sort((a, b) => compare(b.version, a.version))
}

export async function receive(
  archive: string, id: Component, trust: Trust, source: AsyncIterable<Uint8Array> | Manifest,
  signal: AbortSignal, progress: (count: number, total: number) => void,
) {
  const remote = 'file' in source ? source : undefined
  const body = 'file' in source ? await download(new URL(source.file, trust.url), signal) : source
  const sha = createHash('sha256')
  let header = Buffer.alloc(0)
  let raw: Envelope | undefined
  let manifest: Manifest | undefined
  let received = 0
  const file = await open(archive, 'wx', 0o600)
  try {
    for await (const bytes of body) {
      signal.throwIfAborted()
      let chunk = bytes
      if (!manifest) {
        const end = chunk.indexOf(10)
        if (header.length + (end < 0 ? chunk.length : end) > headerLimit) throw invalid('无法识别扩展文件头。')
        header = Buffer.concat([header, end < 0 ? chunk : chunk.subarray(0, end)])
        if (end < 0) continue
        raw = envelope.parse(JSON.parse(header.toString()))
        manifest = unpackManifest(raw, trust)
        if (manifest.id !== id) throw invalid('所选扩展包和组件不匹配。')
        if (remote && JSON.stringify(remote) !== JSON.stringify(manifest))
          throw invalid('下载内容与签名目录不匹配，请重新检查更新。')
        chunk = chunk.subarray(end + 1)
      }
      received += chunk.length
      if (received > manifest.size) throw invalid('扩展文件大小与签名清单不符。')
      sha.update(chunk)
      await file.writeFile(chunk)
      progress(received, manifest.size)
    }
  } finally { await file.close() }
  if (!manifest || !raw || received !== manifest.size || sha.digest('hex') !== manifest.sha256)
    throw invalid('扩展包不完整或摘要不一致，请重新获取。')
  return { manifest, raw }
}

// Only run the system archiver on a fully authenticated payload. Accept regular files
// and directories, never symlinks, hard links, special files or absolute paths.
export async function extract(archive: string, dest: string, signal: AbortSignal) {
  const args = { env: { COPYFILE_DISABLE: '1', LC_ALL: 'C' }, timeout: 90000, signal, maxBuffer: 4 * 1024 * 1024 }
  const { stdout } = await run('/usr/bin/tar', ['-tzvf', archive], args)
  const names = new Set<string>()
  let bytes = 0
  for (const line of stdout.trimEnd().split('\n')) {
    const parts = line.split(/\s+/, 8)
    const start = line.indexOf(' ./')
    const path = line.slice(start + 3).replace(/\/$/, '')
    bytes += Number(parts[4])
    if (!/^[-d]/.test(line) || start < 0 || !Number.isSafeInteger(bytes) || bytes > 768 * 1024 * 1024 ||
        (path && (path.includes('\\') || path.split('/').some(p => !p || p === '.' || p === '..'))) ||
        names.has(path) || names.size > 20000) throw invalid('扩展包包含不支持的路径或文件。')
    names.add(path)
  }
  await mkdir(dest, { mode: 0o700 })
  await run('/usr/bin/tar', ['--no-same-owner', '--no-same-permissions', '-xzf', archive, '-C', dest], args)
}

export function driverPath(dir: string) {
  return join(dir, 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver')
}

export async function verifyFiles(dir: string, m: Manifest, signal: AbortSignal, selfTest: boolean) {
  const names: string[] = []
  async function walk(sub: string) {
    for (const entry of await readdir(join(dir, sub), { withFileTypes: true })) {
      const name = join(sub, entry.name)
      if (entry.isDirectory()) await walk(name)
      else if (entry.isFile()) names.push(name)
      else throw invalid('扩展目录含有异常链接或文件。')
    }
  }
  if (!(await lstat(dir)).isDirectory()) throw invalid('扩展安装目录异常。')
  await walk('')
  const tree = createHash('sha256')
  let bytes = 0
  for (const name of names.sort()) {
    signal.throwIfAborted()
    const path = join(dir, name)
    const stat = await lstat(path)
    if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o6000) throw invalid('扩展文件属性异常。')
    bytes += stat.size
    const hash = createHash('sha256')
    for await (const block of createReadStream(path, { signal })) hash.update(block)
    tree.update(JSON.stringify([name, hash.digest('hex')]) + '\n')
  }
  if (tree.digest('hex') !== m.treeSha256) throw invalid('扩展文件校验失败，请重新安装。')
  if (selfTest) {
    const opts = { env: {}, timeout: 90000, signal }
    if (m.id === 'claude-mem') {
      await run(process.execPath, [join(dir, 'worker.mjs'), '--verify'], { ...opts, cwd: dir })
    } else {
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', join(dir, 'CuaDriver.app')], opts)
      const v = await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', join(dir, 'CuaDriver.app/Contents/Info.plist')], opts)
      if (v.stdout.trim() !== m.version) throw invalid('桌面驱动版本与扩展包不匹配。')
    }
  }
  return bytes
}
