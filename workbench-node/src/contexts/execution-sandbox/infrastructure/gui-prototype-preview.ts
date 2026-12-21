import { createHash } from 'node:crypto'
import { existsSync, readdirSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { isProtectedFileName } from '../domain/gui-control-policy.js'

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
}

const MAX_STATIC_ASSET_BYTES = 16 * 1024 * 1024
const FORBIDDEN_PATH_SEGMENTS = new Set(['.git', 'node_modules'])

/**
 * Strict no-external-connect CSP that STILL permits standard static prototype
 * `<form>` submissions back to the ephemeral preview origin (FR-03.3 contract 3).
 */
const PROTOTYPE_CSP =
  "default-src 'self' 'unsafe-inline' data: blob:; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'"

export interface EphemeralPrototypePreviewServer {
  readonly origin: string
  readonly port: number
  readonly roots: readonly string[]
  urlForFile(absPath: string): string | null
  close(): Promise<void>
}

// A page revision includes local scripts and styles, even when index.html did not change.
// Bound the walk to the prototype directory and never follow a symlink.
export function prototypeVersion(file: string, files?: Map<string, string>) {
  const hash = createHash('sha256')
  let count = 0
  const walk = (dir: string, depth: number) => {
    if (depth > 14) throw new Error('prototype depth')
    for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (++count > 4096) throw new Error('prototype size')
      if (item.isSymbolicLink() || item.name.startsWith('.') || item.name === 'node_modules') continue
      const path = join(dir, item.name)
      if (item.isDirectory()) walk(path, depth + 1)
      else if (item.isFile() && /\.(?:html?|[cm]?[jt]sx?|vue|css|json|svg)$/i.test(path)) {
        const s = lstatSync(path, { bigint: true })
        const fingerprint = JSON.stringify([path, String(s.ino), String(s.size), String(s.mtimeNs), String(s.ctimeNs)])
        files?.set(path, fingerprint)
        hash.update(fingerprint)
      }
    }
  }
  try {
    if (!lstatSync(file).isFile() || realpathSync(file) !== file) return
    walk(dirname(file), 0)
    return hash.digest('hex')
  } catch {
    return
  }
}

export function prototypeDigest(root: string, file: string) {
  try {
    const target = resolve(file)
    if (realpathSync(root) !== root || !target.startsWith(root + sep) ||
        hasSymlinkInChain(root, target) || isProtectedFileName(target.split(sep).pop()!, target) ||
        !/\.html?$/i.test(target)) return
    const stat = lstatSync(target)
    if (!stat.isFile() || stat.size > MAX_STATIC_ASSET_BYTES) return
    const hash = createHash('sha256').update(readFileSync(target))
    if (/^index\.html?$/i.test(target.split(sep).pop()!)) {
      const version = prototypeVersion(target)
      if (version) hash.update(version)
    }
    return hash.digest('hex')
  } catch { return }
}

function hasSymlinkInChain(rootReal: string, targetPath: string): boolean {
  const rel = relative(rootReal, targetPath)
  if (!rel || rel.startsWith('..')) return true
  const segments = rel.split(sep).filter(Boolean)
  let current = rootReal
  for (const seg of segments) {
    if (FORBIDDEN_PATH_SEGMENTS.has(seg.toLowerCase())) return true
    current = join(current, seg)
    if (!existsSync(current)) return true
    const st = lstatSync(current)
    if (st.isSymbolicLink()) return true
  }
  return false
}

/**
 * Starts a per-round ephemeral static prototype preview HTTP server on `127.0.0.1:0`
 * (FR-03.3): strictly isolated from the workbench main port and manual PrototypePreview FIFO.
 */
export async function startEphemeralPrototypePreviewServer(opts: {
  allowedRoots: readonly string[]
  isStillValid: () => boolean
  selfWorkbenchPort?: number | null
}): Promise<EphemeralPrototypePreviewServer> {
  const rootPairs = opts.allowedRoots
    .filter(root => Boolean(root) && existsSync(root))
    .map(root => {
      try {
        return { logical: resolve(root), real: realpathSync(root) }
      } catch {
        return null
      }
    })
    .filter((entry): entry is { logical: string; real: string } => entry !== null)
  const realRoots = rootPairs.map(p => p.real)

  if (realRoots.length === 0) {
    throw new Error('没有可用的有效工作区根目录，无法启动受控静态原型预览服务。')
  }

  const assetRoots = new Map<string, Set<string>>()
  const server: Server = createServer((req, res) => {
    if (!opts.isStillValid()) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('当前工程检出或目录权限已失效，受控静态原型预览已拒绝读取。')
      return
    }

    const method = (req.method ?? 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
      res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Method Not Allowed')
      return
    }

    let reqUrl: URL
    try {
      reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    } catch {
      res.writeHead(400)
      res.end('Bad Request')
      return
    }

    // URL format: /r/<rootIndex>/<relative/path>
    let decodedPath: string
    try { decodedPath = decodeURIComponent(reqUrl.pathname) }
    catch { res.writeHead(400).end('Bad Request'); return }
    // Only map absolute Vite asset URLs for a prepared entry, never the checkout root.
    if (decodedPath.startsWith('/assets/')) {
      const key = decodedPath.split('/')[2] ?? ''
      const candidates = assetRoots.get(key)
      const from = req.headers.referer
      let prefix = candidates?.size === 1 ? [...candidates][0] : undefined
      if (!prefix && candidates && from && URL.canParse(from)) {
        const referrer = new URL(from)
        if (referrer.origin === origin) {
          try {
            const path = decodeURIComponent(referrer.pathname)
            prefix = [...candidates].find(base => path === base + '/index.html' || path.startsWith(base + '/assets/'))
          } catch { /* A malformed referrer cannot authorize a fallback. */ }
        }
      }
      if (prefix && !decodedPath.includes('..') && !decodedPath.includes('\\')) decodedPath = prefix + decodedPath
    }
    const match = decodedPath.match(/^\/r\/(\d+)\/(.*)$/)
    if (!match) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Not Found')
      return
    }
    const rootIndex = Number.parseInt(match[1]!, 10)
    const relPath = match[2]!
    const rootDir = realRoots[rootIndex]
    if (!rootDir || !relPath || relPath.includes('\0')) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Forbidden')
      return
    }

    const candidate = resolve(rootDir, relPath)
    if (!candidate.startsWith(`${rootDir}${sep}`) && candidate !== rootDir) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Forbidden: outside allowed folderScope')
      return
    }

    const baseName = candidate.split(sep).pop() ?? ''
    if (isProtectedFileName(baseName, candidate)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Forbidden: protected file')
      return
    }

    if (hasSymlinkInChain(rootDir, candidate)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Forbidden: symlink or excluded directory')
      return
    }

    let st
    try {
      st = lstatSync(candidate)
    } catch {
      res.writeHead(404)
      res.end('Not Found')
      return
    }

    if (!st.isFile() || st.size > MAX_STATIC_ASSET_BYTES) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Forbidden: not a regular static asset or exceeds size cap')
      return
    }

    const ext = extname(candidate).toLowerCase()
    const contentType = MIME_BY_EXT[ext]
    if (!contentType) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(`Forbidden: unsupported static prototype asset type (${ext || 'none'})`)
      return
    }

    const headers: Record<string, string> = {
      'content-type': contentType,
      'content-security-policy': PROTOTYPE_CSP,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
      connection: 'close',
    }

    if (method === 'HEAD') {
      res.writeHead(200, headers)
      res.end()
      return
    }

    // For static prototype `<form method="post">` submissions, drain body and render target HTML cleanly.
    const serveFile = () => {
      try {
        const buf = readFileSync(candidate)
        res.writeHead(200, { ...headers, 'content-length': String(buf.length) })
        res.end(buf)
      } catch {
        res.writeHead(500)
        res.end('Read error')
      }
    }

    if (method === 'POST') {
      req.resume()
      req.on('end', serveFile)
    } else {
      serveFile()
    }
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('无法分配受控静态原型预览临时回环端口。')
  }

  const port = address.port
  if (opts.selfWorkbenchPort && port === opts.selfWorkbenchPort) {
    server.close()
    throw new Error('静态原型预览端口与工作台主端口冲突。')
  }

  const origin = `http://127.0.0.1:${port}`

  return {
    origin,
    port,
    roots: realRoots,
    urlForFile(absPath: string): string | null {
      const target = resolve(absPath)
      for (let idx = 0; idx < rootPairs.length; idx += 1) {
        const pair = rootPairs[idx]!
        let rel: string | null = null
        if (target.startsWith(`${pair.real}${sep}`)) {
          rel = relative(pair.real, target)
        } else if (target.startsWith(`${pair.logical}${sep}`)) {
          rel = relative(pair.logical, target)
        }
        if (rel !== null) {
          const mappedUnderReal = resolve(pair.real, rel)
          if (!prototypeDigest(pair.real, mappedUnderReal)) return null
          const encoded = rel.split(sep).map(encodeURIComponent).join('/')
          if (rel.endsWith('index.html')) {
            const assets = join(dirname(mappedUnderReal),'assets')
            if (existsSync(assets) && !hasSymlinkInChain(pair.real, assets) && lstatSync(assets).isDirectory()) {
              const base = relative(pair.real,dirname(mappedUnderReal)).split(sep).join('/')
              const prefix = '/r/' + idx + (base ? '/' + base : '')
              for (const name of readdirSync(assets)) {
                const entries = assetRoots.get(name) ?? new Set<string>()
                entries.add(prefix)
                assetRoots.set(name, entries)
              }
            }
          }
          return `${origin}/r/${idx}/${encoded}`
        }
      }
      return null
    },
    async close(): Promise<void> {
      await new Promise<void>(resolveClose => {
        server.close(() => resolveClose())
        server.closeAllConnections?.()
      })
    },
  }
}
