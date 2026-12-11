import type {
  AssistantGuiControlConfig,
  ConversationGuiControlConfig,
  EffectiveGuiControlPolicy,
  GuiBrowserProfileMode,
  GuiHandoffCategory,
} from '../../../protocol/contracts/gui-control.js'

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'ticket',
  'code',
  'state',
  'session',
  'session_id',
  'sid',
  'auth',
  'key',
  'api_key',
  'apikey',
  'secret',
  'password',
  'pwd',
  'jwt',
  'signature',
  'sig',
  'nonce',
])

const HTML_TAG_RE = /<[^>]*>/g
const INLINE_URL_RE = /\b(?:https?|ftp|file|javascript|data):\/\/[^\s<>()]+|\bjavascript:[^\s<>()]+/gi

export function sanitizeUrlForDisplay(rawUrl: string | undefined): string {
  if (!rawUrl || !rawUrl.trim()) return ''
  const trimmed = rawUrl.trim()
  try {
    const parsed = new URL(trimmed)
    parsed.username = ''
    parsed.password = ''
    if (parsed.search) {
      const nextParams = new URLSearchParams()
      for (const [key, value] of parsed.searchParams.entries()) {
        const lower = key.toLowerCase()
        const sensitive =
          SENSITIVE_QUERY_KEYS.has(lower) ||
          lower.includes('token') ||
          lower.includes('secret') ||
          lower.includes('password') ||
          lower.includes('ticket')
        nextParams.append(key, sensitive ? '[REDACTED]' : value)
      }
      const query = nextParams.toString()
      parsed.search = query ? `?${query}` : ''
    }
    if (parsed.hash && /(?:token|ticket|code|secret|auth)=/i.test(parsed.hash)) {
      parsed.hash = '#[REDACTED]'
    }
    return parsed.toString()
  } catch {
    return trimmed.replace(/(token|ticket|code|secret|password|auth)=[^&\s#]+/gi, '$1=[REDACTED]')
  }
}

export function isOriginCoveredByCeiling(
  origin: string,
  ceilingOrigins: readonly string[],
): boolean {
  const norm = origin.trim().toLowerCase()
  for (const raw of ceilingOrigins) {
    const entry = raw.trim().toLowerCase()
    if (entry === norm) return true
    const m = entry.match(/^(https?):\/\/(localhost|127\.0\.0\.1|\[::1\]):\*$/)
    if (m) {
      try {
        const parsed = new URL(norm)
        const host = parsed.hostname.toLowerCase()
        const normalizedHost = host === '::1' ? '[::1]' : host
        if (parsed.protocol === `${m[1]}:` && normalizedHost === m[2]) {
          return true
        }
      } catch {
        // ignore invalid origin
      }
    }
  }
  return false
}

export function isRuntimeTccPermissionError(errorCode: string | undefined, rawText: string | undefined): boolean {
  const code = (errorCode ?? '').toUpperCase()
  if (
    code.includes('TCC') ||
    code.includes('SCREEN_RECORDING') ||
    code.includes('ACCESSIBILITY_DENIED') ||
    code === 'PERMISSION_DENIED'
  ) {
    return true
  }
  const text = (rawText ?? '').toLowerCase()
  return (
    /(?:screen\s*recording|accessibility|辅助功能|屏幕录制).*(?:denied|not\s+granted|revoked|missing|permission|未授予|被撤销|权限不足)/i.test(text) ||
    /(?:denied|not\s+granted|revoked|permission\s+required).*(?:screen\s*recording|accessibility|辅助功能|屏幕录制)/i.test(text)
  )
}

export function extractExactHttpOrigin(
  rawUrl: string | undefined,
  selfWorkbenchPort?: number | null,
): string | null {
  if (!rawUrl || !rawUrl.trim()) return null
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  const host = parsed.hostname.toLowerCase()
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  if (isLoopback && selfWorkbenchPort && Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)) === selfWorkbenchPort) {
    return null
  }
  return parsed.origin.toLowerCase()
}

export function sanitizeHandoffModelText(raw: unknown, maxLen = 280): string {
  if (typeof raw !== 'string') return ''
  const stripped = raw
    .replace(HTML_TAG_RE, '')
    .replace(INLINE_URL_RE, '[链接已屏蔽]')
    .replace(/\s+/g, ' ')
    .trim()
  if (!stripped) return ''
  return stripped.length > maxLen ? `${stripped.slice(0, maxLen)}…` : stripped
}

export function sanitizeHandoffCategory(raw: unknown): GuiHandoffCategory {
  if (raw === 'sso_redirect' || raw === 'captcha_or_mfa' || raw === 'password_field') {
    return raw
  }
  return 'login'
}

const SENSITIVE_FIELD_ROLE_RE = /(password|securetextfield|secure_text_field)/i
const SENSITIVE_FIELD_NAME_RE =
  /(?:\b(?:password|passwd|passcode|pin\s*code|secret\s*key|one[-\s]*time\s*code|otp|totp|mfa|2fa)\b|密码|口令|通行密钥|动态码|验证码)/i

export function isSensitiveBrowserRefMeta(meta: {
  role?: string
  name?: string
  secure?: boolean
} | undefined): boolean {
  if (!meta) return false
  if (meta.secure === true) return true
  if (meta.role && SENSITIVE_FIELD_ROLE_RE.test(meta.role)) return true
  if (meta.name && SENSITIVE_FIELD_NAME_RE.test(meta.name)) return true
  return false
}

export function sanitizePolicyArgsForTrace(
  args: Record<string, unknown>,
  maskTypedText = false,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args)) {
    if (maskTypedText && (k === 'text' || k === 'value' || k === 'keys')) {
      out[k] = '[已脱敏]'
    } else if ((k === 'url' || k === 'target_url' || k === 'targetUrl') && typeof v === 'string') {
      out[k] = sanitizeUrlForDisplay(v) || v.slice(0, 64)
    } else {
      out[k] = v
    }
  }
  return out
}

export function formatBrowserPersistenceInfo(
  mode: GuiBrowserProfileMode,
  profileName?: string,
  opts: { isEmbedded?: boolean } = {},
): {
  persistenceMode: 'persistent_isolated' | 'ephemeral_isolated' | 'attached_chrome'
  persistenceLabel: string
  modeLabel: string
} {
  if (mode === 'attach_chrome') {
    return {
      persistenceMode: 'attached_chrome',
      modeLabel: '附着本机 Chrome',
      persistenceLabel: '附着本机 Chrome · 沿用本机标签态（结束或急停仅断附着，不关闭个人 Chrome）',
    }
  }
  if (mode === 'isolated_named') {
    const labelName = profileName?.trim() || 'default'
    if (opts.isEmbedded) {
      return {
        persistenceMode: 'persistent_isolated',
        modeLabel: `内置浏览器 · 持久化档案（${labelName}）`,
        persistenceLabel: `内置浏览器 · 持久化档案（${labelName}）· 登录后跨轮与重启保留，轮末页面保活`,
      }
    }
    return {
      persistenceMode: 'persistent_isolated',
      modeLabel: `隔离持久化档案（${labelName}）`,
      persistenceLabel: `隔离持久化档案（${labelName}）· 登录后跨轮保留`,
    }
  }
  if (opts.isEmbedded) {
    return {
      persistenceMode: 'ephemeral_isolated',
      modeLabel: '内置浏览器 · 无痕内存',
      persistenceLabel: '内置浏览器 · 每次全新无痕（仅本轮有效，下轮隔离重置，轮末页面保活供复查）',
    }
  }
  return {
    persistenceMode: 'ephemeral_isolated',
    modeLabel: '每次全新隔离',
    persistenceLabel: '每次全新隔离 · 仅本轮有效，轮末清除',
  }
}

export function canUseEmbeddedBrowserWithoutCuaDriver(
  policy: EffectiveGuiControlPolicy,
  embeddedBrowserAvailable: boolean,
): boolean {
  return (
    embeddedBrowserAvailable &&
    policy.level === 'G2' &&
    policy.allowedNativeApps.length === 0 &&
    (policy.browserProfileMode === 'isolated_named' || policy.browserProfileMode === 'isolated_new') &&
    !policy.recordVideo
  )
}

export function shouldRouteBrowserToEmbedded(
  policy: EffectiveGuiControlPolicy,
  embeddedBrowserAvailable: boolean,
): boolean {
  return (
    embeddedBrowserAvailable &&
    (policy.level === 'G2' || policy.level === 'G3') &&
    (policy.browserProfileMode === 'isolated_named' || policy.browserProfileMode === 'isolated_new')
  )
}

export function normalizeAssistantBrowserMode(
  input: Partial<AssistantGuiControlConfig> | undefined,
): {
  allowAttachChrome: boolean
  browserProfileMode?: GuiBrowserProfileMode
  browserProfileName?: string
} {
  const mode = input?.browserProfileMode
  const allowAttachChrome = Boolean(input?.allowAttachChrome) || mode === 'attach_chrome'
  const browserProfileName =
    mode === 'isolated_named'
      ? (input?.browserProfileName?.trim().replace(/[^a-zA-Z0-9._-]/g, '_') || 'default')
      : undefined
  return {
    allowAttachChrome,
    browserProfileMode: mode,
    browserProfileName,
  }
}

export function resolveConversationBrowserMode(
  conversation: Partial<ConversationGuiControlConfig> | undefined,
  assistant: AssistantGuiControlConfig,
  opts: { enforceCeiling?: boolean } = {},
):
  | { ok: true; browserProfileMode: GuiBrowserProfileMode; browserProfileName?: string; allowAttachChrome: boolean }
  | { ok: false; code: 'GUI_BROWSER_MODE_NOT_ALLOWED'; message: string } {
  const allowAttachChrome = Boolean(assistant.allowAttachChrome) || assistant.browserProfileMode === 'attach_chrome'
  // HR-D4: Unconfigured legacy assistants/sessions default to isolated_named (desktop & Web unified)
  const requested = conversation?.browserProfileMode ?? assistant.browserProfileMode ?? 'isolated_named'
  if (opts.enforceCeiling !== false && requested === 'attach_chrome' && !allowAttachChrome) {
    return {
      ok: false,
      code: 'GUI_BROWSER_MODE_NOT_ALLOWED',
      message:
        '当前会话选择了「附着本机运行中的 Chrome」，但接手助手未显式开启允许附着本机 Chrome，已阻断派发并保留草稿（零静默降级）。请改选隔离浏览器模式或调整助手配置后重发。',
    }
  }
  const browserProfileName =
    requested === 'isolated_named'
      ? (conversation?.browserProfileName?.trim().replace(/[^a-zA-Z0-9._-]/g, '_') || assistant.browserProfileName || 'default')
      : undefined
  return {
    ok: true,
    browserProfileMode: requested,
    browserProfileName,
    allowAttachChrome,
  }
}

export function narrowBrowserModeForTarget(
  sourceMode: GuiBrowserProfileMode | undefined,
  targetCeiling: AssistantGuiControlConfig,
): { browserProfileMode?: GuiBrowserProfileMode; browserProfileName?: string } {
  const allowAttachChrome = Boolean(targetCeiling.allowAttachChrome) || targetCeiling.browserProfileMode === 'attach_chrome'
  const fallback: GuiBrowserProfileMode | undefined =
    targetCeiling.browserProfileMode && targetCeiling.browserProfileMode !== 'attach_chrome'
      ? targetCeiling.browserProfileMode
      : 'isolated_named'
  if (sourceMode === 'attach_chrome' && !allowAttachChrome) {
    return {
      browserProfileMode: fallback,
      browserProfileName: fallback === 'isolated_named' ? (targetCeiling.browserProfileName || 'default') : undefined,
    }
  }
  const effective = sourceMode ?? targetCeiling.browserProfileMode
  return {
    browserProfileMode: effective,
    browserProfileName: effective === 'isolated_named' ? (targetCeiling.browserProfileName || 'default') : undefined,
  }
}

export function buildHandoffDisciplineLines(policy: EffectiveGuiControlPolicy): string[] {
  if (policy.level !== 'G2' && policy.level !== 'G3') return []
  const info = formatBrowserPersistenceInfo(policy.browserProfileMode, policy.browserProfileName)
  return [
    `  - 当前浏览器连接模式：${info.persistenceLabel}（不静默回退无状态浏览器）。`,
    '  - 【准入与权限阻塞双层纪律】遇到可由用户在受控浏览器内现场完成的登录页、二维码扫码、SSO 跨域跳转、MFA、图形验证码或密码框限制时，严禁盲猜凭据或草率结束轮次，必须调用 `cua_request_human_handoff` 挂起本轮并等待本机操作者在浏览器完成认证后原地续跑（单轮最多 3 次）；若目标页无任何可用现场登录入口（如第三方登录提示暂不可用）、用户放弃接管或命中缺失业务 Origin 白名单导致无法推进，请收尾本轮结论并附带简洁的 ```a2ui 1.0 策略决策卡（提供 2–4 个互斥方案，尊重用户纯文字要求）。',
  ]
}
