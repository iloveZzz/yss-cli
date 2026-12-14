import { execFile, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type {
  GuiControlPermissionStatus,
  GuiHostingMode,
  GuiPermissionKind,
  GuiPermissionResetTarget,
  GuiRunningAppDto,
} from '../../../protocol/contracts/gui-control.js'
import {
  filterEnumeratedRecords,
  type SelfIdentityContext,
} from '../domain/gui-control-policy.js'
import type { EmbeddedCuaHostDescriptor } from './cua-config.js'

const execFileAsync = promisify(execFile)

export const MIN_CUA_DRIVER_VERSION = '0.73.0'

export const MAC_PERMISSION_SETTINGS_URLS: Record<GuiPermissionKind, string> = {
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screen_recording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
}

export interface CuaToolCallContentItem {
  type: 'text' | 'image'
  text?: string
  data?: string
  mimeType?: string
}

export interface CuaToolCallResult {
  ok: boolean
  isError?: boolean
  content: CuaToolCallContentItem[]
  structured?: Record<string, unknown>
  rawText: string
  errorCode?: string
}

export interface CuaRecordingStateSnapshot {
  active: boolean
  outputDir?: string
  sessionId?: string
  recordVideo?: boolean
}

export interface CuaProbeResult {
  activeMode: GuiHostingMode | 'unavailable'
  installed: boolean
  binaryPath?: string
  socketPath?: string
  version?: string
  versionCompatible: boolean
  daemonRunning: boolean
  daemonGeneration: number
  attribution: 'host' | 'standalone' | 'mismatch' | 'unknown'
  permissionOwnerLabel: string
  isAdhocSigned: boolean
  adhocSignatureWarning?: string
  permissions: GuiControlPermissionStatus
  ready: boolean
  issues: Array<{
    code: string
    severity: 'error' | 'warning'
    message: string
    remediation?: string
  }>
  driverKernelEnforcesManifest: boolean
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]!
      .split('.')
      .map(n => Number.parseInt(n, 10) || 0)
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

export function extractSemver(raw: string): string | undefined {
  const m = raw.match(/\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/)
  return m?.[1]
}

export function detectStandaloneBinary(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const override = env.YSS_CUA_STANDALONE_BIN?.trim()
  if (override && existsSync(override)) return override

  const candidates = [
    '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
    join(homedir(), 'Applications', 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver'),
    join(homedir(), '.local', 'bin', 'cua-driver'),
    '/opt/homebrew/bin/cua-driver',
    '/usr/local/bin/cua-driver',
  ]
  const pathDirs = (env.PATH ?? '').split(':').filter(Boolean)
  for (const dir of pathDirs) {
    candidates.unshift(join(dir, 'cua-driver'))
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

export function findEnclosingAppBundlePath(targetPath: string | undefined): string | undefined {
  if (!targetPath) return undefined
  let cursor = targetPath
  for (let i = 0; i < 8; i += 1) {
    if (cursor.endsWith('.app') && existsSync(cursor)) return cursor
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return undefined
}

export function detectStandaloneAppBundle(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const explicit = [
    '/Applications/CuaDriver.app',
    join(homedir(), 'Applications', 'CuaDriver.app'),
  ]
  for (const candidate of explicit) {
    if (existsSync(candidate)) return candidate
  }
  return findEnclosingAppBundlePath(detectStandaloneBinary(env))
}

export function detectStandaloneSocket(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const override = env.YSS_CUA_STANDALONE_SOCKET?.trim()
  if (override && existsSync(override)) return override
  const defaultCandidates = [
    join(homedir(), 'Library', 'Caches', 'cua-driver', 'cua-driver.sock'),
    join(homedir(), 'Library', 'Application Support', 'CuaDriver', 'cua-driver.sock'),
    join(homedir(), '.cua-driver', 'cua-driver.sock'),
    '/tmp/cua-driver.sock',
  ]
  for (const candidate of defaultCandidates) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

async function sendUnixSocketJsonRpc(
  socketPath: string,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 15_000,
): Promise<Record<string, unknown>> {
  return await new Promise((resolvePromise, rejectPromise) => {
    const reqId = `yss-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id: reqId,
      method,
      params,
    })

    const socket = createConnection({ path: socketPath })
    let settled = false
    let buffer = ''

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        socket.destroy()
        rejectPromise(new Error(`cua-driver 套接字请求超时（${method}）`))
      }
    }, timeoutMs)

    const finish = (err?: Error, value?: Record<string, unknown>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.end()
      if (err) rejectPromise(err)
      else resolvePromise(value ?? {})
    }

    socket.on('error', err => finish(err))
    socket.on('connect', () => {
      socket.write(`${payload}\n`)
    })
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8')
      const lines = buffer.split('\n')
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const parsed = JSON.parse(trimmed) as Record<string, unknown>
          if (parsed.id === reqId || 'result' in parsed || 'error' in parsed) {
            if (parsed.error && typeof parsed.error === 'object') {
              const errObj = parsed.error as Record<string, unknown>
              const msg = typeof errObj.message === 'string' ? errObj.message : 'cua-driver RPC 错误'
              finish(new Error(msg))
            } else {
              finish(undefined, (parsed.result as Record<string, unknown>) ?? {})
            }
            return
          }
        } catch {
          // wait for full line
        }
      }
    })
    socket.on('end', () => {
      if (!settled) {
        const trimmed = buffer.trim()
        if (trimmed) {
          try {
            const parsed = JSON.parse(trimmed) as Record<string, unknown>
            if (parsed.error && typeof parsed.error === 'object') {
              const errObj = parsed.error as Record<string, unknown>
              finish(new Error(String(errObj.message ?? 'cua-driver RPC 错误')))
            } else {
              finish(undefined, (parsed.result as Record<string, unknown>) ?? parsed)
            }
            return
          } catch {
            // fallthrough
          }
        }
        finish(new Error('cua-driver 连接在返回结果前意外关闭'))
      }
    })
  })
}

/**
 * Persistent line-delimited JSON-RPC 2.0 MCP stdio proxy client for real `cua-driver mcp`.
 * Keeps one coherent transport lifecycle per hosting mode so recordings and named sessions stay consistent.
 * Closing this proxy NEVER stops the shared standalone `CuaDriver.app` daemon.
 */
class PersistentCuaMcpStdioClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private initialized = false
  private initPromise: Promise<void> | null = null
  private nextId = 1
  private stdoutBuf = ''
  private readonly pending = new Map<number, {
    resolve: (value: Record<string, unknown>) => void
    reject: (err: Error) => void
    timer: NodeJS.Timeout
  }>()

  constructor(
    readonly binaryPath: string,
    readonly args: readonly string[],
    readonly env: NodeJS.ProcessEnv,
  ) {}

  private failAllPending(reason: string): void {
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error(reason))
    }
    this.pending.clear()
  }

  private ensureStarted(): Promise<void> {
    if (this.initialized && this.child && this.child.exitCode === null && !this.child.killed) {
      return Promise.resolve()
    }
    if (this.initPromise) return this.initPromise

    this.initPromise = (async () => {
      this.close()
      const child = spawn(this.binaryPath, [...this.args], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: this.env,
        windowsHide: true,
      })
      this.child = child
      this.stdoutBuf = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        this.stdoutBuf += chunk
        const lines = this.stdoutBuf.split('\n')
        this.stdoutBuf = lines.pop() ?? ''
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed.startsWith('{')) continue
          try {
            const msg = JSON.parse(trimmed) as {
              id?: number
              result?: Record<string, unknown>
              error?: { message?: string; code?: number }
            }
            if (typeof msg.id === 'number') {
              const waiter = this.pending.get(msg.id)
              if (waiter) {
                this.pending.delete(msg.id)
                clearTimeout(waiter.timer)
                if (msg.error) {
                  waiter.reject(new Error(msg.error.message || `MCP error ${msg.error.code ?? ''}`))
                } else {
                  waiter.resolve(msg.result ?? {})
                }
              }
            }
          } catch {
            // ignore non-JSON line
          }
        }
      })
      child.on('exit', (code, signal) => {
        this.initialized = false
        this.initPromise = null
        if (this.child === child) this.child = null
        this.failAllPending(`cua-driver mcp 代理进程已退出（code=${code ?? 'null'}, signal=${signal ?? 'none'}）`)
      })
      child.on('error', (err) => {
        this.initialized = false
        this.initPromise = null
        if (this.child === child) this.child = null
        this.failAllPending(`cua-driver mcp 启动失败：${err.message}`)
      })

      await this.sendRawRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'yss-workbench', version: '0.1.0' },
      }, 15_000)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`)
      this.initialized = true
    })().finally(() => {
      if (!this.initialized) this.initPromise = null
    })

    return this.initPromise
  }

  private sendRawRequest(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    const child = this.child
    if (!child || child.exitCode !== null || child.killed) {
      return Promise.reject(new Error('cua-driver mcp 代理进程未运行'))
    }
    const id = this.nextId++
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectPromise(new Error(`cua-driver MCP 请求超时（${method}）`))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  async callTool(
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs = 30_000,
  ): Promise<Record<string, unknown>> {
    await this.ensureStarted()
    return await this.sendRawRequest('tools/call', { name: toolName, arguments: args }, timeoutMs)
  }

  close(): void {
    this.initialized = false
    this.initPromise = null
    const c = this.child
    this.child = null
    this.failAllPending('cua-driver mcp 代理连接已关闭')
    if (c && c.exitCode === null && !c.killed) {
      try {
        c.stdin.end()
        c.kill('SIGTERM')
      } catch {
        // ignore
      }
    }
  }
}

function normalizeMcpResult(raw: Record<string, unknown>): CuaToolCallResult {
  const isError = Boolean(raw.isError)
  const contentRaw = Array.isArray(raw.content) ? raw.content : []
  const content: CuaToolCallContentItem[] = []
  const textParts: string[] = []
  for (const item of contentRaw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (rec.type === 'image' && typeof rec.data === 'string') {
      content.push({
        type: 'image',
        data: rec.data,
        mimeType: typeof rec.mimeType === 'string' ? rec.mimeType : 'image/png',
      })
    } else if (typeof rec.text === 'string') {
      content.push({ type: 'text', text: rec.text })
      textParts.push(rec.text)
    }
  }
  const rawText = textParts.join('\n') || (typeof raw.text === 'string' ? raw.text : JSON.stringify(raw))
  let structured: Record<string, unknown> | undefined =
    raw.structuredContent && typeof raw.structuredContent === 'object'
      ? (raw.structuredContent as Record<string, unknown>)
      : undefined
  if (!structured && rawText.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawText) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        structured = parsed as Record<string, unknown>
      }
    } catch {
      // plain text result
    }
  }
  const errorCode =
    typeof structured?.error_code === 'string'
      ? structured.error_code
      : typeof structured?.code === 'string'
        ? structured.code
        : undefined
  return {
    ok: !isError,
    isError,
    content: content.length > 0 ? content : [{ type: 'text', text: rawText }],
    structured,
    rawText,
    errorCode,
  }
}

function parseHealthReportChecks(data: Record<string, unknown>): {
  version?: string
  bundleAttribution?: string
  parentBundleId?: string
  accessibility?: 'granted' | 'denied' | 'unknown'
  screenRecording?: 'granted' | 'denied' | 'unknown'
} {
  const out: {
    version?: string
    bundleAttribution?: string
    parentBundleId?: string
    accessibility?: 'granted' | 'denied' | 'unknown'
    screenRecording?: 'granted' | 'denied' | 'unknown'
  } = {}

  if (typeof data.driver_version === 'string') {
    out.version = extractSemver(data.driver_version) ?? data.driver_version
  } else if (typeof data.version === 'string') {
    out.version = extractSemver(data.version) ?? data.version
  }

  // Real cua-driver v0.73+ schema_version="1" checks[] array
  if (Array.isArray(data.checks)) {
    for (const rawCheck of data.checks) {
      if (!rawCheck || typeof rawCheck !== 'object') continue
      const c = rawCheck as Record<string, unknown>
      const name = String(c.name ?? '')
      const status = String(c.status ?? '').toLowerCase()
      const cData = (c.data && typeof c.data === 'object' ? c.data : {}) as Record<string, unknown>
      if (name === 'binary_version' && typeof cData.version === 'string' && !out.version) {
        out.version = extractSemver(cData.version) ?? cData.version
      } else if (name === 'bundle_identity') {
        if (typeof cData.attribution === 'string') {
          out.bundleAttribution = cData.attribution
        } else if (status === 'pass' && typeof cData.identity_source === 'string') {
          const src = cData.identity_source.toLowerCase()
          if (src === 'parent_application' || src === 'host' || src === 'embedded') {
            out.bundleAttribution = 'host'
          }
        }
        if (typeof cData.parent_bundle_id === 'string') out.parentBundleId = cData.parent_bundle_id
        else if (typeof cData.responsible_bundle_id === 'string') out.parentBundleId = cData.responsible_bundle_id
        else if (typeof cData.bundle_identifier === 'string') out.parentBundleId = cData.bundle_identifier
        else if (typeof cData.configured_bundle_identifier === 'string') out.parentBundleId = cData.configured_bundle_identifier
      } else if (name === 'tcc_accessibility') {
        out.accessibility = status === 'pass' ? 'granted' : status === 'fail' ? 'denied' : 'unknown'
      } else if (name === 'tcc_screen_recording') {
        out.screenRecording = status === 'pass' ? 'granted' : status === 'fail' ? 'denied' : 'unknown'
      }
    }
  }

  // Also support flat mock structure
  const bundleObj = (data.bundle_identity && typeof data.bundle_identity === 'object'
    ? data.bundle_identity
    : data) as Record<string, unknown>
  if (!out.bundleAttribution && typeof bundleObj.attribution === 'string') {
    out.bundleAttribution = bundleObj.attribution
  }
  if (!out.parentBundleId && typeof bundleObj.parent_bundle_id === 'string') {
    out.parentBundleId = bundleObj.parent_bundle_id
  }

  return out
}

export class CuaDriverClient {
  private embeddedDescriptor: EmbeddedCuaHostDescriptor
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private standaloneGeneration = 1
  private mcpClients = new Map<GuiHostingMode, PersistentCuaMcpStdioClient>()
  private permissionGuideChild: ChildProcess | null = null

  constructor(opts: {
    embeddedDescriptor: EmbeddedCuaHostDescriptor
    env?: NodeJS.ProcessEnv
    platform?: NodeJS.Platform
  }) {
    this.embeddedDescriptor = { ...opts.embeddedDescriptor }
    this.env = opts.env ?? process.env
    this.platform = opts.platform ?? process.platform
  }

  updateEmbeddedDescriptor(next: Partial<EmbeddedCuaHostDescriptor>): void {
    this.embeddedDescriptor = {
      ...this.embeddedDescriptor,
      ...next,
    }
    this.mcpClients.get('embedded')?.close()
    this.mcpClients.delete('embedded')
  }

  getEmbeddedDescriptor(): EmbeddedCuaHostDescriptor {
    return { ...this.embeddedDescriptor }
  }

  getActiveGeneration(mode: GuiHostingMode): number {
    return mode === 'embedded' ? this.embeddedDescriptor.generation : this.standaloneGeneration
  }

  closeProxies(): void {
    for (const client of this.mcpClients.values()) {
      client.close()
    }
    this.mcpClients.clear()
  }

  private resolveSocketForMode(mode: GuiHostingMode): string | undefined {
    if (mode === 'embedded') {
      return this.embeddedDescriptor.socketPath
    }
    return detectStandaloneSocket(this.env)
  }

  private resolveBinaryForMode(mode: GuiHostingMode): string | undefined {
    if (mode === 'embedded') {
      return this.embeddedDescriptor.binaryPath
    }
    return detectStandaloneBinary(this.env)
  }

  /**
   * Direct Unix-socket JSON-RPC override is used ONLY when explicitly pointed at a mock/custom JSON-RPC socket
   * without an accompanying real `cua-driver` binary for that mode. Real `cua-driver` binaries speak MCP via
   * persistent `cua-driver mcp [--embedded --socket <path>]` stdio proxy!
   */
  private shouldUseDirectJsonRpcSocket(mode: GuiHostingMode): string | undefined {
    if (mode === 'standalone') {
      const explicitMockSocket = this.env.YSS_CUA_STANDALONE_SOCKET?.trim()
      if (explicitMockSocket && existsSync(explicitMockSocket) && !this.env.YSS_CUA_USE_MCP_STDIO) {
        return explicitMockSocket
      }
      return undefined
    }
    // Embedded mode: if socketPath exists and no embedded binaryPath, use direct JSON-RPC socket (mock test)
    if (this.embeddedDescriptor.socketPath && existsSync(this.embeddedDescriptor.socketPath) && !this.embeddedDescriptor.binaryPath) {
      return this.embeddedDescriptor.socketPath
    }
    return undefined
  }

  private getOrCreateMcpClient(mode: GuiHostingMode): PersistentCuaMcpStdioClient | null {
    const existing = this.mcpClients.get(mode)
    if (existing) return existing
    const bin = this.resolveBinaryForMode(mode)
    if (!bin) return null
    const args: string[] = ['mcp']
    const childEnv: NodeJS.ProcessEnv = { ...this.env }
    if (mode === 'embedded') {
      args.push('--embedded')
      if (this.embeddedDescriptor.socketPath) {
        args.push('--socket', this.embeddedDescriptor.socketPath)
      }
      if (this.embeddedDescriptor.expectedBundleId) {
        args.push('--host-bundle-id', this.embeddedDescriptor.expectedBundleId)
      }
      childEnv.CUA_DRIVER_EMBEDDED = '1'
    } else if (this.env.YSS_CUA_STANDALONE_SOCKET?.trim()) {
      args.push('--socket', this.env.YSS_CUA_STANDALONE_SOCKET.trim())
    }
    const client = new PersistentCuaMcpStdioClient(bin, args, childEnv)
    this.mcpClients.set(mode, client)
    return client
  }

  async probe(preferredMode: GuiHostingMode): Promise<CuaProbeResult> {
    const issues: CuaProbeResult['issues'] = []
    let mode: GuiHostingMode = preferredMode

    if (mode === 'embedded' && !this.embeddedDescriptor.isDesktopHost) {
      issues.push({
        code: 'EMBEDDED_DESKTOP_ONLY',
        severity: 'warning',
        message: '桌面嵌入模式仅在 Electron 桌面端可用，已自动回退检测本机独立模式。',
      })
      mode = 'standalone'
    }

    const directSocket = this.shouldUseDirectJsonRpcSocket(mode)
    const socketPath = this.resolveSocketForMode(mode)
    const binaryPath = this.resolveBinaryForMode(mode)

    let version: string | undefined
    let daemonRunning = false
    let attribution: CuaProbeResult['attribution'] = mode === 'embedded' ? 'unknown' : 'standalone'
    let permissions: GuiControlPermissionStatus = {
      accessibility: 'unknown',
      screenRecording: 'unknown',
      automation: 'unknown',
    }
    let driverKernelEnforcesManifest = false

    if (directSocket) {
      try {
        const health = await this.callToolOnSocket(directSocket, 'health_report', {
          include: ['bundle_identity', 'tcc_accessibility', 'tcc_screen_recording', 'binary_version'],
        })
        daemonRunning = true
        const data = health.structured ?? {}
        const parsed = parseHealthReportChecks(data)
        version = parsed.version
        if (typeof data.kernel_enforces_manifest === 'boolean') {
          driverKernelEnforcesManifest = data.kernel_enforces_manifest
        }

        if (mode === 'embedded') {
          const attr = String(parsed.bundleAttribution ?? '').toLowerCase()
          const parentBundle = parsed.parentBundleId
          const expected = this.embeddedDescriptor.expectedBundleId
          if (attr === 'host' && (!expected || !parentBundle || parentBundle === expected)) {
            attribution = 'host'
          } else {
            attribution = 'mismatch'
            issues.push({
              code: 'EMBEDDED_ATTRIBUTION_MISMATCH',
              severity: 'error',
              message: `嵌入式 cua-driver 父进程归属核验失败（attribution=${attr || 'unknown'}${parentBundle ? `, parent=${parentBundle}` : ''}），严禁由中间子进程拉起。`,
              remediation: '请重启 YSS Workbench 桌面端并确认由 Electron 主进程直生拉起嵌入式守护进程。',
            })
          }
        } else {
          attribution = 'standalone'
        }

        const permRes = await this.callToolOnSocket(directSocket, 'check_permissions', {
          prompt: false,
        })
        const permData = permRes.structured ?? {}
        permissions = {
          accessibility: normalizePermissionValue(permData.accessibility ?? parsed.accessibility),
          screenRecording: normalizePermissionValue(permData.screen_recording ?? permData.screenRecording ?? parsed.screenRecording),
          automation: normalizePermissionValue(permData.automation),
        }
      } catch (err) {
        issues.push({
          code: 'DAEMON_UNREACHABLE',
          severity: 'error',
          message: `无法连接 cua-driver 守护进程：${err instanceof Error ? err.message : String(err)}`,
          remediation:
            mode === 'embedded'
              ? '请尝试热重启嵌入式守护进程或切回本机独立模式。'
              : '请确认本机 cua-driver 守护进程正在运行。',
        })
      }
    } else if (binaryPath) {
      // Real cua-driver binary probing (100% read-only, zero TCC prompts!)
      try {
        const { stdout, stderr } = await execFileAsync(binaryPath, ['--version'], { timeout: 5000 })
        version = extractSemver(`${stdout}\n${stderr}`)
      } catch {
        // ignore version failure
      }

      if (mode === 'standalone' && this.platform === 'darwin') {
        try {
          const { stdout } = await execFileAsync(binaryPath, ['permissions', 'status', '--json'], { timeout: 10_000 })
          const parsed = JSON.parse(stdout) as Record<string, unknown>
          daemonRunning = Boolean(parsed.daemon_running)
          permissions = {
            accessibility: normalizePermissionValue(parsed.accessibility),
            screenRecording: normalizePermissionValue(parsed.screen_recording),
            automation: normalizePermissionValue(parsed.automation),
          }
          attribution = 'standalone'
        } catch {
          // fall through to daemon socket / status check
        }
      }

      // If daemon socket is live (standalone or embedded), also run real MCP `health_report`
      if (daemonRunning || (socketPath && existsSync(socketPath))) {
        try {
          const health = await this.callTool(mode, 'health_report', {
            include: ['bundle_identity', 'tcc_accessibility', 'tcc_screen_recording', 'binary_version'],
          }, { timeoutMs: 10_000 })
          if (health.ok && health.structured) {
            daemonRunning = true
            const parsed = parseHealthReportChecks(health.structured)
            if (parsed.version) version = parsed.version
            if (parsed.accessibility && permissions.accessibility === 'unknown') {
              permissions.accessibility = parsed.accessibility
            }
            if (parsed.screenRecording && permissions.screenRecording === 'unknown') {
              permissions.screenRecording = parsed.screenRecording
            }
            if (mode === 'embedded') {
              let attr = String(parsed.bundleAttribution ?? '').toLowerCase()
              let parentBundle = parsed.parentBundleId

              // Cross-check read-only check_permissions for exact source.attribution & TCC booleans
              try {
                const permRes = await this.callTool(mode, 'check_permissions', {}, { timeoutMs: 8000 })
                if (permRes.ok && permRes.structured) {
                  const pData = permRes.structured
                  const pSource = (pData.source && typeof pData.source === 'object'
                    ? pData.source
                    : {}) as Record<string, unknown>
                  if (!attr && typeof pSource.attribution === 'string') {
                    attr = pSource.attribution.toLowerCase()
                  }
                  if (!parentBundle && typeof pSource.responsible_bundle_id === 'string') {
                    parentBundle = pSource.responsible_bundle_id
                  }
                  const axVal = normalizePermissionValue(pData.accessibility)
                  const srVal = normalizePermissionValue(pData.screen_recording ?? pData.screenRecording)
                  const autoVal = normalizePermissionValue(pData.automation)
                  if (axVal !== 'unknown') permissions.accessibility = axVal
                  if (srVal !== 'unknown') permissions.screenRecording = srVal
                  if (autoVal !== 'unknown') permissions.automation = autoVal
                }
              } catch {
                // fall back to health_report values already parsed above
              }

              const expected = this.embeddedDescriptor.expectedBundleId
              if ((attr === 'host' || attr === 'embedded') && (!expected || !parentBundle || parentBundle === expected)) {
                attribution = 'host'
              } else {
                attribution = 'mismatch'
                issues.push({
                  code: 'EMBEDDED_ATTRIBUTION_MISMATCH',
                  severity: 'error',
                  message: `嵌入式 cua-driver 父进程归属核验失败（attribution=${attr || 'unknown'}${parentBundle ? `, parent=${parentBundle}` : ''}），严禁由中间子进程拉起。`,
                  remediation: '请重启 YSS Workbench 桌面端并确认由 Electron 主进程直生拉起嵌入式守护进程。',
                })
              }
            }
          }
        } catch (err) {
          if (!daemonRunning) {
            issues.push({
              code: 'DAEMON_NOT_RUNNING',
              severity: 'error',
              message: `已检测到 cua-driver v${version ?? '未知'}，但守护进程尚未启动：${err instanceof Error ? err.message : String(err)}`,
              remediation: '请在终端运行 `cua-driver permissions grant` 完成 macOS 辅助功能与屏幕录制授权并启动守护进程，然后点击「重新诊断」。',
            })
          }
        }
      } else {
        issues.push({
          code: 'DAEMON_NOT_RUNNING',
          severity: 'error',
          message: `已检测到本机 cua-driver${version ? ` v${version}` : ''}，但 CuaDriver 守护进程尚未运行。`,
          remediation: '请在终端运行 `cua-driver permissions grant` 完成授权并启动守护进程后点击「重新诊断」。',
        })
      }
    }

    const installed = Boolean(binaryPath || daemonRunning)
    if (!installed) {
      issues.push({
        code: 'DRIVER_NOT_INSTALLED',
        severity: 'error',
        message: '本机未检测到兼容的 cua-driver（常规纯代码/文本 Bot 对话不受影响）。',
        remediation: `请先按本机指引安装 cua-driver >= ${MIN_CUA_DRIVER_VERSION} 后点击「重新诊断」。`,
      })
    }

    const versionCompatible = Boolean(version && compareSemver(version, MIN_CUA_DRIVER_VERSION) >= 0)
    if (installed && !versionCompatible) {
      issues.push({
        code: 'DRIVER_VERSION_INCOMPATIBLE',
        severity: 'error',
        message: `当前 cua-driver 版本（${version ?? '未知'}）低于最低兼容要求 ${MIN_CUA_DRIVER_VERSION}。`,
        remediation: `请升级本机 cua-driver 至 ${MIN_CUA_DRIVER_VERSION} 或更高版本。`,
      })
    }

    const permissionOwnerLabel = mode === 'embedded' ? 'YSS Workbench' : 'CuaDriver'
    if (installed && this.platform === 'darwin') {
      if (permissions.accessibility === 'denied' || (daemonRunning && permissions.accessibility !== 'granted')) {
        issues.push({
          code: 'TCC_ACCESSIBILITY_MISSING',
          severity: 'error',
          message: `缺少 macOS「辅助功能」权限（归属应用：${permissionOwnerLabel}）。`,
          remediation: `请在「系统设置 → 隐私与安全性 → 辅助功能」中勾选 ${permissionOwnerLabel}${mode === 'embedded' ? '，完成后点击「热重启嵌入式守护进程」' : '（或运行 cua-driver permissions grant），完成后点击「重新诊断」'}。`,
        })
      }
      if (permissions.screenRecording === 'denied' || (daemonRunning && permissions.screenRecording !== 'granted')) {
        issues.push({
          code: 'TCC_SCREEN_RECORDING_MISSING',
          severity: 'error',
          message: `缺少 macOS「屏幕录制」权限（归属应用：${permissionOwnerLabel}）。`,
          remediation: `请在「系统设置 → 隐私与安全性 → 屏幕录制」中勾选 ${permissionOwnerLabel}${mode === 'embedded' ? '，完成后点击「热重启嵌入式守护进程」' : '（或运行 cua-driver permissions grant），完成后点击「重新诊断」'}。`,
        })
      }
    }

    let adhocSignatureWarning: string | undefined
    if (mode === 'embedded' && this.embeddedDescriptor.isAdhocSigned) {
      adhocSignatureWarning =
        '当前 Electron 桌面为未正式签名或临时签名候选包，重新打包后系统权限可能失效；建议候选期改用「本机独立模式」。'
      issues.push({
        code: 'EMBEDDED_ADHOC_SIGNATURE',
        severity: 'warning',
        message: adhocSignatureWarning,
      })
    }

    const hasBlockingError = issues.some(i => i.severity === 'error')
    const ready =
      installed &&
      versionCompatible &&
      daemonRunning &&
      !hasBlockingError &&
      (mode !== 'embedded' || attribution === 'host') &&
      (this.platform !== 'darwin' ||
        (permissions.accessibility === 'granted' && permissions.screenRecording === 'granted'))

    return {
      activeMode: installed ? mode : 'unavailable',
      installed,
      binaryPath,
      socketPath,
      version,
      versionCompatible,
      daemonRunning,
      daemonGeneration: this.getActiveGeneration(mode),
      attribution,
      permissionOwnerLabel,
      isAdhocSigned: mode === 'embedded' ? this.embeddedDescriptor.isAdhocSigned : false,
      adhocSignatureWarning,
      permissions,
      ready,
      issues,
      driverKernelEnforcesManifest,
    }
  }

  async callToolOnSocket(
    socketPath: string,
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs = 30_000,
  ): Promise<CuaToolCallResult> {
    const raw = await sendUnixSocketJsonRpc(
      socketPath,
      'tools/call',
      { name: toolName, arguments: args },
      timeoutMs,
    )
    return normalizeMcpResult(raw)
  }

  async callTool(
    mode: GuiHostingMode,
    toolName: string,
    args: Record<string, unknown>,
    opts: { expectedGeneration?: number; timeoutMs?: number } = {},
  ): Promise<CuaToolCallResult> {
    if (
      opts.expectedGeneration !== undefined &&
      this.getActiveGeneration(mode) !== opts.expectedGeneration
    ) {
      return {
        ok: false,
        isError: true,
        content: [
          {
            type: 'text',
            text: 'cua-driver 守护进程代次已变更，原连接已作废，请重新核验状态后再试。',
          },
        ],
        rawText: 'cua-driver 守护进程代次已变更，原连接已作废。',
        errorCode: 'DAEMON_GENERATION_MISMATCH',
      }
    }

    const directSocket = this.shouldUseDirectJsonRpcSocket(mode)
    if (directSocket) {
      try {
        return await this.callToolOnSocket(directSocket, toolName, args, opts.timeoutMs)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return {
          ok: false,
          isError: true,
          content: [{ type: 'text', text: msg }],
          rawText: msg,
          errorCode: 'DAEMON_CALL_FAILED',
        }
      }
    }

    const mcpClient = this.getOrCreateMcpClient(mode)
    if (!mcpClient) {
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: 'cua-driver 守护进程未运行或连接不可用。' }],
        rawText: 'cua-driver 守护进程未运行或连接不可用。',
        errorCode: 'DAEMON_UNAVAILABLE',
      }
    }
    try {
      const raw = await mcpClient.callTool(toolName, args, opts.timeoutMs)
      return normalizeMcpResult(raw)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        isError: true,
        content: [{ type: 'text', text: msg }],
        rawText: msg,
        errorCode: 'DAEMON_CALL_FAILED',
      }
    }
  }

  async getRecordingState(mode: GuiHostingMode): Promise<CuaRecordingStateSnapshot> {
    const res = await this.callTool(mode, 'get_recording_state', {}, { timeoutMs: 5000 })
    if (!res.ok || !res.structured) {
      return { active: false }
    }
    return {
      active: Boolean(res.structured.active ?? res.structured.recording ?? res.structured.enabled),
      outputDir:
        typeof res.structured.output_dir === 'string'
          ? res.structured.output_dir
          : typeof res.structured.outputDir === 'string'
            ? res.structured.outputDir
            : undefined,
      sessionId:
        typeof res.structured.session === 'string'
          ? res.structured.session
          : typeof res.structured.session_id === 'string'
            ? res.structured.session_id
            : undefined,
      recordVideo: Boolean(res.structured.record_video ?? res.structured.recordVideo),
    }
  }

  async listRunningApps(
    mode: GuiHostingMode,
    selfCtx: SelfIdentityContext,
  ): Promise<{ available: boolean; apps: GuiRunningAppDto[]; error?: string }> {
    const res = await this.callTool(mode, 'list_apps', {}, { timeoutMs: 8000 })
    if (!res.ok) {
      return { available: false, apps: [], error: res.rawText }
    }
    const rawList = Array.isArray(res.structured?.apps)
      ? (res.structured?.apps as Array<Record<string, unknown>>)
      : []
    const mapped = rawList
      .map(item => ({
        appId: String(item.bundle_id ?? item.app_id ?? item.appId ?? item.name ?? '').trim(),
        name: String(item.name ?? item.title ?? item.bundle_id ?? '').trim(),
        pid: typeof item.pid === 'number' && item.pid > 0 ? item.pid : undefined,
        windowCount: typeof item.window_count === 'number' ? item.window_count : undefined,
      }))
      .filter(item => Boolean(item.appId))

    const filtered = filterEnumeratedRecords(mapped, selfCtx)
    const deduped = new Map<string, GuiRunningAppDto>()
    for (const item of filtered) {
      const key = item.appId.toLowerCase()
      const existing = deduped.get(key)
      if (!existing) {
        deduped.set(key, item)
        continue
      }
      const existingWindows = existing.windowCount ?? 0
      const itemWindows = item.windowCount ?? 0
      const existingRunning = (existing.pid ?? 0) > 0
      const itemRunning = (item.pid ?? 0) > 0
      const betterName =
        existing.name && existing.name.toLowerCase() !== key
          ? existing.name
          : (item.name || existing.name)
      deduped.set(key, {
        appId: existing.appId,
        name: betterName,
        pid:
          itemWindows > existingWindows || (itemRunning && !existingRunning)
            ? (item.pid ?? existing.pid)
            : (existing.pid ?? item.pid),
        windowCount:
          existing.windowCount === undefined && item.windowCount === undefined
            ? undefined
            : Math.max(existingWindows, itemWindows),
      })
    }

    const sorted = Array.from(deduped.values()).sort((a, b) => {
      const aWindowed = (a.windowCount ?? 0) > 0 ? 1 : 0
      const bWindowed = (b.windowCount ?? 0) > 0 ? 1 : 0
      if (aWindowed !== bWindowed) return bWindowed - aWindowed
      const aRunning = (a.pid ?? 0) > 0 ? 1 : 0
      const bRunning = (b.pid ?? 0) > 0 ? 1 : 0
      if (aRunning !== bRunning) return bRunning - aRunning
      const nameCmp = (a.name || a.appId).localeCompare(b.name || b.appId, 'zh-CN', {
        numeric: true,
        sensitivity: 'base',
      })
      return nameCmp !== 0 ? nameCmp : a.appId.localeCompare(b.appId)
    })

    return { available: true, apps: sorted }
  }

  isStandalonePermissionGuideRunning(): boolean {
    return Boolean(this.permissionGuideChild && !this.permissionGuideChild.killed && this.permissionGuideChild.exitCode === null)
  }

  async openMacSystemSettingsPane(permission: GuiPermissionKind): Promise<{ ok: boolean; url: string; error?: string }> {
    const url = MAC_PERMISSION_SETTINGS_URLS[permission]
    if (this.platform !== 'darwin') {
      return { ok: false, url, error: '当前操作系统不是 macOS，不支持直接打开 macOS 隐私与安全性面板。' }
    }
    try {
      await execFileAsync('/usr/bin/open', [url], { timeout: 5000, env: this.env })
      return { ok: true, url }
    } catch (err) {
      return { ok: false, url, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async revealMacAppInFinder(appPath: string): Promise<{ ok: boolean; error?: string }> {
    if (this.platform !== 'darwin') {
      return { ok: false, error: '仅 macOS 支持在访达中定位应用包。' }
    }
    if (!appPath || !appPath.endsWith('.app') || !existsSync(appPath)) {
      return { ok: false, error: `找不到对应的 macOS 应用包：${appPath || '（空路径）'}` }
    }
    try {
      await execFileAsync('/usr/bin/open', ['-R', appPath], { timeout: 5000, env: this.env })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async openUrlInMacChromeNewTab(url: string): Promise<{ ok: boolean; error?: string }> {
    if (this.platform !== 'darwin') {
      return { ok: false, error: '仅 macOS 支持向本机 Chrome 新开标签页。' }
    }
    const cleanUrl = url.trim()
    if (!cleanUrl || !/^about:blank#yss-[0-9a-f-]{36}$/i.test(cleanUrl)) {
      return { ok: false, error: `不允许向本机 Chrome 打开非法协议 URL：${url}` }
    }
    try {
      await execFileAsync('/usr/bin/open', ['-a', 'Google Chrome', cleanUrl], { timeout: 5000, env: this.env })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async resetMacTccForBundle(
    permission: GuiPermissionResetTarget,
    bundleId: string,
  ): Promise<{ ok: boolean; resetServices: string[]; error?: string }> {
    if (this.platform !== 'darwin') {
      return { ok: false, resetServices: [], error: '仅 macOS 支持重置 TCC 授权记录。' }
    }
    const cleanBundleId = bundleId.trim()
    if (!cleanBundleId || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,127}$/.test(cleanBundleId) || !cleanBundleId.includes('.')) {
      return { ok: false, resetServices: [], error: `无效的 Bundle ID：${bundleId}` }
    }
    const services =
      permission === 'accessibility'
        ? ['Accessibility']
        : permission === 'screen_recording'
          ? ['ScreenCapture']
          : ['Accessibility', 'ScreenCapture']
    const resetServices: string[] = []
    try {
      for (const service of services) {
        await execFileAsync('/usr/bin/tccutil', ['reset', service, cleanBundleId], {
          timeout: 8000,
          env: this.env,
        })
        resetServices.push(service)
      }
      return { ok: true, resetServices }
    } catch (err) {
      return {
        ok: false,
        resetServices,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  launchStandalonePermissionGuide(): { ok: boolean; alreadyRunning: boolean; error?: string } {
    if (this.platform !== 'darwin') {
      return { ok: false, alreadyRunning: false, error: 'CuaDriver 权限引导仅适用于 macOS。' }
    }
    if (this.isStandalonePermissionGuideRunning()) {
      return { ok: true, alreadyRunning: true }
    }
    const binaryPath = detectStandaloneBinary(this.env)
    if (!binaryPath) {
      return { ok: false, alreadyRunning: false, error: '未在本机检测到 cua-driver，请先安装 CuaDriver.app。' }
    }
    try {
      const child = spawn(binaryPath, ['permissions', 'grant'], {
        stdio: 'ignore',
        detached: true,
        env: this.env,
      })
      child.unref()
      this.permissionGuideChild = child
      child.once('exit', () => {
        if (this.permissionGuideChild === child) this.permissionGuideChild = null
      })
      child.once('error', () => {
        if (this.permissionGuideChild === child) this.permissionGuideChild = null
      })
      return { ok: true, alreadyRunning: false }
    } catch (err) {
      return { ok: false, alreadyRunning: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
}

function normalizePermissionValue(raw: unknown): 'granted' | 'denied' | 'unknown' {
  if (raw === true || raw === 'granted' || raw === 'authorized' || raw === 'ok' || raw === 'pass') return 'granted'
  if (raw === false || raw === 'denied' || raw === 'not_determined' || raw === 'missing' || raw === 'fail') return 'denied'
  return 'unknown'
}
