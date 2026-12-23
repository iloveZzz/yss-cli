// Package the Node running electron-builder. Do not reuse an old runtime/node.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import prepareMemory from '../claude-mem/prepare.mjs'

const runtime = resolve(dirname(fileURLToPath(import.meta.url)), '../runtime')
// The optional macOS bundle is pinned separately from standalone driver compatibility.
const cuaVersion = '0.84.1'
const cuaArchiveSha256 = 'bd5d1750cb4e175400a600a9c80ec45e8472e839785a64535923d9fea61f9db1'

export function prepareCuaDriver(archive) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('当前内嵌 Cua Driver 发行包仅用于 macOS ARM64 构建。')
  }
  mkdirSync(runtime, { recursive: true })
  const stage = mkdtempSync(join(runtime, '.cua-'))
  try {
    const release = `cua-driver-rs-${cuaVersion}-darwin-universal`
    const source = join(stage, release)
    const tarball = join(stage, release + '.tar.gz')
    copyFileSync(archive, tarball)
    if (createHash('sha256').update(readFileSync(tarball)).digest('hex') !== cuaArchiveSha256) {
      throw new Error(`Cua Driver 校验失败，请使用官方 ${release}.tar.gz。`)
    }
    const executable = 'CuaDriver.app/Contents/MacOS/cua-driver'
    const notices = ['LICENSE', 'THIRD_PARTY_NOTICES.md']
    execFileSync('/usr/bin/tar', ['-xzf', tarball, '-C', stage, ...[executable, ...notices].map(name => join(release, name))])
    const binary = join(stage, 'cua-driver')
    execFileSync('/usr/bin/lipo', ['-thin', 'arm64', join(source, executable), '-output', binary])
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', binary])
    writeFileSync(join(stage, 'CUA-LICENSE'), notices.map(name => readFileSync(join(source, name), 'utf8')).join('\n'))
    for (const name of ['CUA-LICENSE', 'cua-driver']) renameSync(join(stage, name), join(runtime, name))
    console.log('Embedded Cua Driver', cuaVersion, process.platform, process.arch)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

export default function prepareDesktop(context) {
  if (context.electronPlatformName !== process.platform) {
    throw new Error('请在目标平台使用本机 Node.js 构建桌面候选。')
  }
  const bin = dirname(process.execPath)
  const home = process.platform === 'win32' ? bin : dirname(bin)
  const license = [
    process.env.YSS_NODE_LICENSE,
    join(home, 'LICENSE'), join(home, 'LICENSE.txt'),
    join(home, 'share/doc/node/LICENSE'), join(home, 'share/licenses/nodejs/LICENSE'),
  ].find(path => path && existsSync(path))
  if (!license) throw new Error('请通过 YSS_NODE_LICENSE 指定当前 Node.js 发行包的许可证。')
  if (process.env.YSS_CUA_DRIVER_ARCHIVE) prepareCuaDriver(process.env.YSS_CUA_DRIVER_ARCHIVE)
  const target = join(runtime, 'desktop-node')
  mkdirSync(target, { recursive: true })
  const temp = mkdtempSync(join(target, '.stage-'))
  try {
    const name = process.platform === 'win32' ? 'node.exe' : 'node'
    copyFileSync(process.execPath, join(temp, name))
    copyFileSync(license, join(temp, 'LICENSE'))
    for (const file of [name, 'LICENSE']) renameSync(join(temp, file), join(target, file))
    console.log('Desktop Node.js', process.version, process.platform, process.arch)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  return prepareMemory(context)
}
