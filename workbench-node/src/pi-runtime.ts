import { execFile, spawn, type ChildProcess } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  DSH_SANDBOX_EXEC_PATH,
  realpathChecked,
  StderrRingBuffer,
  type EditServerHandle,
} from './dsh-acp.js'
import { readLocal } from './paths.js'
import { cleanPiEnvironment, resolvePiLaunch, type PiLaunch } from './pi-environment.js'
import { opaqueId, sha256, WorkbenchError } from './protocol.js'

const execFileAsync = promisify(execFile)

const PI_CACHE_TTL_MS = 20_000
const PI_SETTINGS_LIMIT = 1024 * 1024
const RPC_BASE_ARGS = [
  '--mode',
  'rpc',
  '--offline',
  '--no-builtin-tools',
  '--no-extensions',
  '--no-mcp',
  '--no-approve',
  '--no-prompt-templates',
  '--no-context-files',
  '--no-themes',
  '--no-skills',
]

export interface PiModelSpec {
  provider: string
  id: string
  displayName?: string
  reasoning?: boolean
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
  executable: string | null
  nodeExecutable: string | null
  configDir: string | null
  model: { provider: string, id: string } | null
  thinkingLevels: string[]
  thinkingLevel: string | null
  contextWindow: number | null
  credentialsReady: boolean | null
  issue: string | null
  message: string | null
}

export interface PiProbeResult {
  status: PiRuntimeStatus
  models: PiModelSpec[]
  runtimeIdentity: string | null
}

type LocalPiProbe = PiProbeResult & { launch: PiLaunch | null }
type PiProbeOptions = { force?: boolean, selectedModel?: { provider: string, id: string } | null }

export interface PiPromptOptions {
  dataDir: string
  runId: string
  privateCwd: string
  sessionsDir?: string
  sessionFile?: string | null
  prompt: string
  model?: { provider: string, id: string } | null
  thinkingLevel?: string | null
  readOnly?: boolean
  editServer?: EditServerHandle
  signal?: AbortSignal
  onConfiguration?: (config: {
    host: 'pi'
    provider: string
    model: string
    version: string
    thinkingLevel: string | null
    readOnly: boolean
    runtimeIdentity: string
  }) => Promise<void> | void
  onText?: (chunk: string) => void
  onEvent?: (kind: string, payload: Record<string, unknown>) => Promise<void> | void
  onProcessSpawned?: (info: { pid: number, pgid: number }) => void
  onProcessExited?: () => void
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
  stderrTail: string
}

function readSettingsDefaultModel(configDir: string): {
  model: { provider: string, id: string } | null
  thinkingLevel: string | null
} {
  try {
    const raw = readLocal(join(configDir, 'settings.json'), PI_SETTINGS_LIMIT).toString('utf8')
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const provider = typeof parsed.defaultProvider === 'string' ? parsed.defaultProvider.trim() : ''
    const id = typeof parsed.defaultModel === 'string' ? parsed.defaultModel.trim() : ''
    const thinkingLevel =
      typeof parsed.defaultThinkingLevel === 'string' ? parsed.defaultThinkingLevel.trim() : null
    return {
      model: provider && id ? { provider, id } : null,
      thinkingLevel,
    }
  } catch {
    return { model: null, thinkingLevel: null }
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

async function checkPiCredentials(launch: PiLaunch, provider: string): Promise<{
  ready: boolean
  issue: string | null
  message: string | null
}> {
  try {
    const { stdout } = await execFileAsync(
      launch.command,
      [...launch.args, 'auth', 'check', '--provider', provider, '--json', '--no-refresh'],
      { cwd: tmpdir(), env: cleanPiEnvironment(launch), timeout: 6_000 },
    )
    const parsed = JSON.parse(stdout.trim()) as { status?: string, reason?: string }
    if (parsed.status === 'ready') return { ready: true, issue: null, message: null }
    if (parsed.reason === 'provider_not_found') {
      return { ready: false, issue: 'modelUnavailable', message: `本机 Pi 中未找到模型提供方 ${provider}。` }
    }
    return {
      ready: false,
      issue: 'credentials',
      message: `Pi 未找到 ${provider} 的有效凭证，请先在本机 Pi 中登录或配置 API Key。`,
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return { ready: false, issue: 'credentials', message: `无法校验 Pi 凭证：${msg}` }
  }
}

interface PiCacheEntry {
  key: string
  expiresAt: number
  result: LocalPiProbe
}

let piCache: PiCacheEntry | null = null
const piInFlight = new Map<string, Promise<LocalPiProbe>>()

function statTag(path: string): string {
  try {
    const st = statSync(path)
    return `${st.dev}:${st.ino}:${st.mtimeMs}:${st.size}`
  } catch {
    return 'missing'
  }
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
    const models: PiModelSpec[] = []
    for (const m of rawModels) {
      if (!m || typeof m !== 'object') continue
      const row = m as Record<string, unknown>
      if (typeof row.provider === 'string' && typeof row.id === 'string') {
        models.push({
          provider: row.provider,
          id: row.id,
          ...(typeof row.name === 'string' ? { displayName: row.name } : {}),
          ...(typeof row.reasoning === 'boolean' ? { reasoning: row.reasoning } : {}),
        })
      }
    }
    models.sort((a, b) => a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id))

    const settingsDefault = readSettingsDefaultModel(configDir)
    const stateModel = stateRes.model as { provider?: string, id?: string, contextWindow?: number } | undefined
    const defaultModel =
      settingsDefault.model ??
      (typeof stateModel?.provider === 'string' && typeof stateModel?.id === 'string'
        ? { provider: stateModel.provider, id: stateModel.id }
        : models[0]
          ? { provider: models[0].provider, id: models[0].id }
          : null)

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
        executable,
        nodeExecutable: launch.args.length ? launch.command : null,
        configDir,
        model: defaultModel,
        thinkingLevels,
        thinkingLevel,
        contextWindow: typeof stateModel?.contextWindow === 'number' ? stateModel.contextWindow : null,
        credentialsReady: credCheck.ready,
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
  return { status, models, runtimeIdentity }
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
    launch = await resolvePiLaunch([canonicalDir], options.force === true)
  } catch (cause) {
    discoveryError = cause instanceof WorkbenchError ? cause.message : '无法读取本机 Pi 环境。'
  }
  const configDir = launch?.configDir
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
  options: { readOnly: boolean, allowFileTools: boolean, interactiveTools: boolean, verifierTools: boolean },
): string {
  return `import { Type } from "typebox";

async function callMcp(name, args, signal) {
  const res = await fetch("http://127.0.0.1:${port}/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": ${JSON.stringify(`Bearer ${token}`)}
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name, arguments: args }
    }),
    signal
  });
  if (!res.ok) return { content: [{ type: "text", text: "MCP HTTP " + res.status }], isError: true };
  const body = await res.json();
  if (body.error) return { content: [{ type: "text", text: body.error.message || "MCP error" }], isError: true };
  return body.result;
}

export default function yssEditBridge(pi) {
  ${options.allowFileTools ? `
  pi.registerTool({
    name: "list_files",
    label: "列出文件",
    description: "列出工作区允许读取范围内的普通文件路径（最多 200 条）。",
    parameters: Type.Object({ dir: Type.Optional(Type.String()) }),
    async execute(_id, args, signal) { return callMcp("list_files", args, signal); }
  });
  pi.registerTool({
    name: "read",
    label: "读取文件",
    description: "读取允许范围内的工程文本文件。",
    parameters: Type.Object({ path: Type.String() }),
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
    description: "在复杂任务中报告本轮实际步骤。每次提交完整列表，随执行更新状态。",
    parameters: Type.Object({
      steps: Type.Array(Type.Object({
        title: Type.String({ minLength: 1, maxLength: 512 }),
        status: Type.Union([Type.Literal("pending"), Type.Literal("inProgress"), Type.Literal("completed")]),
      }), { minItems: 1, maxItems: 20 }),
    }),
    async execute(_id, args, signal) { return callMcp("update_plan", args, signal); }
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

  const runReal = realpathChecked(mkdtempSync(join(tmpdir(), 'yss-pi-run-')))
  chmodSync(runReal, 0o700)
  const isolatedConfigDir = join(runReal, 'pi-agent')
  mkdirSync(isolatedConfigDir, { recursive: true, mode: 0o700 })
  try {
    for (const entry of readdirSync(launch.configDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const dest = join(isolatedConfigDir, entry.name)
      copyFileSync(join(launch.configDir, entry.name), dest)
      chmodSync(dest, 0o600)
    }
  } catch {
    // Missing or optional config entries fall back cleanly inside isolated directory.
  }
  mkdirSync(options.privateCwd, { recursive: true, mode: 0o700 })
  if (options.sessionsDir) mkdirSync(options.sessionsDir, { recursive: true, mode: 0o700 })

  let extPath: string | null = null
  if (options.editServer) {
    extPath = join(runReal, 'yss-edit-ext.mjs')
    writeFileSync(
      extPath,
      buildPiEditExtensionSource(options.editServer.port, options.editServer.token, {
        readOnly: Boolean(options.readOnly),
        allowFileTools: options.editServer.allowFileTools,
        interactiveTools: options.editServer.interactiveTools,
        verifierTools: options.editServer.verifierTools,
      }),
      { mode: 0o600 },
    )
  }

  const model = options.model ?? probe.status.model!
  const thinkingLevel = options.thinkingLevel ?? probe.status.thinkingLevel
  const piArgs = [
    ...RPC_BASE_ARGS,
    '--provider',
    model.provider,
    '--model',
    model.id,
    ...(thinkingLevel ? ['--thinking', thinkingLevel] : []),
    ...(options.sessionsDir ? ['--session-dir', realpathChecked(options.sessionsDir)] : ['--no-session']),
    ...(options.sessionFile && existsSync(options.sessionFile) ? ['--session', realpathChecked(options.sessionFile)] : []),
    ...(extPath ? ['--extension', extPath] : []),
  ]

  let spawnCmd = launch.command
  let spawnArgs = [...launch.args, ...piArgs]
  if (process.platform !== 'darwin' || !existsSync(DSH_SANDBOX_EXEC_PATH)) {
    throw new WorkbenchError('NOT_READY', '当前宿主平台缺少 Pi 受控沙箱隔离能力（Fail-Closed）。', 503)
  }
  {
    const readableRoots = resolvePiReadableRoots(launch.executable)
    const cwdReal = realpathChecked(options.privateCwd)
    const hostKeychains = join(homedir(), 'Library', 'Keychains')
    const netRule = options.editServer
      ? `(allow network-outbound (remote tcp "*:443") (remote tcp "*:53") (remote udp "*:53") (remote unix-socket (literal "/private/var/run/mDNSResponder")) (remote tcp "localhost:${options.editServer.port}"))`
      : '(allow network-outbound (remote tcp "*:443") (remote tcp "*:53") (remote udp "*:53") (remote unix-socket (literal "/private/var/run/mDNSResponder")))'
    const piRootParams = readableRoots.map((_, idx) => `(subpath (param "PI_ROOT_${idx}"))`).join(' ')
    let sb = `(version 1)(deny default)(import "system.sb")(allow process-fork process-exec*)(allow signal (target same-sandbox))(allow sysctl-read)(allow mach-lookup)(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.security.agent") (global-name "com.apple.secd") (global-name-prefix "com.apple.security."))(allow file-read-metadata file-test-existence)`
    const nodeRule = launch.node ? '(literal (param "PI_NODE"))' : ''
    sb += `(allow file-read* file-map-executable (subpath "/usr") (subpath "/bin") (subpath "/sbin") (subpath "/System") (subpath "/Library/Apple") (subpath "/Library/Frameworks") (subpath "/opt") (subpath "/private/etc") (subpath "/private/var/run") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") ${piRootParams} ${nodeRule} (subpath (param "PROJECT")))`
    sb += `(allow file-read* file-write* (subpath (param "RUN_ROOT")))`
    sb += `(allow file-write-data (literal "/dev/null"))`
    if (options.sessionsDir) sb += `(allow file-read* file-write* (subpath (param "SESSIONS")))`
    sb += `(deny file-read* file-write* (subpath "/Library/Keychains") (subpath (param "HOST_KEYCHAINS")))`
    sb += netRule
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
    cwd: realpathChecked(options.privateCwd),
    env: cleanPiEnvironment(launch, isolatedConfigDir),
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  })
  if (typeof child.pid === 'number' && child.pid > 0) {
    options.onProcessSpawned?.({ pid: child.pid, pgid: child.pid })
  }
  const killPiGroup = (sig: NodeJS.Signals) => {
    if (process.platform !== 'win32' && typeof child.pid === 'number' && child.pid > 0) {
      try {
        process.kill(-child.pid, sig)
        return
      } catch {
        // Fallback to direct child kill.
      }
    }
    try {
      child.kill(sig)
    } catch {
      // Ignore already exited child.
    }
  }

  let stdoutBuf = ''
  let fullText = ''
  let finalReason = 'end_turn'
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
      runtimeIdentity: probe.runtimeIdentity,
    })

    let emittedMessage = false
    let totalTokensUsed = 0
    let outputTokens = 0
    const stateDone = await new Promise<Record<string, unknown>>((resolveState, rejectState) => {
      let stateSettled = false
      const promptId = 'p1'
      let promptSettled = false
      let promptAborted = false
      let abortTimer: ReturnType<typeof setTimeout> | undefined
      let resolvePrompt!: (r: void) => void
      let rejectPrompt!: (e: Error) => void
      let itemSeq = 0
      let currentReasoning: { id: string, text: string, startedAt: number } | null = null
      let currentMessage: { id: string, text: string } | null = null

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

      const promptPromise = new Promise<void>((res, rej) => {
        resolvePrompt = res
        rejectPrompt = rej
      })

      const cleanupTimersAndSignal = () => {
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
          if (child.exitCode === null) killPiGroup('SIGTERM')
        }, 500)
        abortTimer.unref()
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      if (options.signal?.aborted) onAbort()

      child.stderr?.on('data', (c: Buffer) => stderrRing.append(c))
      child.on('error', (err) => {
        cleanupTimersAndSignal()
        if (!stateSettled) {
          stateSettled = true
          rejectState(promptAborted ? new WorkbenchError('CANCELED', 'Pi 本轮已停止。', 409) : err)
        } else if (!promptSettled) {
          promptSettled = true
          rejectPrompt(promptAborted ? new WorkbenchError('CANCELED', 'Pi 本轮已停止。', 409) : err)
        }
      })
      child.on('exit', (code) => {
        cleanupTimersAndSignal()
        const tail = stderrRing.snapshot()
        const err = promptAborted
          ? new WorkbenchError('CANCELED', 'Pi 本轮已停止。', 409)
          : new WorkbenchError('IO', `Pi 进程意外退出（code=${code ?? 'null'}）${tail ? `\n${tail}` : ''}`, 503)
        if (!stateSettled) {
          stateSettled = true
          rejectState(err)
        } else if (!promptSettled) {
          promptSettled = true
          rejectPrompt(err)
        }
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

          if (evt.type === 'response' && evt.id === 's0') {
            if (evt.success !== true) {
              stateSettled = true
              rejectState(new WorkbenchError('NOT_READY', String(evt.error ?? '无法读取 Pi 状态'), 503))
              return
            }
            const data = (evt.data ?? {}) as Record<string, unknown>
            if (typeof data.sessionId === 'string' && data.sessionId) sessionId = data.sessionId
            if (typeof data.sessionFile === 'string' && data.sessionFile) sessionFile = data.sessionFile
            stateSettled = true
            options.editServer?.arm()
            child.stdin?.write(JSON.stringify({ id: promptId, type: 'prompt', message: options.prompt }) + '\n')
            resolveState({ data, promptPromise })
            continue
          }

          if (evt.type === 'response' && evt.id === promptId && evt.success !== true) {
            if (!promptSettled) {
              promptSettled = true
              rejectPrompt(new WorkbenchError('IO', String(evt.error ?? 'Pi 请求被拒绝'), 503))
            }
            continue
          }

          if (evt.type === 'message_start') {
            const msg = evt.message as Record<string, unknown> | undefined
            if (msg?.role === 'assistant') {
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
                const total = typeof usage.totalTokens === 'number' && Number.isFinite(usage.totalTokens)
                  ? usage.totalTokens
                  : (Number(usage.input ?? 0) + Number(usage.output ?? 0) + Number(usage.cacheRead ?? 0) + Number(usage.cacheWrite ?? 0))
                if (Number.isFinite(total) && total > 0) totalTokensUsed += Math.round(total)
                const output = Number(usage.output ?? 0)
                if (Number.isFinite(output) && output > 0) outputTokens += Math.round(output)
              }
              const stopReason = typeof msg.stopReason === 'string' ? msg.stopReason : 'stop'
              if (stopReason === 'error') {
                finalReason = 'error'
              } else if (stopReason === 'length') {
                finalReason = 'length'
              } else if (stopReason === 'aborted') {
                finalReason = 'aborted'
              }
              modelCallOpen = false
              queueEvent('botModelCall', { index: modelCallIndex, status: stopReason === 'error' ? 'failed' : 'completed' })
              modelCallIndex += 1
            }
            continue
          }

          if (evt.type === 'tool_execution_start') {
            closeReasoning()
            closeMessage()
            const callId = typeof evt.toolCallId === 'string' ? evt.toolCallId : `tool-${Date.now()}`
            const op = typeof evt.toolName === 'string' ? evt.toolName : 'tool'
            queueEvent('piTool', { id: callId, operation: op, name: op, status: 'running' })
            continue
          }

          if (evt.type === 'tool_execution_end') {
            const callId = typeof evt.toolCallId === 'string' ? evt.toolCallId : ''
            const op = typeof evt.toolName === 'string' ? evt.toolName : 'tool'
            const isError = evt.isError === true
            queueEvent('piTool', { id: callId, operation: op, name: op, status: isError ? 'failed' : 'completed', isError })
            continue
          }

          if (evt.type === 'agent_settled') {
            closeReasoning()
            closeMessage()
            const aborted = evt.aborted === true
            if (!promptSettled) {
              promptSettled = true
              cleanupTimersAndSignal()
              if (aborted || finalReason === 'aborted') {
                rejectPrompt(new WorkbenchError('CANCELED', 'Pi 本轮已停止。', 409))
              } else if (finalReason === 'error') {
                rejectPrompt(new WorkbenchError('IO', 'Pi 本轮模型调用失败。', 503))
              } else {
                resolvePrompt()
              }
            }
          }
        }
      })

      child.stdin?.write(JSON.stringify({ id: 's0', type: 'get_state' }) + '\n')
    })

    const promptWait = stateDone.promptPromise as Promise<void>
    await promptWait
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
      stderrTail: stderrRing.snapshot(),
    }
  } catch (error) {
    if (modelCallOpen) {
      modelCallOpen = false
      const isCancel = options.signal?.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
      queueEvent('botModelCall', { index: modelCallIndex, status: isCancel ? 'stopped' : 'failed' })
      await eventQueue
    }
    const tail = stderrRing.snapshot()
    if (error instanceof WorkbenchError) {
      if (tail && !error.message.includes(tail)) {
        throw new WorkbenchError(error.code, `${error.message}\nPi stderr:\n${tail}`, error.status, error.context)
      }
      throw error
    }
    const msg = error instanceof Error ? error.message : String(error)
    throw new WorkbenchError('IO', tail && !msg.includes(tail) ? `${msg}\nPi stderr:\n${tail}` : msg, 503)
  } finally {
    options.editServer?.disarm()
    if (options.editServer) await options.editServer.waitSettled(2_000)
    if (child.exitCode === null) {
      killPiGroup('SIGTERM')
      await new Promise<void>(done => setTimeout(done, 300))
      if (child.exitCode === null) killPiGroup('SIGKILL')
    }
    options.onProcessExited?.()
    rmSync(runRoot, { recursive: true, force: true })
  }
}
