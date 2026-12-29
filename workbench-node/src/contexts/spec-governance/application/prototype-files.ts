import { createHash } from 'node:crypto'
import { lstatSync, opendirSync, realpathSync } from 'node:fs'
import { posix } from 'node:path'
import { missing, projectFile, readLocal } from '../../../kernel/app-paths.js'
import { WorkbenchError } from '../../../protocol.js'

const maxFileBytes = 32 * 1024 * 1024
export const maxPrototypeBytes = 128 * 1024 * 1024

const types: Record<string, string> = {
  '.html': 'text/html', '.htm': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif',
  '.bmp': 'image/bmp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
}

export interface PrototypeBundle {
  readonly entry: string
  readonly files: ReadonlyMap<string, Buffer>
}

export function prototypeMime(path: string) {
  return types[posix.extname(path).toLowerCase()]
}

export function prototypeDirectory(entry: string) {
  return entry.slice(0, entry.lastIndexOf('/') + 1)
}

function visible(name: string) {
  return !!name && !name.startsWith('.') && name !== 'node_modules' && name !== 'src' && !/[:\\\0]/.test(name)
}

export function isPrototypeAsset(entry: string, path: string) {
  const directory = prototypeDirectory(entry)
  return path.startsWith(directory) && path.slice(directory.length).split('/').every(visible) &&
    prototypeMime(path) !== undefined
}

export function builtPrototypePath(target: string) {
  const directory = prototypeDirectory(target)
  if (posix.basename(target) === 'index.html' && posix.basename(directory) !== 'dist') {
    return directory + 'dist/index.html'
  }
}

export function readPrototypeFile(root: string, path: string, limit = maxFileBytes) {
  const absolute = projectFile(root, path)
  const identity = lstatSync(absolute, { bigint: true })
  const bytes = readLocal(absolute, Math.min(maxFileBytes, limit), { expected: identity })
  projectFile(root, path)
  return bytes
}

function developmentEntry(bytes: Buffer) {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '原型 HTML 入口须使用 UTF-8。', 422)
  }
  if (/\/@vite\/client/i.test(text)) return true
  // Match resource paths and module imports, not e.g. a .vue filename in a
  // bundled manifest or a .tsx token in a syntax highlighting dictionary.
  const urls = /(?:\b(?:src|href)\s*=\s*|\b(?:from|import(?:\s*\()?)\s*(?=["']))(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi
  for (const match of text.matchAll(urls)) {
    const path = (match[1] ?? match[2] ?? match[3] ?? '').split(/[?#]/, 1)[0]!
    if (/^\.?\/src\/|\.(?:tsx?|vue)$/i.test(path)) return true
  }
  return false
}

export function resolvePrototypeEntry(root: string, target: string, authorize?: (path:string)=>void) {
  authorize?.(target)
  if (prototypeMime(target) !== 'text/html' || !isPrototypeAsset(target, target)) {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '原型预览需要静态 HTML 入口。', 422)
  }
  const bytes = readPrototypeFile(root, target)
  if (!developmentEntry(bytes)) return { path: target, bytes }
  const built = builtPrototypePath(target)
  if (built) {
    try {
      authorize?.(built)
      const compiled = readPrototypeFile(root, built)
      if (!developmentEntry(compiled)) return { path: built, bytes: compiled }
    } catch (cause) {
      if (!missing(cause)) throw cause
    }
  }
  throw new WorkbenchError('UNSUPPORTED_FORMAT', '关联入口是原型源码。请先构建原型并关联 dist/index.html。', 422)
}

export function readPrototype(root: string, target: string, byteLimit = maxPrototypeBytes, authorize?: (path:string)=>void): PrototypeBundle {
  const { path: entry, bytes } = resolvePrototypeEntry(root, target, authorize)
  const files = new Map([[entry, bytes]])
  let total = bytes.length
  let remainingEntries = 10_000
  const directories = [{ path: prototypeDirectory(entry).slice(0, -1), depth: 0 }]
  const tooLarge = () => new WorkbenchError('INVALID_INPUT', '原型构建产物超过可读取的范围。', 413)
  if (total > byteLimit) throw tooLarge()
  for (const directory of directories) {
    const stream = opendirSync(directory.path ? projectFile(root, directory.path) : root)
    try {
      for (let item = stream.readSync(); item; item = stream.readSync()) {
        if (--remainingEntries < 0) throw tooLarge()
        if (!visible(item.name)) continue
        const path = directory.path ? directory.path + '/' + item.name : item.name
        if (item.isDirectory()) {
          if (directory.depth >= 12) throw tooLarge()
          directories.push({ path, depth: directory.depth + 1 })
        } else if (path !== entry && prototypeMime(path)) {
          authorize?.(path)
          const content = readPrototypeFile(root, path, byteLimit - total)
          total += content.length
          files.set(path, content)
        }
      }
    } finally {
      stream.closeSync()
    }
  }
  if (realpathSync(root) !== root) throw new WorkbenchError('UNSAFE_PATH', '原工程目录已变更。', 409)
  return { entry, files }
}

export function prototypeDigest(files: readonly { path: string, sha256: string }[]) {
  const hash = createHash('sha256')
  const sorted = [...files].sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)))
  for (const file of sorted) {
    const path = Buffer.from(file.path)
    const length = Buffer.alloc(8)
    length.writeBigUInt64LE(BigInt(path.length))
    hash.update(length).update(path).update(Buffer.from(file.sha256, 'hex'))
  }
  return hash.digest('hex')
}
