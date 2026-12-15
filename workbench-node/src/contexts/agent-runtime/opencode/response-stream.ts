import { object } from '../shared/acp-stdio.js'
import { unavailable } from './profile.js'

export const streamErrors = {
  upstream_disconnected: '模型服务连接中断，请核对原轮结果。',
  downstream_disconnected: 'OpenCode 在响应完成前断开连接，请先核对已完成的操作。',
  stream_incomplete: '模型响应不完整，请先核对原轮工具和文件结果。',
  stream_error: '模型服务在响应过程中返回错误，请核对服务状态和原轮结果。',
  invalid_stream: '模型服务返回了无法解析的响应流。',
  host_ended_early: 'OpenCode 提前结束，未确认本轮完整执行。',
  canceled: '本轮已停止。',
}

export type StreamCode = keyof typeof streamErrors

// Inspect a bounded copy. Never retain payloads, model text or tool arguments in events.
export class ResponseStream {
  private decoder = new TextDecoder('utf-8', { fatal: true })
  private tail = ''
  private data = ''
  private limit = 2 * 1024 * 1024
  output = false
  finish = false
  done = false
  error?: StreamCode

  constructor(private confirm: () => void) {}

  private reject(code: StreamCode): never {
    this.error = code
    throw unavailable(streamErrors[code])
  }

  private dispatch() {
    const data = this.data.trim()
    this.data = ''
    if (!data) return
    if (data === '[DONE]') {
      if (!this.output) this.reject('stream_incomplete')
      this.done = true
      return
    }
    let frame
    try { frame = object(JSON.parse(data)) } catch { this.reject('invalid_stream') }
    if (frame.error || frame.type === 'error') this.reject('stream_error')
    if (!Array.isArray(frame.choices)) {
      if (frame.usage) return
      this.reject('invalid_stream')
    }
    for (const choice of frame.choices) {
      const { delta, finish_reason: reason } = object(choice)
      const part = object(delta)
      if (!this.output && ([part.content, part.reasoning_content, part.reasoning].some(v => typeof v === 'string' && v.length) ||
        (Array.isArray(part.tool_calls) && part.tool_calls.some(item => object(object(item).function).name)))) {
        this.output = true
        this.confirm()
      }
      if (reason == null || reason === '') continue
      if (reason === 'error') this.reject('stream_error')
      if (!['stop', 'tool_calls', 'function_call'].includes(String(reason))) this.reject('stream_incomplete')
      this.finish = true
    }
  }

  push(chunk?: Uint8Array) {
    let text: string
    try { text = this.decoder.decode(chunk, { stream: !!chunk }) } catch { this.reject('invalid_stream') }
    const lines = (this.tail + text).split(/\r?\n/)
    this.tail = lines.pop() ?? ''
    for (const line of lines) {
      if (this.done) break
      if (line.length + this.data.length > this.limit) this.reject('invalid_stream')
      if (!line) this.dispatch()
      else if (line.startsWith('data:')) this.data += line.slice(5).replace(/^ /, '') + '\n'
      else if (/^event:\s*error\s*$/.test(line)) this.reject('stream_error')
      else if (!/^(?:[:]|event:|id:|retry:)/.test(line)) this.reject('invalid_stream')
    }
    if (this.tail.length + this.data.length > this.limit) this.reject('invalid_stream')
  }

  end() {
    this.push()
    if (this.tail.trim() || this.data || !this.output || !(this.done || this.finish)) this.reject('stream_incomplete')
  }

  evidence(code?: StreamCode) {
    return {
      hasOutput: this.output, finishReasonSeen: this.finish, doneSeen: this.done,
      ...(code ? { errorCode: code, error: streamErrors[code] } : {}),
    }
  }
}
