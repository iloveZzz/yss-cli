import { magpieRetryHook } from './magpie-retry.js'
import { PiModelFailure, piAuthRejected, piModelFailure, piReauthMessage } from './pi-model-failure.js'
import { installContextProjection } from './context-projection.js'
import { homeWorkspaceDefinition, projectWikiDescription } from '../shared/file-tool-definitions.js'
import { hostProcess } from '../shared/host-process.js'
import { homeSearchSummary, toolValidationFailure } from '../shared/tool-diagnostics.js'
import { piCompactionStatus } from '../shared/compaction.js'
import { extractPiToolErrorDetail } from './pi-tool-error-detail.js'
import { skillInteractionToolSchema } from '../../../protocol/bot-skill-interaction.js'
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
    if (!['select', 'list', 'search', 'read'].includes(action)) return {}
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
  dataDir: string
  runId: string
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

/** Generate a Pi extension module bridging workspace file tools and interactive Bot tools into `EditServer`. */
function buildPiEditExtensionSource(
  port: number,
  token: string,
  options: {
    retryHook: string
    readOnly: boolean
    allowFileTools: boolean
    interactiveTools: boolean
    structuredInputTools?: boolean
    setupTools?: boolean
    verifierTools: boolean
    homeWorkspaceTools?: boolean
    workspaceFileTools?: boolean
    readonlyRetrievalTools?: boolean
    wordDocumentTools?: boolean
    cuaTools?: ReadonlyArray<{ name: string; description: string; inputSchema: Record<string, unknown> }>
    delegationTools?: ReadonlyArray<{ name: string; description: string; inputSchema: Record<string, unknown> }>
    subagentTools?: EditServerHandle['subagentTools']
    gitTools?: EditServerHandle['gitTools']
    ocrTools?: ReadonlyArray<{ name: string; description: string; inputSchema: Record<string, unknown> }>
  },
): string {
  const home = homeWorkspaceDefinition({ readOnly: options.readOnly, filesOnly: options.workspaceFileTools })
  return `import { Type } from "typebox";
import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const endpoint = "http://127.0.0.1:${port}/mcp";
const headers = {
  "Content-Type": "application/json",
  "Authorization": ${JSON.stringify(`Bearer ${token}`)}
};

function requestQuestion(body, signal, extraHeaders = {}) {
  // A human answer can take longer than fetch's response headers timeout.
  return new Promise((resolve, reject) => {
    const req = request(endpoint, { method: "POST", headers: { ...headers, ...extraHeaders }, signal, agent: false }, res => {
      let reply = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { reply += chunk; });
      res.once("error", reject);
      res.once("end", () => resolve({ status: res.statusCode, reply }));
    });
    req.once("error", reject);
    req.end(body);
  });
}

function toolError(text, code) {
  return { content: [{ type: "text", text }], isError: true, details: { yssErrorCode: code } };
}

async function callMcp(name, args, signal, longRunning = false, toolCallId = undefined) {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: Date.now(),
    method: "tools/call",
    params: { name, arguments: args }
  });
  const callHeaders = typeof toolCallId === "string" && toolCallId ? { "X-Yss-Tool-Call-Id": toolCallId } : {};
  try {
    let response;
    if (longRunning || name === "ask_bot_question" || name === "ask_structured_input" || name === "edit" || name === "write") {
      const { status, reply } = await requestQuestion(body, signal, callHeaders);
      if (status !== 200) return toolError("MCP HTTP " + status, "tool_unavailable");
      response = JSON.parse(reply);
    } else {
      const res = await fetch(endpoint, { method: "POST", headers: { ...headers, ...callHeaders }, body, signal });
      if (!res.ok) return toolError("MCP HTTP " + res.status, "tool_unavailable");
      response = await res.json();
    }
    if (response.error) return toolError(response.error.message || "MCP error", "tool_unavailable");
    const result = response.result;
    if (result.isError) return { ...result, details: { yssErrorCode: result.structuredContent?.errorCode } };
    return result;
  } catch (error) {
    if (signal?.aborted) throw error;
    return toolError("工作台工具连接中断。", "tool_connection_lost");
  }
}

export default function yssEditBridge(pi) {
  ${options.retryHook}
  ${installContextProjection}
  ${options.allowFileTools ? `
  pi.registerTool({
    name: "list_files",
    label: "列出文件",
    description: "列出工作区允许读取范围内的普通文件路径（最多 200 条）。",
    parameters: Type.Object({ dir: Type.Optional(Type.String()), inventory: Type.Optional(Type.Boolean({description: "盘点规格时按清单逐份核对本版状态"})) }),
    async execute(_id, args, signal) { return callMcp("list_files", args, signal); }
  });
  pi.registerTool({
    name: "read",
    label: "读取文件",
    description: "首次只传 path。续读时原样传入上一段提供的 offset 和完整 SHA-256 digest，不要猜测版本。",
    parameters: Type.Object({ path: Type.String(), offset: Type.Optional(Type.Integer({minimum:0})), digest: Type.Optional(Type.String({ pattern: "^[a-f0-9]{64}$", description: "仅续读时传入完整的 64 位小写十六进制版本" })) }),
    async execute(_id, args, signal) { return callMcp("read", args, signal); }
  });${options.readOnly ? '' : `
  pi.registerTool({
    name: "edit",
    label: "编辑文件",
    description: "替换允许范围内工程文件中的唯一匹配文本。",
    parameters: Type.Object({ path: Type.String(), oldText: Type.String(), newText: Type.String() }),
    async execute(_id, args, signal) { return callMcp("edit", args, signal); }
  });
  pi.registerTool({
    name: "write",
    label: "写入文件",
    description: "创建或写入允许范围内的工程文本文件。",
    parameters: Type.Object({ path: Type.String(), content: Type.String() }),
    async execute(_id, args, signal) { return callMcp("write", args, signal); }
  });`}` : ''}
  ${options.interactiveTools ? `
  pi.registerTool({
    name: "ask_bot_question",
    label: "询问用户",
    description: "任务必须由用户决定时，在本轮询问并等待答复。可用自然语言给出建议和可选答复（最多 5 项）。",
    parameters: Type.Object({
      prompt: Type.String({ description: "需要用户回答的具体问题" }),
      reason: Type.String({ description: "这个决定如何影响原任务" }),
      options: Type.Optional(Type.Array(Type.String({ description: "一种可选答复" }), { maxItems: 5 })),
    }),
    async execute(_id, args, signal) { return callMcp("ask_bot_question", args, signal); }
  });
  pi.registerTool({
    name: "update_plan",
    label: "更新计划",
    description: ${JSON.stringify('仅在复杂多步骤任务中汇报本轮实际步骤；简单单步任务无需调用；若调用失败请勿反复重试，直接继续主任务。每次提交完整字符串数组，每项可用 [进行中]/[已完成]/[待办] 前缀标明状态（如 ["[进行中] 读取目标页", "[待办] 验证删除功能"]）。')},
    parameters: Type.Object({
      steps: Type.Array(
        Type.String({ minLength: 1, maxLength: 512, description: "单步标题，支持 [进行中]/[已完成]/[待办] 或 [inProgress]/[completed]/[pending] 前缀，默认 pending" }),
        { minItems: 1, maxItems: 20 },
      ),
    }),
    async execute(_id, args, signal) { return callMcp("update_plan", args, signal); }
  });` : ''}
  ${options.structuredInputTools ? `
  pi.registerTool({
    name: "ask_structured_input",
    label: "结构化收集卡",
    description: "发起结构化交互收集卡（choice 单/多选、form 最多 6 字段短表单、draft 可编辑草稿、confirm 简单确认）；严禁索取密码、私钥或凭据。",
    parameters: Type.Object({
      cardType: Type.Union([Type.Literal("choice"), Type.Literal("form"), Type.Literal("draft"), Type.Literal("confirm")]),
      title: Type.String(),
      reason: Type.Optional(Type.String()),
      interaction: Type.Optional(${JSON.stringify(skillInteractionToolSchema(options.allowFileTools))}),
      multiSelect: Type.Optional(Type.Boolean()),
      options: Type.Optional(Type.Array(Type.Object({ label: Type.String(), description: Type.Optional(Type.String()) }))),
      fields: Type.Optional(Type.Array(Type.Object({
        id: Type.String(),
        label: Type.String(),
        type: Type.Union([Type.Literal("text"), Type.Literal("textarea"), Type.Literal("select"), Type.Literal("date")]),
        required: Type.Optional(Type.Boolean()),
        placeholder: Type.Optional(Type.String()),
        options: Type.Optional(Type.Array(Type.String())),
        defaultValue: Type.Optional(Type.String()),
      }), { maxItems: 6 })),
      draftLabel: Type.Optional(Type.String()),
      draftContent: Type.Optional(Type.String()),
      confirmPreview: Type.Optional(Type.String()),
      confirmActions: Type.Optional(Type.Array(Type.String(), { minItems: 2, maxItems: 3 })),
    }),
    async execute(_id, args, signal) { return callMcp("ask_structured_input", args, signal); }
  });` : ''}
  ${options.setupTools ? `
  pi.registerTool({
    name: "inspect_bot_setup",
    label: "盘点配置",
    description: "受控只读盘点当前工作台内置 Profile、就绪宿主模型、在用助手与频道（含稳定 ID）、文件夹与具权工程/已发现技能；不含私有记忆原文与凭据。",
    parameters: Type.Object({
      scope: Type.Optional(Type.Union([Type.Literal("overview"), Type.Literal("assistant"), Type.Literal("channel")])),
      id: Type.Optional(Type.String()),
      name: Type.Optional(Type.String()),
    }),
    async execute(_id, args, signal) { return callMcp("inspect_bot_setup", args, signal); }
  });
  pi.registerTool({
    name: "propose_bot_setup",
    label: "提交配置提案",
    description: "提交声明式批量配置变更提案（最多 10 项：create_assistant/update_assistant/create_channel/update_channel/create_folder；严禁归档或删除）；已有对象用稳定 ID 引用，同批新建按名向前引用；服务端干跑校验通过后呈现提案卡供用户人工确认。",
    parameters: Type.Object({
      summary: Type.String(),
      operations: Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1, maxItems: 10 }),
    }),
    async execute(_id, args, signal) { return callMcp("propose_bot_setup", args, signal); }
  });` : ''}
  ${options.homeWorkspaceTools || options.workspaceFileTools ? `
  pi.registerTool({
    name: "home_workspace",
    label: "Home 工程与规格",
    description: ${JSON.stringify(home.description)},
    parameters: ${JSON.stringify(home.inputSchema)},
    async execute(_id, args, signal) { return callMcp("home_workspace", args, signal, args.action === "select" || args.action === "run"); }
  });` : ''}
  ${options.verifierTools ? `
  pi.registerTool({
    name: "run_verifier",
    label: "运行受控验证",
    description: "运行当前 Mandate 已锁定的受控验证项（在隔离沙箱与凭据剥离环境下执行），返回退出码与日志摘要。",
    parameters: Type.Object({
      verifierId: Type.String({ description: "当前 Mandate 锁定的验证项 ID" }),
      target: Type.Optional(Type.String({ description: "可选结构化测试目标筛选参数" })),
    }),
    async execute(_id, args, signal) { return callMcp("run_verifier", args, signal); }
  });` : ''}
  ${options.readonlyRetrievalTools ? `
  pi.registerTool({
    name: "search_memory_and_history",
    label: "检索历史与记忆",
    description: "在当前会话合法权限作用域内只读检索历史问答、情景日志、已确认记忆/项目事实与交付验收摘要。",
    parameters: Type.Object({
      query: Type.Optional(Type.String({ description: "中英文关键词或多词空格交集检索词" })),
      scope: Type.Optional(Type.String({ description: "可选类型过滤" })),
      since: Type.Optional(Type.String({ description: "可选 ISO 起始时间" })),
      cursor: Type.Optional(Type.String({ description: "可选本会话翻页游标（15 分钟有效）" })),
    }),
    async execute(_id, args, signal) { return callMcp("search_memory_and_history", args, signal, true, _id); }
  });
  pi.registerTool({
    name: "read_project_wiki",
    label: "读取项目 Wiki",
    description: ${JSON.stringify(projectWikiDescription)},
    parameters: Type.Object({
      action: Type.Union([Type.Literal("list"), Type.Literal("search"), Type.Literal("read")]),
      target: Type.Optional(Type.Union([Type.Literal("project"), Type.Literal("home")])),
      path: Type.Optional(Type.String()),
      query: Type.Optional(Type.String()),
    }),
    async execute(_id, args, signal) { return callMcp("read_project_wiki", args, signal, false, _id); }
  });
  pi.registerTool({
    name: "read_skill",
    label: "读取启用技能",
    description: "读取已启用或本轮手选的技能正文及其允许的引用。",
    parameters: Type.Object({
      skillId: Type.String({ description: "本轮索引中的完整技能 ID。用 @index/1 分页查阅本轮可读 ID，按 next 续查。" }),
      reference: Type.Optional(Type.String({ description: "正文声明的 references/ 下 Markdown 相对路径。仅可读取该技能当前绑定来源中已校验的文档。" })),
    }),
    async execute(_id, args, signal) { return callMcp("read_skill", args, signal, false, _id); }
  });` : ''}
  ${options.wordDocumentTools ? `
  pi.registerTool({
    name: "read_word_document",
    label: "读取 Word 文档",
    description: "受控只读解析工作区、本轮下载目录或本轮暂存目录内的 Word (.docx) 文档，将标题、段落、表格、页眉页脚、批注与 {{占位符}} 提取为结构化 Markdown 供分析。",
    parameters: Type.Object({
      path: Type.String({ description: "工程工作区相对路径，或本轮下载/暂存目录内的 .docx 绝对路径" }),
      max_chars: Type.Optional(Type.Integer({ minimum: 1000, maximum: 60000, description: "可选最大返回字符数（默认 16000）" })),
      include_headers_footers: Type.Optional(Type.Boolean({ description: "是否包含页眉页脚（默认 true）" })),
      include_comments: Type.Optional(Type.Boolean({ description: "是否包含文档批注（默认 true）" })),
    }),
    async execute(_id, args, signal) { return callMcp("read_word_document", args, signal); }
  });
  pi.registerTool({
    name: "write_word_document",
    label: "生成 Word 文档",
    description: ${JSON.stringify('基于 .docx 模板（保留原样式/页眉页脚/表格，按段落替换 {{占位符}} 或追加 Markdown 内容）或从零生成标准 Word (.docx) 文档。支持写入工作区（output_target:"workspace"）或本轮隔离暂存目录（output_target:"staging"，可直接传给 cua_browser_set_input_files 上传且轮次结束自动清理）。')},
    parameters: Type.Object({
      output_path: Type.String({ description: "输出文件名（staging 如 report.docx）或工作区相对路径（workspace 如 docs/report.docx）" }),
      output_target: Type.Optional(Type.Union([Type.Literal("staging"), Type.Literal("workspace")])),
      template_path: Type.Optional(Type.String({ description: "可选源 .docx 模板路径（来自工作区或本轮下载目录）" })),
      replacements_json: Type.Optional(Type.String({ description: ${JSON.stringify('可选占位符替换映射 JSON 字符串，如 {"{{客户名称}}":"测试医院"}')} })),
      content_markdown: Type.Optional(Type.String({ description: "从零生成时的 Markdown 正文（支持 # 标题、列表与 | 表格 |）" })),
      append_markdown: Type.Optional(Type.String({ description: "基于模板时在文末追加的 Markdown 内容" })),
      title: Type.Optional(Type.String({ description: "从零生成时的文档标题元数据" })),
    }),
    async execute(_id, args, signal) { return callMcp("write_word_document", args, signal, true); }
  });` : ''}
  ${options.cuaTools?.length ? options.cuaTools.map(tool => `
  pi.registerTool({
    name: ${JSON.stringify(tool.name)},
    label: ${JSON.stringify(`桌面控制 · ${tool.name}`)},
    description: ${JSON.stringify(tool.description)},
    parameters: ${JSON.stringify(
      tool.inputSchema && typeof tool.inputSchema === 'object'
        ? tool.inputSchema
        : { type: 'object', properties: {}, additionalProperties: true },
    )},
    async execute(toolCallId, args, signal) { return callMcp(${JSON.stringify(tool.name)}, args ?? {}, signal, true, toolCallId); }
  });`).join('\n') : ''}
  ${[...(options.subagentTools ?? []).map(t => ({ t, label: '只读子代理', lr: true })), ...(options.delegationTools ?? []).map(t => ({ t, label: t.name === 'channel_home' ? '频道工程只读' : `跨 Bot 委派 · ${t.name}`, lr: true })), ...(options.gitTools ?? []).map(t => ({ t, label: '话题 Git · ' + t.name, lr: t.name === 'git_commit' || t.name === 'git_push' })), ...(options.ocrTools ?? []).map(t => ({ t, label: `只读代码审查 · ${t.name}`, lr: t.name === 'ocr_review' }))].map(({ t, label, lr }) => `
  pi.registerTool({
    name: ${JSON.stringify(t.name)}, label: ${JSON.stringify(label)}, description: ${JSON.stringify(t.description)},
    parameters: ${JSON.stringify(t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {}, additionalProperties: true })},
    async execute(toolCallId, args, signal) { return callMcp(${JSON.stringify(t.name)}, args ?? {}, signal, ${lr}, toolCallId); }
  });`).join('\n')}
}
`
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
        const tail = stderrRing.snapshot()
        failPrompt(new WorkbenchError('IO', `Pi 进程意外退出（code=${code ?? 'null'}）${tail ? `\n${tail}` : ''}`, 503))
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
              latestContextUsed = typeof current?.tokens === 'number' ? current.tokens : null
              latestContextSize = typeof current?.contextWindow === 'number' ? current.contextWindow : null
              queueEvent('acpContextUsage', {used:latestContextUsed, size:latestContextSize})
            }
            resolvePrompt()
            continue
          }
          if (evt.type === 'response' && evt.id === 's0') {
            if (promptSettled || stateReceived) continue
            if (promptAborted || evt.success !== true) {
              failPrompt(new WorkbenchError('NOT_READY', String(evt.error ?? '无法读取 Pi 状态'), 503))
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
            failPrompt(new WorkbenchError('IO', String(evt.error ?? 'Pi 请求被拒绝'), 503))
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
                    queueEvent('acpContextUsage', { used: latestContextUsed, size: latestContextSize })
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
                : stopReason === 'length' ? { errorCode: 'stream_incomplete', error: 'Pi 达到输出长度限制，答复不完整。' } : null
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
            const errorCode = isError && typeof code === 'string' && /^[a-zA-Z0-9_]{1,64}$/.test(code) ? code : undefined
            const prev = callId ? toolCallMeta.get(callId) : undefined
            if (callId) toolCallMeta.delete(callId)
            const durationMs = prev ? Math.max(0, Date.now() - prev.startedAt) : undefined
            const errorMsg = isError ? extractPiToolError(evt.result) : undefined
            const detail = isError ? extractPiToolErrorDetail(evt.result) : {}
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
      stderrTail: stderrRing.snapshot(),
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
    if (error instanceof WorkbenchError) {
      if (error instanceof PiModelFailure || error.code === 'CANCELED') throw error
      if (tail && !error.message.includes(tail)) {
        throw new WorkbenchError(error.code, `${error.message}\nPi stderr:\n${tail}`, error.status, error.context)
      }
      throw error
    }
    const msg = error instanceof Error ? error.message : String(error)
    throw new WorkbenchError('IO', tail && !msg.includes(tail) ? `${msg}\nPi stderr:\n${tail}` : msg, 503)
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
