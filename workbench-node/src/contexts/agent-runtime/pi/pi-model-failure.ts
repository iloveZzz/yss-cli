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
  const status = /^\s*(?:HTTP\s+)?([45]\d{2})\b/i.exec(text)?.[1]
  const http = status ? `（HTTP ${status}）` : ''
  if (status === '401' || /\b(?:invalid_api_key|authentication_error)\b/i.test(text)) {
    return new PiModelFailure('AUTH_FAILED', 'Pi 模型认证失败，请核对当前服务账号及凭据。', 'auth_failed')
  }
  if (/\b(?:insufficient_quota|budget_exhausted|billing_hard_limit_reached|insufficient balance)\b/i.test(text)) {
    return new PiModelFailure('MODEL_BUDGET_EXHAUSTED', 'Pi 模型可用额度已耗尽，请核对服务配额。', 'budget_exhausted')
  }
  if (/\b(?:upstream_rate_limited|rate_limit_exceeded|too many requests|rate limit(?:ed)?)\b/i.test(text) || status === '429') {
    return new PiModelFailure('MODEL_RATE_LIMITED', `Pi 上游模型服务已限流${http}，请稍后重试。`, 'upstream_rate_limited')
  }
  if (status === '503' || /\b(?:overloaded|server_busy|temporarily busy)\b/i.test(text)) {
    return new PiModelFailure('MODEL_BUSY', `Pi 上游模型服务繁忙或暂时不可用${http}，请稍后重试。`, 'upstream_busy')
  }
  // Only explicit input-window diagnostics can justify a fresh segment. An HTTP
  // 400/413, length finish, generic stream error or network failure is insufficient.
  if (/\b(?:context_length_exceeded|context_window_exceeded|context_overflow|prompt_too_long|prompt is too long)\b/i.test(text) ||
      /\b(?:exceed(?:s|ed)?|longer than) (?:the )?(?:model(?:'s)? )?(?:maximum |available )?context (?:length|window)\b/i.test(text) ||
      /\bmaximum context length is [\d,]+ tokens\b.{0,160}\b(?:requested|resulted in|exceeds?)\b/i.test(text) ||
      /上下文(?:长度|窗口)?(?:超出|超过)(?:上限|限制)/.test(text) ||
      /(?:输入|提示词|上下文)(?:长度|令牌数)?(?:超出|超过)(?:模型)?(?:最大|可用)?(?:上下文窗口|上下文长度|长度限制)/.test(text)) {
    return new PiModelFailure('MODEL_CONTEXT_OVERFLOW', 'Pi 模型输入超出上下文窗口，请核对任务进度后继续。', 'context_overflow')
  }
  if (/\b(?:max_output_tokens_exceeded|output_token_limit_exceeded|output token limit reached)\b/i.test(text)) {
    return new PiModelFailure('MODEL_OUTPUT_LIMIT', 'Pi 达到输出长度限制，请核对原轮已完成的操作。', 'output_limit')
  }
  if (/\b(?:stream (?:ended unexpectedly|closed prematurely)|premature close|incomplete response|unexpected end of stream)\b/i.test(text)) {
    return new PiModelFailure('STREAM_INCOMPLETE', 'Pi 模型响应流提前结束，请核对原轮结果。', 'stream_incomplete')
  }
  if (/\b(?:fetch failed|network error|connection error|unable to connect|socket hang up|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT)\b/i.test(text)) {
    return new PiModelFailure('MODEL_CONNECTION_FAILED', loopbackOrigin
      ? `Pi 无法通过本地模型网关 ${loopbackOrigin} 连接所选模型。请核对网关运行状态及当前模型。`
      : 'Pi 未能连接所选模型服务。请核对网络和当前模型，再试一次。', 'upstream_disconnected', 'Pi 模型连接中断。')
  }
  return new PiModelFailure('IO', 'Pi 本轮模型调用失败。', 'stream_error', 'Pi 模型返回错误。')
}
