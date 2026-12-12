import { sha256, WorkbenchError } from '../../protocol.js'
import { scanManagedContent, type SecretScanResult } from '../security/sanitize.js'

export const MAX_TOPIC_RECALL_PER_TURN = 8

/**
 * High-precision structured secret scan (Spec §4.1 / FR-03 / FR-04 / FR-05 / FR-08).
 * Detects PEM private key blocks, real token prefixes (ghp_/glpat-/sk-/AKIA/xox*),
 * Authorization Bearer/Basic/Token headers, and non-placeholder secret assignments,
 * without falsely flagging legitimate architecture prose mentioning "密码/凭据/secret/.env".
 */
export function scanStructuredSecrets(label: string, content: string | Uint8Array): SecretScanResult {
  return scanManagedContent(label, content)
}

export function assertNoStructuredSecrets(label: string, text: string, customMessage?: string): void {
  const scan = scanStructuredSecrets(label, text)
  if (!scan.clean) {
    const first = scan.findings[0]!
    throw new WorkbenchError(
      'FORBIDDEN',
      customMessage ?? `检测到高置信度敏感凭据或私钥（规则：${first.rule}，行 ${first.line}），按 Fail-Closed 红线已阻断。`,
      403,
      { rule: first.rule, line: String(first.line) },
    )
  }
}

/**
 * Normalize text for 30-day exact suppression fingerprint (FR-07.4):
 * trim, collapse whitespace, unify full-width/common punctuation, lowercase ASCII.
 * Only the irreversible SHA-256 hash is persisted — never raw text.
 */
export function normalizeForSuppression(text: string): string {
  return text
    .normalize('NFKC')
    .trim()
    .replace(/[\s\u3000]+/g, ' ')
    .replace(/[，,、；;：:。！？!?（）()【】[\]「」『』“”"'`·—–-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function computeSuppressionFingerprint(text: string): string {
  return sha256(`yss-mem-suppress:v1:${normalizeForSuppression(text)}`)
}

export interface MemoryUsage {
  bytes: number
  omitted: number
  limitBytes: number
  omittedReasons: string[]
  items: Array<{ id: string, revision: number, source: string, topic: string, reason: string, bytes: number }>
}

export interface TopicRecallCandidate {
  id: string
  topic?: string | null
  aliases?: readonly string[] | null
  keywords?: readonly string[] | null
  pathPrefixes?: readonly string[] | null
  text: string
  pinned?: boolean
}

export interface TopicRecallMatch<T extends TopicRecallCandidate> {
  item: T
  hitReason: string
}

/**
 * Exact on-demand recall matcher for non-resident memories & project shared facts (FR-01.4 / GAP-05).
 * Strictly requires prompt text to hit topic name (excluding generic '默认'), configured aliases/keywords,
 * or configured path prefixes. Never leaks non-'默认' topics unconditionally.
 */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function promptMatchesToken(normalizedPrompt: string, rawToken: string): boolean {
  const token = rawToken.trim().toLowerCase()
  if (!token) return false
  // For pure ASCII alphanumeric/underscore tokens (e.g. "SQL", "DB", "API"), enforce ASCII word boundaries
  // so "SQL" never false-matches "noSQL" while still matching "SQL 查询优化" or "sql".
  if (/^[a-z0-9_]+$/i.test(token)) {
    return new RegExp(`(?<![a-z0-9_])${escapeRegExp(token)}(?![a-z0-9_])`, 'i').test(normalizedPrompt)
  }
  return normalizedPrompt.includes(token)
}

export function matchTopicRecall<T extends TopicRecallCandidate>(
  candidates: readonly T[],
  promptText: string,
  limit = MAX_TOPIC_RECALL_PER_TURN,
): Array<TopicRecallMatch<T>> {
  const normalizedPrompt = promptText.trim().toLowerCase()
  if (!normalizedPrompt) return []

  const hits: Array<TopicRecallMatch<T>> = []
  for (const item of candidates) {
    if (hits.length >= limit) break
    const topic = typeof item.topic === 'string' ? item.topic.trim() : ''
    if (topic && topic !== '默认' && promptMatchesToken(normalizedPrompt, topic)) {
      hits.push({ item, hitReason: `命中专题「${topic}」` })
      continue
    }
    const aliasList = [
      ...(Array.isArray(item.aliases) ? item.aliases : []),
      ...(Array.isArray(item.keywords) ? item.keywords : []),
    ]
    let matchedAlias: string | null = null
    for (const rawAlias of aliasList) {
      const alias = typeof rawAlias === 'string' ? rawAlias.trim() : ''
      if (alias.length >= 2 && promptMatchesToken(normalizedPrompt, alias)) {
        matchedAlias = alias
        break
      }
    }
    if (matchedAlias) {
      hits.push({ item, hitReason: `命中关键词「${matchedAlias}」` })
      continue
    }
    const prefixes = Array.isArray(item.pathPrefixes) ? item.pathPrefixes : []
    let matchedPrefix: string | null = null
    for (const rawPrefix of prefixes) {
      const prefix = typeof rawPrefix === 'string' ? rawPrefix.trim().replace(/^\/+|\/+$/g, '') : ''
      if (prefix.length >= 2 && new RegExp('(?:^|[/\\s\\x60"\'‘“(（:：])' +
        escapeRegExp(prefix.replace(/\\/g, '/')) + '(?=$|[/\\s\\x60"\'’”）)、，。,:：])', 'iu').test(normalizedPrompt.replace(/\\/g, '/'))) {
        matchedPrefix = prefix
        break
      }
    }
    if (matchedPrefix) {
      hits.push({ item, hitReason: `命中路径前缀「${matchedPrefix}」` })
    }
  }
  return hits
}

const LIVE_WORK_STATE_PATTERNS: ReadonlyArray<{ label: string, pattern: RegExp }> = [
  { label: 'PR/MR 编号', pattern: /(?:^|\s)(?:PR|MR|pull request|merge request)\s*[#!]\d+|(?:^|\s)!\d{2,}\b|(?:^|\s)#\d{2,}\b/i },
  { label: '临时分支名', pattern: /\b(?:feat|fix|hotfix|wip|chore|refactor|bugfix|release|temp)\/[a-z0-9._/-]{2,}/i },
  { label: 'Commit SHA', pattern: /\b(?:commit\s+[0-9a-f]{7,40}|[0-9a-f]{40})\b/i },
  { label: '单次 CI/构建失败堆栈', pattern: /(?:exit code\s+[1-9]\d*|pipeline\s+#?\d+\s+failed|build\s+failed\s+at|npm ERR!|ERR_PNPM_|Traceback \(most recent call last\)|at\s+\S+\.(?:ts|js|java|rs):\d+:\d+)/i },
  { label: '临时等待/进行中工作态', pattern: /(?:正在(?:等待.*(?:评审|合入|CI|流水线|答复)|排查|调试|修复|处理)|明天继续|稍后继续|当前挂起待核对|待合入状态|本轮尚未结束)/i },
]

/**
 * Deterministic live-work-state filter for `/learn` distillation (FR-06.3).
 * Prevents ephemeral PR/MR numbers, temp branches, commit SHAs, single CI stack traces,
 * or waiting states from polluting long-term semantic memory or project shared facts.
 */
export function detectLiveWorkStatePollution(text: string): string | null {
  const trimmed = text.trim()
  for (const rule of LIVE_WORK_STATE_PATTERNS) {
    if (rule.pattern.test(trimmed)) return rule.label
  }
  return null
}

/** Wrap untrusted / background reference data in explicit non-instruction fences. */
export function fenceReferenceBlock(tag: string, preamble: string, body: string): string {
  return [
    preamble,
    `<<<${tag}_BEGIN>>>`,
    body.trim(),
    `<<<${tag}_END>>>`,
  ].join('\n')
}

const INLINE_CREDENTIAL_ASSIGNMENT = /\b(?:password|passwd|api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?token|auth[_-]?token|token)\s*[:=]\s*['"]?(?!<[^>]+>|\$\{|example|placeholder|changeme|dummy|redacted|masked|your[_-]|xxxx|\*{3,})([A-Za-z0-9._~+/=-]{6,})['"]?/i
const INLINE_BEARER_HEADER = /\bbearer\s+(?!<[^>]+>|\$\{|example|placeholder|token|your[_-]|xxxx)([A-Za-z0-9._~+/=-]{8,})/i

/** Fail-Closed secret scanner for Bot personal memories, project shared facts, and repo fact writes. */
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
}
