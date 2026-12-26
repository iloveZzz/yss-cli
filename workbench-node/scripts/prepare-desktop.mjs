// Package the Node running electron-builder. Do not reuse an old runtime/node.
import { createPublicKey } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const runtime = resolve(dirname(fileURLToPath(import.meta.url)), '../runtime')
// Write a fresh, public-only trust configuration on every build, even if a
// previous build in this checkout included a signing key or a custom catalog.
function extensionConfig(path) {
  if (!path) return { publicKey: '', catalogUrl: '' }
  const { publicKey, catalogUrl = '' } = JSON.parse(readFileSync(path, 'utf8'))
  if (typeof publicKey !== 'string' || !publicKey.startsWith('-----BEGIN PUBLIC KEY-----')) {
    throw new Error('扩展配置需要 Ed25519 SPKI 公钥。')
  }
  const key = createPublicKey(publicKey)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('仅支持 Ed25519 扩展签名。')
  if (catalogUrl !== '') {
    const url = new URL(catalogUrl)
    if (typeof catalogUrl !== 'string' || url.protocol !== 'https:' || url.username || url.password || url.hash) {
      throw new Error('扩展清单需要不带凭据的 HTTPS 地址。')
    }
  }
  return { publicKey: key.export({ type: 'spki', format: 'pem' }), catalogUrl }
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
  const target = join(runtime, 'desktop-node')
  mkdirSync(target, { recursive: true })
  const temp = mkdtempSync(join(target, '.stage-'))
  try {
    if (process.platform === 'darwin') {
      const config = extensionConfig(process.env.YSS_EXTENSIONS_CONFIG)
      const file = 'desktop-extensions.json'
      writeFileSync(join(temp, file), JSON.stringify(config))
      renameSync(join(temp, file), join(runtime, file))
    }
    const name = process.platform === 'win32' ? 'node.exe' : 'node'
    copyFileSync(process.execPath, join(temp, name))
    copyFileSync(license, join(temp, 'LICENSE'))
    for (const file of [name, 'LICENSE']) renameSync(join(temp, file), join(target, file))
    console.log('Desktop Node.js', process.version, process.platform, process.arch)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
