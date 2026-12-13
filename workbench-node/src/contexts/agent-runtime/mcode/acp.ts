import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { WorkbenchError } from '../../../protocol.js'
import { object, privateDir, unavailable } from './profile.js'

type Row = Record<string, unknown>
type Pending = { resolve: (row: Row) => void, reject: (error: Error) => void, timer: NodeJS.Timeout }

export function connect(exe: string, root: string, profile: string, signal?: AbortSignal, analysis = false) {
  signal?.throwIfAborted()
  const cwd = privateDir(join(root, 'workspace'))
  const proc = spawn(exe, ['acp', '--no-ptc'], {
    cwd, detached: true, stdio: ['pipe', 'pipe', 'ignore'],
    env: {
      HOME: privateDir(join(root, 'home')), TMPDIR: privateDir(join(root, 'tmp')),
      MINIMAX_DATA_DIR: profile, MCODE_OFFLINE: '1', DO_NOT_TRACK: '1', LANG: 'en_US.UTF-8',
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
    },
  })
  let next = 0
  let ended = false
  let denied: WorkbenchError | undefined
  let session = ''
  let onUpdate: ((row: Row) => void) | undefined
  const pending = new Map<number, Pending>()
  const disconnected = () => unavailable('MiniMax Code 连接已中断，请核对原轮结果。')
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
    stop(new WorkbenchError('CANCELED', '已停止 MiniMax Code。', 409))
  }
  signal?.addEventListener('abort', cancel, { once: true })
  const closed = new Promise<void>(resolve => proc.once('close', () => { stop(disconnected()); resolve() }))
  proc.on('error', () => stop(disconnected()))
  proc.stdin.on('error', () => stop(disconnected()))
  proc.stdout.on('error', () => stop(disconnected()))
  createInterface({ input: proc.stdout, crlfDelay: Infinity }).on('line', line => {
    if (ended) return
    try {
      const msg = object(JSON.parse(line))
      if (typeof msg.method === 'string') {
        if (analysis) {
          const update = object(object(msg.params).update)
          if (msg.id != null || msg.method === 'session/request_permission' ||
              ['tool_call', 'tool_call_update'].includes(String(update.sessionUpdate))) {
            denied = new WorkbenchError('FORBIDDEN', '记忆分析检测到工具或权限请求，已丢弃结果。', 403)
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
        const auth = /auth|credential|login|401|403/i.test(String(object(msg.error).message))
        p.reject(auth ? new WorkbenchError('AUTH_FAILED', '所选服务授权不可用，请核对专用配置。', 503)
          : unavailable('MiniMax Code 请求失败，请核对原轮、模型及服务状态。'))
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
        reject(new WorkbenchError('TIMEOUT', 'MiniMax Code 未及时回执，请先核对原请求。', 504))
      }, timeout)
      pending.set(id, { resolve, reject, timer })
      write({ id, method, params })
    })
  }
  async function initialize() {
    const init = await rpc('initialize', { protocolVersion: 1, clientInfo: { name: 'yss', version: '1' }, clientCapabilities: { session: { compaction: {} } } })
    const info = object(init.agentInfo)
    const caps = object(init.agentCapabilities)
    const extensions = object(object(init._meta)['minimax-code/extensions']).methods
    // Native tool and permission policy semantics have been checked on this release.
    if (info.name !== 'minimax-code' || info.version !== '0.8.8' || init.protocolVersion !== 1 ||
        !object(caps.sessionCapabilities).resume || object(caps.mcpCapabilities).http !== true ||
        object(caps.promptCapabilities).image !== true) {
      throw unavailable('当前 MiniMax Code 版本或能力不兼容，仅已验证 0.8.8 的受控工具、图片与续聊。')
    }
    return { version: info.version, steer: Array.isArray(extensions) && extensions.includes('mcode/session/steer') }
  }
  async function close() {
    signal?.removeEventListener('abort', cancel)
    stop(disconnected())
    const kill = (sig: NodeJS.Signals) => {
      if (proc.pid && proc.exitCode == null && !proc.signalCode) {
        try { process.kill(-proc.pid, sig) } catch { proc.kill(sig) }
      }
    }
    const terminate = setTimeout(() => kill('SIGTERM'), 300)
    const force = setTimeout(() => kill('SIGKILL'), 1600)
    await closed
    clearTimeout(terminate)
    clearTimeout(force)
  }
  return {
    pid: proc.pid, cwd, rpc, initialize, close,
    listen(id: string, fn: (row: Row) => void) { session = id; onUpdate = fn },
    unlisten() { onUpdate = undefined },
    assertNoTools() { if (denied) throw denied },
    fail: stop,
  }
}
