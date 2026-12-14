import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'
import { currentPrivateNetworks, isOverlay, localPeerAllowed } from '../../kernel/mobile/mobile-connectivity.js'
import type { StoredMobileHostConfig } from '../../kernel/storage/mobile-device-repository.js'

interface DirectHooks {
  publish(url: string | null, error?: string): void
  rememberPort(config: StoredMobileHostConfig, port: number): void
  accept(socket: WebSocket): void
}

/** Private direct transport has no HTTP routes. Pin the interface, network and accepted peer subnet. */
export class MobileDirectListener {
  private server?: Server
  private sockets?: WebSocketServer
  private watch?: NodeJS.Timeout
  private revision = 0

  constructor(private readonly hooks: DirectHooks) {}

  get listening() {
    return Boolean(this.server?.listening)
  }

  async close(error?: string) {
    this.revision++
    clearInterval(this.watch)
    const server = this.server
    const sockets = this.sockets
    this.server = undefined
    this.sockets = undefined
    this.hooks.publish(null, error)
    if (sockets) {
      for (const ws of sockets.clients) ws.terminate()
      sockets.close()
    }
    if (server)
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
  }

  async listen(cfg: StoredMobileHostConfig) {
    const revision = ++this.revision
    const address = cfg.directBindHost || '127.0.0.1'
    const overlay = isOverlay(address)
    const network = cfg.privateNetworkId
      ? (await currentPrivateNetworks()).find((n) => n.id === cfg.privateNetworkId && n.address === address)
      : undefined
    if (revision !== this.revision) return
    const paused = '原私网授权已暂停，请重新选择网络。'
    if (!network && (cfg.privateNetworkId || (!overlay && address !== '127.0.0.1'))) {
      this.hooks.publish(null, paused)
      return
    }
    const valid = async () => !network || (await currentPrivateNetworks()).some((n) => n.id === network.id)
    const server = createServer((_req, res) => {
      res.writeHead(426, { 'Content-Type': 'application/json', Connection: 'close' })
      res.end(JSON.stringify({ error: 'E2EE WebSocket Upgrade Required' }))
    })
    const sockets = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 })
    const pause = () => {
      if (server === this.server) void this.close(paused)
    }
    server.on('upgrade', (req, socket, head) => {
      socket.on('error', () => socket.destroy())
      const client = req.socket.remoteAddress || ''
      if (
        (network && !localPeerAllowed(network, client)) ||
        (overlay && !isOverlay(client)) ||
        req.url?.split('?')[0] !== '/direct'
      ) {
        socket.destroy()
        return
      }
      void valid()
        .then((ok) => {
          if (!ok) pause()
          if (!ok || server !== this.server || socket.destroyed) {
            socket.destroy()
            return
          }
          sockets.handleUpgrade(req, socket, head, (ws) => {
            ws.on('error', () => ws.terminate())
            this.hooks.accept(ws)
          })
        })
        .catch(() => socket.destroy())
    })
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(cfg.directPort || 0, address, () => {
          server.off('error', reject)
          resolve()
        })
      })
    } catch {
      sockets.close()
      if (revision === this.revision) this.hooks.publish(null, '监听失败，请检查所选地址及端口是否可用。')
      return
    }
    if (revision !== this.revision) {
      sockets.close()
      server.close()
      return
    }
    this.server = server
    this.sockets = sockets
    server.on('error', pause)
    const addr = server.address() as AddressInfo
    this.hooks.rememberPort(cfg, addr.port)
    if (network) {
      this.watch = setInterval(() => {
        void valid()
          .then((ok) => {
            if (!ok) pause()
          })
          .catch(pause)
      }, 2500)
      this.watch.unref()
    }
    this.hooks.publish(`ws://${addr.address}:${addr.port}/direct`)
  }
}
