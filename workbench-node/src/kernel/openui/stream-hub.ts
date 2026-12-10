import type { Response } from 'express'
import { WorkbenchError } from '../../protocol.js'
import type { OpenUiStreamFrame } from '../../protocol/openui/core.js'

const MAX_CONCURRENT_STREAMS = 32
const PREVIEW_COALESCE_MS = 50

interface StreamSubscription {
  readonly response: Response
  readonly checkActive: () => boolean
  readonly cleanup: () => void
  pendingPreview: OpenUiStreamFrame | null
  previewTimer: ReturnType<typeof setTimeout> | null
  closed: boolean
}

/**
 * Bounded HTTP NDJSON stream manager for OpenUI incremental previews & terminal frames.
 * Enforces concurrent connection cap, auth liveness checks, preview coalescing, and clean shutdown.
 */
export class OpenUiStreamHub {
  private readonly byRequest = new Map<string, Set<StreamSubscription>>()
  private totalStreams = 0

  attach(
    requestId: string,
    response: Response,
    options: {
      readonly checkActive: () => boolean
      readonly initialFrame?: OpenUiStreamFrame
      readonly terminalFrame?: OpenUiStreamFrame
    },
  ): void {
    if (options.terminalFrame) {
      response.setHeader('Cache-Control', 'no-cache, no-transform')
      response.setHeader('X-Accel-Buffering', 'no')
      response.type('application/x-ndjson')
      response.write(JSON.stringify(options.terminalFrame) + '\n')
      response.end()
      return
    }
    if (this.totalStreams >= MAX_CONCURRENT_STREAMS) {
      throw new WorkbenchError('UNAVAILABLE', '当前 OpenUI 流式连接数已达上限，请稍后重试。', 503)
    }

    response.setHeader('Cache-Control', 'no-cache, no-transform')
    response.setHeader('X-Accel-Buffering', 'no')
    response.type('application/x-ndjson')
    response.flushHeaders()

    let bucket = this.byRequest.get(requestId)
    if (!bucket) {
      bucket = new Set()
      this.byRequest.set(requestId, bucket)
    }

    const sub: StreamSubscription = {
      response,
      checkActive: options.checkActive,
      pendingPreview: null,
      previewTimer: null,
      closed: false,
      cleanup: () => {
        if (sub.closed) return
        sub.closed = true
        if (sub.previewTimer) {
          clearTimeout(sub.previewTimer)
          sub.previewTimer = null
        }
        const current = this.byRequest.get(requestId)
        if (current) {
          current.delete(sub)
          if (current.size === 0) this.byRequest.delete(requestId)
        }
        this.totalStreams = Math.max(0, this.totalStreams - 1)
      },
    }

    bucket.add(sub)
    this.totalStreams += 1
    response.once('close', () => sub.cleanup())
    response.once('error', () => sub.cleanup())

    if (options.initialFrame) {
      this.writeNow(sub, options.initialFrame)
    }
  }

  publishPreview(requestId: string, frame: OpenUiStreamFrame): void {
    const bucket = this.byRequest.get(requestId)
    if (!bucket?.size) return
    for (const sub of [...bucket]) {
      if (sub.closed) continue
      if (!sub.checkActive()) {
        this.endSub(sub)
        continue
      }
      sub.pendingPreview = frame
      if (!sub.previewTimer) {
        sub.previewTimer = setTimeout(() => {
          sub.previewTimer = null
          if (sub.closed || !sub.pendingPreview) return
          const next = sub.pendingPreview
          sub.pendingPreview = null
          if (!sub.checkActive()) {
            this.endSub(sub)
            return
          }
          this.writeNow(sub, next)
        }, PREVIEW_COALESCE_MS)
      }
    }
  }

  publishEvent(requestId: string, frame: OpenUiStreamFrame): void {
    const bucket = this.byRequest.get(requestId)
    if (!bucket?.size) return
    for (const sub of [...bucket]) {
      if (sub.closed) continue
      if (sub.previewTimer) {
        clearTimeout(sub.previewTimer)
        sub.previewTimer = null
      }
      sub.pendingPreview = null
      if (!sub.checkActive()) {
        this.endSub(sub)
        continue
      }
      this.writeNow(sub, frame)
    }
  }

  finish(requestId: string, frame: OpenUiStreamFrame): void {
    const bucket = this.byRequest.get(requestId)
    if (!bucket?.size) return
    for (const sub of [...bucket]) {
      if (sub.closed) continue
      if (sub.previewTimer) {
        clearTimeout(sub.previewTimer)
        sub.previewTimer = null
      }
      sub.pendingPreview = null
      if (sub.checkActive()) {
        this.writeNow(sub, frame)
      }
      this.endSub(sub)
    }
  }

  closeAll(): void {
    for (const bucket of [...this.byRequest.values()]) {
      for (const sub of [...bucket]) {
        this.endSub(sub)
      }
    }
    this.byRequest.clear()
    this.totalStreams = 0
  }

  private writeNow(sub: StreamSubscription, frame: OpenUiStreamFrame): void {
    if (sub.closed || sub.response.writableEnded || sub.response.destroyed) {
      sub.cleanup()
      return
    }
    try {
      sub.response.write(JSON.stringify(frame) + '\n')
    } catch {
      this.endSub(sub)
    }
  }

  private endSub(sub: StreamSubscription): void {
    sub.cleanup()
    try {
      if (!sub.response.writableEnded && !sub.response.destroyed) {
        sub.response.end()
      }
    } catch { /* ignore already closed stream */ }
  }
}
