export function extractPiToolErrorDetail(rawResult: unknown): { detail?: string, exitCode?: number } {
  if (!rawResult || typeof rawResult !== 'object') return {}
  const res = rawResult as { content?: unknown, error?: unknown, message?: unknown }
  const texts: string[] = []
  if (Array.isArray(res.content)) {
    for (const part of res.content) {
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        const t = (part as { text: string }).text.trim()
        if (t) texts.push(t)
      }
    }
  }
  if (!texts.length && typeof res.error === 'string' && res.error.trim()) texts.push(res.error.trim())
  if (!texts.length && typeof res.message === 'string' && res.message.trim()) texts.push(res.message.trim())
  const joined = texts.join('\n').trim()
  if (!joined) return {}

  let exitCode: number | undefined
  let formatted = joined
  if (joined.startsWith('{') && joined.endsWith('}')) {
    try {
      const parsed = JSON.parse(joined) as Record<string, unknown>
      const rawCode = parsed.code ?? parsed.exitCode
      if (typeof rawCode === 'number' && Number.isFinite(rawCode)) exitCode = rawCode
      formatted = JSON.stringify(parsed, null, 2)
    } catch {
      // Keep raw string when not valid JSON.
    }
  }
  const detail = formatted.length > 4096 ? `${formatted.slice(0, 4095)}…` : formatted
  return { detail, ...(exitCode !== undefined ? { exitCode } : {}) }
}
