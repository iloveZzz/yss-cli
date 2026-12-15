/**
 * Pure domain helpers for Bot execution trace redaction, error extraction, and legacy normalization.
 * Zero I/O — safe for contexts/bot-cognition/domain (check-arch R6).
 */

export const TRACE_SUMMARY_MAX_CHARS = 220
export const TRACE_DETAIL_MAX_CHARS = 4096

const PLACEHOLDER_VALUE = /^(?:<[^>]+>|\$\{[^}]+\}|\$[A-Z0-9_]+|your[_-]|example|changeme|placeholder|dummy|redacted|masked|xxxx+|test_?placeholder|\*{3,})$/i

interface MaskRule {
  pattern: RegExp
  replace: (...args: string[]) => string
}

function maskSecretValue(secret: string): string {
  if (!secret || secret.length <= 8) return '***'
  return `${secret.slice(0, 4)}***${secret.slice(-2)}`
}

const TRACE_MASK_RULES: readonly MaskRule[] = [
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    replace: () => '[已脱敏私钥]',
  },
  {
    pattern: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{12,}|sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{16,})\b/g,
    replace: match => maskSecretValue(match),
  },
  {
    pattern: /(\bAuthorization\s*:\s*(?:Bearer|Basic|Token)\s+)([A-Za-z0-9._~+/=-]{8,})/gi,
    replace: (_full, prefix, secret) => `${prefix}${maskSecretValue(secret)}`,
  },
  {
    pattern: /(\b(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_TOKEN|REFRESH_TOKEN|PASSWORD|PASSWD|CLIENT_SECRET|DB_PASSWORD|AWS_SECRET_ACCESS_KEY|TOKEN|SECRET)\b\s*[:=]\s*['"]?)([A-Za-z0-9._+/=-]{8,})(['"]?)/gi,
    replace: (full, prefix, secret, suffix) => (PLACEHOLDER_VALUE.test(secret) ? full : `${prefix}${maskSecretValue(secret)}${suffix}`),
  },
  {
    pattern: /\b(https?:\/\/[^/\s:@]+:)([^/\s@]+)(@)/gi,
    replace: (_full, prefix, secret, suffix) => `${prefix}${maskSecretValue(secret)}${suffix}`,
  },
]

export interface RedactedText {
  text: string
  masked: boolean
  truncated: boolean
}

export function redactTraceText(raw: string, maxChars = TRACE_DETAIL_MAX_CHARS): RedactedText {
  let text = raw
  let masked = false
  for (const rule of TRACE_MASK_RULES) {
    rule.pattern.lastIndex = 0
    const next = text.replace(rule.pattern, (...args: unknown[]) => {
      const strArgs = args.filter((item): item is string => typeof item === 'string')
      const replaced = rule.replace(...strArgs)
      if (replaced !== strArgs[0]) masked = true
      return replaced
    })
    text = next
  }
  const truncated = text.length > maxChars
  if (truncated) {
    text = `${text.slice(0, Math.max(0, maxChars - 1))}…`
  }
  return { text, masked, truncated }
}

export function isMeaninglessErrorText(value: string | null | undefined): boolean {
  if (!value) return true
  const trimmed = value.trim()
  return !trimmed || trimmed === '{' || trimmed === '}' || trimmed === '[' || trimmed === ']' || trimmed === '{}' || trimmed === '[]'
}

export interface ParsedTraceError {
  summary: string
  detail: string | null
  exitCode: number | null
  masked: boolean
  truncated: boolean
}

export function parseTraceErrorText(raw: string): ParsedTraceError | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  let summary = ''
  let detailText = trimmed
  let exitCode: number | null = null

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      detailText = JSON.stringify(parsed, null, 2)
      const codeVal = parsed.code ?? parsed.exitCode
      if (typeof codeVal === 'number' && Number.isFinite(codeVal)) {
        exitCode = codeVal
      }
      const primary = [parsed.reason, parsed.error, parsed.message]
        .find((item): item is string => typeof item === 'string' && !isMeaninglessErrorText(item))
      const rawOutput = typeof parsed.stderr === 'string' && parsed.stderr.trim()
        ? parsed.stderr
        : (typeof parsed.output === 'string' ? parsed.output : '')
      const outputLine = rawOutput
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(line => line.length > 0 && !line.startsWith('--') && !line.startsWith('-[') && !isMeaninglessErrorText(line))

      if (primary) {
        summary = primary.trim()
      } else if (exitCode !== null && exitCode !== 0) {
        summary = outputLine ? `退出码 ${exitCode}：${outputLine}` : `命令退出码 ${exitCode}`
      } else if (outputLine) {
        summary = outputLine
      }
    } catch {
      // Fallback to plain text line extraction.
    }
  }

  if (!summary) {
    const firstMeaningful = trimmed
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(line => !isMeaninglessErrorText(line))
    summary = firstMeaningful ?? ''
  }

  if (!summary) return null

  const cleanSummary = redactTraceText(summary.replace(/\s+/g, ' ').trim(), TRACE_SUMMARY_MAX_CHARS)
  const cleanDetail = redactTraceText(detailText, TRACE_DETAIL_MAX_CHARS)

  return {
    summary: cleanSummary.text,
    detail: cleanDetail.text,
    exitCode,
    masked: cleanSummary.masked || cleanDetail.masked,
    truncated: cleanSummary.truncated || cleanDetail.truncated,
  }
}

export function normalizeTraceErrorSummary(
  rawError: string | null | undefined,
  fallback: string,
): { summary: string; detail: string | null; exitCode: number | null; masked: boolean; truncated: boolean } {
  if (rawError && !isMeaninglessErrorText(rawError)) {
    const parsed = parseTraceErrorText(rawError)
    if (parsed) {
      return {
        summary: parsed.summary,
        detail: parsed.detail && parsed.detail !== parsed.summary ? parsed.detail : null,
        exitCode: parsed.exitCode,
        masked: parsed.masked,
        truncated: parsed.truncated,
      }
    }
  }
  const cleanFallback = redactTraceText(fallback, TRACE_SUMMARY_MAX_CHARS)
  return {
    summary: cleanFallback.text,
    detail: null,
    exitCode: null,
    masked: cleanFallback.masked,
    truncated: cleanFallback.truncated,
  }
}

export function summarizeInlineText(raw: string, maxChars = 110): RedactedText {
  const flattened = raw.replace(/\s+/g, ' ').trim()
  return redactTraceText(flattened, maxChars)
}

/** Redact before storing a tool event, including a read-only audit event. */
export function redactToolFields(payload: Record<string, unknown>) {
  const row = { ...payload }
  for (const field of ['error', 'errorDetail', 'message', 'displayPath', 'target', 'reason', 'query']) {
    const value = row[field]
    if (typeof value !== 'string') continue
    const clean = value
      .replace(/(?<![\w.])\/(?:Users|home|private|var|tmp)\/[^\s，。；]+/g, '[已脱敏路径]')
      .replace(/("(?:api[_-]?key|authorization|password|token|secret|access_token)"\s*:\s*)"(?:\\.|[^"\\])*"/gi, '$1"***"')
    row[field] = redactTraceText(clean, field === 'errorDetail' ? TRACE_DETAIL_MAX_CHARS : TRACE_SUMMARY_MAX_CHARS).text
  }
  return row
}
