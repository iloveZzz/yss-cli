/**
 * Pure zero-I/O declarative Tool Policy Engine (FR-05 / Q4, modeled after Google Gemini CLI Policy Engine).
 * Evaluates prioritized rules and returns deterministic three-state decisions:
 * - `allow`: auto-permitted
 * - `deny`: hard-blocked with stable `redlineCode` and audit reason
 * - `ask_user`: suspended pending explicit human-in-the-loop approval
 */

export type ToolRiskTier = 'readonly' | 'local_write' | 'document_io' | 'gui_control' | 'delegation'

export type ToolPolicyEffect = 'allow' | 'deny' | 'ask_user'

export interface ToolPolicyRequest {
  readonly toolName: string
  readonly namespace: string
  readonly riskTier: ToolRiskTier
  readonly args: Record<string, unknown>
  readonly targetPaths?: readonly string[]
  readonly targetAppId?: string
  readonly targetUrl?: string
  readonly readOnlySession?: boolean
}

export interface ToolPolicyDecision {
  readonly effect: ToolPolicyEffect
  readonly matchedRuleId: string
  readonly priority: number
  readonly reason: string
  readonly redlineCode?: string
  readonly approvalPrompt?: {
    readonly summary: string
    readonly riskTier: ToolRiskTier
  }
}

export interface ToolPolicyRule {
  readonly id: string
  /** Higher priority wins (0..999). Ties prefer stricter decision: deny > ask_user > allow. */
  readonly priority: number
  readonly match: (request: ToolPolicyRequest) => boolean
  readonly decide: (request: ToolPolicyRequest) => Omit<ToolPolicyDecision, 'matchedRuleId' | 'priority'>
}

const EFFECT_SEVERITY: Record<ToolPolicyEffect, number> = {
  allow: 1,
  ask_user: 2,
  deny: 3,
}

const SENSITIVE_HOME_SEGMENTS = [
  '/.ssh/',
  '/.aws/',
  '/.gnupg/',
  '/.kube/',
  '/.config/gh/',
  '/Library/Keychains/',
  '/.yss/',
]

export function isSensitiveToolPath(rawPath: string): boolean {
  const normalized = rawPath.trim().replace(/\\/g, '/')
  if (!normalized) return false
  const padded = normalized.startsWith('/') ? normalized : `/${normalized}`
  if (
    normalized === '..' ||
    normalized.startsWith('../') ||
    padded.includes('/../') ||
    padded.endsWith('/..')
  ) {
    return true
  }
  return SENSITIVE_HOME_SEGMENTS.some(seg => padded.includes(seg) || padded.endsWith(seg.slice(0, -1)))
}

export const DEFAULT_TOOL_POLICY_RULES: readonly ToolPolicyRule[] = [
  {
    id: 'redline-sensitive-path',
    priority: 950,
    match: req => Boolean(req.targetPaths?.some(isSensitiveToolPath)),
    decide: req => ({
      effect: 'deny',
      redlineCode: 'SENSITIVE_PATH_REDLINE',
      reason: `工具「${req.toolName}」试图访问受保护的敏感目录或凭据路径，已被统一策略引擎拦截。`,
    }),
  },
  {
    id: 'redline-readonly-session-write',
    priority: 900,
    match: req => req.readOnlySession === true && req.riskTier !== 'readonly',
    decide: req => ({
      effect: 'deny',
      redlineCode: 'READONLY_SESSION_FORBIDDEN',
      reason: `当前只读会话禁止执行写入或控制类工具「${req.toolName}」。`,
    }),
  },
  {
    id: 'default-gui-control-approval',
    priority: 500,
    match: req => req.riskTier === 'gui_control',
    decide: req => ({
      effect: 'ask_user',
      reason: `桌面或浏览器受控动作「${req.toolName}」需要人工确认授权。`,
      approvalPrompt: {
        summary: `确认执行受控动作：${req.toolName}`,
        riskTier: req.riskTier,
      },
    }),
  },
  {
    id: 'default-readonly-allow',
    priority: 100,
    match: req => req.riskTier === 'readonly' || req.riskTier === 'document_io' || req.riskTier === 'delegation',
    decide: req => ({
      effect: 'allow',
      reason: `工具「${req.toolName}」满足默认受控放行策略。`,
    }),
  },
]

export function evaluateToolPolicy(
  request: ToolPolicyRequest,
  customRules: readonly ToolPolicyRule[] = [],
): ToolPolicyDecision {
  const allRules = [...DEFAULT_TOOL_POLICY_RULES, ...customRules]
  let winner: ToolPolicyDecision | null = null

  for (const rule of allRules) {
    if (!rule.match(request)) continue
    const outcome = rule.decide(request)
    const candidate: ToolPolicyDecision = {
      ...outcome,
      matchedRuleId: rule.id,
      priority: rule.priority,
    }
    if (!winner) {
      winner = candidate
      continue
    }
    if (
      candidate.priority > winner.priority ||
      (candidate.priority === winner.priority && EFFECT_SEVERITY[candidate.effect] > EFFECT_SEVERITY[winner.effect])
    ) {
      winner = candidate
    }
  }

  return winner ?? {
    effect: 'ask_user',
    matchedRuleId: 'fallback-ask-user',
    priority: 0,
    reason: `工具「${request.toolName}」未命中显式放行规则，默认挂起等待确认。`,
    approvalPrompt: {
      summary: `确认执行工具：${request.toolName}`,
      riskTier: request.riskTier,
    },
  }
}
