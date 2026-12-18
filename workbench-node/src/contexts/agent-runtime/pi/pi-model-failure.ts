import { WorkbenchError } from '../../../protocol.js'

export const piReauthMessage = 'Pi 模型供应商的登录已失效，请在 Pi 中重新登录后重试。'

export function piAuthRejected(diagnostic: unknown): boolean {
  return typeof diagnostic === 'string' && /\binvalid_grant\b|refresh token.{0,100}(?:expired|invalid|revoked|already used)/i.test(diagnostic)
}

export class PiModelFailure extends WorkbenchError {
  constructor(code: string, message: string, readonly traceCode: string, readonly traceMessage = message) {
    super(code, message, 503)
  }
}

// Provider bodies can include request data. Only expose recognized categories and HTTP status.
export function piModelFailure(diagnostic: unknown, loopbackOrigin: string | null): PiModelFailure {
  const text = typeof diagnostic === 'string' ? diagnostic : ''
  if (piAuthRejected(text)) {
    return new PiModelFailure('AUTH_FAILED', piReauthMessage, 'auth_failed', 'Pi 模型授权失败。')
  }
  const status = /^\s*(?:HTTP\s+)?(429|503)\b/i.exec(text)?.[1]
  const http = status ? `（HTTP ${status}）` : ''
  if (/\b(?:upstream_rate_limited|rate_limit_exceeded|too many requests|rate limit(?:ed)?)\b/i.test(text) || status === '429') {
    return new PiModelFailure('MODEL_RATE_LIMITED', `Pi 上游模型服务已限流${http}，请稍后重试。`, 'upstream_rate_limited')
  }
  if (status === '503' || /\b(?:overloaded|server_busy|temporarily busy)\b/i.test(text)) {
    return new PiModelFailure('MODEL_BUSY', `Pi 上游模型服务繁忙或暂时不可用${http}，请稍后重试。`, 'upstream_busy')
  }
  if (/\b(?:fetch failed|network error|connection error|unable to connect|socket hang up|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT)\b/i.test(text)) {
    return new PiModelFailure('MODEL_CONNECTION_FAILED', loopbackOrigin
      ? `Pi 无法通过本地模型网关 ${loopbackOrigin} 连接所选模型。请核对网关运行状态及当前模型。`
      : 'Pi 未能连接所选模型服务。请核对网络和当前模型，再试一次。', 'upstream_disconnected', 'Pi 模型连接中断。')
  }
  return new PiModelFailure('IO', 'Pi 本轮模型调用失败。', 'stream_error', 'Pi 模型返回错误。')
}
