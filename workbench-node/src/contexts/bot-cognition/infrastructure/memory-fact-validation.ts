import { z } from 'zod'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import { experienceSchema } from '../domain/experience.js'
import { scanStructuredSecrets } from '../domain/bot-memory-security.js'

// Suggested default resident injection budgets (FR-06.1 & FR-06.2)
export const MAX_RESIDENT_MEMORY_LINES = 200
export const MAX_RESIDENT_MEMORY_BYTES = 24 * 1024
export const BUDGET_WARNING_RATIO = 0.8
export const SUPPRESSION_TTL_DAYS = 30

const INLINE_CREDENTIAL_ASSIGNMENT = /\b(?:password|passwd|api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?token|auth[_-]?token|token)\s*[:=]\s*['"]?(?!<[^>]+>|\$\{|example|placeholder|changeme|dummy|redacted|masked|your[_-]|xxxx|\*{3,})([A-Za-z0-9._~+/=-]{6,})['"]?/i
const INLINE_BEARER_HEADER = /\bbearer\s+(?!<[^>]+>|\$\{|example|placeholder|token|your[_-]|xxxx)([A-Za-z0-9._~+/=-]{8,})/i

export interface MemoryBudgetSnapshot {
  residentLines: number
  residentBytes: number
  maxLines: number
  maxBytes: number
  lineRatio: number
  byteRatio: number
  warning: boolean
  exceeded: boolean
}

export const createOrUpdateFactSchema = z.object({
  experience: experienceSchema.optional(),
  confirmExperience: z.boolean().optional(),
  supersedes: opaqueId.optional(),
  replacementReason: z.string().trim().min(1).max(240).optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
  id: z.string().min(1).max(128).optional(),
  topic: z.string().trim().min(1).max(64).optional().default('默认'),
  text: z.string().trim().min(1).max(2000),
  aliases: z.array(z.string().trim().min(1).max(64)).max(16).optional(),
  pathPrefixes: z.array(z.string().trim().min(1).max(200)).max(16).optional(),
  pinned: z.boolean().optional().default(true),
  locked: z.boolean().optional(),
  confirmCandidateOnly: z.boolean().optional(),
  sensitiveRetraction: z.boolean().optional().default(false),
  state: z.enum(['candidate', 'saved', 'ignored']).optional().default('saved'),
  sourceConversationId: opaqueId.nullable().optional().default(null),
  sourceReviewId: opaqueId.nullable().optional().default(null),
})

/**
 * Deterministic Fail-Closed secret / credential scanner for personal memory & project shared facts.
 * Uses high-precision structured secret detection so real keys/tokens/assignments are blocked
 * while normal architecture terminology (e.g. "密码架构/凭据治理") is preserved.
 */
export function assertNoMemorySecrets(label: string, text: string): void {
  const scan = scanStructuredSecrets(label, text)
  if (!scan.clean) {
    const first = scan.findings[0]!
    throw new WorkbenchError(
      'FORBIDDEN',
      `检测到疑似敏感凭据或私钥（规则：${first.rule}，行 ${first.line}），按 Fail-Closed 红线禁止入库。`,
      403,
    )
  }
  if (INLINE_CREDENTIAL_ASSIGNMENT.test(text) || INLINE_BEARER_HEADER.test(text)) {
    throw new WorkbenchError(
      'FORBIDDEN',
      '内容包含疑似真实密钥赋值或 Bearer 认证令牌，按 Fail-Closed 红线禁止存入记忆或项目共享事实。',
      403,
    )
  }
  if (text.includes('日志原文')) {
    throw new WorkbenchError(
      'FORBIDDEN',
      '禁止将原始运行日志存入长期记忆或项目共享事实。',
      403,
    )
  }
}

export function computeMemoryBudget(texts: readonly string[]): MemoryBudgetSnapshot {
  let residentLines = 0
  let residentBytes = 0
  for (const text of texts) {
    const trimmed = text.trim()
    if (!trimmed) continue
    residentLines += trimmed.split(/\r?\n/).length
    residentBytes += Buffer.byteLength(trimmed, 'utf8')
  }
  const lineRatio = residentLines / MAX_RESIDENT_MEMORY_LINES
  const byteRatio = residentBytes / MAX_RESIDENT_MEMORY_BYTES
  const exceeded = residentLines > MAX_RESIDENT_MEMORY_LINES || residentBytes > MAX_RESIDENT_MEMORY_BYTES
  const warning = !exceeded && (lineRatio >= BUDGET_WARNING_RATIO || byteRatio >= BUDGET_WARNING_RATIO)
  return {
    residentLines,
    residentBytes,
    maxLines: MAX_RESIDENT_MEMORY_LINES,
    maxBytes: MAX_RESIDENT_MEMORY_BYTES,
    lineRatio: Number(lineRatio.toFixed(3)),
    byteRatio: Number(byteRatio.toFixed(3)),
    warning,
    exceeded,
  }
}
