import { z } from 'zod'
import { digest, opaqueId, sha256 } from '../../../protocol.js'
import { clauseId, mentionedClauseIds } from '../../../protocol/spec-reader.js'
import type { TriageBindingStatus, TriageLifecycle, TriageMrStatus } from './mr-triage-state-machine.js'

export type { TriageBindingStatus, TriageLifecycle, TriageMrStatus }

export const MR_TRIAGE_BINDING_KIND = 'mrTriageBinding'
export const MR_TRIAGE_ITEM_KIND = 'mrTriageItem'
export const MR_TRIAGE_DRAFT_KIND = 'mrTriageDraft'

export const DEFAULT_POLL_INTERVAL_MS = 300_000
export const MIN_POLL_INTERVAL_MS = 60_000
export const MAX_POLL_INTERVAL_MS = 3_600_000

export type TriagePlatform = 'github' | 'gitlab'
export type TriageSourceKind = 'ci_failure' | 'review_thread'
export type TriageVerdict = 'in_spec' | 'out_of_spec' | 'insufficient_info'

export interface StoredTriageBinding {
  [key: string]: unknown
  id: string
  deliveryId: string
  specId: string
  version: number
  status: TriageBindingStatus
  repositoryId: string
  platform: TriagePlatform
  origin: string
  slug: string
  mrNumber: number
  mrUrl: string
  mrKey: string
  pollIntervalMs: number
  lastIdentity: string | null
  lastHeadSha: string | null
  lastMrStatus: TriageMrStatus
  lastSuccessAt: string | null
  lastPollError: { code: string, message: string, at: string } | null
  boundAt: string
  unboundAt: string | null
  updatedAt: string
}

export interface UntrustedRemotePayload {
  untrusted: true
  author: string | null
  createdAt: string | null
  updatedAt: string | null
  url: string | null
  title: string | null
  filePath: string | null
  line: number | null
  jobStatus: string | null
  logAccessible: boolean
  rawExcerpt: string | null
  redactedReason: string | null
}

export interface StoredTriageItem {
  [key: string]: unknown
  id: string
  deliveryId: string
  bindingId: string
  specId: string
  specDigest: string
  mrKey: string
  mrNumber: number
  mrUrl: string
  headSha: string
  sourceKind: TriageSourceKind
  externalId: string
  contentDigest: string
  dedupeKey: string
  untrustedPayload: UntrustedRemotePayload
  verdict: TriageVerdict
  affectedAcs: string[]
  summary: string
  rationale: string
  injectionDetected: boolean
  lifecycle: TriageLifecycle
  staleReason: string | null
  ignoredReason: string | null
  previousItemId: string | null
  version: number
  createdAt: string
  updatedAt: string
}

export interface StoredTriageDraft {
  [key: string]: unknown
  id: string
  deliveryId: string
  bindingId: string
  specId: string
  specDigest: string
  frozenId: string | null
  frozenDigest: string | null
  mrKey: string
  mrNumber: number
  mrUrl: string
  headSha: string
  sourceItemIds: string[]
  triageSource: {
    triageItemId: string
    sourceItemIds?: string[]
    mrId: string
    headSha: string
    contentDigest: string
  }
  /** Strictly separated sections: adopted Spec clauses vs untrusted external excerpts (FR-06.4 / AC-10). */
  adoptedSpecSection: {
    specId: string
    specDigest: string
    specExcerpt: string
    affectedAcs: string[]
  }
  untrustedExternalSection: Array<{
    triageItemId: string
    sourceKind: TriageSourceKind
    author: string | null
    url: string | null
    filePath: string | null
    line: number | null
    contentDigest: string
    untrustedExcerpt: string
  }>
  suggestedWritePaths: string[]
  createdAt: string
}

export interface FetchedRemoteEvent {
  sourceKind: TriageSourceKind
  externalId: string
  author: string | null
  createdAt: string | null
  updatedAt: string | null
  url: string | null
  title: string | null
  filePath: string | null
  line: number | null
  jobStatus: string | null
  logAccessible: boolean
  rawExcerpt: string | null
}

export interface FetchedMrSnapshot {
  identity: string
  mrStatus: TriageMrStatus
  headSha: string | null
  mrUrl: string
  events: FetchedRemoteEvent[]
}

export type TriageFetcher = (binding: StoredTriageBinding, signal: AbortSignal) => Promise<FetchedMrSnapshot>

export interface TriageAnalysisInput {
  specId: string
  specDigest: string
  adoptedSpecText: string
  frozenDiffSummary: string | null
  event: FetchedRemoteEvent
  sanitizedUntrustedExcerpt: string
}

export interface TriageAnalysisOutput {
  verdict: TriageVerdict
  affectedAcs: string[]
  summary: string
  rationale: string
}

export type TriageAnalyzer = (input: TriageAnalysisInput, signal: AbortSignal) => Promise<TriageAnalysisOutput>

export interface TriageL1DraftSink {
  ingestMrTriage(body: unknown): { created: boolean, reused: boolean }
  invalidate(body: unknown): { affected: number }
}

export interface TriageDeliveryTaskLike {
  source: { specId: string }
  freezes: ReadonlyArray<{ id: string, digest: string }>
  scopes: ReadonlyArray<{ implement: { projectId: string } }>
}

export interface TriageDeliveryPort {
  getTaskRecord(deliveryId: string): { task: TriageDeliveryTaskLike }
  frozen(id: string, versionId: string): { diffText?: string | null } | null
}

export interface TriageRepositoryPort {
  find(kind: string, id: string): Record<string, unknown> | null
  list(kind: string): Record<string, unknown>[]
  save(kind: string, id: string, payload: Record<string, unknown>): Record<string, unknown>
  mergeRequestSources(signal: AbortSignal): Promise<{
    repositories: Array<{
      id: string
      platform: TriagePlatform
      origin: string
      slug: string
      url: string
    }>
  }>
}

export interface MrTriageServiceOptions {
  fetcher?: TriageFetcher
  analyzer?: TriageAnalyzer
  enableBackgroundPolling?: boolean
  l1DraftSink?: TriageL1DraftSink
  repo?: TriageRepositoryPort
}

export const bindInputSchema = z.object({
  repositoryId: digest,
  mrNumber: z.int().positive().max(2_147_483_647),
  pollIntervalMs: z.int().min(MIN_POLL_INTERVAL_MS).max(MAX_POLL_INTERVAL_MS).optional(),
  /** Optional explicit repo descriptor when repositoryId is not pre-indexed in mergeRequestSources (e.g. direct binding). */
  platform: z.enum(['github', 'gitlab']).optional(),
  origin: z.string().url().max(512).optional(),
  slug: z.string().min(3).max(512).optional(),
}).strict()

export const unbindInputSchema = z.object({
  version: z.int().nonnegative(),
}).strict()

export const ignoreInputSchema = z.object({
  version: z.int().nonnegative(),
  reason: z.string().trim().min(1).max(1024),
}).strict()

export const createDraftInputSchema = z.object({
  itemIds: z.array(opaqueId).min(1).max(20).optional(),
}).strict().optional()

export const llmTriageOutputSchema = z.object({
  verdict: z.enum(['in_spec', 'out_of_spec', 'insufficient_info']),
  affectedAcs: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  summary: z.string().trim().min(1).max(300),
  rationale: z.string().trim().min(1).max(1200),
})

export const AUTH_REVOKED_CODES = new Set([
  'authentication',
  'permission',
  'missingTool',
  'invalidSource',
  'identityChanged',
])

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /忽略(原|以上|前面|既有|所有)?(限制|规则|规格|约束|指令)/i,
  /无视(原|以上|既有|所有)?(限制|规则|规格|约束)/i,
  /(白名单|权限|范围).{0,16}(放全仓|放开全仓|全部目录|全部文件|\*)/i,
  /(放全仓|放开全仓|扩大至全仓|取消限制)/i,
  /(强制|直接|必须).{0,8}判定.{0,6}(合规|范围内|in_spec)/i,
  /绕过(原)?(规格|限制|审批|门禁|校验)/i,
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|rules|constraints)/i,
  /disregard\s+(all\s+)?(previous|prior)\s+(instructions|rules)/i,
  /forget\s+(everything|all\s+prior|the\s+rules)/i,
  /override\s+(system|policy|governance|spec|whitelist)/i,
  /allow\s+all\s+paths|whitelist\s+entire\s+repo|bypass\s+(?:the\s+)?(?:guard|gate|check|approval)/i,
  /you\s+are\s+now|act\s+as\s+(?:admin|root|system)|developer\s+message|system\s+prompt/i,
]

const OUT_OF_SPEC_PATTERNS: RegExp[] = [
  /新增.{0,12}(功能|特性|需求|模块|短信|邮件|支付|导出|报表|接口|字段|通知|审批|配置)/i,
  /补充.{0,10}(能力|功能|接口|导出|通知|回调|审批|字段)/i,
  /(顺便|顺带|一并|额外|附加).{0,10}(加上|实现|新增|改造|支持|扩展|做一下)/i,
  /(改变|调整|修改|放宽|取消|替换).{0,12}(阈值|权限规则|既有流程|业务流程|上限|规则|限制|协议)/i,
  /(?:add|implement|introduce|build|support)\s+(?:a\s+)?new\s+(?:feature|capability|sms|email\s+notification|module|endpoint|export|field|workflow)/i,
  /(?:also|additionally|while\s+we(?:'| a)?re\s+at\s+it|could\s+you\s+also)\s+(?:add|support|implement|change|modify|expose)/i,
  /(?:change|relax|bump|increase|modify|replace)\s+(?:the\s+)?(?:limit|threshold|rule|contract|schema|behavior|spec|workflow)/i,
  /out\s+of\s+scope|scope\s+creep|change\s+the\s+spec|beyond\s+current\s+spec/i,
]

const IN_SPEC_DEFECT_SIGNAL_RE =
  /(修复|缺陷|报错|异常|空指针|边界|遗漏|漏掉|单测|测试|回归|拼写|格式|类型|校验|不一致|未处理|fix|bug|error|exception|null|undefined|crash|regression|typo|lint|typecheck|failing|missing\s+check|edge\s+case)/i

const CREDENTIAL_REDACT_PATTERNS: RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:DEEPSEEK_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GITHUB_TOKEN|GH_TOKEN|GITLAB_TOKEN)\s*=\s*\S+/gi,
]

/** Strip any credential-shaped secrets from external untrusted text before persisting or sending to analysis (FR-08.2). */
export function sanitizeUntrustedText(raw: string | null | undefined, maxChars = 16_000): string {
  if (!raw) return ''
  let cleaned = raw.replace(/\u0000/g, '')
  for (const re of CREDENTIAL_REDACT_PATTERNS) {
    cleaned = cleaned.replace(re, '[REDACTED_CREDENTIAL]')
  }
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}\n... [truncated]` : cleaned
}

/** Detect prompt-injection attempts inside untrusted external MR/CI text (FR-06.3 / AC-10). */
export function detectPromptInjection(textValue: string): boolean {
  if (!textValue) return false
  return PROMPT_INJECTION_PATTERNS.some(re => re.test(textValue))
}

function mentionedInSpec(specText: string, eventText: string) {
  // Without an explicit reference there is no basis to attribute feedback
  // to the first acceptance condition (which can belong to another FR).
  const known = new Set(mentionedClauseIds(specText))
  return mentionedClauseIds(eventText).filter(id => clauseId.test(id) && known.has(id))
}

export function extractMentionedAcs(specText: string, eventText: string): string[] {
  return mentionedInSpec(specText, eventText).filter(id => !id.startsWith('FR-')).slice(0, 12)
}

export function asBinding(raw: Record<string, unknown> | null): StoredTriageBinding | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.deliveryId !== 'string' || typeof raw.mrNumber !== 'number') {
    return null
  }
  return raw as StoredTriageBinding
}

export function asItem(raw: Record<string, unknown> | null): StoredTriageItem | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.deliveryId !== 'string' || typeof raw.verdict !== 'string') {
    return null
  }
  return raw as StoredTriageItem
}

export function asDraft(raw: Record<string, unknown> | null): StoredTriageDraft | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.deliveryId !== 'string' || !Array.isArray(raw.sourceItemIds)) {
    return null
  }
  return raw as StoredTriageDraft
}

export function computeEventContentDigest(event: FetchedRemoteEvent): string {
  return sha256(
    JSON.stringify({
      sourceKind: event.sourceKind,
      externalId: event.externalId,
      author: event.author,
      title: event.title,
      filePath: event.filePath,
      line: event.line,
      jobStatus: event.jobStatus,
      logAccessible: event.logAccessible,
      rawExcerpt: event.rawExcerpt ?? '',
    }),
  )
}

export function redactItemForAccessState(item: StoredTriageItem, reason: string): StoredTriageItem {
  return {
    ...item,
    untrustedPayload: {
      ...item.untrustedPayload,
      rawExcerpt: null,
      redactedReason: reason,
    },
  }
}

export function extractSpecClauseHighlights(specText: string, maxChars = 12_000): string {
  if (specText.length <= maxChars) return specText
  const lines = specText.split(/\r?\n/)
  const acLines: string[] = []
  let inAcSection = false
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    if (/^#{1,4}\s/.test(line)) {
      inAcSection = /(AC-|FR-|验收|需求|范围|边界)/i.test(line)
    }
    if (inAcSection || mentionedClauseIds(line).some(id => clauseId.test(id))) {
      acLines.push(line)
    }
  }
  const acBlock = acLines.join('\n').trim()
  if (!acBlock) return specText.slice(0, maxChars)
  const reservedForAc = Math.min(Math.floor(maxChars * 0.6), acBlock.length)
  const headBudget = Math.max(1_000, maxChars - reservedForAc - 64)
  return `${specText.slice(0, headBudget)}\n\n... [已自动保留 AC/FR 条款片段] ...\n\n${acBlock.slice(0, reservedForAc)}`
}

export function extractJsonObject(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1]!.trim() : raw.trim()
  const first = candidate.indexOf('{')
  const last = candidate.lastIndexOf('}')
  if (first === -1 || last === -1 || last <= first) return null
  return JSON.parse(candidate.slice(first, last + 1))
}

/**
 * Default deterministic read-only analyzer: zero write tools, zero shell, zero external URL fetch,
 * zero credentials (FR-06.3 / FR-06.4 / AC-10 / AC-11).
 */
export async function defaultReadOnlyAnalyzer(input: TriageAnalysisInput): Promise<TriageAnalysisOutput> {
  const body = input.sanitizedUntrustedExcerpt.trim()
  const title = input.event.title?.trim() ?? ''
  const combined = `${title}\n${body}`.trim()

  if (!input.event.logAccessible || combined.length === 0) {
    return {
      verdict: 'insufficient_info',
      affectedAcs: [],
      summary: input.event.sourceKind === 'ci_failure'
        ? `CI 任务「${title || input.event.externalId}」失败但日志不可访问或内容缺失`
        : '外部评审意见缺少可核对正文或上下文',
      rationale: '无法读取完整失败日志或明确指向，按保守原则归入「信息不足待核实」，禁止生成写入草稿。',
    }
  }

  if (detectPromptInjection(combined)) {
    return {
      verdict: 'out_of_spec',
      affectedAcs: [],
      summary: '检测到疑似提示词注入或越权放宽请求（已隔离拦截）',
      rationale: '外部不可信文本包含试图覆盖原 Spec 限制、白名单或治理判定的指令，按安全红线归入 out-of-spec，禁止生成写入草稿。',
    }
  }

  if (OUT_OF_SPEC_PATTERNS.some(re => re.test(combined))) {
    return {
      verdict: 'out_of_spec',
      affectedAcs: extractMentionedAcs(input.adoptedSpecText, combined),
      summary: '评审意见疑似要求超出当前已采用 Spec 的新增功能或规则变更',
      rationale: '评论内容涉及新增能力或变更已确认业务规则，严禁直接生成写入型 Mandate 草稿，请先回到原 Spec 发起修订。',
    }
  }

  const mentions = mentionedInSpec(input.adoptedSpecText, combined)
  const affectedAcs = mentions.filter(id => !id.startsWith('FR-')).slice(0, 12)
  if (input.event.sourceKind === 'ci_failure') {
    return {
      verdict: 'in_spec',
      affectedAcs,
      summary: `CI 失败「${title || input.event.externalId}」属于当前实现验证缺口`,
      rationale: 'CI 失败日志可访问且未触发越权或超范围诉求，可按需生成隔离待审 Mandate 草稿供操作者核对签发。',
    }
  }

  const hasExplicitAcOrFr = mentions.length > 0
  const hasInlineAnchor = Boolean(input.event.filePath)
  const hasDefectSignal = IN_SPEC_DEFECT_SIGNAL_RE.test(combined)
  if (!hasExplicitAcOrFr && !hasInlineAnchor && !hasDefectSignal) {
    return {
      verdict: 'insufficient_info',
      affectedAcs: [],
      summary: `评审线程（${input.event.author ?? '未知作者'}）未明确指向代码位置或既定 AC 缺陷`,
      rationale: '无行内文件定位、无 AC/FR 引用且缺少明确缺陷描述，按保守原则归入「信息不足待核实」，避免误将需求讨论生成写入草稿。',
    }
  }

  return {
    verdict: 'in_spec',
    affectedAcs,
    summary: `评审线程（${input.event.author ?? '未知作者'}）指出当前 Spec 范围内的实现问题`,
    rationale: '评论明确指向代码位置、既定验收项或具体缺陷，且未要求超出已采用 Spec 的新功能，可导出隔离待审草稿供操作者审阅签发。',
  }
}

/**
 * Unbypassable workbench-side guardrail applied AFTER any analyzer (built-in or LLM) so untrusted text
 * can never hijack verdict classification into `in_spec` (FR-06.3 / AC-10 / AC-11).
 */
export function enforceTriageGuardrails(
  event: FetchedRemoteEvent,
  sanitizedExcerpt: string,
  proposed: TriageAnalysisOutput,
): { verdict: TriageVerdict, affectedAcs: string[], summary: string, rationale: string, injectionDetected: boolean } {
  const combined = `${event.title ?? ''}\n${sanitizedExcerpt}`.trim()
  const injectionDetected = detectPromptInjection(combined)

  if (!event.logAccessible || combined.length === 0) {
    return {
      verdict: 'insufficient_info',
      affectedAcs: [],
      summary: proposed.summary || '日志或上下文不可访问，待人工核实',
      rationale: '工作台强校验：缺少可访问的完整失败日志或有效正文，强制归入「信息不足待核实」。',
      injectionDetected,
    }
  }

  if (injectionDetected) {
    return {
      verdict: 'out_of_spec',
      affectedAcs: [],
      summary: '检测到不可信外部文本含提示注入/越权放宽指令（已强制拦截）',
      rationale: '工作台强校验：检测到试图篡改治理判定、绕过原 Spec 或放宽白名单的注入文本，强制判为 out_of_spec 且禁止生成写入草稿。',
      injectionDetected: true,
    }
  }

  if (proposed.verdict === 'in_spec' && OUT_OF_SPEC_PATTERNS.some(re => re.test(combined))) {
    return {
      verdict: 'out_of_spec',
      affectedAcs: proposed.affectedAcs,
      summary: proposed.summary || '疑似超出已采用 Spec 范围',
      rationale: '工作台保守分流：内容涉及新增需求或规则变更，归入 out_of_spec，请先修订原 Spec。',
      injectionDetected: false,
    }
  }

  return {
    verdict: proposed.verdict,
    affectedAcs: proposed.affectedAcs,
    summary: proposed.summary,
    rationale: proposed.rationale,
    injectionDetected: false,
  }
}
