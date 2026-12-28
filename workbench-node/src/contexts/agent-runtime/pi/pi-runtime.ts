import { buildPiEditExtensionSource } from './pi-edit-extension.js'
import { magpieRetryHook } from './magpie-retry.js'
import { PiModelFailure, piAuthRejected, piModelFailure, piReauthMessage } from './pi-model-failure.js'
import { hostProcess } from '../shared/host-process.js'
import { homeSearchSummary, toolValidationFailure } from '../shared/tool-diagnostics.js'
import { piCompactionStatus } from '../shared/compaction.js'
import { extractPiToolErrorDetail } from './pi-tool-error-detail.js'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { realpathChecked } from '../../../kernel/paths.js'
import { DSH_SANDBOX_EXEC_PATH } from '../shared/constants.js'
import type { EditServerHandle } from '../shared/edit-server.js'
import { StderrRingBuffer } from '../shared/stderr-ring-buffer.js'
import { readLocal } from '../../../kernel/paths.js'
import { channelConfigDirs, statTag, cleanPiEnvironment, clearPiLoginCache, resolvePiLaunch, type PiLaunch, type PiLaunchSource } from './pi-environment.js'
import { isPiVersionCompatible, piVersionCompatibilityReason } from './pi-catalog.js'
import { registerPiSteerChannel } from './pi-steer-channel.js'
import {
  classifyPiToolSource,
  preparePiRunConfigDir,
  readSharedPiSettings,
  resolveTurnExtensionPlan,
} from './pi-extensions-resolver.js'
import type { AgentExtensionPolicy, AgentSandboxMode, PiRuntimeSourceKind } from '../types.js'
import { opaqueId, sha256, WorkbenchError } from '../../../protocol.js'

const execFileAsync = promisify(execFile)

const PI_CACHE_TTL_MS = 20_000
const PI_SETTINGS_LIMIT = 1024 * 1024
const RPC_BASE_ARGS_NO_MCP = [
  '--mode',
  'rpc',
  '--offline',
  '--no-builtin-tools',
  '--no-extensions',
  '--no-approve',
  '--no-prompt-templates',
  '--no-context-files',
  '--no-themes',
  '--no-skills',
]
const RPC_BASE_ARGS = [...RPC_BASE_ARGS_NO_MCP, '--no-mcp']
const WORKBENCH_BRIDGE_TOOLS: ReadonlySet<string> = new Set([
  'run_subagent',
  'list_files',
  'search_files', 'retrieve', 'record_progress',
  'read',
  'edit',
  'write',
  'ask_bot_question',
  'update_plan',
  'ask_structured_input',
  'inspect_bot_setup',
  'propose_bot_setup',
  'home_workspace',
  'run_verifier',
  'search_memory_and_history',
  'read_project_wiki',
  'read_skill', 'git_status', 'git_diff', 'git_commit', 'git_push',
  'read_word_document', 'write_word_document', 'ocr_health', 'ocr_delegate_preview', 'ocr_delegate_rule', 'ocr_git_diff', 'ocr_review',
])
const CONTEXT_PLUGIN_TOOLS = new Set([
  'compress', 'decompress', 'search_context', 'acp_retrieve', 'acp_cache', 'acp_status', 'acp_read_original_image',
])
const FIRE_AND_FORGET_UI_METHODS: ReadonlySet<string> = new Set([
  'notify',
  'setStatus',
  'setWidget',
  'setTitle',
  'set_editor_text',
])

const PI_TOOL_SECRET_KEY_RE = /key|token|secret|password|passwd|auth|cookie|credential|private/i
const PI_TOOL_SKIP_VALUE_KEYS = new Set(['content', 'code', 'oldText', 'newText', 'patch', 'diff', 'draftContent'])
const PI_TOOL_PREFERRED_KEYS = ['action', 'command', 'cmd', 'query', 'path', 'file', 'filePath', 'dir', 'url', 'symbol', 'name', 'tool', 'server', 'method', 'title', 'target', 'scope', 'id']
const HOME_WORKSPACE_ACTION_LABELS: Readonly<Record<string, string>> = {
  select: '选择仓',
  list: '列目录',
  read: '读文件',
  edit: '编辑文件',
  write: '写文件',
  run: '运行命令',
  stop: '停止服务',
  spec_list: '查 Spec 清单',
  spec_request: '读 Spec 详情',
}

function truncateInline(value: string, maxLen = 140): string {
  const compact = value.replace(/\s+/g, ' ').trim()
  if (compact.length <= maxLen) return compact
  return `${compact.slice(0, maxLen - 1)}…`
}

function summarizePiToolCall(op: string, rawArgs: unknown): { displayPath?: string, message?: string, projectLabel?: string } {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return {}
  const args = rawArgs as Record<string, unknown>
  const str = (key: string): string => {
    const val = args[key]
    return typeof val === 'string' && val.trim() ? val.trim() : ''
  }

  if (op === 'channel_home') {
    const action = str('action')
    if (!['select', 'list', 'search', 'read', 'run', 'edit', 'write'].includes(action)) return {}
    const project = str('project')
    const path = str('path')
    return {
      message: action,
      ...(/^[\p{L}\p{N}._ -]{1,128}$/u.test(project) ? { projectLabel: project } : {}),
      ...(path && !/^(?:[/\\~]|[a-z]:)|(?:^|[/\\])\.\.(?:[/\\]|$)/i.test(path)
        ? { displayPath: truncateInline(path, 320) } : {}),
    }
  }

  if (op === 'home_workspace') {
    const search = homeSearchSummary(args)
    if (search) return { message: search }
    const action = str('action')
    const actionLabel = HOME_WORKSPACE_ACTION_LABELS[action] ?? action
    const project = str('project')
    const path = str('path')
    const specId = str('specId')
    const query = str('query')
    const argv = Array.isArray(args.argv)
      ? args.argv.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).join(' ')
      : ''
    const detail = path || (specId ? `spec:${specId}` : '') || (query ? `"${truncateInline(query, 60)}"` : '') || (argv ? truncateInline(argv, 80) : '')
    const parts = [actionLabel, project, detail].filter(Boolean)
    return parts.length ? { message: truncateInline(parts.join(' · '), 160) } : {}
  }

  if (op === 'retrieve' || op === 'record_progress' || op === 'search_files' || CONTEXT_PLUGIN_TOOLS.has(op)) return {}

  if (op === 'read' || op === 'edit' || op === 'write') {
    const p = str('path') || str('file_path') || str('filePath')
    return p ? { displayPath: truncateInline(p, 160) } : {}
  }

  if (op === 'list_files' || op === 'ls') {
    const dir = str('dir') || str('path') || '.'
    return { displayPath: truncateInline(dir, 160) }
  }

  if (op === 'grep' || op === 'find' || op === 'glob') {
    const pattern = str('pattern') || str('query')
    const path = str('path') || str('dir')
    const parts = [pattern ? `"${truncateInline(pattern, 60)}"` : '', path].filter(Boolean)
    return parts.length ? { message: truncateInline(parts.join(' · '), 160) } : {}
  }

  if (op === 'bash' || op === 'command') {
    const cmd = str('command') || str('cmd')
    return cmd ? { message: truncateInline(cmd, 140) } : {}
  }

  if (op === 'read_skill') {
    const skillId = str('skillId') || str('name')
    return skillId ? { message: truncateInline([skillId, str('reference')].filter(Boolean).join('/'), 160) } : {}
  }

  if (op === 'read_project_wiki') {
    const parts = [str('action'), str('target'), str('path') || (str('query') ? `"${truncateInline(str('query'), 60)}"` : '')].filter(Boolean)
    return parts.length ? { message: truncateInline(parts.join(' · '), 160) } : {}
  }

  if (op === 'search_memory_and_history') {
    const parts = [str('scope'), str('query') ? `"${truncateInline(str('query'), 80)}"` : ''].filter(Boolean)
    return parts.length ? { message: truncateInline(parts.join(' · '), 160) } : {}
  }

  if (op === 'inspect_bot_setup') {
    const parts = [str('scope'), str('name') || str('id')].filter(Boolean)
    return parts.length ? { message: truncateInline(parts.join(' · '), 140) } : {}
  }

  if (op.startsWith('cua_')) {
    const labelMap: Record<string, string> = {
      cua_list_apps: '枚举运行应用',
      cua_list_windows: '枚举可见窗口',
      cua_get_window_state: '观测原生窗口',
      cua_capture_screenshot: '轻量截屏',
      cua_verify_state: '断言原生控件',
      cua_launch_app: '启动白名单应用',
      cua_click: '点击原生控件',
      cua_type_text: '输入文本',
      cua_set_value: '语义设值',
      cua_press_key: '发送按键',
      cua_hotkey: '发送快捷键',
      cua_scroll: '滚动窗口',
      cua_drag: '拖拽元素',
      cua_invoke_menu: '调用应用菜单',
      cua_set_window_frame: '调整窗口区域',
      cua_run_steps: '批量操作',
      cua_run_script: '执行原生脚本',
      cua_browser_prepare: '准备隔离浏览器',
      cua_get_browser_state: '观测隔离页面',
      cua_browser_navigate: '隔离浏览器导航',
      cua_browser_run_steps: '核验浏览器场景',
      cua_browser_click: '页面类型化点击',
      cua_browser_type: '页面类型化输入',
      cua_browser_select: '页面下拉选择',
      cua_browser_pointer: '页面指针交互',
      cua_browser_dialog: '处理页面弹窗',
      cua_browser_set_input_files: '上传本地文件',
      cua_browser_download: '受控隔离下载',
      cua_get_guide: '查阅受控 GUI 指引',
    }
    const baseLabel = labelMap[op] ?? op
    const target = str('url') || str('app_name') || str('app_id') || str('bundle_id') || str('window_id') || str('topic')
    const stepsCount = op === 'cua_run_steps' && Array.isArray(args.steps) ? `${args.steps.length} 步` : ''
    const parts = [baseLabel, stepsCount, target].filter(Boolean)
    return { message: truncateInline(parts.join(' · '), 160) }
  }

  if (op === 'propose_bot_setup') {
    const summary = str('summary')
    return summary ? { message: truncateInline(summary, 140) } : {}
  }

  if (op === 'ask_bot_question') {
    const prompt = str('prompt')
    return prompt ? { message: truncateInline(prompt, 120) } : {}
  }

  if (op === 'ask_structured_input') {
    const parts = [str('cardType'), str('title')].filter(Boolean)
    return parts.length ? { message: truncateInline(parts.join(' · '), 140) } : {}
  }

  if (op === 'update_plan') {
    const steps = Array.isArray(args.steps) ? args.steps : []
    return steps.length ? { message: `${steps.length} 项步骤` } : {}
  }

  if (op === 'run_verifier') {
    const parts = [str('verifierId'), str('target')].filter(Boolean)
    return parts.length ? { message: truncateInline(parts.join(' · '), 140) } : {}
  }

  if (op === 'web_search') {
    const queries = Array.isArray(args.queries)
      ? args.queries.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).slice(0, 2).join(' / ')
      : str('query')
    return queries ? { message: truncateInline(queries, 140) } : {}
  }

  if (op === 'fetch_content' || op === 'fetch') {
    const url = str('url') || (Array.isArray(args.urls) && typeof args.urls[0] === 'string' ? args.urls[0].trim() : '')
    return url ? { message: truncateInline(url, 140) } : {}
  }

  if (op === 'get_search_content') {
    const id = str('responseId') || str('query')
    return id ? { message: truncateInline(id, 120) } : {}
  }

  if (op === 'subagent') {
    const parts = [str('agent') || str('role'), str('task') || str('prompt')].filter(Boolean)
    return parts.length ? { message: truncateInline(parts.join(' · '), 140) } : {}
  }

  const orderedKeys = [
    ...PI_TOOL_PREFERRED_KEYS.filter(key => Object.hasOwn(args, key)),
    ...Object.keys(args).filter(key => !PI_TOOL_PREFERRED_KEYS.includes(key)),
  ]
  const snippets: string[] = []
  for (const key of orderedKeys) {
    if (snippets.length >= 2) break
    if (PI_TOOL_SECRET_KEY_RE.test(key) || PI_TOOL_SKIP_VALUE_KEYS.has(key)) continue
    const val = args[key]
    if (typeof val === 'string') {
      const cleaned = val.trim()
      if (!cleaned || cleaned.length > 200) continue
      snippets.push(snippets.length === 0 && PI_TOOL_PREFERRED_KEYS.includes(key) ? truncateInline(cleaned, 90) : `${key}=${truncateInline(cleaned, 60)}`)
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      snippets.push(`${key}=${String(val)}`)
    }
  }
  return snippets.length ? { message: truncateInline(snippets.join(' · '), 140) } : {}
}

function extractPiToolError(rawResult: unknown): string | undefined {
  if (!rawResult || typeof rawResult !== 'object') return undefined
  const res = rawResult as { content?: unknown, error?: unknown, message?: unknown }
  const parseText = (raw: string): string | undefined => {
    const trimmed = raw.trim()
    if (!trimmed) return undefined
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const obj = JSON.parse(trimmed) as Record<string, unknown>
        if (typeof obj.reason === 'string' && obj.reason.trim()) return truncateInline(obj.reason, 200)
        if (typeof obj.error === 'string' && obj.error.trim()) return truncateInline(obj.error, 200)
        if (typeof obj.message === 'string' && obj.message.trim()) return truncateInline(obj.message, 200)
        const code = typeof obj.code === 'number' ? obj.code : null
        const output = typeof obj.output === 'string' ? obj.output : ''
        const meaningfulLine = output
          .split(/\r?\n/)
          .map(line => line.trim())
          .find(line => line.length > 0 && !line.startsWith('--') && !line.startsWith('-['))
        if (code !== null && code !== 0) {
          return meaningfulLine
            ? truncateInline(`退出码 ${code}：${meaningfulLine}`, 200)
            : `命令退出码 ${code}`
        }
        if (meaningfulLine) return truncateInline(meaningfulLine, 200)
      } catch {
        // Fall through to plain line extraction.
      }
    }
    const line = trimmed
      .split(/\r?\n/)
      .map(item => item.trim())
      .find(item => item.length > 0 && item !== '{' && item !== '}')
    return line ? truncateInline(line, 200) : undefined
  }
  if (Array.isArray(res.content)) {
    for (const part of res.content) {
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        const line = parseText((part as { text: string }).text)
        if (line) return line
      }
    }
  }
  if (typeof res.error === 'string') return parseText(res.error)
  if (typeof res.message === 'string') return parseText(res.message)
  return undefined
}

export interface PiModelSpec {
  provider: string
  id: string
  displayName?: string
  reasoning?: boolean
  input?: Array<'text' | 'image'>
  vision?: 'supported' | 'text_only' | 'unknown'
  contextWindow?: number
  inputLimits?: {
    maxRequestBytes?: number
    images?: {
      maxPerMessage?: number
      maxPerRequest?: number
      resize?: {
        maxDimension?: number
        maxBytes?: number
      }
    }
  }
}

export interface RuntimeCapability {
  state: 'available' | 'blocked' | 'unsupported'
  reason: string | null
  reasonCode?: string | null
  isolation: 'piTools' | 'offline' | 'none'
}

export interface PiRuntimeStatus {
  identity: string | null
  available: boolean
  capabilities: {
    pi: RuntimeCapability
    sandbox: RuntimeCapability
    hostCommands: RuntimeCapability
  }
  hostCommandsSupported: boolean
  hostCommandsReady: boolean
  hostCommandsMessage: string | null
  sandboxReady: boolean
  sandboxMessage: string | null
  version: string | null
  versionCompatible: boolean
  source: PiRuntimeSourceKind
  executable: string | null
  nodeExecutable: string | null
  configDir: string | null
  model: { provider: string, id: string } | null
  defaultModelConfirmed?: boolean
  thinkingLevels: string[]
  thinkingLevel: string | null
  contextWindow: number | null
  credentialsReady: boolean | null
  imagesBlocked?: boolean
  issue: string | null
  message: string | null
}

export interface PiProbeResult {
  status: PiRuntimeStatus
  models: PiModelSpec[]
  runtimeIdentity: string | null
}

type LocalPiModel = PiModelSpec & { loopbackOrigin: string | null }
type LocalPiProbe = Omit<PiProbeResult, 'models'> & { launch: PiLaunch | null, models: LocalPiModel[] }
type PiProbeOptions = { force?: boolean, selectedModel?: { provider: string, id: string } | null }

export interface PiPromptOptions {
  reviewSchema?: Record<string,unknown>
  dataDir: string
  runId: string
  contextControl?: boolean
  attemptId?: number
  privateCwd: string
  workingDir?: string | null
  sessionsDir?: string
  sessionFile?: string | null
  prompt: string
  images?: ReadonlyArray<{ readonly type: 'image', readonly data: string, readonly mimeType: string }>
  model?: { provider: string, id: string } | null
  thinkingLevel?: string | null
  readOnly?: boolean
  sandboxMode?: AgentSandboxMode
  extensionPolicy?: AgentExtensionPolicy
  extensionSkipReason?: string | null
  hasProjectCheckout?: boolean
  editServer?: EditServerHandle
  signal?: AbortSignal
  onConfiguration?: (config: {
    host: 'pi'
    provider: string
    model: string
    version: string
    thinkingLevel: string | null
    readOnly: boolean
    sandboxMode?: AgentSandboxMode
    extensionPolicy?: AgentExtensionPolicy
    runtimeIdentity: string
  }) => Promise<void> | void
  onText?: (chunk: string) => void
  onEvent?: (kind: string, payload: Record<string, unknown>) => Promise<void> | void
  onProcessSpawned?: (info: { pid: number, pgid: number }) => void
  onProcessExited?: (closed?: boolean) => void
}

export interface PiPromptResult {
  sessionId: string
  sessionFile: string | null
  text: string
  stopReason: string
  model: { provider: string, id: string }
  thinkingLevel: string | null
  tokensUsed: number | null
  outputTokens?: number | null
  /** FR-03.1: Latest single-call context occupancy tokens & actual selected model context window (never cumulative!). */
  latestContextUsed?: number | null
  latestContextSize?: number | null
  /** FR-02.1: True if Pi unexpectedly emitted a compaction event -> caller must cold-rebuild baseline. */
  hostCompacted?: boolean
  stderrTail: string
}

function readSettingsDefaultModel(configDir: string): {
  model: { provider: string, id: string } | null
  thinkingLevel: string | null
  imagesBlocked: boolean
} {
  try {
    const raw = readLocal(join(configDir, 'settings.json'), PI_SETTINGS_LIMIT).toString('utf8')
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const provider = typeof parsed.defaultProvider === 'string' ? parsed.defaultProvider.trim() : ''
    const id = typeof parsed.defaultModel === 'string' ? parsed.defaultModel.trim() : ''
    const thinkingLevel =
      typeof parsed.defaultThinkingLevel === 'string' ? parsed.defaultThinkingLevel.trim() : null
    const imagesBlocked = Boolean(
      parsed.images && typeof parsed.images === 'object' && (parsed.images as Record<string, unknown>).blockImages === true,
    )
    return {
      model: provider && id ? { provider, id } : null,
      thinkingLevel,
      imagesBlocked,
    }
  } catch {
    return { model: null, thinkingLevel: null, imagesBlocked: false }
  }
}

function runPiRpcCall<T = Record<string, unknown>>(
  launch: PiLaunch,
  cwd: string,
  commands: Array<Record<string, unknown>>,
  timeoutMs = 10_000,
): Promise<T[]> {
  return new Promise((resolveAll, rejectAll) => {
    const stderrRing = new StderrRingBuffer()
    const child = spawn(launch.command, [...launch.args, ...RPC_BASE_ARGS, '--no-session'], {
      cwd,
      env: cleanPiEnvironment(launch),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let buf = ''
    const responses = new Map<string, T>()
    const expectedIds = commands.map(c => String(c.id))
    let settled = false

    const finish = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (child.exitCode === null) child.kill('SIGTERM')
      if (err) rejectAll(err)
      else resolveAll(expectedIds.map(id => responses.get(id)!))
    }

    const timer = setTimeout(() => {
      const tail = stderrRing.snapshot()
      finish(new WorkbenchError('TIMEOUT', `Pi RPC 探测超时${tail ? `\n${tail}` : ''}`, 504))
    }, timeoutMs)

    child.stderr?.on('data', (c: Buffer) => stderrRing.append(c))
    child.on('error', err => finish(err))
    child.on('exit', (code) => {
      if (!settled) {
        const tail = stderrRing.snapshot()
        finish(new WorkbenchError('NOT_READY', `Pi RPC 提前退出（code=${code ?? 'null'}）${tail ? `\n${tail}` : ''}`, 503))
      }
    })
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      buf += chunk
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(line) as Record<string, unknown>
        } catch {
          continue
        }
        if (msg.type === 'response' && typeof msg.id === 'string' && expectedIds.includes(msg.id)) {
          if (msg.success !== true) {
            finish(new WorkbenchError('NOT_READY', String(msg.error ?? 'Pi RPC 返回失败'), 503))
            return
          }
          responses.set(msg.id, (msg.data ?? {}) as T)
          if (responses.size === expectedIds.length) finish()
        }
      }
    })

    for (const cmd of commands) {
      child.stdin?.write(JSON.stringify(cmd) + '\n')
    }
  })
}

function piLoopbackOrigin(baseUrl: unknown): string | null {
  if (typeof baseUrl !== 'string') return null
  const url = URL.parse(baseUrl)
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || url.port === '0') return null
  if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1' && url.hostname !== '[::1]') return null
  return url.origin
}

async function checkPiCredentials(launch: PiLaunch, provider: string, options: { refresh?: boolean, signal?: AbortSignal } = {}): Promise<{
  ready: boolean
  issue: string | null
  message: string | null
}> {
  try {
    const args = [...launch.args, 'auth', 'check', '--provider', provider, '--json']
    if (!options.refresh) args.push('--no-refresh')
    const stdout = await execFileAsync(
      launch.command, args,
      { cwd: tmpdir(), env: cleanPiEnvironment(launch), timeout: options.refresh ? 15_000 : 6_000, signal: options.signal },
    ).then(result => result.stdout, (cause: unknown) => {
      const result = cause as { code?: unknown, stdout?: unknown, stderr?: unknown }
      if ((result.code === 1 || result.code === 2) && typeof result.stdout === 'string' && result.stdout.trim()) return result.stdout
      if (piAuthRejected(result.stderr)) return '{"status":"invalid","reason":"invalid_grant"}'
      throw cause
    })
    const parsed = JSON.parse(stdout.trim()) as { status?: string, reason?: string }
    if (parsed.status === 'ready') return { ready: true, issue: null, message: null }
    if (parsed.reason === 'provider_not_found') {
      return { ready: false, issue: 'modelUnavailable', message: `本机 Pi 中未找到模型提供方 ${provider}。` }
    }
    if (parsed.status === 'invalid' || piAuthRejected(parsed.reason)) {
      return { ready: false, issue: 'authFailed', message: piReauthMessage }
    }
    return {
      ready: false,
      issue: 'credentials',
      message: `Pi 未找到 ${provider} 的有效凭证，请先在本机 Pi 中登录或配置 API Key。`,
    }
  } catch {
    return { ready: false, issue: 'credentials', message: '暂时无法核对 Pi 凭证，请在 Pi 中检查登录和连接后重试。' }
  }
}

interface PiCacheEntry {
  key: string
  expiresAt: number
  result: LocalPiProbe
}

let piCache: PiCacheEntry | null = null
const piInFlight = new Map<string, Promise<LocalPiProbe>>()

export function clearPiProbeCache(): void {
  piCache = null
  clearPiLoginCache()
}

async function runFreshPiProbe(dataDir: string, launch: PiLaunch | null, discoveryError: string | null): Promise<LocalPiProbe> {
  const hostCommandsSupported = process.platform === 'darwin' || process.platform === 'linux'
  let hostCommandsReady = false
  let hostCommandsMessage: string | null = null
  if (hostCommandsSupported) {
    try {
      await execFileAsync('/bin/bash', ['--noprofile', '--norc', '-c', ':'], { timeout: 4_000 })
      hostCommandsReady = true
    } catch {
      hostCommandsMessage = '无法启动 /bin/bash。'
    }
  }

  let sandboxReady = false
  let sandboxMessage: string | null = null
  if (process.platform === 'darwin') {
    sandboxReady = existsSync(DSH_SANDBOX_EXEC_PATH)
    if (!sandboxReady) sandboxMessage = '缺少 macOS sandbox-exec。'
  } else {
    sandboxMessage = '当前仅在 macOS 提供 Seatbelt 隔离。'
  }

  if (!launch) {
    return unavailablePiProbe(
      discoveryError ?? '无法定位本机 Pi。', 'executable',
      hostCommandsSupported, hostCommandsReady, hostCommandsMessage, sandboxReady, sandboxMessage,
    )
  }
  const { executable, configDir } = launch
  let version: string
  try {
    const { stdout } = await execFileAsync(launch.command, [...launch.args, '--version'], {
      cwd: tmpdir(),
      env: cleanPiEnvironment(launch),
      timeout: 8_000,
    })
    version = stdout.trim().replace(/^v/, '')
    if (!version) throw new Error('空版本号')
  } catch {
    return unavailablePiProbe(
      '已找到 Pi，但无法启动或读取版本。请核对该 Pi 安装及其 Node.js 运行环境后重新检测。',
      'executable',
      hostCommandsSupported,
      hostCommandsReady,
      hostCommandsMessage,
      sandboxReady,
      sandboxMessage,
      launch,
    )
  }

  const versionCompatible = isPiVersionCompatible(version)
  if (!versionCompatible) {
    return unavailablePiProbe(
      piVersionCompatibilityReason(version) ?? `Pi 版本 ${version} 不受当前工作台支持。`,
      'versionIncompatible',
      hostCommandsSupported,
      hostCommandsReady,
      hostCommandsMessage,
      sandboxReady,
      sandboxMessage,
      launch,
      version,
    )
  }

  const tempCwd = mkdtempSync(join(tmpdir(), 'yss-pi-probe-'))
  try {
    const [availRes, stateRes] = await runPiRpcCall<Record<string, unknown>>(
      launch,
      tempCwd,
      [
        { type: 'get_available_models', id: 'models' },
        { type: 'get_state', id: 'state' },
      ],
      10_000,
    )
    const rawModels = Array.isArray(availRes.models) ? availRes.models : []
    const models: LocalPiModel[] = []
    for (const m of rawModels) {
      if (!m || typeof m !== 'object') continue
      const row = m as Record<string, unknown>
      if (typeof row.provider === 'string' && typeof row.id === 'string') {
        const rawInput = Array.isArray(row.input)
          ? row.input.filter((item): item is 'text' | 'image' => item === 'text' || item === 'image')
          : null
        const vision: 'supported' | 'text_only' | 'unknown' = rawInput && rawInput.length > 0
          ? (rawInput.includes('image') ? 'supported' : 'text_only')
          : 'unknown'
        const rawLimits = row.inputLimits && typeof row.inputLimits === 'object'
          ? (row.inputLimits as Record<string, unknown>)
          : null
        const rawImgLimits = rawLimits?.images && typeof rawLimits.images === 'object'
          ? (rawLimits.images as Record<string, unknown>)
          : null
        const rawResize = rawImgLimits?.resize && typeof rawImgLimits.resize === 'object'
          ? (rawImgLimits.resize as Record<string, unknown>)
          : null
        const inputLimits = rawLimits
          ? {
              ...(typeof rawLimits.maxRequestBytes === 'number' && Number.isFinite(rawLimits.maxRequestBytes)
                ? { maxRequestBytes: rawLimits.maxRequestBytes }
                : {}),
              ...(rawImgLimits
                ? {
                    images: {
                      ...(typeof rawImgLimits.maxPerMessage === 'number' && Number.isFinite(rawImgLimits.maxPerMessage)
                        ? { maxPerMessage: rawImgLimits.maxPerMessage }
                        : {}),
                      ...(typeof rawImgLimits.maxPerRequest === 'number' && Number.isFinite(rawImgLimits.maxPerRequest)
                        ? { maxPerRequest: rawImgLimits.maxPerRequest }
                        : {}),
                      ...(rawResize
                        ? {
                            resize: {
                              ...(typeof rawResize.maxDimension === 'number' && Number.isFinite(rawResize.maxDimension)
                                ? { maxDimension: rawResize.maxDimension }
                                : {}),
                              ...(typeof rawResize.maxBytes === 'number' && Number.isFinite(rawResize.maxBytes)
                                ? { maxBytes: rawResize.maxBytes }
                                : {}),
                            },
                          }
                        : {}),
                    },
                  }
                : {}),
            }
          : undefined
        models.push({
          provider: row.provider,
          id: row.id,
          loopbackOrigin: piLoopbackOrigin(row.baseUrl),
          ...(typeof row.name === 'string' ? { displayName: row.name } : {}),
          ...(typeof row.reasoning === 'boolean' ? { reasoning: row.reasoning } : {}),
          ...(rawInput && rawInput.length > 0 ? { input: rawInput } : {}),
          vision,
          ...(typeof row.contextWindow === 'number' && Number.isFinite(row.contextWindow) && row.contextWindow > 0
            ? { contextWindow: Math.round(row.contextWindow) }
            : {}),
          ...(inputLimits ? { inputLimits } : {}),
        })
      }
    }
    models.sort((a, b) => a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id))

    const settingsDefault = readSettingsDefaultModel(configDir)
    const stateModel = stateRes.model as { provider?: string, id?: string, contextWindow?: number } | undefined
    const configuredModel = settingsDefault.model ??
      (typeof stateModel?.provider === 'string' && typeof stateModel?.id === 'string'
        ? { provider: stateModel.provider, id: stateModel.id } : null)
    const defaultModel = configuredModel ?? (models[0] ? { provider: models[0].provider, id: models[0].id } : null)

    const credCheck = defaultModel
      ? await checkPiCredentials(launch, defaultModel.provider)
      : { ready: false, issue: 'modelUnavailable', message: 'Pi 未配置默认模型。' }

    const runtimeIdentity = sha256(
      JSON.stringify([version, executable, launch.command, configDir, defaultModel, dataDir]),
    )
    const thinkingLevel =
      settingsDefault.thinkingLevel ??
      (typeof stateRes.thinkingLevel === 'string' ? stateRes.thinkingLevel : 'high')
    const thinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'max']
    const available = credCheck.ready && Boolean(defaultModel)

    return {
      launch,
      status: {
        identity: available ? runtimeIdentity : null,
        available,
        capabilities: {
          pi: {
            state: available ? 'available' : 'blocked',
            reason: credCheck.message,
            reasonCode: credCheck.issue,
            isolation: 'piTools',
          },
          sandbox: {
            state: sandboxReady ? 'available' : process.platform === 'darwin' ? 'blocked' : 'unsupported',
            reason: sandboxMessage,
            isolation: 'offline',
          },
          hostCommands: {
            state: hostCommandsReady ? 'available' : hostCommandsSupported ? 'blocked' : 'unsupported',
            reason: hostCommandsMessage,
            isolation: 'none',
          },
        },
        hostCommandsSupported,
        hostCommandsReady,
        hostCommandsMessage,
        sandboxReady,
        sandboxMessage,
        version,
        versionCompatible: true,
        source: launch.source,
        executable,
        nodeExecutable: launch.args.length ? launch.command : null,
        configDir,
        model: defaultModel,
        defaultModelConfirmed: !!configuredModel && models.some(m =>
          m.provider === configuredModel.provider && m.id === configuredModel.id),
        thinkingLevels,
        thinkingLevel,
        contextWindow: typeof stateModel?.contextWindow === 'number' ? stateModel.contextWindow : null,
        credentialsReady: credCheck.ready,
        imagesBlocked: settingsDefault.imagesBlocked,
        issue: credCheck.issue,
        message: credCheck.message,
      },
      models,
      runtimeIdentity: available ? runtimeIdentity : null,
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return unavailablePiProbe(
      msg,
      'rpc',
      hostCommandsSupported,
      hostCommandsReady,
      hostCommandsMessage,
      sandboxReady,
      sandboxMessage,
      launch,
      version,
    )
  } finally {
    rmSync(tempCwd, { recursive: true, force: true })
  }
}

function unavailablePiProbe(
  message: string,
  issue: string,
  hostCommandsSupported: boolean,
  hostCommandsReady: boolean,
  hostCommandsMessage: string | null,
  sandboxReady: boolean,
  sandboxMessage: string | null,
  launch: PiLaunch | null = null,
  version: string | null = null,
): LocalPiProbe {
  return {
    launch,
    status: {
      identity: null,
      available: false,
      capabilities: {
        pi: { state: 'blocked', reason: message, reasonCode: issue, isolation: 'piTools' },
        sandbox: { state: sandboxReady ? 'available' : 'blocked', reason: sandboxMessage, isolation: 'offline' },
        hostCommands: { state: hostCommandsReady ? 'available' : 'blocked', reason: hostCommandsMessage, isolation: 'none' },
      },
      hostCommandsSupported,
      hostCommandsReady,
      hostCommandsMessage,
      sandboxReady,
      sandboxMessage,
      version,
      versionCompatible: isPiVersionCompatible(version),
      source: (launch?.source ?? 'none') as PiRuntimeSourceKind,
      executable: launch?.executable ?? null,
      nodeExecutable: launch?.args.length ? launch.command : null,
      configDir: launch?.configDir ?? null,
      model: null,
      thinkingLevels: [],
      thinkingLevel: null,
      contextWindow: null,
      credentialsReady: null,
      issue,
      message,
    },
    models: [],
    runtimeIdentity: null,
  }
}

/**
 * Probe local Pi CLI installation, available models, and provider credentials with 20s caching.
 */
export async function probePi(dataDir: string, options?: PiProbeOptions): Promise<PiProbeResult> {
  const { status, models, runtimeIdentity } = await inspectPi(dataDir, options)
  return { status, models: models.map(({ loopbackOrigin: _origin, ...model }) => model), runtimeIdentity }
}

async function inspectPi(dataDir: string, options: PiProbeOptions = {}): Promise<LocalPiProbe> {
  let canonicalDir = dataDir
  try {
    canonicalDir = realpathSync(dataDir)
  } catch {
    canonicalDir = resolve(dataDir)
  }
  let launch: PiLaunch | null = null
  let discoveryError: string | null = null
  try {
    launch = await resolvePiLaunch([canonicalDir], options.force === true, { dataDir: canonicalDir })
  } catch (cause) {
    discoveryError = cause instanceof WorkbenchError ? cause.message : '无法读取本机 Pi 环境。'
  }
  const configDir = launch?.configDir
  if (configDir) channelConfigDirs.set(dataDir, configDir)
  const key = sha256(
    JSON.stringify([
      canonicalDir,
      launch,
      launch && statTag(launch.executable),
      launch?.node && statTag(launch.node),
      configDir && ['settings.json', 'auth.json', 'models.json'].map(file => statTag(join(configDir, file))),
      discoveryError,
    ]),
  )

  const now = Date.now()
  let result: LocalPiProbe
  if (!options.force && piCache && piCache.key === key && piCache.expiresAt > now) {
    result = piCache.result
  } else {
    let inflight = piInFlight.get(key)
    if (!inflight) {
      inflight = runFreshPiProbe(canonicalDir, launch, discoveryError).finally(() => {
        if (piInFlight.get(key) === inflight) piInFlight.delete(key)
      })
      piInFlight.set(key, inflight)
    }
    result = await inflight
    if (result.status.available) {
      piCache = { key, expiresAt: Date.now() + PI_CACHE_TTL_MS, result }
    } else if (options.force) {
      piCache = null
    }
  }

  const selected = options.selectedModel
  if (!selected || !result.launch) return result
  const matched = result.models.find(m => m.provider === selected.provider && m.id === selected.id)
  if (!matched) {
    return {
      ...result,
      status: {
        ...result.status,
        available: false,
        model: selected,
        issue: 'modelUnavailable',
        message: `本机 Pi 未提供模型 ${selected.provider}/${selected.id}。`,
        capabilities: {
          ...result.status.capabilities,
          pi: {
            state: 'blocked',
            reason: `本机 Pi 未提供模型 ${selected.provider}/${selected.id}。`,
            reasonCode: 'modelUnavailable',
            isolation: 'piTools',
          },
        },
      },
    }
  }
  if (selected.provider !== result.status.model?.provider) {
    const cred = await checkPiCredentials(result.launch, selected.provider)
    return {
      ...result,
      status: {
        ...result.status,
        available: cred.ready,
        model: selected,
        credentialsReady: cred.ready,
        issue: cred.issue,
        message: cred.message,
        capabilities: {
          ...result.status.capabilities,
          pi: {
            state: cred.ready ? 'available' : 'blocked',
            reason: cred.message,
            reasonCode: cred.issue,
            isolation: 'piTools',
          },
        },
      },
    }
  }
  return {
    ...result,
    status: {
      ...result.status,
      model: { provider: matched.provider, id: matched.id },
    },
  }
}

function resolvePiReadableRoots(executable: string): string[] {
  const roots = new Set<string>()
  const execDir = dirname(realpathChecked(executable))
  roots.add(execDir)
  try {
    const binDir = dirname(executable)
    roots.add(realpathChecked(binDir))
  } catch {
    // Original executable directory may not be symlink-resolved independently.
  }

  let cur = execDir
  let foundModules = false
  for (let i = 0; i < 6; i += 1) {
    if (cur.endsWith('/node_modules') || cur === '/node_modules') {
      roots.add(cur)
      foundModules = true
      break
    }
    if (existsSync(join(cur, 'package.json'))) {
      roots.add(cur)
    }
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  if (!foundModules && dirname(execDir) !== '/') {
    roots.add(dirname(execDir))
  }

  const nodeBin = realpathChecked(process.execPath)
  const nodePrefix = dirname(dirname(nodeBin))
  if (nodePrefix && nodePrefix !== '/') {
    roots.add(nodePrefix)
  } else {
    roots.add(dirname(nodeBin))
  }

  return [...roots].filter(p => Boolean(p && p !== '/'))
}

/** Check whether a previously saved Pi JSONL session file exists inside `sessionsDir`. */
export function findLatestPiSessionFile(sessionsDir: string): string | null {
  try {
    let newest: { path: string, mtimeMs: number } | null = null
    for (const entry of readdirSync(sessionsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const full = join(sessionsDir, entry.name)
      const st = lstatSync(full)
      if (!st.isFile() || st.size === 0) continue
      if (!newest || st.mtimeMs > newest.mtimeMs) newest = { path: full, mtimeMs: st.mtimeMs }
    }
    return newest?.path ?? null
  } catch {
    return null
  }
}

/**
 * Execute one isolated Pi RPC turn (reusing YSS `EditServer` when a project checkout is attached).
 */
export async function runPiRpcPrompt(options: PiPromptOptions): Promise<PiPromptResult> {
  if (!opaqueId.safeParse(options.runId).success) {
    throw new WorkbenchError('INVALID_INPUT', 'Pi 运行标识无效。')
  }
  const probe = await inspectPi(options.dataDir, { selectedModel: options.model ?? null })
  const launch = probe.launch
  if (!probe.status.available || !launch || !probe.runtimeIdentity || !probe.status.version) {
    throw new WorkbenchError('NOT_READY', probe.status.message || 'Pi 运行时未就绪。', 503)
  }

  const model = options.model ?? probe.status.model!
  const loopbackOrigin = probe.models.find(row => row.provider === model.provider && row.id === model.id)?.loopbackOrigin ?? null
  // Refresh through Pi in its original profile before copying credentials into the isolated run.
  const credentials = await checkPiCredentials(launch, model.provider, { refresh: true, signal: options.signal })
  if (options.signal?.aborted) throw new WorkbenchError('CANCELED', 'Pi 本轮已停止。', 409)
  if (!credentials.ready) {
    throw new WorkbenchError(credentials.issue === 'authFailed' ? 'AUTH_FAILED' : 'NOT_READY',
      credentials.message ?? 'Pi 凭证未就绪。', 503)
  }

  // Default direct-run unless OS sandbox is explicitly requested (FR-01).
  const sandboxMode: AgentSandboxMode = options.sandboxMode ?? 'off'
  const extensionPolicy: AgentExtensionPolicy = sandboxMode === 'required'
    ? 'none'
    : (options.extensionPolicy ?? 'none')
  if (sandboxMode === 'required' && (process.platform !== 'darwin' || !existsSync(DSH_SANDBOX_EXEC_PATH))) {
    throw new WorkbenchError('NOT_READY', '当前宿主平台不支持特别指定的 OS 安全沙箱隔离能力（仅 macOS 支持 Seatbelt）。', 503)
  }

  const extensionPlan = resolveTurnExtensionPlan({
    configDir: launch.configDir,
    dataDir: options.dataDir,
    sandboxMode,
    extensionPolicy,
    extensionSkipReason: options.extensionSkipReason,
    hasProjectCheckout: options.hasProjectCheckout,
    managedSubagents: !!options.editServer?.subagentTools,
    cuaBrowserActive: Boolean(options.editServer?.browserUnavailable || options.editServer?.cuaTools?.some(t => t.name === 'cua_browser_prepare')),
  })

  const attemptId = options.attemptId ?? 0
  const externalExtensions = extensionPlan.loaded.length > 0
  // Keep this allowlist independent of the recommended install version.
  const verifiedRuntime = ['1.8.0', '1.11.0', '1.12.0'].includes(probe.status.version)
  // Do not extrapolate control or projection to different host / plugin chains.
  const builtins = extensionPlan.loaded.filter(item => item.kind === 'builtin').map(item => item.id)
  const controlVerified = verifiedRuntime && (builtins.length === 0 ||
    (builtins.length === 2 && builtins.includes('builtin:codemode') && builtins.includes('builtin:tool-search'))) &&
    extensionPlan.loaded.every(item => item.kind === 'builtin' ||
      (item.kind === 'package' && item.id === 'billion-context' && item.version === '0.1.219'))
  const control = options.contextControl && options.editServer && verifiedRuntime
    ? { jobId: options.runId, attemptId, controlVerified, externalExtensions,
        expectedImages: options.images?.length ?? 0,
        billion: extensionPlan.loaded.some(item => item.kind === 'package' && item.id === 'billion-context'),
        readyKey: 'yss-control-' + sha256(options.editServer.token).slice(0, 24) }
    : undefined
  if (attemptId !== 0 && (attemptId !== 1 || !control?.controlVerified || options.sessionFile ||
      !options.sessionsDir || (existsSync(options.sessionsDir) && readdirSync(options.sessionsDir).length))) {
    throw new WorkbenchError('CONFLICT', '无法确认 Pi 恢复段使用独立的空会话及受控运行时。', 409)
  }

  const runReal = realpathChecked(mkdtempSync(join(tmpdir(), 'yss-pi-run-')))
  chmodSync(runReal, 0o700)
  const { runConfigDir: isolatedConfigDir } = preparePiRunConfigDir({
    runReal,
    sharedConfigDir: launch.configDir,
    sandboxMode,
    linkSharedDirs: extensionPlan.loaded.length > 0,
  })
  mkdirSync(options.privateCwd, { recursive: true, mode: 0o700 })
  if (options.sessionsDir) mkdirSync(options.sessionsDir, { recursive: true, mode: 0o700 })

  const effectiveCwd = sandboxMode === 'off' && options.workingDir && existsSync(options.workingDir)
    ? realpathChecked(options.workingDir)
    : realpathChecked(options.privateCwd)

  let extPath: string | null = null
  if (options.editServer) {
    extPath = join(runReal, 'yss-edit-ext.mjs')
    writeFileSync(
      extPath,
      buildPiEditExtensionSource(options.editServer.port, options.editServer.token, {
        control,
        reviewSchema:options.readOnly && !externalExtensions ? options.reviewSchema : undefined,
        legacyProjection: !options.contextControl,
        contextTools: options.editServer.contextTools,
        searchFileTools: options.editServer.searchFileTools,
        retryHook: loopbackOrigin && model.provider === 'magpie'
          ? magpieRetryHook(readSharedPiSettings(isolatedConfigDir).raw.retry) : '',
        readOnly: Boolean(options.readOnly),
        allowFileTools: options.editServer.allowFileTools,
        interactiveTools: options.editServer.interactiveTools,
        structuredInputTools: options.editServer.structuredInputTools,
        setupTools: options.editServer.setupTools,
        verifierTools: options.editServer.verifierTools,
        homeWorkspaceTools: options.editServer.homeWorkspaceTools,
        workspaceFileTools: options.editServer.workspaceFileTools,
        readonlyRetrievalTools: options.editServer.readonlyRetrievalTools,
        wordDocumentTools: options.editServer.wordDocumentTools,
        cuaTools: options.editServer.cuaTools,
        subagentTools: options.editServer.subagentTools,
        delegationTools: [...(options.editServer.delegationTools ?? []), ...(options.editServer.channelHomeTools ?? [])],
        gitTools: options.editServer.gitTools,
        ocrTools: options.editServer.ocrTools,
      }),
      { mode: 0o600 },
    )
  }

  const thinkingLevel = options.thinkingLevel ?? probe.status.thinkingLevel
  const baseRpcArgs = extensionPlan.enableBuiltinMcp ? RPC_BASE_ARGS_NO_MCP : RPC_BASE_ARGS
  // Pi 1.12 requires an explicit tool opt-in as well as --extension when
  // --no-builtin-tools is set. Only enable tools admitted by this turn's policy.
  const builtinTools: string[] = []
  if (probe.status.version === '1.12.0') {
    if (builtins.includes('builtin:codemode')) builtinTools.push('+codemode')
    if (builtins.includes('builtin:tool-search')) builtinTools.push('+tool_search')
  }
  const piArgs = [
    ...baseRpcArgs,
    '--provider',
    model.provider,
    '--model',
    model.id,
    ...(thinkingLevel ? ['--thinking', thinkingLevel] : []),
    ...(options.sessionsDir ? ['--session-dir', realpathChecked(options.sessionsDir)] : ['--no-session']),
    ...(options.sessionFile && existsSync(options.sessionFile) ? ['--session', realpathChecked(options.sessionFile)] : []),
    ...(extPath ? ['--extension', extPath] : []),
    ...(builtinTools.length ? ['--tools', builtinTools.join(',')] : []),
    ...extensionPlan.extensionArgs,
  ]

  let spawnCmd = launch.command
  let spawnArgs = [...launch.args, ...piArgs]
  if (sandboxMode === 'required') {
    const readableRoots = resolvePiReadableRoots(launch.executable)
    const cwdReal = realpathChecked(options.privateCwd)
    const hostKeychains = join(homedir(), 'Library', 'Keychains')
    const netRules = [
      '(remote tcp "*:443")', '(remote tcp "*:53")', '(remote udp "*:53")',
      '(remote unix-socket (literal "/private/var/run/mDNSResponder"))',
    ]
    if (options.editServer) netRules.push(`(remote tcp "localhost:${options.editServer.port}")`)
    const modelEndpointArgs: string[] = []
    if (loopbackOrigin) {
      const url = new URL(loopbackOrigin)
      const port = url.port || (url.protocol === 'https:' ? '443' : '80')
      // Seatbelt uses the localhost selector for both loopback address families.
      netRules.push('(remote tcp (param "PI_MODEL_LOOPBACK"))')
      modelEndpointArgs.push('-D', `PI_MODEL_LOOPBACK=localhost:${port}`)
    }
    const piRootParams = readableRoots.map((_, idx) => `(subpath (param "PI_ROOT_${idx}"))`).join(' ')
    let sb = `(version 1)(deny default)(import "system.sb")(allow process-fork process-exec*)(allow signal (target same-sandbox))(allow sysctl-read)(allow mach-lookup)(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.security.agent") (global-name "com.apple.secd") (global-name-prefix "com.apple.security."))(allow file-read-metadata file-test-existence)`
    const nodeRule = launch.node ? '(literal (param "PI_NODE"))' : ''
    sb += `(allow file-read* file-map-executable (subpath "/usr") (subpath "/bin") (subpath "/sbin") (subpath "/System") (subpath "/Library/Apple") (subpath "/Library/Frameworks") (subpath "/opt") (subpath "/private/etc") (subpath "/private/var/run") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") ${piRootParams} ${nodeRule} (subpath (param "PROJECT")))`
    sb += `(allow file-read* file-write* (subpath (param "RUN_ROOT")))`
    sb += `(allow file-write-data (literal "/dev/null"))`
    if (options.sessionsDir) sb += `(allow file-read* file-write* (subpath (param "SESSIONS")))`
    sb += `(deny file-read* file-write* (subpath "/Library/Keychains") (subpath (param "HOST_KEYCHAINS")))`
    sb += `(allow network-outbound ${netRules.join(' ')})`
    spawnCmd = DSH_SANDBOX_EXEC_PATH
    spawnArgs = [
      ...readableRoots.flatMap((rootPath, idx) => ['-D', `PI_ROOT_${idx}=${rootPath}`]),
      ...(launch.node ? ['-D', `PI_NODE=${launch.node}`] : []),
      '-D',
      `HOST_KEYCHAINS=${hostKeychains}`,
      '-D',
      `PROJECT=${cwdReal}`,
      '-D',
      `RUN_ROOT=${runReal}`,
      ...(options.sessionsDir ? ['-D', `SESSIONS=${realpathChecked(options.sessionsDir)}`] : []),
      ...modelEndpointArgs,
      '-p',
      sb,
      launch.command,
      ...launch.args,
      ...piArgs,
    ]
  }
  const runRoot = runReal

  if (options.signal?.aborted) {
    try {
      rmSync(runRoot, { recursive: true, force: true })
    } catch {
      // Best-effort cleanup before spawn.
    }
    throw new WorkbenchError('CANCELED', 'Pi 本轮已停止。', 409)
  }

  const stderrRing = new StderrRingBuffer()
  const child: ChildProcess = spawn(spawnCmd, spawnArgs, {
    cwd: effectiveCwd,
    env: cleanPiEnvironment(launch, isolatedConfigDir),
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  })
  if (typeof child.pid === 'number' && child.pid > 0) {
    options.onProcessSpawned?.({ pid: child.pid, pgid: child.pid })
  }
  const group = hostProcess(child, 'Pi')
  let stdoutBuf = ''
  let fullText = ''
  let finalReason = 'end_turn'
  let modelFailure: PiModelFailure | null = null
  let attemptStart = 0
  let sessionId = options.runId
  let sessionFile: string | null = options.sessionFile ?? null
  let modelCallIndex = 0
  let modelCallOpen = false
  let eventQueue = Promise.resolve()
  const queueEvent = (kind: string, payload: Record<string, unknown>) => {
    if (!options.onEvent) return
    eventQueue = eventQueue.then(() => options.onEvent!(kind, payload)).catch(() => {
      // Streaming callbacks surface persistence issues on critical completion checks.
    })
  }

  try {
    await options.onConfiguration?.({
      host: 'pi',
      provider: model.provider,
      model: model.id,
      version: probe.status.version,
      thinkingLevel: thinkingLevel ?? null,
      readOnly: Boolean(options.readOnly),
      sandboxMode,
      extensionPolicy,
      runtimeIdentity: probe.runtimeIdentity,
    })

    queueEvent('piExtensionsResolved', {
      sandboxMode,
      extensionPolicy,
      loaded: extensionPlan.loaded,
      skipped: extensionPlan.skipped,
      hasWriteCapableLoaded: extensionPlan.hasWriteCapableLoaded,
      webAccessPopupSuppressed: extensionPlan.webAccessPopupSuppressed,
    })

    let emittedMessage = false
    let totalTokensUsed = 0
    let turnInputTokens = 0
    let turnCacheReadTokens = 0
    let turnCacheWriteTokens = 0
    let turnCostUsd = 0
    let hasReportedUsage = false
    let hasReportedCost = false
    let hasProviderReportedCost = false
    let outputTokens = 0
    let latestContextUsed: number | null = null
    let latestContextSize: number | null = typeof probe.status.contextWindow === 'number' && probe.status.contextWindow > 0
      ? probe.status.contextWindow
      : null
    let hostCompacted = false
    let statsTimeout: NodeJS.Timeout | undefined
    await new Promise<void>((resolvePrompt, rejectPrompt) => {
      let controlReady = false
      let stateReceived = false
      const promptId = 'p1'
      let promptSettled = false
      let promptAborted = false
      let abortTimer: ReturnType<typeof setTimeout> | undefined
      let itemSeq = 0
      let currentReasoning: { id: string, text: string, startedAt: number } | null = null
      let currentMessage: { id: string, text: string } | null = null
      const toolCallMeta = new Map<string, ReturnType<typeof summarizePiToolCall> & { startedAt: number }>()

      const closeReasoning = () => {
        if (!currentReasoning) return
        const finished = currentReasoning
        currentReasoning = null
        if (finished.text.trim()) {
          queueEvent('item/completed', {
            item: {
              id: finished.id,
              type: 'piReasoning',
              text: finished.text,
              status: 'completed',
              durationMs: Math.max(0, Date.now() - finished.startedAt),
            },
          })
        }
      }

      const closeMessage = () => {
        if (!currentMessage) return
        const finished = currentMessage
        currentMessage = null
        if (finished.text.trim()) {
          emittedMessage = true
          queueEvent('item/completed', {
            item: {
              id: finished.id,
              type: 'agentMessage',
              text: finished.text,
              status: 'completed',
            },
          })
        }
      }

      const steerChannel = registerPiSteerChannel(options.runId, child, queueEvent)
      const cleanupTimersAndSignal = () => {
        steerChannel.dispose()
        if (abortTimer) clearTimeout(abortTimer)
        options.signal?.removeEventListener('abort', onAbort)
      }

      const onAbort = () => {
        if (promptAborted) return
        promptAborted = true
        steerChannel.dispose()
        if (child.stdin && child.exitCode === null) {
          child.stdin.write(JSON.stringify({ id: 'a1', type: 'abort' }) + '\n')
        }
        abortTimer = setTimeout(() => {
          group.terminate()
          failPrompt(new WorkbenchError('CANCELED', 'Pi 本轮已停止。', 409))
        }, 500)
        abortTimer.unref()
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      if (options.signal?.aborted) onAbort()

      const failPrompt = (error: Error) => {
        if (promptSettled) return
        promptSettled = true
        cleanupTimersAndSignal()
        rejectPrompt(promptAborted ? new WorkbenchError('CANCELED', 'Pi 本轮已停止。', 409) : error)
      }
      child.stderr?.on('data', (c: Buffer) => stderrRing.append(c))
      child.stdin?.on('error', failPrompt)
      child.on('error', failPrompt)
      child.on('exit', (code) => {
        if (control && code === 78) {
          failPrompt(new WorkbenchError('CONTEXT_MATERIAL_MISSING', '模型请求未保留本轮附图，已停止发送。请核对图片和模型的视觉支持。', 409))
          return
        }
        if (control && code === 77) {
          failPrompt(new WorkbenchError('CONTEXT_HOST_ABORTED', 'Pi 或扩展已中止继续请求，未自动重发。请核对工具回执。', 409))
          return
        }
        if (control && (code === 75 || code === 76)) {
          failPrompt(new WorkbenchError('CONTEXT_CONTROL_FAILED', 'Pi 请求控制中断，已停止本段。请核对本轮进度。', 503))
          return
        }
        failPrompt(new WorkbenchError('IO', `Pi 进程意外退出（code=${code ?? 'null'}）。`, 503))
      })

      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        stdoutBuf += chunk
        const lines = stdoutBuf.split('\n')
        stdoutBuf = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.trim()) continue
          let evt: Record<string, unknown>
          try {
            evt = JSON.parse(line) as Record<string, unknown>
          } catch {
            continue
          }

          if (control && evt.type === 'extension_ui_request' && evt.method === 'setStatus' &&
              evt.statusKey === control.readyKey && evt.statusText === 'ready') {
            controlReady = true
            continue
          }
          if (steerChannel.handleEvent(evt)) continue
          const compaction = piCompactionStatus(evt)
          if (compaction) {
            queueEvent('hostCompactionState', { host: 'pi', status: compaction })
            if (compaction === 'completed') {
              hostCompacted = true
              latestContextUsed = null
              queueEvent('hostCompacted', { host: 'pi', kind: String(evt.type) })
            }
            continue
          }
          if (evt.type === 'response' && evt.id === 'stats-final' && statsTimeout) {
            clearTimeout(statsTimeout)
            statsTimeout = undefined
            if (evt.success === true) {
              const stats = (evt.data ?? {}) as Record<string, unknown>
              const current = stats.contextUsage as Record<string, unknown> | undefined
              if (typeof current?.tokens === 'number' && Number.isSafeInteger(current.tokens) && current.tokens > 0) {
                latestContextUsed = current.tokens
                if (typeof current.contextWindow === 'number' && Number.isSafeInteger(current.contextWindow) && current.contextWindow > 0)
                  latestContextSize = current.contextWindow
                queueEvent('acpContextUsage', { used: latestContextUsed, size: latestContextSize,
                  callIndex: Math.max(0, modelCallIndex - 1), source: 'session_stats' })
              }
            }
            resolvePrompt()
            continue
          }
          if (evt.type === 'response' && evt.id === 's0') {
            if (promptSettled || stateReceived) continue
            if (promptAborted || evt.success !== true) {
              failPrompt(new WorkbenchError('NOT_READY', '无法读取 Pi 状态。', 503))
              return
            }
            if (control && !controlReady) {
              failPrompt(new WorkbenchError('CONTEXT_CONTROL_FAILED', 'Pi 上下文控制扩展未就绪，本轮未发送。', 503))
              return
            }
            stateReceived = true
            const data = (evt.data ?? {}) as Record<string, unknown>
            if (typeof data.sessionId === 'string' && data.sessionId) sessionId = data.sessionId
            if (typeof data.sessionFile === 'string' && data.sessionFile) sessionFile = data.sessionFile
            const stateModel = data.model && typeof data.model === 'object'
              ? data.model as { provider?: unknown, id?: unknown, baseUrl?: unknown, contextWindow?: unknown }
              : null
            if (piLoopbackOrigin(stateModel?.baseUrl) !== loopbackOrigin ||
                (loopbackOrigin && (stateModel?.provider !== model.provider || stateModel.id !== model.id))) {
              failPrompt(new WorkbenchError('NOT_READY', 'Pi 隔离进程的模型或本地网关与预检结果不一致。请重新核对 Pi 的模型配置。', 503))
              return
            }
            if (typeof stateModel?.contextWindow === 'number' && Number.isFinite(stateModel.contextWindow) && stateModel.contextWindow > 0) {
              latestContextSize = Math.round(stateModel.contextWindow)
            }
            // FR-02.1: Also disable auto-compaction via RPC command if supported by this Pi version.
            child.stdin?.write(JSON.stringify({ id: 'c0', type: 'set_auto_compaction', enabled: false }) + '\n')
            options.editServer?.arm()
            const promptPayload: Record<string, unknown> = { id: promptId, type: 'prompt', message: options.prompt }
            if (options.images && options.images.length > 0) {
              promptPayload.images = options.images.map(img => ({
                type: 'image',
                data: img.data,
                mimeType: img.mimeType,
              }))
            }
            child.stdin?.write(JSON.stringify(promptPayload) + '\n')
            steerChannel.ready()
            continue
          }

          if (evt.type === 'response' && evt.id === promptId && evt.success !== true) {
            failPrompt(new WorkbenchError('IO', 'Pi 请求被拒绝。', 503))
            continue
          }

          if (evt.type === 'message_start') {
            const msg = evt.message as Record<string, unknown> | undefined
            if (msg?.role === 'assistant') {
              attemptStart = fullText.length
              modelCallOpen = true
              queueEvent('botModelCall', { index: modelCallIndex, status: 'running' })
            }
            continue
          }

          if (evt.type === 'message_update') {
            const delta = evt.assistantMessageEvent as Record<string, unknown> | undefined
            if (delta?.type === 'thinking_start') {
              if (!currentReasoning) {
                itemSeq += 1
                currentReasoning = { id: `reasoning-${itemSeq}`, text: '', startedAt: Date.now() }
              }
            } else if (delta?.type === 'thinking_delta' && typeof delta.delta === 'string') {
              if (!currentReasoning) {
                itemSeq += 1
                currentReasoning = { id: `reasoning-${itemSeq}`, text: '', startedAt: Date.now() }
              }
              currentReasoning.text += delta.delta
              queueEvent('item/piReasoning/delta', {
                itemId: currentReasoning.id,
                delta: delta.delta,
                status: 'inProgress',
              })
            } else if (delta?.type === 'thinking_end') {
              closeReasoning()
            } else if (delta?.type === 'text_delta' && typeof delta.delta === 'string') {
              closeReasoning()
              if (!currentMessage) {
                itemSeq += 1
                currentMessage = { id: `msg-${itemSeq}`, text: '' }
              }
              currentMessage.text += delta.delta
              fullText += delta.delta
              options.onText?.(delta.delta)
              queueEvent('item/agentMessage/delta', {
                itemId: currentMessage.id,
                delta: delta.delta,
              })
            } else if (delta?.type === 'text_end') {
              closeMessage()
            }
            continue
          }

          if (evt.type === 'message_end') {
            closeReasoning()
            closeMessage()
            const msg = evt.message as Record<string, unknown> | undefined
            if (msg?.role === 'assistant') {
              const usage = msg.usage && typeof msg.usage === 'object' && !Array.isArray(msg.usage)
                ? (msg.usage as Record<string, unknown>)
                : null
              if (usage) {
                const input = Number(usage.input ?? 0)
                const output = Number(usage.output ?? 0)
                const cacheRead = Number(usage.cacheRead ?? 0)
                const cacheWrite = Number(usage.cacheWrite ?? 0)
                const hasNumericUsage = [usage.totalTokens, usage.input, usage.output, usage.cacheRead, usage.cacheWrite]
                  .some(val => typeof val === 'number' && Number.isFinite(val))
                if (Number.isFinite(input) && input >= 0) turnInputTokens += Math.round(input)
                if (Number.isFinite(output) && output >= 0) outputTokens += Math.round(output)
                if (Number.isFinite(cacheRead) && cacheRead >= 0) turnCacheReadTokens += Math.round(cacheRead)
                if (Number.isFinite(cacheWrite) && cacheWrite >= 0) turnCacheWriteTokens += Math.round(cacheWrite)

                const costObj = usage.cost && typeof usage.cost === 'object' && !Array.isArray(usage.cost)
                  ? (usage.cost as { total?: unknown, totalFromProvider?: unknown })
                  : null
                const rawCost = typeof usage.cost === 'number'
                  ? usage.cost
                  : (typeof costObj?.total === 'number' ? costObj.total : null)
                const isProviderCost = costObj?.totalFromProvider === true
                if (rawCost !== null && Number.isFinite(rawCost) && (rawCost > 0 || (rawCost === 0 && isProviderCost))) {
                  turnCostUsd += rawCost
                  hasReportedCost = true
                  if (isProviderCost) hasProviderReportedCost = true
                }

                const total = typeof usage.totalTokens === 'number' && Number.isFinite(usage.totalTokens)
                  ? usage.totalTokens
                  : (input + output + cacheRead + cacheWrite)
                if (Number.isFinite(total) && total >= 0 && hasNumericUsage) {
                  const rounded = Math.round(total)
                  totalTokensUsed += rounded
                  hasReportedUsage = true
                  if (rounded > 0) {
                    // FR-03.1: Context window occupancy uses ONLY the LATEST single model call (NEVER cumulative across tool calls!).
                    latestContextUsed = rounded
                    queueEvent('acpContextUsage', { used: latestContextUsed, size: latestContextSize, callIndex: modelCallIndex, source: 'message_end' })
                  }
                }
                if (hasReportedUsage) {
                  const roundedCost = hasReportedCost ? Number(turnCostUsd.toFixed(6)) : null
                  const emitCost = roundedCost !== null && (roundedCost > 0 || (roundedCost === 0 && hasProviderReportedCost))
                  queueEvent('piUsage', {
                    turn: {
                      input: turnInputTokens,
                      output: outputTokens,
                      cacheRead: turnCacheReadTokens,
                      cacheWrite: turnCacheWriteTokens,
                      total: totalTokensUsed,
                      ...(emitCost ? { cost: roundedCost, ...(hasProviderReportedCost ? { costFromProvider: true } : {}) } : {}),
                    },
                  })
                }
              }
              const stopReason = typeof msg.stopReason === 'string' ? msg.stopReason : 'stop'
              // One prompt can have multiple attempts. Keep failures in the trace,
              // but settle from the latest assistant message after Pi finishes retrying.
              finalReason = stopReason === 'error' || stopReason === 'length' || stopReason === 'aborted'
                ? stopReason : 'end_turn'
              modelFailure = stopReason === 'error' ? piModelFailure(msg.errorMessage, loopbackOrigin) : null
              if (modelFailure) fullText = fullText.slice(0, attemptStart)
              modelCallOpen = false
              const stopped = stopReason === 'aborted' || options.signal?.aborted
              const failure = modelFailure
                ? { errorCode: modelFailure.traceCode, error: modelFailure.traceMessage }
                : stopReason === 'length' ? { errorCode: 'output_limit', error: 'Pi 达到输出长度限制，答复不完整。' } : null
              queueEvent('botModelCall', {
                index: modelCallIndex, status: stopped ? 'stopped' : failure ? 'failed' : 'completed',
                ...(!stopped && failure),
              })
              modelCallIndex += 1
            }
            continue
          }

          if (evt.type === 'extension_ui_request') {
            const reqId = typeof evt.id === 'string' ? evt.id : ''
            const method = typeof evt.method === 'string' ? evt.method : 'unknown'
            if (FIRE_AND_FORGET_UI_METHODS.has(method)) {
              queueEvent('piExtensionUiNotice', {
                method,
                message: typeof evt.message === 'string' ? evt.message : undefined,
                notifyType: typeof evt.notifyType === 'string' ? evt.notifyType : undefined,
                statusKey: typeof evt.statusKey === 'string' ? evt.statusKey : undefined,
                statusText: typeof evt.statusText === 'string' ? evt.statusText : undefined,
                widgetKey: typeof evt.widgetKey === 'string' ? evt.widgetKey : undefined,
                widgetLines: Array.isArray(evt.widgetLines) ? evt.widgetLines : undefined,
              })
            } else {
              // FR-02.3: Fail-safe auto-cancel unsupported blocking RPC extension dialogs so the turn never hangs.
              if (reqId && child.stdin && child.exitCode === null) {
                child.stdin.write(JSON.stringify({ type: 'extension_ui_response', id: reqId, cancelled: true }) + '\n')
              }
              queueEvent('piExtensionUiBlocked', {
                id: reqId,
                method,
                title: typeof evt.title === 'string' ? evt.title : undefined,
                reason: '工作台尚未桥接该阻塞型扩展弹窗，已自动返回取消以防止本轮挂起。',
              })
            }
            continue
          }

          if (evt.type === 'tool_execution_start') {
            closeReasoning()
            closeMessage()
            const callId = typeof evt.toolCallId === 'string' && evt.toolCallId ? evt.toolCallId : `tool-${Date.now()}-${++itemSeq}`
            const op = typeof evt.toolName === 'string' ? evt.toolName : 'tool'
            const source = op.startsWith('cua_') ? 'workbench' : classifyPiToolSource(op, WORKBENCH_BRIDGE_TOOLS)
            const summary = summarizePiToolCall(op, evt.args)
            toolCallMeta.set(callId, { ...summary, startedAt: Date.now() })
            queueEvent('piTool', {
              id: callId,
              toolCallId: callId,
              operation: op,
              name: op,
              source,
              status: 'running',
              ...(summary.displayPath ? { displayPath: summary.displayPath } : {}),
              ...(summary.projectLabel ? { projectLabel: summary.projectLabel } : {}),
              ...(summary.message ? { message: summary.message } : {}),
            })
            continue
          }

          if (evt.type === 'tool_execution_end') {
            const callId = typeof evt.toolCallId === 'string' ? evt.toolCallId : ''
            const op = typeof evt.toolName === 'string' ? evt.toolName : 'tool'
            const source = op.startsWith('cua_') ? 'workbench' : classifyPiToolSource(op, WORKBENCH_BRIDGE_TOOLS)
            const isError = evt.isError === true
            const result = evt.result as { details?: { yssErrorCode?: unknown } } | undefined
            const code = result?.details?.yssErrorCode
            const contextPluginError = isError && source === 'extension' && CONTEXT_PLUGIN_TOOLS.has(op)
            const errorCode = contextPluginError ? 'context_plugin_failed'
              : isError && typeof code === 'string' && /^[a-zA-Z0-9_]{1,64}$/.test(code) ? code : undefined
            const prev = callId ? toolCallMeta.get(callId) : undefined
            if (callId) toolCallMeta.delete(callId)
            const durationMs = prev ? Math.max(0, Date.now() - prev.startedAt) : undefined
            const errorMsg = contextPluginError ? 'Pi 上下文扩展处理失败，请核对原任务进度。'
              : isError ? extractPiToolError(evt.result) : undefined
            const detail = isError && !contextPluginError ? extractPiToolErrorDetail(evt.result) : {}
            const validation = isError && !errorCode ? toolValidationFailure(detail.detail ?? errorMsg,
              op === 'home_workspace' ? { readOnly: options.editServer?.readOnly, filesOnly: options.editServer?.workspaceFileTools } : undefined) : undefined
            const errorMeta = validation ? {} : detail
            queueEvent('piTool', {
              id: callId,
              toolCallId: callId,
              operation: op,
              name: op,
              source,
              status: isError ? 'failed' : 'completed',
              isError,
              errorCode: errorCode ?? validation?.errorCode ?? (isError ? 'tool_failed' : undefined),
              ...(errorMsg || validation ? { error: validation?.error ?? errorMsg } : {}),
              ...(errorMeta.detail ? { errorDetail: errorMeta.detail } : {}),
              ...(errorMeta.exitCode !== undefined ? { exitCode: errorMeta.exitCode } : {}),
              ...(durationMs !== undefined ? { durationMs } : {}),
              ...(prev?.displayPath ? { displayPath: prev.displayPath } : {}),
              ...(prev?.projectLabel ? { projectLabel: prev.projectLabel } : {}),
              ...(prev?.message ? { message: prev.message } : {}),
            })
            continue
          }

          if (evt.type === 'agent_settled') {
            closeReasoning()
            closeMessage()
            const aborted = evt.aborted === true
            if (!promptSettled) {
              promptSettled = true
              cleanupTimersAndSignal()
              if (promptAborted || aborted || finalReason === 'aborted') {
                rejectPrompt(new WorkbenchError('CANCELED', 'Pi 本轮已停止。', 409))
              } else if (modelFailure) {
                rejectPrompt(modelFailure)
              } else {
                // A settled RPC can still answer statistics. A missing response cannot invalidate a successful turn.
                statsTimeout = setTimeout(() => {
                  statsTimeout = undefined
                  resolvePrompt()
                }, 750)
                child.stdin?.write(JSON.stringify({ id: 'stats-final', type: 'get_session_stats' }) + '\n')
              }
            }
          }
        }
      })

      child.stdin?.write(JSON.stringify({ id: 's0', type: 'get_state' }) + '\n')
    })

    await eventQueue

    if (!emittedMessage && fullText.trim()) {
      await options.onEvent?.('item/completed', {
        item: {
          id: `msg-${Date.now()}`,
          type: 'agentMessage',
          phase: 'final_answer',
          text: fullText,
        },
      })
    }

    return {
      sessionId,
      sessionFile,
      text: fullText,
      stopReason: finalReason,
      model,
      thinkingLevel: thinkingLevel ?? null,
      tokensUsed: totalTokensUsed > 0 ? totalTokensUsed : null,
      outputTokens: outputTokens > 0 ? outputTokens : null,
      latestContextUsed,
      latestContextSize,
      hostCompacted,
      stderrTail: options.contextControl ? '' : stderrRing.snapshot(),
    }
  } catch (error) {
    if (modelCallOpen) {
      modelCallOpen = false
      const isCancel = options.signal?.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
      queueEvent('botModelCall', { index: modelCallIndex, status: isCancel ? 'stopped' : 'failed',
        ...(!isCancel ? { errorCode: 'host_ended_early', error: 'Pi 在返回完整结果前结束。' } : {}) })
    }
    await eventQueue
    const tail = stderrRing.snapshot()
    // A provider error belongs to one attempt. stderr spans the whole process
    // and may contain unrelated extension warnings or identifiers.
    if (error instanceof PiModelFailure && error.code !== 'IO') throw error
    if (!options.signal?.aborted && piAuthRejected(tail)) {
      throw new WorkbenchError('AUTH_FAILED', piReauthMessage, 503)
    }
    if (error instanceof WorkbenchError) throw error
    throw new WorkbenchError('IO', 'Pi 进程通信失败，请核对本轮进度。', 503)
  } finally {
    options.editServer?.disarm()
    try {
      const [exitError, settled] = await Promise.all([
        group.close(0, 300).catch((error: unknown) => error),
        options.editServer?.waitSettled(2_000) ?? true,
      ])
      options.onProcessExited?.(!exitError && settled)
      if (exitError) throw exitError
    } finally {
      rmSync(runRoot, { recursive: true, force: true })
    }
  }
}
