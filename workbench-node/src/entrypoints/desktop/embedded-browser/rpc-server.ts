import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { call } from '../../../client.js'
import type { SessionInfo } from '../../../protocol.js'
import type {
  EmbeddedBrowserRpcRequest,
  EmbeddedBrowserRpcResponse,
} from '../../../protocol/contracts/embedded-browser.js'
import type { EmbeddedBrowserManager } from './browser-manager.js'

const MAX_RPC_BODY_BYTES = 2 * 1024 * 1024

export class EmbeddedBrowserRpcServer {
  private server: Server | null = null
  private endpointUrl: string | null = null
  private token = ''
  private activeSession: SessionInfo | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly manager: EmbeddedBrowserManager) {}

  async start(): Promise<{ endpointUrl: string; token: string }> {
    if (this.server && this.endpointUrl && this.token) {
      return { endpointUrl: this.endpointUrl, token: this.token }
    }
    this.token = randomBytes(32).toString('hex')
    const srv = createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== '/rpc') {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: 'Not Found' }))
        return
      }
      const auth = req.headers.authorization ?? ''
      if (auth !== `Bearer ${this.token}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }))
        return
      }
      let size = 0
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_RPC_BODY_BYTES) {
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        void (async () => {
          let payload: EmbeddedBrowserRpcRequest
          try {
            payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as EmbeddedBrowserRpcRequest
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: false, errorCode: 'INVALID_JSON', error: '无效 JSON 请求体。' }))
            return
          }
          let rpcResp: EmbeddedBrowserRpcResponse
          try {
            rpcResp = this.activeSession ? await this.manager.handleRpc(payload)
              : { ok: false, errorCode: 'UNAVAILABLE', error: '桌面已退出，请重新打开工作台。' }
          } catch (err) {
            rpcResp = {
              ok: false,
              errorCode: 'INTERNAL_ERROR',
              error: err instanceof Error ? err.message : String(err),
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify(rpcResp))
        })()
      })
    })

    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject)
      srv.listen(0, '127.0.0.1', () => {
        srv.removeListener('error', reject)
        resolve()
      })
    })
    const addr = srv.address() as AddressInfo
    this.server = srv
    this.endpointUrl = `http://127.0.0.1:${addr.port}/rpc`
    return { endpointUrl: this.endpointUrl, token: this.token }
  }

  async bindSession(session: SessionInfo): Promise<void> {
    if (this.activeSession && this.activeSession.instanceId !== session.instanceId) {
      await this.unbindCurrentSession()
    }
    const { endpointUrl, token } = await this.start()
    this.activeSession = session
    const registerOnce = async () => {
      if (!this.activeSession || this.activeSession.instanceId !== session.instanceId) return
      await call(
        session,
        '/api/desktop/embedded-browser/register',
        {
          endpointUrl,
          token,
          instanceId: session.instanceId,
          dataDir: session.dataDir,
          desktopPid: process.pid,
        },
        2500,
      ).catch(() => undefined)
    }
    await registerOnce()
    if (this.activeSession?.instanceId !== session.instanceId) return
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = setInterval(() => {
      void registerOnce()
    }, 15_000)
    this.heartbeatTimer.unref?.()
  }

  async unbindCurrentSession(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    const prev = this.activeSession
    this.activeSession = null
    if (prev && this.token) {
      await call(
        prev,
        '/api/desktop/embedded-browser/unregister',
        { token: this.token, instanceId: prev.instanceId },
        1500,
      ).catch(() => undefined)
    }
  }

  async stop(): Promise<void> {
    await this.unbindCurrentSession()
    const srv = this.server
    this.server = null
    this.endpointUrl = null
    this.token = ''
    if (srv) {
      await new Promise<void>(resolve => srv.close(() => resolve()))
    }
  }
}
