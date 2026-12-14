import {
  defaultAssistantGuiControlConfig,
  defaultConversationGuiControlConfig,
  guiControlLevelRank,
  limitGuiControlLevel,
  type AssistantGuiControlConfig,
  type BotGuiControlLevel,
  type ConversationGuiControlConfig,
  type EffectiveGuiControlPolicy,
  type GuiApprovalKind,
  type GuiBrowserProfileMode,
  type GuiNativeAppAllowEntry,
  type GuiVisionMode,
} from '../../../protocol/contracts/gui-control.js'
import {
  buildHandoffDisciplineLines,
  isOriginCoveredByCeiling,
  narrowBrowserModeForTarget,
  normalizeAssistantBrowserMode,
  resolveConversationBrowserMode,
} from './gui-handoff-policy.js'

export type GuiRedlineCode =
  | 'GUI_DISABLED'
  | 'OUT_OF_WHITELIST_APP'
  | 'OUT_OF_WHITELIST_ORIGIN'
  | 'NON_HTTP_OR_FILE_URL'
  | 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED'
  | 'SENSITIVE_DENYLIST'
  | 'PERSONAL_BROWSER_BLOCKED'
  | 'SELF_AUTOMATION_BLOCKED'
  | 'SECURE_TEXT_FIELD_BLOCKED'
  | 'DESKTOP_OR_UNRESTRICTED_BLOCKED'
  | 'CLIPBOARD_BLOCKED'
  | 'QUIT_OR_KILL_BLOCKED'
  | 'G2_NATIVE_CHROME_OR_UNSUPPORTED_TOOL'
  | 'RUN_STEPS_FOREGROUND_BLOCKED'
  | 'RUN_SCRIPT_FAIL_CLOSED'
  | 'LAUNCH_APP_ARGS_OR_URL_BLOCKED'
  | 'UPLOAD_PROTECTED_OR_INVALID_FILE'
  | 'MID_TURN_WIDENING_BLOCKED'
  | 'LEVEL_INSUFFICIENT'

export interface GuiPolicyDenial {
  decision: 'hard_deny'
  redlineCode: GuiRedlineCode
  reason: string
}

export interface GuiPolicyApprovalRequired {
  decision: 'require_approval'
  approvalKind: GuiApprovalKind
  reason: string
}

export interface GuiPolicyAllow {
  decision: 'allow'
}

export type GuiPolicyDecision = GuiPolicyAllow | GuiPolicyDenial | GuiPolicyApprovalRequired

const SENSITIVE_BUNDLE_ID_EXACT = new Set([
  'com.apple.keychainaccess',
  'com.apple.systempreferences',
  'com.apple.settings.privacysecurity.extension',
  'com.apple.terminal',
  'com.googlecode.iterm2',
  'dev.warp.warp-stable',
  'io.alacritty',
  'net.kovidgoyal.kitty',
  'com.mitchellh.ghostty',
  'co.zeit.hyper',
  'com.github.wez.wezterm',
  'com.bitwarden.desktop',
  'org.keepassxc.keepassxc',
  'com.lastpass.lastpassmacdesktop',
  'com.dashlane.dashlanephonefinal',
  'com.nordpass.macos.nordpass',
  'in.sinew.enpass-desktop',
])

const SENSITIVE_BUNDLE_ID_PREFIXES = [
  'com.1password.',
  'com.agilebits.onepassword',
  'com.bitwarden.',
  'org.keepassxc.',
  'com.lastpass.',
  'com.apple.security.',
  'com.apple.settings.privacy',
]

const SENSITIVE_PROCESS_NAMES = new Set([
  'keychain access',
  '钥匙串访问',
  '1password',
  'bitwarden',
  'keepassxc',
  'lastpass',
  'dashlane',
  'nordpass',
  'enpass',
  'terminal',
  '终端',
  'iterm2',
  'iterm',
  'warp',
  'alacritty',
  'kitty',
  'ghostty',
  'wezterm',
  'system settings',
  'system preferences',
  '系统设置',
  '系统偏好设置',
  'ssh-agent',
  'ssh-askpass',
])

const SENSITIVE_TITLE_RE =
  /(?:keychain|钥匙串|1password|bitwarden|keepass|lastpass|privacy\s*&\s*security|隐私与安全性|ssh\s*key)/i

// Note: Google Chrome (com.google.chrome*) is intentionally excluded from this built-in denylist
// per user policy so assistants may explicitly allowlist Chrome in allowedNativeApps when needed.
// Chrome remains blocked by default unless explicitly allowlisted on both assistant and conversation.
const PERSONAL_BROWSER_BUNDLE_IDS = new Set([
  'com.apple.safari',
  'com.apple.safaritechnologypreview',
  'org.mozilla.firefox',
  'org.mozilla.firefoxdeveloperedition',
  'org.mozilla.nightly',
  'company.thebrowser.browser', // Arc
  'com.microsoft.edgemac',
  'com.microsoft.edgemac.beta',
  'com.brave.browser',
  'com.operasoftware.opera',
  'com.vivaldi.vivaldi',
  'org.chromium.chromium',
  'com.kagi.kagimacos', // Orion
  'app.zen-browser.zen',
])

const PERSONAL_BROWSER_PROCESS_NAMES = new Set([
  'safari',
  'firefox',
  'arc',
  'microsoft edge',
  'msedge',
  'brave browser',
  'brave',
  'opera',
  'vivaldi',
  'chromium',
  'orion',
  'zen',
])

export interface AppIdentityInput {
  appId?: string | null
  name?: string | null
  title?: string | null
  pid?: number | null
}

export interface SelfIdentityContext {
  selfPids?: readonly number[]
  selfWorkbenchPort?: number | null
}

export function normalizeAppId(raw: string): string {
  return raw.trim().toLowerCase()
}

export function checkAppRedline(
  app: AppIdentityInput,
  selfCtx: SelfIdentityContext = {},
): GuiPolicyDenial | null {
  const pid = typeof app.pid === 'number' && Number.isFinite(app.pid) ? app.pid : null
  if (pid !== null && selfCtx.selfPids?.includes(pid)) {
    return {
      decision: 'hard_deny',
      redlineCode: 'SELF_AUTOMATION_BLOCKED',
      reason: '硬红线拦截：严禁枚举、观测或操控承载当前轮次的自身工作台宿主进程。',
    }
  }

  const appId = normalizeAppId(app.appId ?? '')
  const name = (app.name ?? '').trim().toLowerCase()
  const title = (app.title ?? '').trim()

  if (
    (appId && PERSONAL_BROWSER_BUNDLE_IDS.has(appId)) ||
    (name && PERSONAL_BROWSER_PROCESS_NAMES.has(name))
  ) {
    return {
      decision: 'hard_deny',
      redlineCode: 'PERSONAL_BROWSER_BLOCKED',
      reason: '硬红线拦截：用户已登录个人浏览器属于内置黑名单，禁止调试绑定、截屏或读树；访问网页请使用 G2 隔离浏览器。',
    }
  }

  if (
    (appId &&
      (SENSITIVE_BUNDLE_ID_EXACT.has(appId) ||
        SENSITIVE_BUNDLE_ID_PREFIXES.some(prefix => appId.startsWith(prefix)))) ||
    (name && SENSITIVE_PROCESS_NAMES.has(name)) ||
    (title && SENSITIVE_TITLE_RE.test(title))
  ) {
    return {
      decision: 'hard_deny',
      redlineCode: 'SENSITIVE_DENYLIST',
      reason: '硬红线拦截：目标落入工作台内置敏感应用/系统安全黑名单，不可被白名单或审批覆盖。',
    }
  }

  return null
}

/**
 * Silently strip denylist apps, personal browsers, and self workbench PIDs
 * from `list_apps` / `list_windows` results (FR-04.2 / RQ5).
 */
export function filterEnumeratedRecords<T extends AppIdentityInput>(
  items: readonly T[],
  selfCtx: SelfIdentityContext = {},
): T[] {
  return items.filter(item => checkAppRedline(item, selfCtx) === null)
}

export function normalizeOriginPattern(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: false, error: 'Origin 不能为空。' }
  }
  const lower = trimmed.toLowerCase()
  if (lower.startsWith('file:')) {
    return { ok: false, error: '禁止配置原生 file:// Origin；如需访问绑定工程本地原型，请勾选受控静态原型预览开关。' }
  }
  const wildcardMatch = trimmed.match(/^(https?):\/\/(localhost|127\.0\.0\.1|\[::1\]):\*$/i)
  if (wildcardMatch) {
    const scheme = wildcardMatch[1]!.toLowerCase()
    const host = wildcardMatch[2]!.toLowerCase()
    return { ok: true, value: `${scheme}://${host}:*` }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: `Origin 格式无效：${trimmed}（仅支持 http:// 或 https://，本机回环支持 :* 通配端口）。` }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `仅支持 http:// 或 https:// Origin，已拒绝：${trimmed}` }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Origin 不得包含用户名或口令。' }
  }
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    return { ok: false, error: `Origin 仅精确到协议+主机+端口，请勿包含路径或查询串：${trimmed}` }
  }
  return { ok: true, value: parsed.origin.toLowerCase() }
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase()
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]'
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && isLoopbackHost(parsed.hostname)
  } catch {
    return false
  }
}

export function checkUrlAgainstOriginPolicy(
  rawUrl: string,
  allowedOrigins: readonly string[],
  opts: { selfWorkbenchPort?: number | null; ephemeralPreviewOrigin?: string | null } = {},
): GuiPolicyAllow | GuiPolicyDenial {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return {
      decision: 'hard_deny',
      redlineCode: 'NON_HTTP_OR_FILE_URL',
      reason: '目标 URL 不能为空。',
    }
  }
  if (/^file:/i.test(trimmed)) {
    return {
      decision: 'hard_deny',
      redlineCode: 'NON_HTTP_OR_FILE_URL',
      reason: '硬红线拦截：禁止原生 file:// 导航；访问绑定工程本地原型请使用工作台受控本机回环 HTTP 静态预览。',
    }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return {
      decision: 'hard_deny',
      redlineCode: 'NON_HTTP_OR_FILE_URL',
      reason: `URL 格式无效：${trimmed}`,
    }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      decision: 'hard_deny',
      redlineCode: 'NON_HTTP_OR_FILE_URL',
      reason: `硬红线拦截：仅允许 http/https 页面，已拒绝协议 ${parsed.protocol}`,
    }
  }

  const effectivePort = parsed.port
    ? Number(parsed.port)
    : parsed.protocol === 'https:'
      ? 443
      : 80
  if (
    opts.selfWorkbenchPort &&
    isLoopbackHost(parsed.hostname) &&
    effectivePort === opts.selfWorkbenchPort
  ) {
    return {
      decision: 'hard_deny',
      redlineCode: 'SELF_AUTOMATION_BLOCKED',
      reason: `硬红线拦截：禁止操控当前运行工作台自身的本地 HTTP 主端口（:${opts.selfWorkbenchPort}）。`,
    }
  }

  const normalizedOrigin = parsed.origin.toLowerCase()
  if (opts.ephemeralPreviewOrigin && normalizedOrigin === opts.ephemeralPreviewOrigin.toLowerCase()) {
    return { decision: 'allow' }
  }

  for (const pattern of allowedOrigins) {
    const p = pattern.trim().toLowerCase()
    if (!p) continue
    const wc = p.match(/^(https?):\/\/(localhost|127\.0\.0\.1|\[::1\]):\*$/)
    if (wc) {
      const scheme = `${wc[1]}:`
      const host = wc[2] === '[::1]' ? '[::1]' : wc[2]
      const parsedHost = parsed.hostname.toLowerCase() === '::1' ? '[::1]' : parsed.hostname.toLowerCase()
      if (parsed.protocol === scheme && parsedHost === host) {
        return { decision: 'allow' }
      }
      continue
    }
    if (normalizedOrigin === p) {
      return { decision: 'allow' }
    }
  }

  return {
    decision: 'hard_deny',
    redlineCode: 'OUT_OF_WHITELIST_ORIGIN',
    reason: `硬红线拦截：目标 Origin ${normalizedOrigin} 不在当前生效的浏览器 Origin 白名单内。`,
  }
}

export function sanitizeAssistantGuiControlConfig(
  input: Partial<AssistantGuiControlConfig> | undefined,
): { ok: true; value: AssistantGuiControlConfig } | { ok: false; error: string } {
  const base = defaultAssistantGuiControlConfig()
  const maxLevel = input?.maxLevel ?? base.maxLevel
  const defaultLevel = input?.defaultLevel ?? maxLevel

  if (guiControlLevelRank(defaultLevel) > guiControlLevelRank(maxLevel)) {
    return { ok: false, error: `助手新会话默认档位（${defaultLevel}）不能高于上限档位（${maxLevel}）。` }
  }

  const allowedOrigins: string[] = []
  const seenOrigins = new Set<string>()
  for (const raw of input?.allowedOrigins ?? []) {
    const norm = normalizeOriginPattern(raw)
    if (!norm.ok) return norm
    if (!seenOrigins.has(norm.value)) {
      seenOrigins.add(norm.value)
      allowedOrigins.push(norm.value)
    }
  }

  const allowedNativeApps: GuiNativeAppAllowEntry[] = []
  const seenApps = new Set<string>()
  for (const entry of input?.allowedNativeApps ?? []) {
    const appId = entry.appId?.trim() ?? ''
    if (!appId) continue
    const redline = checkAppRedline({ appId, name: entry.label })
    if (redline) {
      return { ok: false, error: `${appId} 属于敏感黑名单或个人浏览器，禁止加入白名单：${redline.reason}` }
    }
    const key = normalizeAppId(appId)
    if (!seenApps.has(key)) {
      seenApps.add(key)
      allowedNativeApps.push({
        appId,
        label: entry.label?.trim() || undefined,
        platform: entry.platform,
      })
    }
  }

  const allowProjectPrototypePreview = Boolean(input?.allowProjectPrototypePreview)

  if ((maxLevel === 'G1' || maxLevel === 'G3') && allowedNativeApps.length === 0) {
    return {
      ok: false,
      error: `${maxLevel} 档位必须至少登记 1 项非黑名单原生应用白名单。`,
    }
  }
  if (defaultLevel === 'G1' && allowedNativeApps.length === 0) {
    return {
      ok: false,
      error: '默认档位设为 G1 时，原生应用白名单至少需包含 1 项非黑名单应用。',
    }
  }
  if (maxLevel === 'G2' && allowedOrigins.length === 0 && !allowProjectPrototypePreview) {
    return {
      ok: false,
      error: 'G2 档位须至少配置 1 项有效 Origin 白名单，或勾选「允许经受控本机回环 HTTP 静态预览访问绑定工程本地原型」。',
    }
  }

  const browserMode = normalizeAssistantBrowserMode(input)
  return {
    ok: true,
    value: {
      maxLevel,
      defaultLevel,
      allowedOrigins,
      allowProjectPrototypePreview,
      allowedNativeApps,
      allowAttachChrome: browserMode.allowAttachChrome,
      browserProfileMode: browserMode.browserProfileMode,
      browserProfileName: browserMode.browserProfileName,
    },
  }
}

export function deriveDefaultConversationGuiControlConfig(
  assistantConfig: AssistantGuiControlConfig | undefined,
): ConversationGuiControlConfig {
  if (!assistantConfig || assistantConfig.maxLevel === 'G0') {
    return defaultConversationGuiControlConfig()
  }
  return {
    level: limitGuiControlLevel(assistantConfig.defaultLevel, assistantConfig.maxLevel),
    allowedOrigins: [...assistantConfig.allowedOrigins],
    allowProjectPrototypePreview: assistantConfig.allowProjectPrototypePreview,
    allowedNativeApps: assistantConfig.allowedNativeApps.map(entry => ({ ...entry })),
    visionMode: 'on_demand',
    autoEchoScreenshots: true,
    recordTrace: false,
    recordVideo: false,
    browserProfileMode: assistantConfig.browserProfileMode,
    browserProfileName: assistantConfig.browserProfileName,
  }
}

export function sanitizeConversationGuiControlConfig(
  input: Partial<ConversationGuiControlConfig> | undefined,
  assistantCeiling: AssistantGuiControlConfig | undefined,
  opts: { hasBoundValidProject: boolean; enforceCeiling?: boolean } = { hasBoundValidProject: false },
): { ok: true; value: ConversationGuiControlConfig } | { ok: false; error: string } {
  const ceiling = assistantCeiling ?? defaultAssistantGuiControlConfig()
  const level = input?.level ?? 'G0'

  if (opts.enforceCeiling !== false && guiControlLevelRank(level) > guiControlLevelRank(ceiling.maxLevel)) {
    return {
      ok: false,
      error: `会话 GUI 档位（${level}）不能高于助手上限（${ceiling.maxLevel}）。`,
    }
  }

  const allowedOrigins: string[] = []
  const seenOrigins = new Set<string>()
  for (const raw of input?.allowedOrigins ?? []) {
    const norm = normalizeOriginPattern(raw)
    if (!norm.ok) return norm
    if (opts.enforceCeiling !== false && !isOriginCoveredByCeiling(norm.value, ceiling.allowedOrigins)) {
      return { ok: false, error: `会话 Origin ${norm.value} 超出助手白名单上限。` }
    }
    if (!seenOrigins.has(norm.value)) {
      seenOrigins.add(norm.value)
      allowedOrigins.push(norm.value)
    }
  }

  const ceilingApps = new Map(ceiling.allowedNativeApps.map(a => [normalizeAppId(a.appId), a]))
  const allowedNativeApps: GuiNativeAppAllowEntry[] = []
  const seenApps = new Set<string>()
  for (const entry of input?.allowedNativeApps ?? []) {
    const appId = entry.appId?.trim() ?? ''
    if (!appId) continue
    const redline = checkAppRedline({ appId, name: entry.label })
    if (redline) {
      return { ok: false, error: `${appId} 属于敏感黑名单或个人浏览器，禁止加入白名单。` }
    }
    const key = normalizeAppId(appId)
    if (opts.enforceCeiling !== false && !ceilingApps.has(key)) {
      return { ok: false, error: `会话原生应用 ${appId} 超出助手白名单上限。` }
    }
    if (!seenApps.has(key)) {
      seenApps.add(key)
      allowedNativeApps.push({
        appId,
        label: entry.label?.trim() || ceilingApps.get(key)?.label,
        platform: entry.platform ?? ceilingApps.get(key)?.platform,
      })
    }
  }

  const allowProjectPrototypePreview = Boolean(input?.allowProjectPrototypePreview)
  if (opts.enforceCeiling !== false && allowProjectPrototypePreview && !ceiling.allowProjectPrototypePreview) {
    return { ok: false, error: '助手未开启绑定工程本地原型受控静态预览，会话无法单独启用。' }
  }

  if ((level === 'G1' || level === 'G3') && allowedNativeApps.length === 0) {
    return {
      ok: false,
      error:
        level === 'G1'
          ? 'G1 档位须保留至少 1 项原生应用白名单；若无原生应用观测需求，请直接降为 G0（关闭）。'
          : 'G3 档位须保留至少 1 项原生应用白名单。',
    }
  }

  if (level === 'G2' && allowedOrigins.length === 0) {
    if (!allowProjectPrototypePreview) {
      return {
        ok: false,
        error: 'G2 档位须至少勾选 1 项 Origin 白名单，或启用绑定工程本地原型受控静态预览。',
      }
    }
    if (!opts.hasBoundValidProject) {
      return {
        ok: false,
        error: '未绑定有效项目的独立单聊无法仅凭「绑定工程本地原型」启用 G2，请至少配置 1 项显式 http:// 或 https:// Origin。',
      }
    }
  }

  const visionMode: GuiVisionMode = input?.visionMode === 'disabled' ? 'disabled' : 'on_demand'
  const autoEchoScreenshots = input?.autoEchoScreenshots === false ? false : true
  const recordTrace = level === 'G0' ? false : Boolean(input?.recordTrace)
  const recordVideo = recordTrace ? Boolean(input?.recordVideo) : false
  const modeRes = resolveConversationBrowserMode(input, ceiling, { enforceCeiling: opts.enforceCeiling })
  if (!modeRes.ok) return { ok: false, error: modeRes.message }
  const { browserProfileMode, browserProfileName } = modeRes

  return {
    ok: true,
    value: {
      level,
      allowedOrigins,
      allowProjectPrototypePreview,
      allowedNativeApps,
      visionMode,
      autoEchoScreenshots,
      recordTrace,
      recordVideo,
      browserProfileMode,
      browserProfileName,
    },
  }
}

/**
 * Pure deterministic digest (FNV-1a 64-bit hex) over the static GUI discipline inputs:
 * level, allowedOrigins, allowProjectPrototypePreview, allowedNativeApps, effectiveVisionMode.
 * Explicitly EXCLUDES `recordTrace` / `recordVideo` so toggling recording never causes
 * unnecessary native-session cold rebuilds (FR-02.3 / AC-15).
 */
export function computeGuiAllowlistDigest(input: {
  level: BotGuiControlLevel
  allowedOrigins: readonly string[]
  allowProjectPrototypePreview: boolean
  allowedNativeApps: readonly GuiNativeAppAllowEntry[]
  effectiveVisionMode: GuiVisionMode
  browserProfileMode?: GuiBrowserProfileMode
}): string {
  const canonical = JSON.stringify({
    level: input.level,
    origins: [...input.allowedOrigins].map(o => o.toLowerCase()).sort(),
    preview: Boolean(input.allowProjectPrototypePreview),
    apps: [...input.allowedNativeApps].map(a => normalizeAppId(a.appId)).sort(),
    vision: input.effectiveVisionMode,
    browserMode: input.browserProfileMode ?? 'isolated_named',
  })
  let h1 = 0x811c9dc5n
  const prime = 0x01000193n
  const mask32 = 0xffffffffn
  let h2 = 0xcbf29ce484222325n
  const prime64 = 0x100000001b3n
  const mask64 = 0xffffffffffffffffn
  for (let i = 0; i < canonical.length; i += 1) {
    const ch = BigInt(canonical.charCodeAt(i))
    h1 = ((h1 ^ ch) * prime) & mask32
    h2 = ((h2 ^ ch) * prime64) & mask64
  }
  return `gui1-${h1.toString(16).padStart(8, '0')}-${h2.toString(16).padStart(16, '0')}`
}

export type ResolveEffectiveGuiPolicyResult =
  | { ok: true; policy: EffectiveGuiControlPolicy }
  | {
      ok: false
      code: 'GUI_WHITELIST_INTERSECTION_EMPTY' | 'GUI_SOLO_PROTOTYPE_UNAVAILABLE' | 'GUI_BROWSER_MODE_NOT_ALLOWED'
      message: string
      effectiveLevel: BotGuiControlLevel
    }

export function resolveEffectiveGuiControlPolicy(params: {
  assistantConfig?: AssistantGuiControlConfig
  conversationConfig?: ConversationGuiControlConfig
  hasBoundValidProject: boolean
  modelSupportsVision: boolean
  forceG0?: boolean
}): ResolveEffectiveGuiPolicyResult {
  const assistant = params.assistantConfig ?? defaultAssistantGuiControlConfig()
  const conversation = params.conversationConfig ?? deriveDefaultConversationGuiControlConfig(assistant)

  if (params.forceG0) {
    const effectiveVisionMode: GuiVisionMode = 'disabled'
    return {
      ok: true,
      policy: {
        level: 'G0',
        allowedOrigins: [],
        allowProjectPrototypePreview: false,
        allowedNativeApps: [],
        visionMode: 'disabled',
        effectiveVisionMode,
        visionDowngradeReason: 'user_disabled',
        autoEchoScreenshots: false,
        recordTrace: false,
        recordVideo: false,
        browserProfileMode: 'isolated_named',
        allowlistDigest: computeGuiAllowlistDigest({
          level: 'G0',
          allowedOrigins: [],
          allowProjectPrototypePreview: false,
          allowedNativeApps: [],
          effectiveVisionMode,
        }),
      },
    }
  }

  const level = limitGuiControlLevel(conversation.level, assistant.maxLevel)
  if (level === 'G0') {
    const effectiveVisionMode: GuiVisionMode =
      conversation.visionMode === 'disabled'
        ? 'disabled'
        : params.modelSupportsVision
          ? 'on_demand'
          : 'disabled'
    return {
      ok: true,
      policy: {
        level: 'G0',
        allowedOrigins: [],
        allowProjectPrototypePreview: false,
        allowedNativeApps: [],
        visionMode: conversation.visionMode,
        effectiveVisionMode,
        visionDowngradeReason:
          conversation.visionMode === 'disabled'
            ? 'user_disabled'
            : !params.modelSupportsVision
              ? 'text_only_model'
              : undefined,
        autoEchoScreenshots: false,
        recordTrace: false,
        recordVideo: false,
        browserProfileMode: 'isolated_named',
        allowlistDigest: computeGuiAllowlistDigest({
          level: 'G0',
          allowedOrigins: [],
          allowProjectPrototypePreview: false,
          allowedNativeApps: [],
          effectiveVisionMode,
        }),
      },
    }
  }

  const allowedOrigins = conversation.allowedOrigins.filter(o => isOriginCoveredByCeiling(o, assistant.allowedOrigins))
  const allowProjectPrototypePreview =
    params.hasBoundValidProject &&
    Boolean(conversation.allowProjectPrototypePreview) &&
    Boolean(assistant.allowProjectPrototypePreview)

  const assistantAppMap = new Map(
    assistant.allowedNativeApps
      .filter(a => checkAppRedline({ appId: a.appId, name: a.label }) === null)
      .map(a => [normalizeAppId(a.appId), a]),
  )
  const allowedNativeApps = conversation.allowedNativeApps
    .filter(a => checkAppRedline({ appId: a.appId, name: a.label }) === null)
    .filter(a => assistantAppMap.has(normalizeAppId(a.appId)))
    .map(a => ({ ...a }))

  if (level === 'G1' && allowedNativeApps.length === 0) {
    return {
      ok: false,
      code: 'GUI_WHITELIST_INTERSECTION_EMPTY',
      effectiveLevel: level,
      message:
        '本轮生效 GUI 档位为 G1，但会话与接手助手的原生应用白名单交集为空，已阻断派发并保留草稿。请调整白名单或显式降档为 G0 后重发。',
    }
  }

  if (level === 'G2' && allowedOrigins.length === 0 && !allowProjectPrototypePreview) {
    if (!params.hasBoundValidProject && conversation.allowProjectPrototypePreview && assistant.allowProjectPrototypePreview) {
      return {
        ok: false,
        code: 'GUI_SOLO_PROTOTYPE_UNAVAILABLE',
        effectiveLevel: level,
        message:
          '当前独立单聊未绑定有效项目，无法使用「绑定工程本地原型」静态预览；请至少配置 1 项显式 http:// 或 https:// Origin，或降档为 G0 后重发。',
      }
    }
    return {
      ok: false,
      code: 'GUI_WHITELIST_INTERSECTION_EMPTY',
      effectiveLevel: level,
      message:
        '本轮生效 GUI 档位为 G2，但会话与接手助手的浏览器 Origin 白名单交集为空且未启用可用工程静态预览，已阻断派发并保留草稿。请调整白名单或显式降档后重发。',
    }
  }

  if (level === 'G3' && allowedNativeApps.length === 0) {
    return {
      ok: false,
      code: 'GUI_WHITELIST_INTERSECTION_EMPTY',
      effectiveLevel: level,
      message:
        '本轮生效 GUI 档位为 G3，但会话与接手助手的原生应用白名单交集为空，已阻断派发并保留草稿。请调整白名单或显式降档后重发。',
    }
  }

  const visionMode: GuiVisionMode = conversation.visionMode === 'disabled' ? 'disabled' : 'on_demand'
  const effectiveVisionMode: GuiVisionMode =
    visionMode === 'disabled'
      ? 'disabled'
      : params.modelSupportsVision
        ? 'on_demand'
        : 'disabled'
  const visionDowngradeReason =
    visionMode === 'disabled'
      ? 'user_disabled'
      : !params.modelSupportsVision
        ? 'text_only_model'
        : undefined

  const recordTrace = Boolean(conversation.recordTrace)
  const recordVideo = recordTrace ? Boolean(conversation.recordVideo) : false
  const modeRes = resolveConversationBrowserMode(conversation, assistant, { enforceCeiling: true })
  if (!modeRes.ok) return { ok: false, code: modeRes.code, effectiveLevel: level, message: modeRes.message }
  const { browserProfileMode, browserProfileName, allowAttachChrome } = modeRes

  return {
    ok: true,
    policy: {
      level,
      allowedOrigins,
      allowProjectPrototypePreview,
      allowedNativeApps,
      visionMode,
      effectiveVisionMode,
      visionDowngradeReason,
      autoEchoScreenshots: conversation.autoEchoScreenshots !== false,
      recordTrace,
      recordVideo,
      allowAttachChrome,
      browserProfileMode,
      browserProfileName,
      allowlistDigest: computeGuiAllowlistDigest({
        level,
        allowedOrigins,
        allowProjectPrototypePreview,
        allowedNativeApps,
        effectiveVisionMode,
        browserProfileMode,
      }),
    },
  }
}

export function computeBranchGuiControlConfig(
  source: ConversationGuiControlConfig | undefined,
  assistantCeiling: AssistantGuiControlConfig | undefined,
): ConversationGuiControlConfig {
  const ceiling = assistantCeiling ?? defaultAssistantGuiControlConfig()
  if (!source || source.level === 'G0' || ceiling.maxLevel === 'G0') {
    return defaultConversationGuiControlConfig()
  }
  const assistantOriginSet = new Set(ceiling.allowedOrigins.map(o => o.toLowerCase()))
  const assistantAppSet = new Set(ceiling.allowedNativeApps.map(a => normalizeAppId(a.appId)))
  const narrowed = narrowBrowserModeForTarget(source.browserProfileMode, ceiling)
  return {
    level: limitGuiControlLevel(source.level, ceiling.maxLevel),
    allowedOrigins: source.allowedOrigins.filter(o => assistantOriginSet.has(o.toLowerCase())),
    allowProjectPrototypePreview: Boolean(source.allowProjectPrototypePreview && ceiling.allowProjectPrototypePreview),
    allowedNativeApps: source.allowedNativeApps
      .filter(a => assistantAppSet.has(normalizeAppId(a.appId)))
      .map(a => ({ ...a })),
    visionMode: source.visionMode === 'disabled' ? 'disabled' : 'on_demand',
    autoEchoScreenshots: source.autoEchoScreenshots !== false,
    recordTrace: false,
    recordVideo: false,
    browserProfileMode: narrowed.browserProfileMode,
    browserProfileName: narrowed.browserProfileName,
  }
}

export function computeHandoffGuiControlConfig(
  source: ConversationGuiControlConfig | undefined,
  targetAssistantCeiling: AssistantGuiControlConfig | undefined,
): ConversationGuiControlConfig {
  return computeBranchGuiControlConfig(source, targetAssistantCeiling)
}

const CLIPBOARD_HOTKEY_KEYS = new Set(['c', 'v', 'x'])
const CLIPBOARD_MENU_PATTERNS = [/\bcopy\b/i, /\bcut\b/i, /\bpaste\b/i, /拷贝|复制|剪切|粘贴/]
const QUIT_MENU_PATTERNS = [/\bquit\b/i, /\bexit\b/i, /退出/]

function isClipboardHotkey(keys: readonly string[]): boolean {
  const norm = keys.map(k => k.trim().toLowerCase())
  const hasPrimaryModifier = norm.some(k => k === 'cmd' || k === 'command' || k === 'meta' || k === 'ctrl' || k === 'control')
  if (!hasPrimaryModifier) return false
  return norm.some(k => CLIPBOARD_HOTKEY_KEYS.has(k))
}

function isQuitHotkey(keys: readonly string[]): boolean {
  const norm = keys.map(k => k.trim().toLowerCase())
  const hasCmd = norm.some(k => k === 'cmd' || k === 'command' || k === 'meta')
  const hasAlt = norm.some(k => k === 'alt' || k === 'option')
  if (hasCmd && norm.includes('q')) return true
  if (hasAlt && norm.includes('f4')) return true
  return false
}

function matchesMenuPattern(menuPath: unknown, patterns: readonly RegExp[]): boolean {
  const parts: string[] = Array.isArray(menuPath)
    ? menuPath.map(p => String(p ?? ''))
    : typeof menuPath === 'string'
      ? [menuPath]
      : []
  return parts.some(part => patterns.some(re => re.test(part)))
}

export interface GuiToolEvaluationContext extends SelfIdentityContext {
  targetApp?: AppIdentityInput | null
  targetUrl?: string | null
  targetIsIsolatedBrowser?: boolean
  targetRole?: string | null
  driverKernelEnforcesManifest?: boolean
  priorBackgroundUnavailable?: boolean
  isEmbeddedBrowser?: boolean
}

const G1_READONLY_TOOLS = new Set([
  'cua_list_apps',
  'cua_list_windows',
  'cua_get_window_state',
  'cua_verify_state',
  'cua_get_guide',
  'cua_capture_screenshot',
])

const G2_BROWSER_TOOLS = new Set([
  'cua_browser_prepare', 'cua_get_browser_state', 'cua_browser_navigate',
  'cua_browser_click', 'cua_browser_type', 'cua_browser_select',
  'cua_browser_pointer', 'cua_browser_dialog', 'cua_browser_set_input_files',
  'cua_browser_download', 'cua_spreadsheet_inspect', 'cua_spreadsheet_write',
  'cua_request_human_handoff',
])

const G3_NATIVE_MUTATION_TOOLS = new Set([
  'cua_launch_app',
  'cua_click',
  'cua_type_text',
  'cua_set_value',
  'cua_press_key',
  'cua_hotkey',
  'cua_scroll',
  'cua_drag',
  'cua_invoke_menu',
  'cua_set_window_frame',
  'cua_run_steps',
  'cua_run_script',
])

export function isNativeAppAllowlisted(
  app: AppIdentityInput | null | undefined,
  policy: EffectiveGuiControlPolicy,
): boolean {
  if (!app) return false
  const allowSet = new Set(policy.allowedNativeApps.map(entry => normalizeAppId(entry.appId)))
  if (allowSet.size === 0) return false
  const appId = normalizeAppId(app.appId ?? '')
  const name = normalizeAppId(app.name ?? '')
  return (Boolean(appId) && allowSet.has(appId)) || (Boolean(name) && allowSet.has(name))
}

function checkSecureFieldArg(args: Record<string, unknown>, ctx: GuiToolEvaluationContext): GuiPolicyDenial | null {
  const role = String(ctx.targetRole ?? args.role ?? args.element_role ?? '').toLowerCase()
  const isSecure =
    Boolean(args.secure) ||
    Boolean(args.is_secure) ||
    role.includes('securetextfield') ||
    role.includes('password')
  if (isSecure) {
    return {
      decision: 'hard_deny',
      redlineCode: 'SECURE_TEXT_FIELD_BLOCKED',
      reason: '硬红线拦截：禁止读取、回显或自动填充密码框（AXSecureTextField / password）内容；如需人工登录，请调用 cua_request_human_handoff 交由本机操作者处理。',
    }
  }
  return null
}

function checkTargetDesktopOrUnrestricted(args: Record<string, unknown>): GuiPolicyDenial | null {
  const target = (args.target && typeof args.target === 'object' ? args.target : null) as Record<string, unknown> | null
  if (target?.kind === 'desktop' || args.target_kind === 'desktop') {
    return {
      decision: 'hard_deny',
      redlineCode: 'DESKTOP_OR_UNRESTRICTED_BLOCKED',
      reason: '硬红线拦截：本期禁止全局桌面级观测与输入（target.kind="desktop"）。',
    }
  }
  if (args.permission_mode === 'unrestricted' || args.mode === 'unrestricted') {
    return {
      decision: 'hard_deny',
      redlineCode: 'DESKTOP_OR_UNRESTRICTED_BLOCKED',
      reason: '硬红线拦截：严禁使用 unrestricted 无审批模式。',
    }
  }
  return null
}

export function evaluateGuiToolPolicy(
  toolName: string,
  rawArgs: Record<string, unknown>,
  policy: EffectiveGuiControlPolicy,
  ctx: GuiToolEvaluationContext = {},
): GuiPolicyDecision {
  if (policy.level === 'G0') {
    return {
      decision: 'hard_deny',
      redlineCode: 'GUI_DISABLED',
      reason: '当前会话 GUI 控制档位为 G0（关闭），禁止任何桌面或浏览器控制调用。',
    }
  }

  if (toolName === 'cua_clipboard_read' || toolName === 'cua_clipboard_write') {
    return {
      decision: 'hard_deny',
      redlineCode: 'CLIPBOARD_BLOCKED',
      reason: '硬红线拦截：G1–G3 全链路禁止读写系统剪贴板。',
    }
  }

  const desktopOrUnrestricted = checkTargetDesktopOrUnrestricted(rawArgs)
  if (desktopOrUnrestricted) return desktopOrUnrestricted

  const secureField = checkSecureFieldArg(rawArgs, ctx)
  if (secureField) return secureField

  // Enumeration and governed guide
  if (toolName === 'cua_list_apps' || toolName === 'cua_list_windows' || toolName === 'cua_get_guide') {
    return { decision: 'allow' }
  }

  // Hotkey & menu hard redlines (clipboard & quit)
  if (toolName === 'cua_hotkey' || toolName === 'cua_press_key') {
    const keys = Array.isArray(rawArgs.keys)
      ? rawArgs.keys.map(k => String(k))
      : typeof rawArgs.key === 'string'
        ? [rawArgs.key, ...(Array.isArray(rawArgs.modifiers) ? rawArgs.modifiers.map(m => String(m)) : [])]
        : []
    if (isClipboardHotkey(keys)) {
      return {
        decision: 'hard_deny',
        redlineCode: 'CLIPBOARD_BLOCKED',
        reason: '硬红线拦截：禁止发送剪贴板快捷键（cmd/ctrl + c/v/x）。',
      }
    }
    if (isQuitHotkey(keys)) {
      return {
        decision: 'hard_deny',
        redlineCode: 'QUIT_OR_KILL_BLOCKED',
        reason: '硬红线拦截：禁止发送应用退出快捷键（cmd+q / alt+f4）。',
      }
    }
  }

  if (toolName === 'cua_invoke_menu') {
    const menuPath = rawArgs.menu_path ?? rawArgs.path ?? rawArgs.item
    if (matchesMenuPattern(menuPath, CLIPBOARD_MENU_PATTERNS)) {
      return {
        decision: 'hard_deny',
        redlineCode: 'CLIPBOARD_BLOCKED',
        reason: '硬红线拦截：禁止调用 Copy/Cut/Paste 剪贴板菜单项。',
      }
    }
    if (matchesMenuPattern(menuPath, QUIT_MENU_PATTERNS)) {
      return {
        decision: 'hard_deny',
        redlineCode: 'QUIT_OR_KILL_BLOCKED',
        reason: '硬红线拦截：禁止调用 Quit/Exit 退出应用菜单项。',
      }
    }
  }

  // G1 level check
  if (policy.level === 'G1') {
    if (!G1_READONLY_TOOLS.has(toolName)) {
      return {
        decision: 'hard_deny',
        redlineCode: 'LEVEL_INSUFFICIENT',
        reason: `当前档位为 G1（白名单原生应用只读观测），禁止调用 ${toolName}。`,
      }
    }
  }

  // G2 level check: strictly typed browser_* + optional read-only native allowlist
  if (policy.level === 'G2' && G3_NATIVE_MUTATION_TOOLS.has(toolName)) {
    return {
      decision: 'hard_deny',
      redlineCode: 'G2_NATIVE_CHROME_OR_UNSUPPORTED_TOOL',
      reason: `硬红线拦截：G2 档位禁止调用原生交互/批处理/脚本工具 ${toolName}（隔离浏览器须仅使用类型化 browser_* 工具）。`,
    }
  }

  // Lightweight screenshot capture (G1 native allowlist, G2/G3 isolated browser or native allowlist)
  if (toolName === 'cua_capture_screenshot') {
    const requestedTarget = typeof rawArgs.target === 'string' ? rawArgs.target.trim().toLowerCase() : ''
    const wantsNative = requestedTarget === 'window' || requestedTarget === 'native'
      || Boolean(rawArgs.window_id || rawArgs.app || ctx.targetApp)
    const wantsBrowser = requestedTarget === 'browser'
      || ctx.targetIsIsolatedBrowser === true
      || (!wantsNative && guiControlLevelRank(policy.level) >= guiControlLevelRank('G2'))
    if (wantsBrowser) {
      if (guiControlLevelRank(policy.level) < guiControlLevelRank('G2')) {
        return {
          decision: 'hard_deny',
          redlineCode: 'LEVEL_INSUFFICIENT',
          reason: `当前档位 ${policy.level} 不支持隔离浏览器截屏（需要 G2 及以上）。`,
        }
      }
      const candidateUrl =
        typeof rawArgs.url === 'string'
          ? rawArgs.url
          : typeof ctx.targetUrl === 'string'
            ? ctx.targetUrl
            : undefined
      if (candidateUrl) {
        const originCheck = checkUrlAgainstOriginPolicy(candidateUrl, policy.allowedOrigins, {
          selfWorkbenchPort: ctx.selfWorkbenchPort,
          ephemeralPreviewOrigin: policy.ephemeralPreviewOrigin,
        })
        if (originCheck.decision !== 'allow') return originCheck
      }
      return { decision: 'allow' }
    }
    if (ctx.targetApp) {
      const appRedline = checkAppRedline(ctx.targetApp, ctx)
      if (appRedline) return appRedline
      if (!isNativeAppAllowlisted(ctx.targetApp, policy)) {
        return {
          decision: 'hard_deny',
          redlineCode: 'OUT_OF_WHITELIST_APP',
          reason:
            policy.allowedNativeApps.length === 0
              ? '硬红线拦截：当前会话原生应用白名单为空（零桌面窗口暴露），禁止截取原生窗口。'
              : `硬红线拦截：目标原生应用（${ctx.targetApp.appId || ctx.targetApp.name || '未知'}）不在生效白名单内。`,
        }
      }
    } else if (policy.allowedNativeApps.length === 0) {
      return {
        decision: 'hard_deny',
        redlineCode: 'OUT_OF_WHITELIST_APP',
        reason: '硬红线拦截：当前会话原生应用白名单为空（零桌面窗口暴露），禁止截取原生窗口。',
      }
    }
    return { decision: 'allow' }
  }

  // Read-only native window inspection (G1/G2/G3)
  if (toolName === 'cua_get_window_state' || toolName === 'cua_verify_state') {
    if (toolName === 'cua_verify_state' && ctx.targetIsIsolatedBrowser) {
      return {
        decision: 'hard_deny',
        redlineCode: 'G2_NATIVE_CHROME_OR_UNSUPPORTED_TOOL',
        reason: '硬红线拦截：禁止对网页内容使用 verify_state，请使用新鲜 cua_get_browser_state(snapshot_format:"semantic_v2") 核验。',
      }
    }
    if (ctx.targetApp) {
      const appRedline = checkAppRedline(ctx.targetApp, ctx)
      if (appRedline) return appRedline
      if (!isNativeAppAllowlisted(ctx.targetApp, policy)) {
        return {
          decision: 'hard_deny',
          redlineCode: 'OUT_OF_WHITELIST_APP',
          reason:
            policy.allowedNativeApps.length === 0
              ? '硬红线拦截：当前会话原生应用白名单为空（零桌面窗口暴露），禁止观测原生窗口。'
              : `硬红线拦截：目标原生应用（${ctx.targetApp.appId || ctx.targetApp.name || '未知'}）不在生效白名单内。`,
        }
      }
    } else if (policy.allowedNativeApps.length === 0) {
      return {
        decision: 'hard_deny',
        redlineCode: 'OUT_OF_WHITELIST_APP',
        reason: '硬红线拦截：当前会话原生应用白名单为空（零桌面窗口暴露），禁止观测原生窗口。',
      }
    }
    return { decision: 'allow' }
  }

  // Typed browser tools (G2/G3)
  if (G2_BROWSER_TOOLS.has(toolName)) {
    if (guiControlLevelRank(policy.level) < guiControlLevelRank('G2')) {
      return {
        decision: 'hard_deny',
        redlineCode: 'LEVEL_INSUFFICIENT',
        reason: `当前档位 ${policy.level} 不支持隔离浏览器工具 ${toolName}（需要 G2 及以上）。`,
      }
    }
    const candidateUrl =
      typeof rawArgs.url === 'string'
        ? rawArgs.url
        : typeof ctx.targetUrl === 'string'
          ? ctx.targetUrl
          : undefined
    if (candidateUrl) {
      const originCheck = checkUrlAgainstOriginPolicy(candidateUrl, policy.allowedOrigins, {
        selfWorkbenchPort: ctx.selfWorkbenchPort,
        ephemeralPreviewOrigin: policy.ephemeralPreviewOrigin,
      })
      if (originCheck.decision !== 'allow') return originCheck
    }
    if (toolName === 'cua_browser_dialog' && rawArgs.delivery_mode === 'foreground' && !ctx.isEmbeddedBrowser) {
      return {
        decision: 'require_approval',
        approvalKind: 'single_foreground',
        reason: '隔离浏览器原生弹窗请求单次前台投递，须经本机原轮审批卡确认。',
      }
    }
    return { decision: 'allow' }
  }

  // G3 native mutation tools
  if (G3_NATIVE_MUTATION_TOOLS.has(toolName)) {
    if (policy.level !== 'G3') {
      return {
        decision: 'hard_deny',
        redlineCode: 'LEVEL_INSUFFICIENT',
        reason: `当前档位 ${policy.level} 不支持原生应用控制 ${toolName}（需要 G3）。`,
      }
    }

    if (toolName === 'cua_run_script') {
      if (!ctx.driverKernelEnforcesManifest) {
        return {
          decision: 'hard_deny',
          redlineCode: 'RUN_SCRIPT_FAIL_CLOSED',
          reason: '硬红线拦截：当前驱动不具备与工作台一致的内核级白名单/黑名单强制约束，cua_run_script 已按 Fail-Closed 关闭。',
        }
      }
      return { decision: 'allow' }
    }

    if (toolName === 'cua_launch_app') {
      const addArgs = rawArgs.additional_arguments
      if (Array.isArray(addArgs) && addArgs.length > 0) {
        return {
          decision: 'hard_deny',
          redlineCode: 'LAUNCH_APP_ARGS_OR_URL_BLOCKED',
          reason: '硬红线拦截：严禁向 launch_app 传入 additional_arguments（防止注入调试端口或绕过安全策略）。',
        }
      }
      const launchTarget: AppIdentityInput = {
        appId: String(rawArgs.bundle_id ?? rawArgs.app_id ?? rawArgs.app ?? ctx.targetApp?.appId ?? ''),
        name: String(rawArgs.name ?? rawArgs.app_name ?? ctx.targetApp?.name ?? ''),
      }
      const appRedline = checkAppRedline(launchTarget, ctx)
      if (appRedline) return appRedline
      if (!isNativeAppAllowlisted(launchTarget, policy)) {
        return {
          decision: 'hard_deny',
          redlineCode: 'OUT_OF_WHITELIST_APP',
          reason: `硬红线拦截：目标应用 ${launchTarget.appId || launchTarget.name} 不在生效原生应用白名单内。`,
        }
      }
      const urls = Array.isArray(rawArgs.urls) ? rawArgs.urls.map(u => String(u)) : []
      for (const u of urls) {
        if (/^https?:/i.test(u)) {
          const check = checkUrlAgainstOriginPolicy(u, policy.allowedOrigins, {
            selfWorkbenchPort: ctx.selfWorkbenchPort,
            ephemeralPreviewOrigin: policy.ephemeralPreviewOrigin,
          })
          if (check.decision !== 'allow') {
            return {
              decision: 'hard_deny',
              redlineCode: 'LAUNCH_APP_ARGS_OR_URL_BLOCKED',
              reason: `硬红线拦截：launch_app 参数 urls 中的 ${u} 未通过 Origin 白名单校验。`,
            }
          }
        } else if (/^file:/i.test(u)) {
          return {
            decision: 'hard_deny',
            redlineCode: 'LAUNCH_APP_ARGS_OR_URL_BLOCKED',
            reason: `硬红线拦截：禁止通过 launch_app urls 传入 file:// URL：${u}`,
          }
        }
      }
      return { decision: 'allow' }
    }

    if (toolName === 'cua_run_steps') {
      if (rawArgs.foreground_fallback === true) {
        return {
          decision: 'hard_deny',
          redlineCode: 'RUN_STEPS_FOREGROUND_BLOCKED',
          reason: '硬红线拦截：run_steps 严禁设置 foreground_fallback: true。',
        }
      }
      if (rawArgs.delivery_mode === 'foreground') {
        return {
          decision: 'hard_deny',
          redlineCode: 'RUN_STEPS_FOREGROUND_BLOCKED',
          reason: '硬红线拦截：run_steps 严禁设置顶层 delivery_mode: "foreground"；如需单次切前台请拆出单步单独申请。',
        }
      }
      const steps = Array.isArray(rawArgs.steps) ? rawArgs.steps : []
      if (steps.length > 64) {
        return {
          decision: 'hard_deny',
          redlineCode: 'RUN_STEPS_FOREGROUND_BLOCKED',
          reason: 'run_steps 单批步骤数超过上限（64 步）。',
        }
      }
      if (ctx.targetApp) {
        const appRedline = checkAppRedline(ctx.targetApp, ctx)
        if (appRedline) return appRedline
        if (!isNativeAppAllowlisted(ctx.targetApp, policy)) {
          return {
            decision: 'hard_deny',
            redlineCode: 'OUT_OF_WHITELIST_APP',
            reason: '硬红线拦截：run_steps 目标原生应用不在生效白名单内。',
          }
        }
      }
      for (let i = 0; i < steps.length; i += 1) {
        const step = (steps[i] && typeof steps[i] === 'object' ? steps[i] : {}) as Record<string, unknown>
        if (step.delivery_mode === 'foreground' || step.foreground_fallback === true) {
          return {
            decision: 'hard_deny',
            redlineCode: 'RUN_STEPS_FOREGROUND_BLOCKED',
            reason: `硬红线拦截：run_steps 第 ${i + 1} 步包含禁止的 foreground/foreground_fallback 参数。`,
          }
        }
        const stepDesktop = checkTargetDesktopOrUnrestricted(step)
        if (stepDesktop) return stepDesktop
        const stepSecure = checkSecureFieldArg(step, ctx)
        if (stepSecure) return stepSecure
        const action = String(step.action ?? step.tool ?? '').toLowerCase()
        if (action.includes('clipboard')) {
          return {
            decision: 'hard_deny',
            redlineCode: 'CLIPBOARD_BLOCKED',
            reason: `硬红线拦截：run_steps 第 ${i + 1} 步尝试访问剪贴板。`,
          }
        }
        if (action === 'hotkey' || action === 'press_key') {
          const keys = Array.isArray(step.keys) ? step.keys.map(k => String(k)) : []
          if (isClipboardHotkey(keys)) {
            return {
              decision: 'hard_deny',
              redlineCode: 'CLIPBOARD_BLOCKED',
              reason: `硬红线拦截：run_steps 第 ${i + 1} 步包含禁止的剪贴板快捷键。`,
            }
          }
          if (isQuitHotkey(keys)) {
            return {
              decision: 'hard_deny',
              redlineCode: 'QUIT_OR_KILL_BLOCKED',
              reason: `硬红线拦截：run_steps 第 ${i + 1} 步包含禁止的退出应用快捷键。`,
            }
          }
        }
        if (action === 'invoke_menu') {
          const mp = step.menu_path ?? step.path ?? step.item
          if (matchesMenuPattern(mp, CLIPBOARD_MENU_PATTERNS)) {
            return {
              decision: 'hard_deny',
              redlineCode: 'CLIPBOARD_BLOCKED',
              reason: `硬红线拦截：run_steps 第 ${i + 1} 步尝试调用剪贴板菜单。`,
            }
          }
          if (matchesMenuPattern(mp, QUIT_MENU_PATTERNS)) {
            return {
              decision: 'hard_deny',
              redlineCode: 'QUIT_OR_KILL_BLOCKED',
              reason: `硬红线拦截：run_steps 第 ${i + 1} 步尝试调用退出菜单。`,
            }
          }
        }
      }
      return { decision: 'allow' }
    }

    // Other G3 native single actions: verify app whitelist + redline
    if (ctx.targetIsIsolatedBrowser) {
      return {
        decision: 'hard_deny',
        redlineCode: 'G2_NATIVE_CHROME_OR_UNSUPPORTED_TOOL',
        reason: '硬红线拦截：禁止对隔离浏览器窗口发送原生 UI 操控，请使用类型化 browser_* 工具。',
      }
    }
    if (ctx.targetApp) {
      const appRedline = checkAppRedline(ctx.targetApp, ctx)
      if (appRedline) return appRedline
      if (!isNativeAppAllowlisted(ctx.targetApp, policy)) {
        return {
          decision: 'hard_deny',
          redlineCode: 'OUT_OF_WHITELIST_APP',
          reason: `硬红线拦截：目标原生应用（${ctx.targetApp.appId || ctx.targetApp.name || '未知'}）不在生效白名单内。`,
        }
      }
    } else if (policy.allowedNativeApps.length === 0) {
      return {
        decision: 'hard_deny',
        redlineCode: 'OUT_OF_WHITELIST_APP',
        reason: '硬红线拦截：生效原生应用白名单为空。',
      }
    }

    if (rawArgs.delivery_mode === 'foreground') {
      return {
        decision: 'require_approval',
        approvalKind: 'single_foreground',
        reason: '目标动作请求单次前台投递（delivery_mode:"foreground"），须经本机原轮审批卡确认。',
      }
    }

    return { decision: 'allow' }
  }

  return {
    decision: 'hard_deny',
    redlineCode: 'LEVEL_INSUFFICIENT',
    reason: `未授权的 GUI 工具调用：${toolName}`,
  }
}

export interface UploadCandidateMetadata {
  requestedPath: string
  resolvedPath: string
  fileName: string
  bytes: number
  exists: boolean
  isSymlink: boolean
  isDirectory: boolean
  isRegularFile: boolean
  inEffectiveWorkspace: boolean
  inRoundStagingDir?: boolean
  insideDataDir: boolean
  insideSensitiveHomeDir: boolean
}

const PROTECTED_FILENAME_EXACT = new Set([
  '.git',
  '.env',
  '.npmrc',
  '.netrc',
  '.pypirc',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  'authorized_keys',
  'known_hosts',
  'credentials',
  'credentials.json',
])

const PROTECTED_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.kdbx', '.ppk']

export function isProtectedFileName(fileName: string, resolvedPath: string): boolean {
  const lowerName = fileName.trim().toLowerCase()
  if (PROTECTED_FILENAME_EXACT.has(lowerName)) return true
  if (lowerName.startsWith('.env.')) return true
  if (PROTECTED_EXTENSIONS.some(ext => lowerName.endsWith(ext))) return true
  const normalizedPath = resolvedPath.replace(/\\/g, '/').toLowerCase()
  if (normalizedPath.includes('/.git/') || normalizedPath.endsWith('/.git')) return true
  return false
}

export function isPathInsideSensitiveHomeDir(resolvedPath: string, homeDir: string): boolean {
  const normPath = resolvedPath.replace(/\\/g, '/').toLowerCase()
  const normHome = homeDir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  if (!normHome) return false
  const sensitiveRoots = [
    `${normHome}/.ssh`,
    `${normHome}/.aws`,
    `${normHome}/.gnupg`,
    `${normHome}/.kube`,
    `${normHome}/.npmrc`,
    `${normHome}/.netrc`,
    `${normHome}/library/keychains`,
  ]
  return sensitiveRoots.some(root => normPath === root || normPath.startsWith(`${root}/`))
}

export function evaluateUploadBatchPolicy(
  files: readonly UploadCandidateMetadata[],
  targetUrl: string | undefined,
  opts: { hasBoundValidProject: boolean },
): GuiPolicyDecision {
  if (files.length === 0) {
    return {
      decision: 'hard_deny',
      redlineCode: 'UPLOAD_PROTECTED_OR_INVALID_FILE',
      reason: '文件上传列表为空。',
    }
  }
  if (files.length > 32) {
    return {
      decision: 'hard_deny',
      redlineCode: 'UPLOAD_PROTECTED_OR_INVALID_FILE',
      reason: `单次上传文件数超过上限（${files.length} > 32）。`,
    }
  }

  for (const f of files) {
    if (!f.exists) {
      return {
        decision: 'hard_deny',
        redlineCode: 'UPLOAD_PROTECTED_OR_INVALID_FILE',
        reason: `待上传文件不存在：${f.fileName}`,
      }
    }
    if (f.isSymlink) {
      return {
        decision: 'hard_deny',
        redlineCode: 'UPLOAD_PROTECTED_OR_INVALID_FILE',
        reason: `硬红线拦截（整批拒绝）：禁止上传符号链接 ${f.fileName}。`,
      }
    }
    if (f.isDirectory || !f.isRegularFile) {
      return {
        decision: 'hard_deny',
        redlineCode: 'UPLOAD_PROTECTED_OR_INVALID_FILE',
        reason: `硬红线拦截（整批拒绝）：仅允许上传常规文件，已拒绝目录或特殊文件 ${f.fileName}。`,
      }
    }
    if (f.insideDataDir) {
      return {
        decision: 'hard_deny',
        redlineCode: 'UPLOAD_PROTECTED_OR_INVALID_FILE',
        reason: `硬红线拦截（整批拒绝）：禁止上传工作台数据目录内的文件 ${f.fileName}。`,
      }
    }
    if (f.insideSensitiveHomeDir) {
      return {
        decision: 'hard_deny',
        redlineCode: 'UPLOAD_PROTECTED_OR_INVALID_FILE',
        reason: `硬红线拦截（整批拒绝）：禁止上传宿主机敏感凭据目录下的文件 ${f.fileName}。`,
      }
    }
    if (isProtectedFileName(f.fileName, f.resolvedPath)) {
      return {
        decision: 'hard_deny',
        redlineCode: 'UPLOAD_PROTECTED_OR_INVALID_FILE',
        reason: `硬红线拦截（整批拒绝）：文件 ${f.fileName} 属于受保护敏感文件。`,
      }
    }
  }

  const allInRoundStaging = files.every(f => f.inRoundStagingDir === true)
  const hasCrossWorkspace = files.some(f => !f.inEffectiveWorkspace && f.inRoundStagingDir !== true)
  const isNonLoopbackTarget = Boolean(targetUrl && !isLoopbackUrl(targetUrl))
  if ((!opts.hasBoundValidProject && !allInRoundStaging) || hasCrossWorkspace || isNonLoopbackTarget) {
    const reasons: string[] = []
    if (!opts.hasBoundValidProject && !allInRoundStaging) reasons.push('当前为无绑定项目的独立单聊')
    if (hasCrossWorkspace) reasons.push('包含有效工作区范围之外的本地文件')
    if (isNonLoopbackTarget) reasons.push('目标站点为非本机回环地址')
    return {
      decision: 'require_approval',
      approvalKind: 'cross_boundary_upload',
      reason: `跨边界本地文件上传需原轮确认（${reasons.join('；')}）。`,
    }
  }

  return { decision: 'allow' }
}

/**
 * FR-02.3: Built-in governed GUI discipline injected ONLY for G1-G3 rounds.
 * G0 returns empty string (zero token overhead).
 * Never mentions `recordTrace` / `recordVideo` so recording toggles never dirty the static baseline.
 * Never mentions forbidden upstream flags (foreground_fallback, existing_profile, desktop, clipboard_write, file://).
 */
export function buildBuiltinGuiGuidance(policy: EffectiveGuiControlPolicy): string {
  if (policy.level === 'G0') return ''

  const lines: string[] = [
    '## 工作台内置受控桌面与浏览器控制纪律',
    `- 当前生效档位：${policy.level}（严格单调，独立于工程文件权限）。`,
  ]

  if (policy.allowedOrigins.length > 0 || policy.allowProjectPrototypePreview) {
    const originParts = [...policy.allowedOrigins]
    if (policy.allowProjectPrototypePreview) {
      originParts.push('受控本机回环静态原型预览（由工作台独立临时端口提供）')
    }
    lines.push(`- 生效浏览器 Origin 白名单：${originParts.join('、')}`)
  }

  if (policy.allowedNativeApps.length > 0) {
    lines.push(
      `- 生效原生应用白名单：${policy.allowedNativeApps.map(a => (a.label ? `${a.label}(${a.appId})` : a.appId)).join('、')}`,
    )
  } else if (policy.level === 'G2') {
    lines.push('- 生效原生应用白名单：空（零桌面窗口暴露，仅可使用类型化隔离浏览器工具）。')
  }

  if (policy.effectiveVisionMode === 'disabled') {
    const reasonText =
      policy.visionDowngradeReason === 'text_only_model'
        ? '当前模型不支持多模态图像输入，已自动降级为纯语义模式'
        : '当前会话已开启「禁止传图给模型（纯语义脱敏模式）」'
    lines.push(`- 视觉传图策略：禁用（${reasonText}）。遇到空树/稀疏树（degraded: true）或无语义节点的纯像素控件时，严禁盲猜像素坐标，请诚实汇报能力受限。`)
  } else {
    lines.push('- 视觉传图策略：语义优先 + 按需附带检查点截图（常规步骤仅读语义树与增量 diff，仅在显式视觉检查或 degraded/suspected_noop 时附带单帧压缩图）。')
  }

  lines.push('- 操作规范：')
  lines.push('  1. 观测原生窗口优先使用定向 `query`、紧凑语义树与 `since: "latest"` 增量读取，复用新鲜元素令牌。')
  if (policy.level === 'G2' || policy.level === 'G3') {
    lines.push('  2. 本轮由受控 `cua_browser_*` 独占浏览器通道（已自动屏蔽 betterwright）；先调用 `cua_browser_prepare`（按已配置连接模式准备受控浏览器，不静默回退），再直接调用 `cua_browser_navigate` / `cua_get_browser_state` / `cua_browser_click` / `cua_browser_type` / `cua_browser_select` / `cua_browser_dialog` 操作并核验。')
    lines.push(...buildHandoffDisciplineLines(policy))
    lines.push('  3. 【最小闭环冒烟与精简往返纪律】面对「测试一下 XX 功能」等简短请求，默认仅执行核心主路径最小闭环（控制在 6–12 步内快速给出结论），切勿擅自造多批复杂数据或扩展成 30+ 步全量回归；其余扩展场景列在结论末尾供用户追问。执行 `cua_browser_navigate` / `click` / `select` 时优先传 `observe_after: true` 合并观测，单次查局部内容优先传 `query` / `scope_ref`。')
    lines.push('  4. 【导入导出表格闭环】下载模板统一经 `cua_browser_download` 落盘；如需查看表头并填充测试数据后上传，依次调用 `cua_spreadsheet_inspect`（读取下载模板/工作区 `.xlsx`/`.csv`）→ `cua_spreadsheet_write`（基于模板填行或新建并输出至本轮隔离暂存目录，不污染工程工作区）→ `cua_browser_set_input_files`（直接定位 `<input type="file">` 的 `ref` 并传 `files: [outputPath]`，切勿去点击被遮挡的文件选择控件）。本轮暂存表格上传至白名单回环站点自动放行，上传至外部站点或跨工作区文件仍触发原轮确认卡。')
  }
  if (policy.level === 'G3') {
    lines.push('  5. 原生应用操作坚持后台无感优先（`delivery_mode: "background"`），多步确定性序列优先用 `cua_run_steps`；若单步明确返回 `background_unavailable`（非 `automation_consent_required`），先排查语义替代路由，确无后台路径时再针对该精确窗口单独发起单步前台请求等待原轮审批。')
  }
  lines.push(
    '- 硬红线（一律拒绝且不可申请审批）：严禁访问白名单外应用或 Origin（含外域重定向/跨域 iframe）、敏感黑名单与个人浏览器、当前工作台宿主自身进程/主端口、密码框（AXSecureTextField）、剪贴板读写与快捷键/菜单、应用退出指令、向 `launch_app` 传附加启动参数，以及上传符号链接/目录/受保护凭据文件。',
  )
  return lines.join('\n')
}

export function getGovernedGuiGuide(
  topic: string | undefined,
  policy: EffectiveGuiControlPolicy,
): string {
  const normalized = (topic ?? 'overview').trim().toLowerCase()
  if (policy.level === 'G0') {
    return '当前会话 GUI 控制档位为 G0（关闭），未开启桌面与浏览器控制能力。'
  }
  if (normalized.includes('browser') || normalized.includes('web')) {
    if (policy.level === 'G1') {
      return '当前档位为 G1，仅支持白名单原生应用只读观测，未开启隔离浏览器操作。'
    }
    return [
      '【YSS 受控浏览器专题（显式连接模式 + 准入接管 + 紧凑语义快照）】',
      '1. 先调用 cua_browser_prepare({ url? })：按本轮配置连接模式（isolated_named / isolated_new / 显式可选 attach_chrome）准备受控浏览器并返回持久化标识、target_id 与 tab_id，绝不静默回退无状态浏览器。',
      ...buildHandoffDisciplineLines(policy),
      '2. 【减少往返】调用 cua_browser_navigate / cua_browser_click / cua_browser_select 时可传 observe_after: true，动作完成后直接顺带返回紧凑语义快照，省去单独调用 cua_get_browser_state 的一轮往返。',
      '3. 【紧凑观测】cua_get_browser_state 默认返回高密度紧凑语义文本（保留全部 ref/角色/名称/值/状态/弹窗正文，Token 压缩 10–15 倍）；查局部内容可传 query 或 scope_ref，仅在确需原始结构时传 include_raw_json: true。',
      '4. 【最小闭环冒烟】面对简短测试指令，优先在 6–12 步内跑通核心主路径并交付清晰结论，不要擅自扩成 30+ 步复杂回归；扩展验证项列在结论末尾供用户决定是否继续。',
      '5. 【导入模板填数与上传】测试导入 Excel/CSV 时，用 `cua_browser_download` 下载模板 → `cua_spreadsheet_inspect({ path })` 读表头与行号 → `cua_spreadsheet_write({ output_name, template_path, rows_csv })` 在本轮暂存目录生成测试表 → 直接对 `<input type="file">` 调用 `cua_browser_set_input_files({ ref, files: [outputPath] })`（不要点击被 CSS 遮挡的上传控件）。',
      '6. 原生 alert/confirm/prompt 弹窗先调用 cua_browser_dialog({ action: "inspect" }) 获取 dialog_id 与正文，再执行 accept 或 dismiss；严守 Origin 白名单与下载/上传红线。',
    ].join('\n')
  }
  if (normalized.includes('batch') || normalized.includes('steps') || normalized.includes('native')) {
    if (policy.level !== 'G3') {
      return `当前档位为 ${policy.level}，仅支持白名单原生应用只读观测（cua_get_window_state / cua_verify_state），不支持原生写入与批处理。`
    }
    return [
      '【YSS 受控原生应用与批处理专题（G3）】',
      '1. 先用 cua_list_windows 与 cua_get_window_state(query/since:"latest") 确认精确窗口与语义令牌。',
      '2. 常规多步交互使用后台投递或 cua_run_steps（单批上限 64 步，遇错即停，始终保持后台模式）。',
      '3. 若单步返回 background_unavailable，先确认是否有语义设值（cua_set_value）等后台路由；确需短暂激活窗口时，对单步显式传 delivery_mode: "foreground" 触发本机原轮确认卡。',
      '4. 若 invoke_menu 返回 automation_consent_required，请如实提示用户授予系统「自动化」权限，不要改走前台审批。',
    ].join('\n')
  }
  if (normalized.includes('vision') || normalized.includes('degraded')) {
    return policy.effectiveVisionMode === 'disabled'
      ? '【YSS 视觉降级专题】当前处于纯语义模式（禁传图或纯文本模型）。若窗口返回 degraded: true（空树/Canvas），禁止盲猜像素坐标，请直接向用户说明受限原因。'
      : '【YSS 视觉核查专题】常规步骤不主动附带截图；仅在显式视觉核查或驱动回报 degraded: true / suspected_noop 时请求检查点截图（attach_screenshot: true）。'
  }
  return buildBuiltinGuiGuidance(policy)
}

export function isSuppressedExternalCuaSkill(skillName: string): boolean {
  return skillName.trim().toLowerCase() === 'cua-driver'
}

export function isRecommendedGuiAssistantRole(role: string | undefined): boolean {
  const norm = (role ?? '').trim().toLowerCase()
  return norm === 'test' || norm === 'frontend' || norm === 'spec'
}

export function buildRecommendedG2Draft(): AssistantGuiControlConfig {
  return {
    maxLevel: 'G2', defaultLevel: 'G2', allowedOrigins: ['http://localhost:*', 'http://127.0.0.1:*'],
    allowProjectPrototypePreview: true, allowedNativeApps: [], allowAttachChrome: false,
    browserProfileMode: 'isolated_named', browserProfileName: 'default',
  }
}
