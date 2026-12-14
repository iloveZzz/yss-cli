import { performance } from 'node:perf_hooks'
import type { WebSocket } from 'ws'
import type { PublicLedger } from './public-policy.js'

interface Packet {
  ws: WebSocket
  data: Buffer
  offset: number
  sent?: () => void
}

interface Queue {
  credit: number
  packets: Packet[]
  bytes: number
}

export function refuse(ws: WebSocket, reason: string) {
  if (ws.readyState === ws.OPEN) ws.close(1008, reason)
}

/** Public sockets only. A host and all of its phones share one place in the rotation.
 * All application writes on a bound socket go through here so WS continuation
 * frames can never be interleaved with an independent application message.
 */
export class RelayFlow {
  private readonly queues = new Map<string, Queue>()
  private bytes = 0
  private timer?: NodeJS.Timeout
  private readonly quantum = 8192
  private available = this.quantum
  private updated = performance.now()
  private stopped = false

  constructor(
    private readonly ledger: PublicLedger,
    private readonly fail: () => void,
    private readonly bytesPerSecond = 250000,
  ) {}

  send(hostId: string, ws: WebSocket, text: string, sent?: () => void) {
    if (this.stopped || ws.readyState !== ws.OPEN) return
    const queue = this.queues.get(hostId) ?? { credit: this.quantum, packets: [], bytes: 0 }
    const data = Buffer.from(text)
    if (
      queue.packets.length >= 256 ||
      queue.bytes + data.length > 4 * 1024 ** 2 ||
      this.bytes + data.length > 16 * 1024 ** 2
    ) {
      refuse(ws, 'relay_busy')
      return
    }
    queue.bytes += data.length
    this.bytes += data.length
    queue.packets.push({ ws, data, offset: 0, sent })
    this.queues.set(hostId, queue)
    if (!this.timer) this.schedule(0)
  }

  private schedule(delay: number) {
    this.timer = setTimeout(() => {
      this.timer = undefined
      try {
        this.dispatch()
      } catch {
        this.fail()
      }
    }, delay)
    this.timer.unref()
  }

  private dispatch() {
    const now = performance.now()
    this.available = Math.min(this.quantum, this.available + ((now - this.updated) * this.bytesPerSecond) / 1000)
    this.updated = now
    while (this.queues.size) {
      const [hostId, queue] = this.queues.entries().next().value!
      const packet = queue.packets[0]
      const { ws, data, offset } = packet
      const size = Math.min(queue.credit, data.length - offset)
      if (ws.readyState === ws.OPEN && this.available < size) {
        this.schedule(Math.ceil(((size - this.available) * 1000) / this.bytesPerSecond))
        return
      }
      if (ws.readyState === ws.OPEN) {
        if (ws.bufferedAmount > 128 * 1024) refuse(ws, 'relay_busy')
        else if ((!offset && data.length > this.ledger.remaining()) || !this.ledger.charge(size))
          refuse(ws, 'monthly_quota')
        else {
          queue.credit -= size
          packet.offset += size
          this.available -= size
          const fin = packet.offset === data.length
          ws.send(data.subarray(offset, packet.offset), { binary: false, compress: false, fin }, (error) => {
            if (error) ws.terminate()
          })
          if (fin) packet.sent?.()
        }
      }
      if (ws.readyState !== ws.OPEN || packet.offset === data.length) {
        queue.packets.shift()
        this.bytes -= data.length
        queue.bytes -= data.length
      }
      // Count bytes rather than messages: a backlog of tiny frames gets the
      // same quantum as a multi-megabyte photo, even across timer ticks.
      if (!queue.packets.length) this.queues.delete(hostId)
      else if (!queue.credit) {
        this.queues.delete(hostId)
        queue.credit = this.quantum
        this.queues.set(hostId, queue)
      }
    }
  }

  close() {
    this.stopped = true
    clearTimeout(this.timer)
    this.queues.clear()
    this.bytes = 0
  }
}
