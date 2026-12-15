import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { ResponseStream, streamErrors, type StreamCode } from './response-stream.js'
import { WorkbenchError } from '../../../protocol.js'
import { object } from '../shared/acp-stdio.js'
import type { AgentTurnRequest } from '../types.js'
import { changed, unavailable, type Target } from './profile.js'

function steeringMarkers(messages: unknown[]) {
  const ids = new Set<string>()
  for (const row of messages) {
    const { role, content } = object(row)
    if (role !== 'user') continue
    const texts = Array.isArray(content) ? content.map(part => object(part).text) : [content]
    for (const text of texts) {
      if (typeof text !== 'string') continue
      for (const match of text.matchAll(/\[YSS ([\w-]+)\]/g)) ids.add(match[1])
    }
  }
  return ids
}

// One unguessable loopback route per turn. OpenCode gets neither the upstream
// credential nor another model to fall back to. Never forward arbitrary headers.
export async function openRelay(req: AgentTurnRequest, target: Target, verify: () => void,
  track: (ids: Set<string>, index: number, state: 'sending' | 'confirmed' | 'rejected') => void,
  fail: (error: WorkbenchError) => void,
  recordCall: (index: number, status: 'running' | 'completed' | 'failed' | 'stopped', evidence?: Record<string, unknown>) => void) {
  const token = randomBytes(32).toString('hex')
  const controller = new AbortController()
  const signal = req.signal ? AbortSignal.any([req.signal, controller.signal]) : controller.signal
  let armed = false
  let calls = 0
  let sealed = false
  const inFlight = new Map<number, ResponseStream>()
  const finish = (index: number, code?: StreamCode, extra?: Record<string, unknown>) => {
    const stream = inFlight.get(index)
    if (!stream) return
    inFlight.delete(index)
    recordCall(index, code === 'canceled' ? 'stopped' : code || extra?.errorCode ? 'failed' : 'completed',
      { ...stream.evidence(code), ...extra })
  }
  const server = createServer(async (request, response) => {
    if (!armed || sealed || signal.aborted || request.method !== 'POST' || request.url !== '/v1/chat/completions' ||
        request.headers.authorization !== 'Bearer ' + token) {
      response.writeHead(403).end()
      return
    }
    let call: number | undefined
    const peer = new AbortController()
    const transport = AbortSignal.any([signal, peer.signal])
    response.once('close', () => {
      if (!response.writableFinished) peer.abort()
    })
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > 120 * 1024 * 1024) throw unavailable('本次请求过大，请减少图片或上下文后重试。')
        chunks.push(chunk)
      }
      const body = Buffer.concat(chunks)
      const payload = object(JSON.parse(body.toString('utf8')))
      const messages = payload.messages
      const tools = payload.tools ?? []
      if (payload.model !== target.model.id || !Array.isArray(messages) ||
          (req.thinkingLevel && payload.reasoning_effort !== req.thinkingLevel) ||
          !Array.isArray(tools) || tools.some(tool => !req.editServer || !/^yss_[\w-]+$/.test(String(object(tool.function).name)))) {
        throw changed()
      }
      const images = messages.flatMap(m => Array.isArray(m.content) ? m.content.filter((c: { type: string }) => c.type === 'image_url') : [])
      const limit = target.model.inputLimits?.images?.maxPerMessage
      if (images.length !== (req.images?.length ?? 0) || (limit && images.length > limit)) {
        throw unavailable('图片数量与原请求不符或超过模型限制，已阻止发送。')
      }
      signal.throwIfAborted()
      if (!armed || sealed) throw changed()
      verify()
      call = calls++
      const index = call
      const ids = steeringMarkers(messages)
      const stream = new ResponseStream(() => {
        if (armed && !signal.aborted) track(ids, index, 'confirmed')
      })
      inFlight.set(index, stream)
      recordCall(index, 'running')
      track(ids, index, 'sending')
      const upstream = await fetch(target.url, {
        method: 'POST', redirect: 'error', signal: transport, body,
        headers: { 'content-type': 'application/json', accept: 'text/event-stream',
          ...(target.key ? { authorization: 'Bearer ' + target.key } : {}) },
      })
      if (!upstream.ok || !upstream.body) {
        const refused = upstream.status === 401 || upstream.status === 403
        if (refused) track(ids, call, 'rejected')
        await upstream.body?.cancel().catch(() => {})
        if (refused) {
          throw new WorkbenchError('AUTH_FAILED', '所选服务拒绝授权，请在工作台主机核对 OpenCode 专用 providers.json 后重检。', 503)
        }
        throw unavailable('所选服务未能完成本次请求，请核对模型、服务状态及额度。')
      }
      verify()
      response.writeHead(200, { 'content-type': upstream.headers.get('content-type') ?? 'text/event-stream' })
      // End the downstream HTTP response at the protocol boundary. Waiting for
      // upstream TCP close here can turn a delivered [DONE] into a false failure.
      for await (const chunk of upstream.body) {
        transport.throwIfAborted()
        stream.push(chunk)
        if (stream.done) {
          response.end(chunk)
          finish(index)
          return
        }
        if (!response.write(chunk)) await once(response, 'drain', { signal: transport })
      }
      transport.throwIfAborted()
      stream.end()
      response.end()
      finish(index)
    } catch (error) {
      const stream = call === undefined ? undefined : inFlight.get(call)
      const code = signal.aborted ? 'canceled' : stream?.error ?? (peer.signal.aborted ? 'downstream_disconnected'
        : error instanceof WorkbenchError ? undefined : 'upstream_disconnected')
      const failure = code ? unavailable(streamErrors[code]) : error as WorkbenchError
      if (call !== undefined) finish(call, code, code ? undefined : {
        errorCode: failure.code.toLowerCase(), error: failure.message,
      })
      if (armed && !signal.aborted) fail(failure)
      if (!response.headersSent) response.writeHead(502)
      response.end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') { server.close(); throw unavailable('无法建立受控连接。') }
  return {
    target, token, baseURL: 'http://127.0.0.1:' + address.port + '/v1',
    arm() { armed = true },
    get calls() { return calls },
    seal() {
      sealed = true
      signal.throwIfAborted()
      if (!calls || inFlight.size) throw unavailable(streamErrors.host_ended_early)
    },
    close() {
      armed = false
      for (const index of inFlight.keys()) finish(index, req.signal?.aborted ? 'canceled' : 'host_ended_early')
      controller.abort()
      server.close()
      server.closeAllConnections()
    },
  }
}
