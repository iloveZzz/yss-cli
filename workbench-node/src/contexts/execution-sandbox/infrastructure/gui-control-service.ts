import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { WorkbenchError } from '../../../protocol.js'
import { inspectBitmapBuffer, mimeToImageExt, prepareModelImagePayload } from '../../../kernel/image-processor.js'
import type {
  EffectiveGuiControlPolicy,
  GuiApprovalKind,
  GuiEvidenceItemDto,
  GuiEvidenceMediaRefDto,
  GuiHostingMode,
  GuiLeaseHolderSummary,
  GuiMediaStatsDto,
  GuiPermissionGrantRequest,
  GuiPermissionGrantResultDto,
  GuiPermissionResetRequest,
  GuiPermissionResetResultDto,
  GuiPermissionRevealResultDto,
  GuiRunningAppDto,
  GuiRuntimeStatusDto,
} from '../../../protocol/contracts/gui-control.js'
import {
  checkAppRedline,
  checkUrlAgainstOriginPolicy,
  evaluateGuiToolPolicy,
  evaluateUploadBatchPolicy,
  filterEnumeratedRecords,
  getGovernedGuiGuide,
  isPathInsideSensitiveHomeDir,
  type AppIdentityInput,
  type GuiRedlineCode,
  type SelfIdentityContext,
  type UploadCandidateMetadata,
} from '../domain/gui-control-policy.js'
import {
  CuaDriverClient,
  detectStandaloneAppBundle,
  findEnclosingAppBundlePath,
  MIN_CUA_DRIVER_VERSION,
  type CuaToolCallContentItem,
  type CuaToolCallResult,
} from './cua-client.js'
import {
  buildIsolatedProfileKey,
  clearIsolatedProfile,
  clearIsolatedProfilesForAssistant,
  listIsolatedProfiles,
  readCuaWorkbenchConfig,
  readDefaultGuiHostingMode,
  readEmbeddedHostRuntimeDescriptor,
  registerIsolatedProfileUsage,
  writeCuaWorkbenchConfig,
  type EmbeddedCuaHostDescriptor,
} from './cua-config.js'
import {
  GuiMediaStore,
  MAX_SINGLE_DOWNLOAD_BYTES,
  redactGuiSecretString,
  redactGuiUnknown,
} from './gui-media-store.js'
import {
  startEphemeralPrototypePreviewServer,
  type EphemeralPrototypePreviewServer,
} from './gui-prototype-preview.js'
import {
  detectSpreadsheetFormat,
  inspectSpreadsheetFile,
  writeSpreadsheetFixture,
} from './spreadsheet-fixture.js'
import { detectWordFormat } from './word-document.js'

export interface GuiToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface GuiApprovalRequestPayload {
  kind: GuiApprovalKind
  toolName: string
  reason: string
  summary: string
  assistantName?: string
  targetAppName?: string
  targetAppId?: string
  targetWindowTitle?: string
  targetWindowId?: string
  targetUrl?: string
  files?: Array<{ path: string; fileName: string; bytes: number }>
}

export interface GuiApprovalDecision {
  decision: 'approved' | 'denied' | 'invalidated'
  reason?: string
}

export interface GuiRoundTraceHooks {
  onPolicyDenied?: (event: {
    toolName: string
    redlineCode: GuiRedlineCode
    reason: string
    argsSummary: string
  }) => void
  onEvidence?: (item: GuiEvidenceItemDto) => void
  onApprovalState?: (event: {
    kind: GuiApprovalKind
    state: 'waiting' | 'approved' | 'denied' | 'invalidated'
    label: string
    detail: string
  }) => void
}

export interface GuiRoundBrokerParams {
  jobId: string
  conversationId?: string
  conversationTitle?: string
  channelId?: string
  assistantId: string
  assistantName?: string
  scopeId: string
  policy: EffectiveGuiControlPolicy
  hasBoundValidProject: boolean
  effectiveWorkspaceRoots: readonly string[]
  isWorkspaceStillValid: () => boolean
  reverifyBeforeExecute: () => { ok: true } | { ok: false; reason: string }
  requestApproval: (req: GuiApprovalRequestPayload) => Promise<GuiApprovalDecision>
  traceHooks?: GuiRoundTraceHooks
}

export interface GuiRoundBroker {
  readonly jobId: string
  readonly sessionTag: string
  readonly policy: EffectiveGuiControlPolicy
  readonly toolDefinitions: readonly GuiToolDefinition[]
  readonly ephemeralPreviewOrigin?: string
  readonly recordingActive: boolean
  readonly videoInactiveReason?: string
  readonly downloadsDir: string
  readonly stagingDir: string
  registerStagedFile(filePath: string): void
  invokeTool(toolName: string, args: Record<string, unknown>, toolCallId?: string): Promise<CuaToolCallResult>
  cleanup(opts?: { crashed?: boolean }): Promise<void>
}

interface ActiveGuiRoundRecord {
  jobId: string
  conversationId?: string
  conversationTitle?: string
  assistantId: string
  assistantName?: string
  level: EffectiveGuiControlPolicy['level']
  waitingApproval: boolean
  startedAt: string
  cleanup: (opts?: { crashed?: boolean }) => Promise<void>
}

interface FileToctouSnapshot {
  requestedPath: string
  resolvedPath: string
  dev: number
  ino: number
  size: number
  mtimeMs: number
  sha256: string
}

function sha256File(path: string): string {
  const hash = createHash('sha256')
  hash.update(readFileSync(path))
  return hash.digest('hex')
}

function captureToctouSnapshot(requestedPath: string, resolvedPath: string): FileToctouSnapshot | null {
  try {
    const lst = lstatSync(requestedPath)
    if (lst.isSymbolicLink() || !lst.isFile()) return null
    const rst = lstatSync(resolvedPath)
    if (rst.isSymbolicLink() || !rst.isFile()) return null
    return {
      requestedPath,
      resolvedPath,
      dev: rst.dev,
      ino: rst.ino,
      size: rst.size,
      mtimeMs: rst.mtimeMs,
      sha256: sha256File(resolvedPath),
    }
  } catch {
    return null
  }
}

function verifyToctouSnapshot(snap: FileToctouSnapshot): { ok: true } | { ok: false; reason: string } {
  try {
    const lst = lstatSync(snap.requestedPath)
    if (lst.isSymbolicLink() || !lst.isFile()) {
      return { ok: false, reason: `文件 ${basename(snap.requestedPath)} 已被替换为符号链接或非常规文件（TOCTOU 拦截）。` }
    }
    const real = realpathSync(snap.requestedPath)
    if (real !== snap.resolvedPath) {
      return { ok: false, reason: `文件 ${basename(snap.requestedPath)} 真实路径已发生变化（TOCTOU 拦截）。` }
    }
    const rst = lstatSync(real)
    if (
      rst.isSymbolicLink() ||
      !rst.isFile() ||
      rst.dev !== snap.dev ||
      rst.ino !== snap.ino ||
      rst.size !== snap.size ||
      rst.mtimeMs !== snap.mtimeMs
    ) {
      return { ok: false, reason: `文件 ${basename(snap.requestedPath)} 元数据在审批等待期间已变化（TOCTOU 拦截）。` }
    }
    const currentHash = sha256File(real)
    if (currentHash !== snap.sha256) {
      return { ok: false, reason: `文件 ${basename(snap.requestedPath)} 内容摘要在审批等待期间已变化（TOCTOU 拦截）。` }
    }
    return { ok: true }
  } catch {
    return { ok: false, reason: `文件 ${basename(snap.requestedPath)} 已不存在或不可读（TOCTOU 拦截）。` }
  }
}

function realpathOrResolve(p: string): string {
  const abs = resolve(p)
  try {
    if (existsSync(abs)) return realpathSync(abs)
  } catch {
    // fallback to lexical resolve
  }
  return abs
}

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const normTarget = realpathOrResolve(targetPath)
  const normRoot = realpathOrResolve(rootDir)
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}${sep}`)
}

const INTERESTING_STATES = new Set([
  'disabled',
  'checked',
  'selected',
  'expanded',
  'invalid',
  'required',
  'focused',
  'readonly',
  'pressed',
  'busy',
])

function formatCompactStateFlags(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return ''
  const flags: string[] = []
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === true && INTERESTING_STATES.has(k)) flags.push(k)
  }
  return flags.length ? ` [${flags.join(',')}]` : ''
}

function cleanInlineText(raw: unknown, maxLen = 140): string {
  if (typeof raw !== 'string') return ''
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  if (!collapsed) return ''
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen)}…` : collapsed
}

/**
 * Formats a `cua-driver` `semantic_v2` (or bind-mode) `structuredContent` into a high-density,
 * 10x-15x smaller text representation while preserving every actionable `ref`, role, name, value,
 * state flag, dialog prompt, and key visible text.
 */
export function formatCompactBrowserState(structured: Record<string, unknown>, maxChars = 8_000): string {
  const lines: string[] = []
  const page = (structured.page && typeof structured.page === 'object'
    ? structured.page
    : {}) as Record<string, unknown>
  const pageTitle = cleanInlineText(page.title ?? structured.title, 100)
  const pageUrl = cleanInlineText(page.url ?? structured.url ?? structured.active_url, 200)
  const snapshotId = typeof structured.snapshot === 'string' ? structured.snapshot : ''
  const targetId = typeof structured.target_id === 'string' ? structured.target_id : ''
  const tabId = typeof structured.tab_id === 'string' ? structured.tab_id : ''

  const headerParts: string[] = []
  if (pageTitle || pageUrl) headerParts.push(`Page: ${pageTitle || '(untitled)'}${pageUrl ? ` (${pageUrl})` : ''}`)
  if (snapshotId) headerParts.push(`snapshot=${snapshotId}`)
  if (targetId) headerParts.push(`target=${targetId}`)
  if (tabId) headerParts.push(`tab=${tabId}`)
  if (headerParts.length) lines.push(headerParts.join(' | '))

  if (Array.isArray(structured.tabs) && structured.tabs.length > 0) {
    lines.push(`Tabs (${structured.tabs.length}):`)
    for (const rawTab of structured.tabs.slice(0, 12)) {
      if (!rawTab || typeof rawTab !== 'object') continue
      const t = rawTab as Record<string, unknown>
      const tid = String(t.tab_id ?? t.id ?? '')
      const tTitle = cleanInlineText(t.title, 70)
      const tUrl = cleanInlineText(t.url, 120)
      const mark = t.active ? '*' : ' '
      lines.push(` ${mark}[${tid}] ${tTitle || '(untitled)'}${tUrl ? ` (${tUrl})` : ''}`)
    }
  }

  if (structured.dialog && typeof structured.dialog === 'object') {
    const d = structured.dialog as Record<string, unknown>
    lines.push(
      `Dialog: type=${String(d.type ?? 'unknown')} id=${String(d.dialog_id ?? '')} msg=${JSON.stringify(cleanInlineText(d.message, 240))}`,
    )
  }

  const rawActionRefs = Array.isArray(structured.refs)
    ? structured.refs
    : Array.isArray(structured.action_refs)
      ? structured.action_refs
      : Array.isArray(structured.actions)
        ? structured.actions
        : []
  const seenActionNames = new Set<string>()
  if (rawActionRefs.length > 0) {
    lines.push(`Actions (${rawActionRefs.length}):`)
    for (const rawItem of rawActionRefs) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as Record<string, unknown>
      const ref = typeof item.ref === 'string' ? item.ref : ''
      const role = cleanInlineText(item.role, 32) || 'el'
      const name = cleanInlineText(item.name ?? item.label ?? item.text, 90)
      const val = cleanInlineText(item.value, 60)
      const flags = formatCompactStateFlags(item.states)
      if (name) seenActionNames.add(name)
      const parts = [ref ? `[${ref}]` : '-', role]
      if (name) parts.push(`"${name}"`)
      if (val && val !== name) parts.push(`val="${val}"`)
      lines.push(`  ${parts.join(' ')}${flags}`)
    }
  }

  const rawContentRefs = Array.isArray(structured.content_refs) ? structured.content_refs : []
  if (rawContentRefs.length > 0) {
    const contentLines: string[] = []
    const seenText = new Set<string>()
    for (const rawItem of rawContentRefs) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as Record<string, unknown>
      const role = cleanInlineText(item.role, 28)
      if (role === 'rootwebarea' || role === 'generic' || role === 'form' || role === 'group') {
        const textOnly = cleanInlineText(item.name ?? item.value, 140)
        if (!textOnly) continue
      }
      const name = cleanInlineText(item.name ?? item.text, 140)
      const val = cleanInlineText(item.value, 100)
      const text = name || val
      if (!text) continue
      if (seenActionNames.has(text) && role !== 'heading' && role !== 'dialog' && role !== 'alert') continue
      const dedupeKey = `${role}:${text}`
      if (seenText.has(dedupeKey)) continue
      seenText.add(dedupeKey)
      const ref = typeof item.ref === 'string' ? `[${item.ref}] ` : ''
      const rolePrefix = role && role !== 'statictext' && role !== 'labeltext' ? `${role}: ` : ''
      contentLines.push(`  ${ref}${rolePrefix}${text}`)
    }
    if (contentLines.length > 0) {
      lines.push(`Content (${contentLines.length}):`)
      lines.push(...contentLines)
    }
  }

  if (typeof structured.continuation === 'string' && structured.continuation) {
    lines.push(`continuation=${structured.continuation} (可传 query 或 scope_ref 缩小范围)`)
  }
  if (structured.degraded === true) {
    lines.push('degraded=true')
  }

  const joined = lines.join('\n').trim()
  if (joined.length <= maxChars) return joined
  return `${joined.slice(0, maxChars)}\n... (compact browser state truncated at ${maxChars} chars; pass query or scope_ref to narrow)`
}

function buildGuiToolDefinitions(
  policy: EffectiveGuiControlPolicy,
  opts: { driverKernelEnforcesManifest?: boolean } = {},
): GuiToolDefinition[] {
  if (policy.level === 'G0') return []

  const defs: GuiToolDefinition[] = [
    {
      name: 'cua_list_apps',
      description: '枚举当前运行中的非黑名单应用（敏感应用、个人浏览器与当前工作台宿主已静默剔除）。',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'cua_list_windows',
      description: '枚举当前可见非黑名单窗口（敏感应用、个人浏览器与当前工作台宿主已静默剔除）。',
      inputSchema: {
        type: 'object',
        properties: {
          app_id: { type: 'string', description: '可选应用标识过滤' },
        },
      },
    },
    {
      name: 'cua_get_guide',
      description: '获取与当前 YSS 生效档位和十条红线严格对齐的受控 GUI 专题操作指引。',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: '专题名：overview / browser / native / vision' },
        },
      },
    },
    {
      name: 'cua_capture_screenshot',
      description: '轻量只读截屏：不拉取全量语义树，仅截取当前受控浏览器白名单标签页视口（或白名单原生窗口后台画面）并归档返回 yss-media://<mediaId>，便于核验画面效果或在最终回复中引用展示。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'string', enum: ['browser', 'window'], description: '截屏目标类型（G2/G3 浏览器默认 browser，G1 原生窗口默认 window）' },
          target_id: { type: 'string', description: '可选：浏览器 target_id（默认沿用本轮已绑定）' },
          tab_id: { type: 'string', description: '可选：浏览器 tab_id（默认沿用当前白名单活跃标签）' },
          window_id: { type: 'string', description: '可选：白名单原生窗口 ID' },
          app_id: { type: 'string', description: '可选：白名单原生应用标识' },
          attach_to_model: { type: 'boolean', description: '是否同时将压缩后的截图发给模型（默认 true；禁传图或纯文本模型下自动仅本机回显）' },
          reason: { type: 'string', description: '可选：截屏核验目的简述' },
        },
      },
    },
  ]

  const allowNativeRead = policy.allowedNativeApps.length > 0
  if (allowNativeRead) {
    defs.push(
      {
        name: 'cua_get_window_state',
        description: '只读观测白名单内原生应用窗口的紧凑 AX 语义树，优先传 query 与 since:"latest"。',
        inputSchema: {
          type: 'object',
          properties: {
            window_id: { type: 'string' },
            app_id: { type: 'string' },
            query: { type: 'string' },
            since: { type: 'string' },
            attach_screenshot: { type: 'boolean', description: '仅在显式视觉核查时传 true' },
          },
        },
      },
      {
        name: 'cua_verify_state',
        description: '对白名单原生窗口控件执行只读状态断言（不可用于网页内容）。',
        inputSchema: {
          type: 'object',
          properties: {
            window_id: { type: 'string' },
            app_id: { type: 'string' },
            query: { type: 'string' },
            expected: { type: 'string' },
          },
          required: ['query'],
        },
      },
    )
  }

  if (policy.level === 'G2' || policy.level === 'G3') {
    defs.push(
      {
        name: 'cua_browser_prepare',
        description: '准备并自动绑定本轮受控浏览器会话：优先附着本机运行中的 Google Chrome 并选中白名单/空白标签（若全是用户非白名单标签则自动新开标签页，绝不覆盖用户原标签；Chrome 未运行或附着失败时平滑回退隔离 Chromium）。返回并缓存 pid、window_id、target_id、tab_id 与白名单内 tabs。',
        inputSchema: {
          type: 'object',
          properties: {
            url: { type: 'string', description: '可选：计划访问的白名单 URL（当运行中的 Chrome 无白名单/空白标签时可直接新开该页）' },
            prototype_file: { type: 'string', description: '可选：绑定工程有效工作区内的静态原型绝对路径' },
          },
        },
      },
      {
        name: 'cua_get_browser_state',
        description: '读取受控浏览器当前白名单页面的紧凑 semantic_v2 语义树（默认高密度文本格式以节省上下文，保留全部 ref、名称、值、状态与弹窗正文；传 include_raw_json:true 可取原始 JSON）。默认自动使用本轮已绑定的 target_id 与 tab_id。',
        inputSchema: {
          type: 'object',
          properties: {
            target_id: { type: 'string', description: '可选：默认自动沿用本轮已绑定的 target_id' },
            tab_id: { type: 'string', description: '可选：默认自动沿用当前活跃 tab_id' },
            pid: { type: 'integer', description: '可选：仅在显式绑定窗口模式（bind mode）时与 window_id 一同传入' },
            window_id: { type: 'integer', description: '可选：仅在显式绑定窗口模式（bind mode）时与 pid 一同传入' },
            snapshot_format: { type: 'string', enum: ['semantic_v2', 'dom_refs_v1'] },
            query: { type: 'string', description: '可选：按角色/可访问名称/可见文本定向筛选语义节点' },
            scope_ref: { type: 'string', description: '可选：限定读取指定语义节点子树' },
            continuation: { type: 'string', description: '可选：翻页续读令牌' },
            include_raw_json: { type: 'boolean', description: '可选：仅在需要原始完整 JSON 结构时设为 true' },
            attach_screenshot: { type: 'boolean' },
          },
        },
      },
      {
        name: 'cua_browser_navigate',
        description: '在受控浏览器中导航至白名单 Origin 或工作台受控预览 URL（默认自动注入当前已绑定的 target_id 与 tab_id；可传 observe_after:true 导航后顺带返回紧凑语义快照；禁原生 file:// 与白名单外域）。',
        inputSchema: {
          type: 'object',
          properties: {
            url: { type: 'string' },
            observe_after: { type: 'boolean', description: '设为 true 时导航后自动顺带返回紧凑 semantic_v2 快照，省去额外一轮 cua_get_browser_state' },
            target_id: { type: 'string', description: '可选：默认自动沿用本轮已绑定的 target_id' },
            tab_id: { type: 'string', description: '可选：默认自动沿用当前活跃 tab_id' },
          },
          required: ['url'],
        },
      },
      {
        name: 'cua_browser_click',
        description: '在受控浏览器当前白名单页面点击语义元素 ref（或视口坐标 x/y）；默认自动注入当前 target_id 与 tab_id；可传 observe_after:true 点击后直接顺带返回紧凑语义快照。',
        inputSchema: {
          type: 'object',
          properties: {
            ref: { type: 'string', description: '来自 cua_get_browser_state 的页面元素 ref（如 p2:1）' },
            x: { type: 'number', description: '可选：视口 CSS 像素 X 坐标（ref 的替代项）' },
            y: { type: 'number', description: '可选：视口 CSS 像素 Y 坐标（ref 的替代项）' },
            observe_after: { type: 'boolean', description: '设为 true 时点击后自动等待并顺带返回紧凑 semantic_v2 快照' },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
        },
      },
      {
        name: 'cua_browser_type',
        description: '在隔离浏览器当前白名单页面向非密码输入框 ref 输入文本；默认自动注入当前 target_id 与 tab_id。',
        inputSchema: {
          type: 'object',
          properties: {
            ref: { type: 'string', description: '来自 cua_get_browser_state 的输入框 ref' },
            text: { type: 'string', description: '输入文本，单行输入框末尾加 \\n 可按回车' },
            replace: { type: 'boolean', description: 'true 时先全选清空再输入替换' },
            clear: { type: 'boolean', description: 'replace 的兼容别名' },
            mode: { type: 'string', enum: ['insert_text', 'keystrokes'] },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
          required: ['ref', 'text'],
        },
      },
      {
        name: 'cua_browser_select',
        description: '在受控浏览器当前白名单页面无弹窗选择原生 HTML <select> 下拉框选项（按 value 或可见 label）；默认自动注入当前 target_id 与 tab_id；可传 observe_after:true 选完直接返回紧凑语义快照。',
        inputSchema: {
          type: 'object',
          properties: {
            ref: { type: 'string', description: '来自 cua_get_browser_state 的 <select> 元素 ref' },
            value: { type: 'string', description: '精确匹配选项的 value 属性' },
            label: { type: 'string', description: '精确匹配选项的可见文本 label' },
            observe_after: { type: 'boolean', description: '设为 true 时选择后自动顺带返回紧凑 semantic_v2 快照' },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
          required: ['ref'],
        },
      },
      {
        name: 'cua_browser_pointer',
        description: '在隔离浏览器中执行受控指针悬停、右键、双击、滚动或拖放；默认自动注入当前 target_id 与 tab_id。',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['hover', 'right_click', 'double_click', 'scroll', 'drag'] },
            ref: { type: 'string' },
            x: { type: 'number' },
            y: { type: 'number' },
            delta_x: { type: 'number' },
            delta_y: { type: 'number' },
            destination_ref: { type: 'string' },
            to_x: { type: 'number' },
            to_y: { type: 'number' },
            input_route: { type: 'string', enum: ['trusted', 'dom_event'] },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
          required: ['action'],
        },
      },
      {
        name: 'cua_browser_dialog',
        description: '检查或处理隔离浏览器原生 alert/confirm/prompt/beforeunload 对话框；先用 action:"inspect" 获取 dialog_id 与提示正文，再用该 dialog_id 执行 accept 或 dismiss。',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['inspect', 'accept', 'dismiss'] },
            dialog_id: { type: 'string', description: 'accept/dismiss 时传入 action:"inspect" 返回的 dialog_id' },
            prompt_text: { type: 'string' },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
          required: ['action'],
        },
      },
      {
        name: 'cua_browser_set_input_files',
        description: '向隔离浏览器文件上传控件 ref 提供 1–32 个本地常规文件（禁符号链接/目录/敏感凭据；跨工作区或非回环站点触发原轮审批卡）。',
        inputSchema: {
          type: 'object',
          properties: {
            ref: { type: 'string' },
            files: { type: 'array', items: { type: 'string' } },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
          required: ['ref', 'files'],
        },
      },
      {
        name: 'cua_browser_download',
        description: '触发隔离浏览器受控下载，落盘强制锁定本轮私有媒体下载目录并受体积限额保护。',
        inputSchema: {
          type: 'object',
          properties: {
            ref: { type: 'string' },
            timeout_ms: { type: 'integer' },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
          required: ['ref'],
        },
      },
      {
        name: 'cua_spreadsheet_inspect',
        description: '受控只读读取本轮下载目录、本轮暂存目录或有效工作区内的 .xlsx/.csv 文件，返回工作表列表、行号、表头与示例行预览。',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '待读取的 .xlsx 或 .csv 文件路径（来自 cua_browser_download 返回路径、本轮暂存路径或有效工作区路径）' },
            sheet_name: { type: 'string', description: '可选工作表名称，默认读取首个工作表' },
            max_rows: { type: 'integer', description: '最多返回的行数（1–100，默认 20）' },
          },
          required: ['path'],
        },
      },
      {
        name: 'cua_spreadsheet_write',
        description: '基于已下载模板（保留样式、列宽、数据验证与其他工作表）或从零生成 .xlsx/.csv 测试文件至本轮隔离暂存目录（不污染工程工作区，轮次结束后自动清理），返回可直接传给 cua_browser_set_input_files 的路径。',
        inputSchema: {
          type: 'object',
          properties: {
            output_name: { type: 'string', description: '输出文件名（如 contacts-smoke.xlsx 或 test.csv）' },
            template_path: { type: 'string', description: '可选源模板文件路径（来自 cua_browser_download 或有效工作区）；提供时原样保留模板结构并写入新行' },
            sheet_name: { type: 'string', description: '可选目标工作表名称，默认首个工作表或 Sheet1' },
            headers: { type: 'array', items: { type: 'string' }, description: '从零创建时的表头列名数组（与 template_path 互斥）' },
            rows_csv: { type: 'string', description: '待写入的数据行（标准 CSV 多行文本，每行一条记录，列之间用英文逗号分隔，含逗号的字段用双引号包裹）' },
            start_row: { type: 'integer', description: '可选起始写入行号（1 基，基于模板时默认紧接现有末行追加）' },
            mode: { type: 'string', enum: ['append', 'replace_rows'], description: '基于模板时的写入模式：append（默认，追加到末行后）或 replace_rows（从 start_row 起替换数据行）' },
          },
          required: ['output_name'],
        },
      },
    )
  }

  if (policy.level === 'G3') {
    defs.push(
      {
        name: 'cua_launch_app',
        description: '启动白名单原生应用（禁传 additional_arguments，urls 须通过白名单校验）。',
        inputSchema: {
          type: 'object',
          properties: {
            bundle_id: { type: 'string', description: '推荐优先传应用 Bundle ID（如 com.apple.calculator）' },
            name: { type: 'string', description: '应用名称（仅当未传 bundle_id 时使用）' },
            urls: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      {
        name: 'cua_click',
        description: '后台点击白名单原生应用窗口内元素（默认 delivery_mode:"background"；优先传 element_token，仅在返回 background_unavailable 后可针对精确窗口单步申请 foreground）。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            element_token: { type: 'string', description: '来自 cua_get_window_state 的元素令牌（如 s0000002a:11）' },
            x: { type: 'number' },
            y: { type: 'number' },
            button: { type: 'string', enum: ['left', 'right', 'middle'] },
            count: { type: 'integer' },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
        },
      },
      {
        name: 'cua_type_text',
        description: '后台向白名单原生窗口非密码控件输入文本。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            element_token: { type: 'string' },
            text: { type: 'string' },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
          required: ['text'],
        },
      },
      {
        name: 'cua_set_value',
        description: '通过后台语义接口直接设置白名单原生窗口非密码控件值。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            element_token: { type: 'string' },
            value: { type: 'string' },
          },
          required: ['element_token', 'value'],
        },
      },
      {
        name: 'cua_press_key',
        description: '向白名单原生窗口发送单个按键（禁止退出与剪贴板组合键）。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            element_token: { type: 'string' },
            key: { type: 'string' },
            modifiers: { type: 'array', items: { type: 'string' } },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
          required: ['key'],
        },
      },
      {
        name: 'cua_hotkey',
        description: '向白名单原生窗口发送安全快捷键（严禁 cmd/ctrl+c/v/x 与 cmd+q）。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            element_token: { type: 'string' },
            keys: { type: 'array', items: { type: 'string' } },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
          required: ['keys'],
        },
      },
      {
        name: 'cua_scroll',
        description: '后台滚动白名单原生窗口。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            element_token: { type: 'string' },
            direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
            amount: { type: 'number' },
            x: { type: 'number' },
            y: { type: 'number' },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
        },
      },
      {
        name: 'cua_drag',
        description: '在白名单原生窗口内执行受控拖拽（窗口局部像素坐标）。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            from_x: { type: 'number' },
            from_y: { type: 'number' },
            to_x: { type: 'number' },
            to_y: { type: 'number' },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
        },
      },
      {
        name: 'cua_invoke_menu',
        description: '调用白名单原生应用安全菜单项（禁 Copy/Cut/Paste/Quit；若返回 automation_consent_required 请提示授予系统自动化权限）。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            path: { type: 'array', items: { type: 'string' }, description: '菜单路径数组（如 ["File", "New"]）' },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
          required: ['path'],
        },
      },
      {
        name: 'cua_set_window_frame',
        description: '调整白名单原生窗口大小与位置。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
          },
        },
      },
      {
        name: 'cua_run_steps',
        description: '对白名单原生窗口执行后台批处理（单批上限 64 步，遇错即停，严禁任何前台参数）。',
        inputSchema: {
          type: 'object',
          properties: {
            window_id: { type: 'string' },
            app_id: { type: 'string' },
            steps: { type: 'array', items: { type: 'object' } },
          },
          required: ['steps'],
        },
      },
    )

    if (opts.driverKernelEnforcesManifest) {
      defs.push({
        name: 'cua_run_script',
        description: '在驱动内核级强制施加匹配白名单/黑名单边界时执行原生脚本。',
        inputSchema: {
          type: 'object',
          properties: {
            app_id: { type: 'string' },
            script: { type: 'string' },
          },
          required: ['script'],
        },
      })
    }
  }

  return defs
}

export class GuiControlService {
  readonly dataDir: string
  readonly mediaStore: GuiMediaStore
  private readonly client: CuaDriverClient
  private readonly platform: NodeJS.Platform
  private readonly env: NodeJS.ProcessEnv
  private readonly hasCustomEmbeddedDescriptor: boolean
  private selfWorkbenchPort: number | null
  private readonly onRequestEmbeddedRestart?: () => Promise<Partial<EmbeddedCuaHostDescriptor>>

  private nativeDesktopLease: GuiLeaseHolderSummary | null = null
  private recorderLease: GuiLeaseHolderSummary | null = null
  private readonly isolatedNamedLeases = new Map<string, GuiLeaseHolderSummary>()
  private readonly activeRounds = new Map<string, ActiveGuiRoundRecord>()
  private lastProbeStatus: GuiRuntimeStatusDto | null = null
  private lastDriverKernelEnforcesManifest = false

  constructor(opts: {
    dataDir: string
    selfWorkbenchPort?: number | null
    embeddedDescriptor?: EmbeddedCuaHostDescriptor
    platform?: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    onRequestEmbeddedRestart?: () => Promise<Partial<EmbeddedCuaHostDescriptor>>
  }) {
    this.dataDir = opts.dataDir
    this.selfWorkbenchPort = opts.selfWorkbenchPort ?? null
    this.platform = opts.platform ?? process.platform
    this.env = opts.env ?? process.env
    this.hasCustomEmbeddedDescriptor = Boolean(opts.embeddedDescriptor)
    this.onRequestEmbeddedRestart = opts.onRequestEmbeddedRestart
    this.mediaStore = new GuiMediaStore(opts.dataDir)
    this.client = new CuaDriverClient({
      embeddedDescriptor: opts.embeddedDescriptor ?? readEmbeddedHostRuntimeDescriptor(opts.dataDir, this.env),
      env: this.env,
      platform: this.platform,
    })
  }

  private syncEmbeddedDescriptorFromHost(): void {
    if (this.hasCustomEmbeddedDescriptor) return
    const latest = readEmbeddedHostRuntimeDescriptor(this.dataDir, this.env)
    this.client.updateEmbeddedDescriptor(latest)
  }

  setSelfWorkbenchPort(port: number | null): void {
    this.selfWorkbenchPort = port
  }

  updateEmbeddedDescriptor(next: Partial<EmbeddedCuaHostDescriptor>): void {
    this.client.updateEmbeddedDescriptor(next)
  }

  getSelfIdentityContext(): SelfIdentityContext {
    const pids = [process.pid]
    const hostPid = this.client.getEmbeddedDescriptor().hostPid
    if (hostPid && !pids.includes(hostPid)) pids.push(hostPid)
    return {
      selfPids: pids,
      selfWorkbenchPort: this.selfWorkbenchPort,
    }
  }

  getActiveGuiRoundCount(): number {
    return this.activeRounds.size
  }

  getActiveLeases(): GuiLeaseHolderSummary[] {
    const out: GuiLeaseHolderSummary[] = []
    if (this.nativeDesktopLease) out.push({ ...this.nativeDesktopLease })
    if (this.recorderLease) out.push({ ...this.recorderLease })
    for (const lease of this.isolatedNamedLeases.values()) {
      out.push({ ...lease })
    }
    return out
  }

  private buildStatusDto(
    probe: Awaited<ReturnType<CuaDriverClient['probe']>>,
    preferredMode: GuiHostingMode,
    opts: { redactPaths?: boolean } = {},
  ): GuiRuntimeStatusDto {
    const embedded = this.client.getEmbeddedDescriptor()
    const isEmbeddedActive = probe.activeMode === 'embedded'
    const ownerAppPath = isEmbeddedActive
      ? findEnclosingAppBundlePath(embedded.binaryPath)
      : detectStandaloneAppBundle(this.env)
    const ownerBundleId = isEmbeddedActive
      ? (embedded.expectedBundleId || 'com.ysstech.yss-workbench.electron-candidate')
      : 'com.trycua.driver'
    const canSwitchMode = this.activeRounds.size === 0
    const modeLockReason = canSwitchMode
      ? undefined
      : `当前有 ${this.activeRounds.size} 个在途或待审批的 G1–G3 轮次，已锁定承载模式切换与嵌入式热重启。`
    const dto: GuiRuntimeStatusDto = {
      capability: 'gui-control-v1',
      platform: this.platform,
      isDesktopHost: embedded.isDesktopHost,
      embeddedAvailable: embedded.available,
      preferredMode,
      activeMode: probe.activeMode,
      installed: probe.installed,
      version: probe.version,
      minRequiredVersion: MIN_CUA_DRIVER_VERSION,
      versionCompatible: probe.versionCompatible,
      daemonRunning: probe.daemonRunning,
      daemonGeneration: probe.daemonGeneration,
      attribution: probe.attribution,
      permissionOwnerLabel: probe.permissionOwnerLabel,
      permissionOwnerBundleId: ownerBundleId,
      permissionOwnerAppPath: opts.redactPaths ? undefined : ownerAppPath,
      isAdhocSigned: probe.isAdhocSigned,
      adhocSignatureWarning: probe.adhocSignatureWarning,
      permissions: probe.permissions,
      ready: probe.ready,
      issues: probe.issues,
      canSwitchMode,
      modeLockReason,
      activeLeases: this.getActiveLeases(),
      isolatedProfiles: listIsolatedProfiles(this.dataDir),
      checkedAt: new Date().toISOString(),
      binaryPath: opts.redactPaths ? undefined : probe.binaryPath,
      socketPath: opts.redactPaths ? undefined : probe.socketPath,
    }
    return dto
  }

  async getStatus(opts: { refresh?: boolean; redactPaths?: boolean } = {}): Promise<GuiRuntimeStatusDto> {
    this.syncEmbeddedDescriptorFromHost()
    const defaultMode = readDefaultGuiHostingMode(this.env)
    const config = readCuaWorkbenchConfig(this.dataDir, defaultMode)
    if (!opts.refresh && this.lastProbeStatus) {
      const cached: GuiRuntimeStatusDto = {
        ...this.lastProbeStatus,
        preferredMode: config.preferredMode,
        canSwitchMode: this.activeRounds.size === 0,
        modeLockReason:
          this.activeRounds.size > 0
            ? `当前有 ${this.activeRounds.size} 个在途或待审批的 G1–G3 轮次，已锁定承载模式切换与嵌入式热重启。`
            : undefined,
        activeLeases: this.getActiveLeases(),
        isolatedProfiles: listIsolatedProfiles(this.dataDir),
        permissionOwnerAppPath: opts.redactPaths ? undefined : this.lastProbeStatus.permissionOwnerAppPath,
        binaryPath: opts.redactPaths ? undefined : this.lastProbeStatus.binaryPath,
        socketPath: opts.redactPaths ? undefined : this.lastProbeStatus.socketPath,
      }
      return cached
    }
    const probe = await this.client.probe(config.preferredMode)
    this.lastDriverKernelEnforcesManifest = probe.driverKernelEnforcesManifest
    const full = this.buildStatusDto(probe, config.preferredMode, { redactPaths: false })
    this.lastProbeStatus = full
    if (opts.redactPaths) {
      return { ...full, permissionOwnerAppPath: undefined, binaryPath: undefined, socketPath: undefined }
    }
    return full
  }

  async setPreferredMode(preferredMode: GuiHostingMode): Promise<GuiRuntimeStatusDto> {
    if (this.activeRounds.size > 0) {
      throw new WorkbenchError(
        'GUI_MODE_LOCKED',
        `当前有 ${this.activeRounds.size} 个在途或待审批的 G1–G3 轮次，已锁定承载模式切换，请待轮次结束或停止后再切换。`,
        409,
      )
    }
    this.syncEmbeddedDescriptorFromHost()
    const embedded = this.client.getEmbeddedDescriptor()
    if (preferredMode === 'embedded' && !embedded.isDesktopHost) {
      throw new WorkbenchError(
        'EMBEDDED_DESKTOP_ONLY',
        '桌面嵌入模式仅在 Electron 桌面端可用；纯浏览器模式请使用本机独立模式。',
        400,
      )
    }
    const defaultMode = readDefaultGuiHostingMode(this.env)
    const current = readCuaWorkbenchConfig(this.dataDir, defaultMode)
    writeCuaWorkbenchConfig(this.dataDir, { ...current, preferredMode })
    return await this.getStatus({ refresh: true })
  }

  async restartEmbeddedDaemon(): Promise<GuiRuntimeStatusDto> {
    if (this.activeRounds.size > 0) {
      throw new WorkbenchError(
        'GUI_RESTART_LOCKED',
        `当前有 ${this.activeRounds.size} 个在途或待审批的 G1–G3 轮次，禁止在途热重启嵌入式守护进程。`,
        409,
      )
    }
    this.syncEmbeddedDescriptorFromHost()
    const embedded = this.client.getEmbeddedDescriptor()
    if (!embedded.isDesktopHost || !embedded.available) {
      throw new WorkbenchError(
        'EMBEDDED_UNAVAILABLE',
        '当前未处于 Electron 桌面嵌入式承载环境，无法执行嵌入式守护进程热重启（独立模式绝不擅自重启用户共享守护进程）。',
        400,
      )
    }
    if (this.onRequestEmbeddedRestart) {
      const updated = await this.onRequestEmbeddedRestart()
      this.client.updateEmbeddedDescriptor(updated)
    } else if (this.hasCustomEmbeddedDescriptor) {
      this.client.updateEmbeddedDescriptor({ generation: embedded.generation + 1 })
    }
    return await this.getStatus({ refresh: true })
  }

  async requestPermissionGrant(input: GuiPermissionGrantRequest): Promise<GuiPermissionGrantResultDto> {
    const status = await this.getStatus({ refresh: true })
    const owner = status.permissionOwnerLabel || (status.activeMode === 'embedded' ? 'YSS Workbench' : 'CuaDriver')
    const permissionLabel = input.permission === 'screen_recording' ? '屏幕录制' : '辅助功能'

    if (this.platform !== 'darwin') {
      return {
        ok: false,
        permission: input.permission,
        platform: this.platform,
        activeMode: status.activeMode,
        permissionOwnerLabel: owner,
        actionTaken: 'unsupported_platform',
        message: '系统级 TCC 授权面板仅适用于 macOS 宿主机。',
        status,
      }
    }

    if (input.launchGuide) {
      if (status.activeMode === 'embedded') {
        const opened = await this.client.openMacSystemSettingsPane(input.permission)
        if (!opened.ok) {
          throw new WorkbenchError('PERMISSION_OPEN_FAILED', `无法打开 macOS 系统设置：${opened.error ?? '未知错误'}`, 500)
        }
        return {
          ok: true,
          permission: input.permission,
          platform: this.platform,
          activeMode: status.activeMode,
          permissionOwnerLabel: owner,
          actionTaken: 'opened_system_settings',
          systemSettingsUrl: opened.url,
          message: `已打开 macOS「${permissionLabel}」设置页，请在列表中勾选「${owner}」，切回工作台后会自动重新检查。`,
          status,
        }
      }
      const guide = this.client.launchStandalonePermissionGuide()
      if (!guide.ok) {
        throw new WorkbenchError('PERMISSION_GUIDE_FAILED', guide.error ?? '无法启动 CuaDriver 授权引导。', 400)
      }
      const opened = await this.client.openMacSystemSettingsPane(input.permission)
      return {
        ok: true,
        permission: input.permission,
        platform: this.platform,
        activeMode: status.activeMode,
        permissionOwnerLabel: owner,
        actionTaken: 'launched_driver_guide',
        systemSettingsUrl: opened.ok ? opened.url : undefined,
        guideRunning: true,
        message: guide.alreadyRunning
          ? `CuaDriver 授权引导已在运行，已为您切至 macOS「${permissionLabel}」设置页；请在列表中为「${owner}」开启开关并按弹窗完成确认。`
          : `已启动 CuaDriver 授权引导并打开「${permissionLabel}」设置页；请在系统设置中开启「${owner}」开关（如 macOS 弹出直接录屏确认请一并允许），切回工作台后自动更新状态。`,
        status,
      }
    }

    const opened = await this.client.openMacSystemSettingsPane(input.permission)
    if (!opened.ok) {
      throw new WorkbenchError('PERMISSION_OPEN_FAILED', `无法打开 macOS 系统设置：${opened.error ?? '未知错误'}`, 500)
    }

    const currentState =
      input.permission === 'screen_recording'
        ? status.permissions.screenRecording
        : status.permissions.accessibility

    return {
      ok: true,
      permission: input.permission,
      platform: this.platform,
      activeMode: status.activeMode,
      permissionOwnerLabel: owner,
      actionTaken: currentState === 'granted' ? 'already_granted' : 'opened_system_settings',
      systemSettingsUrl: opened.url,
      guideRunning: this.client.isStandalonePermissionGuideRunning(),
      message:
        currentState === 'granted'
          ? `「${permissionLabel}」已授予给 ${owner}，已为您打开系统设置页供核对。`
          : `已打开 macOS「系统设置 → 隐私与安全性 → ${permissionLabel}」。请开启「${owner}」开关，切回工作台后将自动重新检查。`,
      status,
    }
  }

  async revealPermissionOwnerInFinder(): Promise<GuiPermissionRevealResultDto> {
    const status = await this.getStatus({ refresh: !this.lastProbeStatus })
    const owner = status.permissionOwnerLabel || (status.activeMode === 'embedded' ? 'YSS Workbench' : 'CuaDriver')
    const appPath = status.permissionOwnerAppPath
    if (!appPath) {
      throw new WorkbenchError(
        'PERMISSION_APP_NOT_FOUND',
        status.activeMode === 'embedded'
          ? '当前未运行在打包后的 .app 应用包中（开发态无法定位 .app 供拖入）。'
          : '未在本机找到 CuaDriver.app，请先安装驱动后再试。',
        404,
      )
    }
    const res = await this.client.revealMacAppInFinder(appPath)
    if (!res.ok) {
      throw new WorkbenchError('PERMISSION_REVEAL_FAILED', res.error ?? '无法在访达中显示应用包。', 500)
    }
    return {
      ok: true,
      appPath,
      permissionOwnerLabel: owner,
      message: `已在访达中选中「${owner}」（${appPath}），您可以直接将它拖入系统设置列表中。`,
    }
  }

  async resetPermissionOwnerTcc(input: GuiPermissionResetRequest): Promise<GuiPermissionResetResultDto> {
    const status = await this.getStatus({ refresh: true })
    const owner = status.permissionOwnerLabel || (status.activeMode === 'embedded' ? 'YSS Workbench' : 'CuaDriver')
    const bundleId =
      status.permissionOwnerBundleId ||
      (status.activeMode === 'embedded' ? 'com.ysstech.yss-workbench.electron-candidate' : 'com.trycua.driver')
    const res = await this.client.resetMacTccForBundle(input.permission, bundleId)
    if (!res.ok) {
      throw new WorkbenchError(
        'PERMISSION_RESET_FAILED',
        `清理「${owner}」（${bundleId}）的旧授权记录失败：${res.error ?? '未知错误'}`,
        500,
      )
    }
    const refreshed = await this.getStatus({ refresh: true })
    return {
      ok: true,
      permission: input.permission,
      bundleId,
      permissionOwnerLabel: owner,
      resetServices: res.resetServices,
      message: `已清理「${owner}」（${bundleId}）的旧授权记录（${res.resetServices.join('、')}），请将应用重新拖入系统设置列表完成授权。`,
      status: refreshed,
    }
  }

  async listRunningApps(): Promise<{ available: boolean; apps: GuiRunningAppDto[]; error?: string }> {
    const status = await this.getStatus({ refresh: !this.lastProbeStatus })
    if (status.activeMode === 'unavailable' || !status.daemonRunning) {
      return {
        available: false,
        apps: [],
        error: 'cua-driver 守护进程未就绪，请手工输入应用标识（如 Bundle ID）或待驱动就绪后再读取。',
      }
    }
    return await this.client.listRunningApps(status.activeMode, this.getSelfIdentityContext())
  }

  clearIsolatedProfile(profileKey: string): boolean {
    if (this.isolatedNamedLeases.has(profileKey)) {
      throw new WorkbenchError('GUI_PROFILE_IN_USE', '该隔离浏览器 Profile 正被在途轮次占用，请稍后再清空。', 409)
    }
    return clearIsolatedProfile(this.dataDir, profileKey)
  }

  cleanupAssistantResources(assistantId: string): { clearedProfiles: number; removedMediaRounds: number } {
    const clearedProfiles = clearIsolatedProfilesForAssistant(this.dataDir, assistantId)
    const removedMediaRounds = this.mediaStore.deleteByOwner({ assistantId })
    return { clearedProfiles, removedMediaRounds }
  }

  getMediaStats(): GuiMediaStatsDto {
    return this.mediaStore.getStats()
  }

  purgeAllMedia(): { removedRounds: number; freedBytes: number } {
    if (this.activeRounds.size > 0) {
      throw new WorkbenchError(
        'GUI_MEDIA_LOCKED',
        '当前存在在途 GUI 轮次，请先停止或等待轮次结束后再清理媒体目录。',
        409,
      )
    }
    return this.mediaStore.purgeAll()
  }

  private formatLeaseBusyMessage(lease: GuiLeaseHolderSummary, requestedLabel: string): string {
    if (lease.holderType === 'external_client') {
      return `${requestedLabel}已被本机外部客户端占用（为防误停或覆盖，工作台拒绝抢占）。`
    }
    const parts = [
      lease.conversationTitle ? `会话「${lease.conversationTitle}」` : lease.jobId ? `轮次 ${lease.jobId}` : '其他轮次',
      lease.assistantName ? `助手「${lease.assistantName}」` : '',
      lease.waitingApproval ? '（等待审批）' : '（执行中）',
    ].filter(Boolean)
    return `${requestedLabel}正被 ${parts.join(' ')} 占用，已立即返回冲突（零静默抢占）。`
  }

  private acquireNativeDesktopLease(params: GuiRoundBrokerParams): { ok: true } | { ok: false; message: string; holder: GuiLeaseHolderSummary } {
    if (this.nativeDesktopLease && this.nativeDesktopLease.jobId !== params.jobId) {
      return {
        ok: false,
        holder: this.nativeDesktopLease,
        message: this.formatLeaseBusyMessage(this.nativeDesktopLease, '原生桌面控制租约'),
      }
    }
    if (this.recorderLease && this.recorderLease.recordVideo && this.recorderLease.jobId !== params.jobId) {
      return {
        ok: false,
        holder: this.recorderLease,
        message: this.formatLeaseBusyMessage(this.recorderLease, '屏幕视频录制互斥的原生桌面控制租约'),
      }
    }
    this.nativeDesktopLease = {
      leaseKind: 'native_desktop',
      holderType: 'workbench_round',
      jobId: params.jobId,
      conversationId: params.conversationId,
      conversationTitle: params.conversationTitle,
      assistantId: params.assistantId,
      assistantName: params.assistantName,
      waitingApproval: false,
      acquiredAt: new Date().toISOString(),
    }
    return { ok: true }
  }

  private async acquireRecorderLease(
    mode: GuiHostingMode,
    params: GuiRoundBrokerParams,
    recordVideo: boolean,
  ): Promise<{ ok: true } | { ok: false; message: string; holder: GuiLeaseHolderSummary }> {
    if (this.recorderLease && this.recorderLease.jobId !== params.jobId) {
      return {
        ok: false,
        holder: this.recorderLease,
        message: this.formatLeaseBusyMessage(this.recorderLease, '全局轨迹录制器租约'),
      }
    }
    if (recordVideo && this.nativeDesktopLease && this.nativeDesktopLease.jobId !== params.jobId) {
      return {
        ok: false,
        holder: this.nativeDesktopLease,
        message: this.formatLeaseBusyMessage(this.nativeDesktopLease, '屏幕视频录制互斥的原生桌面控制租约'),
      }
    }
    // Check live driver recording state before starting to avoid clobbering external standalone recordings (FR-07.1 / AC-11)
    const externalState = await this.client.getRecordingState(mode)
    if (externalState.active) {
      const externalHolder: GuiLeaseHolderSummary = {
        leaseKind: 'recorder',
        holderType: 'external_client',
        recordVideo: externalState.recordVideo,
        acquiredAt: new Date().toISOString(),
      }
      return {
        ok: false,
        holder: externalHolder,
        message: this.formatLeaseBusyMessage(externalHolder, '全局轨迹录制器'),
      }
    }
    this.recorderLease = {
      leaseKind: 'recorder',
      holderType: 'workbench_round',
      jobId: params.jobId,
      conversationId: params.conversationId,
      conversationTitle: params.conversationTitle,
      assistantId: params.assistantId,
      assistantName: params.assistantName,
      recordVideo,
      acquiredAt: new Date().toISOString(),
    }
    return { ok: true }
  }

  async createRoundBroker(params: GuiRoundBrokerParams): Promise<GuiRoundBroker> {
    if (params.policy.level === 'G0') {
      throw new WorkbenchError('GUI_DISABLED', 'G0 档位不创建 GUI 控制代理。', 400)
    }

    const status = await this.getStatus({ refresh: true })
    if (!status.ready || status.activeMode === 'unavailable') {
      const firstIssue = status.issues.find(i => i.severity === 'error')?.message ?? 'cua-driver 尚未就绪'
      throw new WorkbenchError(
        'GUI_RUNTIME_NOT_READY',
        `桌面控制尚未就绪，无法派发 ${params.policy.level} 轮次：${firstIssue}`,
        409,
      )
    }
    const activeMode: GuiHostingMode = status.activeMode
    const boundGeneration = status.daemonGeneration

    // Acquire leases upfront with fail-fast structured conflict reporting
    let acquiredNative = false
    let acquiredRecorder = false
    let acquiredProfileKey: string | undefined
    let isolatedProfileDir: string | undefined
    let ephemeralPreview: EphemeralPrototypePreviewServer | undefined

    const releaseAcquiredOnInitFailure = async () => {
      if (ephemeralPreview) {
        await ephemeralPreview.close().catch(() => undefined)
      }
      if (acquiredProfileKey) this.isolatedNamedLeases.delete(acquiredProfileKey)
      if (acquiredRecorder && this.recorderLease?.jobId === params.jobId) this.recorderLease = null
      if (acquiredNative && this.nativeDesktopLease?.jobId === params.jobId) this.nativeDesktopLease = null
    }

    try {
      if (params.policy.level === 'G3') {
        const res = this.acquireNativeDesktopLease(params)
        if (!res.ok) {
          throw new WorkbenchError('GUI_LEASE_CONFLICT', res.message, 409, {
            leaseKind: res.holder.leaseKind,
            holderType: res.holder.holderType,
          })
        }
        acquiredNative = true
      }

      if (
        (params.policy.level === 'G2' || params.policy.level === 'G3') &&
        params.policy.browserProfileMode === 'isolated_named'
      ) {
        const profileName = params.policy.browserProfileName || 'default'
        const profileKey = buildIsolatedProfileKey(params.assistantId, params.scopeId, profileName)
        const existing = this.isolatedNamedLeases.get(profileKey)
        if (existing && existing.jobId !== params.jobId) {
          throw new WorkbenchError(
            'GUI_LEASE_CONFLICT',
            this.formatLeaseBusyMessage(existing, `隔离浏览器 Profile（${profileName}）`),
            409,
            { leaseKind: 'isolated_named', profileKey },
          )
        }
        const registered = registerIsolatedProfileUsage(this.dataDir, params.assistantId, params.scopeId, profileName)
        isolatedProfileDir = registered.dirPath
        acquiredProfileKey = profileKey
        this.isolatedNamedLeases.set(profileKey, {
          leaseKind: 'isolated_named',
          holderType: 'workbench_round',
          jobId: params.jobId,
          conversationId: params.conversationId,
          conversationTitle: params.conversationTitle,
          assistantId: params.assistantId,
          assistantName: params.assistantName,
          profileKey,
          acquiredAt: new Date().toISOString(),
        })
      }

      if (params.policy.recordTrace) {
        const recRes = await this.acquireRecorderLease(activeMode, params, params.policy.recordVideo)
        if (!recRes.ok) {
          throw new WorkbenchError('GUI_LEASE_CONFLICT', recRes.message, 409, {
            leaseKind: recRes.holder.leaseKind,
            holderType: recRes.holder.holderType,
          })
        }
        acquiredRecorder = true
      }

      if (
        (params.policy.level === 'G2' || params.policy.level === 'G3') &&
        params.policy.allowProjectPrototypePreview &&
        params.hasBoundValidProject &&
        params.effectiveWorkspaceRoots.length > 0
      ) {
        ephemeralPreview = await startEphemeralPrototypePreviewServer({
          allowedRoots: params.effectiveWorkspaceRoots,
          isStillValid: params.isWorkspaceStillValid,
          selfWorkbenchPort: this.selfWorkbenchPort,
        })
      }
    } catch (err) {
      await releaseAcquiredOnInitFailure()
      throw err
    }

    const roundDirs = this.mediaStore.ensureRoundDir({
      jobId: params.jobId,
      conversationId: params.conversationId,
      channelId: params.channelId,
      assistantId: params.assistantId,
    })

    const effectivePolicy: EffectiveGuiControlPolicy = {
      ...params.policy,
      ephemeralPreviewOrigin: ephemeralPreview?.origin,
    }

    const sessionTag = `yss-round-${params.jobId}-${randomUUID().slice(0, 8)}`
    let recordingActive = false
    let videoInactiveReason: string | undefined

    if (effectivePolicy.recordTrace) {
      const startRec = await this.client.callTool(
        activeMode,
        'start_recording',
        {
          session: sessionTag,
          output_dir: roundDirs.roundDir,
          record_video: effectivePolicy.recordVideo,
        },
        { expectedGeneration: boundGeneration },
      )
      if (startRec.ok) {
        recordingActive = true
        if (effectivePolicy.recordVideo && startRec.structured?.video_active === false) {
          videoInactiveReason =
            typeof startRec.structured.video_inactive_reason === 'string'
              ? startRec.structured.video_inactive_reason
              : '系统版本或录屏接口不支持视频录制，已保留逐帧前后截图与点击落点图。'
        }
      } else {
        videoInactiveReason = startRec.rawText || '录制器启动失败'
      }
    }

    const knownWindows = new Map<string, AppIdentityInput & { isIsolatedBrowser?: boolean }>()
    const knownAppsByPid = new Map<number, { appId: string; name: string }>()
    const backgroundUnavailableWindows = new Set<string>()
    let browserOpened = false
    let attachedExistingChrome = false
    let activeBrowserPid: number | undefined
    let activeBrowserWindowId: number | string | undefined
    let activeBrowserTargetId: string | undefined
    let activeBrowserTabId: string | undefined
    let activeBrowserTabs: Array<Record<string, unknown>> = []
    let currentBrowserUrl: string | undefined
    let revoked = false
    let sessionExpired = false
    let stepCounter = 0
    let guiCallCount = 0

    const isSafeTabUrlForPolicy = (rawUrl: unknown): boolean => {
      if (typeof rawUrl !== 'string') return false
      const u = rawUrl.trim()
      if (!u || u === 'about:blank' || /^chrome:\/\/newtab\/?$/i.test(u)) return true
      const check = checkUrlAgainstOriginPolicy(u, effectivePolicy.allowedOrigins, {
        selfWorkbenchPort: this.selfWorkbenchPort,
        ephemeralPreviewOrigin: effectivePolicy.ephemeralPreviewOrigin,
      })
      return check.decision === 'allow'
    }

    const filterSafeBrowserTabs = (
      rawTabs: Array<Record<string, unknown>>,
      restrictToAllowed: boolean,
    ): Array<Record<string, unknown>> => {
      if (!restrictToAllowed) return rawTabs
      return rawTabs.filter(tab => isSafeTabUrlForPolicy(tab.url))
    }

    const pickPreferredTab = (
      tabs: Array<Record<string, unknown>>,
      preferredUrl?: string,
    ): Record<string, unknown> | undefined => {
      if (tabs.length === 0) return undefined
      if (preferredUrl) {
        const cleanPref = preferredUrl.trim().replace(/\/+$/, '')
        const exact = tabs.find(t => typeof t.url === 'string' && t.url.trim().replace(/\/+$/, '') === cleanPref)
        if (exact) return exact
        try {
          const prefOrigin = new URL(preferredUrl).origin
          const sameOrigin = tabs.find(t => {
            if (typeof t.url !== 'string') return false
            try {
              return new URL(t.url).origin === prefOrigin
            } catch {
              return false
            }
          })
          if (sameOrigin) return sameOrigin
        } catch {
          // ignore
        }
      }
      const whitelistedHttp = tabs.find(t => typeof t.url === 'string' && /^https?:\/\//i.test(t.url))
      if (whitelistedHttp) return whitelistedHttp
      return tabs.find(t => t.active === true) ?? tabs[0]
    }

    const updateBrowserHandlesFromStructured = (
      structured: Record<string, unknown> | undefined,
      preferredUrl?: string,
    ) => {
      if (!structured) return
      if (typeof structured.target_id === 'string' && structured.target_id.trim()) {
        activeBrowserTargetId = structured.target_id.trim()
      }
      if (Array.isArray(structured.tabs)) {
        const rawTabs = structured.tabs.filter(
          (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'),
        )
        const safeTabs = filterSafeBrowserTabs(rawTabs, attachedExistingChrome)
        if (attachedExistingChrome) {
          // Never leak non-whitelisted user tab titles/URLs from existing Chrome into model context
          structured.tabs = safeTabs
        }
        if (safeTabs.length > 0) {
          activeBrowserTabs = safeTabs
          const chosen = pickPreferredTab(safeTabs, preferredUrl)
          const nextTabId =
            typeof chosen?.tab_id === 'string'
              ? chosen.tab_id.trim()
              : typeof chosen?.id === 'string'
                ? chosen.id.trim()
                : undefined
          if (nextTabId) activeBrowserTabId = nextTabId
          if (typeof chosen?.url === 'string' && /^https?:\/\//i.test(chosen.url)) {
            currentBrowserUrl = chosen.url
          }
        }
      }
      if (!attachedExistingChrome) {
        if (typeof structured.active_tab_id === 'string' && structured.active_tab_id.trim()) {
          activeBrowserTabId = structured.active_tab_id.trim()
        } else if (typeof structured.tab_id === 'string' && structured.tab_id.trim()) {
          activeBrowserTabId = structured.tab_id.trim()
        }
      }
    }

    const bindPreparedBrowser = async (): Promise<boolean> => {
      if (activeBrowserTargetId && activeBrowserTabId) return true
      if (activeBrowserPid === undefined) return false

      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (activeBrowserWindowId === undefined) {
          const bwWins = await this.client.callTool(
            activeMode,
            'list_windows',
            { pid: activeBrowserPid, session: sessionTag },
            { expectedGeneration: boundGeneration, timeoutMs: 8000 },
          )
          const firstWin = Array.isArray(bwWins.structured?.windows)
            ? (bwWins.structured.windows[0] as Record<string, unknown> | undefined)
            : undefined
          if (firstWin && (typeof firstWin.window_id === 'number' || typeof firstWin.window_id === 'string')) {
            activeBrowserWindowId = firstWin.window_id
            knownWindows.set(String(activeBrowserWindowId), {
              appId: 'cua.isolated.browser',
              name: 'Isolated Browser',
              pid: activeBrowserPid,
              isIsolatedBrowser: true,
            })
          }
        }
        if (activeBrowserWindowId !== undefined) {
          const numericWindowId =
            typeof activeBrowserWindowId === 'number'
              ? activeBrowserWindowId
              : Number.parseInt(String(activeBrowserWindowId), 10)
          const bindRes = await this.client.callTool(
            activeMode,
            'get_browser_state',
            {
              pid: activeBrowserPid,
              window_id: Number.isFinite(numericWindowId) ? numericWindowId : activeBrowserWindowId,
              session: sessionTag,
            },
            { expectedGeneration: boundGeneration, timeoutMs: 10_000 },
          )
          if (bindRes.ok && bindRes.structured) {
            updateBrowserHandlesFromStructured(bindRes.structured)
            if (activeBrowserTargetId && activeBrowserTabId) return true
          }
        }
        if (attempt < 3) {
          await new Promise(resolve => setTimeout(resolve, 250))
        }
      }
      return Boolean(activeBrowserTargetId && activeBrowserTabId)
    }

    const roundStagingDir = join(
      tmpdir(),
      'yss-cua-staging',
      params.jobId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || randomUUID(),
    )
    const roundStagingFiles = new Set<string>()

    // 5-minute idle TTL keepalive timer (FR-07.1): ping every 90s via real `get_session` (valid additionalProperties:false schema)
    const keepaliveTimer = setInterval(() => {
      if (revoked) return
      void this.client
        .callTool(activeMode, 'get_session', { session: sessionTag }, { expectedGeneration: boundGeneration, timeoutMs: 5000 })
        .then(res => {
          if (res.errorCode === 'SESSION_EXPIRED' || res.errorCode === 'DAEMON_GENERATION_MISMATCH') {
            sessionExpired = true
          }
        })
        .catch(() => undefined)
    }, 90_000)
    keepaliveTimer.unref?.()

    const cleanup = async (cleanupOpts?: { crashed?: boolean }) => {
      if (revoked) return
      revoked = true
      clearInterval(keepaliveTimer)
      this.activeRounds.delete(params.jobId)

      if (ephemeralPreview) {
        await ephemeralPreview.close().catch(() => undefined)
        ephemeralPreview = undefined
      }

      // Stop recording ONLY if active recording belongs to THIS round's output directory (FR-01.3 / AC-11)
      if (recordingActive) {
        recordingActive = false
        try {
          const liveRec = await this.client.getRecordingState(activeMode)
          if (
            liveRec.active &&
            liveRec.outputDir &&
            resolve(liveRec.outputDir) === resolve(roundDirs.roundDir)
          ) {
            await this.client.callTool(
              activeMode,
              'stop_recording',
              { session: sessionTag },
              { timeoutMs: 8000 },
            )
          }
        } catch {
          // ignore on crash/shutdown
        }
        this.mediaStore.redactRecordingMetadataInDir(roundDirs.roundDir)
        const scanned = this.mediaStore.scanRecordingArtifacts(params.jobId)
        if (scanned.afterFrames.length > 0 || scanned.clickFrames.length > 0 || scanned.videoFile || cleanupOpts?.crashed) {
          const mediaRefs: GuiEvidenceMediaRefDto[] = []
          for (let i = 0; i < scanned.afterFrames.length; i += 1) {
            const f = scanned.afterFrames[i]!
            mediaRefs.push({
              mediaId: `cua_rec_after_${i + 1}`,
              file: f.file,
              kind: 'after',
              capturedAt: f.capturedAt,
              mimeType: f.file.toLowerCase().endsWith('.jpg') || f.file.toLowerCase().endsWith('.jpeg')
                ? 'image/jpeg'
                : f.file.toLowerCase().endsWith('.webp')
                  ? 'image/webp'
                  : 'image/png',
              visionSent: false,
            })
          }
          for (let i = 0; i < scanned.clickFrames.length; i += 1) {
            const f = scanned.clickFrames[i]!
            mediaRefs.push({
              mediaId: `cua_rec_click_${i + 1}`,
              file: f.file,
              kind: 'click',
              capturedAt: f.capturedAt,
              mimeType: f.file.toLowerCase().endsWith('.jpg') || f.file.toLowerCase().endsWith('.jpeg')
                ? 'image/jpeg'
                : f.file.toLowerCase().endsWith('.webp')
                  ? 'image/webp'
                  : 'image/png',
              visionSent: false,
            })
          }
          const recEvidence: GuiEvidenceItemDto = {
            id: randomUUID(),
            jobId: params.jobId,
            toolName: 'cua_recording',
            actionSummary: cleanupOpts?.crashed
              ? '守护进程异常中断，已保存部分轨迹'
              : `轨迹录制已归档（${scanned.afterFrames.length} 帧后置图 / ${scanned.clickFrames.length} 帧落点图${scanned.videoFile ? ' / 含轨迹视频' : ''}）`,
            outcome: cleanupOpts?.crashed ? 'partial' : 'confirmed',
            visionSent: false,
            visionReason: 'recording_archive',
            ...(scanned.afterFrames.length > 0 ? { afterImageFile: scanned.afterFrames[scanned.afterFrames.length - 1]!.file } : {}),
            ...(scanned.clickFrames.length > 0 ? { clickImageFile: scanned.clickFrames[scanned.clickFrames.length - 1]!.file } : {}),
            ...(scanned.videoFile ? { videoFile: scanned.videoFile } : {}),
            ...(mediaRefs.length > 0 ? { mediaRefs } : {}),
            recordedPartial: Boolean(cleanupOpts?.crashed),
            videoInactiveReason: scanned.videoFile ? undefined : videoInactiveReason,
            capturedAt: new Date().toISOString(),
            createdAt: new Date().toISOString(),
          }
          this.mediaStore.appendEvidenceItem(params.jobId, recEvidence)
          params.traceHooks?.onEvidence?.(recEvidence)
        }
      }

      if (browserOpened) {
        browserOpened = false
        await this.client
          .callTool(activeMode, 'end_session', { session: sessionTag }, { timeoutMs: 5000 })
          .catch(() => undefined)
      }

      if (acquiredProfileKey) {
        const lease = this.isolatedNamedLeases.get(acquiredProfileKey)
        if (lease?.jobId === params.jobId) this.isolatedNamedLeases.delete(acquiredProfileKey)
      }
      if (this.recorderLease?.jobId === params.jobId) {
        this.recorderLease = null
      }
      if (this.nativeDesktopLease?.jobId === params.jobId) {
        this.nativeDesktopLease = null
      }
      try {
        if (existsSync(roundStagingDir)) {
          rmSync(roundStagingDir, { recursive: true, force: true })
        }
      } catch {
        // Best-effort staging cleanup on round exit.
      }
    }

    const activeRecord: ActiveGuiRoundRecord = {
      jobId: params.jobId,
      conversationId: params.conversationId,
      conversationTitle: params.conversationTitle,
      assistantId: params.assistantId,
      assistantName: params.assistantName,
      level: effectivePolicy.level,
      waitingApproval: false,
      startedAt: new Date().toISOString(),
      cleanup,
    }
    this.activeRounds.set(params.jobId, activeRecord)

    const toolDefinitions = buildGuiToolDefinitions(effectivePolicy, {
      driverKernelEnforcesManifest: this.lastDriverKernelEnforcesManifest,
    })

    const emitPolicyDenied = (toolName: string, redlineCode: GuiRedlineCode, reason: string, args: Record<string, unknown>) => {
      const argsSummary = redactGuiSecretString(JSON.stringify(redactGuiUnknown(args))).slice(0, 300)
      params.traceHooks?.onPolicyDenied?.({ toolName, redlineCode, reason, argsSummary })
      const evidence: GuiEvidenceItemDto = {
        id: randomUUID(),
        jobId: params.jobId,
        toolName,
        actionSummary: reason,
        outcome: 'refused',
        route: 'policy_denied',
        redlineCode,
        createdAt: new Date().toISOString(),
      }
      this.mediaStore.appendEvidenceItem(params.jobId, evidence)
      params.traceHooks?.onEvidence?.(evidence)
    }

    const resolveSafeSpreadsheetReadPath = (rawPath: string): { ok: true; resolvedPath: string } | { ok: false; reason: string } => {
      const trimmed = String(rawPath ?? '').trim()
      if (!trimmed || !existsSync(trimmed)) {
        return { ok: false, reason: `表格文件不存在：${trimmed || '(空路径)'}` }
      }
      const lst = lstatSync(trimmed)
      if (lst.isSymbolicLink() || !lst.isFile()) {
        return { ok: false, reason: `禁止读取符号链接或非常规文件：${basename(trimmed)}` }
      }
      let resolvedPath = resolve(trimmed)
      try {
        resolvedPath = realpathSync(trimmed)
      } catch {
        // keep resolved
      }
      if (isPathInsideSensitiveHomeDir(resolvedPath, homedir())) {
        return { ok: false, reason: `禁止读取宿主机敏感目录下的文件：${basename(resolvedPath)}` }
      }
      const inDownloads = isPathInsideDir(resolvedPath, roundDirs.downloadsDir)
      const inStaging = roundStagingFiles.has(resolvedPath) && isPathInsideDir(resolvedPath, roundStagingDir)
      const inWorkspace = params.effectiveWorkspaceRoots.some(root => isPathInsideDir(resolvedPath, root))
      if (!inDownloads && !inStaging && !inWorkspace) {
        return {
          ok: false,
          reason: `仅允许读取本轮下载目录、本轮暂存目录或有效工作区内的表格文件，已拒绝越界路径：${basename(resolvedPath)}`,
        }
      }
      return { ok: true, resolvedPath }
    }

    const inspectUploadFiles = (rawPaths: readonly string[]): {
      candidates: UploadCandidateMetadata[]
      snapshots: FileToctouSnapshot[]
    } => {
      const home = homedir()
      const candidates: UploadCandidateMetadata[] = []
      const snapshots: FileToctouSnapshot[] = []
      for (const reqPath of rawPaths) {
        const trimmed = String(reqPath ?? '').trim()
        const fileName = basename(trimmed) || trimmed
        if (!trimmed || !existsSync(trimmed)) {
          candidates.push({
            requestedPath: trimmed,
            resolvedPath: trimmed,
            fileName,
            bytes: 0,
            exists: false,
            isSymlink: false,
            isDirectory: false,
            isRegularFile: false,
            inEffectiveWorkspace: false,
            inRoundStagingDir: false,
            insideDataDir: false,
            insideSensitiveHomeDir: false,
          })
          continue
        }
        const lst = lstatSync(trimmed)
        const isSymlink = lst.isSymbolicLink()
        let resolvedPath = resolve(trimmed)
        if (!isSymlink) {
          try {
            resolvedPath = realpathSync(trimmed)
          } catch {
            // keep resolved
          }
        }
        const inEffectiveWorkspace = params.effectiveWorkspaceRoots.some(root =>
          isPathInsideDir(resolvedPath, root),
        )
        const inRoundStagingDir =
          !isSymlink && roundStagingFiles.has(resolvedPath) && isPathInsideDir(resolvedPath, roundStagingDir)
        const insideDataDir = isPathInsideDir(resolvedPath, this.dataDir)
        const insideSensitiveHomeDir = isPathInsideSensitiveHomeDir(resolvedPath, home)
        candidates.push({
          requestedPath: trimmed,
          resolvedPath,
          fileName: basename(resolvedPath) || fileName,
          bytes: lst.isFile() ? lst.size : 0,
          exists: true,
          isSymlink,
          isDirectory: lst.isDirectory(),
          isRegularFile: lst.isFile() && !isSymlink,
          inEffectiveWorkspace,
          inRoundStagingDir,
          insideDataDir,
          insideSensitiveHomeDir,
        })
        if (!isSymlink && lst.isFile()) {
          const snap = captureToctouSnapshot(trimmed, resolvedPath)
          if (snap) snapshots.push(snap)
        }
      }
      return { candidates, snapshots }
    }

    const filterVisionAndArchiveFrames = (
      toolName: string,
      args: Record<string, unknown>,
      driverResult: CuaToolCallResult,
    ): {
      content: CuaToolCallContentItem[]
      visionSent: boolean
      visionReason?: string
      savedFrame?: string
      clickFrame?: string
      capturedAt?: string
      mediaRefs: GuiEvidenceMediaRefDto[]
    } => {
      stepCounter += 1
      let savedFrame: string | undefined
      let clickFrame: string | undefined
      let firstCapturedAt: string | undefined
      const archivedFrames: Array<{
        mediaId: string
        file: string
        kind: 'before' | 'click' | 'capture'
        capturedAt: string
        mimeType: string
        buffer: Buffer
      }> = []
      const imageBlocks: Array<{ block: CuaToolCallContentItem, buffer: Buffer }> = []
      const textBlocks: CuaToolCallContentItem[] = []

      for (let i = 0; i < driverResult.content.length; i += 1) {
        const block = driverResult.content[i]!
        if (block.type === 'image' && block.data) {
          const buf = Buffer.from(block.data, 'base64')
          let ext: 'png' | 'jpg' | 'webp' | 'gif' = mimeToImageExt(block.mimeType ?? 'image/png')
          let realMime = block.mimeType ?? 'image/png'
          try {
            const info = inspectBitmapBuffer(buf)
            ext = info.ext
            realMime = info.mimeType
          } catch {
            // Fall back to declared mimeType
          }
          const capturedAt = new Date().toISOString()
          if (!firstCapturedAt) firstCapturedAt = capturedAt
          try {
            const fileName = `step-${String(stepCounter).padStart(3, '0')}-${i}.${ext}`
            const saved = this.mediaStore.saveFrameBuffer(params.jobId, fileName, buf)
            const mediaId = `cua_f_${String(stepCounter).padStart(3, '0')}_${i}`
            const kind: 'before' | 'click' | 'capture' =
              toolName === 'cua_capture_screenshot'
                ? 'capture'
                : !savedFrame
                  ? 'before'
                  : 'click'
            if (!savedFrame) savedFrame = saved
            else if (!clickFrame) clickFrame = saved
            archivedFrames.push({ mediaId, file: saved, kind, capturedAt, mimeType: realMime, buffer: buf })
          } catch {
            // quota cap hit; preserve existing frames
          }
          imageBlocks.push({ block: { ...block, mimeType: realMime }, buffer: buf })
        } else {
          textBlocks.push({
            type: 'text',
            text: redactGuiSecretString(block.text ?? ''),
          })
        }
      }

      if (driverResult.structured && Object.keys(driverResult.structured).length > 0) {
        const redactedStruct = redactGuiUnknown(driverResult.structured) as Record<string, unknown>
        const useRawJson = Boolean(args.include_raw_json)
        const isBrowserStateStructured =
          toolName === 'cua_get_browser_state' &&
          !useRawJson &&
          (Array.isArray(redactedStruct.refs) ||
            Array.isArray(redactedStruct.action_refs) ||
            Array.isArray(redactedStruct.content_refs) ||
            Array.isArray(redactedStruct.tabs))

        let serialized = ''
        if (isBrowserStateStructured) {
          serialized = formatCompactBrowserState(redactedStruct, 8_000)
        } else {
          try {
            serialized = JSON.stringify(redactedStruct)
          } catch {
            serialized = ''
          }
          const maxChars = useRawJson ? 48_000 : 12_000
          if (serialized.length > maxChars) {
            serialized = `${serialized.slice(0, maxChars)}\n... (structured payload truncated at ${maxChars} chars; use query/scope_ref to narrow)`
          }
        }
        if (serialized) {
          const existingText = textBlocks.map(b => b.text ?? '').join('\n')
          if (!existingText.includes(serialized.slice(0, Math.min(100, serialized.length)))) {
            textBlocks.push({
              type: 'text',
              text: serialized,
            })
          }
        }
      }

      if (archivedFrames.length > 0) {
        const refsList = archivedFrames.map(f => `yss-media://${f.mediaId}`).join('、')
        textBlocks.push({
          type: 'text',
          text: `【本轮截图已归档】可使用 Markdown 图片语法 ![截图说明](yss-media://${archivedFrames[0]!.mediaId}) 在回复中直接向用户展示本帧效果（全部逻辑标识：${refsList}）。`,
        })
      }

      const degraded = Boolean(driverResult.structured?.degraded)
      const suspectedNoop = Boolean(driverResult.structured?.suspected_noop)
      const explicitlyRequested =
        Boolean(args.attach_screenshot)
        || (toolName === 'cua_capture_screenshot' && args.attach_to_model !== false)

      const buildMediaRefs = (sent: boolean): GuiEvidenceMediaRefDto[] =>
        archivedFrames.map((f, idx) => ({
          mediaId: f.mediaId,
          file: f.file,
          kind: f.kind,
          capturedAt: f.capturedAt,
          mimeType: f.mimeType,
          visionSent: sent && idx === 0,
        }))

      if (effectivePolicy.effectiveVisionMode === 'disabled') {
        const notice =
          effectivePolicy.visionDowngradeReason === 'text_only_model'
            ? '【纯语义降级】当前模型不支持视觉输入，已自动剥离窗口截图（本机仍保留截图回显）；遇 degraded: true 禁止盲猜像素坐标，请诚实报告能力受限。'
            : '【纯语义脱敏模式】当前会话已开启「禁止传图给模型」，已剥离窗口截图（本机仍保留截图回显供人类核对）；遇 degraded: true 禁止盲猜像素坐标。'
        if (imageBlocks.length > 0 || degraded || suspectedNoop || explicitlyRequested) {
          textBlocks.push({ type: 'text', text: notice })
        }
        return {
          content: textBlocks,
          visionSent: false,
          visionReason: effectivePolicy.visionDowngradeReason ?? 'disabled',
          savedFrame,
          clickFrame,
          capturedAt: firstCapturedAt,
          mediaRefs: buildMediaRefs(false),
        }
      }

      const shouldAttach = imageBlocks.length > 0 && (explicitlyRequested || degraded || suspectedNoop)
      if (!shouldAttach) {
        return {
          content: textBlocks,
          visionSent: false,
          visionReason: 'semantic_only_step',
          savedFrame,
          clickFrame,
          capturedAt: firstCapturedAt,
          mediaRefs: buildMediaRefs(false),
        }
      }

      const firstImage = imageBlocks[0]!
      let checkpointBlock: CuaToolCallContentItem = firstImage.block
      try {
        const prepared = prepareModelImagePayload(firstImage.buffer)
        checkpointBlock = {
          type: 'image',
          data: prepared.data,
          mimeType: prepared.mimeType,
        }
      } catch {
        // Keep original block if compression fails
      }

      return {
        content: [...textBlocks, checkpointBlock],
        visionSent: true,
        visionReason: degraded ? 'degraded_fallback' : suspectedNoop ? 'suspected_noop' : 'explicit_checkpoint',
        savedFrame,
        clickFrame,
        capturedAt: firstCapturedAt,
        mediaRefs: buildMediaRefs(true),
      }
    }

    const invokeTool = async (
      toolName: string,
      rawArgs: Record<string, unknown>,
      toolCallId?: string,
    ): Promise<CuaToolCallResult> => {
      if (revoked) {
        return {
          ok: false,
          isError: true,
          content: [{ type: 'text', text: '本轮 GUI 工具通道已撤回，禁止继续调用。' }],
          rawText: '本轮 GUI 工具通道已撤回。',
          errorCode: 'TOOL_CHANNEL_REVOKED',
        }
      }

      const args = rawArgs && typeof rawArgs === 'object' ? { ...rawArgs } : {}

      // Governed guide (FR-02.3: never passthrough upstream get_guide)
      if (toolName === 'cua_get_guide') {
        const guideText = getGovernedGuiGuide(
          typeof args.topic === 'string' ? args.topic : undefined,
          effectivePolicy,
        )
        return {
          ok: true,
          content: [{ type: 'text', text: guideText }],
          rawText: guideText,
        }
      }

      // Governed spreadsheet inspect/write helpers (zero shell; bridges downloaded templates -> staged fixtures -> browser upload)
      if (toolName === 'cua_spreadsheet_inspect') {
        if (effectivePolicy.level === 'G1') {
          emitPolicyDenied(toolName, 'LEVEL_INSUFFICIENT', 'G1 档位未开启受控表格工具。', args)
          return {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: '策略拒访：G1 档位未开启受控表格工具。' }],
            rawText: '策略拒访：G1 档位未开启受控表格工具。',
            errorCode: 'LEVEL_INSUFFICIENT',
          }
        }
        const rawPath = typeof args.path === 'string' ? args.path : ''
        const safe = resolveSafeSpreadsheetReadPath(rawPath)
        if (!safe.ok) {
          emitPolicyDenied(toolName, 'UPLOAD_PROTECTED_OR_INVALID_FILE', safe.reason, args)
          return {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: `策略拒访：${safe.reason}` }],
            rawText: safe.reason,
            errorCode: 'UPLOAD_PROTECTED_OR_INVALID_FILE',
          }
        }
        try {
          const inspected = inspectSpreadsheetFile(safe.resolvedPath, {
            sheetName: typeof args.sheet_name === 'string' && args.sheet_name.trim() ? args.sheet_name.trim() : undefined,
            maxRows: typeof args.max_rows === 'number' && Number.isFinite(args.max_rows) ? args.max_rows : undefined,
          })
          return {
            ok: true,
            content: [{ type: 'text', text: inspected.summaryText }],
            rawText: inspected.summaryText,
            structured: {
              filePath: inspected.filePath,
              format: inspected.format,
              sheets: inspected.sheets,
              activeSheet: inspected.activeSheet,
              totalNonEmptyRows: inspected.totalNonEmptyRows,
            },
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: `读取表格失败：${msg}` }],
            rawText: msg,
            errorCode: 'SPREADSHEET_READ_FAILED',
          }
        }
      }

      if (toolName === 'cua_spreadsheet_write') {
        if (effectivePolicy.level === 'G1') {
          emitPolicyDenied(toolName, 'LEVEL_INSUFFICIENT', 'G1 档位未开启受控表格写入工具。', args)
          return {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: '策略拒访：G1 档位未开启受控表格写入工具。' }],
            rawText: '策略拒访：G1 档位未开启受控表格写入工具。',
            errorCode: 'LEVEL_INSUFFICIENT',
          }
        }
        let resolvedTemplatePath: string | undefined
        if (typeof args.template_path === 'string' && args.template_path.trim()) {
          const safe = resolveSafeSpreadsheetReadPath(args.template_path)
          if (!safe.ok) {
            emitPolicyDenied(toolName, 'UPLOAD_PROTECTED_OR_INVALID_FILE', safe.reason, args)
            return {
              ok: false,
              isError: true,
              content: [{ type: 'text', text: `策略拒访：${safe.reason}` }],
              rawText: safe.reason,
              errorCode: 'UPLOAD_PROTECTED_OR_INVALID_FILE',
            }
          }
          resolvedTemplatePath = safe.resolvedPath
        }
        try {
          const result = writeSpreadsheetFixture({
            outputDir: roundStagingDir,
            outputName: typeof args.output_name === 'string' ? args.output_name : 'fixture.xlsx',
            templatePath: resolvedTemplatePath,
            sheetName: typeof args.sheet_name === 'string' && args.sheet_name.trim() ? args.sheet_name.trim() : undefined,
            headers: Array.isArray(args.headers) ? args.headers.map(h => String(h ?? '')) : undefined,
            rowsCsv: typeof args.rows_csv === 'string' ? args.rows_csv : undefined,
            startRow: typeof args.start_row === 'number' && Number.isFinite(args.start_row) ? Math.round(args.start_row) : undefined,
            mode: args.mode === 'replace_rows' ? 'replace_rows' : 'append',
          })
          let realOut = resolve(result.outputPath)
          try {
            realOut = realpathSync(result.outputPath)
          } catch {
            // keep resolved
          }
          roundStagingFiles.add(realOut)
          const text = [
            `已生成受控暂存表格（${result.format}，${result.bytes} bytes，工作表 "${result.activeSheet}"，写入 ${result.writtenRows} 行：Row ${result.firstWrittenRow}–${result.lastWrittenRow}）。`,
            `文件路径：${realOut}`,
            `下一步可直接调用 cua_browser_set_input_files({ ref: "<file-input-ref>", files: [${JSON.stringify(realOut)}] }) 执行上传（轮次结束后暂存文件自动清理，不污染工程工作区）。`,
          ].join('\n')
          return {
            ok: true,
            content: [{ type: 'text', text }],
            rawText: text,
            structured: {
              outputPath: realOut,
              format: result.format,
              activeSheet: result.activeSheet,
              writtenRows: result.writtenRows,
              firstWrittenRow: result.firstWrittenRow,
              lastWrittenRow: result.lastWrittenRow,
              bytes: result.bytes,
            },
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: `生成表格失败：${msg}` }],
            rawText: msg,
            errorCode: 'SPREADSHEET_WRITE_FAILED',
          }
        }
      }

      // Browser prepare helper
      if (toolName === 'cua_browser_prepare') {
        if (effectivePolicy.level === 'G1') {
          emitPolicyDenied(toolName, 'LEVEL_INSUFFICIENT', 'G1 档位不支持隔离浏览器。', args)
          return {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: '策略拒访：G1 档位不支持隔离浏览器。' }],
            rawText: '策略拒访：G1 档位不支持隔离浏览器。',
            errorCode: 'POLICY_DENIED',
          }
        }
        let previewUrl: string | undefined
        if (typeof args.prototype_file === 'string' && args.prototype_file.trim()) {
          if (!ephemeralPreview) {
            emitPolicyDenied(
              toolName,
              'OUT_OF_WHITELIST_ORIGIN',
              '当前会话未启用有效的绑定工程受控静态原型预览。',
              args,
            )
            return {
              ok: false,
              isError: true,
              content: [{ type: 'text', text: '策略拒访：当前会话未启用绑定工程静态原型预览或未绑定有效项目。' }],
              rawText: '策略拒访：未启用绑定工程静态原型预览。',
              errorCode: 'POLICY_DENIED',
            }
          }
          const resolvedUrl = ephemeralPreview.urlForFile(args.prototype_file.trim())
          if (!resolvedUrl) {
            emitPolicyDenied(
              toolName,
              'OUT_OF_WHITELIST_ORIGIN',
              '目标静态原型路径超出有效工作区目录范围、包含符号链接或为受保护文件。',
              args,
            )
            return {
              ok: false,
              isError: true,
              content: [{ type: 'text', text: '策略拒访：目标静态原型文件超出有效工作区或受保护目录范围。' }],
              rawText: '策略拒访：静态原型路径越界。',
              errorCode: 'POLICY_DENIED',
            }
          }
          previewUrl = resolvedUrl
        }
        let requestedUrl: string | undefined
        if (typeof args.url === 'string' && args.url.trim()) {
          const check = checkUrlAgainstOriginPolicy(args.url.trim(), effectivePolicy.allowedOrigins, {
            selfWorkbenchPort: this.selfWorkbenchPort,
            ephemeralPreviewOrigin: effectivePolicy.ephemeralPreviewOrigin,
          })
          if (check.decision !== 'allow') {
            emitPolicyDenied(toolName, check.redlineCode, check.reason, args)
            return {
              ok: false,
              isError: true,
              content: [{ type: 'text', text: `策略拒访 [${check.redlineCode}]：${check.reason}` }],
              rawText: check.reason,
              errorCode: check.redlineCode,
            }
          }
          requestedUrl = args.url.trim()
        }
        browserOpened = true
        attachedExistingChrome = false
        activeBrowserPid = undefined
        activeBrowserWindowId = undefined
        activeBrowserTargetId = undefined
        activeBrowserTabId = undefined
        activeBrowserTabs = []

        let connectionMode: 'existing_chrome' | 'isolated_fallback' | 'isolated_new' | 'isolated_named' =
          effectivePolicy.browserProfileMode === 'isolated_named' ? 'isolated_named' : 'isolated_new'
        let chromeFallbackReason: string | undefined
        let driverPrep: CuaToolCallResult | undefined

        // Q2/Q3/Q4: Prioritize attaching to user's running Google Chrome (`existing_profile`) when available.
        // Never overwrite user's non-whitelisted tabs: select a whitelisted/blank tab, or open a new tab safely.
        // Fall back smoothly to isolated Chromium if Chrome isn't running or attach fails.
        const chromeWinSearch = await this.client.callTool(
          activeMode,
          'list_windows',
          { app: 'Google Chrome', session: sessionTag },
          { expectedGeneration: boundGeneration, timeoutMs: 5000 },
        )
        const chromeWindows = Array.isArray(chromeWinSearch.structured?.windows)
          ? (chromeWinSearch.structured.windows as Array<Record<string, unknown>>)
          : []
        const validChromeWindows = chromeWindows.filter(
          w => typeof w.pid === 'number' && (typeof w.window_id === 'number' || typeof w.window_id === 'string'),
        )
        // Rank Chrome windows so we prefer the current macOS Space (`on_current_space: true`) and titled windows
        // over background Space / untitled windows.
        validChromeWindows.sort((a, b) => {
          const score = (w: Record<string, unknown>): number => {
            let s = 0
            if (w.on_current_space === true) s += 100
            if (w.is_on_screen === true) s += 20
            const title = typeof w.title === 'string' ? w.title.trim() : ''
            if (title && !/^无标题|untitled/i.test(title)) s += 30
            if (requestedUrl && title) {
              try {
                const host = new URL(requestedUrl).hostname
                if (host && title.toLowerCase().includes(host.toLowerCase())) s += 25
              } catch {
                // ignore
              }
            }
            return s
          }
          return score(b) - score(a)
        })
        const runningChromeWin = validChromeWindows[0]

        if (runningChromeWin) {
          const chromePid = Number(runningChromeWin.pid)
          const chromeWid = Number(runningChromeWin.window_id)
          const attachRes = await this.client.callTool(
            activeMode,
            'browser_prepare',
            {
              pid: chromePid,
              window_id: chromeWid,
              strategy: { kind: 'existing_profile' },
              delivery_mode: 'foreground',
              session: sessionTag,
            },
            { expectedGeneration: boundGeneration, timeoutMs: 25_000 },
          )
          if (attachRes.ok) {
            attachedExistingChrome = true
            activeBrowserPid = chromePid
            activeBrowserWindowId = chromeWid
            const bind1 = await this.client.callTool(
              activeMode,
              'get_browser_state',
              { pid: chromePid, window_id: chromeWid, session: sessionTag },
              { expectedGeneration: boundGeneration, timeoutMs: 10_000 },
            )
            if (bind1.ok && bind1.structured) {
              updateBrowserHandlesFromStructured(bind1.structured, requestedUrl ?? previewUrl)
            }

            // If user's running Chrome has ONLY non-whitelisted tabs (e.g. Gmail/Feishu),
            // open a new whitelisted/blank tab without overwriting any existing user tab!
            if (!activeBrowserTabId) {
              const newTabUrl = requestedUrl ?? previewUrl ?? 'about:blank'
              const opened = await this.client.openUrlInMacChromeNewTab(newTabUrl)
              if (opened.ok) {
                for (let attempt = 0; attempt < 6; attempt += 1) {
                  await new Promise(resolve => setTimeout(resolve, 300))
                  const rebind = await this.client.callTool(
                    activeMode,
                    'get_browser_state',
                    { pid: chromePid, window_id: chromeWid, session: sessionTag },
                    { expectedGeneration: boundGeneration, timeoutMs: 10_000 },
                  )
                  if (rebind.ok && rebind.structured) {
                    updateBrowserHandlesFromStructured(rebind.structured, newTabUrl)
                    if (activeBrowserTabId) break
                  }
                }
              }
            }

            if (activeBrowserTargetId && activeBrowserTabId) {
              driverPrep = attachRes
              connectionMode = 'existing_chrome'
            } else {
              chromeFallbackReason = '本机 Chrome 中未能绑定或新开白名单/空白标签页，已自动回退隔离浏览器。'
              attachedExistingChrome = false
              activeBrowserPid = undefined
              activeBrowserWindowId = undefined
              activeBrowserTargetId = undefined
              activeBrowserTabId = undefined
              activeBrowserTabs = []
            }
          } else {
            chromeFallbackReason = `附着运行中的 Chrome 未就绪（${attachRes.rawText.slice(0, 140)}），已自动回退隔离浏览器。`
          }
        }

        if (!driverPrep) {
          if (chromeFallbackReason) connectionMode = 'isolated_fallback'
          const prepProfile =
            effectivePolicy.browserProfileMode === 'isolated_named' && acquiredProfileKey
              ? { mode: 'isolated_named', name: acquiredProfileKey.slice(0, 64) }
              : { mode: 'isolated_new' }
          driverPrep = await this.client.callTool(
            activeMode,
            'browser_prepare',
            {
              allow_launch: true,
              profile: prepProfile,
              session: sessionTag,
            },
            { expectedGeneration: boundGeneration, timeoutMs: 30_000 },
          )
          const prepStruct = (driverPrep.structured ?? {}) as Record<string, unknown>
          const ownerObj = (prepStruct.endpoint_ownership && typeof prepStruct.endpoint_ownership === 'object'
            ? prepStruct.endpoint_ownership
            : {}) as Record<string, unknown>
          const browserPid =
            typeof prepStruct.pid === 'number'
              ? prepStruct.pid
              : typeof ownerObj.owner_pid === 'number'
                ? ownerObj.owner_pid
                : undefined
          let browserWindowId =
            typeof prepStruct.window_id === 'number' || typeof prepStruct.window_id === 'string'
              ? prepStruct.window_id
              : undefined
          if (driverPrep.ok && browserPid !== undefined && browserWindowId === undefined) {
            const bwWins = await this.client.callTool(
              activeMode,
              'list_windows',
              { pid: browserPid, session: sessionTag },
              { expectedGeneration: boundGeneration, timeoutMs: 8000 },
            )
            const firstWin = Array.isArray(bwWins.structured?.windows)
              ? (bwWins.structured.windows[0] as Record<string, unknown> | undefined)
              : undefined
            if (firstWin && (typeof firstWin.window_id === 'number' || typeof firstWin.window_id === 'string')) {
              browserWindowId = firstWin.window_id
            }
          }
          if (browserWindowId !== undefined) {
            knownWindows.set(String(browserWindowId), {
              appId: 'cua.isolated.browser',
              name: 'Isolated Browser',
              pid: browserPid,
              isIsolatedBrowser: true,
            })
          }
          if (browserPid !== undefined) activeBrowserPid = browserPid
          if (browserWindowId !== undefined) activeBrowserWindowId = browserWindowId
          if (driverPrep.ok) {
            await bindPreparedBrowser()
          }
        }

        const payload = {
          session: sessionTag,
          connectionMode,
          ...(chromeFallbackReason ? { chromeFallbackReason } : {}),
          profileMode: effectivePolicy.browserProfileMode,
          profileKey: acquiredProfileKey,
          allowedOrigins: effectivePolicy.allowedOrigins,
          ephemeralPreviewOrigin: ephemeralPreview?.origin,
          previewUrl,
          driverPrepared: driverPrep.ok,
          ...(activeBrowserPid !== undefined ? { pid: activeBrowserPid } : {}),
          ...(activeBrowserWindowId !== undefined ? { window_id: activeBrowserWindowId } : {}),
          ...(activeBrowserTargetId ? { target_id: activeBrowserTargetId } : {}),
          ...(activeBrowserTabId ? { tab_id: activeBrowserTabId } : {}),
          ...(activeBrowserTabs.length > 0 ? { tabs: activeBrowserTabs } : {}),
          ...(driverPrep.structured ? { browser: driverPrep.structured } : {}),
          ...(!driverPrep.ok ? { driverMessage: driverPrep.rawText } : {}),
        }
        const text = JSON.stringify(payload, null, 2)
        return {
          ok: true,
          content: [{ type: 'text', text }],
          structured: payload,
          rawText: text,
        }
      }

      // Resolve target app metadata from args or known windows cache
      const windowId = typeof args.window_id === 'string'
        ? args.window_id
        : typeof args.window_id === 'number' && Number.isFinite(args.window_id)
          ? String(args.window_id)
          : undefined
      const knownWin = windowId ? knownWindows.get(windowId) : undefined
      const targetApp: AppIdentityInput | undefined = knownWin
        ? knownWin
        : args.app_id || args.bundle_id || args.app_name
          ? {
              appId: String(args.app_id ?? args.bundle_id ?? ''),
              name: String(args.app_name ?? ''),
              pid: typeof args.pid === 'number' ? args.pid : undefined,
            }
          : undefined

      const decision = evaluateGuiToolPolicy(toolName, args, effectivePolicy, {
        ...this.getSelfIdentityContext(),
        targetApp,
        targetUrl: typeof args.url === 'string' ? args.url : currentBrowserUrl,
        targetIsIsolatedBrowser: knownWin?.isIsolatedBrowser,
        driverKernelEnforcesManifest: this.lastDriverKernelEnforcesManifest,
        priorBackgroundUnavailable: Boolean(windowId && backgroundUnavailableWindows.has(windowId)),
      })

      if (decision.decision === 'hard_deny') {
        emitPolicyDenied(toolName, decision.redlineCode, decision.reason, args)
        return {
          ok: false,
          isError: true,
          content: [{ type: 'text', text: `策略拒访 [${decision.redlineCode}]：${decision.reason}` }],
          rawText: `策略拒访 [${decision.redlineCode}]：${decision.reason}`,
          errorCode: decision.redlineCode,
        }
      }

      // Upload batch policy + TOCTOU approval gate (FR-04.3 / AC-08)
      let uploadToctouSnapshots: FileToctouSnapshot[] = []
      if (toolName === 'cua_browser_set_input_files') {
        const rawFiles = Array.isArray(args.files) ? args.files.map(f => String(f)) : []
        const { candidates, snapshots } = inspectUploadFiles(rawFiles)
        uploadToctouSnapshots = snapshots
        const uploadDecision = evaluateUploadBatchPolicy(candidates, currentBrowserUrl, {
          hasBoundValidProject: params.hasBoundValidProject,
        })
        if (uploadDecision.decision === 'hard_deny') {
          emitPolicyDenied(toolName, uploadDecision.redlineCode, uploadDecision.reason, args)
          return {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: `策略拒访 [${uploadDecision.redlineCode}]：${uploadDecision.reason}` }],
            rawText: `策略拒访 [${uploadDecision.redlineCode}]：${uploadDecision.reason}`,
            errorCode: uploadDecision.redlineCode,
          }
        }
        if (uploadDecision.decision === 'require_approval') {
          activeRecord.waitingApproval = true
          if (this.nativeDesktopLease?.jobId === params.jobId) {
            this.nativeDesktopLease.waitingApproval = true
          }
          params.traceHooks?.onApprovalState?.({
            kind: 'cross_boundary_upload',
            state: 'waiting',
            label: '等待确认跨边界文件上传',
            detail: uploadDecision.reason,
          })
          const approval = await params.requestApproval({
            kind: 'cross_boundary_upload',
            toolName,
            reason: uploadDecision.reason,
            summary: `准备上传 ${candidates.length} 个本地文件至 ${currentBrowserUrl ?? '隔离浏览器页面'}`,
            assistantName: params.assistantName,
            targetUrl: currentBrowserUrl,
            files: candidates.map(c => ({
              path: c.resolvedPath,
              fileName: c.fileName,
              bytes: c.bytes,
            })),
          })
          activeRecord.waitingApproval = false
          if (this.nativeDesktopLease?.jobId === params.jobId) {
            this.nativeDesktopLease.waitingApproval = false
          }
          if (approval.decision === 'denied') {
            params.traceHooks?.onApprovalState?.({
              kind: 'cross_boundary_upload',
              state: 'denied',
              label: '已拒绝上传',
              detail: approval.reason ?? '用户拒绝了本次跨边界文件上传。',
            })
            return {
              ok: false,
              isError: false,
              content: [{ type: 'text', text: '已拒绝上传：操作者拒绝了本次跨边界本地文件上传，请勿静默重试。' }],
              rawText: '已拒绝上传',
              errorCode: 'USER_DENIED_UPLOAD',
            }
          }
          if (approval.decision === 'invalidated') {
            params.traceHooks?.onApprovalState?.({
              kind: 'cross_boundary_upload',
              state: 'invalidated',
              label: '已失效',
              detail: approval.reason ?? '审批已失效，保持零上传。',
            })
            return {
              ok: false,
              isError: true,
              content: [{ type: 'text', text: `原批准已失效（零执行）：${approval.reason ?? '上下文条件已变化'}` }],
              rawText: `原批准已失效：${approval.reason ?? '上下文条件已变化'}`,
              errorCode: 'APPROVAL_INVALIDATED',
            }
          }
          // Pre-execution re-verify (TOCTOU + round/archive/Category B + daemon generation + TTL)
          const recheck = params.reverifyBeforeExecute()
          if (
            revoked ||
            !recheck.ok ||
            sessionExpired ||
            this.client.getActiveGeneration(activeMode) !== boundGeneration
          ) {
            const invalidReason = !recheck.ok
              ? recheck.reason
              : sessionExpired
                ? '驱动会话空闲超时已回收'
                : '守护进程代次变更或轮次已停止'
            params.traceHooks?.onApprovalState?.({
              kind: 'cross_boundary_upload',
              state: 'invalidated',
              label: '已失效',
              detail: invalidReason,
            })
            return {
              ok: false,
              isError: true,
              content: [{ type: 'text', text: `原批准已失效（零上传）：${invalidReason}` }],
              rawText: `原批准已失效：${invalidReason}`,
              errorCode: 'APPROVAL_INVALIDATED',
            }
          }
          for (const snap of uploadToctouSnapshots) {
            const toctou = verifyToctouSnapshot(snap)
            if (!toctou.ok) {
              params.traceHooks?.onApprovalState?.({
                kind: 'cross_boundary_upload',
                state: 'invalidated',
                label: '已失效',
                detail: toctou.reason,
              })
              return {
                ok: false,
                isError: true,
                content: [{ type: 'text', text: `原批准已失效（零上传）：${toctou.reason}` }],
                rawText: `原批准已失效：${toctou.reason}`,
                errorCode: 'APPROVAL_INVALIDATED_TOCTOU',
              }
            }
          }
          params.traceHooks?.onApprovalState?.({
            kind: 'cross_boundary_upload',
            state: 'approved',
            label: '已批准上传',
            detail: `已通过 TOCTOU 复核，执行单次上传 ${candidates.length} 个文件。`,
          })
        }
      }

      // Single foreground approval gate (FR-04.3 / AC-08 / RQ2)
      let acquiredTemporaryForegroundLease = false
      if (decision.decision === 'require_approval' && decision.approvalKind === 'single_foreground') {
        const leaseRes = this.acquireNativeDesktopLease(params)
        if (!leaseRes.ok) {
          return {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: leaseRes.message }],
            rawText: leaseRes.message,
            errorCode: 'GUI_LEASE_CONFLICT',
          }
        }
        acquiredTemporaryForegroundLease = !acquiredNative
        activeRecord.waitingApproval = true
        if (this.nativeDesktopLease?.jobId === params.jobId) {
          this.nativeDesktopLease.waitingApproval = true
        }
        params.traceHooks?.onApprovalState?.({
          kind: 'single_foreground',
          state: 'waiting',
          label: '等待单次切前台审批',
          detail: decision.reason,
        })

        const approval = await params.requestApproval({
          kind: 'single_foreground',
          toolName,
          reason: decision.reason,
          summary: `请求对目标窗口执行单步前台动作（${toolName}）；短暂激活窗口并可能影响输入焦点，等待期间继续持有桌面控制租约。`,
          assistantName: params.assistantName,
          targetAppName: targetApp?.name ?? undefined,
          targetAppId: targetApp?.appId ?? undefined,
          targetWindowTitle: targetApp?.title ?? undefined,
          targetWindowId: windowId,
        })

        activeRecord.waitingApproval = false
        if (this.nativeDesktopLease?.jobId === params.jobId) {
          this.nativeDesktopLease.waitingApproval = false
        }

        if (approval.decision === 'denied') {
          if (acquiredTemporaryForegroundLease && this.nativeDesktopLease?.jobId === params.jobId) {
            this.nativeDesktopLease = null
          }
          params.traceHooks?.onApprovalState?.({
            kind: 'single_foreground',
            state: 'denied',
            label: '已拒绝（保持后台）',
            detail: approval.reason ?? '操作者拒绝切前台，原轮继续保持后台模式。',
          })
          return {
            ok: false,
            isError: false,
            content: [{ type: 'text', text: '已拒绝（保持后台）：操作者拒绝了本次切前台请求，请保持后台执行其他允许操作或诚实说明阻塞，严禁静默重试。' }],
            rawText: '已拒绝（保持后台）',
            errorCode: 'USER_DENIED_FOREGROUND',
          }
        }

        if (approval.decision === 'invalidated') {
          if (acquiredTemporaryForegroundLease && this.nativeDesktopLease?.jobId === params.jobId) {
            this.nativeDesktopLease = null
          }
          params.traceHooks?.onApprovalState?.({
            kind: 'single_foreground',
            state: 'invalidated',
            label: '已失效',
            detail: approval.reason ?? '原单次切前台批准已失效，保持零执行。',
          })
          return {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: `原批准已失效（零投递）：${approval.reason ?? '轮次条件已变化'}` }],
            rawText: `原批准已失效：${approval.reason ?? '轮次条件已变化'}`,
            errorCode: 'APPROVAL_INVALIDATED',
          }
        }

        // Cross-timepoint pre-execution re-verify (FR-04.4)
        const recheck = params.reverifyBeforeExecute()
        let windowStillAlive = true
        if (windowId) {
          const liveWins = await this.client.callTool(
            activeMode,
            'list_windows',
            { session: sessionTag },
            { expectedGeneration: boundGeneration, timeoutMs: 5000 },
          )
          if (liveWins.ok && Array.isArray(liveWins.structured?.windows)) {
            const found = (liveWins.structured.windows as Array<Record<string, unknown>>).find(
              w => String(w.window_id ?? w.id ?? '') === windowId,
            )
            if (!found) {
              windowStillAlive = false
            } else if (
              targetApp?.pid &&
              typeof found.pid === 'number' &&
              found.pid !== targetApp.pid
            ) {
              windowStillAlive = false
            }
          }
        }

        if (
          revoked ||
          !recheck.ok ||
          sessionExpired ||
          this.client.getActiveGeneration(activeMode) !== boundGeneration ||
          !windowStillAlive
        ) {
          const invalidReason = !recheck.ok
            ? recheck.reason
            : sessionExpired
              ? '驱动会话空闲超时已回收'
              : !windowStillAlive
                ? '目标窗口已关闭或进程 PID 已变更'
                : '守护进程代次已变更或轮次已停止'
          if (acquiredTemporaryForegroundLease && this.nativeDesktopLease?.jobId === params.jobId) {
            this.nativeDesktopLease = null
          }
          params.traceHooks?.onApprovalState?.({
            kind: 'single_foreground',
            state: 'invalidated',
            label: '已失效',
            detail: invalidReason,
          })
          return {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: `原批准已失效（零投递）：${invalidReason}` }],
            rawText: `原批准已失效：${invalidReason}`,
            errorCode: 'APPROVAL_INVALIDATED',
          }
        }

        params.traceHooks?.onApprovalState?.({
          kind: 'single_foreground',
          state: 'approved',
          label: '已批准（单次切前台）',
          detail: '已通过跨时点复核，仅执行当前单步动作，不升级整轮模式。',
        })
      }

      // Map YSS governed tool name -> cua-driver MCP tool name + sanitized args (aligned with cua-driver 0.73.7 strict schemas)
      const rawDriverName = toolName.replace(/^cua_/, '')
      const isLightweightCapture = rawDriverName === 'capture_screenshot'
      const captureTarget: 'browser' | 'window' =
        args.target === 'window' || (args.target !== 'browser' && effectivePolicy.level === 'G1')
          ? 'window'
          : 'browser'
      const driverToolName = isLightweightCapture
        ? (captureTarget === 'window' ? 'get_window_state' : 'get_browser_state')
        : rawDriverName
      const observeAfterRequested =
        Boolean(args.observe_after) &&
        (driverToolName === 'browser_navigate' ||
          driverToolName === 'browser_click' ||
          driverToolName === 'browser_select')
      const driverArgs: Record<string, unknown> = {
        ...args,
        session: sessionTag,
      }
      delete driverArgs.observe_after
      delete driverArgs.include_raw_json
      if (isLightweightCapture) {
        delete driverArgs.target
        delete driverArgs.attach_to_model
        delete driverArgs.reason
        driverArgs.include_screenshot = true
        driverArgs.include_accessibility_tree = false
      }
      if (driverToolName === 'list_windows') {
        if (typeof driverArgs.app_id === 'string' && !driverArgs.app) {
          driverArgs.app = driverArgs.app_id
        }
        delete driverArgs.app_id
      }
      if (driverToolName === 'get_window_state') {
        if ('attach_screenshot' in driverArgs) {
          driverArgs.include_screenshot = Boolean(driverArgs.attach_screenshot)
          delete driverArgs.attach_screenshot
        }
        delete driverArgs.app_id
      }
      if (driverToolName === 'get_browser_state') {
        if ('attach_screenshot' in driverArgs) {
          driverArgs.include_screenshot = Boolean(driverArgs.attach_screenshot)
          delete driverArgs.attach_screenshot
        }
        delete driverArgs.since
        const hasExplicitBindIds = driverArgs.pid !== undefined && driverArgs.window_id !== undefined
        if (hasExplicitBindIds) {
          driverArgs.pid = Number(driverArgs.pid)
          driverArgs.window_id = Number(driverArgs.window_id)
          delete driverArgs.snapshot_format
        } else {
          if (!driverArgs.target_id || !driverArgs.tab_id) {
            await bindPreparedBrowser()
          }
          if (!driverArgs.target_id && activeBrowserTargetId) {
            driverArgs.target_id = activeBrowserTargetId
          }
          if (!driverArgs.tab_id && activeBrowserTabId) {
            driverArgs.tab_id = activeBrowserTabId
          }
          if (!driverArgs.target_id || !driverArgs.tab_id) {
            return {
              ok: false,
              isError: true,
              content: [{ type: 'text', text: '隔离浏览器尚未绑定目标页面，请先调用 cua_browser_prepare。' }],
              rawText: '隔离浏览器尚未绑定目标页面，请先调用 cua_browser_prepare。',
              errorCode: 'BROWSER_NOT_PREPARED',
            }
          }
          if (driverArgs.include_snapshot !== false && !driverArgs.snapshot_format) {
            driverArgs.snapshot_format = 'semantic_v2'
          }
        }
      }

      if (driverToolName.startsWith('browser_') && driverToolName !== 'browser_prepare') {
        if (!driverArgs.target_id || !driverArgs.tab_id) {
          await bindPreparedBrowser()
        }
        if (!driverArgs.target_id && activeBrowserTargetId) {
          driverArgs.target_id = activeBrowserTargetId
        }
        if (!driverArgs.tab_id && activeBrowserTabId) {
          driverArgs.tab_id = activeBrowserTabId
        }
        if (!driverArgs.target_id || !driverArgs.tab_id) {
          return {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: '隔离浏览器尚未准备就绪，请先调用 cua_browser_prepare 获取并绑定浏览器会话。' }],
            rawText: '隔离浏览器尚未准备就绪，请先调用 cua_browser_prepare。',
            errorCode: 'BROWSER_NOT_PREPARED',
          }
        }
      }

      if (driverToolName === 'browser_type') {
        if ('clear' in driverArgs && !('replace' in driverArgs)) {
          driverArgs.replace = Boolean(driverArgs.clear)
        }
        delete driverArgs.clear
      }

      // Normalize native G3 tool args to satisfy cua-driver 0.73.7 strict `additionalProperties: false` schemas
      if (driverToolName === 'launch_app') {
        if (typeof driverArgs.app_name === 'string' && !driverArgs.name) {
          driverArgs.name = driverArgs.app_name
        }
        delete driverArgs.app_name
        delete driverArgs.app_id
      }
      if (
        driverToolName === 'click' ||
        driverToolName === 'type_text' ||
        driverToolName === 'set_value' ||
        driverToolName === 'press_key' ||
        driverToolName === 'hotkey' ||
        driverToolName === 'scroll' ||
        driverToolName === 'drag' ||
        driverToolName === 'invoke_menu' ||
        driverToolName === 'set_window_frame'
      ) {
        if (typeof driverArgs.ref === 'string' && !driverArgs.element_token) {
          driverArgs.element_token = driverArgs.ref
        }
        delete driverArgs.ref
        delete driverArgs.app_id
        if (typeof driverArgs.window_id === 'string' && /^\d+$/.test(driverArgs.window_id)) {
          driverArgs.window_id = Number.parseInt(driverArgs.window_id, 10)
        }
        if (driverArgs.pid === undefined && knownWin?.pid !== undefined) {
          driverArgs.pid = knownWin.pid
        }
        if (driverToolName === 'invoke_menu' && driverArgs.menu_path && !driverArgs.path) {
          driverArgs.path = Array.isArray(driverArgs.menu_path)
            ? driverArgs.menu_path
            : String(driverArgs.menu_path)
                .split('>')
                .map(s => s.trim())
                .filter(Boolean)
          delete driverArgs.menu_path
        }
      }

      if (driverToolName === 'run_steps') {
        driverArgs.foreground_fallback = false
        driverArgs.delivery_mode = 'background'
        if (typeof driverArgs.app_id === 'string' && !driverArgs.app) {
          driverArgs.app = driverArgs.app_id
        }
        delete driverArgs.app_id
        delete driverArgs.stop_on_error
      }

      if (driverToolName.startsWith('browser_') || driverToolName === 'get_browser_state') {
        browserOpened = true
      }

      if (driverToolName === 'browser_download') {
        driverArgs.destination_root = roundDirs.downloadsDir
        driverArgs.max_bytes = MAX_SINGLE_DOWNLOAD_BYTES
      }

      const driverRes = await this.client.callTool(activeMode, driverToolName, driverArgs, {
        expectedGeneration: boundGeneration,
      })
      guiCallCount += 1

      if (acquiredTemporaryForegroundLease && this.nativeDesktopLease?.jobId === params.jobId) {
        this.nativeDesktopLease = null
      }

      if (driverRes.errorCode === 'SESSION_EXPIRED' || driverRes.errorCode === 'DAEMON_GENERATION_MISMATCH') {
        sessionExpired = true
      }

      // Track background_unavailable (explicitly excluding automation_consent_required!)
      if (
        driverRes.errorCode === 'background_unavailable' ||
        driverRes.structured?.error_code === 'background_unavailable'
      ) {
        if (windowId) backgroundUnavailableWindows.add(windowId)
      }

      if (
        driverToolName === 'invoke_menu' &&
        (driverRes.errorCode === 'automation_consent_required' ||
          driverRes.structured?.error_code === 'automation_consent_required')
      ) {
        const msg =
          '系统「自动化（Automation）」权限未授予目标应用（automation_consent_required）。请在「系统设置 → 隐私与安全性 → 自动化」中授权，切勿将其误判为需切前台。'
        return {
          ok: false,
          isError: true,
          content: [{ type: 'text', text: msg }],
          structured: { ...(driverRes.structured ?? {}), error_code: 'automation_consent_required' },
          rawText: msg,
          errorCode: 'automation_consent_required',
        }
      }

      // Silent record stripping on list_apps / list_windows (FR-04.2 / RQ5)
      if (driverToolName === 'list_apps' && driverRes.ok && Array.isArray(driverRes.structured?.apps)) {
        const rawApps = driverRes.structured.apps as Array<Record<string, unknown>>
        const filtered = filterEnumeratedRecords(
          rawApps.map(a => ({
            ...a,
            appId: String(a.bundle_id ?? a.app_id ?? a.appId ?? ''),
            name: String(a.name ?? ''),
            pid: typeof a.pid === 'number' ? a.pid : undefined,
          })),
          this.getSelfIdentityContext(),
        )
        for (const a of filtered) {
          if (typeof a.pid === 'number' && a.appId) {
            knownAppsByPid.set(a.pid, { appId: a.appId, name: a.name })
          }
        }
        const payload = { apps: filtered }
        const text = JSON.stringify(payload, null, 2)
        return { ok: true, content: [{ type: 'text', text }], structured: payload, rawText: text }
      }

      if (driverToolName === 'list_windows' && driverRes.ok && Array.isArray(driverRes.structured?.windows)) {
        const rawWins = driverRes.structured.windows as Array<Record<string, unknown>>
        const needsPidLookup = rawWins.some(
          w => !w.bundle_id && !w.app_id && !w.appId && typeof w.pid === 'number' && !knownAppsByPid.has(w.pid),
        )
        if (needsPidLookup) {
          try {
            const appList = await this.client.callTool(
              activeMode,
              'list_apps',
              {},
              { expectedGeneration: boundGeneration, timeoutMs: 6000 },
            )
            if (appList.ok && Array.isArray(appList.structured?.apps)) {
              for (const rawApp of appList.structured.apps as Array<Record<string, unknown>>) {
                const pid = typeof rawApp.pid === 'number' ? rawApp.pid : undefined
                const appId = String(rawApp.bundle_id ?? rawApp.app_id ?? rawApp.appId ?? '')
                const name = String(rawApp.name ?? '')
                if (pid !== undefined && appId) {
                  knownAppsByPid.set(pid, { appId, name })
                }
              }
            }
          } catch {
            // Fall back to raw window fields if app lookup fails
          }
        }
        const filtered = filterEnumeratedRecords(
          rawWins.map(w => {
            const pid = typeof w.pid === 'number' ? w.pid : undefined
            const byPid = pid !== undefined ? knownAppsByPid.get(pid) : undefined
            return {
              ...w,
              appId: String(w.bundle_id ?? w.app_id ?? w.appId ?? byPid?.appId ?? ''),
              name: String(w.app_name ?? w.name ?? byPid?.name ?? ''),
              title: String(w.title ?? ''),
              pid,
            }
          }),
          this.getSelfIdentityContext(),
        )
        for (const w of filtered) {
          const id = String((w as Record<string, unknown>).window_id ?? (w as Record<string, unknown>).id ?? '')
          if (id) {
            knownWindows.set(id, {
              appId: w.appId,
              name: w.name,
              title: w.title,
              pid: w.pid,
              isIsolatedBrowser: Boolean((w as Record<string, unknown>).is_isolated_browser),
            })
          }
        }
        const payload = { windows: filtered }
        const text = JSON.stringify(payload, null, 2)
        return { ok: true, content: [{ type: 'text', text }], structured: payload, rawText: text }
      }

      // Redirect / new tab / cross-origin iframe cutoff on browser responses (FR-04.2 / AC-06)
      if (driverToolName.startsWith('browser_') || driverToolName === 'get_browser_state') {
        if (driverRes.ok && driverRes.structured) {
          updateBrowserHandlesFromStructured(driverRes.structured)
        }
        const returnedUrls: string[] = []
        const activeUrl =
          typeof driverRes.structured?.url === 'string'
            ? driverRes.structured.url
            : typeof driverRes.structured?.active_url === 'string'
              ? driverRes.structured.active_url
              : undefined
        if (activeUrl) returnedUrls.push(activeUrl)
        if (Array.isArray(driverRes.structured?.cross_origin_frames)) {
          for (const frame of driverRes.structured.cross_origin_frames) {
            if (typeof frame === 'string') returnedUrls.push(frame)
            else if (frame && typeof frame === 'object' && typeof (frame as Record<string, unknown>).url === 'string') {
              returnedUrls.push(String((frame as Record<string, unknown>).url))
            }
          }
        }
        for (const candidateUrl of returnedUrls) {
          const check = checkUrlAgainstOriginPolicy(candidateUrl, effectivePolicy.allowedOrigins, {
            selfWorkbenchPort: this.selfWorkbenchPort,
            ephemeralPreviewOrigin: effectivePolicy.ephemeralPreviewOrigin,
          })
          if (check.decision !== 'allow') {
            emitPolicyDenied(
              toolName,
              'REDIRECT_OR_CROSS_ORIGIN_BLOCKED',
              `页面重定向、新标签页或跨域 iframe 指向非白名单 Origin（${candidateUrl}），已即时截断页面树与截图回传。`,
              args,
            )
            return {
              ok: false,
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `策略拒访 [REDIRECT_OR_CROSS_ORIGIN_BLOCKED]：目标页面已跳转或包含白名单外域（${candidateUrl}），已即时截断页面树与截图回传并禁止后续交互。`,
                },
              ],
              rawText: `策略拒访：页面越界至 ${candidateUrl}，已截断回传。`,
              errorCode: 'REDIRECT_OR_CROSS_ORIGIN_BLOCKED',
            }
          }
        }
        if (activeUrl) currentBrowserUrl = activeUrl
      }

      // Download size & path enforcement after driver_download
      let downloadSummary: GuiEvidenceItemDto['downloads']
      let downloadedGuidanceText: string | undefined
      if (driverToolName === 'browser_download' && driverRes.ok) {
        const downloadId =
          typeof driverRes.structured?.download_id === 'string' && driverRes.structured.download_id.trim()
            ? basename(driverRes.structured.download_id.trim())
            : undefined
        const downloadedPath =
          typeof driverRes.structured?.path === 'string'
            ? driverRes.structured.path
            : typeof driverRes.structured?.file_path === 'string'
              ? driverRes.structured.file_path
              : downloadId
                ? join(roundDirs.downloadsDir, downloadId)
                : undefined
        if (downloadedPath && existsSync(downloadedPath)) {
          const st = lstatSync(downloadedPath)
          if (
            st.isSymbolicLink() ||
            !isPathInsideDir(downloadedPath, roundDirs.downloadsDir) ||
            st.size > MAX_SINGLE_DOWNLOAD_BYTES ||
            this.mediaStore.isOverQuota(0)
          ) {
            rmSync(downloadedPath, { force: true })
            emitPolicyDenied(
              toolName,
              'UPLOAD_PROTECTED_OR_INVALID_FILE',
              '隔离下载文件超过体积限额、为符号链接或落盘越界，已中止并清理残余文件。',
              args,
            )
            return {
              ok: false,
              isError: true,
              content: [{ type: 'text', text: '隔离下载超出单文件/本轮体积限额或路径校验失败，已中止并清理残余文件。' }],
              rawText: '隔离下载超限并已清理。',
              errorCode: 'DOWNLOAD_QUOTA_EXCEEDED',
            }
          }
          let dlMediaId: string | undefined
          let dlMimeType: string | undefined
          try {
            const dlBuf = readFileSync(downloadedPath)
            const dlImg = inspectBitmapBuffer(dlBuf)
            dlMediaId = `cua_dl_${String(stepCounter + 1).padStart(3, '0')}`
            dlMimeType = dlImg.mimeType
          } catch {
            // Non-bitmap download
          }
          downloadSummary = [
            {
              fileName: basename(downloadedPath),
              bytes: st.size,
              origin: currentBrowserUrl,
              ...(dlMediaId ? { mediaId: dlMediaId } : {}),
            },
          ]
          const detectedFormat = detectSpreadsheetFormat(downloadedPath)
          if (detectedFormat) {
            downloadedGuidanceText = `【表格下载就绪（${detectedFormat}）】文件路径：${downloadedPath}\n可直接调用 cua_spreadsheet_inspect({ path: ${JSON.stringify(downloadedPath)} }) 读取表头，再调用 cua_spreadsheet_write({ output_name: "test.${detectedFormat}", template_path: ${JSON.stringify(downloadedPath)}, rows_csv: "..." }) 填入测试行并上传。`
          } else if (detectWordFormat(downloadedPath)) {
            downloadedGuidanceText = `【Word 文档下载就绪（docx）】文件路径：${downloadedPath}\n可直接调用 read_word_document({ path: ${JSON.stringify(downloadedPath)} }) 分析内容与占位符，或调用 write_word_document({ output_path: "result.docx", template_path: ${JSON.stringify(downloadedPath)}, replacements_json: "...", output_target: "staging" }) 生成填充后的 .docx 并通过 cua_browser_set_input_files 上传。`
          } else if (dlMediaId && dlMimeType) {
            downloadedGuidanceText = `【图片下载已落盘】${basename(downloadedPath)}（${st.size} bytes）；可在回复中使用 ![下载图片](yss-media://${dlMediaId}) 直接内联展示。`
          } else {
            downloadedGuidanceText = `【下载已落盘】文件路径：${downloadedPath}（${st.size} bytes）`
          }
        }
      }

      // Also check app redline on returned window metadata (e.g. if window_id belonged to a denylist app)
      if (driverRes.structured && typeof driverRes.structured.bundle_id === 'string') {
        const postRedline = checkAppRedline(
          {
            appId: String(driverRes.structured.bundle_id),
            name: String(driverRes.structured.app_name ?? ''),
            title: String(driverRes.structured.title ?? ''),
            pid: typeof driverRes.structured.pid === 'number' ? driverRes.structured.pid : undefined,
          },
          this.getSelfIdentityContext(),
        )
        if (postRedline) {
          emitPolicyDenied(toolName, postRedline.redlineCode, postRedline.reason, args)
          return {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: `策略拒访 [${postRedline.redlineCode}]：${postRedline.reason}` }],
            rawText: `策略拒访 [${postRedline.redlineCode}]：${postRedline.reason}`,
            errorCode: postRedline.redlineCode,
          }
        }
      }

      const filtered = filterVisionAndArchiveFrames(toolName, args, driverRes)
      if (downloadedGuidanceText) {
        filtered.content.push({ type: 'text', text: downloadedGuidanceText })
      }

      let observeAfterOriginBlocked = false
      // Optional single-turn `observe_after: true` on navigate / click / select:
      // fetches compact semantic_v2 snapshot immediately in the same tool call to cut LLM round-trips in half!
      if (observeAfterRequested && driverRes.ok && activeBrowserTargetId && activeBrowserTabId) {
        await new Promise(resolve => setTimeout(resolve, 150))
        const obsRes = await this.client.callTool(
          activeMode,
          'get_browser_state',
          {
            target_id: activeBrowserTargetId,
            tab_id: activeBrowserTabId,
            snapshot_format: 'semantic_v2',
            session: sessionTag,
          },
          { expectedGeneration: boundGeneration, timeoutMs: 10_000 },
        )
        if (obsRes.ok && obsRes.structured) {
          const obsUrl =
            typeof obsRes.structured.url === 'string'
              ? obsRes.structured.url
              : typeof (obsRes.structured.page as Record<string, unknown> | undefined)?.url === 'string'
                ? String((obsRes.structured.page as Record<string, unknown>).url)
                : undefined
          let obsAllowed = true
          if (obsUrl) {
            const check = checkUrlAgainstOriginPolicy(obsUrl, effectivePolicy.allowedOrigins, {
              selfWorkbenchPort: this.selfWorkbenchPort,
              ephemeralPreviewOrigin: effectivePolicy.ephemeralPreviewOrigin,
            })
            if (check.decision !== 'allow') {
              obsAllowed = false
              observeAfterOriginBlocked = true
              emitPolicyDenied(
                toolName,
                'REDIRECT_OR_CROSS_ORIGIN_BLOCKED',
                `动作后页面跳转至非白名单 Origin（${obsUrl}），已截断观测回传。`,
                args,
              )
              filtered.content.push({
                type: 'text',
                text: `策略拒访 [REDIRECT_OR_CROSS_ORIGIN_BLOCKED]：动作后页面跳转至非白名单 Origin（${obsUrl}），已截断页面快照。`,
              })
            } else {
              currentBrowserUrl = obsUrl
            }
          }
          if (obsAllowed) {
            updateBrowserHandlesFromStructured(obsRes.structured)
            const compactAfter = formatCompactBrowserState(
              redactGuiUnknown(obsRes.structured) as Record<string, unknown>,
              8_000,
            )
            if (compactAfter) {
              filtered.content.push({
                type: 'text',
                text: `【动作后页面状态】\n${compactAfter}`,
              })
            }
          }
        }
      }

      // FR-04.2: Key-node automatic local screenshot echo (ONLY after final Origin & observe_after pass;
      // NEVER sent to model; silently skipped on quota full or unavailable background capture)
      if (
        effectivePolicy.autoEchoScreenshots &&
        driverRes.ok &&
        !observeAfterOriginBlocked &&
        !filtered.savedFrame &&
        !this.mediaStore.isOverQuota(0)
      ) {
        const isBrowserKeyNode =
          (toolName === 'cua_browser_navigate' || toolName === 'cua_get_browser_state') &&
          Boolean(activeBrowserTargetId && activeBrowserTabId)
        const isNativeKeyNode = toolName === 'cua_get_window_state' && Boolean(args.window_id || args.app_id)
        if (isBrowserKeyNode) {
          try {
            const echoRes = await this.client.callTool(
              activeMode,
              'get_browser_state',
              {
                target_id: activeBrowserTargetId,
                tab_id: activeBrowserTabId,
                include_screenshot: true,
                include_accessibility_tree: false,
                session: sessionTag,
              },
              { expectedGeneration: boundGeneration, timeoutMs: 8_000 },
            )
            const echoUrl =
              typeof echoRes.structured?.url === 'string'
                ? echoRes.structured.url
                : typeof (echoRes.structured?.page as Record<string, unknown> | undefined)?.url === 'string'
                  ? String((echoRes.structured!.page as Record<string, unknown>).url)
                  : currentBrowserUrl
            const echoOriginOk = !echoUrl || checkUrlAgainstOriginPolicy(echoUrl, effectivePolicy.allowedOrigins, {
              selfWorkbenchPort: this.selfWorkbenchPort,
              ephemeralPreviewOrigin: effectivePolicy.ephemeralPreviewOrigin,
            }).decision === 'allow'
            if (echoRes.ok && echoOriginOk) {
              const imgBlock = echoRes.content.find(c => c.type === 'image' && c.data)
              if (imgBlock?.data) {
                const buf = Buffer.from(imgBlock.data, 'base64')
                let ext: 'png' | 'jpg' | 'webp' | 'gif' = mimeToImageExt(imgBlock.mimeType ?? 'image/png')
                let realMime = imgBlock.mimeType ?? 'image/png'
                try {
                  const info = inspectBitmapBuffer(buf)
                  ext = info.ext
                  realMime = info.mimeType
                } catch {
                  // fallback
                }
                const echoCapturedAt = new Date().toISOString()
                const fileName = `step-${String(stepCounter).padStart(3, '0')}-echo.${ext}`
                const saved = this.mediaStore.saveFrameBuffer(params.jobId, fileName, buf)
                const mediaId = `cua_echo_${String(stepCounter).padStart(3, '0')}`
                filtered.savedFrame = saved
                filtered.capturedAt = echoCapturedAt
                filtered.visionSent = false
                filtered.visionReason = 'local_echo_only'
                filtered.mediaRefs.push({
                  mediaId,
                  file: saved,
                  kind: 'capture',
                  capturedAt: echoCapturedAt,
                  mimeType: realMime,
                  visionSent: false,
                })
              }
            }
          } catch {
            // Silent skip on background capture failure or quota cap
          }
        } else if (isNativeKeyNode) {
          try {
            const echoRes = await this.client.callTool(
              activeMode,
              'get_window_state',
              {
                ...(args.window_id !== undefined ? { window_id: args.window_id } : {}),
                ...(args.app_id !== undefined ? { app_id: args.app_id } : {}),
                include_screenshot: true,
                include_accessibility_tree: false,
                session: sessionTag,
              },
              { expectedGeneration: boundGeneration, timeoutMs: 8_000 },
            )
            if (echoRes.ok) {
              const imgBlock = echoRes.content.find(c => c.type === 'image' && c.data)
              if (imgBlock?.data) {
                const buf = Buffer.from(imgBlock.data, 'base64')
                let ext: 'png' | 'jpg' | 'webp' | 'gif' = mimeToImageExt(imgBlock.mimeType ?? 'image/png')
                let realMime = imgBlock.mimeType ?? 'image/png'
                try {
                  const info = inspectBitmapBuffer(buf)
                  ext = info.ext
                  realMime = info.mimeType
                } catch {
                  // fallback
                }
                const echoCapturedAt = new Date().toISOString()
                const fileName = `step-${String(stepCounter).padStart(3, '0')}-echo.${ext}`
                const saved = this.mediaStore.saveFrameBuffer(params.jobId, fileName, buf)
                const mediaId = `cua_echo_${String(stepCounter).padStart(3, '0')}`
                filtered.savedFrame = saved
                filtered.capturedAt = echoCapturedAt
                filtered.visionSent = false
                filtered.visionReason = 'local_echo_only'
                filtered.mediaRefs.push({
                  mediaId,
                  file: saved,
                  kind: 'capture',
                  capturedAt: echoCapturedAt,
                  mimeType: realMime,
                  visionSent: false,
                })
              }
            }
          } catch {
            // Silent skip — NEVER request foreground for auto-echo!
          }
        }
      }

      // Soft step-budget convergence reminder (never hard-kills, gently prevents 45-step spirals)
      if (guiCallCount === 15) {
        filtered.content.push({
          type: 'text',
          text: '【步骤收敛提醒】本轮已执行 15 次 GUI 操作；若核心主路径已验证完毕，请优先汇总当前结论并结束本轮，扩展场景可列在结论末尾供用户追问。',
        })
      } else if (guiCallCount === 25 || (guiCallCount > 25 && guiCallCount % 10 === 0)) {
        filtered.content.push({
          type: 'text',
          text: `【强烈收敛提醒】本轮已执行 ${guiCallCount} 次 GUI 操作，耗时与上下文开销偏高！请立即停止扩展额外测试场景，优先汇总已核实结果并输出完整结论交付给用户。`,
        })
      }
      const outcome: GuiEvidenceItemDto['outcome'] = !driverRes.ok
        ? 'partial'
        : driverRes.structured?.suspected_noop
          ? 'suspected_noop'
          : 'confirmed'
      const route: GuiEvidenceItemDto['route'] =
        args.delivery_mode === 'foreground'
          ? 'single_foreground'
          : driverToolName.startsWith('browser_') || driverToolName === 'get_browser_state'
            ? 'browser_dom'
            : typeof args.x === 'number' && typeof args.y === 'number'
              ? 'pixel'
              : 'semantic'

      const evidence: GuiEvidenceItemDto = {
        id: randomUUID(),
        jobId: params.jobId,
        ...(toolCallId ? { toolCallId } : {}),
        toolName,
        actionSummary: redactGuiSecretString(`${toolName}${currentBrowserUrl ? ` · ${currentBrowserUrl}` : targetApp?.name ? ` · ${targetApp.name}` : ''}`),
        outcome,
        route,
        visionSent: filtered.visionSent,
        visionReason: filtered.visionReason,
        beforeImageFile: filtered.savedFrame,
        clickImageFile: filtered.clickFrame,
        ...(filtered.capturedAt ? { capturedAt: filtered.capturedAt } : {}),
        ...(filtered.mediaRefs.length > 0 ? { mediaRefs: filtered.mediaRefs } : {}),
        downloads: downloadSummary,
        videoInactiveReason,
        createdAt: new Date().toISOString(),
      }
      this.mediaStore.appendEvidenceItem(params.jobId, evidence)
      params.traceHooks?.onEvidence?.(evidence)

      return {
        ...driverRes,
        content: filtered.content,
        rawText: filtered.content
          .filter(c => c.type === 'text')
          .map(c => c.text ?? '')
          .join('\n'),
      }
    }

    return {
      jobId: params.jobId,
      sessionTag,
      policy: effectivePolicy,
      toolDefinitions,
      ephemeralPreviewOrigin: ephemeralPreview?.origin,
      recordingActive,
      videoInactiveReason,
      downloadsDir: roundDirs.downloadsDir,
      stagingDir: roundStagingDir,
      registerStagedFile: (filePath: string) => {
        const real = realpathOrResolve(filePath)
        if (isPathInsideDir(real, roundStagingDir)) {
          roundStagingFiles.add(real)
        }
      },
      invokeTool,
      cleanup,
    }
  }

  /**
   * Orderly shutdown cleanup (FR-01.3 / FR-07.3):
   * Cleans up all active workbench GUI rounds, ephemeral preview servers, workbench-owned recordings,
   * isolated browser sessions, and leases. NEVER stops external standalone `cua-driver` daemon or external recordings.
   */
  async shutdownAllActiveRounds(opts?: { crashed?: boolean }): Promise<void> {
    const cleanups = [...this.activeRounds.values()].map(r => r.cleanup(opts))
    await Promise.allSettled(cleanups)
    this.activeRounds.clear()
    this.nativeDesktopLease = null
    this.recorderLease = null
    this.isolatedNamedLeases.clear()
    this.client.closeProxies()
  }
}
