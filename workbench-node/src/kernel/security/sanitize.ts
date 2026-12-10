import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { sha256 } from '../../protocol.js'

export const MAX_MANAGED_PATCH_BYTES = 4 * 1024 * 1024
export const MAX_MANAGED_LOG_BYTES = 256 * 1024

export type SecretRuleKind = 'private_key' | 'token_prefix' | 'auth_header' | 'secret_assignment'

export interface SecretFinding {
  artifactName: string
  line: number
  rule: SecretRuleKind
  preview: string
}

export interface SecretScanResult {
  clean: boolean
  findings: SecretFinding[]
  fingerprint: string
}

const PLACEHOLDER_VALUE = /^(?:<[^>]+>|\$\{[^}]+\}|\$[A-Z0-9_]+|your[_-]|example|changeme|placeholder|dummy|redacted|masked|xxxx+|test_?placeholder|\*{4,})$/i

interface RuleDef {
  rule: SecretRuleKind
  pattern: RegExp
  extractSecret?: (match: RegExpExecArray) => string
}

const SECRET_RULES: readonly RuleDef[] = [
  {
    rule: 'private_key',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  {
    rule: 'token_prefix',
    pattern: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{12,}|sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{16,})\b/g,
  },
  {
    rule: 'auth_header',
    pattern: /\bAuthorization\s*:\s*(?:Bearer|Basic|Token)\s+([A-Za-z0-9._~+/=-]{8,})/gi,
    extractSecret: match => match[1] ?? match[0],
  },
  {
    rule: 'secret_assignment',
    pattern: /\b(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_TOKEN|REFRESH_TOKEN|PASSWORD|PASSWD|CLIENT_SECRET|DB_PASSWORD|AWS_SECRET_ACCESS_KEY)\b\s*[:=]\s*['"]?([A-Za-z0-9._+/=-]{12,})['"]?/gi,
    extractSecret: match => match[1] ?? match[0],
  },
]

function maskToken(secret: string): string {
  if (secret.length <= 8) return '***'
  return `${secret.slice(0, 4)}***${secret.slice(-2)}`
}

function buildMaskedPreview(lineText: string, secret: string): string {
  const trimmed = lineText.trim()
  const masked = secret ? trimmed.replaceAll(secret, maskToken(secret)) : trimmed
  return masked.length > 140 ? `${masked.slice(0, 140)}…` : masked
}

/**
 * Deterministic secret / credential scanner for managed team artifacts (.patch & logs).
 * Always Fail-Closed: returns structured line/rule/masked preview without echoing full secrets.
 */
export function scanManagedContent(artifactName: string, content: string | Uint8Array): SecretScanResult {
  const text = typeof content === 'string'
    ? content
    : Buffer.from(content.buffer, content.byteOffset, content.byteLength).toString('utf8')
  const lines = text.split(/\r?\n/)
  const findings: SecretFinding[] = []

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? ''
    if (!lineText) continue
    for (const def of SECRET_RULES) {
      def.pattern.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = def.pattern.exec(lineText)) !== null) {
        const secret = def.extractSecret ? def.extractSecret(match) : match[0]
        if (def.rule === 'secret_assignment' && PLACEHOLDER_VALUE.test(secret)) {
          continue
        }
        findings.push({
          artifactName,
          line: i + 1,
          rule: def.rule,
          preview: buildMaskedPreview(lineText, secret),
        })
        if (findings.length >= 32) break
      }
      if (findings.length >= 32) break
    }
    if (findings.length >= 32) break
  }

  return {
    clean: findings.length === 0,
    findings,
    fingerprint: sha256(JSON.stringify(['v1', artifactName, sha256(text), findings.length])),
  }
}

export interface RelativizeRoots {
  projectRoot?: string | null
  worktreeRoot?: string | null
  gitRoot?: string | null
  homeDir?: string | null
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Automatically replace local absolute filesystem paths in verifier/CI logs and metadata
 * with project-relative or anonymized placeholders.
 * MUST NEVER be called on lossless `.patch` bytes!
 */
export function relativizeLogText(text: string, roots: RelativizeRoots = {}): { text: string, replacements: number } {
  let out = text
  let replacements = 0

  const entries: Array<{ prefix: string, replacement: string }> = []
  const pushRoot = (raw: string | null | undefined, replacement: string) => {
    if (!raw || !raw.trim()) return
    const normalized = resolve(raw).replace(/\/+$/, '')
    if (!normalized || normalized === '/') return
    entries.push({ prefix: normalized, replacement })
    if (normalized.startsWith('/private/')) {
      entries.push({ prefix: normalized.slice('/private'.length), replacement })
    } else if (normalized.startsWith('/var/') || normalized.startsWith('/tmp/')) {
      entries.push({ prefix: `/private${normalized}`, replacement })
    }
  }

  // Order longest paths first so nested worktree/project roots match before homeDir.
  pushRoot(roots.worktreeRoot, '<worktree>')
  pushRoot(roots.projectRoot, '.')
  pushRoot(roots.gitRoot, '<repo>')
  pushRoot(roots.homeDir ?? homedir(), '<home>')

  const seen = new Set<string>()
  const unique = entries
    .filter(item => {
      if (seen.has(item.prefix)) return false
      seen.add(item.prefix)
      return true
    })
    .sort((a, b) => b.prefix.length - a.prefix.length)

  for (const { prefix, replacement } of unique) {
    const withSlash = new RegExp(escapeRegExp(prefix) + '/', 'g')
    out = out.replace(withSlash, () => {
      replacements += 1
      return replacement === '.' ? '' : `${replacement}/`
    })
    const exact = new RegExp(escapeRegExp(prefix) + '(?![A-Za-z0-9_.-])', 'g')
    out = out.replace(exact, () => {
      replacements += 1
      return replacement
    })
  }

  // Fallback scrub for other macOS/Linux user home directories or macOS private temp folders.
  out = out.replace(/(?:\/Users\/|\/home\/)[A-Za-z0-9._-]+(?=\/|[^A-Za-z0-9._-]|$)/g, () => {
    replacements += 1
    return '<home>'
  })
  out = out.replace(/\/(?:private\/)?var\/folders\/[A-Za-z0-9_/-]+/g, () => {
    replacements += 1
    return '<tmp>'
  })

  return { text: out, replacements }
}

export function managedArtifactByteLimit(kind: 'patch' | 'verifierLog' | 'ciLog'): number {
  return kind === 'patch' ? MAX_MANAGED_PATCH_BYTES : MAX_MANAGED_LOG_BYTES
}
