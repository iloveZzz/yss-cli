import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { maxPrototypeBytes, prototypeDirectory, prototypeMime, type PrototypeBundle } from '../../contexts/spec-governance/index.js'
import { WorkbenchError } from '../../protocol.js'

const maxSessions = 32

export class PrototypePreview {
  private readonly sessions = new Map<Server, number>()
  private retainedBytes = 0
  private closed = false

  async open(bundle: PrototypeBundle, workbenchOrigin: string, signal: AbortSignal, active?: () => boolean) {
    if (this.closed || signal.aborted) throw new WorkbenchError('UNAVAILABLE', '预览已结束。', 503)
    const token = randomBytes(32).toString('hex')
    const cookie = 'yss_preview_' + token.slice(0, 16) + '=' + token
    const directory = prototypeDirectory(bundle.entry)
    const bytes = [...bundle.files.values()].reduce((total, file) => total + file.length, 0)
    const policy = [
      "sandbox allow-scripts allow-same-origin allow-forms allow-modals", "default-src 'self'",
      "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
      "font-src 'self' data:", "connect-src 'self'", "object-src 'none'", "base-uri 'self'",
      "form-action 'none'", 'frame-ancestors ' + workbenchOrigin,
    ].join('; ')

    const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (request, response) => {
      response.setHeader('Cache-Control', 'no-store')
      response.setHeader('X-Content-Type-Options', 'nosniff')
      response.setHeader('Content-Security-Policy', policy)
      response.setHeader('Referrer-Policy', 'no-referrer')
      response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
      if (request.headers.host !== host || request.headers['sec-fetch-site'] === 'cross-site' ||
          (request.method !== 'GET' && request.method !== 'HEAD')) {
        response.writeHead(403).end('原型请求不合法。')
        return
      }
      if (active && !active()) {
        response.writeHead(401).end('预览会话已失效，请重新打开原型。')
        return
      }
      const path = request.url?.split('?', 1)[0] ?? ''
      if (request.method === 'GET' && path === '/__open/' + token) {
        response.writeHead(303, { Location: '/', 'Set-Cookie': cookie + '; Path=/; HttpOnly; SameSite=Strict' }).end()
        return
      }
      if (!request.headers.cookie?.split(';').some(value => value.trim() === cookie)) {
        response.writeHead(401).end('预览会话已失效，请重新打开原型。')
        return
      }
      let lookup: string
      try {
        lookup = path === '/' ? bundle.entry : directory + decodeURIComponent(path.slice(1))
      } catch {
        response.writeHead(400).end('原型资源地址无效。')
        return
      }
      const file = path.startsWith('/') ? bundle.files.get(lookup) : undefined
      if (!file) {
        response.writeHead(404).end('原型资源不存在。')
        return
      }
      const mime = prototypeMime(lookup)!
      response.writeHead(200, {
        'Content-Type': mime === 'text/html' ? mime + '; charset=utf-8' : mime,
        'Content-Length': file.length,
      }).end(request.method === 'HEAD' ? undefined : file)
    })
    let host = ''
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        host = '127.0.0.1:' + (server.address() as AddressInfo).port
        resolve()
      })
    })
    if (this.closed || signal.aborted) {
      server.close()
      throw new WorkbenchError('UNAVAILABLE', '预览已结束。', 503)
    }
    for (const [prior, size] of this.sessions) {
      if (this.sessions.size < maxSessions && this.retainedBytes + bytes <= maxPrototypeBytes) break
      this.sessions.delete(prior)
      this.retainedBytes -= size
      prior.close()
      prior.closeAllConnections()
    }
    this.sessions.set(server, bytes)
    this.retainedBytes += bytes
    return { url: 'http://' + host + '/__open/' + token, message: '正在预览原型静态构建产物。' }
  }

  close() {
    this.closed = true
    for (const server of this.sessions.keys()) {
      server.close()
      server.closeAllConnections()
    }
    this.sessions.clear()
    this.retainedBytes = 0
  }
}
