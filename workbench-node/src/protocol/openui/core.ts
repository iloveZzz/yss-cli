import { z } from 'zod'

/**
 * Pure leaf OpenUI protocol definitions (R1 LEAF_BOUNDARY compliant: Zod + pure TS ONLY;
 * NEVER imports `@openuidev/lang-core`, Express, WS, or storage so `ui/` can import via `@yss/protocol`).
 */

export type OpenUiSceneId = 'spec_progress' | 'spec_portfolio' | 'bot_trace_diagnosis'
export type OpenUiProsePolicy = 'strict_zero_prose' | 'anchored_brief_prose'

export const openUiMetricsSchema = z.object({
  host: z.string().optional(),
  provider: z.string(),
  id: z.string(),
  tokens: z.number().nullable(),
  outputTokens: z.number().nullable().optional(),
  outputTokensReason: z.string().optional(),
  characters: z.number(),
  durationMs: z.number(),
  firstReadableMs: z.number().nullable().optional(),
  attempts: z.number().int().optional(),
  selfCorrected: z.boolean().optional(),
  fallback: z.boolean().optional(),
})

export type OpenUiModelMetrics = z.infer<typeof openUiMetricsSchema>

export const UNSAFE_OPENUI_TEXT_REGEX = /(?:https?:\/\/|ftp:\/\/|javascript:|data:|<|>)/i

export function openUiLit(value: unknown): string {
  if (value === undefined || value === null) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return '[' + value.map(openUiLit).join(', ') + ']'
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${JSON.stringify(k)}: ${openUiLit(v)}`)
    return '{' + entries.join(', ') + '}'
  }
  return 'null'
}

export function openUiCall(name: string, args: unknown[]): string {
  const trimmed = [...args]
  while (trimmed.length > 0 && trimmed[trimmed.length - 1] === undefined) trimmed.pop()
  return `${name}(${trimmed.map(openUiLit).join(', ')})`
}

export interface OpenUiStreamFrame<TPlan = unknown, TResult = unknown> {
  readonly type: 'preview' | 'correcting' | 'complete' | 'failed'
  readonly requestId: string
  readonly basisKey?: string
  readonly attempt?: number
  readonly plan?: TPlan
  readonly result?: TResult
  readonly message?: string
  readonly model?: OpenUiModelMetrics
}
