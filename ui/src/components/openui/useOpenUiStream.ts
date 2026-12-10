import { ApiError, sessionHeaders } from '@/services/workbench'
import type { OpenUiStreamFrame } from '@yss/protocol/openui/core'

/**
 * Consumes an authenticated HTTP NDJSON stream (`application/x-ndjson`) emitted by `OpenUiStreamHub`.
 * Eliminates fixed-interval polling while preserving clean AbortSignal cancellation and ApiError semantics.
 */
export async function consumeOpenUiNdjsonStream<TPlan, TResult>(
  url: string,
  signal: AbortSignal,
  onFrame: (frame: OpenUiStreamFrame<TPlan, TResult>) => void,
): Promise<boolean> {
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      ...sessionHeaders(),
      Accept: 'application/x-ndjson',
    },
    signal,
  })

  if (!response.ok) {
    let message = `请求失败 (${response.status})`
    let code: string | undefined
    try {
      const payload = await response.json() as { error?: { message?: string; code?: string }; message?: string }
      message = payload.error?.message || payload.message || message
      code = payload.error?.code
    } catch { /* non-JSON error body */ }
    throw new ApiError(message, response.status, code ? { code } : undefined)
  }

  if (!response.body) return false
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let sawTerminal = false

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const raw of lines) {
        const line = raw.trim()
        if (!line) continue
        try {
          const frame = JSON.parse(line) as OpenUiStreamFrame<TPlan, TResult>
          if (frame.type === 'complete' || frame.type === 'failed') sawTerminal = true
          onFrame(frame)
        } catch { /* ignore malformed partial lines */ }
      }
    }
    const tail = (buffer + decoder.decode()).trim()
    if (tail) {
      try {
        const frame = JSON.parse(tail) as OpenUiStreamFrame<TPlan, TResult>
        if (frame.type === 'complete' || frame.type === 'failed') sawTerminal = true
        onFrame(frame)
      } catch { /* ignore trailing fragment */ }
    }
  } finally {
    try { reader.releaseLock() } catch { /* noop */ }
  }
  return sawTerminal
}
