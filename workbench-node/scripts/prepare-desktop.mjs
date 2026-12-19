// Package the Node running electron-builder. Do not reuse an old runtime/node.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import prepareMemory from '../claude-mem/prepare.mjs'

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
  const target = resolve(dirname(fileURLToPath(import.meta.url)), '../runtime/desktop-node')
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
