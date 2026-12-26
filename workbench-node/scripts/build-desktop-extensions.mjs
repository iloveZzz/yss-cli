// Release-time only. Package independently of the app and never read a stale runtime/ directory.
import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, sign } from 'node:crypto'
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import prepareMemory from '../claude-mem/prepare.mjs'

const cuaVersion = '0.84.1'
const cuaArchiveSha256 = 'bd5d1750cb4e175400a600a9c80ec45e8472e839785a64535923d9fea61f9db1'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const run = (program, args) => execFileSync(program, args, { stdio: 'inherit', env: { COPYFILE_DISABLE: '1' } })

function prepareCua(stage, archive) {
  const name = `cua-driver-rs-${cuaVersion}-darwin-universal`
  const tarball = join(stage, name + '.tar.gz')
  copyFileSync(archive, tarball)
  if (sha256(readFileSync(tarball)) !== cuaArchiveSha256) throw new Error('Cua Driver 归档摘要不匹配。')
  run('/usr/bin/tar', ['-xzf', tarball, '-C', stage, ...['CuaDriver.app', 'LICENSE', 'THIRD_PARTY_NOTICES.md'].map(part => join(name, part))])
  const root = join(stage, name)
  // Keep the complete original app, including its signed helper and stapled ticket.
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', join(root, 'CuaDriver.app')])
  return root
}

function prepareSearch(stage) {
  const root = join(stage, 'claude-mem')
  prepareMemory(root)
  rmSync(join(root, 'build-key'))
  const modules = join(root, 'node_modules')
  for (const dir of ['.bin', '@huggingface/transformers/src']) {
    rmSync(join(modules, dir), { recursive: true, force: true })
  }
  for (const path of readdirSync(modules, { recursive: true })) {
    if (/\.(?:map|d\.[cm]?ts)$/.test(path) ||
        /^@huggingface\/transformers\/dist\/(?:transformers(?:\.web|\.node)?(?:\.min)?\.js|transformers\.node\.min\.[cm]js|ort-wasm-simd-threaded\.jsep\.mjs)$/.test(path)) {
      rmSync(join(modules, path))
    }
  }
  const worker = join(root, 'worker.mjs')
  run(process.execPath, [worker, '--verify'])
  run(process.execPath, [worker, '--verify', '--legacy-cls'])
  return root
}

function treeDigest(root) {
  const hash = createHash('sha256')
  for (const name of readdirSync(root, { recursive: true }).sort()) {
    const path = join(root, name)
    const stat = lstatSync(path)
    if (stat.isDirectory()) continue
    if (!stat.isFile() || stat.nlink !== 1 || name.startsWith('._') || name.includes('/._')) {
      throw new Error('扩展包包含不支持的文件类型或元数据 ' + name)
    }
    hash.update(JSON.stringify([name, sha256(readFileSync(path))]) + '\n')
  }
  return hash.digest('hex')
}

function envelope(value, key) {
  const bytes = Buffer.from(JSON.stringify(value))
  return JSON.stringify({ payload: bytes.toString('base64'), signature: sign(null, bytes, key).toString('base64') }) + '\n'
}

function pack(stage, root, id, version, key) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('无效的扩展版本。')
  const treeSha256 = treeDigest(root)
  const archive = join(stage, id + '.tgz')
  run('/usr/bin/tar', ['--format', 'ustar', '--no-mac-metadata', '--no-xattrs', '--no-acls', '--no-fflags', '-czf', archive, '-C', root, '.'])
  const bytes = readFileSync(archive)
  const file = `${id}-${version}.yssext`
  const manifest = {
    id, version, platform: 'darwin', arch: 'arm64', minHost: '0.1.2', file,
    size: bytes.length, sha256: sha256(bytes), treeSha256,
  }
  writeFileSync(join(stage, 'out', file), Buffer.concat([Buffer.from(envelope(manifest, key)), bytes]))
  return manifest
}

const { YSS_EXTENSION_SIGNING_KEY: signingKey, YSS_CUA_DRIVER_ARCHIVE: archive } = process.env
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('需要 macOS ARM64 构建环境。')
if (!signingKey || !archive || !process.argv[2]) {
  throw new Error('请指定 YSS_EXTENSION_SIGNING_KEY、YSS_CUA_DRIVER_ARCHIVE 和新的输出目录。')
}
const key = createPrivateKey(readFileSync(signingKey))
if (key.asymmetricKeyType !== 'ed25519') throw new Error('请使用 Ed25519 签名私钥。')
const output = resolve(process.argv[2])
if (existsSync(output)) throw new Error('请指定不存在的目录，避免覆盖已发布的扩展包。')
mkdirSync(dirname(output), { recursive: true })
const stage = mkdtempSync(join(dirname(output), '.yss-extensions-'))
const out = join(stage, 'out')
try {
  mkdirSync(out)
  const cua = prepareCua(stage, archive)
  const search = prepareSearch(stage)
  const packages = [
    pack(stage, search, 'claude-mem', JSON.parse(readFileSync(join(search, 'assets.json'))).version, key),
    pack(stage, cua, 'cua-driver', cuaVersion, key),
  ]
  writeFileSync(join(out, 'extensions.json'), envelope({ schema: 1, packages }, key))
  renameSync(out, output)
  console.log('已生成签名扩展包和索引', output)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
