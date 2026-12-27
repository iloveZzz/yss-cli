import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

const protocolVersion = 2
const sessionFile = 'workbench-node.session.json'
const opaqueIdPattern = /^[0-9a-f]{32}$/
const digestPattern = /^[0-9a-f]{64}$/
const originPattern = /^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/

export interface NodeSession {
  protocolVersion: typeof protocolVersion
  runtime: 'node'
  version: string
  pid: number
  dataDir: string
  databaseId: string
  instanceId: string
  origin: string
  token: string
}

export class NodeClientError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message)
  }
}

function defaultDataDir(): string {
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'com.ysstech.yss-workbench')
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA
    if (!localAppData || !isAbsolute(localAppData)) {
      throw new NodeClientError('RECOVERY_REQUIRED', '无法确定当前账号的工作台目录。', 503)
    }
    return join(localAppData, 'ysstech', 'yss-workbench', 'data')
  }
  const xdg = process.env.XDG_DATA_HOME
  return join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'share'), 'yss-workbench')
}

async function resolveDataDir(): Promise<string> {
  const custom = process.env.YSS_DSH_DATA_DIR ?? process.env.YSS_WORKBENCH_DATA_DIR
  if (custom !== undefined && !isAbsolute(custom)) {
    throw new NodeClientError('INVALID_INPUT', '工作台数据目录必须使用本机绝对路径。', 400)
  }
  const raw = custom ?? defaultDataDir()
  return await realpath(raw).catch(() => raw)
}

function sameSecret(actual: unknown, expected: string): boolean {
  return typeof actual === 'string'
    && Buffer.byteLength(actual) === Buffer.byteLength(expected)
    && timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
}

function proveSession(session: NodeSession, challenge: string): string {
  return createHmac('sha256', session.token)
    .update(JSON.stringify([
      session.protocolVersion, session.version, session.pid, session.origin, session.instanceId,
      session.dataDir, session.databaseId, challenge,
    ]))
    .digest('hex')
}

function parseSession(value: unknown, directory: string): NodeSession | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Partial<NodeSession>
  if (record.protocolVersion !== protocolVersion
    || record.runtime !== 'node'
    || typeof record.version !== 'string' || !record.version || record.version.length > 100
    || typeof record.pid !== 'number' || !Number.isInteger(record.pid) || record.pid <= 0
    || typeof record.dataDir !== 'string' || record.dataDir !== directory
    || typeof record.databaseId !== 'string' || !opaqueIdPattern.test(record.databaseId)
    || typeof record.instanceId !== 'string' || !opaqueIdPattern.test(record.instanceId)
    || typeof record.origin !== 'string' || !originPattern.test(record.origin)
    || Number(record.origin.split(':').at(-1)) < 1 || Number(record.origin.split(':').at(-1)) > 65535
    || typeof record.token !== 'string' || !digestPattern.test(record.token)) {
    return null
  }
  return record as NodeSession
}

async function verifySession(session: NodeSession, signal?: AbortSignal): Promise<boolean> {
  const challenge = randomBytes(32).toString('hex')
  const timeout = AbortSignal.timeout(1200)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response: Response
  try {
    response = await fetch(`${session.origin}/api/desktop-challenge?challenge=${challenge}`, {
      redirect: 'error', signal: combined,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    return false
  }
  if (!response.ok) return false
  const proof = await response.json().catch(() => null) as { proof?: unknown, instanceId?: unknown } | null
  return proof?.instanceId === session.instanceId && sameSecret(proof.proof, proveSession(session, challenge))
}

export async function connectNodeSession(signal?: AbortSignal): Promise<NodeSession | null> {
  const directory = await resolveDataDir()
  const path = join(directory, sessionFile)
  let bytes: string
  try {
    const info = await lstat(path)
    const uid = process.getuid?.()
    if (!info.isFile() || info.size > 16 * 1024 || (uid !== undefined && (info.uid !== uid || (info.mode & 0o077) !== 0))) {
      return null
    }
    bytes = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  let raw: unknown
  try { raw = JSON.parse(bytes) } catch { return null }
  const session = parseSession(raw, directory)
  if (!session) return null
  if (!await verifySession(session, signal)) return null
  if (await readFile(path, 'utf8').catch(() => null) !== bytes) return null
  return session
}

function optionValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

function routeForArgs(args: string[], input?: string): { path: string, body?: unknown, timeoutMs: number } {
  const command = args[0]
  if (command === 'dsh-view') {
    const payload = JSON.parse(input ?? '{}') as {
      action?: string, bridge?: string, specId?: string, jobId?: string, notificationId?: string,
      after?: number, specDigest?: string, checkoutDigest?: string, sessionId?: string, readOnly?: boolean,
      workspaceId?: string, environmentId?: string,
    }
    if (payload.action === 'take') return { path: '/api/dsh-view/take', body: { bridge: payload.bridge }, timeoutMs: 18000 }
    if (payload.action === 'close') return { path: '/api/dsh-view/close', body: { bridge: payload.bridge }, timeoutMs: 5000 }
    if (payload.action === 'notices') {
      return {
        path: '/api/dsh-view/notices',
        body: { after: payload.after, notificationId: payload.notificationId },
        timeoutMs: 10000,
      }
    }
    if (payload.action === 'draftLinks') {
      return {
        path: '/api/dsh-view/draft-links',
        body: {
          specId: payload.specId, specDigest: payload.specDigest,
          checkoutDigest: payload.checkoutDigest, sessionId: payload.sessionId,
          workspaceId: payload.workspaceId, environmentId: payload.environmentId,
        },
        timeoutMs: 10000,
      }
    }
    if (payload.action === 'grant') {
      return {
        path: '/api/dsh-view/grant',
        body: {
          specId: payload.specId, jobId: payload.jobId, notificationId: payload.notificationId,
          ...(payload.readOnly !== undefined ? { readOnly: payload.readOnly } : {}),
        },
        timeoutMs: 10000,
      }
    }
    throw new NodeClientError('NOT_IMPLEMENTED', '这个 DSH 操作尚未迁移。', 501)
  }
  if (command === 'project-list') return { path: '/api/projects', timeoutMs: 10000 }
  if (command === 'query') {
    const params = new URLSearchParams()
    const q = args.find(value => value.startsWith('--q='))
    if (q) params.set('q', q.slice('--q='.length))
    const project = optionValue(args, '--project')
    if (project) params.set('project', project)
    const suffix = params.toString()
    return { path: suffix ? `/api/node-specs?${suffix}` : '/api/node-specs', timeoutMs: 10000 }
  }
  if (command === 'spec-reader' || command === 'spec-source' || command === 'spec-checkout') {
    const specId = optionValue(args, '--spec-id')
    if (!specId) throw new NodeClientError('INVALID_INPUT', '请选择已登记的规格。', 400)
    return { path: `/api/specs/${encodeURIComponent(specId)}/${command.slice('spec-'.length)}`, timeoutMs: 10000 }
  }
  if (command === 'spec-runs') {
    const specId = optionValue(args, '--spec-id')
    if (!specId) throw new NodeClientError('INVALID_INPUT', '请选择已登记的规格。', 400)
    const params = new URLSearchParams()
    const requestId = optionValue(args, '--request-id')
    const sessionId = optionValue(args, '--dsh-session-id')
    if (requestId) params.set('requestId', requestId)
    if (sessionId) params.set('sessionId', sessionId)
    const suffix = params.toString()
    return { path: `/api/specs/${encodeURIComponent(specId)}/runs${suffix ? `?${suffix}` : ''}`, timeoutMs: 10000 }
  }
  if (command === 'spec-review') {
    return {
      path: '/api/spec-review',
      body: {
        specId: optionValue(args, '--spec-id'),
        requestId: optionValue(args, '--request-id'),
        specDigest: optionValue(args, '--spec-digest'),
        checkoutDigest: optionValue(args, '--checkout-digest'),
        dshSessionId: optionValue(args, '--dsh-session-id') ?? null,
      },
      timeoutMs: 15000,
    }
  }
  if (command === 'dsh-proposal') {
    return { path: '/api/dsh-proposal', body: JSON.parse(input ?? '{}'), timeoutMs: 15000 }
  }
  throw new NodeClientError('NOT_IMPLEMENTED', `未支持的 Node.js 工作台命令：${command}`, 501)
}

async function fetchRoute<T>(session: NodeSession, route: ReturnType<typeof routeForArgs>, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(route.timeoutMs)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await fetch(session.origin + route.path, {
    method: route.body === undefined ? 'GET' : 'POST',
    headers: {
      'X-YSS-DSH-Client': 'dsh-runtime-only-v1',
      Authorization: `Bearer ${session.token}`,
      ...(route.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: route.body === undefined ? undefined : JSON.stringify(route.body),
    redirect: 'error',
    signal: combined,
  })
  const value = await response.json().catch(() => null) as { error?: { code?: string, message?: string } } | null
  if (response.ok) return value as T
  const code = typeof value?.error?.code === 'string' ? value.error.code : 'IO'
  const message = typeof value?.error?.message === 'string' ? value.error.message : '工作台响应无法核对。'
  throw new NodeClientError(code, message, response.status)
}

async function verifiedSession(signal?: AbortSignal): Promise<NodeSession> {
  // Re-read and re-verify on every request so a restarted service cannot inherit an old grant.
  const session = await connectNodeSession(signal)
  if (!session) throw new NodeClientError('NOT_READY', '未找到已核验的工作台。请启动 YSS Desktop，选择相同的数据目录，然后点「重新连接」。', 503)
  return session
}

async function assertCapabilities(session: NodeSession, names: string[], signal?: AbortSignal) {
  const info = await fetchRoute<{ capabilities?: string[], dshAccess?: { enabled?: boolean } }>(session, { path: '/api/node-session', timeoutMs: 5000 }, signal)
  const available = Array.isArray(info?.capabilities) ? info.capabilities : []
  if (!available.includes('dsh-runtime-only-v1'))
    throw new NodeClientError('CAPABILITY_UNSUPPORTED', '请升级配套的 YSS 工作台并重新连接。当前服务不支持仅使用 DSH 的会话。', 501)
  const missing = names.find(name => !available.includes(name))
  if (missing) {
    throw new NodeClientError('CAPABILITY_UNSUPPORTED', '工作台未声明能力 ' + missing + '，请核对 YSS Desktop 版本及平台。', 501)
  }
  return info.dshAccess?.enabled === true
}

export async function workbenchAccess(signal?: AbortSignal) {
  return assertCapabilities(await verifiedSession(signal), ['dsh-view'], signal)
}

export async function requireWorkbenchCapability(name: string, signal?: AbortSignal) {
  if (!await assertCapabilities(await verifiedSession(signal), [name], signal))
    throw new NodeClientError('FORBIDDEN', '当前 DSH 会话仅供查阅，请在 YSS 工作台设置中授权。', 403)
}

export async function callNodeWorkbench<T>(args: string[], signal?: AbortSignal, input?: string): Promise<T> {
  const route = routeForArgs(args, input)
  try {
    const session = await verifiedSession(signal)
    const nativeAction = args[0] === 'spec-review' || args[0] === 'dsh-proposal'
    const required = nativeAction ? [args[0] === 'spec-review' ? 'dsh-review' : 'dsh-proposal']
      : args[0] === 'dsh-view' ? ['spec-reader', 'dsh-view'] : ['spec-reader']
    const enabled = await assertCapabilities(session, required, signal)
    if (nativeAction && !enabled)
      throw new NodeClientError('FORBIDDEN', '当前 DSH 会话仅供查阅，请在 YSS 工作台设置中授权。', 403)
    return await fetchRoute<T>(session, route, signal)
  } catch (error) {
    if (signal?.aborted || error instanceof NodeClientError) throw error
    // Never replay an ambiguous write or one-shot grant on a replacement service.
    throw new NodeClientError('UNAVAILABLE', '工作台连接中断。请核对 YSS Desktop 和原轮回执后重新连接。', 503)
  }
}
