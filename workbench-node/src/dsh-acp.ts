import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import yaml from 'js-yaml'
import { z } from 'zod'
import { inside, missing, publishPrivateFile, readLocal } from './paths.js'
import { opaqueId, sameSecret, sha256, WorkbenchError } from './protocol.js'

const execFileAsync = promisify(execFile)

export const DSH_APP_PATH = '/Applications/DeepSeek Harness.app'
export const DSH_BINARY_PATH = `${DSH_APP_PATH}/Contents/MacOS/DeepSeek Harness`
export const DSH_INFO_PLIST_PATH = `${DSH_APP_PATH}/Contents/Info.plist`
export const DSH_APP_ASAR_PATH = `${DSH_APP_PATH}/Contents/Resources/app.asar`
export const DSH_CLI_ENTRY_PATH = `${DSH_APP_ASAR_PATH}/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js`
export const DSH_SANDBOX_EXEC_PATH = '/usr/bin/sandbox-exec'
export const DSH_CODESIGN_REQUIREMENT =
  'anchor apple generic and certificate leaf[subject.OU] = "NAN929V4UM" and (identifier "com.deepseek.dsh" or identifier "com.deepseek.harness")'
export const MIN_DSH_VERSION = '0.2.3-alpha.4'
export const ACCOUNT_PROVIDER = 'deepseek-account'
export const OFFICIAL_PROVIDER = 'deepseek-official'
export const SUPPORTED_DSH_PROVIDERS = new Set([ACCOUNT_PROVIDER, OFFICIAL_PROVIDER])

const PROBE_CACHE_TTL_MS = 20_000
const MAX_EDIT_FILE_BYTES = 512 * 1024
const MAX_ASAR_HEADER_BYTES = 32 * 1024 * 1024
const MAX_MCP_BODY_BYTES = 4 * 1024 * 1024
const MAX_STDERR_LINES = 100
const MAX_STDERR_BYTES = 64 * 1024

export const DELIVERY_DISABLED_PLUGINS: readonly string[] = [
  'tool-plugin-manager',
  'tool-bash',
  'tool-pwsh',
  'tool-jobs',
  'tool-fs',
  'tool-fs-search',
  'agent-instructions',
  'skill-filesystem',
  'tool-skill',
  'tool-web',
  'tool-agent-team',
  'tool-subagent-control',
  'tool-subagent',
  'tool-subagent-fork',
  'tool-workflow',
  'tool-todo',
  'tool-goal',
  'mcp-resources',
]

export const KNOWN_DSH_PLUGINS = new Set<string>([
  'tool-plugin-manager',
  'plugin-manager',
  'timer',
  'hmr',
  'llm',
  'deepseek-llm-api-extensions',
  'session',
  'session-log-deepseek',
  'typert',
  'typert-loader',
  'typert-gateway',
  'remote-access',
  'session-title',
  'session-title-llm',
  'user-questions',
  'agent',
  'plugin-package-inventory-deepseek',
  'agent-default-model',
  'jobs',
  'llm-retry',
  'config-editor',
  'settings',
  'authorization',
  'deepseek-account',
  'deepseek-auth',
  'credentials',
  'llm-pi-ai',
  'session-persistence-jsonl',
  'session-data-persisted',
  'attachment-local',
  'session-query-sqlite',
  'working-directory',
  'session-projection',
  'agent-preset-registry',
  'storage',
  'storage-json',
  'storage-domain',
  'session-projection-cache',
  'otel',
  'session-telemetry-otel',
  'subprocess',
  'cli-account',
  'sandbox',
  'sandbox-policy',
  'bash-sandbox',
  'pwsh-sandbox',
  'approval',
  'permission',
  'shell-env',
  'tool-bash',
  'tool-pwsh',
  'tool-jobs',
  'fs-observation-policy',
  'tool-fs',
  'tool-fs-search',
  'agent-instructions',
  'skill',
  'skill-filesystem',
  'tool-skill',
  'upstream-skills',
  'commands',
  'command-feedback',
  'goal',
  'goal-round-driver',
  'command-goal',
  'plan-mode',
  'token-meter',
  'compaction-basic',
  'command-compact',
  'subagent',
  'agent-team',
  'tool-agent-team',
  'subagent-spawn-in-process',
  'subagent-fork-in-process',
  'tool-subagent-control',
  'tool-subagent',
  'tool-subagent-fork',
  'ptc-runtime',
  'workflow-ptc',
  'tool-workflow',
  'timeout-policy',
  'spill-local',
  'spill-policy',
  'session-checkpoint-policy',
  'tool-result-pruner',
  'image-offload',
  'tool-todo',
  'tool-goal',
  'repeat-tool-reminder',
  'web',
  'web-search-deepseek',
  'web-deepseek-api',
  'web-fetch-http',
  'tool-web',
  'mcp-resources',
  'tools',
  'tool-registry-native',
  'tool-registry-ptc',
  'system-prompt',
  'agent-loop',
  'fs-sandbox',
  'llm-deepseek',
  'llm-deepseek-account',
  'acp-app-startup',
  'acp',
])

const UNKNOWN_TOOL_PREFIXES = [
  'tool-',
  'mcp-',
  'web-',
  'skill-',
  'subagent',
  'agent-team',
  'workflow',
  'cua-',
  'browser-',
  'remote-',
  'terminal',
]

const jsTagType = new yaml.Type('tag:yaml.org,2002:js', {
  kind: 'scalar',
  construct: (data: unknown) => ({ __js: String(data ?? '') }),
})
const cordisYamlSchema = yaml.DEFAULT_SCHEMA.extend([jsTagType])

const DSH_SANDBOX_POLICY = `
(version 1)
(deny default)
(import "system.sb")
(allow process-fork process-exec*)
(allow signal (target same-sandbox))
(allow sysctl-read)
(allow mach-lookup)
(allow file-read-metadata)
(allow file-read*
  (subpath (param "APP"))
  (subpath "/usr")
  (subpath "/bin")
  (subpath "/System")
  (subpath "/Library/Apple")
  (subpath "/Library/Preferences")
  (literal "/dev/null")
  (literal "/dev/urandom")
  (literal "/dev/random")
  (literal "/private/etc/hosts")
  (literal "/private/etc/resolv.conf")
  (literal "/private/var/run/resolv.conf")
  (subpath "/private/etc/ssl"))
(allow file-read* (subpath (param "PROJECT")))
(allow file-read* file-write* (subpath (param "STATE")))
(allow file-write-data (literal "/dev/null"))
(deny file-link)
(allow file-link file-map-executable (subpath (param "STATE")))
`

export interface DshModelSpec {
  provider: string
  id: string
  displayName?: string
  custom?: boolean
}

export interface DshRuntimeStatus {
  host: 'dsh'
  available: boolean
  identity: string | null
  model: { provider: string, id: string } | null
  thinkingLevel: string | null
  thinkingLevels: string[]
  issue: string | null
  message: string | null
  executable: string | null
  version: string | null
  unknownPlugins?: string[]
  isolationWarning?: string | null
}

export interface DshProbeResult {
  status: DshRuntimeStatus
  models: DshModelSpec[]
  unknownPlugins: string[]
  autoDisabledUnknown: string[]
  isolationWarning: string | null
  runtimeIdentity: string | null
  credentialsJson: string | null
  profileDir: string | null
  loopbackPort: number | null
  hasAccountAuth: boolean
}

export interface DshFileReadEvent {
  path: string
  digest: string
  bytes: number
}

export interface DshFileWriteEvent {
  path: string
  beforeDigest: string | null
  afterDigest: string
  bytesWritten: number
  mode: 'edit' | 'write'
  beforeBytes?: Buffer | null
  afterBytes?: Buffer
}

export interface EditServerOptions {
  root: string
  readOnly?: boolean
  allowFileTools?: boolean
  allowedPath?: (relPath: string) => boolean
  canReadPath?: (relPath: string) => boolean
  canWritePath?: (relPath: string) => boolean
  onFileRead?: (event: DshFileReadEvent) => Promise<void> | void
  onFileWritten: (event: DshFileWriteEvent) => Promise<void> | void
  onFileWriteFailed?: (event: { path: string, reason: string }) => Promise<void> | void
  onBoundaryViolation?: (event: { kind: 'read' | 'write', path: string, reason: string }) => Promise<void> | void
  onAskQuestion?: (input: { prompt: string, reason: string, options: string[] }) => Promise<string>
  onUpdatePlan?: (steps: Array<{ title: string, status: 'pending' | 'inProgress' | 'completed' }>) => Promise<void> | void
  onRunVerifier?: (input: { verifierId: string, target?: string }) => Promise<{ text: string, isError?: boolean }>
}

export interface EditServerHandle {
  port: number
  token: string
  allowFileTools: boolean
  interactiveTools: boolean
  verifierTools: boolean
  descriptor: () => Record<string, unknown>
  arm: () => void
  disarm: () => void
  waitSettled: (timeoutMs?: number) => Promise<boolean>
  close: () => Promise<void>
}

export interface DshPromptOptions {
  dataDir: string
  runId: string
  privateCwd: string
  sessionsDir?: string
  prompt: string
  sessionId?: string | null
  model?: { provider: string, id: string } | null
  thinkingLevel?: string | null
  readOnly?: boolean
  delivery?: boolean
  editServer?: EditServerHandle
  signal?: AbortSignal
  onConfiguration?: (config: {
    host: 'dsh'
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
  onProcessExited?: (closed?: boolean) => void
}

export interface DshPromptResult {
  sessionId: string
  text: string
  stopReason: string
  model: { provider: string, id: string }
  thinkingLevel: string | null
  stderrTail: string
  tokensUsed?: number | null
}

/** Bounded tail ring buffer retaining at most 100 lines / 64 KiB of subprocess stderr. */
export class StderrRingBuffer {
  private lines: string[] = []
  private partial = ''
  private totalBytes = 0

  append(chunk: string | Buffer): void {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    const parts = (this.partial + text).split('\n')
    this.partial = parts.pop() ?? ''
    for (const raw of parts) {
      const line = raw.replace(/\r$/, '')
      const bytes = Buffer.byteLength(line, 'utf8') + 1
      this.lines.push(line)
      this.totalBytes += bytes
      while (this.lines.length > MAX_STDERR_LINES || this.totalBytes > MAX_STDERR_BYTES) {
        const dropped = this.lines.shift()
        if (dropped === undefined) break
        this.totalBytes -= Buffer.byteLength(dropped, 'utf8') + 1
      }
    }
  }

  snapshot(): string {
    const all = this.partial ? [...this.lines, this.partial] : this.lines
    return all.join('\n').trim()
  }
}

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  pre: string[]
}

function parseSemver(input: string): ParsedSemver | null {
  const match = input.trim().match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split('.') : [],
  }
}

/** Compare two SemVer strings; returns -1, 0, or 1. */
export function compareSemver(left: string, right: string): number {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (!a || !b) throw new WorkbenchError('UNSUPPORTED_FORMAT', `无效语义化版本号：${left} / ${right}`)
  if (a.major !== b.major) return a.major < b.major ? -1 : 1
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1
  if (a.pre.length === 0 && b.pre.length === 0) return 0
  if (a.pre.length === 0) return 1
  if (b.pre.length === 0) return -1
  const len = Math.max(a.pre.length, b.pre.length)
  for (let i = 0; i < len; i += 1) {
    const ai = a.pre[i]
    const bi = b.pre[i]
    if (ai === undefined) return -1
    if (bi === undefined) return 1
    const an = /^\d+$/.test(ai)
    const bn = /^\d+$/.test(bi)
    if (an && bn) {
      const av = Number(ai)
      const bv = Number(bi)
      if (av !== bv) return av < bv ? -1 : 1
    } else if (an !== bn) {
      return an ? -1 : 1
    } else if (ai !== bi) {
      return ai < bi ? -1 : 1
    }
  }
  return 0
}

interface AsarNode {
  size?: number
  offset?: string
  files?: Record<string, AsarNode>
}

function readAsarTextFile(asarPath: string, entryPaths: string[]): Map<string, string> {
  const fd = openSync(asarPath, constants.O_RDONLY)
  try {
    const headerPrefix = Buffer.alloc(16)
    if (readSync(fd, headerPrefix, 0, 16, 0) !== 16) {
      throw new WorkbenchError('UNSUPPORTED_FORMAT', '无法读取 DeepSeek Harness ASAR 头。')
    }
    const headerSize = headerPrefix.readUInt32LE(4)
    const jsonLen = headerPrefix.readUInt32LE(12)
    if (jsonLen === 0 || jsonLen > MAX_ASAR_HEADER_BYTES || headerSize < jsonLen) {
      throw new WorkbenchError('UNSUPPORTED_FORMAT', 'DeepSeek Harness ASAR 索引异常。')
    }
    const dataStart = 8 + headerSize
    const jsonBuf = Buffer.alloc(jsonLen)
    if (readSync(fd, jsonBuf, 0, jsonLen, 16) !== jsonLen) {
      throw new WorkbenchError('UNSUPPORTED_FORMAT', '无法读取 DeepSeek Harness ASAR 目录索引。')
    }
    const root = JSON.parse(jsonBuf.toString('utf8')) as AsarNode
    const results = new Map<string, string>()
    for (const rel of entryPaths) {
      let current: AsarNode | undefined = root
      for (const seg of rel.split('/')) {
        current = current?.files?.[seg]
        if (!current) break
      }
      if (!current || current.offset === undefined || current.size === undefined) continue
      const size = current.size
      if (size > MAX_ASAR_HEADER_BYTES) continue
      const buf = Buffer.alloc(size)
      const offset = dataStart + Number(current.offset)
      if (readSync(fd, buf, 0, size, offset) !== size) {
        throw new WorkbenchError('IO', `无法从 app.asar 读取 ${rel}。`)
      }
      results.set(rel, buf.toString('utf8'))
    }
    return results
  } finally {
    closeSync(fd)
  }
}

function collectPatchPluginRows(doc: unknown, status: Map<string, boolean>): void {
  if (!Array.isArray(doc)) return
  for (const item of doc) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (Array.isArray(rec.insert)) {
      for (const child of rec.insert) {
        if (child && typeof child === 'object') {
          const row = child as Record<string, unknown>
          if (typeof row.id === 'string') status.set(row.id, row.disabled === true)
        }
      }
    } else if (typeof rec.id === 'string') {
      const prior = status.get(rec.id) ?? false
      status.set(rec.id, rec.disabled === undefined ? prior : rec.disabled === true)
    }
  }
}

/** Inspect installed DSH ASAR Cordis patches for unknown active plugins. */
export function inspectAsarCordis(asarPath = DSH_APP_ASAR_PATH): {
  unknownPlugins: string[]
  autoDisabledUnknown: string[]
  isolationWarning: string | null
} {
  const basePath = 'dsh/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml'
  const acpPath = 'dsh/node_modules/@deepseek-ai/dsh-acp-app/cordis.patch.yml'
  const files = readAsarTextFile(asarPath, [basePath, acpPath])
  const baseText = files.get(basePath)
  const acpText = files.get(acpPath)
  if (!baseText || !acpText) {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', 'DeepSeek Harness 缺少基础 Cordis 隔离清单。')
  }
  const status = new Map<string, boolean>()
  collectPatchPluginRows(yaml.load(baseText, { schema: cordisYamlSchema }), status)
  collectPatchPluginRows(yaml.load(acpText, { schema: cordisYamlSchema }), status)

  const unknownPlugins: string[] = []
  const autoDisabledUnknown: string[] = []
  for (const [id, disabled] of status) {
    if (disabled || KNOWN_DSH_PLUGINS.has(id)) continue
    unknownPlugins.push(id)
    if (UNKNOWN_TOOL_PREFIXES.some(prefix => id.startsWith(prefix))) {
      autoDisabledUnknown.push(id)
    }
  }
  unknownPlugins.sort()
  autoDisabledUnknown.sort()
  const flaggedOnly = unknownPlugins.filter(id => !autoDisabledUnknown.includes(id))
  const parts: string[] = []
  if (autoDisabledUnknown.length) {
    parts.push(`已自动禁用未知工具/扩展插件：${autoDisabledUnknown.join(', ')}`)
  }
  if (flaggedOnly.length) {
    parts.push(`检测到未纳入审计清单的活动插件：${flaggedOnly.join(', ')}`)
  }
  return {
    unknownPlugins,
    autoDisabledUnknown,
    isolationWarning: parts.length ? parts.join('；') : null,
  }
}

function defaultDshHome(): string {
  return join(homedir(), '.dsh')
}

function readBundleVersion(plistPath = DSH_INFO_PLIST_PATH): string {
  const raw = readLocal(plistPath, 256 * 1024).toString('utf8')
  const match = raw.match(/<key>\s*CFBundleShortVersionString\s*<\/key>\s*<string>\s*([^<]+)\s*<\/string>/)
  if (!match?.[1]) {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '无法从 DeepSeek Harness Info.plist 读取版本号。')
  }
  return match[1].trim()
}

function resolveLoopbackPort(): number | null {
  const raw = process.env.YSS_DSH_ACP_LOOPBACK_PORT?.trim()
  if (!raw) return null
  const port = Number(raw)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new WorkbenchError('INVALID_INPUT', 'YSS_DSH_ACP_LOOPBACK_PORT 端口无效。')
  }
  return port
}

function readDshCredentials(profileDir: string, loopback: boolean): {
  credentialsJson: string
  hasAccountAuth: boolean
} {
  if (loopback) {
    return {
      credentialsJson: JSON.stringify({
        version: 1,
        records: {},
        refs: { DEEPSEEK_API_KEY: 'yss-isolated-acp-fixture' },
      }),
      hasAccountAuth: false,
    }
  }
  let doc: Record<string, unknown> = {}
  try {
    const bytes = readLocal(join(profileDir, '.credentials.yaml'), 64 * 1024, { privateFile: true })
    const parsed = yaml.load(bytes.toString('utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      doc = parsed as Record<string, unknown>
    }
  } catch (error) {
    if (!missing(error)) throw error
  }
  const rawRecords =
    doc.records && typeof doc.records === 'object' && !Array.isArray(doc.records)
      ? (doc.records as Record<string, unknown>)
      : {}
  const records: Record<string, unknown> = {}
  for (const key of ['deepseek-account-platform/device', 'deepseek-account-platform/default']) {
    const entry = rawRecords[key]
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) records[key] = entry
  }
  const rawRefs =
    doc.refs && typeof doc.refs === 'object' && !Array.isArray(doc.refs)
      ? (doc.refs as Record<string, unknown>)
      : {}
  const refs: Record<string, string> = {}
  if (typeof rawRefs.DEEPSEEK_API_KEY === 'string' && rawRefs.DEEPSEEK_API_KEY.trim()) {
    refs.DEEPSEEK_API_KEY = rawRefs.DEEPSEEK_API_KEY.trim()
  }
  const hasAccountAuth = Boolean(records['deepseek-account-platform/default'])
  if (!hasAccountAuth && !refs.DEEPSEEK_API_KEY) {
    throw new WorkbenchError('NOT_READY', '请先在本机 DeepSeek Harness 中登录账号或配置 DeepSeek API 密钥。', 503)
  }
  return {
    credentialsJson: JSON.stringify({ version: 1, records, refs }),
    hasAccountAuth,
  }
}

async function verifyCodesign(appPath: string, sourceCdHash?: string): Promise<string | null> {
  if (sourceCdHash) {
    if (!/^[0-9a-f]{40}$/i.test(sourceCdHash)) {
      throw new WorkbenchError('INVALID_INPUT', 'YSS_DSH_ACP_SOURCE_CDHASH 格式无效。')
    }
    await execFileAsync(
      '/usr/bin/codesign',
      ['--verify', '--deep', '--strict', `-R=cdhash H"${sourceCdHash}"`, appPath],
      { timeout: 8_000 },
    )
    return sourceCdHash.toLowerCase()
  }
  await execFileAsync(
    '/usr/bin/codesign',
    ['--verify', '--deep', '--strict', `-R=${DSH_CODESIGN_REQUIREMENT}`, appPath],
    { timeout: 8_000 },
  )
  const { stdout } = await execFileAsync('/usr/bin/codesign', ['--display', '-r-', appPath], { timeout: 3_000 })
  return stdout.match(/cdhash H"([0-9a-f]{40})"/i)?.[1]?.toLowerCase() ?? null
}

function buildCordisPatchYaml(autoDisabledUnknown: readonly string[]): string {
  const seen = new Set<string>()
  const entries: string[] = []
  for (const id of [...DELIVERY_DISABLED_PLUGINS, ...autoDisabledUnknown]) {
    if (seen.has(id)) continue
    seen.add(id)
    entries.push(`- id: ${id}\n  disabled: true\n`)
  }
  return entries.join('\n')
}

export function realpathChecked(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    throw new WorkbenchError('NOT_READY', `无法解析路径：${path}`, 503)
  }
}

export function buildSeatbeltPolicy(params: {
  hasSessions: boolean
  editPort?: number
  loopbackPort?: number | null
}): { policy: string, defines: string[] } {
  let policy = DSH_SANDBOX_POLICY
  const defines: string[] = []
  if (params.hasSessions) {
    policy += '\n(allow file-read* file-write* (subpath (param "SESSIONS")))\n(allow file-link (subpath (param "SESSIONS")))\n'
  }
  const netRules: string[] = [
    '(remote tcp "*:443")',
    '(remote tcp "*:53")',
    '(remote udp "*:53")',
    '(remote unix-socket (literal "/private/var/run/mDNSResponder"))',
  ]
  if (params.editPort) {
    netRules.push('(remote tcp (param "EDIT_MCP"))')
    defines.push('-D', `EDIT_MCP=localhost:${params.editPort}`)
  }
  if (params.loopbackPort) {
    netRules.push('(remote tcp (param "MODEL_FIXTURE"))')
    defines.push('-D', `MODEL_FIXTURE=localhost:${params.loopbackPort}`)
  }
  policy += `\n(allow network-outbound ${netRules.join(' ')})\n`
  return { policy, defines }
}

interface ProbeCacheEntry {
  key: string
  expiresAt: number
  result: DshProbeResult
}

let probeCache: ProbeCacheEntry | null = null
const probeInFlight = new Map<string, Promise<DshProbeResult>>()

function canonicalDataDir(dataDir: string): string {
  try {
    return realpathSync(dataDir)
  } catch {
    return resolve(dataDir)
  }
}

function buildProbeCacheKey(rawDataDir: string): {
  dataDir: string
  key: string
  profileDir: string
  sourceCdHash?: string
  loopbackPort: number | null
} {
  const dataDir = canonicalDataDir(rawDataDir)
  const defaultProfile = defaultDshHome()
  const profileDir = resolve(process.env.DSH_HOME?.trim() || defaultProfile)
  const sourceCdHash = process.env.YSS_DSH_ACP_SOURCE_CDHASH?.trim() || undefined
  const loopbackPort = resolveLoopbackPort()
  let asarTag = 'missing'
  try {
    const st = statSync(DSH_APP_ASAR_PATH)
    asarTag = `${st.dev}:${st.ino}:${st.mtimeMs}:${st.size}`
  } catch {
    // Missing ASAR will be flagged during probe execution.
  }
  let credTag = 'missing'
  try {
    const st = statSync(join(profileDir, '.credentials.yaml'))
    credTag = `${st.dev}:${st.ino}:${st.mtimeMs}:${st.size}`
  } catch {
    // Missing credentials file will be reported by readDshCredentials.
  }
  const key = sha256(JSON.stringify([dataDir, profileDir, sourceCdHash ?? '', loopbackPort ?? 0, asarTag, credTag]))
  return { dataDir, key, profileDir, sourceCdHash, loopbackPort }
}

function parseDshConfigOptions(configOptions: unknown): {
  models: DshModelSpec[]
  currentModel: { provider: string, id: string } | null
  thinkingLevels: string[]
  currentThinkingLevel: string | null
} {
  const models: DshModelSpec[] = []
  let currentModel: { provider: string, id: string } | null = null
  const thinkingLevels: string[] = []
  let currentThinkingLevel: string | null = null

  if (!Array.isArray(configOptions)) {
    return { models, currentModel, thinkingLevels, currentThinkingLevel }
  }
  for (const item of configOptions) {
    if (!item || typeof item !== 'object') continue
    const opt = item as Record<string, unknown>
    if (opt.id === 'model' || opt.category === 'model') {
      if (typeof opt.currentValue === 'string') {
        currentModel = parseModelValue(opt.currentValue)
      }
      const rawOptions = Array.isArray(opt.options) ? opt.options : []
      for (const groupOrOption of rawOptions) {
        if (!groupOrOption || typeof groupOrOption !== 'object') continue
        const entry = groupOrOption as Record<string, unknown>
        if (Array.isArray(entry.options)) {
          for (const nested of entry.options) {
            const parsed = parseModelOption(nested)
            if (parsed) models.push(parsed)
          }
        } else {
          const parsed = parseModelOption(entry)
          if (parsed) models.push(parsed)
        }
      }
    } else if (opt.id === 'reasoning_effort' || opt.category === 'thought_level') {
      if (typeof opt.currentValue === 'string') currentThinkingLevel = opt.currentValue
      const rawOptions = Array.isArray(opt.options) ? opt.options : []
      for (const level of rawOptions) {
        if (level && typeof level === 'object') {
          const value = (level as Record<string, unknown>).value
          if (typeof value === 'string') thinkingLevels.push(value)
        }
      }
    }
  }
  return { models, currentModel, thinkingLevels, currentThinkingLevel }
}

function parseModelValue(value: string): { provider: string, id: string } | null {
  try {
    const arr: unknown = JSON.parse(value)
    if (Array.isArray(arr) && arr.length === 2 && typeof arr[0] === 'string' && typeof arr[1] === 'string') {
      if (SUPPORTED_DSH_PROVIDERS.has(arr[0])) return { provider: arr[0], id: arr[1] }
    }
  } catch {
    // Ignore non-JSON model config values.
  }
  return null
}

function parseModelOption(raw: unknown): DshModelSpec | null {
  if (!raw || typeof raw !== 'object') return null
  const entry = raw as Record<string, unknown>
  if (typeof entry.value !== 'string') return null
  const pair = parseModelValue(entry.value)
  if (!pair) return null
  return {
    provider: pair.provider,
    id: pair.id,
    displayName: typeof entry.name === 'string' ? entry.name : undefined,
  }
}

interface AcpConnection {
  sendRpc: (method: string, params: Record<string, unknown>, timeoutMs: number) => Promise<Record<string, unknown>>
  waitAccountModels: (sessionId: string, initialConfig: unknown, needAccount: boolean, timeoutMs: number) => Promise<ReturnType<typeof parseDshConfigOptions>>
  close: () => Promise<boolean>
  stderrTail: () => string
}

function isProcessGroupAlive(pgid: number): boolean {
  if (!Number.isInteger(pgid) || pgid <= 0) return false
  try {
    process.kill(-pgid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

function spawnDshAcpProcess(options: {
  stateDir: string
  privateCwd: string
  sessionsDir?: string
  editPort?: number
  loopbackPort?: number | null
  signal?: AbortSignal
  onUpdate?: (update: Record<string, unknown>) => void
  onProcessSpawned?: (info: { pid: number, pgid: number }) => void
  onProcessExited?: (closed: boolean) => void
}): AcpConnection {
  const appReal = realpathChecked(DSH_APP_PATH)
  const stateReal = realpathChecked(options.stateDir)
  const cwdReal = realpathChecked(options.privateCwd)
  const sessionsReal = options.sessionsDir ? realpathChecked(options.sessionsDir) : undefined

  const { policy, defines } = buildSeatbeltPolicy({
    hasSessions: Boolean(sessionsReal),
    editPort: options.editPort,
    loopbackPort: options.loopbackPort,
  })
  const sandboxArgs = ['-D', `APP=${appReal}`, '-D', `PROJECT=${cwdReal}`, '-D', `STATE=${stateReal}`]
  if (sessionsReal) sandboxArgs.push('-D', `SESSIONS=${sessionsReal}`)
  sandboxArgs.push(...defines, '-p', policy, DSH_BINARY_PATH, '--expose-internals', DSH_CLI_ENTRY_PATH, '--profile', 'acp')

  const env: Record<string, string> = {
    ELECTRON_RUN_AS_NODE: '1',
    HOME: stateReal,
    DSH_HOME: stateReal,
    DSH_PERMISSION_MODE: 'read-only',
    TMPDIR: stateReal,
    PATH: '/usr/bin:/bin',
    SHELL: '/bin/sh',
    LANG: 'en_US.UTF-8',
  }
  if (options.loopbackPort) {
    env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${options.loopbackPort}/v1`
  }

  const stderrRing = new StderrRingBuffer()
  const child: ChildProcess = spawn(DSH_SANDBOX_EXEC_PATH, sandboxArgs, {
    cwd: cwdReal,
    env,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  if (typeof child.pid === 'number' && child.pid > 0) {
    options.onProcessSpawned?.({ pid: child.pid, pgid: child.pid })
  }

  const killProcessTree = (sig: NodeJS.Signals) => {
    if (child.exitCode !== null) return
    if (process.platform !== 'win32' && typeof child.pid === 'number' && child.pid > 0) {
      try {
        process.kill(-child.pid, sig)
        return
      } catch {
        // Fallback to direct child signal if process group already exited.
      }
    }
    try {
      child.kill(sig)
    } catch {
      // Child already exited.
    }
  }

  let nextId = 1
  let stdoutBuf = ''
  let exitError: Error | null = null
  const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void, reject: (e: Error) => void }>()
  const configWaiters: Array<(opts: unknown) => void> = []

  const rejectAll = (err: Error) => {
    exitError = err
    for (const waiter of pending.values()) waiter.reject(err)
    pending.clear()
  }

  child.stderr?.on('data', (chunk: Buffer) => stderrRing.append(chunk))
  child.on('error', (err) => rejectAll(err))
  child.on('exit', (code, sig) => {
    const pgid = typeof child.pid === 'number' && child.pid > 0 ? child.pid : -1
    const groupDead = process.platform === 'win32' || pgid <= 0 || !isProcessGroupAlive(pgid)
    options.onProcessExited?.(groupDead)
    const tail = stderrRing.snapshot()
    const reason = `DSH ACP 进程已退出（code=${code ?? 'null'}, signal=${sig ?? 'none'}）${tail ? `\n${tail}` : ''}`
    rejectAll(new WorkbenchError('IO', reason, 503))
  })

  const onAbort = () => {
    killProcessTree('SIGTERM')
    rejectAll(new WorkbenchError('CANCELED', 'DeepSeek Harness 任务已取消。', 409))
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })

  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    stdoutBuf += chunk
    const lines = stdoutBuf.split('\n')
    stdoutBuf = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.trim()) continue
      let msg: { id?: number, method?: string, params?: Record<string, unknown>, result?: unknown, error?: { message?: string } }
      try {
        msg = JSON.parse(line) as typeof msg
      } catch {
        continue
      }
      if (typeof msg.id === 'number' && !msg.method) {
        const waiter = pending.get(msg.id)
        if (waiter) {
          pending.delete(msg.id)
          if (msg.error) waiter.reject(new WorkbenchError('IO', msg.error.message || 'DSH ACP 请求失败', 503))
          else waiter.resolve((msg.result ?? {}) as Record<string, unknown>)
        }
        continue
      }
      if (msg.method === 'session/request_permission' && typeof msg.id === 'number') {
        child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'cancelled' } } }) + '\n')
        continue
      }
      if (msg.method === 'session/update') {
        const update = (msg.params?.update ?? msg.params) as Record<string, unknown> | undefined
        if (update?.sessionUpdate === 'config_option_update') {
          for (const listener of [...configWaiters]) listener(update.configOptions)
        }
        if (update) options.onUpdate?.(update)
      }
    }
  })

  const sendRpc = (method: string, params: Record<string, unknown>, timeoutMs: number) =>
    new Promise<Record<string, unknown>>((resolveRpc, rejectRpc) => {
      if (exitError) return rejectRpc(exitError)
      if (!child.stdin || child.exitCode !== null) {
        const tail = stderrRing.snapshot()
        return rejectRpc(new WorkbenchError('IO', `DSH ACP 进程不可写${tail ? `\n${tail}` : ''}`, 503))
      }
      const id = nextId++
      const timer = setTimeout(() => {
        pending.delete(id)
        const tail = stderrRing.snapshot()
        rejectRpc(new WorkbenchError('TIMEOUT', `DSH ACP ${method} 超时${tail ? `\n${tail}` : ''}`, 504))
      }, timeoutMs)
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolveRpc(value)
        },
        reject: (err) => {
          clearTimeout(timer)
          rejectRpc(err)
        },
      })
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })

  const extractRawModelValue = (configOptions: unknown): string | null => {
    if (!Array.isArray(configOptions)) return null
    for (const item of configOptions) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if ((rec.id === 'model' || rec.category === 'model') && typeof rec.currentValue === 'string') {
        return rec.currentValue
      }
    }
    return null
  }

  const waitAccountModels = async (sessionId: string, initialConfig: unknown, needAccount: boolean, timeoutMs: number) => {
    let rawOptions: unknown = initialConfig
    let parsed = parseDshConfigOptions(rawOptions)
    if (!needAccount || parsed.models.some(m => m.provider === ACCOUNT_PROVIDER)) return parsed

    const deadline = Date.now() + timeoutMs
    let resolved = false
    await new Promise<void>((resolveWait) => {
      const deadlineTimer = setTimeout(() => {
        if (!resolved) {
          resolved = true
          cleanupWait()
        }
      }, timeoutMs)

      const onConfig = (opts: unknown) => {
        rawOptions = opts
        const next = parseDshConfigOptions(opts)
        if (next.models.some(m => m.provider === ACCOUNT_PROVIDER)) {
          parsed = next
          if (!resolved) {
            resolved = true
            cleanupWait()
          }
        }
      }

      const pollTimer = setInterval(() => {
        if (resolved) return
        const remaining = deadline - Date.now()
        if (remaining <= 0) return
        const currentValue = extractRawModelValue(rawOptions)
        if (!currentValue) return
        // DSH may populate deepseek-account models without sending an unsolicited notification;
        // reapplying the active model value fetches the complete up-to-date catalog.
        void sendRpc('session/set_config_option', {
          sessionId,
          configId: 'model',
          value: currentValue,
        }, Math.min(remaining, 2_000)).then((res) => {
          if (resolved || !Array.isArray(res.configOptions)) return
          rawOptions = res.configOptions
          const next = parseDshConfigOptions(res.configOptions)
          if (next.models.some(m => m.provider === ACCOUNT_PROVIDER)) {
            parsed = next
            resolved = true
            cleanupWait()
          }
        }).catch(() => {
          // Ignore transient polling failures until overall wait deadline expires.
        })
      }, 250)

      function cleanupWait() {
        clearTimeout(deadlineTimer)
        clearInterval(pollTimer)
        const idx = configWaiters.indexOf(onConfig)
        if (idx >= 0) configWaiters.splice(idx, 1)
        resolveWait()
      }

      configWaiters.push(onConfig)
    })
    return parsed
  }

  const close = async (): Promise<boolean> => {
    options.signal?.removeEventListener('abort', onAbort)
    const pgid = typeof child.pid === 'number' && child.pid > 0 ? child.pid : -1
    if (child.exitCode === null) {
      killProcessTree('SIGTERM')
      await new Promise<void>((done) => {
        const timer = setTimeout(() => {
          killProcessTree('SIGKILL')
          done()
        }, 1200)
        child.once('exit', () => {
          clearTimeout(timer)
          done()
        })
      })
    }
    if (process.platform === 'win32' || pgid <= 0) {
      return child.exitCode !== null
    }
    if (isProcessGroupAlive(pgid)) {
      killProcessTree('SIGKILL')
      const deadline = Date.now() + 800
      while (Date.now() < deadline && isProcessGroupAlive(pgid)) {
        await new Promise(r => setTimeout(r, 60))
      }
    }
    const dead = !isProcessGroupAlive(pgid)
    if (dead) options.onProcessExited?.(true)
    return dead
  }

  return { sendRpc, waitAccountModels, close, stderrTail: () => stderrRing.snapshot() }
}

function assertInitCapabilities(init: Record<string, unknown>, requireHttpMcp: boolean): void {
  const agentInfo = init.agentInfo as { name?: string } | undefined
  if (init.protocolVersion !== 1 || agentInfo?.name !== 'deepseek-harness-acp') {
    throw new WorkbenchError('NOT_READY', `无法识别 DSH ACP 协议响应（agent=${agentInfo?.name ?? 'unknown'}）。`, 503)
  }
  const caps = init.agentCapabilities as {
    mcpCapabilities?: { http?: boolean }
    sessionCapabilities?: { resume?: unknown, close?: unknown }
  } | undefined
  if (requireHttpMcp && caps?.mcpCapabilities?.http !== true) {
    throw new WorkbenchError('NOT_READY', '当前 DeepSeek Harness 不支持 HTTP MCP 工具通道。', 503)
  }
  if (!caps?.sessionCapabilities?.resume || !caps?.sessionCapabilities?.close) {
    throw new WorkbenchError('NOT_READY', '当前 DeepSeek Harness 缺少 session/resume 或 session/close 能力。', 503)
  }
}

async function runFreshProbe(dataDir: string, signal?: AbortSignal): Promise<DshProbeResult> {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    return unavailableProbe(
      'platform',
      'DeepSeek Harness 隔离运行时当前仅支持 macOS Apple Silicon。',
      [],
      [],
      null,
    )
  }

  const defaultProfile = defaultDshHome()
  const profileDir = resolve(process.env.DSH_HOME?.trim() || defaultProfile)
  const sourceCdHash = process.env.YSS_DSH_ACP_SOURCE_CDHASH?.trim() || undefined
  const loopbackPort = resolveLoopbackPort()
  if (sourceCdHash && profileDir === resolve(defaultProfile)) {
    return unavailableProbe('sandbox', 'DSH 源码构建须使用独立 DSH_HOME Profile。', [], [], null)
  }
  if (loopbackPort && !sourceCdHash) {
    return unavailableProbe('sandbox', '回环测试要求固定签名的 DSH 源码构建和独立 Profile。', [], [], null)
  }

  let version: string
  let unknownPlugins: string[] = []
  let autoDisabledUnknown: string[] = []
  let isolationWarning: string | null = null
  let credentialsJson: string
  let hasAccountAuth = false

  try {
    statSync(DSH_BINARY_PATH)
    version = readBundleVersion(DSH_INFO_PLIST_PATH)
    if (compareSemver(version, MIN_DSH_VERSION) < 0) {
      return unavailableProbe(
        'version',
        `DeepSeek Harness 版本（${version}）低于最低要求 ${MIN_DSH_VERSION}，请先升级。`,
        [],
        [],
        null,
        version,
      )
    }
    await verifyCodesign(DSH_APP_PATH, sourceCdHash)
    const cordisInfo = inspectAsarCordis(DSH_APP_ASAR_PATH)
    unknownPlugins = cordisInfo.unknownPlugins
    autoDisabledUnknown = cordisInfo.autoDisabledUnknown
    isolationWarning = cordisInfo.isolationWarning
    const creds = readDshCredentials(profileDir, Boolean(loopbackPort))
    credentialsJson = creds.credentialsJson
    hasAccountAuth = creds.hasAccountAuth
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    const issue =
      error instanceof WorkbenchError && error.code === 'NOT_READY'
        ? 'credentials'
        : msg.includes('签名')
          ? 'sandbox'
          : msg.includes('版本')
            ? 'version'
            : 'missing'
    return unavailableProbe(issue, msg, unknownPlugins, autoDisabledUnknown, isolationWarning)
  }

  const basis =
    !sourceCdHash && profileDir === resolve(defaultProfile) && !loopbackPort
      ? [version, JSON.parse(credentialsJson), dataDir, autoDisabledUnknown]
      : [version, JSON.parse(credentialsJson), dataDir, profileDir, sourceCdHash ?? '', loopbackPort ?? 0, autoDisabledUnknown]
  const runtimeIdentity = sha256(JSON.stringify(basis))

  const probeRoot = mkdtempSync(join(tmpdir(), 'yss-dsh-probe-'))
  chmodSync(probeRoot, 0o700)
  const stateDir = join(probeRoot, 'state')
  const cwdDir = join(probeRoot, 'cwd')
  mkdirSync(join(stateDir, 'profiles/acp'), { recursive: true, mode: 0o700 })
  mkdirSync(cwdDir, { recursive: true, mode: 0o700 })
  publishPrivateFile(join(stateDir, '.credentials.yaml'), credentialsJson)
  writeFileSync(join(stateDir, 'profiles/acp/cordis.patch.yml'), buildCordisPatchYaml(autoDisabledUnknown), {
    mode: 0o600,
  })

  const conn = spawnDshAcpProcess({
    stateDir,
    privateCwd: cwdDir,
    loopbackPort,
    signal,
  })
  try {
    const init = await conn.sendRpc('initialize', { protocolVersion: 1, clientCapabilities: {} }, 10_000)
    assertInitCapabilities(init, true)
    const session = await conn.sendRpc('session/new', { cwd: realpathChecked(cwdDir), mcpServers: [] }, 12_000)
    const config = await conn.waitAccountModels(String(session.sessionId ?? ''), session.configOptions, hasAccountAuth, 5_000)
    if (typeof session.sessionId === 'string') {
      await conn.sendRpc('session/close', { sessionId: session.sessionId }, 2_000).catch(() => {})
    }
    return {
      status: {
        host: 'dsh',
        available: true,
        identity: runtimeIdentity,
        model: config.currentModel ?? (config.models[0] ? { provider: config.models[0].provider, id: config.models[0].id } : null),
        thinkingLevel: config.currentThinkingLevel ?? config.thinkingLevels[0] ?? null,
        thinkingLevels: config.thinkingLevels,
        issue: null,
        message: isolationWarning,
        executable: DSH_BINARY_PATH,
        version,
        ...(unknownPlugins.length ? { unknownPlugins } : {}),
        ...(isolationWarning ? { isolationWarning } : {}),
      },
      models: config.models,
      unknownPlugins,
      autoDisabledUnknown,
      isolationWarning,
      runtimeIdentity,
      credentialsJson,
      profileDir,
      loopbackPort,
      hasAccountAuth,
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return unavailableProbe('acp', msg, unknownPlugins, autoDisabledUnknown, isolationWarning, version)
  } finally {
    await conn.close()
    rmSync(probeRoot, { recursive: true, force: true })
  }
}

function unavailableProbe(
  issue: string,
  message: string,
  unknownPlugins: string[],
  autoDisabledUnknown: string[],
  isolationWarning: string | null,
  version: string | null = null,
): DshProbeResult {
  return {
    status: {
      host: 'dsh',
      available: false,
      identity: null,
      model: null,
      thinkingLevel: null,
      thinkingLevels: [],
      issue,
      message,
      executable: process.platform === 'darwin' ? DSH_BINARY_PATH : null,
      version,
      ...(unknownPlugins.length ? { unknownPlugins } : {}),
      ...(isolationWarning ? { isolationWarning } : {}),
    },
    models: [],
    unknownPlugins,
    autoDisabledUnknown,
    isolationWarning,
    runtimeIdentity: null,
    credentialsJson: null,
    profileDir: null,
    loopbackPort: null,
    hasAccountAuth: false,
  }
}

/**
 * Probe local DeepSeek Harness runtime with non-blocking singleflight 20s caching keyed by runtime state digest.
 * @param dataDir - Workbench data directory anchoring runtime identity.
 * @param options - Optional cache bypass, selected model check, or abort signal.
 * @returns Cached or fresh probe result including models, capabilities, and unknown plugin warnings.
 */
export async function probeDsh(
  dataDir: string,
  options: { force?: boolean, selectedModel?: { provider: string, id: string } | null, signal?: AbortSignal } = {},
): Promise<DshProbeResult> {
  const { dataDir: canonicalDir, key } = buildProbeCacheKey(dataDir)
  const now = Date.now()
  let result: DshProbeResult
  if (!options.force && probeCache && probeCache.key === key && probeCache.expiresAt > now) {
    result = probeCache.result
  } else {
    let inflight = probeInFlight.get(key)
    if (!inflight || options.force) {
      inflight = runFreshProbe(canonicalDir, options.signal).finally(() => {
        if (probeInFlight.get(key) === inflight) probeInFlight.delete(key)
      })
      probeInFlight.set(key, inflight)
    }
    result = await inflight
    if (result.status.available) {
      probeCache = { key, expiresAt: Date.now() + PROBE_CACHE_TTL_MS, result }
    } else if (options.force) {
      probeCache = null
    }
  }
  return applySelectedModelStatus(result, options.selectedModel ?? null)
}

function applySelectedModelStatus(
  probe: DshProbeResult,
  selected: { provider: string, id: string } | null,
): DshProbeResult {
  if (!probe.status.available || !selected) return probe
  if (!SUPPORTED_DSH_PROVIDERS.has(selected.provider)) {
    return {
      ...probe,
      status: {
        ...probe.status,
        available: false,
        model: selected,
        issue: 'model',
        message: `DeepSeek Harness 不支持模型提供方 ${selected.provider}。`,
      },
    }
  }
  const matched = probe.models.find(m => m.provider === selected.provider && m.id === selected.id)
  if (!matched) {
    return {
      ...probe,
      status: {
        ...probe.status,
        available: false,
        model: selected,
        issue: 'model',
        message: `当前 DeepSeek Harness 未提供所选模型 ${selected.provider}/${selected.id}。`,
      },
    }
  }
  return {
    ...probe,
    status: {
      ...probe.status,
      model: { provider: matched.provider, id: matched.id },
    },
  }
}

/** Check whether a DSH ACP session transcript already exists under `sessionsDir`. */
export function dshSessionAvailable(sessionsDir: string, sessionId: string): boolean {
  if (!/^[a-zA-Z0-9._-]+$/.test(sessionId)) return false
  try {
    const legacyFile = join(sessionsDir, `${sessionId}.jsonl`)
    if (lstatSync(legacyFile).isFile() && lstatSync(legacyFile).size > 0) return true
  } catch {
    // Check current JSONL v4 directory layout (`sessions/<cwdHash>/session-<id>/session.*`).
  }
  const dirNames = [sessionId, `session-${sessionId}`]
  try {
    for (const bucket of readdirSync(sessionsDir, { withFileTypes: true })) {
      if (!bucket.isDirectory()) continue
      for (const dirName of dirNames) {
        const candidateDir = join(sessionsDir, bucket.name, dirName)
        try {
          if (!lstatSync(candidateDir).isDirectory()) continue
          for (const file of readdirSync(candidateDir, { withFileTypes: true })) {
            if (!file.isFile() || file.name === 'session.lock') continue
            if (statSync(join(candidateDir, file.name)).size > 0) return true
          }
        } catch {
          // Ignore missing or unreadable session directory bucket.
        }
      }
    }
  } catch {
    return false
  }
  return false
}

/** Normalize and verify a workspace relative path against protected names and traversal. */
export function normalizeRelativePath(raw: unknown): string {
  if (typeof raw !== 'string') throw new WorkbenchError('INVALID_INPUT', '文件路径必须是字符串。')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes('\0') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new WorkbenchError('UNSAFE_PATH', '仅允许使用工作区内的相对路径。')
  }
  const parts = trimmed.split('/').filter(Boolean)
  if (parts.length === 0) throw new WorkbenchError('UNSAFE_PATH', '文件路径不能为空。')
  for (const part of parts) {
    if (part === '.' || part === '..' || isProtectedFileName(part)) {
      throw new WorkbenchError('UNSAFE_PATH', `禁止访问受保护或越界路径：${part}`)
    }
  }
  return parts.join('/')
}

/** Match protected configuration/credential filenames blocked from agent file tools. */
export function isProtectedFileName(part: string): boolean {
  const lower = part.toLowerCase()
  return (
    lower === '.git' ||
    lower === '.gitmodules' ||
    lower === '.yss' ||
    lower === '.grok' ||
    lower === '.claude' ||
    lower === '.cursor' ||
    lower === '.mcp.json' ||
    lower === '.env' ||
    lower.startsWith('.env.') ||
    lower.endsWith('.pem') ||
    lower.endsWith('.key') ||
    lower.endsWith('.p12') ||
    lower.endsWith('.pfx')
  )
}

function resolveWorkspaceTarget(realRoot: string, relPath: string): { absPath: string, realParent: string } {
  const segments = relPath.split('/')
  let current = realRoot
  for (let i = 0; i < segments.length; i += 1) {
    const next = join(current, segments[i])
    try {
      const st = lstatSync(next)
      if (st.isSymbolicLink()) throw new WorkbenchError('UNSAFE_PATH', `禁止经过符号链接访问：${relPath}`)
      if (i < segments.length - 1 && !st.isDirectory()) {
        throw new WorkbenchError('UNSAFE_PATH', `父路径不是目录：${relPath}`)
      }
      if (i === segments.length - 1 && !st.isFile()) {
        throw new WorkbenchError('UNSAFE_PATH', `目标不是普通文件：${relPath}`)
      }
      current = realpathSync(next)
      if (!inside(realRoot, current)) {
        throw new WorkbenchError('UNSAFE_PATH', `路径越出工作区边界：${relPath}`)
      }
    } catch (error) {
      if (!missing(error)) throw error
      for (let j = i; j < segments.length - 1; j += 1) {
        current = join(current, segments[j])
      }
      const absPath = resolve(realRoot, relPath)
      if (!inside(realRoot, absPath) || absPath === realRoot) {
        throw new WorkbenchError('UNSAFE_PATH', `路径越出工作区边界：${relPath}`)
      }
      return { absPath, realParent: dirname(absPath) }
    }
  }
  const absPath = resolve(realRoot, relPath)
  if (!inside(realRoot, absPath) || absPath === realRoot) {
    throw new WorkbenchError('UNSAFE_PATH', `路径越出工作区边界：${relPath}`)
  }
  return { absPath, realParent: dirname(absPath) }
}

function writeAtomicRegularFile(absPath: string, bytes: Buffer, mode = 0o644): void {
  const dir = dirname(absPath)
  const tmp = join(dir, `.yss-edit-${process.pid}-${randomBytes(6).toString('hex')}.tmp`)
  try {
    writeFileSync(tmp, bytes, { mode, flag: 'wx' })
    renameSync(tmp, absPath)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw error
  }
}

function rollbackWorkspaceFile(absPath: string, existed: boolean, prevBytes: Buffer | null, prevMode: number): void {
  if (existed && prevBytes !== null) {
    writeAtomicRegularFile(absPath, prevBytes, prevMode)
  } else {
    rmSync(absPath, { force: true })
  }
}

function readJsonBody(req: IncomingMessage, limitBytes: number): Promise<unknown> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > limitBytes) {
        rejectBody(new WorkbenchError('INVALID_INPUT', 'MCP 请求体积超过限制。'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        rejectBody(new WorkbenchError('INVALID_INPUT', 'MCP JSON 无效。'))
      }
    })
    req.on('error', rejectBody)
  })
}

function mcpToolResult(text: string, isError = false) {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  }
}

function respondJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

/**
 * Start a loopback authenticated HTTP MCP file server (`read`, `edit`, `write`) for isolated DSH Delivery turns.
 * Guarantees strong SQLite write persistence by atomically rolling back workspace files if persistence fails.
 */
export async function startEditServer(options: EditServerOptions): Promise<EditServerHandle> {
  const allowFileTools = options.allowFileTools !== false
  const interactiveTools = Boolean(options.onAskQuestion || options.onUpdatePlan)
  const realRoot = allowFileTools ? realpathChecked(options.root) : ''
  const token = randomBytes(24).toString('hex')
  const expectedAuth = `Bearer ${token}`
  let armed = false
  let closed = false
  let inFlight = 0
  const idleWaiters: Array<() => void> = []

  const finishOp = () => {
    inFlight -= 1
    if (inFlight <= 0) {
      inFlight = 0
      while (idleWaiters.length) idleWaiters.shift()?.()
    }
  }

  const allowRead = (relPath: string): boolean => {
    if (options.canReadPath) return options.canReadPath(relPath)
    if (options.allowedPath) return options.allowedPath(relPath)
    return true
  }

  const allowWrite = (relPath: string): boolean => {
    if (options.canWritePath) return options.canWritePath(relPath)
    if (options.allowedPath) return options.allowedPath(relPath)
    return true
  }

  const listAllowedFiles = (subDirRaw: unknown, limit = 200): string[] => {
    let baseRel = ''
    if (typeof subDirRaw === 'string' && subDirRaw.trim() && subDirRaw.trim() !== '.') {
      baseRel = normalizeRelativePath(subDirRaw)
    }
    const startDir = baseRel ? resolve(realRoot, baseRel) : realRoot
    const results: string[] = []
    const walk = (dir: string, relPrefix: string) => {
      if (results.length >= limit) return
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      for (const entry of entries) {
        if (results.length >= limit) break
        if (entry.isSymbolicLink() || isProtectedFileName(entry.name) || entry.name === 'node_modules') continue
        const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
        const childAbs = join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(childAbs, childRel)
        } else if (entry.isFile() && allowRead(childRel)) {
          results.push(childRel)
        }
      }
    }
    try {
      const st = lstatSync(startDir)
      if (st.isSymbolicLink() || !st.isDirectory() || !inside(realRoot, realpathSync(startDir))) {
        throw new WorkbenchError('UNSAFE_PATH', `目录不在允许范围内：${baseRel || '.'}`)
      }
    } catch (error) {
      if (error instanceof WorkbenchError) throw error
      throw new WorkbenchError('NOT_FOUND', `目录不存在：${baseRel || '.'}`, 404)
    }
    walk(startDir, baseRel)
    return results
  }

  const handleToolCall = async (name: string, args: Record<string, unknown>) => {
    if (!armed || closed) return mcpToolResult('工具通道当前未启用或已撤回。', true)

    if (name === 'ask_bot_question') {
      if (!options.onAskQuestion) {
        return mcpToolResult('当前会话未启用提问工具。', true)
      }
      const parsed = z.object({
        prompt: z.string().trim().min(1, '问题内容不能为空').max(4000, '问题内容过长'),
        reason: z.string().trim().max(4000, '说明内容过长').optional().default(''),
        options: z.array(z.string().trim().min(1, '选项不能为空').max(512, '选项过长')).max(5, '选项最多 5 项').optional().default([]),
      }).safeParse(args)
      if (!parsed.success) {
        return mcpToolResult(parsed.error.issues[0]?.message ?? '提问参数无效。', true)
      }
      const answer = await options.onAskQuestion(parsed.data)
      return mcpToolResult(answer.trim() ? answer : '（用户未填写文字，已确认继续）')
    }

    if (name === 'update_plan') {
      if (!options.onUpdatePlan) {
        return mcpToolResult('当前会话未启用计划工具。', true)
      }
      const parsed = z.object({
        steps: z.array(z.object({
          title: z.string().trim().min(1).max(512),
          status: z.enum(['pending', 'inProgress', 'completed']),
        })).min(1).max(20),
      }).safeParse(args)
      if (!parsed.success) {
        return mcpToolResult('update_plan 参数无效：steps 须包含 1 到 20 条有效步骤。', true)
      }
      await options.onUpdatePlan(parsed.data.steps)
      return mcpToolResult('已更新本轮执行计划。')
    }

    if (name === 'run_verifier') {
      if (!options.onRunVerifier) {
        return mcpToolResult('当前会话未启用受控验证运行器。', true)
      }
      const parsed = z.object({
        verifierId: z.string().trim().min(1, 'verifierId 不能为空').max(64),
        target: z.string().trim().max(256).optional(),
      }).safeParse(args)
      if (!parsed.success) {
        return mcpToolResult(parsed.error.issues[0]?.message ?? 'run_verifier 参数无效。', true)
      }
      const res = await options.onRunVerifier(parsed.data)
      return mcpToolResult(res.text, res.isError === true)
    }

    if (!allowFileTools) {
      return mcpToolResult('当前会话未关联登记工程，不支持工程文件工具。', true)
    }

    if (name === 'list_files') {
      try {
        const files = listAllowedFiles(args.dir)
        return mcpToolResult(files.length ? files.join('\n') : '(无匹配文件)')
      } catch (error) {
        if (error instanceof WorkbenchError && error.code === 'UNSAFE_PATH') {
          await options.onBoundaryViolation?.({ kind: 'read', path: String(args.dir ?? ''), reason: error.message })
          return mcpToolResult(error.message, true)
        }
        throw error
      }
    }

    let relPath: string
    try {
      relPath = normalizeRelativePath(args.path)
    } catch (error) {
      if (error instanceof WorkbenchError && error.code === 'UNSAFE_PATH') {
        const kind = name === 'read' ? 'read' : 'write'
        await options.onBoundaryViolation?.({ kind, path: String(args.path ?? ''), reason: error.message })
        return mcpToolResult(error.message, true)
      }
      throw error
    }

    if (name === 'read') {
      if (!allowRead(relPath)) {
        const reason = `路径不在本轮允许读取范围内：${relPath}`
        await options.onBoundaryViolation?.({ kind: 'read', path: relPath, reason })
        return mcpToolResult(reason, true)
      }
      let absPath: string
      try {
        absPath = resolveWorkspaceTarget(realRoot, relPath).absPath
      } catch (error) {
        if (error instanceof WorkbenchError && error.code === 'UNSAFE_PATH') {
          await options.onBoundaryViolation?.({ kind: 'read', path: relPath, reason: error.message })
          return mcpToolResult(error.message, true)
        }
        throw error
      }
      const st = lstatSync(absPath)
      if (!st.isFile()) return mcpToolResult(`路径不是可读取文件：${relPath}`, true)
      if (st.size > MAX_EDIT_FILE_BYTES) return mcpToolResult(`文件过大（超过 512 KiB）：${relPath}`, true)
      const bytes = readFileSync(absPath)
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      await options.onFileRead?.({ path: relPath, digest: sha256(bytes), bytes: bytes.length })
      return mcpToolResult(text)
    }

    if (options.readOnly) {
      const reason = '当前为只读核对模式，禁止修改文件。'
      await options.onBoundaryViolation?.({ kind: 'write', path: relPath, reason })
      return mcpToolResult(reason, true)
    }
    if (name !== 'edit' && name !== 'write') {
      return mcpToolResult(`未知工具：${name}`, true)
    }
    if (!allowWrite(relPath)) {
      const reason = `路径不在本轮允许写入白名单内：${relPath}`
      await options.onBoundaryViolation?.({ kind: 'write', path: relPath, reason })
      return mcpToolResult(reason, true)
    }

    let absPath: string
    try {
      absPath = resolveWorkspaceTarget(realRoot, relPath).absPath
    } catch (error) {
      if (error instanceof WorkbenchError && error.code === 'UNSAFE_PATH') {
        await options.onBoundaryViolation?.({ kind: 'write', path: relPath, reason: error.message })
        return mcpToolResult(error.message, true)
      }
      throw error
    }
    let existed = false
    let prevBytes: Buffer | null = null
    let prevMode = 0o644
    try {
      const st = lstatSync(absPath)
      if (!st.isFile()) return mcpToolResult(`目标不是普通文件：${relPath}`, true)
      if (st.size > MAX_EDIT_FILE_BYTES) return mcpToolResult(`原文件过大：${relPath}`, true)
      existed = true
      prevBytes = readFileSync(absPath)
      prevMode = st.mode & 0o777
    } catch (error) {
      if (!missing(error)) throw error
      if (name === 'edit') return mcpToolResult(`待编辑文件不存在：${relPath}`, true)
    }

    let nextContent: string
    if (name === 'edit') {
      if (typeof args.oldText !== 'string' || typeof args.newText !== 'string' || !args.oldText.length) {
        return mcpToolResult('edit 工具需要非空 oldText 和 newText 字符串。', true)
      }
      const prevText = new TextDecoder('utf-8', { fatal: true }).decode(prevBytes!)
      const matches = prevText.split(args.oldText).length - 1
      if (matches === 0) return mcpToolResult(`未在 ${relPath} 中找到匹配 oldText。`, true)
      if (matches > 1) return mcpToolResult(`${relPath} 中存在多处匹配 oldText，请补充更精确上下文。`, true)
      nextContent = prevText.replace(args.oldText, () => String(args.newText))
    } else {
      if (typeof args.content !== 'string') return mcpToolResult('write 工具需要 content 字符串。', true)
      nextContent = args.content
    }

    const nextBytes = Buffer.from(nextContent, 'utf8')
    if (nextBytes.length > MAX_EDIT_FILE_BYTES) {
      return mcpToolResult(`写入内容超过 512 KiB 限制：${relPath}`, true)
    }
    mkdirSync(dirname(absPath), { recursive: true })
    writeAtomicRegularFile(absPath, nextBytes, prevMode)

    const beforeDigest = prevBytes ? sha256(prevBytes) : null
    const afterDigest = sha256(nextBytes)
    try {
      await options.onFileWritten({
        path: relPath,
        beforeDigest,
        afterDigest,
        bytesWritten: nextBytes.length,
        mode: name,
        beforeBytes: prevBytes,
        afterBytes: nextBytes,
      })
    } catch (persistError) {
      const reason = persistError instanceof Error ? persistError.message : String(persistError)
      try {
        rollbackWorkspaceFile(absPath, existed, prevBytes, prevMode)
      } catch (rollbackError) {
        const rbMsg = rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
        try {
          await options.onFileWriteFailed?.({ path: relPath, reason: `持久化及回滚均失败：${reason}; ${rbMsg}` })
        } catch {
          // Best-effort audit record after double failure.
        }
        return mcpToolResult(`写入记录持久化失败且文件回滚受阻（${rbMsg}），请核查工作树。`, true)
      }
      try {
        await options.onFileWriteFailed?.({ path: relPath, reason })
      } catch {
        // Best-effort failure record; file rollback already succeeded.
      }
      return mcpToolResult(`写入记录持久化失败，已自动回滚工作区文件 ${relPath}：${reason}`, true)
    }

    return mcpToolResult(`已${name === 'edit' ? '编辑' : '写入'} ${relPath}（${nextBytes.length} bytes）`)
  }

  const server = createServer(async (req, res) => {
    if (req.headers.origin !== undefined || !sameSecret(req.headers.authorization, expectedAuth)) {
      res.writeHead(403).end()
      return
    }
    if (req.method !== 'POST' || req.url !== '/mcp') {
      res.writeHead(404).end()
      return
    }

    let body: unknown
    try {
      body = await readJsonBody(req, MAX_MCP_BODY_BYTES)
    } catch {
      respondJson(res, 200, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      respondJson(res, 200, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } })
      return
    }
    const rpc = body as { jsonrpc?: unknown, id?: unknown, method?: unknown, params?: Record<string, unknown> }
    if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
      respondJson(res, 200, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } })
      return
    }
    if (rpc.id === undefined) {
      res.writeHead(202).end()
      return
    }

    const params = rpc.params ?? {}
    if (rpc.method === 'initialize') {
      const reqVer = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
      const protocolVersion =
        reqVer === '2025-03-26' || reqVer === '2025-06-18' || reqVer === '2025-11-25' ? reqVer : '2025-11-25'
      respondJson(res, 200, {
        jsonrpc: '2.0',
        id: rpc.id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'yss', version: '0.1.0' },
        },
      })
      return
    }

    if (rpc.method === 'ping') {
      respondJson(res, 200, { jsonrpc: '2.0', id: rpc.id, result: {} })
      return
    }

    if (rpc.method === 'tools/list') {
      const tools: Array<Record<string, unknown>> = []
      if (allowFileTools) {
        tools.push(
          {
            name: 'list_files',
            description: '列出工作区允许读取范围内的普通文件路径（最多 200 条）。',
            inputSchema: {
              type: 'object',
              properties: { dir: { type: 'string', description: '可选相对目录路径，默认工作区根路径' } },
            },
          },
          {
            name: 'read',
            description: '读取工作区允许范围内的文本文件。',
            inputSchema: {
              type: 'object',
              properties: { path: { type: 'string', description: '相对工作区根路径的文件路径' } },
              required: ['path'],
            },
          },
        )
        if (!options.readOnly) {
          tools.push(
            {
              name: 'edit',
              description: '对允许编辑的文件做精确唯一文本替换。',
              inputSchema: {
                type: 'object',
                properties: {
                  path: { type: 'string' },
                  oldText: { type: 'string' },
                  newText: { type: 'string' },
                },
                required: ['path', 'oldText', 'newText'],
              },
            },
            {
              name: 'write',
              description: '创建或覆写允许范围内的文本文件。',
              inputSchema: {
                type: 'object',
                properties: {
                  path: { type: 'string' },
                  content: { type: 'string' },
                },
                required: ['path', 'content'],
              },
            },
          )
        }
      }
      if (options.onAskQuestion) {
        tools.push({
          name: 'ask_bot_question',
          description: '任务必须由用户决定时，在本轮询问并等待答复。可用自然语言给出建议和可选答复（最多 5 项）。',
          inputSchema: {
            type: 'object',
            properties: {
              prompt: { type: 'string', description: '需要用户回答的具体问题' },
              reason: { type: 'string', description: '这个决定如何影响原任务' },
              options: {
                type: 'array',
                items: { type: 'string' },
                maxItems: 5,
                description: '一种可选答复列表（最多 5 项）',
              },
            },
            required: ['prompt', 'reason'],
          },
        })
      }
      if (options.onUpdatePlan) {
        tools.push({
          name: 'update_plan',
          description: '在复杂任务中报告本轮实际步骤。每次提交完整列表，随执行更新状态。',
          inputSchema: {
            type: 'object',
            properties: {
              steps: {
                type: 'array',
                minItems: 1,
                maxItems: 20,
                items: {
                  type: 'object',
                  properties: {
                    title: { type: 'string', minLength: 1, maxLength: 512 },
                    status: { type: 'string', enum: ['pending', 'inProgress', 'completed'] },
                  },
                  required: ['title', 'status'],
                },
              },
            },
            required: ['steps'],
          },
        })
      }
      if (options.onRunVerifier) {
        tools.push({
          name: 'run_verifier',
          description: '通过工作台受控验证运行器执行当前 Mandate 锁定的预登记测试/检查项，产出原生验证凭证。',
          inputSchema: {
            type: 'object',
            properties: {
              verifierId: { type: 'string', description: '当前 Mandate 已锁定的验证项标识' },
              target: { type: 'string', description: '可选单个测试文件路径或安全测试用例筛选标识（仅当该验证项允许筛选）' },
            },
            required: ['verifierId'],
          },
        })
      }
      respondJson(res, 200, { jsonrpc: '2.0', id: rpc.id, result: { tools } })
      return
    }

    if (rpc.method === 'tools/call') {
      inFlight += 1
      try {
        const toolName = typeof params.name === 'string' ? params.name : ''
        const toolArgs =
          params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {}
        const result = await handleToolCall(toolName, toolArgs)
        respondJson(res, 200, { jsonrpc: '2.0', id: rpc.id, result })
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        respondJson(res, 200, { jsonrpc: '2.0', id: rpc.id, result: mcpToolResult(msg, true) })
      } finally {
        finishOp()
      }
      return
    }

    respondJson(res, 200, { jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Method not found' } })
  })

  server.requestTimeout = 0
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rejectListen)
      resolveListen()
    })
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new WorkbenchError('IO', '无法获取 EditServer 监听端口。')

  return {
    port: addr.port,
    token,
    allowFileTools,
    interactiveTools,
    verifierTools: Boolean(options.onRunVerifier),
    descriptor: () => ({
      name: 'yss',
      type: 'http',
      url: `http://127.0.0.1:${addr.port}/mcp`,
      headers: [{ name: 'Authorization', value: expectedAuth }],
    }),
    arm: () => {
      armed = true
    },
    disarm: () => {
      armed = false
    },
    waitSettled: async (timeoutMs = 2_000) => {
      if (inFlight === 0) return true
      return new Promise<boolean>((resolveWait) => {
        const timer = setTimeout(() => {
          const idx = idleWaiters.indexOf(onIdle)
          if (idx >= 0) idleWaiters.splice(idx, 1)
          resolveWait(false)
        }, timeoutMs)
        function onIdle() {
          clearTimeout(timer)
          resolveWait(true)
        }
        idleWaiters.push(onIdle)
      })
    },
    close: async () => {
      closed = true
      armed = false
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    },
  }
}

/**
 * Execute one isolated DeepSeek Harness ACP turn (used by Bot Delivery implement & read-only review rounds).
 */
function toolOperationFromTitle(title: string): string {
  const clean = title.startsWith('mcp__yss__') ? title.slice('mcp__yss__'.length) : title
  if (clean === 'list_files') return 'ls'
  if (
    clean === 'read'
    || clean === 'edit'
    || clean === 'write'
    || clean === 'ask_bot_question'
    || clean === 'update_plan'
  ) {
    return clean
  }
  return title
}
export async function runDshAcpPrompt(options: DshPromptOptions): Promise<DshPromptResult> {
  if (!opaqueId.safeParse(options.runId).success) {
    throw new WorkbenchError('INVALID_INPUT', 'DSH 运行标识无效。')
  }
  const probe = await probeDsh(options.dataDir, {
    selectedModel: options.model ?? null,
    signal: options.signal,
  })
  if (!probe.status.available || !probe.credentialsJson || !probe.runtimeIdentity || !probe.status.version) {
    throw new WorkbenchError('NOT_READY', probe.status.message || 'DeepSeek Harness 运行时未就绪。', 503)
  }

  const runRoot = mkdtempSync(join(tmpdir(), 'yss-dsh-run-'))
  chmodSync(runRoot, 0o700)
  const stateDir = join(runRoot, 'state')
  const acpProfileDir = join(stateDir, 'profiles/acp')
  mkdirSync(acpProfileDir, { recursive: true, mode: 0o700 })
  mkdirSync(options.privateCwd, { recursive: true, mode: 0o700 })
  publishPrivateFile(join(stateDir, '.credentials.yaml'), probe.credentialsJson)
  writeFileSync(join(acpProfileDir, 'cordis.patch.yml'), buildCordisPatchYaml(probe.autoDisabledUnknown), {
    mode: 0o600,
  })

  if (options.sessionsDir) {
    mkdirSync(options.sessionsDir, { recursive: true, mode: 0o700 })
    symlinkSync(realpathChecked(options.sessionsDir), join(stateDir, 'sessions'))
  }

  let fullText = ''
  let latestUsageTokens: number | null = null
  const activeTools = new Map<string, { title?: string, kind?: string }>()
  let itemSeq = 0
  let currentReasoning: { id: string, text: string, startedAt: number } | null = null
  let currentMessage: { id: string, text: string } | null = null
  let emittedMessage = false
  let eventQueue = Promise.resolve()
  const queueEvent = (kind: string, payload: Record<string, unknown>) => {
    if (!options.onEvent) return
    eventQueue = eventQueue.then(() => options.onEvent!(kind, payload)).catch(() => {
      // Event stream listeners handle persistence diagnostics synchronously where required.
    })
  }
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

  const conn = spawnDshAcpProcess({
    stateDir,
    privateCwd: options.privateCwd,
    sessionsDir: options.sessionsDir,
    editPort: options.editServer?.port,
    loopbackPort: probe.loopbackPort,
    signal: options.signal,
    onProcessSpawned: options.onProcessSpawned,
    onProcessExited: options.onProcessExited,
    onUpdate: (update) => {
      const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
      if (kind === 'agent_thought_chunk') {
        const content = update.content as { type?: string, text?: string } | undefined
        const chunkText = content?.type === 'text' && typeof content.text === 'string'
          ? content.text
          : typeof update.text === 'string'
            ? update.text
            : ''
        if (chunkText) {
          if (!currentReasoning) {
            itemSeq += 1
            currentReasoning = { id: `reasoning-${itemSeq}`, text: '', startedAt: Date.now() }
          }
          currentReasoning.text += chunkText
          queueEvent('item/piReasoning/delta', {
            itemId: currentReasoning.id,
            delta: chunkText,
            status: 'inProgress',
          })
        }
        return
      }
      if (kind === 'agent_message_chunk') {
        const content = update.content as { type?: string, text?: string } | undefined
        if (content?.type === 'text' && typeof content.text === 'string') {
          closeReasoning()
          if (!currentMessage) {
            itemSeq += 1
            currentMessage = { id: `msg-${itemSeq}`, text: '' }
          }
          currentMessage.text += content.text
          fullText += content.text
          options.onText?.(content.text)
          queueEvent('item/agentMessage/delta', {
            itemId: currentMessage.id,
            delta: content.text,
          })
        }
        return
      }
      if (kind === 'tool_call') {
        closeReasoning()
        closeMessage()
        const callId = typeof update.toolCallId === 'string' ? update.toolCallId : ''
        const title = typeof update.title === 'string' ? update.title : 'tool'
        activeTools.set(callId, { title, kind: typeof update.kind === 'string' ? update.kind : undefined })
        queueEvent('piTool', {
          id: callId,
          type: 'start',
          toolCallId: callId,
          operation: toolOperationFromTitle(title),
          name: title,
          status: 'running',
        })
        return
      }
      if (kind === 'tool_call_update') {
        const callId = typeof update.toolCallId === 'string' ? update.toolCallId : ''
        const status = typeof update.status === 'string' ? update.status : 'completed'
        const meta = activeTools.get(callId)
        const name = meta?.title ?? (typeof update.title === 'string' ? update.title : 'tool')
        if (status === 'completed' || status === 'failed' || status === 'canceled' || status === 'stopped') {
          activeTools.delete(callId)
        }
        queueEvent('piTool', {
          id: callId,
          type: 'end',
          toolCallId: callId,
          operation: toolOperationFromTitle(name),
          name,
          status,
          isError: status === 'failed',
        })
        return
      }
      if (kind === 'usage_update') {
        const used = typeof update.used === 'number' ? update.used : null
        const size = typeof update.size === 'number' ? update.size : null
        if (used !== null && Number.isFinite(used)) {
          latestUsageTokens = used
        }
        if (used !== null && size !== null) {
          queueEvent('acpContextUsage', { used, size })
        }
      }
    },
  })

  try {
    const init = await conn.sendRpc('initialize', { protocolVersion: 1, clientCapabilities: {} }, 12_000)
    assertInitCapabilities(init, Boolean(options.editServer))

    const mcpServers = options.editServer ? [options.editServer.descriptor()] : []
    const cwdReal = realpathChecked(options.privateCwd)
    const resumeSessionId =
      options.sessionId && options.sessionsDir && dshSessionAvailable(options.sessionsDir, options.sessionId)
        ? options.sessionId
        : null

    const sessionRes = resumeSessionId
      ? await conn.sendRpc('session/resume', { sessionId: resumeSessionId, cwd: cwdReal, mcpServers }, 12_000)
      : await conn.sendRpc('session/new', { cwd: cwdReal, mcpServers }, 12_000)
    const sessionId = String(sessionRes.sessionId ?? resumeSessionId ?? '')
    if (!sessionId) throw new WorkbenchError('IO', 'DSH ACP 未返回有效 sessionId。', 503)

    const needAccountWait =
      probe.hasAccountAuth && (!options.model || options.model.provider === ACCOUNT_PROVIDER)
    let config = await conn.waitAccountModels(sessionId, sessionRes.configOptions, needAccountWait, 5_000)

    if (options.model && SUPPORTED_DSH_PROVIDERS.has(options.model.provider)) {
      const updated = await conn.sendRpc(
        'session/set_config_option',
        {
          sessionId,
          configId: 'model',
          value: JSON.stringify([options.model.provider, options.model.id]),
        },
        8_000,
      )
      config = parseDshConfigOptions(updated.configOptions ?? config)
    }

    if (options.thinkingLevel && config.thinkingLevels.includes(options.thinkingLevel)) {
      const updated = await conn
        .sendRpc(
          'session/set_config_option',
          {
            sessionId,
            configId: 'reasoning_effort',
            value: options.thinkingLevel,
          },
          5_000,
        )
        .catch(() => null)
      if (updated?.configOptions) config = parseDshConfigOptions(updated.configOptions)
    }

    const actualModel = config.currentModel ?? options.model ?? { provider: OFFICIAL_PROVIDER, id: 'deepseek-v4-flash' }
    const actualThinking = config.currentThinkingLevel ?? options.thinkingLevel ?? null
    await options.onConfiguration?.({
      host: 'dsh',
      provider: actualModel.provider,
      model: actualModel.id,
      version: probe.status.version,
      thinkingLevel: actualThinking,
      readOnly: Boolean(options.readOnly),
      runtimeIdentity: probe.runtimeIdentity,
    })

    options.editServer?.arm()
    queueEvent('botModelCall', { index: 0, status: 'running' })
    let promptResult: Record<string, unknown>
    try {
      promptResult = await conn.sendRpc(
        'session/prompt',
        {
          sessionId,
          prompt: [{ type: 'text', text: options.prompt }],
        },
        30 * 60 * 1000,
      )
      queueEvent('botModelCall', { index: 0, status: 'completed' })
    } catch (promptError) {
      queueEvent('botModelCall', { index: 0, status: options.signal?.aborted ? 'stopped' : 'failed' })
      throw promptError
    } finally {
      options.editServer?.disarm()
      if (options.editServer) await options.editServer.waitSettled(2_000)
    }

    closeReasoning()
    closeMessage()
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

    await conn.sendRpc('session/close', { sessionId }, 2_000).catch(() => {})
    return {
      sessionId,
      text: fullText,
      stopReason: typeof promptResult.stopReason === 'string' ? promptResult.stopReason : 'end_turn',
      model: actualModel,
      thinkingLevel: actualThinking,
      stderrTail: conn.stderrTail(),
      tokensUsed: latestUsageTokens,
    }
  } catch (error) {
    const tail = conn.stderrTail()
    if (error instanceof WorkbenchError) {
      if (tail && !error.message.includes(tail)) {
        throw new WorkbenchError(error.code, `${error.message}\nDSH stderr:\n${tail}`, error.status, error.context)
      }
      throw error
    }
    const msg = error instanceof Error ? error.message : String(error)
    throw new WorkbenchError('IO', tail && !msg.includes(tail) ? `${msg}\nDSH stderr:\n${tail}` : msg, 503)
  } finally {
    await conn.close()
    rmSync(runRoot, { recursive: true, force: true })
  }
}

/** Check whether `path` falls strictly inside a resolved workspace root using relative path rules. */
export function isRelativeWithinRoot(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return rel !== '' && !rel.startsWith('..') && !rel.startsWith('/')
}
