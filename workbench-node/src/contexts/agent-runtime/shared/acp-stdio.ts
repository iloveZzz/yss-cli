import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { hostProcess } from './host-process.js'
import { WorkbenchError } from '../../../protocol.js'

export function object(x: unknown): Record<string, unknown> {
  return x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {}
}
const unavailable = (message: string) => new WorkbenchError('NOT_READY', message, 503)

type Row = Record<string, unknown>
type Pending = { method: string, resolve: (row: Row) => void, reject: (error: Error) => void, timer: NodeJS.Timeout }

// Only the host adapter decides what can be launched and which ACP extensions are trusted.
export function connectStdio(label: string, exe: string, args: string[], cwd: string,
  env: NodeJS.ProcessEnv, signal?: AbortSignal, denyToolsMessage?: string) {
  signal?.throwIfAborted()
  const proc = spawn(exe, args, { cwd, detached: true, stdio: ['pipe', 'pipe', 'ignore'], env })
  let next = 0
  let ended = false
  let denied: WorkbenchError | undefined
  let session = ''
  let onUpdate: ((row: Row) => void) | undefined
  let guard: ((method: string, params: Row) => WorkbenchError | undefined) | undefined
  const pending = new Map<number, Pending>()
  const disconnected = () => unavailable(label + ' 连接已中断，请核对原轮结果。')
  const write = (message: Row) => {
    if (!ended && proc.stdin.writable) proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  }
  function stop(error: Error) {
    if (ended) return
    ended = true
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(error) }
    pending.clear()
    proc.stdin.end()
  }
  const cancel = () => {
    if (session) write({ method: 'session/cancel', params: { sessionId: session } })
    stop(new WorkbenchError('CANCELED', '已停止 ' + label + '。', 409))
  }
  signal?.addEventListener('abort', cancel, { once: true })
  const group = hostProcess(proc, label)
  let drain: NodeJS.Timeout | undefined
  proc.once('exit', () => {
    // Allow buffered replies to drain, but a descendant holding stdout cannot
    // keep the original RPC alive until its (potentially 30 minute) deadline.
    drain = setTimeout(() => stop(disconnected()), 100)
  })
  proc.once('close', () => {
    clearTimeout(drain)
    stop(disconnected())
  })
  proc.on('error', () => stop(disconnected()))
  proc.stdin.on('error', () => stop(disconnected()))
  proc.stdout.on('error', () => stop(disconnected()))
  createInterface({ input: proc.stdout, crlfDelay: Infinity }).on('line', line => {
    if (ended) return
    try {
      const msg = object(JSON.parse(line))
      if (typeof msg.method === 'string') {
        const rejected = guard?.(msg.method, object(msg.params))
        if (rejected) {
          denied = rejected
          if (session) write({ method: 'session/cancel', params: { sessionId: session } })
          return stop(rejected)
        }
        if (denyToolsMessage) {
          const update = object(object(msg.params).update)
          if (msg.id != null || msg.method === 'session/request_permission' ||
              ['tool_call', 'tool_call_update'].includes(String(update.sessionUpdate))) {
            denied = new WorkbenchError('FORBIDDEN', denyToolsMessage, 403)
            return stop(denied)
          }
        }
        // Never provide terminal/fs capabilities or blanket native approvals.
        if (msg.id != null) {
          write(msg.method === 'session/request_permission'
            ? { id: msg.id, result: { outcome: { outcome: 'cancelled' } } }
            : { id: msg.id, error: { code: -32601, message: 'Unsupported method' } })
        } else if (msg.method === 'session/update' && object(msg.params).sessionId === session) {
          onUpdate?.(object(object(msg.params).update))
        }
        return
      }
      if (typeof msg.id !== 'number') return
      const p = pending.get(msg.id)
      if (!p) return
      clearTimeout(p.timer)
      pending.delete(msg.id)
      if (msg.error) {
        // A matching JSON-RPC error is distinct from a lost acknowledgement.
        if (p.method.endsWith('/steer')) {
          p.reject(new WorkbenchError('CONFLICT', label + ' 未接收本次补充。', 409, { steerRejected: 'true' }))
          return
        }
        const auth = /auth|credential|login|401|403/i.test(String(object(msg.error).message))
        p.reject(auth ? new WorkbenchError('AUTH_FAILED', '所选服务授权不可用，请核对专用配置。', 503)
          : unavailable(label + ' 请求失败，请核对原轮、模型及服务状态。'))
      } else p.resolve(object(msg.result))
    } catch { stop(disconnected()) }
  })
  function rpc(method: string, params: Row, timeout = 15_000) {
    return new Promise<Row>((resolve, reject) => {
      if (denied) return reject(denied)
      if (ended || !proc.stdin.writable) return reject(disconnected())
      const id = ++next
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new WorkbenchError('TIMEOUT', label + ' 未及时回执，请先核对原请求。', 504))
      }, timeout)
      pending.set(id, { method, resolve, reject, timer })
      write({ id, method, params })
    })
  }
  function close() {
    signal?.removeEventListener('abort', cancel)
    stop(disconnected())
    return group.close(300, 1300)
  }
  return {
    pid: proc.pid, cwd, rpc, close,
    listen(id: string, fn: (row: Row) => void, check?: typeof guard) { session = id; onUpdate = fn; guard = check },
    unlisten() { onUpdate = guard = undefined },
    assertNoTools() { if (denied) throw denied },
    fail: stop,
  }
}
