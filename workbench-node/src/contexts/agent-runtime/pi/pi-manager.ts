import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { inside, missing, publishPrivateFile, readLocal } from '../../../kernel/app-paths.js'
import { WorkbenchError } from '../../../protocol.js'
import {
  compareSemver,
  findBuiltinExtension,
  findCuratedExtension,
  isPiVersionCompatible,
  normalizePackageIdFromSource,
  parseSemver,
  PI_BUILTIN_SPECS,
  PI_CURATED_EXTENSIONS,
  PI_MIN_COMPATIBLE_VERSION,
  PI_PACKAGE_NAME,
  PI_RECOMMENDED_VERSION,
  PI_ROLE_PRESETS,
  PI_UNMANAGED_BUILTINS,
  type PiRolePresetSpec,
} from './pi-catalog.js'
import {
  cleanPiEnvironment,
  inspectPiInstallations,
  resolvePiLaunch,
  type PiInstallationsSnapshot,
  type PiLaunch,
} from './pi-environment.js'
import {
  inspectSharedPiExtensions,
  inspectWebAccessConfig,
  readSharedPiSettings,
  resolveTurnExtensionPlan,
  type SharedExtensionsInspection,
  type TurnExtensionPlan,
  type WebAccessConfigSummary,
} from './pi-extensions-resolver.js'
import { clearPiProbeCache, probePi, type PiRuntimeStatus } from './pi-runtime.js'
import {
  ensurePiToolsDirectory,
  piToolsDirectory,
  readManagedPiActiveState,
  readPiWorkbenchConfig,
  resolveActiveManagedPi,
  validateNetworkUrl,
  verifyManagedPiReleaseDir,
  writeManagedPiActiveState,
  writePiWorkbenchConfig,
  type ManagedPiReleaseRecord,
  type PiPreferredSource,
  type PiWorkbenchConfig,
} from './pi-workbench-config.js'
import type { AgentExtensionPolicy, AgentSandboxMode } from '../types.js'

const execFileAsync = promisify(execFile)
const MAX_JOBS_RETAINED = 30
const MAX_LOG_LINES = 400
const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org'

export type PiOpsJobKind =
  | 'pi_install'
  | 'pi_update'
  | 'pi_rollback'
  | 'wizard_setup'
  | 'preset_install'
  | 'extension_install'
  | 'extension_uninstall'
  | 'extension_update'

export type PiOpsJobStatus =
  | 'running'
  | 'completed'
  | 'partial_success'
  | 'failed'
  | 'canceled'
  | 'interrupted'

export interface PiOpsStepStatus {
  readonly id: string
  readonly label: string
  status: 'pending' | 'running' | 'completed' | 'skipped' | 'failed'
  detail?: string
}

export interface PiOpsPackageOutcome {
  readonly id: string
  readonly status: 'installed' | 'skipped' | 'failed'
  readonly message?: string
}

export interface PiOpsJobRecord {
  readonly id: string
  readonly kind: PiOpsJobKind
  readonly title: string
  status: PiOpsJobStatus
  readonly startedAt: string
  updatedAt: string
  finishedAt: string | null
  steps: PiOpsStepStatus[]
  packageOutcomes: PiOpsPackageOutcome[]
  logs: string[]
  error: string | null
  piActivatedVersion: string | null
  cancelRequested: boolean
}

export interface PiPrerequisiteStatus {
  readonly bun: {
    readonly available: boolean
    readonly version: string | null
    readonly meetsMin: boolean
  }
  readonly lspServers: readonly {
    readonly name: string
    readonly language: string
    readonly available: boolean
  }[]
}

export interface PiRuntimeOverview {
  readonly status: PiRuntimeStatus
  readonly installations: {
    readonly envOverride: string | null
    readonly external: PiInstallationsSnapshot['external']
    readonly managed: {
      readonly version: string
      readonly installedAt: string
      readonly source: 'registry' | 'offline_tarball'
      readonly previous: ManagedPiReleaseRecord | null
    } | null
    readonly preferredSource: PiPreferredSource
    readonly activeSource: PiInstallationsSnapshot['activeSource']
    readonly npmAvailable: boolean
    readonly configDir: string | null
  }
  readonly config: PiWorkbenchConfig
  readonly extensions: SharedExtensionsInspection
  readonly unmanagedBuiltins: readonly string[]
  readonly prerequisites: PiPrerequisiteStatus
  readonly activeJob: PiOpsJobRecord | null
  readonly recentJobs: readonly PiOpsJobRecord[]
  readonly recommendedVersion: string
  readonly minCompatibleVersion: string
  readonly hasBlockingBotJobs: boolean
}

export interface PiUpdatesCheckResult {
  readonly checkedAt: string
  readonly registry: string
  readonly pi: {
    readonly currentVersion: string | null
    readonly latestVersion: string | null
    readonly updateAvailable: boolean
    readonly compatible: boolean
    readonly error?: string
  }
  readonly extensions: readonly {
    readonly id: string
    readonly currentVersion: string | null
    readonly latestVersion: string | null
    readonly updateAvailable: boolean
    readonly error?: string
  }[]
}

export interface PiManagerOptions {
  readonly dataDir: string
  readonly hasBlockingPiBotJobs?: () => { readonly blocked: boolean, readonly reason: string | null, readonly count: number }
  readonly onJobChanged?: (job: PiOpsJobRecord) => void
}

function jobsFilePath(dataDir: string): string {
  return join(piToolsDirectory(dataDir), 'pi-ops-jobs.json')
}

function commandExistsOnPath(name: string, pathEnv: string): string | null {
  const sep = process.platform === 'win32' ? ';' : ':'
  for (const dir of pathEnv.split(sep).filter(Boolean)) {
    const candidate = join(dir, name)
    try {
      const real = realpathSync(candidate)
      if (statSync(real).isFile()) return real
    } catch { /* ignore */ }
  }
  return null
}

async function detectPrerequisites(pathEnv: string): Promise<PiPrerequisiteStatus> {
  let bunAvailable = false
  let bunVersion: string | null = null
  let bunMeetsMin = false
  const bunBin = commandExistsOnPath(process.platform === 'win32' ? 'bun.exe' : 'bun', pathEnv)
  if (bunBin) {
    try {
      const { stdout } = await execFileAsync(bunBin, ['--version'], { cwd: tmpdir(), timeout: 4_000 })
      bunVersion = stdout.trim().replace(/^v/i, '') || null
      bunAvailable = Boolean(bunVersion)
      const parsed = parseSemver(bunVersion)
      const minBun = parseSemver('1.4.0')!
      bunMeetsMin = Boolean(parsed && compareSemver(parsed, minBun) >= 0)
    } catch {
      bunAvailable = false
    }
  }

  const lspCandidates: Array<{ name: string, bins: string[], language: string }> = [
    { name: 'typescript-language-server', bins: ['typescript-language-server'], language: 'TypeScript / JavaScript' },
    { name: 'jdtls', bins: ['jdtls'], language: 'Java' },
    { name: 'pyright', bins: ['pyright-langserver', 'pyright'], language: 'Python' },
    { name: 'rust-analyzer', bins: ['rust-analyzer'], language: 'Rust' },
    { name: 'gopls', bins: ['gopls'], language: 'Go' },
  ]
  const lspServers = lspCandidates.map(item => ({
    name: item.name,
    language: item.language,
    available: item.bins.some(bin => Boolean(commandExistsOnPath(process.platform === 'win32' ? `${bin}.exe` : bin, pathEnv))),
  }))

  return {
    bun: { available: bunAvailable, version: bunVersion, meetsMin: bunMeetsMin },
    lspServers,
  }
}

function validateExternalLocalPath(rawPath: string, dataDir: string, label: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed || !isAbsolute(trimmed) || trimmed.includes('\0') || trimmed.split(/[\\/]/).includes('..')) {
    throw new WorkbenchError('INVALID_INPUT', `${label}必须为合法的本机绝对路径且不含上级目录跳转。`)
  }
  let stat
  try {
    stat = lstatSync(trimmed)
  } catch {
    throw new WorkbenchError('INVALID_INPUT', `${label}不存在或无法访问：${trimmed}`)
  }
  if (stat.isSymbolicLink()) {
    throw new WorkbenchError('UNSAFE_PATH', `${label}不允许使用符号链接。`)
  }
  const real = realpathSync(trimmed)
  const canonicalData = existsSync(dataDir) ? realpathSync(dataDir) : resolve(dataDir)
  if (inside(canonicalData, real)) {
    throw new WorkbenchError('UNSAFE_PATH', `${label}不能指向工作台私有数据目录内部。`)
  }
  return real
}

function buildNetworkEnv(baseEnv: Record<string, string>, config: PiWorkbenchConfig, override?: {
  readonly registry?: string | null
  readonly proxy?: string | null
}): Record<string, string> {
  const env: Record<string, string> = { ...baseEnv }
  const registry = override?.registry !== undefined ? override.registry : config.registry
  const proxy = override?.proxy !== undefined ? override.proxy : config.proxy
  if (registry) {
    env.npm_config_registry = registry
    env.NPM_CONFIG_REGISTRY = registry
  }
  if (proxy) {
    env.HTTP_PROXY = proxy
    env.HTTPS_PROXY = proxy
    env.http_proxy = proxy
    env.https_proxy = proxy
  }
  env.npm_config_ignore_scripts = 'true'
  env.NPM_CONFIG_IGNORE_SCRIPTS = 'true'
  env.npm_config_audit = 'false'
  env.npm_config_fund = 'false'
  return env
}

function runSubprocessLogged(input: {
  readonly command: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: Record<string, string>
  readonly signal: AbortSignal
  readonly onLog: (line: string) => void
  readonly timeoutMs?: number
}): Promise<{ readonly code: number, readonly stdout: string, readonly stderr: string }> {
  return new Promise((resolveDone, rejectDone) => {
    if (input.signal.aborted) {
      rejectDone(new WorkbenchError('CANCELED', '操作已取消。', 409))
      return
    }
    const child: ChildProcess = spawn(input.command, [...input.args], {
      cwd: input.cwd,
      env: input.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    let lineBuf = ''

    const killTree = (sig: NodeJS.Signals) => {
      if (child.exitCode !== null) return
      if (process.platform !== 'win32' && typeof child.pid === 'number' && child.pid > 0) {
        try {
          process.kill(-child.pid, sig)
          return
        } catch { /* fallback */ }
      }
      try { child.kill(sig) } catch { /* ignore */ }
    }

    const flushLines = (chunk: string) => {
      lineBuf += chunk
      const parts = lineBuf.split(/\r?\n/)
      lineBuf = parts.pop() ?? ''
      for (const p of parts) {
        const clean = p.trim()
        if (clean) input.onLog(clean)
      }
    }

    const onAbort = () => {
      killTree('SIGTERM')
      setTimeout(() => killTree('SIGKILL'), 600).unref()
    }
    input.signal.addEventListener('abort', onAbort, { once: true })

    const timer = input.timeoutMs
      ? setTimeout(() => {
          killTree('SIGTERM')
          if (!settled) {
            settled = true
            input.signal.removeEventListener('abort', onAbort)
            rejectDone(new WorkbenchError('TIMEOUT', '命令执行超时。', 504))
          }
        }, input.timeoutMs)
      : null

    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
      flushLines(chunk)
    })
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk
      flushLines(chunk)
    })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      input.signal.removeEventListener('abort', onAbort)
      rejectDone(err)
    })
    child.on('close', (code) => {
      if (lineBuf.trim()) input.onLog(lineBuf.trim())
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      input.signal.removeEventListener('abort', onAbort)
      if (input.signal.aborted) {
        rejectDone(new WorkbenchError('CANCELED', '操作已取消。', 409))
        return
      }
      resolveDone({ code: code ?? 1, stdout, stderr })
    })
  })
}

async function verifyStagedPiFourSteps(input: {
  readonly stageDir: string
  readonly expectedVersion?: string
  readonly nodeExecutable: string
  readonly configDir: string
  readonly pathEnv: string
  readonly signal: AbortSignal
  readonly onLog: (line: string) => void
}): Promise<{ readonly entry: string, readonly version: string }> {
  // Step 1: Manifest, package identity, compatible version & bin entry check
  input.onLog('核验 1/4：校验包清单、版本区间与入口路径…')
  const verified = verifyManagedPiReleaseDir(input.stageDir, input.expectedVersion)
  input.onLog(`已核验包 ${PI_PACKAGE_NAME}@${verified.version}`)

  const launch: PiLaunch = {
    executable: verified.entry,
    command: input.nodeExecutable,
    args: [verified.entry],
    node: input.nodeExecutable,
    configDir: input.configDir,
    path: input.pathEnv,
    source: 'managed',
    managedReleaseDir: input.stageDir,
  }

  // Step 2: `--version` execution check
  input.onLog('核验 2/4：验证可执行版本输出…')
  const tempRoot = mkdtempSync(join(tmpdir(), 'yss-pi-verify-'))
  try {
    const verRes = await runSubprocessLogged({
      command: launch.command,
      args: [...launch.args, '--version'],
      cwd: tempRoot,
      env: cleanPiEnvironment(launch, join(tempRoot, 'agent')),
      signal: input.signal,
      onLog: () => {},
      timeoutMs: 12_000,
    })
    const actualVer = verRes.stdout.trim().replace(/^v/i, '')
    if (verRes.code !== 0 || actualVer !== verified.version) {
      throw new WorkbenchError('NOT_READY', `版本核验失败：期望 ${verified.version}，实际输出 "${actualVer || verRes.stderr.trim()}"。`, 503)
    }

    // Step 3: Isolated RPC handshake (`get_state` + `get_available_models`)
    input.onLog('核验 3/4：执行基础 RPC 状态与模型列表握手…')
    const runRpcHandshake = (extraArgs: readonly string[]) =>
      new Promise<void>((resolveOk, rejectErr) => {
        if (input.signal.aborted) return rejectErr(new WorkbenchError('CANCELED', '操作已取消。', 409))
        const child = spawn(
          launch.command,
          [
            ...launch.args,
            '--mode', 'rpc', '--offline', '--no-session', '--no-builtin-tools',
            '--no-extensions', '--no-mcp', '--no-approve', '--no-prompt-templates',
            '--no-context-files', '--no-themes', '--no-skills',
            ...extraArgs,
          ],
          { cwd: tempRoot, env: cleanPiEnvironment(launch, join(tempRoot, 'agent')), stdio: ['pipe', 'pipe', 'pipe'] },
        )
        let buf = ''
        let errOut = ''
        const got = new Set<string>()
        let done = false
        const finish = (err?: Error) => {
          if (done) return
          done = true
          clearTimeout(timer)
          if (child.exitCode === null) child.kill('SIGTERM')
          if (err) rejectErr(err)
          else resolveOk()
        }
        const timer = setTimeout(() => finish(new WorkbenchError('TIMEOUT', `Pi RPC 握手超时：${errOut.slice(0, 300)}`, 504)), 15_000)
        child.stderr?.setEncoding('utf8').on('data', (c: string) => { errOut += c })
        child.on('error', e => finish(e))
        child.on('exit', code => {
          if (!done) finish(new WorkbenchError('NOT_READY', `Pi RPC 握手提前退出（code=${code}）：${errOut.slice(0, 300)}`, 503))
        })
        child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
          buf += chunk
          const lines = buf.split('\n')
          buf = lines.pop() ?? ''
          for (const line of lines) {
            if (!line.trim()) continue
            try {
              const msg = JSON.parse(line) as { type?: string, id?: string, success?: boolean, error?: string }
              if (msg.type === 'response' && (msg.id === 's' || msg.id === 'm')) {
                if (msg.success !== true) {
                  finish(new WorkbenchError('NOT_READY', `Pi RPC 握手返回失败：${msg.error ?? '未知错误'}`, 503))
                  return
                }
                got.add(msg.id)
                if (got.has('s') && got.has('m')) finish()
              }
            } catch { /* ignore */ }
          }
        })
        child.stdin?.write(JSON.stringify({ id: 's', type: 'get_state' }) + '\n')
        child.stdin?.write(JSON.stringify({ id: 'm', type: 'get_available_models' }) + '\n')
      })

    await runRpcHandshake([])

    // Step 4: Minimal YSS read-only bridge extension handshake
    input.onLog('核验 4/4：验证工作台只读工具扩展握手…')
    const probeExtPath = join(tempRoot, 'yss-verify-ext.mjs')
    writeFileSync(
      probeExtPath,
      `import { Type } from "typebox";\nexport default function yssVerify(pi) {\n  pi.registerTool({\n    name: "yss_verify_ping",\n    label: "核验",\n    description: "只读核验探针",\n    parameters: Type.Object({}),\n    async execute() { return { content: [{ type: "text", text: "ok" }] }; }\n  });\n}\n`,
      { mode: 0o600 },
    )
    await runRpcHandshake(['--extension', probeExtPath])
    input.onLog('四步激活核验全部通过。')
    return verified
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

function updateSharedSettingsJson(configDir: string, mutate: (settings: Record<string, unknown>) => void): void {
  mkdirSync(configDir, { recursive: true, mode: 0o700 })
  const settingsPath = join(configDir, 'settings.json')
  let settingsObj: Record<string, unknown> = {}
  if (existsSync(settingsPath)) {
    const raw = readFileSync(settingsPath, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      settingsObj = parsed as Record<string, unknown>
    }
  }
  mutate(settingsObj)
  publishPrivateFile(settingsPath, JSON.stringify(settingsObj, null, 2))
}

function setBuiltinRuleInSettings(settings: Record<string, unknown>, builtinId: string, enabled: boolean): void {
  const prev = Array.isArray(settings.extensions)
    ? settings.extensions.filter((item): item is string => typeof item === 'string')
    : []
  const filtered = prev.filter(rule => rule !== `-${builtinId}` && rule !== `!${builtinId}` && rule !== `+${builtinId}` && rule !== builtinId)
  if (!enabled) filtered.push(`-${builtinId}`)
  settings.extensions = filtered
}

function ensureWebAccessSafeDefaults(configDir: string, forceOverride = false): void {
  mkdirSync(configDir, { recursive: true, mode: 0o700 })
  const filePath = join(configDir, 'web-search.json')
  let obj: Record<string, unknown> = {}
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>
      }
    } catch {
      obj = {}
    }
  }
  let changed = false
  if (forceOverride || obj.autoOpenBrowser === undefined) {
    if (obj.autoOpenBrowser !== false) { obj.autoOpenBrowser = false; changed = true }
  }
  if (forceOverride || obj.allowBrowserCookies === undefined) {
    if (obj.allowBrowserCookies !== false) { obj.allowBrowserCookies = false; changed = true }
  }
  if (forceOverride || obj.workflow === undefined) {
    if (obj.workflow !== 'none') { obj.workflow = 'none'; changed = true }
  }
  if (changed || !existsSync(filePath)) {
    publishPrivateFile(filePath, JSON.stringify(obj, null, 2))
  }
}

function redactLocalPathsInText(text: string): string {
  return text.replace(
    /(?:\/(?:Users|home|opt|usr|var|private|tmp|Volumes)\/[^\s"'`<>|：，。；（）]+|[A-Za-z]:\\[^\s"'`<>|：，。；（）]+)/g,
    '<本地路径已隐藏>',
  )
}

function redactJobRecord(job: PiOpsJobRecord): PiOpsJobRecord {
  return {
    ...job,
    steps: job.steps.map(step => ({
      ...step,
      ...(step.detail ? { detail: redactLocalPathsInText(step.detail) } : {}),
    })),
    packageOutcomes: job.packageOutcomes.map(item => ({
      ...item,
      id: item.id.startsWith('/') ? '<本地路径已隐藏>' : item.id,
      ...(item.message ? { message: redactLocalPathsInText(item.message) } : {}),
    })),
    logs: job.logs.map(redactLocalPathsInText),
    error: job.error ? redactLocalPathsInText(job.error) : null,
  }
}

export class PiRuntimeManager {
  private readonly dataDir: string
  private readonly hasBlockingPiBotJobs?: PiManagerOptions['hasBlockingPiBotJobs']
  private readonly onJobChanged?: PiManagerOptions['onJobChanged']
  private jobs: PiOpsJobRecord[] = []
  private activeJobId: string | null = null
  private activeAbort: AbortController | null = null
  private cleaningUp = false

  constructor(options: PiManagerOptions) {
    this.dataDir = options.dataDir
    this.hasBlockingPiBotJobs = options.hasBlockingPiBotJobs
    this.onJobChanged = options.onJobChanged
    this.loadJobsFromDisk()
  }

  private loadJobsFromDisk(): void {
    try {
      const raw = readLocal(jobsFilePath(this.dataDir), 2 * 1024 * 1024, { privateFile: true }).toString('utf8')
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        this.jobs = parsed.slice(0, MAX_JOBS_RETAINED) as PiOpsJobRecord[]
      }
    } catch (error) {
      if (!missing(error)) this.jobs = []
    }
  }

  private persistJobs(): void {
    try {
      ensurePiToolsDirectory(this.dataDir)
      publishPrivateFile(jobsFilePath(this.dataDir), JSON.stringify(this.jobs.slice(0, MAX_JOBS_RETAINED), null, 2))
    } catch {
      // Best-effort job ledger persistence.
    }
  }

  startupReconcile(): void {
    let mutated = false
    const now = new Date().toISOString()
    for (const job of this.jobs) {
      if (job.status === 'running') {
        job.status = 'interrupted'
        job.updatedAt = now
        job.finishedAt = now
        job.error = job.error ?? '工作台服务重启，上次未完成的 Pi 运维作业已标记为中断。'
        mutated = true
      }
    }
    if (mutated) this.persistJobs()
  }

  close(): void {
    if (this.activeAbort && !this.activeAbort.signal.aborted) {
      this.activeAbort.abort()
    }
  }

  private assertNoActiveOpsJob(): void {
    if (this.activeJobId || this.cleaningUp) {
      throw new WorkbenchError(
        'CONFLICT',
        '当前已有进行中的 Pi 或扩展运维作业，请等待当前作业完成或取消清理结束。',
        409,
        { activeJobId: this.activeJobId ?? '' },
      )
    }
  }

  private assertNoBlockingBotJobs(actionLabel: string): void {
    const check = this.hasBlockingPiBotJobs?.()
    if (check?.blocked) {
      throw new WorkbenchError(
        'CONFLICT',
        check.reason || `存在运行中、待答复、排队中或待核对的 Pi 作业（共 ${check.count} 项），暂不能执行${actionLabel}。`,
        409,
        { blockingBotJobs: String(check.count) },
      )
    }
  }

  getJob(jobId: string, options?: { readonly redactPaths?: boolean }): PiOpsJobRecord | null {
    const job = this.jobs.find(item => item.id === jobId) ?? null
    if (!job) return null
    return options?.redactPaths ? redactJobRecord(job) : job
  }

  listJobs(options?: { readonly redactPaths?: boolean }): readonly PiOpsJobRecord[] {
    return options?.redactPaths ? this.jobs.map(redactJobRecord) : this.jobs
  }

  cancelJob(jobId: string): PiOpsJobRecord {
    const job = this.getJob(jobId)
    if (!job) throw new WorkbenchError('NOT_FOUND', '未找到对应的 Pi 运维作业。', 404)
    if (this.activeJobId !== jobId || job.status !== 'running') {
      return job
    }
    job.cancelRequested = true
    job.updatedAt = new Date().toISOString()
    job.logs.push('已收到取消请求，正在安全停止子进程并清理暂存目录…')
    this.persistJobs()
    this.onJobChanged?.(job)
    this.activeAbort?.abort()
    return job
  }

  private createJob(kind: PiOpsJobKind, title: string, steps: readonly { id: string, label: string }[]): PiOpsJobRecord {
    this.assertNoActiveOpsJob()
    const now = new Date().toISOString()
    const job: PiOpsJobRecord = {
      id: randomBytes(16).toString('hex'),
      kind,
      title,
      status: 'running',
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
      steps: steps.map(s => ({ id: s.id, label: s.label, status: 'pending' })),
      packageOutcomes: [],
      logs: [],
      error: null,
      piActivatedVersion: null,
      cancelRequested: false,
    }
    this.jobs = [job, ...this.jobs].slice(0, MAX_JOBS_RETAINED)
    this.activeJobId = job.id
    this.activeAbort = new AbortController()
    this.persistJobs()
    this.onJobChanged?.(job)
    return job
  }

  private logJob(job: PiOpsJobRecord, line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    job.logs.push(trimmed)
    if (job.logs.length > MAX_LOG_LINES) {
      job.logs.splice(0, job.logs.length - MAX_LOG_LINES)
    }
    job.updatedAt = new Date().toISOString()
    this.persistJobs()
    this.onJobChanged?.(job)
  }

  private setStep(job: PiOpsJobRecord, stepId: string, status: PiOpsStepStatus['status'], detail?: string): void {
    const step = job.steps.find(item => item.id === stepId)
    if (step) {
      step.status = status
      if (detail !== undefined) step.detail = detail
    }
    job.updatedAt = new Date().toISOString()
    this.persistJobs()
    this.onJobChanged?.(job)
  }

  private finishJob(job: PiOpsJobRecord, status: PiOpsJobStatus, error: string | null = null): void {
    const now = new Date().toISOString()
    job.status = status
    job.error = error
    job.updatedAt = now
    job.finishedAt = now
    this.persistJobs()
    this.onJobChanged?.(job)
  }

  async getOverview(options: { readonly force?: boolean, readonly redactPaths?: boolean } = {}): Promise<PiRuntimeOverview> {
    const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
    const [probed, installations] = await Promise.all([
      probePi(this.dataDir, { force: options.force }),
      inspectPiInstallations(this.dataDir, [canonicalData], options.force === true),
    ])
    const config = readPiWorkbenchConfig(this.dataDir)
    const extensions = inspectSharedPiExtensions(installations.configDir, this.dataDir)
    const prerequisites = await detectPrerequisites(installations.path)
    const blocking = this.hasBlockingPiBotJobs?.() ?? { blocked: false, reason: null, count: 0 }

    const activeJob = this.activeJobId ? this.getJob(this.activeJobId) : null
    if (!options.redactPaths) {
      return {
        status: probed.status,
        installations: {
          envOverride: installations.envOverride,
          external: installations.external,
          managed: installations.managed
            ? {
                version: installations.managed.version,
                installedAt: installations.managed.installedAt,
                source: installations.managed.source,
                previous: installations.managed.previous,
              }
            : null,
          preferredSource: installations.preferredSource,
          activeSource: installations.activeSource,
          npmAvailable: Boolean(installations.npmExecutable),
          configDir: installations.configDir,
        },
        config,
        extensions,
        unmanagedBuiltins: PI_UNMANAGED_BUILTINS,
        prerequisites,
        activeJob,
        recentJobs: this.jobs.slice(0, 8),
        recommendedVersion: PI_RECOMMENDED_VERSION,
        minCompatibleVersion: PI_MIN_COMPATIBLE_VERSION,
        hasBlockingBotJobs: blocking.blocked,
      }
    }

    // FR-06.1: DSH readOnly strictly redacts all local absolute paths.
    return {
      status: {
        ...probed.status,
        executable: null,
        nodeExecutable: null,
        configDir: null,
      },
      installations: {
        envOverride: installations.envOverride ? '<环境变量已指定>' : null,
        external: installations.external
          ? { ...installations.external, executable: '<本机外部路径已隐藏>' }
          : null,
        managed: installations.managed
          ? {
              version: installations.managed.version,
              installedAt: installations.managed.installedAt,
              source: installations.managed.source,
              previous: installations.managed.previous
                ? { ...installations.managed.previous, directory: '<已隐藏>' }
                : null,
            }
          : null,
        preferredSource: installations.preferredSource,
        activeSource: installations.activeSource,
        npmAvailable: Boolean(installations.npmExecutable),
        configDir: null,
      },
      config,
      extensions: {
        ...extensions,
        configDir: '<已隐藏>',
        packages: extensions.packages.map(pkg => ({
          ...pkg,
          entryPath: null,
          source: pkg.source.startsWith('/') ? '<本地路径已隐藏>' : pkg.source,
        })),
        localScripts: extensions.localScripts.map(script => ({
          ...script,
          source: '<本地路径已隐藏>',
          entryPath: null,
        })),
      },
      unmanagedBuiltins: PI_UNMANAGED_BUILTINS,
      prerequisites,
      activeJob: activeJob ? redactJobRecord(activeJob) : null,
      recentJobs: this.jobs.slice(0, 8).map(redactJobRecord),
      recommendedVersion: PI_RECOMMENDED_VERSION,
      minCompatibleVersion: PI_MIN_COMPATIBLE_VERSION,
      hasBlockingBotJobs: blocking.blocked,
    }
  }

  async getCatalog(options: { readonly redactPaths?: boolean } = {}) {
    const overview = await this.getOverview({ force: false, redactPaths: options.redactPaths })
    const installedIds = new Set(overview.extensions.packages.map(p => p.id))
    const presets = PI_ROLE_PRESETS.map((preset: PiRolePresetSpec) => {
      const missingIds = preset.extensions.filter(id => !installedIds.has(id))
      const blockingReasons: string[] = []
      const warnings: string[] = []
      for (const extId of preset.extensions) {
        const spec = findCuratedExtension(extId)
        if (!spec?.prerequisite) continue
        if (spec.prerequisite.kind === 'bun_1_4' && !overview.prerequisites.bun.meetsMin) {
          blockingReasons.push(
            overview.prerequisites.bun.available
              ? `当前本机 Bun 版本为 ${overview.prerequisites.bun.version}，需要 >= 1.4.0。${spec.prerequisite.guidance}`
              : `未检测到本机 Bun >= 1.4.0。${spec.prerequisite.guidance}`,
          )
        } else if (spec.prerequisite.kind === 'lsp_servers') {
          const readyCount = overview.prerequisites.lspServers.filter(s => s.available).length
          if (readyCount === 0) {
            warnings.push(`未检测到常用语言服务器，安装后请按项目语言补装对应 LSP（如 typescript-language-server / jdtls / pyright）。`)
          } else {
            warnings.push(`已检测到 ${readyCount} 项本机语言服务器（${overview.prerequisites.lspServers.filter(s => s.available).map(s => s.name).join('、')}）。`)
          }
        }
      }
      return {
        ...preset,
        installedCount: preset.extensions.length - missingIds.length,
        missingExtensions: missingIds,
        allInstalled: missingIds.length === 0,
        blocked: blockingReasons.length > 0,
        blockingReasons,
        warnings,
      }
    })
    const curated = PI_CURATED_EXTENSIONS.map(item => {
      const installed = overview.extensions.packages.find(p => p.id === item.id)
      return {
        ...item,
        installed: Boolean(installed),
        installedVersion: installed?.version ?? null,
      }
    })
    return {
      builtins: PI_BUILTIN_SPECS,
      presets,
      curated,
      prerequisites: overview.prerequisites,
      extensions: overview.extensions,
    }
  }

  async previewTurnExtensions(input: {
    readonly sandboxMode: AgentSandboxMode
    readonly extensionPolicy: AgentExtensionPolicy
    readonly extensionSkipReason?: string | null
    readonly hasProjectCheckout?: boolean
    readonly redactPaths?: boolean
  }): Promise<TurnExtensionPlan> {
    const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
    const installations = await inspectPiInstallations(this.dataDir, [canonicalData], false)
    const plan = resolveTurnExtensionPlan({
      configDir: installations.configDir,
      dataDir: this.dataDir,
      sandboxMode: input.sandboxMode,
      extensionPolicy: input.extensionPolicy,
      extensionSkipReason: input.extensionSkipReason,
      hasProjectCheckout: input.hasProjectCheckout,
    })
    if (!input.redactPaths) return plan
    return {
      ...plan,
      extensionArgs: [],
      loaded: plan.loaded.map(item => ({
        ...item,
        id: item.id.startsWith('/') ? '<本地路径已隐藏>' : item.id,
        ...(item.reason ? { reason: redactLocalPathsInText(item.reason) } : {}),
      })),
      skipped: plan.skipped.map(item => ({
        ...item,
        id: item.id.startsWith('/') ? '<本地路径已隐藏>' : item.id,
        ...(item.reason ? { reason: redactLocalPathsInText(item.reason) } : {}),
      })),
    }
  }

  async checkUpdates(signal?: AbortSignal): Promise<PiUpdatesCheckResult> {
    const overview = await this.getOverview({ force: true })
    const registry = overview.config.registry || DEFAULT_NPM_REGISTRY
    const fetchLatest = async (pkgName: string): Promise<{ version: string | null, error?: string }> => {
      try {
        const url = `${registry}/${encodeURIComponent(pkgName).replace(/^%40/, '@')}/latest`
        const res = await fetch(url, { signal, headers: { accept: 'application/json' } })
        if (!res.ok) return { version: null, error: `HTTP ${res.status}` }
        const data = (await res.json()) as { version?: unknown }
        return { version: typeof data.version === 'string' ? data.version : null }
      } catch (err) {
        return { version: null, error: err instanceof Error ? err.message : '网络检查失败' }
      }
    }

    const piLatest = await fetchLatest(PI_PACKAGE_NAME)
    const curPi = parseSemver(overview.status.version)
    const latPi = parseSemver(piLatest.version)
    const piCompat = isPiVersionCompatible(piLatest.version)
    const piUpdateAvailable = Boolean(piCompat && latPi && (!curPi || compareSemver(latPi, curPi) > 0))

    const npmPackages = overview.extensions.packages.filter(p => p.source.startsWith('npm:'))
    const extResults = await Promise.all(npmPackages.map(async (pkg) => {
      const lat = await fetchLatest(pkg.id)
      const cur = parseSemver(pkg.version)
      const next = parseSemver(lat.version)
      return {
        id: pkg.id,
        currentVersion: pkg.version,
        latestVersion: lat.version,
        updateAvailable: Boolean(next && (!cur || compareSemver(next, cur) > 0)),
        ...(lat.error ? { error: lat.error } : {}),
      }
    }))

    return {
      checkedAt: new Date().toISOString(),
      registry,
      pi: {
        currentVersion: overview.status.version,
        latestVersion: piLatest.version,
        updateAvailable: piUpdateAvailable,
        compatible: piCompat,
        ...(piLatest.error ? { error: piLatest.error } : {}),
      },
      extensions: extResults,
    }
  }

  setPreferredSource(preferredSource: PiPreferredSource): PiWorkbenchConfig {
    this.assertNoActiveOpsJob()
    this.assertNoBlockingBotJobs('切换 Pi 来源')
    if (process.env.YSS_PI_EXECUTABLE?.trim()) {
      throw new WorkbenchError('CONFLICT', '当前由环境变量 YSS_PI_EXECUTABLE 显式覆盖 Pi，暂不能切换来源。', 409)
    }
    if (preferredSource === 'managed' && !resolveActiveManagedPi(this.dataDir)) {
      throw new WorkbenchError('NOT_READY', '尚未安装工作台受管 Pi，请先安装后再切换。', 409)
    }
    const cur = readPiWorkbenchConfig(this.dataDir)
    const next = writePiWorkbenchConfig(this.dataDir, { ...cur, preferredSource })
    clearPiProbeCache()
    return next
  }

  setNetworkConfig(input: { readonly registry?: string | null, readonly proxy?: string | null }): PiWorkbenchConfig {
    const cur = readPiWorkbenchConfig(this.dataDir)
    const nextRegistry = input.registry !== undefined ? validateNetworkUrl(input.registry, '镜像源地址') : cur.registry
    const nextProxy = input.proxy !== undefined ? validateNetworkUrl(input.proxy, '代理地址') : cur.proxy
    return writePiWorkbenchConfig(this.dataDir, {
      ...cur,
      registry: nextRegistry,
      proxy: nextProxy,
    })
  }

  setWorkbenchSkip(id: string, skipped: boolean): PiWorkbenchConfig {
    const trimmed = id.trim()
    if (!trimmed) throw new WorkbenchError('INVALID_INPUT', '扩展标识不能为空。')
    const cur = readPiWorkbenchConfig(this.dataDir)
    const set = new Set(cur.workbenchSkipIds)
    if (skipped) set.add(trimmed)
    else set.delete(trimmed)
    // FR-04.3: Toggling workbench skip list NEVER mutates ~/.pi/agent/settings.json.
    return writePiWorkbenchConfig(this.dataDir, { ...cur, workbenchSkipIds: [...set] })
  }

  async setBuiltinEnabled(builtinId: string, enabled: boolean): Promise<SharedExtensionsInspection> {
    if (!findBuiltinExtension(builtinId)) {
      throw new WorkbenchError('INVALID_INPUT', `不支持通过界面开关内置能力：${builtinId}`)
    }
    const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
    const installations = await inspectPiInstallations(this.dataDir, [canonicalData], false)
    const current = inspectSharedPiExtensions(installations.configDir, this.dataDir)
    if (builtinId === 'builtin:mcp' && enabled && current.packages.some(p => p.id === 'pi-mcp-adapter' && p.enabledInSharedSettings)) {
      throw new WorkbenchError('CONFLICT', '已安装 pi-mcp-adapter 接管 /mcp，请先卸载 pi-mcp-adapter 后再启用原生 builtin:mcp。', 409)
    }
    updateSharedSettingsJson(installations.configDir, (settings) => {
      setBuiltinRuleInSettings(settings, builtinId, enabled)
    })
    return inspectSharedPiExtensions(installations.configDir, this.dataDir)
  }

  async resolveMcpConflict(): Promise<SharedExtensionsInspection> {
    const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
    const installations = await inspectPiInstallations(this.dataDir, [canonicalData], false)
    updateSharedSettingsJson(installations.configDir, (settings) => {
      setBuiltinRuleInSettings(settings, 'builtin:mcp', false)
    })
    return inspectSharedPiExtensions(installations.configDir, this.dataDir)
  }

  async updateWebAccessConfig(input: {
    readonly provider?: string | null
    readonly searxngUrl?: string | null
    readonly workflow?: 'none' | 'auto-summary' | 'summary-review'
    readonly autoOpenBrowser?: boolean
    readonly allowBrowserCookies?: boolean
    readonly githubCloneEnabled?: boolean
    readonly videoEnabled?: boolean
  }): Promise<WebAccessConfigSummary> {
    // Reject any attempt to smuggle API keys through workbench config endpoint (FR-04.4).
    const rawKeys = Object.keys(input as Record<string, unknown>)
    if (rawKeys.some(k => /key|token|secret|password/i.test(k))) {
      throw new WorkbenchError('INVALID_INPUT', '禁止通过工作台配置提交 API Key 或密钥，请通过本机环境变量配置。')
    }
    const searxngUrl = input.searxngUrl !== undefined ? validateNetworkUrl(input.searxngUrl, 'SearXNG 地址') : undefined
    const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
    const installations = await inspectPiInstallations(this.dataDir, [canonicalData], false)
    mkdirSync(installations.configDir, { recursive: true, mode: 0o700 })
    const filePath = join(installations.configDir, 'web-search.json')
    let obj: Record<string, unknown> = {}
    if (existsSync(filePath)) {
      try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>
      } catch { obj = {} }
    }
    if (input.provider !== undefined) {
      if (input.provider && input.provider.trim()) obj.provider = input.provider.trim()
      else delete obj.provider
    }
    if (searxngUrl !== undefined) {
      if (searxngUrl) obj.searxngUrl = searxngUrl
      else delete obj.searxngUrl
    }
    if (input.workflow !== undefined) obj.workflow = input.workflow
    if (input.autoOpenBrowser !== undefined) obj.autoOpenBrowser = input.autoOpenBrowser
    if (input.allowBrowserCookies !== undefined) obj.allowBrowserCookies = input.allowBrowserCookies
    if (input.githubCloneEnabled !== undefined) {
      const prev = obj.githubClone && typeof obj.githubClone === 'object' ? (obj.githubClone as Record<string, unknown>) : {}
      obj.githubClone = { ...prev, enabled: input.githubCloneEnabled }
    }
    if (input.videoEnabled !== undefined) {
      const prev = obj.video && typeof obj.video === 'object' ? (obj.video as Record<string, unknown>) : {}
      obj.video = { ...prev, enabled: input.videoEnabled }
    }
    publishPrivateFile(filePath, JSON.stringify(obj, null, 2))
    return inspectWebAccessConfig(installations.configDir)
  }

  async applyWebAccessSafeDefaults(): Promise<WebAccessConfigSummary> {
    const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
    const installations = await inspectPiInstallations(this.dataDir, [canonicalData], false)
    ensureWebAccessSafeDefaults(installations.configDir, true)
    return inspectWebAccessConfig(installations.configDir)
  }

  private async installManagedPiIntoStage(input: {
    readonly job: PiOpsJobRecord
    readonly version?: string | null
    readonly offlineTarballPath?: string | null
    readonly registry?: string | null
    readonly proxy?: string | null
    readonly signal: AbortSignal
  }): Promise<{ readonly stageDir: string, readonly releaseDirName: string, readonly version: string, readonly source: 'registry' | 'offline_tarball' }> {
    const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
    const installations = await inspectPiInstallations(this.dataDir, [canonicalData], true)
    if (!installations.node) {
      throw new WorkbenchError('NOT_READY', '缺少可执行的 Node.js 运行时，无法安装受管 Pi。', 503)
    }
    const config = readPiWorkbenchConfig(this.dataDir)
    const toolsDir = ensurePiToolsDirectory(this.dataDir)
    const releaseId = randomBytes(16).toString('hex')
    const releaseDirName = `pi-release-${releaseId}`
    const stageDir = join(toolsDir, releaseDirName)
    mkdirSync(stageDir, { recursive: true, mode: 0o700 })

    const baseEnv: Record<string, string> = {
      HOME: process.env.HOME || tmpdir(),
      PATH: installations.path,
      LANG: process.env.LANG || 'en_US.UTF-8',
      TMPDIR: process.env.TMPDIR || tmpdir(),
    }
    const netEnv = buildNetworkEnv(baseEnv, config, { registry: input.registry, proxy: input.proxy })
    const userNpmrc = join(stageDir, 'npm-user.conf')
    const globalNpmrc = join(stageDir, 'npm-global.conf')
    const npmrcContent = 'ignore-scripts=true\naudit=false\nfund=false\npackage-lock=false\n'
    writeFileSync(userNpmrc, npmrcContent, { mode: 0o600 })
    writeFileSync(globalNpmrc, npmrcContent, { mode: 0o600 })
    netEnv.NPM_CONFIG_USERCONFIG = userNpmrc
    netEnv.NPM_CONFIG_GLOBALCONFIG = globalNpmrc

    try {
      let targetVersion: string | undefined
      let sourceKind: 'registry' | 'offline_tarball' = 'registry'

      if (input.offlineTarballPath?.trim()) {
        sourceKind = 'offline_tarball'
        const tarball = validateExternalLocalPath(input.offlineTarballPath, this.dataDir, '离线安装包路径')
        if (!/\.(?:tgz|tar\.gz)$/i.test(tarball)) {
          throw new WorkbenchError('INVALID_INPUT', '离线安装包必须为 .tgz 或 .tar.gz 归档文件。')
        }
        // Pre-validate tarball package manifest before invoking npm/tar extraction (FR-03.2, AC-05).
        let manifestObj: { name?: unknown, version?: unknown } | null = null
        try {
          const { stdout } = await execFileAsync('tar', ['-xOzf', tarball, 'package/package.json'], {
            cwd: stageDir,
            timeout: 15_000,
            maxBuffer: 1024 * 1024,
          })
          const parsed = JSON.parse(stdout)
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            manifestObj = parsed as { name?: unknown, version?: unknown }
          }
        } catch {
          throw new WorkbenchError('INVALID_INPUT', '离线归档格式无效或缺少 package/package.json，已拒绝安装。')
        }
        if (manifestObj?.name !== PI_PACKAGE_NAME) {
          throw new WorkbenchError(
            'INVALID_INPUT',
            `离线归档包名不匹配：期望 ${PI_PACKAGE_NAME}，实际为 ${String(manifestObj?.name ?? '未知')}。`,
          )
        }
        const tgzVersion = typeof manifestObj.version === 'string' ? manifestObj.version.trim() : ''
        if (!isPiVersionCompatible(tgzVersion)) {
          throw new WorkbenchError(
            'INVALID_INPUT',
            `离线归档版本 ${tgzVersion || '未知'} 不在兼容范围内（需要 >= ${PI_MIN_COMPATIBLE_VERSION} 且 < 2.0.0）。`,
          )
        }
        targetVersion = tgzVersion
        this.logJob(input.job, `离线归档核验通过：${PI_PACKAGE_NAME}@${tgzVersion}，开始暂存安装…`)
        if (installations.npmExecutable) {
          const res = await runSubprocessLogged({
            command: installations.npmExecutable,
            args: ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', '--prefix', stageDir, tarball],
            cwd: stageDir,
            env: netEnv,
            signal: input.signal,
            onLog: line => this.logJob(input.job, line),
            timeoutMs: 180_000,
          })
          if (res.code !== 0) {
            throw new WorkbenchError('IO', `离线包安装失败（可能缺少内置依赖）：${res.stderr.trim() || res.stdout.trim()}`.slice(0, 500), 503)
          }
        } else {
          // Zero-npm fallback: extract tarball directly via system `tar` into expected package root.
          const pkgRoot = join(stageDir, 'node_modules', '@earendil-works', 'pi-coding-agent')
          mkdirSync(pkgRoot, { recursive: true, mode: 0o700 })
          const res = await runSubprocessLogged({
            command: 'tar',
            args: ['-xzf', tarball, '--strip-components=1', '-C', pkgRoot],
            cwd: stageDir,
            env: netEnv,
            signal: input.signal,
            onLog: line => this.logJob(input.job, line),
            timeoutMs: 60_000,
          })
          if (res.code !== 0) {
            throw new WorkbenchError('INVALID_INPUT', `离线归档解压失败：${res.stderr.trim() || '请检查归档完整性'}`)
          }
        }
      } else {
        const requested = input.version?.trim() || PI_RECOMMENDED_VERSION
        if (!isPiVersionCompatible(requested)) {
          throw new WorkbenchError('INVALID_INPUT', `目标 Pi 版本 ${requested} 不在支持区间（>= ${PI_MIN_COMPATIBLE_VERSION} 且 < 2.0.0）。`)
        }
        targetVersion = requested
        const spec = `${PI_PACKAGE_NAME}@${requested}`
        this.logJob(input.job, `开始在隔离目录暂存安装 ${spec}…`)
        if (installations.npmExecutable) {
          const res = await runSubprocessLogged({
            command: installations.npmExecutable,
            args: ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', '--prefix', stageDir, spec],
            cwd: stageDir,
            env: netEnv,
            signal: input.signal,
            onLog: line => this.logJob(input.job, line),
            timeoutMs: 300_000,
          })
          if (res.code !== 0) {
            throw new WorkbenchError('IO', `安装 ${spec} 失败：${res.stderr.trim() || res.stdout.trim()}`.slice(0, 500), 503)
          }
        } else {
          // Zero-npm fallback: fetch tarball metadata from registry & extract (works for self-contained tarballs).
          const registryUrl = (input.registry?.trim() || config.registry || DEFAULT_NPM_REGISTRY).replace(/\/$/, '')
          const metaUrl = `${registryUrl}/${encodeURIComponent(PI_PACKAGE_NAME).replace(/^%40/, '@')}/${encodeURIComponent(requested)}`
          this.logJob(input.job, `未检测到本机 npm，尝试直接从镜像源拉取归档：${metaUrl}`)
          const metaRes = await fetch(metaUrl, { signal: input.signal })
          if (!metaRes.ok) {
            throw new WorkbenchError('IO', `无法从镜像源获取 ${spec} 元数据（HTTP ${metaRes.status}）。请检查网络或配置本地离线 .tgz 包。`, 503)
          }
          const meta = (await metaRes.json()) as { dist?: { tarball?: string } }
          const tarballUrl = meta.dist?.tarball
          if (!tarballUrl) {
            throw new WorkbenchError('IO', `镜像源未返回 ${spec} 的归档地址。`, 503)
          }
          const tgzRes = await fetch(tarballUrl, { signal: input.signal })
          if (!tgzRes.ok) {
            throw new WorkbenchError('IO', `下载归档失败（HTTP ${tgzRes.status}）。`, 503)
          }
          const tgzFile = join(stageDir, 'package.tgz')
          writeFileSync(tgzFile, Buffer.from(await tgzRes.arrayBuffer()), { mode: 0o600 })
          const pkgRoot = join(stageDir, 'node_modules', '@earendil-works', 'pi-coding-agent')
          mkdirSync(pkgRoot, { recursive: true, mode: 0o700 })
          const extRes = await runSubprocessLogged({
            command: 'tar',
            args: ['-xzf', tgzFile, '--strip-components=1', '-C', pkgRoot],
            cwd: stageDir,
            env: netEnv,
            signal: input.signal,
            onLog: line => this.logJob(input.job, line),
            timeoutMs: 60_000,
          })
          rmSync(tgzFile, { force: true })
          if (extRes.code !== 0) {
            throw new WorkbenchError('IO', '归档解压失败，请在本机安装 npm 或提供自包含离线包。', 503)
          }
        }
      }

      const verified = await verifyStagedPiFourSteps({
        stageDir,
        expectedVersion: targetVersion,
        nodeExecutable: installations.node,
        configDir: installations.configDir,
        pathEnv: installations.path,
        signal: input.signal,
        onLog: line => this.logJob(input.job, line),
      })

      return { stageDir, releaseDirName, version: verified.version, source: sourceKind }
    } catch (error) {
      try { rmSync(stageDir, { recursive: true, force: true }) } catch { /* ignore */ }
      throw error
    }
  }

  private activateStagedPi(staged: {
    readonly stageDir: string
    readonly releaseDirName: string
    readonly version: string
    readonly source: 'registry' | 'offline_tarball'
  }, switchPreferenceToManaged: boolean): void {
    // Second-phase in-flight Pi job check right before atomic activation (FR-03.4).
    this.assertNoBlockingBotJobs('原子切换受管 Pi 版本')
    const current = readManagedPiActiveState(this.dataDir)
    const nextRecord: ManagedPiReleaseRecord = {
      directory: staged.releaseDirName,
      version: staged.version,
      installedAt: new Date().toISOString(),
      source: staged.source,
    }
    writeManagedPiActiveState(this.dataDir, {
      active: nextRecord,
      previous: current?.active ?? null,
    })
    if (switchPreferenceToManaged) {
      const cfg = readPiWorkbenchConfig(this.dataDir)
      writePiWorkbenchConfig(this.dataDir, { ...cfg, preferredSource: 'managed' })
    }
    clearPiProbeCache()
  }

  startManagedPiInstallOrUpdate(input: {
    readonly kind: 'pi_install' | 'pi_update'
    readonly version?: string | null
    readonly offlineTarballPath?: string | null
    readonly registry?: string | null
    readonly proxy?: string | null
    readonly switchToManaged?: boolean
  }): PiOpsJobRecord {
    this.assertNoBlockingBotJobs(input.kind === 'pi_update' ? '升级受管 Pi' : '安装受管 Pi')
    if (input.registry !== undefined) validateNetworkUrl(input.registry, '镜像源地址')
    if (input.proxy !== undefined) validateNetworkUrl(input.proxy, '代理地址')
    const job = this.createJob(
      input.kind,
      input.kind === 'pi_update' ? '升级工作台受管 Pi' : '安装工作台受管 Pi',
      [
        { id: 'stage', label: '隔离暂存与下载' },
        { id: 'verify', label: '四步激活握手核验' },
        { id: 'activate', label: '原子切换启用' },
      ],
    )
    const signal = this.activeAbort!.signal
    void (async () => {
      try {
        this.setStep(job, 'stage', 'running')
        const staged = await this.installManagedPiIntoStage({
          job,
          version: input.version,
          offlineTarballPath: input.offlineTarballPath,
          registry: input.registry,
          proxy: input.proxy,
          signal,
        })
        this.setStep(job, 'stage', 'completed')
        this.setStep(job, 'verify', 'completed', `已通过 ${staged.version} 四步核验`)
        this.setStep(job, 'activate', 'running')
        try {
          this.activateStagedPi(staged, input.switchToManaged !== false)
        } catch (activateErr) {
          try { rmSync(staged.stageDir, { recursive: true, force: true }) } catch { /* ignore */ }
          throw activateErr
        }
        job.piActivatedVersion = staged.version
        this.setStep(job, 'activate', 'completed', `已激活受管 Pi ${staged.version}`)
        this.finishJob(job, 'completed')
      } catch (error) {
        const canceled = signal.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
        const msg = error instanceof Error ? error.message : String(error)
        for (const s of job.steps) {
          if (s.status === 'running') s.status = 'failed'
        }
        this.finishJob(job, canceled ? 'canceled' : 'failed', canceled ? '安装已取消，已清理暂存目录。' : msg)
      } finally {
        this.cleaningUp = true
        this.activeJobId = null
        this.activeAbort = null
        this.cleaningUp = false
      }
    })()
    return job
  }

  startManagedPiRollback(): PiOpsJobRecord {
    this.assertNoBlockingBotJobs('回滚受管 Pi')
    const state = readManagedPiActiveState(this.dataDir)
    if (!state?.previous) {
      throw new WorkbenchError('CONFLICT', '当前没有可回滚的上一受管 Pi 版本。', 409)
    }
    const prevDir = join(piToolsDirectory(this.dataDir), state.previous.directory)
    verifyManagedPiReleaseDir(prevDir, state.previous.version)
    const job = this.createJob('pi_rollback', `回滚受管 Pi 至 ${state.previous.version}`, [
      { id: 'verify', label: '核验上一版本完整性' },
      { id: 'activate', label: '原子切换回滚' },
    ])
    const signal = this.activeAbort!.signal
    void (async () => {
      try {
        this.setStep(job, 'verify', 'running')
        const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
        const installations = await inspectPiInstallations(this.dataDir, [canonicalData], false)
        if (!installations.node) throw new WorkbenchError('NOT_READY', '缺少 Node.js 运行时。', 503)
        await verifyStagedPiFourSteps({
          stageDir: prevDir,
          expectedVersion: state.previous!.version,
          nodeExecutable: installations.node,
          configDir: installations.configDir,
          pathEnv: installations.path,
          signal,
          onLog: line => this.logJob(job, line),
        })
        this.setStep(job, 'verify', 'completed')
        this.setStep(job, 'activate', 'running')
        this.assertNoBlockingBotJobs('原子回滚受管 Pi')
        writeManagedPiActiveState(this.dataDir, {
          active: state.previous!,
          previous: state.active,
        })
        clearPiProbeCache()
        job.piActivatedVersion = state.previous!.version
        this.setStep(job, 'activate', 'completed', `已回滚至 ${state.previous!.version}`)
        this.finishJob(job, 'completed')
      } catch (error) {
        const canceled = signal.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
        const msg = error instanceof Error ? error.message : String(error)
        this.finishJob(job, canceled ? 'canceled' : 'failed', msg)
      } finally {
        this.cleaningUp = true
        this.activeJobId = null
        this.activeAbort = null
        this.cleaningUp = false
      }
    })()
    return job
  }

  private async runPiPackageCli(input: {
    readonly job: PiOpsJobRecord
    readonly subArgs: readonly string[]
    readonly registry?: string | null
    readonly proxy?: string | null
    readonly signal: AbortSignal
  }): Promise<void> {
    const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
    const launch = await resolvePiLaunch([canonicalData], true, { dataDir: canonicalData })
    const config = readPiWorkbenchConfig(this.dataDir)
    const env = {
      ...buildNetworkEnv(cleanPiEnvironment(launch), config, { registry: input.registry, proxy: input.proxy }),
      PI_CODING_AGENT_DIR: launch.configDir,
    }
    const res = await runSubprocessLogged({
      command: launch.command,
      args: [...launch.args, ...input.subArgs, '--no-approve'],
      cwd: tmpdir(),
      env,
      signal: input.signal,
      onLog: line => this.logJob(input.job, line),
      timeoutMs: 240_000,
    })
    if (res.code !== 0) {
      throw new WorkbenchError('IO', `Pi 扩展命令执行失败：${res.stderr.trim() || res.stdout.trim()}`.slice(0, 500), 503)
    }
  }

  private async installExtensionsBatch(input: {
    readonly job: PiOpsJobRecord
    readonly packageIds: readonly string[]
    readonly registry?: string | null
    readonly proxy?: string | null
    readonly signal: AbortSignal
  }): Promise<{ readonly succeeded: number, readonly failed: number, readonly skipped: number }> {
    const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
    const installations = await inspectPiInstallations(this.dataDir, [canonicalData], true)
    const current = inspectSharedPiExtensions(installations.configDir, this.dataDir)
    const installedIds = new Set(current.packages.map(p => p.id))

    let succeeded = 0
    let failed = 0
    let skipped = 0

    for (const rawId of input.packageIds) {
      if (input.signal.aborted) throw new WorkbenchError('CANCELED', '安装已取消。', 409)
      const pkgId = normalizePackageIdFromSource(rawId)
      if (installedIds.has(pkgId)) {
        skipped += 1
        input.job.packageOutcomes.push({ id: pkgId, status: 'skipped', message: '已安装，增量跳过' })
        this.logJob(input.job, `跳过已安装扩展：${pkgId}`)
        continue
      }
      const curated = findCuratedExtension(pkgId)
      const installSpec = curated?.installSpec ?? (rawId.startsWith('npm:') ? rawId : `npm:${rawId}`)
      this.logJob(input.job, `正在安装扩展 ${installSpec}…`)
      try {
        await this.runPiPackageCli({
          job: input.job,
          subArgs: ['install', installSpec],
          registry: input.registry,
          proxy: input.proxy,
          signal: input.signal,
        })
        if (pkgId === 'pi-web-access') {
          ensureWebAccessSafeDefaults(installations.configDir, false)
          this.logJob(input.job, '已写入 pi-web-access 安全默认配置（禁用自动弹窗与浏览器 Cookie）。')
        }
        succeeded += 1
        input.job.packageOutcomes.push({ id: pkgId, status: 'installed' })
      } catch (error) {
        if (input.signal.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')) {
          throw error
        }
        failed += 1
        const msg = error instanceof Error ? error.message : String(error)
        input.job.packageOutcomes.push({ id: pkgId, status: 'failed', message: msg })
        this.logJob(input.job, `扩展 ${pkgId} 安装失败：${msg}`)
      }
    }

    return { succeeded, failed, skipped }
  }

  async startPresetOrWizardInstall(input: {
    readonly mode: 'preset' | 'wizard'
    readonly installManagedPi?: boolean
    readonly piVersion?: string | null
    readonly offlineTarballPath?: string | null
    readonly presetId: PiRolePresetSpec['id']
    readonly extensions?: readonly string[]
    readonly registry?: string | null
    readonly proxy?: string | null
  }): Promise<PiOpsJobRecord> {
    const preset = PI_ROLE_PRESETS.find(p => p.id === input.presetId)
    if (!preset) throw new WorkbenchError('INVALID_INPUT', `未知的角色预设套件：${input.presetId}`)
    const targetExtensions = input.extensions ? [...new Set(input.extensions.map(normalizePackageIdFromSource))] : [...preset.extensions]

    // Enforce hard prerequisites (e.g., Bun >= 1.4 for betterwright) before starting job (FR-04.2).
    const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
    const installations = await inspectPiInstallations(this.dataDir, [canonicalData], false)
    if (targetExtensions.includes('betterwright')) {
      const prereqs = await detectPrerequisites(installations.path)
      if (!prereqs.bun.meetsMin) {
        throw new WorkbenchError(
          'NOT_READY',
          prereqs.bun.available
            ? `安装 betterwright 需要 Bun >= 1.4.0（当前为 ${prereqs.bun.version}），请升级 Bun 或取消勾选 betterwright。`
            : '安装 betterwright 需要本机已安装 Bun >= 1.4.0，请先安装 Bun（https://bun.sh）或取消勾选 betterwright。',
          400,
        )
      }
    }
    if (input.installManagedPi) {
      this.assertNoBlockingBotJobs('安装受管 Pi')
    }

    const steps = [
      ...(input.installManagedPi
        ? [
            { id: 'pi_stage', label: '准备与暂存受管 Pi' },
            { id: 'pi_activate', label: 'Pi 四步握手与原子激活' },
          ]
        : [{ id: 'pi_check', label: '核验本机可用 Pi' }]),
      { id: 'extensions', label: `安装「${preset.label}」至 ~/.pi/agent` },
      { id: 'credentials', label: '核对模型与凭证就绪状态' },
    ]
    const job = this.createJob(
      input.mode === 'wizard' ? 'wizard_setup' : 'preset_install',
      input.mode === 'wizard' ? `安装向导 · ${preset.label}` : `安装预设套件 · ${preset.label}`,
      steps,
    )
    const signal = this.activeAbort!.signal

    void (async () => {
      try {
        if (input.installManagedPi) {
          this.setStep(job, 'pi_stage', 'running')
          const staged = await this.installManagedPiIntoStage({
            job,
            version: input.piVersion,
            offlineTarballPath: input.offlineTarballPath,
            registry: input.registry,
            proxy: input.proxy,
            signal,
          })
          this.setStep(job, 'pi_stage', 'completed')
          this.setStep(job, 'pi_activate', 'running')
          try {
            this.activateStagedPi(staged, true)
          } catch (actErr) {
            try { rmSync(staged.stageDir, { recursive: true, force: true }) } catch { /* ignore */ }
            throw actErr
          }
          // FR-05.3: Once managed Pi is activated, retain it even if subsequent extension step fails/cancels.
          job.piActivatedVersion = staged.version
          this.setStep(job, 'pi_activate', 'completed', `已激活受管 Pi ${staged.version}`)
        } else {
          this.setStep(job, 'pi_check', 'running')
          const launch = await resolvePiLaunch([canonicalData], true, { dataDir: canonicalData })
          this.logJob(job, `已复用当前 Pi：${launch.executable}`)
          this.setStep(job, 'pi_check', 'completed')
        }

        this.setStep(job, 'extensions', 'running')
        const batch = await this.installExtensionsBatch({
          job,
          packageIds: targetExtensions,
          registry: input.registry,
          proxy: input.proxy,
          signal,
        })
        if (batch.failed > 0 && (batch.succeeded > 0 || batch.skipped > 0)) {
          this.setStep(job, 'extensions', 'failed', `部分成功：新装 ${batch.succeeded}、跳过 ${batch.skipped}、失败 ${batch.failed}`)
        } else if (batch.failed > 0) {
          this.setStep(job, 'extensions', 'failed', `全部 ${batch.failed} 项安装失败`)
        } else {
          this.setStep(job, 'extensions', 'completed', `新装 ${batch.succeeded}、跳过 ${batch.skipped}`)
        }

        this.setStep(job, 'credentials', 'running')
        clearPiProbeCache()
        const probed = await probePi(this.dataDir, { force: true })
        this.setStep(
          job,
          'credentials',
          'completed',
          probed.status.available ? '模型与凭证已就绪' : (probed.status.message ?? '尚需在终端执行 /login 完成登录'),
        )

        if (batch.failed > 0 && (batch.succeeded > 0 || batch.skipped > 0 || job.piActivatedVersion)) {
          this.finishJob(job, 'partial_success', `共有 ${batch.failed} 个扩展安装失败，已保留成功项，可一键重试失败项。`)
        } else if (batch.failed > 0) {
          this.finishJob(job, 'failed', '所选扩展安装失败，请查看日志并检查镜像源或网络。')
        } else {
          this.finishJob(job, 'completed')
        }
      } catch (error) {
        const canceled = signal.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
        const msg = error instanceof Error ? error.message : String(error)
        for (const s of job.steps) {
          if (s.status === 'running') s.status = 'failed'
        }
        const retainedNote = job.piActivatedVersion ? `（已激活的受管 Pi ${job.piActivatedVersion} 已保留）` : ''
        this.finishJob(
          job,
          canceled ? 'canceled' : (job.piActivatedVersion ? 'partial_success' : 'failed'),
          canceled ? `安装已取消${retainedNote}。` : `${msg}${retainedNote}`,
        )
      } finally {
        this.cleaningUp = true
        this.activeJobId = null
        this.activeAbort = null
        this.cleaningUp = false
      }
    })()

    return job
  }

  async startSingleOrCustomExtensionInstall(input: {
    readonly sourceType: 'curated' | 'npm' | 'git' | 'local' | 'offline_tgz'
    readonly source: string
    readonly riskAcknowledged?: boolean
    readonly confirmDisableBuiltinMcp?: boolean
    readonly registry?: string | null
    readonly proxy?: string | null
  }): Promise<PiOpsJobRecord> {
    const rawSource = input.source.trim()
    if (!rawSource) throw new WorkbenchError('INVALID_INPUT', '请填写要安装的扩展来源。')
    if (input.sourceType !== 'curated' && input.riskAcknowledged !== true) {
      throw new WorkbenchError('INVALID_INPUT', '安装自定义第三方扩展前必须先勾选安全与权限风险须知。')
    }

    let piInstallSpec = rawSource
    let normalizedId = normalizePackageIdFromSource(rawSource)
    if (input.sourceType === 'curated') {
      const curated = findCuratedExtension(rawSource)
      if (!curated) throw new WorkbenchError('INVALID_INPUT', `推荐目录中不存在扩展：${rawSource}`)
      piInstallSpec = curated.installSpec
      normalizedId = curated.id
    } else if (input.sourceType === 'npm') {
      piInstallSpec = rawSource.startsWith('npm:') ? rawSource : `npm:${rawSource}`
      normalizedId = normalizePackageIdFromSource(piInstallSpec)
    } else if (input.sourceType === 'git') {
      if (!/^(?:git:|https?:\/\/)/i.test(rawSource)) {
        throw new WorkbenchError('INVALID_INPUT', 'Git 来源须以 git: 或 http(s):// 开头。')
      }
      piInstallSpec = rawSource
    } else if (input.sourceType === 'local' || input.sourceType === 'offline_tgz') {
      const validated = validateExternalLocalPath(rawSource, this.dataDir, input.sourceType === 'offline_tgz' ? '离线扩展归档' : '本地扩展路径')
      piInstallSpec = validated
      normalizedId = validated
    }

    const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
    const installations = await inspectPiInstallations(this.dataDir, [canonicalData], false)

    // Hard prerequisite check for betterwright
    if (normalizedId === 'betterwright') {
      const prereqs = await detectPrerequisites(installations.path)
      if (!prereqs.bun.meetsMin) {
        throw new WorkbenchError('NOT_READY', '安装 betterwright 需要本机已安装 Bun >= 1.4.0。', 400)
      }
    }

    // Mutual exclusion check: pi-mcp-adapter vs builtin:mcp (FR-04.3)
    const current = inspectSharedPiExtensions(installations.configDir, this.dataDir)
    const builtinMcpEnabled = current.builtins.find(b => b.id === 'builtin:mcp')?.enabledInSharedSettings ?? false
    const needsDisableBuiltinMcp = normalizedId === 'pi-mcp-adapter' && builtinMcpEnabled
    if (needsDisableBuiltinMcp && input.confirmDisableBuiltinMcp !== true) {
      throw new WorkbenchError(
        'CONFLICT',
        '安装 pi-mcp-adapter 将接管 /mcp 并停用原生内置 builtin:mcp（卸载后可恢复），请确认后继续。',
        409,
        { requiresConfirmation: 'disable_builtin_mcp' },
      )
    }

    const job = this.createJob('extension_install', `安装扩展 · ${normalizedId}`, [
      { id: 'install', label: `安装 ${normalizedId} 至 ~/.pi/agent` },
      { id: 'configure', label: '同步配置与安全默认项' },
    ])
    const signal = this.activeAbort!.signal

    void (async () => {
      try {
        this.setStep(job, 'install', 'running')
        await this.runPiPackageCli({
          job,
          subArgs: ['install', piInstallSpec],
          registry: input.registry,
          proxy: input.proxy,
          signal,
        })
        job.packageOutcomes.push({ id: normalizedId, status: 'installed' })
        this.setStep(job, 'install', 'completed')

        this.setStep(job, 'configure', 'running')
        if (needsDisableBuiltinMcp) {
          updateSharedSettingsJson(installations.configDir, (settings) => {
            setBuiltinRuleInSettings(settings, 'builtin:mcp', false)
          })
          this.logJob(job, '已在共享配置中停用 builtin:mcp，交由 pi-mcp-adapter 接管 /mcp。')
        }
        if (normalizedId === 'pi-web-access') {
          ensureWebAccessSafeDefaults(installations.configDir, false)
          this.logJob(job, '已写入 pi-web-access 安全默认配置。')
        }
        this.setStep(job, 'configure', 'completed')
        this.finishJob(job, 'completed')
      } catch (error) {
        const canceled = signal.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
        const msg = error instanceof Error ? error.message : String(error)
        for (const s of job.steps) { if (s.status === 'running') s.status = 'failed' }
        this.finishJob(job, canceled ? 'canceled' : 'failed', msg)
      } finally {
        this.cleaningUp = true
        this.activeJobId = null
        this.activeAbort = null
        this.cleaningUp = false
      }
    })()

    return job
  }

  async startExtensionUninstall(input: {
    readonly id: string
    readonly restoreBuiltinMcp?: boolean
  }): Promise<PiOpsJobRecord> {
    const trimmed = input.id.trim()
    if (!trimmed) throw new WorkbenchError('INVALID_INPUT', '请指定要卸载的扩展标识。')
    if (trimmed.startsWith('local:')) {
      throw new WorkbenchError('FORBIDDEN', '本地宿主脚本受只读保护，不支持卸载或删除；如需在工作台忽略，请加入「工作台跳过名单」。', 403)
    }
    this.assertNoBlockingBotJobs('卸载共享扩展')

    const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
    const installations = await inspectPiInstallations(this.dataDir, [canonicalData], false)
    const current = inspectSharedPiExtensions(installations.configDir, this.dataDir)
    const target = current.packages.find(p => p.id === trimmed || p.source === trimmed)
    if (!target) {
      throw new WorkbenchError('NOT_FOUND', `未在共享配置中找到扩展包：${trimmed}`, 404)
    }

    const job = this.createJob('extension_uninstall', `卸载扩展 · ${target.id}`, [
      { id: 'remove', label: `从 ~/.pi/agent 移除 ${target.id}` },
      { id: 'cleanup', label: '同步配置状态' },
    ])
    const signal = this.activeAbort!.signal

    void (async () => {
      try {
        this.setStep(job, 'remove', 'running')
        await this.runPiPackageCli({
          job,
          subArgs: ['remove', target.source],
          signal,
        })
        this.setStep(job, 'remove', 'completed')

        this.setStep(job, 'cleanup', 'running')
        if (target.id === 'pi-mcp-adapter' && input.restoreBuiltinMcp === true) {
          updateSharedSettingsJson(installations.configDir, (settings) => {
            setBuiltinRuleInSettings(settings, 'builtin:mcp', true)
          })
          this.logJob(job, '已恢复启用 Pi 原生 builtin:mcp。')
        }
        this.setStep(job, 'cleanup', 'completed')
        this.finishJob(job, 'completed')
      } catch (error) {
        const canceled = signal.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
        const msg = error instanceof Error ? error.message : String(error)
        for (const s of job.steps) { if (s.status === 'running') s.status = 'failed' }
        this.finishJob(job, canceled ? 'canceled' : 'failed', msg)
      } finally {
        this.cleaningUp = true
        this.activeJobId = null
        this.activeAbort = null
        this.cleaningUp = false
      }
    })()

    return job
  }

  async startExtensionUpdate(input?: { readonly id?: string | null }): Promise<PiOpsJobRecord> {
    this.assertNoBlockingBotJobs('更新共享扩展')
    const targetId = input?.id?.trim() || null
    const job = this.createJob(
      'extension_update',
      targetId ? `更新扩展 · ${targetId}` : '批量更新全部共享扩展',
      [{ id: 'update', label: targetId ? `更新 ${targetId}` : '更新 ~/.pi/agent 全部扩展' }],
    )
    const signal = this.activeAbort!.signal
    void (async () => {
      try {
        this.setStep(job, 'update', 'running')
        if (targetId) {
          const canonicalData = existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir)
          const installations = await inspectPiInstallations(this.dataDir, [canonicalData], false)
          const settings = readSharedPiSettings(installations.configDir)
          const found = settings.packages.find(p => p.id === targetId || p.source === targetId)
          if (!found) throw new WorkbenchError('NOT_FOUND', `未找到已安装扩展：${targetId}`, 404)
          await this.runPiPackageCli({
            job,
            subArgs: ['update', '--extension', found.source],
            signal,
          })
        } else {
          await this.runPiPackageCli({
            job,
            subArgs: ['update', '--extensions'],
            signal,
          })
        }
        this.setStep(job, 'update', 'completed')
        this.finishJob(job, 'completed')
      } catch (error) {
        const canceled = signal.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
        const msg = error instanceof Error ? error.message : String(error)
        this.setStep(job, 'update', 'failed')
        this.finishJob(job, canceled ? 'canceled' : 'failed', msg)
      } finally {
        this.cleaningUp = true
        this.activeJobId = null
        this.activeAbort = null
        this.cleaningUp = false
      }
    })()
    return job
  }
}
