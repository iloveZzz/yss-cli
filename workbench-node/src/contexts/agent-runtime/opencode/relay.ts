import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import { WorkbenchError } from '../../../protocol.js'
import { object } from '../shared/acp-stdio.js'
import type { AgentTurnRequest } from '../types.js'
import { changed, unavailable, type Target } from './profile.js'

// An HTTP success, a role-only delta or a stream error does not prove model processing.
// Inspect a bounded copy of each SSE line, forwarding the original bytes untouched.
async function* observeStream(source: AsyncIterable<Uint8Array>, confirm: () => void) {
  const decoder = new TextDecoder()
  let line = ''
  let confirmed = false
  for await (const chunk of source) {
    if (!confirmed) {
      const lines = (line + decoder.decode(chunk, { stream: true })).split(/\r?\n/)
      line = lines.pop() ?? ''
      if (line.length > 2 * 1024 * 1024) line = 'oversize'
      for (const entry of lines) {
        if (!entry.startsWith('data:')) continue
        try {
          const { choices, error } = object(JSON.parse(entry.slice(5)))
          if (error || !Array.isArray(choices)) continue
          const delta = object(object(choices[0]).delta)
          if (![delta.content, delta.reasoning_content].some(value => typeof value === 'string' && value.length) &&
              !(Array.isArray(delta.tool_calls) && delta.tool_calls.some(item => object(object(item).function).name))) continue
        } catch { continue }
        confirmed = true
        confirm()
        break
      }
    }
    yield chunk
  }
}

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
  recordCall: (index: number, status: 'running' | 'completed' | 'failed') => void) {
  const token = randomBytes(32).toString('hex')
  const controller = new AbortController()
  const signal = req.signal ? AbortSignal.any([req.signal, controller.signal]) : controller.signal
  let armed = false
  let calls = 0
  const inFlight = new Set<number>()
  const finish = (index: number, status: 'completed' | 'failed') => {
    if (inFlight.delete(index)) recordCall(index, status)
  }
  const server = createServer(async (request, response) => {
    if (!armed || signal.aborted || request.method !== 'POST' || request.url !== '/v1/chat/completions' ||
        request.headers.authorization !== 'Bearer ' + token) {
      response.writeHead(403).end()
      return
    }
    let call: number | undefined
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
      if (!armed) throw changed()
      verify()
      call = calls++
      inFlight.add(call)
      recordCall(call, 'running')
      const ids = steeringMarkers(messages)
      track(ids, call, 'sending')
      const upstream = await fetch(target.url, {
        method: 'POST', redirect: 'error', signal, body,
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
      const index = call
      let confirmed = false
      await pipeline(observeStream(upstream.body, () => {
        if (!armed || signal.aborted) return
        confirmed = true
        track(ids, index, 'confirmed')
      }), response, { signal })
      if (!confirmed) throw unavailable('所选服务未返回有效的模型响应，请核对原轮。')
      finish(index, 'completed')
    } catch (error) {
      if (call !== undefined) finish(call, 'failed')
      if (armed && !signal.aborted) fail(error instanceof WorkbenchError ? error : unavailable('无法连接所选服务，请核对 OpenCode 服务地址及授权。'))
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
    close() {
      armed = false
      controller.abort()
      for (const index of inFlight) finish(index, 'failed')
      server.close()
      server.closeAllConnections()
    },
  }
}
